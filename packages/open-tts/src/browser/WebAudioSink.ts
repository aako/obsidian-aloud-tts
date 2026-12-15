import type { MediaAppendRange } from "../player/AudioSink";
import * as mobx from "mobx";
import {
  AudioSink,
  DecodedAudioData,
  TrackStatus,
  AudioPipelineStage,
  AudioPipelineOutcome,
} from "../player/AudioSink";
import { CancellablePromise } from "../player/CancellablePromise";

type WindowWithManagedMediaSource = Window & {
  ManagedMediaSource?: typeof MediaSource;
};

export class WebAudioSink implements AudioSink {
  _trackStatus: TrackStatus = "paused";

  _completionChecker?: ReturnType<typeof setTimeout> = undefined;
  _lastActivePlayPosition = 0;
  _audio: HTMLAudioElement;
  private _sourceBuffer: SourceBuffer;
  private _objectUrl: string | undefined;
  _isPlaying = false;
  private readonly onAppForeground = (event: Event): void => {
    this.recordPlaybackEvent(
      event.type === "visibilitychange"
        ? document.hidden
          ? "visibility-hidden"
          : "visibility-visible"
        : event.type === "pageshow"
          ? "page-show"
          : "window-focus",
    );
    // Visibility/focus/pageshow can arrive in bursts. Only a real background
    // transition invalidates elapsed foreground time; repeated visible events
    // must not keep extending the deadline of a frozen seek.
    if (document.hidden) this.resetHealthClock();
    this.reconcileNativePlaybackState();
    if (!document.hidden && this._isPlaying) this.checkPlaybackHealth();
  };
  onPlaybackFailure?: (error: unknown) => void;
  private _isPlaybackStalled = false;
  private stalledAtTime: number | undefined;
  private waitingBoundaryTime: number | undefined;
  private playbackWatchdog?: ReturnType<typeof setInterval>;
  private lastObservedMediaTime: number | undefined;
  private lastMediaProgressAt: number | undefined;
  private blockedSince: number | undefined;
  private static readonly SEEK_STALL_MS = 5000;
  private static readonly FOREGROUND_STALL_MS = 18000;
  private static readonly BUFFER_UNDERRUN_MS = 35000;
  private readonly playbackHistory: Array<{
    event: string;
    at: string;
    mediaTime: number | null;
    paused: boolean;
    hidden: boolean;
    target?: number;
  }> = [];
  private lastInterruption?: unknown;

  private readonly pipelineHistory: Array<{
    stage: AudioPipelineStage;
    elapsedMs: number;
    outcome: AudioPipelineOutcome;
    at: string;
    mediaTime: number | null;
    hidden: boolean;
  }> = [];

  recordPipelineTiming(
    stage: AudioPipelineStage,
    elapsedMs: number,
    outcome: AudioPipelineOutcome,
  ): void {
    const time = this._audio.currentTime;
    this.pipelineHistory.push({
      stage,
      elapsedMs,
      outcome,
      at: new Date().toISOString(),
      mediaTime: Number.isFinite(time) ? Math.round(time * 100) / 100 : null,
      hidden: document.hidden,
    });
    if (this.pipelineHistory.length > 80) this.pipelineHistory.shift();
  }

  get bufferedAheadSeconds(): number {
    try {
      const time = this._audio.currentTime;
      if (!Number.isFinite(time) || this._audio.seeking) return 0;
      const ranges = this._sourceBuffer.buffered;
      for (let i = 0; i < ranges.length; i++) {
        if (time >= ranges.start(i) && time < ranges.end(i)) {
          return Math.max(0, ranges.end(i) - time);
        }
      }
    } catch {
      // A detached native buffer has no confirmed playable runway.
    }
    return 0;
  }

  recordControlRequest(
    action:
      | "media-play"
      | "media-pause"
      | "media-next"
      | "media-previous"
      | "media-seekto"
      | "media-seekbackward"
      | "media-seekforward",
    position?: number,
  ): void {
    try {
      this.recordPlaybackEvent(action, position);
    } catch {
      // Diagnostics must never block a media action.
    }
  }

