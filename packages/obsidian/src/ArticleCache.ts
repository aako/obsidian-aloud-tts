import * as mobx from "mobx";
import { relocatedVaultPath } from "./util/VaultPathRelocation";
import { zippedMP3Chunks } from "./CachedAudioZip";
import { assemblePreparedWav, type PreparedWav } from "./PreparedWav";
import {
  preparedAudioKey,
  type CachedPreparedMp3,
  type PreparedCacheMetrics,
} from "./PreparedAudioCache";
import {
  AudioSystem,
  AudioTextOptions,
  AudioData,
  type ActiveAudioText,
  DecodedAudioData,
  type TTSModelOptions,
  assemblePreparedMp3,
  assembleConcatenatedMp3,
  parseConcatMp3,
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

export interface ArticleJob {
  id: string;
  path: string;
  start: number;
  end: number;
  fingerprint: string;
  voice: string;
  chunkType: "sentence" | "paragraph";
  chunks: {
    key: string;
    size: number;
    start?: number;
    end?: number;
    duration?: number;
    state: "missing" | "cached" | "failed";
  }[];
  state: "paused" | "running" | "waiting" | "cancelled" | "complete" | "failed";
  message: string;
  generation: number;
}

/** The historical job voice may include a whole-dictionary fingerprint.
 * It identifies a saved revision, not a reason to reject identical audio.
 */
function voiceFamily(voice: string): string {
  return voice.replace(/^(speechify:[^:]+):pronunciation:[a-f0-9]+$/, "$1");
}

function sameChunkKeys(job: ArticleJob, keys: readonly string[]): boolean {
  return (
    job.chunks.length === keys.length &&
    keys.every((key, index) => key === job.chunks[index].key)
  );
}

/** Cumulative starts for the contiguous, timed prefix of an article. */
export interface ArticlePlaylistTimeline {
  starts: readonly number[];
  duration: number;
  complete: boolean;
  verifiedOffline: boolean;
}

export function playlistTimeline(
  chunks: ArticleJob["chunks"],
  verifiedOffline: boolean,
): ArticlePlaylistTimeline {
  const starts: number[] = [];
  let duration = 0;
  for (const chunk of chunks) {
    if (chunk.state !== "cached" || !validDuration(chunk.duration)) break;
    starts.push(duration);
    duration += chunk.duration;
  }
  return {
    starts,
    duration,
    complete: starts.length === chunks.length,
    verifiedOffline,
  };
}

export function playlistSentenceAtTime(
  timeline: ArticlePlaylistTimeline,
  seconds: number,
): number | undefined {
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > timeline.duration)
    return undefined;
  for (let index = timeline.starts.length - 1; index >= 0; index--)
    if (timeline.starts[index] <= seconds) return index;
  return undefined;
}

function validDuration(duration: number | undefined): duration is number {
  return (
    typeof duration === "number" && Number.isFinite(duration) && duration > 0
  );
}

/** Timing for independently decodable CBR chunks without a gapless tag.
 * Tagged and other inputs learn their actual native duration during playback. */
function codedDuration(audio: AudioData): number | undefined {
  if (audio.format !== "mp3") return undefined;
  try {
    const mp3 = parseConcatMp3(audio.data);
    return mp3.hasTimingTag ? undefined : mp3.samples / mp3.format.sampleRate;
  } catch {
    return undefined;
  }
}

interface PreparationStatus {
  recorded: number;
  total: number;
  state: ArticleJob["state"];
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
}

function validJob(value: unknown): value is ArticleJob {
  if (!value || typeof value !== "object") return false;
  const job = value as ArticleJob;
  return (
    typeof job.id === "string" &&
    /^[a-f0-9]+$/.test(job.id) &&
    typeof job.path === "string" &&
    typeof job.fingerprint === "string" &&
    typeof job.voice === "string" &&
    Number.isSafeInteger(job.start) &&
    job.start >= 0 &&
    Number.isSafeInteger(job.end) &&
    job.end >= job.start &&
    ["sentence", "paragraph"].includes(job.chunkType) &&
    Array.isArray(job.chunks) &&
    job.chunks.every(
      (chunk) =>
        chunk &&
        /^[a-f0-9]+$/.test(chunk.key) &&
        Number.isFinite(chunk.size) &&
        chunk.size >= 0 &&
        ["missing", "cached", "failed"].includes(chunk.state),
    ) &&
    Number.isSafeInteger(job.generation) &&
    job.generation >= 0
  );
}

