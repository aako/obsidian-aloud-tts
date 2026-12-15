import { describe, it, expect, vi } from "vitest";
import { configurableAudioCache, obsidianFileVault } from "./ObsidianPlayer";
import { createTestSettingsStore } from "./test-utils";
import { IndexedDBAudioStorage } from "open-tts/browser";

// Mock dependencies
vi.mock("open-tts/browser", () => ({
  IndexedDBAudioStorage: vi.fn(() => ({
    getAudio: vi.fn(),
    saveAudio: vi.fn(),
    expire: vi.fn().mockResolvedValue(undefined),
    ready: vi.fn(() => Promise.resolve()),
  })),
}));

vi.mock("obsidian", () => ({
  App: vi.fn(),
  normalizePath: vi.fn((path: string) => path),
}));

describe("ObsidianPlayer", () => {
  describe("configurableAudioCache", () => {
    it("should create cache without crashing", async () => {
      const mockApp = {} as any;
      const settingsStore = await createTestSettingsStore();

      const cache = configurableAudioCache(mockApp, settingsStore);

      expect(cache).toBeDefined();
      expect(typeof cache.getAudio).toBe("function");
      expect(typeof cache.destroy).toBe("function");
    });

    it("should have destroy method", async () => {
      const mockApp = {} as any;
      const settingsStore = await createTestSettingsStore();

      const cache = configurableAudioCache(mockApp, settingsStore);

      // Should not crash when calling destroy
      expect(() => cache.destroy()).not.toThrow();
    });
  });

  describe("shared playback cache", () => {
    it("does not persist temporary playback or consult legacy disk caches", async () => {
      const settingsStore = await createTestSettingsStore();
      await settingsStore.updateSettings({ cacheType: "vault" });
      const exists = vi.fn(async () => false);
      const writeBinary = vi.fn();
      const app = { vault: { adapter: { exists, writeBinary } } } as any;
      const audio = {
        data: new ArrayBuffer(4),
        format: "mp3" as const,
      };
      const persistent = {
        getAudio: vi.fn().mockResolvedValue(null),
        saveAudio: vi.fn(),
      };
      const cache = configurableAudioCache(
        app,
        settingsStore,
        persistent as any,
      );
      const local = { model: "local", audioPersistence: "temporary" as const };
      try {
        expect(await cache.getAudio("Hello", local, "mp3")).toBeNull();
        await cache.saveAudio("Hello", local, audio);
        expect(exists).not.toHaveBeenCalled();
        expect(writeBinary).not.toHaveBeenCalled();
        expect(persistent.saveAudio).not.toHaveBeenCalled();
        persistent.getAudio.mockResolvedValue(audio);
        expect(await cache.getAudio("Hello", local, "mp3")).toEqual(audio);
      } finally {
        await cache.destroy();
      }
    });

    it("retains recovery audio during automatic expiration", async () => {
      const settingsStore = await createTestSettingsStore();
      await settingsStore.updateSettings({ cacheType: "local" });
      const open = vi.mocked(IndexedDBAudioStorage);
      open.mockClear();
      const cache = configurableAudioCache({} as any, settingsStore, {} as any);
      try {
        expect(cache.automaticExpiry).toBe(false);
        await cache.expire(604_800_000);
        expect(open).not.toHaveBeenCalled();
        await cache.expire(0);
        expect(open).toHaveBeenCalledExactlyOnceWith(false);
      } finally {
        await cache.destroy();
      }
    });

    it("does not open IndexedDB for successful permanent reads or writes", async () => {
      const settingsStore = await createTestSettingsStore();
      await settingsStore.updateSettings({ cacheType: "local" });
      const open = vi.mocked(IndexedDBAudioStorage);
      open.mockClear();
      const audio = { data: new ArrayBuffer(4), format: "mp3" as const };
      const persistent = {
        getAudio: vi.fn().mockResolvedValue(audio),
        saveAudio: vi.fn().mockResolvedValue(audio),
      };
      const cache = configurableAudioCache(
        {} as any,
        settingsStore,
        persistent as any,
      );
      try {
        const options = { model: "fixture" };
        expect(await cache.getAudio("Sentence.", options, "mp3")).toBe(audio);
        expect(await cache.saveAudio("Sentence.", options, audio)).toBe(audio);
        expect(open).not.toHaveBeenCalled();
      } finally {
        await cache.destroy();
      }
    });

    it("reuses the same legacy database across cache misses and settings changes", async () => {
      const settingsStore = await createTestSettingsStore();
      await settingsStore.updateSettings({ cacheType: "local" });
      const open = vi.mocked(IndexedDBAudioStorage);
      open.mockClear();
      const exists = vi.fn().mockResolvedValue(false);
      const app = { vault: { adapter: { exists } } } as any;
      const cache = configurableAudioCache(app, settingsStore);
      const options = { model: "fixture" };
      try {
        await cache.getAudio("First.", options, "mp3");
        expect(open).toHaveBeenCalledOnce();
        await settingsStore.updateSettings({ cacheType: "vault" });
        await cache.getAudio("Second.", options, "mp3");
        await settingsStore.updateSettings({ cacheType: "local" });
        await cache.getAudio("Third.", options, "mp3");
        expect(open).toHaveBeenCalledOnce();
      } finally {
        await cache.destroy();
      }
    });

    it("does not consult the Speechify journal on ordinary persistent hits", async () => {
      const settingsStore = await createTestSettingsStore();
      const options = {
        model: "simba-3.2",
        voice: "reader",
        modelProvider: "speechify" as const,
      };
      const audio = { data: new ArrayBuffer(4), format: "mp3" as const };
      const persistent = { getAudio: vi.fn().mockResolvedValue(audio) };
      const journal = { audioSaved: vi.fn() };
      const cache = configurableAudioCache(
        {} as any,
        settingsStore,
        persistent as any,
        journal as any,
      );
      try {
        expect(await cache.getAudio("Sentence.", options, "mp3")).toEqual(
          audio,
        );
        expect(await cache.getAudio("Sentence.", options, "mp3")).toEqual(
          audio,
        );
        expect(journal.audioSaved).not.toHaveBeenCalled();
      } finally {
        await cache.destroy();
      }
    });

    it("checks the legacy vault only once in vault mode", async () => {
      const settingsStore = await createTestSettingsStore();
      await settingsStore.updateSettings({ cacheType: "vault" });
      const exists = vi.fn(async () => false);
      const app = { vault: { adapter: { exists } } } as any;
      const cache = configurableAudioCache(app, settingsStore);
      try {
        const options = { model: "fixture" };
        const result = await cache.getAudio("Missing.", options, "mp3");
        expect(result).toBeNull();
        expect(exists).toHaveBeenCalledTimes(1);
      } finally {
        await cache.destroy();
      }
    });

    it("finds local recovery audio even after switching to vault mode", async () => {
      const settingsStore = await createTestSettingsStore();
      await settingsStore.updateSettings({ cacheType: "vault" });
      const exists = vi.fn().mockRejectedValue(new Error("Unavailable"));
      const app = { vault: { adapter: { exists } } } as any;
      const audio = { data: new ArrayBuffer(4), format: "mp3" as const };
      const getAudio = vi.fn().mockResolvedValue(audio);
      const open = vi.mocked(IndexedDBAudioStorage);
      open.mockImplementationOnce(
        () => ({ getAudio }) as unknown as IndexedDBAudioStorage,
      );
      const persistent = {
        getAudio: vi.fn().mockRejectedValue(new Error("iCloud unavailable")),
      };
      const cache = configurableAudioCache(
        app,
        settingsStore,
        persistent as any,
      );
      try {
        expect(
          await cache.getAudio("Sentence.", { model: "fixture" }, "mp3"),
        ).toBe(audio);
        expect(getAudio).toHaveBeenCalledOnce();
        expect(exists).not.toHaveBeenCalled();
      } finally {
        await cache.destroy();
      }
    });

    it("does not treat unavailable recovery storage as a cache miss", async () => {
      const settingsStore = await createTestSettingsStore();
      const exists = vi.fn().mockResolvedValue(false);
      const app = { vault: { adapter: { exists } } } as any;
      const error = new Error("Local recovery unavailable");
      vi.mocked(IndexedDBAudioStorage).mockImplementationOnce(
        () =>
          ({
            getAudio: vi.fn().mockRejectedValue(error),
          }) as unknown as IndexedDBAudioStorage,
      );
      const persistent = { getAudio: vi.fn().mockResolvedValue(null) };
      const cache = configurableAudioCache(
        app,
        settingsStore,
        persistent as any,
      );
      try {
        await expect(
          cache.getAudio("Sentence.", { model: "fixture" }, "mp3"),
        ).rejects.toBe(error);
        expect(exists).toHaveBeenCalledOnce();
      } finally {
        await cache.destroy();
      }
    });

    it("preserves the persistent failure after a legacy miss", async () => {
      const settingsStore = await createTestSettingsStore();
      await settingsStore.updateSettings({ cacheType: "vault" });
      const exists = vi.fn(async () => false);
      const app = { vault: { adapter: { exists } } } as any;
      const error = new Error("Persistent audio unavailable");
      const persistent = {
        getAudio: vi.fn(async () => {
          throw error;
        }),
      };
      const cache = configurableAudioCache(
        app,
        settingsStore,
        persistent as any,
      );
      try {
        const options = { model: "fixture" };
        const result = cache.getAudio("Missing.", options, "mp3");
        await expect(result).rejects.toBe(error);
        expect(exists).toHaveBeenCalledTimes(1);
      } finally {
        await cache.destroy();
      }
    });

    it("writes generated audio to the permanent vault", async () => {
      const settingsStore = await createTestSettingsStore();
      const localWrites: Array<string> = [];
      const persistent = {
        saveAudio: vi.fn(async (text: string) => {
          localWrites.push(`shared:${text}`);
        }),
      };
      const cache = configurableAudioCache(
        {} as any,
        settingsStore,
        persistent as any,
      );
      const options = {
        model: "google-chirp3-hd-mp3-v1",
        voice: "en-US-Chirp3-HD-Aoede",
      };
      const audio = {
        data: new Uint8Array([0xff, 0xfb, 0x90, 1]).buffer,
        format: "mp3" as const,
      };
      await cache.saveAudio("First sentence.", options, audio);
      // Permanent saves finish before returning and require no paid retry.
      await cache.destroy();
      expect(persistent.saveAudio).toHaveBeenCalledOnce();
      expect(persistent.saveAudio).toHaveBeenCalledWith(
        "First sentence.",
        options,
        audio,
      );
      expect(localWrites).toEqual(["shared:First sentence."]);
    });

    it("writes only the permanent copy for successful synthesis", async () => {
      const settingsStore = await createTestSettingsStore();
      await settingsStore.updateSettings({ cacheType: "vault" });
      const writeBinary = vi.fn();
      const app = { vault: { adapter: { writeBinary } } } as any;
      const stored = {
        data: new ArrayBuffer(8),
        format: "mp3" as const,
        verifiedCacheKey: "fixture",
      };
      const persistent = { saveAudio: vi.fn().mockResolvedValue(stored) };
      const journal = { audioSaved: vi.fn().mockResolvedValue(undefined) };
      const cache = configurableAudioCache(
        app,
        settingsStore,
        persistent as any,
        journal as any,
      );
      const options = {
        model: "simba-3.2",
        modelProvider: "speechify" as const,
      };
      const audio = { data: new ArrayBuffer(4), format: "mp3" as const };
      try {
        expect(await cache.saveAudio("Sentence.", options, audio)).toBe(stored);
        expect(persistent.saveAudio).toHaveBeenCalledOnce();
        expect(journal.audioSaved).toHaveBeenCalledWith("Sentence.", options);
        expect(writeBinary).not.toHaveBeenCalled();
      } finally {
        await cache.destroy();
      }
    });

    it("does not duplicate saved audio when journal cleanup fails", async () => {
      const settingsStore = await createTestSettingsStore();
      await settingsStore.updateSettings({ cacheType: "vault" });
      const writeBinary = vi.fn();
      const app = { vault: { adapter: { writeBinary } } } as any;
      const stored = {
        data: new ArrayBuffer(8),
        format: "mp3" as const,
        verifiedCacheKey: "fixture",
      };
      const persistent = {
        saveAudio: vi.fn().mockResolvedValue(stored),
        getAudio: vi.fn().mockResolvedValue(stored),
      };
      const journal = {
        audioSaved: vi.fn().mockRejectedValue(new Error("Unavailable")),
      };
      const cache = configurableAudioCache(
        app,
        settingsStore,
        persistent as any,
        journal as any,
      );
      const options = {
        model: "simba-3.2",
        modelProvider: "speechify" as const,
      };
      const audio = { data: new ArrayBuffer(4), format: "mp3" as const };
      try {
        expect(await cache.saveAudio("Sentence.", options, audio)).toBe(stored);
        expect(await cache.getAudio("Sentence.", options, "mp3")).toBe(stored);
        expect(persistent.saveAudio).toHaveBeenCalledOnce();
        expect(journal.audioSaved).toHaveBeenCalledOnce();
        expect(writeBinary).not.toHaveBeenCalled();
      } finally {
        await cache.destroy();
      }
    });

    it("keeps a local recovery copy when permanent persistence fails", async () => {
      const settingsStore = await createTestSettingsStore();
      await settingsStore.updateSettings({ cacheType: "vault" });
      const writeBinary = vi.fn().mockResolvedValue(undefined);
      const exists = vi.fn().mockResolvedValue(true);
      const app = { vault: { adapter: { exists, writeBinary } } } as any;
      const persistent = {
        saveAudio: vi.fn().mockRejectedValue(new Error("Unavailable")),
      };
      const journal = { audioSaved: vi.fn() };
      const cache = configurableAudioCache(
        app,
        settingsStore,
        persistent as any,
        journal as any,
      );
      const options = {
        model: "simba-3.2",
        modelProvider: "speechify" as const,
      };
      const audio = { data: new ArrayBuffer(4), format: "mp3" as const };
      try {
        await cache.saveAudio("Sentence.", options, audio);
        expect(persistent.saveAudio).toHaveBeenCalledOnce();
        expect(writeBinary).toHaveBeenCalledOnce();
        expect(writeBinary.mock.calls[0][1]).toBe(audio.data);
        expect(journal.audioSaved).not.toHaveBeenCalled();
      } finally {
        await cache.destroy();
      }
    });

    it("starts the permanent write before the cache destination can change", async () => {
      const settingsStore = await createTestSettingsStore();
      let folder = "first";
      const destinations: string[] = [];
      const persistent = {
        get folder() {
          return folder;
        },
        saveAudio: vi.fn(async () => {
          destinations.push(folder);
        }),
      };
      const cache = configurableAudioCache(
        {} as any,
        settingsStore,
        persistent as any,
      );
      const saving = cache.saveAudio(
        "Sentence.",
        { model: "test", voice: "reader" },
        { data: new ArrayBuffer(4), format: "mp3" },
      );
      folder = "second";
      await saving;
      await cache.destroy();
      expect(destinations).toEqual(["first"]);
    });

    it("reports actual permanent-write start and completion", async () => {
      const settingsStore = await createTestSettingsStore();
      let release: (() => void) | undefined;
      const persistent = {
        saveAudio: vi.fn(
          () =>
            new Promise<void>((resolve) => {
              release = resolve;
            }),
        ),
      };
      const record = vi.fn();
      const cache = configurableAudioCache(
        {} as any,
        settingsStore,
        persistent as any,
        undefined,
        record,
      );
      const saving = cache.saveAudio(
        "Hello.",
        { model: "test", voice: "reader" },
        { data: new ArrayBuffer(4), format: "mp3" },
      );
      try {
        await vi.waitFor(() => expect(release).toBeDefined());
        expect(record.mock.calls.map((entry) => entry[1])).toEqual(["start"]);
      } finally {
        release?.();
        await saving;
        await cache.destroy();
      }
      expect(record.mock.calls.map((entry) => entry[1])).toEqual([
        "start",
        "ok",
      ]);
    });

    it("joins concurrent saves and waits for the durable copy", async () => {
      const settingsStore = await createTestSettingsStore();
      let release: ((value: void) => void) | undefined;
      const persistent = {
        saveAudio: vi.fn(
          () =>
            new Promise<void>((resolve) => {
              release = resolve;
            }),
        ),
      };
      const cache = configurableAudioCache(
        {} as any,
        settingsStore,
        persistent as any,
      );
      const options = { model: "test", voice: "reader" };
      const audio = {
        data: new Uint8Array([1, 2, 3]).buffer,
        format: "mp3" as const,
      };
      let settled = false;
      const first = cache.saveAudio("Hello.", options, audio).then(() => {
        settled = true;
      });
      const second = cache.saveAudio("Hello.", options, audio);
      try {
        await vi.waitFor(() => expect(release).toBeDefined());
        expect(persistent.saveAudio).toHaveBeenCalledOnce();
        expect(settled).toBe(false);
      } finally {
        release?.();
        await Promise.all([first, second]);
        await cache.destroy();
      }
      expect(settled).toBe(true);
    });
  });

  describe("obsidianFileVault", () => {
    it("should create vault cache without crashing", () => {
      const mockApp = {
        vault: {
          adapter: {
            read: vi.fn(),
            write: vi.fn(),
            exists: vi.fn(() => Promise.resolve(false)),
            remove: vi.fn(),
          },
        },
      } as any;

      const cache = obsidianFileVault(mockApp);

      expect(cache).toBeDefined();
      expect(typeof cache.getAudio).toBe("function");
      expect(typeof cache.saveAudio).toBe("function");
    });
  });
});
