import { CancellablePromise } from "./CancellablePromise";

export type TrackStatus = "playing" | "paused" | "complete";
export type AudioPipelineStage =
  | "cache-read"
  | "synthesis-guard"
  | "load-demand"
  | "synthesis"
  | "cache-write"
  | "vault-write"
  | "append"
  | "decode";
export type AudioPipelineOutcome =
  | "ok"
  | "error"
  | "hit"
  | "miss"
  | "start"
  | "recovery-required";

/** Only numeric timings and fixed labels leave the pipeline. */
export async function measureAudioStage<T>(
  sink: AudioSink | undefined,
  stage: AudioPipelineStage,
  operation: () => Promise<T>,
  outcome: (value: T) => AudioPipelineOutcome = () => "ok",
): Promise<T> {
  const started = Date.now();
  const record = (result: AudioPipelineOutcome): void => {
    try {
      sink?.recordPipelineTiming?.(
        stage,
        Math.max(0, Date.now() - started),
        result,
      );
    } catch {
      // Diagnostics must never change playback or synthesis behavior.
    }
  };
  if (stage === "synthesis" || stage === "synthesis-guard") record("start");
  try {
    const result = await operation();
    record(outcome(result));
    return result;
  } catch (error) {
    record(
      stage === "synthesis-guard" &&
        error instanceof Error &&
        error.name === "SpeechifySynthesisNeedsReview"
        ? "recovery-required"
        : "error",
    );
    throw error;
  }
}

export interface DecodedAudioData {
  duration: number;
  length: number;
  numberOfChannels: number;
  sampleRate: number;
  getChannelData(channel: number): Float32Array;
}

export interface MediaAppendRange {
  start: number;
  end: number;
}

export interface AudioSink {
  /**
   * Indicates whether audio should currently be playing. This can be true
   * while playback is stalled waiting for upstream data.
   */
  readonly isPlaying: boolean;

  currentTime: number;
  readonly trackStatus: TrackStatus;
  readonly bufferedStart: number | undefined;
  observePlaybackTime?(listener: () => void): () => void;
  /** Contiguous native media seconds ahead of the current clock, not disk cache. */
  readonly bufferedAheadSeconds?: number;
  recordControlRequest?(
    action:
      | "media-play"
      | "media-pause"
      | "media-next"
      | "media-previous"
      | "media-seekto"
      | "media-seekbackward"
      | "media-seekforward",
    position?: number,
  ): void;
  recordPipelineTiming?(
    stage: AudioPipelineStage,
    elapsedMs: number,
    outcome: AudioPipelineOutcome,
  ): void;
  /** Native output reported waiting/stalled; playback intent may still be true. */
  readonly isPlaybackStalled?: boolean;
  /** Native waiting began at the exact retained end of the requested media. */
  hasReachedWaitingBoundary?(endSeconds: number): boolean;

  /** Safe, user-visible notification for a stopped playback pipeline. */
  onPlaybackFailure?: (error: unknown) => void;
  play(): void;
  playUntilAudible?(): Promise<void>;
  pause(): void;
  restart(): void;
  /** User-initiated replay from retained native audio, never synthesis. */
  retryBufferedAt?(seconds: number): boolean;
  /** Sanitized native playback state, for a user-initiated diagnostic copy. */
  getPlaybackDiagnostics?(): unknown;
  setRate(rate: number): void;

  clearMedia(): Promise<void>;
  decodeAudioData(audio: ArrayBuffer): Promise<DecodedAudioData>;
  waitForSeeking(): CancellablePromise<void>;
  switchMedia(data: ArrayBuffer): Promise<void>;
  appendMedia(data: ArrayBuffer): Promise<MediaAppendRange | void>;
  mediaComplete(): Promise<void>;
  destroy(): void;
}
