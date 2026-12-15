import { createHash, webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashAudioInputs } from "open-tts";
import type { DataAdapter } from "obsidian";
import {
  cacheFolder,
  ensureFolder,
  PersistentVaultCache,
  readSnapshot,
  writeSnapshot,
} from "./PersistentVaultCache";

function adapter(): DataAdapter {
  const files = new Map<string, string>();
  return {
    exists: async (p: string) => files.has(p),
    read: async (p: string) => {
      const value = files.get(p);
      if (value === undefined) throw new Error("missing");
      return value;
    },
    write: async (p: string, value: string) => {
      files.set(p, value);
    },
  } as unknown as DataAdapter;
}

const valid = (value: unknown): value is { ok: boolean } =>
  !!value &&
  typeof value === "object" &&
  "ok" in value &&
  typeof value.ok === "boolean";

describe("persistent cache snapshots", () => {
  it("permits simultaneous folder creation but propagates genuine failures", async () => {
    const folders = new Set<string>();
    const storage = {
      exists: async (path: string) => folders.has(path),
      mkdir: async (path: string) => {
        if (folders.has(path)) throw new Error("already exists");
        folders.add(path);
      },
    } as unknown as DataAdapter;
    await Promise.all([
      ensureFolder(storage, "cache/journal"),
      ensureFolder(storage, "cache/journal"),
    ]);
    expect([...folders]).toEqual(["cache", "cache/journal"]);
    storage.mkdir = async () => {
      throw new Error("permission denied");
    };
    await expect(ensureFolder(storage, "missing")).rejects.toThrow(
      "permission denied",
    );
  });

  it("counts every file in bounded fresh quota scans", async () => {
    const files = Array.from({ length: 19 }, (_, i) => `cache/${i}`);
    let active = 0;
    let peak = 0;
    const stat = vi.fn(async (path: string) => {
      active++;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active--;
      return { size: Number(path.split("/").pop()) + 1 };
    });
    const storage = {
      exists: async () => true,
      list: async () => ({ files, folders: [] }),
      stat,
    } as unknown as DataAdapter;
    const cache = new PersistentVaultCache(
      storage,
      () => "cache",
      () => 500,
    );
    expect(await cache.getStorageSize()).toBe(190);
    expect(peak).toBe(8);
    expect(stat).toHaveBeenCalledTimes(19);
    files.push("cache/19");
    expect(await cache.getStorageSize()).toBe(210);
    expect(stat).toHaveBeenCalledTimes(39);
    stat.mockRejectedValueOnce(new Error("stat failed"));
    await expect(cache.getStorageSize()).rejects.toThrow("stat failed");
  });

  it("uses host metadata on routine scans and stats unindexed files", async () => {
    const files = ["cache/a.mp3", "cache/b.json", "cache/write.tmp"];
    const stat = vi.fn(async () => ({ size: 7 }));
    const storage = {
      exists: async () => true,
      list: async () => ({ files, folders: [] }),
      stat,
    } as unknown as DataAdapter;
    const indexedSize = (path: string) =>
      path.endsWith(".mp3") ? 100 : path.endsWith(".json") ? 20 : undefined;
    const cache = new PersistentVaultCache(
      storage,
      () => "cache",
      () => 500,
      indexedSize,
    );
    expect(await cache.getStorageSize("cache", true)).toBe(127);
    expect(stat.mock.calls).toEqual([["cache/write.tmp"]]);
    stat.mockClear();
    expect(await cache.getStorageSize()).toBe(21);
    expect(stat).toHaveBeenCalledTimes(3);
  });

  it("reuses a quota listing for subsequent orphan recovery", async () => {
    vi.useFakeTimers();
    try {
      const storage = adapter();
      const exists = storage.exists.bind(storage);
      storage.exists = async (path) => path === "cache" || exists(path);
      const files: string[] = [];
      const list = vi.fn(async () => ({ files: [...files], folders: [] }));
      storage.list = list;
      storage.stat = vi.fn().mockResolvedValue({ size: 7 });
      const cache = new PersistentVaultCache(
        storage,
        () => "cache",
        () => 500,
      );
      const options = { model: "fixture" };
      expect(await cache.getAudio("First.", options, "mp3")).toBeNull();
      expect(list).toHaveBeenCalledOnce();
      const key = hashAudioInputs("Interrupted.", options, "mp3");
      files.push(`cache/${key}-${"a".repeat(64)}.mp3.abc.tmp`);
      vi.setSystemTime(Date.now() + 30_001);
      expect(await cache.getStorageSize()).toBe(7);
      vi.setSystemTime(Date.now() + 30_001);
      await expect(
        cache.getAudio("Interrupted.", options, "mp3"),
      ).rejects.toThrow("unfinished vault audio write");
      expect(await cache.getAudio("New.", options, "mp3")).toBeNull();
      expect(list).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("recovers from an interrupted newer slot", async () => {
    const storage = adapter();
    await writeSnapshot(storage, "article-abc", 1, { ok: true });
    await storage.write("article-abc.b.json", "{broken");
    const saved = await readSnapshot(storage, "article-abc", valid);
    expect(saved?.generation).toBe(1);
    expect(saved?.value.ok).toBe(true);
  });

  it("reads the final immutable snapshot first and falls back if unavailable", async () => {
    const storage = adapter();
    await writeSnapshot(storage, "chunk", 1, { ok: true });
    await writeSnapshot(storage, "chunk", 2, { ok: true });
    const read = vi.spyOn(storage, "read");
    expect(await readSnapshot(storage, "chunk", valid, 2)).toEqual({
      generation: 2,
      value: { ok: true },
    });
    expect(read.mock.calls).toEqual([["chunk.b.json"]]);
    await storage.write("chunk.b.json", "{broken");
    read.mockClear();
    expect(await readSnapshot(storage, "chunk", valid, 2)).toEqual({
      generation: 1,
      value: { ok: true },
    });
    expect(read.mock.calls).toEqual([["chunk.b.json"], ["chunk.a.json"]]);
  });

  it("avoids existence probes on successful recorded metadata reads", async () => {
    const storage = adapter();
    await writeSnapshot(storage, "chunk", 2, { ok: true });
    const exists = vi.spyOn(storage, "exists");
    const read = vi.spyOn(storage, "read");
    expect(await readSnapshot(storage, "chunk", valid, 2, true)).toEqual({
      generation: 2,
      value: { ok: true },
    });
    expect(exists).not.toHaveBeenCalled();
    expect(read.mock.calls).toEqual([["chunk.b.json"]]);
  });

  it("distinguishes absent and unavailable metadata on the read-first path", async () => {
    const storage = adapter();
    expect(
      await readSnapshot(storage, "missing", valid, 2, true),
    ).toBeUndefined();
    await writeSnapshot(storage, "chunk", 2, { ok: true });
    const read = vi.spyOn(storage, "read");
    read.mockRejectedValue(new Error("Not downloaded"));
    await expect(
      readSnapshot(storage, "chunk", valid, 2, true),
    ).rejects.toThrow("unavailable or corrupt");
    read.mockRestore();
    await writeSnapshot(storage, "chunk", 1, { ok: true });
    await storage.write("chunk.b.json", "{broken");
    expect(await readSnapshot(storage, "chunk", valid, 2, true)).toEqual({
      generation: 1,
      value: { ok: true },
    });
  });

  it("fails closed when both snapshots are unreadable", async () => {
    const storage = adapter();
    await storage.write("article-abc.a.json", "{broken");
    await expect(readSnapshot(storage, "article-abc", valid)).rejects.toThrow(
      "unavailable or corrupt",
    );
  });

  it("refuses paths outside ordinary vault folders", () => {
    expect(cacheFolder("_Aloud Audio Cache/")).toBe("_Aloud Audio Cache");
    for (const path of [
      "../outside",
      "foo/../outside",
      ".tts",
      "/absolute",
      "bad\\path",
      "",
    ])
      expect(() => cacheFolder(path)).toThrow();
  });
});

describe("incremental write quota", () => {
  beforeEach(() => vi.stubGlobal("crypto", webcrypto));
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function fixture(indexedSize?: (path: string) => number | undefined) {
    const storage = adapter();
    const binary = new Map<string, ArrayBuffer>();
    const exists = storage.exists.bind(storage);
    storage.exists = async (path) =>
      path === "cache" || binary.has(path) || (await exists(path));
    storage.writeBinary = async (path, bytes) => {
      binary.set(path, bytes.slice(0));
    };
    storage.readBinary = async (path) => {
      const bytes = binary.get(path);
      if (!bytes) throw new Error("Missing fixture audio");
      return bytes.slice(0);
    };
    storage.rename = async (from, to) => {
      binary.set(to, await storage.readBinary(from));
      binary.delete(from);
    };
    const cache = new PersistentVaultCache(
      storage,
      () => "cache",
      () => 100,
      indexedSize,
    );
    const scan = vi.spyOn(cache, "getStorageSize").mockResolvedValue(0);
    const save = (text: string) =>
      cache.saveAudio(
        text,
        { model: "fixture" },
        { data: new Uint8Array([1, 2, 3]).buffer, format: "mp3" },
      );
    return { cache, scan, save, binary, storage };
  }

  it("writes one immutable reference for new audio", async () => {
    const { save, storage } = fixture();
    const write = vi.spyOn(storage, "write");
    const saved = await save("One reference.");
    expect(saved).toEqual({
      data: new Uint8Array([1, 2, 3]).buffer,
      format: "mp3",
      verifiedCacheKey: hashAudioInputs(
        "One reference.",
        { model: "fixture" },
        "mp3",
      ),
    });
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0]).toMatch(/\.b\.json$/);
  });

  it("reuses one quota scan across many chunk writes, then refreshes", async () => {
    vi.useFakeTimers();
    const { scan, save, binary } = fixture();
    for (let i = 0; i < 20; i++) await save(`Sentence ${i}.`);
    expect(scan).toHaveBeenCalledOnce();
    expect(binary.size).toBe(20);
    vi.setSystemTime(Date.now() + 30_001);
    await save("After refresh.");
    expect(scan).toHaveBeenCalledTimes(2);
  });

  it("checks actual storage when an indexed refresh approaches the limit", async () => {
    vi.useFakeTimers();
    const { scan, save, binary } = fixture(() => 0);
    await save("First.");
    expect(scan.mock.calls).toEqual([["cache", false]]);
    vi.setSystemTime(Date.now() + 30_001);
    scan.mockResolvedValueOnce(99 * 1024 * 1024);
    scan.mockResolvedValueOnce(100 * 1024 * 1024);
    await expect(save("Second.")).rejects.toThrow("size limit reached");
    expect(scan.mock.calls).toEqual([
      ["cache", false],
      ["cache", true],
      ["cache"],
    ]);
    expect(binary.size).toBe(1);
  });

  it("refreshes before writing near the limit and rejects an overage", async () => {
    const { scan, save, binary } = fixture();
    scan.mockResolvedValueOnce(99 * 1024 * 1024);
    await save("First.");
    scan.mockResolvedValueOnce(100 * 1024 * 1024);
    await expect(save("Second.")).rejects.toThrow("size limit reached");
    expect(scan).toHaveBeenCalledTimes(2);
    expect(binary.size).toBe(1);
  });
});

describe("existing persistent audio verification", () => {
  beforeEach(() => vi.stubGlobal("crypto", webcrypto));
  afterEach(() => vi.unstubAllGlobals());

  async function fixture() {
    const text = "A cached sentence.";
    const settings = { model: "fixture" };
    const data = new Uint8Array([1, 2, 3]).buffer;
    const key = hashAudioInputs(text, settings, "mp3");
    const bytes = new Uint8Array(data);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const file = `${key}-${digest}.mp3`;
    const reference = { file, size: data.byteLength, digest };
    const storage = adapter();
    await writeSnapshot(storage, `cache/${key}`, 1, reference);
    await writeSnapshot(storage, `cache/${key}`, 2, reference);
    const read = vi.spyOn(storage, "read");
    const write = vi.spyOn(storage, "write");
    const readBinary = vi.fn(async () => data.slice(0));
    storage.readBinary = readBinary;
    const folder = () => "cache";
    const limit = () => 500;
    const cache = new PersistentVaultCache(storage, folder, limit);
    return { cache, text, settings, data, read, write, readBinary, file };
  }

  it("verifies historical keys and rejects unsafe paths", async () => {
    const f = await fixture();
    const key = hashAudioInputs(f.text, f.settings, "mp3");
    const audio = await f.cache.getAudioByKey(key);
    expect(audio?.verifiedCacheKey).toBe(key);
    expect(audio?.data).toEqual(f.data);
    expect(await f.cache.getAudioByKey("abc")).toBeNull();
    await expect(f.cache.getAudioByKey("../unsafe")).rejects.toThrow(
      "Invalid cache reference",
    );
    f.readBinary.mockResolvedValue(new Uint8Array([3, 2, 1]).buffer);
    await expect(f.cache.getAudioByKey(key)).rejects.toThrow("corrupt");
    expect(f.write).not.toHaveBeenCalled();
  });

  it("reads recorded playback without hashing but retains strict explicit verification", async () => {
    const f = await fixture();
    const key = hashAudioInputs(f.text, f.settings, "mp3");
    const audio = await f.cache.getAudioByKey(key, false);
    expect(audio?.data).toEqual(f.data);
    expect(audio?.verifiedCacheKey).toBeUndefined();
    expect(audio?.recordedCacheKey).toBe(key);
    f.readBinary.mockResolvedValue(new Uint8Array([3, 2, 1]).buffer);
    // Same-size changes are deliberately detected by explicit verification,
    // not by the ordinary cache-only playback path.
    expect(await f.cache.getAudioByKey(key, false)).not.toBeNull();
    await expect(f.cache.getAudioByKey(key)).rejects.toThrow("corrupt");
    f.readBinary.mockResolvedValue(new ArrayBuffer(2));
    await expect(f.cache.getAudioByKey(key, false)).rejects.toThrow("corrupt");
    expect(f.write).not.toHaveBeenCalled();
  });

  it("returns the canonical stored audio instead of labeling incoming bytes", async () => {
    const f = await fixture();
    const incoming = {
      data: new Uint8Array([7, 8, 9, 10]).buffer,
      format: "mp3" as const,
    };
    const saved = await f.cache.saveAudio(f.text, f.settings, incoming);
    expect(saved).toEqual({
      data: f.data,
      format: "mp3",
      verifiedCacheKey: hashAudioInputs(f.text, f.settings, "mp3"),
    });
    expect(f.readBinary).toHaveBeenCalledOnce();
    expect(f.write).not.toHaveBeenCalled();
  });

  it("looks up existing metadata once", async () => {
    const f = await fixture();
    const audio = { data: f.data, format: "mp3" as const };
    await f.cache.saveAudio(f.text, f.settings, audio);
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.readBinary).toHaveBeenCalledTimes(1);
    expect(f.readBinary).toHaveBeenCalledWith(`cache/${f.file}`);
    expect(f.write).not.toHaveBeenCalled();
  });

  it("joins concurrent saves of the same identity", async () => {
    const f = await fixture();
    const audio = { data: f.data, format: "mp3" as const };
    await Promise.all([
      f.cache.saveAudio(f.text, f.settings, audio),
      f.cache.saveAudio(f.text, f.settings, audio),
    ]);
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.readBinary).toHaveBeenCalledTimes(1);
    expect(f.write).not.toHaveBeenCalled();
    // A later independent call still verifies the disk, not a memoized hit.
    await f.cache.saveAudio(f.text, f.settings, audio);
    expect(f.readBinary).toHaveBeenCalledTimes(2);
  });

  it("propagates a shared failure and permits later explicit verification", async () => {
    const f = await fixture();
    const audio = { data: f.data, format: "mp3" as const };
    f.readBinary.mockRejectedValueOnce(new Error("Unavailable"));
    const results = await Promise.allSettled([
      f.cache.saveAudio(f.text, f.settings, audio),
      f.cache.saveAudio(f.text, f.settings, audio),
    ]);
    expect(results.map((result) => result.status)).toEqual([
      "rejected",
      "rejected",
    ]);
    expect(f.readBinary).toHaveBeenCalledTimes(1);
    await f.cache.saveAudio(f.text, f.settings, audio);
    expect(f.readBinary).toHaveBeenCalledTimes(2);
    expect(f.write).not.toHaveBeenCalled();
  });

  it("rejects corrupt audio without overwriting", async () => {
    const f = await fixture();
    const audio = { data: f.data, format: "mp3" as const };
    f.readBinary.mockResolvedValue(new Uint8Array([3, 2, 1]).buffer);
    const saved = f.cache.saveAudio(f.text, f.settings, audio);
    await expect(saved).rejects.toThrow("missing, corrupt");
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.write).not.toHaveBeenCalled();
  });
});