/** Prefer unprocessed chunks at/after the live position, then older gaps. */
export function nextPreparationIndex(
  count: number,
  processed: ReadonlySet<number>,
  position: number,
): number | undefined {
  let start = 0;
  if (Number.isSafeInteger(position) && position >= 0)
    start = Math.min(position, count);
  for (let index = start; index < count; index++)
    if (!processed.has(index)) return index;
  for (let index = 0; index < start; index++)
    if (!processed.has(index)) return index;
  return undefined;
}

export class ArticleCache {
  jobs: ArticleJob[] = [];
  private busy = false;
  private stopped = false;
  private preparedGeneration = 0;
  private deletingAudio = false;
  private writes: Promise<void> = Promise.resolve();
  private readonly timingSaves = new Map<
    ArticleJob,
    {
      timer: ReturnType<typeof setTimeout>;
      folder: string;
    }
  >();
  private loader: ChunkLoader;
  private requestController?: AbortController;
  private automaticTimer?: ReturnType<typeof setInterval>;
  private automaticChecking = false;
  private automaticAttempt?: string;
  private liveKeys?: {
    audioId: string;
    voice: string;
    texts: string[];
    keys: string[];
  };

  startAutomaticCaching(): void {
    if (this.automaticTimer !== undefined || this.stopped) return;
    this.automaticTimer = setInterval(() => {
      void this.maybeCacheActiveArticle().catch(() => {
        // Playback remains independent; manual cache controls can show errors.
      });
    }, 3000);
  }

  private stopAutomaticCaching(): void {
    if (this.automaticTimer !== undefined) clearInterval(this.automaticTimer);
    this.automaticTimer = undefined;
  }

