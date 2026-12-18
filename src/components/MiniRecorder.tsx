import React, { useEffect, useState, useRef, useCallback } from 'react';
import { emit, listen, type Event, type UnlistenFn } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { loadConfig } from '../services/providers';
import { useI18n } from '../i18n';
import { EVENTS } from '../constants/events';
import './MiniRecorder.css';

type RecordingState = 'idle' | 'recording' | 'processing' | 'polishing';

const MINI_DEFAULT_SIZE = { width: 160, height: 56 };
const FOLLOW_BASE_DOT = 3.8;
const FOLLOW_DOT_RANGE = 7.8;
const MIN_PROCESSING_VISIBLE_MS = 650;

const MiniRecorder: React.FC = () => {
    const { t } = useI18n();
    const audioLevelRef = useRef(0);
    const displayLevelRef = useRef(0);
    const lastLevelTsRef = useRef(0);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [isHovered, setIsHovered] = useState(false);
    const isHoveredRef = useRef(false);
    const [state, setState] = useState<RecordingState>('idle');
    const stateRef = useRef<RecordingState>('idle');
    const [transcription, setTranscription] = useState('');
    const [transcriptionTime, setTranscriptionTime] = useState('');
    const [error, setError] = useState<string | null>(null);
    const isStoppingRef = useRef(false);
    const [followInput, setFollowInput] = useState(false);
    const followInputRef = useRef(false);
    const [miniSize, setMiniSize] = useState(MINI_DEFAULT_SIZE);
    const miniSizeRef = useRef(MINI_DEFAULT_SIZE);
    const dprRef = useRef<number>(window.devicePixelRatio || 1);
    const processingStartedAtRef = useRef(0);
    const recordingStartedAtRef = useRef(0);
    const idleCheckSeqRef = useRef(0);

    const formatElapsed = useCallback((ms: number) => {
        const totalSeconds = Math.max(0, Math.floor(ms / 1000));
        const minutes = Math.floor(totalSeconds / 60);
        const seconds = totalSeconds % 60;
        return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    }, []);

    const applyState = useCallback((next: RecordingState) => {
        if (stateRef.current === next) return;
        stateRef.current = next;
        setState(next);
    }, []);

    const enterRecordingState = useCallback((resetTranscript: boolean) => {
        idleCheckSeqRef.current += 1;
        recordingStartedAtRef.current = Date.now();
        processingStartedAtRef.current = 0;
        isStoppingRef.current = false;
        setError(null);
        if (resetTranscript) {
            setTranscription('');
            setTranscriptionTime('00:00');
        }
        applyState('recording');
    }, [applyState]);

    const enterProcessingState = useCallback(() => {
        idleCheckSeqRef.current += 1;
        processingStartedAtRef.current = Date.now();
        isStoppingRef.current = true;
        setError(null);
        applyState('processing');
    }, [applyState]);

    const enterIdleState = useCallback(() => {
        isStoppingRef.current = false;
        processingStartedAtRef.current = 0;
        recordingStartedAtRef.current = 0;
        applyState('idle');
        invoke('hide_mini_window').catch(() => {});
    }, [applyState]);

    const confirmBackendIdleThenHide = useCallback((delayMs: number) => {
        const seq = idleCheckSeqRef.current + 1;
        idleCheckSeqRef.current = seq;

        window.setTimeout(async () => {
            if (idleCheckSeqRef.current !== seq) {
                return;
            }

            try {
                const [isRecording, isProcessing] = await Promise.all([
                    invoke<boolean>('get_recording_status'),
                    invoke<boolean>('get_processing_status'),
                ]);

                if (idleCheckSeqRef.current !== seq) {
                    return;
                }

                if (isRecording) {
                    enterRecordingState(false);
                    return;
                }

                if (isProcessing) {
                    isStoppingRef.current = true;
                    setError(null);
                    applyState('processing');
                    return;
                }

                enterIdleState();
            } catch (err) {
                console.warn('[MiniRecorder] Idle confirmation failed; keeping processing visible:', err);
                if (idleCheckSeqRef.current === seq) {
                    isStoppingRef.current = true;
                    applyState('processing');
                }
            }
        }, delayMs);
    }, [applyState, enterIdleState, enterRecordingState]);

    const handleStop = useCallback(async () => {
        if (isStoppingRef.current || stateRef.current !== 'recording') {
            return;
        }
        isStoppingRef.current = true;
        processingStartedAtRef.current = Date.now();
        setError(null);
        applyState('processing');
        await invoke('request_stop');
    }, [applyState]);

    useEffect(() => {
        isHoveredRef.current = isHovered;
    }, [isHovered]);

    useEffect(() => {
        const handleVisibilityChange = () => {
            if (document.visibilityState === 'visible') {
                console.log('[MiniRecorder] Document became visible, sending mini_ready handshake');
                invoke('mini_ready').catch(() => {});
            }
        };

        document.addEventListener('visibilitychange', handleVisibilityChange);
        // Also call it immediately on mount just in case
        invoke('mini_ready').catch(() => {});

        return () => {
            document.removeEventListener('visibilitychange', handleVisibilityChange);
        };
    }, []);

    // Listen for events from backend
    useEffect(() => {
        const unlistenPromises = [
            listen<number>('audio-level', (event: Event<number>) => {
                const val = Math.min(Math.max(event.payload, 0), 1.0);
                audioLevelRef.current = val;
                lastLevelTsRef.current = performance.now();
            }),
            listen('recording-started', () => {
                enterRecordingState(true);
            }),
            listen('recording-processing', () => {
                enterProcessingState();
            }),
            listen('recording-idle', () => {
                let waitMs = 0;

                if (stateRef.current === 'recording') {
                    enterProcessingState();
                    waitMs = MIN_PROCESSING_VISIBLE_MS;
                } else if (stateRef.current === 'processing' && processingStartedAtRef.current > 0) {
                    const elapsed = Date.now() - processingStartedAtRef.current;
                    waitMs = Math.max(0, MIN_PROCESSING_VISIBLE_MS - elapsed);
                }

                confirmBackendIdleThenHide(waitMs);
            }),
            listen('recording-cancelled', () => {
                enterIdleState();
            }),
            listen<{ text: string, isFinal: boolean }>('realtime-transcript', (event) => {
                const elapsed = Date.now() - recordingStartedAtRef.current;
                setTranscriptionTime(formatElapsed(elapsed));
                setTranscription(event.payload.text);
            }),
            listen('shortcut-stop', () => {
                enterProcessingState();
            }),
            listen<{ state: string }>('recording-status', (event) => {
                if (event.payload.state === 'polishing') {
                    applyState('polishing');
                }
            }),
        ];

        return () => {
            unlistenPromises.forEach(p => p.then((f: UnlistenFn) => f()));
        };
    }, [enterRecordingState, enterProcessingState, confirmBackendIdleThenHide, formatElapsed]);

    // Poll recording status to recover from missed events
    useEffect(() => {
        let alive = true;
        const interval = window.setInterval(async () => {
            try {
                const isRecording = await invoke<boolean>('get_recording_status');
                if (!alive) return;

                if (isRecording) {
                    if (stateRef.current !== 'recording') {
                        enterRecordingState(false);
                    }
                    return;
                }

                if (stateRef.current === 'recording') {
                    enterProcessingState();
                    return;
                }

                // Processing ends only when the recorder flow emits `recording-idle`.
                // Backend polling can race with frontend auto-input completion, so it
                // must not hide the green indicator by itself.
            } catch {
                // ignore polling errors
            }
        }, 250);

        return () => {
            alive = false;
            clearInterval(interval);
        };
    }, [enterRecordingState, enterProcessingState, enterIdleState]);

    // Load config for mini window behaviors
    useEffect(() => {
        const syncConfig = async () => {
            const config = await loadConfig() as any;
            setFollowInput(config?.miniFollowInput ?? false);
        };

        syncConfig();

        const unlisten = listen('config-updated', async () => {
            await syncConfig();
        });

        return () => {
            unlisten.then((f: UnlistenFn) => f());
        };
    }, []);

    useEffect(() => {
        followInputRef.current = followInput;
    }, [followInput]);

    // Sync canvas size with actual window size (backend controls window sizing)
    useEffect(() => {
        const appWindow = getCurrentWindow();
        let cancelled = false;

        const syncSize = async () => {
            try {
                if (followInputRef.current) {
                    const next = { width: 56, height: 56 };
                    miniSizeRef.current = next;
                    setMiniSize(next);
                    return;
                }
                const size = await appWindow.innerSize();
                if (cancelled) return;
                const next = { width: size.width, height: size.height };
                miniSizeRef.current = next;
                setMiniSize(next);
            } catch {
                // ignore size errors
            }
        };

        syncSize();
        const unlisten = appWindow.onResized(() => {
            syncSize();
        });

        return () => {
            cancelled = true;
            unlisten.then((f) => f());
        };
    }, []);

    // Exit key (Escape): cancel recording, or force-exit a stuck processing state
    useEffect(() => {
        const onKeyDown = async (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            const s = stateRef.current;
            if (s === 'recording') {
                e.preventDefault();
                try {
                    await invoke('cancel_recording');
                    enterIdleState();
                    setError(null);
                } catch (err) {
                    console.error('[MiniRecorder] Cancel failed:', err);
                    setError(String(err));
                }
            } else if (s === 'processing' || s === 'polishing') {
                // Force-exit a stuck transcription (e.g. upstream API hung on green dots)
                e.preventDefault();
                console.log('[MiniRecorder] Force cancelling stuck processing');
                try {
                    // The processing promise lives in the main webview. Ask that
                    // owner to invalidate its operation before cancelling Rust
                    // state, otherwise a late API response can still be applied.
                    await emit(EVENTS.FORCE_CANCEL_REQUESTED, {});
                } catch (err) {
                    console.error('[MiniRecorder] force-cancel request failed:', err);
                    // Best-effort fallback for an unavailable main webview.
                    try {
                        await invoke('force_cancel');
                    } catch (fallbackError) {
                        console.error('[MiniRecorder] force_cancel fallback failed:', fallbackError);
                    }
                }
                enterIdleState();
                setError(null);
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [enterIdleState]);

    // Poll audio level as a fallback if events are not delivered
    useEffect(() => {
        let alive = true;
        const interval = window.setInterval(async () => {
            try {
                const val = await invoke<number>('get_audio_level');
                if (!alive) return;
                if (val > 0.001) {
                    audioLevelRef.current = Math.min(Math.max(val, 0), 1.0);
                    lastLevelTsRef.current = performance.now();
                }
            } catch {
                // ignore polling errors
            }
        }, 80);

        return () => {
            alive = false;
            clearInterval(interval);
        };
    }, []);

    // Animation loop
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) {
            console.warn('[MiniRecorder] Animation loop: canvas not ready');
            return;
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) {
            console.error('[MiniRecorder] Animation loop: failed to get 2d context');
            return;
        }

        let animationId: number;
        let phase = 0;
        let lastRenderTime = performance.now();

        const updateDisplayLevel = () => {
            const now = performance.now();
            if (now - lastLevelTsRef.current > 100) {
                audioLevelRef.current *= 0.85;
                if (audioLevelRef.current < 0.005) audioLevelRef.current = 0;
            }
            const target = audioLevelRef.current;
            const current = displayLevelRef.current;
            const smoothing = followInputRef.current ? 0.55 : 0.3;
            displayLevelRef.current = current + (target - current) * smoothing;
            return displayLevelRef.current;
        };

        const render = () => {
            const now = performance.now();
            const deltaTime = now - lastRenderTime;
            lastRenderTime = now;

            const w = miniSizeRef.current.width;
            const h = miniSizeRef.current.height;
            const dpr = window.devicePixelRatio || 1;
            dprRef.current = dpr;
            if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
                canvas.width = Math.max(1, Math.round(w * dpr));
                canvas.height = Math.max(1, Math.round(h * dpr));
            }
            if (canvas.style.width !== `${w}px` || canvas.style.height !== `${h}px`) {
                canvas.style.width = `${w}px`;
                canvas.style.height = `${h}px`;
            }
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            const cx = w / 2;
            const cy = h / 2;
            const isFollowMode = followInputRef.current;
            const currentState = stateRef.current;

            ctx.clearRect(0, 0, w, h);

            if (error) {
                if (isFollowMode) {
                    ctx.beginPath();
                    ctx.arc(cx, cy, 5, 0, Math.PI * 2);
                    ctx.fillStyle = 'rgba(255, 59, 48, 0.95)';
                    ctx.fill();
                } else {
                    ctx.font = 'bold 13px system-ui, -apple-system, sans-serif';
                    ctx.fillStyle = '#ff3b30';
                    ctx.textAlign = 'center';
                    ctx.fillText(t('miniRecorder.error'), cx, cy + 5);

                    ctx.beginPath();
                    ctx.arc(cx, cy, 12, 0, Math.PI * 2);
                    ctx.lineWidth = 2;
                    ctx.strokeStyle = '#ff3b30';
                    ctx.stroke();
                }
            } else if (currentState === 'processing') {
                phase += 0.12;
                if (isFollowMode) {
                    const pulse = (Math.sin(phase) + 1) * 0.5;
                    const r = 5 + pulse * 3;
                    const alpha = 0.5 + pulse * 0.5;
                    ctx.beginPath();
                    ctx.arc(cx, cy, r, 0, Math.PI * 2);
                    ctx.fillStyle = `rgba(52, 199, 89, ${alpha})`;
                    ctx.fill();
                } else {
                    const dotCount = 3;
                    const dotSpacing = 14;
                    const baseY = cy + 2;

                    for (let i = 0; i < dotCount; i++) {
                        const offset = i * 0.6;
                        const pulse = (Math.sin(phase + offset) + 1) * 0.5;
                        const r = 3 + pulse * 2.5;
                        const alpha = 0.4 + pulse * 0.6;

                        ctx.beginPath();
                        ctx.arc(cx + (i - 1) * dotSpacing, baseY, r, 0, Math.PI * 2);
                        ctx.fillStyle = `rgba(52, 199, 89, ${alpha})`;
                        ctx.fill();
                    }
                }
            } else if (currentState === 'polishing') {
                phase += 0.15;
                if (isFollowMode) {
                    const pulse = (Math.sin(phase) + 1) * 0.5;
                    const r = 5 + pulse * 3;
                    const alpha = 0.5 + pulse * 0.5;
                    ctx.beginPath();
                    ctx.arc(cx, cy, r, 0, Math.PI * 2);
                    ctx.fillStyle = `rgba(0, 122, 255, ${alpha})`; // Blue
                    ctx.fill();
                } else {
                    const dotCount = 3;
                    const dotSpacing = 14;
                    const baseY = cy + 2;

                    for (let i = 0; i < dotCount; i++) {
                        const offset = i * 0.6;
                        const pulse = (Math.sin(phase + offset) + 1) * 0.5;
                        const r = 3 + pulse * 2.5;
                        const alpha = 0.4 + pulse * 0.6;

                        ctx.beginPath();
                        ctx.arc(cx + (i - 1) * dotSpacing, baseY, r, 0, Math.PI * 2);
                        ctx.fillStyle = `rgba(0, 122, 255, ${alpha})`; // Blue
                        ctx.fill();
                    }
                }
            } else if (currentState === 'recording') {
                const level = updateDisplayLevel();
                if (isFollowMode) {
                    const expandedLevel = Math.sqrt(Math.max(0, level));
                    const coreRadius = FOLLOW_BASE_DOT + expandedLevel * FOLLOW_DOT_RANGE;
                    ctx.beginPath();
                    ctx.arc(cx, cy, coreRadius, 0, Math.PI * 2);
                    ctx.fillStyle = 'rgba(239, 68, 68, 0.95)';
                    ctx.fill();
                } else {
                    const maxVisualRadius = Math.max(14, Math.min(cx, cy) - 4);
                    const ringRadius = Math.min(12, Math.max(8, maxVisualRadius * 0.6));
                    const coreBaseRadius = Math.min(4.8, Math.max(3.8, maxVisualRadius * 0.24));
                    const coreExtraRadius = Math.min(3.6, Math.max(2.0, maxVisualRadius * 0.18));

                    ctx.beginPath();
                    ctx.arc(cx, cy, ringRadius, 0, Math.PI * 2);
                    ctx.lineWidth = 2.1;
                    ctx.strokeStyle = 'rgba(239, 68, 68, 0.95)';
                    ctx.stroke();

                    const coreRadius = coreBaseRadius + level * coreExtraRadius;
                    ctx.beginPath();
                    ctx.arc(cx, cy, coreRadius, 0, Math.PI * 2);
                    ctx.fillStyle = 'rgba(239, 68, 68, 0.95)';
                    ctx.fill();

                    if (isHoveredRef.current) {
                        ctx.fillStyle = 'rgba(0, 0, 0, 0.3)';
                        ctx.beginPath();
                        ctx.roundRect(cx - 16, cy - 16, 32, 32, 10);
                        ctx.fill();

                        ctx.fillStyle = 'white';
                        ctx.beginPath();
                        ctx.roundRect(cx - 4.5, cy - 4.5, 9, 9, 2);
                        ctx.fill();
                    }
                }
            }

            if (deltaTime > 200) {
                console.warn('[MiniRecorder] Long frame time:', Math.round(deltaTime), 'ms');
            }

            animationId = requestAnimationFrame(render);
        };

        render();
        return () => {
            cancelAnimationFrame(animationId);
        };
    }, [error, t]);

    // Window show/hide/position/size is fully controlled by backend.

    return (
        <div
            className="mini-recorder"
            onMouseEnter={() => setIsHovered(true)}
            onMouseLeave={() => setIsHovered(false)}
        >
            <div className="drag-layer" data-tauri-drag-region />
            <canvas
                ref={canvasRef}
                width={miniSize.width}
                height={miniSize.height}
                onClick={handleStop}
                title={t('miniRecorder.clickToStop')}
            />
            {state !== 'idle' && transcription && !followInput && (
                <div className="mini-transcription">
                    <span className="mini-transcription-time">{transcriptionTime}</span>
                    <span className="mini-transcription-text">{transcription}</span>
                </div>
            )}
        </div>
    );
};

export default MiniRecorder;
