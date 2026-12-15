import { act, fireEvent, render, screen } from "@testing-library/react";
import { makeObservable, observable, runInAction } from "mobx";
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ListeningViewModal } from "./ListeningView";
import { buildTrack, type AudioStore } from "open-tts";
import type { App } from "obsidian";
import {
  GlobalMobilePlayer,
  GlobalMobilePlayerHost,
} from "./GlobalMobilePlayer";
import {
  createMockObsidianBridge,
  createTestSettingsStore,
} from "../test-utils";

function samplePlayer(active: boolean): AudioStore {
  return {
    activeText: active
      ? {
          audio: {
            filename: "Articles/Whose Leash.md",
            sourcePath: "Articles/Whose Leash.md",
            chunks: Array.from({ length: 85 }, () => ({})),
          },
          position: 73,
          currentChunk: { text: "Currently spoken words." },
          isPlaying: true,
          pause: vi.fn(),
          play: vi.fn(),
          setPosition: vi.fn(),
        }
      : null,
    closePlayer: vi.fn(),
    enableAutoScrollAndScrollToCurrent: vi.fn(),
  } as unknown as AudioStore;
}

function phoneBridge() {
  return {
    ...createMockObsidianBridge(),
    isMobile: () => true,
    activeViewType: "markdown",
    activeMarkdownPath: "Articles/Whose Leash.md",
    canPlayDetachedAudio: false,
    hasSavedReading: () => false,
  };
}

// The generic Obsidian test Modal has no real DOM. Give only the reader
// modal a minimal host here, retaining the real React reader implementation.
vi.mock("./ListeningView", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./ListeningView")>();
  return {
    ...actual,
    ListeningViewModal: class {
      readonly contentEl = document.createElement("div");
      readonly path: string;
      readonly title = "Whose Leash";
      readonly source = "This is an article.";
      readonly contentStart = 0;
      constructor(
        _app: unknown,
        origin: { file: { path: string } },
        private readonly dismissed: (reason: string) => void,
      ) {
        this.path = origin.file.path;
      }
      open() {
        document.body.append(this.contentEl);
      }
      close() {
        this.closeWithReason("reader-close-host");
      }
      closeWithReason(reason: string) {
        this.contentEl.remove();
        this.dismissed(reason);
      }
    },
  };
});

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    show(): void {
      this.open = true;
    },
    showModal(): void {
      this.open = true;
    },
    close(): void {
      this.open = false;
    },
  });
});

