import { EditorView } from "@codemirror/view";
import {
  activeNativeListeningFile,
  NATIVE_LISTENING_VIEW_TYPE,
} from "./NativeListeningContext";
import { isVaultFileExcluded, matchesExclusion } from "./ContextExclusions";
import * as mobx from "mobx";
import { SleepTimer } from "./SleepTimer";
import {
  App,
  Editor,
  MarkdownFileInfo,
  MarkdownView,
  Modal,
  Notice,
  Setting,
  TFile,
  loadPdfJs,
} from "obsidian";
import * as React from "react";
import { createRoot, Root } from "react-dom/client";
import { IsPlaying } from "./components/ObsidianIsPlaying";
import {
  AudioStore,
  IncompatibleMp3Error,
  AudioTextOptions,
  buildTrack,
  azureRequestGate,
  googleChirpRequestGate,
  speechifyRequestGate,
} from "open-tts";
import type { AudioSink } from "open-tts";
import { hashString } from "open-tts";
import { TTSPluginSettingsStore } from "open-tts";
import { TTSEditorBridge } from "@open-tts/ui";
import { readingFingerprint } from "./ReadingProgress";
import type { ReadingProgress } from "./ReadingProgress";
import type { ArticleCache, PreparationControls } from "./ArticleCache";
import {
  playlistSentenceAtTime,
  migrateRecordedPosition,
  type ArticleJob,
  type ArticlePlaylistTimeline,
} from "./ArticleManifest";
import { ArticleCacheModal } from "./components/ArticleCacheModal";
import {
  PlaybackDashboard,
  type PlaybackDashboardSnapshot,
} from "./components/PlaybackDashboard";
import { selectCurrentArticleCacheJob } from "./components/ArticleCacheSelection";
import { scrollToSpokenRange } from "./ReadingViewHighlight";
import {
  chunkIndexAtSourceOffset,
  exactReadingViewSourceRange,
  sourceLineForPlayingChunk,
  isMarkdownReadingView,
  readingViewSelection,
} from "./ReadingViewPlayback";

declare const __ALOUD_BUILD_ID__: string;

/** A selection snapshot bound to its original note, before the menu steals focus. */
export interface ReadingSelectionAnchor {
  sourcePath: string;
  renderedText: string;
}

export interface ObsidianBridgeSpecifics {
  activeObsidianEditor: Editor | undefined;
}

export type ReaderDiagnosticEvent =
  | "reader-open"
  | "reader-open-request"
  | "reader-open-manual"
  | "reader-open-auto"
  | "reader-open-resume"
  | "reader-auto-skipped-context"
  | "reader-auto-skipped-hidden"
  | "reader-close-host"
  | "reader-close-back"
  | "reader-close-workspace"
  | "reader-close-context"
  | "reader-close-unmount"
  | "reader-open-failed"
  | "reader-play-request"
  | "reader-play-cancelled"
  | "reader-play-failed"
  | "reader-follow-on"
  | "reader-follow-off-menu"
  | "reader-follow-off-scroll";

export interface ObsidianBridge
  extends TTSEditorBridge,
    ObsidianBridgeSpecifics {
  canPlayDetachedAudio: boolean;
  /** Observable active view kind; Reader/Editor Markdown both report markdown. */
  activeViewType?: string | null;
  nativeListeningActive?: boolean;
  activeMarkdownPath?: string | null;
  /** An excluded context must not activate note playback or controls. */
  isExcludedContext?: boolean;
  isFileExcluded?(file: TFile | null): boolean;
  /** Installed plugin manifest version, identical on all plugin interfaces. */
  readonly version?: string;
  // Obsidian-specific methods beyond the shared interface
  triggerSelection: (
    file: TFile | null,
    editor: Editor,
    options?: { extendShort?: boolean },
  ) => void;
  playDetached: (text: string, filename?: string) => void;
  playSelection: (anchor?: ReadingSelectionAnchor) => void;
  captureReadingSelection(): ReadingSelectionAnchor | undefined;
  playFromHere(anchor?: ReadingSelectionAnchor): Promise<void>;
  playDocument(): Promise<void>;
  playCurrentNote?(): Promise<void>;
  openArticleCache(
    scope?: "document" | "selection" | "saved" | "manage",
  ): Promise<void>;
  playClipboard: () => Promise<void>;
  playSavedReading: (opts: AudioTextOptions) => Promise<void>;
  hasSavedReading(): boolean;
  resumeSavedReading(): Promise<void>;
  startOver(): Promise<void>;
  jumpToPlayingLine(): boolean;
  retryCurrentSentence(): boolean;
  copyPlaybackDiagnostics(): Promise<boolean>;
  readPlaybackDashboard?(): PlaybackDashboardSnapshot;
  openPlaybackDashboard?(): void;
  openPronunciationDictionary?(): void;
  openSleepTimer?(): void;
  sleepTimerLabel?(): string | undefined;
  cancelPendingReading?(): void;
  readonly isListeningViewOpen?: boolean;
  setListeningViewOpen?(open: boolean): void;
  readonly listeningViewRequest?: number;
  requestListeningViewForPlayback?(): void;
  startNativeReaderNavigation?(): void;
  stopNativeReaderNavigation?(): void;
  keepNoteInEditor?(path: string): void;
  openNativeListeningView?(
    origin?: "manual" | "auto" | "resume",
  ): Promise<void>;
  recordReaderEvent?(event: ReaderDiagnosticEvent): void;
  readingProgressLabel(): string | undefined;
  preparationProgressLabel?(): string | undefined;
  preparationControls?(): PreparationControls | undefined;
  controlPreparation?(id: string, action: "pause" | "resume"): Promise<void>;
  readonly stablePlaybackStalled?: boolean;
  readonly playlistTimeline?: ArticlePlaylistTimeline;
  playlistTime?(timeline?: ArticlePlaylistTimeline): number | undefined;
  observePlaylistTime?(listener: () => void): () => void;
  seekPlaylistTime?(seconds: number): void;
  readonly savedPositionInNote?: number;
  savedReaderState?(
    path: string,
    source: string,
  ): { article: ReturnType<typeof buildTrack>; position: number } | undefined;
}

interface PdfTextItem {
  str: string;
  hasEOL?: boolean;
}

interface PdfTextContent {
  items: unknown[];
}

interface PdfPage {
  getTextContent: () => Promise<PdfTextContent>;
}

interface PdfDocument {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfPage>;
  destroy?: () => Promise<void> | void;
}

interface PdfDocumentLoadingTask {
  promise: Promise<PdfDocument>;
}

interface PdfJs {
  getDocument: (source: { data: Uint8Array }) => PdfDocumentLoadingTask;
}

type PdfFileView = {
  file: TFile | null;
  getViewType: () => string;
  containerEl?: HTMLElement;
  contentEl?: HTMLElement;
};

/** observable class for obsidian related implementation to activate audio */
export class ObsidianBridgeImpl implements ObsidianBridge {
  private dashboard?: Modal;
  private disposeExclusions?: () => void;
  private readingActionPending = false;
  private readingRequest = 0;
  isListeningViewOpen = false;
  listeningViewRequest = 0;
  private readonly readerHistory: {
    event: ReaderDiagnosticEvent;
    at: string;
    hidden: boolean;
  }[] = [];
  // the editor that was last interacted with for playing audio.
  active: MarkdownFileInfo | null = null;
  activeEditorView: MarkdownView | null;
  activeFilename: string | null = null;
  activeObsidianEditor: Editor | undefined = undefined;
  // the focused editor, or last focused editor if none
  focusedEditorView: MarkdownView | null = null;

