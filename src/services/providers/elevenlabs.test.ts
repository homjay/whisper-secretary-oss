import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ElevenLabsProvider } from "./elevenlabs";
import type { TranscriptionConfig } from "./types";

class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    static instances: FakeWebSocket[] = [];

    readonly url: string;
    readyState = FakeWebSocket.CONNECTING;
    sent: string[] = [];
    onopen: ((event: Event) => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    onclose: ((event: CloseEvent) => void) | null = null;

    constructor(url: string) {
        this.url = url;
        FakeWebSocket.instances.push(this);
    }

    send(data: string) { this.sent.push(data); }
    close() {
        this.readyState = FakeWebSocket.CLOSED;
        this.onclose?.({ code: 1000, reason: "client close" } as CloseEvent);
    }
    open() {
        this.readyState = FakeWebSocket.OPEN;
        this.onopen?.(new Event("open"));
    }
    message(data: unknown) {
        this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent);
    }
}

const config = {
    activeBackendId: "elevenlabs",
    backends: {
        elevenlabs: {
            id: "elevenlabs",
            providerType: "elevenlabs",
            name: "ElevenLabs",
            apiKey: "secret",
            selectedModelId: "scribe_v2_realtime",
            models: { scribe_v2_realtime: { language: "en" } },
        },
    },
} as unknown as TranscriptionConfig;

describe("ElevenLabs realtime protocol", () => {
    beforeEach(() => {
        FakeWebSocket.instances = [];
        vi.stubGlobal("WebSocket", FakeWebSocket);
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ token: "single-use" }),
        }));
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it("buffers pre-session audio and sends sample_rate in every audio event", async () => {
        const provider = new ElevenLabsProvider();
        const session = await provider.startRealtimeSession(vi.fn(), config);
        const ws = FakeWebSocket.instances[0];
        expect(ws.url).toContain("language_code=en");
        expect(ws.url).not.toContain("sample_rate=");

        session.pushAudio("before-ready");
        expect(ws.sent).toEqual([]);
        ws.open();
        ws.message({ message_type: "session_started", session_id: "1" });

        expect(JSON.parse(ws.sent[0])).toEqual({
            message_type: "input_audio_chunk",
            audio_base_64: "before-ready",
            sample_rate: 16_000,
        });
    });

    it("uses the browser-safe multipart REST API without the Node SDK", async () => {
        const restConfig = structuredClone(config);
        restConfig.backends.elevenlabs.selectedModelId = "scribe_v2";
        restConfig.backends.elevenlabs.models = {
            scribe_v2: { language: "en", tagAudioEvents: true, diarize: false },
        };
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ text: "hello", language_code: "en" }),
        });
        vi.stubGlobal("fetch", fetchMock);

        const result = await new ElevenLabsProvider().transcribe("UklGRg==", restConfig);

        expect(result).toEqual({ text: "hello", language: "en" });
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe("https://api.elevenlabs.io/v1/speech-to-text");
        expect(init.headers).toEqual({ "xi-api-key": "secret" });
        const form = init.body as FormData;
        expect(form.get("model_id")).toBe("scribe_v2");
        expect(form.get("language_code")).toBe("en");
        expect(form.get("tag_audio_events")).toBe("true");
        expect(form.get("diarize")).toBe("false");
    });

    it("surfaces named error events and does not reconnect after an intentional close", async () => {
        vi.useFakeTimers();
        const onError = vi.fn();
        const onDisconnect = vi.fn();
        const provider = new ElevenLabsProvider();
        const session = await provider.startRealtimeSession(vi.fn(), config, { onError, onDisconnect });
        const ws = FakeWebSocket.instances[0];
        ws.open();
        ws.message({ message_type: "session_started", session_id: "1" });
        ws.message({ message_type: "rate_limited", error: "slow down" });
        expect(onError).toHaveBeenCalledWith("slow down");

        const stopping = session.stop();
        await vi.advanceTimersByTimeAsync(900);
        await stopping;
        expect(JSON.parse(ws.sent[ws.sent.length - 1])).toEqual({
            message_type: "input_audio_chunk",
            audio_base_64: "",
            sample_rate: 16_000,
            commit: true,
        });
        expect(onDisconnect).not.toHaveBeenCalled();
    });
});
