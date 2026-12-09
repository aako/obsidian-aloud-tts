export type PlaybackEngine = "stable" | "experimental";

/** The preference is local to this WebView/device, never vault-synced data. */
export class PlaybackEnginePreference {
  private readonly key: string;

  constructor(
    vaultName: string,
    private readonly storage?: Pick<Storage, "getItem" | "setItem">,
  ) {
    this.key = `aloud-ios-fork:playback-engine:v1:${vaultName}`;
  }

  read(): PlaybackEngine {
    try {
      return this.storage?.getItem(this.key) === "experimental"
        ? "experimental"
        : "stable";
    } catch {
      return "stable";
    }
  }

  write(engine: PlaybackEngine): boolean {
    try {
      if (!this.storage) return false;
      this.storage.setItem(this.key, engine);
      return this.read() === engine;
    } catch {
      return false;
    }
  }
}

export function localPlaybackEnginePreference(
  vaultName: string,
): PlaybackEnginePreference {
  try {
    return new PlaybackEnginePreference(vaultName, window.localStorage);
  } catch {
    return new PlaybackEnginePreference(vaultName);
  }
}
