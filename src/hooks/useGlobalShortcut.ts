import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { unregister } from "@tauri-apps/plugin-global-shortcut";
import { loadConfig } from "../services/providers";
import { DEFAULT_SILENCE_THRESHOLD, DEFAULT_AUTO_STOP_SECONDS } from "./useRecordingConstants";
import { EVENTS } from "../constants/events";
import { DEFAULT_GLOBAL_SHORTCUT } from "../constants/settings";

type StopRecordingOptions = {
    allowProcessingState?: boolean;
};

export function useGlobalShortcut({
    stateRef,
    silenceThresholdRef,
    autoStopOnSilenceRef,
    autoStopSilenceMsRef,
    skipShortRecordingsRef,
    minRecordingDurationMsRef,
    startRecordingRef,
    stopRecordingRef,
    startFromShortcutRef,
}: {
    stateRef: React.MutableRefObject<string>;
    silenceThresholdRef: React.MutableRefObject<number>;
    autoStopOnSilenceRef: React.MutableRefObject<boolean>;
    autoStopSilenceMsRef: React.MutableRefObject<number>;
    skipShortRecordingsRef: React.MutableRefObject<boolean>;
    minRecordingDurationMsRef: React.MutableRefObject<number>;
    startRecordingRef: React.MutableRefObject<() => Promise<void>>;
    stopRecordingRef: React.MutableRefObject<(options?: StopRecordingOptions) => Promise<void>>;
    startFromShortcutRef: React.MutableRefObject<boolean>;
}) {
    const shortcutStateRef = useRef<{
        active: string;
        restoreFocus: boolean;
        miniFollowInput: boolean;
        unlisten: (() => void) | null;
    }>({ active: "", restoreFocus: false, miniFollowInput: false, unlisten: null });

    useEffect(() => {
        const lastPreferredDeviceRef = { current: "" as string };
        let retryTimer: number | null = null;
        let healthCheckTimer: number | null = null;

        const clearRetryTimer = () => {
            if (retryTimer !== null) {
                window.clearTimeout(retryTimer);
                retryTimer = null;
            }
        };

        const updateFromConfig = async (forceSync = false) => {
            const config = await loadConfig();
            silenceThresholdRef.current = config?.silenceThreshold ?? DEFAULT_SILENCE_THRESHOLD;
            autoStopOnSilenceRef.current = config?.autoStopOnSilence ?? true;
            const seconds = config?.autoStopSilenceSeconds ?? DEFAULT_AUTO_STOP_SECONDS;
            autoStopSilenceMsRef.current = Math.max(0.1, Math.min(30, seconds)) * 1000;
            skipShortRecordingsRef.current = config?.skipShortRecordings ?? true;
            const minSeconds = config?.minRecordingDuration ?? 1.0;
            minRecordingDurationMsRef.current = Math.max(0, minSeconds) * 1000;

            const shouldEnable = config?.enableGlobalShortcut === true;
            const newShortcut = config?.shortcut || DEFAULT_GLOBAL_SHORTCUT;
            const restoreFocusAfterShortcut = config?.restoreFocusAfterShortcut === true;
            const miniFollowInput = config?.miniFollowInput === true;
            const currentActive = shortcutStateRef.current.active;
            const currentRestoreFocus = shortcutStateRef.current.restoreFocus;
            const currentMiniFollowInput = shortcutStateRef.current.miniFollowInput;

            const unregisterShortcut = async () => {
                const current = shortcutStateRef.current.active;
                if (current) {
                    try {
                        await unregister(current);
                    } catch (e) {
                        console.warn("[Shortcut] Unregister failed:", e);
                    }
                    shortcutStateRef.current.active = "";
                }
            };

            if (!shouldEnable) {
                if (currentActive) {
                    await unregisterShortcut();
                }
                await invoke("update_global_shortcut", {
                    shortcutStr: "",
                    restoreFocusAfterShortcut,
                    miniFollowInput,
                });
                shortcutStateRef.current.restoreFocus = restoreFocusAfterShortcut;
                shortcutStateRef.current.miniFollowInput = miniFollowInput;
                clearRetryTimer();
                return;
            }

            if (
                forceSync ||
                currentActive !== newShortcut ||
                currentRestoreFocus !== restoreFocusAfterShortcut ||
                currentMiniFollowInput !== miniFollowInput
            ) {
                try {
                    await invoke("update_global_shortcut", {
                        shortcutStr: newShortcut,
                        restoreFocusAfterShortcut,
                        miniFollowInput,
                    });
                    shortcutStateRef.current.active = newShortcut;
                    shortcutStateRef.current.restoreFocus = restoreFocusAfterShortcut;
                    shortcutStateRef.current.miniFollowInput = miniFollowInput;
                    clearRetryTimer();
                } catch (err) {
                    console.error("[Shortcut] Failed to update global shortcut:", err);
                    scheduleRetry();
                }
            }

            if (config?.preferredDevice && lastPreferredDeviceRef.current !== config.preferredDevice) {
                lastPreferredDeviceRef.current = config.preferredDevice;
                await invoke("set_input_device", { deviceName: config.preferredDevice });
            }
        };

        const scheduleRetry = () => {
            if (retryTimer !== null) return;
            retryTimer = window.setTimeout(() => {
                retryTimer = null;
                if (stateRef.current === "recording") return;
                updateFromConfig(true).catch((err) => {
                    console.warn("[Shortcut] Retry failed:", err);
                    scheduleRetry();
                });
            }, 3000);
        };

        // Initial setup
        updateFromConfig(true).catch((err) => {
            console.warn("[Shortcut] Initial setup failed:", err);
            scheduleRetry();
        });

        // Listen for config updates
        listen(EVENTS.CONFIG_UPDATED, () => {
            updateFromConfig(true).catch((err) => {
                console.warn("[Shortcut] Config sync failed:", err);
                scheduleRetry();
            });
        }).then((unlisten: UnlistenFn) => {
            shortcutStateRef.current.unlisten = unlisten;
        });

        const healShortcut = () => {
            if (stateRef.current === "recording") return;
            updateFromConfig(true).catch((err) => {
                console.warn("[Shortcut] Health-check sync failed:", err);
                scheduleRetry();
            });
        };

        const onFocus = () => healShortcut();
        const onVisibilityChange = () => {
            if (document.visibilityState === "visible") {
                healShortcut();
            }
        };

        window.addEventListener("focus", onFocus);
        document.addEventListener("visibilitychange", onVisibilityChange);
        healthCheckTimer = window.setInterval(healShortcut, 30000);

        // Handle system shortcuts triggered from backend
        let isMounted = true;
        const unlistenShortcut = listen("shortcut-start", () => {
            console.log("[Shortcut] start event received");
            if (isMounted) {
                startFromShortcutRef.current = true;
                if (stateRef.current === "recording") {
                    stopRecordingRef.current();
                } else if (stateRef.current === "idle") {
                    startRecordingRef.current();
                }
            }
        });

        return () => {
            isMounted = false;
            unlistenShortcut.then(fn => fn());
            window.removeEventListener("focus", onFocus);
            document.removeEventListener("visibilitychange", onVisibilityChange);
            if (retryTimer !== null) window.clearTimeout(retryTimer);
            if (healthCheckTimer !== null) window.clearInterval(healthCheckTimer);
            if (shortcutStateRef.current.unlisten) shortcutStateRef.current.unlisten();
        };
    }, [
        stateRef,
        silenceThresholdRef,
        autoStopOnSilenceRef,
        autoStopSilenceMsRef,
        skipShortRecordingsRef,
        minRecordingDurationMsRef,
        startRecordingRef,
        stopRecordingRef,
        startFromShortcutRef,
    ]);

    return { shortcutStateRef };
}
