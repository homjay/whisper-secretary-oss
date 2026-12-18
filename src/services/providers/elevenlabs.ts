// ElevenLabs Speech-to-Text APIs:
// REST: https://elevenlabs.io/docs/api-reference/speech-to-text/convert
// Realtime: https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime
import { resolveApiKey, resolveBaseUrl, resolveLanguage, resolveModel, base64ToArrayBuffer, type TranscriptionConfig, type TranscriptionResult, type TranscriptionProvider, type RealtimeSession } from "./types";
import { fetchWithTimeout, readBoundedResponseText } from "../http";

// Response type from ElevenLabs SDK (Standard)
interface ElevenLabsResponse {
    text: string;
    language_code?: string;
    language_probability?: number;
    transcription_id?: string;
    words?: Array<{
        text: string;
        start: number;
        end: number;
        type: string;
    }>;
}

export class ElevenLabsProvider implements TranscriptionProvider {
    name = "ElevenLabs";

    async transcribe(audioBase64: string, config: TranscriptionConfig): Promise<TranscriptionResult> {
        const apiKey = resolveApiKey(config);
        const language = resolveLanguage(config);
        const modelId = resolveModel(config);
        if (!modelId) throw new Error("Model not configured.");

        // If the user selected a realtime model but we are in REST fallback,
        // strip the suffix or map it to a valid REST model if needed.
        const restModelId = modelId.replace("_realtime", "");
        return this.transcribeRest(audioBase64, config, apiKey, language, restModelId);
    }

