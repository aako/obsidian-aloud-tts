import * as mobx from "mobx";
import { ActiveAudioText } from "./ActiveAudioText";
import { AudioSink, MediaAppendRange, measureAudioStage } from "./AudioSink";
import { AudioSystem } from "./AudioSystem";
import { AudioTextChunk } from "./AudioTextChunk";
import { ChunkLoader } from "./ChunkLoader";
import { CancellablePromise } from "./CancellablePromise";
import { AudioTextContext } from "../models/tts-model";
import { AudioData } from "../models/tts-model";
import { hasReachedChunkEnd } from "./ChunkPlaybackCompletion";
import {
  getLoadedRange,
  getPositionAccordingToPlayback,
  getChunkPositionForTimelineTime,
  hasPlaybackRunway,
  indexesToLoad,
} from "./PlaybackPosition";

export {
  getPositionAccordingToPlayback,
  hasPlaybackRunway,
} from "./PlaybackPosition";

/**
 * Effectively the inner loop for the audio text.
 *
 * Is loaded with a track: a piece of observable text chunks from the ActiveAudioText.
 *
 * Once created, it listens for play/pause events from the audio sink. Once playing,
 * it starts a process of pre-loading chunks and acting as a data source for the
 * audio sink.
 *
 * Needs to pre-buffer data into the audio sink for seamless playback and easy skipping around.
 *
 * Complicated part is resetting the audio
 *
 */
export class ChunkPlayer {
  private activeAudioText: ActiveAudioText;
  private system: AudioSystem;
  private isDestroyed = false;
  private playbackTimelineEpoch = 0;
  private playbackTimelineCursorSeconds = 0;
  private _seekedAtTime: number | undefined;
  private playlistSeek?: { position: number; offset: number };

  playlistOffset(position: number): number | undefined {
    return this.playlistSeek?.position === position
      ? this.playlistSeek.offset
      : undefined;
  }

  /** Preserves the requested intra-sentence offset across a native buffer rebuild. */
  seekPlaylist(position: number, offset: number): void {
    const chunk = this.activeAudioText.audio.chunks[position];
    const samePosition = this.activeAudioText.position === position;
    this.playlistSeek = { position, offset };
    this.activeAudioText.setPosition(position);
    if (
      samePosition &&
      chunk &&
      this._chunkHasCurrentEpochTimeline(chunk) &&
      chunk.audio
    ) {
      this.applyPlaylistSeek(position);
    }
  }

  private applyPlaylistSeek(position: number): void {
    const seek = this.playlistSeek;
    const chunk = this.activeAudioText.audio.chunks[position];
    if (
      !seek ||
      seek.position !== position ||
      this.activeAudioText.position !== position ||
      chunk.timelineStartSeconds === undefined ||
      chunk.duration === undefined
    )
      return;
    this.playlistSeek = undefined;
    this.system.audioSink.currentTime =
      chunk.timelineStartSeconds +
      Math.min(seek.offset, Math.max(0, chunk.duration - 0.01));
  }

  private cancelDemand: { cancel: () => void } | undefined = undefined;
  private cancelMonitorText: { cancel: () => void } | undefined = undefined;
  private chunkLoader: ChunkLoader;
  private readonly appendState: AppendState = {};

  constructor({
    activeAudioText,
    system,
  }: {
    activeAudioText: ActiveAudioText;
    system: AudioSystem;
  }) {
    this.activeAudioText = activeAudioText;
    this.system = system;

    this.chunkLoader = new ChunkLoader({
      system,
      cacheOnly: activeAudioText.cacheOnly,
    });

    mobx.makeObservable(this, {
      _activate: mobx.action,
      _clearChunks: mobx.action,
      _rotateTimelineEpoch: mobx.action,
    });

    this._rotateTimelineEpoch();
    this._activate();
  }

  _rotateTimelineEpoch() {
    this.playbackTimelineEpoch += 1;
    this.playbackTimelineCursorSeconds = 0;
  }

