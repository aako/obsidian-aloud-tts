import { createHash, webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashAudioInputs } from "open-tts";
import type { DataAdapter } from "obsidian";
import {
  cacheFolder,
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
  it("recovers from an interrupted newer slot", async () => {
    const storage = adapter();
    await writeSnapshot(storage, "article-abc", 1, { ok: true });
    await storage.write("article-abc.b.json", "{broken");
    const saved = await readSnapshot(storage, "article-abc", valid);
    expect(saved?.generation).toBe(1);
    expect(saved?.value.ok).toBe(true);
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
    const cache = new PersistentVaultCache(storage, () => "cache", () => 500);
    return { cache, text, settings, data, read, write, readBinary, file };
  }

  it("verifies an existing chunk without looking up its metadata twice", async () => {
    const { cache, text, settings, data, read, write, readBinary, file } =
      await fixture();
    await cache.saveAudio(text, settings, { data, format: "mp3" });
    expect(read).toHaveBeenCalledTimes(2);
    expect(readBinary).toHaveBeenCalledTimes(1);
    expect(readBinary).toHaveBeenCalledWith(`cache/${file}`);
    expect(write).not.toHaveBeenCalled();
  });

  it("rejects corrupt existing bytes without overwriting the reference", async () => {
    const { cache, text, settings, data, read, write, readBinary } =
      await fixture();
    readBinary.mockResolvedValue(new Uint8Array([3, 2, 1]).buffer);
    await expect(
      cache.saveAudio(text, settings, { data, format: "mp3" }),
    ).rejects.toThrow("missing, corrupt");
    expect(read).toHaveBeenCalledTimes(2);
    expect(write).not.toHaveBeenCalled();
  });
});
