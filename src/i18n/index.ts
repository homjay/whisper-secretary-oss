import { useMemo } from 'react';
import zh from './locales/zh';
import en from './locales/en';

export type Language = 'zh' | 'en';

// Define translation structure without string literal types
export interface TranslationStructure {
  miniRecorder: {
    error: string;
    clickToStop: string;
  };
  app: {
    title: string;
    overview: string;
    models: string;
    upload: string;
    settings: string;
    viewFullMenu: string;
    recording: string;
    processing: string;
    idle: string;
    recordingStatus: string;
    processingStatus: string;
    idleStatus: string;
    statusLabel: string;
    backendLabel: string;
    modelLabel: string;
    modelNameLabel: string;
    deviceLabel: string;
    languageLabel: string;
    shortcutLabel: string;
    enabledShortcut: string;
    disabledShortcut: string;
    defaultDevice: string;
    autoDetect: string;
    pressToStart: string;
    recordingInProgress: string;
    processingInProgress: string;
    lastTranscription: string;
    noTranscription: string;
    copyAll: string;
    copied: string;
    backendOpenAI: string;
    backendSiliconFlow: string;
    backendDoubao: string;
    backendAliyun: string;
    backendQwen: string;
    backendElevenLabs: string;
    backendOther: string;
    errorPrefix: string;
    errorTooShort: string;
    errorSilent: string;
  };
  settings: {
    title: string;
    cancel: string;
    save: string;
    saving: string;
    restored: string;
    loading: string;
    deviceSection: string;
    deviceDesc: string;
    refreshDevice: string;
    microphone: string;
    noDevice: string;
    default: string;
    cannotSwitchDevice: string;
    shortcutSection: string;
    shortcutDesc: string;
    enableGlobalShortcut: string;
    recordShortcut: string;
    recordNewShortcut: string;
    pressKey: string;
    currentShortcut: string;
    generalSection: string;
    generalDesc: string;
    outputWindow: string;
    autoCopyToClipboard: string;
    autoInput: string;
    autoInputMethod: string;
    autoInputInject: string;
    autoInputPaste: string;
    autoInputPasteThenInject: string;
    checkPermission: string;
    checking: string;
    permissionPending: string;
    permissionGranted: string;
    permissionDenied: string;
    permissionCheckFailed: string;
    miniFollowInput: string;
    minimizeOnRecord: string;
    restoreFocus: string;
    recordingSection: string;
    autoStopOnSilence: string;
    silenceDuration: string;
    skipShort: string;
    skipSilent: string;
    silenceThreshold: string;
    thresholdHint: string;
    systemVolume: string;
    volumeNone: string;
    volumeMute: string;
    volumeLower: string;
    lowerVolumeTo: string;
    lowerVolumeHint: string;
    modelsSection: string;
    modelsDesc: string;
    addNew: string;
    addNewInterface: string;
    delete: string;
    remove: string;
    interfaceName: string;
    modelSelect: string;
    resourceId: string;
    builtinModels: string;
    builtinResources: string;
    customModels: string;
    customResources: string;
    addNewResource: string;
    addNewModel: string;
    custom: string;
    inputResourceId: string;
    inputModelId: string;
    saveToList: string;
    cancelEdit: string;
    apiKey: string;
    accessToken: string;
    baseUrl: string;
    baseUrlPlaceholder: string;
    show: string;
    hide: string;
    language: string;
    languagePlaceholder: string;
    realtime: string;
    enableRealtime: string;
    appId: string;
    appIdPlaceholder: string;
    accessTokenModel: string;
    accessTokenPlaceholder: string;
    modelName: string;
    modelNamePlaceholder: string;
    instanceId: string;
    instanceIdPlaceholder: string;
    tagAudioEvents: string;
    diarize: string;
    languageSetting: string;
    languageChinese: string;
    languageEnglish: string;
    saveFailed: string;
    addLocalEndpoint: string;
    customEndpoint: string;
    testConnection: string;
    testing: string;
    connectionOk: string;
    connectionFailed: string;
    connectionEmptyUrl: string;
  };
  upload: {
    title: string;
    desc: string;
    selectFile: string;
    dropFileHere: string;
    invalidAudioFile: string;
    recommendedFormats: string;
    noFile: string;
    duration: string;
    transcribing: string;
    transcribingChunk: string;
    startTranscribe: string;
    clear: string;
    downloadMd: string;
    downloadTxt: string;
    resultPlaceholder: string;
    savedFile: string;
    noConfigError: string;
    transcribeComplete: string;
    transcribeFailed: string;
    chunkFailed: string;
  };
}

const locales: Record<Language, TranslationStructure> = { zh, en };

// Simple interpolation for {placeholder} syntax
function interpolate(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, key) => {
    return params[key]?.toString() ?? `{${key}}`;
  });
}

// Get nested property from object by path (e.g., "app.title")
function getNestedValue(obj: any, path: string): string {
  return path.split('.').reduce((current: any, key: string) => {
    return current?.[key];
  }, obj) ?? path;
}

// Translate function
export function t(
  key: string,
  params?: Record<string, string | number>
): string {
  const lang = getCurrentLanguage();
  const translations = locales[lang] || locales.zh;

  // Get the translation value
  const value = getNestedValue(translations, key);

  // If it's a string, interpolate params
  if (typeof value === 'string') {
    return params ? interpolate(value, params) : value;
  }

  // Fallback to key if translation not found
  return key;
}

// Get current language from localStorage
export function getCurrentLanguage(): Language {
  if (typeof window === 'undefined') return 'zh';
  try {
    const stored = window.localStorage?.getItem('app-language');
    return (stored === 'en' || stored === 'zh') ? stored : 'zh';
  } catch {
    return 'zh';
  }
}

// Set current language
export function setCurrentLanguage(lang: Language): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage?.setItem('app-language', lang);
    } catch {
      // Keep the in-memory UI responsive when persistent storage is unavailable.
    }
    window.dispatchEvent(new CustomEvent('language-changed', { detail: lang }));
  }
}

// Format translation with parameters (convenience function)
export function format(key: string, params: Record<string, string | number>): string {
  return t(key, params);
}

// React Hook for i18n
export function useI18n() {
  const language = getCurrentLanguage();

  const translate = useMemo(() => {
    return (key: string, params?: Record<string, string | number>) => {
      return t(key, params);
    };
  }, [language]);

  const changeLanguage = (lang: Language) => {
    setCurrentLanguage(lang);
    window.location.reload();
  };

  return {
    t: translate,
    format,
    language,
    changeLanguage
  };
}