  private _chunkHasCurrentEpochTimeline(chunk: AudioTextChunk): boolean {
    return (
      chunk.timelineEpoch === this.playbackTimelineEpoch &&
      chunk.timelineStartSeconds != null &&
      chunk.timelineEndSeconds != null
    );
  }

  private _assignTimelineForChunk(
    activeText: ActiveAudioText,
    position: number,
    duration: number,
    native?: MediaAppendRange,
  ): { timelineStartSeconds: number; timelineEpoch: number } {
    if (native) {
      this.playbackTimelineCursorSeconds = native.end;
      return {
        timelineStartSeconds: native.start,
        timelineEpoch: this.playbackTimelineEpoch,
      };
    }
    const chunk = activeText.audio.chunks[position];
    if (chunk && this._chunkHasCurrentEpochTimeline(chunk)) {
      this.playbackTimelineCursorSeconds = Math.max(
        this.playbackTimelineCursorSeconds,
        chunk.timelineEndSeconds!,
      );
      return {
        timelineStartSeconds: chunk.timelineStartSeconds!,
        timelineEpoch: this.playbackTimelineEpoch,
      };
    }

    const previousChunk = activeText.audio.chunks[position - 1];
    if (
      previousChunk &&
      previousChunk.timelineEpoch === this.playbackTimelineEpoch &&
      previousChunk.timelineEndSeconds != null
    ) {
      const timelineStartSeconds = previousChunk.timelineEndSeconds;
      this.playbackTimelineCursorSeconds = Math.max(
        this.playbackTimelineCursorSeconds,
        timelineStartSeconds + duration,
      );
      return {
        timelineStartSeconds,
        timelineEpoch: this.playbackTimelineEpoch,
      };
    }

    const nextChunk = activeText.audio.chunks[position + 1];
    if (
      nextChunk &&
      nextChunk.timelineEpoch === this.playbackTimelineEpoch &&
      nextChunk.timelineStartSeconds != null
    ) {
      const timelineStartSeconds = Math.max(
        0,
        nextChunk.timelineStartSeconds - duration,
      );
      this.playbackTimelineCursorSeconds = Math.max(
        this.playbackTimelineCursorSeconds,
        timelineStartSeconds + duration,
      );
      return {
        timelineStartSeconds,
        timelineEpoch: this.playbackTimelineEpoch,
      };
    }

    const timelineStartSeconds = this.playbackTimelineCursorSeconds;
    this.playbackTimelineCursorSeconds += duration;
    return { timelineStartSeconds, timelineEpoch: this.playbackTimelineEpoch };
  }

