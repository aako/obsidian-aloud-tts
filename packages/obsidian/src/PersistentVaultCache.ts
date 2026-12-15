import type { DataAdapter } from "obsidian";
import {
  AudioCache,
  AudioData,
  MediaFormat,
  TTSModelOptions,
  hashAudioInputs,
} from "open-tts";

import {
  audioDigest as digest,
  preparedFileBelongsTo,
} from "./PreparedAudioCache";

export function cacheFolder(value: string): string {
  const folder = value.trim().replace(/\/$/, "");
  if (
    !folder ||
    folder.startsWith("/") ||
    folder.split("/").some((part) => !part || part.startsWith(".")) ||
    /[\\:]/.test(folder)
  )
    throw new Error(
      "Choose an ordinary vault folder without dot-prefixed or parent path components.",
    );
  return folder;
}

export async function ensureFolder(
  adapter: DataAdapter,
  path: string,
): Promise<void> {
  const parts = path.split("/");
  for (let i = 1; i <= parts.length; i++) {
    const parent = parts.slice(0, i).join("/");
    if (await adapter.exists(parent)) continue;
    try {
      await adapter.mkdir(parent);
    } catch (error) {
      // Another render worker may have created the folder since exists().
      if (!(await adapter.exists(parent))) throw error;
    }
  }
}

export async function readSnapshot<T>(
  adapter: DataAdapter,
  base: string,
  valid: (value: unknown) => value is T,
  completeGeneration?: number,
  readFirst = false,
): Promise<{ generation: number; value: T } | undefined> {
  const candidates: { generation: number; value: T }[] = [];
  let exists = false;
  // Immutable audio references now publish only the final slot.
  // Existing first slots remain readable; mutable article snapshots alternate.
  const slots = completeGeneration === 2 ? ["b", "a"] : ["a", "b"];
  for (const slot of slots) {
    const path = `${base}.${slot}.json`;
    if (!readFirst) {
      if (!(await adapter.exists(path))) continue;
      exists = true;
    }
    try {
      const content = await adapter.read(path);
      exists = true;
      const parsed: unknown = JSON.parse(content);
      if (
        parsed &&
        typeof parsed === "object" &&
        "generation" in parsed &&
        typeof parsed.generation === "number" &&
        Number.isSafeInteger(parsed.generation) &&
        parsed.generation >= 0 &&
        "value" in parsed &&
        valid(parsed.value)
      ) {
        const candidate = {
          generation: parsed.generation,
          value: parsed.value,
        };
        if (candidate.generation === completeGeneration) return candidate;
        candidates.push(candidate);
      }
    } catch {
      // A successful read already proves existence. Only consult the
      // adapter on failure to distinguish absent from unavailable metadata.
      if (readFirst && !exists) exists = await adapter.exists(path);
      /* An interrupted or not-yet-downloaded slot can use its peer. */
    }
  }
  if (exists && !candidates.length)
    throw new Error(
      "Cache metadata is unavailable or corrupt. Finish iCloud download and retry; no provider request was sent.",
    );
  return candidates.sort((a, b) => b.generation - a.generation)[0];
}

export async function writeSnapshot(
  adapter: DataAdapter,
  base: string,
  generation: number,
  value: unknown,
): Promise<void> {
  await adapter.write(
    `${base}.${generation % 2 ? "a" : "b"}.json`,
    JSON.stringify({ generation, value }),
  );
}

interface ChunkReference {
  file: string;
  size: number;
  digest: string;
}

interface RecoveryIndex {
  complete: Map<string, ChunkReference[]>;
  unfinished: Set<string>;
}

function referenceFor(key: string) {
  return (value: unknown): value is ChunkReference => {
    if (!value || typeof value !== "object") return false;
    const item = value as Partial<ChunkReference>;
    return (
      typeof item.digest === "string" &&
      /^[a-f0-9]{64}$/.test(item.digest) &&
      item.file === `${key}-${item.digest}.mp3` &&
      typeof item.size === "number" &&
      Number.isSafeInteger(item.size) &&
      item.size > 0
    );
  };
}

