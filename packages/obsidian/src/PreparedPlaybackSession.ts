import type { PreparedMp3 } from "open-tts";
import type { PlaybackPresentation } from "./components/PlaybackPresentation";
import type { CachedPreparedMp3 } from "./PreparedAudioCache";
import { preparedChunkAtTime, type PreparedWav } from "./PreparedWav";

const mediaEvents = [
  "loadedmetadata",
  "play",
  "playing",
  "pause",
  "waiting",
  "stalled",
  "seeking",
  "seeked",
  "ended",
  "error",
] as const;

export type PreparedStart =
  | "playing"
  | "gesture-required"
  | "failed"
  | "cancelled";

export function isNativeGestureError(error: unknown): boolean {
  return (
    !!error &&
    typeof error === "object" &&
    "name" in error &&
    error.name === "NotAllowedError"
  );
}

interface PreparedEvent {
  event: string;
  time: number | null;
  hidden: boolean;
  at: string;
}

/** A finite native audio resource. No MediaSource, synthesis or timers. */
export class PreparedPlaybackSession {
  private url?: string;
  private sourceAttachedAt = 0;
  private blobMs?: number;
  private nativeMetadataMs?: number;
  private nativePlayingMs?: number;
  private closed = false;
  private failure?: string;
  private playPrompt = false;
  private ready = false;
  private heard = false;
  private nativePlaying = false;
  private confirmedTime = 0;
  private confirmedPosition = 0;
  private initialPosition = 0;
  private seekAnchor?: { position: number; time: number };
  private resolveInitialPosition?: () => number;
  private events: PreparedEvent[] = [];
  private readonly onEvent = (event: Event): void => {
    if (this.closed) return;
    if (event.type === "loadedmetadata")
      this.nativeMetadataMs ??= performance.now() - this.sourceAttachedAt;
    if (event.type === "playing")
      this.nativePlayingMs ??= performance.now() - this.sourceAttachedAt;
    if (event.type !== "timeupdate") {
      this.events.push({
        event: event.type,
        time: this.mediaTime,
        hidden: document.hidden,
        at: new Date().toISOString(),
      });
      if (this.events.length > 40) this.events.shift();
    }
    if (
      event.type === "loadedmetadata" &&
      (!Number.isFinite(this.audio.duration) ||
        Math.abs(this.audio.duration - this.prepared.duration) >
          ("mp3" in this.prepared ? 0.25 : 0.1))
    ) {
      this.failure = "Native duration does not match prepared audio.";
      this.audio.pause();
    }
    if (event.type === "loadedmetadata" && !this.failure && !this.ready) {
      try {
        const resolve = this.resolveInitialPosition;
        this.resolveInitialPosition = undefined;
        const position = resolve?.() ?? this.initialPosition;
        if (!Number.isSafeInteger(position) || !this.prepared.chunks[position])
          throw new Error("Invalid prepared start position.");
        this.initialPosition = position;
        this.ready = true;
        this.seekToChunk(position);
      } catch {
        this.failure = "Could not restore the prepared reading position.";
        this.audio.pause();
      }
    }
    if (["pause", "waiting", "ended", "error"].includes(event.type))
      this.nativePlaying = false;
    if (event.type === "playing" && this.ready && !this.failure) {
      this.nativePlaying = true;
      this.playPrompt = false;
      this.heard = true;
    }
    if (event.type === "error")
      this.failure = "The native player could not read the prepared audio.";
    if (event.type === "play" && this.failure) this.audio.pause();
    if (
      this.isReady &&
      !this.audio.seeking &&
      (this.nativePlaying ||
        event.type === "seeked" ||
        this.audio.paused ||
        this.audio.ended)
    ) {
      this.confirmedTime = this.audio.ended
        ? this.audio.duration
        : (this.mediaTime ?? this.confirmedTime);
      this.confirmedPosition = this.audio.ended
        ? this.chunkCount - 1
        : (this.position ?? this.confirmedPosition);
    }
    this.changed();
  };

  constructor(
    private readonly audio: HTMLAudioElement,
    private readonly prepared: PreparedWav | PreparedMp3 | CachedPreparedMp3,
    private readonly changed: () => void,
  ) {}

  attach(rate: number, position: number | (() => number) = 0): void {
    if (this.closed || this.url) throw new Error("Session is not reusable.");
    if (typeof position === "function") {
      this.resolveInitialPosition = position;
    } else {
      if (!Number.isSafeInteger(position) || !this.prepared.chunks[position])
        throw new Error("Invalid prepared start position.");
      this.initialPosition = position;
    }
    const blobAt = performance.now();
    const source =
      "mp3" in this.prepared
        ? new Blob([this.prepared.mp3], { type: "audio/mpeg" })
        : new Blob([this.prepared.wav], { type: "audio/wav" });
    this.url = URL.createObjectURL(source);
    this.blobMs = performance.now() - blobAt;
    for (const name of mediaEvents)
      this.audio.addEventListener(name, this.onEvent);
    this.audio.addEventListener("timeupdate", this.onEvent);
    document.addEventListener("visibilitychange", this.onEvent);
    this.audio.controls = true;
    this.audio.preload = "auto";
    this.sourceAttachedAt = performance.now();
    this.audio.src = this.url;
    this.audio.playbackRate = rate;
    this.changed();
  }

  get isReady(): boolean {
    return this.ready && !this.failure && !this.closed;
  }

