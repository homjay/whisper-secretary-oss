use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use futures_util::{SinkExt, StreamExt};
use reqwest::header::HeaderValue;
use serde::{Deserialize, Serialize};
use std::io::prelude::*;
use tauri::{Emitter, Listener};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{client::IntoClientRequest, protocol::Message},
};

fn join_utterances_by_time(val: &serde_json::Value) -> Option<String> {
    let utterances = val.get("result")?.get("utterances")?.as_array()?;
    if utterances.is_empty() {
        return None;
    }
    let mut items: Vec<(i64, String)> = Vec::new();
    for u in utterances {
        let start = u.get("start_time").and_then(|v| v.as_i64()).unwrap_or(0);
        if let Some(text) = u.get("text").and_then(|v| v.as_str()) {
            if !text.is_empty() {
                items.push((start, text.to_string()));
            }
        }
    }
    if items.is_empty() {
        return None;
    }
    items.sort_by_key(|(t, _)| *t);
    Some(
        items
            .into_iter()
            .map(|(_, t)| t)
            .collect::<Vec<_>>()
            .join(""),
    )
}

#[derive(Serialize, Deserialize, Clone)]
pub struct DoubaoConfig {
    pub app_id: String,
    pub access_token: String,
    pub resource_id: String,
}

fn doubao_auth_mode(config: &DoubaoConfig) -> Result<(&str, Option<&str>), String> {
    let app_id = config.app_id.trim();
    let access_token = config.access_token.trim();
    if access_token.is_empty() {
        return Err("Doubao Access Token / API Key is required".to_string());
    }
    if app_id.is_empty() {
        Ok((access_token, None))
    } else {
        Ok((access_token, Some(app_id)))
    }
}

fn apply_doubao_http_auth(
    request: reqwest::RequestBuilder,
    config: &DoubaoConfig,
) -> Result<reqwest::RequestBuilder, String> {
    let (access_token, app_id) = doubao_auth_mode(config)?;
    let request = if let Some(app_id) = app_id {
        request
            .header("X-Api-App-Key", app_id)
            .header("X-Api-Access-Key", access_token)
    } else {
        request.header("X-Api-Key", access_token)
    };
    Ok(request.header("X-Api-Resource-Id", config.resource_id.trim()))
}

fn doubao_user_id(config: &DoubaoConfig) -> &str {
    let app_id = config.app_id.trim();
    if app_id.is_empty() {
        "whisper-secretary-user"
    } else {
        app_id
    }
}

fn extract_doubao_text(body: &serde_json::Value) -> Option<String> {
    body.get("result")
        .and_then(|res| res.get("text"))
        .and_then(|text| text.as_str())
        .map(str::to_string)
        .or_else(|| join_utterances_by_time(body))
}

fn gzip_compress(data: &[u8]) -> Result<Vec<u8>, std::io::Error> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(data)?;
    encoder.finish()
}

fn gzip_decompress(data: &[u8]) -> Result<Vec<u8>, std::io::Error> {
    let mut decoder = GzDecoder::new(data);
    let mut decoded = Vec::new();
    decoder.read_to_end(&mut decoded)?;
    Ok(decoded)
}

