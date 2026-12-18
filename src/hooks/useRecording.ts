import { useState, useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, emit } from "@tauri-apps/api/event";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { sendNotification } from "@tauri-apps/plugin-notification";
import { transcribe, loadConfig } from "../services/providers";
import { resolveApiKey } from "../services/providers/types";
import { polishText } from "../services/polishing";
import { addHistoryEntry } from "../services/history";
import { useI18n } from "../i18n";
import { EVENTS } from "../constants/events";
import { useAutoInput } from "./useAutoInput";
import { useGlobalShortcut } from "./useGlobalShortcut";
import { useRealtimeTranscription } from "./useRealtimeTranscription";
import { DEFAULT_AUTO_STOP_SECONDS, AUTO_STOP_CHECK_MS, DEFAULT_SILENCE_THRESHOLD, type RecordingState } from "./useRecordingConstants";

type StopRecordingOptions = {
    allowProcessingState?: boolean;
};

export interface UseRecordingOptions {
    shortcut?: string;
    autoCopyToClipboard?: boolean;
    autoInput?: boolean;
    onTranscriptionComplete?: (text: string) => void;
    onError?: (error: string) => void;
    onRecordingStart?: () => void;
    onRecordingStopped?: () => void;
}

export interface UseRecordingReturn {
    state: RecordingState;
    isTransitioning: boolean;
    duration: number;
    lastTranscription: string;
    error: string | null;
    startRecording: () => Promise<void>;
    stopRecording: () => Promise<void>;
    toggleRecording: () => Promise<void>;
    forceCancelRecording: () => Promise<void>;
    copyToClipboard: () => Promise<void>;
    audioLevel: number;
}