  isDetachedAudio: boolean = false;
  activeViewType: string | null = null;
  nativeListeningActive = false;
  /** Active Markdown file; reactive even when another Markdown file was open. */
  activeMarkdownPath: string | null = null;
  isExcludedContext = false;
  private sleepDeadline: number | undefined = undefined;
  private readonly sleepTimer = new SleepTimer((deadline) => {
    mobx.runInAction(() => (this.sleepDeadline = deadline));
  });
  private disposeSleepSession?: () => void;
  private _playingIconRoot: Root | null = null;
  get detachedAudio(): boolean {
    return this.isDetachedAudio || !!this.audio.activeText?.audio.recording;
  }
  get canPlayDetachedAudio(): boolean {
    return this.activeViewType === "pdf";
  }

  get focusedEditor(): EditorView | undefined {
    // @ts-expect-error
    const editor = this.focusedEditorView?.editor?.cm as EditorView | undefined;
    return editor || undefined;
  }
  get activeEditor(): EditorView | undefined {
    // @ts-expect-error
    const editor = this.active?.editor?.cm as EditorView | undefined;
    return editor || undefined;
  }

  constructor(
    private app: App,
    private audio: AudioStore,
    private settings: TTSPluginSettingsStore,
    private progress?: ReadingProgress,
    private articleCache?: ArticleCache,
    readonly version?: string,
    private readonly playbackSink?: AudioSink,
    readonly openPronunciationDictionary?: () => void,
  ) {
    mobx.makeObservable<this, "sleepDeadline">(this, {
      sleepDeadline: mobx.observable,
      active: mobx.observable.ref,
      activeEditor: mobx.computed,
      activeObsidianEditor: mobx.observable.ref,
      activeViewType: mobx.observable,
      nativeListeningActive: mobx.observable,
      activeMarkdownPath: mobx.observable,
      listeningViewRequest: mobx.observable,
      requestListeningViewForPlayback: mobx.action,
      isExcludedContext: mobx.observable,
      canPlayDetachedAudio: mobx.computed,
      detachedAudio: mobx.computed,
      focusedEditorView: mobx.observable.ref,
      isDetachedAudio: mobx.observable,
      _setFocusedEditor: mobx.action,
      _setActiveEditor: mobx.action,
      _syncActiveViewType: mobx.action,
      _onLayoutChange: mobx.action,
      _onFileOpen: mobx.action,
      playDetached: mobx.action,
    });
    this.disposeSleepSession = mobx.reaction(
      () => this.audio.activeText,
      () => this.sleepTimer.cancel(),
    );
    this.app.workspace!.on("active-leaf-change", this._setFocusedEditor);
    this._setFocusedEditor();
    this.app.workspace!.on("layout-change", this._onLayoutChange);
    this.app.workspace!.on("file-open", this._onFileOpen);
    this.app.metadataCache?.on("changed", this._onMetadataChanged);
    this.disposeExclusions = mobx.reaction(
      () => this.settings.settings.contextExclusions,
      () => {
        this._syncActiveViewType();
        this.articleCache?.stopExcludedWork?.();
      },
    );
  }
  isMobile: () => boolean = () => {
    // docs show this... types do not https://docs.obsidian.md/Plugins/Getting+started/Mobile+development
    // @ts-expect-error
    return this.app.isMobile;
  };

