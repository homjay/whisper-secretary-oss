use base64::{engine::general_purpose, Engine as _};
use futures_util::{SinkExt, StreamExt};
use reqwest::header::{HeaderValue, AUTHORIZATION};
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use std::time::Duration;
use tauri::{Emitter, Listener};
use tokio::sync::Mutex;
use tokio_tungstenite::{
    connect_async,
    tungstenite::{client::IntoClientRequest, protocol::Message},
};
use uuid::Uuid;

fn transcription_result_url(response: &serde_json::Value) -> Option<&str> {
    response
        .pointer("/output/result/transcription_url")
        .and_then(|url| url.as_str())
        .or_else(|| {
            response
                .pointer("/output/results/0/transcription_url")
                .and_then(|url| url.as_str())
        })
}

// Global session control to enforce singleton pattern
static ALIYUN_SESSION_CONTROL: OnceLock<Mutex<Option<tokio::sync::mpsc::Sender<()>>>> =
    OnceLock::new();

fn get_session_control() -> &'static Mutex<Option<tokio::sync::mpsc::Sender<()>>> {
    ALIYUN_SESSION_CONTROL.get_or_init(|| Mutex::new(None))
}

fn should_add_space(prev: &str, next: &str) -> bool {
    if prev.is_empty() || next.is_empty() {
        return false;
    }
    let last = prev.chars().last().unwrap_or(' ');
    let first = next.chars().next().unwrap_or(' ');
    last.is_ascii_alphanumeric() && first.is_ascii_alphanumeric()
}

#[derive(Serialize, Deserialize, Clone)]
pub struct AliyunConfig {
    pub api_key: String,
    pub model: String,
    pub language: Option<String>,
}

