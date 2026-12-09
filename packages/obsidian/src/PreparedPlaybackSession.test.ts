import { afterEach, describe, expect, it, vi } from "vitest";
import { PreparedPlaybackSession } from "./PreparedPlaybackSession";
import type { PreparedWav } from "./PreparedWav";

const prepared: PreparedWav = {
  wav: new ArrayBuffer(44),
  sampleRate: 8000,
  channels: 1,
  duration: 2,
  chunks: [
    { startFrame: 0, endFrame: 8000 },
    { startFrame: 8000, endFrame: 16000 },
  ],
};

function fixture() {
  const audio = document.createElement("audio");
  const pause = vi.spyOn(audio, "pause").mockImplementation(() => undefined);
  const load = vi.spyOn(audio, "load").mockImplementation(() => undefined);
  Object.defineProperty(audio, "duration", {
    configurable: true,
    value: 2,
  });
  const create = vi.fn(() => "blob:prepared-test");
  const revoke = vi.fn();
  const original = globalThis.URL;
  class TestURL extends original {
    static createObjectURL = create;
    static revokeObjectURL = revoke;
  }
  vi.stubGlobal("URL", TestURL);
  const changed = vi.fn();
  const session = new PreparedPlaybackSession(audio, prepared, changed);
  return { audio, pause, load, create, revoke, changed, session };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("prepared playback session", () => {
  it("loads one finite resource without autoplay and maps native seeks", () => {
    const { audio, create, session } = fixture();
    const play = vi.spyOn(audio, "play");
    try {
      session.attach(1.4);
      expect(create).toHaveBeenCalledOnce();
      expect(audio.src).toBe("blob:prepared-test");
      expect(audio.playbackRate).toBe(1.4);
      expect(play).not.toHaveBeenCalled();
      audio.dispatchEvent(new Event("loadedmetadata"));
      audio.currentTime = 1;
      audio.dispatchEvent(new Event("seeked"));
      expect(session.position).toBe(1);
      expect(session.message).toBe("Chunk 2 of 2");
      expect(session.diagnostics()).toMatchObject({
        engine: "prepared-experimental",
        currentTime: 1,
        position: 1,
      });
    } finally {
      session.close();
    }
  });

  it("presents the final sentence and total when native completion rounds the clock down", () => {
    const { audio, session } = fixture();
    try {
      session.attach(1);
      audio.dispatchEvent(new Event("loadedmetadata"));
      audio.currentTime = 1.99;
      Object.defineProperty(audio, "ended", { value: true });
      audio.dispatchEvent(new Event("ended"));
      expect(session.presentation).toMatchObject({
        phase: "finished",
        position: 1,
        elapsed: 2,
        duration: 2,
      });
    } finally {
      session.close();
    }
  });

  it("honors an explicit play only after validating and restoring position", async () => {
    const { audio, session } = fixture();
    const play = vi.spyOn(audio, "play").mockResolvedValue();
    try {
      session.attach(1, 1);
      await session.requestPlay();
      expect(play).not.toHaveBeenCalled();
      audio.dispatchEvent(new Event("loadedmetadata"));
      expect(audio.currentTime).toBe(1);
      await session.requestPlay();
      expect(play).toHaveBeenCalledOnce();
    } finally {
      session.close();
    }
  });

  it("keeps native Play available when the host rejects a delayed request", async () => {
    const { audio, session } = fixture();
    const play = vi
      .spyOn(audio, "play")
      .mockRejectedValue(
        new DOMException("Gesture required", "NotAllowedError"),
      );
    try {
      session.attach(1);
      audio.dispatchEvent(new Event("loadedmetadata"));
      await session.requestPlay();
      audio.dispatchEvent(new Event("timeupdate"));
      expect(session.isReady).toBe(true);
      expect(session.message).toBe("Press Play to start prepared audio.");
      expect(play).toHaveBeenCalledOnce();
      audio.dispatchEvent(new Event("playing"));
      expect(session.message).toBe("Chunk 1 of 2");
    } finally {
      session.close();
    }
  });

  it("restores a sentence but checkpoints only after playback", () => {
    const { audio, session } = fixture();
    try {
      session.attach(1, 1);
      audio.dispatchEvent(new Event("loadedmetadata"));
      expect(audio.currentTime).toBe(1);
      audio.currentTime = 0.999;
      audio.dispatchEvent(new Event("seeked"));
      expect(session.position).toBe(1);
      expect(session.checkpointPosition).toBeUndefined();
      audio.dispatchEvent(new Event("playing"));
      expect(session.checkpointPosition).toBe(1);
      audio.currentTime = 0;
      audio.dispatchEvent(new Event("seeked"));
      expect(session.checkpointPosition).toBe(0);
    } finally {
      session.close();
    }
  });

  it("can pause before committing a final checkpoint", () => {
    const { audio, pause, session } = fixture();
    try {
      session.attach(1, 1);
      audio.dispatchEvent(new Event("loadedmetadata"));
      audio.dispatchEvent(new Event("playing"));
      session.pause();
      expect(pause).toHaveBeenCalledOnce();
      expect(session.checkpointPosition).toBe(1);
    } finally {
      session.close();
    }
  });

  it("rejects a mismatched native duration", () => {
    const { audio, pause, session } = fixture();
    try {
      session.attach(1);
      Object.defineProperty(audio, "duration", { value: 3 });
      audio.dispatchEvent(new Event("loadedmetadata"));
      expect(pause).toHaveBeenCalled();
      expect(session.message).toContain("does not match");
    } finally {
      session.close();
    }
  });

  it("releases the source and ignores events after closing", () => {
    const { audio, changed, pause, load, revoke, session } = fixture();
    session.attach(1);
    session.close();
    session.close();
    expect(pause).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith("blob:prepared-test");
    expect(revoke).toHaveBeenCalledOnce();
    expect(audio.hasAttribute("src")).toBe(false);
    changed.mockClear();
    audio.dispatchEvent(new Event("seeked"));
    expect(changed).not.toHaveBeenCalled();
    expect(() => session.attach(1)).toThrow("not reusable");
  });
});
