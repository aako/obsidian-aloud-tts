import { App, normalizePath } from "obsidian";
import {
  AudioCache,
  hashAudioInputs,
  type AudioPipelineOutcome,
} from "open-tts";
import { TTSModelOptions } from "open-tts";
import { TTSPluginSettingsStore } from "open-tts";
import { AudioData, MediaFormat } from "open-tts";
import { IndexedDBAudioStorage } from "open-tts/browser";
import type { PersistentVaultCache } from "./PersistentVaultCache";
import type { SpeechifySynthesisJournal } from "./SpeechifySynthesisJournal";

export function configurableAudioCache(
  app: App,
  settings: TTSPluginSettingsStore,
  persistent?: PersistentVaultCache,
  synthesisJournal?: SpeechifySynthesisJournal,
  recordVaultWrite?: (elapsedMs: number, outcome: AudioPipelineOutcome) => void,
): AudioCache & { destroy(): Promise<void> } {
  const legacyVault = obsidianFileVault(app);
  // The canonical store handles normal playback. Open the older database
  // only if a lookup misses or a recovery/maintenance operation needs it.
  let indexedDB: IndexedDBAudioStorage | undefined;
  const localRecovery = (): IndexedDBAudioStorage =>
    (indexedDB ??= new IndexedDBAudioStorage(!persistent));
  const recoveryCache = (): AudioCache =>
    settings.settings.cacheType === "vault" ? legacyVault : localRecovery();
  // The persistent store owns serialization. Track outstanding promises
  // here only to settle recovery markers and drain on normal unload.
  const pendingShared = new Map<
    string,
    Promise<{ audio: AudioData | void } | undefined>
  >();
  // Retry only vault writes that failed for audio synthesized in this session.
  // Never silently promote unrelated old .tts/IndexedDB entries whose provider
  // provenance cannot be established from the legacy cache key.
  const failedSharedKeys = new Set<string>();
  const reportedErrors = new Set<string>();

  function enqueueSharedSave(
    text: string,
    options: TTSModelOptions,
    audio: AudioData,
    knownKey?: string,
  ): Promise<{ audio: AudioData | void } | undefined> {
    const sharedCache = persistent;
    if (!sharedCache || audio.format !== "mp3")
      return Promise.resolve(undefined);
    const key = knownKey ?? hashAudioInputs(text, options, audio.format);
    // Capture the destination and start the canonical write in the same turn.
    // The async function also converts synchronous adapter throws to rejection.
    let folder: string | undefined;
    try {
      folder = sharedCache.folder;
    } catch {
      // The save reports invalid folder settings through the usual error path.
    }
    const identity = JSON.stringify([folder, key]);
    const existing = pendingShared.get(identity);
    if (existing) return existing;
    const started = Date.now();
    const report = (outcome: AudioPipelineOutcome): void => {
      try {
        recordVaultWrite?.(Math.max(0, Date.now() - started), outcome);
      } catch {
        // Diagnostics must not alter cache writes or recovery.
      }
    };
    report("start");
    const write = async () => {
      try {
        const saved = await sharedCache.saveAudio(text, options, audio);
        report("ok");
        return saved;
      } catch (error) {
        report("error");
        throw error;
      }
    };
    const queued = write()
      .then(async (saved) => {
        // The audio is already durable. A failed marker removal must not
        // turn a successful write into a second local audio copy.
        failedSharedKeys.delete(key);
        if (options.modelProvider === "speechify") {
          try {
            await synthesisJournal?.audioSaved(text, options);
          } catch {
            const warning =
              "Aloud: audio saved; Speechify recovery marker cleanup failed.";
            if (!reportedErrors.has(warning)) {
              reportedErrors.add(warning);
              console.warn(warning);
            }
          }
        }
        return { audio: saved };
      })
      .catch((error: unknown) => {
        failedSharedKeys.add(key);
        const reason = error instanceof Error ? error.message : String(error);
        if (!reportedErrors.has(reason)) {
          reportedErrors.add(reason);
          console.warn(
            "Aloud: shared vault cache save failed; local recovery may be required.",
            error,
          );
        }
        return undefined;
      })
      .finally(() => pendingShared.delete(identity));
    pendingShared.set(identity, queued);
    return queued;
  }

  function retryFailedSharedSave(
    text: string,
    options: TTSModelOptions,
    audio: AudioData,
    persistentError: unknown,
  ): void {
    if (
      audio.format !== "mp3" ||
      persistentError ||
      failedSharedKeys.size === 0
    )
      return;
    const key = hashAudioInputs(text, options, audio.format);
    if (failedSharedKeys.has(key)) {
      // Only reuse the bytes we already have locally. No provider API calls.
      // Never overwrite/reference an iCloud copy whose metadata is unavailable.
      enqueueSharedSave(text, options, audio, key);
    }
  }

  return {
    automaticExpiry: !persistent,
    async checkSynthesisAllowed(
      text: string,
      options: TTSModelOptions,
      retryInterruptedSpeechify = false,
    ) {
      if (options.modelProvider === "speechify") {
        if (retryInterruptedSpeechify)
          await synthesisJournal?.assertAllowed(text, options, true);
        else await synthesisJournal?.assertAllowed(text, options);
      }
    },
    async beforeSynthesisDispatch(
      text: string,
      options: TTSModelOptions,
      retryInterruptedSpeechify = false,
    ) {
      if (options.modelProvider === "speechify") {
        if (retryInterruptedSpeechify)
          await synthesisJournal?.beforeDispatch(text, options, true);
        else await synthesisJournal?.beforeDispatch(text, options);
      }
    },
    async getAudio(
      text: string,
      settings: TTSModelOptions,
      format: MediaFormat,
    ): Promise<AudioData | null> {
      let persistentError: unknown;
      try {
        const saved = await persistent?.getAudio(text, settings, format);
        if (saved) {
          // Normal hits need no synthesis-journal I/O. Retire markers on
          // successful saves, or reconcile a failed save from this session.
          // After an interrupted session a stale marker remains conservative.
          if (
            failedSharedKeys.size > 0 &&
            failedSharedKeys.delete(
              saved.verifiedCacheKey ?? hashAudioInputs(text, settings, format),
            ) &&
            settings.modelProvider === "speechify"
          ) {
            void synthesisJournal
              ?.audioSaved(text, settings)
              .catch(() => undefined);
          }
          return saved;
        }
      } catch (error) {
        persistentError = error;
      }
      // Only an explicitly saved recording may be read for a temporary
      // provider; never fall back to legacy automatic disk caches.
      if (settings.audioPersistence === "temporary") {
        if (persistentError) throw persistentError;
        return null;
      }
      // A previous recovery write may be in either store, regardless of
      // today's cache preference. Check device-local recovery first so an
      // unavailable synced legacy file cannot hide the local bytes.
      let recoveryError: unknown;
      const stores = persistent
        ? [localRecovery, () => legacyVault]
        : [() => legacyVault, recoveryCache];
      const visited = new Set<AudioCache>();
      for (const open of stores) {
        try {
          const recovery = open();
          if (visited.has(recovery)) continue;
          visited.add(recovery);
          const audio = await recovery.getAudio(text, settings, format);
          if (audio) {
            retryFailedSharedSave(text, settings, audio, persistentError);
            return audio;
          }
        } catch (error) {
          recoveryError ??= error;
        }
      }
      // Unavailable audio is not proof of a cache miss.
      if (persistentError) throw persistentError;
      if (recoveryError) throw recoveryError;
      return null;
    },
    async saveAudio(
      text: string,
      settings: TTSModelOptions,
      audio: AudioData,
    ): Promise<AudioData | void> {
      if (settings.audioPersistence === "temporary") return;
      // One durable write path for live playback and article rendering.
      // Preserve received audio in the local store only if the vault fails.
      const saved = await enqueueSharedSave(text, settings, audio);
      if (saved) return saved.audio;
      await recoveryCache().saveAudio(text, settings, audio);
    },
    async expire(ageInMillis = 1000 * 60 * 60 * 8): Promise<void> {
      if (settings.settings.cacheType === "vault") return;
      if (persistent && ageInMillis !== 0) return;
      return recoveryCache().expire(ageInMillis);
    },
    async getStorageSize(): Promise<number> {
      return recoveryCache().getStorageSize();
    },

    async destroy() {
      // Drain queued writes on normal plugin unload rather than abandon them.
      await Promise.all(pendingShared.values());
    },
  };
}

