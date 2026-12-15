import * as mobx from "mobx";
import { previewRetention, type RetentionPreview } from "./ArticleRetention";
import { relocatedVaultPath } from "./util/VaultPathRelocation";
import {
  type ArticleJob,
  type ArticlePlaylistTimeline,
  voiceFamily,
  sameChunkKeys,
  playlistTimeline,
  validDuration,
  codedDuration,
  validJob,
  preparationOrder,
  recordingAlignmentStatus,
  type RecordingAlignmentStatus,
} from "./ArticleManifest";

export type { ArticleJob, ArticlePlaylistTimeline } from "./ArticleManifest";
export {
  preparationOrder,
  playlistSentenceAtTime,
  playlistTimeline,
} from "./ArticleManifest";
import { zippedMP3Chunks } from "./CachedAudioZip";
import {
  articleExportName,
  exportStandaloneMp3,
  writeAudioExport,
} from "./ArticleExport";
import {
  AudioSystem,
  AudioTextOptions,
  AudioData,
  type ActiveAudioText,
  type RecordedAudioSource,
  DecodedAudioData,
  type TTSModelOptions,
  ChunkLoader,
  azureCharacters,
  azureRequestGate,
  googleChirpRequestGate,
  speechifyRequestGate,
  speechifyCharacters,
  googleChirpCharacters,
  buildTrack,
  hashAudioInputs,
  readingFingerprint,
  voiceHash,
} from "open-tts";
import {
  PersistentVaultCache,
  ensureFolder,
  readSnapshot,
  cacheFolder,
  writeSnapshot,
} from "./PersistentVaultCache";

interface PreparationStatus {
  recorded: number;
  total: number;
  state: ArticleJob["state"];
}

export interface PreparationControls extends PreparationStatus {
  id: string;
  canPause: boolean;
  canResume: boolean;
  settling: boolean;
}

export interface CacheEstimate {
  characters: number;
  /** Playable on this device, including device-local cache. */
  cached: number;
  /** Audio independently verified in the persistent vault cache. */
  persistentCached: number;
  /** Playable locally but not found in persistent vault metadata. */
  localOnlyCached: number;
  /** Persistent metadata existed but its audio could not be verified. */
  persistentUnavailable: number;
  missing: number;
  requests: number;
  additionalCharacters: number;
  approximateBytes: number;
  remaining: number;
  exceedsBudget: boolean;
  revision?: {
    compatibleCached: number;
    changedCached: number;
    changedMissing: number;
  };
}

export class ArticleCache {
  jobs: ArticleJob[] = [];
  private busy = false;
  private queueBatch?: AbortController;
  queueProgress:
    | { done: number; total: number; currentId: string }
    | undefined = undefined;
  private stopped = false;
  private verificationGeneration = 0;
  private deletingAudio = false;
  private writes: Promise<void> = Promise.resolve();
  private readonly dirtyTiming = new Map<ArticleJob, string>();
  private timingDisposer?: () => void;
  private loader: ChunkLoader;
  private requestController?: AbortController;
  private renderingJob: ArticleJob | undefined = undefined;

  stopForRenderingChange(): void {
    this.stopQueuedBatch();
    this.requestController?.abort();
  }

  stopExcludedWork(): void {
    if (this.renderingJob && this.isSourceExcluded(this.renderingJob.path)) {
      this.requestController?.abort();
    }
  }
  private automaticDisposer?: () => void;
  private automaticChecking = false;
  private automaticAttempt?: string;
  private liveIdentity?: {
    audio: ActiveAudioText["audio"];
    voice: string;
    chunkType: ArticleJob["chunkType"];
    matches: mobx.IComputedValue<Set<ArticleJob>>;
    dispose: () => void;
  };

  startAutomaticCaching(): void {
    if (this.automaticDisposer || this.stopped) return;
    const eligible = (): string | undefined => {
      const active = this.system.audioStore.activeText;
      if (
        this.system.settings.autoRenderArticle !== true ||
        !active?.isPlaying ||
        active.cacheOnly ||
        active.position < 0 ||
        !active.audio.sourcePath ||
        active.audio.sourceStart !== 0 ||
        this.isBusy ||
        this.automaticChecking ||
        this.usesTemporaryAudio()
      )
        return undefined;
      return JSON.stringify([
        active.audio.id,
        this.voice(),
        this.system.settings.chunkType,
      ]);
    };
    let disposeTime: (() => void) | undefined;
    const sync = (): void => {
      disposeTime?.();
      disposeTime = undefined;
      if (this.stopped || document.hidden) return;
      const attempt = eligible();
      if (!attempt || this.automaticAttempt === attempt) return;
      const check = (): void => {
        if (this.automaticAttempt === attempt) return;
        void this.maybeCacheActiveArticle().catch(() => {
          // Playback remains independent; manual controls can show errors.
        });
      };
      disposeTime = this.system.audioSink?.observePlaybackTime?.(check);
      check();
    };
    const dispose = mobx.reaction(eligible, sync, { fireImmediately: true });
    document.addEventListener("visibilitychange", sync);
    this.automaticDisposer = () => {
      dispose();
      disposeTime?.();
      document.removeEventListener("visibilitychange", sync);
    };
  }

  private stopAutomaticCaching(): void {
    this.automaticDisposer?.();
    this.automaticDisposer = undefined;
  }

  usesTemporaryAudio(): boolean {
    return (
      this.system.ttsModel.convertToOptions(this.system.settings)
        .audioPersistence === "temporary"
    );
  }

  /** One attempt per reading session/voice; never expand a selection into paid work. */
  async maybeCacheActiveArticle(): Promise<void> {
    if (
      this.stopped ||
      this.isBusy ||
      this.deletingAudio ||
      this.automaticChecking ||
      this.system.settings.autoRenderArticle !== true ||
      document.hidden ||
      this.usesTemporaryAudio()
    )
      return;
    const active = this.system.audioStore.activeText;
    if (
      !active?.isPlaying ||
      active.cacheOnly ||
      active.position < 0 ||
      !active.audio.sourcePath ||
      active.audio.sourceStart !== 0
    )
      return;
    const sink = this.system.audioSink;
    // Do not compete with the immediate audible chunk. Short articles can
    // already have their complete remaining timeline appended.
    const last = active.audio.chunks[active.audio.chunks.length - 1];
    const rate = Math.max(0.1, this.system.settings.playbackSpeed);
    const ahead = sink.bufferedAheadSeconds ?? 0;
    const hasTail =
      last?.timelineEndSeconds != null &&
      ahead > 0 &&
      sink.currentTime + ahead >= last.timelineEndSeconds - 0.25;
    if (sink.isPlaybackStalled || (ahead < 30 * rate && !hasTail)) return;
    const voice = this.voice();
    const chunkType = this.system.settings.chunkType;
    const attempt = JSON.stringify([active.audio.id, voice, chunkType]);
    if (this.automaticAttempt === attempt) return;
    this.automaticAttempt = attempt;
    mobx.runInAction(() => (this.automaticChecking = true));
    const path = active.audio.sourcePath;
    const current = (): boolean =>
      !this.stopped &&
      this.system.settings.autoRenderArticle === true &&
      this.system.audioStore.activeText === active &&
      active.position >= 0 &&
      active.audio.sourcePath === path &&
      this.voice() === voice &&
      this.system.settings.chunkType === chunkType;
    try {
      const text = await this.readNote(path);
      if (
        !current() ||
        this.busy ||
        active.audio.sourceEnd !== text.length ||
        active.audio.sourceFingerprint !== readingFingerprint(text)
      )
        return;
      const job = await this.prepare({
        filename: path,
        sourcePath: path,
        text,
        start: 0,
        end: text.length,
      });
      if (
        !current() ||
        this.busy ||
        job.state === "complete" ||
        job.state === "cancelled" ||
        !!job.queue ||
        !!this.revisionBaseline(job)
      )
        return;
      await this.start(job, false, current);
    } finally {
      mobx.runInAction(() => (this.automaticChecking = false));
    }
  }
  get isBusy(): boolean {
    return this.busy || !!this.queueProgress;
  }

