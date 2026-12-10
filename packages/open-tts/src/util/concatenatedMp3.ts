import type { AudioData } from "../models/tts-model";
import type { PreparedMp3 } from "./preparedMp3";

const MPEG1_RATES = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
];
const MPEG2_RATES = [
  0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160,
];
const SAMPLE_RATES = [44100, 48000, 32000];
const MAX_DURATION_SECONDS = 3600;
// Covers an hour of the 128 kbps Speechify format in the audition corpus.
const MAX_OUTPUT_BYTES = 56 * 1024 * 1024;

interface Format {
  version: number;
  sampleRate: number;
  channels: number;
  bitrate: number;
  samples: number;
}

interface Parsed {
  format: Format;
  frames: Uint8Array;
  samples: number;
  hasTimingTag: boolean;
}

export class IncompatibleMp3Error extends Error {
  constructor(message = "Unsupported or incompatible MP3 frame-copy input.") {
    super(message);
    this.name = "IncompatibleMp3Error";
  }
}

function malformed(): never {
  throw new Error("Cached MP3 is malformed or truncated. Export stopped.");
}

function unsupported(): never {
  throw new IncompatibleMp3Error();
}

function marker(data: Uint8Array, at: number, value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    if (data[at + index] !== value.charCodeAt(index)) return false;
  }
  return true;
}

function same(a: Format, b: Format): boolean {
  return (
    a.version === b.version &&
    a.sampleRate === b.sampleRate &&
    a.channels === b.channels &&
    a.bitrate === b.bitrate
  );
}

/**
 * Conservative CBR Layer III frame-copy experiment.
 * No resynchronization, audio-frame trimming, decoding or encoding.
 * Independently encoded chunks retain their internal delay/padding.
 * Reject unsupported inputs instead of guessing their frame boundaries.
 */
export function parseConcatMp3(buffer: ArrayBuffer): Parsed {
  const data = new Uint8Array(buffer);
  let offset = 0;
  let end = data.length;
  if (!end) malformed();
  if (end > 1024 * 1024) unsupported();
  if (marker(data, 0, "ID3")) {
    if (end < 10) malformed();
    if (![3, 4].includes(data[3])) unsupported();
    let size = 0;
    for (let i = 6; i < 10; i++) {
      if (data[i] & 128) malformed();
      size = size * 128 + data[i];
    }
    offset = 10 + size + (data[3] === 4 && data[5] & 16 ? 10 : 0);
  }
  if (end >= 128 && marker(data, end - 128, "TAG")) end -= 128;
  if (offset >= end) malformed();

  let format: Format | undefined;
  let samples = 0;
  let payload = 0;
  let first = true;
  let audioStart = offset;
  let hasTimingTag = false;
  while (offset < end) {
    if (end - offset < 4) malformed();
    const a = data[offset];
    const b = data[offset + 1];
    const c = data[offset + 2];
    const d = data[offset + 3];
    const version = (b >> 3) & 3;
    const layer = (b >> 1) & 3;
    if (
      a !== 255 ||
      (b & 224) !== 224 ||
      version === 1 ||
      layer === 0 ||
      (d & 3) === 2
    )
      malformed();
    // Frame copy supports MPEG-1/2, Layer III, without CRC.
    if (![2, 3].includes(version) || layer !== 1 || !(b & 1)) unsupported();
    const rateIndex = (c >> 2) & 3;
    const bitrateIndex = c >> 4;
    const sampleRate = SAMPLE_RATES[rateIndex] / (version === 3 ? 1 : 2);
    const bitrate = (version === 3 ? MPEG1_RATES : MPEG2_RATES)[bitrateIndex];
    if (!sampleRate || bitrateIndex === 15) malformed();
    if (!bitrate) unsupported();
    const channels = d >> 6 === 3 ? 1 : 2;
    const next: Format = {
      version,
      sampleRate,
      channels,
      bitrate,
      samples: version === 3 ? 1152 : 576,
    };
    const size =
      Math.floor(((version === 3 ? 144000 : 72000) * bitrate) / sampleRate) +
      ((c >> 1) & 1);
    const side =
      version === 3 ? (channels === 1 ? 17 : 32) : channels === 1 ? 9 : 17;
    if (size < 4 + side || offset + size > end) malformed();
    const reservoir =
      version === 3
        ? (data[offset + 4] << 1) | (data[offset + 5] >> 7)
        : data[offset + 4];
    const mainData = offset + 4 + side;
    const frameEnd = offset + size;
    // A tag candidate must fit in this frame. Nonzero side information may
    // describe real audio whose main data happens to begin with these bytes.
    const info =
      mainData + 8 <= frameEnd &&
      (marker(data, mainData, "Xing") || marker(data, mainData, "Info")) &&
      data.subarray(offset + 4, mainData).every((byte) => byte === 0);
    // VBRI is deliberately unsupported. Do not silently copy stale indexes.
    if (offset + 40 <= frameEnd && marker(data, offset + 36, "VBRI"))
      unsupported();
    if (info) {
      if (!first || reservoir !== 0) malformed();
      // Metadata frames can use a different bitrate than the actual audio.
      audioStart = frameEnd;
      hasTimingTag = true;
    } else {
      if (format && !same(format, next)) unsupported();
      if (reservoir > payload) malformed();
      format ??= next;
      samples += next.samples;
      payload += size - 4 - side;
    }
    first = false;
    offset = frameEnd;
  }
  if (!format) unsupported();
  return {
    format,
    frames: data.subarray(audioStart, end),
    samples,
    hasTimingTag,
  };
}

/**
 * Build a finite MP3 and frame-clock index using compressed audio only.
 * This is a QA candidate, NOT a gapless or native-device acceptance claim.
 * Callers must verify source identities before reading and saving.
 */
export async function assembleConcatenatedMp3(
  count: number,
  read: (index: number) => Promise<AudioData | null>,
  progress: (done: number, total: number) => void = () => undefined,
): Promise<PreparedMp3> {
  if (!Number.isSafeInteger(count) || count < 1 || count > 4096) unsupported();
  let format: Format | undefined;
  let samples = 0;
  let bytes = 0;
  const parts: Uint8Array[] = [];
  const chunks: PreparedMp3["chunks"] = [];
  progress(0, count);
  for (let index = 0; index < count; index++) {
    const audio = await read(index);
    if (!audio)
      throw new Error("A verified cached audio chunk is unavailable.");
    if (audio.format !== "mp3") unsupported();
    const parsed = parseConcatMp3(audio.data);
    if (format && !same(format, parsed.format)) unsupported();
    format ??= parsed.format;
    chunks.push({ startFrame: samples, endFrame: samples + parsed.samples });
    samples += parsed.samples;
    bytes += parsed.frames.length;
    if (samples / format.sampleRate > MAX_DURATION_SECONDS)
      throw new Error("MP3 export exceeds 60 media minutes.");
    if (bytes > MAX_OUTPUT_BYTES)
      throw new IncompatibleMp3Error("Frame-copy MP3 export exceeds 56 MiB.");
    parts.push(parsed.frames);
    progress(index + 1, count);
  }
  if (!format) unsupported();
  const output = new Uint8Array(bytes);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return {
    mp3: output.buffer,
    sampleRate: format.sampleRate,
    channels: format.channels,
    duration: samples / format.sampleRate,
    chunks,
  };
}