    private async transcribeRest(audioBase64: string, config: TranscriptionConfig, apiKey: string, language: string | undefined, modelId: string): Promise<TranscriptionResult> {
        const backend = config.backends?.[config.activeBackendId] ?? config.backends?.["elevenlabs"];
        // Ensure we use the modelId passed (which might have been cleaned of _realtime)
        const modelSettings = backend?.models?.[modelId];
        const audioBuffer = base64ToArrayBuffer(audioBase64);
        const audioBlob = new Blob([audioBuffer], { type: "audio/wav" });

        console.log(`[${this.name}] Transcribing audio (REST), model: ${modelId}, size:`, audioBuffer.byteLength, "bytes");

        try {
            const form = new FormData();
            form.append("file", audioBlob, "audio.wav");
            form.append("model_id", modelId);
            form.append("tag_audio_events", String(modelSettings?.tagAudioEvents ?? (backend?.models?.["default"]?.tagAudioEvents ?? false)));
            form.append("diarize", String(modelSettings?.diarize ?? (backend?.models?.["default"]?.diarize ?? false)));
            if (language) form.append("language_code", language);

            const baseUrl = (resolveBaseUrl(config) || "https://api.elevenlabs.io/v1").replace(/\/+$/, "");
            const response = await fetchWithTimeout(`${baseUrl}/speech-to-text`, {
                method: "POST",
                headers: { "xi-api-key": apiKey },
                body: form,
            }, 120_000);
            if (!response.ok) {
                const detail = await readBoundedResponseText(response).catch(() => "");
                throw new Error(`ElevenLabs REST transcription failed: HTTP ${response.status}${detail ? ` ${detail}` : ""}`);
            }
            const result = await response.json() as ElevenLabsResponse;
            return { text: result.text || "", language: result.language_code };
        } catch (error) {
            console.error(`[${this.name}] REST API failed`);
            throw error;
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
        const apiKey = resolveApiKey(config);
        const language = resolveLanguage(config);
        const modelId = resolveModel(config);
        if (!modelId) throw new Error("Model not configured for realtime session.");

        console.log(`[${this.name}] Initializing Realtime Session with model: ${modelId}...`);

        let token = "";
        try {
            // Correct ElevenLabs token endpoint for Scribe
            const tokenResp = await fetchWithTimeout("https://api.elevenlabs.io/v1/single-use-token/realtime_scribe", {
                method: "POST",
                headers: { "xi-api-key": apiKey }
            }, 20_000);
            if (tokenResp.ok) {
                const tokenData = await tokenResp.json();
                token = tokenData.token;
                console.log(`[${this.name}] Single-use token acquired`);
            } else {
                const detail = await readBoundedResponseText(tokenResp).catch(() => "");
                throw new Error(`ElevenLabs realtime token acquisition failed: HTTP ${tokenResp.status} ${detail}`);
            }
        } catch (e) {
            console.error(`[${this.name}] Token acquisition error:`, e);
            throw e;
        }

        const wsUrl = new URL("wss://api.elevenlabs.io/v1/speech-to-text/realtime");
        wsUrl.searchParams.append("token", token);

        wsUrl.searchParams.append("model_id", modelId);
        wsUrl.searchParams.append("audio_format", "pcm_16000");
        if (language) wsUrl.searchParams.append("language_code", language);
        // Ensure VAD is explicitly enabled in query params
        wsUrl.searchParams.append("commit_strategy", "vad");
        wsUrl.searchParams.append("vad_silence_threshold_secs", "1.5");

        const ws = new WebSocket(wsUrl.toString());

        let committedText = "";
        let currentPartial = "";
        let isSessionStarted = false;
        let intentionalClose = false;
        const pendingAudioChunks: string[] = [];

        const sendAudioChunk = (audioBase64: string, commit = false) => {
            ws.send(JSON.stringify({
                message_type: "input_audio_chunk",
                audio_base_64: audioBase64,
                sample_rate: 16_000,
                ...(commit ? { commit: true } : {}),
            }));
        };

        ws.onopen = () => {
            console.log(`[${this.name}] WS Connected`);
        };

        ws.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data);
                const type = data.message_type || data.type;

                // Robust text extraction
                let text = "";
                if (typeof data.text === "string") text = data.text;
                else if (data.partial_transcript_event?.transcript) text = data.partial_transcript_event.transcript;
                else if (data.committed_transcript_event?.transcript) text = data.committed_transcript_event.transcript;
                else if (data.final_transcript_event?.transcript) text = data.final_transcript_event.transcript;
                else if (data.user_transcription_event?.user_transcript) text = data.user_transcription_event.user_transcript;

                if (type === "session_started") {
                    console.log(`[${this.name}] Session Started:`, data.session_id);
                    isSessionStarted = true;
                    for (const chunk of pendingAudioChunks.splice(0)) sendAudioChunk(chunk);
                } else if (type === "partial_transcript") {
                    currentPartial = text;
                    const separator = shouldAddSpace(committedText, currentPartial) ? " " : "";
                    const fullText = committedText + (committedText && currentPartial ? separator : "") + currentPartial;
                    onText(fullText, false);
                } else if (type === "final_transcript" || type === "committed_transcript" || type === "committed_transcript_with_timestamps") {
                    if (text) {
                        const separator = shouldAddSpace(committedText, text) ? " " : "";
                        committedText += (committedText && text ? separator : "") + text;
                        currentPartial = "";
                        onText(committedText, true);
                    }
                } else if (new Set([
                    "error",
                    "auth_error",
                    "quota_exceeded",
                    "transcriber_error",
                    "input_error",
                    "commit_throttled",
                    "unaccepted_terms",
                    "rate_limited",
                    "queue_overflow",
                    "resource_exhausted",
                    "session_time_limit_exceeded",
                    "chunk_size_exceeded",
                    "insufficient_audio_activity",
                ]).has(type)) {
                    const detail = data.error ?? data;
                    console.error(`[${this.name}] Server Error (${type}):`, detail);
                    callbacks?.onError?.(detail);
                }
            } catch (e) {
                console.warn(`[${this.name}] WS Parse error`, e);
            }
        };

        ws.onerror = (e) => {
            console.error(`[${this.name}] WS Error`, e);
            callbacks?.onError?.(e);
        };
        ws.onclose = (e) => {
            console.log(`[${this.name}] WS Closed: ${e.code} ${e.reason}`);
            if (!intentionalClose) callbacks?.onDisconnect?.();
        };

        return {
            pushAudio: (chunkBase64: string) => {
                if (ws.readyState === WebSocket.OPEN && isSessionStarted) {
                    sendAudioChunk(chunkBase64);
                } else if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) {
                    pendingAudioChunks.push(chunkBase64);
                }
            },
            stop: async () => {
                intentionalClose = true;
                if (ws.readyState === WebSocket.OPEN) {
                    if (isSessionStarted) {
                        for (const chunk of pendingAudioChunks.splice(0)) sendAudioChunk(chunk);
                        sendAudioChunk("", true);
                    }
                    await new Promise(r => setTimeout(r, 900));
                    ws.close();
                } else if (ws.readyState === WebSocket.CONNECTING) {
                    pendingAudioChunks.length = 0;
                    ws.close();
                }
            }
        };
    }
}

// Helper for CJK smart spacing
function shouldAddSpace(prev: string, next: string): boolean {
    if (!prev || !next) return false;
    const lastChar = prev[prev.length - 1];
    const firstChar = next[0];

    // Regex for CJK characters (Chinese, Japanese, Korean)
    const cjkRegex = /[\u4E00-\u9FFF\u3040-\u30FF\u3400-\u4DBF\uF900-\uFAFF]/;

    // If either character is CJK, don't add space
    if (cjkRegex.test(lastChar) || cjkRegex.test(firstChar)) {
        return false;
    }
    return true;
}

export const elevenlabsProvider = new ElevenLabsProvider();