export function obsidianFileVault(app: App): AudioCache {
  const vault = app.vault;
  const cachedir = ".tts";
  // Default format reserved for future use when upgrading existing entries

  return {
    async getAudio(
      text: string,
      settings: TTSModelOptions,
      format: MediaFormat,
    ): Promise<AudioData | null> {
      const str = hashAudioInputs(text, settings, format);
      const filepath = normalizePath(`/${cachedir}/${str}.${format}`);
      const exists = await vault.adapter.exists(filepath);
      if (!exists) {
        return null;
      } else {
        const data = await vault.adapter.readBinary(filepath);
        return { data, format };
      }
    },
    async saveAudio(
      text: string,
      settings: TTSModelOptions,
      audio: AudioData,
    ): Promise<void> {
      const str = hashAudioInputs(text, settings, audio.format);
      const filepath = normalizePath(`/${cachedir}/${str}.${audio.format}`);

      const exists = await vault.adapter.exists(normalizePath(`/${cachedir}`));
      if (!exists) {
        await vault.adapter.mkdir(normalizePath(`/${cachedir}`));
      }
      await vault.adapter.writeBinary(filepath, audio.data);
    },
    async expire(ageInMillis = 1000 * 60 * 60 * 8): Promise<void> {
      const exists = await vault.adapter.exists(normalizePath(`/${cachedir}`));
      if (!exists) {
        return;
      }
      const listed = await vault.adapter.list(".tts");
      for (const file of listed.files) {
        const stats = await vault.adapter.stat(file);
        if (stats) {
          const tooOld = stats.mtime + ageInMillis < Date.now().valueOf();
          if (tooOld) {
            await vault.adapter.remove(file);
          }
        }
      }
    },

    async getStorageSize(): Promise<number> {
      const listed = await vault.adapter.list(".tts");
      let total = 0;
      for (const file of listed.files) {
        const stats = await vault.adapter.stat(file);
        if (stats) {
          total += stats.size;
        }
      }
      return total;
    },
  };
}
