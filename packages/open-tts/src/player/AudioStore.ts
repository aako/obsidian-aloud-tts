import * as mobx from "mobx";
import { action, observable } from "mobx";
import {
  ActiveAudioText,
  ActiveAudioTextImpl,
  buildTrack,
} from "./ActiveAudioText";
import { AudioSystem } from "./AudioSystem";
import { ChunkLoader } from "./ChunkLoader";
import {
  AudioText,
  AudioTextChunk,
  AudioTextOptions,
  RecordedAudioSource,
} from "./AudioTextChunk";
import { randomId } from "../util/misc";
import { splitTextForExport } from "../util/misc";
import { concatenateMp3Buffers } from "../util/audioProcessing";
// AudioData is returned from provider calls, but exportAudio concatenates raw bytes

/** Progress of an in-flight export, reported per text chunk. */
export interface ExportProgress {
  /** Chunks generated so far. */
  completed: number;
  /** Total chunks for this export. */
  total: number;
}

interface PlayerStartOptions {
  paused?: boolean;
  cacheOnly?: boolean;
  recording?: RecordedAudioSource;
}

/** High level track changer interface */
export interface AudioStore {
  // observables
  activeText: ActiveAudioText | null;
  autoScrollEnabled: boolean;
  /** Non-null while `exportAudio` is running. */
  exportProgress: ExportProgress | null;

  // switches the active track
  // returns a track ID
  // starts playing the audio
  startPlayer(
    opts: AudioTextOptions,
    options?: PlayerStartOptions,
  ): Promise<ActiveAudioText>;

  closePlayer(): void;

  /** Export MP3 through the same cached, guarded synthesis path as playback. */
  exportAudio(text: string): Promise<ArrayBuffer>;

  /** Aborts the currently-running `exportAudio` at the next chunk boundary. */
  cancelExport(): void;

  /**
   * destroys this audio store. Further interaction
   * with the store may not work after calling this
   */
  destroy(): void;

  /** Whether automatic age-based cache deletion is enabled. */
  readonly automaticExpiry?: boolean;

  /** Explicitly clear eligible cached audio. */
  clearStorage(): Promise<void>;

  /** gets the cache disk usage in bytes */
  getStorageSize(): Promise<number>;

  /** enable/disable autoscroll */
  setAutoScrollEnabled(enabled: boolean): void;

  /** disable autoscroll (when user scrolls manually) */
  disableAutoScroll(): void;

  /** enable autoscroll and scroll to current position */
  enableAutoScrollAndScrollToCurrent(): void;

  /** mark that a programmatic editor scroll just happened */
  markProgrammaticScroll(): void;

  /** last programmatic editor scroll time, in milliseconds since epoch */
  getLastProgrammaticScroll(): number;
}

export function loadAudioStore({
  system,
}: {
  system: AudioSystem;
}): AudioStore {
  const store = new AudioStoreImpl(system);
  return store;
}

class AudioStoreImpl implements AudioStore {
  activeText: ActiveAudioText | null = null;
  autoScrollEnabled = true;
  exportProgress: ExportProgress | null = null;
  private exportAbortController: AbortController | null = null;
  private exportLoader?: ChunkLoader;
  private lastProgrammaticScroll = 0;
  system: AudioSystem;

  constructor(system: AudioSystem) {
    this.system = system;
    // Initialize from persistent setting
    this.autoScrollEnabled = system.settings.autoScrollPlayerView;
    mobx.makeObservable(this, {
      activeText: observable,
      autoScrollEnabled: observable,
      exportProgress: observable.ref,
      closePlayer: action,
      cancelExport: action,
      markProgrammaticScroll: action,
    });

    this.initializeBackgroundProcessors();
  }

  getStorageSize(): Promise<number> {
    return this.system.storage.getStorageSize();
  }

  cancelExport(): void {
    this.exportAbortController?.abort();
  }

  async exportAudio(text: string): Promise<ArrayBuffer> {
    if (this.exportAbortController) {
      throw new Error("An audio export is already running.");
    }
    const loader = (this.exportLoader ??= new ChunkLoader({
      system: this.system,
    }));
    const options = this.system.ttsModel.convertToOptions(this.system.settings);

    // Get model's practical character limit (most models have 4000-4096 limit)
    const maxChunkSize = 4000; // Conservative limit to avoid hitting model limits

    const controller = new AbortController();
    this.exportAbortController = controller;
    const signal = controller.signal;
    const setProgress = action(
      "setExportProgress",
      (progress: ExportProgress | null) => {
        this.exportProgress = progress;
      },
    );

    const throwIfAborted = () => {
      if (signal.aborted) {
        throw new DOMException("Export cancelled", "AbortError");
      }
    };

    try {
      // If text is short enough, process directly
      if (text.length <= maxChunkSize) {
        setProgress({ completed: 0, total: 1 });
        throwIfAborted();
        const audio = await loader.load(text, options, {
          request: { priority: "foreground", signal },
        });
        // Obsidian's native transport cannot always cancel a dispatched
        // request. Reject stale exports after the shared loader returns,
        // but keep its successfully synthesized audio in the normal cache.
        throwIfAborted();
        setProgress({ completed: 1, total: 1 });
        return audio.data;
      }

      // Split text into chunks with context that respect sentence boundaries
      const chunksWithContext = splitTextForExport(text, maxChunkSize, 2);
      const renderable = chunksWithContext.filter((c) => c.text.trim());
      const decodedAudios: ArrayBuffer[] = [];
      setProgress({ completed: 0, total: renderable.length });

      // Generate audio for each chunk
      for (const chunk of renderable) {
        throwIfAborted();
        const audio = await loader.load(chunk.text, options, {
          ...chunk.context,
          request: { priority: "foreground", signal },
        });
        throwIfAborted();
        decodedAudios.push(audio.data);
        setProgress({
          completed: decodedAudios.length,
          total: renderable.length,
        });
      }

      throwIfAborted();
      // Concatenate all audio buffers into a single MP3
      return await concatenateMp3Buffers(decodedAudios, this.system.audioSink);
    } finally {
      if (this.exportAbortController === controller) {
        this.exportAbortController = null;
      }
      setProgress(null);
    }
  }

