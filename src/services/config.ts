// Config service using Tauri Store for persistent storage in user directory
import { Store } from "@tauri-apps/plugin-store";
import type { TranscriptionConfig } from "./providers/types";

const STORE_PATH = "config.json";
let store: Store | null = null;

export function mergeConfig(
    existing: TranscriptionConfig | null,
    updates: TranscriptionConfig,
): TranscriptionConfig {
    return { ...(existing || {}), ...updates };
}

// Initialize store
async function getStore(): Promise<Store> {
    if (!store) {
        store = await Store.load(STORE_PATH, {
            autoSave: true,
            defaults: {
                transcription: null as TranscriptionConfig | null,
            },
        });
    }
    return store;
}

// Load config from user directory
export async function loadConfig(): Promise<TranscriptionConfig | null> {
    try {
        const s = await getStore();
        const config = await s.get<TranscriptionConfig>("transcription");
        return config || null;
    } catch (e) {
        console.error("[Config] Failed to load:", e);
        return null;
    }
}

// Save config to user directory
export async function saveConfig(config: TranscriptionConfig): Promise<void> {
    try {
        const s = await getStore();
        await s.set("transcription", config);
        await s.save();
    } catch (e) {
        console.error("[Config] Failed to save:", e);
        throw e;
    }
}
