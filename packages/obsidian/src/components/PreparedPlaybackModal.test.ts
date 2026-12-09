import * as mobx from "mobx";
import type { App } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ArticleCache, ArticleJob } from "../ArticleCache";
import type { PreparedWav } from "../PreparedWav";
import { PreparedPlaybackModal } from "./PreparedPlaybackModal";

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
  const job = {} as ArticleJob;
  const original = { position: 0, pause: vi.fn() };
  const store = mobx.observable(
    {
      activeText: original as typeof original | null,
      exportProgress: null,
      closePlayer: vi.fn(() => {
        mobx.runInAction(() => {
          store.activeText = null;
        });
      }),
    },
    { activeText: mobx.observable.ref, closePlayer: false },
  );
  let finish: (value: PreparedWav) => void = () => undefined;
  let fail: (reason: Error) => void = () => undefined;
  const pending = new Promise<PreparedWav>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  const manager = {
    isBusy: false,
    system: { audioStore: store, settings: { playbackSpeed: 1 } },
    completedJobForActiveReading: () => job,
    prepareCachedWav: vi.fn(() => pending),
  } as unknown as ArticleCache;
  const save = vi.fn(async (_position: number) => undefined);
  const released = vi.fn();
  const modal = new PreparedPlaybackModal(
    {} as App,
    manager,
    job,
    released,
    "wav",
    0,
    save,
  );
  const root = document.createElement("div");
  Object.assign(root, {
    createEl: (tag: string, options?: { text?: string }) => {
      const element = document.createElement(tag);
      if (options?.text) element.textContent = options.text;
      root.appendChild(element);
      return element;
    },
    empty: () => root.replaceChildren(),
  });
  Object.assign(modal, { contentEl: root });
  vi.spyOn(modal, "close").mockImplementation(() => modal.onClose());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(
    () => undefined,
  );
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(
    () => undefined,
  );
  const originalURL = globalThis.URL;
  class TestURL extends originalURL {
    static createObjectURL = vi.fn(() => "blob:prepared-test");
    static revokeObjectURL = vi.fn();
  }
  vi.stubGlobal("URL", TestURL);
  modal.onOpen();
  const audio = root.querySelector("audio")!;
  Object.defineProperty(audio, "duration", { configurable: true, value: 2 });
  const done = Array.from(root.querySelectorAll("button")).find(
    (button) => button.textContent === "Close and Return to Stable",
  )!;
  return { store, modal, root, finish, fail, audio, done, save, released };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("prepared player handoff", () => {
  it("keeps stable playback intact if preparation fails", async () => {
    const f = fixture();
    try {
      f.fail(new Error("Cached audio unavailable"));
      await vi.waitFor(() => {
        expect(f.root.textContent).toContain("Cached audio unavailable");
      });
      expect(f.store.activeText).not.toBeNull();
      expect(f.store.closePlayer).not.toHaveBeenCalled();
      expect(f.store.activeText?.pause).not.toHaveBeenCalled();
      expect(f.save).not.toHaveBeenCalled();
    } finally {
      f.modal.onClose();
    }
  });

  it("does not retire stable after cancelling preparation", async () => {
    const f = fixture();
    f.modal.onClose();
    f.finish(prepared);
    await Promise.resolve();
    expect(f.store.closePlayer).not.toHaveBeenCalled();
    expect(f.released).toHaveBeenCalledOnce();
  });

  it("keeps stable playback until native metadata validates", async () => {
    const f = fixture();
    try {
      f.finish(prepared);
      await vi.waitFor(() => {
        expect(f.audio.getAttribute("src")).toBe("blob:prepared-test");
      });
      expect(f.store.closePlayer).not.toHaveBeenCalled();
      expect(f.audio.hidden).toBe(true);
      Object.defineProperty(f.audio, "duration", { value: 3 });
      f.audio.dispatchEvent(new Event("loadedmetadata"));
      expect(f.root.textContent).toContain("Native duration does not match");
      expect(f.store.closePlayer).not.toHaveBeenCalled();
      expect(f.store.activeText?.pause).not.toHaveBeenCalled();
      expect(f.audio.hidden).toBe(true);
      expect(f.save).not.toHaveBeenCalled();
    } finally {
      f.modal.onClose();
    }
  });

  it("keeps stable playback if native media loading fails", async () => {
    const f = fixture();
    try {
      f.finish(prepared);
      await vi.waitFor(() => {
        expect(f.audio.getAttribute("src")).toBe("blob:prepared-test");
      });
      f.audio.dispatchEvent(new Event("error"));
      expect(f.root.textContent).toContain("could not read");
      expect(f.store.closePlayer).not.toHaveBeenCalled();
      expect(f.audio.hidden).toBe(true);
    } finally {
      f.modal.onClose();
    }
  });

  it("cancels a pending native handoff without retiring stable", async () => {
    const f = fixture();
    f.finish(prepared);
    await vi.waitFor(() => {
      expect(f.audio.getAttribute("src")).toBe("blob:prepared-test");
    });
    f.modal.onClose();
    f.audio.dispatchEvent(new Event("loadedmetadata"));
    expect(f.store.closePlayer).not.toHaveBeenCalled();
    expect(f.released).toHaveBeenCalledOnce();
  });

  it("uses the latest sentence and waits for a successful final bookmark", async () => {
    const f = fixture();
    try {
      f.finish(prepared);
      await vi.waitFor(() => {
        expect(f.audio.getAttribute("src")).toBe("blob:prepared-test");
      });
      expect(f.store.closePlayer).not.toHaveBeenCalled();
      mobx.runInAction(() => {
        f.store.activeText!.position = 1;
      });
      f.audio.dispatchEvent(new Event("loadedmetadata"));
      expect(f.store.closePlayer).toHaveBeenCalledOnce();
      expect(f.audio.hidden).toBe(false);
      expect(f.audio.currentTime).toBe(1);
      f.audio.dispatchEvent(new Event("playing"));
      expect(f.save).toHaveBeenCalledWith(1);
      f.save.mockRejectedValueOnce(new Error("Write failed"));
      f.done.click();
      await vi.waitFor(() => {
        expect(f.root.textContent).toContain("Could not save the final");
      });
      expect(f.released).not.toHaveBeenCalled();
      f.done.click();
      await vi.waitFor(() => {
        expect(f.released).toHaveBeenCalledOnce();
      });
      expect(f.save).toHaveBeenLastCalledWith(1);
    } finally {
      f.modal.onClose();
    }
  });
});
