// Constants for Tauri pub/sub events used between Rust backend and React frontend

export const EVENTS = {
    // Audio flow
    AUDIO_LEVEL: "audio-level",
    AUDIO_INPUT_CHUNK: "audio-input-chunk",

    // Recording state machine
    RECORDING_STARTED: "recording-started",
    RECORDING_PROCESSING: "recording-processing",
    RECORDING_IDLE: "recording-idle",
    RECORDING_STOPPED: "recording-stopped",
    RECORDING_CANCELLED: "recording-cancelled",
    RECORDING_LIMIT_REACHED: "recording-limit-reached",
    RECORDING_STATUS: "recording-status", // E.g., for polishing
    FORCE_CANCEL_REQUESTED: "force-cancel-requested",

    // Input/Shortcuts
    SHORTCUT_STOP: "shortcut-stop",

    // Config updates
    CONFIG_UPDATED: "config-updated",

    // Transcripts
    REALTIME_TRANSCRIPT: "realtime-transcript",
} as const;
