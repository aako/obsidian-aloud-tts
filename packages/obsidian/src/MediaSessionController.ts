import * as mobx from "mobx";
import type { AudioSink, AudioStore } from "open-tts";

interface ArticleMediaTimeline {
  duration: number;
  position: number;
  playbackRate: number;
}

interface ArticleMediaControls {
  positionState(): ArticleMediaTimeline | undefined;
  seek(seconds: number): void;
}

/** Feature-detected Web Media Session integration, not a native iOS audio session. */
export class AloudMediaSession {
  private readonly media: MediaSession | undefined;
  private readonly element: HTMLAudioElement | undefined;
  private disposeReaction?: mobx.IReactionDisposer;
  private oldTrack: object | null = null;
  private playingConfirmed = false;
  private ownedMetadata: MediaMetadata | null = null;
  private ownsSession = false;
  private positionPublished = false;
  private seekInstalled = false;
  private readonly relativeSeekInstalled: MediaSessionAction[] = [];
  private readonly installed: MediaSessionAction[] = [];
  private readonly onForeground = (): void => {
    (
      this.sink as AudioSink & {
        reconcileNativePlaybackState?: () => void;
      }
    ).reconcileNativePlaybackState?.();
    this.sync();
  };
  private readonly onMediaEvent = (event: Event): void => {
    if (event.type === "playing") this.playingConfirmed = true;
    if (
      ["pause", "waiting", "stalled", "ended", "emptied", "error"].includes(
        event.type,
      )
    ) {
      this.playingConfirmed = false;
    }
    this.sync();
  };

  constructor(
    private player: AudioStore,
    private sink: AudioSink,
    private readonly article?: ArticleMediaControls,
  ) {
    this.element = (
      sink as AudioSink & { audioElement?: HTMLAudioElement }
    ).audioElement;
    this.media =
      typeof navigator !== "undefined" ? navigator.mediaSession : undefined;
  }

  start(): void {
    if (!this.media || !this.element) return;
    for (const name of [
      "play",
      "playing",
      "pause",
      "waiting",
      "stalled",
      "ended",
      "emptied",
      "error",
      "seeked",
      "ratechange",
    ]) {
      this.element.addEventListener(name, this.onMediaEvent);
    }
    document.addEventListener("visibilitychange", this.onForeground);
    window.addEventListener("pageshow", this.onForeground);
    window.addEventListener("focus", this.onForeground);
    this.disposeReaction = mobx.reaction(
      () => [
        this.player.activeText,
        this.sink.isPlaying,
        this.sink.trackStatus,
        this.player.activeText?.position,
        this.article?.positionState()?.duration,
      ],
      () => this.sync(),
      { fireImmediately: true },
    );
  }

  private installHandlers(): void {
    const install = (
      action: MediaSessionAction,
      callback: MediaSessionActionHandler,
    ): void => {
      try {
        this.media!.setActionHandler(action, callback);
        this.installed.push(action);
      } catch {
        // WKWebView support differs by iOS version.
      }
    };
    install("play", () => {
      const active = this.player.activeText;
      if (active) {
        this.sink.recordControlRequest?.("media-play", active.position);
        if (!active.isPlaying) active.play();
      }
    });
    install("pause", () => {
      const active = this.player.activeText;
      if (active) {
        this.sink.recordControlRequest?.("media-pause", active.position);
        active.pause();
      }
    });
    install("nexttrack", () => {
      const active = this.player.activeText;
      if (active) {
        this.sink.recordControlRequest?.("media-next", active.position);
        active.goToNext();
      }
    });
    install("previoustrack", () => {
      const active = this.player.activeText;
      if (active) {
        this.sink.recordControlRequest?.("media-previous", active.position);
        active.goToPrevious();
      }
    });
  }

  private sync(): void {
    const session = this.media;
    if (!session) return;
    const active = this.player.activeText;
    if (!active) {
      this.oldTrack = null;
      this.playingConfirmed = false;
      this.releaseSession();
      return;
    }
    if (this.oldTrack !== active) {
      if (this.ownsSession && session.metadata === this.ownedMetadata)
        this.clearPositionState();
      this.oldTrack = active;
      this.playingConfirmed = false;
      this.installHandlers();
      this.ownsSession = true;
      if (typeof MediaMetadata !== "undefined") {
        try {
          const filename = active.audio.filename.split("/").pop() || "Reading";
          session.metadata = new MediaMetadata({
            title: filename,
            artist: "Aloud (iOS Fork)",
          });
          this.ownedMetadata = session.metadata;
        } catch {
          /* unsupported */
        }
      }
    }
    if (!this.ownsSession || session.metadata !== this.ownedMetadata) return;
    // Use the actual HTML element; intention alone may say "playing" while stalled.
    try {
      session.playbackState =
        this.playingConfirmed &&
        this.element &&
        !this.element.paused &&
        !this.element.error &&
        this.sink.trackStatus === "playing"
          ? "playing"
          : "paused";
    } catch {
      /* unsupported */
    }
    this.syncPositionState();
  }