/** Permanent read-through storage; expiry never removes article audio. */
export class PersistentVaultCache implements AudioCache {
  // Coordinate automatic playback saves with explicit article-precache saves.
  // One instance per vault avoids duplicate hash-named writes and quota races.
  private saveTail: Promise<void> = Promise.resolve();
  private readonly pendingWrites = new Map<string, Promise<AudioData>>();
  private quota?: { folder: string; scannedAt: number; bytes: number };
  /** Scan once for many sequential misses; refresh for later iCloud changes. */
  private recoveryScan?: {
    folder: string;
    startedAt: number;
    result: Promise<RecoveryIndex>;
  };

  private indexRecovery(
    folder: string,
    files: readonly string[],
  ): RecoveryIndex {
    const complete = new Map<string, ChunkReference[]>();
    const unfinished = new Set<string>();
    for (const path of files) {
      if (!path.startsWith(`${folder}/`)) continue;
      const name = path.slice(folder.length + 1);
      const final = /^([a-f0-9]+)-([a-f0-9]{64})\.mp3$/.exec(name);
      if (final) {
        const previous = complete.get(final[1]) ?? [];
        previous.push({ file: name, digest: final[2], size: 0 });
        complete.set(final[1], previous);
      } else {
        // A crashed write may have left the binary in its .tmp stage.
        // Never assume an unfinished file is playable or issue paid TTS.
        const temporary =
          /^([a-f0-9]+)-[a-f0-9]{64}\.mp3\.[a-f0-9-]+\.tmp$/.exec(name);
        if (temporary) unfinished.add(temporary[1]);
      }
    }
    return { complete, unfinished };
  }

  private async orphanIndex(folder: string): Promise<RecoveryIndex> {
    const now = Date.now();
    if (
      !this.recoveryScan ||
      this.recoveryScan.folder !== folder ||
      now - this.recoveryScan.startedAt >= 60_000
    ) {
      const result = (async (): Promise<RecoveryIndex> => {
        const files = (await this.adapter.exists(folder))
          ? (await this.adapter.list(folder)).files
          : [];
        return this.indexRecovery(folder, files);
      })();
      this.recoveryScan = { folder, startedAt: now, result };
    }
    return this.recoveryScan.result;
  }

  private async recoverOrphan(
    folder: string,
    key: string,
    format: MediaFormat,
  ): Promise<AudioData | null> {
    const candidates = await this.orphanIndex(folder);
    const found = candidates.complete.get(key) ?? [];
    if (found.length > 1)
      throw new Error(
        "Multiple unreferenced audio files exist for this chunk. No automatic paid regeneration; inspect the vault cache.",
      );
    if (!found.length) {
      if (candidates.unfinished.has(key))
        throw new Error(
          "An unfinished vault audio write exists for this chunk. No automatic paid regeneration; inspect or restore the cache.",
        );
      return null;
    }

    const reference = found[0];
    let data: ArrayBuffer;
    try {
      data = await this.adapter.readBinary(`${folder}/${reference.file}`);
      if (!data.byteLength || (await digest(data)) !== reference.digest)
        throw new Error("checksum mismatch");
    } catch {
      throw new Error(
        "Unreferenced vault audio is incomplete or unavailable from iCloud. No automatic paid regeneration.",
      );
    }

    // Another device could have synchronized metadata during our checksum read.
    // In that case verify the authoritative metadata rather than overwrite it.
    const base = `${folder}/${key}`;
    const existing = await readSnapshot(
      this.adapter,
      base,
      referenceFor(key),
      2,
    );
    if (existing) {
      const saved = await this.adapter.readBinary(
        `${folder}/${existing.value.file}`,
      );
      if (
        saved.byteLength !== existing.value.size ||
        (await digest(saved)) !== existing.value.digest
      )
        throw new Error(
          "Synced audio metadata refers to unavailable audio. No automatic paid regeneration.",
        );
      return { data: saved, format, verifiedCacheKey: key };
    }
    const restored = {
      file: reference.file,
      size: data.byteLength,
      digest: reference.digest,
    };
    this.quota = undefined;
    try {
      await writeSnapshot(this.adapter, base, 2, restored);
    } finally {
      this.quota = undefined;
    }
    return { data, format, verifiedCacheKey: key };
  }

  constructor(
    readonly adapter: DataAdapter,
    private folderSetting: () => string,
    private limitMB: () => number,
    private indexedSize?: (path: string) => number | undefined,
  ) {}
  get folder(): string {
    return cacheFolder(this.folderSetting());
  }

