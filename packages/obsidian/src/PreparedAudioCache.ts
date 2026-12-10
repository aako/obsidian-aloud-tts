import type { DataAdapter } from "obsidian";
import type {
  PreparedMp3,
  PreparedMp3AssemblyMetrics,
  TTSModelOptions,
} from "open-tts";

export interface PreparedChunkReadMetrics {
  chunkReads: number;
  chunkLookupMs: number;
  chunkReadMs: number;
  chunkVerifyMs: number;
}

export interface PreparedCacheMetrics
  extends PreparedChunkReadMetrics,
    PreparedMp3AssemblyMetrics {
  cache: "miss" | "hit" | "unsaved";
  lookupMs: number;
  readMs: number;
  verifyMs: number;
  saveMs: number;
  bytes: number;
}

export type CachedPreparedMp3 = PreparedMp3 & {
  preparation: PreparedCacheMetrics;
};

const SCHEMA = 1;
const PREFIX = `prepared-v${SCHEMA}-`;
const SHA256 = /^[a-f0-9]{64}$/;
const PREPARED_FILE =
  /^prepared-v1-([a-f0-9]+)-[a-f0-9]{64}(?:-[a-f0-9]{64}\.mp3|\.json)(?:\.[a-f0-9-]+\.tmp)?$/;

export async function audioDigest(data: ArrayBuffer): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function preparedAudioKey(
  jobId: string,
  text: string,
  start: number,
  end: number,
  voice: string,
  chunkType: string,
  options: TTSModelOptions,
  keys: string[],
  legacyDictionary = false,
): Promise<string> {
  if (!/^[a-f0-9]+$/.test(jobId)) throw new Error("Invalid prepared cache ID.");
  const rendering = { ...options };
  delete rendering.apiKey;
  // Ordered verified keys already include the effective per-chunk speech.
  // An unrelated dictionary rule must not change the prepared identity.
  if (!legacyDictionary) delete rendering.speechifyPronunciations;
  const identity = JSON.stringify([
    SCHEMA,
    text,
    start,
    end,
    voice,
    chunkType,
    rendering,
    keys,
  ]);
  return `${PREFIX}${jobId}-${await audioDigest(new TextEncoder().encode(identity).buffer)}`;
}

export function preparedFileBelongsTo(
  name: string,
  jobs?: ReadonlySet<string>,
): boolean {
  const match = PREPARED_FILE.exec(name);
  return !!match && (!jobs || jobs.has(match[1]));
}

interface PreparedIndex extends Omit<PreparedMp3, "mp3"> {
  schema: number;
  key: string;
  format: "mp3";
  bitrateKbps: number;
  bytes: number;
  digest: string;
}

function validIndex(
  value: unknown,
  key: string,
  count: number,
): value is PreparedIndex {
  if (!value || typeof value !== "object") return false;
  const item = value as PreparedIndex;
  if (
    item.schema !== SCHEMA ||
    item.key !== key ||
    item.format !== "mp3" ||
    item.bitrateKbps !== 96 ||
    ![24000, 32000, 44100, 48000].includes(item.sampleRate) ||
    ![1, 2].includes(item.channels) ||
    !Number.isSafeInteger(item.bytes) ||
    item.bytes <= 0 ||
    item.bytes > 48 * 1048576 ||
    !SHA256.test(item.digest) ||
    !Array.isArray(item.chunks) ||
    item.chunks.length !== count ||
    count < 1 ||
    count > 4096
  )
    return false;
  let frames = 0;
  for (const chunk of item.chunks) {
    if (
      !chunk ||
      chunk.startFrame !== frames ||
      !Number.isSafeInteger(chunk.endFrame) ||
      chunk.endFrame <= frames ||
      (chunk.endFrame - frames) / item.sampleRate > 120
    )
      return false;
    frames = chunk.endFrame;
  }
  return item.duration === frames / item.sampleRate && item.duration <= 3600;
}

function unavailable(): Error {
  return new Error(
    "Prepared audio is incomplete or corrupt. Finish the iCloud download or use Clear Prepared Copies in the article cache before retrying.",
  );
}

