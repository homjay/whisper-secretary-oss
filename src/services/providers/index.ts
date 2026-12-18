// Provider exports
export * from "./types";
export { ElevenLabsProvider, elevenlabsProvider } from "./elevenlabs";
export { OpenAIProvider, openaiProvider } from "./openai";
export { SiliconFlowProvider, siliconflowProvider } from "./siliconflow";
export { DoubaoProvider, doubaoProvider } from "./doubao";
export { AliyunProvider, aliyunProvider } from "./aliyun";
export { QwenProvider, qwenProvider } from "./qwen";

// Config exports - using Tauri Store for persistent storage
export { loadConfig, mergeConfig, saveConfig } from "../config";

import type { TranscriptionProvider, TranscriptionConfig, TranscriptionResult, ProviderType } from "./types";
import { resolveApiKey } from "./types";
import { elevenlabsProvider } from "./elevenlabs";
import { openaiProvider } from "./openai";
import { siliconflowProvider } from "./siliconflow";
import { doubaoProvider } from "./doubao";
import { aliyunProvider } from "./aliyun";
import { qwenProvider } from "./qwen";

// Get provider by type
export function getProvider(type: ProviderType): TranscriptionProvider {
    switch (type) {
        case "elevenlabs":
            return elevenlabsProvider;
        case "openai":
            return openaiProvider;
        case "siliconflow":
            return siliconflowProvider;
        case "doubao":
            return doubaoProvider;
        case "aliyun":
            return aliyunProvider;
        case "qwen":
            return qwenProvider;
        default:
            throw new Error(`Unknown provider: ${type}`);
    }
}

function resolveProviderType(config: TranscriptionConfig): ProviderType | undefined {
    let backend = config.backends?.[config.activeBackendId];
    if (!backend && config.backends) {
        backend = Object.values(config.backends)[0];
    }
    const providerType = backend?.providerType;
    if (providerType) return providerType;
    // Legacy fallback for older configs
    return (config as any).provider as ProviderType | undefined;
}

// Main transcription function
export async function transcribe(
    audioBase64: string,
    config: TranscriptionConfig
): Promise<TranscriptionResult> {
    const providerType = resolveProviderType(config);
    if (!providerType) {
        throw new Error(`Provider type not found`);
    }
    const apiKey = resolveApiKey(config);
    const allowsAnonymousLocalEndpoint = providerType === "custom" || providerType === "qwen";
    if (!apiKey && !allowsAnonymousLocalEndpoint) {
        throw new Error("API key is required");
    }

    // Treat 'custom' providers as OpenAI-compatible
    const effectiveProviderType = providerType === "custom" ? "openai" : providerType;
    const provider = getProvider(effectiveProviderType);
    console.log(`[Transcription] Using provider: ${provider.name} (Effective type: ${effectiveProviderType})`);

    return provider.transcribe(audioBase64, {
        ...config,
        apiKey,
    });
}
