import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { convertFileSrc } from "@tauri-apps/api/core";
import { HistoryView } from "./HistoryView";
import { clearAllHistory, getHistory } from "../services/history";

vi.mock("../services/history", () => ({
    getHistory: vi.fn(),
    deleteHistoryEntry: vi.fn(),
    clearAllHistory: vi.fn(),
}));

const historyEntry = {
    id: "entry-1",
    timestamp: 1710000000000,
    text: "测试转录文本",
    audioPath: "/Users/example/Library/Application Support/com.homej.whisper-secretary/history/entry-1.wav",
    provider: "openai",
};

describe("HistoryView", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(window.HTMLMediaElement.prototype, "play").mockResolvedValue();
        vi.spyOn(window.HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
        vi.spyOn(window.HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    });

    it("plays saved audio through Tauri asset URLs", async () => {
        vi.mocked(getHistory).mockResolvedValue([historyEntry]);
        const onNotify = vi.fn();

        render(<HistoryView onNotify={onNotify} />);

        await screen.findByText("测试转录文本");
        await userEvent.click(screen.getByTitle("播放录音"));

        expect(convertFileSrc).toHaveBeenCalledWith(historyEntry.audioPath);
        await waitFor(() => {
            expect(window.HTMLMediaElement.prototype.play).toHaveBeenCalled();
        });
        expect(onNotify).not.toHaveBeenCalledWith("error", "播放失败");
    });

    it("requires an in-view second click before clearing all history", async () => {
        vi.mocked(getHistory)
            .mockResolvedValueOnce([historyEntry])
            .mockResolvedValueOnce([]);
        vi.mocked(clearAllHistory).mockResolvedValue();
        const onNotify = vi.fn();

        render(<HistoryView onNotify={onNotify} />);

        await screen.findByText("测试转录文本");
        await userEvent.click(screen.getByRole("button", { name: "清空全部" }));

        expect(clearAllHistory).not.toHaveBeenCalled();
        expect(screen.getByRole("button", { name: "确认清空" })).toBeInTheDocument();

        await userEvent.click(screen.getByRole("button", { name: "确认清空" }));

        await waitFor(() => {
            expect(clearAllHistory).toHaveBeenCalledTimes(1);
        });
        expect(await screen.findByText("暂无记录")).toBeInTheDocument();
        expect(onNotify).toHaveBeenCalledWith("success", "历史记录已清空");
    });
});