  saveDocumentAudio: () => Promise<void> = async () => {
    if (this.isExcludedContext) return;
    const native = activeNativeListeningFile(this.app);
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const file = native ?? view?.file;
    if (!file) {
      new Notice("Open a saved note first to export its cached audio.");
      return;
    }
    let text: string;
    try {
      text = native
        ? await this.app.vault.read(native)
        : view!.editor.getValue();
    } catch {
      new Notice("Couldn't read the current note for export.");
      return;
    }
    if (
      native &&
      (activeNativeListeningFile(this.app) !== native || this.isExcludedContext)
    )
      return;
    const cache = this.articleCache;
    const job = cache?.completedJobForReading({
      filename: file.path,
      sourcePath: file.path,
      text,
      start: 0,
      end: text.length,
    });
    if (!cache || !job) {
      await this.openArticleCache("document");
      return;
    }

    const destination = this.settings.settings.audioExportDestination;
    const mode =
      destination === "prompt"
        ? await openExportDestinationModal(this.app)
        : destination;
    if (!mode) return;

    const notice = new Notice("Checking cached audio…", 0);
    try {
      const path = await cache.exportStandaloneMp3(
        job,
        this.settings.settings.audioFolder,
        false,
        (done, total) =>
          notice.setMessage(
            done === total
              ? "Saving MP3…"
              : `Checking and copying: ${done}/${total} chunks.`,
          ),
        undefined,
        mode === "vault" ? undefined : triggerBrowserDownload,
      );
      new Notice(mode === "vault" ? `Saved ${path}` : `Downloaded ${path}`);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : "MP3 export failed.");
      if (error instanceof IncompatibleMp3Error)
        await this.openArticleCache("document");
    } finally {
      notice.hide();
    }
  };

  exportAudio: (text: string, replaceSelection: boolean) => Promise<void> =
    async (text, replaceSelection) => {
      if (this.isExcludedContext || this.audio.exportProgress) return;
      if (!text.trim()) {
        new Notice("No text to export");
        return;
      }
      const hash = hashString(text, 32).toString(16);
      const prefix = text
        .replace(/\s/g, "-")
        .replace(/[^a-zA-Z0-9_-]/g, "")
        .slice(0, 20)
        .replace(/-+$/, "");
      const filename = `${this.settings.settings.audioFolder}/${prefix}-${hash}.mp3`;

      const view = this.app.workspace.getActiveViewOfType(MarkdownView);

      const editor = view?.editor;
      const replacedText = replaceSelection
        ? (editor?.getSelection() ?? "")
        : "";
      const finalReplacement = `![[${filename}]]\n`;
      const loadingReplacement = `<loading file="${filename}" />\n`;
      if (editor) {
        if (replaceSelection) {
          editor.replaceSelection(loadingReplacement);
        } else {
          // Insert the exported audio on a new line below the selected line
          const selectionEnd = editor.getCursor("to");
          const lineBelowSelection = selectionEnd.line + 1;

          if (lineBelowSelection < editor.lineCount()) {
            const insertPosition = { line: lineBelowSelection, ch: 0 };

            editor.replaceRange(
              loadingReplacement,
              insertPosition,
              insertPosition,
            );
          } else {
            const endOfLine = {
              line: selectionEnd.line,
              ch: editor.getLine(selectionEnd.line).length,
            };

            editor.replaceRange(
              `\n${loadingReplacement}`,
              endOfLine,
              endOfLine,
            );
          }
        }
      }

      function removeLoadingState(finalReplacement: string) {
        if (editor) {
          const doc = editor.getValue();
          const escapedLoadingReplacement = loadingReplacement.replace(
            /[.*+?^${}()|[\]\\]/g,
            "\\$&",
          );
          const match = doc.match(new RegExp(escapedLoadingReplacement));
          if (match) {
            const start = doc.indexOf(match[0]);
            const end = start + match[0].length;
            editor.replaceRange(
              finalReplacement,
              editor.offsetToPos(start),
              editor.offsetToPos(end),
            );
          }
        }
      }
      try {
        new Notice(`Exporting ${filename}, this may take some time`);
        const contents = await this.audio.exportAudio(text);
        await this.app.vault.adapter.mkdir(this.settings.settings.audioFolder);
        await this.app.vault.adapter.writeBinary(filename, contents);
        removeLoadingState(finalReplacement);
        new Notice(`Exported ${filename}`);
      } catch (ex) {
        console.error("Couldn't export audio!", ex);
        new Notice("Failed to export audio");
        removeLoadingState(replacedText);
      }
    };

  _setActiveEditor = () => {
    this._syncActiveViewType();
    this.isDetachedAudio = false;
    this.active = this.app.workspace?.activeEditor || null;
    this.activeEditorView =
      this.app.workspace.getActiveViewOfType(MarkdownView);
    this.activeObsidianEditor = this.activeEditorView?.editor || undefined;

    this.activeFilename = this.active?.file?.name || null;

    this._attachPlayingIconToEditor(this.activeEditorView);
  };

  _attachPlayingIconToEditor(editor: MarkdownView | null) {
    // Unmount previous React root before creating a new one
    if (this._playingIconRoot) {
      this._playingIconRoot.unmount();
      this._playingIconRoot = null;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tabElement = (editor?.leaf as any | undefined)?.tabHeaderEl;

    if (tabElement) {
      const inner = tabElement.querySelector(".workspace-tab-header-inner");
      if (inner) {
        inner.querySelector(".aloud-ios-fork-tab-playing-icon")?.remove();
        const iconSpan = document.createElement("span");
        iconSpan.className =
          "tts-tab-playing-icon aloud-ios-fork-tab-playing-icon";
        this._playingIconRoot = createRoot(iconSpan);
        this._playingIconRoot.render(
          React.createElement(IsPlaying, {
            audio: this.audio,
            bridge: this,
            editor: this.activeEditor!,
            className: "tts-toolbar-icon",
          }),
        );
        inner.prepend(iconSpan);
      }
    }
  }

  _onFileOpen = () => {
    this._syncActiveViewType();
    const f = this.activeEditorView?.file;
    if (f && f.name !== this.activeFilename) {
      // if current window was replaced
      this.active = null;
      this.activeEditorView = null;
      this.activeFilename = null;
    }
    this.openReaderForNavigation();
  };

  _onLayoutChange = () => {
    this._syncActiveViewType();
    // The playback session outlives the leaf used for highlighting.
    this.activeFilename = this.active?.file?.name || null;
    this.openReaderForNavigation();
  };

  _setFocusedEditor = () => {
    this._syncActiveViewType();
    this.focusedEditorView =
      this.app.workspace.getActiveViewOfType(MarkdownView) ||
      this.focusedEditorView; // is sticky
    this.openReaderForNavigation();
  };

  private readonly _onMetadataChanged = (file: TFile): void => {
    this.articleCache?.stopExcludedWork?.();
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (
      view?.file?.path === file.path ||
      activeNativeListeningFile(this.app)?.path === file.path ||
      this.audio.activeText?.audio.sourcePath === file.path ||
      this.audio.activeText?.audio.recording?.path === file.path
    )
      this._syncActiveViewType();
  };

  _syncActiveViewType = () => {
    const native = activeNativeListeningFile(this.app);
    this.nativeListeningActive = !!native;
    this.activeViewType = native
      ? "markdown"
      : this.app.workspace.activeLeaf?.view.getViewType() || null;
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const file = native ?? view?.file;
    this.activeMarkdownPath = file?.path ?? null;
    const activeFile =
      file ??
      (this.app.workspace.activeLeaf?.view as PdfFileView | undefined)?.file;
    const frontmatter = activeFile
      ? this.app.metadataCache?.getFileCache?.(activeFile)?.frontmatter
      : undefined;
    const wasExcluded = this.isExcludedContext;
    this.isExcludedContext = matchesExclusion(
      this.settings.settings.contextExclusions,
      { viewType: this.activeViewType, path: activeFile?.path, frontmatter },
    );
    const playingPath =
      this.audio.activeText?.audio.recording?.path ??
      this.audio.activeText?.audio.sourcePath;
    if (
      (this.isExcludedContext && !wasExcluded) ||
      (playingPath &&
        isVaultFileExcluded(
          this.app,
          this.settings.settings.contextExclusions,
          playingPath,
        ))
    ) {
      this.cancelPendingReading();
      // Closing the track synchronously queues its final stable checkpoint and
      // invalidates automatic preparation and any in-flight player startup.
      this.audio.closePlayer();
      this.audio.cancelExport();
      this.isDetachedAudio = false;
    }
  };

  isFileExcluded(file: TFile | null): boolean {
    return (
      !!file &&
      isVaultFileExcluded(
        this.app,
        this.settings.settings.contextExclusions,
        file.path,
        file,
      )
    );
  }

  recordReaderEvent(event: ReaderDiagnosticEvent): void {
    this.readerHistory.push({
      event,
      at: new Date().toISOString(),
      hidden: document.hidden,
    });
    if (this.readerHistory.length > 40) this.readerHistory.shift();
  }

  private openingNativeReader = false;
  private readerNavigationEnabled = false;
  private readerEditingPath?: string;

  startNativeReaderNavigation(): void {
    this.readerNavigationEnabled = true;
    this._syncActiveViewType();
    this.openReaderForNavigation();
  }

  stopNativeReaderNavigation(): void {
    this.readerNavigationEnabled = false;
  }

  keepNoteInEditor(path: string): void {
    this.readerEditingPath = path;
  }

  private openReaderForNavigation(): void {
    if (!this.readerNavigationEnabled || !this.isMobile()) return;
    const path = this.activeMarkdownPath;
    if (path && path !== this.readerEditingPath)
      this.readerEditingPath = undefined;
    if (
      !path ||
      path === this.readerEditingPath ||
      !this.settings.settings.autoOpenListeningView ||
      this.nativeListeningActive ||
      this.openingNativeReader ||
      this.isExcludedContext ||
      document.hidden
    )
      return;
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (
      view?.file?.path === path &&
      view.leaf === this.app.workspace.activeLeaf
    )
      void this.openNativeListeningView("auto");
  }

  async openNativeListeningView(
    origin: "manual" | "auto" | "resume" = "manual",
  ): Promise<void> {
    if (
      this.openingNativeReader ||
      activeNativeListeningFile(this.app) ||
      this.isExcludedContext ||
      document.hidden
    )
      return;
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const file = view?.file;
    if (!view || !file || this.isFileExcluded(file)) return;
    if (origin !== "manual" && this.readerEditingPath === file.path) return;
    if (origin === "manual") this.readerEditingPath = undefined;
    const leaf = view.leaf;
    const navigationEnabled = this.readerNavigationEnabled;
    this.recordReaderEvent("reader-open-request");
    this.openingNativeReader = true;
    try {
      // Commit any pending editor changes before replacing the Markdown view.
      if (view.getMode() !== "preview") await view.save();
      if (
        this.app.workspace.activeLeaf !== leaf ||
        leaf.view !== view ||
        view.file !== file ||
        (navigationEnabled && !this.readerNavigationEnabled) ||
        (origin !== "manual" && this.readerEditingPath === file.path) ||
        this.isFileExcluded(file) ||
        this.isExcludedContext ||
        document.hidden
      ) {
        this.recordReaderEvent("reader-auto-skipped-context");
        return;
      }
      await leaf.setViewState({
        ...leaf.getViewState(),
        type: NATIVE_LISTENING_VIEW_TYPE,
        state: { file: file.path },
        active: true,
      });
      this.recordReaderEvent(
        origin === "manual"
          ? "reader-open-manual"
          : origin === "resume"
            ? "reader-open-resume"
            : "reader-open-auto",
      );
    } catch {
      this.recordReaderEvent("reader-open-failed");
      new Notice("Couldn't open native Listening View.");
    } finally {
      this.openingNativeReader = false;
      // Navigation during an awaited save must not lose the new note.
      if (
        this.readerNavigationEnabled &&
        (this.app.workspace.activeLeaf !== leaf || view.file !== file)
      ) {
        this._syncActiveViewType();
        this.openReaderForNavigation();
      }
    }
  }

  requestListeningViewForPlayback(): void {
    if (
      !this.settings.settings.autoOpenListeningView ||
      activeNativeListeningFile(this.app) ||
      !this.isMobile() ||
      this.isExcludedContext ||
      document.hidden
    )
      return;
    this.listeningViewRequest++;
    const active = this.audio.activeText;
    const path = active?.audio.recording?.path ?? active?.audio.sourcePath;
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (path && view?.file?.path === path && view.leaf)
      void this.openNativeListeningView("resume");
  }

  setListeningViewOpen(open: boolean): void {
    this.isListeningViewOpen = open;
  }

  sleepTimerLabel(): string | undefined {
    return this.sleepDeadline === undefined
      ? undefined
      : new Date(this.sleepDeadline).toLocaleTimeString([], {
          hour: "numeric",
          minute: "2-digit",
        });
  }

  openSleepTimer(): void {
    const active = this.audio.activeText;
    if (!active || this.isExcludedContext) return;
    const modal = new Modal(this.app);
    modal.titleEl.setText("Sleep Timer");
    modal.contentEl.createEl("p", {
      text: "Pause this reading after a wall-clock delay. The timer is cancelled if you start a different recording. On iOS, suspension may delay the pause until Aloud can run again.",
    });
    for (const minutes of [5, 10, 15, 30, 45, 60]) {
      new Setting(modal.contentEl).addButton((button) =>
        button.setButtonText(`${minutes} minutes`).onClick(() => {
          if (this.audio.activeText !== active || this.isExcludedContext) {
            modal.close();
            return;
          }
          this.sleepTimer.arm(minutes, () => {
            if (this.audio.activeText === active) active.pause();
          });
          modal.close();
        }),
      );
    }
    if (this.sleepDeadline !== undefined) {
      new Setting(modal.contentEl)
        .setName(`Pause at ${this.sleepTimerLabel()}`)
        .addButton((button) =>
          button.setButtonText("Turn Off").onClick(() => {
            this.sleepTimer.cancel();
            modal.close();
          }),
        );
    }
    modal.open();
  }

  cancelPendingReading(): void {
    this.readingRequest++;
  }

  destroy: () => void = () => {
    this.dashboard?.close();
    this.disposeSleepSession?.();
    this.sleepTimer.cancel();
    this.disposeExclusions?.();
    this.stopNativeReaderNavigation();
    this.cancelPendingReading();
    this.app.workspace?.off("active-leaf-change", this._setFocusedEditor);
    this.app.workspace?.off("layout-change", this._onLayoutChange);
    this.app.workspace?.off("file-open", this._onFileOpen);
    this.app.metadataCache?.off("changed", this._onMetadataChanged);
    if (this._playingIconRoot) {
      this._playingIconRoot.unmount();
      this._playingIconRoot = null;
    }
  };

  async playClipboard(): Promise<void> {
    if (this.isExcludedContext) return;
    const request = this.readingRequest;
    try {
      const text = await navigator.clipboard.readText();
      if (request !== this.readingRequest) return;
      if (!text.trim()) {
        new Notice("No text found in clipboard");
        return;
      }
      this.playDetached(text);
    } catch (ex) {
      console.error("Failed to play clipboard audio", ex);
      new Notice("Failed to get data from clipboard");
    }
  }

  playDetached(text: string, filename?: string): void {
    if (this.isExcludedContext) return;
    if (!text.trim()) {
      new Notice("No text selected to speak");
      return;
    }
    this.cancelPendingReading();
    this.isDetachedAudio = true;
    void this.audio
      .startPlayer({
        filename: filename || text.slice(0, 20),
        text,
        start: 0,
        end: text.length,
      })
      .catch((ex) => {
        console.error("Couldn't start player!", ex);
        mobx.runInAction(() => {
          this.isDetachedAudio = false;
        });
        new Notice("Failed to start audio");
      });
  }

  async playRecordedVersion(job: ArticleJob, position?: number): Promise<void> {
    this._syncActiveViewType();
    if (this.isExcludedContext || !this.articleCache)
      throw new Error("Recording playback is unavailable in this context.");
    const source = this.articleCache.recordedSource(job);
    this.cancelPendingReading();
    const request = this.readingRequest;
    const resume =
      position ??
      this.progress?.positionForRecording(job.id, source.count) ??
      0;
    // Validate the first requested chunk before replacing the current session.
    if (!(await source.read(resume)))
      throw new Error("Recorded audio unavailable. No synthesis requested.");
    if (request !== this.readingRequest || this.isExcludedContext)
      throw new Error("Recording start cancelled.");
    await this.audio.startPlayer(
      {
        filename: job.path,
        text: "",
        start: 0,
        end: 0,
        resumeChunkIndex: resume,
      },
      { recording: source },
    );
    this.requestListeningViewForPlayback();
  }

  async playSavedReading(opts: AudioTextOptions): Promise<void> {
    this._setActiveEditor();
    if (
      this.isExcludedContext ||
      (opts.sourcePath &&
        isVaultFileExcluded(
          this.app,
          this.settings.settings.contextExclusions,
          opts.sourcePath,
        ))
    )
      return;
    this.cancelPendingReading();
    const request = this.readingRequest;
    const cache = this.articleCache;
    const completed = cache?.completedJobForReading(opts);
    if (cache?.usesTemporaryAudio?.() && !completed) {
      // Local speech needs bookmarks, not automatically created recordings.
      await this.audio.startPlayer(opts);
      this.requestListeningViewForPlayback();
      return;
    }
    if (
      cache &&
      opts.sourcePath &&
      !completed &&
      cache.hasHistoricalRecording(opts)
    ) {
      const job = await cache.prepare(opts);
      if (request !== this.readingRequest || this.isExcludedContext) return;
      const baseline = cache.revisionBaseline(job);
      if (baseline) {
        const previous = this.audio.activeText;
        const previousPosition =
          cache.completedJobForActiveReading()?.id === baseline.id
            ? Math.max(0, previous?.position ?? 0)
            : baseline.fingerprint === job.fingerprint &&
                baseline.chunkType === job.chunkType &&
                baseline.chunks.length === job.chunks.length
              ? opts.resumeChunkIndex
              : this.progress?.positionForRecording(
                  baseline.id,
                  baseline.chunks.length,
                );
        const revisionPosition =
          opts.resumeChunkIndex ??
          migrateRecordedPosition(baseline, job, previousPosition);
        this.audio.closePlayer();
        new ArticleCacheModal(
          this.app,
          cache,
          this.settings,
          job,
          async (selected) => {
            if (request !== this.readingRequest || this.isExcludedContext)
              throw new Error(
                "Reading context changed. Open the review again.",
              );
            const next = await cache.playbackOptions(selected);
            if (
              request !== this.readingRequest ||
              this.isExcludedContext ||
              cache.completedJobForReading(next)?.id !== selected.id ||
              isVaultFileExcluded(
                this.app,
                this.settings.settings.contextExclusions,
                selected.path,
              )
            )
              throw new Error("Verify the selected revision before listening.");
            this.cancelPendingReading();
            await this.audio.startPlayer(
              {
                ...next,
                resumeChunkIndex:
                  selected.id === job.id
                    ? revisionPosition
                    : this.progress?.positionFor(next),
              },
              { cacheOnly: true },
            );
            this.requestListeningViewForPlayback();
          },
          this.version,
          async (selected) => {
            if (request !== this.readingRequest || this.isExcludedContext)
              throw new Error(
                "Reading context changed. Open the review again.",
              );
            await this.playRecordedVersion(
              selected,
              selected.id === baseline.id ? previousPosition : undefined,
            );
          },
          true,
        ).open();
        return;
      }
    } else if (cache && opts.sourcePath && !completed) {
      // Keep first playback independent from routine manifest persistence.
      void cache.prepare(opts).catch((error: unknown) => {
        console.warn("Aloud could not save the article playlist.", error);
      });
    }
    if (completed) await this.audio.startPlayer(opts, { cacheOnly: true });
    else await this.audio.startPlayer(opts);
    this.requestListeningViewForPlayback();
  }

  hasSavedReading(): boolean {
    return !!this.progress?.latest;
  }

  get playlistTimeline(): ArticlePlaylistTimeline | undefined {
    const active = this.audio.activeText;
    return active ? this.articleCache?.activePlaylist(active) : undefined;
  }

  playlistTime(timeline = this.playlistTimeline): number | undefined {
    const active = this.audio.activeText;
    if (!active || !timeline) return undefined;
    if (active.position < 0)
      return timeline.complete ? timeline.duration : undefined;
    const start = timeline.starts[active.position];
    if (start === undefined) return undefined;
    const localStart = active.currentChunk?.timelineStartSeconds;
    const elapsed =
      active.queue?.playlistOffset(active.position) ??
      (localStart === undefined || !this.playbackSink
        ? 0
        : Math.max(0, this.playbackSink.currentTime - localStart));
    const end = timeline.starts[active.position + 1] ?? timeline.duration;
    return Math.min(end, start + elapsed);
  }

  observePlaylistTime(listener: () => void): () => void {
    return (
      this.playbackSink?.observePlaybackTime?.(listener) ?? (() => undefined)
    );
  }

  seekPlaylistTime(seconds: number): void {
    const active = this.audio.activeText;
    const timeline = this.playlistTimeline;
    if (!active?.queue || !timeline?.starts.length || !Number.isFinite(seconds))
      return;
    const time = Math.max(0, Math.min(seconds, timeline.duration));
    const position = playlistSentenceAtTime(timeline, time);
    if (position !== undefined)
      active.queue.seekPlaylist(position, time - timeline.starts[position]);
  }

  get stablePlaybackStalled(): boolean {
    return this.playbackSink?.isPlaybackStalled ?? false;
  }

  /** Restore the reader cursor without allocating a player or requesting audio. */
  savedReaderState(path: string, source: string) {
    if (this.isExcludedContext || path !== this.activeMarkdownPath)
      return undefined;
    const opts = {
      filename: path,
      sourcePath: path,
      text: source,
      start: 0,
      end: source.length,
    };
    const position = this.progress?.positionFor(opts);
    if (position === undefined) return undefined;
    return {
      article: buildTrack(opts, this.settings.settings.chunkType),
      position,
    };
  }

  get savedPositionInNote(): number | undefined {
    const saved = this.progress?.latest;
    return saved && saved.path === this.activeMarkdownPath
      ? saved.chunk
      : undefined;
  }

  readingProgressLabel(): string | undefined {
    const unit =
      this.settings.settings.chunkType === "paragraph"
        ? "paragraph"
        : "sentence group";
    const active = this.audio.activeText;
    if (active && active.position >= 0) {
      return `Live: ${unit} ${active.position + 1} of ${active.audio.chunks.length}`;
    }
    const saved = this.progress?.latest;
    return saved ? `Saved: ${unit} ${saved.chunk + 1}` : undefined;
  }

  preparationControls(): PreparationControls | undefined {
    if (this.isExcludedContext) return undefined;
    return this.articleCache?.activePreparationControls();
  }

  async controlPreparation(
    id: string,
    action: "pause" | "resume",
  ): Promise<void> {
    try {
      if (!this.articleCache || this.isExcludedContext)
        throw new Error("Render controls are unavailable.");
      await this.articleCache.controlActivePreparation(id, action);
    } catch (error) {
      new Notice(
        error instanceof Error ? error.message : "Render action failed.",
      );
    }
  }

  preparationProgressLabel(): string | undefined {
    const status = this.articleCache?.activePreparationStatus();
    if (!status) return undefined;
    return `Indexed vault chunks: ${status.recorded}/${status.total} · ${status.state}`;
  }

  private async savedOptions(): Promise<AudioTextOptions | undefined> {
    const saved = this.progress?.latest;
    if (!saved) {
      new Notice("No saved article yet.");
      return undefined;
    }
    return this.optionsForSource(
      saved.path,
      saved.start,
      saved.end,
      saved.fingerprint,
    );
  }

  private async optionsForSource(
    path: string,
    start: number,
    end: number,
    fingerprint: string,
  ): Promise<AudioTextOptions | undefined> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      new Notice("Saved article no longer exists.");
      return undefined;
    }
    const text = (await this.app.vault.read(file)).slice(start, end);
    if (readingFingerprint(text) !== fingerprint) {
      new Notice("Article has changed; saved position is not safe to restore.");
      return undefined;
    }
    return { filename: file.path, sourcePath: file.path, start, end, text };
  }

  async resumeSavedReading(): Promise<void> {
    if (this.isExcludedContext || this.readingActionPending) return;
    this.readingActionPending = true;
    const request = this.readingRequest;
    try {
      const opts = await this.savedOptions();
      if (!opts || request !== this.readingRequest) return;
      const position = this.progress?.positionFor(opts);
      if (position == null) {
        new Notice("The saved sentence no longer matches this article.");
        return;
      }
      const file = this.app.vault.getAbstractFileByPath(opts.sourcePath!);
      if (file instanceof TFile && activeNativeListeningFile(this.app) !== file)
        await this.app.workspace.getLeaf(false).openFile(file);
      if (request !== this.readingRequest) return;
      await this.playSavedReading({ ...opts, resumeChunkIndex: position });
    } catch (error) {
      console.warn("Aloud: saved reading could not resume", error);
      new Notice(
        "Couldn't resume the saved article. Check vault access and try again.",
      );
    } finally {
      this.readingActionPending = false;
    }
  }

  jumpToPlayingLine(): boolean {
    const active = this.audio.activeText;
    const chunk = active?.currentChunk;
    const sourcePath = active?.audio.sourcePath;
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!chunk || !sourcePath || !view?.file || view.file.path !== sourcePath) {
      new Notice("Open the note currently playing to jump to its position.");
      return false;
    }
    if (view.getMode() === "preview") {
      // Obsidian virtualizes distant Reader sections. A DOM-only text search
      // cannot find chunk 171 when the visible page starts at chunk 1. Ask the
      // native Markdown renderer to reveal the source line; it handles deferred
      // rendering without editing or replacing the active reading.
      const source = view.getViewData();
      const line = sourceLineForPlayingChunk(source, chunk);
      if (line === undefined) {
        new Notice(
          "The article changed; the spoken position cannot be verified.",
        );
        return false;
      }
      try {
        view.setEphemeralState({ line });
        return true;
      } catch {
        // Preserve the prior rendered-text fallback for older Obsidian builds.
        const preview = view.containerEl.querySelector(
          ".markdown-preview-view",
        );
        if (
          preview instanceof HTMLElement &&
          scrollToSpokenRange(preview, chunk.text)
        )
          return true;
        new Notice("Couldn't scroll to the spoken line in Reading View.");
        return false;
      }
    }
    const editor = view.editor;
    const text = editor.getValue();
    if (
      chunk.start < 0 ||
      chunk.end > text.length ||
      text.slice(chunk.start, chunk.end) !== chunk.rawText
    ) {
      new Notice("The note changed; the spoken line cannot be located safely.");
      return false;
    }
    editor.scrollIntoView(
      {
        from: editor.offsetToPos(chunk.start),
        to: editor.offsetToPos(chunk.end),
      },
      true,
    );
    return true;
  }

  retryCurrentSentence(): boolean {
    const active = this.audio.activeText;
    if (active?.audio.recording) {
      const job = this.articleCache?.jobs.find(
        (item) => item.id === active.audio.recording?.id,
      );
      if (!job) return false;
      void this.playRecordedVersion(job, Math.max(0, active.position)).catch(
        () => new Notice("Recorded audio unavailable. No synthesis requested."),
      );
      return true;
    }
    const chunk = active?.currentChunk;
    const begin = chunk?.timelineStartSeconds;
    const end = chunk?.timelineEndSeconds;
    const sink = this.playbackSink;
    if (
      begin == null ||
      end == null ||
      !sink?.retryBufferedAt ||
      end <= begin ||
      !sink.retryBufferedAt(begin + Math.min(0.05, (end - begin) / 2))
    ) {
      new Notice(
        "Current sentence is unavailable in the native buffer. No new audio was purchased. Use Resume saved article to rebuild playback from the saved position.",
      );
      return false;
    }
    return true;
  }

  readPlaybackDashboard(): PlaybackDashboardSnapshot {
    const sink = this.playbackSink;
    const settings = this.settings.settings;
    const provider = settings.modelProvider;
    const gate =
      provider === "speechify"
        ? speechifyRequestGate
        : provider === "google_chirp"
          ? googleChirpRequestGate
          : provider === "azure"
            ? azureRequestGate
            : undefined;
    const budget =
      provider === "speechify"
        ? settings.speechifyMonthlyBudget
        : provider === "google_chirp"
          ? settings.googleChirpMonthlyBudget
          : provider === "azure"
            ? settings.azureMonthlyBudget
            : undefined;
    return {
      pluginVersion: this.version ?? "unknown",
      buildId:
        typeof __ALOUD_BUILD_ID__ === "string" ? __ALOUD_BUILD_ID__ : undefined,
      actualEngine: "playlist",
      reading: this.readingProgressLabel(),
      activeReading: !!this.audio.activeText,
      rendering: this.preparationProgressLabel(),
      native: sink
        ? {
            playing: sink.isPlaying,
            stalled: sink.isPlaybackStalled ?? false,
            time: sink.currentTime,
            ahead: sink.bufferedAheadSeconds,
          }
        : undefined,
      synthesis: { provider, budget, gate: gate?.getDiagnostics() },
      playback: sink?.getPlaybackDiagnostics?.(),
      reader: {
        open: this.isListeningViewOpen || this.nativeListeningActive,
        events: this.readerHistory.slice(),
      },
    };
  }

  openPlaybackDashboard(): void {
    if (this.dashboard) return;
    const modal = new Modal(this.app);
    this.dashboard = modal;
    modal.titleEl.setText("Aloud Activity");
    const root = createRoot(modal.contentEl.createDiv());
    modal.onClose = () => {
      root.unmount();
      this.dashboard = undefined;
    };
    root.render(React.createElement(PlaybackDashboard, { bridge: this }));
    new Setting(modal.contentEl).addButton((button) =>
      button
        .setButtonText("Copy diagnostics")
        .onClick(() => void this.copyPlaybackDiagnostics()),
    );
    new Setting(modal.contentEl).addButton((button) =>
      button.setButtonText("Audio Library").onClick(() => {
        modal.close();
        void this.openArticleCache("manage");
      }),
    );
    modal.open();
  }

  async copyPlaybackDiagnostics(): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(
        JSON.stringify(this.readPlaybackDashboard(), null, 2),
      );
      new Notice(
        "Aloud playback diagnostics copied (no article text or API keys).",
      );
      return true;
    } catch {
      new Notice("Unable to copy playback diagnostics from this device.");
      return false;
    }
  }

  async startOver(): Promise<void> {
    if (this.isExcludedContext || this.readingActionPending) return;
    this.readingActionPending = true;
    const request = this.readingRequest;
    try {
      const active = this.audio.activeText;
      if (active?.audio.recording) {
        const job = this.articleCache?.jobs.find(
          (item) => item.id === active.audio.recording?.id,
        );
        if (job) await this.playRecordedVersion(job, 0);
        return;
      }
      let opts: AudioTextOptions | undefined;
      if (
        active?.audio.sourcePath &&
        active.audio.sourceFingerprint != null &&
        active.audio.sourceStart != null &&
        active.audio.sourceEnd != null
      ) {
        opts = await this.optionsForSource(
          active.audio.sourcePath,
          active.audio.sourceStart,
          active.audio.sourceEnd,
          active.audio.sourceFingerprint,
        );
      } else if (active) {
        const text = active.audio.chunks.map((chunk) => chunk.rawText).join("");
        if (text.trim()) {
          opts = {
            filename: active.audio.filename,
            text,
            start: 0,
            end: text.length,
          };
        }
      } else {
        opts = await this.savedOptions();
      }
      if (!opts || request !== this.readingRequest) return;
      active?.pause(); // Stop the old timeline before clearing its MediaSource.
      await this.progress?.resetToStart(opts);
      // Recreate detached/PDF playback without losing its status-bar menu.
      if (active && !active.audio.sourcePath) {
        this.playDetached(opts.text, opts.filename);
        return;
      }
      // startPlayer clears the MediaSource timeline: even chunk zero rewinds.
      if (request !== this.readingRequest) return;
      await this.playSavedReading({ ...opts, resumeChunkIndex: 0 });
    } catch (error) {
      console.warn("Aloud: Start Over failed", error);
      new Notice("Couldn't restart reading. Check vault access and try again.");
    } finally {
      this.readingActionPending = false;
    }
  }

  playSelection(anchor?: ReadingSelectionAnchor): void {
    if (this.isExcludedContext) return;
    if (activeNativeListeningFile(this.app)) {
      void this.playCurrentNote();
      return;
    }
    const pdfView = this.getActivePdfView();
    if (pdfView) {
      void this.playPdfSelectionOrDocument(pdfView);
      return;
    }

    const current = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (isMarkdownReadingView(current)) {
      void this.playReadingView(current, anchor);
      return;
    }
    // The sticky editor is useful for Edit View, but must not override a
    // currently active Reading View (which has no CodeMirror selection).
    const focused = current ?? this.focusedEditorView;
    if (focused?.editor) {
      this.triggerSelection(focused.file, focused.editor);
    } else {
      new Notice("Focus a file or select some text first to play");
    }
  }

  /** Capture the preview selection before a mobile drawer can collapse it. */
  captureReadingSelection(): ReadingSelectionAnchor | undefined {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!isMarkdownReadingView(view) || !view.file) return undefined;
    const selected = readingViewSelection(
      view.containerEl,
      (typeof activeWindow !== "undefined"
        ? activeWindow
        : window
      ).getSelection(),
    );
    return selected
      ? { sourcePath: view.file.path, renderedText: selected }
      : undefined;
  }

  /** Continue through the note from the selected sentence group or editor cursor. */
  async playFromHere(anchor?: ReadingSelectionAnchor): Promise<void> {
    if (this.readingActionPending) return;
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view?.file || this.isExcludedContext) {
      new Notice("Open an ordinary Markdown note to play from a line.");
      return;
    }
    const file = view.file;
    const preview = view.getMode() === "preview";
    const captured =
      anchor?.sourcePath === file.path
        ? anchor
        : this.captureReadingSelection();
    if (preview && !captured?.renderedText) {
      new Notice(
        "Select words in Reading View before choosing Play from here.",
      );
      return;
    }

    this.readingActionPending = true;
    try {
      const source = preview
        ? await this.app.vault.read(file)
        : view.editor.getValue();
      const offset = preview
        ? exactReadingViewSourceRange(source, captured!.renderedText)?.start
        : view.editor.posToOffset(view.editor.getCursor("from"));
      if (offset == null) {
        new Notice(
          "Selected text must appear uniquely and exactly in the note. Try selecting a shorter, plain-text phrase.",
        );
        return;
      }
      const options: AudioTextOptions = {
        filename: file.path,
        sourcePath: file.path,
        text: source,
        start: 0,
        end: source.length,
      };
      const index = chunkIndexAtSourceOffset(
        options,
        this.settings.settings.chunkType,
        offset,
      );
      if (index == null) {
        new Notice("No speakable text remains at the selected location.");
        return;
      }
      if (
        this.app.workspace.getActiveViewOfType(MarkdownView)?.file?.path !==
        file.path
      ) {
        new Notice(
          "The active note changed. Select your starting point again.",
        );
        return;
      }
      // The same source identity, full-document chunk boundaries and cache keys.
      // Never resume from a previous bookmark: the explicit selection wins.
      await this.playSavedReading({ ...options, resumeChunkIndex: index });
    } catch (error) {
      console.warn("Aloud: Play from here failed", error);
      new Notice("Couldn't start playback from the selected location.");
    } finally {
      this.readingActionPending = false;
    }
  }

  private async playReadingView(
    view: MarkdownView,
    anchor?: ReadingSelectionAnchor,
  ): Promise<void> {
    const file = view.file;
    if (!file) {
      new Notice("Open a saved note to listen in Reading View.");
      return;
    }
    const selection =
      anchor?.sourcePath === file.path
        ? anchor.renderedText
        : readingViewSelection(
            view.containerEl,
            (typeof activeWindow !== "undefined"
              ? activeWindow
              : window
            ).getSelection(),
          );
    const request = this.readingRequest;
    try {
      const source = await this.app.vault.read(file);
      if (
        request !== this.readingRequest ||
        this.isExcludedContext ||
        this.isFileExcluded(file)
      )
        return;
      if (!source.trim()) return;
      const selected = selection
        ? exactReadingViewSourceRange(source, selection)
        : { text: source, start: 0, end: source.length };
      if (!selected) {
        // A rendered selection might contain Markdown decorations omitted from
        // its source text. Speak it, but never invent bookmark source offsets.
        this.playDetached(selection, file.path);
        return;
      }
      const opts: AudioTextOptions = {
        ...selected,
        filename: file.path,
        sourcePath: file.path,
      };
      opts.resumeChunkIndex = this.progress?.positionFor(opts);
      await this.playSavedReading(opts);
    } catch (error) {
      console.warn("Aloud: Reading View playback could not start", error);
      new Notice("Couldn't start Reading View playback. Check vault access.");
    }
  }

  async playCurrentNote(): Promise<void> {
    const native = activeNativeListeningFile(this.app);
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const file = native ?? view?.file;
    if (this.isExcludedContext || !file) return;
    if (native) this.recordReaderEvent("reader-play-request");
    const request = this.readingRequest;
    try {
      const text =
        native || view?.getMode() === "preview"
          ? await this.app.vault.read(file)
          : view!.editor.getValue();
      if (
        request !== this.readingRequest ||
        this.isExcludedContext ||
        this.activeMarkdownPath !== file.path ||
        (native && activeNativeListeningFile(this.app) !== native)
      ) {
        if (native) this.recordReaderEvent("reader-play-cancelled");
        return;
      }
      if (!text.trim()) return;
      const opts = {
        text,
        filename: file.path,
        sourcePath: file.path,
        start: 0,
        end: text.length,
      };
      await this.playSavedReading({
        ...opts,
        resumeChunkIndex: this.progress?.positionFor(opts),
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      if (native) this.recordReaderEvent("reader-play-failed");
      console.warn("Aloud: current note could not start", error);
      new Notice("Couldn't start the current note. Check vault access.");
    }
  }

  async playDocument(): Promise<void> {
    if (this.isExcludedContext) return;
    const native = activeNativeListeningFile(this.app);
    if (native) {
      const request = this.readingRequest;
      try {
        const text = await this.app.vault.read(native);
        if (
          request !== this.readingRequest ||
          activeNativeListeningFile(this.app) !== native ||
          this.isExcludedContext ||
          !text.trim()
        )
          return;
        await this.playSavedReading({
          text,
          filename: native.path,
          sourcePath: native.path,
          start: 0,
          end: text.length,
          resumeChunkIndex: 0,
        });
      } catch (error) {
        console.warn("Aloud: document playback failed", error);
        new Notice("Couldn't start document playback.");
      }
      return;
    }
    const view =
      this.app.workspace.getActiveViewOfType(MarkdownView) ??
      this.focusedEditorView;
    if (!view) {
      new Notice("Focus a note first to play the complete document.");
      return;
    }
    const request = this.readingRequest;
    try {
      // Preserve unsaved edits in Source Mode, but use the saved note itself
      // when Reading View has no active CodeMirror editor.
      const text =
        isMarkdownReadingView(view) && view.file
          ? await this.app.vault.read(view.file)
          : view.editor.getValue();
      if (request !== this.readingRequest || !text.trim()) return;
      await this.playSavedReading({
        text,
        filename: view.file?.path ?? "Untitled",
        sourcePath: view.file?.path,
        start: 0,
        end: text.length,
        resumeChunkIndex: 0,
      });
    } catch (error) {
      console.warn("Aloud: document playback failed", error);
      new Notice("Couldn't start document playback.");
    }
  }

  async openArticleCache(
    scope: "document" | "selection" | "saved" | "manage" = "document",
  ): Promise<void> {
    if (!this.articleCache || (this.isExcludedContext && scope !== "manage")) {
      return;
    }
    const request = this.readingRequest;
    try {
      let opts: AudioTextOptions | undefined;
      const native = activeNativeListeningFile(this.app);
      const current = this.app.workspace.getActiveViewOfType(MarkdownView);
      const reading = isMarkdownReadingView(current) ? current : null;
      if (scope === "saved") {
        opts = await this.savedOptions();
      } else if (native && scope === "document") {
        const text = await this.app.vault.read(native);
        if (activeNativeListeningFile(this.app) !== native) return;
        opts = {
          text,
          filename: native.path,
          sourcePath: native.path,
          start: 0,
          end: text.length,
        };
      } else if (native && scope === "selection") {
        throw new Error("Select a passage in the native Markdown editor.");
      } else if (scope !== "manage" && reading?.file) {
        const source = await this.app.vault.read(reading.file);
        const selection =
          scope === "selection"
            ? readingViewSelection(
                reading.containerEl,
                (typeof activeWindow !== "undefined"
                  ? activeWindow
                  : window
                ).getSelection(),
              )
            : "";
        const mapped =
          scope === "selection"
            ? exactReadingViewSourceRange(source, selection)
            : { text: source, start: 0, end: source.length };
        if (!mapped) {
          throw new Error(
            "This rendered selection cannot be matched uniquely to Markdown. Play the selection instead, or pre-cache the full article.",
          );
        }
        opts = {
          ...mapped,
          filename: reading.file.path,
          sourcePath: reading.file.path,
        };
      } else if (scope === "document" && !this.focusedEditorView?.editor) {
        opts = await this.savedOptions();
      } else if (scope !== "manage") {
        const view = this.focusedEditorView;
        if (!view?.editor || !view.file)
          throw new Error("Focus a saved note first.");
        const fullText = view.editor.getValue();
        const selection =
          scope === "selection" ? view.editor.getSelection() : "";
        if (scope === "selection" && !selection.trim())
          throw new Error("Select a passage first.");
        const start =
          scope === "selection"
            ? view.editor.posToOffset(view.editor.getCursor("from"))
            : 0;
        const text = scope === "selection" ? selection : fullText;
        opts = {
          text,
          start,
          end: start + text.length,
          filename: view.file.path,
          sourcePath: view.file.path,
        };
      }
      if (
        scope !== "manage" &&
        (!opts || request !== this.readingRequest || this.isExcludedContext)
      )
        return;
      const job = opts
        ? await this.articleCache.prepare(opts)
        : selectCurrentArticleCacheJob(
            this.articleCache.jobs,
            native?.path ??
              this.app.workspace.getActiveViewOfType(MarkdownView)?.file
                ?.path ??
              this.focusedEditorView?.file?.path ??
              this.audio.activeText?.audio.sourcePath,
          );
      new ArticleCacheModal(
        this.app,
        this.articleCache,
        this.settings,
        job,
        async (selected: ArticleJob) => {
          if (!this.articleCache)
            throw new Error("Cache manager is unavailable.");
          await this.playSavedReading(
            await this.articleCache.playbackOptions(selected),
          );
        },
        this.version,
        (selected) => this.playRecordedVersion(selected),
      ).open();
    } catch (error) {
      new Notice(
        error instanceof Error ? error.message : "Couldn't open article cache.",
      );
    }
  }

  private getActivePdfView(): PdfFileView | null {
    const view = this.app.workspace.activeLeaf?.view;
    return isPdfFileView(view) ? view : null;
  }

  private async playPdfSelectionOrDocument(view: PdfFileView): Promise<void> {
    const file = view.file;
    if (!file) {
      new Notice("No PDF file to play");
      return;
    }
    if (this.isExcludedContext || this.isFileExcluded(file)) return;
    const selection = this.getPdfSelection(view);
    if (selection) {
      this.playDetached(selection, file.path);
      return;
    }

    const request = this.readingRequest;
    try {
      new Notice("Loading PDF text");
      const text = await this.readPdfText(file);
      if (
        request !== this.readingRequest ||
        this.isExcludedContext ||
        this.isFileExcluded(file)
      )
        return;
      this.playDetached(text, file.path);
    } catch (ex) {
      console.error("Failed to load PDF text", ex);
      new Notice("Failed to load PDF text");
    }
  }

  private getPdfSelection(view: PdfFileView): string {
    const selection = (
      typeof activeWindow !== "undefined" ? activeWindow : window
    ).getSelection();
    const text = selection?.toString().trim();
    if (!selection || !text || selection.rangeCount === 0) {
      return "";
    }

    const root = view.contentEl || view.containerEl;
    if (!root) {
      return "";
    }

    for (let index = 0; index < selection.rangeCount; index++) {
      const range = selection.getRangeAt(index);
      if (
        nodeIsInside(root, range.commonAncestorContainer) ||
        nodeIsInside(root, selection.anchorNode) ||
        nodeIsInside(root, selection.focusNode)
      ) {
        return text;
      }
    }
    return "";
  }

  private async readPdfText(file: TFile): Promise<string> {
    const pdfjs = (await loadPdfJs()) as PdfJs;
    const data = new Uint8Array(await this.app.vault.readBinary(file));
    const document = await pdfjs.getDocument({ data }).promise;
    try {
      const pages: string[] = [];
      for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
        const page = await document.getPage(pageNumber);
        const content = await page.getTextContent();
        const text = content.items
          .filter(isPdfTextItem)
          .map((item) => (item.hasEOL ? `${item.str}\n` : item.str))
          .join(" ")
          .replace(/[ \t]+\n/g, "\n")
          .replace(/\n[ \t]+/g, "\n")
          .trim();
        if (text) {
          pages.push(text);
        }
      }
      return pages.join("\n\n");
    } finally {
      await document.destroy?.();
    }
  }

  onTextChanged(position: number, type: "add" | "remove", text: string) {
    this.audio.activeText?.onTextChanged(position, type, text);
  }

  triggerSelection(
    file: TFile | null,
    editor: Editor,
    { extendShort }: { extendShort?: boolean } = {},
  ) {
    this._setActiveEditor();
    if (this.isExcludedContext || this.isFileExcluded(file)) return;
    const from = editor.getCursor("from");
    let to = editor.getCursor("to");
    let isTooShort = false;
    if (extendShort) {
      const text = editor.getRange(from, to);
      isTooShort = !text.trim().match(/\s+/);
    }
    if ((from.ch === to.ch && from.line === to.line) || isTooShort) {
      to = {
        line: editor.lastLine(),
        ch: editor.getLine(editor.lastLine()).length,
      };
    }
    const start = editor.getRange({ line: 0, ch: 0 }, from).length;

    const selection = editor.getRange(from, to);
    if (selection) {
      try {
        const opts: AudioTextOptions = {
          text: selection,
          filename:
            [file?.path, file?.name].filter((x) => x).join("/") || "Untitled",
          sourcePath: file?.path,
          start,
          end: start + selection.length,
        };
        opts.resumeChunkIndex = this.progress?.positionFor(opts);
        void this.playSavedReading(opts).catch((error: unknown) => {
          console.error("Couldn't start player!", error);
        });
      } catch (ex) {
        console.error("Couldn't start player!", ex);
      }
    } else {
      new Notice("No text selected to speak");
    }
  }

  openSettings(): void {
    // big ugly hack. There's hopefully a better way to do this
    type Commands = {
      commands?: { commands?: Record<string, { callback?: () => void }> };
    };
    (this.app as unknown as Commands)?.commands?.commands?.[
      "app:open-settings"
    ]?.callback?.();
  }
}

