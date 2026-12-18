import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { DoubaoProvider } from "./doubao";
import type { TranscriptionConfig } from "./types";

function makeConfig(modelId: string, language?: string): TranscriptionConfig {
    return {
        activeBackendId: "doubao",
        language: "zh",
        backends: {
            doubao: {
                id: "doubao",
                providerType: "doubao",
                name: "Doubao",
                apiKey: "test-key",
                selectedModelId: modelId,
                models: { [modelId]: { language } },
            },
        },
    } as unknown as TranscriptionConfig;
}

describe("DoubaoProvider batch routing", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        (invoke as Mock).mockResolvedValue("transcribed");
    });

    it("routes local audio away from URL-only standard/realtime resources", async () => {
        const provider = new DoubaoProvider();
        await provider.transcribe("base64-audio", makeConfig("volc.seedasr.auc"));

        expect(invoke).toHaveBeenCalledWith("doubao_nostream_transcribe", expect.objectContaining({
            config: expect.objectContaining({ resource_id: "volc.bigasr.auc_turbo" }),
            modelName: "bigmodel",
            language: undefined,
        }));
    });

    it("does not force Chinese when language is unset", async () => {
        const provider = new DoubaoProvider();
        await provider.transcribe("base64-audio", makeConfig("volc.bigasr.auc_turbo"));
        expect(invoke).toHaveBeenCalledWith("doubao_nostream_transcribe", expect.objectContaining({
            language: undefined,
        }));
    });
});
