import { useState, useEffect } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useTheme } from "./hooks/useTheme";
import { useRecording } from "./hooks/useRecording";
import { Settings } from "./components/Settings";
import MiniRecorder from "./components/MiniRecorder";
import UploadTranscription from "./components/UploadTranscription";
import { Toast, useToast } from "./components/Toast";
import PendingTranscriptRecovery from "./components/PendingTranscriptRecovery";
import { HistoryView } from "./components/HistoryView";
import { PolishingSettings } from "./components/PolishingSettings";
import { loadConfig } from "./services/providers";
import { useI18n } from "./i18n";
import { DEFAULT_GLOBAL_SHORTCUT } from "./constants/settings";
import appIconUrl from "../src-tauri/icons/app-icon.png";
import "./App.css";

function MainApp() {
  const appVersion = __APP_VERSION__ || "0.0.0";
  const { t } = useI18n();
  const [currentShortcut, setCurrentShortcut] = useState(DEFAULT_GLOBAL_SHORTCUT);
  const [, forceUpdate] = useState(0);
  const [configSummary, setConfigSummary] = useState({
    provider: "elevenlabs",
    model: "scribe_v2",
    modelName: "",
    preferredDevice: "",
    language: "",
    enableGlobalShortcut: false,
    autoInput: true,
    autoCopyToClipboard: true,
  });
  const toast = useToast();
  const [isCopied, setIsCopied] = useState(false);
  useTheme(); // Initialize theme on mount


  // Load shortcut and config from config and listen for updates
  useEffect(() => {
    const getConfigSummary = (config: any) => {
      const activeId = config.activeBackendId || config.provider || "elevenlabs";
      // Normalize activeId if needed (e.g. replicate -> elevenlabs legacy)
      const normalizedId = activeId === "replicate" ? "elevenlabs" : activeId;

      const backend = config.backends?.[normalizedId];
      const provider = backend?.providerType || config.provider || "elevenlabs";
      const model = backend?.selectedModelId || config.model || (provider === "openai" ? "" : "scribe_v2");

      // Resolve language and other model specific fields
      const modelSettings = backend?.models?.[model];
      const language = modelSettings?.language || config.language || "";
      const modelName = modelSettings?.modelName || "";

      return {
        provider,
        model,
        modelName,
        preferredDevice: config.preferredDevice || "",
        language,
        enableGlobalShortcut: config.enableGlobalShortcut || false,
        autoInput: config.autoInput !== false,
        autoCopyToClipboard: config.autoCopyToClipboard !== false,
      };
    };

    const initApp = async () => {
      const config = await loadConfig() as any;
      if (config) {
        if (config.shortcut) {
          setCurrentShortcut(config.shortcut);
        }
        setConfigSummary(getConfigSummary(config));

        if (config.preferredDevice) {
          try {
            const label = getCurrentWindow().label;
            if (label === "main") {
              await invoke("set_input_device", { deviceName: config.preferredDevice });
              console.log("[App] Restored input device:", config.preferredDevice);
            }
          } catch (e) {
            console.error("[App] Failed to restore device:", e);
          }
        }
      }
    };

    initApp();

    // Listen for config updates
    const unlistenPromise = listen("config-updated", async () => {
      const config = await loadConfig() as any;
      if (config) {
        if (config.shortcut) setCurrentShortcut(config.shortcut);
        setConfigSummary(getConfigSummary(config));

        if (config.preferredDevice) {
          try {
            const label = getCurrentWindow().label;
            if (label === "main") {
              await invoke("set_input_device", { deviceName: config.preferredDevice });
              console.log("[App] Updated input device:", config.preferredDevice);
            }
          } catch (e) {
            console.error("[App] Failed to update device:", e);
          }
        }
      }
    });

    // Listen for language changes and force re-render
    const unlistenLangPromise = listen("language-changed", async () => {
      console.log("[App] Language changed, forcing re-render");
      forceUpdate(prev => prev + 1);
    });

    return () => {
      unlistenPromise.then((unlisten: UnlistenFn) => unlisten());
      unlistenLangPromise.then((unlisten: UnlistenFn) => unlisten());
    };
  }, []);

  const {
    state,
    isTransitioning,
    duration,
    lastTranscription,
    toggleRecording,
    copyToClipboard,
    audioLevel,
  } = useRecording({
    autoCopyToClipboard: configSummary.autoCopyToClipboard,
    autoInput: configSummary.autoInput,
    onError: (err) => {
      const message = String(err).trim();
      if (!message) return;
      toast.error(`${t("app.errorPrefix")}${message}`);
    },
  });

  const formatDuration = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, "0")} `;
  };

  // Parse shortcut string to display as <kbd> elements
  const renderShortcut = (shortcut: string) => {
    const keys = shortcut.split("+");
    return keys.map((key, i) => (
      <span key={i}>
        <kbd>{key}</kbd>
        {i < keys.length - 1 && " + "}
      </span>
    ));
  };

  const handleCopy = async () => {
    await copyToClipboard();
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 2000);
  };

  const [currentTab, setCurrentTab] = useState<
    "overview" | "history" | "models" | "upload" | "settings" | "polishing"
  >("overview");
  const [isNavOpen, setIsNavOpen] = useState(false);

  const lastPreview = lastTranscription
    ? `${lastTranscription.slice(0, 120)}${lastTranscription.length > 120 ? "..." : ""}`
    : t("app.noTranscription");

  return (
    <div className="app app-shell" data-tauri-drag-region>
      <Toast messages={toast.messages} onDismiss={toast.dismissToast} />

      <PendingTranscriptRecovery />

      {/* Mobile Header - Only visible on small screens */}
      <header className="mobile-header">
        <button
          className="mobile-menu-btn"
          onClick={() => setIsNavOpen(true)}
          title={t("app.viewFullMenu")}
          aria-label={t("app.viewFullMenu")}
        >
          <div className="rail-logo">
            <img className="app-logo-mark" src={appIconUrl} alt="" aria-hidden="true" />
          </div>
          <span className="mobile-menu-indicator" aria-hidden="true">
            <svg className="mobile-menu-icon" viewBox="0 0 24 24" fill="none">
              <path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </span>
        </button>
        <h1 className="mobile-app-title">{t("app.title")}</h1>
      </header>

      <div className="app-body">
        {/* Permanent Icon Rail */}
        <aside className="nav-side-rail">
          <button
            className="rail-brand-btn"
            onClick={() => setIsNavOpen(true)}
            title={t("app.viewFullMenu")}
          >
            <div className="rail-logo">
              <img className="app-logo-mark" src={appIconUrl} alt="" aria-hidden="true" />
            </div>
          </button>
          <nav className="rail-nav">
            <button
              className={`rail-btn ${currentTab === "overview" ? "active" : ""}`}
              onClick={() => setCurrentTab("overview")}
              title={t("app.overview")}
            >
              <svg className="rail-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><polyline points="9 22 9 12 15 12 15 22" /></svg>
            </button>
            <button
              className={`rail-btn ${currentTab === "history" ? "active" : ""}`}
              onClick={() => setCurrentTab("history")}
              title="历史记录"
            >
              <svg className="rail-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
            </button>
            <button
              className={`rail-btn ${currentTab === "models" ? "active" : ""}`}
              onClick={() => setCurrentTab("models")}
              title={t("app.models")}
            >
              <svg className="rail-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" /><polyline points="3.29 7 12 12 20.71 7" /><line x1="12" y1="22" x2="12" y2="12" /></svg>
            </button>
            <button
              className={`rail-btn ${currentTab === "polishing" ? "active" : ""}`}
              onClick={() => setCurrentTab("polishing")}
              title="大模型"
            >
              <svg className="rail-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2L15.09 8.26L22 9.27L17 14.14L18.18 21.02L12 17.77L5.82 21.02L7 14.14L2 9.27L8.91 8.26L12 2Z" />
              </svg>
            </button>
            <button
              className={`rail-btn ${currentTab === "upload" ? "active" : ""}`}
              onClick={() => setCurrentTab("upload")}
              title={t("app.upload")}
            >
              <svg className="rail-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
            </button>
          </nav>

          <div style={{ marginTop: "auto" }}>
            <button
              className={`rail-btn ${currentTab === "settings" ? "active" : ""}`}
              onClick={() => setCurrentTab("settings")}
              title={t("app.settings")}
            >
              <svg className="rail-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
            </button>
          </div>
        </aside>

        {/* Floating Drawer with Labels */}
        <aside className={`nav-drawer ${isNavOpen ? "open" : ""}`}>
          <div className="drawer-header">
            <div className="drawer-brand">
              <span className="drawer-logo">
                <img className="app-logo-mark" src={appIconUrl} alt="" aria-hidden="true" />
              </span>
              <div className="drawer-title-group">
                <span className="drawer-app-name">{t("app.title")}</span>
                <span className="drawer-version">v{appVersion}</span>
              </div>
            </div>
            <button
              className="drawer-close"
              onClick={() => setIsNavOpen(false)}
            >
              ✕
            </button>
          </div>
          <nav className="drawer-nav">
            <button
              className={`drawer-btn ${currentTab === "overview" ? "active" : ""}`}
              onClick={() => {
                setCurrentTab("overview");
                setIsNavOpen(false);
              }}
            >
              <svg className="drawer-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><polyline points="9 22 9 12 15 12 15 22" /></svg>
              <span>{t("app.overview")}</span>
            </button>
            <button
              className={`drawer-btn ${currentTab === "history" ? "active" : ""}`}
              onClick={() => {
                setCurrentTab("history");
                setIsNavOpen(false);
              }}
            >
              <svg className="drawer-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
              <span>历史记录</span>
            </button>
            <button
              className={`drawer-btn ${currentTab === "models" ? "active" : ""}`}
              onClick={() => {
                setCurrentTab("models");
                setIsNavOpen(false);
              }}
            >
              <svg className="drawer-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" /><polyline points="3.29 7 12 12 20.71 7" /><line x1="12" y1="22" x2="12" y2="12" /></svg>
              <span>{t("app.models")}</span>
            </button>
            <button
              className={`drawer-btn ${currentTab === "polishing" ? "active" : ""}`}
              onClick={() => {
                setCurrentTab("polishing");
                setIsNavOpen(false);
              }}
            >
              <svg className="drawer-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2L15.09 8.26L22 9.27L17 14.14L18.18 21.02L12 17.77L5.82 21.02L7 14.14L2 9.27L8.91 8.26L12 2Z" />
              </svg>
              <span>AI 润色</span>
            </button>
            <button
              className={`drawer-btn ${currentTab === "upload" ? "active" : ""}`}
              onClick={() => {
                setCurrentTab("upload");
                setIsNavOpen(false);
              }}
            >
              <svg className="drawer-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
              <span>{t("app.upload")}</span>
            </button>
            <button
              className={`drawer-btn ${currentTab === "settings" ? "active" : ""}`}
              onClick={() => {
                setCurrentTab("settings");
                setIsNavOpen(false);
              }}
            >
              <svg className="drawer-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2-2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>
              <span>{t("app.settings")}</span>
            </button>
          </nav>
        </aside>

        <div
          className={`drawer-overlay ${isNavOpen ? "visible" : ""}`}
          onClick={() => setIsNavOpen(false)}
        />

        <main className="app-main app-main--shell">
          {currentTab === "overview" && (
            <section className="card overview-card">
              <div className="overview-recording">
                <div className="recording-panel">
                  <button
                    className={`record-button ${state}`}
                    onClick={toggleRecording}
                    disabled={(state === "processing" || state === "polishing") || isTransitioning}
                    style={state === "recording" ? { transform: `scale(${1 + audioLevel * 0.5})` } : {}}
                  >
                    <div className="record-icon">
                      {state === "recording" ? (
                        <div className="stop-icon" />
                      ) : (state === "processing" || state === "polishing") ? (
                        <div className="spinner" />
                      ) : (
                        <div className="mic-icon" />
                      )}
                    </div>
                  </button>

                  <div className="recording-info">
                    {state === "idle" && (
                      <>
                        <p className="status">{t("app.pressToStart")}</p>
                        <p className="shortcut">{renderShortcut(currentShortcut)}</p>
                      </>
                    )}
                    {state === "recording" && (
                      <>
                        <p className="status recording-status">{t("app.recordingInProgress")}</p>
                        <p className="duration">{formatDuration(duration)}</p>
                      </>
                    )}
                    {state === "processing" && <p className="status">{t("app.processingInProgress")}</p>}
                    {state === "polishing" && <p className="status polishing-status">AI 润色中...</p>}
                  </div>
                </div>
              </div>
              <div className="overview-grid">
                <div className="overview-item">
                  <span className="label">{t("app.backendLabel")}</span>
                  <strong>
                    {configSummary.provider === "openai"
                      ? t("app.backendOpenAI")
                      : configSummary.provider === "siliconflow"
                        ? t("app.backendSiliconFlow")
                        : configSummary.provider === "doubao"
                          ? t("app.backendDoubao")
                          : configSummary.provider === "aliyun"
                            ? t("app.backendAliyun")
                            : configSummary.provider === "qwen"
                              ? t("app.backendQwen")
                              : configSummary.provider === "elevenlabs"
                                ? t("app.backendElevenLabs")
                                : t("app.backendOther")
                    }
                  </strong>
                </div>
                {configSummary.provider === "doubao" ? (
                  configSummary.modelName && (
                    <div className="overview-item">
                      <span className="label">{t("app.modelNameLabel")}</span>
                      <strong>{configSummary.modelName}</strong>
                    </div>
                  )
                ) : (
                  <div className="overview-item">
                    <span className="label">{t("app.modelLabel")}</span>
                    <strong>{configSummary.model || "-"}</strong>
                  </div>
                )}
                <div className="overview-item">
                  <span className="label">{t("app.deviceLabel")}</span>
                  <strong>{configSummary.preferredDevice || t("app.defaultDevice")}</strong>
                </div>
                <div className="overview-item">
                  <span className="label">{t("app.shortcutLabel")}</span>
                  <strong>{configSummary.enableGlobalShortcut ? t("app.enabledShortcut") : t("app.disabledShortcut")}</strong>
                </div>
              </div>
              <div className="overview-preview">
                <div className="preview-header">
                  <span className="label">{t("app.lastTranscription")}</span>
                  {lastTranscription && (
                    <button
                      className={`icon-copy-btn ${isCopied ? "success" : ""}`}
                      onClick={handleCopy}
                      title={isCopied ? t("app.copied") : t("app.copyAll")}
                    >
                      {isCopied ? (
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      ) : (
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                        </svg>
                      )}
                    </button>
                  )}
                </div>
                <div className={`preview-content ${!lastTranscription ? "empty" : ""}`}>
                  {lastPreview}
                </div>
              </div>
            </section>
          )}

          {currentTab === "history" && (
            <div className="settings-tab-view">
              <HistoryView onNotify={(type, text) => {
                if (type === "success") toast.success(text);
                else if (type === "error") toast.error(text);
              }} />
            </div>
          )}

          {currentTab === "models" && (
            <div className="settings-tab-view">
              <Settings variant="inline" activeSection="models" onNotify={(type, text) => {
                if (type === "error") toast.error(text);
              }} />
            </div>
          )}
          {currentTab === "polishing" && (
            <div className="settings-tab-view">
              <PolishingSettings onNotify={(type: any, text: any) => {
                if (type === "success") toast.success(text);
                else if (type === "error") toast.error(text);
              }} />
            </div>
          )}
          {currentTab === "upload" && (
            <div className="settings-tab-view">
              <UploadTranscription onNotify={(type: any, text: any) => {
                if (type === "success") toast.success(text);
                else if (type === "error") toast.error(text);
              }} />
            </div>
          )}

          {currentTab === "settings" && (
            <div className="settings-tab-view">
              <Settings
                variant="inline"
                activeSection="all"
                onNotify={(type, text) => {
                  if (type === "error") toast.error(text);
                }}
              />
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

function App() {
  const [currentView, setCurrentView] = useState<"main" | "mini" | null>(null);

  useEffect(() => {
    const checkWindow = async () => {
      try {
        const win = getCurrentWindow();
        const label = win.label;
        console.log("[App] Current Window Label:", label);
        if (label === "mini" || window.location.pathname === "/mini") {
          setCurrentView("mini");
          document.body.classList.add("mini-window");
        } else {
          setCurrentView("main");
        }
      } catch (e) {
        console.error("[App] Failed to get window label:", e);
        setCurrentView("main");
      }
    };
    checkWindow();
  }, []);

  if (currentView === null) {
    return null;
  }

  if (currentView === "mini") {
    return <MiniRecorder />;
  }

  return <MainApp />;
}

export default App;
