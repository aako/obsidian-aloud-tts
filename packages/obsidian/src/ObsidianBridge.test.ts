import { describe, it, expect, vi } from "vitest";
import { App, Editor, FileView, loadPdfJs, Notice, TFile } from "obsidian";
import { ObsidianBridgeImpl } from "./ObsidianBridge";
import { buildTrack } from "open-tts";
import {
  ReadingProgress,
  readingKey,
  readingFingerprint,
} from "./ReadingProgress";
import { createTestAudioStore, createTestSettingsStore } from "./test-utils";

function stubActiveSelection(text: string, root?: HTMLElement): void {
  const selectionNode = root?.firstChild || root || document.body;
  vi.stubGlobal("activeWindow", {
    getSelection: () => ({
      toString: () => text,
      rangeCount: text ? 1 : 0,
      anchorNode: selectionNode,
      focusNode: selectionNode,
      getRangeAt: () => ({ commonAncestorContainer: selectionNode }),
    }),
  });
}

function mockPdfJsText(text: string): { destroy: ReturnType<typeof vi.fn> } {
  const destroy = vi.fn();
  vi.mocked(loadPdfJs).mockResolvedValue({
    getDocument: () => ({
      promise: Promise.resolve({
        numPages: 1,
        getPage: () =>
          Promise.resolve({
            getTextContent: () =>
              Promise.resolve({
                items: text.split(" ").map((str) => ({ str })),
              }),
          }),
        destroy,
      }),
    }),
  });
  return { destroy };
}

// Mock React and DOM utilities
vi.mock("react-dom/client", () => ({
  createRoot: vi.fn(() => ({
    render: vi.fn(),
    unmount: vi.fn(),
  })),
}));

vi.mock("./components/ObsidianIsPlaying", () => ({
  IsPlaying: () => null,
}));

vi.mock("obsidian", () => ({
  App: vi.fn(),
  Notice: vi.fn(),
  MarkdownView: vi.fn(),
  FileView: class MockFileView {
    file: unknown;
    containerEl?: HTMLElement;
    contentEl?: HTMLElement;
    constructor(file: unknown, containerEl?: HTMLElement) {
      this.file = file;
      this.containerEl = containerEl;
      this.contentEl = containerEl;
    }
    getViewType(): string {
      return "pdf";
    }
  },
  TFile: vi.fn(),
  Modal: vi.fn(),
  Setting: vi.fn(),
  loadPdfJs: vi.fn(),
}));