  get error(): string | undefined {
    return this.failure;
  }

  get isPlaying(): boolean {
    return this.isReady && !this.audio.paused && !this.audio.ended;
  }

  get presentation(): PlaybackPresentation {
    const duration = this.ready ? this.audio.duration : undefined;
    const phase = this.failure
      ? "failed"
      : !this.ready
        ? "starting"
        : this.audio.ended
          ? "finished"
          : this.audio.seeking
            ? "seeking"
            : this.audio.paused
              ? "paused"
              : this.nativePlaying
                ? "playing"
                : "waiting";
    return {
      phase,
      position: this.ready ? this.confirmedPosition : undefined,
      count: this.chunkCount,
      elapsed: this.ready ? this.confirmedTime : undefined,
      duration,
      pendingTime: this.audio.seeking
        ? (this.mediaTime ?? undefined)
        : undefined,
      preparedRanges: duration ? [[0, duration]] : undefined,
      availableOffline:
        this.isReady &&
        "preparation" in this.prepared &&
        this.prepared.preparation.cache !== "unsaved",
      detail: this.failure,
    };
  }

  seekToTime(seconds: number): void {
    if (!this.isReady || !Number.isFinite(seconds)) return;
    this.seekAnchor = undefined;
    this.audio.currentTime = Math.max(
      0,
      Math.min(this.audio.duration, seconds),
    );
    this.changed();
  }

  get chunkCount(): number {
    return this.prepared.chunks.length;
  }

  timeForChunk(position: number): number | undefined {
    const chunk = this.prepared.chunks[position];
    return this.isReady && chunk
      ? chunk.startFrame / this.prepared.sampleRate
      : undefined;
  }

  chunkAtTime(seconds: number): number | undefined {
    return preparedChunkAtTime(this.prepared, seconds);
  }

  seekToChunk(position: number): void {
    const time = this.timeForChunk(position);
    if (time === undefined) return;
    this.seekAnchor = { position, time };
    this.audio.currentTime = time;
    this.changed();
  }

  cancelSeek(): boolean {
    if (!this.audio.seeking) return false;
    this.seekToTime(this.confirmedTime);
    return true;
  }

  get mediaTime(): number | null {
    const time = this.audio.currentTime;
    return Number.isFinite(time) ? time : null;
  }

  get position(): number | undefined {
    const time = this.mediaTime ?? NaN;
    const anchor = this.seekAnchor;
    // Native MP3 seeks may settle a few milliseconds before a sample boundary.
    if (anchor && Math.abs(time - anchor.time) <= 0.025) return anchor.position;
    return preparedChunkAtTime(this.prepared, time);
  }

  /** Conservative checkpoint; never save an unplayed initial seek. */
  get checkpointPosition(): number | undefined {
    if (!this.ready || !this.heard || this.failure || this.audio.seeking)
      return undefined;
    const current = this.audio.ended
      ? this.prepared.chunks.length - 1
      : this.position;
    if (current === undefined) return undefined;
    const floor = Math.min(this.initialPosition, current);
    return Math.max(floor, current - 1);
  }

  get message(): string {
    if (this.failure) return this.failure;
    if (!this.ready) return "Preparing native playback.";
    if (this.playPrompt) return "Press Play to start prepared audio.";
    if (this.audio.ended) return "Article playback complete.";
    const index = this.position;
    return index === undefined
      ? "Preparing native playback."
      : `Chunk ${index + 1} of ${this.prepared.chunks.length}`;
  }

  diagnostics(): unknown {
    return {
      schema: "aloud-prepared-playback-v1",
      preparation:
        "preparation" in this.prepared ? this.prepared.preparation : undefined,
      nativeStartup: {
        blobMs: this.blobMs,
        metadataMs: this.nativeMetadataMs,
        playingMs: this.nativePlayingMs,
      },
      engine: "prepared-experimental",
      format: "mp3" in this.prepared ? "mp3" : "wav",
      approximateTimeline: "mp3" in this.prepared,
      expectedDuration: this.prepared.duration,
      duration: Number.isFinite(this.audio.duration)
        ? this.audio.duration
        : null,
      currentTime: this.mediaTime,
      position: this.position,
      paused: this.audio.paused,
      ended: this.audio.ended,
      readyState: this.audio.readyState,
      hidden: document.hidden,
      events: this.events.slice(),
    };
  }

  async requestPlay(): Promise<PreparedStart> {
    if (!this.isReady) return this.closed ? "cancelled" : "failed";
    try {
      await this.audio.play();
      if (this.closed) return "cancelled";
      return this.failure || this.audio.paused ? "failed" : "playing";
    } catch (error) {
      if (this.closed) return "cancelled";
      if (this.failure) return "failed";
      if (isNativeGestureError(error)) {
        this.playPrompt = true;
        this.changed();
        return "gesture-required";
      }
      this.failure = "The native player could not start prepared audio.";
      this.audio.pause();
      this.changed();
      return "failed";
    }
  }

  pause(): void {
    if (!this.closed) this.audio.pause();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.resolveInitialPosition = undefined;
    document.removeEventListener("visibilitychange", this.onEvent);
    for (const name of mediaEvents)
      this.audio.removeEventListener(name, this.onEvent);
    this.audio.removeEventListener("timeupdate", this.onEvent);
    this.audio.pause();
    this.audio.removeAttribute("src");
    this.audio.load();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = undefined;
  }
}
