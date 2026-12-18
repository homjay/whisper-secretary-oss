import { invoke } from "@tauri-apps/api/core";
import { describe, expect, it, vi } from "vitest";
import { transcribe } from "./index";
import type { TranscriptionConfig } from "./types";

describe("provider routing", () => {
    it("allows an unauthenticated custom local OpenAI-compatible endpoint", async () => {
        vi.mocked(invoke).mockResolvedValue("local transcript");
        const config = {
            activeBackendId: "local",
            backends: {
                local: {
                    id: "local",
                    providerType: "custom",
                    name: "Local",
                    apiKey: "",
                    baseUrl: "http://127.0.0.1:8080/v1",
                    selectedModelId: "whisper-1",
                    models: { "whisper-1": {} },
                },
            },
        } as unknown as TranscriptionConfig;

        await expect(transcribe("UklGRg==", config)).resolves.toEqual({
            text: "local transcript",
            language: undefined,
        });
        expect(invoke).toHaveBeenCalledWith("transcribe_openai", expect.objectContaining({
            apiKey: "",
            baseUrl: "http://127.0.0.1:8080/v1",
        }));
    });
});
