import { renderHook, act } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import {
    FINAL_INJECT_INPUT_SETTLE_MS,
    FINAL_PASTE_INPUT_SETTLE_MS,
    PASTE_COMPLETION_GRACE_MS,
    getAutoInputFinalSettleMs,
    useAutoInput,
} from "./useAutoInput";

describe("useAutoInput", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        (invoke as Mock).mockResolvedValue(undefined);
        (readText as Mock).mockResolvedValue("");
        (writeText as Mock).mockResolvedValue(undefined);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.clearAllMocks();
    });

    it("uses a longer final settle window for paste-style input", () => {
        expect(getAutoInputFinalSettleMs("paste")).toBe(FINAL_PASTE_INPUT_SETTLE_MS);
        expect(getAutoInputFinalSettleMs("paste_then_inject")).toBe(FINAL_PASTE_INPUT_SETTLE_MS);
        expect(getAutoInputFinalSettleMs("inject")).toBe(FINAL_INJECT_INPUT_SETTLE_MS);
    });

    it("keeps completion pending for the final paste settle window", async () => {
        const { result } = renderHook(() => useAutoInput());

        let inputPromise: Promise<void> | undefined;
        await act(async () => {
            inputPromise = result.current.runAutoInput("hello", "paste");
            await Promise.resolve();
        });

        // inputPromise should resolve immediately since paste completion grace is now asynchronous
        await inputPromise;

        let completed = false;
        const completionPromise = result.current.waitForAutoInputCompletion().then(() => {
            completed = true;
        });

        await act(async () => {
            await vi.advanceTimersByTimeAsync(FINAL_PASTE_INPUT_SETTLE_MS - 1);
        });
        expect(completed).toBe(false);

        await act(async () => {
            await vi.advanceTimersByTimeAsync(1);
        });
        await completionPromise;
        expect(completed).toBe(true);
    });

    it("restores the previous clipboard after a temporary paste", async () => {
        let clipboard = "user clipboard";
        (readText as Mock).mockImplementation(async () => clipboard);
        (writeText as Mock).mockImplementation(async (text: string) => {
            clipboard = text;
        });
        const { result } = renderHook(() => useAutoInput());

        await act(async () => {
            await result.current.runAutoInput("temporary transcription", "paste");
        });
        expect(clipboard).toBe("temporary transcription");

        await act(async () => {
            await vi.advanceTimersByTimeAsync(PASTE_COMPLETION_GRACE_MS);
        });
        expect(clipboard).toBe("user clipboard");
    });

    it("does not overwrite a clipboard changed after the paste", async () => {
        let clipboard = "original";
        (readText as Mock).mockImplementation(async () => clipboard);
        (writeText as Mock).mockImplementation(async (text: string) => {
            clipboard = text;
        });
        const { result } = renderHook(() => useAutoInput());

        await act(async () => {
            await result.current.runAutoInput("temporary", "paste");
        });
        clipboard = "new user value";

        await act(async () => {
            await vi.advanceTimersByTimeAsync(PASTE_COMPLETION_GRACE_MS);
        });
        expect(clipboard).toBe("new user value");
    });

    it("can retain an intentional final clipboard value", async () => {
        let clipboard = "original";
        (readText as Mock).mockImplementation(async () => clipboard);
        (writeText as Mock).mockImplementation(async (text: string) => {
            clipboard = text;
        });
        const { result } = renderHook(() => useAutoInput());

        await act(async () => {
            await result.current.runAutoInput("final transcription", "paste");
            result.current.retainClipboardContent();
            await writeText("final transcription");
            await vi.advanceTimersByTimeAsync(PASTE_COMPLETION_GRACE_MS);
        });
        expect(clipboard).toBe("final transcription");
    });
});
