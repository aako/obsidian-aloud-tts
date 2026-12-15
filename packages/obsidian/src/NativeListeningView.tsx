import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  FileView,
  getFrontMatterInfo,
  Notice,
  type TFile,
  type WorkspaceLeaf,
} from "obsidian";
import type { AudioStore, TTSPluginSettingsStore } from "open-tts";
import type { ObsidianBridge } from "./ObsidianBridge";
import { NATIVE_LISTENING_VIEW_TYPE } from "./NativeListeningContext";
import { GlobalMobilePlayer } from "./components/GlobalMobilePlayer";

/** Workspace-owned article reader. Audio lifetime belongs to the shared store. */
export class NativeListeningView extends FileView {
  private root?: Root;
  private epoch = 0;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly player: AudioStore,
    private readonly settings: TTSPluginSettingsStore,
    private readonly bridge: ObsidianBridge,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return NATIVE_LISTENING_VIEW_TYPE;
  }

  getIcon(): string {
    return "headphones";
  }

  canAcceptExtension(extension: string): boolean {
    return extension === "md";
  }

  async onOpen(): Promise<void> {
    await super.onOpen();
    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        if (file === this.file && this.file) void this.refresh(this.file);
      }),
    );
  }

  async onLoadFile(file: TFile): Promise<void> {
    this.clear();
    this.contentEl.addClass("aloud-native-listening-content");
    await this.refresh(file);
  }

  private async refresh(file: TFile): Promise<void> {
    const epoch = ++this.epoch;
    try {
      const source = await this.app.vault.cachedRead(file);
      if (epoch !== this.epoch) return;
      if (this.bridge.isFileExcluded?.(file)) {
        this.clear();
        this.contentEl.createEl("p", { text: "Listening is disabled here." });
        this.contentEl.createEl("button", { text: "Open note" }).onclick = () =>
          void this.edit(file);
        return;
      }
      if (!this.root) {
        this.contentEl.empty();
        const mount = this.contentEl.createDiv({
          cls: "aloud-native-listening-root",
        });
        this.root = createRoot(mount);
      }
      this.root.render(
        <GlobalMobilePlayer
          key={file.path}
          player={this.player}
          settings={this.settings}
          bridge={this.bridge}
          app={this.app}
          nativeSource={{
            path: file.path,
            title: file.basename,
            source,
            contentStart: getFrontMatterInfo(source).contentStart,
            contentEl: this.contentEl,
            editNote: () => void this.edit(file),
          }}
        />,
      );
    } catch {
      if (epoch !== this.epoch) return;
      this.clear();
      this.contentEl.createEl("p", { text: "Couldn't read the note." });
      this.contentEl.createEl("button", { text: "Open note" }).onclick = () =>
        void this.edit(file);
    }
  }

  private async edit(file: TFile): Promise<void> {
    if (this.leaf.view !== this || this.file !== file) return;
    this.bridge.keepNoteInEditor?.(file.path);
    try {
      await this.leaf.setViewState({
        ...this.leaf.getViewState(),
        type: "markdown",
        state: { file: file.path, mode: "source", source: true },
        active: true,
      });
    } catch {
      new Notice("Couldn't open the Markdown editor.");
    }
  }

  private clear(): void {
    ++this.epoch;
    this.root?.unmount();
    this.root = undefined;
    this.contentEl.empty();
  }

  async onUnloadFile(): Promise<void> {
    this.clear();
  }

  async onClose(): Promise<void> {
    this.clear();
    await super.onClose();
  }
}
