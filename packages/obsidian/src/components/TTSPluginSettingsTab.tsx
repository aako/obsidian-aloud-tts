import { App, Plugin, PluginSettingTab } from "obsidian";
import { parseExclusions } from "../ContextExclusions";
import * as React from "react";
import { Root, createRoot } from "react-dom/client";
import { AudioStore } from "open-tts";
import { TTSPluginSettingsStore } from "open-tts";
import { TTSSettingsTabComponent } from "@open-tts/ui";
import { ObsidianTooltipProvider } from "../util/ObsidianTooltipService";

export class TTSSettingTab extends PluginSettingTab {
  settings: TTSPluginSettingsStore;
  mainPlayer: AudioStore;
  miniPlayer: AudioStore;
  wasPlaying: boolean = false;
  containerRoot: Root | null = null;
  private readonly installedVersion: string;

  constructor(
    app: App,
    plugin: Plugin,
    settings: TTSPluginSettingsStore,
    player: AudioStore,
  ) {
    super(app, plugin);
    this.installedVersion = plugin.manifest.version;
    this.settings = settings;
    this.mainPlayer = player;
  }

  display(): void {
    this.wasPlaying = this.mainPlayer.activeText?.isPlaying || false;
    const containerEl = this.containerEl;
    containerEl.empty();
    this.containerRoot = createRoot(containerEl);
    this.containerRoot.render(
      <ObsidianTooltipProvider>
        <TTSSettingsTabComponent
          store={this.settings}
          player={this.mainPlayer}
          version={this.installedVersion}
        />
        <ExclusionSettings store={this.settings} />
      </ObsidianTooltipProvider>,
    );
  }
  hide() {
    super.hide();
    this.containerRoot?.unmount();
    this.containerRoot = null;
    if (this.wasPlaying) {
      this.mainPlayer.activeText?.play();
    }
  }
}

const exclusionExamples = [
  "path: Private/",
  "path: Example.md",
  "property: aloud_disabled = true",
  "view: custom-player",
].join("\n");

function ExclusionSettings({ store }: { store: TTSPluginSettingsStore }) {
  const [draft, setDraft] = React.useState(
    typeof store.settings.contextExclusions === "string"
      ? store.settings.contextExclusions
      : "",
  );
  const [message, setMessage] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  return (
    <details>
      <summary>Advanced</summary>
      <h3>Exclusions</h3>
      <p>Any matching rule excludes the note or view.</p>
      <p>Use one rule per line. End folder paths with a slash.</p>
      <p>Quote string property values.</p>
      <pre>{exclusionExamples}</pre>
      <textarea
        aria-label="Exclusion rules"
        rows={5}
        style={{ width: "100%" }}
        value={draft}
        onChange={(event) => {
          setDraft(event.currentTarget.value);
          setMessage("");
        }}
      />
      <button
        type="button"
        disabled={saving}
        onClick={async () => {
          try {
            parseExclusions(draft);
            setSaving(true);
            await store.updateSettings({ contextExclusions: draft.trim() });
            setMessage("Exclusions saved.");
          } catch (error) {
            setMessage(
              error instanceof Error
                ? error.message
                : "Could not save exclusions.",
            );
          } finally {
            setSaving(false);
          }
        }}
      >
        Save exclusions
      </button>
      <p role="status">{message}</p>
    </details>
  );
}
