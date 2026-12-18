export async function fetchWithTimeout(
    input: RequestInfo | URL,
    init: RequestInit = {},
    timeoutMs = 120_000,
): Promise<Response> {
    const controller = new AbortController();
    const upstream = init.signal;
    const abortFromUpstream = () => controller.abort(upstream?.reason);
    if (upstream?.aborted) abortFromUpstream();
    else upstream?.addEventListener("abort", abortFromUpstream, { once: true });
    const timer = globalThis.setTimeout(() => controller.abort(new DOMException("Request timed out", "TimeoutError")), timeoutMs);
    try {
        return await fetch(input, { ...init, signal: controller.signal });
    } finally {
        globalThis.clearTimeout(timer);
        upstream?.removeEventListener("abort", abortFromUpstream);
    }
}

export async function readBoundedResponseText(response: Response, maxBytes = 8_192): Promise<string> {
    if (!response.body) return (await response.text()).slice(0, maxBytes);
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        while (total < maxBytes) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = value.subarray(0, maxBytes - total);
            chunks.push(chunk);
            total += chunk.byteLength;
        }
    } finally {
        if (total >= maxBytes) await reader.cancel().catch(() => undefined);
        reader.releaseLock();
    }
    const body = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return new TextDecoder().decode(body);
}
