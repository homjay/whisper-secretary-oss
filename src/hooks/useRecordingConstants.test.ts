import { describe, it, expect } from "vitest";
import { DEFAULT_AUTO_STOP_SECONDS, AUTO_STOP_CHECK_MS, DEFAULT_SILENCE_THRESHOLD } from "./useRecordingConstants";

describe("useRecordingConstants.ts", () => {
    it("should have valid default values", () => {
        expect(DEFAULT_AUTO_STOP_SECONDS).toBe(3);
        expect(AUTO_STOP_CHECK_MS).toBe(200);
        expect(DEFAULT_SILENCE_THRESHOLD).toBe(0.15);
    });
});
