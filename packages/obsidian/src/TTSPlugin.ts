import { TTSCodeMirror } from "./TTSCodemirror";
import { systemVoiceReport } from "./SystemVoiceCapabilities";
import {
  DEFAULT_KOKORO_PRECISION,
  DEFAULT_KOKORO_VOICE,
  kokoroInstallation,
  type KokoroPrecision,
  type KokoroVoice,
  verifyModelAsset,
} from "./KokoroAssets";
import { probeKokoroRuntime, type ProbeGPU } from "./KokoroRuntimeProbe";
import { isVaultFileExcluded } from "./ContextExclusions";
import { createPlayerSynchronizer } from "@open-tts/ui";

import {
  MarkdownView,
  Modal,
  Setting,
  Plugin,
  Notice,
  TFile,
  TFolder,
  addIcon,
  requestUrl,
} from "obsidian";
import { ReadingProgress } from "./ReadingProgress";
import { ArticleCache } from "./ArticleCache";
import {
  PersistentVaultCache,
  ensureFolder,
  readSnapshot,
  writeSnapshot,
} from "./PersistentVaultCache";
import {
  azureRequestGate,
  validAzureLedger,
  googleChirpRequestGate,
  speechifyRequestGate,
  configureSpeechifyTransport,
  parseSpeechifyPronunciations,
} from "open-tts";
import { AloudMediaSession } from "./MediaSessionController";
import { createObsidianSpeechifyTransport } from "./SpeechifyNativeTransport";
import { SpeechifySynthesisJournal } from "./SpeechifySynthesisJournal";
import { TTSSettingTab } from "./components/TTSPluginSettingsTab";
import { AudioSink } from "open-tts";
import { WebAudioSink } from "open-tts/browser";
import { AudioStore, loadAudioStore } from "open-tts";
import { AudioSystem, createAudioSystem } from "open-tts";
import { ChunkLoader } from "open-tts";
import {
  MARKETING_NAME,
  TTSPluginSettingsStore,
  pluginSettingsStore,
} from "open-tts";
import { ObsidianBridge, ObsidianBridgeImpl } from "./ObsidianBridge";
import { configurableAudioCache } from "./ObsidianPlayer";
import { ProxiedTTSModel } from "./ProxiedTTSModel";
import { TTSEditorAction } from "./TTSEditorAction";
import { DetachedPlayerHost } from "./components/DetachedPlayer";
import { GlobalMobilePlayerHost } from "./components/GlobalMobilePlayer";
import { ReadingViewHighlight } from "./ReadingViewHighlight";

// standard lucide.dev icon, but for some reason not working as a ribbon icon without registering it
// https://lucide.dev/icons/audio-lines
addIcon(
  "audio-lines",
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-audio-lines"><path d="M2 10v3"/><path d="M6 6v11"/><path d="M10 3v18"/><path d="M14 8v7"/><path d="M18 5v13"/><path d="M22 10v3"/></svg>',
);

export default class TTSPlugin extends Plugin {
  settings: TTSPluginSettingsStore;

  system: AudioSystem;
  bridge: ObsidianBridge;
  cache: { destroy: () => void | Promise<void> } | undefined;
  editorAction: TTSEditorAction | undefined;
  detachedPlayerHost: DetachedPlayerHost | undefined;
  globalMobilePlayerHost: GlobalMobilePlayerHost | undefined;
  private _playerSyncDisposer: (() => void) | undefined;
  private progress: ReadingProgress;
  private mediaSession?: AloudMediaSession;
  private readingHighlight?: ReadingViewHighlight;
  private articleCache?: ArticleCache;
  private checkingKokoroAssets = false;

  get player(): AudioStore {
    return this.system.audioStore;
  }

  get audio(): AudioSink {
    return this.system.audioSink;
  }

