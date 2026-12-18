import { useRef, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";

// We extract IS_MACOS to ensure behavior consistency
const IS_MACOS = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
export const PASTE_COMPLETION_GRACE_MS = 2000;
export const FINAL_PASTE_INPUT_SETTLE_MS = 150;
export const FINAL_INJECT_INPUT_SETTLE_MS = 100;

export const getAutoInputFinalSettleMs = (method?: string) => {
    if (method === "paste" || method === "paste_then_inject") {
        return FINAL_PASTE_INPUT_SETTLE_MS;
    }
    return FINAL_INJECT_INPUT_SETTLE_MS;
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function useAutoInput() {
    // Queue for serializing auto-input calls to prevent overlapping SendInput
    const autoInputQueueRef = useRef<Promise<void>>(Promise.resolve());

    // Pending text buffer: when a new call arrives while the previous is in-flight,
    // we merge them so the queue doesn't grow unboundedly.
    const pendingAutoInputRef = useRef<{ text: string; method?: string } | null>(null);
    const autoInputBusyRef = useRef(false);

    // Session-scoped counter: incremented on each new recording session.
    // Auto-input calls check this to discard stale work from a previous session.
    const autoInputSessionIdRef = useRef(0);
    const finalSettleMsRef = useRef(0);
    const clipboardRestoreRef = useRef<{
        originalText: string;
        temporaryText: string;
    } | null>(null);
    const clipboardRestoreTimerRef = useRef<number | null>(null);

    const retainClipboardContent = useCallback(() => {
        if (clipboardRestoreTimerRef.current !== null) {
            window.clearTimeout(clipboardRestoreTimerRef.current);
            clipboardRestoreTimerRef.current = null;
        }
        clipboardRestoreRef.current = null;
    }, []);

    const writeTemporaryClipboardText = async (inputText: string) => {
        let pendingRestore = clipboardRestoreRef.current;
        const isNewSnapshot = pendingRestore === null;

        if (!pendingRestore) {
            try {
                pendingRestore = {
                    originalText: await readText(),
                    temporaryText: inputText,
                };
                clipboardRestoreRef.current = pendingRestore;
            } catch (e) {
                // Pasting is still useful when reading the clipboard is denied,
                // but we must not blindly clear contents we cannot restore.
                console.warn("[AutoInput] Failed to snapshot clipboard:", e);
            }
        }

        try {
            await writeText(inputText);
        } catch (e) {
            if (isNewSnapshot && clipboardRestoreRef.current === pendingRestore) {
                clipboardRestoreRef.current = null;
            }
            throw e;
        }

        if (!pendingRestore) return;
        pendingRestore.temporaryText = inputText;

        if (clipboardRestoreTimerRef.current !== null) {
            window.clearTimeout(clipboardRestoreTimerRef.current);
        }
        clipboardRestoreTimerRef.current = window.setTimeout(async () => {
            clipboardRestoreTimerRef.current = null;
            const restore = clipboardRestoreRef.current;
            if (!restore) return;

            try {
                const currentText = await readText();
                // Do not overwrite a clipboard changed by the user, another app,
                // or a newer transcription while the paste was settling.
                if (clipboardRestoreRef.current === restore && currentText === restore.temporaryText) {
                    await writeText(restore.originalText);
                }
            } catch (e) {
                console.warn("[AutoInput] Failed to restore clipboard:", e);
            } finally {
                if (clipboardRestoreRef.current === restore) {
                    clipboardRestoreRef.current = null;
                }
            }
        }, PASTE_COMPLETION_GRACE_MS);
    };

    const resetAutoInputSession = useCallback(() => {
        pendingAutoInputRef.current = null;
        autoInputBusyRef.current = false;
        autoInputQueueRef.current = Promise.resolve();
        finalSettleMsRef.current = 0;
        autoInputSessionIdRef.current += 1; // Invalidate any stale queued work
    }, []);

    const invalidateStaleQueue = useCallback(() => {
        // Immediately invalidate stale auto-input queue to prevent
        // lingering work from being typed into the next session.
        autoInputSessionIdRef.current += 1;
        pendingAutoInputRef.current = null;
        finalSettleMsRef.current = 0;
    }, []);

    const waitForAutoInputIdle = useCallback(async () => {
        await autoInputQueueRef.current;
    }, []);

    const waitForAutoInputCompletion = useCallback(async () => {
        await autoInputQueueRef.current;
        const settleMs = finalSettleMsRef.current;
        finalSettleMsRef.current = 0;
        if (settleMs > 0) {
            await wait(settleMs);
        }
    }, []);

    const runAutoInput = useCallback(async (text: string, method?: string) => {
        if (!text.trim()) return;
        const sessionId = autoInputSessionIdRef.current;

        // If an auto-input call is already in flight, merge into pending buffer
        // so we don't queue up dozens of overlapping calls during rapid realtime updates.
        if (autoInputBusyRef.current) {
            const prev = pendingAutoInputRef.current;
            pendingAutoInputRef.current = {
                text: prev ? prev.text + text : text,
                method,
            };
            return autoInputQueueRef.current;
        }

        const doInput = async (inputText: string, inputMethod?: string) => {
            if (autoInputSessionIdRef.current !== sessionId) {
                return;
            }
            const effectiveMethod = inputMethod ?? (IS_MACOS ? "paste" : "inject");
            if (effectiveMethod === "paste" || effectiveMethod === "paste_then_inject") {
                await writeTemporaryClipboardText(inputText);
                await invoke("paste_clipboard", { text: inputText, method: effectiveMethod });
                finalSettleMsRef.current = Math.max(
                    finalSettleMsRef.current,
                    getAutoInputFinalSettleMs(effectiveMethod)
                );
                return;
            }

            // For inject mode, send in small chunks so stale previous-session text
            // can be interrupted quickly when a new session starts.
            if (effectiveMethod === "inject") {
                const chars = Array.from(inputText);
                let didInput = false;
                for (let i = 0; i < chars.length; i += 15) {
                    if (autoInputSessionIdRef.current !== sessionId) {
                        break;
                    }
                    const chunk = chars.slice(i, i + 15).join("");
                    await invoke("paste_clipboard", { text: chunk, method: "inject" });
                    didInput = true;
                    await new Promise((r) => setTimeout(r, 6)); // Small delay between chunks
                }
                if (didInput) {
                    finalSettleMsRef.current = Math.max(
                        finalSettleMsRef.current,
                        getAutoInputFinalSettleMs(effectiveMethod)
                    );
                }
            }
        };

        const processQueue = async () => {
            autoInputBusyRef.current = true;
            try {
                let currentText = text;
                let currentMethod = method;

                while (true) {
                    if (autoInputSessionIdRef.current !== sessionId) {
                        break;
                    }

                    if (currentText) {
                        await doInput(currentText, currentMethod);
                    }

                    const pending = pendingAutoInputRef.current;
                    if (pending) {
                        currentText = pending.text;
                        currentMethod = pending.method;
                        pendingAutoInputRef.current = null;
                    } else {
                        break;
                    }
                }
            } finally {
                autoInputBusyRef.current = false;
            }
        };

        autoInputQueueRef.current = autoInputQueueRef.current.then(
            () => processQueue(),
            () => processQueue()
        );

        return autoInputQueueRef.current;
    }, []);

    const realtimeAutoInputMethod = useCallback((method?: string) => {
        // Force simulation for realtime updating (cannot steal focus to paste repeatedly)
        if (!method || method === "paste") return "inject";
        return method; // Respect user preference if they chose something else explicitly.
    }, []);

    return {
        runAutoInput,
        resetAutoInputSession,
        invalidateStaleQueue,
        waitForAutoInputIdle,
        waitForAutoInputCompletion,
        realtimeAutoInputMethod,
        retainClipboardContent,
    };
}