export function useRecording(options: UseRecordingOptions = {}): UseRecordingReturn {
    const {
        autoCopyToClipboard = true,
        autoInput = true,
        onTranscriptionComplete,
        onError,
    } = options;

    const { t } = useI18n();

    const [state, setState] = useState<RecordingState>("idle");
    const [isTransitioning, setIsTransitioning] = useState(false);
    const [duration, setDuration] = useState(0);
    const [lastTranscription, setLastTranscription] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [audioLevel, setAudioLevel] = useState(0);

    // Use ref to track state for the shortcut callback
    const stateRef = useRef<RecordingState>("idle");
    const isTransitioningRef = useRef(false);

    const setTransitioning = useCallback((val: boolean) => {
        isTransitioningRef.current = val;
        setIsTransitioning(val);
    }, []);
    const lastNonSilentAtRef = useRef(0);
    const autoStopTriggeredRef = useRef(false);
    const silenceThresholdRef = useRef(DEFAULT_SILENCE_THRESHOLD);
    const autoStopOnSilenceRef = useRef(true);
    const autoStopSilenceMsRef = useRef(DEFAULT_AUTO_STOP_SECONDS * 1000);
    const recordingStartAtRef = useRef(0);
    const skipShortRecordingsRef = useRef(true);
    const minRecordingDurationMsRef = useRef(500);
    const levelHistoryRef = useRef<Array<{ t: number; v: number }>>([]);
    const lastLevelAtRef = useRef(0);
    const startFromShortcutRef = useRef(false);

    // Refs for functions to avoid stale closures in listeners
    const startRecordingRef = useRef<() => Promise<void>>(async () => { });
    const stopRecordingRef = useRef<(options?: StopRecordingOptions) => Promise<void>>(async () => { });
    const cancelRecordingRef = useRef<() => Promise<void>>(async () => { });
    const forceCancelRecordingRef = useRef<() => Promise<void>>(async () => { });
    const stopInProgressRef = useRef(false);
    // Every asynchronous recording cycle captures this generation. Cancelling
    // increments it permanently, so a late provider result can never become
    // valid again merely because a timeout elapsed.
    const operationIdRef = useRef(0);
    const isOperationCurrent = useCallback((operationId: number) => (
        operationIdRef.current === operationId
    ), []);

    const notifySystemError = useCallback(
        async (stage: string, errorMsg: string) => {
            const config = await loadConfig();
            if (config?.disableSystemNotifications !== false) {
                console.log("[Recording] System notification suppressed by setting:", stage);
                return;
            }

            const trimmed = errorMsg.length > 160 ? `${errorMsg.slice(0, 160)}...` : errorMsg;
            try {
                sendNotification({
                    title: `${t("app.errorPrefix")}${stage}`,
                    body: trimmed,
                });
            } catch (e) {
                console.error("[Recording] Failed to send error notification:", e);
            }
        },
        [t]
    );

    // 1. Auto Input Hook
    const {
        runAutoInput,
        resetAutoInputSession,
        invalidateStaleQueue,
        waitForAutoInputIdle,
        waitForAutoInputCompletion,
        realtimeAutoInputMethod,
        retainClipboardContent,
    } = useAutoInput();

    // 2. Realtime Transcription Hook
    const {
        startRealtimeSessionContext,
        cleanupRealtime,
        clearRealtimeCaches,
        getRealtimeTranscripts,
        typedLengthRef,
        clearPendingTranscript
    } = useRealtimeTranscription({
        setLastTranscription,
        runAutoInput,
        realtimeAutoInputMethod,
        autoInput
    });

    // 3. Global Shortcut Hook
    useGlobalShortcut({
        stateRef,
        silenceThresholdRef,
        autoStopOnSilenceRef,
        autoStopSilenceMsRef,
        skipShortRecordingsRef,
        minRecordingDurationMsRef,
        startRecordingRef,
        stopRecordingRef,
        startFromShortcutRef,
    });

    // Keep active transcript ref in sync
    useEffect(() => {
        // This is now handled by useRealtimeTranscription
        // activeTranscriptRef.current = lastTranscription;
    }, [lastTranscription]);

    // Event Listeners for Recording Flow
    useEffect(() => {
        const unlistens: (() => void)[] = [];

        listen<number>(EVENTS.AUDIO_LEVEL, (event) => {
            const val = Math.min(Math.max(event.payload, 0), 1.0);
            const now = Date.now();
            lastLevelAtRef.current = now;
            levelHistoryRef.current.push({ t: now, v: val });

            const historyWindowMs = 500; // Keep history for last 500ms
            levelHistoryRef.current = levelHistoryRef.current.filter((item) => now - item.t <= historyWindowMs);

            if (stateRef.current === "recording" && val > silenceThresholdRef.current) {
                lastNonSilentAtRef.current = now;
            }
            setAudioLevel(prev => {
                const newVal = val > prev ? val : prev * 0.8;
                return newVal;
            });
        }).then((u) => unlistens.push(u));

        listen(EVENTS.RECORDING_STARTED, () => {
            console.log("[Recording] Event: Started");
            stateRef.current = "recording";
            setState("recording");
            setTransitioning(false);
            lastNonSilentAtRef.current = Date.now();
            levelHistoryRef.current = [];
            lastLevelAtRef.current = Date.now();
            recordingStartAtRef.current = Date.now();
            autoStopTriggeredRef.current = false;
            options.onRecordingStart?.();
        }).then((u) => unlistens.push(u));

        listen(EVENTS.RECORDING_PROCESSING, () => {
            console.log("[Recording] Event: Processing");
            stateRef.current = "processing";
            setState("processing");
            if (!stopInProgressRef.current) {
                setTransitioning(false);
            }
            setDuration(0);
            autoStopTriggeredRef.current = true;
            levelHistoryRef.current = [];
            lastLevelAtRef.current = 0;
            recordingStartAtRef.current = 0;
        }).then((u) => unlistens.push(u));

        listen(EVENTS.RECORDING_IDLE, () => {
            console.log("[Recording] Event: Idle");
            stateRef.current = "idle";
            setState("idle");
            setTransitioning(false);
            setAudioLevel(0);
            setDuration(0);
            autoStopTriggeredRef.current = false;
            levelHistoryRef.current = [];
            lastLevelAtRef.current = 0;
            recordingStartAtRef.current = 0;
        }).then((u) => unlistens.push(u));

        listen(EVENTS.RECORDING_STOPPED, () => {
            console.log("[Recording] Event: Stopped");
            options.onRecordingStopped?.();
        }).then((u) => unlistens.push(u));

        listen(EVENTS.RECORDING_CANCELLED, () => {
            console.log("[Recording] Event: Cancelled");
            operationIdRef.current += 1;
            invalidateStaleQueue();
            void cleanupRealtime(true);
            void clearPendingTranscript();
        }).then((u) => unlistens.push(u));

        listen(EVENTS.RECORDING_LIMIT_REACHED, () => {
            console.warn("[Recording] Safety buffer limit reached; stopping recording");
            if (stateRef.current === "recording" && !stopInProgressRef.current) {
                void stopRecordingRef.current();
            }
        }).then((u) => unlistens.push(u));

        listen(EVENTS.SHORTCUT_STOP, () => {
            console.log("[Recording] Event: Shortcut Stop");
            if (
                !stopInProgressRef.current &&
                (stateRef.current === "recording" || stateRef.current === "processing")
            ) {
                stopRecordingRef.current({ allowProcessingState: true });
            }
        }).then((u) => unlistens.push(u));

        listen<{ state: string }>(EVENTS.RECORDING_STATUS, (event) => {
            if (event.payload.state === "polishing") {
                stateRef.current = "polishing";
                setState("polishing");
            }
        }).then((u) => unlistens.push(u));

        listen(EVENTS.FORCE_CANCEL_REQUESTED, () => {
            const currentState = stateRef.current;
            if (currentState === "processing" || currentState === "polishing") {
                void forceCancelRecordingRef.current();
            }
        }).then((u) => unlistens.push(u));

        return () => unlistens.forEach((u) => u());
    }, [options.onRecordingStart, options.onRecordingStopped, setTransitioning]);

    // Auto-stop logic
    useEffect(() => {
        const interval = window.setInterval(() => {
            if (state !== "recording") return;
            if (!autoStopOnSilenceRef.current) return;
            if (autoStopTriggeredRef.current) return;

            const now = Date.now();
            if (skipShortRecordingsRef.current) {
                const minMs = minRecordingDurationMsRef.current;
                if (minMs > 0 && now - recordingStartAtRef.current < minMs) {
                    return;
                }
            }

            const windowMs = autoStopSilenceMsRef.current;
            const lastNonSilentAt = lastNonSilentAtRef.current;
            if (lastNonSilentAt <= 0) {
                lastNonSilentAtRef.current = now;
                return;
            }

            if (now - lastNonSilentAt < windowMs) {
                return;
            }
            const cutoff = now - windowMs;

            const history = levelHistoryRef.current;
            while (history.length && history[0].t < cutoff) {
                history.shift();
            }

            let windowMax = 0;
            if (history.length) {
                for (const item of history) {
                    if (item.v > windowMax) windowMax = item.v;
                }
            }

            const hasRecentLevel = now - lastLevelAtRef.current <= windowMs;
            const isSilentWindow = !history.length
                ? !hasRecentLevel
                : windowMax < silenceThresholdRef.current;

            if (isSilentWindow) {
                autoStopTriggeredRef.current = true;
                stopRecordingRef.current();
            }
        }, AUTO_STOP_CHECK_MS);

        return () => clearInterval(interval);
    }, [state]);

    const startRecording = useCallback(async () => {
        const fromShortcut = startFromShortcutRef.current;
        startFromShortcutRef.current = false;

        if (isTransitioningRef.current || stateRef.current !== "idle") {
            console.log("[Recording] Start ignored: already transitioning or not idle");
            return;
        }
        const operationId = ++operationIdRef.current;
        try {
            setTransitioning(true);
            setError(null);
            setLastTranscription("");
            resetAutoInputSession();

            const now = Date.now();
            recordingStartAtRef.current = now;
            levelHistoryRef.current = [];
            lastLevelAtRef.current = now;
            lastNonSilentAtRef.current = now;
            autoStopTriggeredRef.current = false;

            console.log("[Recording] Starting...");

            const config = await loadConfig();
            if (!isOperationCurrent(operationId)) return;
            if (config) {
                await startRealtimeSessionContext(config);
                if (!isOperationCurrent(operationId)) {
                    await cleanupRealtime(true);
                    return;
                }
            }

            await invoke("start_recording", {
                fromShortcut,
                minimizeMainWindow: config?.minimizeWindowOnRecord ?? false,
                miniFollowInput: config?.miniFollowInput ?? false,
                systemVolumeBehavior: config?.systemVolumeBehavior ?? "none",
                systemVolumeLowerLevel: config?.systemVolumeLowerLevel ?? 20,
            });

        } catch (err) {
            if (!isOperationCurrent(operationId)) return;
            setTransitioning(false);
            const errorMsg = String(err);
            console.error("[Recording] Start failed");
            notifySystemError("启动录音", errorMsg);
            setError(errorMsg);
            onError?.(errorMsg);
            await emit(EVENTS.RECORDING_IDLE, {});
            await cleanupRealtime(true);
        }
    }, [notifySystemError, onError, resetAutoInputSession, startRealtimeSessionContext, cleanupRealtime, setTransitioning, isOperationCurrent]);

    const stopRecording = useCallback(async (options: StopRecordingOptions = {}) => {
        const currentState = stateRef.current;
        const allowProcessingState = options.allowProcessingState === true;
        if (
            stopInProgressRef.current ||
            (isTransitioningRef.current && !allowProcessingState) ||
            (currentState !== "recording" && !(allowProcessingState && currentState === "processing"))
        ) {
            console.log("[Recording] Stop ignored:", {
                state: currentState,
                transitioning: isTransitioningRef.current,
                stopInProgress: stopInProgressRef.current,
                allowProcessingState,
            });
            return;
        }

        const operationId = operationIdRef.current;
        console.log("[Recording] stopRecording called");
        let errorStage = "转录";
        try {
            stopInProgressRef.current = true;
            setTransitioning(true);
            if (stateRef.current !== "processing") {
                stateRef.current = "processing";
                setState("processing");
            }
            console.log("[Recording] Stopping...");

            errorStage = "进入处理流程";
            await invoke("notify_processing");
            if (!isOperationCurrent(operationId)) return;

            // Provider cleanup is best-effort and internally swallows stop
            // errors. A provider failure must not prevent the Rust recorder
            // from releasing the microphone below.
            let wasRealtime = false;
            try {
                wasRealtime = await cleanupRealtime();
            } catch (cleanupError) {
                // Defensive boundary: cleanupRealtime currently contains its
                // own provider errors, but a future/provider-specific failure
                // must still fall through to stop_recording below.
                wasRealtime = true;
                console.error("[Recording] Realtime cleanup failed; continuing hardware stop:", cleanupError);
            }
            if (!isOperationCurrent(operationId)) return;

            errorStage = "读取配置";
            const config = await loadConfig();
            if (!isOperationCurrent(operationId)) return;

            silenceThresholdRef.current = config?.silenceThreshold ?? DEFAULT_SILENCE_THRESHOLD;
            autoStopOnSilenceRef.current = config?.autoStopOnSilence ?? true;
            autoStopSilenceMsRef.current = Math.max(0.1, Math.min(30, config?.autoStopSilenceSeconds ?? DEFAULT_AUTO_STOP_SECONDS)) * 1000;
            skipShortRecordingsRef.current = config?.skipShortRecordings ?? true;
            minRecordingDurationMsRef.current = Math.max(0, config?.minRecordingDuration ?? 1.0) * 1000;

            console.log("[Recording] Calling stop_recording with validation...");
            errorStage = "停止录音/获取音频";
            const audioBase64 = await invoke<string>("stop_recording", {
                skipShort: config?.skipShortRecordings ?? true,
                minDuration: config?.minRecordingDuration ?? 1.0,
                skipSilent: config?.skipSilentRecordings ?? true,
                silenceThreshold: config?.silenceThreshold ?? DEFAULT_SILENCE_THRESHOLD,
            });
            if (!isOperationCurrent(operationId)) return;
            console.log("[Recording] Got audio data, base64 length:", audioBase64.length);

            if (wasRealtime) {
                errorStage = "等待自动输入完成";
                await waitForAutoInputIdle();
                if (!isOperationCurrent(operationId)) return;
            }

            errorStage = "校验配置";
            const activeProviderType = config?.backends?.[config.activeBackendId]?.providerType;
            const allowsAnonymousLocalEndpoint = activeProviderType === "custom" || activeProviderType === "qwen";
            if (!config || (!resolveApiKey(config) && !allowsAnonymousLocalEndpoint)) {
                throw new Error("请先在设置中配置 API Key");
            }

            let transcriptionText = "";

            if (wasRealtime) {
                console.log("[Recording] Using Realtime Transcript");
                const rt = getRealtimeTranscripts();
                if (rt.providerType === "doubao" && rt.committed) {
                    transcriptionText = rt.committed;
                } else {
                    transcriptionText = rt.active;
                }
            } else {
                const providerType = config?.backends?.[config.activeBackendId]?.providerType;
                console.log("[Recording] Transcribing with provider:", providerType || (config as any).provider);

                errorStage = "转录";
                const result = await transcribe(audioBase64, config);
                if (!isOperationCurrent(operationId)) return;
                transcriptionText = result.text;
                setLastTranscription(transcriptionText);
            }

            // AI Polishing Step
            if (transcriptionText && config?.polishing?.enabled) {
                try {
                    if (!isOperationCurrent(operationId)) return;
                    console.log("[Recording] Polishing text enabled...");
                    errorStage = "AI 润色";
                    setState("polishing");
                    stateRef.current = "polishing";
                    emit(EVENTS.RECORDING_STATUS, { state: "polishing" });

                    const activeTemplate = config.templates?.find(t => t.id === config.activeTemplateId) ||
                        (config.activeTemplateId === "default" ? {
                            id: "default",
                            name: "Default Polishing",
                            prompt: config.polishing?.prompt || "",
                            mode: "replace"
                        } as any : undefined);

                    const polished = await polishText(transcriptionText, config.polishing, activeTemplate);
                    if (!isOperationCurrent(operationId)) return;
                    if (polished) {
                        console.log("[Recording] Polishing successful");
                        transcriptionText = polished;
                        setLastTranscription(transcriptionText);
                    }
                } catch (e) {
                    if (!isOperationCurrent(operationId)) return;
                    console.error("[Recording] Polishing failed, using original text");
                    notifySystemError("AI 润色失败", String(e));
                }
            }

            if (!isOperationCurrent(operationId)) return;
      console.log("[Recording] Transcription result length:", transcriptionText.length);
            console.log("[Recording] autoCopyToClipboard:", autoCopyToClipboard, "autoInput:", autoInput);

            if (autoInput && transcriptionText) {
                try {
                    let textToType = transcriptionText;
                    if (wasRealtime) {
                        const doneLen = typedLengthRef.current;
                        if (doneLen >= transcriptionText.length) {
                            textToType = "";
                        } else {
                            textToType = transcriptionText.slice(doneLen);
                        }
                    }

                    if (textToType.trim()) {
                        if (!isOperationCurrent(operationId)) return;
        console.log("[Recording] Calling auto input with text length:", textToType.length);
                        console.log("[Recording] autoInputMethod:", config?.autoInputMethod);
                        await new Promise(resolve => setTimeout(resolve, 50));
                        if (!isOperationCurrent(operationId)) return;
                        await runAutoInput(textToType, config?.autoInputMethod);
                        if (!isOperationCurrent(operationId)) return;
                        console.log("[Recording] paste_clipboard returned successfully");
                        typedLengthRef.current = transcriptionText.length;
                    }
                } catch (e) {
                    if (!isOperationCurrent(operationId)) return;
                    console.error("[Recording] Auto input failed:", e);
                    const autoInputError = `自动输入失败: ${String(e)} `;
                    notifySystemError("自动输入", autoInputError);
                    setError(autoInputError);
                    onError?.(autoInputError);
                }
            }

            if (autoCopyToClipboard && transcriptionText) {
                if (!isOperationCurrent(operationId)) return;
                errorStage = "复制/自动输入";
                await writeText(transcriptionText);
                if (!isOperationCurrent(operationId)) return;
                // The final result is intentionally retained. Cancel any
                // pending restoration created by temporary paste input.
                retainClipboardContent();
            }

            if (autoInput) {
                try {
                    errorStage = "等待自动输入完成";
                    await waitForAutoInputCompletion();
                    if (!isOperationCurrent(operationId)) return;
                } catch (e) {
                    if (!isOperationCurrent(operationId)) return;
                    console.error("[Recording] Failed while waiting for auto input completion:", e);
                }
            }

            if (!isOperationCurrent(operationId)) return;
            onTranscriptionComplete?.(transcriptionText);
            invalidateStaleQueue();

            try {
                if (!isOperationCurrent(operationId)) return;
                if (config.historyEnabled === true) {
                    errorStage = "历史记录保存";
                    const backendProviderType = config?.backends?.[config.activeBackendId]?.providerType || "unknown";
                    await addHistoryEntry(
                        transcriptionText,
                        config.historySaveAudio === true ? audioBase64 : undefined,
                        (wasRealtime ? getRealtimeTranscripts().providerType : backendProviderType) || "unknown",
                        config.historyRetentionDays ?? 30,
                    );
                }
                if (!isOperationCurrent(operationId)) return;
            } catch (e) {
                if (!isOperationCurrent(operationId)) return;
                console.error("[Recording] Failed to save history entry:", e);
            }

            try {
                if (!isOperationCurrent(operationId)) return;
                errorStage = "完成收尾";
                await invoke("finish_processing");
                if (!isOperationCurrent(operationId)) return;
                await clearPendingTranscript();
                if (!isOperationCurrent(operationId)) return;
                console.log("[Recording] Processing finalized");
            } catch (e) {
                console.error("[Recording] Failed to finalize processing:", e);
            }

            clearRealtimeCaches();
            stopInProgressRef.current = false;

        } catch (err) {
            if (!isOperationCurrent(operationId)) {
                console.log("[Recording] Ignoring error from stale operation");
                return;
            }
            invalidateStaleQueue();
            await cleanupRealtime(true);
            if (!isOperationCurrent(operationId)) return;

            const errorMsg = String(err);
            console.error("[Recording] Operation failed at stage:", errorStage);

            if (errorMsg.includes("录音时间太短") || errorMsg.includes("TooShort")) {
                const msg = t("app.errorTooShort");
                setError(msg);
                onError?.(msg);
            } else if (errorMsg.includes("录音无内容") || errorMsg.includes("Silent")) {
                const msg = t("app.errorSilent");
                setError(msg);
                onError?.(msg);
            } else {
                notifySystemError(errorStage, errorMsg);
                setError(errorMsg);
                onError?.(errorMsg);
            }

            setState("idle");
            setTransitioning(false);

            try {
                await invoke("finish_processing");
            } catch (e) {
                console.error("[Recording] Failed to finalize processing on error:", e);
            }

            clearRealtimeCaches();
            stopInProgressRef.current = false;
        }
    }, [
        autoCopyToClipboard, autoInput, notifySystemError, onTranscriptionComplete,
        onError, runAutoInput, invalidateStaleQueue, cleanupRealtime,
        getRealtimeTranscripts, clearRealtimeCaches, t, typedLengthRef, setTransitioning,
        waitForAutoInputIdle, waitForAutoInputCompletion, clearPendingTranscript,
        isOperationCurrent, retainClipboardContent
    ]);

    // Force-cancel: used when the user hits Esc while stuck in processing
    // (e.g. upstream transcription API hung). Releases the backend lock and
    // marks this cycle so any in-flight result is discarded.
    const forceCancelRecording = useCallback(async () => {
        console.log("[Recording] Force cancel requested");
        operationIdRef.current += 1;
        invalidateStaleQueue();
        // Invalidate callbacks/listeners synchronously, but do not make the UI
        // wait for a provider's graceful close timeout.
        void cleanupRealtime(true);
        void clearPendingTranscript();
        try {
            await invoke("force_cancel");
        } catch (e) {
            console.error("[Recording] force_cancel failed:", e);
        }
        stateRef.current = "idle";
        setState("idle");
        setTransitioning(false);
        stopInProgressRef.current = false;
        clearRealtimeCaches();
        try {
            await emit(EVENTS.RECORDING_IDLE, {});
        } catch { /* ignore */ }
    }, [clearRealtimeCaches, setTransitioning, invalidateStaleQueue, cleanupRealtime, clearPendingTranscript]);

    const cancelRecording = useCallback(async () => {
        if (isTransitioningRef.current || stateRef.current !== "recording") {
            console.log("[Recording] Cancel ignored: already transitioning or not recording");
            return;
        }
        try {
            operationIdRef.current += 1;
            setTransitioning(true);
            console.log("[Recording] Canceling...");
            await invoke("cancel_recording");
            invalidateStaleQueue();
            await cleanupRealtime(true);
            await clearPendingTranscript();

            stateRef.current = "idle";
            setState("idle");
            setAudioLevel(0);
            await emit(EVENTS.RECORDING_IDLE, {});

            clearRealtimeCaches();
        } catch (err) {
            const errorMsg = String(err);
            console.error("[Recording] Cancel failed");
            setError(errorMsg);
            onError?.(errorMsg);
            await emit(EVENTS.RECORDING_IDLE, {});
        } finally {
            setTransitioning(false);
        }
    }, [onError, cleanupRealtime, clearRealtimeCaches, setTransitioning, invalidateStaleQueue]);

    const toggleRecording = useCallback(async () => {
        if (isTransitioningRef.current) {
            console.log("[Recording] Toggle ignored: already transitioning");
            return;
        }
        console.log("[Recording] Toggle called, current state:", stateRef.current);
        if (stateRef.current === "recording") {
            await stopRecording();
        } else if (stateRef.current === "idle") {
            await startRecording();
        }
    }, [startRecording, stopRecording]);

    // Update refs whenever functions change
    useEffect(() => {
        startRecordingRef.current = startRecording;
        stopRecordingRef.current = stopRecording;
        cancelRecordingRef.current = cancelRecording;
        forceCancelRecordingRef.current = forceCancelRecording;
    }, [startRecording, stopRecording, cancelRecording, forceCancelRecording]);

    // Exit key (Escape): cancel recording, or force-exit a stuck processing/polishing state
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            const s = stateRef.current;
            if (s === "recording") {
                e.preventDefault();
                cancelRecordingRef.current();
            } else if (s === "processing" || s === "polishing") {
                e.preventDefault();
                forceCancelRecording();
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [forceCancelRecording]);

    // Copy last transcription to clipboard
    const copyToClipboard = useCallback(async () => {
        if (lastTranscription) {
            try {
                await writeText(lastTranscription);
            } catch (err) {
                setError(String(err));
            }
        }
    }, [lastTranscription]);

    // Update duration while recording
    useEffect(() => {
        let interval: number | null = null;

        if (state === "recording") {
            interval = window.setInterval(async () => {
                try {
                    const d = await invoke<number>("get_recording_duration");
                    setDuration(d);
                } catch {
                    // Ignore errors
                }
            }, 100);
        } else {
            setDuration(0);
        }

        return () => {
            if (interval) {
                clearInterval(interval);
            }
        };
    }, [state]);

    return {
        state,
        isTransitioning,
        duration,
        lastTranscription,
        error,
        startRecording,
        stopRecording,
        toggleRecording,
        forceCancelRecording,
        copyToClipboard,
        audioLevel,
    };
}