  private matchesReading(job: ArticleJob, active: ActiveAudioText): boolean {
    if (active.audio.recording) return active.audio.recording.id === job.id;
    return (
      active.audio.sourcePath === job.path &&
      active.audio.sourceStart === job.start &&
      active.audio.sourceEnd === job.end &&
      active.audio.sourceFingerprint === job.fingerprint &&
      active.audio.chunks.length === job.chunks.length &&
      this.system.settings.chunkType === job.chunkType &&
      this.matchingLiveJobs(active.audio).has(job)
    );
  }

  private liveJobPosition(job: ArticleJob): number {
    const active = this.system.audioStore.activeText;
    return active && this.matchesReading(job, active) ? active.position : -1;
  }

  // Local verification is deliberately separate from synced job state.
  private readonly offlineJobs = mobx.observable.set<ArticleJob>();
  private readonly activeTimelines = new WeakMap<
    ActiveAudioText,
    mobx.IComputedValue<ArticlePlaylistTimeline | undefined>
  >();

  activePlaylist(active: ActiveAudioText): ArticlePlaylistTimeline | undefined {
    let timeline = this.activeTimelines.get(active);
    if (!timeline) {
      timeline = mobx.computed(
        () => {
          const job = this.jobs.find((candidate) =>
            this.matchesReading(candidate, active),
          );
          if (!job) return undefined;
          return playlistTimeline(job.chunks, this.offlineJobs.has(job));
        },
        { keepAlive: false },
      );
      this.activeTimelines.set(active, timeline);
    }
    return timeline.get();
  }

  recordVerifiedAppend(
    active: ActiveAudioText,
    index: number,
    key: string,
    duration: number,
  ): void {
    if (this.stopped || this.deletingAudio || !validDuration(duration)) return;
    const job = this.jobs.find((candidate) =>
      this.matchesReading(candidate, active),
    );
    const chunk = job?.chunks[index];
    if (
      !job ||
      !chunk ||
      chunk.key !== key ||
      this.system.audioStore.activeText !== active
    )
      return;
    if (
      chunk.state === "cached" &&
      chunk.duration !== undefined &&
      Math.abs(chunk.duration - duration) < 0.001
    )
      return;
    mobx.runInAction(() => {
      chunk.state = "cached";
      chunk.size =
        active.audio.chunks[index].audio?.data.byteLength ?? chunk.size;
      if (!active.audio.recording) {
        chunk.start = active.audio.chunks[index].start;
        chunk.end = active.audio.chunks[index].end;
      }
      chunk.duration = duration;
    });
    this.dirtyTiming.set(job, this.vault.folder);
  }

  private matchingLiveJobs(audio: ActiveAudioText["audio"]): Set<ArticleJob> {
    const voice = this.voice();
    const chunkType = this.system.settings.chunkType;
    const previous = this.liveIdentity;
    if (
      previous?.audio === audio &&
      previous.voice === voice &&
      previous.chunkType === chunkType
    )
      return previous.matches.get();

    previous?.dispose();
    const options = this.system.ttsModel.convertToOptions(this.system.settings);
    const matches = mobx.computed(() => {
      const keys = audio.chunks.map((chunk) =>
        hashAudioInputs(chunk.text, options, "mp3"),
      );
      return new Set(
        this.jobs.filter(
          (job) =>
            job.path === audio.sourcePath &&
            job.start === audio.sourceStart &&
            job.end === audio.sourceEnd &&
            job.fingerprint === audio.sourceFingerprint &&
            job.chunkType === chunkType &&
            voiceFamily(job.voice) === voiceFamily(voice) &&
            sameChunkKeys(job, keys),
        ),
      );
    });
    // Retain one observed identity computation even outside UI rendering.
    // MobX invalidates it on actual text/key edits, not on audio progress.
    const dispose = mobx.reaction(
      () => matches.get(),
      () => undefined,
    );
    this.liveIdentity = { audio, voice, chunkType, matches, dispose };
    return matches.get();
  }

  completedJobForActiveReading(): ArticleJob | undefined {
    return this.jobs.find(
      (job) => job.state === "complete" && this.liveJobPosition(job) >= 0,
    );
  }

  completedJobForReading(opts: AudioTextOptions): ArticleJob | undefined {
    if (!opts.sourcePath) return undefined;
    const fingerprint = readingFingerprint(opts.text);
    const voice = this.voice();
    const chunkType = this.system.settings.chunkType;
    const options = this.system.ttsModel.convertToOptions(this.system.settings);
    const candidates = this.jobs.filter(
      (item) =>
        item.state === "complete" &&
        item.path === opts.sourcePath &&
        item.start === opts.start &&
        item.end === opts.end &&
        item.fingerprint === fingerprint &&
        voiceFamily(item.voice) === voiceFamily(voice) &&
        item.chunkType === chunkType,
    );
    if (!candidates.length) return undefined;
    const keys = buildTrack(opts, chunkType).chunks.map((chunk) =>
      hashAudioInputs(chunk.text, options, "mp3"),
    );
    return candidates.find((job) => sameChunkKeys(job, keys));
  }

  hasHistoricalRecording(opts: AudioTextOptions): boolean {
    return this.jobs.some(
      (prior) =>
        prior.path === opts.sourcePath &&
        prior.start === opts.start &&
        (opts.start === 0 || prior.end === opts.end) &&
        prior.chunks.some((chunk) => chunk.state === "cached"),
    );
  }

  /** A previous recording is evidence of a revision, not of available bytes. */
  revisionBaseline(job: ArticleJob): ArticleJob | undefined {
    const keys = job.chunks.map((chunk) => chunk.key);
    const candidates = [...this.jobs].reverse();
    return candidates.find(
      (prior) =>
        prior.id !== job.id &&
        prior.path === job.path &&
        prior.start === job.start &&
        (job.start === 0 || prior.end === job.end) &&
        prior.chunks.some((chunk) => chunk.state === "cached") &&
        !sameChunkKeys(prior, keys),
    );
  }

  /** Explicitly prepare the current whole note, not an obsolete range. */
  async prepareCurrentRevision(job: ArticleJob): Promise<ArticleJob> {
    if (this.isSourceExcluded(job.path))
      throw new Error("This note is excluded from Aloud.");
    const path = job.path;
    const folder = this.vault.folder;
    const text = await this.readNote(path);
    if (path !== job.path || folder !== this.vault.folder)
      throw new Error("Article context changed. Try again.");
    return this.prepare({
      filename: path,
      sourcePath: path,
      text,
      start: 0,
      end: text.length,
    });
  }

  // Share the derived count across the player and library while observed.
  // No persisted counter or manual synchronization with chunk state.
  private readonly recordedCounts = new WeakMap<
    ArticleJob,
    mobx.IComputedValue<number>
  >();

