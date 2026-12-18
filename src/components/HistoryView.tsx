import { useState, useEffect, useRef } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { getHistory, deleteHistoryEntry, clearAllHistory, HistoryEntry } from "../services/history";
import { useI18n } from "../i18n";
import "./HistoryView.css";

export function HistoryView({ onNotify }: { onNotify: (type: "success" | "error", msg: string) => void }) {
    const { t } = useI18n();
    const [history, setHistory] = useState<HistoryEntry[]>([]);
    const [loading, setLoading] = useState(true);
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const clearConfirmTimerRef = useRef<number | null>(null);
    const [playingId, setPlayingId] = useState<string | null>(null);
    const [confirmClearAll, setConfirmClearAll] = useState(false);
    const [clearingAll, setClearingAll] = useState(false);

    const loadHistory = async () => {
        setLoading(true);
        const data = await getHistory();
        setHistory(data);
        setLoading(false);
    };

    useEffect(() => {
        loadHistory();
        // Setup audio element events
        if (audioRef.current) {
            audioRef.current.onended = () => setPlayingId(null);
            audioRef.current.onerror = () => {
                setPlayingId(null);
                onNotify("error", "无法播放音频");
            };
        }

        return () => {
            if (clearConfirmTimerRef.current !== null) {
                window.clearTimeout(clearConfirmTimerRef.current);
            }
        };
    }, []);

    const handleCopy = async (text: string) => {
        try {
            await writeText(text);
            onNotify("success", t("app.copied") || "已复制");
        } catch (e) {
            onNotify("error", "复制失败");
        }
    };

    const handleDelete = async (id: string) => {
        if (playingId === id && audioRef.current) {
            audioRef.current.pause();
            setPlayingId(null);
        }
        try {
            await deleteHistoryEntry(id);
            await loadHistory();
        } catch (e) {
            console.error("[HistoryView] Delete failed:", e);
            onNotify("error", "删除失败");
        }
    };

    const handleClearAll = async () => {
        if (clearingAll) return;

        if (!confirmClearAll) {
            setConfirmClearAll(true);
            if (clearConfirmTimerRef.current !== null) {
                window.clearTimeout(clearConfirmTimerRef.current);
            }
            clearConfirmTimerRef.current = window.setTimeout(() => {
                setConfirmClearAll(false);
                clearConfirmTimerRef.current = null;
            }, 4000);
            return;
        }

        setClearingAll(true);
        try {
            if (audioRef.current) {
                audioRef.current.pause();
                setPlayingId(null);
            }
            await clearAllHistory();
            await loadHistory();
            onNotify("success", "历史记录已清空");
        } catch (e) {
            console.error("[HistoryView] Clear all failed:", e);
            onNotify("error", "清空历史失败");
        } finally {
            setClearingAll(false);
            setConfirmClearAll(false);
            if (clearConfirmTimerRef.current !== null) {
                window.clearTimeout(clearConfirmTimerRef.current);
                clearConfirmTimerRef.current = null;
            }
        }
    };

    const togglePlay = async (item: HistoryEntry) => {
        const audio = audioRef.current;
        if (!item.audioPath || !audio) return;

        if (playingId === item.id) {
            audio.pause();
            setPlayingId(null);
        } else {
            try {
                audio.pause();
                // Tauri converts local file path to accessible URL
                const audioUrl = convertFileSrc(item.audioPath);
                if (audio.src !== audioUrl) {
                    audio.src = audioUrl;
                    audio.load();
                }
                audio.currentTime = 0;
                await audio.play();
                setPlayingId(item.id);
            } catch (e) {
                console.error("Playback failed:", e);
                setPlayingId(null);
                onNotify("error", "播放失败");
            }
        }
    };

    const formatDate = (ts: number) => {
        return new Date(ts).toLocaleString();
    };

    if (loading) {
        return <div className="history-view loading"><div className="spinner" /></div>;
    }

    return (
        <div className="history-view">
            <audio ref={audioRef} style={{ display: 'none' }} />

            <div className="history-header">
                <h2>历史记录 <small>({history.length}/50)</small></h2>
                {history.length > 0 && (
                    <button
                        type="button"
                        className={`btn-clear-all ${confirmClearAll ? "confirming" : ""}`}
                        onClick={handleClearAll}
                        disabled={clearingAll}
                    >
                        {clearingAll ? "清空中..." : confirmClearAll ? "确认清空" : "清空全部"}
                    </button>
                )}
            </div>

            {history.length === 0 ? (
                <div className="history-empty">
                    <p>暂无记录</p>
                </div>
            ) : (
                <div className="history-list">
                    {history.map(item => (
                        <div key={item.id} className="history-card">
                            <div className="history-card-header">
                                <span className="history-time">{formatDate(item.timestamp)}</span>
                                <span className="history-provider">{item.provider || "unknown"}</span>
                            </div>
                            <div className="history-text">
                                {item.text}
                            </div>
                            <div className="history-actions">
                                {item.audioPath && (
                                    <button
                                        type="button"
                                        className={`history-icon-btn ${playingId === item.id ? 'playing' : ''}`}
                                        onClick={() => togglePlay(item)}
                                        title={playingId === item.id ? "暂停" : "播放录音"}
                                    >
                                        {playingId === item.id ? (
                                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>
                                        ) : (
                                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                                        )}
                                    </button>
                                )}
                                <div style={{ flex: 1 }} />
                                <button
                                    type="button"
                                    className="history-icon-btn"
                                    onClick={() => handleCopy(item.text)}
                                    title="复制文本"
                                >
                                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
                                </button>
                                <button
                                    type="button"
                                    className="history-icon-btn delete"
                                    onClick={() => handleDelete(item.id)}
                                    title="删除"
                                >
                                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}