#[tauri::command]
pub async fn doubao_realtime_connect(
    app: tauri::AppHandle,
    config: DoubaoConfig,
    model_name: Option<String>,
    language: Option<String>,
) -> Result<(), String> {
    let url = "wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async";
    let connect_id = uuid::Uuid::new_v4().to_string();

    let mut request = url.into_client_request().map_err(|e| e.to_string())?;
    let headers = request.headers_mut();
    let (access_token, app_id) = doubao_auth_mode(&config)?;
    if let Some(app_id) = app_id {
        headers.insert(
            "X-Api-App-Key",
            HeaderValue::from_str(app_id).map_err(|e| e.to_string())?,
        );
        headers.insert(
            "X-Api-Access-Key",
            HeaderValue::from_str(access_token).map_err(|e| e.to_string())?,
        );
    } else {
        headers.insert(
            "X-Api-Key",
            HeaderValue::from_str(access_token).map_err(|e| e.to_string())?,
        );
    }
    headers.insert(
        "X-Api-Resource-Id",
        HeaderValue::from_str(config.resource_id.trim()).map_err(|e| e.to_string())?,
    );
    headers.insert(
        "X-Api-Connect-Id",
        HeaderValue::from_str(&connect_id).map_err(|e| e.to_string())?,
    );

    println!(
        "[DoubaoRealtime] Connecting to {} (Resource: {})",
        url, config.resource_id
    );

    let (ws_stream, _) = connect_async(request)
        .await
        .map_err(|e| format!("WS Connect failed: {}", e))?;
    let (mut ws_write, mut ws_read) = ws_stream.split();

    // 1. Send Full Client Request
    // Leave language absent when the user requests automatic language handling.
    let protocol_model_name = model_name.unwrap_or_else(|| "seedasr".to_string());
    let protocol_language = language
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let mut audio = serde_json::json!({
        "format": "pcm",
        "rate": 16000,
        "bits": 16,
        "channel": 1
    });
    if let Some(language) = protocol_language {
        audio["language"] = serde_json::json!(language);
    }

    // Official Volcengine streaming ASR protocol:
    // https://www.volcengine.com/docs/6561/1354869
    let request_payload = serde_json::json!({
        "user": { "uid": doubao_user_id(&config) },
        "audio": audio,
        "request": {
            "model_name": protocol_model_name,
            "enable_itn": true,
            "enable_punc": true,
            "enable_ddc": false,
            "show_utterances": true,
            "result_type": "full",
            "enable_accelerate_text": false,
            "accelerate_score": 0
        }
    });

    let json_bytes = serde_json::to_vec(&request_payload).map_err(|e| e.to_string())?;
    let compressed_json = gzip_compress(&json_bytes).map_err(|e| format!("Gzip error: {}", e))?;
    let payload_size = compressed_json.len() as u32;

    let mut header = vec![0u8; 4];
    header[0] = 0x11;
    header[1] = 1 << 4; // FullClientRequest | None
    header[2] = (1 << 4) | 1; // JSON | Gzip
    header[3] = 0;

    let mut packet = Vec::new();
    packet.extend_from_slice(&header);
    packet.extend_from_slice(&payload_size.to_be_bytes());
    packet.extend_from_slice(&compressed_json);

    ws_write
        .send(Message::Binary(packet.into()))
        .await
        .map_err(|e| e.to_string())?;

    // 2. Spawn bridge tasks
    let app_handle = app.clone();
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(100);

    // Task: Listen for chunks from app event and forward to tx
    let chunk_unlisten_handle = app.listen("audio-input-chunk", move |event: tauri::Event| {
        if let Ok(b64) = serde_json::from_str::<String>(event.payload()) {
            use base64::{engine::general_purpose, Engine as _};
            if let Ok(bytes) = general_purpose::STANDARD.decode(b64) {
                let _ = tx.try_send(bytes);
            }
        }
    });

    // Task: WS -> tx forwarding (pumps tx chunks into ws_write)
    let _ws_write_task = tauri::async_runtime::spawn(async move {
        while let Some(chunk) = rx.recv().await {
            // Check if it's a "stop" signal (empty chunk)
            if chunk.is_empty() {
                // Send Last Packet
                let mut last_header = vec![0u8; 4];
                last_header[0] = 0x11;
                last_header[1] = (2 << 4) | 2; // AudioOnlyRequest | LastPackage
                last_header[2] = 1; // None | Gzip
                last_header[3] = 0;

                let mut last_packet = Vec::new();
                last_packet.extend_from_slice(&last_header);
                last_packet.extend_from_slice(&0u32.to_be_bytes());
                let _ = ws_write.send(Message::Binary(last_packet.into())).await;
                break;
            }

            // Normal chunk
            if let Ok(compressed) = gzip_compress(&chunk) {
                let mut chunk_header = vec![0u8; 4];
                chunk_header[0] = 0x11;
                chunk_header[1] = 2 << 4; // AudioOnlyRequest | None
                chunk_header[2] = 1; // None | Gzip
                chunk_header[3] = 0;

                let size = compressed.len() as u32;
                let mut chunk_packet = Vec::new();
                chunk_packet.extend_from_slice(&chunk_header);
                chunk_packet.extend_from_slice(&size.to_be_bytes());
                chunk_packet.extend_from_slice(&compressed);
                if ws_write
                    .send(Message::Binary(chunk_packet.into()))
                    .await
                    .is_err()
                {
                    break;
                }
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(700)).await;
        let _ = ws_write.close().await;
    });

    // Task: WS Read -> Emit to Frontend
    let app_read = app_handle.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(msg) = ws_read.next().await {
            if let Ok(Message::Binary(data)) = msg {
                if data.len() < 4 {
                    continue;
                }
                let msg_type = (data[1] >> 4) & 0x0F;
                let flags = data[1] & 0x0F;
                let compression = data[2] & 0x0F;

                if msg_type == 15 {
                    // Error response
                    if data.len() < 12 {
                        continue;
                    }
                    let code = u32::from_be_bytes([data[4], data[5], data[6], data[7]]);
                    let size = u32::from_be_bytes([data[8], data[9], data[10], data[11]]) as usize;
                    if data.len() >= 12 + size {
                        let payload = &data[12..12 + size];
                        let message = String::from_utf8_lossy(payload).to_string();
                        let error_message = format!("[Doubao error {}] {}", code, message);
                        let _ = app_read.emit("doubao-realtime-error", error_message.clone());
                        let _ = app_read.emit("doubao-realtime-text", (error_message, true));
                    }
                    continue;
                }

                if msg_type == 9 {
                    // FullServerResponse
                    let has_sequence = (flags & 0x01) == 1;
                    let payload_size_offset = if has_sequence { 8 } else { 4 };
                    if data.len() < payload_size_offset + 4 {
                        continue;
                    }

                    let size_bytes: [u8; 4] = data[payload_size_offset..payload_size_offset + 4]
                        .try_into()
                        .unwrap();
                    let payload_size = u32::from_be_bytes(size_bytes) as usize;
                    let payload_offset = payload_size_offset + 4;

                    if data.len() >= payload_offset + payload_size {
                        let payload = &data[payload_offset..payload_offset + payload_size];
                        let decompressed = if compression == 1 {
                            gzip_decompress(payload).unwrap_or_else(|_| payload.to_vec())
                        } else {
                            payload.to_vec()
                        };

                        if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&decompressed)
                        {
                            let is_final = (flags & 2) != 0;
                            if let Some(text) = join_utterances_by_time(&val) {
                                let _ = app_read.emit("doubao-realtime-text", (text, is_final));
                                continue;
                            }
                            if let Some(res) = val.get("result") {
                                if let Some(t) = res.get("text") {
                                    if let Some(s) = t.as_str() {
                                        let _ = app_read.emit(
                                            "doubao-realtime-text",
                                            (s.to_string(), is_final),
                                        );
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        // Cleanup unlistener when WS closes
        app_read.unlisten(chunk_unlisten_handle);
        let _ = app_read.emit("doubao-realtime-disconnect", ());
    });

    Ok(())
}

#[tauri::command]
pub async fn doubao_realtime_stop(app: tauri::AppHandle) -> Result<(), String> {
    // We send an empty chunk to the event listener to signal the bridge to send the last packet and close
    let _ = app.emit("audio-input-chunk", "");
    Ok(())
}

#[tauri::command]
pub async fn doubao_nostream_transcribe(
    audio_base64: String,
    config: DoubaoConfig,
    model_name: Option<String>,
    language: Option<String>,
) -> Result<String, String> {
    let resource_id = config.resource_id.trim();
    if resource_id.contains("auc_turbo") {
        return doubao_flash_recognize(audio_base64, config, model_name, language).await;
    }

    if !audio_base64.starts_with("http://") && !audio_base64.starts_with("https://") {
        return Err("豆包录音文件标准版需要公网可访问的音频 URL。当前录音是本地 WAV 数据，请选择“豆包录音文件极速版 (volc.bigasr.auc_turbo)”或流式资源。".to_string());
    }

    let submit_url = "https://openspeech.bytedance.com/api/v3/auc/bigmodel/submit";
    let query_url = "https://openspeech.bytedance.com/api/v3/auc/bigmodel/query";
    let request_id = uuid::Uuid::new_v4().to_string();

    let client = crate::http::client(120)?;

    // The standard file endpoint currently documents only model_name=bigmodel,
    // including for the volc.seedasr.auc resource.
    let body_model_name = model_name.unwrap_or_else(|| "bigmodel".to_string());
    let protocol_language = language
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let mut audio = serde_json::json!({
        "format": "wav",
        "codec": "raw",
        "rate": 16000,
        "bits": 16,
        "channel": 1,
        "url": audio_base64
    });
    if let Some(language) = protocol_language {
        audio["language"] = serde_json::json!(language);
    }

    // Official Volcengine standard file ASR requires audio.url:
    // https://www.volcengine.com/docs/6561/1354868
    let submit_payload = serde_json::json!({
        "user": { "uid": doubao_user_id(&config) },
        "audio": audio,
        "request": {
            "model_name": body_model_name,
            "enable_itn": true,
            "enable_punc": true,
            "enable_ddc": true,
            "show_utterances": true
        }
    });

    println!(
        "[DoubaoRust] Submitting task to {}, Request-Id: {}",
        submit_url, request_id
    );

    let submit_req = client
        .post(submit_url)
        .header("X-Api-Request-Id", &request_id)
        .header("X-Api-Sequence", "-1")
        .json(&submit_payload);

    let submit_res = apply_doubao_http_auth(submit_req, &config)?
        .send()
        .await
        .map_err(|e| format!("Submit request failed: {}", e))?;

    if !submit_res.status().is_success() {
        let status = submit_res.status();
        let error_text = submit_res.text().await.unwrap_or_default();
        return Err(format!("Doubao Submit Failed {}: {}", status, error_text));
    }

    // Check submit response headers/body if needed.
    // Doc says Body is empty, status in HEADER: X-Api-Status-Code
    let headers = submit_res.headers();
    if let Some(code_val) = headers.get("X-Api-Status-Code") {
        let code_str = code_val.to_str().unwrap_or("");
        if code_str != "20000000" {
            return Err(format!("Doubao Submit Error Code: {}", code_str));
        }
    }

    // 2. Poll for Results
    let start = std::time::Instant::now();
    let timeout = std::time::Duration::from_secs(30 * 60);

    loop {
        if start.elapsed() > timeout {
            return Err(format!(
                "Doubao transcription timed out after 30 minutes (request_id: {})",
                request_id
            ));
        }

        tokio::time::sleep(std::time::Duration::from_secs(2)).await;

        let query_req = client
            .post(query_url)
            .header("X-Api-Request-Id", &request_id)
            .json(&serde_json::json!({})); // Empty body

        let query_res = apply_doubao_http_auth(query_req, &config)?
            .send()
            .await
            .map_err(|e| format!("Query request failed: {}", e))?;

        if !query_res.status().is_success() {
            // If query fails (network), retry? Or fail. fail for now.
            let status = query_res.status();
            let text = query_res.text().await.unwrap_or_default();
            return Err(format!("Doubao Query Failed {}: {}", status, text));
        }

        // Check status code in header
        let q_headers = query_res.headers();
        let status_code = q_headers
            .get("X-Api-Status-Code")
            .and_then(|h| h.to_str().ok())
            .unwrap_or("");

        if status_code == "20000000" {
            // Success
            let body: serde_json::Value = query_res
                .json()
                .await
                .map_err(|e| format!("Parse query json error: {}", e))?;

            if let Some(text) = extract_doubao_text(&body) {
                println!("[DoubaoRust] Success, text length: {}", text.len());
                return Ok(text);
            }
            return Ok(body.to_string()); // Fallback
        } else if status_code == "20000001" || status_code == "20000002" {
            // 20000001: Processing, 20000002: Queueing
            continue;
        } else {
            // Error
            return Err(format!("Doubao Task Failed with Code: {}", status_code));
        }
    }
}

async fn doubao_flash_recognize(
    audio_base64: String,
    config: DoubaoConfig,
    model_name: Option<String>,
    language: Option<String>,
) -> Result<String, String> {
    let recognize_url = "https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash";
    let request_id = uuid::Uuid::new_v4().to_string();
    let client = crate::http::client(120)?;
    let body_model_name = model_name.unwrap_or_else(|| "bigmodel".to_string());
    let protocol_language = language
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let mut audio = serde_json::json!({
        "format": "wav",
        "codec": "raw",
        "rate": 16000,
        "bits": 16,
        "channel": 1,
        "data": audio_base64
    });
    if let Some(language) = protocol_language {
        audio["language"] = serde_json::json!(language);
    }

    // Official Volcengine flash ASR supports local base64 audio.data:
    // https://www.volcengine.com/docs/6561/1631584
    let payload = serde_json::json!({
        "user": { "uid": doubao_user_id(&config) },
        "audio": audio,
        "request": {
            "model_name": body_model_name,
            "enable_itn": true,
            "enable_punc": true,
            "enable_ddc": true,
            "show_utterances": true
        }
    });

    println!(
        "[DoubaoRust] Recognizing flash audio, Request-Id: {}",
        request_id
    );

    let request = client
        .post(recognize_url)
        .header("X-Api-Request-Id", &request_id)
        .header("X-Api-Sequence", "-1")
        .json(&payload);

    let response = apply_doubao_http_auth(request, &config)?
        .send()
        .await
        .map_err(|e| format!("Flash recognize request failed: {}", e))?;

    let status = response.status();
    let headers = response.headers().clone();
    let status_code = headers
        .get("X-Api-Status-Code")
        .and_then(|h| h.to_str().ok())
        .unwrap_or("");
    let status_message = headers
        .get("X-Api-Message")
        .and_then(|h| h.to_str().ok())
        .unwrap_or("");

    if !status.is_success() {
        let text = crate::http::bounded_response_text(response).await;
        return Err(format!("Doubao Flash Failed {}: {}", status, text));
    }

    let body: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("Parse flash response json error: {}", e))?;

    if status_code != "20000000" {
        return Err(format!(
            "Doubao Flash Error Code: {} {} {}",
            status_code, status_message, body
        ));
    }

    extract_doubao_text(&body).ok_or_else(|| format!("Unexpected Doubao flash response: {}", body))
}
