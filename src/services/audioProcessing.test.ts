import { describe, expect, it } from "vitest";
import { encodeWavChunks, getUploadWavChunkOptions } from "./audioProcessing";

function makeAudioBuffer(channels: Float32Array[], sampleRate: number): AudioBuffer {
    return {
        numberOfChannels: channels.length,
        sampleRate,
        length: channels[0]?.length ?? 0,
        duration: (channels[0]?.length ?? 0) / sampleRate,
        getChannelData: (channel: number) => channels[channel],
    } as AudioBuffer;
}

describe("encodeWavChunks", () => {
    it("downsamples multi-channel audio to 16 kHz mono PCM", () => {
        const left = new Float32Array(48_000).fill(0.25);
        const right = new Float32Array(48_000).fill(-0.25);
        const [wav] = encodeWavChunks(makeAudioBuffer([left, right], 48_000), {
            targetSampleRate: 16_000,
        });
        const view = new DataView(wav);

        expect(view.getUint16(22, true)).toBe(1);
        expect(view.getUint32(24, true)).toBe(16_000);
        expect(view.getUint32(28, true)).toBe(32_000);
        expect(view.getUint32(40, true)).toBe(32_000);
        expect(wav.byteLength).toBe(32_044);
    });

    it("splits audio on the configured duration boundary", () => {
        const samples = new Float32Array(25).fill(0.5);
        const chunks = encodeWavChunks(makeAudioBuffer([samples], 10), {
            targetSampleRate: 10,
            maxChunkSeconds: 1,
        });

        expect(chunks).toHaveLength(3);
        expect(chunks.map((chunk) => new DataView(chunk).getUint32(40, true))).toEqual([20, 20, 10]);
    });

    it("splits PCM WAV output below a configured byte boundary", () => {
        const chunks = encodeWavChunks(makeAudioBuffer([new Float32Array(25)], 10), {
            targetSampleRate: 10,
            maxChunkBytes: 64,
        });

        expect(chunks.map((chunk) => chunk.byteLength)).toEqual([64, 64, 54]);
        expect(chunks.every((chunk) => chunk.byteLength <= 64)).toBe(true);
    });

    it("uses provider-specific upload limits", () => {
        expect(getUploadWavChunkOptions("openai", "whisper-1")).toEqual({
            targetSampleRate: 16_000,
            maxChunkBytes: 24 * 1024 * 1024,
        });
        expect(getUploadWavChunkOptions("aliyun", "qwen3-asr-flash-realtime")).toEqual({
            targetSampleRate: 16_000,
            maxChunkBytes: 9 * 1024 * 1024,
            maxChunkSeconds: 240,
        });
        expect(getUploadWavChunkOptions("elevenlabs", "scribe_v2")).toBeUndefined();
    });
});
