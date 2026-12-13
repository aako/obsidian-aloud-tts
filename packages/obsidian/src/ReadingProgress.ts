import * as mobx from "mobx";
import { Notice } from "obsidian";
import type { App, DataAdapter } from "obsidian";
import { relocatedVaultPath } from "./util/VaultPathRelocation";
import {
  ActiveAudioText,
  AudioStore,
  AudioTextOptions,
  buildTrack,
  readingFingerprint,
  TTSPluginSettingsStore,
} from "open-tts";

// A sentence-boundary checkpoint is intentionally conservative: resuming may
// repeat a sentence, but cannot intentionally skip forward into unplayed audio.
export interface SavedReading {
  path: string;
  start: number;
  end: number;
  fingerprint: string;
  chunk: number;
  anchor: string;
  updatedAt: number;
}

export interface ProgressSnapshot {
  version: 1;
  generation: number;
  latestKey: string;
  readings: Record<string, SavedReading>;
  recordings?: Record<string, { chunk: number; updatedAt: number }>;
}

export { readingFingerprint } from "open-tts";

export function readingKey(
  path: string,
  start: number,
  end: number,
  fingerprint: string,
): string {
  return JSON.stringify([path, start, end, fingerprint]);
}

export function validSnapshot(value: unknown): value is ProgressSnapshot {
  if (!value || typeof value !== "object") return false;
  const state = value as Partial<ProgressSnapshot>;
  if (
    state.version !== 1 ||
    !Number.isSafeInteger(state.generation) ||
    (state.generation ?? -1) < 0 ||
    typeof state.latestKey !== "string" ||
    !state.readings ||
    typeof state.readings !== "object" ||
    Array.isArray(state.readings)
  )
    return false;
  if (state.recordings !== undefined) {
    if (
      !state.recordings ||
      typeof state.recordings !== "object" ||
      Array.isArray(state.recordings)
    )
      return false;
    const entries = Object.entries(state.recordings);
    if (
      entries.length > 100 ||
      entries.some(
        ([id, entry]) =>
          !/^[a-f0-9]+$/.test(id) ||
          !entry ||
          !Number.isSafeInteger(entry.chunk) ||
          entry.chunk < 0 ||
          !Number.isFinite(entry.updatedAt),
      )
    )
      return false;
  }
  const keys = Object.keys(state.readings);
  if (keys.length > 100) return false;
  return keys.every((key) => {
    const item = state.readings![key];
    return (
      typeof key === "string" &&
      item !== null &&
      typeof item === "object" &&
      typeof item.path === "string" &&
      item.path.length > 0 &&
      Number.isSafeInteger(item.start) &&
      Number.isSafeInteger(item.end) &&
      item.start >= 0 &&
      item.end >= item.start &&
      typeof item.fingerprint === "string" &&
      Number.isSafeInteger(item.chunk) &&
      item.chunk >= 0 &&
      typeof item.anchor === "string" &&
      item.anchor.length <= 250 &&
      Number.isFinite(item.updatedAt)
    );
  });
}

export function resolveReadingPosition(
  opts: AudioTextOptions,
  saved: SavedReading | undefined,
  chunkType: "sentence" | "paragraph",
): number | undefined {
  if (
    !saved ||
    !opts.sourcePath ||
    saved.path !== opts.sourcePath ||
    saved.start !== opts.start ||
    saved.end !== opts.end ||
    saved.fingerprint !== readingFingerprint(opts.text)
  )
    return undefined;
  const chunks = buildTrack(opts, chunkType).chunks;
  if (!chunks[saved.chunk]) return undefined;
  if (readingFingerprint(chunks[saved.chunk].rawText) !== saved.anchor)
    return undefined;
  return saved.chunk;
}

const emptyState = (): ProgressSnapshot => ({
  version: 1,
  generation: 0,
  latestKey: "",
  readings: {},
});

export class ReadingProgress {
  private readonly files: [string, string];
  private state: ProgressSnapshot = emptyState();
  private active: ActiveAudioText | null = null;
  private resumeFloor = 0;
  private disposeTrack?: mobx.IReactionDisposer;
  private disposeActive?: mobx.IReactionDisposer;
  private writeQueue: Promise<void> = Promise.resolve();
  private timer?: ReturnType<typeof setInterval>;
  private failed = false;
  private onVisibility = (): void => {
    if (document.visibilityState === "hidden") this.capture(true);
  };
  private onPageHide = (): void => this.capture(true);