  _shouldBeActive(): boolean {
    return (
      !this.isDestroyed &&
      this.activeAudioText.isPlaying &&
      this.system.audioStore.activeText === this.activeAudioText &&
      this.activeAudioText.position !== -1
    );
  }
  /** should only be called when this.active is undefined or the current track is finished*/
  async _activate() {
    const BUFFER_AHEAD = this.system.config.playbackBuffer?.maxChunks ?? 8;
    const CHUNK_CONTEXT_SIZE = 3; // maybe make this configurable

    let resetRequired = false;

    while (!this.isDestroyed) {
      this.cancelDemand?.cancel();
      this.cancelDemand = undefined;
      this.cancelMonitorText?.cancel();
      this.cancelMonitorText = undefined;

      if (
        this.activeAudioText.position === -1 &&
        this.system.audioSink.isPlaying
      ) {
        this.system.audioSink.pause();
      }
      if (resetRequired) {
        resetRequired = false;
        await this._clearAudio();
      }
      if (this.isDestroyed) return;

      // A rejected append may already have added native bytes. A subsequent
      // explicit Play must rebuild rather than retry within the unsafe epoch.
      // The failed demand pauses playback; do not restart it automatically.
      if (this._shouldBeActive() && this.appendState.pending) {
        await this.appendState.pending.catch(() => undefined);
      }
      if (this._shouldBeActive() && this.appendState.failure) {
        try {
          await this._clearAudio();
        } catch (cause) {
          if (this.isDestroyed) return;
          this.appendState.failure = {
            epoch: this.playbackTimelineEpoch,
            cause,
          };
          this.system.audioSink.pause();
          this.system.audioSink.onPlaybackFailure?.(
            new Error(
              "Could not rebuild the audio buffer. Try playback again.",
            ),
          );
        }
      }
      if (this.isDestroyed) return;
      const foreground = this._shouldBeActive();
      this.cancelDemand = foreground
        ? loadCheckLoop(
            this.system,
            this.chunkLoader,
            BUFFER_AHEAD,
            CHUNK_CONTEXT_SIZE,
            (activeText, position, duration, native) =>
              this._assignTimelineForChunk(
                activeText,
                position,
                duration,
                native,
              ),
            (position) => this.applyPlaylistSeek(position),
            () => this.playlistSeek?.position,
            this.appendState,
            this.playbackTimelineEpoch,
            () => this.playbackTimelineEpoch,
          )
        : undefined;
      // A recorded playlist cannot be edited by ActiveAudioText.
      if (!this.activeAudioText.audio.recording)
        this.cancelMonitorText = monitorTextForChanges(
          this.activeAudioText,
          BUFFER_AHEAD,
        ).thenCancellable(() => {
          resetRequired = true;
        });
      const [start, end] = getLoadedRange(this.activeAudioText);
      const transitionType = await this._onAudioAudioChanged(foreground);
      if (this.isDestroyed) return;

      if (transitionType === "position-changed") {
        const position = this.activeAudioText.position;
        if (this.playlistSeek?.position !== position)
          this.playlistSeek = undefined;
        if (start <= position && position < end) {
          const targetChunk = this.activeAudioText.audio.chunks[position];
          const requested = this.playlistSeek;
          const timelineStart =
            targetChunk?.timelineStartSeconds === undefined
              ? undefined
              : targetChunk.timelineStartSeconds +
                (requested?.position === position
                  ? Math.min(
                      requested.offset,
                      Math.max(0, (targetChunk.duration ?? 0) - 0.01),
                    )
                  : 0);
          if (
            targetChunk &&
            this._chunkHasCurrentEpochTimeline(targetChunk) &&
            timelineStart != null
          ) {
            // Register before assigning currentTime: a native event can be
            // synchronous, delayed, or absent for a no-op seek.
            try {
              await seekChunkWithDeadline(this.system.audioSink, timelineStart);
              if (this.playlistSeek === requested)
                this.playlistSeek = undefined;
            } catch {
              // A rejected seek must not leave playback reporting success.
              this.system.audioSink.pause();
              resetRequired = true;
            }
          } else {
            resetRequired = false;
            await this._clearAudio();
            continue;
          }
          if (this.isDestroyed) return;
        } else {
          // Clear once; the following iteration loads the new position.
          resetRequired = false;
          await this._clearAudio();

          while (true) {
            // debounce the updates to the position
            const result = await CancellablePromise.race([
              CancellablePromise.delay(250).thenCancellable(() => "timeout"),
              this._whenPositionChanges(),
            ]);
            if (result === "timeout") {
              break;
            }
          }
          if (this.activeAudioText.position === -1) {
            this.system.audioSink.pause();
          }
        }
      } else if (transitionType === "chunk-complete") {
        // The watcher can race pause/seek/backgrounding events. Never mark
        // unread text complete unless the playing media clock is at its end.
        if (!this.hasCurrentChunkCompleted()) continue;
        this.activeAudioText.goToNext();
        if (this.activeAudioText.position === -1) {
          this.system.audioSink.pause();
          await this._clearAudio();
        }
      } else if (transitionType === "seeked") {
        const seekedAtTime = this._seekedAtTime;
        this._seekedAtTime = undefined;

        // Check if the seek target is before the buffered range
        const bufferedStart = this.system.audioSink.bufferedStart;
        if (
          seekedAtTime != null &&
          bufferedStart != null &&
          seekedAtTime < bufferedStart
        ) {
          // Before-buffer seek: use timeline metadata to find the target chunk
          const resolved = getChunkPositionForTimelineTime(
            this.activeAudioText,
            seekedAtTime,
          );
          this.activeAudioText.setPosition(resolved);
          resetRequired = true;
        } else {
          const position = getPositionAccordingToPlayback(
            this.activeAudioText,
            this.system.audioSink,
          );
          this.activeAudioText.setPosition(position.position);
          if (position.type !== "Position") {
            resetRequired = true;
          }
        }
      } else if (transitionType === "settings-changed") {
        this.playlistSeek = undefined;
        // Discard the old provider/voice/pacing audio at the SAME sentence.
        // The next iteration cancels stale chunk loads and rebuilds the buffer
        // with fresh model options (including a distinct audio cache key).
        resetRequired = true;
      } else if (transitionType === "play-paused") {
        // just reset the loop to re-watch the state
      }
    }
  }

