import { App, Plugin, PluginSettingTab } from "obsidian";
import { parseExclusions } from "../ContextExclusions";
import * as React from "react";
import { observer } from "mobx-react-lite";
import { Root, createRoot } from "react-dom/client";
import { AudioStore } from "open-tts";
import { TTSPluginSettingsStore } from "open-tts";
import { TTSSettingsTabComponent } from "@open-tts/ui";
import { ObsidianTooltipProvider } from "../util/ObsidianTooltipService";

export class TTSSettingTab extends PluginSettingTab {
  settings: TTSPluginSettingsStore;
  mainPlayer: AudioStore;
  miniPlayer: AudioStore;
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
    const containerEl = this.containerEl;
    containerEl.empty();
    this.containerRoot = createRoot(containerEl);
    this.containerRoot.render(
      <ObsidianTooltipProvider>
        <div className="tts-aloud-settings">
          <TTSSettingsTabComponent
            store={this.settings}
            player={this.mainPlayer}
            version={this.installedVersion}
          />
          <ListeningViewSetting store={this.settings} />
          <ExclusionSettings store={this.settings} />
        </div>
      </ObsidianTooltipProvider>,
    );
  }
  hide() {
    super.hide();
    this.containerRoot?.unmount();
    this.containerRoot = null;
  }
}

const ListeningViewSetting = observer(function ListeningViewSetting({
  store,
}: {
  store: TTSPluginSettingsStore;
}) {
  const [error, setError] = React.useState("");
  return (
    <section>
      <h3>Listening View</h3>
      <label>
        <input
          type="checkbox"
          checked={store.settings.autoOpenListeningView}
          onChange={(event) => {
            setError("");
            void store
              .updateSettings({
                autoOpenListeningView: event.currentTarget.checked,
              })
              .catch(() => setError("Could not save Listening View setting."));
          }}
        />
        Open Listening View automatically
      </label>
      <p>
        On mobile, open the reader when selecting a note. Choose Edit note to
        return to the Markdown editor.
      </p>
      <p role="status">{error}</p>
    </section>
  );
});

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
      <ArticleRenderSetting store={store} />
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

const ArticleRenderSetting = observer(function ArticleRenderSetting({
  store,
}: {
  store: TTSPluginSettingsStore;
}) {
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState("");
  return (
    <section>
      <h3>Background article rendering</h3>
      <label>
        <input
          type="checkbox"
          checked={store.settings.autoRenderArticle === true}
          disabled={saving}
          onChange={async (event) => {
            const enabled = event.currentTarget.checked;
            setSaving(true);
            setError("");
            try {
              await store.updateSettings({ autoRenderArticle: enabled });
            } catch {
              setError(
                "Could not save setting. Check settings before restarting.",
              );
            } finally {
              setSaving(false);
            }
          }}
        />
        Prepare entire articles while listening
      </label>
      <p>
        Off by default. May use provider credits beyond the part you listen to.
        Uses configured provider limits; stopping or switching readings stops
        background work. Ordinary playback and manual rendering are unaffected.
      </p>
      <p role="status">{error}</p>
    </section>
  );
});
