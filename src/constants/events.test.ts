import { describe, it, expect } from "vitest";
import { EVENTS } from "./events";

describe("events.ts", () => {
    it("should contain correct core recording events", () => {
        expect(EVENTS.RECORDING_STARTED).toBe("recording-started");
        expect(EVENTS.RECORDING_STOPPED).toBe("recording-stopped");
        expect(EVENTS.RECORDING_IDLE).toBe("recording-idle");
        expect((EVENTS as any).RECORDING_ERROR).toBeUndefined(); // It doesn't exist
    });

    it("should contain correct realtime events", () => {
        expect(EVENTS.REALTIME_TRANSCRIPT).toBe("realtime-transcript");
        expect(EVENTS.AUDIO_INPUT_CHUNK).toBe("audio-input-chunk");
    });
});
