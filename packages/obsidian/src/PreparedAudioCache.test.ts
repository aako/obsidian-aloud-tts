import { webcrypto } from "node:crypto";
import type { DataAdapter } from "obsidian";
import type { PreparedMp3 } from "open-tts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  preparedAudioKey,
  preparedFileBelongsTo,
  readPreparedAudio,
  writePreparedAudio,
  type PreparedCacheMetrics,
} from "./PreparedAudioCache";

const folder = "cache";
const prepared: PreparedMp3 = {
  mp3: new Uint8Array([1, 2, 3]).buffer,
  chunks: [
    { startFrame: 0, endFrame: 12000 },
    { startFrame: 12000, endFrame: 36000 },
  ],
  duration: 1.5,
  sampleRate: 24000,
  channels: 1,
};

function fixture() {
  const files = new Map<string, string | ArrayBuffer>();
  const readBinary = vi.fn(async (path: string) => {
    const data = files.get(path);
    if (data === undefined || typeof data === "string")
      throw new Error("File unavailable");
    return data.slice(0);
  });
  const adapter = {
    exists: async (path: string) => path === folder || files.has(path),
    list: async () => ({ files: Array.from(files.keys()), folders: [] }),
    read: async (path: string) => files.get(path),
    readBinary,
    write: async (path: string, content: string) => files.set(path, content),
    writeBinary: async (path: string, content: ArrayBuffer) =>
      files.set(path, content.slice(0)),
    stat: async (path: string) => {
      const data = files.get(path);
      return {
        size: typeof data === "string" ? data.length : data?.byteLength,
      };
    },
    rename: async (path: string, target: string) => {
      const data = files.get(path);
      if (data === undefined || files.has(target))
        throw new Error("Invalid rename");
      files.set(target, data);
      files.delete(path);
    },
    remove: async (path: string) => files.delete(path),
  } as unknown as DataAdapter;
  const metrics: PreparedCacheMetrics = {
    cache: "miss",
    bytes: 0,
    lookupMs: 0,
    readMs: 0,
    verifyMs: 0,
    saveMs: 0,
    chunkReads: 0,
    chunkLookupMs: 0,
    chunkReadMs: 0,
    chunkVerifyMs: 0,
    decodes: 0,
    encodeCalls: 0,
    decodeMs: 0,
    encodeMs: 0,
    timelineMs: 0,
    assemblyMs: 0,
  };
  return { adapter, files, metrics, readBinary };
}

function keyFor(
  text = "The article.",
  start = 0,
  end = 12,
  voice = "voice",
  chunkType = "sentence",
  options = { model: "model", apiKey: "fixture", responseFormat: "mp3" },
  keys = ["1", "2"],
): Promise<string> {
  return preparedAudioKey(
    "abc",
    text,
    start,
    end,
    voice,
    chunkType,
    options,
    keys,
  );
}