  async getAudio(
    text: string,
    settings: TTSModelOptions,
    format: MediaFormat,
    recoverOrphans = true,
  ): Promise<AudioData | null> {
    if (format !== "mp3") return null;
    const key = hashAudioInputs(text, settings, format);
    const folder = this.folder;
    const saved = await readSnapshot(
      this.adapter,
      `${folder}/${key}`,
      referenceFor(key),
      2,
    );
    if (!saved)
      return recoverOrphans ? this.recoverOrphan(folder, key, format) : null;
    return this.readVerifiedAudio(folder, key, saved.value, format);
  }

  /** Read a recorded identity without consulting current text or voice settings. */
  async getAudioByKey(
    key: string,
    verifyDigest = true,
  ): Promise<AudioData | null> {
    if (!/^[a-f0-9]+$/.test(key)) throw new Error("Invalid cache reference.");
    const folder = this.folder;
    const saved = await readSnapshot(
      this.adapter,
      `${folder}/${key}`,
      referenceFor(key),
      2,
      !verifyDigest,
    );
    if (!saved) return null;
    return this.readVerifiedAudio(
      folder,
      key,
      saved.value,
      "mp3",
      verifyDigest,
    );
  }

  /** Verify the exact reference already resolved by the caller. */
  private async readVerifiedAudio(
    folder: string,
    key: string,
    reference: ChunkReference,
    format: MediaFormat,
    verifyDigest = true,
  ): Promise<AudioData> {
    try {
      const data = await this.adapter.readBinary(`${folder}/${reference.file}`);
      const valid =
        data.byteLength === reference.size &&
        (!verifyDigest || (await digest(data)) === reference.digest);
      if (!valid) throw new Error("checksum mismatch");
      return {
        data,
        format,
        ...(verifyDigest
          ? { verifiedCacheKey: key }
          : { recordedCacheKey: key }),
      };
    } catch {
      throw new Error(
        "Cached audio is missing, corrupt, or awaiting iCloud download. Download the cache folder and retry. No automatic paid regeneration.",
      );
    }
  }

  async saveAudio(
    text: string,
    settings: TTSModelOptions,
    audio: AudioData,
  ): Promise<AudioData | void> {
    if (audio.format !== "mp3" || !audio.data.byteLength)
      throw new Error("Invalid cached audio.");
    const folder = this.folder;
    const key = hashAudioInputs(text, settings, audio.format);
    const identity = `${folder}/${key}`;
    const existing = this.pendingWrites.get(identity);
    if (existing) return existing;
    const pending = this.enqueueWrite(() => this.writeAudio(folder, key, audio))
      .catch((error: unknown) => {
        this.quota = undefined;
        throw error;
      })
      .finally(() => this.pendingWrites.delete(identity));
    this.pendingWrites.set(identity, pending);
    return pending;
  }

