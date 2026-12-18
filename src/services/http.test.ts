import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchWithTimeout, readBoundedResponseText } from "./http";

describe("HTTP safety helpers", () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it("aborts a request at the configured deadline", async () => {
        vi.useFakeTimers();
        vi.stubGlobal("fetch", vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        })));

        const request = fetchWithTimeout("https://example.invalid", {}, 500);
        const assertion = expect(request).rejects.toMatchObject({ name: "TimeoutError" });
        await vi.advanceTimersByTimeAsync(500);
        await assertion;
    });

    it("caps diagnostic response bodies", async () => {
        const response = new Response("0123456789abcdef");
        await expect(readBoundedResponseText(response, 8)).resolves.toBe("01234567");
    });
});
