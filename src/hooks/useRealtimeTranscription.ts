import { useRef, useEffect } from "react";
import { listen, emit, type UnlistenFn } from "@tauri-apps/api/event";
import { load, Store } from "@tauri-apps/plugin-store";
import { resolveProviderType, type TranscriptionConfig, type RealtimeSession } from "../services/providers/types";
import { getProvider } from "../services/providers";
import { EVENTS } from "../constants/events";

export function useRealtimeTranscription({
    setLastTranscription,
    runAutoInput,
    realtimeAutoInputMethod,
    autoInput,
}: {
    setLastTranscription: (text: string) => void;
    runAutoInput: (text: string, method?: string) => void;
    realtimeAutoInputMethod: (method?: string) => string;
    autoInput: boolean;
}) {
    const realtimeSessionRef = useRef<RealtimeSession | null>(null);
    const chunkListenerRef = useRef<UnlistenFn | null>(null);
    const activeTranscriptRef = useRef("");
    const typedLengthRef = useRef(0);
    const committedTranscriptRef = useRef("");
    const partialTranscriptRef = useRef("");
    const realtimeProviderRef = useRef<string | null>(null);
    const lastPreviewRef = useRef("");
    const aliyunFinalRef = useRef("");

    // Retry state
    const reconnectAttemptsRef = useRef(0);
    const retryTimeoutRef = useRef<number | null>(null);
    const sessionGenerationRef = useRef(0);
    const realtimeActiveRef = useRef(false);
    const reconnectEnabledRef = useRef(false);

    // State Persistence
    const storeRef = useRef<Store | null>(null);
    const saveTimeoutRef = useRef<number | null>(null);
    const persistGenerationRef = useRef(0);
    const pendingPersistPromiseRef = useRef<Promise<void>>(Promise.resolve());

    useEffect(() => {
        const initStore = async () => {
            try {
                storeRef.current = await load('recording_state.json', { autoSave: false, defaults: {} });
            } catch (e) {
                console.error("[Realtime] failed to load state store", e);
            }
        };
        initStore();
    }, []);

    const schedulePersist = (text: string) => {
        if (!text.trim() || !storeRef.current) return;
        if (saveTimeoutRef.current) {
            clearTimeout(saveTimeoutRef.current);
        }
        const generation = ++persistGenerationRef.current;
        saveTimeoutRef.current = window.setTimeout(async () => {
            saveTimeoutRef.current = null;
            const persist = async () => {
                if (persistGenerationRef.current !== generation) return;
                try {
                    await storeRef.current?.set('pending_transcript', { text, timestamp: Date.now() });
                    if (persistGenerationRef.current !== generation) return;
                    await storeRef.current?.save();
                    console.log("[Realtime] Persisted transcript state.");
                } catch (e) {
                    console.warn("[Realtime] Failed to persist transcript state", e);
                }
            };
            pendingPersistPromiseRef.current = pendingPersistPromiseRef.current.then(persist, persist);
            await pendingPersistPromiseRef.current;
        }, 1000);
    };

    const clearPendingTranscript = async () => {
        persistGenerationRef.current += 1;
        if (saveTimeoutRef.current !== null) {
            window.clearTimeout(saveTimeoutRef.current);
            saveTimeoutRef.current = null;
        }
        // Serialize deletion after a persist callback that may already have
        // started, so it cannot recreate the key after a successful cleanup.
        await pendingPersistPromiseRef.current;
        if (storeRef.current) {
            try {
                const hasKey = await storeRef.current.has('pending_transcript');
                if (hasKey) {
                    await storeRef.current.delete('pending_transcript');
                    await storeRef.current.save();
                    console.log("[Realtime] Cleared pending transcript state.");
                }
            } catch (e) {
                console.warn("[Realtime] Failed to clear pending transcript state", e);
            }
        }
    };

    const stopCurrentRealtimeSession = async (discardResults = false) => {
        const hadSession = realtimeActiveRef.current || realtimeSessionRef.current !== null;
        const generation = sessionGenerationRef.current;
        // Intentional shutdown must never be interpreted as a network failure.
        // A graceful normal stop may still deliver its final transcript while
        // session.stop() is awaiting the provider's final response.
        reconnectEnabledRef.current = false;
        if (discardResults) {
            realtimeActiveRef.current = false;
            sessionGenerationRef.current += 1;
        }

        if (retryTimeoutRef.current !== null) {
            clearTimeout(retryTimeoutRef.current);
            retryTimeoutRef.current = null;
        }
        if (chunkListenerRef.current) {
            chunkListenerRef.current();
            chunkListenerRef.current = null;
        }

        const session = realtimeSessionRef.current;
        realtimeSessionRef.current = null;
        if (session) {
            try {
                await session.stop();
            } catch (e) {
                // Provider cleanup must never prevent the hardware recorder
                // from being stopped by the caller.
                console.error("[Realtime] Failed to stop provider session:", e);
            }
        }
        if (!discardResults && sessionGenerationRef.current === generation) {
            realtimeActiveRef.current = false;
            sessionGenerationRef.current += 1;
        }
        return hadSession;
    };

    const shouldAddSpace = (prev: string, next: string) => {
        if (!prev || !next) return false;
        const lastChar = prev[prev.length - 1];
        const firstChar = next[0];
        const cjkRegex = /[\u4E00-\u9FFF\u3040-\u30FF\u3400-\u4DBF\uF900-\uFAFF]/;
        if (cjkRegex.test(lastChar) || cjkRegex.test(firstChar)) {
            return false;
        }
        return true;
    };

    const appendSegment = (base: string, segment: string) => {
        if (!segment) return base;
        if (!base) return segment;
        if (segment.startsWith(base)) return segment;
        if (base.endsWith(segment)) return base;
        const separator = shouldAddSpace(base, segment) ? " " : "";
        return base + separator + segment;
    };

    const composePreview = (committed: string, partial: string) => {
        if (!partial) return committed;
        if (!committed) return partial;
        if (partial.startsWith(committed)) return partial;
        const separator = shouldAddSpace(committed, partial) ? " " : "";
        return `${committed}${separator}${partial}`;
    };

    const getRealtimeContext = async (config: TranscriptionConfig) => {
        try {
            const providerType = resolveProviderType(config);
            if (!providerType) return null;

            const effectiveProviderType = providerType === "custom" ? "openai" : providerType;
            const provider = getProvider(effectiveProviderType);

            const backend = config.backends?.[config.activeBackendId];
            const modelId = backend?.selectedModelId;

            const realtimeModels: Record<string, string[]> = {
                "aliyun": ["qwen3-asr-flash-realtime"],
                "doubao": ["volc.seedasr.sauc.duration", "volc.bigasr.sauc.duration"],
                "elevenlabs": ["scribe_v2_realtime"],
            };

            const isKnownRealtime = providerType && realtimeModels[providerType]?.includes(modelId || "");
            const useRealtime = (modelId?.includes("realtime")) ||
                (backend?.models?.[modelId || ""]?.useRealtime ?? false) ||
                isKnownRealtime;

            return { provider, useRealtime, modelId };
        } catch (e) {
            console.warn("Failed to resolve realtime context", e);
            return null;
        }
    };

    const startRealtimeSessionContext = async (config: TranscriptionConfig, isRetry = false) => {
        // Reset state only on first start
        if (!isRetry) {
            typedLengthRef.current = 0;
            committedTranscriptRef.current = "";
            partialTranscriptRef.current = "";
            realtimeProviderRef.current = null;
            lastPreviewRef.current = "";
            aliyunFinalRef.current = "";
            reconnectAttemptsRef.current = 0;
        }

        await stopCurrentRealtimeSession(true);

        const ctx = await getRealtimeContext(config);
        if (ctx && ctx.useRealtime && (ctx.provider as any).startRealtimeSession) {
            const generation = ++sessionGenerationRef.current;
            realtimeActiveRef.current = true;
            reconnectEnabledRef.current = true;
            realtimeProviderRef.current = (config.backends?.[config.activeBackendId]?.providerType || null) as string | null;
            try {
                const session = await ctx.provider.startRealtimeSession!(
                    (text: string, isFinal: boolean) => {
                        if (!realtimeActiveRef.current || sessionGenerationRef.current !== generation) return;
                        const providerType = realtimeProviderRef.current;

                        if (providerType === "doubao") {
                            if (isFinal) {
                                const committed = appendSegment(committedTranscriptRef.current, text);
                                committedTranscriptRef.current = committed;
                                partialTranscriptRef.current = "";
                                lastPreviewRef.current = committed;
                                activeTranscriptRef.current = committed;
                                setLastTranscription(committed);
                                emit(EVENTS.REALTIME_TRANSCRIPT, { text: committed, isFinal });
                                schedulePersist(committed);

                                if (autoInput) {
                                    const realtimeMethod = realtimeAutoInputMethod(config?.autoInputMethod);
                                    if (committed.length < typedLengthRef.current) {
                                        typedLengthRef.current = committed.length;
                                    }
                                    const newPart = committed.slice(typedLengthRef.current);
                                    if (newPart.trim()) {
                                        typedLengthRef.current = committed.length;
                                        runAutoInput(newPart, realtimeMethod);
                                    }
                                }
                            } else {
                                partialTranscriptRef.current = text;
                                const preview = composePreview(committedTranscriptRef.current, text);
                                const prevPreview = lastPreviewRef.current;
                                lastPreviewRef.current = preview;
                                activeTranscriptRef.current = preview;
                                setLastTranscription(preview);
                                emit(EVENTS.REALTIME_TRANSCRIPT, { text: preview, isFinal });
                                schedulePersist(preview);

                                if (autoInput) {
                                    const realtimeMethod = realtimeAutoInputMethod(config?.autoInputMethod);
                                    if (preview.startsWith(prevPreview)) {
                                        const newPart = preview.slice(typedLengthRef.current);
                                        if (newPart.trim()) {
                                            typedLengthRef.current = preview.length;
                                            runAutoInput(newPart, realtimeMethod);
                                        }
                                    }
                                }
                            }
                            return;
                        }

                        if (providerType === "aliyun") {
                            const incoming = text;

                            if (!isFinal) {
                                const preview = incoming;
                                lastPreviewRef.current = preview;
                                activeTranscriptRef.current = preview;
                                setLastTranscription(preview);
                                emit(EVENTS.REALTIME_TRANSCRIPT, { text: preview, isFinal });
                                schedulePersist(preview);
                                return;
                            }

                            const prevFinal = aliyunFinalRef.current;
                            const mergedFinal = incoming;
                            aliyunFinalRef.current = mergedFinal;
                            lastPreviewRef.current = mergedFinal;
                            activeTranscriptRef.current = mergedFinal;
                            setLastTranscription(mergedFinal);
                            emit(EVENTS.REALTIME_TRANSCRIPT, { text: mergedFinal, isFinal });
                            schedulePersist(mergedFinal);

                            if (autoInput) {
                                const realtimeMethod = realtimeAutoInputMethod(config?.autoInputMethod);
                                const newPart = prevFinal && mergedFinal.startsWith(prevFinal)
                                    ? mergedFinal.slice(prevFinal.length)
                                    : mergedFinal;
                                if (newPart.trim()) {
                                    typedLengthRef.current = mergedFinal.length;
                                    runAutoInput(newPart, realtimeMethod);
                                } else {
                                    typedLengthRef.current = mergedFinal.length;
                                }
                            }
                            return;
                        }

                        // Default handling for other realtime providers
                        let mergedText = text;
                        if (isFinal) {
                            committedTranscriptRef.current = appendSegment(committedTranscriptRef.current, text);
                            partialTranscriptRef.current = "";
                            mergedText = committedTranscriptRef.current;
                        } else {
                            partialTranscriptRef.current = text;
                            mergedText = composePreview(committedTranscriptRef.current, text);
                        }
                        const prevPreview = lastPreviewRef.current;
                        lastPreviewRef.current = mergedText;
                        activeTranscriptRef.current = mergedText;
                        setLastTranscription(mergedText);

                        emit(EVENTS.REALTIME_TRANSCRIPT, { text: mergedText, isFinal });
                        schedulePersist(mergedText);

                        if (autoInput) {
                            const realtimeMethod = realtimeAutoInputMethod(config?.autoInputMethod);
                            if (mergedText.length < typedLengthRef.current) {
                                typedLengthRef.current = mergedText.length;
                            }
                            if (mergedText.startsWith(prevPreview)) {
                                const newPart = mergedText.slice(typedLengthRef.current);
                                if (newPart.trim()) {
                                    typedLengthRef.current = mergedText.length;
                                    runAutoInput(newPart, realtimeMethod);
                                }
                            }
                        }
                    },
                    config,
                    {
                        onError: (error) => {
                            if (!reconnectEnabledRef.current || sessionGenerationRef.current !== generation) return;
                            console.error("[Realtime] Provider error:", error);
                            scheduleReconnect(config, generation);
                        },
                        onDisconnect: () => {
                            if (!reconnectEnabledRef.current || sessionGenerationRef.current !== generation) return;
                            console.log("[Realtime] Provider disconnected");
                            scheduleReconnect(config, generation);
                        }
                    }
                );
                if (!realtimeActiveRef.current || sessionGenerationRef.current !== generation) {
                    try {
                        await session.stop();
                    } catch (e) {
                        console.warn("[Realtime] Failed to dispose stale session:", e);
                    }
                    return;
                }
                realtimeSessionRef.current = session;

                const unlisten = await listen<string>(EVENTS.AUDIO_INPUT_CHUNK, (event) => {
                    if (realtimeActiveRef.current && sessionGenerationRef.current === generation && realtimeSessionRef.current) {
                        realtimeSessionRef.current.pushAudio(event.payload);
                    }
                });
                if (!realtimeActiveRef.current || sessionGenerationRef.current !== generation) {
                    unlisten();
                    return;
                }
                chunkListenerRef.current = unlisten;
            } catch (e) {
                console.error("[Realtime] Failed to start Realtime Session:", e);
                if (sessionGenerationRef.current === generation) {
                    if (isRetry) {
                        realtimeActiveRef.current = true;
                        scheduleReconnect(config, generation);
                    } else {
                        realtimeActiveRef.current = false;
                        reconnectEnabledRef.current = false;
                    }
                }
                throw e;
            }
        }
    };

    const scheduleReconnect = (config: TranscriptionConfig, generation: number) => {
        if (!reconnectEnabledRef.current || sessionGenerationRef.current !== generation) return;
        if (reconnectAttemptsRef.current >= 3) {
            console.error("[Realtime] Max reconnect attempts reached (3)");
            return;
        }

        // onerror and onclose commonly arrive for the same failure. One timer
        // must represent that failure, otherwise attempts are consumed twice.
        if (retryTimeoutRef.current !== null) return;

        const delayMs = Math.pow(2, reconnectAttemptsRef.current) * 1000;
        reconnectAttemptsRef.current += 1;

        console.log(`[Realtime] Scheduling reconnect attempt ${reconnectAttemptsRef.current} in ${delayMs}ms`);
        retryTimeoutRef.current = window.setTimeout(() => {
            retryTimeoutRef.current = null;
            if (!reconnectEnabledRef.current || sessionGenerationRef.current !== generation) return;
            console.log("[Realtime] Triggering reconnect...");
            startRealtimeSessionContext(config, true).catch((error) => {
                console.error("[Realtime] Reconnect attempt failed:", error);
            });
        }, delayMs);
    };

    const cleanupRealtime = async (discardResults = false) => {
        return stopCurrentRealtimeSession(discardResults);
    };

    const clearRealtimeCaches = () => {
        activeTranscriptRef.current = "";
        committedTranscriptRef.current = "";
        partialTranscriptRef.current = "";
        typedLengthRef.current = 0;
        lastPreviewRef.current = "";
        realtimeProviderRef.current = null;
        aliyunFinalRef.current = "";
    };

    useEffect(() => {
        return () => {
            persistGenerationRef.current += 1;
            if (saveTimeoutRef.current !== null) {
                window.clearTimeout(saveTimeoutRef.current);
                saveTimeoutRef.current = null;
            }
            void stopCurrentRealtimeSession(true);
        };
    }, []);

    return {
        startRealtimeSessionContext,
        cleanupRealtime,
        clearRealtimeCaches,
        getRealtimeTranscripts: () => ({
            committed: committedTranscriptRef.current,
            active: activeTranscriptRef.current,
            providerType: realtimeProviderRef.current
        }),
        typedLengthRef,
        clearPendingTranscript
    };
}
