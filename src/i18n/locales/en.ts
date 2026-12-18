export default {
  // MiniRecorder
  miniRecorder: {
    error: "Error",
    clickToStop: "Click to Stop"
  },

  // App
  app: {
    title: "Whisper Secretary",
    overview: "Overview",
    models: "Models",
    upload: "Upload",
    settings: "Settings",
    viewFullMenu: "View Full Menu",

    // Status
    recording: "Recording",
    processing: "Processing",
    idle: "Ready",
    recordingStatus: "Recorded {duration}",
    processingStatus: "Processing audio",
    idleStatus: "Ready to record",

    // Overview
    statusLabel: "Status",
    backendLabel: "Backend",
    modelLabel: "Model",
    modelNameLabel: "Model Name",
    deviceLabel: "Device",
    languageLabel: "Language",
    shortcutLabel: "Shortcut",
    enabledShortcut: "Enabled",
    disabledShortcut: "Disabled",
    defaultDevice: "Default Device",
    autoDetect: "Auto-detect",

    // Recording panel
    pressToStart: "Press button or use shortcut to start recording",
    recordingInProgress: "Recording...",
    processingInProgress: "Processing...",

    // Preview
    lastTranscription: "Last Transcription",
    noTranscription: "No transcription yet",
    copyAll: "Copy All",
    copied: "Copied",

    // Backend names
    backendOpenAI: "OpenAI",
    backendSiliconFlow: "SiliconFlow",
    backendDoubao: "Doubao",
    backendAliyun: "Aliyun",
    backendQwen: "Qwen",
    backendElevenLabs: "ElevenLabs",
    backendOther: "Other",

    // Error
    errorPrefix: "Error: ",
    errorTooShort: "Recording is too short",
    errorSilent: "No content detected (volume too low or silent)",
  },

  // Settings
  settings: {
    title: "Settings",
    cancel: "Cancel",
    save: "Save Settings",
    saving: "Saving...",
    restored: "Restored unsaved settings",
    loading: "Loading...",

    // Device section
    deviceSection: "Recording Device",
    deviceDesc: "Select system input device, refresh list if necessary.",
    refreshDevice: "Refresh Devices",
    microphone: "Microphone",
    noDevice: "No device detected",
    default: "(Default)",
    cannotSwitchDevice: "Cannot switch recording device",

    // Shortcut section
    shortcutSection: "Shortcut",
    shortcutDesc: "Configure global hotkey for one-click start/stop recording.",
    enableGlobalShortcut: "Enable Global Shortcut",
    recordShortcut: "Recording Shortcut",
    recordNewShortcut: "Record New Shortcut",
    pressKey: "Press a key...",
    currentShortcut: "Current: {shortcut}",

    // General section
    generalSection: "General Settings",
    generalDesc: "Transcription input method and recording behavior settings.",

    // Output & Window
    outputWindow: "Output & Window",
    autoCopyToClipboard: "Copy transcription to clipboard after completion",
    autoInput: "Auto-input after transcription",
    autoInputMethod: "Auto-input Method",
    autoInputInject: "Simulate Input",
    autoInputPaste: "Paste (Ctrl+V)",
    autoInputPasteThenInject: "Inject if Paste Fails",
    checkPermission: "Check Auto-input Permission",
    checking: "Checking...",
    permissionPending: "Auto-input permission: Pending",
    permissionGranted: "Auto-input permission: Granted",
    permissionDenied: "Auto-input permission: Denied. Please go to System Settings > Privacy & Security > Accessibility to enable Whisper Secretary",
    permissionCheckFailed: "Auto-input permission check failed: {error}",
    miniFollowInput: "Mini recorder follows mouse",
    minimizeOnRecord: "Minimize main window during recording",
    restoreFocus: "Return to start window and auto-input after transcription (shortcut only)",
    disableSystemNotifications: "Disable system notifications (suppress errors/alerts)",
    historyPrivacy: "History & Privacy",
    historyPrivacyDesc: "History is off by default. Store text and raw audio separately and choose a retention period.",
    saveTextHistory: "Store transcription history locally",
    saveAudioHistory: "Also store the original WAV audio",
    historyRetentionDays: "History retention in days",

    // Recording & Silence Detection
    recordingSection: "Recording & Silence Detection",
    autoStopOnSilence: "Auto-stop on silence and transcribe",
    silenceDuration: "Silence duration in seconds (decimals supported)",
    skipShort: "Skip very short recordings",
    skipSilent: "Skip silent recordings",
    silenceThreshold: "Silent volume threshold (0-1), affects both auto-stop and skip-silent",
    thresholdHint: "Threshold applies to both 'auto-stop on silence' and 'skip silent' settings independently.",
    systemVolume: "System volume during recording",
    volumeNone: "Don't change volume",
    volumeMute: "Mute system",
    volumeLower: "Lower volume",
    lowerVolumeTo: "Lower volume to ({level}%)",
    lowerVolumeHint: "Lower system volume to this level when recording starts, restore when finished",

    // Models section
    modelsSection: "Backend & Models",
    modelsDesc: "Select provider and configure model and API key.",
    cloudModels: "Cloud Models",
    localModels: "Local Models",
    customProviders: "Custom Providers",
    addNew: "+",
    addNewInterface: "New API",
    delete: "Delete",
    remove: "Remove from list",

    // Backend specific
    interfaceName: "API Name",
    modelSelect: "Model Selection",
    resourceId: "Resource ID",
    builtinModels: "Built-in Models",
    builtinResources: "Built-in Resources",
    customModels: "Custom Models",
    customResources: "Custom Resources",
    addNewResource: "-- Add New Resource --",
    addNewModel: "-- Add New Model --",
    custom: "Custom",
    inputResourceId: "Enter Resource ID",
    inputModelId: "Enter Model ID",
    saveToList: "Save to List",
    cancelEdit: "Cancel",
    apiKey: "API Key",
    accessToken: "Access Token",
    baseUrl: "Base URL (Optional)",
    baseUrlPlaceholder: "Default API endpoint",
    show: "Show",
    hide: "Hide",
    language: "Language",
    languagePlaceholder: "e.g.: zh",

    // Doubao specific
    realtime: "Real-time Streaming",
    enableRealtime: "Enable Real-time Streaming",
    appId: "App ID (Current Model)",
    appIdPlaceholder: "Volcano Engine APP ID",
    accessTokenModel: "Access Token (Current Model)",
    accessTokenPlaceholder: "Volcano Engine Access Token",
    modelName: "Model Name (model_name)",
    modelNamePlaceholder: "e.g.: seedasr",
    instanceId: "Resource ID",
    instanceIdPlaceholder: "volc.bigasr.sauc.duration",

    // ElevenLabs specific
    tagAudioEvents: "Tag Audio Events",
    diarize: "Diarization",

    // Language setting
    languageSetting: "Interface Language",
    languageChinese: "简体中文",
    languageEnglish: "English",
    languageSaved: "Language settings saved",
    settingsSaved: "Settings saved",
    languageHint: "Changes will take effect after saving",

    // Save failed
    saveFailed: "Save Failed",

    // Additional labels
    outputWindowDesc: "Transcription output method and window behavior settings.",

    // Model names
    scribeV1: "Scribe V1",
    scribeV2: "Scribe V2",
    scribeV2Realtime: "Scribe V2 (Real-time)",
    whisper1: "whisper-1",
    senseVoiceSmall: "SenseVoiceSmall",
    teleSpeechASR: "TeleSpeechASR",
    doubaoRealtime: "Doubao Streaming 2.0 (Real-time)",
    doubaoRealtimeV1: "Doubao Streaming 1.0 (Real-time)",
    doubaoFlash: "Doubao Recording Flash",
    doubaoStandard: "Doubao Recording 2.0 (Standard)",
    qwen3AsrFlash: "Qwen3-ASR Flash",
    qwen3AsrFlashRealtime: "Qwen3-ASR Flash Realtime",
    funAsr: "FunASR",
    qwen3Asr17b: "Qwen3-ASR 1.7B",
    qwen3Asr06b: "Qwen3-ASR 0.6B",
    addLocalEndpoint: "Add local endpoint",
    customEndpoint: "Custom endpoint",
    testConnection: "Test connection",
    testing: "Testing…",
    connectionOk: "Connected",
    connectionFailed: "Connection failed",
    connectionEmptyUrl: "Please enter the Base URL first"
  },

  // Upload Transcription
  upload: {
    title: "Upload Audio to Text",
    desc: "Supports common audio formats, automatically converts to WAV before submission (non-realtime API).",
    selectFile: "Click to select, or drag an audio file onto this page",
    dropFileHere: "Drop to select this audio file",
    invalidAudioFile: "Please select or drop a valid audio file",
    recommendedFormats: "WAV / MP3 / M4A / WEBM / OGG recommended",
    noFile: "No file selected",
    duration: "Duration: {seconds}s",
    transcribing: "Transcribing...",
    transcribingChunk: "Transcribing chunk {current}/{total}...",
    startTranscribe: "Start Transcription",
    clear: "Clear",
    downloadMd: "Download Markdown",
    downloadTxt: "Download TXT",
    resultPlaceholder: "Transcription results will appear here",
    savedFile: "Saved file: {filename}",
    noConfigError: "Configuration not found, please complete API Key configuration in settings first",
    transcribeComplete: "File transcription complete, Markdown file saved",
    transcribeFailed: "Transcription failed: {error}",
    chunkFailed: "Chunk {current}/{total} failed: {error}"
  }
} as const;
