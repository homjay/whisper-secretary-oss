import { act, renderHook } from "@testing-library/react";
import { listen } from "@tauri-apps/api/event";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { useRealtimeTranscription } from "./useRealtimeTranscription";

const providerMocks = vi.hoisted(() => ({
    getProvider: vi.fn(),
}));

const storeMocks = vi.hoisted(() => ({
    load: vi.fn(),
}));

vi.mock("../services/providers", () => ({
    getProvider: providerMocks.getProvider,
}));

vi.mock("@tauri-apps/plugin-store", () => ({
    Store: class Store {},
    load: storeMocks.load,
}));

const realtimeConfig = {
    activeBackendId: "elevenlabs",
    backends: {
        elevenlabs: {
            id: "elevenlabs",
            providerType: "elevenlabs",
            name: "ElevenLabs",
            apiKey: "test",
            selectedModelId: "scribe_v2_realtime",
            models: {},
        },
    },
    autoInputMethod: "inject",
} as any;

describe("useRealtimeTranscription lifecycle", () => {
    const store = {
        set: vi.fn(),
        save: vi.fn(),
        has: vi.fn(),
        delete: vi.fn(),
    };

    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        store.set.mockResolvedValue(undefined);
        store.save.mockResolvedValue(undefined);
        store.has.mockResolvedValue(false);
        store.delete.mockResolvedValue(undefined);
        storeMocks.load.mockResolvedValue(store);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("does not reconnect when a normal stop emits disconnect", async () => {
        let callbacks: any;
        let onText: ((text: string, isFinal: boolean) => void) | undefined;
        const setLastTranscription = vi.fn();
        const unlisten = vi.fn();
        const session = {
            pushAudio: vi.fn(),
            stop: vi.fn(async () => {
                onText?.("final transcript", true);
                callbacks?.onDisconnect?.();
            }),
        };
        const startRealtimeSession = vi.fn(async (nextOnText, _config, nextCallbacks) => {
            onText = nextOnText;
            callbacks = nextCallbacks;
            return session;
        });
        providerMocks.getProvider.mockReturnValue({ startRealtimeSession });
        (listen as Mock).mockResolvedValue(unlisten);

        const { result, unmount } = renderHook(() => useRealtimeTranscription({
            setLastTranscription,
            runAutoInput: vi.fn(),
            realtimeAutoInputMethod: () => "inject",
            autoInput: false,
        }));

        await act(async () => {
            await result.current.startRealtimeSessionContext(realtimeConfig);
        });
        await act(async () => {
            expect(await result.current.cleanupRealtime()).toBe(true);
            await vi.advanceTimersByTimeAsync(5_000);
        });

        expect(startRealtimeSession).toHaveBeenCalledTimes(1);
        expect(unlisten).toHaveBeenCalledTimes(1);
        expect(setLastTranscription).toHaveBeenCalledWith("final transcript");
        unmount();
    });

    it("cleans listeners and still resolves cleanup when provider stop fails", async () => {
        const unlisten = vi.fn();
        const session = {
            pushAudio: vi.fn(),
            stop: vi.fn().mockRejectedValue(new Error("stop failed")),
        };
        providerMocks.getProvider.mockReturnValue({
            startRealtimeSession: vi.fn().mockResolvedValue(session),
        });
        (listen as Mock).mockResolvedValue(unlisten);

        const { result, unmount } = renderHook(() => useRealtimeTranscription({
            setLastTranscription: vi.fn(),
            runAutoInput: vi.fn(),
            realtimeAutoInputMethod: () => "inject",
            autoInput: false,
        }));
        await act(async () => {
            await result.current.startRealtimeSessionContext(realtimeConfig);
        });

        await expect(result.current.cleanupRealtime()).resolves.toBe(true);
        expect(unlisten).toHaveBeenCalledTimes(1);
        unmount();
    });

    it("removes the previous audio listener before reconnecting", async () => {
        let callbacks: any;
        const firstUnlisten = vi.fn();
        const secondUnlisten = vi.fn();
        const session = { pushAudio: vi.fn(), stop: vi.fn().mockResolvedValue(undefined) };
        const startRealtimeSession = vi.fn(async (_onText, _config, nextCallbacks) => {
            callbacks = nextCallbacks;
            return session;
        });
        providerMocks.getProvider.mockReturnValue({ startRealtimeSession });
        (listen as Mock)
            .mockResolvedValueOnce(firstUnlisten)
            .mockResolvedValueOnce(secondUnlisten);

        const { result, unmount } = renderHook(() => useRealtimeTranscription({
            setLastTranscription: vi.fn(),
            runAutoInput: vi.fn(),
            realtimeAutoInputMethod: () => "inject",
            autoInput: false,
        }));
        await act(async () => {
            await result.current.startRealtimeSessionContext(realtimeConfig);
            callbacks.onDisconnect();
            await vi.advanceTimersByTimeAsync(1_000);
        });

        expect(startRealtimeSession).toHaveBeenCalledTimes(2);
        expect(firstUnlisten).toHaveBeenCalledTimes(1);
        await result.current.cleanupRealtime(true);
        expect(secondUnlisten).toHaveBeenCalledTimes(1);
        unmount();
    });

    it("cancels a debounced pending transcript before it can be persisted", async () => {
        let onText: ((text: string, isFinal: boolean) => void) | undefined;
        const session = { pushAudio: vi.fn(), stop: vi.fn().mockResolvedValue(undefined) };
        providerMocks.getProvider.mockReturnValue({
            startRealtimeSession: vi.fn(async (nextOnText) => {
                onText = nextOnText;
                return session;
            }),
        });
        (listen as Mock).mockResolvedValue(vi.fn());

        const { result, unmount } = renderHook(() => useRealtimeTranscription({
            setLastTranscription: vi.fn(),
            runAutoInput: vi.fn(),
            realtimeAutoInputMethod: () => "inject",
            autoInput: false,
        }));
        await act(async () => {
            await Promise.resolve();
            await result.current.startRealtimeSessionContext(realtimeConfig);
            onText?.("recoverable text", false);
            await result.current.clearPendingTranscript();
            await vi.advanceTimersByTimeAsync(1_500);
        });

        expect(store.set).not.toHaveBeenCalled();
        unmount();
    });
});
