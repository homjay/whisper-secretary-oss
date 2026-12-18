import { afterEach, describe, expect, it, vi } from "vitest";
import { polishText } from "./polishing";
import type { PolishingConfig } from "./providers/types";

describe("Gemini polishing", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("uses the official Gemini 3 Flash Preview model slug by default", async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ candidates: [{ content: { parts: [{ text: "polished" }] } }] }),
        });
        vi.stubGlobal("fetch", fetchMock);
        const config: PolishingConfig = {
            enabled: true,
            provider: "gemini",
            apiKey: "test-key",
            model: "",
            prompt: "Polish",
        };

        await expect(polishText("draft", config)).resolves.toBe("polished");
        expect(fetchMock).toHaveBeenCalledWith(
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent?key=test-key",
            expect.objectContaining({ method: "POST" }),
        );
    });
});
