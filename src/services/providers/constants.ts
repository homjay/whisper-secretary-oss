
export const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
export const DEFAULT_SILICONFLOW_BASE_URL = "https://api.siliconflow.cn/v1";
export const DEFAULT_ELEVENLABS_BASE_URL = "https://api.elevenlabs.io/v1";
export const DEFAULT_ALIYUN_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1";
export const DEFAULT_QWEN_BASE_URL = "http://localhost:8000/v1";
export const DEFAULT_DOUBAO_BASE_URL = "https://openspeech.bytedance.com/api/v1";

// Local endpoint presets for the "Local Models" tab.
// All are OpenAI-compatible transcription endpoints that the user runs themselves.
export interface LocalEndpointPreset {
    id: string;
    name: string;
    baseUrl: string;
    model: string;
    apiKey: string;
}

export const LOCAL_ENDPOINT_PRESETS: LocalEndpointPreset[] = [
    { id: "vllm", name: "vLLM (Qwen ASR)", baseUrl: "http://localhost:8000/v1", model: "Qwen/Qwen3-ASR-1.7B", apiKey: "EMPTY" },
    { id: "ollama", name: "Ollama", baseUrl: "http://localhost:11434/v1", model: "whisper-1", apiKey: "EMPTY" },
    { id: "whispercpp", name: "whisper.cpp server", baseUrl: "http://localhost:8080/v1", model: "whisper-1", apiKey: "EMPTY" },
    { id: "funasr", name: "FunASR", baseUrl: "http://localhost:8000/v1", model: "paraformer", apiKey: "EMPTY" },
    { id: "custom", name: "", baseUrl: "", model: "", apiKey: "" },
];
