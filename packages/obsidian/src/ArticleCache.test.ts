import { afterEach, describe, expect, it, vi } from "vitest";
import { autorun, observable, runInAction } from "mobx";
import type { DataAdapter } from "obsidian";
import type { AudioSystem, AudioData, TTSModelOptions } from "open-tts";
import { buildTrack } from "open-tts";
import {
  ArticleCache,
  preparationOrder,
  playlistSentenceAtTime,
} from "./ArticleCache";
import { PersistentVaultCache } from "./PersistentVaultCache";
import { migrateRecordedPosition } from "./ArticleManifest";
import * as manifest from "./ArticleManifest";

const text =
  "A sufficiently long opening sentence about persistent reading. Another long sentence about offline listening.";

function fixture(
  isSourceExcluded: (path: string) => boolean = () => false,
  sourceRevision?: (path: string) => string | undefined,
) {
  const files = new Map<string, string>();
  const folders = new Set<string>();
  const adapter = {
    exists: vi.fn(async (path: string) => folders.has(path) || files.has(path)),
    mkdir: vi.fn(async (path: string) => {
      folders.add(path);
    }),
    write: vi.fn(async (path: string, data: string) => {
      files.set(path, data);
    }),
    read: vi.fn(async (path: string) => {
      const data = files.get(path);
      if (data === undefined) throw new Error("unavailable");
      return data;
    }),
    list: vi.fn(async (path: string) => ({
      files: [...files.keys()].filter((key) => key.startsWith(`${path}/`)),
      folders: [],
    })),
  } as unknown as DataAdapter;
  const options: TTSModelOptions = { model: "test-voice", voice: "reader" };
  const cached = new Map<string, AudioData>();
  const call = vi.fn(
    async (): Promise<AudioData> => ({
      data: new Uint8Array([0xff, 0xfb, 0, 0]).buffer as ArrayBuffer,
      format: "mp3",
    }),
  );
  const storage = {
    getAudio: vi.fn(async (chunk: string) => cached.get(chunk) ?? null),
    saveAudio: vi.fn(
      async (chunk: string, _settings: TTSModelOptions, audio: AudioData) => {
        cached.set(chunk, audio);
      },
    ),
  };
  const system = {
    settings: {
      modelProvider: "openai",
      chunkType: "sentence",
      azureMonthlyBudget: 450000,
      cacheDurationMillis: 604800000,
    },
    config: { backgroundLoaderIntervalMillis: 1000 },
    ttsModel: { convertToOptions: () => options, call },
    storage,
    audioStore: { activeText: null },
  } as unknown as AudioSystem;
  const vault = new PersistentVaultCache(
    adapter,
    () => "_Aloud Audio Cache",
    () => 500,
  );
  vi.spyOn(vault, "saveAudio").mockResolvedValue(undefined);
  const readNote = vi.fn(async () => text);
  const manager = new ArticleCache(
    system,
    vault,
    readNote,
    isSourceExcluded,
    undefined,
    sourceRevision,
  );
  return { manager, adapter, call, files, cached, readNote };
}

const managers: ArticleCache[] = [];
afterEach(async () => {
  await Promise.all(managers.splice(0).map((m) => m.stop()));
});