  recordedCount(job: ArticleJob): number {
    let count = this.recordedCounts.get(job);
    if (!count) {
      count = mobx.computed(() => {
        let recorded = 0;
        for (const chunk of job.chunks)
          if (chunk.state === "cached") recorded++;
        return recorded;
      });
      this.recordedCounts.set(job, count);
    }
    return count.get();
  }

  /** Recorded job state, not a fresh iCloud verification or native buffer. */
  activePreparationStatus(): PreparationStatus | undefined {
    const job = this.jobs.find((item) => this.liveJobPosition(item) >= 0);
    if (!job) return undefined;
    return {
      recorded: this.recordedCount(job),
      total: job.chunks.length,
      state: job.state,
    };
  }
  activePreparationControls(): PreparationControls | undefined {
    const active = this.system.audioStore.activeText;
    const job = this.jobs.find((item) => this.liveJobPosition(item) >= 0);
    if (!active || !job) return undefined;
    const ownsRender = this.renderingJob === job;
    const running = job.state === "running" || job.state === "waiting";
    return {
      recorded: this.recordedCount(job),
      total: job.chunks.length,
      state: job.state,
      id: job.id,
      canPause: ownsRender && running,
      canResume:
        !this.isBusy &&
        !this.automaticChecking &&
        !this.deletingAudio &&
        !this.stopped &&
        !active.audio.recording &&
        !this.isSourceExcluded(job.path) &&
        !job.queue &&
        (job.state === "paused" || job.state === "cancelled") &&
        !this.revisionBaseline(job),
      settling: ownsRender && !running,
    };
  }

  async controlActivePreparation(
    id: string,
    action: "pause" | "resume",
  ): Promise<void> {
    const controls = this.activePreparationControls();
    const job = this.jobs.find((item) => item.id === id);
    const active = this.system.audioStore.activeText;
    if (!controls || controls.id !== id || !job || !active)
      throw new Error("Reading changed. Open the render controls again.");
    if (action === "pause" ? !controls.canPause : !controls.canResume)
      throw new Error("Render state changed. Check its current status.");
    // A manual pause must not be undone by the next playback event.
    this.automaticAttempt = JSON.stringify([
      active.audio.id,
      this.voice(),
      this.system.settings.chunkType,
    ]);
    if (action === "pause") await this.pause(job);
    else await this.start(job);
  }

  constructor(
    readonly system: AudioSystem,
    readonly vault: PersistentVaultCache,
    private readNote: (path: string) => Promise<string>,
    private isSourceExcluded: (path: string) => boolean = () => false,
    private lastActivity: (job: ArticleJob) => number | undefined = () =>
      undefined,
    private sourceRevision?: (path: string) => string | undefined,
  ) {
    this.loader = new ChunkLoader({ system });
    mobx.makeObservable<this, "busy" | "renderingJob" | "automaticChecking">(
      this,
      {
        jobs: mobx.observable,
        busy: mobx.observable,
        renderingJob: mobx.observable.ref,
        automaticChecking: mobx.observable,
        queueProgress: mobx.observable.ref,
        isBusy: mobx.computed,
      },
    );
  }

  async load(): Promise<void> {
    if (this.isBusy || this.deletingAudio)
      throw new Error("Wait for the current chunk to finish.");
    this.flushTiming();
    await this.writes;
    this.stopped = false;
    mobx.runInAction(() => {
      this.jobs = [];
      this.offlineJobs.clear();
    });
    if (!(await this.vault.adapter.exists(this.vault.folder))) return;
    const files = (await this.vault.adapter.list(this.vault.folder)).files;
    const bases = new Set(
      files
        .filter((file) => /\/article-[a-f0-9]+\.[ab]\.json$/.test(file))
        .map((file) => file.replace(/\.[ab]\.json$/, "")),
    );
    for (const base of bases) {
      const saved = await readSnapshot(this.vault.adapter, base, validJob);
      if (saved)
        mobx.runInAction(() =>
          this.jobs.push({
            ...saved.value,
            state: saved.value.state === "complete" ? "complete" : "paused",
            message: "Verify downloaded files before resuming.",
          }),
        );
    }
  }

  private async options(
    job: ArticleJob,
    expectedVoice?: string,
  ): Promise<AudioTextOptions> {
    const text = (await this.readNote(job.path)).slice(job.start, job.end);
    if (readingFingerprint(text) !== job.fingerprint)
      throw new Error(
        "Article changed. Create a new estimate; this job was not regenerated.",
      );
    const voice = this.voice();
    if (
      voiceFamily(voice) !== voiceFamily(job.voice) ||
      this.system.settings.chunkType !== job.chunkType ||
      (expectedVoice !== undefined && voice !== expectedVoice)
    )
      throw new Error(
        "Voice or chunk settings changed. Restore the original settings or create a new estimate.",
      );
    const opts = {
      filename: job.path,
      sourcePath: job.path,
      start: job.start,
      end: job.end,
      text,
    };
    // A running render has already checked every key against its captured
    // configuration. Subsequent iterations check that configuration instead
    // of re-hashing the entire article for each sentence.
    if (expectedVoice === undefined) {
      const options = this.system.ttsModel.convertToOptions(
        this.system.settings,
      );
      const keys = buildTrack(opts, job.chunkType).chunks.map((chunk) =>
        hashAudioInputs(chunk.text, options, "mp3"),
      );
      if (!sameChunkKeys(job, keys))
        throw new Error(
          "Article audio or pronunciation changed. Create a new estimate; existing audio was retained.",
        );
    }
    return opts;
  }

  /** Validate the exact note and voice before starting playback or export. */
  playbackOptions(job: ArticleJob): Promise<AudioTextOptions> {
    return this.options(job);
  }

  /** Historical recordings use their ordered keys, never current synthesis. */
  private recordedInput(job: ArticleJob, playback = false) {
    if (!this.jobs.includes(job) || !job.chunks.length) {
      throw new Error("Select an existing recording.");
    }
    const folder = this.vault.folder;
    const generation = this.verificationGeneration;
    const keys = job.chunks.map((chunk) => chunk.key);
    const verify = async (index?: number): Promise<void> => {
      if (
        this.stopped ||
        this.deletingAudio ||
        !this.jobs.includes(job) ||
        this.vault.folder !== folder ||
        this.verificationGeneration !== generation ||
        (playback && index !== undefined
          ? job.chunks.length !== keys.length ||
            job.chunks[index]?.key !== keys[index]
          : !sameChunkKeys(job, keys))
      ) {
        throw new Error("Recorded audio context changed. Try again.");
      }
    };
    return {
      count: keys.length,
      read: async (index: number) => {
        // Playback consumes the captured ordered keys. Check the requested
        // identity on either side of I/O, not the whole article per chunk.
        // Explicit verification/export retains full-manifest validation.
        await verify(index);
        const audio = playback
          ? await this.vault.getAudioByKey(keys[index], false)
          : await this.vault.getAudioByKey(keys[index]);
        await verify(index);
        return audio;
      },
      decode: (data: ArrayBuffer) =>
        this.system.audioSink.decodeAudioData(data),
      verify,
    };
  }

