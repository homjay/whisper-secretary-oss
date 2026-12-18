
import type { PolishingConfig, PromptTemplate } from "./providers/types";
import { fetchWithTimeout, readBoundedResponseText } from "./http";

export const DEFAULT_POLISHING_PROMPT =
    "You are a helpful assistant. Please polish the following text to make it more readable and professional directly without any explanation.";

export async function polishText(
    text: string,
    config: PolishingConfig,
    template?: PromptTemplate
): Promise<string> {
    if (!config.enabled || !text.trim()) {
        return text;
    }

    try {
        let polished: string;
        if (config.provider === "openai" || config.provider === "custom") {
            polished = await polishWithOpenAI(text, config, template);
        } else if (config.provider === "gemini") {
            polished = await polishWithGemini(text, config, template);
        } else {
            return text;
        }

        // Apply mode logic
        if (template) {
            if (template.mode === "append") {
                return `${text}\n\n${polished}`;
            } else if (template.mode === "prepend") {
                return `${polished}\n\n${text}`;
            }
        }
        return polished; // Default is replace
    } catch (error) {
        console.error("Polishing/Prompt execution failed");
        throw error;
    }
}

async function polishWithOpenAI(
    text: string,
    config: PolishingConfig,
    template?: PromptTemplate
): Promise<string> {
    const apiKey = config.apiKey;
    const baseUrl = config.baseUrl || "https://api.openai.com/v1";
    const model = config.model || "gpt-5.2";
    const prompt = template?.prompt || config.prompt || DEFAULT_POLISHING_PROMPT;

    if (!apiKey) {
        throw new Error("OpenAI API Key is missing");
    }

    const cleanBaseUrl = baseUrl.replace(/\/chat\/completions$/, "").replace(/\/$/, "");

    const response = await fetchWithTimeout(`${cleanBaseUrl}/chat/completions`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
            model: model,
            messages: [
                {
                    role: "system",
                    content: prompt,
                },
                {
                    role: "user",
                    content: text,
                },
            ],
            temperature: 0.7,
        }),
    }, 120_000);

    if (!response.ok) {
        const errorData = await readBoundedResponseText(response);
        throw new Error(`OpenAI API Error: ${response.status}${errorData ? ` ${errorData}` : ""}`);
    }

    const data = await response.json();
    const result = data.choices?.[0]?.message?.content?.trim();

    if (!result) {
        throw new Error("Empty response from OpenAI");
    }

    return result;
}

async function polishWithGemini(
    text: string,
    config: PolishingConfig,
    template?: PromptTemplate
): Promise<string> {
    const apiKey = config.apiKey;
    const baseUrl = config.baseUrl || "https://generativelanguage.googleapis.com/v1beta";
    const model = config.model || "gemini-3-flash-preview";
    const prompt = template?.prompt || config.prompt || DEFAULT_POLISHING_PROMPT;

    if (!apiKey) {
        throw new Error("Gemini API Key is missing");
    }

    const url = `${baseUrl}/models/${model}:generateContent?key=${apiKey}`;

    const response = await fetchWithTimeout(url, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            contents: [
                {
                    parts: [
                        {
                            text: `${prompt}\n\nInput Text:\n${text}`,
                        },
                    ],
                },
            ],
            generationConfig: {
                temperature: 0.7,
            },
        }),
    }, 120_000);

    if (!response.ok) {
        const errorData = await readBoundedResponseText(response);
        throw new Error(`Gemini API Error: ${response.status}${errorData ? ` ${errorData}` : ""}`);
    }

    const data = await response.json();
    const result = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();

    if (!result) {
        throw new Error("Empty response from Gemini");
    }

    return result;
}
