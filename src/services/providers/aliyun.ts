
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { resolveApiKey, resolveLanguage, type TranscriptionConfig, type TranscriptionResult, type TranscriptionProvider, type RealtimeSession } from "./types";
import { DEFAULT_ALIYUN_BASE_URL } from "./constants";

// DashScope ASR docs:
// Realtime: https://help.aliyun.com/zh/model-studio/qwen-asr-realtime-interaction-process
// Non-realtime: https://help.aliyun.com/zh/model-studio/non-realtime-speech-recognition-user-guide
export class AliyunProvider implements TranscriptionProvider {
    name = "阿里云 (DashScope)";

    async transcribe(audioBase64: string, config: TranscriptionConfig): Promise<TranscriptionResult> {
        const backend = config.backends?.[config.activeBackendId] ?? config.backends?.["aliyun"];
        const apiKey = resolveApiKey(config);
        const modelId = backend?.selectedModelId;
        const language = resolveLanguage(config);
        if (!modelId) throw new Error("Model not configured.");

        console.log(`[${this.name}] transcribe called - modelId: "${modelId}", type: ${typeof modelId}`);

        if (!apiKey) {
            throw new Error("阿里云 API Key 未配置");
        }

        // A realtime model cannot be submitted to the file-transcription API.
        // Use the corresponding bounded batch model for recordings/uploads.
        const fileModelId = modelId === "qwen3-asr-flash-realtime"
            ? "qwen3-asr-flash"
            : modelId;

        // Special handling for Qwen3-ASR Flash (OpenAI compatible)
        if (fileModelId === "qwen3-asr-flash") {
            console.log(`[${this.name}] Using OpenAI-compatible endpoint for ${fileModelId}`);
            try {
                // OpenAI compatible endpoint for Aliyun
                // User provided default: https://dashscope.aliyuncs.com/compatible-mode/v1
                // Rust command appends /chat/completions automatically to base_url
                let baseUrl = backend?.baseUrl || DEFAULT_ALIYUN_BASE_URL;

                // Safety check: if user configured a DashScope URL but forgot 'compatible-mode', fix it.
                // This prevents 404 errors when users reuse the file-transcription base URL.
                if (baseUrl.includes("dashscope.aliyuncs.com") && !baseUrl.includes("compatible-mode")) {
                    console.warn(`[${this.name}] Detected incorrect Base URL for Qwen3-ASR Flash. Switching to compatible-mode endpoint.`);
                    baseUrl = "https://dashscope.aliyuncs.com/compatible-mode/v1";
                }

                // STEP 1: Upload audio to temporary OSS storage so the REST call can
                // send a short-lived URL instead of embedding the audio in JSON.
                console.log(`[${this.name}] Uploading audio to OSS for Qwen3-ASR Flash...`);
                let ossUrl = "";
                try {
                    ossUrl = await invoke<string>("aliyun_upload_audio", {
                        audioBase64,
                        apiKey,
                        // DashScope temporary OSS URLs are bound to the model used
                        // to obtain the upload policy. The consuming model must match.
                        model: fileModelId
                    });
                    console.log(`[${this.name}] Upload successful`);
                } catch (uploadError) {
                    console.error(`[${this.name}] Upload failed:`, uploadError);
                    throw new Error(`阿里云上传失败: ${uploadError}`);
                }

                // STEP 2: Call Chat API with the OSS URL
                // We pass the URL string into 'audioBase64' argument, which goes into input_audio.data
                const text = await invoke<string>("transcribe_openai_chat", {
                    audioBase64: ossUrl,
                    apiKey,
                    baseUrl,
                    model: fileModelId,
                    language,
                });
                return { text };
            } catch (error) {
                console.error(`[${this.name}] OpenAI-compatible transcription failed`);
                throw new Error(`阿里云 (OpenAI兼容) 转录失败: ${error}`);
            }
        }

        console.log(`[${this.name}] Calling Aliyun file transcription, model: ${fileModelId}`);

        try {
            const text = await invoke<string>("aliyun_file_transcribe_ws", {
                audioBase64,
                config: {
                    api_key: apiKey,
                    model: fileModelId,
                }
            });

            return { text };
        } catch (error) {
            console.error(`[${this.name}] WS-File transcription failed`);
            throw new Error(`阿里云转录失败: ${error}`);
        }
    }

    async startRealtimeSession(
        onText: (text: string, isFinal: boolean) => void,
        config: TranscriptionConfig,
        callbacks?: {
            onError?: (error: any) => void;
            onDisconnect?: () => void;
        }
    ): Promise<RealtimeSession> {
        const backend = config.backends?.[config.activeBackendId] ?? config.backends?.["aliyun"];
        const apiKey = resolveApiKey(config);
        const modelId = backend?.selectedModelId;
        const language = resolveLanguage(config);
        if (!modelId) throw new Error("Model not configured.");

        if (!apiKey) {
            throw new Error("阿里云 API Key 未配置");
        }

        console.log(`[${this.name}] Starting OpenAI-compatible realtime session`);
        console.log(`[${this.name}] Model: ${modelId}`);

        // Listen for results from Rust — set up BEFORE initiating connection
        // to avoid missing early events
        let stopped = false;

        const unlisten = await listen<[string, boolean]>("aliyun-realtime-text", (event) => {
            if (stopped) return; // Discard events after session stopped
            const [text, isFinal] = event.payload;
            console.log(`[${this.name}] ✓ Text length: ${text.length} (isFinal: ${isFinal})`);
            onText(text, isFinal);
        });

        const unlistenError = await listen<string>("aliyun-realtime-error", (event) => {
            if (stopped) return;
            console.error(`[${this.name}] ✗ Backend error: ${event.payload}`);
            callbacks?.onError?.(event.payload);
        });

        const unlistenDisconnect = await listen<void>("aliyun-realtime-disconnect", () => {
            if (stopped) return;
            console.log(`[${this.name}] WS Disconnected`);
            callbacks?.onDisconnect?.();
        });

        // Start connection via Rust
        try {
            console.log(`[${this.name}] Invoking Rust aliyun_realtime_connect...`);
            await invoke("aliyun_realtime_connect", {
                config: {
                    api_key: apiKey,
                    model: modelId,
                    language,
                }
            });
            console.log(`[${this.name}] ✓ Rust connection initiated successfully`);
        } catch (error) {
            console.error(`[${this.name}] ✗ Failed to invoke Rust connection:`, error);
            throw new Error(`阿里云实时连接失败: ${error}`);
        }

        return {
            pushAudio: (_chunkBase64: string) => {
                // Audio chunks are automatically picked up by Rust bridge via 'audio-input-chunk' event
            },
            stop: async () => {
                try {
                    await invoke("aliyun_realtime_stop");
                    await new Promise(resolve => setTimeout(resolve, 900));
                } finally {
                    stopped = true;
                    unlisten();
                    unlistenError();
                    unlistenDisconnect();
                }
            }
        };
    }
}

export const aliyunProvider = new AliyunProvider();