  recordedSource(job: ArticleJob): RecordedAudioSource {
    if (this.isSourceExcluded(job.path))
      throw new Error("This note is excluded from Aloud.");
    const input = this.recordedInput(job, true);
    const path = job.path;
    return {
      id: job.id,
      path,
      count: input.count,
      alignment: {
        start: job.start,
        end: job.end,
        fingerprint: job.fingerprint,
        chunks: job.chunks.map(({ start, end }) => ({ start, end })),
      },
      read: async (index) => {
        if (
          job.path !== path ||
          this.isSourceExcluded(job.path) ||
          !Number.isInteger(index) ||
          index < 0 ||
          index >= input.count
        )
          throw new Error("Recording context changed. No synthesis requested.");
        const audio = await input.read(index);
        if (job.path !== path || this.isSourceExcluded(job.path))
          throw new Error("Recording context changed. No synthesis requested.");
        return audio;
      },
    };
  }

  async verifyRecording(
    job: ArticleJob,
    progress: (done: number, total: number) => void = () => undefined,
    signal?: AbortSignal,
  ): Promise<{
    available: number;
    total: number;
    alignment: RecordingAlignmentStatus;
  }> {
    const input = this.recordedInput(job);
    const path = job.path;
    const fingerprint = job.fingerprint;
    const start = job.start;
    const end = job.end;
    const chunkType = job.chunkType;
    const durations = new Map<number, number>();
    let available = 0;
    for (let index = 0; index < input.count; index++) {
      signal?.throwIfAborted();
      try {
        const audio = await input.read(index);
        if (audio) {
          available++;
          if (!validDuration(job.chunks[index].duration)) {
            const duration = codedDuration(audio);
            if (validDuration(duration)) durations.set(index, duration);
          }
        }
      } catch {
        // An unreadable chunk is not verified. Context failures remain fatal.
        await input.verify();
      }
      progress(index + 1, input.count);
    }
    signal?.throwIfAborted();

    // Recover missing offsets only if the current source reproduces every
    // original ordered audio key. A matching chunk count alone is not proof.
    let spans: ReturnType<typeof buildTrack>["chunks"] | undefined;
    let source: string | undefined;
    let identityMismatch = false;
    if (!this.isSourceExcluded(path)) {
      try {
        source = await this.readNote(path);
        const text = source.slice(start, end);
        if (
          recordingAlignmentStatus(
            source,
            { start, end, fingerprint, chunks: job.chunks },
            input.count,
          ) === "missing-offsets"
        ) {
          const chunks = buildTrack(
            { filename: path, sourcePath: path, text, start, end },
            chunkType,
          ).chunks;
          const options = this.system.ttsModel.convertToOptions(
            this.system.settings,
          );
          const keys = chunks.map((chunk) =>
            hashAudioInputs(chunk.text, options, "mp3"),
          );
          if (sameChunkKeys(job, keys)) spans = chunks;
          else identityMismatch = true;
        }
      } catch {
        // Missing or edited text must not prevent historical audio verification.
      }
    }

    await input.verify();
    signal?.throwIfAborted();
    if (
      job.path !== path ||
      job.fingerprint !== fingerprint ||
      job.start !== start ||
      job.end !== end ||
      job.chunkType !== chunkType
    )
      throw new Error("Recorded audio context changed. Try again.");

    let changed = false;
    mobx.runInAction(() => {
      for (const [index, duration] of durations) {
        const chunk = job.chunks[index];
        if (chunk.state === "cached" && !validDuration(chunk.duration)) {
          chunk.duration = duration;
          changed = true;
        }
      }
      if (
        spans &&
        !this.isSourceExcluded(path) &&
        spans.every(
          (span, index) =>
            (job.chunks[index].start === undefined ||
              job.chunks[index].start === span.start) &&
            (job.chunks[index].end === undefined ||
              job.chunks[index].end === span.end),
        )
      ) {
        for (const [index, span] of spans.entries()) {
          const chunk = job.chunks[index];
          if (chunk.start === undefined || chunk.end === undefined) {
            chunk.start = span.start;
            chunk.end = span.end;
            changed = true;
          }
        }
      }
    });
    if (changed) await this.save(job);
    const alignment =
      source === undefined || this.isSourceExcluded(path)
        ? "source-unavailable"
        : recordingAlignmentStatus(
            source,
            { start, end, fingerprint, chunks: job.chunks },
            input.count,
          );
    return {
      available,
      total: input.count,
      alignment:
        alignment === "missing-offsets" && identityMismatch
          ? "identity-mismatch"
          : alignment,
    };
  }

  /** Export verified persistent audio without changing the active player. */
  async exportStandaloneMp3(
    job: ArticleJob,
    directory: string,
    reencode: boolean,
    progress: (done: number, total: number) => void,
    signal?: AbortSignal,
    download?: (bytes: ArrayBuffer, filename: string) => void,
  ): Promise<string> {
    return exportStandaloneMp3(
      this.vault.adapter,
      job.path,
      this.recordedInput(job),
      directory,
      reencode,
      progress,
      signal,
      download,
    );
  }

  private async verifiedInput(job: ArticleJob): Promise<{
    voiceOptions: TTSModelOptions;
    chunks: ReturnType<typeof buildTrack>["chunks"];
    count: number;
    read: (index: number) => Promise<AudioData | null>;
    decode: (data: ArrayBuffer) => Promise<DecodedAudioData>;
    verify: () => Promise<void>;
  }> {
    const generation = this.verificationGeneration;
    const renderVoice = this.voice();
    const opts = await this.options(job, renderVoice);
    const chunks = buildTrack(opts, job.chunkType).chunks;
    const voiceOptions = this.system.ttsModel.convertToOptions(
      this.system.settings,
    );
    const keys = chunks.map((chunk) =>
      hashAudioInputs(chunk.text, voiceOptions, "mp3"),
    );
    const folder = this.vault.folder;
    const provider = this.system.settings.modelProvider;
    const valid = (): boolean =>
      this.verificationGeneration === generation &&
      !this.deletingAudio &&
      !this.stopped &&
      this.system.settings.modelProvider === provider &&
      this.system.settings.chunkType === job.chunkType &&
      this.vault.folder === folder &&
      mobx.comparer.structural(
        this.system.ttsModel.convertToOptions(this.system.settings),
        voiceOptions,
      );
    const sameVoice = this.voice() === renderVoice;
    if (!valid() || !sameVoice || !sameChunkKeys(job, keys))
      throw new Error(
        "Article audio or pronunciation changed. Create a new estimate; existing audio was retained.",
      );
    return {
      voiceOptions,
      chunks,
      count: chunks.length,
      read: (index) => {
        if (!valid()) throw new Error("Article cache identity changed.");
        const chunk = chunks[index];
        return this.vault.getAudio(chunk.text, voiceOptions, "mp3", false);
      },
      decode: (data) => this.system.audioSink.decodeAudioData(data),
      verify: async () => {
        const current = await this.options(job, renderVoice);
        const sameText = current.text === opts.text;
        if (!valid() || !sameText || !sameChunkKeys(job, keys))
          throw new Error("Article cache identity changed.");
      },
    };
  }

  async exportNativeAudio(job: ArticleJob, directory: string): Promise<string> {
    const input = this.recordedInput(job);
    const parts: ArrayBuffer[] = [];
    for (let index = 0; index < input.count; index++) {
      const cached = await input.read(index);
      if (!cached)
        throw new Error(
          "One or more chunks are not fully available offline. No export written.",
        );
      parts.push(cached.data);
    }
    // Preserve independently encoded MP3 files; do not concatenate MP3 bitstreams.
    const zipped = zippedMP3Chunks(parts);
    await input.verify();
    const folder = cacheFolder(directory);
    const name = articleExportName(job.path);
    const target = `${folder}/${name}-${job.id}-cached-audio.zip`;
    return writeAudioExport(this.vault.adapter, target, zipped);
  }

