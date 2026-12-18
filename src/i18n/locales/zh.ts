export default {
  // MiniRecorder
  miniRecorder: {
    error: "出错",
    clickToStop: "点击停止"
  },

  // App
  app: {
    title: "Whisper Secretary",
    overview: "概览",
    models: "模型与后端",
    upload: "上传转录",
    settings: "设置中心",
    viewFullMenu: "查看完整菜单",

    // Status
    recording: "录音中",
    processing: "转录中",
    idle: "待机",
    recordingStatus: "已录制 {duration}",
    processingStatus: "正在处理音频",
    idleStatus: "随时可开始录音",

    // Overview
    statusLabel: "当前状态",
    backendLabel: "后端",
    modelLabel: "模型",
    modelNameLabel: "模型名称",
    deviceLabel: "设备",
    languageLabel: "语言",
    shortcutLabel: "快捷键",
    enabledShortcut: "已启用",
    disabledShortcut: "未启用",
    defaultDevice: "默认设备",
    autoDetect: "自动检测",

    // Recording panel
    pressToStart: "按下按钮或使用快捷键开始录音",
    recordingInProgress: "正在录音...",
    processingInProgress: "正在转录...",

    // Preview
    lastTranscription: "最后转录内容",
    noTranscription: "暂无转录内容",
    copyAll: "复制全部",
    copied: "已复制",

    // Backend names
    backendOpenAI: "OpenAI",
    backendSiliconFlow: "SiliconFlow",
    backendDoubao: "豆包",
    backendAliyun: "阿里云",
    backendQwen: "千问",
    backendElevenLabs: "ElevenLabs",
    backendOther: "其他",

    // Error
    errorPrefix: "错误: ",
    errorTooShort: "录音时间太短",
    errorSilent: "未检测到内容(音量过小或静音)",
  },

  // Settings
  settings: {
    title: "设置",
    cancel: "取消",
    save: "保存设置",
    saving: "保存中...",
    restored: "已恢复未保存的设置",
    loading: "加载中...",

    // Device section
    deviceSection: "录音设备",
    deviceDesc: "选择系统输入设备，必要时刷新列表。",
    refreshDevice: "刷新设备",
    microphone: "麦克风",
    noDevice: "未检测到设备",
    default: "(默认)",
    cannotSwitchDevice: "无法切换录音设备",

    // Shortcut section
    shortcutSection: "快捷键",
    shortcutDesc: "配置一键开始/停止录音的全局热键。",
    enableGlobalShortcut: "启用全局快捷键",
    recordShortcut: "录音快捷键",
    recordNewShortcut: "录制新快捷键",
    pressKey: "请按下按键...",
    currentShortcut: "当前: {shortcut}",

    // General section
    generalSection: "通用设置",
    generalDesc: "转录输入方式与录音行为设置。",

    // Output & Window
    outputWindow: "输出与窗口",
    autoCopyToClipboard: "转录完成后复制到剪贴板",
    autoInput: "转录完成后自动输入",
    autoInputMethod: "自动输入方式",
    autoInputInject: "模拟输入",
    autoInputPaste: "粘贴 (Ctrl+V)",
    autoInputPasteThenInject: "粘贴失败则模拟输入",
    checkPermission: "检查自动输入权限",
    checking: "检查中...",
    permissionPending: "自动输入权限：待检查",
    permissionGranted: "自动输入权限：已授权",
    permissionDenied: "自动输入权限：未授权，请到系统设置 > 隐私与安全性 > 辅助功能开启 Whisper Secretary",
    permissionCheckFailed: "自动输入权限检查失败: {error}",
    miniFollowInput: "迷你录音悬浮球跟随鼠标",
    minimizeOnRecord: "录音时最小化主窗口",
    restoreFocus: "转录完成后回到开始窗口并自动输入（仅快捷键）",
    disableSystemNotifications: "禁用系统通知 (不再弹出错误或无关提示)",
    historyPrivacy: "历史与隐私",
    historyPrivacyDesc: "历史默认关闭；可分别保存文本和原始音频，并设置自动清理期限。",
    saveTextHistory: "在本机保存转录历史",
    saveAudioHistory: "同时保存原始 WAV 音频",
    historyRetentionDays: "历史保留天数",

    // Recording & Silence Detection
    recordingSection: "录音与静音检测",
    autoStopOnSilence: "静音自动停止并转录",
    silenceDuration: "静音持续秒数（支持小数）",
    skipShort: "跳过极短录音",
    skipSilent: "跳过无声录音",
    silenceThreshold: "无声音量阈值（0-1），同时影响静音自动停止与无声跳过",
    thresholdHint: "阈值会同时用于\"静音自动停止\"和\"无声跳过\"，两个开关互不影响。",
    systemVolume: "录音时系统音量",
    volumeNone: "不改变音量",
    volumeMute: "静音系统",
    volumeLower: "调低音量",
    lowerVolumeTo: "调低音量到 ({level}%)",
    lowerVolumeHint: "录音开始时将系统音量调低到此值，结束后恢复原音量",

    // Models section
    modelsSection: "后端与模型",
    modelsDesc: "选择服务商并配置模型与密钥。",
    cloudModels: "云端模型",
    localModels: "本地模型",
    customProviders: "自定义服务商",
    addNew: "+",
    addNewInterface: "新接口",
    delete: "删除",
    remove: "从列表移除",

    // Backend specific
    interfaceName: "接口名称",
    modelSelect: "模型选择",
    resourceId: "Resource ID",
    builtinModels: "内置模型",
    builtinResources: "内置资源",
    customModels: "自定义模型",
    customResources: "自定义资源",
    addNewResource: "-- 添加新资源 --",
    addNewModel: "-- 添加新模型 --",
    custom: "自定义",
    inputResourceId: "输入 Resource ID",
    inputModelId: "输入模型 ID",
    saveToList: "保存到列表",
    cancelEdit: "取消",
    apiKey: "API Key",
    accessToken: "Access Token",
    baseUrl: "Base URL (可选)",
    baseUrlPlaceholder: "默认接口地址",
    show: "显示",
    hide: "隐藏",
    language: "语言",
    languagePlaceholder: "如: zh",

    // Doubao specific
    realtime: "流式传输 (Real-time)",
    enableRealtime: "开启流式传输 (Real-time)",
    appId: "App ID (当前模型)",
    appIdPlaceholder: "火山引擎 APP ID",
    accessTokenModel: "Access Token (当前模型)",
    accessTokenPlaceholder: "火山引擎 Access Token",
    modelName: "模型名称 (model_name)",
    modelNamePlaceholder: "如: seedasr",
    instanceId: "Resource ID",
    instanceIdPlaceholder: "volc.bigasr.sauc.duration",

    // ElevenLabs specific
    tagAudioEvents: "标记音频事件",
    diarize: "区分说话人",

    // Language setting
    languageSetting: "界面语言",
    themeSetting: "外观主题",
    theme: "主题",
    themeAuto: "跟随系统",
    themeLight: "浅色模式",
    themeDark: "深色模式",
    languageChinese: "简体中文",
    languageEnglish: "English",
    languageSaved: "语言设置已保存",
    settingsSaved: "设置已保存",
    languageHint: "更改将在保存后生效",

    // Save failed
    saveFailed: "保存失败",

    // Additional labels
    outputWindowDesc: "转录输出方式与窗口行为设置。",

    // Model names
    scribeV1: "Scribe V1",
    scribeV2: "Scribe V2",
    scribeV2Realtime: "Scribe V2 (Real-time)",
    whisper1: "whisper-1",
    senseVoiceSmall: "SenseVoiceSmall",
    teleSpeechASR: "TeleSpeechASR",
    doubaoRealtime: "豆包流式 2.0 (Real-time)",
    doubaoRealtimeV1: "豆包流式 1.0 (Real-time)",
    doubaoFlash: "豆包录音文件极速版",
    doubaoStandard: "豆包录音文件 2.0 (Standard)",
    qwen3AsrFlash: "Qwen3-ASR Flash",
    qwen3AsrFlashRealtime: "Qwen3-ASR Flash Realtime",
    funAsr: "FunASR",
    qwen3Asr17b: "Qwen3-ASR 1.7B",
    qwen3Asr06b: "Qwen3-ASR 0.6B",
    addLocalEndpoint: "添加本地端点",
    customEndpoint: "自定义端点",
    testConnection: "测试连接",
    testing: "测试中…",
    connectionOk: "连接成功",
    connectionFailed: "连接失败",
    connectionEmptyUrl: "请先填写 Base URL"
  },

  // Upload Transcription
  upload: {
    title: "上传音频转文字",
    desc: "支持常见音频格式，自动转换为 WAV 后提交转录（不使用实时 API）。",
    selectFile: "点击选择，或将音频文件拖到此页面",
    dropFileHere: "松开即可选择此音频文件",
    invalidAudioFile: "请选择或拖入有效的音频文件",
    recommendedFormats: "推荐 WAV / MP3 / M4A / WEBM / OGG",
    noFile: "尚未选择文件",
    duration: "时长：{seconds} 秒",
    transcribing: "正在转录...",
    transcribingChunk: "正在转录第 {current}/{total} 段...",
    startTranscribe: "开始转录",
    clear: "清空",
    downloadMd: "下载 Markdown",
    downloadTxt: "下载 TXT",
    resultPlaceholder: "转录结果会显示在这里",
    savedFile: "已保存文件：{filename}",
    noConfigError: "未找到配置，请先在设置中完成 API Key 配置",
    transcribeComplete: "导入文件转录完成，已保存 Markdown 文件",
    transcribeFailed: "转录失败: {error}",
    chunkFailed: "第 {current}/{total} 段转录失败: {error}"
  }
} as const;
