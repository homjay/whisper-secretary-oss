export interface WavChunkOptions {
    targetSampleRate?: number;
    maxChunkSeconds?: number;
    maxChunkBytes?: number;
}

const WAV_HEADER_BYTES = 44;
const PCM16_BYTES_PER_SAMPLE = 2;
const UPLOAD_SAMPLE_RATE = 16_000;
const MEBIBYTE = 1024 * 1024;

/**
 * Returns conservative PCM/WAV chunk limits for APIs that cap upload bytes.
 * The limits leave room below the provider's published hard limit and avoid
 * inflating a valid compressed upload into an oversized decoded WAV request.
 */
export function getUploadWavChunkOptions(
    providerType?: string,
    modelId?: string,
): WavChunkOptions | undefined {
    if (providerType === "openai") {
        return { targetSampleRate: UPLOAD_SAMPLE_RATE, maxChunkBytes: 24 * MEBIBYTE };
    }
    if (providerType === "siliconflow") {
        return { targetSampleRate: UPLOAD_SAMPLE_RATE, maxChunkBytes: 49 * MEBIBYTE };
    }
    if (providerType === "doubao") {
        // Flash accepts 100 MB, but Volcengine recommends keeping direct data uploads near 20 MB.
        return { targetSampleRate: UPLOAD_SAMPLE_RATE, maxChunkBytes: 19 * MEBIBYTE };
    }
    if (providerType === "aliyun" && /^qwen3-asr-flash(?:-realtime|-\d{4}-\d{2}-\d{2})?$/.test(modelId ?? "")) {
        // Qwen3-ASR Flash accepts at most 10 MB / 5 minutes per request.
        return {
            targetSampleRate: UPLOAD_SAMPLE_RATE,
            maxChunkBytes: 9 * MEBIBYTE,
            maxChunkSeconds: 240,
        };
    }
    return undefined;
}

function mixToMono(audioBuffer: AudioBuffer): Float32Array {
    const mono = new Float32Array(audioBuffer.length);

    for (let channel = 0; channel < audioBuffer.numberOfChannels; channel += 1) {
        const data = audioBuffer.getChannelData(channel);
        for (let i = 0; i < audioBuffer.length; i += 1) {
            mono[i] += data[i] / audioBuffer.numberOfChannels;
        }
    }

    return mono;
}

function resampleMono(
    input: Float32Array,
    sourceSampleRate: number,
    targetSampleRate: number,
): Float32Array {
    if (sourceSampleRate === targetSampleRate || input.length === 0) {
        return input;
    }

    const outputLength = Math.max(1, Math.round(input.length * targetSampleRate / sourceSampleRate));
    const output = new Float32Array(outputLength);
    const ratio = sourceSampleRate / targetSampleRate;

    if (targetSampleRate < sourceSampleRate) {
        // Average the source interval covered by each output sample. Besides
        // reducing size, this provides a basic low-pass effect before decimation.
        for (let outputIndex = 0; outputIndex < outputLength; outputIndex += 1) {
            const start = outputIndex * ratio;
            const end = Math.min((outputIndex + 1) * ratio, input.length);
            let weightedSum = 0;
            let totalWeight = 0;

            for (let sourceIndex = Math.floor(start); sourceIndex < Math.ceil(end); sourceIndex += 1) {
                if (sourceIndex < 0 || sourceIndex >= input.length) continue;
                const weight = Math.min(end, sourceIndex + 1) - Math.max(start, sourceIndex);
                if (weight > 0) {
                    weightedSum += input[sourceIndex] * weight;
                    totalWeight += weight;
                }
            }

            output[outputIndex] = totalWeight > 0 ? weightedSum / totalWeight : 0;
        }
        return output;
    }

    // Linear interpolation is sufficient for the uncommon upsampling case.
    for (let outputIndex = 0; outputIndex < outputLength; outputIndex += 1) {
        const sourcePosition = outputIndex * ratio;
        const left = Math.floor(sourcePosition);
        const right = Math.min(left + 1, input.length - 1);
        const fraction = sourcePosition - left;
        output[outputIndex] = input[left] * (1 - fraction) + input[right] * fraction;
    }

    return output;
}

function encodeMonoPcm16Wav(samples: Float32Array, sampleRate: number): ArrayBuffer {
    const bytesPerSample = 2;
    const blockAlign = bytesPerSample;
    const buffer = new ArrayBuffer(44 + samples.length * bytesPerSample);
    const view = new DataView(buffer);

    const writeString = (offset: number, text: string) => {
        for (let i = 0; i < text.length; i += 1) {
            view.setUint8(offset + i, text.charCodeAt(i));
        }
    };

    writeString(0, "RIFF");
    view.setUint32(4, 36 + samples.length * bytesPerSample, true);
    writeString(8, "WAVE");
    writeString(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bytesPerSample * 8, true);
    writeString(36, "data");
    view.setUint32(40, samples.length * bytesPerSample, true);

    let offset = 44;
    for (const value of samples) {
        const sample = Math.max(-1, Math.min(1, value));
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
        offset += bytesPerSample;
    }

    return buffer;
}

export function encodeWavChunks(
    audioBuffer: AudioBuffer,
    options: WavChunkOptions = {},
): ArrayBuffer[] {
    const targetSampleRate = options.targetSampleRate ?? audioBuffer.sampleRate;
    if (!Number.isFinite(targetSampleRate) || targetSampleRate <= 0) {
        throw new Error("Invalid target sample rate");
    }

    const mono = mixToMono(audioBuffer);
    const resampled = resampleMono(mono, audioBuffer.sampleRate, targetSampleRate);
    const secondsLimit = options.maxChunkSeconds == null
        ? Number.POSITIVE_INFINITY
        : Math.floor(options.maxChunkSeconds * targetSampleRate);
    const bytesLimit = options.maxChunkBytes == null
        ? Number.POSITIVE_INFINITY
        : Math.floor((options.maxChunkBytes - WAV_HEADER_BYTES) / PCM16_BYTES_PER_SAMPLE);
    if (options.maxChunkBytes != null && bytesLimit < 1) {
        throw new Error("maxChunkBytes is too small for a PCM WAV payload");
    }
    const maxChunkSamples = Math.max(1, Math.min(resampled.length || 1, secondsLimit, bytesLimit));

    const chunks: ArrayBuffer[] = [];
    for (let start = 0; start < resampled.length; start += maxChunkSamples) {
        chunks.push(encodeMonoPcm16Wav(resampled.subarray(start, start + maxChunkSamples), targetSampleRate));
    }

    return chunks.length > 0 ? chunks : [encodeMonoPcm16Wav(resampled, targetSampleRate)];
}
