
import { resolveApiKey, resolveBaseUrl, resolveModel, type TranscriptionConfig, type TranscriptionResult, type TranscriptionProvider } from "./types";
import { invoke } from "@tauri-apps/api/core";
import { DEFAULT_QWEN_BASE_URL } from "./constants";

export class QwenProvider implements TranscriptionProvider {
    name = "Qwen ASR (Local)";

    async transcribe(audioBase64: string, config: TranscriptionConfig): Promise<TranscriptionResult> {
        const apiKey = resolveApiKey(config) || "EMPTY";
        const baseUrl = resolveBaseUrl(config) || DEFAULT_QWEN_BASE_URL;
        const model = resolveModel(config);
        if (!model) throw new Error("Model not configured.");

        console.log(`[${this.name}] Transcribing audio via Local API (OpenAI compatible)`);
        console.log(`[${this.name}] URL: ${baseUrl}, Model: ${model}`);

        // Use the Rust backend's OpenAI transcription command for performance and handling multipart
        // It's already implemented and generic enough.
        try {
            const text = await invoke<string>("transcribe_openai", {
                audioBase64,
                apiKey,
                baseUrl,
                model,
            });

            return { text };
        } catch (error) {
            console.error(`[${this.name}] Local API failed:`, error);
            throw error;
        }
    }
}

export const qwenProvider = new QwenProvider();