  _deactivate() {
    this.cancelDemand?.cancel();
    this.cancelDemand = undefined;
    this.cancelMonitorText?.cancel();
    this.cancelMonitorText = undefined;
  }

  destroy() {
    if (this.isDestroyed) {
      return;
    }
    this.isDestroyed = true;
    this.chunkLoader.destroy();
    void this._clearAudio().catch((error: unknown) => {
      console.warn("Unable to clear closed audio source", error);
    });
    this._deactivate();
  }

  async _clearAudio() {
    this.cancelDemand?.cancel();
    this._rotateTimelineEpoch();
    this.appendState.failure = undefined;
    this.appendState.recordedWindow?.clear();
    this._clearChunks();
    this.chunkLoader.expireBefore();
    await this.system.audioSink.clearMedia();
  }

  _clearChunks() {
    for (const chunk of this.activeAudioText.audio.chunks) {
      const wasLoaded = !!chunk.audio;
      chunk.reset();
      if (wasLoaded) {
        this.chunkLoader.uncache(chunk.text);
      }
    }
  }

  _whenPositionChanges(): CancellablePromise<"position-changed"> {
    const position = this.activeAudioText.position;
    return CancellablePromise.from(
      mobx.when(() => this.activeAudioText.position !== position),
    ).thenCancellable<"position-changed">((x) => "position-changed");
  }

  private hasCurrentChunkCompleted(): boolean {
    const active = this.activeAudioText;
    const chunk = active.currentChunk;
    const sink = this.system.audioSink;
    if (!this._shouldBeActive() || !chunk) return false;
    if (
      hasReachedChunkEnd(
        sink.currentTime,
        chunk.timelineEndSeconds,
        active.isPlaying,
        sink.isPlaying,
        sink.isPlaybackStalled,
      )
    )
      return true;
    // A waiting event at the final native boundary is not an underrun.
    // Never use this exception for an intermediate chunk or stale mapping.
    return (
      active.position === active.audio.chunks.length - 1 &&
      this._chunkHasCurrentEpochTimeline(chunk) &&
      !this.appendState.pending &&
      !this.appendState.failure &&
      sink.hasReachedWaitingBoundary?.(chunk.timelineEndSeconds!) === true
    );
  }

  _whenCurrentChunkDonePlaying(): CancellablePromise<"chunk-complete"> {
    return whenCurrentChunkDonePlaying(this.system, () =>
      this.hasCurrentChunkCompleted(),
    ).thenCancellable(() => "chunk-complete");
  }

