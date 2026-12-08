import * as mobx from "mobx";
import { App, Modal, Notice } from "obsidian";
import type { ArticleCache, ArticleJob } from "../ArticleCache";
import { PreparedPlaybackSession } from "../PreparedPlaybackSession";

/** Test-only native player; the stable engine is never replaced in place. */
export class PreparedPlaybackModal extends Modal {
  private retired = false;
  private session?: PreparedPlaybackSession;
  private disposeStable?: mobx.IReactionDisposer;
  private lastCheckpoint?: number;
  private checkpointFailed = false;

  constructor(
    app: App,
    private readonly manager: ArticleCache,
    private readonly job: ArticleJob,
    private readonly released: () => void,
    private readonly format: "wav" | "mp3" = "wav",
    private readonly startPosition = 0,
    private readonly saveCheckpoint?: (position: number) => Promise<void>,
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(
      this.format === "mp3"
        ? "Experimental Compressed Playback"
        : "Experimental Prepared Playback",
    );
    const status = this.contentEl.createEl("p", {
      text: "Checking cached audio…",
    });
    const meter = this.contentEl.createEl("progress");
    meter.max = 1;
    meter.value = 0;
    const audio = this.contentEl.createEl("audio");
    audio.style.width = "100%";
    audio.hidden = true;
    const copy = this.contentEl.createEl("button", {
      text: "Copy Prepared Playback Diagnostics",
    });
    copy.disabled = true;
    copy.addEventListener("click", () => {
      if (!this.session) return;
      void navigator.clipboard
        .writeText(JSON.stringify(this.session.diagnostics(), null, 2))
        .then(() => new Notice("Prepared playback diagnostics copied."))
        .catch(() => new Notice("Could not copy playback diagnostics."));
    });
    const done = this.contentEl.createEl("button", {
      text: "Close and Return to Stable",
    });
    done.addEventListener("click", () => this.close());

    const store = this.manager.system.audioStore;
    if (this.manager.isBusy || store.exportProgress) {
      status.textContent = "Finish or pause the current render/export first.";
      return;
    }
    // The current reading checkpoint is captured by ReadingProgress when
    // activeText becomes null. Only an explicit handoff enables new writes.
    store.closePlayer();
    this.disposeStable = mobx.reaction(
      () => store.activeText,
      (active) => {
        if (active) this.close();
      },
    );
    const check = (): void => {
      if (this.retired || store.activeText)
        throw new Error("Prepared playback was cancelled.");
    };
    const progress = (completed: number, total: number): void => {
      check();
      meter.max = total;
      meter.value = completed;
      status.textContent = `Preparing cached audio: ${completed}/${total}.`;
    };
    const preparation =
      this.format === "mp3"
        ? this.manager.prepareCachedMp3(this.job, progress)
        : this.manager.prepareCachedWav(this.job, progress);
    void preparation
      .then((prepared) => {
        check();
        this.session = new PreparedPlaybackSession(audio, prepared, () => {
          if (this.session) status.textContent = this.session.message;
          this.captureCheckpoint();
        });
        audio.hidden = false;
        meter.hidden = true;
        this.session.attach(
          this.manager.system.settings.playbackSpeed,
          this.startPosition,
        );
        copy.disabled = false;
      })
      .catch((error: unknown) => {
        if (this.retired) return;
        this.session?.close();
        this.session = undefined;
        audio.hidden = true;
        meter.hidden = true;
        status.textContent =
          error instanceof Error ? error.message : "Preparation failed.";
      });
  }

  private captureCheckpoint(): void {
    const position = this.session?.checkpointPosition;
    if (
      this.retired ||
      position === undefined ||
      position === this.lastCheckpoint ||
      !this.saveCheckpoint ||
      this.manager.system.audioStore.activeText
    )
      return;
    this.lastCheckpoint = position;
    void this.saveCheckpoint(position).catch(() => {
      if (this.lastCheckpoint === position) this.lastCheckpoint = undefined;
      if (!this.checkpointFailed) {
        this.checkpointFailed = true;
        new Notice("Prepared reading checkpoint could not be saved.");
      }
    });
  }

  onClose(): void {
    if (this.retired) return;
    this.captureCheckpoint();
    this.retired = true;
    this.disposeStable?.();
    this.session?.close();
    this.session = undefined;
    this.contentEl.empty();
    this.released();
  }
}