describe("bulk persistent cache removal", () => {
  function fixture() {
    const folder = "cache";
    const digest = "a".repeat(64);
    const first = `${folder}/123-${digest}.mp3`;
    const second = `${folder}/456-${digest}.mp3`;
    const files = [
      first,
      second,
      "cache/123.a.json",
      "cache/123.b.json",
      "cache/456.a.json",
      "cache/456.b.json",
      "cache/article-123.a.json",
      `${first}.temporary.tmp`,
      `elsewhere/123-${digest}.mp3`,
    ];
    const list = vi.fn(async () => ({ files, folders: [] }));
    const remove = vi.fn(async (_path: string) => undefined);
    const storage = {
      exists: async () => true,
      list,
      remove,
    } as unknown as DataAdapter;
    const getFolder = () => folder;
    const limit = () => 500;
    const cache = new PersistentVaultCache(storage, getFolder, limit);
    return { cache, first, second, list, remove };
  }

  it("removes only selected chunk files in one listing", async () => {
    const f = fixture();
    await f.cache.removeChunks(["123", "456", "123"]);
    expect(f.list).toHaveBeenCalledTimes(1);
    expect(f.remove.mock.calls.map(([path]) => path)).toEqual([
      f.first,
      f.second,
      "cache/123.a.json",
      "cache/123.b.json",
      "cache/456.a.json",
      "cache/456.b.json",
    ]);
  });

  it("validates all keys before any removal", async () => {
    const f = fixture();
    const result = f.cache.removeChunks(["123", "../outside"]);
    await expect(result).rejects.toThrow("Invalid cache reference.");
    expect(f.list).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
  });

  it("does not list files when no keys are selected", async () => {
    const f = fixture();
    await f.cache.removeChunks([]);
    expect(f.list).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
  });
});