  _backgroundProcesses: { shutdown: () => void }[] = [];
  get automaticExpiry(): boolean {
    return this.system.storage.automaticExpiry !== false;
  }

  private initializeCacheExpiry(): void {
    // function, in case duration is changed
    const getExpiryMillis = () => this.system.settings.cacheDurationMillis;

    // Expiration is housekeeping, not part of playback. Never overlap scans.
    let expiring = false;
    const expire = async (): Promise<void> => {
      if (expiring) return;
      expiring = true;
      try {
        await this.system.storage.expire(getExpiryMillis());
      } catch {
        console.warn("Aloud could not expire its local playback cache.");
      } finally {
        expiring = false;
      }
    };
    void expire();

    let expireTimer: ReturnType<typeof setInterval> | undefined;
    const restartInterval = () => {
      clearInterval(expireTimer);
      const ageInMillis = getExpiryMillis();
      const checkFrequency = ageInMillis / 16;
      // The configured retention is approximate; check at most once per
      // minute and at least once per hour, not once per second.
      const minCheckFrequency = 60_000;
      const maxCheckFrequency = 3_600_000;
      expireTimer = setInterval(
        () => {
          void expire();
        },
        Math.min(
          maxCheckFrequency,
          Math.max(minCheckFrequency, checkFrequency),
        ),
      );
    };

    const cancelReaction = mobx.reaction(
      () => getExpiryMillis(),
      () => restartInterval(),
      {
        fireImmediately: true,
      },
    );

    this._backgroundProcesses.push({
      shutdown: () => {
        cancelReaction();
        clearInterval(expireTimer);
      },
    });
  }

  private initializeBackgroundProcessors(): void {
    if (this.automaticExpiry) this.initializeCacheExpiry();
    const cancelRateReaction = mobx.reaction(
      () => this.system.settings.playbackSpeed,
      (rate) => {
        this.system.audioSink.setRate(rate);
      },
      {
        fireImmediately: true,
      },
    );

    this._backgroundProcesses.push({
      shutdown: cancelRateReaction,
    });
  }

  clearStorage(): Promise<void> {
    return this.system.storage.expire(0);
  }

  private playerGeneration = 0;

  async startPlayer(
    opts: AudioTextOptions,
    options: PlayerStartOptions = {},
  ): Promise<ActiveAudioText> {
    const recording = options.recording;
    if (
      recording &&
      (!Number.isSafeInteger(recording.count) || recording.count < 1)
    )
      throw new Error("Invalid recording.");
    this.closePlayer();
    const generation = this.playerGeneration;
    await this.system.audioSink.clearMedia();
    if (generation !== this.playerGeneration)
      throw new DOMException("Playback start cancelled.", "AbortError");
    const audio: AudioText = recording
      ? mobx.observable({
          id: randomId(),
          filename: recording.path,
          friendlyName: `${recording.path} (recorded version)`,
          created: Date.now(),
          recording,
          chunks: Array.from(
            { length: recording.count },
            (_, index) =>
              new AudioTextChunk({
                rawText: "",
                start: index,
                end: index + 1,
              }),
          ),
        })
      : buildTrack(opts, this.system.settings.chunkType);
    mobx.runInAction(
      () =>
        (this.activeText = new ActiveAudioTextImpl(
          audio,
          this.system,
          opts.resumeChunkIndex ?? 0,
          !!recording || options.cacheOnly,
        )),
    );
    if (!options.paused) this.activeText!.play();
    return this.activeText!;
  }
  closePlayer(): void {
    this.playerGeneration++;
    this.activeText?.destroy();
    this.activeText = null;
  }

  setAutoScrollEnabled = mobx.action((enabled: boolean): void => {
    this.autoScrollEnabled = enabled;
  });

  disableAutoScroll = mobx.action((): void => {
    this.autoScrollEnabled = false;
  });

  enableAutoScrollAndScrollToCurrent = mobx.action((): void => {
    this.autoScrollEnabled = true;
    // Trigger a scroll to current position by forcing a state update
    if (this.activeText) {
      // This will trigger the autoscroll logic in TTSCodeMirrorCore
      const currentPosition = this.activeText.position;
      this.activeText.position = -1; // Force change
      this.activeText.position = currentPosition; // Restore position
    }
  });

  markProgrammaticScroll = (): void => {
    this.lastProgrammaticScroll = Date.now();
  };

  getLastProgrammaticScroll(): number {
    return this.lastProgrammaticScroll;
  }

  destroy(): void {
    this.exportAbortController?.abort();
    this.exportLoader?.destroy();
    this.closePlayer();
    this.system.audioSink.pause();
    this._backgroundProcesses.forEach((p) => p.shutdown());
    this._backgroundProcesses = [];
  }
}