  private recordPlaybackEvent(event: string, target?: number): void {
    const value = this._audio.currentTime;
    this.playbackHistory.push({
      event,
      at: new Date().toISOString(),
      mediaTime: Number.isFinite(value) ? Math.round(value * 100) / 100 : null,
      paused: this._audio.paused,
      hidden: document.hidden,
      target:
        target !== undefined && Number.isFinite(target) ? target : undefined,
    });
    if (this.playbackHistory.length > 40) this.playbackHistory.shift();
  }

  /** Numeric media state only: no article text, vault paths, keys, or audio. */
  private snapshotPlayback() {
    const ranges: Array<{ start: number; end: number }> = [];
    try {
      const buffered = this._sourceBuffer.buffered;
      for (let index = 0; index < buffered.length; index++) {
        ranges.push({ start: buffered.start(index), end: buffered.end(index) });
      }
    } catch {
      // The SourceBuffer may have detached during a native media failure.
    }
    return {
      schema: "aloud-playback-v1",
      capturedAt: new Date().toISOString(),
      state: {
        isPlaying: this._isPlaying,
        trackStatus: this._trackStatus,
        stalled: this.isPlaybackStalled,
        playPending: this.playPending,
        currentTime: Number.isFinite(this._audio.currentTime)
          ? this._audio.currentTime
          : null,
        paused: this._audio.paused,
        seeking: this._audio.seeking,
        readyState: this._audio.readyState,
        networkState: this._audio.networkState,
        hidden: document.hidden,
        sourceBufferUpdating: this._sourceBuffer.updating,
        buffered: ranges,
        bufferedAheadSeconds: this.bufferedAheadSeconds,
      },
      events: this.playbackHistory.slice(),
      pipeline: this.pipelineHistory.slice(),
    };
  }

  getPlaybackDiagnostics(): unknown {
    return {
      ...this.snapshotPlayback(),
      lastInterruption: this.lastInterruption,
    };
  }

  /** Preserve failure evidence independently of the rolling live history. */
  captureInterruption(position?: number, count?: number): void {
    try {
      this.recordPlaybackEvent("interruption-reported");
      this.lastInterruption = {
        position:
          position !== undefined && Number.isSafeInteger(position)
            ? position
            : undefined,
        count:
          count !== undefined && Number.isSafeInteger(count)
            ? count
            : undefined,
        playback: this.snapshotPlayback(),
      };
    } catch {
      // Failure reporting must not alter playback or recovery.
    }
  }

  private resetHealthClock(): void {
    this.lastMediaProgressAt = undefined;
    this.lastObservedMediaTime = undefined;
    this.blockedSince = undefined;
  }

  /** A position outside retained ranges is not proof of completed playback. */
  private hasInvalidNativePosition(): boolean {
    try {
      const time = this._audio.currentTime;
      const ranges = this._sourceBuffer.buffered;
      if (!Number.isFinite(time) || !ranges.length) return false;
      // Tolerate small MP3 timestamp rounding differences at range boundaries.
      for (let i = 0; i < ranges.length; i++) {
        if (time >= ranges.start(i) - 0.25 && time <= ranges.end(i) + 0.25)
          return false;
      }
      return true;
    } catch {
      // A detached SourceBuffer is handled by the native error/buffer path.
      return false;
    }
  }

  private stopUnconfirmedPlayback(event: string, message: string): void {
    this.recordPlaybackEvent(event);
    this.pause();
    this.onPlaybackFailure?.(new Error(message));
  }