describe("ObsidianBridge", () => {
  it.each([false, true])(
    "saves before switching the native leaf and ignores stale navigation (%s)",
    async (navigateAway) => {
      const file = Object.assign(new TFile(), {
        path: "Articles/Native.md",
        extension: "md",
      });
      let finishSave!: () => void;
      const save = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishSave = resolve;
          }),
      );
      const setViewState = vi.fn(async () => undefined);
      const leaf = {
        view: {
          file,
          getViewType: () => "markdown",
          getMode: () => "source",
          save,
        },
        getViewState: () => ({ type: "markdown", state: { file: file.path } }),
        setViewState,
      };
      Object.assign(leaf.view, { leaf });
      const workspace = {
        activeLeaf: leaf,
        on: vi.fn(),
        off: vi.fn(),
        getActiveViewOfType: vi.fn(() => leaf.view),
      };
      const app = { workspace } as unknown as App;
      const player = createTestAudioStore();
      const settings = await createTestSettingsStore();
      const bridge = new ObsidianBridgeImpl(app, player, settings);
      const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
      try {
        const pending = bridge.openNativeListeningView("manual");
        await bridge.openNativeListeningView("auto");
        expect(save).toHaveBeenCalledOnce();
        expect(setViewState).not.toHaveBeenCalled();
        if (navigateAway)
          leaf.view.file = Object.assign(new TFile(), {
            path: "Articles/Other.md",
            extension: "md",
          });
        finishSave();
        await pending;
        if (navigateAway) {
          expect(setViewState).not.toHaveBeenCalled();
        } else {
          expect(setViewState).toHaveBeenCalledExactlyOnceWith({
            type: "aloud-native-listening",
            state: { file: file.path },
            active: true,
          });
        }
        expect(player.activeText).toBeFalsy();
      } finally {
        hidden.mockRestore();
        bridge.destroy();
        player.destroy();
      }
    },
  );

  it("opens idle notes on navigation but respects explicit editing", async () => {
    const file = Object.assign(new TFile(), {
      path: "Articles/First.md",
      extension: "md",
    });
    const view = {
      file,
      getViewType: () => "markdown",
      getMode: () => "preview",
    };
    const leaf = {
      view,
      getViewState: () => ({
        type: "markdown",
        state: { file: view.file.path },
      }),
      setViewState: vi.fn(async () => undefined),
    };
    Object.assign(view, { leaf });
    const app = {
      workspace: {
        activeLeaf: leaf,
        on: vi.fn(),
        off: vi.fn(),
        getActiveViewOfType: vi.fn(() => view),
      },
    } as unknown as App;
    const player = createTestAudioStore();
    const settings = await createTestSettingsStore();
    await settings.updateSettings({ autoOpenListeningView: true });
    const bridge = new ObsidianBridgeImpl(app, player, settings);
    const mobile = vi.spyOn(bridge, "isMobile").mockReturnValue(true);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    try {
      bridge.startNativeReaderNavigation();
      expect(leaf.setViewState).toHaveBeenCalledOnce();
      await Promise.resolve();
      expect(player.activeText).toBeFalsy();

      bridge.keepNoteInEditor(file.path);
      bridge._onFileOpen();
      bridge._onLayoutChange();
      await bridge.openNativeListeningView("resume");
      expect(leaf.setViewState).toHaveBeenCalledOnce();

      view.file = Object.assign(new TFile(), {
        path: "Articles/Second.md",
        extension: "md",
      });
      bridge._onFileOpen();
      expect(leaf.setViewState).toHaveBeenCalledTimes(2);
      await Promise.resolve();
      expect(player.activeText).toBeFalsy();

      await settings.updateSettings({ autoOpenListeningView: false });
      view.file = Object.assign(new TFile(), {
        path: "Articles/Third.md",
        extension: "md",
      });
      bridge._onFileOpen();
      expect(leaf.setViewState).toHaveBeenCalledTimes(2);
    } finally {
      hidden.mockRestore();
      mobile.mockRestore();
      bridge.destroy();
      player.destroy();
    }
  });

  it.each([false, true])(
    "handles navigation during a pending save and plugin shutdown (%s)",
    async (stop) => {
      const first = Object.assign(new TFile(), {
        path: "Articles/First.md",
        extension: "md",
      });
      const second = Object.assign(new TFile(), {
        path: "Articles/Second.md",
        extension: "md",
      });
      let finishSave!: () => void;
      const view = {
        file: first,
        getViewType: () => "markdown",
        getMode: vi.fn(() => "source"),
        save: vi.fn(
          () =>
            new Promise<void>((resolve) => {
              finishSave = resolve;
            }),
        ),
      };
      const leaf = {
        view,
        getViewState: () => ({
          type: "markdown",
          state: { file: view.file.path },
        }),
        setViewState: vi.fn(async () => undefined),
      };
      Object.assign(view, { leaf });
      const app = {
        workspace: {
          activeLeaf: leaf,
          on: vi.fn(),
          off: vi.fn(),
          getActiveViewOfType: vi.fn(() => view),
        },
      } as unknown as App;
      const player = createTestAudioStore();
      const settings = await createTestSettingsStore();
      await settings.updateSettings({ autoOpenListeningView: true });
      const bridge = new ObsidianBridgeImpl(app, player, settings);
      const mobile = vi.spyOn(bridge, "isMobile").mockReturnValue(true);
      const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
      try {
        bridge.startNativeReaderNavigation();
        expect(view.save).toHaveBeenCalledOnce();
        if (stop) {
          bridge.stopNativeReaderNavigation();
        } else {
          view.file = second;
          view.getMode.mockReturnValue("preview");
          bridge._onFileOpen();
        }
        expect(leaf.setViewState).not.toHaveBeenCalled();
        finishSave();
        await Promise.resolve();
        await Promise.resolve();
        if (stop) {
          expect(leaf.setViewState).not.toHaveBeenCalled();
        } else {
          expect(leaf.setViewState).toHaveBeenCalledExactlyOnceWith({
            type: "aloud-native-listening",
            state: { file: second.path },
            active: true,
          });
        }
        expect(player.activeText).toBeFalsy();
      } finally {
        hidden.mockRestore();
        mobile.mockRestore();
        bridge.destroy();
        player.destroy();
      }
    },
  );

  it("restores a validated native reader bookmark without starting audio", async () => {
    const text = Array.from(
      { length: 8 },
      (_, index) =>
        `Sentence ${index} contains enough words to form a reading group.`,
    ).join("\n\n");
    const file = Object.assign(new TFile(), {
      path: "Articles/Native.md",
      extension: "md",
    });
    const app = {
      workspace: {
        activeLeaf: {
          view: { file, getViewType: () => "aloud-native-listening" },
        },
        on: vi.fn(),
        off: vi.fn(),
        getActiveViewOfType: vi.fn(() => null),
      },
      vault: { configDir: ".obsidian", read: vi.fn(async () => text) },
    } as unknown as App;
    const player = createTestAudioStore();
    const settings = await createTestSettingsStore();
    const opts = {
      filename: file.path,
      sourcePath: file.path,
      text,
      start: 0,
      end: text.length,
    };
    const article = buildTrack(opts, settings.settings.chunkType);
    expect(article.chunks.length).toBeGreaterThan(1);
    const fingerprint = readingFingerprint(text);
    const key = readingKey(file.path, 0, text.length, fingerprint);
    const snapshot = {
      version: 1,
      generation: 1,
      latestKey: key,
      readings: {
        [key]: {
          path: file.path,
          start: 0,
          end: text.length,
          fingerprint,
          chunk: 1,
          anchor: readingFingerprint(article.chunks[1].rawText),
          updatedAt: 1,
        },
      },
    };
    const adapter = {
      read: vi.fn(async () => JSON.stringify(snapshot)),
      exists: vi.fn(async () => true),
    } as unknown as App["vault"]["adapter"];
    const progress = new ReadingProgress(
      app,
      adapter,
      player,
      settings,
      "aloud",
    );
    await progress.load();
    const bridge = new ObsidianBridgeImpl(app, player, settings, progress);
    try {
      const saved = bridge.savedReaderState(file.path, text);
      expect(saved?.position).toBe(1);
      expect(saved?.article.chunks[1].rawText).toBe(article.chunks[1].rawText);
      expect(
        bridge.savedReaderState(file.path, text + " Changed."),
      ).toBeUndefined();
      expect(bridge.savedReaderState("Other.md", text)).toBeUndefined();
      expect(player.activeText).toBeFalsy();
      await bridge.playCurrentNote();
      expect(player.activeText?.position).toBe(1);
    } finally {
      bridge.destroy();
      player.destroy();
    }
  });

  it("plays the native listening file without a Markdown editor", async () => {
    const text = "The native reader has a saved article to play.";
    const file = Object.assign(new TFile(), {
      path: "Articles/Native.md",
      extension: "md",
    });
    const view = {
      file,
      getViewType: () => "aloud-native-listening",
    };
    const app = {
      workspace: {
        activeLeaf: { view },
        on: vi.fn(),
        off: vi.fn(),
        getActiveViewOfType: vi.fn(() => null),
      },
      vault: { read: vi.fn(async () => text) },
    } as unknown as App;
    const player = createTestAudioStore();
    const settings = await createTestSettingsStore();
    await settings.updateSettings({ autoOpenListeningView: true });
    const bridge = new ObsidianBridgeImpl(app, player, settings);
    const mobile = vi.spyOn(bridge, "isMobile").mockReturnValue(true);
    try {
      expect(bridge.activeMarkdownPath).toBe(file.path);
      expect(bridge.activeViewType).toBe("markdown");
      await bridge.playCurrentNote();
      expect(player.activeText?.audio.sourcePath).toBe(file.path);
      expect(bridge.listeningViewRequest).toBe(0);
    } finally {
      mobile.mockRestore();
      bridge.destroy();
      player.destroy();
    }
  });

  it("does not start native playback after navigating away during a vault read", async () => {
    const file = Object.assign(new TFile(), {
      path: "Articles/Native.md",
      extension: "md",
    });
    const leaf = {
      view: { file, getViewType: () => "aloud-native-listening" },
    };
    let finishRead!: (text: string) => void;
    const app = {
      workspace: {
        activeLeaf: leaf,
        on: vi.fn(),
        off: vi.fn(),
        getActiveViewOfType: vi.fn(() => null),
      },
      vault: {
        read: vi.fn(
          () =>
            new Promise<string>((resolve) => {
              finishRead = resolve;
            }),
        ),
      },
    } as unknown as App;
    const player = createTestAudioStore();
    const settings = await createTestSettingsStore();
    const bridge = new ObsidianBridgeImpl(app, player, settings);
    try {
      const pending = bridge.playCurrentNote();
      leaf.view = {
        file: Object.assign(new TFile(), {
          path: "Articles/Other.md",
          extension: "md",
        }),
        getViewType: () => "aloud-native-listening",
      };
      finishRead("The original article must not begin playing.");
      await pending;
      expect(player.activeText).toBeFalsy();
    } finally {
      bridge.destroy();
      player.destroy();
    }
  });

  it.each([true, false])(
    "requests the reader after idle note playback only when enabled (%s)",
    async (autoOpenListeningView) => {
      const text = "The first sentence is sufficiently long for audio.";
      const file = Object.assign(new TFile(), { path: "Article.md" });
      const view = {
        file,
        getViewType: () => "markdown",
        getMode: () => "preview",
      };
      const leaf = {
        view,
        getViewState: () => ({ type: "markdown", state: { file: file.path } }),
        setViewState: vi.fn(async () => undefined),
      };
      Object.assign(view, { leaf });
      const app = {
        workspace: {
          activeLeaf: leaf,
          on: vi.fn(),
          off: vi.fn(),
          getActiveViewOfType: vi.fn(() => view),
        },
        vault: { read: vi.fn(async () => text) },
      } as unknown as App;
      const player = createTestAudioStore();
      const settings = await createTestSettingsStore();
      await settings.updateSettings({ autoOpenListeningView });
      const bridge = new ObsidianBridgeImpl(app, player, settings);
      const mobile = vi.spyOn(bridge, "isMobile").mockReturnValue(true);
      const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
      try {
        await bridge.playCurrentNote();
        expect(player.activeText?.audio.sourcePath).toBe(file.path);
        expect(bridge.listeningViewRequest).toBe(autoOpenListeningView ? 1 : 0);
        expect(leaf.setViewState).toHaveBeenCalledTimes(
          autoOpenListeningView ? 1 : 0,
        );
      } finally {
        hidden.mockRestore();
        mobile.mockRestore();
        bridge.destroy();
        player.destroy();
      }
    },
  );

  it("uses saved-reading routing for the exact editor selection", async () => {
    const text = "First sentence. Second sentence.";
    const file = Object.assign(new TFile(), {
      name: "Article.md",
      path: "Notes/Article.md",
    });
    const editor = {
      getCursor: (which: "from" | "to") => ({
        line: 0,
        ch: which === "from" ? 16 : text.length,
      }),
      getRange: (from: { ch: number }, to: { ch: number }): string =>
        text.slice(from.ch, to.ch),
    } as unknown as Editor;
    const view = {
      file,
      editor,
      getViewType: () => "markdown",
      getMode: () => "source",
    };
    const app = {
      workspace: {
        activeLeaf: { view },
        on: vi.fn(),
        off: vi.fn(),
        getActiveViewOfType: vi.fn(() => view),
      },
    } as unknown as App;
    const player = createTestAudioStore();
    const bridge = new ObsidianBridgeImpl(
      app,
      player,
      await createTestSettingsStore(),
    );
    const route = vi.spyOn(bridge, "playSavedReading");
    try {
      bridge.playSelection();
      expect(route).toHaveBeenCalledOnce();
      expect(route).toHaveBeenCalledWith({
        filename: "Notes/Article.md/Article.md",
        sourcePath: file.path,
        text: "Second sentence.",
        start: 16,
        end: text.length,
      });
      await vi.waitFor(() => {
        expect(player.activeText?.audio.sourceStart).toBe(16);
      });
    } finally {
      bridge.destroy();
      player.destroy();
    }
  });

  it("jumps by verified source line when distant Reader text is not rendered", async () => {
    const text =
      "# Head\n\nThe first sentence is sufficiently long for audio.\n\n" +
      "The next paragraph is sufficiently long for another audio chunk.";
    const file = Object.assign(new TFile(), { path: "Article.md" });
    const containerEl = document.createElement("div");
    containerEl.innerHTML =
      '<div class="markdown-preview-view"><h1>Head</h1></div>';
    const view = {
      file,
      containerEl,
      getViewType: () => "markdown",
      getMode: () => "preview",
      getViewData: () => text,
      setEphemeralState: vi.fn(),
    };
    const app = {
      workspace: {
        activeLeaf: { view },
        on: vi.fn(),
        off: vi.fn(),
        getActiveViewOfType: vi.fn(() => view),
      },
    } as unknown as App;
    const player = createTestAudioStore();
    const bridge = new ObsidianBridgeImpl(
      app,
      player,
      await createTestSettingsStore(),
    );
    const active = await player.startPlayer({
      filename: file.path,
      sourcePath: file.path,
      text,
      start: 0,
      end: text.length,
    });
    const index = active.audio.chunks.findIndex((chunk) =>
      chunk.rawText.includes("next paragraph"),
    );
    expect(index).toBeGreaterThanOrEqual(0);
    active.setPosition(index);
    const playing = active.currentChunk!;
    const line = text.slice(0, playing.start).split("\n").length - 1;
    expect(bridge.jumpToPlayingLine()).toBe(true);
    expect(view.setEphemeralState).toHaveBeenCalledWith({ line });
    expect(active.position).toBe(index);
    bridge.destroy();
    player.destroy();
  });

  it("does not scroll when the Reader Markdown differs from the playing track", async () => {
    const text = "# Heading\n\nThis sentence belongs to the saved document.";
    const file = Object.assign(new TFile(), { path: "Article.md" });
    const view = {
      file,
      containerEl: document.createElement("div"),
      getViewType: () => "markdown",
      getMode: () => "preview",
      getViewData: () => text.replace("saved", "edited"),
      setEphemeralState: vi.fn(),
    };
    const app = {
      workspace: {
        activeLeaf: { view },
        on: vi.fn(),
        off: vi.fn(),
        getActiveViewOfType: vi.fn(() => view),
      },
    } as unknown as App;
    const player = createTestAudioStore();
    const bridge = new ObsidianBridgeImpl(
      app,
      player,
      await createTestSettingsStore(),
    );
    await player.startPlayer({
      filename: file.path,
      sourcePath: file.path,
      text,
      start: 0,
      end: text.length,
    });
    expect(bridge.jumpToPlayingLine()).toBe(false);
    expect(view.setEphemeralState).not.toHaveBeenCalled();
    bridge.destroy();
    player.destroy();
  });

  it("starts the full saved note at the selected sentence instead of reading only the selection", async () => {
    const text =
      "The first sentence is sufficiently long to be its own chunk. " +
      "The second sentence is similarly long to stand by itself. " +
      "The third sentence is the requested starting point and should continue.";
    const file = Object.assign(new TFile(), { path: "Article.md" });
    const view = {
      file,
      containerEl: document.createElement("div"),
      getViewType: () => "markdown",
      getMode: () => "preview",
    };
    const app = {
      workspace: {
        activeLeaf: { view },
        on: vi.fn(),
        off: vi.fn(),
        getActiveViewOfType: vi.fn(() => view),
      },
      vault: { read: vi.fn(async () => text) },
    } as unknown as App;
    const player = createTestAudioStore();
    const bridge = new ObsidianBridgeImpl(
      app,
      player,
      await createTestSettingsStore(),
    );
    const started = vi.spyOn(player, "startPlayer");
    await bridge.playFromHere({
      sourcePath: file.path,
      renderedText: "The third sentence is the requested starting point",
    });
    expect(started).toHaveBeenCalledOnce();
    expect(started).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: file.path,
        sourcePath: file.path,
        text,
        start: 0,
        end: text.length,
        resumeChunkIndex: expect.any(Number),
      }),
    );
    expect(player.activeText?.position).toBeGreaterThan(0);
    expect(player.activeText?.audio.chunks.length).toBeGreaterThan(
      player.activeText?.position ?? 0,
    );

    // A saved selection from a different note must never be used here.
    await bridge.playFromHere({
      sourcePath: "Other.md",
      renderedText: "The third sentence",
    });
    expect(started).toHaveBeenCalledOnce();
    bridge.destroy();
    player.destroy();
  });
  it("recognizes configured frontmatter exclusion and reacts across Markdown notes", async () => {
    const excluded = Object.assign(new TFile(), {
      path: "Private/recording.md",
    });
    const ordinary = Object.assign(new TFile(), { path: "Articles/read.md" });
    let file = excluded;
    let metadataChanged: ((file: TFile) => void) | undefined;
    const getFileCache = vi.fn((candidate: TFile) => ({
      frontmatter: candidate === excluded ? { private_audio: true } : {},
    }));
    const app = {
      workspace: {
        on: vi.fn(),
        off: vi.fn(),
        activeLeaf: { view: { getViewType: () => "markdown" } },
        getActiveViewOfType: vi.fn(() => ({ file })),
      },
      metadataCache: {
        on: vi.fn((_event: string, handler: (file: TFile) => void) => {
          metadataChanged = handler;
        }),
        off: vi.fn(),
        getFileCache,
      },
    } as unknown as App;
    const player = createTestAudioStore();
    const settings = await createTestSettingsStore();
    await settings.updateSettings({
      contextExclusions: "property: private_audio = true",
    });
    const bridge = new ObsidianBridgeImpl(app, player, settings);
    expect(bridge.isExcludedContext).toBe(true);
    expect(bridge.activeMarkdownPath).toBe(excluded.path);
    await settings.updateSettings({ contextExclusions: "" });
    expect(bridge.isExcludedContext).toBe(false);
    await settings.updateSettings({
      contextExclusions: "property: private_audio = true",
    });
    expect(bridge.isExcludedContext).toBe(true);
    file = ordinary;
    metadataChanged?.(ordinary);
    expect(bridge.isExcludedContext).toBe(false);
    expect(bridge.activeMarkdownPath).toBe(ordinary.path);
    const active = await player.startPlayer({
      text: "The ordinary article is playing.",
      filename: ordinary.path,
      sourcePath: ordinary.path,
      start: 0,
      end: 32,
    });
    expect(active.isPlaying).toBe(true);
    file = excluded;
    metadataChanged?.(excluded);
    expect(bridge.isExcludedContext).toBe(true);
    expect(active.isPlaying).toBe(false);
    expect(player.activeText).toBeNull();
    file = ordinary;
    metadataChanged?.(ordinary);
    expect(player.activeText).toBeNull();
    bridge.destroy();
    player.destroy();
  });

  it.each([false, true])(
    "starts over inside the first chunk (detached: %s)",
    async (detached: boolean) => {
      const text =
        "The first sentence is long enough. The second sentence follows it.";
      const file = Object.assign(new TFile(), { path: "Book.md" });
      const app = {
        workspace: { on: vi.fn(), off: vi.fn(), getActiveViewOfType: vi.fn() },
        vault: {
          getAbstractFileByPath: vi.fn(() => file),
          read: vi.fn(async (): Promise<string> => text),
        },
      } as unknown as App;
      const player = createTestAudioStore();
      const settings = await createTestSettingsStore();
      const bridge = new ObsidianBridgeImpl(app, player, settings);
      const old = await player.startPlayer({
        text,
        filename: detached ? "Book.pdf" : file.path,
        sourcePath: detached ? undefined : file.path,
        start: 0,
        end: text.length,
      });
      expect(old.position).toBe(0);
      const start = vi.spyOn(player, "startPlayer");
      await bridge.startOver();
      await vi.waitFor(() => expect(player.activeText).not.toBe(old));
      expect(start).toHaveBeenCalledOnce();
      expect(player.activeText?.position).toBe(0);
      expect(player.activeText?.audio.chunks[0].rawText).toBe(
        old.audio.chunks[0].rawText,
      );
      expect(bridge.detachedAudio).toBe(detached);
      bridge.destroy();
      player.destroy();
    },
  );

  it("reports a failed saved-note read without rejecting the UI action", async () => {
    const text = "The first sentence is long enough.";
    const file = Object.assign(new TFile(), { path: "Book.md" });
    const app = {
      workspace: { on: vi.fn(), off: vi.fn(), getActiveViewOfType: vi.fn() },
      vault: {
        getAbstractFileByPath: vi.fn(() => file),
        read: vi.fn().mockRejectedValue(new Error("unavailable")),
      },
    } as unknown as App;
    const player = createTestAudioStore();
    const bridge = new ObsidianBridgeImpl(
      app,
      player,
      await createTestSettingsStore(),
    );
    const old = await player.startPlayer({
      text,
      filename: file.path,
      sourcePath: file.path,
      start: 0,
      end: text.length,
    });
    await expect(bridge.startOver()).resolves.toBeUndefined();
    expect(player.activeText).toBe(old);
    expect(Notice).toHaveBeenCalledWith(
      "Couldn't restart reading. Check vault access and try again.",
    );
    bridge.destroy();
    player.destroy();
  });

  describe("ObsidianBridgeImpl", () => {
    it("should instantiate without crashing", async () => {
      const mockApp = {
        workspace: {
          on: vi.fn(),
          off: vi.fn(),
          getActiveViewOfType: vi.fn(),
        },
        vault: {
          on: vi.fn(),
          off: vi.fn(),
        },
      } as any;

      const audioStore = createTestAudioStore();
      const settingsStore = await createTestSettingsStore();

      const bridge = new ObsidianBridgeImpl(mockApp, audioStore, settingsStore);

      expect(bridge).toBeDefined();
      expect(bridge).toBeInstanceOf(ObsidianBridgeImpl);
    });

    it("should have required interface methods", async () => {
      const mockApp = {
        workspace: {
          on: vi.fn(),
          off: vi.fn(),
          getActiveViewOfType: vi.fn(),
        },
        vault: {
          on: vi.fn(),
          off: vi.fn(),
        },
      } as any;

      const audioStore = createTestAudioStore();
      const settingsStore = await createTestSettingsStore();

      const bridge = new ObsidianBridgeImpl(mockApp, audioStore, settingsStore);

      // Check interface methods exist
      expect(typeof bridge.playSelection).toBe("function");
      expect(typeof bridge.playDetached).toBe("function");
      expect(typeof bridge.onTextChanged).toBe("function");
      expect(typeof bridge.exportAudio).toBe("function");
    });

    it("should have observable properties", async () => {
      const mockApp = {
        workspace: {
          on: vi.fn(),
          off: vi.fn(),
          getActiveViewOfType: vi.fn(),
        },
        vault: {
          on: vi.fn(),
          off: vi.fn(),
        },
      } as any;

      const audioStore = createTestAudioStore();
      const settingsStore = await createTestSettingsStore();

      const bridge = new ObsidianBridgeImpl(mockApp, audioStore, settingsStore);

      // Check observable properties exist (they may be undefined initially)
      expect(bridge.activeEditor).toBeUndefined(); // No active editor initially
      expect(bridge.focusedEditor).toBeUndefined(); // No focused editor initially
      expect(typeof bridge.detachedAudio).toBe("boolean");
    });

    it("should play selected PDF text from the active PDF view", async () => {
      const file = { path: "sample.pdf", name: "sample.pdf" };
      const containerEl = document.createElement("div");
      containerEl.textContent = "selected PDF text";
      const PdfView = FileView as unknown as new (
        file: unknown,
        containerEl?: HTMLElement,
      ) => FileView;
      const mockApp = {
        workspace: {
          activeLeaf: { view: new PdfView(file, containerEl) },
          on: vi.fn(),
          off: vi.fn(),
          getActiveViewOfType: vi.fn(),
        },
        vault: {
          on: vi.fn(),
          off: vi.fn(),
        },
      } as any;
      stubActiveSelection("selected PDF text", containerEl);

      const audioStore = createTestAudioStore();
      const startPlayer = vi.spyOn(audioStore, "startPlayer");
      const settingsStore = await createTestSettingsStore();
      const bridge = new ObsidianBridgeImpl(mockApp, audioStore, settingsStore);

      bridge.playSelection();

      expect(startPlayer).toHaveBeenCalledWith({
        filename: "sample.pdf",
        text: "selected PDF text",
        start: 0,
        end: 17,
      });
    });

    it("should ignore stale selections outside the active PDF view", async () => {
      const file = { path: "sample.pdf", name: "sample.pdf" };
      const containerEl = document.createElement("div");
      containerEl.textContent = "PDF text";
      const outsideSelection = document.createElement("div");
      outsideSelection.textContent = "sidebar text";
      document.body.append(outsideSelection);
      const PdfView = FileView as unknown as new (
        file: unknown,
        containerEl?: HTMLElement,
      ) => FileView;
      const mockApp = {
        workspace: {
          activeLeaf: { view: new PdfView(file, containerEl) },
          on: vi.fn(),
          off: vi.fn(),
          getActiveViewOfType: vi.fn(),
        },
        vault: {
          on: vi.fn(),
          off: vi.fn(),
          readBinary: vi.fn(() => Promise.resolve(new ArrayBuffer(8))),
        },
      } as any;
      const { destroy } = mockPdfJsText("Full PDF text");
      stubActiveSelection("sidebar text", outsideSelection);

      const audioStore = createTestAudioStore();
      const startPlayer = vi.spyOn(audioStore, "startPlayer");
      const settingsStore = await createTestSettingsStore();
      const bridge = new ObsidianBridgeImpl(mockApp, audioStore, settingsStore);

      bridge.playSelection();
      await vi.waitFor(() => {
        expect(startPlayer).toHaveBeenCalledWith({
          filename: "sample.pdf",
          text: "Full PDF text",
          start: 0,
          end: 13,
        });
      });

      expect(destroy).toHaveBeenCalled();
    });

    it("should load full PDF text instead of partial mounted text", async () => {
      const file = { path: "sample.pdf", name: "sample.pdf" };
      const containerEl = document.createElement("div");
      const firstLayer = document.createElement("div");
      const secondLayer = document.createElement("div");
      firstLayer.className = "textLayer";
      secondLayer.className = "textLayer";
      firstLayer.textContent = "Mounted PDF text";
      secondLayer.textContent = "second page";
      containerEl.append(firstLayer, secondLayer);
      const PdfView = FileView as unknown as new (
        file: unknown,
        containerEl?: HTMLElement,
      ) => FileView;
      const mockApp = {
        workspace: {
          activeLeaf: { view: new PdfView(file, containerEl) },
          on: vi.fn(),
          off: vi.fn(),
          getActiveViewOfType: vi.fn(),
        },
        vault: {
          on: vi.fn(),
          off: vi.fn(),
          readBinary: vi.fn(),
        },
      } as any;
      const { destroy } = mockPdfJsText("Complete PDF text");
      stubActiveSelection("");

      const audioStore = createTestAudioStore();
      const startPlayer = vi.spyOn(audioStore, "startPlayer");
      const settingsStore = await createTestSettingsStore();
      const bridge = new ObsidianBridgeImpl(mockApp, audioStore, settingsStore);

      bridge.playSelection();
      await vi.waitFor(() => {
        expect(startPlayer).toHaveBeenCalledWith({
          filename: "sample.pdf",
          text: "Complete PDF text",
          start: 0,
          end: 17,
        });
      });

      expect(mockApp.vault.readBinary).toHaveBeenCalledWith(file);
      expect(destroy).toHaveBeenCalled();
    });

    it("should load the full PDF text when no PDF text is selected", async () => {
      const file = { path: "sample.pdf", name: "sample.pdf" };
      const PdfView = FileView as unknown as new (file: unknown) => FileView;
      const destroy = vi.fn();
      vi.mocked(loadPdfJs).mockResolvedValue({
        getDocument: () => ({
          promise: Promise.resolve({
            numPages: 2,
            getPage: (pageNumber: number) =>
              Promise.resolve({
                getTextContent: () =>
                  Promise.resolve({
                    items:
                      pageNumber === 1
                        ? [{ str: "First" }, { str: "page" }]
                        : [{ str: "Second", hasEOL: true }, { str: "page" }],
                  }),
              }),
            destroy,
          }),
        }),
      });
      const mockApp = {
        workspace: {
          activeLeaf: { view: new PdfView(file) },
          on: vi.fn(),
          off: vi.fn(),
          getActiveViewOfType: vi.fn(),
        },
        vault: {
          on: vi.fn(),
          off: vi.fn(),
          readBinary: vi.fn(() => Promise.resolve(new ArrayBuffer(8))),
        },
      } as any;
      stubActiveSelection("");

      const audioStore = createTestAudioStore();
      const startPlayer = vi.spyOn(audioStore, "startPlayer");
      const settingsStore = await createTestSettingsStore();
      const bridge = new ObsidianBridgeImpl(mockApp, audioStore, settingsStore);

      bridge.playSelection();
      await vi.waitFor(() => {
        expect(startPlayer).toHaveBeenCalledWith({
          filename: "sample.pdf",
          text: "First page\n\nSecond\npage",
          start: 0,
          end: 23,
        });
      });

      expect(mockApp.vault.readBinary).toHaveBeenCalledWith(file);
      expect(destroy).toHaveBeenCalled();
    });

    it("should show a notice when the active PDF view has no file", async () => {
      const PdfView = FileView as unknown as new (file: unknown) => FileView;
      const mockApp = {
        workspace: {
          activeLeaf: { view: new PdfView(null) },
          on: vi.fn(),
          off: vi.fn(),
          getActiveViewOfType: vi.fn(),
        },
        vault: {
          on: vi.fn(),
          off: vi.fn(),
        },
      } as any;

      const audioStore = createTestAudioStore();
      const startPlayer = vi.spyOn(audioStore, "startPlayer");
      const settingsStore = await createTestSettingsStore();
      const bridge = new ObsidianBridgeImpl(mockApp, audioStore, settingsStore);

      bridge.playSelection();

      expect(startPlayer).not.toHaveBeenCalled();
      expect(Notice).toHaveBeenCalledWith("No PDF file to play");
    });

    it("should reset detached playback when starting audio fails", async () => {
      const mockApp = {
        workspace: {
          on: vi.fn(),
          off: vi.fn(),
          getActiveViewOfType: vi.fn(),
        },
        vault: {
          on: vi.fn(),
          off: vi.fn(),
        },
      } as any;

      const audioStore = createTestAudioStore();
      vi.spyOn(audioStore, "startPlayer").mockRejectedValue(
        new Error("audio failed"),
      );
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const settingsStore = await createTestSettingsStore();
      const bridge = new ObsidianBridgeImpl(mockApp, audioStore, settingsStore);

      bridge.playDetached("Detached text", "detached.txt");
      expect(bridge.detachedAudio).toBe(true);

      await vi.waitFor(() => {
        expect(bridge.detachedAudio).toBe(false);
      });
      expect(Notice).toHaveBeenCalledWith("Failed to start audio");
    });

    it("should show a notice instead of playing empty clipboard text", async () => {
      vi.stubGlobal("navigator", {
        clipboard: { readText: () => Promise.resolve("   ") },
      });
      const mockApp = {
        workspace: {
          on: vi.fn(),
          off: vi.fn(),
          getActiveViewOfType: vi.fn(),
        },
        vault: {
          on: vi.fn(),
          off: vi.fn(),
        },
      } as any;

      const audioStore = createTestAudioStore();
      const startPlayer = vi.spyOn(audioStore, "startPlayer");
      const settingsStore = await createTestSettingsStore();
      const bridge = new ObsidianBridgeImpl(mockApp, audioStore, settingsStore);

      await bridge.playClipboard();

      expect(startPlayer).not.toHaveBeenCalled();
      expect(Notice).toHaveBeenCalledWith("No text found in clipboard");
    });
  });
});