  private enqueueWrite<T>(write: () => Promise<T>): Promise<T> {
    const task = this.saveTail.then(write);
    this.saveTail = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  clearPrepared(jobs?: ReadonlySet<string>): Promise<void> {
    const folder = this.folder;
    return this.enqueueWrite(async () => {
      this.quota = undefined;
      if (!(await this.adapter.exists(folder))) return;
      const files = (await this.adapter.list(folder)).files;
      for (const path of files) {
        if (
          path.startsWith(`${folder}/`) &&
          preparedFileBelongsTo(path.slice(folder.length + 1), jobs)
        )
          await this.adapter.remove(path);
      }
    });
  }

  private async writeAudio(
    folder: string,
    key: string,
    audio: AudioData,
  ): Promise<AudioData> {
    const existing = await readSnapshot(
      this.adapter,
      `${folder}/${key}`,
      referenceFor(key),
      2,
    );
    if (existing)
      return this.readVerifiedAudio(folder, key, existing.value, audio.format);
    const checksum = await digest(audio.data);
    const file = `${key}-${checksum}.mp3`;
    const reference = { file, size: audio.data.byteLength, digest: checksum };
    // The immutable chunk needs one reference, not two identical snapshots.
    const metadataBytes = new TextEncoder().encode(
      JSON.stringify({ generation: 2, value: reference }),
    ).byteLength;
    await this.reserveStorage(folder, audio.data.byteLength + metadataBytes);
    await ensureFolder(this.adapter, folder);
    const target = `${folder}/${file}`;
    let data: ArrayBuffer;
    if (!(await this.adapter.exists(target))) {
      const temporary = `${target}.${crypto.randomUUID()}.tmp`;
      await this.adapter.writeBinary(temporary, audio.data);
      data = await this.adapter.readBinary(temporary);
      if ((await digest(data)) !== checksum)
        throw new Error("Cache write verification failed.");
      await this.adapter.rename(temporary, target);
    } else {
      data = await this.adapter.readBinary(target);
      if ((await digest(data)) !== checksum)
        throw new Error("Existing unreferenced audio failed verification.");
    }
    await writeSnapshot(this.adapter, `${folder}/${key}`, 2, reference);
    return { data, format: audio.format, verifiedCacheKey: key };
  }

  /**
   * The write queue is serial. Account for each local reservation immediately
   * rather than stat every existing file for every sentence. External iCloud
   * changes are discovered on refresh. Use the host's indexed sizes for
   * routine refreshes, but check actual disk metadata near the limit.
   * This is a soft local quota, not a distributed cross-device reservation.
   */
  private async reserveStorage(folder: string, bytes: number): Promise<void> {
    const limit = this.limitMB() * 1024 * 1024;
    const headroom = Math.min(16 * 1024 * 1024, limit * 0.05);
    const now = Date.now();
    if (
      !this.quota ||
      this.quota.folder !== folder ||
      now - this.quota.scannedAt >= 30_000 ||
      this.quota.bytes + bytes > limit - headroom
    ) {
      const useIndex =
        this.indexedSize !== undefined &&
        this.quota?.folder === folder &&
        this.quota.bytes + bytes <= limit - headroom;
      let total = await this.getStorageSize(folder, useIndex);
      if (useIndex && total + bytes > limit - headroom)
        total = await this.getStorageSize(folder);
      this.quota = { folder, scannedAt: now, bytes: total };
    }
    if (this.quota.bytes + bytes > limit)
      throw new Error(
        "Persistent cache size limit reached. Delete selected cached audio or increase the limit; nothing was evicted.",
      );
    this.quota.bytes += bytes;
  }

  async expire(): Promise<void> {
    /* Persistent cache is removed only by explicit user action. */
  }

  async getStorageSize(
    folder = this.folder,
    useIndexedSizes = false,
  ): Promise<number> {
    const startedAt = Date.now();
    if (!(await this.adapter.exists(folder))) return 0;
    const listed = await this.adapter.list(folder);
    // A quota scan already has the native directory listing. Refresh an
    // active recovery index before it expires, rather than list again on
    // the next miss. Never replace a newer concurrent recovery scan.
    if (
      this.recoveryScan?.folder === folder &&
      startedAt - this.recoveryScan.startedAt >= 30_000
    ) {
      this.recoveryScan = {
        folder,
        startedAt,
        result: Promise.resolve(this.indexRecovery(folder, listed.files)),
      };
    }
    let total = 0;
    // Keep the adapter listing authoritative, including temporary files.
    // Obsidian's existing file index avoids redundant native stat calls for
    // known files. Explicit reports and near-limit checks bypass the index.
    const batchSize = 8;
    for (let offset = 0; offset < listed.files.length; offset += batchSize) {
      const sizes = await Promise.all(
        listed.files.slice(offset, offset + batchSize).map(async (file) => {
          const indexed = useIndexedSizes
            ? this.indexedSize?.(file)
            : undefined;
          if (indexed !== undefined) return indexed;
          return (await this.adapter.stat(file))?.size ?? 0;
        }),
      );
      for (const size of sizes) total += size;
    }
    return total;
  }

  async removeChunks(keys: string[]): Promise<void> {
    const selected = new Set(keys);
    for (const key of selected) {
      if (!/^[a-f0-9]+$/.test(key)) throw new Error("Invalid cache reference.");
    }
    if (!selected.size) return;
    this.quota = undefined;
    const folder = this.folder;
    if (!(await this.adapter.exists(folder))) return;
    const files = (await this.adapter.list(folder)).files;
    for (const path of files) {
      if (!path.startsWith(`${folder}/`)) continue;
      const name = path.slice(folder.length + 1);
      const match = /^([a-f0-9]+)(?:\.[ab]\.json|-[a-f0-9]{64}\.mp3)$/.exec(
        name,
      );
      if (match && selected.has(match[1])) await this.adapter.remove(path);
    }
  }
}