describe("prepared audio derivatives", () => {
  beforeEach(() => vi.stubGlobal("crypto", webcrypto));
  afterEach(() => vi.unstubAllGlobals());

  it("keys exact text, range, chunking, voice, options, and ordered audio, independently of credentials", async () => {
    const key = await keyFor();
    expect(key).toMatch(/^prepared-v1-abc-[a-f0-9]{64}$/);
    expect(
      await keyFor(undefined, undefined, undefined, undefined, undefined, {
        model: "model",
        apiKey: "other",
        responseFormat: "mp3",
      }),
    ).toBe(key);
    const alternatives = await Promise.all([
      keyFor("the article."),
      keyFor(undefined, 1, 13),
      keyFor(undefined, undefined, undefined, "other voice"),
      keyFor(undefined, undefined, undefined, undefined, "paragraph"),
      keyFor(undefined, undefined, undefined, undefined, undefined, {
        model: "model",
        apiKey: "fixture",
        responseFormat: "wav",
      }),
      keyFor(undefined, undefined, undefined, undefined, undefined, undefined, [
        "2",
        "1",
      ]),
    ]);
    expect(new Set([key, ...alternatives]).size).toBe(7);
  });

  it("preserves the prepared key across irrelevant dictionary edits", async () => {
    const options = { model: "simba-3.2", voice: "reader" };
    const rules = { ...options, speechifyPronunciations: "Lacan = lah kahn" };
    const args = [
      "abc",
      "The article.",
      0,
      12,
      "speechify:voice",
      "sentence",
    ] as const;
    const original = await preparedAudioKey(...args, options, ["1", "2"]);
    expect(await preparedAudioKey(...args, rules, ["1", "2"])).toBe(original);
    expect(await preparedAudioKey(...args, rules, ["1", "3"])).not.toBe(
      original,
    );
    expect(await preparedAudioKey(...args, rules, ["1", "2"], true)).not.toBe(
      original,
    );
    expect(await preparedAudioKey(...args, options, ["1", "2"], true)).toBe(
      original,
    );
  });

  it("round trips a committed copy with one binary read and preserves source ownership", async () => {
    const { adapter, metrics, readBinary, files } = fixture();
    const key = await keyFor();
    const reserve = vi.fn(async () => true);
    const current = () => true;
    expect(
      await readPreparedAudio(adapter, folder, key, 2, metrics),
    ).toBeNull();
    files.set("cache/legacy.a.json", "verified reference");
    expect(
      await writePreparedAudio(
        adapter,
        folder,
        key,
        prepared,
        reserve,
        current,
      ),
    ).toBe(true);
    expect(await readPreparedAudio(adapter, folder, key, 2, metrics)).toEqual(
      prepared,
    );
    expect(readBinary).toHaveBeenCalledTimes(1);
    expect(metrics).toMatchObject({
      cache: "hit",
      bytes: 3,
      chunkReads: 0,
      decodes: 0,
      encodeCalls: 0,
    });
    const owns = (path: string) =>
      preparedFileBelongsTo(path.slice(folder.length + 1), new Set(["abc"]));
    const owned = [...files.keys()].filter(owns);
    expect(owned).toHaveLength(2);
    expect(reserve).toHaveBeenCalledWith(
      prepared.mp3.byteLength + String(files.get(`cache/${key}.json`)).length,
    );
    expect(
      await writePreparedAudio(
        adapter,
        folder,
        key,
        prepared,
        reserve,
        current,
      ),
    ).toBe(true);
    expect(reserve).toHaveBeenCalledTimes(1);
    for (const path of owned) await adapter.remove(path);
    expect([...files.keys()]).toEqual(["cache/legacy.a.json"]);
  });

  it.each([
    "unavailable",
    "incorrect digest",
    "missing index",
    "invalid timeline",
  ])("fails closed on a committed %s", async (issue) => {
    const { adapter, metrics, files } = fixture();
    const key = await keyFor();
    await writePreparedAudio(
      adapter,
      folder,
      key,
      prepared,
      async () => true,
      () => true,
    );
    const binary = [...files.keys()].find((path) => path.endsWith(".mp3"))!;
    const index = `cache/${key}.json`;
    if (issue === "unavailable") files.delete(binary);
    if (issue === "incorrect digest")
      files.set(binary, new Uint8Array([3, 2, 1]).buffer);
    if (issue === "missing index") files.delete(index);
    if (issue === "invalid timeline") {
      files.set(
        index,
        String(files.get(index)).replace(
          '"startFrame":12000',
          '"startFrame":11999',
        ),
      );
    }
    await expect(
      readPreparedAudio(adapter, folder, key, 2, metrics),
    ).rejects.toThrow("Clear Prepared Copies");
    expect(metrics.cache).toBe("miss");
  });

  it("respects quota and publishes the index only after a complete write", async () => {
    const { adapter, files, metrics } = fixture();
    const key = await keyFor();
    expect(
      await writePreparedAudio(
        adapter,
        folder,
        key,
        prepared,
        async () => false,
        () => true,
      ),
    ).toBe(false);
    expect(files.size).toBe(0);
    const write = adapter.write.bind(adapter);
    adapter.write = (path, data) => write(path, data.slice(0, -1));
    await expect(
      writePreparedAudio(
        adapter,
        folder,
        key,
        prepared,
        async () => true,
        () => true,
      ),
    ).rejects.toThrow("timeline write was incomplete");
    expect([...files.keys()]).toEqual([expect.stringMatching(/\.mp3$/)]);
    await expect(
      readPreparedAudio(adapter, folder, key, 2, metrics),
    ).rejects.toThrow("incomplete");
  });
});
