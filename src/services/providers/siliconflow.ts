// SiliconFlow audio transcription API:
// https://docs.siliconflow.com/en/api-reference/audio/create-audio-transcriptions
import { invoke } from "@tauri-apps/api/core";
import { resolveApiKey, resolveModel, resolveBaseUrl, resolveLanguage, type TranscriptionConfig, type TranscriptionResult, type TranscriptionProvider } from "./types";

import { DEFAULT_SILICONFLOW_BASE_URL } from "./constants";

export class SiliconFlowProvider implements TranscriptionProvider {
    name = "SiliconFlow";

    async transcribe(audioBase64: string, config: TranscriptionConfig): Promise<TranscriptionResult> {
        console.log(`[${this.name}] Transcribing via Rust backend (OpenAI compatible)`);
        const model = resolveModel(config);
        if (!model) throw new Error("Model not configured.");
        console.log(`[${this.name}] Model:`, model);

        // Use configured base URL or fallback to SiliconFlow default
        const baseUrl = resolveBaseUrl(config) || DEFAULT_SILICONFLOW_BASE_URL;
        const language = resolveLanguage(config);

        const apiKey = resolveApiKey(config);

        const text = await invoke<string>("transcribe_openai", {
            audioBase64,
            apiKey: apiKey || "",
            baseUrl,
            model,
            language,
        });

        console.log(`[${this.name}] Result length:`, text.length);

        return {
            text,
            language: language || undefined,
        };
    }

}

export const siliconflowProvider = new SiliconFlowProvider();