describe("global phone dock", () => {
  it("shows the restored bookmark while idle and resumes only on request", async () => {
    const player = samplePlayer(false);
    const settings = await createTestSettingsStore();
    const path = "Articles/Whose Leash.md";
    const text = "First sentence.\n\nSecond sentence.";
    const article = buildTrack(
      { filename: path, sourcePath: path, text, start: 0, end: text.length },
      "paragraph",
    );
    const playCurrentNote = vi.fn(async () => undefined);
    const bridge = {
      ...phoneBridge(),
      nativeListeningActive: true,
      savedReaderState: () => ({ article, position: 1 }),
      playCurrentNote,
    };
    const source = {
      path,
      title: "Whose Leash",
      source: text,
      contentStart: 0,
      contentEl: document.createElement("div"),
      editNote: vi.fn(),
    };
    render(
      <GlobalMobilePlayer
        player={player}
        settings={settings}
        bridge={bridge}
        nativeSource={source}
      />,
    );
    expect(
      document.querySelector('[data-listening-current="true"]')?.textContent,
    ).toContain("Second sentence.");
    expect(playCurrentNote).not.toHaveBeenCalled();
    expect(player.activeText).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(playCurrentNote).toHaveBeenCalledOnce();
  });

  it("hides native reader navbar by default and lets More reveal it", async () => {
    const player = samplePlayer(false);
    const settings = await createTestSettingsStore();
    const bridge = { ...phoneBridge(), nativeListeningActive: true };
    const source = {
      path: bridge.activeMarkdownPath,
      title: "Whose Leash",
      source: "This is an article.",
      contentStart: 0,
      contentEl: document.createElement("div"),
      editNote: vi.fn(),
    };
    const view = render(
      <GlobalMobilePlayer
        player={player}
        settings={settings}
        bridge={bridge}
        nativeSource={source}
      />,
    );
    const dock = screen.getByRole("group", { name: "Aloud player" });
    const toggle = () => {
      fireEvent.click(
        screen.getByRole("button", { name: "More Aloud controls" }),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Show Obsidian controls" }),
      );
    };
    expect(dock.getAttribute("data-obsidian-controls")).toBe("hidden");
    toggle();
    expect(dock.getAttribute("data-obsidian-controls")).toBe("shown");
    toggle();
    expect(dock.getAttribute("data-obsidian-controls")).toBe("hidden");
    view.rerender(
      <GlobalMobilePlayer
        player={player}
        settings={settings}
        bridge={phoneBridge()}
      />,
    );
    expect(document.querySelector("[data-obsidian-controls]")).toBeNull();
    expect(player.closePlayer).not.toHaveBeenCalled();
  });

  it("opens render controls independently of the playback transport", async () => {
    const player = samplePlayer(true);
    const status = observable.box({
      id: "article",
      recorded: 231,
      total: 257,
      state: "running" as "running" | "paused",
      canPause: true,
      canResume: false,
      settling: false,
    });
    const controlPreparation = vi.fn(async (_id: string, action: string) => {
      runInAction(() =>
        status.set({
          ...status.get(),
          state: action === "pause" ? "paused" : "running",
          canPause: action !== "pause",
          canResume: action === "pause",
        }),
      );
    });
    const bridge = {
      ...phoneBridge(),
      preparationControls: () => status.get(),
      controlPreparation,
    };
    const settings = await createTestSettingsStore();
    const app = {
      workspace: {
        getActiveViewOfType: () => ({
          file: { path: bridge.activeMarkdownPath },
        }),
      },
    } as unknown as App;
    const view = render(
      <GlobalMobilePlayer
        player={player}
        settings={settings}
        bridge={bridge}
        app={app}
      />,
    );
    try {
      fireEvent.click(
        screen.getByRole("button", { name: "Open Listening View" }),
      );
      fireEvent.click(
        screen.getByRole("button", {
          name: "Audio preparation, 90 percent, running",
        }),
      );
      expect(
        screen.getByRole("dialog", { name: "Audio Preparation" }),
      ).toBeTruthy();
      fireEvent.click(screen.getByText("Pause rendering"));
      expect(controlPreparation).toHaveBeenCalledWith("article", "pause");
      fireEvent.click(screen.getByText("Resume rendering"));
      expect(controlPreparation).toHaveBeenCalledWith("article", "resume");
      expect(player.activeText?.pause).not.toHaveBeenCalled();
      expect(player.activeText?.play).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  it("routes mobile Listening View to the native leaf without opening a modal", async () => {
    const player = makeObservable(samplePlayer(false), {
      activeText: observable.ref,
    });
    const bridge = {
      ...phoneBridge(),
      openNativeListeningView: vi.fn(async () => undefined),
    };
    const settings = await createTestSettingsStore();
    await settings.updateSettings({ autoOpenListeningView: true });
    const app = {
      workspace: {
        getActiveViewOfType: () => ({
          file: { path: bridge.activeMarkdownPath },
        }),
      },
    } as unknown as App;
    const open = vi.spyOn(ListeningViewModal.prototype, "open");
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const view = render(
      <GlobalMobilePlayer
        player={player}
        settings={settings}
        bridge={bridge}
        app={app}
      />,
    );
    try {
      fireEvent.click(
        screen.getByRole("button", { name: "Open Listening View" }),
      );
      expect(bridge.openNativeListeningView).toHaveBeenCalledWith("manual");
      expect(player.activeText).toBeNull();
      act(() =>
        runInAction(() => {
          player.activeText = samplePlayer(true).activeText;
        }),
      );
      expect(bridge.openNativeListeningView).toHaveBeenLastCalledWith("auto");
      expect(open).not.toHaveBeenCalled();
      expect(player.closePlayer).not.toHaveBeenCalled();
      hidden.mockReturnValue(true);
      act(() =>
        runInAction(() => {
          player.activeText = samplePlayer(true).activeText;
        }),
      );
      expect(bridge.openNativeListeningView).toHaveBeenCalledTimes(2);
    } finally {
      view.unmount();
      hidden.mockRestore();
      open.mockRestore();
    }
  });

  it("opens Listening View directly from the idle dock without playing audio", async () => {
    const player = samplePlayer(false);
    const bridge = phoneBridge();
    const settings = await createTestSettingsStore();
    await settings.updateSettings({ autoOpenListeningView: false });
    const app = {
      workspace: {
        getActiveViewOfType: () => ({
          file: { path: bridge.activeMarkdownPath },
        }),
      },
    } as unknown as App;
    const open = vi.spyOn(ListeningViewModal.prototype, "open");
    const view = render(
      <GlobalMobilePlayer
        player={player}
        settings={settings}
        bridge={bridge}
        app={app}
      />,
    );
    try {
      fireEvent.click(
        screen.getByRole("button", { name: "Open Listening View" }),
      );
      expect(open).toHaveBeenCalledOnce();
      expect(player.activeText).toBeNull();
      expect(bridge.playSelection).not.toHaveBeenCalled();
      expect(
        screen.queryByRole("button", { name: "Open Listening View" }),
      ).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Back to note" }));
      expect(
        screen.getByRole("button", { name: "Open Listening View" }),
      ).toBeTruthy();
    } finally {
      view.unmount();
      open.mockRestore();
    }
  });

  it("opens the reader once for new foreground playback and respects manual dismissal", async () => {
    const player = makeObservable(samplePlayer(false), {
      activeText: observable.ref,
    });
    const bridge = phoneBridge();
    const settings = await createTestSettingsStore();
    const app = {
      workspace: {
        getActiveViewOfType: () => ({
          file: { path: bridge.activeMarkdownPath },
        }),
      },
    } as unknown as App;
    const open = vi.spyOn(ListeningViewModal.prototype, "open");
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const renderPlayer = () => (
      <GlobalMobilePlayer
        player={player}
        settings={settings}
        bridge={bridge}
        app={app}
      />
    );
    const view = render(renderPlayer());
    try {
      expect(open).not.toHaveBeenCalled();
      act(() =>
        runInAction(() => {
          player.activeText = samplePlayer(true).activeText;
        }),
      );
      expect(open).toHaveBeenCalledOnce();
      fireEvent.click(screen.getByRole("button", { name: "Back to note" }));
      expect(player.activeText?.pause).not.toHaveBeenCalled();
      view.rerender(renderPlayer());
      expect(open).toHaveBeenCalledOnce();
      act(() =>
        runInAction(() => {
          player.activeText = samplePlayer(true).activeText;
        }),
      );
      expect(open).toHaveBeenCalledTimes(2);
    } finally {
      view.unmount();
      hidden.mockRestore();
      open.mockRestore();
    }
  });

  it("reopens a seen track on explicit in-app Play but not on external resume", async () => {
    const player = samplePlayer(true);
    const track = player.activeText!;
    const playing = observable.box(false);
    Object.defineProperty(track, "isPlaying", {
      get: () => playing.get(),
    });
    vi.mocked(track.play).mockImplementation(() => {
      runInAction(() => playing.set(true));
    });
    const bridge = makeObservable(
      {
        ...phoneBridge(),
        listeningViewRequest: 0,
        recordReaderEvent: vi.fn(),
      },
      { listeningViewRequest: observable },
    );
    const settings = await createTestSettingsStore();
    const app = {
      workspace: {
        getActiveViewOfType: () => ({
          file: { path: bridge.activeMarkdownPath },
        }),
      },
    } as unknown as App;
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const open = vi.spyOn(ListeningViewModal.prototype, "open");
    const view = render(
      <GlobalMobilePlayer
        player={player}
        settings={settings}
        bridge={bridge}
        app={app}
      />,
    );
    try {
      expect(open).not.toHaveBeenCalled();
      // A track already present at mount must not open on external resume.
      act(() => runInAction(() => playing.set(true)));
      expect(open).not.toHaveBeenCalled();
      act(() => runInAction(() => playing.set(false)));
      fireEvent.click(screen.getByRole("button", { name: "Play" }));
      expect(open).toHaveBeenCalledOnce();
      expect(bridge.recordReaderEvent).toHaveBeenCalledWith(
        "reader-open-resume",
      );
      fireEvent.click(screen.getByRole("button", { name: "Back to note" }));

      // Native/AirPods resume changes playback state but sends no UI request.
      act(() => runInAction(() => playing.set(false)));
      act(() => runInAction(() => playing.set(true)));
      expect(open).toHaveBeenCalledOnce();

      // The in-app command requests the reader before native play resolves.
      act(() => runInAction(() => playing.set(false)));
      act(() =>
        runInAction(() => {
          bridge.listeningViewRequest++;
        }),
      );
      expect(open).toHaveBeenCalledTimes(2);
      act(() => runInAction(() => playing.set(true)));
      expect(open).toHaveBeenCalledTimes(2);
      fireEvent.click(screen.getByRole("button", { name: "Back to note" }));
      await act(async () => {
        await settings.updateSettings({ autoOpenListeningView: false });
      });
      act(() => runInAction(() => playing.set(false)));
      fireEvent.click(screen.getByRole("button", { name: "Play" }));
      expect(open).toHaveBeenCalledTimes(2);
    } finally {
      view.unmount();
      hidden.mockRestore();
      open.mockRestore();
    }
  });

  it("does not open the reader for opted-out or hidden playback", async () => {
    const player = makeObservable(samplePlayer(false), {
      activeText: observable.ref,
    });
    const bridge = phoneBridge();
    const settings = await createTestSettingsStore();
    await settings.updateSettings({ autoOpenListeningView: false });
    const app = {
      workspace: {
        getActiveViewOfType: () => ({
          file: { path: bridge.activeMarkdownPath },
        }),
      },
    } as unknown as App;
    const open = vi.spyOn(ListeningViewModal.prototype, "open");
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const renderPlayer = () => (
      <GlobalMobilePlayer
        player={player}
        settings={settings}
        bridge={bridge}
        app={app}
      />
    );
    const view = render(renderPlayer());
    try {
      act(() =>
        runInAction(() => {
          player.activeText = samplePlayer(true).activeText;
        }),
      );
      expect(open).not.toHaveBeenCalled();
      await act(async () => {
        await settings.updateSettings({ autoOpenListeningView: true });
      });
      hidden.mockReturnValue(true);
      act(() =>
        runInAction(() => {
          player.activeText = samplePlayer(true).activeText;
        }),
      );
      hidden.mockReturnValue(false);
      view.rerender(
        <GlobalMobilePlayer
          player={player}
          settings={settings}
          bridge={{ ...bridge }}
          app={app}
        />,
      );
      expect(open).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      hidden.mockRestore();
      open.mockRestore();
    }
  });

  it("places the note dock below a floating phone header, not under the status bar", async () => {
    const player = samplePlayer(true);
    const settings = await createTestSettingsStore();
    await settings.updateSettings({ floatingPlayerPosition: "top" });
    const noteRoot = document.createElement("div");
    noteRoot.innerHTML =
      '<div class="view-header"></div><div class="view-content"><div class="markdown-preview-view"></div></div>';
    document.body.append(noteRoot);
    const rectangle = (top: number, bottom: number): DOMRect =>
      ({
        top,
        bottom,
        height: bottom - top,
        left: 0,
        right: 390,
        width: 390,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;
    const header = noteRoot.querySelector<HTMLElement>(".view-header")!;
    header.getBoundingClientRect = vi.fn(() => rectangle(75, 150));
    const normalRect = HTMLElement.prototype.getBoundingClientRect;
    const geometry = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement): DOMRect {
        if (this.classList.contains("tts-global-mobile-host"))
          return rectangle(0, 0);
        return normalRect.call(this);
      });
    const view = {
      file: { path: "Articles/Whose Leash.md" },
      containerEl: noteRoot,
      getViewType: () => "markdown",
    };
    const activeLeaf = { view };
    const app = {
      workspace: {
        activeLeaf,
        getActiveViewOfType: vi.fn(() => view),
        on: vi.fn(),
        off: vi.fn(),
      },
    };
    let host: GlobalMobilePlayerHost | undefined;
    try {
      host = new GlobalMobilePlayerHost(
        player,
        settings,
        phoneBridge(),
        app as unknown as App,
      );
      const dock = noteRoot.querySelector<HTMLElement>(
        ".tts-global-mobile-host",
      );
      expect(dock?.parentElement).toBe(noteRoot.querySelector(".view-content"));
      expect(dock?.style.marginTop).toBe("150px");
      expect(player.activeText?.position).toBe(73);
      expect(player.activeText?.pause).not.toHaveBeenCalled();
    } finally {
      host?.destroy();
      geometry.mockRestore();
      noteRoot.remove();
    }
  });

  it("reserves only the overlap with the visible mobile navigation bar", async () => {
    const player = samplePlayer(true);
    const settings = await createTestSettingsStore();
    await settings.updateSettings({ floatingPlayerPosition: "bottom" });
    const noteRoot = document.createElement("div");
    noteRoot.innerHTML = '<div class="view-content"></div>';
    const nav = document.createElement("div");
    nav.className = "mobile-navbar";
    document.body.append(noteRoot, nav);
    const rectangle = (top: number, bottom: number): DOMRect =>
      ({
        top,
        bottom,
        height: bottom - top,
        left: 0,
        right: 390,
        width: 390,
      }) as DOMRect;
    const content = noteRoot.querySelector<HTMLElement>(".view-content")!;
    content.getBoundingClientRect = () => rectangle(100, 820);
    nav.getBoundingClientRect = () => rectangle(740, 790);
    const view = {
      file: { path: "Articles/Whose Leash.md" },
      containerEl: noteRoot,
      getViewType: () => "markdown",
    };
    const handlers = new Map<string, () => void>();
    const app = {
      workspace: {
        activeLeaf: { view },
        getActiveViewOfType: () => view,
        on: (name: string, handler: () => void) => handlers.set(name, handler),
        off: (name: string) => handlers.delete(name),
      },
    } as unknown as App;
    const host = new GlobalMobilePlayerHost(
      player,
      settings,
      phoneBridge(),
      app,
    );
    try {
      const dock = content.querySelector<HTMLElement>(
        ".tts-global-mobile-host",
      );
      expect(dock?.style.marginBottom).toBe("80px");
      nav.style.display = "none";
      handlers.get("layout-change")?.();
      expect(dock?.style.marginBottom).toBe("0px");
      nav.style.display = "";
      nav.getBoundingClientRect = () => rectangle(820, 870);
      handlers.get("layout-change")?.();
      expect(dock?.style.marginBottom).toBe("0px");
      nav.getBoundingClientRect = () => rectangle(740, 790);
      handlers.get("layout-change")?.();
      expect(dock?.style.marginBottom).toBe("80px");
      await settings.updateSettings({ floatingPlayerPosition: "top" });
      expect(dock?.style.marginBottom).toBe("0px");
      expect(player.activeText?.pause).not.toHaveBeenCalled();
    } finally {
      host.destroy();
      noteRoot.remove();
      nav.remove();
    }
  });

  it("honors dock position and detaches for a file picker without stopping audio", async () => {
    const player = samplePlayer(true);
    const bridge = phoneBridge();
    const settings = await createTestSettingsStore();
    const noteRoot = document.createElement("div");
    noteRoot.innerHTML =
      '<div class="view-header"></div><div class="view-content"><div class="markdown-preview-view"><h1>Article</h1></div></div>';
    document.body.append(noteRoot);
    const view = {
      file: { path: "Articles/Whose Leash.md" },
      containerEl: noteRoot,
      getViewType: () => "markdown",
    };
    const picker = { getViewType: () => "file-picker" };
    const handlers = new Map<string, () => void>();
    const activeLeaf: { view: typeof view | typeof picker } = { view };
    const app = {
      workspace: {
        activeLeaf,
        getActiveViewOfType: vi.fn(() =>
          activeLeaf.view === view ? view : null,
        ),
        on: vi.fn((name: string, handler: () => void) => {
          handlers.set(name, handler);
          return {};
        }),
        off: vi.fn((name: string) => handlers.delete(name)),
      },
    };
    const host = new GlobalMobilePlayerHost(
      player,
      settings,
      bridge,
      app as unknown as App,
    );
    const container = noteRoot.querySelector(".tts-global-mobile-host");
    const content = noteRoot.querySelector(".view-content");
    try {
      expect(container).not.toBeNull();
      // The dock must be BELOW the view header/status inset, not its sibling.
      expect(noteRoot.firstElementChild?.className).toBe("view-header");
      expect(container?.parentElement).toBe(content);
      expect(content?.lastElementChild).toBe(container);
      expect(container?.previousElementSibling?.className).toBe(
        "markdown-preview-view",
      );
      await settings.updateSettings({ floatingPlayerPosition: "top" });
      expect(content?.firstElementChild).toBe(container);
      expect(
        document.body.querySelector(":scope > .tts-global-mobile-host"),
      ).toBeNull();

      activeLeaf.view = picker;
      handlers.get("active-leaf-change")?.();
      expect(container?.isConnected).toBe(false);
      expect(player.activeText?.position).toBe(73);
      expect(player.activeText?.pause).not.toHaveBeenCalled();

      activeLeaf.view = view;
      handlers.get("file-open")?.();
      expect(container?.parentElement).toBe(content);
      expect(content?.firstElementChild).toBe(container);
      expect(container?.nextElementSibling?.className).toBe(
        "markdown-preview-view",
      );
    } finally {
      host.destroy();
      noteRoot.remove();
    }
    expect(handlers.size).toBe(0);
  });

  it("never shows the phone dock over a non-note view even with an active track", async () => {
    const settings = await createTestSettingsStore();
    const width = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 390,
    });
    try {
      render(
        <GlobalMobilePlayer
          player={samplePlayer(true)}
          settings={settings}
          bridge={{
            ...phoneBridge(),
            activeViewType: "file-picker",
            activeMarkdownPath: null,
          }}
        />,
      );
      expect(screen.queryByRole("group", { name: "Aloud player" })).toBeNull();
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: width,
      });
    }
  });

  it("treats an older session as another article after navigation", async () => {
    const player = samplePlayer(true);
    const bridge = { ...phoneBridge(), activeMarkdownPath: "Articles/New.md" };
    const settings = await createTestSettingsStore();
    const original = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 390,
    });
    try {
      render(
        <GlobalMobilePlayer
          player={player}
          settings={settings}
          bridge={bridge}
        />,
      );
      expect(screen.queryByText("74/85")).toBeNull();
      expect(
        screen
          .getByRole("button", { name: "Previous sentence" })
          .hasAttribute("disabled"),
      ).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Play" }));
      expect(bridge.playSelection).toHaveBeenCalledOnce();
      expect(player.activeText?.play).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: original,
      });
    }
  });
  it("keeps the selected Reader phrase when tapping More collapses selection", async () => {
    const player = samplePlayer(false);
    const bridge = phoneBridge();
    const anchor = {
      sourcePath: "Article.md",
      renderedText: "The particular sentence I selected",
    };
    bridge.captureReadingSelection.mockReturnValueOnce(anchor);
    const settings = await createTestSettingsStore();
    const previousWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 390,
    });
    try {
      render(
        <GlobalMobilePlayer
          player={player}
          settings={settings}
          bridge={bridge}
        />,
      );
      const more = screen.getByRole("button", { name: "More Aloud controls" });
      fireEvent.pointerDown(more);
      fireEvent.click(more);
      fireEvent.click(screen.getByText("Read from…"));
      fireEvent.click(
        screen.getByRole("button", { name: "Play from here to end" }),
      );
      expect(bridge.playFromHere).toHaveBeenCalledWith(anchor);
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: previousWidth,
      });
    }
  });

  it("shows a play action on an idle Markdown note, without an editor", async () => {
    const player = samplePlayer(false);
    const bridge = phoneBridge();
    const settings = await createTestSettingsStore();
    const previousWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 390,
    });
    try {
      render(
        <GlobalMobilePlayer
          player={player}
          settings={settings}
          bridge={bridge}
        />,
      );
      expect(screen.getByRole("group", { name: "Aloud player" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Play" }));
      expect(bridge.playSelection).toHaveBeenCalledOnce();
      expect(
        screen
          .getByRole("button", { name: "Previous sentence" })
          .hasAttribute("disabled"),
      ).toBe(true);
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: previousWidth,
      });
    }
  });

  it("keeps previous, pause and next wired to the same active AudioStore", async () => {
    const player = samplePlayer(true);
    const settings = await createTestSettingsStore();
    const previousWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 390,
    });
    try {
      render(
        <GlobalMobilePlayer
          player={player}
          settings={settings}
          bridge={phoneBridge()}
        />,
      );
      expect(screen.getByText("74/85")).toBeTruthy();
      fireEvent.click(
        screen.getByRole("button", { name: "Previous sentence" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      fireEvent.click(screen.getByRole("button", { name: "Next sentence" }));
      expect(player.activeText?.setPosition).toHaveBeenCalledWith(72);
      expect(player.activeText?.pause).toHaveBeenCalledOnce();
      expect(player.activeText?.setPosition).toHaveBeenCalledWith(74);
      fireEvent.click(
        screen.getByRole("button", { name: "More Aloud controls" }),
      );
      expect(
        screen.getByRole("dialog", { name: "Listening Options" }),
      ).toBeTruthy();
      expect(screen.getByText("Audio library")).toBeTruthy();
      expect(screen.queryByText("Playback speed")).toBeNull();
      expect(screen.queryByText("Stop playback")).toBeNull();
      expect(screen.queryByText("Play whole note from start")).toBeNull();
      expect(screen.queryByText("Playback engine")).toBeNull();
      expect(screen.queryByText("Open Saved Prepared Player")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: previousWidth,
      });
    }
  });

  it("offers Listening View for a recorded version of the open note without claiming text alignment", async () => {
    const player = samplePlayer(true);
    const bridge = phoneBridge();
    const settings = await createTestSettingsStore();
    Object.assign(player.activeText!.audio, {
      sourcePath: undefined,
      recording: {
        id: "saved",
        path: bridge.activeMarkdownPath,
        count: 85,
        read: vi.fn(),
      },
    });
    const app = {} as App;
    const view = render(
      <GlobalMobilePlayer
        player={player}
        settings={settings}
        bridge={bridge}
        app={app}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "More Aloud controls" }),
    );
    expect(screen.getByText("Open Listening View")).toBeTruthy();
    expect(screen.queryByText("Follow spoken text")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    view.rerender(
      <GlobalMobilePlayer
        player={player}
        settings={settings}
        bridge={{ ...bridge, activeMarkdownPath: "Other.md" }}
        app={app}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "More Aloud controls" }),
    );
    expect(screen.queryByText("Open Listening View")).toBeNull();
    expect(player.activeText?.pause).not.toHaveBeenCalled();
  });

  it("shows live activity and exposes existing actions in Listening Options", async () => {
    const player = samplePlayer(true);
    const settings = await createTestSettingsStore();
    await settings.updateSettings({ modelProvider: "speechify" });
    const bridge = {
      ...phoneBridge(),
      openPronunciationDictionary: vi.fn(),
      readPlaybackDashboard: vi.fn(() => ({
        pluginVersion: "test",
        actualEngine: "playlist" as const,
        reading: "Live: sentence group 74 of 85",
        rendering: "Recorded vault chunks: 80/85 · running",
        native: { playing: true, stalled: false, time: 10, ahead: 30 },
        synthesis: {
          provider: "speechify",
          budget: 500000,
          gate: {
            initialized: true,
            active: true,
            queued: 2,
            charactersUsed: 1000,
            startsInLastMinute: 1,
            waitMs: 0,
          },
        },
      })),
    };
    render(
      <GlobalMobilePlayer
        player={player}
        settings={settings}
        bridge={bridge}
      />,
    );
    const more = () =>
      fireEvent.click(
        screen.getByRole("button", { name: "More Aloud controls" }),
      );
    more();
    fireEvent.click(screen.getByText("Advanced"));
    fireEvent.click(screen.getByText("Playback diagnostics"));
    expect(
      screen.getByText("Buffered ahead: 30.0 s of media audio."),
    ).toBeTruthy();
    expect(
      screen.getByText("Recorded vault chunks: 80/85 · running"),
    ).toBeTruthy();
    expect(
      screen.getByRole("progressbar", { name: "Local character budget used" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to advanced" }));
    expect(screen.getByRole("dialog", { name: "Advanced" })).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Back to listening options" }),
    );
    fireEvent.click(screen.getByText("Pronunciation dictionary"));
    expect(bridge.openPronunciationDictionary).toHaveBeenCalledOnce();
    more();
    fireEvent.click(screen.getByText("Read from…"));
    fireEvent.click(screen.getByText("Play from clipboard (may use TTS)"));
    expect(bridge.playClipboard).toHaveBeenCalledOnce();
    more();
    fireEvent.click(screen.getByText("Aloud settings"));
    expect(bridge.openSettings).toHaveBeenCalledOnce();
  });

  it("reuses the rendered playlist timeline on native clock events", async () => {
    const player = samplePlayer(true);
    const settings = await createTestSettingsStore();
    let notify: (() => void) | undefined;
    const timeline = {
      starts: Array.from({ length: 85 }, (_, i) => i * 5),
      duration: 425,
      complete: true,
      verifiedOffline: true,
    };
    const playlistTime = vi.fn(() => 60);
    const detach = vi.fn();
    const bridge = {
      ...phoneBridge(),
      playlistTimeline: timeline,
      playlistTime,
      observePlaylistTime: (listener: () => void) => {
        notify = listener;
        return detach;
      },
    };
    const view = render(
      <GlobalMobilePlayer
        player={player}
        settings={settings}
        bridge={bridge}
      />,
    );
    expect(notify).toBeDefined();
    playlistTime.mockClear();
    act(() => notify?.());
    expect(playlistTime).toHaveBeenCalledWith(timeline);
    playlistTime.mockClear();
    player.activeText = null;
    act(() => notify?.());
    expect(playlistTime).not.toHaveBeenCalled();
    view.unmount();
    expect(detach).toHaveBeenCalled();
  });

  it("keeps fixed-second seeks in the navigation sheet, not in More", async () => {
    const player = samplePlayer(true);
    const settings = await createTestSettingsStore();
    const bridge = {
      ...phoneBridge(),
      playlistTimeline: {
        starts: Array.from({ length: 85 }, (_, i) => i * 5),
        duration: 425,
        complete: true,
        verifiedOffline: true,
      },
      playlistTime: () => 60,
      seekPlaylistTime: vi.fn(),
    };
    render(
      <GlobalMobilePlayer
        player={player}
        settings={settings}
        bridge={bridge}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "More Aloud controls" }),
    );
    expect(screen.queryByText("−15 sec")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Go to sentence, 74 of 85" }),
    );
    fireEvent.click(screen.getByText("−15 sec"));
    fireEvent.click(screen.getByText("+15 sec"));
    expect(bridge.seekPlaylistTime.mock.calls).toEqual([[45], [75]]);
    expect(player.activeText?.pause).not.toHaveBeenCalled();
  });

  it("jumps to the playing line without altering audio position", async () => {
    const player = samplePlayer(true);
    const bridge = phoneBridge();
    const settings = await createTestSettingsStore();
    const before = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 390,
    });
    try {
      render(
        <GlobalMobilePlayer
          player={player}
          settings={settings}
          bridge={bridge}
        />,
      );
      fireEvent.click(
        screen.getByRole("button", { name: "More Aloud controls" }),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Return to spoken text" }),
      );
      expect(bridge.jumpToPlayingLine).toHaveBeenCalledOnce();
      expect(player.activeText?.position).toBe(73);
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: before,
      });
    }
  });

  it("hides Aloud on excluded notes even when unrelated audio is active", async () => {
    const player = samplePlayer(true);
    const settings = await createTestSettingsStore();
    const previousWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 390,
    });
    try {
      const bridge = phoneBridge();
      const view = render(
        <GlobalMobilePlayer
          player={player}
          settings={settings}
          bridge={bridge}
        />,
      );
      expect(screen.getByRole("group", { name: "Aloud player" })).toBeTruthy();
      view.rerender(
        <GlobalMobilePlayer
          player={player}
          settings={settings}
          bridge={{ ...bridge, isExcludedContext: true }}
        />,
      );
      expect(screen.queryByRole("group", { name: "Aloud player" })).toBeNull();
      expect(player.activeText?.position).toBe(73);
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: previousWidth,
      });
    }
  });

  it("shows a persistent Mac toolbar with the full menu", async () => {
    const player = samplePlayer(true);
    const settings = await createTestSettingsStore();
    render(
      <GlobalMobilePlayer
        player={player}
        settings={settings}
        bridge={{ ...phoneBridge(), isMobile: () => false }}
      />,
    );
    expect(screen.getByRole("group", { name: "Aloud player" })).toBeTruthy();
    expect(screen.getByText("74/85")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Previous sentence" }));
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    fireEvent.click(screen.getByRole("button", { name: "Next sentence" }));
    expect(player.activeText?.setPosition).toHaveBeenCalledWith(72);
    expect(player.activeText?.pause).toHaveBeenCalledOnce();
    expect(player.activeText?.setPosition).toHaveBeenCalledWith(74);
    fireEvent.click(
      screen.getByRole("button", { name: "More Aloud controls" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Listening Options" }),
    ).toBeTruthy();
    expect(screen.getByText("Audio library")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers play on an idle Mac Reading View note", async () => {
    const player = samplePlayer(false);
    const bridge = { ...phoneBridge(), isMobile: () => false };
    const settings = await createTestSettingsStore();
    render(
      <GlobalMobilePlayer
        player={player}
        settings={settings}
        bridge={bridge}
      />,
    );
    expect(screen.getByRole("group", { name: "Aloud player" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(bridge.playSelection).toHaveBeenCalledOnce();
  });

  it("hides the idle dock outside Markdown notes", async () => {
    const player = samplePlayer(false);
    const settings = await createTestSettingsStore();
    render(
      <GlobalMobilePlayer
        player={player}
        settings={settings}
        bridge={{
          ...phoneBridge(),
          isMobile: () => false,
          activeViewType: "empty",
        }}
      />,
    );
    expect(screen.queryByRole("group", { name: "Aloud player" })).toBeNull();
  });

  it("moves the desktop footer between note panes without mounting in the workspace", async () => {
    const settings = await createTestSettingsStore();
    const createView = (): {
      file: { path: string };
      containerEl: HTMLElement;
      getViewType: () => string;
    } => {
      const containerEl = document.createElement("div");
      containerEl.innerHTML =
        '<div class="view-content"><div class="markdown-reading-view"></div></div>';
      document.body.append(containerEl);
      return {
        containerEl,
        file: { path: "Articles/Whose Leash.md" },
        getViewType: () => "markdown",
      };
    };
    const first = createView();
    const second = createView();
    const activeLeaf = { view: first };
    const handlers = new Map<string, () => void>();
    const app = {
      workspace: {
        activeLeaf,
        getActiveViewOfType: () => activeLeaf.view,
        on: (name: string, handler: () => void): void => {
          handlers.set(name, handler);
        },
        off: (name: string): void => {
          handlers.delete(name);
        },
      },
    } as unknown as App;
    const player = samplePlayer(true);
    const host = new GlobalMobilePlayerHost(
      player,
      settings,
      { ...phoneBridge(), isMobile: () => false },
      app,
    );
    try {
      const footer =
        first.containerEl.querySelector(".view-content")?.lastElementChild;
      expect(footer?.classList.contains("tts-global-desktop-host")).toBe(true);
      expect(
        second.containerEl.querySelector(".tts-global-desktop-host"),
      ).toBeNull();
      activeLeaf.view = second;
      handlers.get("active-leaf-change")?.();
      expect(
        second.containerEl.querySelector(".view-content")?.lastElementChild,
      ).toBe(footer);
      expect(
        first.containerEl.querySelector(".tts-global-desktop-host"),
      ).toBeNull();
      expect(player.activeText?.pause).not.toHaveBeenCalled();
    } finally {
      host.destroy();
      first.containerEl.remove();
      second.containerEl.remove();
    }
    expect(document.querySelector(".tts-global-desktop-host")).toBeNull();
  });

  it("wraps Previous from the first sentence to the last and validates direct navigation", async () => {
    const player = samplePlayer(true);
    if (player.activeText) player.activeText.position = 0;
    render(
      <GlobalMobilePlayer
        player={player}
        settings={await createTestSettingsStore()}
        bridge={phoneBridge()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Previous sentence" }));
    expect(player.activeText?.setPosition).toHaveBeenCalledWith(84);
    fireEvent.click(
      screen.getByRole("button", { name: "Go to sentence, 1 of 85" }),
    );
    const field = screen.getByRole("spinbutton");
    fireEvent.change(field, { target: { value: "86" } });
    fireEvent.submit(field.closest("form")!);
    expect(player.activeText?.setPosition).toHaveBeenCalledTimes(1);
    fireEvent.change(field, { target: { value: "50" } });
    fireEvent.submit(field.closest("form")!);
    expect(player.activeText?.setPosition).toHaveBeenLastCalledWith(49);
  });
});
