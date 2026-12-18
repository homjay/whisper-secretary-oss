
import { useState, useEffect } from "react";
import { loadConfig, saveConfig } from "../services/config";
import type { TranscriptionConfig, PromptTemplate } from "../services/providers/types";
import { DEFAULT_POLISHING_PROMPT } from "../services/polishing";
import "./Settings.css";

interface PromptManagerProps {
    onNotify?: (type: "success" | "error", message: string) => void;
}

const DEFAULT_TEMPLATES: PromptTemplate[] = [
    {
        id: "polish-professional",
        name: "专业润色",
        prompt: DEFAULT_POLISHING_PROMPT,
        mode: "replace",
        category: "polishing"
    },
    {
        id: "translate-en",
        name: "翻译成英文",
        prompt: "Translate the following text to English directly without any explanation.",
        mode: "replace",
        category: "translation"
    },
    {
        id: "add-emoji",
        name: "添加表情包",
        prompt: "Please add appropriate emojis to the following text to make it more expressive. Keep the original text.",
        mode: "append",
        category: "creative"
    }
];

export function PromptManager({ onNotify }: PromptManagerProps) {
    const [config, setConfig] = useState<TranscriptionConfig | null>(null);
    const [templates, setTemplates] = useState<PromptTemplate[]>([]);
    const [activeId, setActiveId] = useState<string>("");
    const [editingId, setEditingId] = useState<string | null>(null);
    const [editForm, setEditForm] = useState<PromptTemplate>({
        id: "",
        name: "",
        prompt: "",
        mode: "replace"
    });

    useEffect(() => {
        loadConfig().then((c) => {
            if (c) {
                setConfig(c);
                const list = c.templates && c.templates.length > 0 ? c.templates : DEFAULT_TEMPLATES;
                setTemplates(list);
                setActiveId(c.activeTemplateId || list[0].id);
            }
        });
    }, []);

    const handleSaveConfig = async (newTemplates: PromptTemplate[], newActiveId: string) => {
        if (!config) return;
        const newConfig: TranscriptionConfig = {
            ...config,
            templates: newTemplates,
            activeTemplateId: newActiveId,
        };
        try {
            await saveConfig(newConfig);
            setConfig(newConfig);
            setTemplates(newTemplates);
            setActiveId(newActiveId);
            onNotify?.("success", "设置已保存");
        } catch (e) {
            console.error(e);
            onNotify?.("error", "保存失败");
        }
    };

    const handleAdd = () => {
        const newTemplate: PromptTemplate = {
            id: crypto.randomUUID(),
            name: "新提示词模板",
            prompt: "",
            mode: "replace"
        };
        const newList = [...templates, newTemplate];
        handleSaveConfig(newList, activeId);
        setEditingId(newTemplate.id);
        setEditForm(newTemplate);
    };

    const handleDelete = (id: string) => {
        if (templates.length <= 1) {
            onNotify?.("error", "至少保留一个模板");
            return;
        }
        const newList = templates.filter(t => t.id !== id);
        const nextActive = activeId === id ? newList[0].id : activeId;
        handleSaveConfig(newList, nextActive);
    };

    const startEditing = (template: PromptTemplate) => {
        setEditingId(template.id);
        setEditForm({ ...template });
    };

    const saveEdit = () => {
        const newList = templates.map(t => t.id === editForm.id ? editForm : t);
        handleSaveConfig(newList, activeId);
        setEditingId(null);
    };

    return (
        <div className="settings-content">
            <div className="settings-scroll-area">
                <div className="tab-content">
                    <div className="settings-section">
                        <div className="settings-section-header">
                            <h3>
                                <div className="settings-icon">📝</div>
                                提示词模板管理
                            </h3>
                            <button className="primary-btn" onClick={handleAdd}>添加模板</button>
                        </div>
                        <div className="section-desc">
                            创建、命名并自定义不同的提示词模板，用于翻译、润色或其他用途。
                        </div>
                    </div>

                    <div className="prompt-template-list">
                        {templates.map(template => (
                            <div key={template.id} className={`prompt-card ${activeId === template.id ? 'active' : ''}`}>
                                {editingId === template.id ? (
                                    <div className="prompt-edit-form">
                                        <div className="form-group">
                                            <label>模板名称</label>
                                            <input
                                                type="text"
                                                value={editForm.name}
                                                onChange={e => setEditForm({ ...editForm, name: e.target.value })}
                                            />
                                        </div>
                                        <div className="form-group">
                                            <label>提示词内容</label>
                                            <textarea
                                                rows={4}
                                                value={editForm.prompt}
                                                onChange={e => setEditForm({ ...editForm, prompt: e.target.value })}
                                            />
                                        </div>
                                        <div className="form-group">
                                            <label>执行模式</label>
                                            <select
                                                value={editForm.mode}
                                                onChange={e => setEditForm({ ...editForm, mode: e.target.value as any })}
                                                className="settings-select"
                                            >
                                                <option value="replace">替换结果 (Replace)</option>
                                                <option value="append">附加到末尾 (Append)</option>
                                                <option value="prepend">插入到开头 (Prepend)</option>
                                            </select>
                                        </div>
                                        <div className="form-actions">
                                            <button className="primary-btn" onClick={saveEdit}>保存</button>
                                            <button className="secondary-btn" onClick={() => setEditingId(null)}>取消</button>
                                        </div>
                                    </div>
                                ) : (
                                    <div className="prompt-view">
                                        <div className="prompt-info" onClick={() => handleSaveConfig(templates, template.id)}>
                                            <div className="prompt-header">
                                                <span className="prompt-name">{template.name}</span>
                                                <span className={`mode-tag ${template.mode}`}>{template.mode}</span>
                                            </div>
                                            <p className="prompt-snippet">{template.prompt.slice(0, 80)}...</p>
                                        </div>
                                        <div className="prompt-actions">
                                            <button className="icon-btn" onClick={() => startEditing(template)} title="编辑">✏️</button>
                                            <button className="icon-btn" onClick={() => handleDelete(template.id)} title="删除">🗑️</button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
}