  _whenSeeked(): CancellablePromise<"seeked"> {
    const baseline = this.system.audioSink.currentTime;
    return this.system.audioSink.waitForSeeking().thenCancellable(() => {
      const newTime = this.system.audioSink.currentTime;
      if (Math.abs(newTime - baseline) < 0.5) {
        // Spurious event (e.g. from clearMedia or chunk loading) — re-listen
        return this._whenSeeked();
      }
      // Capture pre-clamp time synchronously before _onseeked clamps it
      this._seekedAtTime = newTime;
      return "seeked" as const;
    });
  }

  _whenPlayPaused(): CancellablePromise<"play-paused"> {
    const initial = this.system.audioSink.isPlaying;
    return CancellablePromise.from(
      mobx.when(() => this.system.audioSink.isPlaying !== initial),
    ).thenCancellable(() => "play-paused");
  }

  _onAudioAudioChanged(
    foreground: boolean,
  ): CancellablePromise<
    | "position-changed"
    | "chunk-complete"
    | "seeked"
    | "play-paused"
    | "settings-changed"
  > {
    return CancellablePromise.race(
      (
        [
          this._whenPositionChanges(),
          this._whenPlayPaused(),
          ...(this.activeAudioText.audio.recording
            ? []
            : [this._whenSettingsChange()]),
          this._whenSeeked(),
        ] as CancellablePromise<TransitionType>[]
      ).concat(foreground ? [this._whenCurrentChunkDonePlaying()] : []),
    );
  }

  _whenSettingsChange(): CancellablePromise<"settings-changed"> {
    const init = JSON.stringify(
      this.system.ttsModel.convertToOptions(this.system.settings),
    );
    return CancellablePromise.from(
      mobx.when(
        () =>
          JSON.stringify(
            this.system.ttsModel.convertToOptions(this.system.settings),
          ) !== init,
      ),
    ).thenCancellable(() => "settings-changed");
  }
}

/** A navigation request must never strand the chunk controller on a native event. */
export async function seekChunkWithDeadline(
  sink: AudioSink,
  seconds: number,
): Promise<void> {
  const seeking = sink.waitForSeeking();
  const deadline = CancellablePromise.delay(500);
  try {
    sink.currentTime = seconds;
    await CancellablePromise.race([seeking, deadline]);
  } finally {
    seeking.cancel();
    deadline.cancel();
  }
}

const whenCurrentChunkDonePlaying = (
  system: AudioSystem,
  hasCompleted: () => boolean,
): CancellablePromise<void> => {
  const active = system.audioStore.activeText;
  const settings = system.settings;
  const audioSink = system.audioSink;
  const chunk = active?.currentChunk;
  if (!chunk) {
    return CancellablePromise.resolve();
  }
  const innerLoop = (): CancellablePromise<void> => {
    // Pause, position change and background suspension are NOT completion.
    // Other raced watchers handle the transition and cancel this poller.
    if (!active.isPlaying || active.currentChunk !== chunk) {
      return CancellablePromise.delay(200).thenCancellable(() => innerLoop());
    }
    const chunkEnd = chunk.timelineEndSeconds;
    if (chunkEnd == null) {
      return CancellablePromise.delay(100).thenCancellable(() => innerLoop());
    }
    const currentTime = audioSink.currentTime;
    const remaining = chunkEnd - currentTime;
    if (hasCompleted()) return CancellablePromise.resolve();
    // Recheck periodically using media time, never wall-clock time.
    // A stalled media clock must remain on the same spoken chunk.
    const speed = settings.playbackSpeed;
    const playbackMultiple = Math.min(
      1000,
      Math.max(100, (remaining * 1000) / speed),
    );
    const playbackChanged = CancellablePromise.from(
      mobx.when(() => settings.playbackSpeed !== speed),
    );
    const delayPromise = CancellablePromise.delay(playbackMultiple);
    return CancellablePromise.race([
      playbackChanged,
      delayPromise,
    ]).thenCancellable(() => innerLoop());
  };
  return chunk.onceLoaded(true).thenCancellable(innerLoop);
};