  private voice(): string {
    const options = this.system.ttsModel.convertToOptions(this.system.settings);
    const base = `${this.system.settings.modelProvider}:${voiceHash(options)}`;
    // Jobs are immutable snapshots of the synthesis configuration. Chunk keys
    // still depend only on their effective spoken text, so unaffected chunks
    // are reusable in a new estimate.
    const rules = options.speechifyPronunciations;
    return rules
      ? `${base}:pronunciation:${hashAudioInputs(rules, { model: "pronunciation-v1" }, "mp3")}`
      : base;
  }

  /**
   * Article job IDs are historical metadata filenames and must stay stable.
   * Move only the source path. In-progress rendering is paused rather than
   * generating additional audio against an article mid-rename.
   */
  async relocatePaths(oldPath: string, newPath: string): Promise<void> {
    if (!oldPath || !newPath || oldPath === newPath) return;
    const affected = this.jobs.filter(
      (job) => relocatedVaultPath(job.path, oldPath, newPath) !== job.path,
    );
    if (!affected.length) return;
    if (this.busy) this.requestController?.abort();
    mobx.runInAction(() => {
      for (const job of affected) {
        job.path = relocatedVaultPath(job.path, oldPath, newPath);
        if (job.state === "running" || job.state === "waiting") {
          job.state = "paused";
          job.message =
            "Article moved during rendering. Verify before resuming.";
        }
      }
    });
    for (const job of affected) await this.save(job);
  }

  async prepare(opts: AudioTextOptions): Promise<ArticleJob> {
    if (this.deletingAudio)
      throw new Error("Wait for audio deletion to finish.");
    if (!opts.sourcePath)
      throw new Error("Save the note before pre-caching it.");
    if (this.isSourceExcluded(opts.sourcePath))
      throw new Error("This note is excluded from Aloud.");
    if (!opts.text.trim()) throw new Error("This note has no readable text.");
    const fingerprint = readingFingerprint(opts.text);
    const voice = this.voice();
    const options = this.system.ttsModel.convertToOptions(this.system.settings);
    const chunks = buildTrack(opts, this.system.settings.chunkType).chunks.map(
      (chunk) => ({
        key: hashAudioInputs(chunk.text, options, "mp3"),
        size: 0,
        start: chunk.start,
        end: chunk.end,
        state: "missing" as const,
      }),
    );
    if (!chunks.length) throw new Error("This note has no readable text.");
    const keys = chunks.map((chunk) => chunk.key);
    const equivalent = this.jobs.filter(
      (job) =>
        job.path === opts.sourcePath &&
        job.start === opts.start &&
        job.end === opts.end &&
        job.fingerprint === fingerprint &&
        voiceFamily(job.voice) === voiceFamily(voice) &&
        job.chunkType === this.system.settings.chunkType &&
        sameChunkKeys(job, keys),
    );
    const existing =
      equivalent.find((job) => job.state === "complete") ?? equivalent[0];
    if (existing) return existing;
    let id = hashAudioInputs(
      JSON.stringify([
        opts.sourcePath,
        opts.start,
        opts.end,
        fingerprint,
        voice,
        this.system.settings.chunkType,
      ]),
      { model: "article-job-v1" },
      "mp3",
    );
    // A renamed job keeps its old ID, even if a new note later appears at
    // its original path. Never reuse an unrelated record or overwrite it.
    if (this.jobs.some((job) => job.id === id)) {
      id = hashAudioInputs(
        JSON.stringify([id, keys, opts.sourcePath, this.jobs.length]),
        { model: "article-job-v2" },
        "mp3",
      );
      if (this.jobs.some((job) => job.id === id))
        throw new Error("Article cache identity collision.");
    }
    const job: ArticleJob = {
      id,
      path: opts.sourcePath,
      start: opts.start,
      end: opts.end,
      fingerprint,
      voice,
      chunkType: this.system.settings.chunkType,
      chunks,
      state: "paused",
      message: "Estimate only; no synthesis requested.",
      generation: 0,
    };
    mobx.runInAction(() => this.jobs.push(job));
    const stored = this.jobs[this.jobs.length - 1];
    await this.save(stored);
    return stored;
  }

  async estimate(
    job: ArticleJob,
    verifiedForRender?: Set<number>,
  ): Promise<CacheEstimate> {
    const input = await this.verifiedInput(job);
    const verified = verifiedForRender ? new Set<number>() : undefined;
    const chunks = input.chunks;
    const options = input.voiceOptions;
    let indexChanged = false;
    const indexed = new Map<number, ArticleJob["chunks"][number]>();
    let cached = 0,
      persistentCached = 0,
      persistentUnavailable = 0,
      characters = 0,
      additionalCharacters = 0,
      bytes = 0;
    const missingKeys = new Set<string>();
    const baseline = this.revisionBaseline(job);
    const priorKeys = new Set(baseline?.chunks.map((chunk) => chunk.key));
    const revision = baseline
      ? { compatibleCached: 0, changedCached: 0, changedMissing: 0 }
      : undefined;
    for (const [index, chunk] of chunks.entries()) {
      const count =
        this.system.settings.modelProvider === "google_chirp"
          ? googleChirpCharacters(chunk.text)
          : this.system.settings.modelProvider === "speechify"
            ? speechifyCharacters(chunk.text, options)
            : azureCharacters(chunk.text);
      characters += count;
      const audio = await this.system.storage.getAudio(
        chunk.text,
        options,
        "mp3",
      );
      if (revision) {
        const compatible = priorKeys.has(job.chunks[index].key);
        if (audio) {
          if (compatible) revision.compatibleCached++;
          else revision.changedCached++;
        } else if (!compatible) revision.changedMissing++;
      }
      if (audio) {
        cached++;
        bytes += audio.data.byteLength;
        // The normal playback lookup can hit IndexedDB or legacy .tts.
        // Verify persistent iCloud-capable storage separately, without TTS.
        try {
          const persistent =
            audio.verifiedCacheKey === job.chunks[index].key
              ? audio
              : await this.vault.getAudio(chunk.text, options, "mp3", false);
          if (persistent) {
            persistentCached++;
            verified?.add(index);
            const current = job.chunks[index];
            if (
              current.state !== "cached" ||
              !current.duration ||
              current.start === undefined
            ) {
              indexed.set(index, {
                ...current,
                state: "cached",
                size: persistent.data.byteLength,
                start: chunk.start,
                end: chunk.end,
                duration: current.duration ?? codedDuration(persistent),
              });
            }
          }
        } catch {
          // Preserve a useful, non-destructive count when the audio exists
          // locally but persistent metadata awaits an iCloud download.
          persistentUnavailable++;
        }
      } else if (!missingKeys.has(job.chunks[index].key)) {
        additionalCharacters += count;
        missingKeys.add(job.chunks[index].key);
      }
    }
    await input.verify();
    for (const index of verified ?? []) verifiedForRender?.add(index);
    mobx.runInAction(() => {
      if (persistentCached === chunks.length) {
        this.offlineJobs.add(job);
        if (!this.busy && job.state === "paused") {
          job.state = "complete";
          delete job.queue;
          job.message = "All original chunks verified on this device.";
          indexChanged = true;
        }
      } else this.offlineJobs.delete(job);
      for (const [index, next] of indexed) {
        const current = job.chunks[index];
        const duration = current.duration ?? next.duration;
        if (
          current.key === next.key &&
          (current.state !== next.state ||
            duration !== current.duration ||
            current.start !== next.start)
        ) {
          Object.assign(current, next, { duration });
          indexChanged = true;
        }
      }
    });
    if (indexChanged) await this.save(job);
    const google = this.system.settings.modelProvider === "google_chirp";
    const azure = this.system.settings.modelProvider === "azure";
    const speechify = this.system.settings.modelProvider === "speechify";
    const gate = speechify
      ? speechifyRequestGate
      : google
        ? googleChirpRequestGate
        : azureRequestGate;
    const budget = speechify
      ? this.system.settings.speechifyMonthlyBudget
      : google
        ? this.system.settings.googleChirpMonthlyBudget
        : this.system.settings.azureMonthlyBudget;
    const remaining = Math.max(0, budget - gate.used);
    return {
      characters,
      cached,
      persistentCached,
      localOnlyCached: cached - persistentCached - persistentUnavailable,
      persistentUnavailable,
      missing: chunks.length - cached,
      requests: missingKeys.size,
      additionalCharacters,
      approximateBytes:
        bytes +
        Math.round(additionalCharacters * (speechify ? 800 * (64 / 96) : 800)),
      remaining,
      exceedsBudget:
        (azure || google || speechify) && additionalCharacters > remaining,
      ...(revision ? { revision } : {}),
    };
  }

