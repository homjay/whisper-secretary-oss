import { act, renderHook, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { EVENTS } from "../constants/events";
import { useRecording } from "./useRecording";

const mocks = vi.hoisted(() => ({
    loadConfig: vi.fn(),
    transcribe: vi.fn(),
    polishText: vi.fn(),
    addHistoryEntry: vi.fn(),
    cleanupRealtime: vi.fn(),
    startRealtimeSessionContext: vi.fn(),
    clearRealtimeCaches: vi.fn(),
    getRealtimeTranscripts: vi.fn(),
    clearPendingTranscript: vi.fn(),
    runAutoInput: vi.fn(),
    resetAutoInputSession: vi.fn(),
    invalidateStaleQueue: vi.fn(),
    waitForAutoInputIdle: vi.fn(),
    waitForAutoInputCompletion: vi.fn(),
    retainClipboardContent: vi.fn(),
    typedLengthRef: { current: 0 },
}));

vi.mock("../services/providers", () => ({
    loadConfig: mocks.loadConfig,
    transcribe: mocks.transcribe,
}));

vi.mock("../services/polishing", () => ({ polishText: mocks.polishText }));
vi.mock("../services/history", () => ({ addHistoryEntry: mocks.addHistoryEntry }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock("@tauri-apps/plugin-notification", () => ({ sendNotification: vi.fn() }));
vi.mock("./useGlobalShortcut", () => ({ useGlobalShortcut: vi.fn() }));
vi.mock("./useAutoInput", () => ({
    useAutoInput: () => ({
        runAutoInput: mocks.runAutoInput,
        resetAutoInputSession: mocks.resetAutoInputSession,
        invalidateStaleQueue: mocks.invalidateStaleQueue,
        waitForAutoInputIdle: mocks.waitForAutoInputIdle,
        waitForAutoInputCompletion: mocks.waitForAutoInputCompletion,
        realtimeAutoInputMethod: (method?: string) => method || "inject",
        retainClipboardContent: mocks.retainClipboardContent,
    }),
}));
vi.mock("./useRealtimeTranscription", () => ({
    useRealtimeTranscription: () => ({
        startRealtimeSessionContext: mocks.startRealtimeSessionContext,
        cleanupRealtime: mocks.cleanupRealtime,
        clearRealtimeCaches: mocks.clearRealtimeCaches,
        getRealtimeTranscripts: mocks.getRealtimeTranscripts,
        typedLengthRef: mocks.typedLengthRef,
        clearPendingTranscript: mocks.clearPendingTranscript,
    }),
}));

const config = {
    activeBackendId: "openai",
    backends: {
        openai: {
            id: "openai",
            providerType: "openai",
            name: "OpenAI",
            apiKey: "test-key",
            selectedModelId: "whisper-1",
            models: {},
        },
    },
    autoInputMethod: "inject",
    templates: [],
    activeTemplateId: "default",
} as any;

describe("useRecording operation lifecycle", () => {
    const handlers = new Map<string, (event: any) => void>();
    const invokedCommands: string[] = [];

    beforeEach(() => {
        vi.clearAllMocks();
        handlers.clear();
        invokedCommands.length = 0;
        mocks.typedLengthRef.current = 0;
        mocks.loadConfig.mockResolvedValue(config);
        mocks.startRealtimeSessionContext.mockResolvedValue(undefined);
        mocks.cleanupRealtime.mockResolvedValue(false);
        mocks.clearPendingTranscript.mockResolvedValue(undefined);
        mocks.waitForAutoInputIdle.mockResolvedValue(undefined);
        mocks.waitForAutoInputCompletion.mockResolvedValue(undefined);
        mocks.getRealtimeTranscripts.mockReturnValue({ active: "cached", committed: "cached", providerType: "elevenlabs" });
        mocks.addHistoryEntry.mockResolvedValue(undefined);
        (listen as Mock).mockImplementation(async (event: string, handler: (event: any) => void) => {
            handlers.set(event, handler);
            return vi.fn();
        });
        (invoke as Mock).mockImplementation(async (command: string) => {
            invokedCommands.push(command);
            if (command === "stop_recording") return "audio-base64";
            if (command === "get_recording_duration") return 0;
            return undefined;
        });
        (writeText as Mock).mockResolvedValue(undefined);
    });

    const enterRecording = async () => {
        await waitFor(() => expect(handlers.has(EVENTS.RECORDING_STARTED)).toBe(true));
        await act(async () => {
            handlers.get(EVENTS.RECORDING_STARTED)?.({ payload: undefined });
        });
    };

    it("discards a transcription that resolves after a Mini force-cancel request", async () => {
        let resolveTranscription!: (value: { text: string }) => void;
        mocks.transcribe.mockImplementation(() => new Promise((resolve) => {
            resolveTranscription = resolve;
        }));
        const onComplete = vi.fn();
        const { result } = renderHook(() => useRecording({
            autoCopyToClipboard: true,
            autoInput: true,
            onTranscriptionComplete: onComplete,
        }));

        await act(async () => {
            await result.current.startRecording();
        });
        await enterRecording();

        let stopPromise!: Promise<void>;
        act(() => {
            stopPromise = result.current.stopRecording();
        });
        await waitFor(() => expect(mocks.transcribe).toHaveBeenCalledTimes(1));

        await act(async () => {
            handlers.get(EVENTS.FORCE_CANCEL_REQUESTED)?.({ payload: {} });
            await Promise.resolve();
        });
        resolveTranscription({ text: "late result" });
        await act(async () => {
            await stopPromise;
        });

        expect(invokedCommands).toContain("force_cancel");
        expect(onComplete).not.toHaveBeenCalled();
        expect(mocks.runAutoInput).not.toHaveBeenCalled();
        expect(writeText).not.toHaveBeenCalled();
        expect(mocks.addHistoryEntry).not.toHaveBeenCalled();
        expect(invokedCommands).not.toContain("finish_processing");
    });

    it("still invokes stop_recording when realtime cleanup rejects", async () => {
        mocks.cleanupRealtime.mockRejectedValueOnce(new Error("provider stop failed"));
        const { result } = renderHook(() => useRecording({
            autoCopyToClipboard: false,
            autoInput: false,
        }));

        await act(async () => {
            await result.current.startRecording();
        });
        await enterRecording();
        await act(async () => {
            await result.current.stopRecording();
        });

        expect(invokedCommands).toContain("stop_recording");
        expect(invokedCommands).toContain("finish_processing");
    });
});
