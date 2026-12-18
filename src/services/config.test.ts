import { describe, expect, it } from "vitest";
import type { TranscriptionConfig } from "./providers/types";
import { mergeConfig } from "./config";

describe("configuration merging", () => {
    it("preserves polishing and extension settings when general settings are saved", () => {
        const existing = {
            polishing: {
                enabled: true,
                provider: "openai",
                apiKey: "plain-config-key",
                model: "gpt-5.2",
                prompt: "Polish",
            },
            historyEnabled: true,
        } as TranscriptionConfig;
        const updates = {
            activeBackendId: "openai",
            backends: {},
            shortcut: "Alt+Shift+R",
        } as unknown as TranscriptionConfig;

        const merged = mergeConfig(existing, updates);

        expect(merged.polishing).toEqual(existing.polishing);
        expect(merged.historyEnabled).toBe(true);
        expect(merged.shortcut).toBe("Alt+Shift+R");
    });
});