  constructor(
    app: App,
    private adapter: DataAdapter,
    private player: AudioStore,
    private settings: TTSPluginSettingsStore,
    pluginId: string,
  ) {
    const dir = `${app.vault.configDir}/plugins/${pluginId}`;
    this.files = [
      `${dir}/reading-progress.a.json`,
      `${dir}/reading-progress.b.json`,
    ];
  }

  async load(): Promise<void> {
    const candidates: ProgressSnapshot[] = [];
    for (const file of this.files) {
      try {
        const parsed: unknown = JSON.parse(await this.adapter.read(file));
        if (validSnapshot(parsed)) candidates.push(parsed);
      } catch (error) {
        // Missing or interrupted slot: the other slot may be valid.
        if (await this.adapter.exists(file)) {
          console.warn("Aloud progress: unreadable checkpoint", file, error);
        }
      }
    }
    candidates.sort((a, b) => b.generation - a.generation);
    this.state = candidates[0] ?? emptyState();
  }

  start(): void {
    this.disposeActive = mobx.reaction(
      () => this.player.activeText,
      (active) => this.attach(active),
      { fireImmediately: true },
    );
    this.timer = setInterval(() => this.capture(false), 3000);
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("pagehide", this.onPageHide);
  }

  private attach(active: ActiveAudioText | null): void {
    this.capture(true);
    this.disposeTrack?.();
    this.disposeTrack = undefined;
    this.active = active;
    this.resumeFloor = Math.max(0, active?.position ?? 0);
    if (active) {
      this.disposeTrack = mobx.reaction(
        () => [active.position, active.isPlaying],
        () => this.capture(false),
      );
    }
  }

  get latest(): SavedReading | undefined {
    return this.state.readings[this.state.latestKey];
  }

  /**
   * Preserve exact reading checkpoints when Obsidian moves a note or folder.
   * Retain text fingerprints and sentence anchors; never synthesize audio.
   */
  async relocatePaths(oldPath: string, newPath: string): Promise<void> {
    if (!oldPath || !newPath || oldPath === newPath) return;
    // Capture the active track's previous path before changing its source.
    this.capture(true);
    const readings = { ...this.state.readings };
    let latestKey = this.state.latestKey;
    let changed = false;
    for (const [key, saved] of Object.entries(this.state.readings)) {
      const path = relocatedVaultPath(saved.path, oldPath, newPath);
      if (path === saved.path) continue;
      changed = true;
      const nextKey = readingKey(
        path,
        saved.start,
        saved.end,
        saved.fingerprint,
      );
      const relocated = { ...saved, path };
      if (
        !readings[nextKey] ||
        readings[nextKey].updatedAt < relocated.updatedAt
      ) {
        readings[nextKey] = relocated;
      }
      delete readings[key];
      if (latestKey === key) latestKey = nextKey;
    }
    const audio = this.active?.audio;
    if (audio?.sourcePath) {
      const next = relocatedVaultPath(audio.sourcePath, oldPath, newPath);
      if (next !== audio.sourcePath) audio.sourcePath = next;
    }
    if (!changed) return;
    this.state.readings = readings;
    this.state.latestKey = latestKey;
    this.trimReadings();
    this.state.generation += 1;
    const slot = this.files[this.state.generation % 2];
    const payload = JSON.stringify(this.state);
    const pending = this.writeQueue.then(() =>
      this.adapter.write(slot, payload),
    );
    this.writeQueue = pending.catch(() => undefined);
    await pending;
  }

  lastRecordingActivity(job: {
    id: string;
    path: string;
    start: number;
    end: number;
    fingerprint: string;
  }): number | undefined {
    const key = readingKey(job.path, job.start, job.end, job.fingerprint);
    const live = this.state.readings[key]?.updatedAt;
    const recorded = this.state.recordings?.[job.id]?.updatedAt;
    if (live === undefined && recorded === undefined) return undefined;
    return Math.max(live ?? 0, recorded ?? 0);
  }

  positionForRecording(id: string, count: number): number | undefined {
    const saved = this.state.recordings?.[id];
    return saved && saved.chunk < count ? saved.chunk : undefined;
  }

  positionFor(opts: AudioTextOptions): number | undefined {
    if (!opts.sourcePath) return undefined;
    const fingerprint = readingFingerprint(opts.text);
    const key = readingKey(opts.sourcePath, opts.start, opts.end, fingerprint);
    return resolveReadingPosition(
      opts,
      this.state.readings[key],
      this.settings.settings.chunkType,
    );
  }