  private openKokoroAssetReport(): void {
    const modal = new Modal(this.app);
    modal.titleEl.setText("Kokoro Asset Check");
    modal.contentEl.createEl("p", {
      text: "Read-only verification of the proposed weight and one audition voice. No model download or inference is installed. Reading iCloud files may cause the OS to download them.",
    });
    let precision: KokoroPrecision = DEFAULT_KOKORO_PRECISION;
    let voice: KokoroVoice = DEFAULT_KOKORO_VOICE;
    const folder = modal.contentEl.createEl("p");
    const output = modal.contentEl.createEl("pre");
    const progress = modal.contentEl.createEl("progress");
    const showSelection = (): void => {
      const installation = kokoroInstallation(precision, voice);
      folder.setText(installation.folder);
      progress.max = installation.assets.length;
      progress.value = 0;
      output.setText(
        `Selected assets: ${(installation.assets.reduce((sum, asset) => sum + asset.size, 0) / 1_000_000).toFixed(1)} MB. Runtime not included.`,
      );
    };
    const modelSetting = new Setting(modal.contentEl)
      .setName("Model precision")
      .setDesc("Verify only the selected model. No automatic fallback.");
    let disableSelection = (_disabled: boolean): void => {};
    modelSetting.addDropdown((dropdown) => {
      disableSelection = (disabled) => {
        dropdown.setDisabled(disabled);
      };
      dropdown
        .addOption("fp32", "FP32 (full precision)")
        .addOption("fp16", "FP16 (half precision)")
        .addOption("q8", "Q8 (8-bit)")
        .setValue(precision)
        .onChange((value) => {
          if (value !== "fp32" && value !== "fp16" && value !== "q8") return;
          precision = value;
          showSelection();
        });
    });
    let disableVoice = (_disabled: boolean): void => {};
    new Setting(modal.contentEl)
      .setName("Audition voice")
      .addDropdown((dropdown) => {
        disableVoice = (disabled) => {
          dropdown.setDisabled(disabled);
        };
        dropdown
          .addOption("am_michael", "Michael")
          .addOption("am_onyx", "Onyx")
          .setValue(voice)
          .onChange((value) => {
            if (value !== "am_michael" && value !== "am_onyx") return;
            voice = value;
            showSelection();
          });
      });
    showSelection();
    const gpu = "gpu" in navigator;
    modal.contentEl.createEl("p", {
      text: `Host API exposure: WebGPU ${gpu ? "present" : "absent"}; WebAssembly ${typeof WebAssembly !== "undefined" ? "present" : "absent"}. Neither proves inference works.`,
    });
    new Setting(modal.contentEl).addButton((button) =>
      button.setButtonText("Verify Local Files").onClick(async () => {
        if (
          this.checkingKokoroAssets ||
          this.player.activeText ||
          this.player.exportProgress ||
          this.articleCache?.isBusy
        ) {
          new Notice(
            "Stop playback and rendering before verifying model files.",
          );
          return;
        }
        this.checkingKokoroAssets = true;
        const installation = kokoroInstallation(precision, voice);
        button.setDisabled(true);
        disableSelection(true);
        disableVoice(true);
        progress.value = 0;
        const lines: string[] = [];
        try {
          for (const asset of installation.assets) {
            output.setText([...lines, `Checking ${asset.path}…`].join("\n"));
            const status = await verifyModelAsset(
              this.app.vault.adapter,
              installation.folder,
              asset,
            );
            lines.push(`${asset.path}: ${status}`);
            progress.value += 1;
          }
          output.setText(
            [...lines, "Runtime and tokenizer not verified."].join("\n"),
          );
        } catch {
          output.setText("Asset check failed. No files changed.");
        } finally {
          this.checkingKokoroAssets = false;
          disableSelection(false);
          disableVoice(false);
          button.setDisabled(false);
        }
      }),
    );
    const runtimeProgress = modal.contentEl.createEl("progress");
    runtimeProgress.max = 2;
    runtimeProgress.value = 0;
    const runtimeOutput = modal.contentEl.createEl("pre");
    new Setting(modal.contentEl).addButton((button) =>
      button.setButtonText("Probe Runtime").onClick(async () => {
        if (
          this.checkingKokoroAssets ||
          this.player.activeText ||
          this.player.exportProgress ||
          this.articleCache?.isBusy
        ) {
          new Notice("Stop playback and rendering before probing the runtime.");
          return;
        }
        this.checkingKokoroAssets = true;
        button.setDisabled(true);
        runtimeProgress.value = 0;
        runtimeOutput.setText("Checking WASM and WebGPU…");
        try {
          const report = await probeKokoroRuntime(
            (navigator as Navigator & { gpu?: ProbeGPU }).gpu,
            typeof WebAssembly === "undefined" ? undefined : WebAssembly,
            (done) => (runtimeProgress.value = done),
          );
          runtimeOutput.setText(
            JSON.stringify(report, null, 2) +
              "\nNo model loaded. Adapter limits are not total available memory.",
          );
        } catch {
          runtimeOutput.setText("Runtime probe failed.");
        } finally {
          this.checkingKokoroAssets = false;
          button.setDisabled(false);
        }
      }),
    );
    modal.open();
  }

