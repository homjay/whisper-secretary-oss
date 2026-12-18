import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const storeState = vi.hoisted(() => ({
    values: new Map<string, unknown>(),
    failNextSave: false,
}));

const fakeStore = vi.hoisted(() => ({
    get: vi.fn(async (key: string) => storeState.values.get(key)),
    set: vi.fn(async (key: string, value: unknown) => {
        storeState.values.set(key, value);
    }),
    save: vi.fn(async () => {
        if (storeState.failNextSave) {
            storeState.failNextSave = false;
            throw new Error("disk full");
        }
    }),
}));

vi.mock("@tauri-apps/plugin-store", () => ({
    Store: { load: vi.fn(async () => fakeStore) },
    load: vi.fn(async () => fakeStore),
}));

describe("history persistence", () => {
    beforeEach(() => {
        vi.resetModules();
        vi.restoreAllMocks();
        vi.clearAllMocks();
        storeState.values.clear();
        storeState.values.set("entries", []);
        storeState.values.set("pending_audio_deletions", []);
        storeState.failNextSave = false;
    });

    it("uses a UUID for new history audio", async () => {
        const id = "ad075c0c-934b-427a-9939-03a6594f46c9";
        vi.spyOn(crypto, "randomUUID").mockReturnValue(id);
        vi.mocked(invoke).mockResolvedValue(`/app/history/${id}.wav`);
        const { addHistoryEntry } = await import("./history");

        await addHistoryEntry("private transcript", "YXVkaW8=", "openai");

        expect(invoke).toHaveBeenCalledWith("save_audio_to_history", {
            audioBase64: "YXVkaW8=",
            id,
        });
        expect(storeState.values.get("entries")).toEqual([
            expect.objectContaining({ id, text: "private transcript" }),
        ]);
    });

    it("serializes concurrent mutations so entries are not lost", async () => {
        vi.spyOn(crypto, "randomUUID")
            .mockReturnValueOnce("ad075c0c-934b-427a-9939-03a6594f46c9")
            .mockReturnValueOnce("21f51b91-0ca3-43d2-8f92-6df8d1dd10a4");
        const { addHistoryEntry } = await import("./history");

        await Promise.all([
            addHistoryEntry("first"),
            addHistoryEntry("second"),
        ]);

        expect(storeState.values.get("entries")).toEqual([
            expect.objectContaining({ text: "second" }),
            expect.objectContaining({ text: "first" }),
        ]);
    });

    it("deletes newly written audio when the history store cannot commit", async () => {
        const id = "21f51b91-0ca3-43d2-8f92-6df8d1dd10a4";
        const audioPath = `/app/history/${id}.wav`;
        vi.spyOn(crypto, "randomUUID").mockReturnValue(id);
        vi.mocked(invoke).mockResolvedValueOnce(audioPath).mockResolvedValue(undefined);
        storeState.failNextSave = true;
        const { addHistoryEntry } = await import("./history");

        await expect(addHistoryEntry("text", "YXVkaW8=", "openai")).rejects.toThrow("disk full");

        expect(invoke).toHaveBeenLastCalledWith("delete_audio_file", { path: audioPath });
        expect(storeState.values.get("entries")).toEqual([]);
    });

    it("retries audio cleanup recorded in the durable deletion queue", async () => {
        const audioPath = "/app/history/ad075c0c-934b-427a-9939-03a6594f46c9.wav";
        storeState.values.set("entries", [{
            id: "ad075c0c-934b-427a-9939-03a6594f46c9",
            timestamp: 1,
            text: "text",
            audioPath,
        }]);
        vi.mocked(invoke)
            .mockRejectedValueOnce(new Error("file busy"))
            .mockResolvedValue(undefined);
        const { deleteHistoryEntry, getHistory } = await import("./history");

        await deleteHistoryEntry("ad075c0c-934b-427a-9939-03a6594f46c9");
        expect(storeState.values.get("pending_audio_deletions")).toEqual([audioPath]);

        await getHistory();
        expect(invoke).toHaveBeenLastCalledWith("delete_audio_file", { path: audioPath });
        expect(storeState.values.get("pending_audio_deletions")).toEqual([]);
    });

    it("expires entries older than the configured retention period", async () => {
        const now = 40 * 24 * 60 * 60 * 1000;
        const expiredPath = "/app/history/expired.wav";
        vi.spyOn(Date, "now").mockReturnValue(now);
        vi.spyOn(crypto, "randomUUID").mockReturnValue("ad075c0c-934b-427a-9939-03a6594f46c9");
        storeState.values.set("entries", [{
            id: "expired",
            timestamp: now - 31 * 24 * 60 * 60 * 1000,
            text: "old",
            audioPath: expiredPath,
        }]);
        vi.mocked(invoke).mockResolvedValue(undefined);
        const { addHistoryEntry } = await import("./history");

        await addHistoryEntry("new", undefined, "openai", 30);

        expect(storeState.values.get("entries")).toEqual([
            expect.objectContaining({ text: "new", timestamp: now }),
        ]);
        expect(invoke).toHaveBeenCalledWith("delete_audio_file", { path: expiredPath });
    });
});