  get queuedJobs(): ArticleJob[] {
    return this.jobs
      .filter((job) => !!job.queue && job.state !== "complete")
      .sort((a, b) => a.queue!.at - b.queue!.at);
  }

  /** Queue exact job identity and a bounded estimate; never start on load. */
  async queueForLater(job: ArticleJob, approval: CacheEstimate): Promise<void> {
    if (this.isBusy || this.deletingAudio || !this.jobs.includes(job))
      throw new Error("Finish current work before queueing this article.");
    if (this.isSourceExcluded(job.path))
      throw new Error("This note is excluded from Aloud.");
    const folder = this.vault.folder;
    const current = await this.estimate(job);
    if (
      this.isBusy ||
      this.deletingAudio ||
      this.vault.folder !== folder ||
      !this.jobs.includes(job) ||
      this.isSourceExcluded(job.path)
    )
      throw new Error("Article context changed. Verify again.");
    if (
      current.requests > approval.requests ||
      current.additionalCharacters > approval.additionalCharacters
    )
      throw new Error("Audio availability changed. Verify again.");
    if (current.persistentCached === job.chunks.length) return;
    mobx.runInAction(() => {
      if (job.state === "complete") job.state = "paused";
      job.queue = {
        at: job.queue?.at ?? Date.now(),
        requests: current.requests,
        additionalCharacters: current.additionalCharacters,
      };
    });
    await this.save(job);
  }

  async removeFromQueue(job: ArticleJob): Promise<void> {
    if (this.isBusy || this.deletingAudio || !this.jobs.includes(job))
      throw new Error("Finish current work before changing the queue.");
    mobx.runInAction(() => delete job.queue);
    await this.save(job);
  }

  async runNextQueued(expectedId?: string): Promise<void> {
    if (this.isBusy) throw new Error("A render is already running.");
    const job = this.queuedJobs[0];
    if (expectedId !== undefined && job?.id !== expectedId) {
      throw new Error("Queue changed. Select Run Next again.");
    }
    if (!job?.queue) return;
    // No persisted budget override or retry consent. Revalidate the saved
    // note, current rendering settings, cache availability and live budget.
    await this.start(job, false, undefined, false, { ...job.queue });
  }

  /** One explicit batch, with a fixed snapshot of approved queue entries. */
  async runQueuedBatch(expectedIds: readonly string[]): Promise<void> {
    if (this.isBusy || this.stopped || this.deletingAudio)
      throw new Error("A render is already running or unavailable.");
    const jobs = this.queuedJobs;
    if (
      jobs.length !== expectedIds.length ||
      jobs.some((job, index) => job.id !== expectedIds[index])
    )
      throw new Error("Queue changed. Review it before starting.");
    if (!jobs.length) return;
    const plan = jobs.map((job) => ({ job, approval: { ...job.queue! } }));
    const controller = new AbortController();
    this.queueBatch = controller;
    try {
      for (const [index, entry] of plan.entries()) {
        if (controller.signal.aborted || this.stopped) break;
        const { job, approval } = entry;
        mobx.runInAction(() => {
          this.queueProgress = {
            done: index,
            total: plan.length,
            currentId: job.id,
          };
        });
        if (job.state === "complete" && !job.queue) continue;
        if (
          !this.jobs.includes(job) ||
          !job.queue ||
          job.queue.at !== approval.at ||
          job.queue.requests !== approval.requests ||
          job.queue.additionalCharacters !== approval.additionalCharacters
        )
          throw new Error("Queue approval changed. Review before continuing.");
        await this.start(job, false, undefined, false, approval, controller);
        if (controller.signal.aborted || this.stopped) break;
        if (job.state !== "complete")
          throw new Error("Queue stopped: " + job.message);
      }
    } finally {
      this.queueBatch = undefined;
      mobx.runInAction(() => (this.queueProgress = undefined));
    }
  }

  stopQueuedBatch(): void {
    if (!this.queueBatch) return;
    this.queueBatch.abort();
    this.requestController?.abort();
  }

