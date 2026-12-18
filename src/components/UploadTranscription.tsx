import { useMemo, useRef, useState, type ChangeEvent, type DragEvent as ReactDragEvent } from "react";
import { loadConfig, transcribe } from "../services/providers";
import { encodeWavChunks, getUploadWavChunkOptions } from "../services/audioProcessing";
import { useI18n } from "../i18n";

const AUDIO_FILE_EXTENSION = /\.(aac|flac|m4a|mp3|ogg|opus|wav|webm|wma)$/i;

interface UploadTranscriptionProps {
  onNotify: (type: "success" | "error" | "info", text: string) => void;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function isAudioFile(file: File): boolean {
  return file.type.startsWith("audio/") || AUDIO_FILE_EXTENSION.test(file.name);
}

export default function UploadTranscription({ onNotify }: UploadTranscriptionProps) {
  const { t, format: fmt } = useI18n();
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [resultText, setResultText] = useState("");
  const [duration, setDuration] = useState<number | null>(null);
  const [lastSavedName, setLastSavedName] = useState<string | null>(null);
  const [chunkProgress, setChunkProgress] = useState<{ current: number; total: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const dragDepth = useRef(0);

  const buildBaseName = () => {
    const name = selectedFile?.name || "transcription";
    const safeName = name.replace(/\.[^/.]+$/, "").replace(/[^\w\u4e00-\u9fa5-]+/g, "_");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    return `${safeName}_transcript_${stamp}`;
  };

  const downloadResult = (text: string, format: "md" | "txt") => {
    const baseName = buildBaseName();
    const fileName = `${baseName}.${format}`;
    const mime = format === "md" ? "text/markdown" : "text/plain";
    const blob = new Blob([text], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    return fileName;
  };

  const fileInfo = useMemo(() => {
    if (!selectedFile) return null;
    const sizeMb = (selectedFile.size / 1024 / 1024).toFixed(2);
    return `${selectedFile.name} · ${sizeMb} MB`;
  }, [selectedFile]);

  const selectFile = (file: File | null) => {
    setSelectedFile(file);
    setResultText("");
    setDuration(null);
    setLastSavedName(null);
    setChunkProgress(null);
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] || null;
    if (file && !isAudioFile(file)) {
      onNotify("error", t("upload.invalidAudioFile"));
      event.target.value = "";
      return;
    }
    selectFile(file);
  };

  const handleDragEnter = (event: ReactDragEvent<HTMLElement>) => {
    if (isProcessing || !Array.from(event.dataTransfer.types).includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepth.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (event: ReactDragEvent<HTMLElement>) => {
    if (isProcessing || !Array.from(event.dataTransfer.types).includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (event: ReactDragEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setIsDragging(false);
  };

  const handleDrop = (event: ReactDragEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepth.current = 0;
    setIsDragging(false);
    if (isProcessing) return;

    const file = event.dataTransfer.files?.[0];
    if (!file || !isAudioFile(file)) {
      onNotify("error", t("upload.invalidAudioFile"));
      return;
    }
    selectFile(file);
  };

  const handleTranscribe = async () => {
    if (!selectedFile || isProcessing) return;

    setIsProcessing(true);
    setResultText("");
    setChunkProgress(null);

    try {
      const config = await loadConfig();
      if (!config) {
        throw new Error(t("upload.noConfigError"));
      }

      const arrayBuffer = await selectedFile.arrayBuffer();
      const audioContext = new AudioContext();
      let wavChunks: ArrayBuffer[];
      try {
        const audioBuffer = await audioContext.decodeAudioData(arrayBuffer.slice(0));
        const backend = config.backends?.[config.activeBackendId];
        const chunkOptions = getUploadWavChunkOptions(
          backend?.providerType,
          backend?.selectedModelId,
        );
        wavChunks = encodeWavChunks(audioBuffer, chunkOptions);
        setDuration(audioBuffer.duration);
      } finally {
        await audioContext.close().catch(() => undefined);
      }

      const transcriptParts: string[] = [];
      for (let index = 0; index < wavChunks.length; index += 1) {
        setChunkProgress({ current: index + 1, total: wavChunks.length });
        try {
          const transcription = await transcribe(arrayBufferToBase64(wavChunks[index]), config);
          const text = transcription.text?.trim();
          if (text) transcriptParts.push(text);
        } catch (error) {
          if (wavChunks.length > 1) {
            throw new Error(fmt("upload.chunkFailed", {
              current: index + 1,
              total: wavChunks.length,
              error: String(error ?? "Unknown error"),
            }));
          }
          throw error;
        }
      }

      const text = transcriptParts.join("\n\n");
      setResultText(text);
      if (text) {
        const savedName = downloadResult(text, "md");
        setLastSavedName(savedName);
        onNotify("success", t("upload.transcribeComplete"));
      } else {
        setLastSavedName(null);
      }
    } catch (error) {
      const message = String(error ?? "Unknown error");
      onNotify("error", fmt("upload.transcribeFailed", { error: message }));
    } finally {
      setIsProcessing(false);
      setChunkProgress(null);
    }
  };

  const handleDownload = (format: "md" | "txt") => {
    if (!resultText) return;
    const savedName = downloadResult(resultText, format);
    setLastSavedName(savedName);
  };

  return (
    <section
      className={`card upload-card ${isDragging ? "drag-active" : ""}`}
      aria-labelledby="upload-title"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="card-header">
        <div>
          <h2 id="upload-title">{t("upload.title")}</h2>
          <p>{t("upload.desc")}</p>
        </div>
      </div>

      <div className="upload-panel">
        <label className={`upload-drop ${isDragging ? "drag-active" : ""}`}>
          <input
            type="file"
            accept="audio/*"
            onChange={handleFileChange}
            disabled={isProcessing}
          />
          <div className="upload-drop-content">
            <div className="upload-icon">⤴</div>
            <div>
              <strong>{isDragging ? t("upload.dropFileHere") : t("upload.selectFile")}</strong>
              <p>{t("upload.recommendedFormats")}</p>
            </div>
          </div>
        </label>

        <div className="upload-meta">
          <span>{fileInfo || t("upload.noFile")}</span>
          {duration !== null && (
            <span>{fmt("upload.duration", { seconds: duration.toFixed(2) })}</span>
          )}
        </div>

        <div className="upload-actions">
          <button
            className="primary-btn"
            onClick={handleTranscribe}
            disabled={!selectedFile || isProcessing}
          >
            {isProcessing
              ? (chunkProgress && chunkProgress.total > 1
                ? fmt("upload.transcribingChunk", chunkProgress)
                : t("upload.transcribing"))
              : t("upload.startTranscribe")}
          </button>
          <button
            className="secondary-btn"
            onClick={() => {
              selectFile(null);
            }}
            disabled={isProcessing}
          >
            {t("upload.clear")}
          </button>
          <button
            className="secondary-btn"
            onClick={() => handleDownload("md")}
            disabled={!resultText}
          >
            {t("upload.downloadMd")}
          </button>
          <button
            className="secondary-btn"
            onClick={() => handleDownload("txt")}
            disabled={!resultText}
          >
            {t("upload.downloadTxt")}
          </button>
        </div>
      </div>

      <div className={`upload-result ${resultText ? "" : "empty"}`}>
        {resultText || t("upload.resultPlaceholder")}
      </div>

      {lastSavedName && (
        <div className="upload-meta">
          <span>{fmt("upload.savedFile", { filename: lastSavedName })}</span>
        </div>
      )}
    </section>
  );
}