  /** A frozen native clock with playable audio must never advance a bookmark. */
  private readonly checkPlaybackHealth = (): void => {
    if (!this._isPlaying) {
      if (this.playbackWatchdog) clearInterval(this.playbackWatchdog);
      this.playbackWatchdog = undefined;
    }
    if (document.hidden || !this._isPlaying) {
      this.resetHealthClock();
      return;
    }
    if (this._audio.paused) {
      this.reconcileNativePlaybackState();
      return;
    }
    const now = Date.now();
    const time = this._audio.currentTime;
    if (!Number.isFinite(time)) return;
    // A native seek can remain pending even after a "playing" event and
    // readyState=4. Neither a jumping clock nor focus events prove progress.
    const blocked = this._audio.seeking || this.hasInvalidNativePosition();
    if (blocked && !this._sourceBuffer.updating) {
      this.blockedSince ??= now;
      if (now - this.blockedSince >= WebAudioSink.SEEK_STALL_MS) {
        this.stopUnconfirmedPlayback(
          "seek-watchdog-timeout",
          "Aloud paused because the native seek or buffer position was stuck.",
        );
      }
      return;
    }
    this.blockedSince = undefined;
    if (
      this.lastObservedMediaTime == null ||
      this.lastMediaProgressAt == null ||
      Math.abs(time - this.lastObservedMediaTime) > 0.15
    ) {
      this.lastObservedMediaTime = time;
      this.lastMediaProgressAt = now;
      return;
    }
    const buffered = this._sourceBuffer.buffered;
    let bufferedAhead = false;
    for (let index = 0; index < buffered.length; index++) {
      if (time >= buffered.start(index) && time + 0.5 < buffered.end(index)) {
        bufferedAhead = true;
        break;
      }
    }
    const outputShouldAdvance =
      this._isPlaybackStalled || (bufferedAhead && this._audio.readyState >= 3);
    const limit = outputShouldAdvance
      ? WebAudioSink.FOREGROUND_STALL_MS
      : WebAudioSink.BUFFER_UNDERRUN_MS;
    if (now - this.lastMediaProgressAt < limit) return;
    this.stopUnconfirmedPlayback(
      "watchdog-timeout",
      "Aloud stopped after a prolonged native audio stall.",
    );
  };

  /**
   * A MediaSource `waiting`/`stalled` event means we no longer trust the
   * player clock as proof of audible progress. Intentional playback remains
   * active so iOS may automatically resume when the buffer recovers.
   */
  get isPlaybackStalled(): boolean {
    return (
      this._isPlaybackStalled ||
      this._audio.seeking ||
      this.hasInvalidNativePosition()
    );
  }

  hasReachedWaitingBoundary(endSeconds: number): boolean {
    const time = this._audio.currentTime;
    const waiting = this.waitingBoundaryTime;
    if (
      !this._isPlaying ||
      !this._isPlaybackStalled ||
      this._audio.paused ||
      this._audio.seeking ||
      this._audio.readyState < 2 ||
      this._sourceBuffer.updating ||
      waiting === undefined ||
      !Number.isFinite(endSeconds) ||
      !Number.isFinite(time)
    )
      return false;
    try {
      const ranges = this._sourceBuffer.buffered;
      if (!ranges.length) return false;
      const end = ranges.end(ranges.length - 1);
      // Do not use the normal completion margin or trust clock motion
      // after waiting began. All three boundaries must agree.
      return (
        Math.abs(end - endSeconds) <= 0.002 &&
        Math.abs(time - end) <= 0.002 &&
        Math.abs(waiting - end) <= 0.002
      );
    } catch {
      return false;
    }
  }

  private resetStall(): void {
    this._isPlaybackStalled = false;
    this.stalledAtTime = undefined;
    this.waitingBoundaryTime = undefined;
  }

  private restoreAfterStall(): boolean {
    const from = this.stalledAtTime;
    const now = this._audio.currentTime;
    if (from == null || !Number.isFinite(now) || now - from <= 0.5) return true;

    // The media clock advanced while output was reported stalled. That time
    // cannot be assumed to have been heard. Rewind to the last known point.
    const buffered = this._sourceBuffer.buffered;
    let canReplay = false;
    for (let index = 0; index < buffered.length; index++) {
      if (from >= buffered.start(index) && from < buffered.end(index)) {
        canReplay = true;
        break;
      }
    }

    if (canReplay) {
      try {
        this._audio.currentTime = from;
        return true;
      } catch {
        // A failed native seek is safer to surface than silent text skipping.
      }
    }
    // The previous audio was evicted or native seeking failed. Stop instead
    // of advancing the reading bookmark across unconfirmed output.
    this.pause();
    this.onPlaybackFailure?.(
      new Error(
        "Aloud paused after a stall because unread audio could not be restored.",
      ),
    );
    return false;
  }
  private playGeneration = 0;
  private playPending = false;
  private nativePlay?: Promise<void>;
  private mediaQueue: Promise<void> = Promise.resolve();

