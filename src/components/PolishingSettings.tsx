
import { useState, useEffect } from "react";
import { loadConfig, saveConfig } from "../services/config";
import type { TranscriptionConfig, PolishingConfig, PromptTemplate } from "../services/providers/types";
import { DEFAULT_POLISHING_PROMPT } from "../services/polishing";
import "./Settings.css";

interface PolishingSettingsProps {
    onNotify?: (type: "success" | "error", message: string) => void;
}

export function PolishingSettings({ onNotify }: PolishingSettingsProps) {
    const [config, setConfig] = useState<TranscriptionConfig | null>(null);
    const [polishingConfig, setPolishingConfig] = useState<PolishingConfig>({
        enabled: false,
        provider: "openai",
        apiKey: "",
        model: "",
        prompt: "",
        baseUrl: "",
    });
    const [templates, setTemplates] = useState<PromptTemplate[]>([]);
    const [activeTemplateId, setActiveTemplateId] = useState<string>("default");
    const [editingTemplate, setEditingTemplate] = useState<PromptTemplate | null>(null);
    const [hasChanges, setHasChanges] = useState(false);

    useEffect(() => {
        loadConfig().then((c) => {
            if (c) {
                setConfig(c);
                if (c.polishing) {
                    setPolishingConfig(c.polishing);
                }
                setTemplates(c.templates || []);
                setActiveTemplateId(c.activeTemplateId || "default");
            }
        });
    }, []);

    const handleChange = (field: keyof PolishingConfig, value: any) => {
        setPolishingConfig((prev) => ({
            ...prev,
            [field]: value,
        }));
        setHasChanges(true);
    };

    const handleSave = async () => {
        if (!config) return;
        const newConfig = {
            ...config,
            polishing: polishingConfig,
            templates: templates,
            activeTemplateId: activeTemplateId,
        };
        try {
            await saveConfig(newConfig);
            setConfig(newConfig);
            setHasChanges(false);
            onNotify?.("success", "设置已保存");
        } catch (e) {
            console.error(e);
            onNotify?.("error", "保存失败");
        }
    };

    const handleAddTemplate = () => {
        const newTemplate: PromptTemplate = {
            id: crypto.randomUUID(),
            name: "新模板",
            prompt: "",
            mode: "replace",
        };
        setTemplates([...templates, newTemplate]);
        setEditingTemplate(newTemplate);
        setHasChanges(true);
    };

    const handleUpdateTemplate = (updated: PromptTemplate) => {
        setTemplates(templates.map((t) => (t.id === updated.id ? updated : t)));
        setHasChanges(true);
    };

    const handleDeleteTemplate = (id: string) => {
        setTemplates(templates.filter((t) => t.id !== id));
        if (activeTemplateId === id) {
            setActiveTemplateId("default");
        }
        setHasChanges(true);
    };

    const handleSelectTemplate = (id: string) => {
        setActiveTemplateId(id);
        setHasChanges(true);
    };



    return (
        <div className="settings-content">
            <div className="settings-scroll-area">
                <div className="tab-content">
                    <div className="settings-section">
                        <div className="settings-section-header">
                            <h3>
                                <div className="settings-icon">🤖</div>
                                推理设置
                            </h3>
                            <div className="checkbox-group">
                                <label className="settings-switch">
                                    <span className="toggle-title">启用润色功能</span>
                                    <input
                                        type="checkbox"
                                        checked={polishingConfig.enabled}
                                        onChange={(e) => handleChange("enabled", e.target.checked)}
                                    />
                                </label>
                            </div>
                        </div>
                        <div className="section-desc">
                            在转录完成后，使用大模型对文本进行润色、修正或翻译，然后再进行输出。
                        </div>
                    </div>

                    {polishingConfig.enabled && (
                        <div className="settings-section">
                            <div className="settings-section-header">
                                <h3>服务配置</h3>
                            </div>
                            <div className="settings-section-body">
                                <div className="form-group">
                                    <label>服务提供商</label>
                                    <div className="provider-selector">
                                        <button
                                            className={`provider-btn ${polishingConfig.provider === "openai" ? "active" : ""}`}
                                            onClick={() => handleChange("provider", "openai")}
                                        >
                                            OpenAI
                                        </button>
                                        <button
                                            className={`provider-btn ${polishingConfig.provider === "gemini" ? "active" : ""}`}
                                            onClick={() => handleChange("provider", "gemini")}
                                        >
                                            Google Gemini (AI Studio)
                                        </button>
                                        <button
                                            className={`provider-btn ${polishingConfig.provider === "custom" ? "active" : ""}`}
                                            onClick={() => handleChange("provider", "custom")}
                                        >
                                            Custom (OpenAI Compatible)
                                        </button>
                                    </div>
                                </div>

                                <div className="form-group">
                                    <label>API Key</label>
                                    <input
                                        type="password"
                                        value={polishingConfig.apiKey}
                                        onChange={(e) => handleChange("apiKey", e.target.value)}
                                        placeholder="sk-..."
                                    />
                                </div>

                                {(polishingConfig.provider === "openai" || polishingConfig.provider === "custom") && (
                                    <div className="form-group">
                                        <label>API URL (Base URL)</label>
                                        <input
                                            type="text"
                                            value={polishingConfig.baseUrl || ""}
                                            onChange={(e) => handleChange("baseUrl", e.target.value)}
                                            placeholder="https://api.openai.com/v1"
                                        />
                                        <div className="form-hint">如果是 OpenAI 官方接口可留空。第三方接口填写完整 Base URL。</div>
                                    </div>
                                )}

                                {polishingConfig.provider === "gemini" && (
                                    <div className="form-group">
                                        <label>API URL (Base URL)</label>
                                        <input
                                            type="text"
                                            value={polishingConfig.baseUrl || ""}
                                            onChange={(e) => handleChange("baseUrl", e.target.value)}
                                            placeholder="https://generativelanguage.googleapis.com/v1beta"
                                        />
                                        <div className="form-hint">通常留空即可使用 Google 官方 Endpoint。</div>
                                    </div>
                                )}

                                <div className="form-group">
                                    <label>模型名称</label>
                                    <input
                                        type="text"
                                        value={polishingConfig.model}
                                        onChange={(e) => handleChange("model", e.target.value)}
                                        placeholder={
                                            polishingConfig.provider === "openai" || polishingConfig.provider === "custom"
                                                ? "gpt-5.2"
                                                : "gemini-3-flash-preview"
                                        }
                                    />
                                </div>

                                <div className="form-group">
                                    <label>提示词 (System Prompt)</label>
                                    <textarea
                                        className="settings-textarea"
                                        rows={4}
                                        value={polishingConfig.prompt}
                                        onChange={(e) => handleChange("prompt", e.target.value)}
                                        placeholder={DEFAULT_POLISHING_PROMPT}
                                        style={{
                                            width: "100%",
                                            background: "var(--input-bg)",
                                            border: "1px solid var(--border-dim)",
                                            borderRadius: "10px",
                                            padding: "12px 14px",
                                            color: "var(--text-primary)",
                                            fontSize: "0.95rem",
                                            minHeight: "100px",
                                            resize: "vertical",
                                            fontFamily: "inherit"
                                        }}
                                    />
                                    <div className="form-hint">
                                        告诉 AI 如何处理文本。例如："纠正错别字，去除语气词" 或 "翻译成英文"。
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}

                    {polishingConfig.enabled && (
                        <div className="settings-section">
                            <div className="settings-section-header">
                                <h3>提示词模板</h3>
                                <button className="refresh-btn" onClick={handleAddTemplate}>+ 新建模板</button>
                            </div>
                            <div className="section-desc">
                                创建多个不同的提示词模板，转录完成后可以选择其中一个进行处理。
                            </div>

                            <div className="settings-section-body">
                                <div className="template-list">
                                    <div
                                        className={`template-item ${activeTemplateId === "default" ? "active" : ""}`}
                                        onClick={() => handleSelectTemplate("default")}
                                    >
                                        <div className="template-info">
                                            <div className="template-name">默认润色 (系统)</div>
                                            <div className="template-meta">Mode: Replace</div>
                                        </div>
                                        <div className="template-radio">
                                            <div className={`radio-dot ${activeTemplateId === "default" ? "checked" : ""}`} />
                                        </div>
                                    </div>

                                    {templates.map((template) => (
                                        <div
                                            key={template.id}
                                            className={`template-item ${activeTemplateId === template.id ? "active" : ""}`}
                                            onClick={() => handleSelectTemplate(template.id)}
                                        >
                                            <div className="template-info">
                                                <div className="template-name">{template.name}</div>
                                                <div className="template-meta">Mode: {template.mode}</div>
                                            </div>
                                            <div className="template-actions">
                                                <button
                                                    className="icon-btn"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        setEditingTemplate(template);
                                                    }}
                                                    title="编辑"
                                                >
                                                    ✏️
                                                </button>
                                                <button
                                                    className="icon-btn delete"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        handleDeleteTemplate(template.id);
                                                    }}
                                                    title="删除"
                                                >
                                                    🗑️
                                                </button>
                                            </div>
                                            <div className="template-radio">
                                                <div className={`radio-dot ${activeTemplateId === template.id ? "checked" : ""}`} />
                                            </div>
                                        </div>
                                    ))}
                                </div>

                                {editingTemplate && (
                                    <div className="template-editor-inline card">
                                        <div className="editor-header">
                                            <h4>编辑模板: {editingTemplate.name}</h4>
                                            <button className="icon-btn" onClick={() => setEditingTemplate(null)}>✕</button>
                                        </div>
                                        <div className="form-group">
                                            <label>模板名称</label>
                                            <input
                                                type="text"
                                                value={editingTemplate.name}
                                                onChange={(e) => {
                                                    const updated = { ...editingTemplate, name: e.target.value };
                                                    setEditingTemplate(updated);
                                                    handleUpdateTemplate(updated);
                                                }}
                                            />
                                        </div>
                                        <div className="form-group">
                                            <label>处理模式</label>
                                            <div className="provider-selector" style={{ marginBottom: "10px" }}>
                                                {(["replace", "append", "prepend"] as const).map((m) => (
                                                    <button
                                                        key={m}
                                                        className={`provider-btn ${editingTemplate.mode === m ? "active" : ""}`}
                                                        onClick={() => {
                                                            const updated = { ...editingTemplate, mode: m };
                                                            setEditingTemplate(updated);
                                                            handleUpdateTemplate(updated);
                                                        }}
                                                    >
                                                        {m === "replace" ? "全文替换" : m === "append" ? "文本追加" : "文本前置"}
                                                    </button>
                                                ))}
                                            </div>
                                            <div className="form-hint" style={{ marginTop: "0" }}>
                                                {editingTemplate.mode === "replace" && "AI 结果将替换原始转录内容"}
                                                {editingTemplate.mode === "append" && "AI 结果将添加到原始转录之后"}
                                                {editingTemplate.mode === "prepend" && "AI 结果将插入到原始转录之前"}
                                            </div>
                                        </div>
                                        <div className="form-group">
                                            <label>提示词 (System Prompt)</label>
                                            <textarea
                                                className="settings-textarea"
                                                rows={4}
                                                value={editingTemplate.prompt}
                                                onChange={(e) => {
                                                    const updated = { ...editingTemplate, prompt: e.target.value };
                                                    setEditingTemplate(updated);
                                                    handleUpdateTemplate(updated);
                                                }}
                                                placeholder="例：将以下文本翻译为英文，仅输出结果。"
                                            />
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}
                </div>
            </div>

            <div className="settings-footer">
                <button
                    className="save-btn"
                    onClick={handleSave}
                    disabled={!hasChanges}
                >
                    {hasChanges ? "保存设置" : "已保存"}
                </button>
            </div>
        </div>
    );
}