export function isObsidianBridgeSpecifics(
  bridge: TTSEditorBridge,
): bridge is TTSEditorBridge & ObsidianBridgeSpecifics {
  return (bridge as any).activeObsidianEditor !== undefined;
}

function triggerBrowserDownload(bytes: ArrayBuffer, filename: string): void {
  const blob = new Blob([bytes], { type: "audio/mpeg" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  // Defer revocation to give the browser time to start the download.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function openExportDestinationModal(
  app: App,
): Promise<"vault" | "download" | null> {
  return new Promise((resolve) => {
    const modal = new ExportDestinationModal(app, resolve);
    modal.open();
  });
}

class ExportDestinationModal extends Modal {
  private resolved = false;
  constructor(
    app: App,
    private onChoice: (choice: "vault" | "download" | null) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText("Save audio file");
    this.contentEl.createEl("p", {
      text: "Where would you like to save the generated audio?",
    });
    new Setting(this.contentEl)
      .addButton((btn) =>
        btn.setButtonText("Vault folder").onClick(() => this.choose("vault")),
      )
      .addButton((btn) =>
        btn
          .setButtonText("Download")
          .setCta()
          .onClick(() => this.choose("download")),
      )
      .addButton((btn) =>
        btn.setButtonText("Cancel").onClick(() => this.choose(null)),
      );
  }

  onClose(): void {
    if (!this.resolved) {
      this.onChoice(null);
    }
    this.contentEl.empty();
  }

  private choose(choice: "vault" | "download" | null): void {
    this.resolved = true;
    this.onChoice(choice);
    this.close();
  }
}

function isPdfTextItem(item: unknown): item is PdfTextItem {
  return (
    typeof item === "object" &&
    item !== null &&
    "str" in item &&
    typeof item.str === "string"
  );
}

function isPdfFileView(view: unknown): view is PdfFileView {
  return (
    typeof view === "object" &&
    view !== null &&
    "file" in view &&
    "getViewType" in view &&
    typeof view.getViewType === "function" &&
    view.getViewType() === "pdf"
  );
}

function nodeIsInside(root: HTMLElement, node: Node | null): boolean {
  return !!node && (node === root || root.contains(node));
}