/** No chunk reads on a hit. An unavailable committed copy never becomes a miss. */
export async function readPreparedAudio(
  adapter: DataAdapter,
  folder: string,
  key: string,
  count: number,
  metrics: PreparedCacheMetrics,
): Promise<PreparedMp3 | null> {
  const base = `${folder}/${key}`;
  let at = performance.now();
  const indexFile = `${base}.json`;
  const hasIndex = await adapter.exists(indexFile);
  if (!hasIndex) {
    const listing = (await adapter.exists(folder))
      ? await adapter.list(folder)
      : null;
    metrics.lookupMs += performance.now() - at;
    // iCloud can deliver the audio before its index. Leave the existing copy
    // untouched until sync completes or the user explicitly clears it.
    if (
      listing?.files.some(
        (path) => path.startsWith(`${base}-`) && path.endsWith(".mp3"),
      )
    )
      throw unavailable();
    return null;
  }
  try {
    const index: unknown = JSON.parse(await adapter.read(indexFile));
    if (!validIndex(index, key, count)) throw unavailable();
    metrics.lookupMs += performance.now() - at;
    at = performance.now();
    const mp3 = await adapter.readBinary(`${base}-${index.digest}.mp3`);
    metrics.readMs += performance.now() - at;
    at = performance.now();
    if (
      mp3.byteLength !== index.bytes ||
      (await audioDigest(mp3)) !== index.digest
    )
      throw unavailable();
    metrics.verifyMs += performance.now() - at;
    metrics.cache = "hit";
    metrics.bytes = mp3.byteLength;
    const { chunks, duration, channels, sampleRate } = index;
    return { mp3, chunks, duration, channels, sampleRate };
  } catch {
    throw unavailable();
  }
}

/** The index is published last. Existing named assets are never replaced. */
export async function writePreparedAudio(
  adapter: DataAdapter,
  folder: string,
  key: string,
  prepared: PreparedMp3,
  reserve: (bytes: number) => Promise<boolean>,
  isCurrent: () => boolean,
): Promise<boolean> {
  const base = `${folder}/${key}`;
  const indexFile = `${base}.json`;
  if (!isCurrent()) return false;
  if (await adapter.exists(indexFile)) return true;
  const { mp3, chunks, duration, channels, sampleRate } = prepared;
  const digest = await audioDigest(mp3);
  const audioFile = `${base}-${digest}.mp3`;
  const index: PreparedIndex = {
    schema: SCHEMA,
    key,
    format: "mp3",
    bitrateKbps: 96,
    bytes: mp3.byteLength,
    digest,
    chunks,
    duration,
    channels,
    sampleRate,
  };
  const json = JSON.stringify(index);
  const indexBytes = new TextEncoder().encode(json).byteLength;
  if (!(await reserve(mp3.byteLength + indexBytes))) return false;
  const nonce = crypto.randomUUID();
  const stagedAudio = `${audioFile}.${nonce}.tmp`;
  const stagedIndex = `${indexFile}.${nonce}.tmp`;
  try {
    if (!(await adapter.exists(audioFile))) {
      await adapter.writeBinary(stagedAudio, mp3);
      if ((await adapter.stat(stagedAudio))?.size !== mp3.byteLength)
        throw new Error("Prepared audio write was incomplete.");
      if (!isCurrent()) return false;
      if (!(await adapter.exists(audioFile)))
        await adapter.rename(stagedAudio, audioFile);
    }
    await adapter.write(stagedIndex, json);
    if ((await adapter.stat(stagedIndex))?.size !== indexBytes)
      throw new Error("Prepared timeline write was incomplete.");
    if (!isCurrent()) return false;
    if (!(await adapter.exists(indexFile)))
      await adapter.rename(stagedIndex, indexFile);
    return true;
  } finally {
    for (const path of [stagedAudio, stagedIndex])
      if (await adapter.exists(path))
        await adapter.remove(path).catch(() => undefined);
  }
}
