import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import UploadTranscription from "./UploadTranscription";

vi.mock("../services/providers", () => ({
  loadConfig: vi.fn(),
  transcribe: vi.fn(),
}));

describe("UploadTranscription drag and drop", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("selects an audio file dropped anywhere on the upload card", () => {
    const onNotify = vi.fn();
    render(<UploadTranscription onNotify={onNotify} />);
    const uploadCard = screen.getByRole("region", { name: "上传音频转文字" });
    const audioFile = new File(["audio"], "meeting.wav", { type: "audio/wav" });
    const dataTransfer = { files: [audioFile], types: ["Files"], dropEffect: "none" };

    fireEvent.dragEnter(uploadCard, { dataTransfer });
    expect(uploadCard).toHaveClass("drag-active");
    expect(screen.getByText("松开即可选择此音频文件")).toBeInTheDocument();

    fireEvent.drop(uploadCard, { dataTransfer });
    expect(uploadCard).not.toHaveClass("drag-active");
    expect(screen.getByText(/meeting\.wav/)).toBeInTheDocument();
    expect(onNotify).not.toHaveBeenCalled();
  });

  it("rejects a dropped non-audio file", () => {
    const onNotify = vi.fn();
    render(<UploadTranscription onNotify={onNotify} />);
    const uploadCard = screen.getByRole("region", { name: "上传音频转文字" });
    const textFile = new File(["notes"], "notes.txt", { type: "text/plain" });

    fireEvent.drop(uploadCard, {
      dataTransfer: { files: [textFile], types: ["Files"], dropEffect: "none" },
    });

    expect(onNotify).toHaveBeenCalledWith("error", "请选择或拖入有效的音频文件");
    expect(screen.getByText("尚未选择文件")).toBeInTheDocument();
  });
});