  /** One attempt per reading session/voice; never expand a selection into paid work. */
  async maybeCacheActiveArticle(): Promise<void> {
    if (this.stopped || this.busy || this.automaticChecking || document.hidden)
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
    const voice = this.voice();
    const chunkType = this.system.settings.chunkType;
    const attempt = JSON.stringify([active.audio.id, voice, chunkType]);
    if (this.automaticAttempt === attempt) return;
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
    this.automaticAttempt = attempt;
    this.automaticChecking = true;
    const path = active.audio.sourcePath;
    const current = (): boolean =>
      !this.stopped &&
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
        job.state === "cancelled"
      )
        return;
      await this.start(job, false, current);
    } finally {
      this.automaticChecking = false;
    }
  }
  get isBusy(): boolean {
    return this.busy;
  }

  private matchesReading(job: ArticleJob, active: ActiveAudioText): boolean {
    return (
      active.audio.sourcePath === job.path &&
      active.audio.sourceStart === job.start &&
      active.audio.sourceEnd === job.end &&
      active.audio.sourceFingerprint === job.fingerprint &&
      active.audio.chunks.length === job.chunks.length &&
      this.system.settings.chunkType === job.chunkType &&
      this.matchesLiveVoice(job, active.audio)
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
          const options = this.system.ttsModel.convertToOptions(
            this.system.settings,
          );
          if (
            active.audio.chunks.some(
              (chunk, index) =>
                hashAudioInputs(chunk.text, options, "mp3") !==
                job.chunks[index].key,
            )
          )
            return undefined;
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
      job.chunks[index] = {
        ...chunk,
        state: "cached",
        size: active.audio.chunks[index].audio?.data.byteLength ?? chunk.size,
        start: active.audio.chunks[index].start,
        end: active.audio.chunks[index].end,
        duration,
      };
    });
    if (this.timingSaves.has(job)) return;
    const folder = this.vault.folder;
    const timer = setTimeout(() => this.flushTiming(job), 750);
    this.timingSaves.set(job, { timer, folder });
  }

  private matchesLiveVoice(
    job: ArticleJob,
    audio: { id: string; chunks: { text: string }[] },
  ): boolean {
    const voice = this.voice();
    if (job.voice === voice) return true;
    if (voiceFamily(job.voice) !== voiceFamily(voice)) return false;
    const previous = this.liveKeys;
    if (
      previous?.audioId !== audio.id ||
      previous.voice !== voice ||
      previous.texts.length !== audio.chunks.length ||
      audio.chunks.some((chunk, i) => chunk.text !== previous.texts[i])
    ) {
      const options = this.system.ttsModel.convertToOptions(
        this.system.settings,
      );
      const texts = audio.chunks.map((chunk) => chunk.text);
      this.liveKeys = {
        audioId: audio.id,
        voice,
        texts,
        keys: texts.map((text) => hashAudioInputs(text, options, "mp3")),
      };
    }
    return sameChunkKeys(job, this.liveKeys!.keys);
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

  /** Recorded job state, not a fresh iCloud verification or native buffer. */
  activePreparationStatus(): PreparationStatus | undefined {
    const job = this.jobs.find((item) => this.liveJobPosition(item) >= 0);
    if (!job) return undefined;
    return {
      recorded: job.chunks.filter((chunk) => chunk.state === "cached").length,
      total: job.chunks.length,
      state: job.state,
    };
  }
  constructor(
    readonly system: AudioSystem,
    readonly vault: PersistentVaultCache,
    private readNote: (path: string) => Promise<string>,
  ) {
    this.loader = new ChunkLoader({ system });
    mobx.makeObservable(this, { jobs: mobx.observable });
  }

  async load(): Promise<void> {
    if (this.busy) throw new Error("Wait for the current chunk to finish.");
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

  /** Export only verified cached bytes. Absolutely no network synthesis requests. */
  /** Prototype: verified reads only, no synthesis or orphan repair. */
  async prepareCachedWav(
    job: ArticleJob,
    progress: (done: number, total: number) => void = () => undefined,
  ): Promise<PreparedWav> {
    const plan = await this.preparedInput(job);
    const result = await assemblePreparedWav(
      plan.count,
      plan.read,
      plan.decode,
      progress,
    );
    await plan.verify();
    return result;
  }

  async prepareCachedMp3(job: ArticleJob): Promise<CachedPreparedMp3> {
    const preparation: PreparedCacheMetrics = {
      cache: "miss",
      bytes: 0,
      lookupMs: 0,
      readMs: 0,
      verifyMs: 0,
      saveMs: 0,
      chunkReads: 0,
      chunkLookupMs: 0,
      chunkReadMs: 0,
      chunkVerifyMs: 0,
      decodes: 0,
      encodeCalls: 0,
      decodeMs: 0,
      encodeMs: 0,
      timelineMs: 0,
      assemblyMs: 0,
    };
    const plan = await this.preparedInput(job, preparation);
    const key = await preparedAudioKey(
      job.id,
      plan.text,
      job.start,
      job.end,
      job.voice,
      job.chunkType,
      plan.voiceOptions,
      plan.keys,
    );
    let cached = await this.vault.getPrepared(
      plan.folder,
      key,
      plan.count,
      preparation,
    );
    // Prior dictionary-enabled releases included the entire dictionary in the
    // derivative key. Read the exact historical key when its settings still
    // match. Never guess a derivative identity from a filename alone.
    if (
      !cached &&
      plan.voiceOptions.speechifyPronunciations &&
      job.voice === this.voice() &&
      plan.isCurrent()
    ) {
      const historicalKey = await preparedAudioKey(
        job.id,
        plan.text,
        job.start,
        job.end,
        job.voice,
        job.chunkType,
        plan.voiceOptions,
        plan.keys,
        true,
      );
      if (historicalKey !== key && plan.isCurrent())
        cached = await this.vault.getPrepared(
          plan.folder,
          historicalKey,
          plan.count,
          preparation,
        );
    }
    await plan.verify();
    if (!cached) {
      throw new Error(
        "No saved prepared copy for this article. Use playlist playback or export an MP3 to play separately.",
      );
    }
    return { ...cached, preparation };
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
    const plan = await this.preparedInput(job);
    const read = async (index: number): Promise<AudioData> => {
      signal?.throwIfAborted();
      const audio = await plan.read(index);
      if (!audio)
        throw new Error(
          "A verified cached audio chunk is unavailable. No synthesis was requested.",
        );
      return audio;
    };
    const report = (done: number, total: number): void => {
      signal?.throwIfAborted();
      progress(done, total);
    };
    const prepared = reencode
      ? await assemblePreparedMp3(plan.count, read, plan.decode, report)
      : await assembleConcatenatedMp3(plan.count, read, report);
    await plan.verify();
    signal?.throwIfAborted();
    const folder = cacheFolder(directory);
    const name =
      (job.path.split("/").pop() ?? "Article")
        .replace(/\.md$/i, "")
        .replace(/[^a-zA-Z0-9_-]/g, "-")
        .slice(0, 70) || "Article";
    const filename = `${name}-${crypto.randomUUID()}.mp3`;
    if (download) {
      download(prepared.mp3, filename);
      return filename;
    }
    const target = `${folder}/${filename}`;
    return this.writeExport(target, prepared.mp3, () =>
      signal?.throwIfAborted(),
    );
  }

  private async preparedInput(

  private async preparedInput(
    job: ArticleJob,
    metrics?: PreparedCacheMetrics,
  ): Promise<{
    text: string;
    folder: string;
    voiceOptions: TTSModelOptions;
    keys: string[];
    count: number;
    read: (index: number) => Promise<AudioData | null>;
    decode: (data: ArrayBuffer) => Promise<DecodedAudioData>;
    verify: () => Promise<void>;
    isCurrent: () => boolean;
  }> {
    const generation = this.preparedGeneration;
    const opts = await this.options(job);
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
      this.preparedGeneration === generation &&
      !this.deletingAudio &&
      !this.stopped &&
      this.system.settings.modelProvider === provider &&
      this.system.settings.chunkType === job.chunkType &&
      this.vault.folder === folder &&
      mobx.comparer.structural(
        this.system.ttsModel.convertToOptions(this.system.settings),
        voiceOptions,
      );
    if (
      !valid() ||
      voiceFamily(this.voice()) !== voiceFamily(job.voice) ||
      keys.length !== job.chunks.length ||
      keys.some((key, index) => key !== job.chunks[index].key)
    )
      throw new Error("Article cache identity changed.");
    return {
      text: opts.text,
      folder,
      voiceOptions,
      keys,
      count: chunks.length,
      isCurrent: valid,
      read: (index) => {
        if (!valid()) throw new Error("Article cache identity changed.");
        return this.vault.getAudio(
          chunks[index].text,
          voiceOptions,
          "mp3",
          false,
          metrics,
        );
      },
      decode: (data) => this.system.audioSink.decodeAudioData(data),
      verify: async () => {
        const current = await this.options(job);
        if (!valid() || current.text !== opts.text)
          throw new Error("Article cache identity changed.");
      },
    };
  }

  async exportPreparedWav(
    job: ArticleJob,
    directory: string,
    progress: (done: number, total: number) => void,
  ): Promise<string> {
    const prepared = await this.prepareCachedWav(job, progress);
    const folder = cacheFolder(directory);
    const target = `${folder}/Prepared-test-${crypto.randomUUID()}.wav`;
    return this.writeExport(target, prepared.wav);
  }

  async exportNativeAudio(job: ArticleJob, directory: string): Promise<string> {
    if (job.state !== "complete")
      throw new Error("Finish caching all chunks before exporting.");
    const options = await this.options(job);
    const chunks = buildTrack(options, job.chunkType).chunks;
    if (job.chunks.length !== chunks.length)
      throw new Error("Article chunk structure has changed.");
    const voiceOptions = this.system.ttsModel.convertToOptions(
      this.system.settings,
    );
    const parts: ArrayBuffer[] = [];
    for (const [index, chunk] of chunks.entries()) {
      if (
        job.chunks[index].key !==
        hashAudioInputs(chunk.text, voiceOptions, "mp3")
      )
        throw new Error(
          "The cached voice or chunk identity changed. No export written.",
        );
      const cached = await this.vault.getAudio(chunk.text, voiceOptions, "mp3");
      if (!cached)
        throw new Error(
          "One or more chunks are not fully available offline. No export written.",
        );
      parts.push(cached.data);
    }
    // Preserve independently encoded MP3 files; do not concatenate MP3 bitstreams.
    const zipped = zippedMP3Chunks(parts);
    const folder = cacheFolder(directory);
    const name =
      (job.path.split("/").pop() ?? "Article")
        .replace(/\.md$/i, "")
        .replace(/[^a-zA-Z0-9_-]/g, "-")
        .slice(0, 70) || "Article";
    const target = `${folder}/${name}-${job.id}-cached-audio.zip`;
    return this.writeExport(target, zipped);
  }

  private async writeExport(
    target: string,
    bytes: ArrayBuffer,
    check: () => void = () => undefined,
  ): Promise<string> {
    const { adapter } = this.vault;
    await ensureFolder(adapter, target.slice(0, target.lastIndexOf("/")));
    if (await adapter.exists(target))
      throw new Error("An export with this name already exists.");
    const temp = `${target}.${crypto.randomUUID()}.tmp`;
    try {
      check();
      await adapter.writeBinary(temp, bytes);
      if ((await adapter.stat(temp))?.size !== bytes.byteLength)
        throw new Error("Audio export write verification failed.");
      if (await adapter.exists(target))
        throw new Error("An export with this name already exists.");
      check();
      await adapter.rename(temp, target);
    } catch (error) {
      if (await adapter.exists(temp)) await adapter.remove(temp);
      throw error;
    }
    return target;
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
    if (!opts.sourcePath)
      throw new Error("Save the note before pre-caching it.");
    if (!opts.text.trim()) throw new Error("This note has no readable text.");
    const fingerprint = readingFingerprint(opts.text);
    const voice = this.voice();
    const options = this.system.ttsModel.convertToOptions(this.system.settings);
    const chunks = buildTrack(opts, this.system.settings.chunkType).chunks.map(
      (chunk) => ({
        key: hashAudioInputs(chunk.text, options, "mp3"),
        size: 0,
        state: "missing" as const,
      }),
    );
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

  async estimate(job: ArticleJob): Promise<CacheEstimate> {
    const input = await this.preparedInput(job);
    const opts = await this.options(job);
    let indexChanged = false;
    const indexed = new Map<number, ArticleJob["chunks"][number]>();
    const chunks = buildTrack(opts, job.chunkType).chunks;
    const options = this.system.ttsModel.convertToOptions(this.system.settings);
    let cached = 0,
      persistentCached = 0,
      persistentUnavailable = 0,
      characters = 0,
      additionalCharacters = 0,
      bytes = 0;
    const missingKeys = new Set<string>();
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
    mobx.runInAction(() => {
      if (persistentCached === chunks.length) {
        this.offlineJobs.add(job);
        if (!this.busy && job.state === "paused") {
          job.state = "complete";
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
          job.chunks[index] = { ...next, duration };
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
      requests: azure || google || speechify ? missingKeys.size : 0,
      additionalCharacters,
      approximateBytes: bytes + additionalCharacters * 800,
      remaining,
      exceedsBudget:
        (azure || google || speechify) && additionalCharacters > remaining,
    };
  }

  async start(
    job: ArticleJob,
    consent = false,
    automatic?: () => boolean,
    retryInterruptedSpeechify = false,
  ): Promise<void> {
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
    if (this.busy)
      throw new Error("Pause the running article job before starting another.");
    this.busy = true;
    const controller = new AbortController();
    this.requestController = controller;
    let disposeAutomatic: (() => void) | undefined;
    try {
      if (automatic) {
        disposeAutomatic = mobx.reaction(automatic, (keepGoing) => {
          if (!keepGoing) controller.abort();
        });
      }
      // Automatic work uses only the live provider limits, never a budget override.
      // Avoid a second whole-article cache scan competing with live playback.
      const estimate = automatic ? undefined : await this.estimate(job);
      if (automatic && !automatic()) return;
      if (estimate?.exceedsBudget && !consent)
        throw new Error(
          "This job exceeds the local monthly budget. Explicit approval is required.",
        );
      const renderVoice = this.voice();
      const options = this.system.ttsModel.convertToOptions(
        this.system.settings,
      );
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
      if (automatic && !automatic()) return;
      const stillRunning = (): boolean =>
        !this.stopped &&
        !controller.signal.aborted &&
        ["running", "waiting"].includes(job.state) &&
        (!automatic || automatic());
      mobx.runInAction(() => {
        job.state = "running";
        job.message = automatic
          ? "Automatically caching the full article within the configured budget."
          : "Generating missing chunks.";
      });
      await this.save(job);
      const processed = new Set<number>();
      while (processed.size < chunks.length) {
        if (!stillRunning()) break;
        const position = automatic ? this.liveJobPosition(job) : 0;
        const index = nextPreparationIndex(chunks.length, processed, position);
        if (index === undefined) break;
        const chunk = chunks[index];
        await this.options(job, renderVoice);
        if (!stillRunning()) break;
        try {
          const cached = await this.system.storage.getAudio(
            chunk.text,
            options,
            "mp3",
          );
          if (!stillRunning()) break;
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
              break;
            }
          }
          const audio =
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
          await this.vault.saveAudio(chunk.text, options, audio);
          mobx.runInAction(() => {
            job.chunks[index] = {
              ...job.chunks[index],
              state: "cached",
              size: audio.data.byteLength,
              duration: job.chunks[index].duration ?? codedDuration(audio),
            };
            if (job.state === "waiting") job.state = "running";
          });
        } catch (error) {
          if (
            controller.signal.aborted ||
            job.state === "paused" ||
            job.state === "cancelled"
          )
            break;
          mobx.runInAction(() => {
            job.chunks[index].state = "failed";
            job.state = "failed";
            job.message =
              error instanceof Error ? error.message : "Chunk failed.";
          });
          await this.save(job);
          break;
        }
        await this.save(job);
        processed.add(index);
      }
      if (
        automatic &&
        !automatic() &&
        ["running", "waiting"].includes(job.state)
      )
        mobx.runInAction(() => {
          job.state = "paused";
          job.message = "Reading session changed. Completed audio is retained.";
        });
      if (
        processed.size === chunks.length &&
        job.chunks.every((chunk) => chunk.state === "cached") &&
        ["running", "waiting"].includes(job.state)
      )
        mobx.runInAction(() => {
          job.state = "complete";
          this.offlineJobs.add(job);
          job.message =
            "All chunks stored in the vault. Let iCloud finish downloading on the other device.";
        });
      await this.save(job);
    } catch (error) {
      mobx.runInAction(() => {
        job.state = "failed";
        job.message = error instanceof Error ? error.message : "Job failed.";
      });
      await this.save(job);
      throw error;
    } finally {
      disposeAutomatic?.();
      this.busy = false;
      if (this.requestController === controller)
        this.requestController = undefined;
    }
  }

  async pause(job: ArticleJob, cancel = false): Promise<void> {
    this.requestController?.abort();
    mobx.runInAction(() => {
      job.state = cancel ? "cancelled" : "paused";
      job.message =
        "Stops after the current chunk. Completed audio is retained.";
    });
    await this.save(job);
  }

  async clearPreparedCopies(): Promise<void> {
    this.preparedGeneration++;
    await this.vault.clearPrepared();
  }

  async deleteAudio(job: ArticleJob): Promise<void> {
    if (this.busy || this.deletingAudio)
      throw new Error(
        "Wait for the current chunk to finish before deleting audio.",
      );
    this.deletingAudio = true;
    this.offlineJobs.clear();
    this.preparedGeneration++;
    try {
      const keys = new Set(job.chunks.map((chunk) => chunk.key));
      const affected = new Set(
        this.jobs
          .filter((item) => item.chunks.some((chunk) => keys.has(chunk.key)))
          .map((item) => item.id),
      );
      affected.add(job.id);
      await this.vault.clearPrepared(affected);
      await this.vault.removeChunks([...keys]);
      mobx.runInAction(() => {
        for (const item of this.jobs)
          for (const chunk of item.chunks)
            if (job.chunks.some((target) => target.key === chunk.key)) {
              chunk.state = "missing";
              chunk.size = 0;
              chunk.duration = undefined;
              item.state = "paused";
            }
      });
      for (const item of this.jobs) await this.save(item);
    } finally {
      this.deletingAudio = false;
    }
  }

  private flushTiming(job: ArticleJob): void {
    const pending = this.timingSaves.get(job);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.timingSaves.delete(job);
    if (pending.folder !== this.vault.folder || !this.jobs.includes(job))
      return;
    void this.save(job).catch((error: unknown) => {
      console.warn("Aloud could not save the cached playlist timing.", error);
    });
  }

  private save(job: ArticleJob): Promise<void> {
    clearTimeout(this.timingSaves.get(job)?.timer);
    this.timingSaves.delete(job);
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
    for (const job of this.timingSaves.keys()) this.flushTiming(job);
    this.stopped = true;
    this.liveKeys = undefined;
    this.stopAutomaticCaching();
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