  private openSystemVoiceReport(): void {
    const modal = new Modal(this.app);
    modal.titleEl.setText("System Voice Availability");
    modal.contentEl.createEl("p", {
      text: "Experimental capability check only. This does not play audio, change settings or request synthesis.",
    });
    const actions = new Setting(modal.contentEl);
    const output = modal.contentEl.createEl("pre");
    const refresh = (): void => {
      const report = systemVoiceReport(window.speechSynthesis);
      output.setText(JSON.stringify(report, null, 2));
    };
    actions.addButton((button) =>
      button.setButtonText("Refresh").onClick(refresh),
    );
    actions.addButton((button) =>
      button.setButtonText("Copy Report").onClick(async () => {
        try {
          await navigator.clipboard.writeText(output.textContent ?? "");
          new Notice("System voice report copied.");
        } catch {
          new Notice("Could not copy report. Select the report text instead.");
        }
      }),
    );
    modal.open();
    refresh();
  }

  private openPronunciationDictionary(): void {
    const original = this.settings.settings.speechifyPronunciations ?? "";
    const modal = new Modal(this.app);
    modal.titleEl.setText("Speechify Pronunciation Dictionary");
    // Keep actions above the editor, where the phone keyboard is less likely
    // to obscure them. Obsidian owns the scrollable modal and keyboard inset.
    const actions = new Setting(modal.contentEl);
    const input = modal.contentEl.createEl("textarea");
    input.value = original;
    input.rows = this.bridge.isMobile() ? 4 : 8;
    input.style.width = "100%";
    input.setAttribute("aria-label", "Pronunciation rules");
    modal.contentEl.createEl("p", {
      text: "One rule per line. Matches ignore case. Your note is unchanged.",
    });
    modal.contentEl.createEl("pre", {
      text: "word = spoken text\nword = ipa: /phonetic transcription/\nword = alias: spoken text\nword = lang: fr-FR",
    });
    modal.contentEl.createEl("p", {
      text: "Language rules apply to the entire matching chunk. On Simba 3.2, matching IPA or language rules use 3.5; aliases use spelling substitutions.",
    });
    modal.contentEl.createEl("p", {
      text: "Saving stops playback. Resume your reading to hear the correction. Changed audio may use your Speechify allowance.",
    });
    actions.addButton((button) =>
      button.setButtonText("Cancel").onClick(() => modal.close()),
    );
    actions.addButton((button) =>
      button
        .setButtonText("Save")
        .setCta()
        .onClick(async () => {
          if (this.settings.settings.modelProvider !== "speechify") {
            new Notice("Select Speechify before saving.");
            return;
          }
          if (this.articleCache?.isBusy || this.player.exportProgress) {
            new Notice("Finish or pause article caching and export first.");
            return;
          }
          if (
            (this.settings.settings.speechifyPronunciations ?? "") !== original
          ) {
            new Notice("Dictionary changed. Reopen it before saving.");
            return;
          }
          const value = input.value.trim();
          try {
            parseSpeechifyPronunciations(value);
          } catch (error) {
            new Notice(
              error instanceof Error
                ? error.message
                : "Invalid pronunciation rules.",
            );
            return;
          }
          if (value === original) {
            modal.close();
            return;
          }
          button.setDisabled(true);
          try {
            await this.settings.updateSettings({
              speechifyPronunciations: value,
            });
            modal.close();
            new Notice("Pronunciations saved. Review changes when resuming.");
          } catch {
            new Notice("Could not save pronunciation settings. Try again.");
            button.setDisabled(false);
          }
        }),
    );
    modal.open();
  }