describe("article pre-caching", () => {
  it("overlaps three explicit Speechify chunks and settles every save", async () => {
    const { manager, call, readNote } = fixture(
      () => false,
      () => "stable",
    );
    managers.push(manager);
    Object.assign(manager.system.settings, {
      modelProvider: "speechify",
      speechifyMonthlyBudget: 500_000,
    });
    const source = Array.from(
      { length: 6 },
      (_, index) => `Distinct sentence ${index} with enough words for audio.`,
    ).join(" ");
    readNote.mockResolvedValue(source);
    const job = await manager.prepare({
      text: source,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: source.length,
    });
    expect(job.chunks).toHaveLength(6);
    const audio = {
      data: new Uint8Array([0xff, 0xfb, 0, 0]).buffer as ArrayBuffer,
      format: "mp3" as const,
    };
    let release!: () => void;
    const firstBatch = new Promise<void>((resolve) => {
      release = resolve;
    });
    call.mockImplementation(async () => {
      await firstBatch;
      return audio;
    });
    const render = manager.start(job);
    try {
      await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(3));
      expect(manager.vault.saveAudio).not.toHaveBeenCalled();
    } finally {
      release();
      await render;
    }
    expect(call).toHaveBeenCalledTimes(6);
    expect(manager.vault.saveAudio).toHaveBeenCalledTimes(6);
    expect(job.state).toBe("complete");
    expect(job.chunks.every((chunk) => chunk.state === "cached")).toBe(true);
  });

  it("pauses an explicit Speechify batch without starting another batch", async () => {
    const { manager, call, readNote } = fixture(
      () => false,
      () => "stable",
    );
    managers.push(manager);
    Object.assign(manager.system.settings, {
      modelProvider: "speechify",
      speechifyMonthlyBudget: 500_000,
    });
    const source = Array.from(
      { length: 6 },
      (_, index) => `Distinct sentence ${index} with enough words for audio.`,
    ).join(" ");
    readNote.mockResolvedValue(source);
    const job = await manager.prepare({
      text: source,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: source.length,
    });
    let release!: () => void;
    const firstBatch = new Promise<void>((resolve) => {
      release = resolve;
    });
    call.mockImplementation(async () => {
      await firstBatch;
      return {
        data: new Uint8Array([0xff, 0xfb, 0, 0]).buffer as ArrayBuffer,
        format: "mp3",
      };
    });
    const render = manager.start(job);
    try {
      await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(3));
      await manager.pause(job);
    } finally {
      release();
      await render;
    }
    expect(call).toHaveBeenCalledTimes(3);
    expect(job.state).toBe("paused");
    expect(job.chunks.filter((chunk) => chunk.state === "cached")).toHaveLength(
      3,
    );
  });

  it("does not reread unchanged source for every rendered sentence", async () => {
    const { manager, call, readNote } = fixture(
      () => false,
      () => "stable",
    );
    managers.push(manager);
    const source = Array.from(
      { length: 20 },
      (_, i) => `Sentence ${i} has enough words to make a distinct recording.`,
    ).join(" ");
    readNote.mockResolvedValue(source);
    const job = await manager.prepare({
      text: source,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: source.length,
    });
    await manager.start(job);
    expect(job.state).toBe("complete");
    expect(call).toHaveBeenCalledTimes(job.chunks.length);
    expect(job.chunks.length).toBeGreaterThan(10);
    expect(readNote).toHaveBeenCalledTimes(4);
  });

  it("stops buying chunks when the host reports an edited source", async () => {
    let revision = "original";
    const { manager, call, readNote } = fixture(
      () => false,
      () => revision,
    );
    managers.push(manager);
    const job = await manager.prepare({
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    });
    call.mockImplementationOnce(async () => {
      revision = "edited";
      readNote.mockResolvedValue("An edited article.");
      return {
        data: new Uint8Array([0xff, 0xfb, 0, 0]).buffer as ArrayBuffer,
        format: "mp3",
      };
    });
    await expect(manager.start(job)).rejects.toThrow("Article changed");
    expect(call).toHaveBeenCalledOnce();
    expect(job.state).toBe("failed");
  });

  it("does not automatically persist temporary audio but permits an explicit save", async () => {
    const { manager, call } = fixture();
    managers.push(manager);
    vi.spyOn(manager.system.ttsModel, "convertToOptions").mockReturnValue({
      model: "local",
      audioPersistence: "temporary",
    });
    const opts = {
      text,
      filename: "Local.md",
      sourcePath: "Local.md",
      start: 0,
      end: text.length,
    };
    expect(manager.usesTemporaryAudio()).toBe(true);
    const job = await manager.prepare(opts);
    await manager.start(job, false, () => true);
    expect(call).not.toHaveBeenCalled();
    expect(manager.vault.saveAudio).not.toHaveBeenCalled();
    await manager.start(job);
    expect(job.state).toBe("complete");
    expect(call).toHaveBeenCalledTimes(job.chunks.length);
    expect(manager.vault.saveAudio).toHaveBeenCalledTimes(job.chunks.length);
    expect(manager.system.storage.saveAudio).not.toHaveBeenCalled();
  });

  it("migrates only unique unchanged chunks after source edits", async () => {
    const { manager } = fixture();
    managers.push(manager);
    const original = await manager.prepare({
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    });
    const edited = "A new introductory sentence that is long enough. " + text;
    const next = await manager.prepare({
      text: edited,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: edited.length,
    });
    expect(migrateRecordedPosition(original, next, 1)).toBe(2);
    const ambiguous = {
      ...next,
      chunks: [...next.chunks, original.chunks[1]],
    };
    expect(migrateRecordedPosition(original, ambiguous, 1)).toBeUndefined();
    expect(migrateRecordedPosition(original, next, 99)).toBeUndefined();
  });

  it("reviews changed notes without rendering and retains the old recording", async () => {
    const { manager, call, cached, readNote } = fixture();
    managers.push(manager);
    const opts = {
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    };
    const original = await manager.prepare(opts);
    for (const chunk of buildTrack(opts, "sentence").chunks)
      cached.set(chunk.text, { data: new ArrayBuffer(4), format: "mp3" });
    await manager.start(original, false, () => true);
    const edited = text.replace("persistent reading", "literary criticism");
    readNote.mockResolvedValue(edited);
    const next = await manager.prepareCurrentRevision(original);
    const estimate = await manager.estimate(next);
    expect(manager.revisionBaseline(next)).toBe(original);
    expect(estimate.revision).toEqual({
      compatibleCached: 1,
      changedCached: 0,
      changedMissing: 1,
    });
    expect(estimate.requests).toBe(1);
    expect(original.state).toBe("complete");
    expect(call).not.toHaveBeenCalled();
    await expect(
      manager.start(next, false, undefined, false, {
        requests: 0,
        additionalCharacters: 0,
      }),
    ).rejects.toThrow("Verify again");
    expect(call).not.toHaveBeenCalled();
  });

  it("persists a deduplicated queue without dispatching paid work", async () => {
    const { manager, call } = fixture();
    managers.push(manager);
    const job = await manager.prepare({
      text,
      filename: "Queued.md",
      sourcePath: "Queued.md",
      start: 0,
      end: text.length,
    });
    const estimate = await manager.estimate(job);
    await manager.queueForLater(job, estimate);
    await manager.queueForLater(job, estimate);
    expect(manager.queuedJobs).toEqual([job]);
    expect(call).not.toHaveBeenCalled();
    const reopened = new ArticleCache(
      manager.system,
      manager.vault,
      async () => text,
    );
    managers.push(reopened);
    await reopened.load();
    expect(reopened.queuedJobs.map((item) => item.id)).toEqual([job.id]);
    expect(call).not.toHaveBeenCalled();
    await reopened.removeFromQueue(reopened.queuedJobs[0]);
    expect(reopened.queuedJobs).toHaveLength(0);
    expect(call).not.toHaveBeenCalled();
  });

  it("persists pins and refuses deletion of pinned recordings", async () => {
    const { manager, call } = fixture();
    managers.push(manager);
    const job = await manager.prepare({
      text,
      filename: "Pinned.md",
      sourcePath: "Pinned.md",
      start: 0,
      end: text.length,
    });
    const remove = vi.spyOn(manager.vault, "removeChunks");
    await manager.setPinned(job, true);
    await expect(manager.deleteAudio(job)).rejects.toThrow("Unpin");
    expect(remove).not.toHaveBeenCalled();
    const reopened = new ArticleCache(
      manager.system,
      manager.vault,
      async () => text,
    );
    managers.push(reopened);
    await reopened.load();
    expect(reopened.jobs[0].pinned).toBe(true);
    await reopened.setPinned(reopened.jobs[0], false);
    expect(reopened.jobs[0].pinned).toBe(false);
    expect(call).not.toHaveBeenCalled();
  });

  it("runs a queued job only on explicit request and clears its completed entry", async () => {
    const { manager, call } = fixture();
    managers.push(manager);
    const job = await manager.prepare({
      text,
      filename: "Queued.md",
      sourcePath: "Queued.md",
      start: 0,
      end: text.length,
    });
    const estimate = await manager.estimate(job);
    await manager.queueForLater(job, estimate);
    expect(call).not.toHaveBeenCalled();
    await expect(manager.runNextQueued("wrong-job")).rejects.toThrow(
      "Queue changed",
    );
    expect(call).not.toHaveBeenCalled();
    await manager.runNextQueued(job.id);
    expect(call).toHaveBeenCalledTimes(estimate.requests);
    expect(job.state).toBe("complete");
    expect(manager.queuedJobs).toHaveLength(0);
  });

  it("runs an explicitly approved queue in order and stops at a stale job", async () => {
    const { manager, call, readNote } = fixture();
    managers.push(manager);
    const jobs = [];
    for (const path of ["First.md", "Second.md", "Third.md"]) {
      const job = await manager.prepare({
        text,
        filename: path,
        sourcePath: path,
        start: 0,
        end: text.length,
      });
      await manager.queueForLater(job, await manager.estimate(job));
      jobs.push(job);
    }
    const [first, second, third] = jobs;
    readNote.mockImplementation(async (path?: string) =>
      path === second.path ? "Changed note." : text,
    );
    await expect(
      manager.runQueuedBatch(jobs.map((job) => job.id)),
    ).rejects.toThrow("Article changed");
    expect(first.state).toBe("complete");
    expect(second.state).toBe("failed");
    expect(third.state).toBe("paused");
    expect(manager.queuedJobs).toEqual([second, third]);
    expect(manager.isBusy).toBe(false);
    expect(call).toHaveBeenCalledTimes(first.chunks.length);
  });

  it("loads the ios.57 article manifest without a migration or regeneration", async () => {
    const { manager, adapter, call, readNote } = fixture();
    managers.push(manager);
    const legacy = {
      id: "abc123",
      path: "Old.md",
      start: 0,
      end: 100,
      fingerprint: "legacy-fingerprint",
      voice: "legacy-voice",
      chunkType: "sentence",
      chunks: [
        { key: "abc456", size: 4, state: "cached" },
        { key: "def789", size: 4, state: "cached" },
      ],
      state: "complete",
      message: "Complete.",
      generation: 3,
    };
    await adapter.mkdir(manager.vault.folder);
    await adapter.write(
      `${manager.vault.folder}/article-abc123.a.json`,
      JSON.stringify({ generation: 3, value: legacy }),
    );
    vi.mocked(adapter.write).mockClear();
    await manager.load();
    expect(manager.jobs).toHaveLength(1);
    const job = manager.jobs[0];
    expect(job).toMatchObject({
      id: legacy.id,
      chunks: legacy.chunks,
      state: legacy.state,
    });
    expect(job.pinned).toBeUndefined();
    expect(job.queue).toBeUndefined();
    const read = vi
      .spyOn(manager.vault, "getAudioByKey")
      .mockResolvedValue({ data: new ArrayBuffer(4), format: "mp3" });
    const source = manager.recordedSource(job);
    expect(await source.read(0)).not.toBeNull();
    expect(await source.read(1)).not.toBeNull();
    expect(read.mock.calls).toEqual([
      ["abc456", false],
      ["def789", false],
    ]);
    expect(adapter.write).not.toHaveBeenCalled();
    expect(readNote).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it("recovers missing recorded timing and exact source offsets in one verification", async () => {
    const { manager, adapter, call, readNote } = fixture();
    managers.push(manager);
    const opts = {
      text,
      filename: "Old.md",
      sourcePath: "Old.md",
      start: 0,
      end: text.length,
    };
    const job = await manager.prepare(opts);
    const frame = new Uint8Array(288);
    frame.set([255, 243, 164, 192]);
    const read = vi.spyOn(manager.vault, "getAudioByKey").mockResolvedValue({
      data: frame.buffer,
      format: "mp3",
    });
    const expected = buildTrack(opts, "sentence").chunks;
    expect(job.chunks.map(({ start, end }) => ({ start, end }))).toEqual(
      expected.map(({ start, end }) => ({ start, end })),
    );
    // Simulate manifests written before offsets were saved during preparation.
    for (const chunk of job.chunks) {
      chunk.state = "cached";
      delete chunk.start;
      delete chunk.end;
    }
    vi.mocked(adapter.write).mockClear();
    const progress = vi.fn();
    expect(await manager.verifyRecording(job, progress)).toEqual({
      available: job.chunks.length,
      total: job.chunks.length,
      alignment: "aligned",
    });
    expect(job.chunks.map(({ start, end }) => ({ start, end }))).toEqual(
      expected.map(({ start, end }) => ({ start, end })),
    );
    expect(job.chunks.map((chunk) => chunk.duration)).toEqual(
      expected.map(() => 576 / 24000),
    );
    expect(read).toHaveBeenCalledTimes(job.chunks.length);
    expect(readNote).toHaveBeenCalledOnce();
    expect(progress).toHaveBeenLastCalledWith(
      job.chunks.length,
      job.chunks.length,
    );
    expect(adapter.write).toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
    vi.mocked(adapter.write).mockClear();
    await manager.verifyRecording(job);
    expect(adapter.write).not.toHaveBeenCalled();
    expect(readNote).toHaveBeenCalledTimes(2);
  });

  it("does not guess offsets when the saved audio keys differ", async () => {
    const { manager, call } = fixture();
    managers.push(manager);
    const job = await manager.prepare({
      text,
      filename: "Old.md",
      sourcePath: "Old.md",
      start: 0,
      end: text.length,
    });
    for (const chunk of job.chunks) {
      delete chunk.start;
      delete chunk.end;
    }
    job.chunks[0].key = "abcdef";
    vi.spyOn(manager.vault, "getAudioByKey").mockResolvedValue({
      data: new ArrayBuffer(4),
      format: "mp3",
    });
    expect(await manager.verifyRecording(job)).toMatchObject({
      alignment: "identity-mismatch",
    });
    expect(job.chunks.every((chunk) => chunk.start === undefined)).toBe(true);
    expect(job.chunks.every((chunk) => chunk.duration === undefined)).toBe(
      true,
    );
    expect(call).not.toHaveBeenCalled();
  });

  it("does not commit partial metadata when verification is cancelled", async () => {
    const { manager, adapter, call } = fixture();
    managers.push(manager);
    const job = await manager.prepare({
      text,
      filename: "Old.md",
      sourcePath: "Old.md",
      start: 0,
      end: text.length,
    });
    const frame = new Uint8Array(288);
    frame.set([255, 243, 164, 192]);
    for (const chunk of job.chunks) chunk.state = "cached";
    vi.spyOn(manager.vault, "getAudioByKey").mockResolvedValue({
      data: frame.buffer,
      format: "mp3",
    });
    vi.mocked(adapter.write).mockClear();
    const controller = new AbortController();
    await expect(
      manager.verifyRecording(job, () => controller.abort(), controller.signal),
    ).rejects.toThrow();
    expect(job.chunks.every((chunk) => chunk.duration === undefined)).toBe(
      true,
    );
    expect(adapter.write).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it("reads historical playback by ordered keys and rechecks exclusions", async () => {
    let excluded = false;
    const { manager, call, readNote } = fixture(() => excluded);
    managers.push(manager);
    const job = await manager.prepare({
      text,
      filename: "Old.md",
      sourcePath: "Old.md",
      start: 0,
      end: text.length,
    });
    const source = manager.recordedSource(job);
    readNote.mockRejectedValue(new Error("Note unavailable"));
    const read = vi
      .spyOn(manager.vault, "getAudioByKey")
      .mockResolvedValue({ data: new ArrayBuffer(4), format: "mp3" });
    expect(await source.read(1)).not.toBeNull();
    expect(read).toHaveBeenCalledWith(job.chunks[1].key, false);
    excluded = true;
    await expect(source.read(0)).rejects.toThrow("context changed");
    expect(read).toHaveBeenCalledTimes(1);
    expect(call).not.toHaveBeenCalled();
  });

  it("checks the requested historical key without rereading unrelated keys", async () => {
    const { manager, call } = fixture();
    managers.push(manager);
    const job = await manager.prepare({
      text,
      filename: "Old.md",
      sourcePath: "Old.md",
      start: 0,
      end: text.length,
    });
    const source = manager.recordedSource(job);
    const original = job.chunks[1].key;
    const read = vi
      .spyOn(manager.vault, "getAudioByKey")
      .mockResolvedValue({ data: new ArrayBuffer(4), format: "mp3" });
    runInAction(() => {
      job.chunks[1].key = "bad";
    });
    expect(await source.read(0)).not.toBeNull();
    await expect(source.read(1)).rejects.toThrow("context changed");
    expect(read).toHaveBeenCalledTimes(1);
    runInAction(() => {
      job.chunks[1].key = original;
    });
    read.mockImplementationOnce(async () => {
      runInAction(() => {
        job.chunks[1].key = "bad";
      });
      return { data: new ArrayBuffer(4), format: "mp3" };
    });
    await expect(source.read(1)).rejects.toThrow("context changed");
    expect(call).not.toHaveBeenCalled();
  });

  it("seeks into a long ordered timeline in logarithmic comparisons", () => {
    const count = 65536;
    let reads = 0;
    const starts = new Proxy(
      Array.from({ length: count }, (_, i) => i * 2),
      {
        get(target, property, receiver) {
          if (typeof property === "string" && /^\d+$/.test(property)) reads++;
          return Reflect.get(target, property, receiver);
        },
      },
    );
    const timeline = {
      starts,
      duration: count * 2,
      complete: true,
      verifiedOffline: true,
    };
    expect(playlistSentenceAtTime(timeline, 1)).toBe(0);
    expect(reads).toBeLessThanOrEqual(17);
    expect(playlistSentenceAtTime(timeline, 2)).toBe(1);
    expect(playlistSentenceAtTime(timeline, timeline.duration)).toBe(count - 1);
    expect(playlistSentenceAtTime(timeline, -1)).toBeUndefined();
    expect(
      playlistSentenceAtTime(timeline, timeline.duration + 1),
    ).toBeUndefined();
    expect(
      playlistSentenceAtTime({ ...timeline, starts: [] }, 0),
    ).toBeUndefined();
  });

  it("blocks excluded articles before preparing or dispatching synthesis", async () => {
    let excluded = false;
    const { manager, call } = fixture(() => excluded);
    managers.push(manager);
    const opts = {
      text,
      filename: "Private.md",
      sourcePath: "Private.md",
      start: 0,
      end: text.length,
    };
    const job = await manager.prepare(opts);
    excluded = true;
    await expect(manager.prepare(opts)).rejects.toThrow("excluded");
    await expect(manager.start(job)).rejects.toThrow("excluded");
    expect(call).not.toHaveBeenCalled();
    excluded = false;
    expect(await manager.prepare(opts)).toBe(job);
  });

  it("reuses a complete Speechify article when only unrelated rules change", async () => {
    const { manager, call, cached } = fixture();
    managers.push(manager);
    Object.assign(manager.system.settings, {
      modelProvider: "speechify",
      speechifyMonthlyBudget: 0,
    });
    let rules = "";
    vi.spyOn(manager.system.ttsModel, "convertToOptions").mockImplementation(
      () => ({
        model: "simba-3.2",
        voice: "reader",
        ...(rules ? { speechifyPronunciations: rules } : {}),
      }),
    );
    const opts = {
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    };
    const audio = buildTrack(opts, "sentence");
    for (const chunk of audio.chunks)
      cached.set(chunk.text, {
        data: new ArrayBuffer(4),
        format: "mp3",
      });
    const original = await manager.prepare(opts);
    await manager.start(original, false, () => true);
    expect(original.state).toBe("complete");

    rules = "Lacan = ipa: /l ə k ˈɑː n/";
    expect(await manager.prepare(opts)).toBe(original);
    expect(manager.completedJobForReading(opts)).toBe(original);
    expect(await manager.playbackOptions(original)).toEqual(opts);
    Object.assign(manager.system.audioStore, {
      activeText: { audio, isPlaying: true, position: 1 },
    });
    expect(manager.completedJobForActiveReading()).toBe(original);

    // The word "reading" occurs in the first sentence only.
    rules += "\nreading = reed ing";
    expect(manager.completedJobForReading(opts)).toBeUndefined();
    expect(manager.completedJobForActiveReading()).toBeUndefined();
    await expect(manager.playbackOptions(original)).rejects.toThrow(
      "pronunciation changed",
    );
    const revised = await manager.prepare(opts);
    expect(revised.id).not.toBe(original.id);
    expect(revised.chunks[0].key).not.toBe(original.chunks[0].key);
    expect(revised.chunks[1].key).toBe(original.chunks[1].key);
    rules += "\nanotherunusedword = unused";
    expect(await manager.prepare(opts)).toBe(revised);

    rules = "";
    expect(await manager.prepare(opts)).toBe(original);
    expect(manager.completedJobForReading(opts)).toBe(original);
    expect(manager.jobs).toHaveLength(2);

    // ios.57 language overrides must obey the same revision semantics.
    rules = "Lacan = lang: fr-FR";
    expect(await manager.prepare(opts)).toBe(original);
    expect(manager.completedJobForReading(opts)).toBe(original);
    rules += "\nreading = lang: fr-FR";
    const localized = await manager.prepare(opts);
    expect(localized.chunks[0].key).not.toBe(original.chunks[0].key);
    expect(localized.chunks[1].key).toBe(original.chunks[1].key);
    expect(manager.completedJobForReading(opts)).toBeUndefined();
    rules = "";
    expect(await manager.prepare(opts)).toBe(original);
    expect(manager.jobs).toHaveLength(3);
    expect(call).not.toHaveBeenCalled();
  });

  it("routes only matching complete saved readings to cache-only playback", async () => {
    const { manager, call } = fixture();
    managers.push(manager);
    const opts = {
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    };
    const job = await manager.prepare(opts);
    expect(manager.completedJobForReading(opts)).toBeUndefined();
    await manager.start(job);
    expect(job.state).toBe("complete");
    const requests = call.mock.calls.length;
    expect(manager.completedJobForReading(opts)).toBe(job);
    expect(
      manager.completedJobForReading({ ...opts, resumeChunkIndex: 1 }),
    ).toBe(job);
    expect(
      manager.completedJobForReading({ ...opts, sourcePath: "Other.md" }),
    ).toBeUndefined();
    expect(
      manager.completedJobForReading({ ...opts, text: text + " Changed." }),
    ).toBeUndefined();
    expect(
      manager.completedJobForReading({ ...opts, end: text.length - 1 }),
    ).toBeUndefined();
    expect(call).toHaveBeenCalledTimes(requests);
  });

  it("persists verified timing in article jobs and derives offsets without audio reads on reopen", async () => {
    const { manager, call } = fixture();
    managers.push(manager);
    const vault = manager.vault;
    const opts = {
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    };
    const job = await manager.prepare(opts);
    const track = buildTrack(opts);
    const active = { audio: track, position: 0 } as NonNullable<
      AudioSystem["audioStore"]["activeText"]
    >;
    manager.system.audioStore.activeText = active;
    const key = job.chunks[0].key;
    job.chunks[0].key = "bad";
    expect(manager.activePlaylist(active)).toBeUndefined();
    manager.recordVerifiedAppend(active, 0, "bad", 10);
    expect(job.chunks[0].duration).toBeUndefined();
    job.chunks[0].key = key;
    manager.recordVerifiedAppend(active, 1, job.chunks[1].key, 2.5);
    expect(manager.activePlaylist(active)?.duration).toBe(0);
    manager.recordVerifiedAppend(active, 0, "wrong-key", 5);
    expect(manager.activePlaylist(active)?.duration).toBe(0);
    manager.recordVerifiedAppend(active, 0, job.chunks[0].key, 1.25);
    await manager.stop();

    const reopened = new ArticleCache(
      manager.system,
      manager.vault,
      async () => text,
    );
    managers.push(reopened);
    const reads = vi.spyOn(vault, "getAudio");
    await reopened.load();
    const timeline = reopened.activePlaylist(active)!;
    expect(timeline).toMatchObject({
      starts: [0, 1.25],
      duration: 3.75,
      complete: true,
      verifiedOffline: false,
    });
    expect(playlistSentenceAtTime(timeline, 1.25)).toBe(1);
    expect(playlistSentenceAtTime(timeline, 3.8)).toBeUndefined();
    expect(reads).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it("batches playback timing until lifecycle boundaries", async () => {
    vi.useFakeTimers();
    const { manager } = fixture();
    managers.push(manager);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    try {
      const opts = {
        text,
        filename: "Article.md",
        sourcePath: "Article.md",
        start: 0,
        end: text.length,
      };
      const job = await manager.prepare(opts);
      const audio = buildTrack(opts, "sentence");
      const active = observable({ audio, position: 0, isPlaying: true });
      const store = observable({ activeText: active });
      Object.assign(manager.system, { audioStore: store });
      manager.startTimingPersistence();
      const generation = job.generation;
      manager.recordVerifiedAppend(
        store.activeText as NonNullable<
          AudioSystem["audioStore"]["activeText"]
        >,
        0,
        job.chunks[0].key,
        1,
      );
      await vi.advanceTimersByTimeAsync(5000);
      expect(job.generation).toBe(generation);
      runInAction(() => (store.activeText.isPlaying = false));
      expect(job.generation).toBe(generation + 1);
      runInAction(() => (store.activeText.isPlaying = true));
      manager.recordVerifiedAppend(
        store.activeText as NonNullable<
          AudioSystem["audioStore"]["activeText"]
        >,
        1,
        job.chunks[1].key,
        2,
      );
      hidden.mockReturnValue(true);
      document.dispatchEvent(new Event("visibilitychange"));
      expect(job.generation).toBe(generation + 2);
      await manager.stop();
      expect(job.generation).toBe(generation + 2);
    } finally {
      hidden.mockRestore();
      vi.useRealTimers();
    }
  });

  it("reuses reading identity across timing changes and invalidates on key or text edits", async () => {
    const { manager } = fixture();
    managers.push(manager);
    const opts = {
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    };
    const job = await manager.prepare(opts);
    const audio = buildTrack(opts, "sentence");
    const active = { audio, position: 0 } as NonNullable<
      AudioSystem["audioStore"]["activeText"]
    >;
    manager.system.audioStore.activeText = active;
    const compare = vi.spyOn(manifest, "sameChunkKeys");
    try {
      expect(manager.activePlaylist(active)).toBeDefined();
      expect(compare).toHaveBeenCalledOnce();
      manager.recordVerifiedAppend(active, 0, job.chunks[0].key, 1);
      expect(manager.activePlaylist(active)?.duration).toBe(1);
      expect(compare).toHaveBeenCalledOnce();
      const key = job.chunks[1].key;
      runInAction(() => (job.chunks[1].key = "changed"));
      expect(manager.activePlaylist(active)).toBeUndefined();
      runInAction(() => (job.chunks[1].key = key));
      expect(manager.activePlaylist(active)).toBeDefined();
      runInAction(() => audio.chunks[0].updateText("Changed sentence."));
      expect(manager.activePlaylist(active)).toBeUndefined();
    } finally {
      compare.mockRestore();
    }
  });

  it("prioritizes the current listening path and fills earlier gaps", () => {
    const pending = preparationOrder(5);
    const order: number[] = [];
    for (const position of [2, 4, 4, 4, 4]) {
      const index = pending.next(position);
      if (index === undefined) throw new Error("Unexpected completion");
      order.push(index);
      pending.complete(index);
    }
    expect(order).toEqual([2, 4, 0, 1, 3]);
    expect(pending.next(1)).toBeUndefined();
    expect(preparationOrder(5).next(-1)).toBe(0);
  });

  it("matches source-order priority through repeated forward and backward seeks", () => {
    const count = 257;
    const pending = preparationOrder(count);
    const processed = new Set<number>();
    for (let i = 0; i < count; i++) {
      const position = (i * 97) % (count + 1);
      let expected = position;
      while (expected < count && processed.has(expected)) expected++;
      if (expected === count) {
        expected = 0;
        while (processed.has(expected)) expected++;
      }
      expect(pending.next(position)).toBe(expected);
      pending.complete(expected);
      processed.add(expected);
    }
    expect(pending.next(0)).toBeUndefined();
  });

  it("advances through a long article without revisiting completed runs", () => {
    const count = 10_000;
    const pending = preparationOrder(count);
    for (let i = 0; i < count; i++) {
      expect(pending.next(0)).toBe(i);
      pending.complete(i);
    }
    expect(pending.next(0)).toBeUndefined();
  });

  it("prepares ahead of the live position before older cached chunks", async () => {
    const { manager, call, cached } = fixture();
    managers.push(manager);
    const opts = {
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    };
    const audio = buildTrack(opts, "sentence");
    const job = await manager.prepare(opts);
    expect(audio.chunks.length).toBeGreaterThan(1);
    for (const chunk of audio.chunks) {
      cached.set(chunk.text, {
        data: new ArrayBuffer(4),
        format: "mp3",
      });
    }
    const position = audio.chunks.length - 1;
    Object.assign(manager.system.audioStore, {
      activeText: { audio, position, isPlaying: true },
    });
    const read = vi.mocked(manager.system.storage.getAudio);
    read.mockClear();
    await manager.start(job, false, () => true);
    expect(read.mock.calls.map((args) => args[0])).toEqual([
      audio.chunks[position].text,
      ...audio.chunks.slice(0, position).map((chunk) => chunk.text),
    ]);
    expect(manager.activePreparationStatus()).toEqual({
      recorded: audio.chunks.length,
      total: audio.chunks.length,
      state: "complete",
    });
    expect(call).not.toHaveBeenCalled();
  });

  it("shares observed progress counts and follows chunk state changes", async () => {
    const { manager } = fixture();
    managers.push(manager);
    const opts = {
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    };
    const job = await manager.prepare(opts);
    const audio = buildTrack(opts, "sentence");
    Object.assign(manager.system.audioStore, {
      activeText: { audio, position: 0, isPlaying: true },
    });
    const counts: number[] = [];
    const dispose = autorun(() => {
      counts.push(manager.recordedCount(job));
    });
    try {
      expect(manager.activePreparationStatus()?.recorded).toBe(0);
      runInAction(() => {
        job.chunks[0].state = "cached";
      });
      expect(manager.activePreparationControls()?.recorded).toBe(1);
      runInAction(() => {
        job.chunks[0].duration = 3;
        job.chunks[0].size = 100;
      });
      expect(counts).toEqual([0, 1]);
      runInAction(() => {
        job.chunks[0].state = "failed";
        job.chunks[1].state = "cached";
      });
      expect(manager.activePreparationStatus()?.recorded).toBe(1);
      expect(counts).toEqual([0, 1]);
      runInAction(() => {
        job.chunks[1].state = "missing";
      });
      expect(counts).toEqual([0, 1, 0]);
    } finally {
      dispose();
    }
  });

  it("guards inline render controls by exact active job and never overrides budget", async () => {
    const { manager } = fixture();
    managers.push(manager);
    const opts = {
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    };
    const job = await manager.prepare(opts);
    const audio = buildTrack(opts, "sentence");
    Object.assign(manager.system.audioStore, {
      activeText: { audio, position: 0, isPlaying: false },
    });
    expect(manager.activePreparationControls()).toMatchObject({
      id: job.id,
      canPause: false,
      canResume: true,
    });
    const start = vi.spyOn(manager, "start").mockResolvedValue(undefined);
    await expect(
      manager.controlActivePreparation("other", "resume"),
    ).rejects.toThrow("Reading changed");
    expect(start).not.toHaveBeenCalled();
    await manager.controlActivePreparation(job.id, "resume");
    expect(start).toHaveBeenCalledWith(job);
    Object.assign(manager.system.audioStore, { activeText: null });
    expect(manager.activePreparationControls()).toBeUndefined();
    await expect(
      manager.controlActivePreparation(job.id, "pause"),
    ).rejects.toThrow("Reading changed");
  });

  it("writes article snapshots at lifecycle boundaries, not per chunk", async () => {
    const { manager, adapter, call, cached, readNote } = fixture();
    managers.push(manager);
    const source = Array.from(
      { length: 25 },
      (_, index) => `Distinct sentence number ${index} about the article.`,
    ).join(" ");
    readNote.mockResolvedValue(source);
    const opts = {
      text: source,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: source.length,
    };
    const job = await manager.prepare(opts);
    const chunks = buildTrack(opts, "sentence").chunks;
    expect(chunks).toHaveLength(25);
    for (const chunk of chunks)
      cached.set(chunk.text, { data: new ArrayBuffer(4), format: "mp3" });
    vi.mocked(adapter.write).mockClear();
    await manager.start(job, false, () => true);
    expect(job.state).toBe("complete");
    expect(manager.vault.saveAudio).toHaveBeenCalledTimes(25);
    // Start and completion only. Every MP3 is still saved individually.
    expect(adapter.write).toHaveBeenCalledTimes(2);
    expect(call).not.toHaveBeenCalled();
  });

  it("recovers durable chunks beyond the last article snapshot without synthesis", async () => {
    const { manager, files, cached, call } = fixture();
    managers.push(manager);
    const opts = {
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    };
    const job = await manager.prepare(opts);
    const chunks = buildTrack(opts, "sentence").chunks;
    let runningSnapshot: Map<string, string> | undefined;
    const save = vi.mocked(manager.vault.saveAudio);
    save.mockImplementation(async (sentence, _options, audio) => {
      runningSnapshot ??= new Map(files);
      const index = chunks.findIndex((chunk) => chunk.text === sentence);
      const verified = { ...audio, verifiedCacheKey: job.chunks[index].key };
      cached.set(sentence, verified);
      return verified;
    });
    await manager.start(job);
    expect(job.state).toBe("complete");
    expect(runningSnapshot).toBeDefined();

    // Simulate interruption before the final manifest write. The permanent
    // audio remains available through the storage fixture.
    files.clear();
    for (const [path, value] of runningSnapshot!) files.set(path, value);
    await manager.load();
    const resumed = manager.jobs[0];
    expect(resumed.state).toBe("paused");
    expect(resumed.chunks.every((chunk) => chunk.state === "missing")).toBe(
      true,
    );
    call.mockClear();
    save.mockClear();
    await manager.start(resumed);
    expect(resumed.state).toBe("complete");
    expect(call).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("does not write a freshly verified persistent chunk twice", async () => {
    const { manager, call, cached } = fixture();
    managers.push(manager);
    const opts = {
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    };
    const job = await manager.prepare(opts);
    const audio = buildTrack(opts, "sentence");
    for (const [index, chunk] of audio.chunks.entries()) {
      cached.set(chunk.text, {
        data: new ArrayBuffer(4),
        format: "mp3",
        verifiedCacheKey: job.chunks[index].key,
      });
    }
    await manager.start(job, false, () => true);
    expect(job.state).toBe("complete");
    expect(manager.vault.saveAudio).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it("does not save newly rendered audio again after permanent storage", async () => {
    const { manager, call } = fixture();
    managers.push(manager);
    const opts = {
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    };
    const job = await manager.prepare(opts);
    const chunks = buildTrack(opts, "sentence").chunks;
    vi.mocked(manager.system.storage.saveAudio).mockImplementation(
      async (sentence) => ({
        data: new ArrayBuffer(8),
        format: "mp3",
        verifiedCacheKey:
          job.chunks[chunks.findIndex((chunk) => chunk.text === sentence)].key,
      }),
    );
    const read = vi.mocked(manager.system.storage.getAudio);
    read.mockClear();
    await manager.start(job);
    expect(job.state).toBe("complete");
    expect(call).toHaveBeenCalledTimes(job.chunks.length);
    // One estimate read and one loader read for each missing chunk.
    expect(read).toHaveBeenCalledTimes(job.chunks.length * 2);
    expect(manager.vault.saveAudio).not.toHaveBeenCalled();
    expect(job.chunks.every((chunk) => chunk.size === 8)).toBe(true);
  });

  it("estimates missing Speechify audio at 64 kbps without synthesis", async () => {
    const { manager, call } = fixture();
    managers.push(manager);
    Object.assign(manager.system.settings, {
      modelProvider: "speechify",
      speechifyMonthlyBudget: 500_000,
    });
    const job = await manager.prepare({
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    });
    const estimate = await manager.estimate(job);
    expect(estimate.additionalCharacters).toBeGreaterThan(0);
    expect(estimate.approximateBytes).toBe(
      Math.round(estimate.additionalCharacters * 800 * (64 / 96)),
    );
    expect(call).not.toHaveBeenCalled();
  });

  it("reuses the explicit estimate's verified audio without reading it twice", async () => {
    const { manager, call, cached } = fixture();
    managers.push(manager);
    const opts = {
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    };
    const job = await manager.prepare(opts);
    const audio = buildTrack(opts, "sentence");
    for (const [index, chunk] of audio.chunks.entries()) {
      cached.set(chunk.text, {
        data: new ArrayBuffer(4),
        format: "mp3",
        verifiedCacheKey: job.chunks[index].key,
      });
    }
    vi.mocked(manager.system.storage.getAudio).mockClear();
    await manager.start(job);
    expect(job.state).toBe("complete");
    expect(manager.system.storage.getAudio).toHaveBeenCalledTimes(
      job.chunks.length,
    );
    expect(manager.vault.saveAudio).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it("does not dispatch manual synthesis after its cache folder changes", async () => {
    const { manager, call } = fixture();
    managers.push(manager);
    const job = await manager.prepare({
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    });
    const folder = vi.spyOn(manager.vault, "folder", "get");
    const read = vi.mocked(manager.system.storage.getAudio);
    for (let i = 0; i < job.chunks.length; i++)
      read.mockResolvedValueOnce(null);
    read.mockImplementationOnce(async () => {
      folder.mockReturnValue("Other cache");
      return null;
    });
    await manager.start(job);
    expect(job.state).toBe("failed");
    expect(call).not.toHaveBeenCalled();
    expect(manager.vault.saveAudio).not.toHaveBeenCalled();
  });

  it("does not mark audio saved in a changed vault folder", async () => {
    const { manager, call } = fixture();
    managers.push(manager);
    const job = await manager.prepare({
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    });
    const folder = vi.spyOn(manager.vault, "folder", "get");
    vi.mocked(manager.system.storage.getAudio).mockImplementationOnce(
      async () => {
        folder.mockReturnValue("Other cache");
        return {
          data: new ArrayBuffer(4),
          format: "mp3",
          verifiedCacheKey: job.chunks[0].key,
        };
      },
    );
    await manager.start(job, false, () => true);
    expect(job.state).toBe("failed");
    expect(job.chunks[0].state).not.toBe("cached");
    expect(manager.vault.saveAudio).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it("does not mark an interrupted pass complete from old job records", async () => {
    const { manager, call, cached } = fixture();
    managers.push(manager);
    const opts = {
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    };
    const audio = buildTrack(opts, "sentence");
    for (const chunk of audio.chunks) {
      cached.set(chunk.text, {
        data: new ArrayBuffer(4),
        format: "mp3",
      });
    }
    const job = await manager.prepare(opts);
    await manager.start(job, false, () => true);
    expect(job.state).toBe("complete");
    let keepGoing = true;
    vi.mocked(manager.vault.saveAudio).mockImplementationOnce(async () => {
      keepGoing = false;
    });
    await manager.start(job, false, () => keepGoing);
    expect(job.state).toBe("paused");
    expect(call).not.toHaveBeenCalled();
  });

  it("automatically persists cached full articles but does not buy missing audio for an unmetered provider", async () => {
    const { manager, call, cached } = fixture();
    managers.push(manager);
    const opts = {
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    };
    const audio = buildTrack(opts, "sentence");
    const first = audio.chunks[0];
    cached.set(first.text, {
      data: new Uint8Array([255, 251, 144, 1]).buffer,
      format: "mp3",
    });
    const job = await manager.prepare(opts);
    await manager.start(job, false, () => true);
    expect(call).not.toHaveBeenCalled();
    expect(job.chunks[0].state).toBe("cached");
    expect(job.state).toBe("paused");
  });

  it("observes playback events only during eligible visible playback", async () => {
    const { manager } = fixture();
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const audio = buildTrack(
      {
        text,
        filename: "Article.md",
        sourcePath: "Article.md",
        start: 0,
        end: text.length,
      },
      "sentence",
    );
    const active = observable({ audio, isPlaying: true, position: 0 });
    const store = observable({ activeText: null as typeof active | null });
    Object.assign(manager.system, { audioStore: store });
    Object.assign(manager.system.settings, { autoRenderArticle: true });
    const listeners = new Set<() => void>();
    Object.assign(manager.system, {
      audioSink: {
        observePlaybackTime: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    });
    const check = vi
      .spyOn(manager, "maybeCacheActiveArticle")
      .mockResolvedValue(undefined);
    try {
      manager.startAutomaticCaching();
      expect(listeners.size).toBe(0);
      expect(check).not.toHaveBeenCalled();
      runInAction(() => (store.activeText = active));
      expect(listeners.size).toBe(1);
      expect(check).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(9000);
      expect(check).toHaveBeenCalledTimes(1);
      for (const listener of listeners) listener();
      expect(check).toHaveBeenCalledTimes(2);
      hidden.mockReturnValue(true);
      document.dispatchEvent(new Event("visibilitychange"));
      expect(listeners.size).toBe(0);
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event("visibilitychange"));
      expect(listeners.size).toBe(1);
      expect(check).toHaveBeenCalledTimes(3);
      runInAction(() => (active.isPlaying = false));
      expect(listeners.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      await manager.stop();
      hidden.mockRestore();
      vi.useRealTimers();
    }
  });

  it("starts automatic work once for a full saved note with enough runway, not for a selection", async () => {
    const { manager } = fixture();
    managers.push(manager);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    try {
      const opts = {
        text,
        filename: "Article.md",
        sourcePath: "Article.md",
        start: 0,
        end: text.length,
      };
      const audio = buildTrack(opts, "sentence");
      const selected = buildTrack(
        { ...opts, text: text.slice(1), start: 1 },
        "sentence",
      );
      const sink = {
        currentTime: 0,
        bufferedAheadSeconds: 10,
        isPlaybackStalled: false,
      };
      Object.assign(manager.system.settings, {
        playbackSpeed: 1,
        autoRenderArticle: true,
      });
      Object.assign(manager.system, { audioSink: sink });
      Object.assign(manager.system.audioStore, {
        activeText: { audio: selected, isPlaying: true, position: 0 },
      });
      const start = vi.spyOn(manager, "start").mockResolvedValue(undefined);
      await manager.maybeCacheActiveArticle();
      expect(start).not.toHaveBeenCalled();
      Object.assign(manager.system.audioStore, {
        activeText: { audio, isPlaying: true, position: 0 },
      });
      await manager.maybeCacheActiveArticle();
      expect(start).not.toHaveBeenCalled();
      sink.bufferedAheadSeconds = 65;
      Object.assign(manager.system.settings, { autoRenderArticle: false });
      await manager.maybeCacheActiveArticle();
      expect(start).not.toHaveBeenCalled();
      expect(manager.jobs).toHaveLength(0);
      Object.assign(manager.system.settings, { autoRenderArticle: true });
      await manager.maybeCacheActiveArticle();
      await manager.maybeCacheActiveArticle();
      expect(start).toHaveBeenCalledOnce();
      expect(manager.jobs).toHaveLength(1);
      const keepGoing = start.mock.calls[0][2];
      expect(keepGoing?.()).toBe(true);
      Object.assign(manager.system.settings, { autoRenderArticle: false });
      expect(keepGoing?.()).toBe(false);
    } finally {
      hidden.mockRestore();
    }
  });

  it("does not start an obsolete automatic reading job", async () => {
    const { manager, call } = fixture();
    managers.push(manager);
    const job = await manager.prepare({
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    });
    await manager.start(job, false, () => false);
    expect(call).not.toHaveBeenCalled();
    expect(job.state).toBe("paused");
  });

  it("preserves shared source chunks when deleting selected audio", async () => {
    const { manager, call } = fixture();
    managers.push(manager);
    const article = {
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    };
    const first = await manager.prepare(article);
    const shared = await manager.prepare({
      ...article,
      sourcePath: "Shared.md",
    });
    const otherText = "A completely unrelated passage about orchestras.";
    const other = await manager.prepare({
      ...article,
      sourcePath: "Other.md",
      text: otherText,
      end: otherText.length,
    });
    for (const job of [first, shared, other]) {
      job.state = "complete";
      for (const chunk of job.chunks) chunk.state = "cached";
    }
    const generation = other.generation;
    const remove = vi.spyOn(manager.vault, "removeChunks");
    remove.mockResolvedValue(undefined);
    const clear = vi.spyOn(manager.vault, "clearPrepared");
    clear.mockResolvedValue(undefined);
    await manager.deleteAudio(first);
    expect(remove).not.toHaveBeenCalled();
    expect(clear).toHaveBeenCalledWith(new Set([first.id]));
    expect(first.state).toBe("complete");
    expect(shared.state).toBe("complete");
    expect(other.state).toBe("complete");
    expect(other.generation).toBe(generation);
    expect(other.chunks.every((chunk) => chunk.state === "cached")).toBe(true);
    await manager.deleteAudio(other);
    expect(remove).toHaveBeenCalledWith(other.chunks.map((chunk) => chunk.key));
    expect(other.state).toBe("paused");
    expect(shared.state).toBe("complete");
    expect(call).not.toHaveBeenCalled();
  });

  it("plans a complete article without calling the speech provider", async () => {
    const { manager, call, readNote } = fixture();
    managers.push(manager);
    const job = await manager.prepare({
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    });
    expect(job.id).toMatch(/^[a-f0-9]+$/);
    const estimate = await manager.estimate(job);
    expect(estimate.missing).toBeGreaterThan(0);
    expect(estimate.characters).toBeGreaterThan(0);
    expect(estimate.persistentCached).toBe(0);
    expect(estimate.localOnlyCached).toBe(0);
    expect(readNote).toHaveBeenCalledTimes(2);
    expect(call).not.toHaveBeenCalled();
    expect(job.state).toBe("paused");
  });

  it("tracks an article move without duplicating a job or buying audio", async () => {
    const { manager, call } = fixture();
    managers.push(manager);
    const oldPath = "Reading/Essay.md";
    const newPath = "Archive/Essay.md";
    const job = await manager.prepare({
      text,
      filename: oldPath,
      sourcePath: oldPath,
      start: 0,
      end: text.length,
    });
    const originalId = job.id;
    await manager.relocatePaths(oldPath, newPath);
    expect(job.path).toBe(newPath);
    expect(job.id).toBe(originalId);
    const same = await manager.prepare({
      text,
      filename: newPath,
      sourcePath: newPath,
      start: 0,
      end: text.length,
    });
    expect(same).toBe(job);
    expect(manager.jobs).toHaveLength(1);
    expect(call).not.toHaveBeenCalled();
  });

  it("reuses synthesized chunks and restores a paused job from metadata", async () => {
    const { manager, call, adapter, cached } = fixture();
    managers.push(manager);
    const job = await manager.prepare({
      text,
      filename: "Article.md",
      sourcePath: "Article.md",
      start: 0,
      end: text.length,
    });
    await manager.start(job);
    expect(job.state).toBe("complete");
    expect(cached.size).toBeGreaterThan(0);
    // The fixture deliberately simulates local playback storage while its
    // persistent vault save is a no-op. Do not report these as iCloud-saved.
    const verified = await manager.estimate(job);
    expect(verified.cached).toBeGreaterThan(0);
    expect(verified.persistentCached).toBe(0);
    expect(verified.localOnlyCached).toBe(verified.cached);
    const calls = call.mock.calls.length;
    await manager.start(job);
    expect(call).toHaveBeenCalledTimes(calls);
    const second = new ArticleCache(
      manager.system,
      new PersistentVaultCache(
        adapter,
        () => "_Aloud Audio Cache",
        () => 500,
      ),
      async () => text,
    );
    managers.push(second);
    await second.load();
    expect(second.jobs).toHaveLength(1);
    expect(second.jobs[0].state).toBe("complete");
  });
});