  private enqueueMedia<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.mediaQueue.then(operation);
    this.mediaQueue = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  }

  get audioElement(): HTMLAudioElement {
    return this._audio;
  }

  get bufferedStart(): number | undefined {
    const buffered = this._sourceBuffer.buffered;
    return buffered.length > 0 ? buffered.start(0) : undefined;
  }

  async decodeAudioData(audio: ArrayBuffer): Promise<DecodedAudioData> {
    const context = new AudioContext();
    try {
      const clonedBuffer = audio.slice(0);
      return await context.decodeAudioData(clonedBuffer);
    } finally {
      await context.close();
    }
  }

  waitForSeeking(): CancellablePromise<void> {
    return CancellablePromise.fromEvent(this._audio, "seeking").thenCancellable(
      () => undefined,
    );
  }

  static async create(maxBufferBehindSeconds = 60): Promise<WebAudioSink> {
    const preferMMS = false;
    const managedMediaSource = (window as WindowWithManagedMediaSource)
      .ManagedMediaSource;
    const sources = preferMMS
      ? [managedMediaSource, window.MediaSource]
      : [window.MediaSource, managedMediaSource];
    const Source = sources.filter((x) => !!x)[0];
    if (!Source) {
      throw new Error("No MediaSource available");
    }
    const audioSource = new Source();
    const audio = new Audio();

    audio.disableRemotePlayback = true;
    audio.controls = true;

    const objectUrl = URL.createObjectURL(audioSource);
    audio.src = objectUrl;
    await once("sourceopen", audioSource);

    const sourceBuffer = audioSource.addSourceBuffer("audio/mpeg");
    await onceBuffUpdateEnd(sourceBuffer);
    const sink = new WebAudioSink(audio, sourceBuffer, maxBufferBehindSeconds);
    sink._objectUrl = objectUrl;
    return sink;
  }

  constructor(
    _audio: HTMLAudioElement,
    _sourceBuffer: SourceBuffer,
    private readonly maxBufferBehindSeconds = 60,
  ) {
    this._audio = _audio;
    this._sourceBuffer = _sourceBuffer;
    mobx.makeObservable(this, {
      _trackStatus: mobx.observable,
      _audio: mobx.observable.ref,
      _isPlaying: mobx.observable,
      audioElement: mobx.computed,
      play: mobx.action,
      pause: mobx.action,
      restart: mobx.action,
      trackStatus: mobx.computed,
      isPlaying: mobx.computed,
      _updateTrackStatus: mobx.action,
      _onpause: mobx.action,
      _onplay: mobx.action,
    });
    this._audio.addEventListener("play", this._onplay);
    this._audio.addEventListener("pause", this._onpause);
    this._audio.addEventListener("seeked", this._onseeked);
    for (const event of [
      "playing",
      "waiting",
      "stalled",
      "emptied",
      "ended",
      "error",
    ]) {
      this._audio.addEventListener(event, this._onMediaLifecycle);
    }
    // Keep the dock state accurate even when navigator.mediaSession is absent.
    document.addEventListener("visibilitychange", this.onAppForeground);
    window.addEventListener("pageshow", this.onAppForeground);
    window.addEventListener("focus", this.onAppForeground);
  }

  seek(seconds: number = 1): void {
    this._audio.currentTime = this.audioElement.currentTime + seconds;
  }

  setRate(rate: number): void {
    this._audio.playbackRate = rate;
  }

  get trackStatus(): TrackStatus {
    return this._trackStatus;
  }

  get isPlaying(): boolean {
    return this._isPlaying;
  }

  /**
   * iOS can pause HTML audio from AirPods / lock screen without delivering a
   * JavaScript pause event until WebView returns to foreground. Reconcile its
   * native paused flag; never infer resume from a missing event.
   */
  reconcileNativePlaybackState(): void {
    if (this._audio.paused && (this._isPlaying || this.playPending)) {
      mobx.runInAction(() => this._onpause());
    }
  }

  observePlaybackTime(listener: () => void): () => void {
    this._audio.addEventListener("timeupdate", listener);
    this._audio.addEventListener("seeked", listener);
    return () => {
      this._audio.removeEventListener("timeupdate", listener);
      this._audio.removeEventListener("seeked", listener);
    };
  }

  get currentTime(): number {
    return this._audio.currentTime;
  }

  set currentTime(value: number) {
    this.recordPlaybackEvent("native-seek-request", value);
    this._audio.currentTime = value;
  }

  private getTrackStatus(): TrackStatus {
    const position = this._audio.currentTime;
    const buff = this._sourceBuffer.buffered;
    const lastIndex = buff.length - 1;
    const duration = buff.length > 0 ? buff.end(lastIndex) : undefined;
    let safeMargin = 0;
    if (this._lastActivePlayPosition === position) {
      safeMargin = 0.5;
    } else {
      this._lastActivePlayPosition = position;
    }
    if (this._audio.paused) return "paused";
    if (this._audio.seeking || this.hasInvalidNativePosition())
      return "playing";
    if (duration && position >= duration - safeMargin) {
      return "complete";
    }
    return "playing";
  }

  _updateTrackStatus(): void {
    this._trackStatus = this.getTrackStatus();
  }

  switchMedia(data: ArrayBuffer): Promise<void> {
    return this.enqueueMedia(() => this.switchMediaNow(data)).catch(
      (error: unknown) => {
        this.handleMediaBufferFailure(error);
        throw error;
      },
    );
  }

  private async switchMediaNow(data: ArrayBuffer): Promise<void> {
    this.resetStall();
    await onceBuffUpdateEnd(this._sourceBuffer);
    const buffered = this._sourceBuffer.buffered;
    if (buffered.length > 0) {
      const end = buffered.end(buffered.length - 1);
      this._sourceBuffer.remove(0, end);
      this._audio.currentTime = 0;
      await onceBuffUpdateEnd(this._sourceBuffer);
      this._sourceBuffer.timestampOffset = 0;
      await onceBuffUpdateEnd(this._sourceBuffer);
    }
    this._sourceBuffer.appendBuffer(data);
    await onceBuffUpdateEnd(this._sourceBuffer);
    this.loopCheckCompletion();
    this._updateTrackStatus();
  }

  appendMedia(data: ArrayBuffer): Promise<MediaAppendRange | void> {
    return this.enqueueMedia(() => this.appendMediaNow(data)).catch(
      (error: unknown) => {
        this.handleMediaBufferFailure(error);
        throw error;
      },
    );
  }

  private handleMediaBufferFailure(error: unknown): void {
    const name = error instanceof Error ? error.name : "unknown";
    const safeName = [
      "QuotaExceededError",
      "InvalidStateError",
      "AbortError",
      "NotSupportedError",
      "TypeError",
    ].includes(name)
      ? name
      : "other";
    this.recordPlaybackEvent("buffer-operation-failed");
    this.recordPlaybackEvent(`buffer-failure-${safeName}`);
    this.pause();
    this.onPlaybackFailure?.(
      new Error(
        "Aloud native audio buffering failed; the spoken position was preserved.",
      ),
    );
  }

  private async appendMediaNow(
    data: ArrayBuffer,
  ): Promise<MediaAppendRange | void> {
    await onceBuffUpdateEnd(this._sourceBuffer);
    // Free played media before append, when WebKit still has capacity for
    // bookkeeping. Never trim the current or future audio.
    await this._evictOldBufferData();
    const buffered = this._sourceBuffer.buffered;
    const start = buffered.length > 0 ? buffered.end(buffered.length - 1) : 0;
    if (buffered.length > 0) {
      this._sourceBuffer.timestampOffset = start;
      await onceBuffUpdateEnd(this._sourceBuffer);
    }
    try {
      this._sourceBuffer.appendBuffer(data);
    } catch (error) {
      // A synchronous quota rejection happens before append starts. Retry
      // once only after an actual safe eviction. Async errors remain ambiguous.
      if (
        typeof error !== "object" ||
        error === null ||
        !("name" in error) ||
        error.name !== "QuotaExceededError" ||
        !(await this._evictOldBufferData(5))
      )
        throw error;
      this.recordPlaybackEvent("buffer-quota-retry");
      this._sourceBuffer.appendBuffer(data);
    }
    await onceBuffUpdateEnd(this._sourceBuffer);
    const updated = this._sourceBuffer.buffered;
    const last = updated.length - 1;
    const end = last >= 0 ? updated.end(last) : start;
    const contiguous = last >= 0 && updated.start(last) <= start + 0.002;
    this.loopCheckCompletion();
    this._updateTrackStatus();
    if (contiguous && Number.isFinite(end) && end > start)
      return { start, end };
  }

  private async _evictOldBufferData(
    keepBehind = this.maxBufferBehindSeconds,
  ): Promise<boolean> {
    try {
      const buffered = this._sourceBuffer.buffered;
      if (
        buffered.length === 0 ||
        this.isPlaybackStalled ||
        this._audio.seeking ||
        this._sourceBuffer.updating ||
        this.hasInvalidNativePosition()
      )
        return false;

      const currentTime = this._audio.currentTime;
      const bufferStart = buffered.start(0);
      const removeEnd = currentTime - keepBehind;
      if (!Number.isFinite(removeEnd) || removeEnd <= bufferStart) return false;
      this._sourceBuffer.remove(bufferStart, removeEnd);
      await onceBuffUpdateEnd(this._sourceBuffer);
      return (
        this._sourceBuffer.buffered.length > 0 &&
        this._sourceBuffer.buffered.start(0) > bufferStart
      );
    } catch (e) {
      console.warn("Failed to evict old SourceBuffer data:", e);
      return false;
    }
  }

  async mediaComplete(): Promise<void> {
    this._isPlaying = false;
    this._audio.pause();
  }

  clearMedia(): Promise<void> {
    return this.enqueueMedia(() => this.clearMediaNow());
  }

  private async clearMediaNow(): Promise<void> {
    this.recordPlaybackEvent("buffer-reset");
    this.resetStall();
    await onceBuffUpdateEnd(this._sourceBuffer);
    if (this._sourceBuffer.buffered.length > 0) {
      const wasZero = this._audio.currentTime === 0;
      let seekComplete: CancellablePromise<void> | undefined;
      if (!wasZero) {
        const wasSeeking = this._audio.seeking;
        this._audio.currentTime = 0;
        if (!wasSeeking) {
          seekComplete = CancellablePromise.fromEvent(
            this._audio,
            "seeked",
          ).thenCancellable(() => undefined);
        }
      }
      this._sourceBuffer.remove(
        0,
        this._sourceBuffer.buffered.end(this._sourceBuffer.buffered.length - 1),
      );
      await onceBuffUpdateEnd(this._sourceBuffer);
      this._sourceBuffer.timestampOffset = 0;
      await onceBuffUpdateEnd(this._sourceBuffer);
      if (seekComplete) {
        await CancellablePromise.race([
          CancellablePromise.delay(500),
          seekComplete,
        ]);
      }
      this._updateTrackStatus();
    }
    this._sourceBuffer.timestampOffset = 0;
    this._audio.currentTime = 0;
  }

  async playUntilAudible(): Promise<void> {
    this.play(false);
    await this.nativePlay;
    if (this._audio.paused)
      throw new DOMException("Native playback was interrupted.", "AbortError");
  }

  play(reportFailure = true): void {
    if (this.playPending || this._isPlaying) return;
    this.playPending = true;
    const generation = ++this.playGeneration;
    try {
      this.nativePlay = this._audio.play();
      void this.nativePlay
        .then(() => {
          if (generation === this.playGeneration) this.playPending = false;
        })
        .catch((error: unknown) => {
          if (generation !== this.playGeneration) return;
          this.playPending = false;
          mobx.runInAction(() => {
            this._isPlaying = false;
            this._updateTrackStatus();
          });
          if (reportFailure) this.onPlaybackFailure?.(error);
        });
    } catch (error) {
      this.playPending = false;
      mobx.runInAction(() => {
        this._isPlaying = false;
        this._updateTrackStatus();
      });
      if (reportFailure) this.onPlaybackFailure?.(error);
      else throw error;
    }
  }

  private loopCheckCompletion(): void {
    clearTimeout(this._completionChecker);
    const sb = this._sourceBuffer;
    const audio = this._audio;
    const buff = sb.buffered;
    if (buff.length === 0) {
      return;
    }
    const untilDone = buff.end(buff.length - 1) - audio.currentTime;
    const delay =
      (untilDone < 0.5 ? 100 : untilDone * 1000) /
      (this._audio?.playbackRate || 1);
    this._completionChecker = setTimeout(() => {
      const updated = this.getTrackStatus();
      if (updated !== this._trackStatus) {
        this._updateTrackStatus();
      }
      if (this._trackStatus === "playing") {
        this.loopCheckCompletion();
      }
    }, delay);
  }

  pause(): void {
    ++this.playGeneration;
    this.playPending = false;
    this._audio.pause();
    this._onpause();
  }

  _onplay = (): void => {
    this.recordPlaybackEvent("play");
    // Duplicate play events must not reset an active health deadline.
    if (!this._isPlaying) this.resetHealthClock();
    if (!this.playbackWatchdog) {
      this.playbackWatchdog = setInterval(this.checkPlaybackHealth, 1000);
    }
    this._updateTrackStatus();
    this.loopCheckCompletion();
    this._isPlaying = true;
  };

  _onpause = (): void => {
    this.recordPlaybackEvent("pause");
    if (this.playbackWatchdog) clearInterval(this.playbackWatchdog);
    this.playbackWatchdog = undefined;
    this.resetHealthClock();
    this.resetStall();
    ++this.playGeneration;
    this.playPending = false;
    this._updateTrackStatus();
    clearInterval(this._completionChecker);
    this._isPlaying = false;
  };

  private _onMediaLifecycle = (event: Event): void => {
    this.recordPlaybackEvent(event.type);
    if (
      (event.type === "waiting" || event.type === "stalled") &&
      this._isPlaying &&
      !this._isPlaybackStalled
    ) {
      this._isPlaybackStalled = true;
      if (Number.isFinite(this._audio.currentTime)) {
        this.stalledAtTime = this._audio.currentTime;
        if (event.type === "waiting" && !this._audio.seeking)
          this.waitingBoundaryTime = this.stalledAtTime;
      }
    }
    if (event.type === "error" || event.type === "emptied") {
      this.resetStall();
      mobx.runInAction(() => {
        this._isPlaying = false;
        this._updateTrackStatus();
      });
    }
    if (event.type === "playing") {
      if (this._isPlaybackStalled && !this.restoreAfterStall()) return;
      this.resetStall();
      this._updateTrackStatus();
    }
    if (event.type === "error") {
      this.onPlaybackFailure?.(
        this._audio.error ?? new Error("Media element error"),
      );
    }
    if (["stalled", "error", "emptied"].includes(event.type)) {
      console.debug("Aloud audio lifecycle", {
        event: event.type,
        hidden: document.hidden,
      });
    }
  };

  _onseeked = (): void => {
    this.recordPlaybackEvent("seeked");
    this.waitingBoundaryTime = undefined;
    // Never convert a native seek into a second implicit seek. A target
    // outside retained audio must be handled by the chunk controller or
    // surfaced as a stall, not silently clamped to a different sentence.
    if (this.hasInvalidNativePosition()) {
      this.recordPlaybackEvent("seeked-outside-buffer");
    } else if (!this._audio.seeking) {
      this.blockedSince = undefined;
    }
    this._updateTrackStatus();
    this.loopCheckCompletion();
  };

  /** Seek and replay only if the sentence is still held in the native buffer. */
  retryBufferedAt(seconds: number): boolean {
    if (!Number.isFinite(seconds)) return false;
    const buffered = this._sourceBuffer.buffered;
    let available = false;
    for (let i = 0; i < buffered.length; i++) {
      if (seconds >= buffered.start(i) && seconds < buffered.end(i) - 0.01) {
        available = true;
        break;
      }
    }
    if (!available) return false;
    this.recordPlaybackEvent("retry-buffered");
    this.pause();
    this._audio.currentTime = seconds;
    this.play();
    return true;
  }

  restart(): void {
    this._audio.currentTime = 0;
    this.play();
  }

  destroy(): void {
    if (this.playbackWatchdog) clearInterval(this.playbackWatchdog);
    this.playbackWatchdog = undefined;
    ++this.playGeneration;
    this.playPending = false;
    clearTimeout(this._completionChecker);
    this._audio.removeEventListener("play", this._onplay);
    this._audio.removeEventListener("pause", this._onpause);
    this._audio.removeEventListener("seeked", this._onseeked);
    for (const event of [
      "playing",
      "waiting",
      "stalled",
      "emptied",
      "ended",
      "error",
    ]) {
      this._audio.removeEventListener(event, this._onMediaLifecycle);
    }
    document.removeEventListener("visibilitychange", this.onAppForeground);
    window.removeEventListener("pageshow", this.onAppForeground);
    window.removeEventListener("focus", this.onAppForeground);
    this._audio.pause();
    try {
      if (this._sourceBuffer.buffered.length > 0) {
        this._sourceBuffer.remove(
          0,
          this._sourceBuffer.buffered.end(
            this._sourceBuffer.buffered.length - 1,
          ),
        );
      }
    } catch (_) {
      // MediaSource can already be closing.
    }
    this._audio.removeAttribute("src");
    this._audio.load();
    if (this._objectUrl) {
      URL.revokeObjectURL(this._objectUrl);
      this._objectUrl = undefined;
    }
  }
}

