import { afterEach, describe, expect, it, vi } from "vitest";
import type { AudioSystem } from "./AudioSystem";
import { ChunkLoader } from "./ChunkLoader";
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

function makeSystem(
  renderOptions: TTSModelOptions = options,
  recording = false,
) {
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
  const loader = new ChunkLoader({ system, recording });
  loaders.push(loader);
  return { loader, storage, ttsModel };
}

describe("post-synthesis cache write failure safety", () => {
  it("requests permanent-first storage only for article rendering", async () => {
    const { loader, storage } = makeSystem(options, true);
    storage.saveAudio.mockResolvedValue(undefined);
    await loader.load("Article sentence", options);
    expect(storage.saveAudio).toHaveBeenCalledWith(
      "Article sentence",
      options,
      received,
      true,
    );
    const live = makeSystem();
    live.storage.saveAudio.mockResolvedValue(undefined);
    await live.loader.load("Live sentence", options);
    expect(live.storage.saveAudio).toHaveBeenCalledWith(
      "Live sentence",
      options,
      received,
    );
  });

  it("returns the canonical audio supplied by the recording store", async () => {
    const { loader, storage, ttsModel } = makeSystem(options, true);
    const stored = {
      data: new ArrayBuffer(8),
      format: "mp3" as const,
      verifiedCacheKey: "fixture",
    };
    storage.saveAudio.mockResolvedValue(stored);
    expect(await loader.load("Article sentence", options)).toBe(stored);
    expect(ttsModel.call).toHaveBeenCalledOnce();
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