  async start(
    job: ArticleJob,
    consent = false,
    automatic?: () => boolean,
    retryInterruptedSpeechify = false,
    approved?: Pick<CacheEstimate, "requests" | "additionalCharacters">,
    batch?: AbortController,
  ): Promise<void> {
    if (this.stopped || !this.jobs.includes(job)) {
      throw new Error("Select a current article job.");
    }
    if (automatic && this.usesTemporaryAudio()) return;
    if (this.isSourceExcluded(job.path))
      throw new Error("This note is excluded from Aloud.");
    if (retryInterruptedSpeechify) {
      const gate = speechifyRequestGate.getDiagnostics();
      if (
        automatic ||
        this.system.settings.modelProvider !== "speechify" ||
        this.system.audioStore.activeText?.isPlaying ||
        gate.active ||
        gate.queued
      ) {
        throw new Error(
          "Pause playback and finish all Speechify requests before approving an interrupted render retry.",
        );
      }
    }
    if (
      this.busy ||
      this.deletingAudio ||
      (this.queueBatch && this.queueBatch !== batch)
    )
      throw new Error("Pause the running article job before starting another.");
    const controller = new AbortController();
    this.requestController = controller;
    mobx.runInAction(() => {
      this.busy = true;
      this.renderingJob = job;
    });
    let disposeAutomatic: (() => void) | undefined;
    try {
      if (automatic) {
        disposeAutomatic = mobx.reaction(automatic, (keepGoing) => {
          if (!keepGoing) controller.abort();
        });
      }
      // Automatic work uses only the live provider limits, never a budget override.
      // Avoid a second whole-article cache scan competing with live playback.
      const verifiedForRender = new Set<number>();
      const estimateFolder = this.vault.folder;
      const estimate = automatic
        ? undefined
        : await this.estimate(job, verifiedForRender);
      if (controller.signal.aborted || (automatic && !automatic())) return;
      if (
        approved &&
        estimate &&
        (estimate.requests > approved.requests ||
          estimate.additionalCharacters > approved.additionalCharacters)
      )
        throw new Error(
          "Audio availability changed. Verify again before approving more synthesis.",
        );
      if (estimate?.exceedsBudget && !consent)
        throw new Error(
          "This job exceeds the local monthly budget. Explicit approval is required.",
        );
      const renderVoice = this.voice();
      const renderFolder = this.vault.folder;
      if (renderFolder !== estimateFolder) verifiedForRender.clear();
      const options = this.system.ttsModel.convertToOptions(
        this.system.settings,
      );
      let revision = this.sourceRevision?.(job.path);
      const chunks = buildTrack(await this.options(job), job.chunkType).chunks;
      if (this.voice() !== renderVoice)
        throw new Error("Pronunciation or voice changed before rendering.");
      const google = this.system.settings.modelProvider === "google_chirp";
      const speechify = this.system.settings.modelProvider === "speechify";
      const gate = speechify
        ? speechifyRequestGate
        : google
          ? googleChirpRequestGate
          : azureRequestGate;
      const budget = speechify
        ? this.system.settings.speechifyMonthlyBudget
        : google
          ? this.system.settings.googleChirpMonthlyBudget
          : this.system.settings.azureMonthlyBudget;
      const limit =
        consent && estimate
          ? Math.max(budget, gate.used + estimate.additionalCharacters)
          : budget;
      const metered =
        google || speechify || this.system.settings.modelProvider === "azure";
      if (controller.signal.aborted || (automatic && !automatic())) return;
      const stillRunning = (): boolean =>
        !this.stopped &&
        !controller.signal.aborted &&
        !this.isSourceExcluded(job.path) &&
        ["running", "waiting"].includes(job.state) &&
        (!automatic || automatic());
      mobx.runInAction(() => {
        job.state = "running";
        job.message = automatic
          ? "Automatically caching the full article within the configured budget."
          : "Generating missing chunks.";
      });
      await this.save(job);
      let processed = 0;
      const order = automatic ? preparationOrder(chunks.length) : undefined;
      let dispatchedCharacters = 0;
      let dispatchedRequests = 0;
      // Explicit Render All on Speechify can pipeline three
      // independent chunks. Keep live automatic work, bounded approvals and
      // interrupted-attempt recovery on the existing serial path.
      const parallel =
        speechify && !automatic && !approved && !retryInterruptedSpeechify
          ? 3
          : 1;
      const renderChunk = async (index: number): Promise<boolean> => {
        if (!stillRunning()) return false;
        // The explicit estimate already read and verified these persistent
        // bytes in this invocation. Do not read them again just to render.
        if (verifiedForRender.has(index)) return true;
        const chunk = chunks[index];
        try {
          // Only capped or automatic jobs need a separate cache decision
          // for their approval policy. Manual rendering delegates lookup to
          // the loader, which also owns in-flight request deduplication.
          const cached =
            automatic || approved
              ? await this.system.storage.getAudio(chunk.text, options, "mp3")
              : null;
          if (!stillRunning()) return false;
          if (this.vault.folder !== renderFolder)
            throw new Error("Cache folder changed. Resume to verify audio.");
          if (!cached && approved) {
            const count = google
              ? googleChirpCharacters(chunk.text)
              : speechify
                ? speechifyCharacters(chunk.text, options)
                : azureCharacters(chunk.text);
            if (
              dispatchedRequests + 1 > approved.requests ||
              dispatchedCharacters + count > approved.additionalCharacters
            ) {
              mobx.runInAction(() => {
                job.state = "paused";
                job.message =
                  "Approved generation limit reached. Verify before rendering more.";
              });
              return false;
            }
            dispatchedRequests++;
            dispatchedCharacters += count;
          }
          if (automatic && !cached) {
            // Providers without a local ledger require an explicit Render All
            // action for additional paid work. Never override a tracked budget.
            const count = google
              ? googleChirpCharacters(chunk.text)
              : speechify
                ? speechifyCharacters(chunk.text, options)
                : azureCharacters(chunk.text);
            const currentBudget = speechify
              ? this.system.settings.speechifyMonthlyBudget
              : google
                ? this.system.settings.googleChirpMonthlyBudget
                : this.system.settings.azureMonthlyBudget;
            if (!metered || gate.used + count > currentBudget) {
              mobx.runInAction(() => {
                job.state = "paused";
                job.message =
                  "Automatic caching stopped at the provider budget or unmetered provider boundary. Cached audio is retained; use Render All explicitly for missing audio.";
              });
              return false;
            }
          }
          let audio =
            cached ??
            (await this.loader.load(chunk.text, options, {
              textBefore: chunks
                .slice(Math.max(0, index - 3), index)
                .map((item) => item.text)
                .join(""),
              textAfter: chunks
                .slice(index + 1, index + 4)
                .map((item) => item.text)
                .join(""),
              request: {
                priority: "background",
                budgetLimit: automatic ? undefined : limit,
                ...(retryInterruptedSpeechify
                  ? { retryInterruptedSpeechify: true }
                  : {}),
                signal: controller.signal,
                beforeSynthesis: () => {
                  if (!stillRunning())
                    throw new DOMException("Rendering stopped.", "AbortError");
                  if (this.vault.folder !== renderFolder)
                    throw new DOMException(
                      "Cache folder changed. Resume to verify audio.",
                      "AbortError",
                    );
                },
                onWait: () => {
                  mobx.runInAction(() => {
                    if (job.state === "running") {
                      job.state = "waiting";
                      job.message =
                        "Waiting for the provider request gate. Pause/cancel takes effect at this chunk boundary.";
                    }
                  });
                },
              },
            }));
          if (this.vault.folder !== renderFolder)
            throw new Error("Cache folder changed. Resume to verify audio.");
          // A persistent read or successful permanent-first write already
          // returned the canonical bytes. Only unverified results need saving.
          if (audio.verifiedCacheKey !== job.chunks[index].key)
            audio =
              (await this.vault.saveAudio(chunk.text, options, audio)) ?? audio;
          if (this.vault.folder !== renderFolder)
            throw new Error("Cache folder changed. Resume to verify audio.");
          // The article renderer no longer needs its private in-memory copy
          // after the persistent write succeeds. The live player has its own
          // bounded playback buffer. Preserve failed writes for recovery.
          this.loader.uncache(chunk.text);
          mobx.runInAction(() => {
            const indexed = job.chunks[index];
            indexed.state = "cached";
            indexed.size = audio.data.byteLength;
            indexed.duration ??= codedDuration(audio);
            if (job.state === "waiting") job.state = "running";
          });
        } catch (error) {
          if (
            controller.signal.aborted ||
            job.state === "paused" ||
            job.state === "cancelled"
          )
            return false;
          mobx.runInAction(() => {
            job.chunks[index].state = "failed";
            job.state = "failed";
            job.message =
              error instanceof Error ? error.message : "Chunk failed.";
          });
          if (parallel > 1) controller.abort();
          return false;
        }
        return true;
      };
      while (processed < chunks.length) {
        if (!stillRunning()) break;
        // Obsidian tracks source modifications. A stable revision needs no
        // full-file read or fingerprint for each sentence. Unknown revisions
        // retain the original conservative validation path.
        const currentRevision = this.sourceRevision?.(job.path);
        if (revision === undefined || currentRevision !== revision) {
          await this.options(job, renderVoice);
          revision = currentRevision;
        } else if (
          this.voice() !== renderVoice ||
          this.system.settings.chunkType !== job.chunkType
        ) {
          throw new Error("Voice or chunk settings changed during rendering.");
        }
        if (this.vault.folder !== renderFolder)
          throw new Error("Cache folder changed. Resume to verify audio.");
        if (!stillRunning()) break;
        const selected: number[] = [];
        if (order) {
          const index = order.next(this.liveJobPosition(job));
          if (index !== undefined) selected.push(index);
        } else {
          // Explicit batches progress in source order. No growing Set copy
          // or repeated search through already processed sentences.
          for (
            let index = processed;
            index < Math.min(chunks.length, processed + parallel);
            index++
          )
            selected.push(index);
        }
        if (!selected.length) break;
        // Each audio write is durable before its in-memory index advances.
        // Persist the article at lifecycle boundaries, not every N chunks:
        // resume estimates reconcile any audio saved after the last snapshot.
        const outcomes = await Promise.all(selected.map(renderChunk));
        for (const [offset, ok] of outcomes.entries()) {
          if (ok) {
            order?.complete(selected[offset]);
            processed++;
          }
        }
        if (outcomes.some((ok) => !ok)) break;
      }
      if (
        processed === chunks.length &&
        job.chunks.every((chunk) => chunk.state === "cached") &&
        stillRunning()
      ) {
        // A fresh read at the final boundary catches changes while the last
        // request was in flight, even if a host revision signal was delayed.
        if (this.sourceRevision) await this.options(job, renderVoice);
        if (stillRunning())
          mobx.runInAction(() => {
            job.state = "complete";
            delete job.queue;
            this.offlineJobs.add(job);
            job.message =
              "All chunks stored in the vault. Let iCloud finish downloading on the other device.";
          });
      }
      if (
        (controller.signal.aborted ||
          this.isSourceExcluded(job.path) ||
          (automatic && !automatic())) &&
        ["running", "waiting"].includes(job.state)
      )
        mobx.runInAction(() => {
          job.state = "paused";
          job.message = "Reading stopped. Completed audio is retained.";
        });
      await this.save(job);
    } catch (error) {
      if (controller.signal.aborted) {
        if (job.state === "running" || job.state === "waiting") {
          mobx.runInAction(() => {
            job.state = "paused";
            job.message = "Rendering stopped. Completed audio is retained.";
          });
          await this.save(job);
        }
        return;
      }
      mobx.runInAction(() => {
        job.state = "failed";
        job.message = error instanceof Error ? error.message : "Job failed.";
      });
      await this.save(job);
      throw error;
    } finally {
      disposeAutomatic?.();
      mobx.runInAction(() => {
        this.busy = false;
        if (this.requestController === controller) {
          this.requestController = undefined;
          this.renderingJob = undefined;
        }
      });
    }
  }