#[tauri::command]
pub async fn aliyun_realtime_connect(
    app: tauri::AppHandle,
    config: AliyunConfig,
) -> Result<(), String> {
    // 1. Enforce Singleton: Cancel any existing session
    {
        let mut guard = get_session_control().lock().await;
        if let Some(tx) = guard.take() {
            println!("[Aliyun] Aborting existing session before starting new one...");
            let _ = tx.send(()).await;
            // Give it a moment to cleanup
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    const USE_SERVER_VAD: bool = true;
    // Use OpenAI-compatible Realtime API
    let model = if config.model.is_empty() {
        "qwen3-asr-flash-realtime"
    } else {
        &config.model
    };

    // Official Qwen-ASR realtime WebSocket reference:
    // https://help.aliyun.com/zh/model-studio/qwen-asr-realtime-interaction-process
    let url = format!(
        "wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model={}",
        model
    );
    println!(
        "[Aliyun] Connecting to Realtime API: {} (Model: {})",
        url, model
    );

    let mut request = url.into_client_request().map_err(|e| e.to_string())?;
    let headers = request.headers_mut();
    headers.insert(
        AUTHORIZATION,
        HeaderValue::from_str(&format!("Bearer {}", config.api_key)).map_err(|e| e.to_string())?,
    );

    let (ws_stream, _) = connect_async(request).await.map_err(|e| {
        println!("[Aliyun] WebSocket connection failed: {}", e);
        format!("WS Connect failed: {}", e)
    })?;
    let (mut ws_write, mut ws_read) = ws_stream.split();

    println!("[Aliyun] WebSocket connected successfully");

    // Send session.update event with server VAD enabled
    let transcription_language = config
        .language
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let mut session = serde_json::json!({
        "input_audio_format": "pcm",
        "sample_rate": 16000,
        "turn_detection": if USE_SERVER_VAD {
            serde_json::json!({
                "type": "server_vad",
                "threshold": 0.0,
                "silence_duration_ms": 400
            })
        } else {
            serde_json::Value::Null
        }
    });
    if let Some(language) = transcription_language {
        session["input_audio_transcription"] = serde_json::json!({ "language": language });
    }

    let session_update = serde_json::json!({
        "event_id": format!("event_{}", Uuid::new_v4().as_simple().to_string()),
        "type": "session.update",
        "session": session
    });

    println!("[Aliyun] Sending session.update with server VAD");
    let json_str = serde_json::to_string(&session_update).map_err(|e| e.to_string())?;
    ws_write
        .send(Message::Text(json_str.into()))
        .await
        .map_err(|e| {
            println!("[Aliyun] Failed to send session.update: {}", e);
            format!("Failed to send session.update: {}", e)
        })?;

    println!("[Aliyun] session.update sent successfully");

    // Create session control channel
    let (abort_tx, mut abort_rx) = tokio::sync::mpsc::channel::<()>(1);
    {
        let mut guard = get_session_control().lock().await;
        *guard = Some(abort_tx);
    }

    // Spawn bridge tasks
    let app_handle = app.clone();
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(100);

    let chunk_unlisten_handle = app.listen("audio-input-chunk", move |event: tauri::Event| {
        if let Ok(b64) = serde_json::from_str::<String>(event.payload()) {
            if let Ok(bytes) = general_purpose::STANDARD.decode(b64) {
                let _ = tx.try_send(bytes);
            }
        }
    });

    // Audio writer task
    let _ws_write_task = tauri::async_runtime::spawn(async move {
        let mut event_counter = 0;
        loop {
            tokio::select! {
                _ = abort_rx.recv() => {
                    println!("[Aliyun] Writer task received abort signal");
                    break;
                }
                Some(chunk) = rx.recv() => {
                     // Check if it's a "stop" signal (empty chunk) or normal data
                    if chunk.is_empty() {
                         // Normal stop requested by loop logic (usually via frontend stop which sends empty chunk)
                         // But frontend also calls aliyun_realtime_stop.
                         // We should treat empty chunk as a graceful finish signal.
                         if !USE_SERVER_VAD {
                            let commit_event = serde_json::json!({
                                "event_id": format!("event_{}", Uuid::new_v4().as_simple().to_string()),
                                "type": "input_audio_buffer.commit"
                            });
                             let _ = ws_write
                                .send(Message::Text(commit_event.to_string().into()))
                                .await;
                        }
                         let finish_event = serde_json::json!({
                            "event_id": format!("event_{}", Uuid::new_v4().as_simple().to_string()),
                            "type": "session.finish"
                        });
                        let _ = ws_write
                            .send(Message::Text(finish_event.to_string().into()))
                            .await;
                        println!("[Aliyun] Sent session.finish event (graceful)");
                        break;
                    }

                    let encoded_data = general_purpose::STANDARD.encode(&chunk);
                    event_counter += 1;
                    let audio_event = serde_json::json!({
                        "event_id": format!("event_{}", event_counter),
                        "type": "input_audio_buffer.append",
                        "audio": encoded_data
                    });

                    if ws_write
                        .send(Message::Text(audio_event.to_string().into()))
                        .await
                        .is_err()
                    {
                        println!("[Aliyun] Failed to send audio chunk");
                        break;
                    }
                }
                else => {
                    // rx channel closed
                    break;
                }
            }
        }

        tokio::time::sleep(Duration::from_millis(700)).await;
        let _ = ws_write.close().await;
    });

    // Response reader task
    let app_read = app_handle.clone();
    tauri::async_runtime::spawn(async move {
        let mut committed_text = String::new();
        let mut partial_text = String::new();
        let mut last_emitted_final = String::new(); // Deduplicate final events

        // We can't easily select! on ws_read and abort_rx here because ws_stream ownership is split.
        // However, if write task closes the socket, read will return None or Close.
        // We rely on write task closing connection on abort.

        while let Some(msg) = ws_read.next().await {
            if let Ok(Message::Text(text)) = msg {
                // Only log important events to reduce noise
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
                    let event_type = val
                        .get("type")
                        .and_then(|t| t.as_str())
                        .unwrap_or("unknown");

                    match event_type {
                        "session.updated" => {
                            println!("[Aliyun] ✓ Session configured successfully");
                        }
                        "conversation.item.input_audio_transcription.text" => {
                            let text = val.get("text").and_then(|t| t.as_str()).unwrap_or("");
                            let stash = val.get("stash").and_then(|t| t.as_str()).unwrap_or("");
                            let preview = format!("{}{}", text, stash);
                            partial_text = preview.clone();
                            let combined = if committed_text.is_empty() {
                                preview
                            } else if partial_text.is_empty() {
                                committed_text.clone()
                            } else if should_add_space(&committed_text, &partial_text) {
                                format!("{} {}", committed_text, partial_text)
                            } else {
                                format!("{}{}", committed_text, partial_text)
                            };
                            let _ = app_read.emit("aliyun-realtime-text", (combined, false));
                        }
                        "conversation.item.input_audio_transcription.completed" => {
                            // Got transcription result
                            if let Some(transcript) = val
                                .get("transcript")
                                .and_then(|t| t.as_str())
                                .or_else(|| val.get("text").and_then(|t| t.as_str()))
                            {
                                if !transcript.is_empty() {
                                    if committed_text.is_empty() {
                                        committed_text = transcript.to_string();
                                    } else if should_add_space(&committed_text, transcript) {
                                        committed_text =
                                            format!("{} {}", committed_text, transcript);
                                    } else {
                                        committed_text =
                                            format!("{}{}", committed_text, transcript);
                                    }
                                }
                                partial_text.clear();
                                // Deduplicate: only emit if committed_text actually changed
                                if committed_text != last_emitted_final {
                                    println!("[Aliyun] Transcription length: {}", transcript.len());
                                    last_emitted_final = committed_text.clone();
                                    let _ = app_read.emit(
                                        "aliyun-realtime-text",
                                        (committed_text.clone(), true),
                                    );
                                } else {
                                    println!(
                                        "[Aliyun] Transcription duplicate skipped, length: {}",
                                        transcript.len()
                                    );
                                }
                            }
                        }
                        "input_audio_buffer.speech_started" => {
                            println!("[Aliyun] Speech detected");
                        }
                        "input_audio_buffer.speech_stopped" => {
                            println!("[Aliyun] Speech stopped, processing...");
                        }
                        "session.finished" => {
                            println!("[Aliyun] Session finished");
                            if let Some(transcript) = val
                                .get("transcript")
                                .and_then(|t| t.as_str())
                                .or_else(|| val.get("text").and_then(|t| t.as_str()))
                            {
                                println!("[Aliyun] Final transcript length: {}", transcript.len());
                                if !transcript.is_empty() {
                                    if committed_text.is_empty() {
                                        committed_text = transcript.to_string();
                                    } else {
                                        committed_text =
                                            format!("{}{}{}", committed_text, " ", transcript);
                                    }
                                }
                            }
                            // Deduplicate: only emit if there's new content
                            if !committed_text.is_empty() && committed_text != last_emitted_final {
                                let _ = app_read
                                    .emit("aliyun-realtime-text", (committed_text.clone(), true));
                            }
                            break;
                        }
                        "error" => {
                            if let Some(error) = val.get("error") {
                                let message = error
                                    .get("message")
                                    .and_then(|m| m.as_str())
                                    .unwrap_or("Unknown error");
                                println!("[Aliyun] ✗ Error: {}", message);
                                let _ = app_read.emit("aliyun-realtime-error", message.to_string());
                            }
                        }
                        _ => {
                            // Log other event types for debugging
                            // println!("[Aliyun] Event: {}", event_type);
                        }
                    }
                }
            } else if let Ok(Message::Close(_)) = msg {
                println!("[Aliyun] WebSocket closed by server");
                break;
            }
        }
        app_read.unlisten(chunk_unlisten_handle);

        // Clean up session control if it was us
        // Realistically we can just leave it to be overwritten or we could check if it holds our tx
        // but tx is not comparable easily. We'll rely on next connect to overwrite.
    });

    Ok(())
}

#[tauri::command]
pub async fn aliyun_realtime_stop(app: tauri::AppHandle) -> Result<(), String> {
    // Send an empty chunk first so the writer can emit session.finish and the
    // server has a chance to return the final transcript before we abort.
    let _ = app.emit("audio-input-chunk", "");
    tokio::time::sleep(Duration::from_millis(700)).await;

    // Fallback abort for sessions that did not consume the graceful stop signal.
    {
        let mut guard = get_session_control().lock().await;
        if let Some(tx) = guard.take() {
            println!("[Aliyun] Stopping session fallback...");
            let _ = tx.send(()).await;
        } else {
            println!("[Aliyun] No active session to stop.");
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn aliyun_upload_audio(
    audio_base64: String,
    api_key: String,
    model: Option<String>,
) -> Result<String, String> {
    aliyun_upload_audio_inner(audio_base64, api_key, model).await
}

async fn aliyun_upload_audio_inner(
    audio_base64: String,
    api_key: String,
    model: Option<String>,
) -> Result<String, String> {
    let model = model.unwrap_or_else(|| "fun-asr".to_string());
    println!("[Aliyun] Uploading audio for model: {}", model);

    use base64::{engine::general_purpose, Engine as _};
    let audio_bytes = general_purpose::STANDARD
        .decode(&audio_base64)
        .map_err(|e| format!("Base64 decode failed: {}", e))?;

    let client = crate::http::client(120)?;

    // Step 1: Get upload policy (credentials for OSS upload)
    println!("[Aliyun] Getting upload policy...");
    // DashScope upload policy for file transcription:
    // https://help.aliyun.com/zh/model-studio/paraformer-recorded-speech-recognition-restful-api
    let policy_url = format!(
        "https://dashscope.aliyuncs.com/api/v1/uploads?action=getPolicy&model={}",
        model
    );

    let policy_res = client
        .get(&policy_url)
        .header(AUTHORIZATION, format!("Bearer {}", api_key))
        .header("Content-Type", "application/json")
        .send()
        .await
        .map_err(|e| format!("Get upload policy failed: {}", e))?;

    if !policy_res.status().is_success() {
        let status = policy_res.status();
        let err_text = policy_res.text().await.unwrap_or_default();
        return Err(format!("Get upload policy failed {}: {}", status, err_text));
    }

    let policy_json: serde_json::Value = policy_res
        .json()
        .await
        .map_err(|e| format!("Parse policy response failed: {}", e))?;

    let data = policy_json
        .get("data")
        .ok_or_else(|| format!("Policy response missing data: {:?}", policy_json))?;

    let upload_host = data
        .get("upload_host")
        .and_then(|h| h.as_str())
        .ok_or_else(|| "Policy missing upload_host".to_string())?;

    let upload_dir = data
        .get("upload_dir")
        .and_then(|d| d.as_str())
        .ok_or_else(|| "Policy missing upload_dir".to_string())?;

    let oss_access_key_id = data
        .get("oss_access_key_id")
        .and_then(|k| k.as_str())
        .ok_or_else(|| "Policy missing oss_access_key_id".to_string())?;

    let signature = data
        .get("signature")
        .and_then(|s| s.as_str())
        .ok_or_else(|| "Policy missing signature".to_string())?;

    let policy = data
        .get("policy")
        .and_then(|p| p.as_str())
        .ok_or_else(|| "Policy missing policy field".to_string())?;

    let x_oss_object_acl = data
        .get("x_oss_object_acl")
        .and_then(|a| a.as_str())
        .ok_or_else(|| "Policy missing x_oss_object_acl".to_string())?;

    let x_oss_forbid_overwrite = data
        .get("x_oss_forbid_overwrite")
        .and_then(|o| o.as_str())
        .ok_or_else(|| "Policy missing x_oss_forbid_overwrite".to_string())?;

    println!("[Aliyun] Got upload policy, uploading to OSS...");

    // Step 2: Upload file to OSS using the policy
    let filename = "audio.wav";
    let oss_key = format!("{}/{}", upload_dir, filename);

    let mut form = reqwest::multipart::Form::new()
        .text("OSSAccessKeyId", oss_access_key_id.to_string())
        .text("Signature", signature.to_string())
        .text("policy", policy.to_string())
        .text("key", oss_key.clone())
        .text("x-oss-object-acl", x_oss_object_acl.to_string())
        .text("x-oss-forbid-overwrite", x_oss_forbid_overwrite.to_string())
        .text("success_action_status", "200");

    let audio_part = reqwest::multipart::Part::bytes(audio_bytes)
        .file_name(filename)
        .mime_str("audio/wav")
        .map_err(|e| e.to_string())?;

    form = form.part("file", audio_part);

    let oss_upload_res = client
        .post(upload_host)
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("OSS upload failed: {}", e))?;

    if !oss_upload_res.status().is_success() {
        let status = oss_upload_res.status();
        let err_text = oss_upload_res.text().await.unwrap_or_default();
        return Err(format!("OSS upload failed {}: {}", status, err_text));
    }

    // Step 3: Generate oss:// URL
    let oss_url = format!("oss://{}", oss_key);
    println!("[Aliyun] File upload completed");
    Ok(oss_url)
}

/// Aliyun HTTP-based file transcription (Upload -> GetPolicy -> Upload to OSS -> Submit -> Poll -> Fetch)
#[tauri::command]
pub async fn aliyun_file_transcribe_ws(
    audio_base64: String,
    config: AliyunConfig,
) -> Result<String, String> {
    let api_key = config.api_key;
    // Default to fun-asr if not specified
    let model = if config.model.is_empty() {
        "fun-asr".to_string()
    } else {
        config.model.clone()
    };

    println!("[Aliyun] Starting file transcription with model: {}", model);

    // Step 1-3: Upload (reuse logic)
    // Note: Calling generic async function from here without invoke overhead
    // We can't call #[tauri::command] directly easily if it expects AppHandle state, but here it's pure args.
    // However, aliyun_upload_audio is an async function, we can just call it if we extract the inner logic or call it as a function.
    // To avoid code duplication, we'll just call the function.

    let oss_url =
        aliyun_upload_audio_inner(audio_base64, api_key.clone(), Some(model.clone())).await?;

    let client = crate::http::client(120)?;

    // Step 4: Submit transcription task with the oss:// URL
    let submit_url = "https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription";

    let submit_input = if model.starts_with("qwen3-asr-flash-filetrans") {
        serde_json::json!({ "file_url": oss_url })
    } else {
        serde_json::json!({ "file_urls": [oss_url] })
    };
    let submit_body = serde_json::json!({
        "model": model,
        "input": submit_input
    });

    println!("[Aliyun] Submitting transcription task...");
    let submit_res = client
        .post(submit_url)
        .header(AUTHORIZATION, format!("Bearer {}", api_key))
        .header("X-DashScope-Async", "enable")
        .header("X-DashScope-OssResourceResolve", "enable") // Required for oss:// URLs
        .json(&submit_body)
        .send()
        .await
        .map_err(|e| format!("Submit task failed: {}", e))?;

    if !submit_res.status().is_success() {
        let status = submit_res.status();
        let err_text = submit_res.text().await.unwrap_or_default();
        return Err(format!("Task submission failed {}: {}", status, err_text));
    }

    let submit_json: serde_json::Value = submit_res
        .json()
        .await
        .map_err(|e| format!("Parse submit response failed: {}", e))?;

    let task_id = submit_json
        .get("output")
        .and_then(|o| o.get("task_id"))
        .and_then(|t| t.as_str())
        .ok_or_else(|| format!("Submit response missing task_id: {:?}", submit_json))?
        .to_string();

    println!("[Aliyun] Task submitted: {}", task_id);

    // Step 5: Poll for task completion
    let poll_url = format!("https://dashscope.aliyuncs.com/api/v1/tasks/{}", task_id);
    let mut poll_count = 0;
    let max_polls = 900; // 30 minutes max (900 * 2s)

    loop {
        if poll_count >= max_polls {
            return Err(format!(
                "Transcription timeout after 30 minutes (task_id: {})",
                task_id
            ));
        }

        tokio::time::sleep(Duration::from_millis(2000)).await;
        poll_count += 1;

        let poll_res = client
            .get(&poll_url)
            .header(AUTHORIZATION, format!("Bearer {}", api_key))
            .send()
            .await
            .map_err(|e| format!("Poll request failed: {}", e))?;

        if !poll_res.status().is_success() {
            let status = poll_res.status();
            let err_text = poll_res.text().await.unwrap_or_default();
            return Err(format!(
                "Poll failed {} for task {}: {}",
                status, task_id, err_text
            ));
        }

        let poll_json: serde_json::Value = poll_res
            .json()
            .await
            .map_err(|e| format!("Parse poll response failed: {}", e))?;

        let task_status = poll_json
            .get("output")
            .and_then(|o| o.get("task_status"))
            .and_then(|s| s.as_str())
            .unwrap_or("UNKNOWN");

        println!(
            "[Aliyun] Task status: {} (poll {}/{})",
            task_status, poll_count, max_polls
        );

        if task_status == "SUCCEEDED" {
            // Fun-ASR returns output.results[], while Qwen filetrans returns output.result.
            let transcription_url = transcription_result_url(&poll_json);
            if let Some(transcription_url) = transcription_url {
                println!("[Aliyun] Fetching transcription result");

                let result_res = client
                    .get(transcription_url)
                    .send()
                    .await
                    .map_err(|e| format!("Fetch transcription failed: {}", e))?;

                if !result_res.status().is_success() {
                    return Err(format!(
                        "Failed to fetch transcription: {}",
                        result_res.status()
                    ));
                }

                let result_json: serde_json::Value = result_res
                    .json()
                    .await
                    .map_err(|e| format!("Parse transcription failed: {}", e))?;

                // Extract text from result
                // Format: { "transcripts": [{ "text": "...", "sentences": [...] }] }
                if let Some(transcripts) = result_json.get("transcripts").and_then(|t| t.as_array())
                {
                    if let Some(first) = transcripts.first() {
                        if let Some(text) = first.get("text").and_then(|t| t.as_str()) {
                            return Ok(text.to_string());
                        }
                    }
                }

                return Ok(result_json.to_string());
            }
            return Err("Transcription succeeded but no result URL found".to_string());
        } else if task_status == "FAILED" || task_status == "CANCELED" {
            let message = poll_json
                .get("output")
                .and_then(|o| o.get("message"))
                .and_then(|m| m.as_str())
                .unwrap_or("Unknown error");
            return Err(format!("Task {} with message: {}", task_status, message));
        }

        // Continue polling for PENDING, RUNNING, etc.
    }
}

#[cfg(test)]
mod tests {
    use super::transcription_result_url;

    #[test]
    fn reads_fun_asr_and_qwen_filetrans_result_shapes() {
        let fun_asr = serde_json::json!({
            "output": { "results": [{ "transcription_url": "https://example/fun.json" }] }
        });
        let filetrans = serde_json::json!({
            "output": { "result": { "transcription_url": "https://example/qwen.json" } }
        });

        assert_eq!(
            transcription_result_url(&fun_asr),
            Some("https://example/fun.json")
        );
        assert_eq!(
            transcription_result_url(&filetrans),
            Some("https://example/qwen.json")
        );
    }
}
