export type ProviderType = "openai" | "elevenlabs" | "siliconflow" | "doubao" | "aliyun" | "qwen" | "custom";

export interface ModelSettings {
    language?: string;
    tagAudioEvents?: boolean;
    diarize?: boolean;
    // Doubao specific
    appId?: string;
    apiKey?: string;
    resourceId?: string;
    modelName?: string; // Maps to model_name in payload
    useRealtime?: boolean; // Explicit flag for real-time/streaming mode
    [key: string]: any;
}

export interface BackendSettings {
    id: string; // "openai", "siliconflow", "elevenlabs", or custom UUID
    providerType: ProviderType;
    name: string; // Display name
    apiKey: string;
    baseUrl?: string;
    selectedModelId: string;
    // customModels: string[]; // removed in favor of models keys
    models: Record<string, ModelSettings>;
}

export interface TranscriptionConfig {
    activeBackendId: string;
    backends: Record<string, BackendSettings>;

    // Global App settings
    enableGlobalShortcut: boolean;
    disableSystemNotifications?: boolean; // New: Default true (if undefined)
    shortcut: string;
    autoCopyToClipboard: boolean;
    autoInput: boolean;
    autoInputMethod: "inject" | "paste" | "paste_then_inject";
    miniFollowInput: boolean; // Mini recorder follows cursor
    minimizeWindowOnRecord: boolean; // Minimize main window while recording
    restoreFocusAfterShortcut: boolean;
    autoStopOnSilence: boolean; // Auto stop on silence
    autoStopSilenceSeconds: number; // Silence duration to trigger auto stop
    skipShortRecordings: boolean; // Skip recordings shorter than min duration
    minRecordingDuration: number; // Minimum recording duration in seconds
    skipSilentRecordings: boolean; // Skip recordings that are too quiet
    silenceThreshold: number; // Volume threshold for silence (0-1)
    preferredDevice?: string; // Preferred microphone device name
    systemVolumeBehavior: "none" | "mute" | "lower"; // System volume behavior during recording
    systemVolumeLowerLevel: number; // Volume level when lowering (0-100)
    language: "zh" | "en"; // UI language: Chinese (zh) or English (en)
    theme?: "auto" | "light" | "dark"; // UI theme
    historyEnabled?: boolean; // Persist completed transcripts locally (opt-in)
    historySaveAudio?: boolean; // Persist raw WAV alongside text history
    historyRetentionDays?: number; // Remove history older than this many days

    // Legacy fields for backward compatibility (during migration)
    model?: string;
    provider?: string;
    apiKey?: string;
    baseUrl?: string;
    settingsByModel?: Record<string, ModelSettings>;
    apiKeysByModel?: Record<string, string>;
    customProviders?: any[];

    // AI Text Polishing & Prompt Templates
    polishing?: PolishingConfig;
    templates: PromptTemplate[];
    activeTemplateId: string;
}

export interface PromptTemplate {
    id: string;
    name: string;
    prompt: string;
    mode: "replace" | "append" | "prepend";
    category?: string;
}

export interface PolishingConfig {
    enabled: boolean;
    provider: "openai" | "gemini" | "custom";
    apiKey: string;
    model: string;
    baseUrl?: string;
    prompt: string; // Default system prompt if no template selected
}

export interface TranscriptionResult {
    text: string;
    language?: string;
    segments?: any[];
}

export interface RealtimeSession {
    pushAudio(chunkBase64: string): void;
    stop(): Promise<void>;
}

export interface TranscriptionProvider {
    name: string;
    transcribe(audioBase64: string, config: TranscriptionConfig, model?: string): Promise<TranscriptionResult>;
    startRealtimeSession?(
        onText: (text: string, isFinal: boolean) => void,
        config: TranscriptionConfig,
        callbacks?: {
            onError?: (error: any) => void;
            onDisconnect?: () => void;
        }
    ): Promise<RealtimeSession>;
}

export function resolveApiKey(config: TranscriptionConfig): string {
    const backend = config.backends[config.activeBackendId];
    if (!backend) return "";
    const modelSettings = backend.models?.[backend.selectedModelId];
    return (modelSettings?.apiKey || backend.apiKey || config.apiKey || "").trim();
}

export function resolveBaseUrl(config: TranscriptionConfig): string | undefined {
    const backend = config.backends[config.activeBackendId];
    if (!backend) return undefined;
    const baseUrl = backend.baseUrl?.trim();
    return baseUrl || undefined;
}

export function resolveLanguage(config: TranscriptionConfig): string | undefined {
    const backend = config.backends[config.activeBackendId];
    if (!backend) return undefined;
    const modelSettings = backend.models?.[backend.selectedModelId];
    const language = modelSettings?.language?.trim();
    return language || undefined;
}

export function resolveProviderType(config: TranscriptionConfig): ProviderType | undefined {
    const backend = config.backends[config.activeBackendId];
    return backend?.providerType;
}

export function resolveModel(config: TranscriptionConfig): string | undefined {
    const backend = config.backends[config.activeBackendId];
    const model = backend?.selectedModelId?.trim();
    return model || undefined;
}

export function base64ToArrayBuffer(base64: string): ArrayBuffer {
    const binaryString = window.atob(base64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
        bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer;
}