  async onload() {
    await this.loadSettings();
    this.addRibbonIcon("audio-lines", "Aloud Activity", () =>
      this.bridge.openPlaybackDashboard?.(),
    );

    // A cache key is independent of vault path, but reading checkpoints and
    // article job metadata aren't. Follow Obsidian's file AND folder renames.
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (
          !(file instanceof TFolder) &&
          !(file instanceof TFile && file.extension === "md")
        )
          return;
        const newPath = file.path;
        void (async () => {
          try {
            await this.progress.relocatePaths(oldPath, newPath);
            await this.articleCache?.relocatePaths(oldPath, newPath);
          } catch {
            // Avoid logging private vault paths.
            new Notice(
              "Aloud could not update all moved-article metadata. Audio was not deleted. Check reading progress and article jobs.",
            );
          }
        })();
      }),
    );

    // add right click menu to play selection
    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor, view) => {
        if (
          this.bridge.isExcludedContext ||
          this.bridge.isFileExcluded?.(view.file)
        )
          return;
        menu.addItem((item) => {
          item
            .setTitle(`${MARKETING_NAME}: Play selection`)
            .setIcon("play")
            .onClick(async () => {
              await this.bridge.triggerSelection(view.file, editor, {
                extendShort: true,
              });
            });
        });
        menu.addItem((item) => {
          item
            .setTitle(
              `${MARKETING_NAME}: Generate Audio from Clipboard (Uses TTS)`,
            )
            .setIcon("clipboard")
            .onClick(async () => {
              if (this.bridge.isFileExcluded?.(view.file)) return;
              const text = await navigator.clipboard.readText();
              if (this.bridge.isFileExcluded?.(view.file)) return;
              this.bridge.exportAudio(text, true);
            });
        });
        menu.addItem((item) => {
          item
            .setTitle(`${MARKETING_NAME}: Export Cached Selection Audio`)
            .setIcon("file-audio")
            .onClick(async () => {
              await this.bridge.openArticleCache("selection");
            });
        });
      }),
    );

    // Also add a command that can perform the same play selection.
    // This will always initiate new audio.
    this.addCommand({
      id: "play-selection",
      name: "Play selection",
      checkCallback: (checking) => {
        if (this.bridge.isExcludedContext) return false;
        if (checking) return true;
        this.bridge.playSelection();
      },
    });
    this.addCommand({
      id: "save-document-audio",
      name: "Save document as audio",
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        const busy = !!this.player.exportProgress;
        if (this.bridge.isExcludedContext) return false;
        if (checking) {
          return !!view && !busy;
        }
        this.bridge.saveDocumentAudio().catch((ex) => {
          console.error("Couldn't save document audio!", ex);
        });
      },
    });
    this.addCommand({
      id: "play-clipboard",
      name: "Play from clipboard",
      checkCallback: (checking) => {
        if (this.bridge.isExcludedContext) return false;
        if (checking) return true;
        void this.bridge.playClipboard();
      },
    });

    this.addCommand({
      id: "resume-last-reading",
      name: "Resume last reading (saved progress)",
      callback: () => void this.bridge.resumeSavedReading(),
    });

    this.addCommand({
      id: "start-over",
      name: "Start Over (first sentence)",
      callback: () => void this.bridge.startOver(),
    });
    this.addCommand({
      id: "precache-article",
      name: "Pre-cache current article audio",
      callback: () => void this.bridge.openArticleCache("document"),
    });
    this.addCommand({
      id: "manage-article-cache",
      name: "Open Audio Library",
      callback: () => void this.bridge.openArticleCache("manage"),
    });

    this.addCommand({
      id: "speechify-pronunciation-dictionary",
      name: "Speechify: Edit pronunciation dictionary",
      checkCallback: (checking) => {
        if (this.settings.settings.modelProvider !== "speechify") return false;
        if (!checking) this.openPronunciationDictionary();
        return true;
      },
    });

    this.addCommand({
      id: "inspect-system-voices",
      name: "Advanced: Inspect system voices",
      callback: () => this.openSystemVoiceReport(),
    });

    this.addCommand({
      id: "inspect-kokoro-assets",
      name: "Advanced: Inspect Kokoro assets",
      callback: () => this.openKokoroAssetReport(),
    });

    // Editor action button - always present, behavior differs by platform
    this.editorAction = new TTSEditorAction(
      this,
      this.player,
      this.settings,
      this.bridge,
      this.audio,
    );
    this.editorAction.register();
    this.detachedPlayerHost = new DetachedPlayerHost(
      this.addStatusBarItem(),
      this.player,
      this.settings,
      this.audio,
      this.bridge,
    );
    this.globalMobilePlayerHost = new GlobalMobilePlayerHost(
      this.player,
      this.settings,
      this.bridge,
      this.app,
    );

    // this pause/resumes the current audio, or initiates a new audio if nothing is playing
    this.addCommand({
      id: "play-pause",
      name: "Play/pause",
      checkCallback: (checking) => {
        const active = this.player.activeText;
        if (checking) return !this.bridge.isExcludedContext;
        if (this.bridge.isExcludedContext) return;
        if (
          !active ||
          (this.bridge.activeMarkdownPath &&
            active.audio.sourcePath !== this.bridge.activeMarkdownPath)
        ) {
          this.bridge.playSelection();
        } else if (this.player.activeText?.isPlaying) {
          this.player.activeText?.pause();
        } else {
          if (active.position < 0) active.setPosition(0);
          active.play();
        }
      },
    });

    this.addCommand({
      id: "increase-playback-speed",
      name: "Increase playback speed",
      checkCallback: (checking) => {
        if (checking) {
          return this.settings.settings.playbackSpeed < 2.5;
        }
        this.settings.setSpeed(this.settings.settings.playbackSpeed + 0.1);
      },
    });

    this.addCommand({
      id: "decrease-playback-speed",
      name: "Decrease playback speed",
      checkCallback: (checking) => {
        if (checking) {
          return this.settings.settings.playbackSpeed > 0.5;
        }
        this.settings.setSpeed(this.settings.settings.playbackSpeed - 0.1);
      },
    });

    this.addCommand({
      id: "go-to-sentence",
      name: "Go to sentence",
      callback: () => {
        this.globalMobilePlayerHost?.openControls("sentence");
      },
    });
    this.addCommand({
      id: "playback-speed",
      name: "Playback speed",
      callback: () => {
        this.globalMobilePlayerHost?.openControls("speed");
      },
    });

    this.addCommand({
      id: "playback-diagnostics",
      name: "Playback diagnostics",
      callback: () => {
        if (!this.globalMobilePlayerHost?.openControls("diagnostics"))
          void this.bridge.copyPlaybackDiagnostics();
      },
    });

    // track navigation
    this.addCommand({
      id: "next-track",
      name: "Next track",
      checkCallback: (checking) => {
        if (checking) return !!this.player.activeText;
        this.player.activeText?.goToNext();
      },
    });

    this.addCommand({
      id: "previous-track",
      name: "Previous track",
      checkCallback: (checking) => {
        if (checking) return !!this.player.activeText;
        const active = this.player.activeText;
        if (active?.position === 0)
          active.setPosition(active.audio.chunks.length - 1);
        else active?.goToPrevious();
      },
    });

    for (const [direction, offset] of [
      ["backward", -15],
      ["forward", 15],
    ] as const) {
      this.addCommand({
        id: `seek-${direction}-15`,
        name: `Seek ${direction} 15 seconds`,
        checkCallback: (checking) => {
          const stable = this.player.activeText;
          if (!stable) return false;
          if (!checking) {
            const target = this.audio.currentTime + offset;
            if (target < 0) stable.goToPrevious();
            else this.audio.currentTime = target;
          }
          return true;
        },
      });
    }

    this.addCommand({
      id: "stop-playback",
      name: "Stop playback",
      checkCallback: (checking) => {
        if (!this.player.activeText) return false;
        if (!checking) {
          this.bridge.cancelPendingReading?.();
          this.player.closePlayer();
        }
        return true;
      },
    });

    this.addCommand({
      id: "toggle-autoscroll",
      name: "Toggle autoscroll focus",
      checkCallback: (checking) => {
        const hasSettings = !!this.settings;
        if (checking) {
          return hasSettings;
        }
        const newValue = !this.player.autoScrollEnabled;
        if (newValue) {
          this.player.enableAutoScrollAndScrollToCurrent();
        } else {
          this.player.disableAutoScroll();
        }
        // Persist the setting
        this.settings.updateSettings({ autoScrollPlayerView: newValue });
      },
    });

    this.addCommand({
      id: "jump-to-playing-line",
      name: "Jump to playing line",
      checkCallback: (checking) => {
        if (!this.player.activeText?.currentChunk) return false;
        if (!checking && !this.globalMobilePlayerHost?.returnToSpokenText())
          this.bridge.jumpToPlayingLine();
        return true;
      },
    });
    this.addCommand({
      id: "retry-current-sentence",
      name: "Retry current sentence from buffered audio",
      checkCallback: (checking) => {
        if (!this.player.activeText?.currentChunk) return false;
        if (!checking) this.bridge.retryCurrentSentence();
        return true;
      },
    });

    this._playerSyncDisposer = createPlayerSynchronizer(
      this.player,
      this.bridge,
    );
    this.readingHighlight = new ReadingViewHighlight(
      this.app,
      this.player,
      this.bridge,
    );
    this.registerEditorExtension(
      TTSCodeMirror(this.player, this.settings, this.audio, this.bridge),
    );

    // This adds a settings tab so the user can configure various aspects of the plugin
    this.addSettingTab(
      new TTSSettingTab(this.app, this, this.settings, this.player),
    );
  }

  async onunload(): Promise<void> {
    this.bridge?.cancelPendingReading?.();
    // Do not retain an Obsidian-specific transport after the plugin unloads.
    configureSpeechifyTransport();
    await this.articleCache?.stop();
    await this.progress?.stop();
    this.mediaSession?.destroy();
    this.readingHighlight?.destroy();
    this.detachedPlayerHost?.destroy();
    this.globalMobilePlayerHost?.destroy();
    this.editorAction?.destroy();
    this._playerSyncDisposer?.();
    this.player?.destroy();
    this.audio?.destroy();
    this.bridge?.destroy();
    await this.cache?.destroy();
  }

  async loadSettings() {
    // Obsidian's native HTTP API bypasses WebView CORS on macOS and iOS.
    // It buffers complete responses, matching Aloud's chunk-based playback.
    // Never try fetch first and retry a failed POST here: the first request
    // might have reached Speechify and incurred a charge.
    configureSpeechifyTransport(createObsidianSpeechifyTransport(requestUrl));
    this.settings = await pluginSettingsStore(
      () => this.loadData(),
      (data) => this.saveData(data),
      () => {
        if (!this.system) return;
        this.bridge?.cancelPendingReading?.();
        this.articleCache?.stopForRenderingChange();
        this.player.cancelExport();
        const active = this.player.activeText;
        if (!active?.audio.recording) {
          this.player.closePlayer();
          if (active)
            new Notice(
              "Audio settings changed. Resume to review the recording.",
            );
        }
      },
    );

    // Ledger writes must finish before an Azure network request may begin.
    // Keep this separate from data.json so frequent reservations never clobber settings.
    const adapter = this.app.vault.adapter;
    const ledgerFolder = `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    const ledgerBase = `${ledgerFolder}/azure-usage`;
    try {
      const stored = await readSnapshot(adapter, ledgerBase, validAzureLedger);
      let generation = stored?.generation ?? 0;
      azureRequestGate.initialize(
        stored?.value ?? {
          month: new Date().toISOString().slice(0, 7),
          characters: 0,
          starts: [],
          blockedUntil: 0,
        },
        async (value) => {
          await ensureFolder(adapter, ledgerFolder);
          // Two identical reservations, one per slot, so fallback can't undercount.
          await writeSnapshot(adapter, ledgerBase, ++generation, value);
          await writeSnapshot(adapter, ledgerBase, ++generation, value);
        },
      );
    } catch (error) {
      // Fail CLOSED: the gate remains uninitialized if the ledger cannot be read.
      // Cached playback and non-Azure providers remain available.
      console.error(
        "Aloud: Azure ledger unavailable; synthesis disabled",
        error,
      );
      new Notice(
        "Aloud: Azure usage ledger unavailable. Azure generation is disabled; cached audio can still play.",
      );
    }
    // Separate durable local ledger: Chirp use must never share Azure's budget.
    const googleLedgerBase = `${ledgerFolder}/google-chirp-usage`;
    try {
      const saved = await readSnapshot(
        adapter,
        googleLedgerBase,
        validAzureLedger,
      );
      let generation = saved?.generation ?? 0;
      googleChirpRequestGate.initialize(
        saved?.value ?? {
          month: new Date().toISOString().slice(0, 7),
          characters: 0,
          starts: [],
          blockedUntil: 0,
        },
        async (value) => {
          await ensureFolder(adapter, ledgerFolder);
          await writeSnapshot(adapter, googleLedgerBase, ++generation, value);
          await writeSnapshot(adapter, googleLedgerBase, ++generation, value);
        },
      );
    } catch (error) {
      console.error(
        "Aloud: Google Chirp ledger unavailable; synthesis disabled",
        error,
      );
      new Notice(
        "Aloud: Google Chirp ledger unavailable. Google synthesis is disabled; cached audio can still play.",
      );
    }
    // Speechify reservations are independent from Azure and Google. Default
    // synthesis budget is zero until the user explicitly chooses a local cap.
    const speechifyLedgerBase = `${ledgerFolder}/speechify-usage`;
    try {
      const saved = await readSnapshot(
        adapter,
        speechifyLedgerBase,
        validAzureLedger,
      );
      let generation = saved?.generation ?? 0;
      speechifyRequestGate.initialize(
        saved?.value ?? {
          month: new Date().toISOString().slice(0, 7),
          characters: 0,
          starts: [],
          blockedUntil: 0,
        },
        async (value) => {
          await ensureFolder(adapter, ledgerFolder);
          await writeSnapshot(
            adapter,
            speechifyLedgerBase,
            ++generation,
            value,
          );
          await writeSnapshot(
            adapter,
            speechifyLedgerBase,
            ++generation,
            value,
          );
        },
      );
    } catch (error) {
      console.error(
        "Aloud: Speechify usage ledger unavailable; synthesis disabled",
        error,
      );
      new Notice(
        "Aloud: Speechify usage ledger unavailable. Synthesis is disabled; cached audio remains playable.",
      );
    }
    const persistent = new PersistentVaultCache(
      adapter,
      () => this.settings.settings.persistentCacheFolder,
      () => this.settings.settings.persistentCacheMaxMB,
    );
    const audio = await WebAudioSink.create();
    audio.onPlaybackFailure = (error: unknown): void => {
      const name = error instanceof Error ? error.name : "UnknownError";
      console.warn("Aloud audio: playback could not resume", {
        name,
        hidden: document.hidden,
      });
      new Notice(
        name === "SpeechifySynthesisNeedsReview"
          ? "Aloud paused: Speechify interrupted synthesis needs review. Open Pre-cache Saved Reading for an explicit retry; it may incur new charges."
          : name === "AudioPreparationError"
            ? "Aloud paused: required audio could not be prepared. Check the article cache and provider budget; copy playback diagnostics. No automatic recovery retry was started."
            : "Aloud audio stopped. Try Retry current sentence (buffered only). If unavailable, use Resume saved article (cache-first; missing audio may require synthesis).",
      );
    };
    const speechifyJournal = new SpeechifySynthesisJournal(
      adapter,
      `${ledgerFolder}/speechify-incomplete-attempts`,
    );
    const cache = configurableAudioCache(
      this.app,
      this.settings,
      persistent,
      speechifyJournal,
    );
    this.cache = cache;
    this.system = createAudioSystem({
      settings: () => this.settings.settings,
      audioSink: () => audio,
      audioStore: (sys) => loadAudioStore({ system: sys }),
      storage: () => cache,
      ttsModel: (system) => ProxiedTTSModel(system.settings),
      chunkLoader: (system) => new ChunkLoader({ system }),
      config: () => ({
        backgroundLoaderIntervalMillis: 1000,
        playbackBuffer: { listeningSeconds: 120, maxChunks: 64 },
        useNativeAppendTiming: true,
        onVerifiedAppend: (active, position, key, duration) =>
          this.articleCache?.recordVerifiedAppend(
            active,
            position,
            key,
            duration,
          ),
      }),
    });
    this.articleCache = new ArticleCache(
      this.system,
      persistent,
      async (path: string): Promise<string> => {
        const file = this.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile))
          throw new Error(
            "The saved article cannot be found. No Azure request was sent.",
          );
        return this.app.vault.read(file);
      },
      (path) =>
        isVaultFileExcluded(
          this.app,
          this.settings.settings.contextExclusions,
          path,
        ),
      (job) => this.progress?.lastRecordingActivity(job),
    );
    try {
      await this.articleCache.load();
    } catch (error) {
      console.warn(
        "Aloud: article cache metadata unavailable; no automatic regeneration",
        error,
      );
      new Notice(
        "Aloud: article cache metadata unavailable. Check iCloud downloads; existing files were not changed.",
      );
      this.articleCache.destroy();
      this.articleCache = undefined;
    }
    this.progress = new ReadingProgress(
      this.app,
      this.app.vault.adapter,
      this.player,
      this.settings,
      this.manifest.id,
    );
    await this.progress.load();
    this.bridge = new ObsidianBridgeImpl(
      this.app,
      this.player,
      this.settings,
      this.progress,
      this.articleCache,
      this.manifest.version,
      audio,
      () => this.openPronunciationDictionary(),
    );
    this.progress.start();
    this.articleCache?.startAutomaticCaching();
    this.mediaSession = new AloudMediaSession(this.player, audio);
    this.mediaSession.start();
  }
}
