// OpenAI audio transcription API:
// https://platform.openai.com/docs/guides/speech-to-text
import { invoke } from "@tauri-apps/api/core";
import { resolveApiKey, resolveBaseUrl, resolveLanguage, resolveModel, type TranscriptionConfig, type TranscriptionResult, type TranscriptionProvider } from "./types";

export class OpenAIProvider implements TranscriptionProvider {
    name = "OpenAI Whisper";

    async transcribe(audioBase64: string, config: TranscriptionConfig): Promise<TranscriptionResult> {
        console.log(`[${this.name}] Transcribing via Rust backend`);
        const apiKey = resolveApiKey(config);
        const resolvedBaseUrl = resolveBaseUrl(config);
        const model = resolveModel(config);
        const language = resolveLanguage(config);

        if (!model) {
            throw new Error("Model not selected. Please configure a model in settings.");
        }

        console.log(`[${this.name}] Model:`, model);

        // Call Rust backend for OpenAI transcription (better performance)
        const text = await invoke<string>("transcribe_openai", {
            audioBase64,
            apiKey,
            baseUrl: resolvedBaseUrl,
            model,
            language,
        });

        console.log(`[${this.name}] Result length:`, text.length);

        return {
            text,
            language: language,
        };
    }
}

export const openaiProvider = new OpenAIProvider();