/** A refused lookahead must not interrupt already playable audio. */
export async function waitForRecoveryBufferDrain(
  sink: AudioSink,
  isCurrent: () => boolean,
): Promise<boolean> {
  while (isCurrent()) {
    const ahead = sink.bufferedAheadSeconds;
    if (ahead === undefined || !Number.isFinite(ahead) || ahead <= 0.05)
      return true;
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

function pruneEvictedChunkState(
  activeText: ActiveAudioText,
  audioSink: AudioSink,
  chunkLoader: ChunkLoader,
): void {
  const bufferedStart = audioSink.bufferedStart;
  if (bufferedStart == null) {
    return;
  }

  for (const chunk of activeText.audio.chunks) {
    if (!chunk.audio || chunk.timelineEndSeconds == null) {
      continue;
    }
    const chunkEnd = chunk.timelineEndSeconds;
    if (chunkEnd <= bufferedStart) {
      // Playback storage has already evicted this media range. Drop chunk
      // bytes/state so it can be reloaded on demand, but preserve timing
      // metadata for stable seek mapping.
      chunk.evictAudioData();
      chunkLoader.uncache(chunk.text);
    }
  }
}

function releaseDecodedAudioBehindPosition(activeText: ActiveAudioText): void {
  // This is distinct from SourceBuffer eviction:
  // - SourceBuffer eviction (AudioSink) trims media bytes retained by the media element.
  // - This function releases decoded PCM kept on chunk objects.
  //
  // Keep 1 chunk behind for smoother near-backward transitions.
  const currentPos = activeText.position;
  for (let i = 0; i < currentPos - 1; i++) {
    const oldChunk = activeText.audio.chunks[i];
    if (oldChunk?.decodedAudio) {
      oldChunk.releaseDecodedAudio();
    }
  }
}

function getContext(
  chunks: AudioTextChunk[],
  index: number,
  audioContextChunks: number,
): AudioTextContext {
  const before = chunks.slice(Math.max(0, index - audioContextChunks), index);
  const after = chunks.slice(index + 1, index + 1 + audioContextChunks);
  return {
    textBefore: before.map((x) => x.text).join(""),
    textAfter: after.map((x) => x.text).join(""),
  };
}

/**
 * Loads the next audio, if any.
 * @param audioContextChunks - the number of chunks to include in the "context" when calling the TTS model.
 *                             To make audio transitions smoother.
 */
const loadCheck = async (
  system: AudioSystem,
  chunkLoader: ChunkLoader,
  activeText: ActiveAudioText,
  maxBufferAhead: number,
  isCancelled: () => boolean,
  audioContextChunks: number,
  cachedSeekPosition?: number,
): Promise<LoadedChunk | undefined> => {
  // Queue only the immediate neighborhood even when the native runway grows.
  const indexes = indexesToLoad(activeText, maxBufferAhead, 8);

  if (indexes.length === 0) {
    return;
  }

  const chunks = activeText.audio.chunks;

  const position = indexes[0];
  const chunk = chunks[position];
  const text = chunk.text;

  // then wait for the next one to complete
  chunk.setLoading();

  let audio: AudioData;
  try {
    if (activeText.audio.recording) {
      const recorded = await measureAudioStage(
        system.audioSink,
        "cache-read",
        () => activeText.audio.recording!.read(position),
        (value) => (value ? "hit" : "miss"),
      );
      if (!recorded)
        throw new Error(
          "Recorded audio is unavailable. No synthesis requested.",
        );
      audio = recorded;
    } else {
      const modelOpts = system.ttsModel.convertToOptions(system.settings);
      if (position === cachedSeekPosition) {
        const cached = await system.storage.getAudio(text, modelOpts, "mp3");
        if (!cached)
          throw new Error(
            "The selected cached audio is unavailable. No synthesis was requested.",
          );
        audio = cached;
      } else {
        // Start the audible chunk at foreground priority before queuing preloads.
        const pending = chunkLoader.load(
          text,
          modelOpts,
          getContext(chunks, position, audioContextChunks),
        );
        for (const index of indexes.slice(1)) {
          const upcoming = chunks[index];
          if (upcoming?.text.trim()) {
            chunkLoader.preload(
              upcoming.text,
              modelOpts,
              index,
              getContext(chunks, index, audioContextChunks),
            );
          }
        }
        audio = await pending;
      }
    }
  } catch (e) {
    if (!isCancelled()) chunk.setFailed(e);
    throw e;
  }

  if (isCancelled()) return;
  return { position, chunk, text, audio };
};

interface LoadedChunk {
  position: number;
  chunk: AudioTextChunk;
  text: string;
  audio: AudioData;
}

/** One in-flight native append and timeline commit per player. */
interface AppendState {
  // Recorded chunks are immutable in order. Track only appended resident audio.
  recordedWindow?: Map<number, AudioTextChunk>;
  pending?: Promise<void>;
  failure?: { epoch: number; cause: unknown };
}

export const loadCheckLoop = (
  system: AudioSystem,
  chunkLoader: ChunkLoader,
  maxBufferAhead: number,
  audioContextChunks: number,
  assignTimeline: (
    activeText: ActiveAudioText,
    position: number,
    duration: number,
    native?: MediaAppendRange,
  ) => { timelineStartSeconds: number; timelineEpoch: number },
  onTimeline: (position: number) => void,
  cachedSeekPosition: () => number | undefined,
  appendState: AppendState,
  epoch: number,
  currentEpoch: () => number,
): CancellablePromise<void> => {
  let cancelled = false;
  const owner = system.audioStore.activeText;
  const ownsTimeline = (): boolean =>
    !!owner &&
    system.audioStore.activeText === owner &&
    currentEpoch() === epoch;
  const obsolete = (): boolean => cancelled || !ownsTimeline();

  const inner = async (): Promise<void> => {
    // Cancellation of a demand does not undo bytes already appended to the
    // native buffer. Wait for that append's mapping before choosing a chunk.
    if (appendState.pending) await appendState.pending.catch(() => undefined);
    if (obsolete() || !owner) return;
    const failure = appendState.failure;
    if (failure?.epoch === epoch) throw failure.cause;
    const target = system.config.playbackBuffer;
    if (
      target &&
      owner.currentChunk?.timelineEndSeconds != null &&
      hasPlaybackRunway(
        system.audioSink,
        target.listeningSeconds,
        system.settings.playbackSpeed,
      )
    )
      return;

    chunkLoader.expireBefore(owner.position);
    const loaded = await loadCheck(
      system,
      chunkLoader,
      owner,
      maxBufferAhead,
      obsolete,
      audioContextChunks,
      cachedSeekPosition(),
    );
    if (!loaded || obsolete()) return;
    const { position, chunk, text, audio } = loaded;
    const matches = (): boolean =>
      ownsTimeline() &&
      owner.audio.chunks[position] === chunk &&
      chunk.text === text;
    if (!matches()) return;

    // Keep the actual selected index and chunk together. Once an append has
    // begun, finish its mapping even if a pause or sentence transition
    // cancels this demand. A reset/replacement invalidates the epoch instead.
    const pending = (async (): Promise<void> => {
      chunk.setLoaded(audio);
      const bufferForAppend = audio.data.slice(0);
      const range = await measureAudioStage(system.audioSink, "append", () =>
        system.audioSink.appendMedia(bufferForAppend),
      );
      if (!matches() || chunk.audio !== audio) return;
      const native =
        (system.config.useNativeAppendTiming && range) || undefined;
      const decoded = native
        ? undefined
        : await measureAudioStage(system.audioSink, "decode", () =>
            system.audioSink.decodeAudioData(audio.data),
          );
      if (!matches() || chunk.audio !== audio) return;
      const duration = native ? native.end - native.start : decoded!.duration;
      const timeline = assignTimeline(owner, position, duration, native);
      if (decoded) {
        chunk.setDecodedAudioData(
          decoded,
          timeline.timelineStartSeconds,
          timeline.timelineEpoch,
        );
      } else {
        chunk.setTimeline(
          duration,
          timeline.timelineStartSeconds,
          timeline.timelineEpoch,
        );
      }
      const persistentKey =
        audio.verifiedCacheKey ??
        (owner.audio.recording ? audio.recordedCacheKey : undefined);
      if (persistentKey)
        system.config.onVerifiedAppend?.(
          owner,
          position,
          persistentKey,
          duration,
        );
      onTimeline(position);
      if (owner.audio.recording) {
        const window = (appendState.recordedWindow ??= new Map());
        window.set(position, chunk);
        const bufferedStart = system.audioSink.bufferedStart;
        for (const [index, resident] of window) {
          if (
            bufferedStart != null &&
            resident.timelineEndSeconds != null &&
            resident.timelineEndSeconds <= bufferedStart
          ) {
            resident.evictAudioData();
            window.delete(index);
          } else if (index < owner.position - 1 && resident.decodedAudio) {
            resident.releaseDecodedAudio();
          }
        }
      } else {
        pruneEvictedChunkState(owner, system.audioSink, chunkLoader);
        releaseDecodedAudioBehindPosition(owner);
      }
    })();
    appendState.pending = pending;
    try {
      await pending;
    } catch (cause) {
      // Native bytes may already exist even when mapping fails. Refuse to
      // append again in this epoch; a buffer reset permits a fresh attempt.
      if (ownsTimeline()) appendState.failure = { epoch, cause };
      throw cause;
    } finally {
      if (appendState.pending === pending) appendState.pending = undefined;
    }
    if (!obsolete()) return inner();
  };
  const demand = inner().catch(async (cause: unknown) => {
    // A rejected required load is not an indefinitely playing media session.
    // An obsolete demand must never pause a replacement article.
    if (obsolete() || !owner) return;
    const sink = system.audioSink;
    chunkLoader.discardPendingPreloads();
    try {
      sink.recordPipelineTiming?.("load-demand", 0, "error");
    } catch {
      // Diagnostic recording is best effort only.
    }
    const isCurrent = (): boolean => !obsolete() && sink.isPlaying;
    if (!isCurrent()) return;
    const needsReview =
      cause instanceof Error && cause.name === "SpeechifySynthesisNeedsReview";
    // Only defer a journal refusal when the current sentence is mapped to
    // playable media. Never skip the blocked sentence or purchase it again.
    // A sentence transition, seek, pause or replacement cancels this demand.
    if (needsReview && owner.currentChunk?.timelineEndSeconds != null) {
      if (!(await waitForRecoveryBufferDrain(sink, isCurrent))) return;
    }
    if (!isCurrent()) return;
    sink.pause();
    const error = new Error("Required audio preparation failed.");
    error.name = needsReview
      ? "SpeechifySynthesisNeedsReview"
      : "AudioPreparationError";
    sink.onPlaybackFailure?.(error);
  });
  return CancellablePromise.cancelFn(demand, () => {
    cancelled = true;
  });
};

function monitorTextForChanges(
  active: ActiveAudioText,
  maxBufferAhead: number,
): CancellablePromise<void> {
  const [low, high] = getLoadedRange(active);
  const toLoad = indexesToLoad(active, maxBufferAhead);
  const toMonitor = active.audio.chunks.slice(low, high + toLoad.length);
  const before = toMonitor.map((chunk) => chunk.rawText);
  // Any edit requires the same reset. No need to track subsequent changes
  // or allocate a new snapshot until the next playback transition.
  return CancellablePromise.from(
    mobx.when(() =>
      toMonitor.some((chunk, index) => chunk.rawText !== before[index]),
    ),
  );
}

type TransitionType =
  | "position-changed"
  | "play-paused"
  | "settings-changed"
  | "chunk-complete"
  | "seeked";
