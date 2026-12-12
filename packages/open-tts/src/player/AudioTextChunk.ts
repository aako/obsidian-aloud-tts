import cleanMarkup from "../util/cleanMarkdown";
import { CancellablePromise } from "./CancellablePromise";
import { TTSErrorInfo } from "../models/tts-model";
import { AudioData } from "../models/tts-model";
import * as mobx from "mobx";
import { action, observable } from "mobx";
import { DecodedAudioData } from "./AudioSink";

/** data to run TTS on */
export interface AudioTextOptions {
  filename: string;
  text: string;
  // character index of the start of the text track
  start: number;
  // character index of the end of the text track
  end: number;
  // minimum chunk length before merging with the next (e.g. short sentences are added to the next sentence)
  minChunkLength?: number;
  sourcePath?: string;
  resumeChunkIndex?: number;
}

/** Immutable ordered recording; only verified original audio may be read. */
export interface RecordedAudioSource {
  id: string;
  path: string;
  count: number;
  /** Optional saved text mapping; never used to generate or load audio. */
  alignment?: {
    readonly start: number;
    readonly end: number;
    readonly fingerprint: string;
    readonly chunks: readonly {
      readonly start?: number;
      readonly end?: number;
    }[];
  };
  read(index: number): Promise<AudioData | null>;
}

/** Container for lazily loaded TTS that's text has been chunked for faster streaming of output and seeking of position by chunk */
export interface AudioText {
  id: string;
  filename: string;
  friendlyName: string;
  created: number;
  sourcePath?: string;
  sourceStart?: number;
  sourceEnd?: number;
  sourceFingerprint?: string;
  recording?: RecordedAudioSource;
  chunks: AudioTextChunk[];
}

/** A chunk of the text to be played */
export class AudioTextChunk {
  /** The raw text from the document that this chunk is derived from */
  rawText: string;
  /** The text that has been cleaned up for passing to the TTS model */
  text: string;
  /** The character index of the start of the text track */
  start: number;
  /** The character index of the end of the text track */
  end: number;
  /** The duration of the chunk's audio in seconds. */
  duration?: number;
  /** The audio data for the chunk, from the TTS model */
  audio?: AudioData;
  /** Whether the chunk is currently loading */
  loading: boolean;
  /** Whether the chunk failed to load */
  failed?: boolean;
  /** The error that occurred if the chunk failed to load */
  failureInfo?: TTSErrorInfo;
  /** Decoded audio used for timing and visualization. */
  decodedAudio?: DecodedAudioData;
  /** The timeline epoch this chunk timing belongs to */
  timelineEpoch?: number;
  /** Monotonic timeline start (seconds) within the owning epoch */
  timelineStartSeconds?: number;
  /** Monotonic timeline end (seconds) within the owning epoch */
  timelineEndSeconds?: number;

  constructor(opts: { rawText: string; start: number; end: number }) {
    this.rawText = opts.rawText;
    this.text = cleanMarkup(this.rawText);
    this.start = opts.start;
    this.end = opts.end;
    this.duration = undefined;
    this.audio = undefined;
    this.loading = false;
    this.failed = undefined;
    this.failureInfo = undefined;
    this.decodedAudio = undefined;
    this.timelineEpoch = undefined;
    this.timelineStartSeconds = undefined;
    this.timelineEndSeconds = undefined;
    mobx.makeObservable(this, {
      rawText: observable,
      text: observable,
      start: observable,
      end: observable,
      duration: observable,
      timelineEpoch: observable,
      timelineStartSeconds: observable,
      timelineEndSeconds: observable,
      audio: observable.ref,
      loading: observable,
      failed: observable,
      failureInfo: observable.ref,
      decodedAudio: observable.ref,
      reset: action,
      updateText: action,
      setFailed: action,
      setLoading: action,
      setLoaded: action,
      setDecodedAudioData: action,
      setTimeline: action,
      evictAudioData: action,
      invalidateTimeline: action,
      releaseDecodedAudio: action,
    });
  }

  reset() {
    this.audio = undefined;
    this.decodedAudio = undefined;
    this.loading = false;
    this.failed = undefined;
    this.failureInfo = undefined;
    this.invalidateTimeline();
  }

  updateText(rawText: string) {
    if (this.rawText === rawText) {
      return;
    }
    this.rawText = rawText;
    this.text = cleanMarkup(this.rawText);
    this.reset();
  }

  setFailed(failureInfo: Error) {
    this.failed = true;
    if (failureInfo instanceof TTSErrorInfo) {
      this.failureInfo = failureInfo;
    } else {
      // The UI previously replaced every non-TTSErrorInfo exception with
      // "unknown". Preserve its error category, never its potentially secret
      // message. The original exception is logged by ChunkLoader.
      const category =
        failureInfo instanceof Error &&
        /^[a-z][a-z0-9]{0,39}$/i.test(failureInfo.name)
          ? failureInfo.name
          : "UnknownError";
      this.failureInfo = new TTSErrorInfo(
        `Audio processing failed (${category}); see Obsidian developer console.`,
      );
    }
    this.loading = false;
  }
  setLoading() {
    this.loading = true;
    this.failed = undefined;
    this.failureInfo = undefined;
  }
  setLoaded(audio: AudioData) {
    this.audio = audio;
    this.loading = false;
  }
  setDecodedAudioData(
    decodedAudio: DecodedAudioData,
    timelineStartSeconds: number,
    timelineEpoch: number,
  ) {
    this.decodedAudio = decodedAudio;
    this.setTimeline(
      decodedAudio.duration,
      timelineStartSeconds,
      timelineEpoch,
    );
  }

  setTimeline(
    duration: number,
    timelineStartSeconds: number,
    timelineEpoch: number,
  ): void {
    this.duration = duration;
    this.timelineEpoch = timelineEpoch;
    this.timelineStartSeconds = timelineStartSeconds;
    this.timelineEndSeconds = timelineStartSeconds + duration;
  }
  /**
   * Evict heavy audio payloads while keeping timing metadata.
   * Used when SourceBuffer has already dropped old media and we want
   * seeks/timeline mapping to remain stable without retaining bytes.
   */
  evictAudioData() {
    this.audio = undefined;
    this.decodedAudio = undefined;
    this.loading = false;
    this.failed = undefined;
    this.failureInfo = undefined;
  }

  invalidateTimeline() {
    this.duration = undefined;
    this.timelineEpoch = undefined;
    this.timelineStartSeconds = undefined;
    this.timelineEndSeconds = undefined;
  }
  /**
   * Release decoded PCM to free native memory while keeping timeline metadata
   * for seek calculations.
   */
  releaseDecodedAudio() {
    this.decodedAudio = undefined;
  }

  onceLoaded(fully: boolean = false): CancellablePromise<AudioData> {
    const when = mobx.when(
      () =>
        !this.loading && !!this.audio && (fully ? this.duration != null : true),
    );
    return CancellablePromise.from(when).thenCancellable(() => this.audio!);
  }
}
