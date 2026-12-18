import { useEffect, useState } from "react";
import { load } from "@tauri-apps/plugin-store";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useAutoInput } from "../hooks/useAutoInput";
import { loadConfig } from "../services/providers";
import "./PendingTranscriptRecovery.css";

interface PendingTranscript {
    text: string;
    timestamp: number;
}

export function PendingTranscriptRecovery({
    onRecovered,
}: {
    onRecovered?: (text: string) => void;
}) {
    const [pending, setPending] = useState<PendingTranscript | null>(null);
    const { runAutoInput } = useAutoInput();

    useEffect(() => {
        const checkStore = async () => {
            try {
                const store = await load("recording_state.json", { autoSave: false, defaults: {} });
                const data = await store.get<PendingTranscript>("pending_transcript");
                if (data && data.text) {
                    setPending(data);
                }
            } catch (e) {
                console.error("Failed to check pending transcript", e);
            }
        };
        // Delay slightly to ensure app is ready
        const timer = setTimeout(checkStore, 1000);
        return () => clearTimeout(timer);
    }, []);

    const clearStore = async () => {
        try {
            const store = await load("recording_state.json", { autoSave: false, defaults: {} });
            await store.delete("pending_transcript");
            await store.save();
        } catch (e) {
            console.warn("Failed to clear store", e);
        }
    };

    const handleDiscard = async () => {
        await clearStore();
        setPending(null);
    };

    const handleCopy = async () => {
        if (!pending) return;
        try {
            await writeText(pending.text);
            await clearStore();
            onRecovered?.(pending.text);
            setPending(null);
        } catch (e) {
            console.error("Copy failed", e);
        }
    };

    const handleInput = async () => {
        if (!pending) return;
        try {
            const config: any = await loadConfig();
            await runAutoInput(pending.text, config?.autoInputMethod);
            await clearStore();
            onRecovered?.(pending.text);
            setPending(null);
        } catch (e) {
            console.error("Input failed", e);
        }
    };

    if (!pending) return null;

    return (
        <div className="recovery-modal-overlay">
            <div className="recovery-modal" onClick={(e) => e.stopPropagation()}>
                <h2>
                    <span>⚠️</span> 发现未完成的记录
                </h2>
                <p>上次应用意外退出时，有一段转录未能处理：</p>

                <div className="recovery-text-preview">
                    {pending.text}
                </div>

                <div className="recovery-actions">
                    <button className="recovery-btn recovery-btn-discard" onClick={handleDiscard}>
                        丢弃
                    </button>
                    <div className="recovery-actions-right">
                        <button className="recovery-btn recovery-btn-secondary" onClick={handleCopy}>
                            复制
                        </button>
                        <button className="recovery-btn recovery-btn-primary" onClick={handleInput}>
                            自动输入
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}

export default PendingTranscriptRecovery;
