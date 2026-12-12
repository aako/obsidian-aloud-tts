export interface SystemVoiceInfo {
  name: string;
  language: string;
  local: boolean;
  default: boolean;
}

export interface SystemVoiceReport {
  available: boolean;
  voices: SystemVoiceInfo[];
  error?: string;
}

/** Enumeration only: no speech, network requests or note contents. */
export function systemVoiceReport(
  speech: Pick<SpeechSynthesis, "getVoices"> | undefined,
): SystemVoiceReport {
  if (!speech) return { available: false, voices: [] };
  try {
    const voices = speech.getVoices().map((voice) => ({
      name: voice.name,
      language: voice.lang,
      local: voice.localService === true,
      default: voice.default === true,
    }));
    return { available: true, voices };
  } catch {
    return {
      available: true,
      voices: [],
      error: "The host could not enumerate system voices.",
    };
  }
}
