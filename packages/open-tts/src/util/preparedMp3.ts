import * as lamejs from "@breezystack/lamejs";
import type { AudioData } from "../models/tts-model";
import type { DecodedAudioData } from "../player/AudioSink";

export interface PreparedMp3 {
  mp3: ArrayBuffer;
  sampleRate: number;
  channels: number;
  duration: number;
  chunks: { startFrame: number; endFrame: number }[];
}

export interface PreparedMp3AssemblyMetrics {
  decodes: number;
  encodeCalls: number;
  decodeMs: number;
  encodeMs: number;
  timelineMs: number;
  assemblyMs: number;
}

const MAX_SECONDS = 3600;
const MAX_CHUNKS = 4096;
const MAX_INPUT_BYTES = 1024 * 1024;
const MAX_OUTPUT_BYTES = 48 * 1024 * 1024;
const BLOCK = 1152;
const BITRATE = 96;

/**
 * Disposable finite-source experiment. One encoder, one decoded chunk at
 * a time; retain compressed output only. Timeline is pre-encoder PCM time.
 * MP3 priming/padding makes its native timeline approximate until measured.
 */
export async function assemblePreparedMp3(
  count: number,
  read: (index: number) => Promise<AudioData | null>,
  decode: (data: ArrayBuffer) => Promise<DecodedAudioData>,
  progress: (done: number, total: number) => void = () => undefined,
  metrics?: PreparedMp3AssemblyMetrics,
): Promise<PreparedMp3> {
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_CHUNKS)
    throw new Error("Unsupported chunk count for the compressed test.");

  let sampleRate = 0;
  let channels = 0;
  let frames = 0;
  let bytes = 0;
  let encoder: lamejs.Mp3Encoder | undefined;
  const parts: Uint8Array[] = [];
  const chunks: PreparedMp3["chunks"] = [];
  const left = new Int16Array(BLOCK);
  const right = new Int16Array(BLOCK);
  const append = (part: Uint8Array): void => {
    if (!part.length) return;
    bytes += part.length;
    if (bytes > MAX_OUTPUT_BYTES)
      throw new Error("Compressed test exceeds 48 MiB.");
    parts.push(new Uint8Array(part));
  };
  const pcm = (sample: number): number => {
    if (!Number.isFinite(sample)) throw new Error("Invalid decoded sample.");
    const value = Math.max(-1, Math.min(1, sample));
    return Math.round(value * (value < 0 ? 32768 : 32767));
  };
  progress(0, count);
  for (let index = 0; index < count; index++) {
    const cached = await read(index);
    if (!cached || cached.format !== "mp3" || !cached.data.byteLength)
      throw new Error("A verified cached MP3 chunk is unavailable.");
    if (cached.data.byteLength > MAX_INPUT_BYTES)
      throw new Error("A cached chunk exceeds the prototype input limit.");
    const decodeAt = performance.now();
    const decoded = await decode(cached.data);
    if (metrics) {
      metrics.decodes++;
      metrics.decodeMs += performance.now() - decodeAt;
    }
    if (
      ![24000, 32000, 44100, 48000].includes(decoded.sampleRate) ||
      ![1, 2].includes(decoded.numberOfChannels) ||
      !Number.isSafeInteger(decoded.length) ||
      decoded.length < 1 ||
      decoded.length / decoded.sampleRate > 120
    )
      throw new Error("Unsupported decoded audio properties.");
    if (!encoder) {
      sampleRate = decoded.sampleRate;
      channels = decoded.numberOfChannels;
      encoder = new lamejs.Mp3Encoder(channels, sampleRate, BITRATE);
    }
    if (
      decoded.sampleRate !== sampleRate ||
      decoded.numberOfChannels !== channels
    )
      throw new Error("Cached chunks have incompatible audio properties.");
    if ((frames + decoded.length) / sampleRate > MAX_SECONDS)
      throw new Error("Compressed test exceeds 60 media minutes.");
    const assemblyAt = performance.now();
    let chunkEncodeMs = 0;
    const first = decoded.getChannelData(0);
    const second = channels === 2 ? decoded.getChannelData(1) : undefined;
    if (
      first.length !== decoded.length ||
      (second && second.length !== decoded.length)
    )
      throw new Error("Invalid decoded channel length.");
    for (let offset = 0; offset < decoded.length; offset += BLOCK) {
      const size = Math.min(BLOCK, decoded.length - offset);
      for (let i = 0; i < size; i++) {
        left[i] = pcm(first[offset + i]);
        if (second) right[i] = pcm(second[offset + i]);
      }
      const leftBlock = left.subarray(0, size);
      const rightBlock = right.subarray(0, size);
      const encodeAt = metrics ? performance.now() : 0;
      const encoded = second
        ? encoder.encodeBuffer(leftBlock, rightBlock)
        : encoder.encodeBuffer(leftBlock);
      if (metrics) {
        chunkEncodeMs += performance.now() - encodeAt;
        metrics.encodeCalls++;
      }
      append(encoded);
    }
    const timelineAt = performance.now();
    chunks.push({ startFrame: frames, endFrame: frames + decoded.length });
    frames += decoded.length;
    if (metrics) {
      metrics.timelineMs += performance.now() - timelineAt;
      metrics.encodeMs += chunkEncodeMs;
      metrics.assemblyMs += Math.max(
        0,
        timelineAt - assemblyAt - chunkEncodeMs,
      );
    }
    progress(index + 1, count);
  }
  if (!encoder) throw new Error("No audio to encode.");
  const flushAt = performance.now();
  const tail = encoder.flush();
  if (metrics) {
    metrics.encodeCalls++;
    metrics.encodeMs += performance.now() - flushAt;
  }
  const assemblyAt = performance.now();
  append(tail);
  if (!bytes) throw new Error("MP3 encoder produced no audio.");
  const output = new Uint8Array(bytes);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  if (metrics) metrics.assemblyMs += performance.now() - assemblyAt;
  return {
    mp3: output.buffer,
    sampleRate,
    channels,
    duration: frames / sampleRate,
    chunks,
  };
}
