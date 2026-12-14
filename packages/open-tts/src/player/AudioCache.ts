import { hashString } from "../util/Minhash";
import { AudioData, MediaFormat, TTSModelOptions } from "../models/tts-model";
import { speechifyRequestPlan } from "../models/speechifyPronunciation";
import { voiceHash } from "./TTSPluginSettings";

export interface AudioCache {
  getAudio(
    text: string,
    settings: TTSModelOptions,
    format: MediaFormat,
  ): Promise<AudioData | null>;
  saveAudio(
    text: string,
    settings: TTSModelOptions,
    audio: AudioData,
  ): Promise<AudioData | void>;
  /** Optional crash-recovery guard (used by Obsidian Speechify only). */
  checkSynthesisAllowed?(
    text: string,
    settings: TTSModelOptions,
    retryInterruptedSpeechify?: boolean,
  ): Promise<void>;
  beforeSynthesisDispatch?(
    text: string,
    settings: TTSModelOptions,
    retryInterruptedSpeechify?: boolean,
  ): Promise<void>;
  /** Recovery stores must not automatically discard the only audio copy. */
  readonly automaticExpiry?: boolean;
  expire(ageInMillis: number): Promise<void>;

  /** Get's the cache's usage in bytes */
  getStorageSize(): Promise<number>;
}

export function hashAudioInputs(
  text: string,
  settings: TTSModelOptions,
  format: MediaFormat,
): string {
  const plan = speechifyRequestPlan(
    text,
    settings.model,
    settings.speechifyPronunciations,
  );
  const voice = voiceHash(
    plan.model === settings.model
      ? settings
      : { ...settings, model: plan.model },
  );
  let identity = `${voice}|${format}|${plan.input}`;
  if (plan.language) {
    identity = `speechify-language-v1|${JSON.stringify([voice, format, plan.input, plan.language, plan.pronunciations])}`;
  } else if (plan.pronunciations.length) {
    identity = `speechify-native-v1|${JSON.stringify([voice, format, plan.input, plan.pronunciations])}`;
  }
  if (settings.audioPersistence === "temporary") {
    identity = `local-audio-v1|${JSON.stringify([settings.modelProvider, identity])}`;
  }
  return hashString(identity, 64).toString(16);
}

export function memoryStorage(): AudioCache {
  const audios: Record<string, AudioData> = {};

  return {
    async getAudio(
      text: string,
      settings: TTSModelOptions,
      format: MediaFormat,
    ): Promise<AudioData | null> {
      return audios[hashAudioInputs(text, settings, format)] || null;
    },
    async saveAudio(
      text: string,
      settings: TTSModelOptions,
      audio: AudioData,
    ): Promise<void> {
      audios[hashAudioInputs(text, settings, audio.format)] = audio;
    },
    async expire(ageInMillis: number): Promise<void> {
      // meh
    },

    async getStorageSize(): Promise<number> {
      return Object.values(audios)
        .map((x) => x.data.byteLength)
        .reduce((a, b) => a + b, 0);
    },
  };
}