  async pause(job: ArticleJob, cancel = false): Promise<void> {
    if (!this.jobs.includes(job) || this.renderingJob !== job) {
      throw new Error("This article is not the active render.");
    }
    this.queueBatch?.abort();
    this.requestController?.abort();
    mobx.runInAction(() => {
      if (cancel) delete job.queue;
      job.state = cancel ? "cancelled" : "paused";
      job.message =
        "Stops after the current chunk. Completed audio is retained.";
    });
    await this.save(job);
  }

  retentionPreview(days: number): RetentionPreview {
    const active = this.system.audioStore.activeText;
    return previewRetention(
      this.jobs,
      days,
      this.lastActivity,
      active?.audio.recording?.id,
      active?.audio.recording?.path ?? active?.audio.sourcePath,
    );
  }

  async setPinned(job: ArticleJob, pinned: boolean): Promise<void> {
    if (this.deletingAudio || !this.jobs.includes(job)) {
      throw new Error("Select a current article job.");
    }
    mobx.runInAction(() => {
      job.pinned = pinned;
    });
    await this.save(job);
  }

  async clearPreparedCopies(): Promise<void> {
    await this.vault.clearPrepared();
  }

  async deleteAudio(job: ArticleJob): Promise<void> {
    if (this.isBusy || this.deletingAudio)
      throw new Error(
        "Wait for the current chunk to finish before deleting audio.",
      );
    if (!this.jobs.includes(job)) {
      throw new Error("Select an existing article before deleting audio.");
    }
    if (job.pinned) {
      throw new Error("Unpin this recording before deleting audio.");
    }
    this.deletingAudio = true;
    this.verificationGeneration++;
    try {
      const shared = new Set(
        this.jobs
          .filter((item) => item !== job)
          .flatMap((item) => item.chunks.map((chunk) => chunk.key)),
      );
      // Preserve every key referenced by another saved revision or article.
      const keys = new Set<string>();
      for (const chunk of job.chunks) {
        if (!shared.has(chunk.key)) keys.add(chunk.key);
      }
      if (this.system.audioStore.activeText) {
        throw new Error("Stop playback before deleting article audio.");
      }
      await this.vault.clearPrepared(new Set([job.id]));
      if (!keys.size) return;
      this.offlineJobs.delete(job);
      await this.vault.removeChunks([...keys]);
      mobx.runInAction(() => {
        for (const chunk of job.chunks)
          if (keys.has(chunk.key)) {
            chunk.state = "missing";
            chunk.size = 0;
            chunk.duration = undefined;
            job.state = "paused";
          }
      });
      await this.save(job);
    } finally {
      this.deletingAudio = false;
    }
  }

  startTimingPersistence(): void {
    if (this.timingDisposer || this.stopped) return;
    const dispose = mobx.reaction(
      () => {
        const active = this.system.audioStore.activeText;
        return [active, active?.isPlaying, active?.position === -1];
      },
      () => this.flushTiming(),
      { equals: mobx.comparer.shallow },
    );
    const onVisibility = (): void => {
      if (document.hidden) this.flushTiming();
    };
    const onPageHide = (): void => this.flushTiming();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    this.timingDisposer = () => {
      dispose();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
    };
  }

  private flushTiming(): void {
    for (const [job, folder] of this.dirtyTiming) {
      this.dirtyTiming.delete(job);
      if (folder !== this.vault.folder || !this.jobs.includes(job)) continue;
      void this.save(job).catch((error: unknown) => {
        console.warn("Aloud could not save the cached playlist timing.", error);
      });
    }
  }

  private save(job: ArticleJob): Promise<void> {
    this.dirtyTiming.delete(job);
    mobx.runInAction(() => job.generation++);
    const data: ArticleJob = JSON.parse(JSON.stringify(job));
    const folder = this.vault.folder;
    this.writes = this.writes
      .catch(() => undefined)
      .then(async () => {
        await ensureFolder(this.vault.adapter, folder);
        await writeSnapshot(
          this.vault.adapter,
          `${folder}/article-${job.id}`,
          data.generation,
          data,
        );
      });
    return this.writes;
  }

  async stop(): Promise<void> {
    this.timingDisposer?.();
    this.timingDisposer = undefined;
    this.flushTiming();
    this.stopped = true;
    this.liveIdentity?.dispose();
    this.liveIdentity = undefined;
    this.stopAutomaticCaching();
    this.stopQueuedBatch();
    this.requestController?.abort();
    this.loader.destroy();
    await this.writes;
  }

  destroy(): void {
    void this.stop().catch((error: unknown) => {
      console.warn(
        "Aloud could not flush article snapshots on shutdown.",
        error,
      );
    });
  }
}
