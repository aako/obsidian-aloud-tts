import { fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import type { AudioStore } from "open-tts";
import type { App } from "obsidian";
import type { PreparedPlaybackPanel } from "./PreparedPlaybackPanel";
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
          goToPrevious: vi.fn(),
          goToNext: vi.fn(),
        }
      : null,
    closePlayer: vi.fn(),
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

describe("global phone dock", () => {
  it("mounts the same prepared session in the matching note dock", async () => {
    const settings = await createTestSettingsStore();
    const element = document.createElement("div");
    element.textContent = "Prepared session controls";
    const preparedPlayback = {
      element,
      sourcePath: "Articles/Whose Leash.md",
    } as PreparedPlaybackPanel;
    const bridge = { ...phoneBridge(), preparedPlayback };
    const width = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 390,
    });
    const player = samplePlayer(false);
    try {
      const view = render(
        <GlobalMobilePlayer
          player={player}
          settings={settings}
          bridge={bridge}
        />,
      );
      expect(screen.getByText("Experimental")).toBeTruthy();
      expect(screen.getByText("Prepared session controls")).toBe(element);
      view.rerender(
        <GlobalMobilePlayer
          player={player}
          settings={settings}
          bridge={{ ...bridge, activeMarkdownPath: "Other.md" }}
        />,
      );
      expect(screen.queryByText("Prepared session controls")).toBeNull();
      view.rerender(
        <GlobalMobilePlayer
          player={player}
          settings={settings}
          bridge={bridge}
        />,
      );
      expect(screen.getByText("Prepared session controls")).toBe(element);
      expect(player.closePlayer).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: width,
      });
    }
  });

  it("places the note dock below a floating phone header, not under the status bar", async () => {
    const player = samplePlayer(true);
    const settings = await createTestSettingsStore();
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
      expect(dock?.style.marginTop).toBe("158px");
      expect(player.activeText?.position).toBe(73);
      expect(player.activeText?.pause).not.toHaveBeenCalled();
    } finally {
      host?.destroy();
      geometry.mockRestore();
      noteRoot.remove();
    }
  });

  it("mounts above the active note and detaches for a file picker without stopping audio", async () => {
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
      expect(content?.firstElementChild).toBe(container);
      expect(container?.nextElementSibling?.className).toBe(
        "markdown-preview-view",
      );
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
      expect(
        screen.queryByRole("toolbar", { name: "Aloud player" }),
      ).toBeNull();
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
      expect(screen.getByText("New.md")).toBeTruthy();
      expect(screen.getByText("Current note")).toBeTruthy();
      expect(screen.queryByText("74 / 85")).toBeNull();
      expect(
        screen
          .getByRole("button", { name: "Previous sentence" })
          .hasAttribute("disabled"),
      ).toBe(true);
      fireEvent.click(
        screen.getByRole("button", { name: "Play current note" }),
      );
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
      expect(
        screen.getByRole("toolbar", { name: "Aloud player" }),
      ).toBeTruthy();
      expect(screen.getByText("Current note")).toBeTruthy();
      fireEvent.click(
        screen.getByRole("button", { name: "Play current note" }),
      );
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
      expect(screen.getByText("Whose Leash.md")).toBeTruthy();
      expect(screen.getByText("74 / 85")).toBeTruthy();
      fireEvent.click(
        screen.getByRole("button", { name: "Previous sentence" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Pause Aloud" }));
      fireEvent.click(screen.getByRole("button", { name: "Next sentence" }));
      expect(player.activeText?.goToPrevious).toHaveBeenCalledOnce();
      expect(player.activeText?.pause).toHaveBeenCalledOnce();
      expect(player.activeText?.goToNext).toHaveBeenCalledOnce();
      fireEvent.click(
        screen.getByRole("button", { name: "More Aloud controls" }),
      );
      expect(screen.getByLabelText("Aloud playback menu")).toBeTruthy();
      expect(screen.getByText("Manage Article Cache")).toBeTruthy();
      expect(screen.getByText("Copy playback diagnostics")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Close Aloud menu" }));
      expect(screen.queryByLabelText("Aloud playback menu")).toBeNull();
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: previousWidth,
      });
    }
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
        screen.getByRole("button", { name: "Jump to playing line" }),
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

  it("reacts to top and full-width settings without replacing the player", async () => {
    const settings = await createTestSettingsStore();
    const host = new GlobalMobilePlayerHost(samplePlayer(false), settings, {
      ...phoneBridge(),
      isMobile: () => false,
    });
    try {
      const container = document.querySelector(".tts-global-desktop-host");
      expect(container?.classList.contains("tts-player-top")).toBe(false);
      await settings.updateSettings({
        floatingPlayerPosition: "top",
        floatingPlayerWidth: "full",
      });
      expect(container?.classList.contains("tts-player-top")).toBe(true);
      expect(container?.classList.contains("tts-player-full")).toBe(true);
    } finally {
      host.destroy();
    }
  });

  it("hides Aloud on Innermaze notes even when unrelated audio is active", async () => {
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
      expect(
        screen.getByRole("toolbar", { name: "Aloud player" }),
      ).toBeTruthy();
      view.rerender(
        <GlobalMobilePlayer
          player={player}
          settings={settings}
          bridge={{ ...bridge, isInnermazeContext: true }}
        />,
      );
      expect(
        screen.queryByRole("toolbar", { name: "Aloud player" }),
      ).toBeNull();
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
    expect(screen.getByRole("toolbar", { name: "Aloud player" })).toBeTruthy();
    expect(screen.getByText("Whose Leash.md")).toBeTruthy();
    expect(screen.getByText("74 / 85")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Previous sentence" }));
    fireEvent.click(screen.getByRole("button", { name: "Pause Aloud" }));
    fireEvent.click(screen.getByRole("button", { name: "Next sentence" }));
    expect(player.activeText?.goToPrevious).toHaveBeenCalledOnce();
    expect(player.activeText?.pause).toHaveBeenCalledOnce();
    expect(player.activeText?.goToNext).toHaveBeenCalledOnce();
    fireEvent.click(
      screen.getByRole("button", { name: "More Aloud controls" }),
    );
    expect(screen.getByLabelText("Aloud playback menu")).toBeTruthy();
    expect(screen.getByText("Manage Article Cache")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close Aloud menu" }));
    expect(screen.queryByLabelText("Aloud playback menu")).toBeNull();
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
    expect(screen.getByRole("toolbar", { name: "Aloud player" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Play current note" }));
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
    expect(screen.queryByRole("toolbar", { name: "Aloud player" })).toBeNull();
  });

  it("does not show a Mac bar on a mobile tablet", async () => {
    const player = samplePlayer(true);
    const settings = await createTestSettingsStore();
    const before = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1024,
    });
    try {
      render(
        <GlobalMobilePlayer
          player={player}
          settings={settings}
          bridge={phoneBridge()}
        />,
      );
      expect(
        screen.queryByRole("toolbar", { name: "Aloud player" }),
      ).toBeNull();
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: before,
      });
    }
  });

  it("mounts and removes the app-level Mac host", async () => {
    const settings = await createTestSettingsStore();
    const host = new GlobalMobilePlayerHost(samplePlayer(false), settings, {
      ...phoneBridge(),
      isMobile: () => false,
    });
    try {
      expect(
        await screen.findByRole("toolbar", { name: "Aloud player" }),
      ).toBeTruthy();
      expect(document.querySelector(".tts-global-desktop-host")).toBeTruthy();
    } finally {
      host.destroy();
    }
    expect(document.querySelector(".tts-global-desktop-host")).toBeNull();
  });
});
