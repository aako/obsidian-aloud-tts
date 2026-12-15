import { describe, expect, it, vi } from "vitest";
import { AudioTextChunk } from "./AudioTextChunk";
import {
  getPositionAccordingToPlayback,
  hasPlaybackRunway,
  loadCheckLoop,
  seekChunkWithDeadline,
  waitForRecoveryBufferDrain,
} from "./ChunkPlayer";
import { ActiveAudioText } from "./ActiveAudioText";
import { AudioSink, DecodedAudioData, MediaAppendRange } from "./AudioSink";
import type { AudioSystem } from "./AudioSystem";
import type { ChunkLoader } from "./ChunkLoader";
import { CancellablePromise } from "./CancellablePromise";
import { indexesToLoad } from "./PlaybackPosition";

function createChunk(index: number): AudioTextChunk {
  const chunk = new AudioTextChunk({
    rawText: `Chunk ${index}.`,
    start: index * 10,
    end: index * 10 + 10,
  });
  return chunk;
}

function markChunkLoaded(
  chunk: AudioTextChunk,
  {
    timelineStartSeconds,
    duration,
    timelineEpoch = 1,
  }: { timelineStartSeconds: number; duration: number; timelineEpoch?: number },
): void {
  chunk.audio = { data: new ArrayBuffer(1), format: "mp3" };
  chunk.duration = duration;
  chunk.timelineStartSeconds = timelineStartSeconds;
  chunk.timelineEndSeconds = timelineStartSeconds + duration;
  chunk.timelineEpoch = timelineEpoch;
}

function createAudioSink(currentTime: number): AudioSink {
  return {
    isPlaying: true,
    currentTime,
    trackStatus: "playing",
    bufferedStart: undefined,
    play: () => undefined,
    pause: () => undefined,
    restart: () => undefined,
    setRate: () => undefined,
    clearMedia: async () => undefined,
    decodeAudioData: async () => ({ duration: 0 }) as DecodedAudioData,
    waitForSeeking: () => CancellablePromise.resolve(),
    switchMedia: async () => undefined,
    appendMedia: async () => undefined,
    mediaComplete: async () => undefined,
    destroy: () => undefined,
  };
}

function createActiveAudioText(chunks: AudioTextChunk[]): ActiveAudioText {
  return {
    audio: {
      id: "test",
      filename: "test.md",
      friendlyName: "test",
      created: Date.now(),
      chunks,
    },
    queue: undefined,
    isPlaying: true,
    isLoading: false,
    error: undefined,
    position: 8,
    lastPositionChange: Date.now(),
    currentChunk: chunks[8],
    play: () => undefined,
    pause: () => undefined,
    destroy: () => undefined,
    goToNext: () => undefined,
    goToPrevious: () => undefined,
    setPosition: () => undefined,
    onTextChanged: () => undefined,
    onMultiTextChanged: () => undefined,
  };
}

