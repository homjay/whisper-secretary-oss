import { useState, useEffect, useRef, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { saveConfig, loadConfig, mergeConfig, type TranscriptionConfig } from "../services/providers";
import { type ThemeMode, applyThemeToDocument } from "../hooks/useTheme";
import { useI18n, type Language } from "../i18n";
import {
    DEFAULT_OPENAI_BASE_URL,
    DEFAULT_SILICONFLOW_BASE_URL,
    DEFAULT_ELEVENLABS_BASE_URL,
    DEFAULT_ALIYUN_BASE_URL,
    DEFAULT_QWEN_BASE_URL,
    DEFAULT_DOUBAO_BASE_URL,
    LOCAL_ENDPOINT_PRESETS,
    type LocalEndpointPreset
} from "../services/providers/constants";
import { DEFAULT_GLOBAL_SHORTCUT } from "../constants/settings";
import "./Settings.css";

const IS_MACOS = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);

interface AudioDevice {
    name: string;
    displayName?: string;
    isDefault: boolean;
}

interface SettingsProps {
    isOpen?: boolean;
    onClose?: () => void;
    variant?: "modal" | "inline";
    activeSection?: "models" | "device" | "shortcut" | "all";
    onNotify?: (type: "success" | "error", text: string) => void;
}

interface AutoInputPermissionStatus {
    platform: string;
    requires_accessibility: boolean;
    trusted: boolean;
}

function getDefaultModel(provider: string) {
    if (provider === "openai") return "whisper-1";
    if (provider === "siliconflow") return "FunAudioLLM/SenseVoiceSmall";
    if (provider === "elevenlabs") return "scribe_v2";
    if (provider === "doubao") return "volc.seedasr.sauc.duration";
    if (provider === "aliyun") return "fun-asr";
    if (provider === "qwen") return "Qwen/Qwen3-ASR-1.7B";
    return "";
}

function getDefaultBaseUrl(provider: string) {
    if (provider === "openai") return DEFAULT_OPENAI_BASE_URL;
    if (provider === "siliconflow") return DEFAULT_SILICONFLOW_BASE_URL;
    if (provider === "elevenlabs") return DEFAULT_ELEVENLABS_BASE_URL;
    if (provider === "aliyun") return DEFAULT_ALIYUN_BASE_URL;
    if (provider === "qwen") return DEFAULT_QWEN_BASE_URL;
    if (provider === "doubao") return DEFAULT_DOUBAO_BASE_URL;
    return "";
}

function isKnownModel(providerType: string, modelId?: string) {
    if (!modelId) return false;
    if (providerType === "openai") return ["whisper-1"].includes(modelId);
    if (providerType === "siliconflow") {
        return ["FunAudioLLM/SenseVoiceSmall", "TeleAI/TeleSpeechASR"].includes(modelId);
    }
    if (providerType === "elevenlabs") return ["scribe_v1", "scribe_v2", "scribe_v2_realtime"].includes(modelId);
    if (providerType === "doubao") {
        return ["volc.seedasr.sauc.duration", "volc.bigasr.sauc.duration", "volc.bigasr.auc_turbo"].includes(modelId);
    }
    if (providerType === "aliyun") return ["qwen3-asr-flash", "qwen3-asr-flash-realtime", "fun-asr"].includes(modelId);
    if (providerType === "qwen") return ["Qwen/Qwen3-ASR-1.7B", "Qwen/Qwen3-ASR-0.6B"].includes(modelId);
    return false;
}

const DOUBAO_MODEL_NAME_MAP: Record<string, string> = {
    "volc.seedasr.sauc.duration": "seedasr",
    "volc.bigasr.sauc.duration": "bigmodel",
    "volc.bigasr.auc_turbo": "bigmodel",
    "volc.seedasr.auc": "bigmodel",
};

function createDefaultBackends() {
    return {
        openai: { id: "openai", providerType: "openai", name: "OpenAI Whisper", apiKey: "", models: {}, selectedModelId: "whisper-1" },
        siliconflow: { id: "siliconflow", providerType: "siliconflow", name: "硅基流动", apiKey: "", models: {}, selectedModelId: "FunAudioLLM/SenseVoiceSmall" },
        elevenlabs: { id: "elevenlabs", providerType: "elevenlabs", name: "ElevenLabs", apiKey: "", models: {}, selectedModelId: "scribe_v2" },
        doubao: { id: "doubao", providerType: "doubao", name: "豆包 (火山)", apiKey: "", models: {}, selectedModelId: "volc.seedasr.sauc.duration" },
        aliyun: { id: "aliyun", providerType: "aliyun", name: "阿里云 (DashScope)", apiKey: "", models: {}, selectedModelId: "qwen3-asr-flash-realtime" },
        qwen: { id: "qwen", providerType: "qwen", name: "Qwen ASR (Local)", apiKey: "EMPTY", baseUrl: "http://localhost:8000/v1", models: {}, selectedModelId: "Qwen/Qwen3-ASR-1.7B" },
    };
}

