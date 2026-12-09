import * as mobx from "mobx";
import { Notice } from "obsidian";
import type { ArticleCache, ArticleJob } from "../ArticleCache";
import { PreparedPlaybackSession } from "../PreparedPlaybackSession";

/** Owns a single prepared session independently of its presentation host. */
export class PreparedPlaybackPanel {
  readonly element = document.createElement("div");
  private retired = false;
  private session?: PreparedPlaybackSession;
  private disposeStable?: mobx.IReactionDisposer;
  private lastCheckpoint?: number;
  private checkpointFailed = false;
  private returning = false;

  constructor(
    private readonly manager: ArticleCache,
    private readonly job: ArticleJob,
    private readonly released: () => void,
    private readonly format: "wav" | "mp3" = "wav",
    private readonly startPosition = 0,
    private readonly saveCheckpoint?: (position: number) => Promise<void>,
    private readonly followActivePosition = !!saveCheckpoint,
    private readonly returnedToStable?: () => void,
  ) {
    this.element.className = "tts-prepared-player";
  }

  get sourcePath(): string {
    return this.job.path;
  }

  private add<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    text?: string,
  ): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    this.element.appendChild(element);
    return element;
  }

  open(playWhenReady = false): void {
    if (this.retired || this.element.childElementCount) return;
    const status = this.add("p", "Checking cached audio…");
    status.setAttribute("role", "status");
    const meter = this.add("progress");
    meter.max = 1;
    meter.value = 0;
    const audio = this.add("audio");
    audio.style.width = "100%";
    audio.hidden = true;
    const copy = this.add("button", "Copy Prepared Playback Diagnostics");
    copy.type = "button";
    copy.disabled = true;
    copy.addEventListener("click", () => {
      if (!this.session) return;
      void navigator.clipboard
        .writeText(JSON.stringify(this.session.diagnostics(), null, 2))
        .then(() => new Notice("Prepared playback diagnostics copied."))
        .catch(() => new Notice("Could not copy playback diagnostics."));
    });
    const done = this.add("button", "Close and Return to Stable");
    done.type = "button";
    done.addEventListener("click", () => {
      if (this.returning) return;
      this.returning = true;
      done.disabled = true;
      void this.returnToStable()
        .catch(() => {
          status.textContent =
            "Could not save the final bookmark. Retry Close and Return to Stable.";
        })
        .finally(() => {
          this.returning = false;
          done.disabled = false;
        });
    });

    const store = this.manager.system.audioStore;
    if (this.manager.isBusy || store.exportProgress) {
      status.textContent = "Finish or pause the current render/export first.";
      return;
    }
    // Keep the original player intact until cache-only preparation succeeds.
    // This also lets the listener continue while the compressed file is built.
    const original = store.activeText;
    this.disposeStable = mobx.reaction(
      () => store.activeText,
      (active) => {
        if (active !== original) this.close();
      },
    );
    const check = (): void => {
      if (this.retired || store.activeText !== original)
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
        const resolvePosition = (): number => {
          check();
          if (!this.followActivePosition) return this.startPosition;
          if (
            !original ||
            this.manager.completedJobForActiveReading() !== this.job ||
            original.position < 0 ||
            !prepared.chunks[original.position]
          )
            throw new Error("The active reading changed before handoff.");
          return original.position;
        };
        let handedOff = false;
        this.session = new PreparedPlaybackSession(audio, prepared, () => {
          const session = this.session;
          if (!session || this.retired) return;
          status.textContent = session.message;
          if (!handedOff && session.isReady) {
            // Native metadata and the latest reading position are valid.
            // Until now the old player and its checkpoint remain intact.
            check();
            handedOff = true;
            this.disposeStable?.();
            original?.pause();
            store.closePlayer();
            this.disposeStable = mobx.reaction(
              () => store.activeText,
              (active) => {
                if (active) this.close();
              },
            );
            audio.hidden = false;
            if (playWhenReady && audio.isConnected) void session.requestPlay();
          }
          if (handedOff) this.captureCheckpoint();
        });
        meter.hidden = true;
        const rate = this.manager.system.settings.playbackSpeed;
        this.session.attach(rate, resolvePosition);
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

  /** Explicit return waits for the final write instead of racing Resume. */
  private async returnToStable(): Promise<void> {
    const session = this.session;
    if (session && this.saveCheckpoint) {
      session.pause();
      const position = session.checkpointPosition;
      const stable = this.manager.system.audioStore.activeText;
      if (position !== undefined && !stable) {
        await this.saveCheckpoint(position);
        this.lastCheckpoint = position;
      }
    }
    this.returnedToStable?.();
    this.close();
  }

  private captureCheckpoint(): void {
    const position = this.session?.checkpointPosition;
    if (
      this.retired ||
      this.returning ||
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

  close(): void {
    if (this.retired) return;
    this.captureCheckpoint();
    this.retired = true;
    this.disposeStable?.();
    this.session?.close();
    this.session = undefined;
    this.element.replaceChildren();
    this.element.remove();
    this.released();
  }
}