function once<S extends string>(
  event: S,
  emitter: {
    addEventListener: (event: S, listener: () => void) => void;
    removeEventListener: (event: S, listener: () => void) => void;
  },
): Promise<void> {
  return new Promise<void>((resolve) => {
    const listener = () => {
      resolve();
      emitter.removeEventListener(event, listener);
    };
    emitter.addEventListener(event, listener);
  });
}

/** Bounded native wait: WebKit can lose updateend after background suspension. */
async function onceBuffUpdateEnd(sb: SourceBuffer): Promise<void> {
  if (!sb.updating) return;
  await new Promise<void>((resolve, reject) => {
    let finished = false;
    const cleanup = (): void => {
      sb.removeEventListener("updateend", onEnd);
      sb.removeEventListener("abort", onAbort);
      sb.removeEventListener("error", onError);
      clearTimeout(timer);
    };
    const finish = (error?: Error): void => {
      if (finished) return;
      finished = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const onEnd = (): void => finish();
    const onAbort = (): void =>
      finish(new Error("MediaSource buffer update aborted."));
    const onError = (): void =>
      finish(new Error("MediaSource buffer update failed."));
    sb.addEventListener("updateend", onEnd);
    sb.addEventListener("abort", onAbort);
    sb.addEventListener("error", onError);
    const timer = setTimeout(
      () => finish(new Error("MediaSource buffer update timed out.")),
      30000,
    );
    // Close the race if native state completed while listeners were installed.
    if (!sb.updating) finish();
  });
}
