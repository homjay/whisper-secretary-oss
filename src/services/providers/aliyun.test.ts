import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { AliyunProvider } from "./aliyun";
import type { TranscriptionConfig } from "./types";

const config = {
    activeBackendId: "aliyun",
    backends: {
        aliyun: {
            id: "aliyun",
            providerType: "aliyun",
            name: "Aliyun",
            apiKey: "test-key",
            selectedModelId: "qwen3-asr-flash",
            models: {},
        },
    },
} as unknown as TranscriptionConfig;

describe("AliyunProvider", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        (invoke as Mock).mockImplementation(async (command: string) => {
            if (command === "aliyun_upload_audio") return "oss://temporary/audio.wav";
            if (command === "transcribe_openai_chat") return "transcribed text";
            throw new Error(`Unexpected command: ${command}`);
        });
    });

    it("uses the consuming Qwen ASR model when obtaining an OSS upload policy", async () => {
        const provider = new AliyunProvider();

        await expect(provider.transcribe("audio-base64", config)).resolves.toEqual({
            text: "transcribed text",
        });

        expect(invoke).toHaveBeenNthCalledWith(1, "aliyun_upload_audio", {
            audioBase64: "audio-base64",
            apiKey: "test-key",
            model: "qwen3-asr-flash",
        });
        expect(invoke).toHaveBeenNthCalledWith(2, "transcribe_openai_chat", {
            audioBase64: "oss://temporary/audio.wav",
            apiKey: "test-key",
            baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
            model: "qwen3-asr-flash",
            language: undefined,
        });
    });

    it("maps the realtime model to the official file-capable Flash model", async () => {
        const provider = new AliyunProvider();
        const realtimeConfig = structuredClone(config) as TranscriptionConfig;
        realtimeConfig.backends.aliyun.selectedModelId = "qwen3-asr-flash-realtime";

        await provider.transcribe("audio-base64", realtimeConfig);

        expect(invoke).toHaveBeenNthCalledWith(1, "aliyun_upload_audio", expect.objectContaining({
            model: "qwen3-asr-flash",
        }));
        expect(invoke).toHaveBeenNthCalledWith(2, "transcribe_openai_chat", expect.objectContaining({
            model: "qwen3-asr-flash",
        }));
    });
});
