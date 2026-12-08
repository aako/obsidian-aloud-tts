import type { AudioData, DecodedAudioData } from "open-tts";

export interface PreparedChunk {
  startFrame: number;
  endFrame: number;
}

export interface PreparedWav {
  wav: ArrayBuffer;
  sampleRate: number;
  channels: number;
  duration: number;
  chunks: PreparedChunk[];
}

const MAX_SECONDS = 300;
const MAX_PCM_BYTES = 32 * 1024 * 1024;
const MAX_MP3_BYTES = 1024 * 1024;
const MAX_CHUNKS = 256;

/** Bounded proof of concept: PCM avoids MP3 joins and encoder delay. */
export async function assemblePreparedWav(
  count: number,
  read: (index: number) => Promise<AudioData | null>,
  decode: (data: ArrayBuffer) => Promise<DecodedAudioData>,
  progress: (done: number, total: number) => void = () => undefined,
): Promise<PreparedWav> {
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_CHUNKS)
    throw new Error("Unsupported chunk count for the prepared audio test.");

  let sampleRate = 0;
  let channels = 0;
  let frames = 0;
  let bytes = 0;
  const parts: ArrayBuffer[] = [];
  const chunks: PreparedChunk[] = [];
  progress(0, count);

  for (let index = 0; index < count; index++) {
    const audio = await read(index);
    if (!audio || audio.format !== "mp3" || !audio.data.byteLength)
      throw new Error("A verified cached MP3 chunk is unavailable.");
    if (audio.data.byteLength > MAX_MP3_BYTES)
      throw new Error("A cached chunk exceeds the prototype input limit.");

    const decoded = await decode(audio.data);
    if (
      !Number.isSafeInteger(decoded.sampleRate) ||
      decoded.sampleRate < 8000 ||
      decoded.sampleRate > 48000 ||
      ![1, 2].includes(decoded.numberOfChannels) ||
      !Number.isSafeInteger(decoded.length) ||
      decoded.length < 1
    )
      throw new Error("Unsupported decoded audio properties.");
    if (index === 0) {
      sampleRate = decoded.sampleRate;
      channels = decoded.numberOfChannels;
    }
    if (
      decoded.sampleRate !== sampleRate ||
      decoded.numberOfChannels !== channels
    )
      throw new Error("Cached chunks have incompatible audio properties.");

    const size = decoded.length * channels * 2;
    if (
      bytes + size > MAX_PCM_BYTES ||
      (frames + decoded.length) / sampleRate > MAX_SECONDS
    )
      throw new Error("Prepared audio test exceeds five minutes or 32 MiB.");

    const samples = Array.from({ length: channels }, (_, channel) =>
      decoded.getChannelData(channel),
    );
    if (samples.some((channel) => channel.length !== decoded.length))
      throw new Error("Invalid decoded channel length.");

    const part = new ArrayBuffer(size);
    const view = new DataView(part);
    for (let frame = 0; frame < decoded.length; frame++) {
      for (let channel = 0; channel < channels; channel++) {
        const value = samples[channel][frame];
        if (!Number.isFinite(value))
          throw new Error("Invalid decoded sample.");
        const clamped = Math.max(-1, Math.min(1, value));
        const pcm = Math.round(clamped * (clamped < 0 ? 32768 : 32767));
        view.setInt16((frame * channels + channel) * 2, pcm, true);
      }
    }
    chunks.push({ startFrame: frames, endFrame: frames + decoded.length });
    frames += decoded.length;
    bytes += size;
    parts.push(part);
    progress(index + 1, count);
  }

  const wav = new ArrayBuffer(44 + bytes);
  const header = new DataView(wav);
  const label = (offset: number, value: string): void => {
    for (let i = 0; i < value.length; i++)
      header.setUint8(offset + i, value.charCodeAt(i));
  };
  label(0, "RIFF");
  header.setUint32(4, 36 + bytes, true);
  label(8, "WAVE");
  label(12, "fmt ");
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, channels, true);
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * channels * 2, true);
  header.setUint16(32, channels * 2, true);
  header.setUint16(34, 16, true);
  label(36, "data");
  header.setUint32(40, bytes, true);
  const output = new Uint8Array(wav);
  let offset = 44;
  for (const part of parts) {
    output.set(new Uint8Array(part), offset);
    offset += part.byteLength;
  }
  return { wav, sampleRate, channels, duration: frames / sampleRate, chunks };
}

/** A half-open sample interval: an exact boundary belongs to the next chunk. */
export function preparedChunkAtTime(
  prepared: Pick<PreparedWav, "sampleRate" | "chunks" | "duration">,
  seconds: number,
): number | undefined {
  if (!Number.isFinite(seconds) || seconds < 0 || seconds >= prepared.duration)
    return undefined;
  const frame = Math.floor(seconds * prepared.sampleRate);
  const index = prepared.chunks.findIndex(
    (chunk) => frame >= chunk.startFrame && frame < chunk.endFrame,
  );
  return index < 0 ? undefined : index;
}