export function Settings({
    isOpen = true,
    onClose,
    variant = "modal",
    activeSection: initialSection = "device",
    onNotify,
}: SettingsProps) {
    const handleClose = onClose ?? (() => { });
    const [isLoading, setIsLoading] = useState(true);
    const [isSaving, setIsSaving] = useState(false);
    const activeSection = initialSection;

    // Hierarchical state
    const [backends, setBackends] = useState<Record<string, any>>({});
    const [activeBackendId, setActiveBackendId] = useState<string>("elevenlabs");

    // Device state
    const [devices, setDevices] = useState<AudioDevice[]>([]);
    const [selectedDevice, setSelectedDevice] = useState("");

    // Shortcut state
    const [shortcut, setShortcut] = useState(DEFAULT_GLOBAL_SHORTCUT);
    const [enableGlobalShortcut, setEnableGlobalShortcut] = useState(true);
    const [isRecordingShortcut, setIsRecordingShortcut] = useState(false);
    const shortcutHandlerRef = useRef<((e: KeyboardEvent) => void) | null>(null);
    const shortcutMouseHandlerRef = useRef<((e: MouseEvent) => void) | null>(null);
    const shortcutRecordingRef = useRef(false);

    // Global settings
    const [autoInput, setAutoInput] = useState(true);
    const [autoCopyToClipboard, setAutoCopyToClipboard] = useState(true);
    const [autoInputMethod, setAutoInputMethod] = useState<"inject" | "paste" | "paste_then_inject">("inject");
    const [miniFollowInput, setMiniFollowInput] = useState(false);
    const [minimizeWindowOnRecord, setMinimizeWindowOnRecord] = useState(false);
    const [restoreFocusAfterShortcut, setRestoreFocusAfterShortcut] = useState(false);
    const [autoStopOnSilence, setAutoStopOnSilence] = useState(true);
    const [autoStopSilenceSeconds, setAutoStopSilenceSeconds] = useState(3);
    const [skipShortRecordings, setSkipShortRecordings] = useState(true);
    const [minRecordingDuration, setMinRecordingDuration] = useState(0.5);
    const [skipSilentRecordings, setSkipSilentRecordings] = useState(true);
    const [silenceThreshold, setSilenceThreshold] = useState(0.15);
    const [systemVolumeBehavior, setSystemVolumeBehavior] = useState<"none" | "mute" | "lower">("none");
    const [systemVolumeLowerLevel, setSystemVolumeLowerLevel] = useState(20);
    const [language, setLanguage] = useState<Language>("zh");
    const [theme, setTheme] = useState<ThemeMode>("auto");
    const [templates, setTemplates] = useState<TranscriptionConfig["templates"]>([]);
    const [activeTemplateId, setActiveTemplateId] = useState("default");
    const [historyEnabled, setHistoryEnabled] = useState(false);
    const [historySaveAudio, setHistorySaveAudio] = useState(false);
    const [historyRetentionDays, setHistoryRetentionDays] = useState(30);

    // UI state
    const [showApiKey, setShowApiKey] = useState(false);
    const [modelTab, setModelTab] = useState<"cloud" | "local">("cloud");
    const [isCustomModel, setIsCustomModel] = useState(false);
    const [permissionCheckBusy, setPermissionCheckBusy] = useState(false);
    const [permissionCheckText, setPermissionCheckText] = useState("");
    const [disableSystemNotifications, setDisableSystemNotifications] = useState(true);

    const currentBackend = backends[activeBackendId];
    const { t } = useI18n();
    const initialLanguage = useRef(language);

    const refreshDevices = useCallback(async () => {
        try {
            const deviceList = await invoke<AudioDevice[]>("list_input_devices");
            setDevices(deviceList);
            const current = await invoke<string>("get_current_input_device");
            setSelectedDevice(current);
        } catch (e) {
            console.error("Failed to list devices:", e);
        }
    }, []);

    const checkAutoInputPermission = useCallback(async (prompt = false) => {
        if (!IS_MACOS) return;
        try {
            setPermissionCheckBusy(true);
            const status = await invoke<AutoInputPermissionStatus>("check_auto_input_permission", { prompt });
            if (status.trusted) {
                setPermissionCheckText(t("settings.permissionGranted"));
            } else {
                setPermissionCheckText(t("settings.permissionDenied"));
            }
        } catch (e) {
            console.error("Failed to check auto input permission:", e);
            setPermissionCheckText(t("settings.permissionCheckFailed", { error: String(e) }));
        } finally {
            setPermissionCheckBusy(false);
        }
    }, []);

    // Load initial config and migrate
    const loadSettings = useCallback(async () => {
        setIsLoading(true);
        try {
            const config = await loadConfig() as any;
            const hasUsableBackends =
                config?.backends &&
                typeof config.backends === "object" &&
                Object.keys(config.backends).length > 0;
            const backendsMap: Record<string, any> = hasUsableBackends
                ? config.backends
                : createDefaultBackends();

            // Ensure doubao/aliyun/qwen exists even if config.backends was present but old
            if (!backendsMap.doubao) {
                backendsMap.doubao = { id: "doubao", providerType: "doubao", name: "豆包 (火山)", apiKey: "", models: {}, selectedModelId: "volc.seedasr.sauc.duration" };
            }
            if (!backendsMap.aliyun) {
                backendsMap.aliyun = { id: "aliyun", providerType: "aliyun", name: "阿里云 (DashScope)", apiKey: "", models: {}, selectedModelId: "qwen3-asr-flash-realtime" };
            }
            if (!backendsMap.qwen) {
                backendsMap.qwen = { id: "qwen", providerType: "qwen", name: "Qwen ASR (Local)", apiKey: "EMPTY", baseUrl: "http://localhost:8000/v1", models: {}, selectedModelId: "Qwen/Qwen3-ASR-1.7B" };
            }

            // Migration logic
            if (config && !config.backends) {
                const legacyProvider = config.provider || "elevenlabs";
                const targetId = legacyProvider === "replicate" ? "elevenlabs" : legacyProvider;

                if (backendsMap[targetId]) {
                    backendsMap[targetId].apiKey = config.apiKey || "";
                    backendsMap[targetId].baseUrl = config.baseUrl || "";
                    backendsMap[targetId].selectedModelId = config.model || getDefaultModel(targetId);
                }

                // Migrate custom providers
                (config.customProviders || []).forEach((p: any) => {
                    backendsMap[p.id] = {
                        id: p.id,
                        providerType: "custom",
                        name: p.name,
                        apiKey: p.apiKey,
                        baseUrl: p.baseUrl,
                        selectedModelId: p.model,
                        models: {}
                    };
                });

                // Migrate settingsByModel
                const settingsMap = config.settingsByModel || {};
                Object.entries(settingsMap).forEach(([key, settings]: [string, any]) => {
                    const parts = key.split(":");
                    if (parts.length >= 2) {
                        const [pType, mId] = parts;
                        if (backendsMap[pType]) {
                            backendsMap[pType].models[mId] = { ...settings };
                        }
                    }
                });

                // Migrate apiKeysByModel
                const apiKeysMap = config.apiKeysByModel || {};
                Object.entries(apiKeysMap).forEach(([key, keyVal]: [string, any]) => {
                    const parts = key.split(":");
                    if (parts.length >= 2) {
                        const [pType, mId] = parts;
                        if (backendsMap[pType]) {
                            if (!backendsMap[pType].models[mId]) backendsMap[pType].models[mId] = {};
                            backendsMap[pType].models[mId].apiKey = keyVal;
                        }
                    }
                });
            }

            // Normalize: Ensure any "customModels" (legacy array) are moved to "models" map
            Object.values(backendsMap).forEach((b: any) => {
                if (b.customModels && Array.isArray(b.customModels)) {
                    b.customModels.forEach((m: string) => {
                        if (!b.models[m]) {
                            b.models[m] = {}; // Initialize empty settings for this custom model
                        }
                    });
                    delete b.customModels; // Clean up
                }

                // NEW: Doubao Migration - Move global appId/resourceId/apiKey to model settings
                if (b.providerType === "doubao") {
                    if (b.selectedModelId === "seedasr_realtime") {
                        b.selectedModelId = "volc.seedasr.sauc.duration";
                    }
                    const mId = b.selectedModelId;
                    if (mId) {
                        if (!b.models[mId]) b.models[mId] = {};
                        if (!b.models[mId].appId && b.appId) b.models[mId].appId = b.appId;
                        if (!b.models[mId].apiKey && b.apiKey) b.models[mId].apiKey = b.apiKey;
                        if (!b.models[mId].resourceId) {
                            b.models[mId].resourceId = b.resourceId || mId;
                        }
                        // Auto-detect useRealtime for migration
                        if (b.models[mId].useRealtime === undefined) {
                            b.models[mId].useRealtime = mId.includes(".sauc.");
                        }
                    }
                }
            });

            setBackends(backendsMap);

            const activeId = (config?.activeBackendId || config?.provider || "elevenlabs");
            const normalizedActiveId = activeId === "replicate" ? "elevenlabs" : activeId;
            setActiveBackendId(backendsMap[normalizedActiveId] ? normalizedActiveId : "elevenlabs");

            const activeBackend = backendsMap[normalizedActiveId];
            if (activeBackend && activeBackend.providerType === "qwen") {
                setModelTab("local");
            } else {
                setModelTab("cloud");
            }

            if (config) {
                const loadedLanguage = config.language ?? "zh";
                setShortcut(config.shortcut || DEFAULT_GLOBAL_SHORTCUT);
                setEnableGlobalShortcut(config.enableGlobalShortcut ?? true);
                setAutoInput(config.autoInput ?? true);
                setAutoCopyToClipboard(config.autoCopyToClipboard ?? true);
                setAutoInputMethod(config.autoInputMethod ?? "inject");
                setMiniFollowInput(config.miniFollowInput ?? false);
                setMinimizeWindowOnRecord(config.minimizeWindowOnRecord ?? false);
                setRestoreFocusAfterShortcut(config.restoreFocusAfterShortcut ?? true);
                setAutoStopOnSilence(config.autoStopOnSilence ?? true);
                setAutoStopSilenceSeconds(config.autoStopSilenceSeconds ?? 3);
                setSkipShortRecordings(config.skipShortRecordings ?? true);
                setMinRecordingDuration(config.minRecordingDuration ?? 0.5);
                setSkipSilentRecordings(config.skipSilentRecordings ?? true);
                setSilenceThreshold(config.silenceThreshold ?? 0.15);
                setSystemVolumeBehavior(config.systemVolumeBehavior ?? "none");
                setSystemVolumeLowerLevel(config.systemVolumeLowerLevel ?? 20);
                setLanguage(loadedLanguage);
                initialLanguage.current = loadedLanguage;
                setTheme(config.theme || "auto");
                setSelectedDevice(config.preferredDevice || "");
                setDisableSystemNotifications(config.disableSystemNotifications ?? true);
                setTemplates(config.templates ?? []);
                setActiveTemplateId(config.activeTemplateId ?? "default");
                setHistoryEnabled(config.historyEnabled === true);
                setHistorySaveAudio(config.historySaveAudio === true);
                setHistoryRetentionDays(Math.max(1, config.historyRetentionDays ?? 30));
            }

            await refreshDevices();
            if (IS_MACOS) {
                await checkAutoInputPermission(false);
            }
        } catch (e) {
            console.error("Failed to load config:", e);
        } finally {
            setIsLoading(false);
        }
    }, [checkAutoInputPermission, refreshDevices]);

    useEffect(() => {
        loadSettings();
    }, [loadSettings]);

    // Apply theme preview immediately
    useEffect(() => {
        if (!isLoading) {
            applyThemeToDocument(theme);

            // If previewing auto, also listen for system changes
            if (theme === 'auto') {
                const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
                const handleChange = () => applyThemeToDocument('auto');
                mediaQuery.addEventListener('change', handleChange);
                return () => mediaQuery.removeEventListener('change', handleChange);
            }
        }
    }, [theme, isLoading]);

    const handleCancel = async () => {
        await loadSettings();
        onNotify?.("success", t("settings.restored"));
        if (onClose) onClose();
    };

    // If the current backend is using a non-listed model, keep the UI in custom mode.
    useEffect(() => {
        if (!currentBackend) return;
        if (currentBackend.providerType === "custom") {
            setIsCustomModel(true);
            return;
        }
        const modelId = currentBackend.selectedModelId || "";
        // Only automatically switch to custom mode if the model is truly unknown
        if (modelId) {
            const known = isKnownModel(currentBackend.providerType, modelId);
            const isConfigured = !!currentBackend.models?.[modelId];
            // If it's not known AND not already configured in our list, treat as custom input
            if (!known && !isConfigured) {
                setIsCustomModel(true);
            }
        }
    }, [activeBackendId, currentBackend?.providerType, currentBackend?.selectedModelId, currentBackend?.models]);

    // State management helpers
    const updateBackend = (updates: any) => {
        setBackends(prev => {
            const backend = prev[activeBackendId];
            if (!backend) return prev;

            const nextBackend = { ...backend, ...updates };

            // Ensure Doubao model settings are initialized
            if (backend.providerType === "doubao" && updates.selectedModelId) {
                const mId = updates.selectedModelId; // This is the resourceId now
                const models = { ...(nextBackend.models || {}) };
                if (!models[mId]) models[mId] = {};
                // The resourceId is the mId itself
                if (!models[mId].resourceId) {
                    models[mId].resourceId = mId;
                }
                if (!models[mId].modelName && DOUBAO_MODEL_NAME_MAP[mId]) {
                    models[mId].modelName = DOUBAO_MODEL_NAME_MAP[mId];
                }
                // Initialize useRealtime
                if (models[mId].useRealtime === undefined) {
                    models[mId].useRealtime = mId.includes(".sauc.");
                }
                nextBackend.models = models;
            }

            return {
                ...prev,
                [activeBackendId]: nextBackend
            };
        });
    };

    const updateModelSetting = (updates: any) => {
        const backend = backends[activeBackendId];
        if (!backend) return;
        const modelId = backend.selectedModelId || "";
        setBackends(prev => {
            const currentB = prev[activeBackendId];
            const updatedModels = { ...(currentB.models || {}) };
            updatedModels[modelId] = {
                ...(updatedModels[modelId] || {}),
                ...updates
            };
            return {
                ...prev,
                [activeBackendId]: {
                    ...currentB,
                    models: updatedModels
                }
            };
        });
    };

    const handleDeviceChange = async (deviceId: string) => {
        try {
            await invoke("set_input_device", { deviceName: deviceId });
            setSelectedDevice(deviceId);
        } catch (e) {
            console.error("Failed to set device:", e);
            onNotify?.("error", t("settings.cannotSwitchDevice"));
        }
    };

    const handleProviderChange = (id: string) => {
        const nextBackend = backends[id];
        if (nextBackend) {
            // Ensure a default model is selected if missing
            if (!nextBackend.selectedModelId) {
                const defaultModel = getDefaultModel(nextBackend.providerType);
                setBackends(prev => ({
                    ...prev,
                    [id]: {
                        ...prev[id],
                        selectedModelId: defaultModel,
                    }
                }));
            }

            if (nextBackend.providerType === "custom") {
                setIsCustomModel(true);
            } else {
                const modelId = nextBackend.selectedModelId || getDefaultModel(nextBackend.providerType);
                const known = isKnownModel(nextBackend.providerType, modelId);
                const isConfigured = !!nextBackend.models?.[modelId];
                setIsCustomModel(modelId !== "" && !known && !isConfigured);
            }
        } else {
            setIsCustomModel(false);
        }
        setActiveBackendId(id);
    };

    const handleModelTabChange = (tab: "cloud" | "local") => {
        setModelTab(tab);
        const CLOUD_IDS = ["openai", "elevenlabs", "siliconflow", "doubao", "aliyun"];
        if (tab === "local") {
            // Jump to qwen preset if currently on a cloud provider
            if (CLOUD_IDS.includes(activeBackendId)) {
                handleProviderChange("qwen");
            }
        } else {
            // Jump to a cloud provider if currently on a local endpoint (qwen or custom)
            if (!CLOUD_IDS.includes(activeBackendId)) {
                handleProviderChange("openai");
            }
        }
    };

    const stopRecordingShortcut = useCallback((nextShortcut?: string) => {
        if (nextShortcut) {
            setShortcut(nextShortcut);
        }
        if (shortcutHandlerRef.current) {
            window.removeEventListener("keydown", shortcutHandlerRef.current, true);
            document.removeEventListener("keydown", shortcutHandlerRef.current, true);
            document.body?.removeEventListener("keydown", shortcutHandlerRef.current, true);
            shortcutHandlerRef.current = null;
        }
        if (shortcutMouseHandlerRef.current) {
            window.removeEventListener("mousedown", shortcutMouseHandlerRef.current, true);
            document.removeEventListener("mousedown", shortcutMouseHandlerRef.current, true);
            document.body?.removeEventListener("mousedown", shortcutMouseHandlerRef.current, true);
            shortcutMouseHandlerRef.current = null;
        }
        void invoke("set_shortcut_capture_mode", { enabled: false }).catch(() => { });
        shortcutRecordingRef.current = false;
        setIsRecordingShortcut(false);
    }, []);

    const startRecordingShortcut = useCallback(() => {
        if (shortcutHandlerRef.current) {
            window.removeEventListener("keydown", shortcutHandlerRef.current, true);
            document.removeEventListener("keydown", shortcutHandlerRef.current, true);
            document.body?.removeEventListener("keydown", shortcutHandlerRef.current, true);
            shortcutHandlerRef.current = null;
        }
        if (shortcutMouseHandlerRef.current) {
            window.removeEventListener("mousedown", shortcutMouseHandlerRef.current, true);
            document.removeEventListener("mousedown", shortcutMouseHandlerRef.current, true);
            document.body?.removeEventListener("mousedown", shortcutMouseHandlerRef.current, true);
            shortcutMouseHandlerRef.current = null;
        }

        setIsRecordingShortcut(true);
        shortcutRecordingRef.current = true;
        window.focus();
        void getCurrentWindow().setFocus().catch(() => { });
        void invoke("set_shortcut_capture_mode", { enabled: true }).catch(() => { });

        const handler = (e: KeyboardEvent) => {
            if (!shortcutRecordingRef.current) return;
            if (e.repeat) return;

            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation?.();

            if (e.key === "Escape" || e.key === "Esc" || e.code === "Escape") {
                stopRecordingShortcut();
                return;
            }

            if (["Control", "Alt", "Shift", "Meta"].includes(e.key)) return;

            const keys = [];
            if (e.ctrlKey) keys.push("Ctrl");
            if (e.altKey) keys.push("Alt");
            if (e.shiftKey) keys.push("Shift");
            if (e.metaKey) keys.push("Command");

            const normalizedKey = (() => {
                const k = e.key;
                if (/^F(1[3-9]|2[0-4])$/.test(k)) return k;
                if (k === "BrowserBack" || k === "BrowserForward") return k;
                return k.toUpperCase();
            })();

            keys.push(normalizedKey);
            const shortcutStr = keys.join("+");
            stopRecordingShortcut(shortcutStr);
        };

        const mouseHandler = (e: MouseEvent) => {
            if (!shortcutRecordingRef.current) return;
            if (e.button !== 3 && e.button !== 4) return;

            e.preventDefault();
            e.stopPropagation();

            const base = e.button === 3 ? "Mouse4" : "Mouse5";
            const keys = [] as string[];
            if (e.ctrlKey) keys.push("Ctrl");
            if (e.altKey) keys.push("Alt");
            if (e.shiftKey) keys.push("Shift");
            if (e.metaKey) keys.push("Command");
            keys.push(base);

            stopRecordingShortcut(keys.join("+"));
        };

        shortcutHandlerRef.current = handler;
        window.addEventListener("keydown", handler, true);
        document.addEventListener("keydown", handler, true);
        document.body?.addEventListener("keydown", handler, true);

        shortcutMouseHandlerRef.current = mouseHandler;
        window.addEventListener("mousedown", mouseHandler, true);
        document.addEventListener("mousedown", mouseHandler, true);
        document.body?.addEventListener("mousedown", mouseHandler, true);
    }, [stopRecordingShortcut]);

    useEffect(() => {
        return () => {
            if (shortcutHandlerRef.current) {
                window.removeEventListener("keydown", shortcutHandlerRef.current, true);
                document.removeEventListener("keydown", shortcutHandlerRef.current, true);
                document.body?.removeEventListener("keydown", shortcutHandlerRef.current, true);
                shortcutHandlerRef.current = null;
            }
            if (shortcutMouseHandlerRef.current) {
                window.removeEventListener("mousedown", shortcutMouseHandlerRef.current, true);
                document.removeEventListener("mousedown", shortcutMouseHandlerRef.current, true);
                document.body?.removeEventListener("mousedown", shortcutMouseHandlerRef.current, true);
                shortcutMouseHandlerRef.current = null;
            }
            void invoke("set_shortcut_capture_mode", { enabled: false }).catch(() => { });
            shortcutRecordingRef.current = false;
        };
    }, []);

    useEffect(() => {
        let unlistenCancel: UnlistenFn | null = null;
        listen("shortcut-capture-cancel", () => {
            stopRecordingShortcut();
        }).then(f => {
            unlistenCancel = f;
        }).catch(() => { });
        return () => {
            if (unlistenCancel) unlistenCancel();
        };
    }, [stopRecordingShortcut]);

    const handleAddCustomProvider = () => {
        const id = crypto.randomUUID();
        const newBackend = {
            id,
            providerType: "custom",
            name: t("settings.addNewInterface"),
            apiKey: "",
            baseUrl: "",
            selectedModelId: "",
            // customModels removed
            models: {}
        };
        setBackends(prev => ({ ...prev, [id]: newBackend }));
        setActiveBackendId(id);
        setIsCustomModel(true);
    };

    // Create a local OpenAI-compatible endpoint backend from a preset (Local Models tab)
    const handleAddLocalProvider = (preset: LocalEndpointPreset) => {
        const id = crypto.randomUUID();
        const newBackend = {
            id,
            providerType: "custom",
            name: preset.name || t("settings.addNewInterface"),
            apiKey: preset.apiKey,
            baseUrl: preset.baseUrl,
            selectedModelId: preset.model,
            models: {}
        };
        setBackends(prev => ({ ...prev, [id]: newBackend }));
        setActiveBackendId(id);
        setIsCustomModel(!preset.model);
    };

    // Test reachability of a local endpoint by hitting {baseUrl}/models
    const [connectionStatus, setConnectionStatus] = useState<"idle" | "testing" | "ok" | "fail">("idle");
    const [connectionMessage, setConnectionMessage] = useState("");

    const handleTestConnection = async () => {
        const baseUrl = (currentBackend?.baseUrl || "").trim();
        if (!baseUrl) {
            setConnectionStatus("fail");
            setConnectionMessage(t("settings.connectionEmptyUrl"));
            return;
        }
        setConnectionStatus("testing");
        setConnectionMessage("");
        try {
            const msg = await invoke<string>("test_local_connection", {
                baseUrl,
                apiKey: currentBackend?.apiKey || "EMPTY",
            });
            setConnectionStatus("ok");
            setConnectionMessage(msg || t("settings.connectionOk"));
        } catch (e: any) {
            setConnectionStatus("fail");
            setConnectionMessage(typeof e === "string" ? e : (e?.message || t("settings.connectionFailed")));
        }
    };

    const handleDeleteCustomProvider = () => {
        if (["openai", "elevenlabs", "siliconflow", "doubao", "aliyun", "qwen"].includes(activeBackendId)) return;
        setBackends(prev => {
            const next = { ...prev };
            delete next[activeBackendId];
            return next;
        });
        // Stay within the current tab if possible
        setActiveBackendId(modelTab === "local" ? "qwen" : "elevenlabs");
    };

    const handleAddCustomModelToList = () => {
        const modelId = currentBackend.selectedModelId;
        if (!modelId) return;

        // Add to models map with default settings
        updateModelSetting({});
        setIsCustomModel(false);
    };

    const handleRemoveCustomModelFromList = (e?: React.MouseEvent, modelToRemove?: string) => {
        e?.stopPropagation();
        const modelId = modelToRemove || currentBackend.selectedModelId;
        if (!currentBackend.models?.[modelId]) return;

        setBackends(prev => {
            const currentB = prev[activeBackendId];
            const updatedModels = { ...(currentB.models || {}) };
            delete updatedModels[modelId];

            let newSelected = currentB.selectedModelId;
            if (currentB.selectedModelId === modelId) {
                newSelected = "";
            }

            return {
                ...prev,
                [activeBackendId]: {
                    ...currentB,
                    selectedModelId: newSelected,
                    models: updatedModels
                }
            };
        });
    };

    const handleSave = async () => {
        setIsSaving(true);
        try {
            const existingConfig = await loadConfig();
            // Clone backends to avoid mutating state
            const cleanedBackends = JSON.parse(JSON.stringify(backends));

            // Note: We no longer strip apiKey from models, as some providers (Doubao) use per-model credentials.

            const legacyModel = cleanedBackends?.[activeBackendId]?.selectedModelId || "";
            const legacyProvider = cleanedBackends?.[activeBackendId]?.providerType;
            const config: TranscriptionConfig = mergeConfig(existingConfig, {
                activeBackendId,
                backends: cleanedBackends,
                enableGlobalShortcut,
                shortcut: shortcut || DEFAULT_GLOBAL_SHORTCUT,
                autoCopyToClipboard,
                autoInput,
                autoInputMethod,
                miniFollowInput,
                minimizeWindowOnRecord,
                restoreFocusAfterShortcut,
                autoStopOnSilence,
                autoStopSilenceSeconds,
                skipShortRecordings,
                minRecordingDuration,
                skipSilentRecordings,
                silenceThreshold,
                systemVolumeBehavior,
                systemVolumeLowerLevel,
                language,
                theme,
                preferredDevice: selectedDevice,
                model: legacyModel || undefined,
                provider: legacyProvider || undefined,
                disableSystemNotifications,
                templates,
                activeTemplateId,
                historyEnabled,
                historySaveAudio: historyEnabled && historySaveAudio,
                historyRetentionDays: Math.max(1, historyRetentionDays),
            });

            await saveConfig(config);
            await invoke("update_global_shortcut", {
                shortcutStr: enableGlobalShortcut ? config.shortcut : "",
                restoreFocusAfterShortcut,
                miniFollowInput,
            });

            const languageChanged = initialLanguage.current !== language;
            await emit("config-updated", {});
            if (languageChanged) {
                await emit("language-changed", { language });
                initialLanguage.current = language;
                onNotify?.("success", language === 'zh' ? "语言设置已保存" : "Language settings saved");
            } else {
                onNotify?.("success", language === 'zh' ? "设置已保存" : "Settings saved");
            }

            if (onClose) onClose();
        } catch (e) {
            console.error("Failed to save settings:", e);
            onNotify?.("error", t("settings.saveFailed"));
        } finally {
            setIsSaving(false);
        }
    };

    if (!isOpen && variant === "modal") return null;

    const renderContent = () => {
        if (isLoading) return <div className="settings-loading">{t("settings.loading")}</div>;

        return (
            <div className="settings-content">
                <div className="settings-scroll-area">
                    <div className="tab-content">
                        {(activeSection === "device" || activeSection === "all") && (
                            <div className="settings-section">
                                <div className="settings-section-header">
                                    <div>
                                        <h3>{t("settings.deviceSection")}</h3>
                                        <p className="section-desc">{t("settings.deviceDesc")}</p>
                                    </div>
                                    <button className="refresh-btn" onClick={refreshDevices}>{t("settings.refreshDevice")}</button>
                                </div>
                                <div className="settings-section-body">
                                    <div className="form-group">
                                        <label>{t("settings.microphone")}</label>
                                        <select value={selectedDevice} onChange={(e) => handleDeviceChange(e.target.value)}>
                                            {devices.map((device) => (
                                                <option key={device.name} value={device.name}>
                                                    {device.displayName || device.name} {device.isDefault ? t("settings.default") : ""}
                                                </option>
                                            ))}
                                            {devices.length === 0 && <option value="">{t("settings.noDevice")}</option>}
                                        </select>
                                    </div>
                                </div>
                            </div>
                        )}

                        {(activeSection === "shortcut" || activeSection === "all") && (
                            <div className="settings-section">
                                <div className="settings-section-header">
                                    <div>
                                        <h3>{t("settings.shortcutSection")}</h3>
                                        <p className="section-desc">{t("settings.shortcutDesc")}</p>
                                    </div>
                                </div>
                                <div className="settings-section-body">
                                    <div className="form-group">
                                        <div className="checkbox-row">
                                            <label className="checkbox-label">
                                                <input
                                                    type="checkbox"
                                                    checked={enableGlobalShortcut}
                                                    onChange={(e) => setEnableGlobalShortcut(e.target.checked)}
                                                />
                                                <span className="toggle-title">{t("settings.enableGlobalShortcut")}</span>
                                            </label>
                                        </div>
                                    </div>
                                    {enableGlobalShortcut && (
                                        <div className="form-group">
                                            <label>{t("settings.recordShortcut")}</label>
                                            <div className="shortcut-recorder">
                                                <button
                                                    className={`record-btn ${isRecordingShortcut ? "recording" : ""}`}
                                                    onClick={startRecordingShortcut}
                                                >
                                                    {isRecordingShortcut ? t("settings.pressKey") : t("settings.recordNewShortcut")}
                                                </button>
                                                <span className="current-shortcut">{t("settings.currentShortcut", { shortcut: shortcut || DEFAULT_GLOBAL_SHORTCUT })}</span>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}

                        {(activeSection === "all") && (
                            <>
                                {/* 界面设置 */}
                                <div className="settings-section">
                                    <div className="settings-section-header">
                                        <div>
                                            <h3>{t("settings.languageSetting")}</h3>
                                            <p className="section-desc">{t("settings.languageHint")}</p>
                                        </div>
                                    </div>
                                    <div className="settings-section-body">
                                        <div className="form-group">
                                            <label>{t("settings.languageSetting")}</label>
                                            <select
                                                value={language}
                                                onChange={(e) => {
                                                    const newLang = e.target.value as Language;
                                                    setLanguage(newLang);
                                                    // 只保存到 localStorage，不立即刷新
                                                    localStorage.setItem('app-language', newLang);
                                                }}
                                            >
                                                <option value="zh">{t("settings.languageChinese")}</option>
                                                <option value="en">{t("settings.languageEnglish")}</option>
                                            </select>
                                        </div>
                                    </div>
                                </div>

                                {/* 主题设置 */}
                                <div className="settings-section">
                                    <div className="settings-section-header">
                                        <div>
                                            <h3>{t("settings.themeSetting")}</h3>
                                            <p className="section-desc">{t("settings.languageHint")}</p>
                                        </div>
                                    </div>
                                    <div className="settings-section-body">
                                        <div className="form-group">
                                            <label>{t("settings.theme")}</label>
                                            <select
                                                value={theme}
                                                onChange={(e) => setTheme(e.target.value as ThemeMode)}
                                            >
                                                <option value="auto">{t("settings.themeAuto")}</option>
                                                <option value="light">{t("settings.themeLight")}</option>
                                                <option value="dark">{t("settings.themeDark")}</option>
                                            </select>
                                        </div>
                                    </div>
                                </div>

                                {/* 输出与窗口 */}
                                <div className="settings-section">
                                    <div className="settings-section-header">
                                        <div>
                                            <h3>{t("settings.outputWindow")}</h3>
                                            <p className="section-desc">{t("settings.outputWindowDesc")}</p>
                                        </div>
                                    </div>
                                    <div className="settings-section-body">
                                        <div className="form-group">
                                            <div className="checkbox-row">
                                                <label className="checkbox-label">
                                                    <input type="checkbox" checked={autoInput} onChange={(e) => setAutoInput(e.target.checked)} />
                                                    <span className="toggle-title">{t("settings.autoInput")}</span>
                                                </label>
                                            </div>
                                        </div>
                                        <div className="form-group">
                                            <div className="checkbox-row">
                                                <label className="checkbox-label">
                                                    <input
                                                        type="checkbox"
                                                        checked={autoCopyToClipboard}
                                                        onChange={(e) => setAutoCopyToClipboard(e.target.checked)}
                                                    />
                                                    <span className="toggle-title">{t("settings.autoCopyToClipboard")}</span>
                                                </label>
                                            </div>
                                        </div>
                                        <div className="form-group">
                                            <label>{t("settings.autoInputMethod")}</label>
                                            <select
                                                value={autoInputMethod}
                                                onChange={(e) => setAutoInputMethod(e.target.value as "inject" | "paste" | "paste_then_inject")}
                                                disabled={!autoInput}
                                            >
                                                <option value="inject">{t("settings.autoInputInject")}</option>
                                                <option value="paste">{t("settings.autoInputPaste")}</option>
                                                <option value="paste_then_inject">{t("settings.autoInputPasteThenInject")}</option>
                                            </select>
                                        </div>
                                        {IS_MACOS && (
                                            <div className="form-group">
                                                <div className="permission-check-row">
                                                    <button
                                                        className="refresh-btn"
                                                        onClick={() => checkAutoInputPermission(true)}
                                                        disabled={permissionCheckBusy}
                                                    >
                                                        {permissionCheckBusy ? t("settings.checking") : t("settings.checkPermission")}
                                                    </button>
                                                    <span className="form-hint">{permissionCheckText || t("settings.permissionPending")}</span>
                                                </div>
                                            </div>
                                        )}
                                        <div className="form-group">
                                            <div className="checkbox-row">
                                                <label className="checkbox-label">
                                                    <input type="checkbox" checked={miniFollowInput} onChange={(e) => setMiniFollowInput(e.target.checked)} />
                                                    <span className="toggle-title">{t("settings.miniFollowInput")}</span>
                                                </label>
                                            </div>
                                        </div>
                                        <div className="form-group">
                                            <div className="checkbox-row">
                                                <label className="checkbox-label">
                                                    <input
                                                        type="checkbox"
                                                        checked={minimizeWindowOnRecord}
                                                        onChange={(e) => setMinimizeWindowOnRecord(e.target.checked)}
                                                    />
                                                    <span className="toggle-title">{t("settings.minimizeOnRecord")}</span>
                                                </label>
                                            </div>
                                        </div>
                                        <div className="form-group">
                                            <div className="checkbox-row">
                                                <label className="checkbox-label">
                                                    <input
                                                        type="checkbox"
                                                        checked={disableSystemNotifications}
                                                        onChange={(e) => setDisableSystemNotifications(e.target.checked)}
                                                    />
                                                    <span className="toggle-title">{t("settings.disableSystemNotifications") || "禁用系统通知"}</span>
                                                </label>
                                            </div>
                                        </div>
                                        <div className="form-group">
                                            <div className="checkbox-row">
                                                <label className="checkbox-label">
                                                    <input
                                                        type="checkbox"
                                                        checked={restoreFocusAfterShortcut}
                                                        onChange={(e) => setRestoreFocusAfterShortcut(e.target.checked)}
                                                    />
                                                    <span className="toggle-title">{t("settings.restoreFocus")}</span>
                                                </label>
                                            </div>
                                        </div>
                                    </div>
                                </div>

                                <div className="settings-section">
                                    <div className="settings-section-header">
                                        <div>
                                            <h3>{t("settings.historyPrivacy")}</h3>
                                            <p className="section-desc">{t("settings.historyPrivacyDesc")}</p>
                                        </div>
                                    </div>
                                    <div className="settings-section-body">
                                        <div className="form-group">
                                            <div className="checkbox-row">
                                                <label className="checkbox-label">
                                                    <input
                                                        type="checkbox"
                                                        checked={historyEnabled}
                                                        onChange={(e) => setHistoryEnabled(e.target.checked)}
                                                    />
                                                    <span className="toggle-title">{t("settings.saveTextHistory")}</span>
                                                </label>
                                            </div>
                                        </div>
                                        <div className="form-group">
                                            <div className="checkbox-row">
                                                <label className="checkbox-label">
                                                    <input
                                                        type="checkbox"
                                                        checked={historySaveAudio}
                                                        disabled={!historyEnabled}
                                                        onChange={(e) => setHistorySaveAudio(e.target.checked)}
                                                    />
                                                    <span className="toggle-title">{t("settings.saveAudioHistory")}</span>
                                                </label>
                                            </div>
                                        </div>
                                        <div className="form-group">
                                            <label>{t("settings.historyRetentionDays")}</label>
                                            <input
                                                type="number"
                                                min="1"
                                                max="3650"
                                                value={historyRetentionDays}
                                                disabled={!historyEnabled}
                                                onChange={(e) => {
                                                    const value = Number.parseInt(e.target.value, 10);
                                                    if (Number.isFinite(value)) setHistoryRetentionDays(Math.max(1, Math.min(3650, value)));
                                                }}
                                                className="inline-number"
                                            />
                                        </div>
                                    </div>
                                </div>



                                {/* 录音与静音检测 */}
                                <div className="settings-section">
                                    <div className="settings-section-header">
                                        <div>
                                            <h3>{t("settings.recordingSection")}</h3>
                                            <p className="section-desc">{t("settings.generalDesc")}</p>
                                        </div>
                                    </div>
                                    <div className="settings-section-body">
                                        <div className="form-group">
                                            <div className="checkbox-row">
                                                <label className="checkbox-label">
                                                    <input
                                                        type="checkbox"
                                                        checked={autoStopOnSilence}
                                                        onChange={(e) => setAutoStopOnSilence(e.target.checked)}
                                                    />
                                                    <span className="toggle-title">{t("settings.autoStopOnSilence")}</span>
                                                </label>
                                                <input
                                                    type="number"
                                                    min="0.1"
                                                    max="30"
                                                    step="0.1"
                                                    value={autoStopSilenceSeconds}
                                                    onChange={(e) => {
                                                        const next = parseFloat(e.target.value);
                                                        if (Number.isNaN(next)) return;
                                                        const clamped = Math.max(0.1, Math.min(30, next));
                                                        setAutoStopSilenceSeconds(Math.round(clamped * 10) / 10);
                                                    }}
                                                    className="inline-number"
                                                    title={t("settings.silenceDuration")}
                                                    disabled={!autoStopOnSilence}
                                                />
                                            </div>
                                            <div className="form-hint">{t("settings.silenceDuration")}.</div>
                                        </div>
                                        <div className="form-group">
                                            <div className="checkbox-row">
                                                <label className="checkbox-label">
                                                    <input type="checkbox" checked={skipShortRecordings} onChange={(e) => setSkipShortRecordings(e.target.checked)} />
                                                    <span className="toggle-title">{t("settings.skipShort")}</span>
                                                </label>
                                                {skipShortRecordings && (
                                                    <input
                                                        type="number"
                                                        min="0.5"
                                                        step="0.5"
                                                        value={minRecordingDuration}
                                                        onChange={(e) => setMinRecordingDuration(parseFloat(e.target.value))}
                                                        className="inline-number"
                                                    />
                                                )}
                                            </div>
                                        </div>
                                        <div className="form-group">
                                            <div className="checkbox-row">
                                                <label className="checkbox-label">
                                                    <input type="checkbox" checked={skipSilentRecordings} onChange={(e) => setSkipSilentRecordings(e.target.checked)} />
                                                    <span className="toggle-title">{t("settings.skipSilent")}</span>
                                                </label>
                                                <input
                                                    type="number"
                                                    min="0"
                                                    max="1"
                                                    step="0.01"
                                                    value={silenceThreshold}
                                                    onChange={(e) => {
                                                        const next = parseFloat(e.target.value);
                                                        if (Number.isNaN(next)) return;
                                                        setSilenceThreshold(Math.max(0, Math.min(1, next)));
                                                    }}
                                                    className="inline-number"
                                                    title={t("settings.silenceThreshold")}
                                                />
                                            </div>
                                            <div className="form-hint">
                                                {t("settings.thresholdHint")}
                                            </div>
                                        </div>
                                        <div className="form-group">
                                            <label>{t("settings.systemVolume")}</label>
                                            <select
                                                value={systemVolumeBehavior}
                                                onChange={(e) => setSystemVolumeBehavior(e.target.value as "none" | "mute" | "lower")}
                                            >
                                                <option value="none">{t("settings.volumeNone")}</option>
                                                <option value="mute">{t("settings.volumeMute")}</option>
                                                <option value="lower">{t("settings.volumeLower")}</option>
                                            </select>
                                        </div>
                                        {systemVolumeBehavior === "lower" && (
                                            <div className="form-group">
                                                <label>{t("settings.lowerVolumeTo", { level: systemVolumeLowerLevel })}</label>
                                                <input
                                                    type="range"
                                                    min="0"
                                                    max="100"
                                                    value={systemVolumeLowerLevel}
                                                    onChange={(e) => setSystemVolumeLowerLevel(parseInt(e.target.value))}
                                                    className="volume-slider"
                                                />
                                                <div className="form-hint">
                                                    {t("settings.lowerVolumeHint")}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </>
                        )}

                        {(activeSection === "models") && currentBackend && (
                            <div className="settings-section">
                                <div className="settings-section-header">
                                    <div>
                                        <h3>{t("settings.modelsSection")}</h3>
                                        <p className="section-desc">{t("settings.modelsDesc")}</p>
                                    </div>
                                </div>
                                <div className="settings-section-body">
                                    <div className="model-tab-header">
                                        <button
                                            className={`model-tab-btn ${modelTab === "cloud" ? "active" : ""}`}
                                            onClick={() => handleModelTabChange("cloud")}
                                        >
                                            {t("settings.cloudModels")}
                                        </button>
                                        <button
                                            className={`model-tab-btn ${modelTab === "local" ? "active" : ""}`}
                                            onClick={() => handleModelTabChange("local")}
                                        >
                                            {t("settings.localModels")}
                                        </button>
                                    </div>

                                    {modelTab === "local" ? (
                                        <div className="provider-selector local-providers">
                                            <button
                                                className={`provider-btn ${activeBackendId === "qwen" ? "active" : ""}`}
                                                onClick={() => handleProviderChange("qwen")}
                                            >
                                                {t("app.backendQwen")}
                                            </button>
                                            {Object.values(backends).filter(b => b.providerType === "custom").map(b => (
                                                <button
                                                    key={b.id}
                                                    className={`provider-btn ${activeBackendId === b.id ? "active" : ""}`}
                                                    onClick={() => handleProviderChange(b.id)}
                                                >
                                                    {b.name || t("settings.addNewInterface")}
                                                </button>
                                            ))}
                                            <select
                                                className="add-local-select"
                                                value=""
                                                onChange={(e) => {
                                                    const preset = LOCAL_ENDPOINT_PRESETS.find(p => p.id === e.target.value);
                                                    if (preset) handleAddLocalProvider(preset);
                                                }}
                                            >
                                                <option value="">+ {t("settings.addLocalEndpoint")}</option>
                                                {LOCAL_ENDPOINT_PRESETS.map(p => (
                                                    <option key={p.id} value={p.id}>
                                                        {p.id === "custom" ? t("settings.customEndpoint") : p.name}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    ) : (
                                        <div className="provider-groups">
                                            <div className="provider-group">
                                                <div className="provider-selector">
                                                    {["doubao", "aliyun", "siliconflow", "openai", "elevenlabs"].map(id => {
                                                        const b = backends[id];
                                                        if (!b) return null;
                                                        const displayName =
                                                            id === "doubao" ? t("app.backendDoubao")
                                                            : id === "aliyun" ? t("app.backendAliyun")
                                                            : id === "siliconflow" ? t("app.backendSiliconFlow")
                                                            : id === "openai" ? t("app.backendOpenAI")
                                                            : t("app.backendElevenLabs");
                                                        return (
                                                            <button
                                                                key={id}
                                                                className={`provider-btn ${activeBackendId === id ? "active" : ""}`}
                                                                onClick={() => handleProviderChange(id)}
                                                            >
                                                                {displayName}
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                            </div>
                                            <div className="provider-group">
                                                <div className="provider-group-title">{t("settings.customProviders")}</div>
                                                <div className="provider-selector">
                                                    {Object.values(backends).filter(b => b.providerType === "custom").map(b => (
                                                        <button
                                                            key={b.id}
                                                            className={`provider-btn ${activeBackendId === b.id ? "active" : ""}`}
                                                            onClick={() => handleProviderChange(b.id)}
                                                        >
                                                            {b.name}
                                                        </button>
                                                    ))}
                                                    <button className="add-btn" onClick={handleAddCustomProvider}>+</button>
                                                </div>
                                            </div>
                                        </div>
                                    )}

                                    <div className="backend-config">
                                        {currentBackend.providerType === "custom" && (
                                            <div className="form-group">
                                                <label>{t("settings.interfaceName")}</label>
                                                <div className="name-row">
                                                    <input
                                                        type="text"
                                                        value={currentBackend.name}
                                                        onChange={(e) => updateBackend({ name: e.target.value })}
                                                        autoComplete="off"
                                                    />
                                                    <button className="delete-btn" onClick={handleDeleteCustomProvider}>{t("settings.delete")}</button>
                                                </div>
                                            </div>
                                        )}

                                        {/* 模型选择 */}
                                        <div className="form-group">
                                            <label>{t("settings.modelSelect")}</label>
                                            {!isCustomModel && currentBackend.providerType !== "custom" ? (
                                                <div className="model-select-row">
                                                    <select
                                                        value={currentBackend.selectedModelId}
                                                        onChange={(e) => {
                                                            if (e.target.value === "custom") setIsCustomModel(true);
                                                            else updateBackend({ selectedModelId: e.target.value });
                                                        }}
                                                    >
                                                        <optgroup label={currentBackend.providerType === "doubao" ? t("settings.builtinResources") : t("settings.builtinModels")}>
                                                            {currentBackend.providerType === "elevenlabs" && (
                                                                <>
                                                                    <option value="scribe_v1">{t("settings.scribeV1")}</option>
                                                                    <option value="scribe_v2">{t("settings.scribeV2")}</option>
                                                                    <option value="scribe_v2_realtime">{t("settings.scribeV2Realtime")}</option>
                                                                </>
                                                            )}
                                                            {currentBackend.providerType === "openai" && <option value="whisper-1">{t("settings.whisper1")}</option>}
                                                            {currentBackend.providerType === "siliconflow" && (
                                                                <>
                                                                    <option value="FunAudioLLM/SenseVoiceSmall">{t("settings.senseVoiceSmall")}</option>
                                                                    <option value="TeleAI/TeleSpeechASR">{t("settings.teleSpeechASR")}</option>
                                                                </>
                                                            )}
                                                            {currentBackend.providerType === "doubao" && (
                                                                <>
                                                                    <option value="volc.seedasr.sauc.duration">{t("settings.doubaoRealtime")}</option>
                                                                    <option value="volc.bigasr.sauc.duration">{t("settings.doubaoRealtimeV1")}</option>
                                                                    <option value="volc.bigasr.auc_turbo">{t("settings.doubaoFlash")}</option>
                                                                </>
                                                            )}
                                                            {currentBackend.providerType === "aliyun" && (
                                                                <>
                                                                    <option value="qwen3-asr-flash">{t("settings.qwen3AsrFlash")}</option>
                                                                    <option value="qwen3-asr-flash-realtime">{t("settings.qwen3AsrFlashRealtime")}</option>
                                                                    <option value="fun-asr">{t("settings.funAsr")}</option>
                                                                </>
                                                            )}
                                                            {currentBackend.providerType === "qwen" && (
                                                                <>
                                                                    <option value="Qwen/Qwen3-ASR-1.7B">{t("settings.qwen3Asr17b")}</option>
                                                                    <option value="Qwen/Qwen3-ASR-0.6B">{t("settings.qwen3Asr06b")}</option>
                                                                </>
                                                            )}
                                                        </optgroup>
                                                        <optgroup label={currentBackend.providerType === "doubao" ? t("settings.customResources") : t("settings.customModels")}>
                                                            {Object.keys(currentBackend.models || {})
                                                                .filter(m => !isKnownModel(currentBackend.providerType, m))
                                                                .map((m: string) => (
                                                                    <option key={m} value={m}>{m} ({t("settings.custom")})</option>
                                                                ))}
                                                        </optgroup>
                                                        <option value="custom">{currentBackend.providerType === "doubao" ? t("settings.addNewResource") : t("settings.addNewModel")}</option>
                                                    </select>
                                                    {/* Only show delete button for custom configured models */}
                                                    {!isKnownModel(currentBackend.providerType, currentBackend.selectedModelId) &&
                                                        currentBackend.models?.[currentBackend.selectedModelId] && (
                                                            <button
                                                                className="delete-btn"
                                                                onClick={(e) => handleRemoveCustomModelFromList(e, currentBackend.selectedModelId)}
                                                                title={t("settings.remove")}
                                                            >×</button>
                                                        )}
                                                </div>
                                            ) : (
                                                <div className="custom-model-row">
                                                    <input
                                                        type="text"
                                                        value={currentBackend.selectedModelId}
                                                        onChange={(e) => updateBackend({ selectedModelId: e.target.value })}
                                                        autoFocus
                                                        placeholder={currentBackend.providerType === "doubao" ? t("settings.inputResourceId") : t("settings.inputModelId")}
                                                        autoComplete="off"
                                                    />
                                                    {currentBackend.providerType !== "custom" && (
                                                        <>
                                                            <button onClick={handleAddCustomModelToList}>{t("settings.saveToList")}</button>
                                                            <button onClick={() => setIsCustomModel(false)}>{t("settings.cancelEdit")}</button>
                                                        </>
                                                    )}
                                                </div>
                                            )}
                                        </div>

                                        {/* API Key 和 Base URL */}
                                        {currentBackend.providerType !== "doubao" && (
                                            <div className="form-group">
                                                <label>{currentBackend.providerType === "doubao" ? t("settings.accessToken") : t("settings.apiKey")}</label>
                                                <div className="password-row">
                                                    <input
                                                        type={showApiKey ? "text" : "password"}
                                                        value={currentBackend.apiKey || ""}
                                                        onChange={(e) => updateBackend({ apiKey: e.target.value })}
                                                        autoComplete="off"
                                                    />
                                                    <button onClick={() => setShowApiKey(!showApiKey)}>{showApiKey ? t("settings.hide") : t("settings.show")}</button>
                                                </div>
                                            </div>
                                        )}

                                        {(currentBackend.providerType === "custom" || currentBackend.providerType === "qwen") && (
                                            <div className="form-group">
                                                <label>{t("settings.baseUrl")}</label>
                                                <input
                                                    type="text"
                                                    value={currentBackend.baseUrl || ""}
                                                    onChange={(e) => {
                                                        updateBackend({ baseUrl: e.target.value });
                                                        if (connectionStatus !== "idle") setConnectionStatus("idle");
                                                    }}
                                                    placeholder={getDefaultBaseUrl(currentBackend.providerType) || t("settings.baseUrlPlaceholder")}
                                                    autoComplete="off"
                                                />
                                                {modelTab === "local" && (
                                                    <div className="connection-test-row">
                                                        <button
                                                            className="test-connection-btn"
                                                            onClick={handleTestConnection}
                                                            disabled={connectionStatus === "testing"}
                                                        >
                                                            {connectionStatus === "testing" ? t("settings.testing") : t("settings.testConnection")}
                                                        </button>
                                                        {connectionStatus === "ok" && (
                                                            <span className="connection-msg ok">✓ {connectionMessage}</span>
                                                        )}
                                                        {connectionStatus === "fail" && (
                                                            <span className="connection-msg fail">✗ {connectionMessage}</span>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                        )}

                                        {/* Doubao 特殊配置 */}
                                        {currentBackend.providerType === "doubao" && (
                                            <div className="doubao-model-config">
                                                <div className="form-group checkbox-group">
                                                    <label>
                                                        <input
                                                            type="checkbox"
                                                            checked={currentBackend.models?.[currentBackend.selectedModelId]?.useRealtime ?? currentBackend.selectedModelId.includes(".sauc.")}
                                                            onChange={(e) => updateModelSetting({ useRealtime: e.target.checked })}
                                                        />
                                                        <span className="toggle-title">{t("settings.enableRealtime")}</span>
                                                    </label>
                                                </div>
                                                <div className="form-group">
                                                    <label>{t("settings.appId")}</label>
                                                    <input
                                                        type="text"
                                                        value={currentBackend.models?.[currentBackend.selectedModelId]?.appId || ""}
                                                        onChange={(e) => updateModelSetting({ appId: e.target.value })}
                                                        placeholder={t("settings.appIdPlaceholder")}
                                                        autoComplete="off"
                                                    />
                                                </div>
                                                <div className="form-group">
                                                    <label>{t("settings.accessTokenModel")}</label>
                                                    <div className="password-row">
                                                        <input
                                                            type={showApiKey ? "text" : "password"}
                                                            value={currentBackend.models?.[currentBackend.selectedModelId]?.apiKey || ""}
                                                            onChange={(e) => updateModelSetting({ apiKey: e.target.value })}
                                                            placeholder={t("settings.accessTokenPlaceholder")}
                                                            autoComplete="off"
                                                        />
                                                        <button onClick={() => setShowApiKey(!showApiKey)}>{showApiKey ? t("settings.hide") : t("settings.show")}</button>
                                                    </div>
                                                </div>
                                                <div className="form-group">
                                                    <label>{t("settings.modelName")}</label>
                                                    <input
                                                        type="text"
                                                        value={currentBackend.models?.[currentBackend.selectedModelId]?.modelName || (currentBackend.selectedModelId.includes("seedasr") ? "seedasr" : "bigmodel")}
                                                        onChange={(e) => updateModelSetting({ modelName: e.target.value })}
                                                        placeholder={t("settings.modelNamePlaceholder")}
                                                        autoComplete="off"
                                                    />
                                                </div>
                                                <div className="form-group">
                                                    <label>{t("settings.instanceId")}</label>
                                                    <input
                                                        type="text"
                                                        value={currentBackend.models?.[currentBackend.selectedModelId]?.resourceId || currentBackend.selectedModelId}
                                                        onChange={(e) => {
                                                            const val = e.target.value;
                                                            // Update BOTH to keep identity consistent
                                                            updateBackend({ selectedModelId: val });
                                                            updateModelSetting({ resourceId: val });
                                                        }}
                                                        placeholder={t("settings.instanceIdPlaceholder")}
                                                        autoComplete="off"
                                                    />
                                                </div>
                                            </div>
                                        )}

                                        <div className="form-group">
                                            <label>{t("settings.language")}</label>
                                            <input
                                                type="text"
                                                value={currentBackend.models?.[currentBackend.selectedModelId]?.language || ""}
                                                onChange={(e) => updateModelSetting({ language: e.target.value })}
                                                placeholder={t("settings.languagePlaceholder")}
                                                autoComplete="off"
                                            />
                                        </div>

                                        {currentBackend.providerType === "elevenlabs" && (
                                            <div className="advanced-options">
                                                <div className="form-group checkbox-group">
                                                    <label>
                                                        <input
                                                            type="checkbox"
                                                            checked={currentBackend.models?.[currentBackend.selectedModelId]?.tagAudioEvents ?? false}
                                                            onChange={(e) => updateModelSetting({ tagAudioEvents: e.target.checked })}
                                                        />
                                                        <span className="toggle-title">{t("settings.tagAudioEvents")}</span>
                                                    </label>
                                                </div>
                                                <div className="form-group checkbox-group">
                                                    <label>
                                                        <input
                                                            type="checkbox"
                                                            checked={currentBackend.models?.[currentBackend.selectedModelId]?.diarize ?? false}
                                                            onChange={(e) => updateModelSetting({ diarize: e.target.checked })}
                                                        />
                                                        <span className="toggle-title">{t("settings.diarize")}</span>
                                                    </label>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
                <div className="settings-footer">
                    <button className="cancel-btn" onClick={handleCancel}>{t("settings.cancel")}</button>
                    <button className="save-btn" onClick={handleSave} disabled={isSaving}>
                        {isSaving ? t("settings.saving") : t("settings.save")}
                    </button>
                </div>
            </div >
        );
    };

    if (variant === "inline") {
        return <div className="settings-inline-container">{renderContent()}</div>;
    }

    return (
        <div className="settings-modal-overlay" onClick={handleClose}>
            <div className="settings-modal-window" onClick={(e) => e.stopPropagation()}>
                <div className="settings-modal-header">
                    <h2>{t("settings.title")}</h2>
                    <button className="close-x" onClick={handleClose}>×</button>
                </div>
                {renderContent()}
            </div>
        </div>
    );
}
