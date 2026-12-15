import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { createPortal } from "react-dom";
import { observer } from "mobx-react-lite";
import { reaction } from "mobx";
import { MarkdownView, Notice, type App } from "obsidian";
import {
  type AudioStore,
  type TTSPluginSettingsStore,
  createTTSActions,
} from "open-tts";
import {
  playlistSentenceAtTime,
  recordingAlignmentLabel,
  recordingAlignmentStatus,
} from "../ArticleManifest";
import type { ObsidianBridge, ReadingSelectionAnchor } from "../ObsidianBridge";
import {
  PlaybackDisclosure,
  TransportIcon,
  type PlaybackDisclosurePage,
} from "./PlaybackDisclosure";
import {
  adjacentPlaybackRate,
  idlePlayback,
  formatPlaybackTime,
  playbackRateLabel,
  type PlaybackPresentation,
} from "./PlaybackPresentation";
import { PlaybackTimeline } from "./PlaybackTimeline";
import { PlaybackDashboard } from "./PlaybackDashboard";
import {
  ListeningView,
  ListeningViewContent,
  ListeningViewModal,
  recordedListeningTrack,
} from "./ListeningView";

/** The active Markdown pane owns the controls. Playback does not depend on it. */
export class GlobalMobilePlayerHost {
  private readonly container: HTMLElement;
  private readonly root: Root;
  private readonly mobile: boolean;
  private mountFrame: number | null = null;
  private disposeMountSettings?: () => void;

  constructor(
    player: AudioStore,
    private readonly settings: TTSPluginSettingsStore,
    private readonly bridge: ObsidianBridge,
    private readonly app?: App,
  ) {
    this.container = document.createElement("div");
    this.mobile = bridge.isMobile();
    this.container.className = this.mobile
      ? "tts-global-mobile-host"
      : "tts-global-desktop-host";
    this.root = createRoot(this.container);
    this.root.render(
      <GlobalMobilePlayer
        player={player}
        settings={settings}
        bridge={bridge}
        app={app}
      />,
    );
    if (app) {
      app.workspace.on("active-leaf-change", this.onWorkspaceChange);
      app.workspace.on("file-open", this.onWorkspaceChange);
      app.workspace.on("layout-change", this.onWorkspaceChange);
      window.addEventListener("resize", this.onWorkspaceChange);
      if (this.mobile) {
        window.visualViewport?.addEventListener(
          "resize",
          this.onWorkspaceChange,
        );
        document.addEventListener("transitionend", this.onNavigationTransition);
      }
      this.disposeMountSettings = reaction(
        () => [
          settings.settings.floatingPlayerPosition,
          bridge.isExcludedContext,
        ],
        () => this.onWorkspaceChange(),
      );
      this.onWorkspaceChange();
    }
  }

  private controlsRoot(): HTMLElement | null | undefined {
    if (this.bridge.nativeListeningActive)
      return this.app?.workspace.activeLeaf?.view.containerEl.querySelector<HTMLElement>(
        ".aloud-native-listening-root",
      );
    if (!this.container.isConnected) return undefined;
    return this.bridge.isListeningViewOpen
      ? this.container.ownerDocument.querySelector<HTMLElement>(
          ".tts-listening-view",
        )
      : this.container;
  }

  openControls(page: "sentence" | "speed" | "diagnostics"): boolean {
    const trigger = this.controlsRoot()?.querySelector<HTMLButtonElement>(
      `[data-disclosure="${page}"]`,
    );
    if (!trigger || trigger.disabled) return false;
    trigger.click();
    return true;
  }

  returnToSpokenText(): boolean {
    if (!this.bridge.isListeningViewOpen && !this.bridge.nativeListeningActive)
      return false;
    const trigger = this.controlsRoot()?.querySelector<HTMLButtonElement>(
      "[data-listening-return]",
    );
    trigger?.click();
    return !!trigger;
  }