  /** Reset a bookmark before replacing the player; never let the old track rewrite it. */
  async resetToStart(opts: AudioTextOptions): Promise<void> {
    const path = opts.sourcePath;
    if (!path) return;
    const chunks = buildTrack(opts, this.settings.settings.chunkType).chunks;
    if (!chunks.length) return;
    this.disposeTrack?.();
    this.disposeTrack = undefined;
    this.active = null; // An old-track reaction must not overwrite the reset.
    const fingerprint = readingFingerprint(opts.text);
    const key = readingKey(path, opts.start, opts.end, fingerprint);
    this.state.readings[key] = {
      path,
      start: opts.start,
      end: opts.end,
      fingerprint,
      chunk: 0,
      anchor: readingFingerprint(chunks[0].rawText),
      updatedAt: Date.now(),
    };
    this.state.latestKey = key;
    this.trimReadings();
    this.state.generation += 1;
    const slot = this.files[this.state.generation % 2];
    const payload = JSON.stringify(this.state);
    // Queued behind any old writes, and awaited before playing new audio.
    this.writeQueue = this.writeQueue.then(() =>
      this.adapter.write(slot, payload),
    );
    const pending = this.writeQueue;
    this.writeQueue = pending.catch(() => undefined);
    await pending;
  }

  private capture(force: boolean): void {
    const active = this.active;
    const audio = active?.audio;
    if (!active || !audio?.chunks.length) return;
    if (!audio.sourcePath && !audio.recording) return;
    if (active.position < 0) return; // Keep prior checkpoint if ending falsely.
    const current = Math.min(active.position, audio.chunks.length - 1);
    this.resumeFloor = Math.min(this.resumeFloor, current);
    const conservative = Math.max(this.resumeFloor, current - 1);
    if (audio.recording) {
      const id = audio.recording.id;
      const previous = this.state.recordings?.[id];
      if (!force && previous?.chunk === conservative) return;
      const entries = {
        ...this.state.recordings,
        [id]: { chunk: conservative, updatedAt: Date.now() },
      };
      this.state.recordings = Object.fromEntries(
        Object.entries(entries)
          .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
          .slice(0, 100),
      );
      this.persistCapture();
      return;
    }
    if (!audio.sourcePath) return;
    const chunk = audio.chunks[conservative];
    if (!chunk) return;
    const fingerprint = audio.sourceFingerprint;
    const start = audio.sourceStart;
    const end = audio.sourceEnd;
    if (!fingerprint || start == null || end == null) return;
    const key = readingKey(audio.sourcePath, start, end, fingerprint);
    const previous = this.state.readings[key];
    if (
      !force &&
      previous &&
      previous.chunk === conservative &&
      this.state.latestKey === key
    )
      return;
    this.state.readings[key] = {
      path: audio.sourcePath,
      start,
      end,
      fingerprint,
      chunk: conservative,
      anchor: readingFingerprint(chunk.rawText),
      updatedAt: Date.now(),
    };
    this.state.latestKey = key;
    this.trimReadings();
    this.persistCapture();
  }

  private persistCapture(): void {
    this.state.generation += 1;
    const slot = this.files[this.state.generation % 2];
    const payload = JSON.stringify(this.state);
    this.writeQueue = this.writeQueue
      .then(() => this.adapter.write(slot, payload))
      .catch((error: unknown) => {
        console.error("Aloud progress: failed to save checkpoint", error);
        if (!this.failed) {
          this.failed = true;
          new Notice(
            "Aloud progress autosave failed; please check vault access.",
          );
        }
      });
  }

  private trimReadings(): void {
    const ordered = Object.keys(this.state.readings)
      .sort(
        (a, b) =>
          this.state.readings[b].updatedAt - this.state.readings[a].updatedAt,
      )
      .slice(0, 100);
    const trimmed: Record<string, SavedReading> = {};
    for (const recentKey of ordered) {
      trimmed[recentKey] = this.state.readings[recentKey];
    }
    this.state.readings = trimmed;
  }

  async stop(): Promise<void> {
    this.capture(true);
    this.disposeTrack?.();
    this.disposeActive?.();
    clearInterval(this.timer);
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("pagehide", this.onPageHide);
    await this.writeQueue;
  }
}