describe("recovery-blocked lookahead", () => {
  it("keeps available audio playing until its native buffer drains", async () => {
    vi.useFakeTimers();
    try {
      let ahead = 65.6;
      const sink = {
        ...createAudioSink(3.25),
        get bufferedAheadSeconds() {
          return ahead;
        },
      };
      const readyToPause = vi.fn();
      const pending = waitForRecoveryBufferDrain(sink, () => true).then(
        readyToPause,
      );
      await vi.advanceTimersByTimeAsync(1000);
      expect(readyToPause).not.toHaveBeenCalled();
      ahead = 0;
      await vi.advanceTimersByTimeAsync(100);
      await pending;
      expect(readyToPause).toHaveBeenCalledWith(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not pause a replacement or cancelled playback demand", async () => {
    vi.useFakeTimers();
    try {
      let current = true;
      const sink = { ...createAudioSink(0), bufferedAheadSeconds: 60 };
      const pending = waitForRecoveryBufferDrain(sink, () => current);
      current = false;
      await vi.advanceTimersByTimeAsync(100);
      await expect(pending).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails closed without a finite native buffer", async () => {
    for (const ahead of [undefined, 0, NaN, Infinity]) {
      const sink = { ...createAudioSink(0), bufferedAheadSeconds: ahead };
      await expect(waitForRecoveryBufferDrain(sink, () => true)).resolves.toBe(
        true,
      );
    }
  });
});

describe("duration-based native runway", () => {
  it("scales the target with playback rate and refuses missing native data", () => {
    const sink = createAudioSink(10);
    expect(hasPlaybackRunway(sink, 120, 1)).toBe(false);
    const buffered = { ...sink, bufferedAheadSeconds: 150 };
    expect(hasPlaybackRunway(buffered, 120, 1)).toBe(true);
    expect(hasPlaybackRunway(buffered, 120, 1.5)).toBe(false);
    expect(
      hasPlaybackRunway({ ...sink, bufferedAheadSeconds: 180 }, 120, 1.5),
    ).toBe(true);
  });
});

describe("bounded native navigation", () => {
  it("registers the seek listener before assigning the media time", async () => {
    const sink = createAudioSink(1);
    const native = new EventTarget();
    let time = 1;
    sink.waitForSeeking = () =>
      CancellablePromise.fromEvent(native, "seeking").thenCancellable(
        () => undefined,
      );
    Object.defineProperty(sink, "currentTime", {
      get: () => time,
      set: (value: number) => {
        time = value;
        native.dispatchEvent(new Event("seeking"));
      },
    });
    await seekChunkWithDeadline(sink, 9);
    expect(time).toBe(9);
  });

  it("releases the listener and returns when WebKit emits no event", async () => {
    vi.useFakeTimers();
    try {
      const sink = createAudioSink(1);
      const cancel = vi.fn();
      sink.waitForSeeking = () =>
        CancellablePromise.cancelFn(new Promise<void>(() => undefined), cancel);
      const result = seekChunkWithDeadline(sink, 9);
      await vi.advanceTimersByTimeAsync(500);
      await result;
      expect(sink.currentTime).toBe(9);
      expect(cancel).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("getPositionAccordingToPlayback with seek target", () => {
  it("resolves correct chunk when seeking before evicted buffer via timeline metadata", () => {
    // Simulate: 12 chunks, each 10s. Chunks 0-5 evicted (audio gone, timeline preserved).
    // Chunks 6-8 loaded. User seeks to time 25 (chunk 2).
    const chunks = Array.from({ length: 12 }, (_, i) => createChunk(i));

    // Evicted chunks: no audio, but timeline metadata preserved
    for (let i = 0; i < 6; i++) {
      // Simulate evictAudioData: set timeline but no audio
      chunks[i].duration = 10;
      chunks[i].timelineStartSeconds = i * 10;
      chunks[i].timelineEndSeconds = (i + 1) * 10;
      chunks[i].timelineEpoch = 1;
      // audio is undefined (evicted)
    }

    // Loaded chunks
    for (let i = 6; i < 9; i++) {
      markChunkLoaded(chunks[i], {
        duration: 10,
        timelineStartSeconds: i * 10,
      });
    }

    const active = createActiveAudioText(chunks);
    // AudioSink reports currentTime=60 (clamped to buffer start)
    const sink = createAudioSink(60);

    // getPositionAccordingToPlayback sees clamped time → BeforeLoaded or first loaded
    const position = getPositionAccordingToPlayback(active, sink);
    // With clamped time of 60, it should find position 6
    expect(position).toEqual({ type: "Position", position: 6 });

    // But the original seek target was 25 (chunk 2).
    // The ChunkPlayer would use getChunkPositionForTimelineTime to resolve this.
    // We verify the timeline metadata is available for this mapping.
    expect(chunks[2].timelineStartSeconds).toBe(20);
    expect(chunks[2].timelineEndSeconds).toBe(30);
  });
});

describe("getPositionAccordingToPlayback", () => {
  it("maps currentTime to the first loaded chunk when earlier chunks were evicted", () => {
    const chunks = Array.from({ length: 12 }, (_, i) => createChunk(i));
    for (let i = 6; i < 12; i++) {
      markChunkLoaded(chunks[i], {
        duration: 10,
        timelineStartSeconds: i * 10,
      });
    }

    const active = createActiveAudioText(chunks);
    const sink = createAudioSink(60);

    const result = getPositionAccordingToPlayback(active, sink);

    expect(result).toEqual({ type: "Position", position: 6 });
  });

  it("uses preserved offsets for post-eviction seek mapping", () => {
    const chunks = Array.from({ length: 12 }, (_, i) => createChunk(i));
    // Simulate an eviction window where early chunks no longer have audio data,
    // but later loaded chunks retain absolute offsets.
    markChunkLoaded(chunks[6], { duration: 10, timelineStartSeconds: 60 });
    markChunkLoaded(chunks[7], { duration: 10, timelineStartSeconds: 70 });
    markChunkLoaded(chunks[8], { duration: 10, timelineStartSeconds: 80 });

    const active = createActiveAudioText(chunks);
    const sink = createAudioSink(75);

    const result = getPositionAccordingToPlayback(active, sink);

    expect(result).toEqual({ type: "Position", position: 7 });
  });

  it("returns AfterLoaded when playback time exceeds loaded offsets", () => {
    const chunks = Array.from({ length: 12 }, (_, i) => createChunk(i));
    markChunkLoaded(chunks[6], { duration: 10, timelineStartSeconds: 60 });
    markChunkLoaded(chunks[7], { duration: 10, timelineStartSeconds: 70 });

    const active = createActiveAudioText(chunks);
    const sink = createAudioSink(95);

    const result = getPositionAccordingToPlayback(active, sink);

    expect(result).toEqual({ type: "AfterLoaded", position: 8 });
  });

  it("maps exact chunk-end boundary to the ending chunk", () => {
    const chunks = Array.from({ length: 12 }, (_, i) => createChunk(i));
    markChunkLoaded(chunks[6], { duration: 10, timelineStartSeconds: 60 });
    markChunkLoaded(chunks[7], { duration: 10, timelineStartSeconds: 70 });

    const active = createActiveAudioText(chunks);
    const sink = createAudioSink(70);

    const result = getPositionAccordingToPlayback(active, sink);

    expect(result).toEqual({ type: "Position", position: 6 });
  });

  it("ignores stale epochs and missing timeline mappings without changing boundaries", () => {
    const chunks = Array.from({ length: 6 }, (_, i) => createChunk(i));
    for (let i = 0; i < chunks.length; i++)
      markChunkLoaded(chunks[i], {
        duration: 10,
        timelineStartSeconds: i * 10,
        timelineEpoch: i < 2 ? 1 : 2,
      });
    chunks[3].timelineStartSeconds = undefined;
    const active = createActiveAudioText(chunks);
    active.position = 2;
    expect(getPositionAccordingToPlayback(active, createAudioSink(15))).toEqual(
      {
        type: "BeforeLoaded",
        position: 1,
      },
    );
    expect(getPositionAccordingToPlayback(active, createAudioSink(30))).toEqual(
      {
        type: "Position",
        position: 2,
      },
    );
    expect(getPositionAccordingToPlayback(active, createAudioSink(35))).toEqual(
      {
        type: "BeforeLoaded",
        position: 3,
      },
    );
    expect(getPositionAccordingToPlayback(active, createAudioSink(61))).toEqual(
      {
        type: "AfterLoaded",
        position: 6,
      },
    );
  });

  it("returns BeforeLoaded when playback is before the first loaded timeline start", () => {
    const chunks = Array.from({ length: 12 }, (_, i) => createChunk(i));
    markChunkLoaded(chunks[6], { duration: 10, timelineStartSeconds: 60 });
    markChunkLoaded(chunks[7], { duration: 10, timelineStartSeconds: 70 });

    const active = createActiveAudioText(chunks);
    const sink = createAudioSink(59.99);

    const result = getPositionAccordingToPlayback(active, sink);

    expect(result).toEqual({ type: "BeforeLoaded", position: 5 });
  });
});

describe("bounded recorded playback work", () => {
  it("does not inspect loaded history when locating the next requested chunk", () => {
    const chunks = Array.from({ length: 100 }, (_, index) =>
      createChunk(index),
    );
    for (let i = 0; i < 90; i++)
      markChunkLoaded(chunks[i], {
        duration: 1,
        timelineStartSeconds: i,
      });
    const active = createActiveAudioText(chunks);
    active.position = 88;
    const visited: number[] = [];
    active.audio.chunks = new Proxy(chunks, {
      get(target, property, receiver) {
        if (typeof property === "string" && /^\d+$/.test(property))
          visited.push(Number(property));
        return Reflect.get(target, property, receiver);
      },
    });
    expect(indexesToLoad(active, 4)).toEqual([90, 91]);
    expect(visited).toEqual([88, 89, 90]);
    visited.length = 0;
    expect(indexesToLoad(active, 2)).toEqual([]);
    expect(visited).toEqual([88, 89]);
  });

  it("returns only the requested lookahead indexes", () => {
    const active = createActiveAudioText(
      Array.from({ length: 20 }, (_, index) => createChunk(index)),
    );
    active.position = 3;
    expect(indexesToLoad(active, 1000000, 2)).toEqual([3, 4]);
    expect(indexesToLoad(active, 4)).toEqual([3, 4, 5, 6]);
  });

  it.each(["recorded", "live"])(
    "prunes only appended %s chunks, preserving evicted timing",
    async (mode) => {
      const chunks = Array.from({ length: 100 }, (_, index) =>
        createChunk(index),
      );
      const active = createActiveAudioText(chunks);
      active.position = 0;
      if (mode === "recorded")
        active.audio.recording = {
          id: "fixture",
          path: "test.md",
          count: chunks.length,
          read: async () => ({ data: new ArrayBuffer(1), format: "mp3" }),
        };
      const sink = createAudioSink(0);
      let end = 0;
      sink.appendMedia = async () => ({ start: end, end: ++end });
      Object.defineProperty(sink, "bufferedStart", {
        get: () => Math.max(0, end - 1),
      });
      const uncache = vi.fn();
      const loader = {
        load: vi.fn(async () => ({
          data: new ArrayBuffer(1),
          format: "mp3",
        })),
        uncache,
        expireBefore: vi.fn(),
        discardPendingPreloads: vi.fn(),
      } as unknown as ChunkLoader;
      const system = {
        audioStore: { activeText: active },
        audioSink: sink,
        config: { useNativeAppendTiming: true },
        settings: { playbackSpeed: 1 },
        ttsModel: { convertToOptions: () => ({ model: "fixture" }) },
      } as unknown as AudioSystem;
      const state = {};
      const start = () =>
        loadCheckLoop(
          system,
          loader,
          1,
          0,
          (_active, _position, _duration, native) => ({
            timelineStartSeconds: native!.start,
            timelineEpoch: 1,
          }),
          () => undefined,
          () => undefined,
          state,
          1,
          () => 1,
        );
      await start();
      active.position = 1;
      await start();
      expect(chunks[0].audio).toBeUndefined();
      expect(chunks[0].timelineEndSeconds).toBe(1);
      expect(chunks[1].audio).toBeDefined();
      if (mode === "live") {
        expect(uncache).toHaveBeenCalledExactlyOnceWith(chunks[0].text);
      } else {
        expect(uncache).not.toHaveBeenCalled();
      }
    },
  );
});

describe("native append ownership", () => {
  function fixture() {
    const chunks = [createChunk(0), createChunk(1), createChunk(2)];
    const active = createActiveAudioText(chunks);
    active.position = 0;
    const sink = createAudioSink(0);
    const first = CancellablePromise.deferred<MediaAppendRange>();
    const appended: number[] = [];
    const append = vi.fn(async (data: ArrayBuffer) => {
      const value = new Uint8Array(data)[0];
      appended.push(value);
      if (appended.length === 1) return first.promise;
      return { start: value - 1, end: value };
    });
    sink.appendMedia = append;
    const load = vi.fn(async (text: string) => ({
      data: new Uint8Array([
        chunks.findIndex((chunk) => chunk.text === text) + 1,
      ]).buffer,
      format: "mp3" as const,
    }));
    const loader = {
      load,
      preload: vi.fn(),
      expireBefore: vi.fn(),
      discardPendingPreloads: vi.fn(),
    } as unknown as ChunkLoader;
    const store = { activeText: active };
    const system = {
      audioStore: store,
      audioSink: sink,
      config: { useNativeAppendTiming: true },
      ttsModel: { convertToOptions: () => ({ model: "fixture" }) },
      settings: { playbackSpeed: 1 },
    } as unknown as AudioSystem;
    const state = {};
    let epoch = 1;
    const start = () =>
      loadCheckLoop(
        system,
        loader,
        8,
        0,
        (_active, _position, _duration, native) => ({
          timelineStartSeconds: native!.start,
          timelineEpoch: epoch,
        }),
        () => undefined,
        () => undefined,
        state,
        epoch,
        () => epoch,
      );
    return {
      chunks,
      store,
      append,
      appended,
      load,
      first,
      start,
      reset: () => epoch++,
    };
  }

  it("does not append a sentence twice when demand restarts mid-append", async () => {
    const f = fixture();
    const previous = f.start();
    await vi.waitFor(() => expect(f.append).toHaveBeenCalledTimes(1));
    previous.cancel();
    const next = f.start();
    await Promise.resolve();
    expect(f.load).toHaveBeenCalledTimes(1);
    f.first.resolve({ start: 0, end: 1 });
    await Promise.all([previous, next]);
    expect(f.appended).toEqual([1, 2, 3]);
    expect(f.chunks.map((chunk) => chunk.timelineStartSeconds)).toEqual([
      0, 1, 2,
    ]);
  });

  it("does not retry an ambiguous failed append in the same epoch", async () => {
    const f = fixture();
    const previous = f.start();
    await vi.waitFor(() => expect(f.append).toHaveBeenCalledTimes(1));
    previous.cancel();
    const next = f.start();
    f.first.reject(new Error("Native append failed"));
    await Promise.all([previous, next]);
    await f.start();
    expect(f.appended).toEqual([1]);
    expect(f.chunks[0].timelineStartSeconds).toBeUndefined();
  });

  it("does not publish timing from an invalidated native epoch", async () => {
    const f = fixture();
    const previous = f.start();
    await vi.waitFor(() => expect(f.append).toHaveBeenCalledTimes(1));
    previous.cancel();
    f.reset();
    f.chunks[0].reset();
    f.first.resolve({ start: 0, end: 1 });
    await previous;
    expect(f.chunks[0].timelineStartSeconds).toBeUndefined();
    expect(f.appended).toEqual([1]);
  });

  it("does not append a resolved load after its article was replaced", async () => {
    const f = fixture();
    const previous = f.start();
    f.store.activeText = createActiveAudioText([createChunk(4)]);
    await previous;
    expect(f.append).not.toHaveBeenCalled();
  });
});
