import { afterEach, describe, expect, it, vi } from "vitest";
import type { AudioSystem } from "./AudioSystem";
import { ChunkLoader } from "./ChunkLoader";
import * as cacheIdentity from "./AudioCache";
import type { AudioData, TTSModelOptions } from "../models/tts-model";

const options = {
  modelProvider: "openai" as const,
  model: "example-model",
  voice: "example-voice",
};
const received: AudioData = {
  data: new Uint8Array([0xff, 0xfb, 0x90, 0x01]).buffer,
  format: "mp3",
};

const loaders: ChunkLoader[] = [];

afterEach(() => {
  for (const loader of loaders) loader.destroy();
  loaders.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function makeSystem(renderOptions: TTSModelOptions = options) {
  const storage = {
    getAudio: vi.fn().mockResolvedValue(null),
    saveAudio: vi.fn().mockRejectedValue(new Error("test-private-path")),
  };
  const ttsModel = {
    call: vi.fn().mockResolvedValue(received),
    convertToOptions: vi.fn().mockReturnValue(renderOptions),
  };
  const system = {
    config: { backgroundLoaderIntervalMillis: 1000 },
    settings: { modelProvider: "openai" },
    audioStore: { activeText: null },
    storage,
    ttsModel,
  } as unknown as AudioSystem;
  const loader = new ChunkLoader({ system });
  loaders.push(loader);
  return { loader, storage, ttsModel, system };
}

describe("post-synthesis cache write failure safety", () => {
  it("computes one request audio identity for deduplication and safety", async () => {
    const { loader, storage, ttsModel } = makeSystem();
    storage.getAudio.mockResolvedValue(received);
    const hash = vi.spyOn(cacheIdentity, "hashAudioInputs");
    expect(await loader.load("Cached sentence", options)).toBe(received);
    expect(hash).toHaveBeenCalledExactlyOnceWith(
      "Cached sentence",
      options,
      "mp3",
    );
    expect(ttsModel.call).not.toHaveBeenCalled();
  });

  it("returns the canonical audio supplied by storage", async () => {
    const { loader, storage, ttsModel } = makeSystem();
    const stored = {
      data: new ArrayBuffer(8),
      format: "mp3" as const,
      verifiedCacheKey: "fixture",
    };
    storage.saveAudio.mockResolvedValue(stored);
    expect(await loader.load("Article sentence", options)).toBe(stored);
    expect(ttsModel.call).toHaveBeenCalledOnce();
  });

  it("fills preload slots without a polling timer and drops discarded work", async () => {
    vi.useFakeTimers();
    const { loader, storage, system, ttsModel } = makeSystem();
    const chunks = Array.from({ length: 6 }, (_, index) => ({
      text: `Sentence ${index}`,
    }));
    Object.assign(system.audioStore, {
      activeText: { position: 0, audio: { id: "reading", chunks } },
    });
    const releases: Array<() => void> = [];
    storage.getAudio.mockImplementation(
      () =>
        new Promise<AudioData>((resolve) => {
          releases.push(() => resolve(received));
        }),
    );
    for (const [index, chunk] of chunks.entries())
      loader.preload(chunk.text, options, index);
    expect(storage.getAudio).toHaveBeenCalledTimes(3);
    // Pending requests require neither a queue poll nor an expiry timer.
    expect(vi.getTimerCount()).toBe(0);
    releases[0]();
    await vi.advanceTimersByTimeAsync(0);
    expect(storage.getAudio).toHaveBeenCalledTimes(4);
    loader.discardPendingPreloads();
    for (const release of releases.slice(1)) release();
    await vi.advanceTimersByTimeAsync(0);
    expect(storage.getAudio).toHaveBeenCalledTimes(4);
    expect(ttsModel.call).not.toHaveBeenCalled();
    loader.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not run cache maintenance while idle", async () => {
    vi.useFakeTimers();
    const { loader, storage } = makeSystem();
    storage.getAudio.mockResolvedValue(received);
    expect(vi.getTimerCount()).toBe(0);
    await loader.load("Cached sentence", options);
    expect(vi.getTimerCount()).toBe(1);
    loader.uncache("Cached sentence");
    expect(vi.getTimerCount()).toBe(0);
    await loader.load("Another sentence", options);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(65_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps in-flight audio until completion and expires it at its deadline", async () => {
    vi.useFakeTimers();
    const { loader, storage } = makeSystem();
    let release!: () => void;
    storage.getAudio.mockImplementation(
      () =>
        new Promise<AudioData>((resolve) => {
          release = () => resolve(received);
        }),
    );
    const first = loader.load("Slow sentence", options);
    await vi.advanceTimersByTimeAsync(120_000);
    const second = loader.load("Slow sentence", options);
    expect(storage.getAudio).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    release();
    await Promise.all([first, second]);
    expect(vi.getTimerCount()).toBe(1);
    storage.getAudio.mockResolvedValue(received);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(storage.getAudio).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.getTimerCount()).toBe(0);
    await loader.load("Slow sentence", options);
    expect(storage.getAudio).toHaveBeenCalledTimes(2);
  });

  it("keeps temporary provider audio in memory and regenerates after eviction", async () => {
    const temporary = { ...options, audioPersistence: "temporary" as const };
    const { loader, storage, ttsModel } = makeSystem(temporary);
    expect(await loader.load("Local speech", temporary)).toEqual(received);
    expect(await loader.load("Local speech", temporary)).toEqual(received);
    expect(ttsModel.call).toHaveBeenCalledOnce();
    expect(storage.saveAudio).not.toHaveBeenCalled();
    loader.uncache("Local speech");
    expect(await loader.load("Local speech", temporary)).toEqual(received);
    expect(ttsModel.call).toHaveBeenCalledTimes(2);
    expect(storage.saveAudio).not.toHaveBeenCalled();
  });
  it("plays already-received audio without retrying the paid generation", async () => {
    const warning = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    const { loader, storage, ttsModel } = makeSystem();
    const audio = await loader.load("Hello there", options);
    expect(audio).toEqual(received);
    expect(ttsModel.call).toHaveBeenCalledTimes(1);
    expect(storage.saveAudio).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledWith(
      expect.stringContaining("NOT saved"),
      "Error",
    );
    // A second playback in the same session reuses the received audio.
    expect(await loader.load("Hello there", options)).toEqual(received);
    expect(ttsModel.call).toHaveBeenCalledTimes(1);
  });

  it("fails closed instead of rebilling after its in-memory copy expires", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { loader, ttsModel } = makeSystem();
    await loader.load("Hello there", options);
    await vi.advanceTimersByTimeAsync(65_000);
    await expect(loader.load("Hello there", options)).rejects.toThrow(
      "automatic regeneration is blocked",
    );
    expect(ttsModel.call).toHaveBeenCalledTimes(1);
  });

  it("accepts a healthy storage hit after a failed save without synthesizing again", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { loader, storage, ttsModel } = makeSystem();
    await loader.load("Hello there", options);
    storage.getAudio.mockResolvedValue(received);
    await vi.advanceTimersByTimeAsync(65_000);
    expect(await loader.load("Hello there", options)).toEqual(received);
    expect(ttsModel.call).toHaveBeenCalledTimes(1);
    expect(storage.saveAudio).toHaveBeenCalledTimes(1);
  });
});
