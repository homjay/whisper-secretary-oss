import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { type TranscriptionConfig, type TranscriptionResult, type TranscriptionProvider, type RealtimeSession } from "./types";

// Volcengine Doubao ASR docs:
// Streaming: https://www.volcengine.com/docs/6561/1354869
// Flash file recognition: https://www.volcengine.com/docs/6561/1631584
export class DoubaoProvider implements TranscriptionProvider {
    name = "豆包 (火山引擎)";

    private normalizeLanguage(language?: string): string | undefined {
        const lang = language?.trim();
        if (!lang) return undefined;
        if (lang === "zh") return "zh-CN";
        if (lang === "en") return "en-US";
        return lang;
    }

    async transcribe(audioBase64: string, config: TranscriptionConfig): Promise<TranscriptionResult> {
        const backend = config.backends?.[config.activeBackendId] ?? config.backends?.["doubao"];
        const modelId = backend?.selectedModelId;
        if (!modelId) throw new Error("Model not configured.");
        const modelSettings = backend?.models?.[modelId] || {};

        // Prioritize model-specific settings
        const apiKey = modelSettings.apiKey || backend?.apiKey || "";
        const appId = modelSettings.appId || (backend as any)?.appId || "";
        const requestedResourceId = modelSettings.resourceId || modelId;
        const isLocalAudio = !/^https?:\/\//i.test(audioBase64);
        // Local recordings cannot use the standard URL-only endpoint. Route
        // them through the official flash endpoint instead of submitting an
        // invalid base64 payload to the standard/realtime resource.
        const resourceId = isLocalAudio && !requestedResourceId.includes("auc_turbo")
            ? "volc.bigasr.auc_turbo"
            : requestedResourceId;
        const modelName = resourceId.endsWith(".auc") || resourceId.includes("auc_turbo")
            ? "bigmodel"
            : (modelSettings.modelName || (resourceId.includes("seedasr") ? "seedasr" : "bigmodel"));
        const language = this.normalizeLanguage(modelSettings.language);

        if (!apiKey) {
            throw new Error("豆包 Access Token / API Key 未配置");
        }

        console.log(`[${this.name}] Calling Rust backend for transcription, resource: ${resourceId}, model: ${modelName}, lang: ${language ?? "auto"}`);

        try {
            // Use the Rust implementation which handles Gzip and binary protocol correctly
            const text = await invoke<string>("doubao_nostream_transcribe", {
                audioBase64,
                config: {
                    app_id: appId,
                    access_token: apiKey,
                    resource_id: resourceId,
                },
                modelName,
                language
            });

            return { text };
        } catch (error) {
            console.error(`[${this.name}] Rust backend transcription failed`);
            throw new Error(`豆包转录失败: ${error}`);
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
        const backend = config.backends?.[config.activeBackendId] ?? config.backends?.["doubao"];
        const modelId = backend?.selectedModelId;
        if (!modelId) throw new Error("Model not configured.");
        const modelSettings = backend?.models?.[modelId] || {};

        // 1. Prioritize model-specific settings
        const apiKey = modelSettings.apiKey || backend?.apiKey || ""; // Access Token
        const appId = modelSettings.appId || (backend as any)?.appId || ""; // App ID

        // 2. Resource ID: Config > modelId (built-in)
        const resourceId = modelSettings.resourceId || modelId;

        // 3. Model Name: Config > Built-in
        const modelName = modelSettings.modelName || (resourceId.includes("seedasr") ? "seedasr" : "bigmodel");
        const language = this.normalizeLanguage(modelSettings.language);

        if (!resourceId || resourceId === "") {
            throw new Error("Doubao Resource ID is missing for realtime.");
        }
        if (!apiKey) {
            throw new Error("豆包 Access Token / API Key 未配置");
        }

        console.log(`[${this.name}] Starting Rust-side realtime session, resource: ${resourceId}, model_name: ${modelName}, lang: ${language}`);

        // Listen for results from Rust — set up BEFORE initiating connection
        let stopped = false;

        const unlisten = await listen<[string, boolean]>("doubao-realtime-text", (event) => {
            if (stopped) return;
            const [text, isFinal] = event.payload;
            onText(text, isFinal);
        });

        const unlistenError = await listen<string>("doubao-realtime-error", (event) => {
            if (stopped) return;
            console.error(`[${this.name}] ✗ Backend error: ${event.payload}`);
            callbacks?.onError?.(event.payload);
        });

        const unlistenDisconnect = await listen<void>("doubao-realtime-disconnect", () => {
            if (stopped) return;
            console.log(`[${this.name}] WS Disconnected`);
            callbacks?.onDisconnect?.();
        });

        // Start connection via Rust
        await invoke("doubao_realtime_connect", {
            config: {
                app_id: appId,
                access_token: apiKey,
                resource_id: resourceId,
            },
            modelName: modelName,
            language: language
        });

        return {
            pushAudio: (_chunkBase64: string) => {
                // Audio chunks are automatically picked up by Rust bridge via 'audio-input-chunk' event
                // which is already emitted by AudioRecorder. No JS-side action needed here.
            },
            stop: async () => {
                try {
                    await invoke("doubao_realtime_stop");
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

export const doubaoProvider = new DoubaoProvider();