  private updateMount(): void {
    const workspace = this.app?.workspace;
    const view = workspace?.getActiveViewOfType(MarkdownView);
    if (
      !view?.file ||
      workspace?.activeLeaf?.view !== view ||
      view.getViewType() !== "markdown" ||
      this.bridge.isExcludedContext
    ) {
      this.container.remove();
      return;
    }
    const content = view.containerEl.querySelector(":scope > .view-content");
    if (!(content instanceof HTMLElement)) {
      this.container.remove();
      return;
    }
    const top =
      this.mobile && this.settings.settings.floatingPlayerPosition === "top";
    this.container.dataset.placement = top ? "top" : "bottom";
    this.container.style.marginTop = "0px";
    this.container.style.marginBottom = "0px";
    if (top) {
      if (content.firstElementChild !== this.container)
        content.prepend(this.container);
      this.container.style.marginTop = "0px";
      const header = view.containerEl.querySelector(".view-header");
      const bounds = header?.getBoundingClientRect();
      const safeArea = Number.parseFloat(
        window
          .getComputedStyle(view.containerEl)
          .getPropertyValue("--safe-area-inset-top"),
      );
      const obstruction = Math.max(
        bounds?.height ? bounds.bottom : 0,
        Number.isFinite(safeArea) ? safeArea : 0,
      );
      const gap = Math.ceil(
        obstruction - this.container.getBoundingClientRect().top,
      );
      if (gap > 0) this.container.style.marginTop = `${gap}px`;
    } else {
      if (content.lastElementChild !== this.container)
        content.append(this.container);
      if (this.mobile) {
        const pane = content.getBoundingClientRect();
        let bottom = pane.bottom;
        const doc = content.ownerDocument;
        const win = doc.defaultView ?? window;
        for (const nav of Array.from(
          doc.querySelectorAll<HTMLElement>(".mobile-navbar"),
        )) {
          const style = win.getComputedStyle(nav);
          const bounds = nav.getBoundingClientRect();
          if (
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            style.opacity !== "0" &&
            bounds.width > 0 &&
            bounds.height > 0 &&
            bounds.left < pane.right &&
            bounds.right > pane.left &&
            bounds.bottom > pane.top &&
            bounds.top < pane.bottom &&
            bounds.top >= pane.top
          )
            bottom = Math.min(bottom, bounds.top);
        }
        const gap = Math.max(0, Math.ceil(pane.bottom - bottom));
        if (gap > 0) this.container.style.marginBottom = `${gap}px`;
      }
    }
  }

  private readonly onNavigationTransition = (event: Event): void => {
    if (
      event.target instanceof Element &&
      event.target.closest(".mobile-navbar")
    )
      this.onWorkspaceChange();
  };

  private readonly onWorkspaceChange = (): void => {
    this.updateMount();
    if (this.mountFrame !== null) window.cancelAnimationFrame(this.mountFrame);
    this.mountFrame = window.requestAnimationFrame(() => {
      this.mountFrame = null;
      this.updateMount();
    });
  };

  destroy(): void {
    this.app?.workspace.off("active-leaf-change", this.onWorkspaceChange);
    this.app?.workspace.off("file-open", this.onWorkspaceChange);
    this.app?.workspace.off("layout-change", this.onWorkspaceChange);
    window.removeEventListener("resize", this.onWorkspaceChange);
    window.visualViewport?.removeEventListener(
      "resize",
      this.onWorkspaceChange,
    );
    document.removeEventListener("transitionend", this.onNavigationTransition);
    this.disposeMountSettings?.();
    if (this.mountFrame !== null) window.cancelAnimationFrame(this.mountFrame);
    this.root.unmount();
    this.container.remove();
  }
}

export interface NativeListeningSource {
  path: string;
  title: string;
  source: string;
  contentStart: number;
  contentEl: HTMLElement;
  editNote: () => void;
}

interface Disclosure {
  page: PlaybackDisclosurePage;
  anchor: HTMLButtonElement;
}

