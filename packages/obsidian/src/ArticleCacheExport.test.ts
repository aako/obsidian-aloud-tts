import { afterEach, describe, expect, it, vi } from "vitest";
import type { DataAdapter } from "obsidian";
import {
  IncompatibleMp3Error,
  type AudioData,
  type AudioSystem,
  type TTSModelOptions,
} from "open-tts";
import { ArticleCache } from "./ArticleCache";
import { PersistentVaultCache } from "./PersistentVaultCache";

const text =
  "An introductory sentence about sharing audiobooks. Another sentence to test that cached audio is reused.";
const managers: ArticleCache[] = [];
afterEach(async () => {
  await Promise.all(managers.splice(0).map((m) => m.stop()));
});

function fixture() {
  const files = new Map<string, string>();
  const binary = new Map<string, ArrayBuffer>();
  const folders = new Set<string>();
  const adapter = {
    exists: vi.fn(
      async (name: string) =>
        files.has(name) || binary.has(name) || folders.has(name),
    ),
    mkdir: vi.fn(async (name: string) => {
      folders.add(name);
    }),
    write: vi.fn(async (name: string, value: string) => {
      files.set(name, value);
    }),
    writeBinary: vi.fn(async (name: string, value: ArrayBuffer) => {
      binary.set(name, value);
    }),
    stat: vi.fn(async (name: string) => ({
      size: binary.get(name)?.byteLength ?? 0,
    })),
    rename: vi.fn(async (before: string, after: string) => {
      const value = binary.get(before);
      if (value) {
        binary.set(after, value);
        binary.delete(before);
      }
    }),
  } as unknown as DataAdapter;
  const call = vi.fn();
  const options: TTSModelOptions = { model: "test", voice: "reader" };
  const system = {
    settings: {
      modelProvider: "openai",
      chunkType: "sentence",
      azureMonthlyBudget: 450000,
    },
    config: { backgroundLoaderIntervalMillis: 1000 },
    ttsModel: { convertToOptions: () => options, call },
    audioStore: { activeText: null },
    storage: { getAudio: vi.fn(), saveAudio: vi.fn() },
  } as unknown as AudioSystem;
  const vault = new PersistentVaultCache(
    adapter,
    () => "_Aloud Audio Cache",
    () => 1024,
  );
  const manager = new ArticleCache(system, vault, async () => text);
  managers.push(manager);
  return { manager, vault, adapter, call, binary };
}

describe("native multipart MP3 ZIP export from verified cache", () => {
  it("writes a single ZIP of verified MP3 files without invoking a synthesis provider", async () => {
    const { manager, vault, call, binary } = fixture();
    const job = await manager.prepare({
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    });
    job.chunks.forEach((chunk) => {
      chunk.state = "cached";
    });
    job.state = "complete";
    const fragment: AudioData = {
      data: new Uint8Array([255, 251, 144, 1]).buffer,
      format: "mp3",
    };
    vi.spyOn(vault, "getAudioByKey").mockResolvedValue(fragment);
    const destination = await manager.exportNativeAudio(job, "aloud");
    expect(destination).toMatch(/^aloud\/Article-[a-f0-9]+-cached-audio\.zip$/);
    expect(binary.get(destination)?.byteLength).toBeGreaterThan(0);
    expect(call).not.toHaveBeenCalled();
  });

  it("refuses missing chunks without writing a partial MP3", async () => {
    const { manager, vault, adapter, binary } = fixture();
    const job = await manager.prepare({
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    });
    job.chunks.forEach((chunk) => {
      chunk.state = "cached";
    });
    job.state = "complete";
    vi.spyOn(vault, "getAudioByKey").mockResolvedValue(null);
    await expect(manager.exportNativeAudio(job, "aloud")).rejects.toThrow(
      "not fully available",
    );
    expect(adapter.writeBinary).not.toHaveBeenCalled();
    expect(binary.size).toBe(0);
  });
});

describe("standalone MP3 export", () => {
  const article = {
    text,
    filename: "Article.md",
    sourcePath: "Article.md",
    start: 0,
    end: text.length,
  };

  it("exports a historical recording despite changed rendering settings", async () => {
    const { manager, vault, call, binary } = fixture();
    const job = await manager.prepare(article);
    manager.system.settings.chunkType = "paragraph";
    const frame = new Uint8Array(288);
    frame.set([255, 243, 164, 192]);
    const read = vi
      .spyOn(vault, "getAudioByKey")
      .mockResolvedValue({ data: frame.buffer, format: "mp3" });
    await expect(manager.playbackOptions(job)).rejects.toThrow(
      "settings changed",
    );
    expect(await manager.verifyRecording(job)).toEqual({
      available: job.chunks.length,
      total: job.chunks.length,
      alignment: "aligned",
    });
    const path = await manager.exportStandaloneMp3(
      job,
      "aloud",
      false,
      vi.fn(),
    );
    expect(binary.get(path)?.byteLength).toBe(288 * job.chunks.length);
    expect(read.mock.calls.map(([key]) => key)).toEqual([
      ...job.chunks.map((chunk) => chunk.key),
      ...job.chunks.map((chunk) => chunk.key),
    ]);
    expect(call).not.toHaveBeenCalled();
  });

  it("writes frame copies only on explicit export", async () => {
    const { manager, vault, call, binary } = fixture();
    const job = await manager.prepare(article);
    const frame = new Uint8Array(288);
    frame.set([255, 243, 164, 192]);
    const read = vi
      .spyOn(vault, "getAudioByKey")
      .mockResolvedValue({ data: frame.buffer, format: "mp3" });
    expect(read).not.toHaveBeenCalled();
    expect(binary.size).toBe(0);
    const path = await manager.exportStandaloneMp3(
      job,
      "aloud",
      false,
      vi.fn(),
    );
    expect(path).toMatch(/^aloud\/Article-.*\.mp3$/);
    expect(new Uint8Array(binary.get(path)!)).toEqual(
      new Uint8Array([...frame, ...frame]),
    );
    expect(read).toHaveBeenCalledTimes(job.chunks.length);
    expect(read.mock.calls.map(([key]) => key)).toEqual(
      job.chunks.map((chunk) => chunk.key),
    );
    expect(call).not.toHaveBeenCalled();
  });

  it("distinguishes incompatible frames from missing audio and writes neither", async () => {
    const { manager, vault, call, adapter } = fixture();
    const job = await manager.prepare(article);
    const read = vi.spyOn(vault, "getAudioByKey").mockResolvedValue({
      data: new Uint8Array([255, 242, 164, 192]).buffer,
      format: "mp3",
    });
    await expect(
      manager.exportStandaloneMp3(job, "aloud", false, vi.fn()),
    ).rejects.toBeInstanceOf(IncompatibleMp3Error);
    read.mockResolvedValue({ data: new ArrayBuffer(23), format: "mp3" });
    await expect(
      manager.exportStandaloneMp3(job, "aloud", false, vi.fn()),
    ).rejects.toThrow("malformed or truncated");
    read.mockResolvedValue(null);
    await expect(
      manager.exportStandaloneMp3(job, "aloud", false, vi.fn()),
    ).rejects.toThrow("unavailable");
    expect(adapter.writeBinary).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });
});
