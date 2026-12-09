import type { PreparedMp3 } from "open-tts";
import { preparedChunkAtTime, type PreparedWav } from "./PreparedWav";

const mediaEvents = [
  "loadedmetadata",
  "play",
  "playing",
  "pause",
  "waiting",
  "stalled",
  "seeked",
  "ended",
  "error",
] as const;

interface PreparedEvent {
  event: string;
  time: number | null;
  hidden: boolean;
  at: string;
}

/** A finite native audio resource. No MediaSource, synthesis or timers. */
export class PreparedPlaybackSession {
  private url?: string;
  private closed = false;
  private failure?: string;
  private playPrompt = false;
  private ready = false;
  private heard = false;
  private initialPosition = 0;
  private resolveInitialPosition?: () => number;
  private events: PreparedEvent[] = [];
  private readonly onEvent = (event: Event): void => {
    if (this.closed) return;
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
        const chunk = this.prepared.chunks[position];
        this.audio.currentTime = chunk.startFrame / this.prepared.sampleRate;
        this.ready = true;
      } catch {
        this.failure = "Could not restore the prepared reading position.";
        this.audio.pause();
      }
    }
    if (event.type === "playing" && this.ready && !this.failure) {
      this.playPrompt = false;
      this.heard = true;
    }
    if (event.type === "error")
      this.failure = "The native player could not read the prepared audio.";
    if (event.type === "play" && this.failure) this.audio.pause();
    this.changed();
  };

  constructor(
    private readonly audio: HTMLAudioElement,
    private readonly prepared: PreparedWav | PreparedMp3,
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
    const source =
      "mp3" in this.prepared
        ? new Blob([this.prepared.mp3], { type: "audio/mpeg" })
        : new Blob([this.prepared.wav], { type: "audio/wav" });
    this.url = URL.createObjectURL(source);
    for (const name of mediaEvents)
      this.audio.addEventListener(name, this.onEvent);
    this.audio.addEventListener("timeupdate", this.onEvent);
    document.addEventListener("visibilitychange", this.onEvent);
    this.audio.controls = true;
    this.audio.preload = "auto";
    this.audio.src = this.url;
    this.audio.playbackRate = rate;
    this.changed();
  }

  get isReady(): boolean {
    return this.ready && !this.failure && !this.closed;
  }

  get mediaTime(): number | null {
    const time = this.audio.currentTime;
    return Number.isFinite(time) ? time : null;
  }

  get position(): number | undefined {
    return preparedChunkAtTime(this.prepared, this.mediaTime ?? NaN);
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

  async requestPlay(): Promise<void> {
    if (!this.isReady) return;
    try {
      await this.audio.play();
    } catch {
      if (!this.isReady || !this.audio.paused) return;
      this.playPrompt = true;
      this.changed();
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
