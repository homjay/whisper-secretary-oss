import { Store, load } from "@tauri-apps/plugin-store";
import { invoke } from "@tauri-apps/api/core";

export interface HistoryEntry {
    id: string;
    timestamp: number;
    text: string;
    audioPath?: string;
    provider?: string;
}

const HISTORY_STORE_FILE = 'transcription_history.json';
const MAX_HISTORY_ITEMS = 50;
const PENDING_AUDIO_DELETIONS_KEY = 'pending_audio_deletions';

let storeInstance: Store | null = null;
let historyOperationTail: Promise<void> = Promise.resolve();

function runHistoryOperation<T>(operation: () => Promise<T>): Promise<T> {
    const result = historyOperationTail.then(operation, operation);
    historyOperationTail = result.then(() => undefined, () => undefined);
    return result;
}

async function getStore(): Promise<Store> {
    if (!storeInstance) {
        storeInstance = await load(HISTORY_STORE_FILE, {
            autoSave: false,
            defaults: { entries: [], [PENDING_AUDIO_DELETIONS_KEY]: [] },
        });
    }
    return storeInstance;
}

async function cleanupPendingAudioDeletions(store: Store): Promise<void> {
    const pending = await store.get<string[]>(PENDING_AUDIO_DELETIONS_KEY) || [];
    if (pending.length === 0) return;

    const remaining: string[] = [];
    for (const path of [...new Set(pending)]) {
        try {
            await invoke("delete_audio_file", { path });
        } catch (e) {
            remaining.push(path);
            console.warn("[History] Failed to delete pending audio file:", e);
        }
    }

    await store.set(PENDING_AUDIO_DELETIONS_KEY, remaining);
    await store.save();
}

async function cleanupPendingAudioDeletionsBestEffort(store: Store): Promise<void> {
    try {
        await cleanupPendingAudioDeletions(store);
    } catch (e) {
        // The durable queue remains available for the next startup/read attempt.
        console.warn("[History] Failed to persist audio cleanup progress:", e);
    }
}

async function commitHistory(
    store: Store,
    entries: HistoryEntry[],
    audioPathsToDelete: string[],
): Promise<void> {
    const previousEntries = await store.get<HistoryEntry[]>('entries') || [];
    const previousPending = await store.get<string[]>(PENDING_AUDIO_DELETIONS_KEY) || [];
    const pending = [...new Set([...previousPending, ...audioPathsToDelete])];

    try {
        await store.set('entries', entries);
        await store.set(PENDING_AUDIO_DELETIONS_KEY, pending);
        await store.save();
    } catch (e) {
        // Keep the in-memory Store consistent with the last durable state.
        await store.set('entries', previousEntries);
        await store.set(PENDING_AUDIO_DELETIONS_KEY, previousPending);
        throw e;
    }

    await cleanupPendingAudioDeletionsBestEffort(store);
}

/**
 * Get all history entries, sorted by newest first.
 */
async function getHistoryInternal(): Promise<HistoryEntry[]> {
    try {
        const store = await getStore();
        await cleanupPendingAudioDeletionsBestEffort(store);
        const entries = await store.get<HistoryEntry[]>('entries');
        return entries || [];
    } catch (e) {
        console.error("[History] Failed to get history:", e);
        return [];
    }
}

export function getHistory(): Promise<HistoryEntry[]> {
    return runHistoryOperation(getHistoryInternal);
}

/**
 * Add a new history entry, enforcing the MAX_HISTORY_ITEMS limit.
 */
async function addHistoryEntryInternal(
    text: string,
    audioBase64?: string,
    provider?: string,
    retentionDays = 30,
): Promise<void> {
    if (!text || !text.trim()) return;

    try {
        const store = await getStore();
        let entries = await store.get<HistoryEntry[]>('entries') || [];
        const cutoff = Date.now() - Math.max(1, retentionDays) * 24 * 60 * 60 * 1000;
        const expired = entries.filter(entry => entry.timestamp < cutoff);
        entries = entries.filter(entry => entry.timestamp >= cutoff);

        const newEntry: HistoryEntry = {
            id: crypto.randomUUID(),
            timestamp: Date.now(),
            text: text.trim(),
            provider,
        };

        let savedAudioPath: string | undefined;
        if (audioBase64 && audioBase64.length > 0) {
            try {
                const audioPath = await invoke<string>("save_audio_to_history", {
                    audioBase64: audioBase64,
                    id: newEntry.id
                });
                newEntry.audioPath = audioPath;
                savedAudioPath = audioPath;
            } catch (e) {
                console.error("[History] Failed to save audio file to disk:", e);
            }
        }

        entries = [newEntry, ...entries];

        const audioPathsToDelete: string[] = expired.flatMap(item => item.audioPath ? [item.audioPath] : []);

        // Enforce limit
        if (entries.length > MAX_HISTORY_ITEMS) {
            const discarded = entries.slice(MAX_HISTORY_ITEMS);
            entries = entries.slice(0, MAX_HISTORY_ITEMS);
            for (const item of discarded) {
                if (item.audioPath) {
                    audioPathsToDelete.push(item.audioPath);
                }
            }
        }

        try {
            await commitHistory(store, entries, audioPathsToDelete);
        } catch (e) {
            // The new audio was not referenced by a durable history entry.
            if (savedAudioPath) {
                await invoke("delete_audio_file", { path: savedAudioPath }).catch(() => undefined);
            }
            throw e;
        }
        console.log(`[History] Saved new transcription. Total entries: ${entries.length}`);

    } catch (e) {
        console.error("[History] Failed to add history entry:", e);
        throw e;
    }
}

export function addHistoryEntry(
    text: string,
    audioBase64?: string,
    provider?: string,
    retentionDays = 30,
): Promise<void> {
    return runHistoryOperation(() => addHistoryEntryInternal(
        text,
        audioBase64,
        provider,
        retentionDays,
    ));
}

/**
 * Delete a specific history entry and its audio file
 */
async function deleteHistoryEntryInternal(id: string): Promise<void> {
    try {
        const store = await getStore();
        const entries = await store.get<HistoryEntry[]>('entries') || [];

        const entryToDelete = entries.find(e => e.id === id);
        const newEntries = entries.filter(e => e.id !== id);
        await commitHistory(
            store,
            newEntries,
            entryToDelete?.audioPath ? [entryToDelete.audioPath] : [],
        );
    } catch (e) {
        console.error("[History] Failed to delete history entry:", e);
        throw e;
    }
}

export function deleteHistoryEntry(id: string): Promise<void> {
    return runHistoryOperation(() => deleteHistoryEntryInternal(id));
}

/**
 * Clear all history
 */
async function clearAllHistoryInternal(): Promise<void> {
    try {
        const store = await getStore();
        const entries = await store.get<HistoryEntry[]>('entries') || [];

        const audioPaths = entries.flatMap(item => item.audioPath ? [item.audioPath] : []);
        await commitHistory(store, [], audioPaths);
    } catch (e) {
        console.error("[History] Failed to clear history:", e);
        throw e;
    }
}

export function clearAllHistory(): Promise<void> {
    return runHistoryOperation(clearAllHistoryInternal);
}