  private validPositionState(): ArticleMediaTimeline | undefined {
    const value = this.article?.positionState();
    if (
      !value ||
      !Number.isFinite(value.duration) ||
      value.duration <= 0 ||
      !Number.isFinite(value.position) ||
      value.position < 0 ||
      value.position > value.duration ||
      !Number.isFinite(value.playbackRate) ||
      value.playbackRate <= 0
    )
      return undefined;
    return value;
  }

  private syncPositionState(): void {
    const session = this.media;
    if (!session || typeof session.setPositionState !== "function") return;
    try {
      const value = this.validPositionState();
      if (!value) {
        this.clearPositionState();
        return;
      }
      // Only publish an article clock if its seek action can also use that
      // clock. The native element's rolling buffer is not the article timeline.
      if (!this.seekInstalled) {
        session.setActionHandler("seekto", (details) => {
          if (!this.ownsSession || session.metadata !== this.ownedMetadata)
            return;
          const current = this.validPositionState();
          const target = details.seekTime;
          if (
            current &&
            target !== undefined &&
            Number.isFinite(target) &&
            target >= 0 &&
            target <= current.duration
          ) {
            this.sink.recordControlRequest?.("media-seekto", target);
            this.article?.seek(target);
          }
        });
        this.seekInstalled = true;
        for (const action of ["seekbackward", "seekforward"] as const) {
          try {
            session.setActionHandler(action, (details) => {
              if (!this.ownsSession || session.metadata !== this.ownedMetadata)
                return;
              const current = this.validPositionState();
              const offset = details.seekOffset ?? 15;
              if (!current || !Number.isFinite(offset) || offset <= 0) return;
              const target = Math.max(
                0,
                Math.min(
                  current.duration,
                  current.position +
                    (action === "seekbackward" ? -offset : offset),
                ),
              );
              this.sink.recordControlRequest?.(
                action === "seekbackward"
                  ? "media-seekbackward"
                  : "media-seekforward",
                target,
              );
              this.article?.seek(target);
            });
            this.relativeSeekInstalled.push(action);
          } catch {
            // Relative seeking is independently feature-detected.
          }
        }
      }
      session.setPositionState(value);
      this.positionPublished = true;
    } catch {
      this.clearPositionState();
    }
  }

  private clearPositionState(): void {
    for (const action of this.relativeSeekInstalled.splice(0)) {
      try {
        this.media?.setActionHandler(action, null);
      } catch {
        /* unsupported */
      }
    }
    if (this.seekInstalled) {
      try {
        this.media?.setActionHandler("seekto", null);
      } catch {
        /* unsupported */
      }
      this.seekInstalled = false;
    }
    if (this.positionPublished) {
      try {
        this.media?.setPositionState();
      } catch {
        /* unsupported */
      }
      this.positionPublished = false;
    }
  }

  destroy(): void {
    document.removeEventListener("visibilitychange", this.onForeground);
    window.removeEventListener("pageshow", this.onForeground);
    window.removeEventListener("focus", this.onForeground);
    this.disposeReaction?.();
    if (this.element) {
      for (const name of [
        "play",
        "playing",
        "pause",
        "waiting",
        "stalled",
        "ended",
        "emptied",
        "error",
        "seeked",
        "ratechange",
      ]) {
        this.element.removeEventListener(name, this.onMediaEvent);
      }
    }
    this.releaseSession();
  }

  private releaseSession(): void {
    if (
      this.media &&
      this.ownsSession &&
      this.media.metadata === this.ownedMetadata
    ) {
      this.clearPositionState();
      for (const action of this.installed) {
        try {
          this.media.setActionHandler(action, null);
        } catch {
          /* unsupported */
        }
      }
      try {
        this.media.playbackState = "none";
        this.media.metadata = null;
      } catch {
        /* unsupported */
      }
    }
    this.installed.length = 0;
    this.relativeSeekInstalled.length = 0;
    this.seekInstalled = false;
    this.positionPublished = false;
    this.ownsSession = false;
    this.ownedMetadata = null;
  }
}
