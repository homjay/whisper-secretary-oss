
import { useState, useEffect } from "react";
import { loadConfig, saveConfig } from "../services/config";
import type { TranscriptionConfig } from "../services/providers/types";
import { DEFAULT_GLOBAL_SHORTCUT } from "../constants/settings";
import "./Settings.css";

interface KeyboardShortcutsProps {
    onNotify?: (type: "success" | "error", message: string) => void;
}

export function KeyboardShortcuts({ onNotify }: KeyboardShortcutsProps) {
    const [config, setConfig] = useState<TranscriptionConfig | null>(null);
    const [shortcut, setShortcut] = useState(DEFAULT_GLOBAL_SHORTCUT);
    const [isRecording, setIsRecording] = useState(false);

    useEffect(() => {
        loadConfig().then((c) => {
            if (c) {
                setConfig(c);
                setShortcut(c.shortcut || DEFAULT_GLOBAL_SHORTCUT);
            }
        });
    }, []);

    const handleSave = async () => {
        if (!config) return;
        const newConfig = { ...config, shortcut };
        try {
            await saveConfig(newConfig);
            setConfig(newConfig);
            onNotify?.("success", "快捷键已保存");
        } catch (e) {
            console.error(e);
            onNotify?.("error", "保存失败");
        }
    };

    return (
        <div className="settings-content">
            <div className="settings-scroll-area">
                <div className="tab-content">
                    <div className="settings-section">
                        <div className="settings-section-header">
                            <h3>
                                <div className="settings-icon">⌨️</div>
                                全局快捷键
                            </h3>
                        </div>
                        <div className="section-desc">
                            设置用于开启/关闭录音的全局热键。建议使用 Ctrl, Alt, Shift 的组合。
                        </div>

                        <div className="settings-section-body" style={{ marginTop: '20px' }}>
                            <div className="form-group">
                                <label>录音热键</label>
                                <div className="shortcut-recorder">
                                    <input
                                        type="text"
                                        value={shortcut}
                                        onChange={(e) => setShortcut(e.target.value)}
                                        placeholder="例如: Alt+Shift+R"
                                    />
                                    <button
                                        className={`record-btn ${isRecording ? 'recording' : ''}`}
                                        onClick={() => setIsRecording(!isRecording)}
                                    >
                                        {isRecording ? '请按键...' : '录制按键'}
                                    </button>
                                </div>
                                <p className="form-hint">直接在输入框输入或点击录制按键 (录制功能开发中)</p>
                            </div>

                            <button className="primary-btn save-btn" onClick={handleSave}>
                                保存更改
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