export const GlobalMobilePlayer = observer(function GlobalMobilePlayer({
  player,
  settings,
  bridge,
  app,
  nativeSource,
}: {
  player: AudioStore;
  settings: TTSPluginSettingsStore;
  bridge: ObsidianBridge;
  app?: App;
  nativeSource?: NativeListeningSource;
}): React.ReactElement | null {
  const [disclosure, disclose] = React.useState<Disclosure>();
  const close = React.useCallback(() => disclose(undefined), []);
  const closeAndRun = (run: () => void): void => {
    close();
    run();
  };
  const [modalListening, setListening] = React.useState<ListeningViewModal>();
  const listening = nativeSource ?? modalListening;
  const modal = React.useRef<ListeningViewModal>();
  // Host modals are outside the dialog top layer. Return to the note before
  // opening one so the host panel cannot become trapped behind the reader.
  const openHostPanel = (run: () => void): void => {
    close();
    modal.current?.closeWithReason("reader-close-back");
    run();
  };
  const [following, setFollowing] = React.useState(true);
  const [returnRequest, requestReturn] = React.useState(0);
  const [scrubbing, setScrubbing] = React.useState(false);
  const [showObsidianControls, setShowObsidianControls] = React.useState(false);
  const returnToText = (): void => {
    setFollowing(true);
    bridge.recordReaderEvent?.("reader-follow-on");
    requestReturn((value) => value + 1);
  };
  const selection = React.useRef<ReadingSelectionAnchor>();
  const path = bridge.activeMarkdownPath;
  const visible =
    bridge.activeViewType === "markdown" &&
    !!path &&
    !bridge.isExcludedContext &&
    (nativeSource
      ? bridge.nativeListeningActive && nativeSource.path === path
      : !bridge.nativeListeningActive);
  const active =
    (player.activeText?.audio.recording &&
      (!nativeSource || player.activeText.audio.recording.path === path)) ||
    player.activeText?.audio.sourcePath === path
      ? player.activeText
      : undefined;
  const savedReader = React.useMemo(
    () =>
      visible && !active && nativeSource
        ? bridge.savedReaderState?.(nativeSource.path, nativeSource.source)
        : undefined,
    [active, bridge, nativeSource, visible, settings.settings.chunkType],
  );
  const recorded = active?.audio.recording;
  const canReadNote = !recorded || recorded.path === path;
  const recordedTrack = React.useMemo(
    () =>
      recorded && listening
        ? recordedListeningTrack(listening.source, listening.path, recorded)
        : undefined,
    [recorded, listening],
  );
  const canFollowReader = !recorded || !!recordedTrack;
  const alignmentMessage = React.useMemo(
    () =>
      recorded && listening && !recordedTrack
        ? recordingAlignmentLabel[
            recordingAlignmentStatus(
              listening.source,
              recorded.alignment,
              recorded.count,
            )
          ]
        : undefined,
    [recorded, listening, recordedTrack],
  );
  const actions = React.useMemo(
    () => createTTSActions(player, settings, bridge),
    [player, settings, bridge],
  );
  const playlist = active ? bridge.playlistTimeline : undefined;
  const preparation =
    listening && active && canReadNote
      ? bridge.preparationControls?.()
      : undefined;
  const showRenderProgress =
    !!listening && canReadNote && !!bridge.preparationControls;
  const renderPercent = preparation?.total
    ? preparation.recorded >= preparation.total
      ? 100
      : Math.min(
          99,
          Math.round((100 * preparation.recorded) / preparation.total),
        )
    : 0;
  const [, updateClock] = React.useState<number>();
  React.useEffect(() => {
    if (!visible || !active || !playlist?.duration) return;
    return bridge.observePlaylistTime?.(() => {
      if (document.hidden || player.activeText !== active) return;
      const time = bridge.playlistTime?.(playlist);
      updateClock(time === undefined ? undefined : Math.floor(time));
    });
  }, [bridge, visible, player, active, playlist]);
  const playlistElapsed = playlist
    ? bridge.playlistTime?.(playlist)
    : undefined;
  const timeForSentence = React.useCallback(
    (index: number) => playlist?.starts[index],
    [playlist],
  );
  const seekTime = playlist?.duration
    ? (seconds: number) => {
        bridge.seekPlaylistTime?.(seconds);
        updateClock(Math.floor(seconds));
      }
    : undefined;
  const rate = settings.settings.playbackSpeed;

  React.useLayoutEffect(() => {
    close();
    selection.current = undefined;
  }, [path, visible, close]);

  React.useLayoutEffect(() => {
    if (
      modal.current &&
      (!canReadNote || !visible || modal.current.path !== path)
    )
      modal.current.closeWithReason("reader-close-context");
  }, [path, visible, canReadNote]);
  React.useEffect(
    () => () => modal.current?.closeWithReason("reader-close-unmount"),
    [],
  );

  const clearListening = React.useCallback((): void => {
    close();
    setScrubbing(false);
    setListening(undefined);
  }, [close]);
  const openListening = React.useCallback(
    (origin: "manual" | "auto" | "resume" = "manual"): void => {
      if (nativeSource || bridge.nativeListeningActive) return;
      const view = app?.workspace.getActiveViewOfType(MarkdownView);
      if (
        !app ||
        !view?.file ||
        view.file.path !== path ||
        !visible ||
        !canReadNote
      ) {
        if (origin !== "manual")
          bridge.recordReaderEvent?.("reader-auto-skipped-context");
        return;
      }
      if (modal.current) return;
      if (bridge.isMobile() && bridge.openNativeListeningView) {
        void bridge.openNativeListeningView(origin);
        return;
      }
      try {
        const next = new ListeningViewModal(app, view, (reason) => {
          bridge.recordReaderEvent?.(reason);
          modal.current = undefined;
          bridge.setListeningViewOpen?.(false);
          clearListening();
        });
        if (!next.source.trim()) {
          new Notice("Open a note with text to use Listening View.");
          return;
        }
        modal.current = next;
        bridge.setListeningViewOpen?.(true);
        setFollowing(player.autoScrollEnabled);
        next.open();
        setListening(next);
        bridge.recordReaderEvent?.(
          origin === "manual"
            ? "reader-open-manual"
            : origin === "resume"
              ? "reader-open-resume"
              : "reader-open-auto",
        );
      } catch {
        bridge.recordReaderEvent?.("reader-open-failed");
        modal.current?.close();
        bridge.setListeningViewOpen?.(false);
        clearListening();
        new Notice(
          "Listening View could not open. The note is still available.",
        );
      }
    },
    [
      app,
      bridge,
      canReadNote,
      clearListening,
      nativeSource,
      path,
      player,
      visible,
    ],
  );

  // Consume the first playing transition for each track, even if opening is
  // not appropriate then. Returning from another app must never pop a modal.
  const playingTrack = player.activeText?.isPlaying ? player.activeText : null;
  const lastAutoOpenedTrack = React.useRef(player.activeText);
  const autoOpen = settings.settings.autoOpenListeningView;
  const mobile = bridge.isMobile();
  React.useEffect(() => {
    if (!playingTrack || playingTrack === lastAutoOpenedTrack.current) return;
    lastAutoOpenedTrack.current = playingTrack;
    if (!autoOpen || !mobile) return;
    if (document.hidden) {
      bridge.recordReaderEvent?.("reader-auto-skipped-hidden");
      return;
    }
    if (!visible || active !== playingTrack || !canReadNote) {
      bridge.recordReaderEvent?.("reader-auto-skipped-context");
      return;
    }
    openListening("auto");
  }, [
    playingTrack,
    autoOpen,
    mobile,
    visible,
    active,
    canReadNote,
    bridge,
    openListening,
  ]);

  // Explicit in-app Play commands may resume an already-seen track.
  // Media Session and native recovery never issue this request.
  const readerRequest = bridge.listeningViewRequest;
  const handledReaderRequest = React.useRef(readerRequest);
  React.useEffect(() => {
    if (readerRequest === handledReaderRequest.current) return;
    handledReaderRequest.current = readerRequest;
    if (!autoOpen || !mobile) return;
    if (document.hidden) {
      bridge.recordReaderEvent?.("reader-auto-skipped-hidden");
      return;
    }
    // The native play event is asynchronous, especially on iOS. An explicit
    // Play command does not need to wait for it before showing the reader.
    if (!visible || !active || active !== player.activeText || !canReadNote) {
      bridge.recordReaderEvent?.("reader-auto-skipped-context");
      return;
    }
    lastAutoOpenedTrack.current = active;
    openListening("resume");
  }, [
    readerRequest,
    autoOpen,
    mobile,
    player,
    visible,
    active,
    canReadNote,
    bridge,
    openListening,
  ]);

  const jump = React.useCallback(
    (index: number): void => {
      if (
        !active ||
        !Number.isInteger(index) ||
        index < 0 ||
        index >= active.audio.chunks.length
      )
        return;
      active.setPosition(index);
    },
    [active],
  );

  if (!visible) return null;
  const state: PlaybackPresentation = active
    ? {
        phase: active.error
          ? "failed"
          : active.position < 0
            ? "finished"
            : active.isPlaying && active.isLoading
              ? "starting"
              : active.isPlaying && bridge.stablePlaybackStalled
                ? "waiting"
                : active.isPlaying
                  ? "playing"
                  : "paused",
        position:
          active.position < 0
            ? active.audio.chunks.length - 1
            : active.position,
        count: active.audio.chunks.length,
        elapsed: playlistElapsed,
        duration: playlist?.duration || undefined,
        durationIsPartial: playlist ? !playlist.complete : undefined,
        preparedRanges: playlist?.duration
          ? [[0, playlist.duration]]
          : undefined,
        availableOffline: playlist?.verifiedOffline,
      }
    : savedReader
      ? {
          ...idlePlayback,
          position: savedReader.position,
          count: savedReader.article.chunks.length,
          restored: true,
        }
      : idlePlayback;
  const { phase, position, count } = state;
  const show = (
    page: PlaybackDisclosurePage,
    anchor?: HTMLButtonElement,
  ): void => {
    const trigger = anchor ?? disclosure?.anchor;
    if (trigger) disclose({ page, anchor: trigger });
  };
  const step = (direction: 1 | -1): void => {
    if (position === undefined || count < 1) return;
    jump((position + direction + count) % count);
  };
  const cancel =
    phase === "starting" || phase === "waiting" || phase === "seeking";
  const primary = (): void => {
    if (active) {
      if (phase === "failed") bridge.retryCurrentSentence();
      else if (cancel || phase === "playing") active.pause();
      else {
        if (phase === "finished") active.setPosition(0);
        active.play();
        if (autoOpen && mobile && !document.hidden) {
          lastAutoOpenedTrack.current = active;
          openListening("resume");
        }
      }
    } else if (bridge.playCurrentNote) void bridge.playCurrentNote();
    else actions.playPause();
  };
  const glyph = cancel
    ? "square"
    : phase === "playing"
      ? "pause"
      : phase === "failed"
        ? "rotate-ccw"
        : "play";
  const primaryLabel = cancel
    ? "Cancel pending playback"
    : phase === "playing"
      ? "Pause"
      : phase === "failed"
        ? "Retry playback"
        : phase === "finished"
          ? "Replay"
          : savedReader
            ? "Resume"
            : "Play";

  const minus = adjacentPlaybackRate(rate, -1);
  const plus = adjacentPlaybackRate(rate, 1);
  const panel = disclosure && (
    <PlaybackDisclosure
      anchor={disclosure.anchor}
      mobile={bridge.isMobile()}
      page={disclosure.page}
      onClose={close}
      onBack={
        disclosure.page === "diagnostics"
          ? () => show("advanced")
          : ["reading", "prepare", "advanced"].includes(disclosure.page)
            ? () => show("more")
            : undefined
      }
    >
      {disclosure.page === "sentence" && (
        <>
          <form
            className="tts-v3-sentence-form"
            onSubmit={(event) => {
              event.preventDefault();
              const field = event.currentTarget.elements.namedItem("sentence");
              if (!(field instanceof HTMLInputElement) || !field.validity.valid)
                return;
              closeAndRun(() => jump(field.valueAsNumber - 1));
            }}
          >
            <label>
              Sentence number · 1–{count}
              <input
                name="sentence"
                type="number"
                inputMode="numeric"
                min={1}
                max={count}
                step={1}
                defaultValue={(position ?? 0) + 1}
                required
                data-initial-focus
              />
            </label>
            <button type="submit">Go to sentence</button>
          </form>
          {seekTime && state.duration && (
            <form
              className="tts-v3-sentence-form tts-v3-time-form"
              onSubmit={(event) => {
                event.preventDefault();
                const field = event.currentTarget.elements.namedItem("time");
                if (!(field instanceof HTMLInputElement)) return;
                const seconds = field.value
                  .trim()
                  .split(":")
                  .reduce((value, part) => value * 60 + Number(part), 0);
                if (!field.validity.valid || seconds > (state.duration ?? 0)) {
                  field.setCustomValidity(
                    `Enter a time up to ${formatPlaybackTime(state.duration)}.`,
                  );
                  field.reportValidity();
                  return;
                }
                closeAndRun(() => seekTime(seconds));
              }}
            >
              <label>
                Time · m:ss or h:mm:ss
                <input
                  name="time"
                  type="text"
                  placeholder="0:00"
                  pattern="[0-9]+(:[0-5][0-9]){1,2}"
                  onInput={(event) => event.currentTarget.setCustomValidity("")}
                  required
                />
              </label>
              <button type="submit">Go to time</button>
            </form>
          )}
          {seekTime && playlistElapsed !== undefined && (
            <div className="tts-v3-seek-actions">
              <button
                type="button"
                onClick={() => seekTime(Math.max(0, playlistElapsed - 15))}
              >
                −15 sec
              </button>
              <button
                type="button"
                onClick={() =>
                  seekTime(Math.min(state.duration ?? 0, playlistElapsed + 15))
                }
              >
                +15 sec
              </button>
            </div>
          )}
        </>
      )}
      {disclosure.page === "speed" && (
        <>
          <div className="tts-v3-group tts-v3-stepper">
            <span>Playback speed</span>
            <button
              type="button"
              aria-label="Decrease speed"
              disabled={minus === undefined}
              onClick={() => minus !== undefined && settings.setSpeed(minus)}
            >
              −
            </button>
            <output>{playbackRateLabel(rate)}</output>
            <button
              type="button"
              aria-label="Increase speed"
              disabled={plus === undefined}
              onClick={() => plus !== undefined && settings.setSpeed(plus)}
            >
              +
            </button>
          </div>
          <div className="tts-v3-group">
            <Option onClick={() => settings.setSpeed(1)} end="1×">
              Normal speed
            </Option>
          </div>
        </>
      )}
      {disclosure.page === "more" && (
        <>
          <div className="tts-v3-group">
            {!listening && app && bridge.isMobile() && canReadNote && (
              <Option
                onClick={() => closeAndRun(() => openListening())}
                end="›"
              >
                Open Listening View
              </Option>
            )}
            {nativeSource && (
              <Option onClick={() => closeAndRun(nativeSource.editNote)}>
                Edit note
              </Option>
            )}
            {mobile && nativeSource && (
              <Option
                onClick={() =>
                  closeAndRun(() => setShowObsidianControls((value) => !value))
                }
                pressed={showObsidianControls}
              >
                Show Obsidian controls
              </Option>
            )}
            {mobile && !nativeSource && (
              <Option
                onClick={() => {
                  void settings
                    .updateSettings({ autoOpenListeningView: !autoOpen })
                    .catch(
                      () =>
                        new Notice("Could not save Listening View setting."),
                    );
                }}
                pressed={autoOpen}
              >
                Open Listening View automatically
              </Option>
            )}
            {(!recorded || (listening && recordedTrack)) && (
              <Option
                onClick={
                  listening
                    ? () => {
                        bridge.recordReaderEvent?.(
                          following
                            ? "reader-follow-off-menu"
                            : "reader-follow-on",
                        );
                        setFollowing(!following);
                      }
                    : actions.toggleAutoscroll
                }
                end={
                  (listening ? following : player.autoScrollEnabled)
                    ? "On"
                    : "Off"
                }
                pressed={listening ? following : player.autoScrollEnabled}
              >
                Follow spoken text
              </Option>
            )}
            {!listening && !recorded && position !== undefined && (
              <Option
                onClick={() =>
                  closeAndRun(() => {
                    if (bridge.jumpToPlayingLine())
                      player.enableAutoScrollAndScrollToCurrent();
                  })
                }
              >
                Return to spoken text
              </Option>
            )}
            {active && bridge.openSleepTimer && (
              <Option
                onClick={() => openHostPanel(() => bridge.openSleepTimer?.())}
                end={bridge.sleepTimerLabel?.() ?? "Off"}
              >
                Sleep Timer
              </Option>
            )}
            <Option onClick={() => show("reading")} end="›">
              Read from…
            </Option>
          </div>
          <h3 className="tts-v3-section-label">Audio</h3>
          <div className="tts-v3-group">
            <Option onClick={() => show("prepare")} end="›">
              Prepare audio
            </Option>
            <Option
              onClick={() =>
                openHostPanel(() => void bridge.openArticleCache("manage"))
              }
              end="›"
            >
              Audio library
            </Option>
            {settings.settings.modelProvider === "speechify" &&
              bridge.openPronunciationDictionary && (
                <Option
                  onClick={() =>
                    openHostPanel(() => bridge.openPronunciationDictionary?.())
                  }
                  end="›"
                >
                  Pronunciation dictionary
                </Option>
              )}
          </div>
          <h3 className="tts-v3-section-label">Settings</h3>
          <div className="tts-v3-group">
            <Option
              onClick={() => openHostPanel(() => bridge.openSettings())}
              end="›"
            >
              Aloud settings
            </Option>
            <Option onClick={() => show("advanced")} end="›">
              Advanced
            </Option>
          </div>
        </>
      )}
      {disclosure.page === "reading" && (
        <div className="tts-v3-group">
          {!listening && (
            <>
              <Option
                onClick={() =>
                  closeAndRun(() => bridge.playSelection(selection.current))
                }
              >
                Play selection or from cursor
              </Option>
              <Option
                onClick={() => closeAndRun(() => void bridge.playDocument())}
              >
                Play whole note from start
              </Option>
              <Option
                onClick={() =>
                  closeAndRun(() => void bridge.playFromHere(selection.current))
                }
              >
                Play from here to end
              </Option>
              <Option
                onClick={() => closeAndRun(() => void bridge.playClipboard())}
              >
                Play from clipboard (may use TTS)
              </Option>
            </>
          )}
          {bridge.hasSavedReading() && (
            <Option
              onClick={() =>
                closeAndRun(() => void bridge.resumeSavedReading())
              }
            >
              Resume last saved reading
            </Option>
          )}
          {(recorded || listening) &&
            (phase !== "idle" || bridge.hasSavedReading()) && (
              <Option
                onClick={() => closeAndRun(() => void bridge.startOver())}
              >
                Start recording over
              </Option>
            )}
        </div>
      )}
      {disclosure.page === "render" && (
        <>
          {preparation ? (
            <>
              <p role="status" className="tts-v3-detail">
                {preparation.recorded}/{preparation.total} chunks indexed ·{" "}
                {preparation.settling
                  ? "Finishing current operation"
                  : preparation.state}
              </p>
              <div className="tts-v3-group">
                {preparation.canPause && bridge.controlPreparation && (
                  <Option
                    onClick={() =>
                      void bridge.controlPreparation?.(preparation.id, "pause")
                    }
                  >
                    Pause rendering
                  </Option>
                )}
                {preparation.canResume && bridge.controlPreparation && (
                  <Option
                    onClick={() =>
                      void bridge.controlPreparation?.(preparation.id, "resume")
                    }
                  >
                    {preparation.recorded
                      ? "Resume rendering"
                      : "Render article"}
                  </Option>
                )}
                <Option
                  onClick={() =>
                    openHostPanel(
                      () => void bridge.openArticleCache("document"),
                    )
                  }
                  end="›"
                >
                  Review audio preparation
                </Option>
              </div>
              <p className="tts-v3-detail">
                Playback is independent. Rendering retains completed audio and
                respects the existing provider budget.
              </p>
            </>
          ) : (
            <div className="tts-v3-group">
              <Option
                onClick={() =>
                  openHostPanel(() => void bridge.openArticleCache("document"))
                }
                end="›"
              >
                Prepare article audio
              </Option>
            </div>
          )}
        </>
      )}
      {disclosure.page === "prepare" && (
        <div className="tts-v3-group">
          <Option
            onClick={() =>
              openHostPanel(() => void bridge.openArticleCache("document"))
            }
          >
            Entire note
          </Option>
          {!listening && (
            <Option
              onClick={() =>
                openHostPanel(() => void bridge.openArticleCache("selection"))
              }
            >
              Selection
            </Option>
          )}
          {bridge.hasSavedReading() && (
            <Option
              onClick={() =>
                openHostPanel(() => void bridge.openArticleCache("saved"))
              }
            >
              Last saved reading
            </Option>
          )}
        </div>
      )}
      {disclosure.page === "advanced" && (
        <div className="tts-v3-group">
          <Option onClick={() => show("diagnostics")} end="›">
            Playback diagnostics
          </Option>
        </div>
      )}
      {disclosure.page === "diagnostics" && (
        <>
          <PlaybackDashboard bridge={bridge} />
          {state.detail && (
            <p className="tts-v3-detail is-error">{state.detail}</p>
          )}
          <div className="tts-v3-group">
            <Option onClick={() => void bridge.copyPlaybackDiagnostics()}>
              Copy playback diagnostics
            </Option>
            {active?.currentChunk && (
              <Option
                onClick={() => closeAndRun(() => bridge.retryCurrentSentence())}
              >
                Retry buffered sentence
              </Option>
            )}
          </div>
        </>
      )}
    </PlaybackDisclosure>
  );
  const more = (
    <button
      type="button"
      className="tts-v3-more"
      data-disclosure="more"
      aria-label="More Aloud controls"
      aria-haspopup="dialog"
      aria-expanded={disclosure?.anchor.dataset.disclosure === "more"}
      onPointerDown={() => {
        if (!listening) selection.current = bridge.captureReadingSelection();
      }}
      onClick={(event) => show("more", event.currentTarget)}
    >
      <TransportIcon icon="ellipsis" />
      {nativeSource && <small>More</small>}
    </button>
  );
  const showReaderButton = !listening && !!app && mobile && canReadNote;
  const transport = (
    <div
      className={`tts-v3-player${showReaderButton ? " has-reader-entry" : ""}${showRenderProgress && !nativeSource ? " has-render-progress" : ""}${nativeSource ? " is-native-reader" : ""}`}
      role="group"
      aria-label="Aloud player"
      data-obsidian-controls={
        nativeSource && mobile
          ? showObsidianControls
            ? "shown"
            : "hidden"
          : undefined
      }
    >
      {recorded && (!listening || recorded.path !== path) && (
        <div className="tts-v3-recording-label" title={recorded.path}>
          {recorded.path === path
            ? "Previous recording"
            : `Playing: ${recorded.path.split("/").pop()?.replace(/\.md$/, "")}`}
        </div>
      )}
      <PlaybackTimeline
        key={path}
        state={state}
        playbackRate={rate}
        sentenceAtTime={
          playlist?.duration
            ? (seconds) => playlistSentenceAtTime(playlist, seconds)
            : undefined
        }
        onScrub={listening ? setScrubbing : undefined}
        seek={seekTime}
      />
      <div className="tts-v3-transport">
        <button
          type="button"
          className="tts-v3-sentence"
          data-disclosure="sentence"
          disabled={!active || position === undefined || !count}
          aria-haspopup="dialog"
          aria-label={
            position === undefined
              ? "Go to sentence"
              : `Go to sentence, ${position + 1} of ${count}`
          }
          onClick={(event) => show("sentence", event.currentTarget)}
        >
          <small>
            {recorded
              ? "Chunk"
              : settings.settings.chunkType === "paragraph"
                ? "Paragraph"
                : "Sentence"}
          </small>
          <span>
            {position === undefined ? "—" : `${position + 1}/${count}`}
          </span>
        </button>
        {showReaderButton && (
          <button
            type="button"
            className="tts-v3-reader-entry"
            aria-label="Open Listening View"
            title="Open Listening View"
            onClick={() => closeAndRun(() => openListening())}
          >
            <TransportIcon icon="book-open" />
          </button>
        )}
        <IconButton
          icon="skip-back"
          label="Previous sentence"
          disabled={!active || position === undefined || count < 2}
          run={() => step(-1)}
        />
        <IconButton icon={glyph} label={primaryLabel} primary run={primary} />
        <IconButton
          icon="skip-forward"
          label="Next sentence"
          disabled={!active || position === undefined || position >= count - 1}
          run={() => step(1)}
        />
        {nativeSource ? (
          <button
            type="button"
            className="tts-native-render-ring"
            aria-label={
              preparation
                ? `Audio preparation, ${renderPercent} percent, ${preparation.state}`
                : "Render article audio"
            }
            aria-haspopup="dialog"
            onClick={(event) => show("render", event.currentTarget)}
          >
            <span
              className="tts-native-render-ring-meter"
              style={{
                background: `conic-gradient(var(--aloud-accent) ${renderPercent}%, var(--aloud-line) 0)`,
              }}
            >
              <span>{preparation ? `${renderPercent}%` : "—"}</span>
            </span>
            <small>Render</small>
          </button>
        ) : (
          <div className="tts-v3-secondary-controls">
            <button
              type="button"
              className="tts-v3-speed"
              data-disclosure="speed"
              aria-haspopup="dialog"
              aria-label={`Playback speed, ${playbackRateLabel(rate)}`}
              onClick={(event) => show("speed", event.currentTarget)}
            >
              {playbackRateLabel(rate)}
            </button>
            {!listening && more}
          </div>
        )}
        <button
          hidden
          data-disclosure="diagnostics"
          type="button"
          onClick={(event) => {
            const anchor = (
              listening?.contentEl ?? event.currentTarget.parentElement
            )?.querySelector<HTMLButtonElement>('[data-disclosure="more"]');
            if (anchor) show("diagnostics", anchor);
          }}
        />
      </div>
      {nativeSource && (
        <div
          className="tts-native-actions"
          role="group"
          aria-label="Listening actions"
        >
          <button
            type="button"
            data-disclosure="speed"
            aria-label={`Playback speed, ${playbackRateLabel(rate)}`}
            onClick={(event) => show("speed", event.currentTarget)}
          >
            <strong>{playbackRateLabel(rate)}</strong>
            <small>Speed</small>
          </button>
          <button
            type="button"
            disabled={!active || !bridge.openSleepTimer}
            onClick={() => openHostPanel(() => bridge.openSleepTimer?.())}
          >
            <TransportIcon icon="timer" />
            <small>Sleep</small>
          </button>
          <button
            type="button"
            disabled={
              settings.settings.modelProvider !== "speechify" ||
              !bridge.openPronunciationDictionary
            }
            onClick={() =>
              openHostPanel(() => bridge.openPronunciationDictionary?.())
            }
          >
            <TransportIcon icon="book-open" />
            <small>Dictionary</small>
          </button>
          <button
            type="button"
            onClick={() =>
              openHostPanel(() => void bridge.openArticleCache("manage"))
            }
          >
            <TransportIcon icon="library" />
            <small>Library</small>
          </button>
          {more}
        </div>
      )}
      {showRenderProgress && !nativeSource && (
        <button
          type="button"
          className="tts-v3-render-progress"
          aria-label={
            preparation
              ? `Audio preparation, ${renderPercent} percent, ${preparation.state}`
              : "Prepare article audio"
          }
          aria-haspopup="dialog"
          onClick={(event) => show("render", event.currentTarget)}
        >
          <TransportIcon
            icon={preparation?.state === "complete" ? "check" : "download"}
          />
          <span className="tts-v3-render-track" aria-hidden="true">
            <span style={{ width: `${renderPercent}%` }} />
          </span>
          <span>{preparation ? `${renderPercent}%` : "Prepare"}</span>
        </button>
      )}
      {panel}
    </div>
  );
  if (!listening) return transport;
  const highlightPosition =
    phase === "starting" || phase === "waiting" ? undefined : position;
  const readerProps = {
    article: recorded ? recordedTrack : (active?.audio ?? savedReader?.article),
    position: canFollowReader ? highlightPosition : undefined,
    timeForSentence:
      canFollowReader && state.duration ? timeForSentence : undefined,
    seekSentence: active && canFollowReader ? jump : undefined,
    following: canFollowReader && following,
    recordedVersion: !!recorded && !recordedTrack,
    alignmentMessage,
    setFollowing: (follow: boolean) => {
      if (following === follow) return;
      bridge.recordReaderEvent?.(
        follow ? "reader-follow-on" : "reader-follow-off-scroll",
      );
      setFollowing(follow);
    },
    returnRequest,
    returnToText,
    scrubbing,
    more: nativeSource ? null : more,
    transport,
  };
  if (nativeSource)
    return <ListeningViewContent source={nativeSource} {...readerProps} />;
  if (!modalListening) return transport;
  return createPortal(
    <ListeningView modal={modalListening} {...readerProps} />,
    modalListening.contentEl,
  );
});

function IconButton({
  icon,
  label,
  run,
  disabled = false,
  primary = false,
}: {
  icon: string;
  label: string;
  run: () => void;
  disabled?: boolean;
  primary?: boolean;
}): React.ReactElement {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={run}
      disabled={disabled}
      className={primary ? "tts-v3-primary" : undefined}
    >
      <TransportIcon icon={icon} />
    </button>
  );
}

function Option({
  children,
  onClick,
  end,
  pressed,
}: {
  children: React.ReactNode;
  onClick: () => void;
  end?: string;
  pressed?: boolean;
}): React.ReactElement {
  return (
    <button
      type="button"
      className="tts-v3-option"
      onClick={onClick}
      aria-pressed={pressed}
    >
      <span>{children}</span>
      {pressed !== undefined ? (
        <span
          className="tts-v3-toggle"
          data-on={pressed ? "" : undefined}
          aria-hidden="true"
        />
      ) : (
        end && <span>{end}</span>
      )}
    </button>
  );
}
