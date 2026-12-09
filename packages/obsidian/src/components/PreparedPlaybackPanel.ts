import * as mobx from "mobx";
import { Notice } from "obsidian";
import {
  idlePlayback,
  type PlaybackPresentation,
} from "./PlaybackPresentation";
import type { ArticleCache, ArticleJob } from "../ArticleCache";
import {
  isNativeGestureError,
  PreparedPlaybackSession,
} from "../PreparedPlaybackSession";

interface StableSwitch {
  position: number;
  playing: boolean;
  signal: AbortSignal;
}

/** Owns a single prepared session independently of its presentation host. */
export class PreparedPlaybackPanel {
  readonly element = document.createElement("div");
  private retired = false;
  private session?: PreparedPlaybackSession;
  private audio?: HTMLAudioElement;
  private disposeRate?: mobx.IReactionDisposer;
  private disposeStable?: mobx.IReactionDisposer;
  private lastCheckpoint?: number;
  private checkpointFailed = false;
  private returning = false;
  private returnController?: AbortController;
  private resumeOriginal?: () => void;
  private startupTimer?: ReturnType<typeof setTimeout>;
  private committed = false;
  private opened = false;
  private restoredUntil = 0;
  private restoredTimer?: ReturnType<typeof setTimeout>;
  presentation: PlaybackPresentation = idlePlayback;
  position: number | undefined = undefined;
  isPlaying = false;

  constructor(
    private readonly manager: ArticleCache,
    private readonly job: ArticleJob,
    private readonly released: () => void,
    private readonly format: "wav" | "mp3" | "concat" = "wav",
    private readonly startPosition = 0,
    private readonly saveCheckpoint?: (position: number) => Promise<void>,
    private readonly followActivePosition = !!saveCheckpoint,
    private readonly returnedToStable?: () => void,
    private readonly switchBack?: (request: StableSwitch) => Promise<void>,
    private readonly forwardFailed?: () => void,
    private readonly noteIsActive?: () => boolean,
    private readonly restart?: (position: number) => void,
  ) {
    this.element.className = "tts-prepared-player";
    mobx.makeObservable(this, {
      position: mobx.observable,
      isPlaying: mobx.observable,
      presentation: mobx.observable.ref,
    });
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

  private show(state: PlaybackPresentation): void {
    mobx.runInAction(() => {
      this.presentation = state;
    });
  }

  open(playWhenReady = false): void {
    if (this.retired || this.opened) return;
    this.opened = true;
    const integrated = !!this.noteIsActive;
    this.show({ phase: "starting", count: this.job.chunks.length });
    const status = this.add("p", "Checking cached audio…");
    status.setAttribute("role", "status");
    const meter = this.add("progress");
    meter.setAttribute("aria-label", "Preparing cached audio");
    meter.hidden = true;
    meter.max = 1;
    meter.value = 0;
    const audio = document.createElement("audio");
    this.audio = audio;
    audio.style.width = "100%";
    audio.hidden = true;
    if (integrated) document.body.appendChild(audio);
    else this.element.appendChild(audio);
    const secondaryButton = (label: string): HTMLButtonElement => {
      const button = document.createElement("button");
      button.textContent = label;
      this.element.appendChild(button);
      return button;
    };
    const copy = secondaryButton("Copy Prepared Playback Diagnostics");
    copy.type = "button";
    copy.disabled = true;
    copy.addEventListener("click", () => {
      if (!this.session) return;
      void navigator.clipboard
        .writeText(JSON.stringify(this.session.diagnostics(), null, 2))
        .then(() => new Notice("Prepared playback diagnostics copied."))
        .catch(() => new Notice("Could not copy playback diagnostics."));
    });
    const done = secondaryButton(
      this.switchBack ? "Switch to Stable" : "Close and Return to Stable",
    );
    done.type = "button";
    done.addEventListener("click", () => {
      done.disabled = true;
      void this.returnToStable().finally(() => {
        done.disabled = false;
      });
    });

    if (integrated) this.element.replaceChildren();
    const store = this.manager.system.audioStore;
    if (this.manager.isBusy || store.exportProgress) {
      status.textContent = "Finish or pause the current render/export first.";
      this.show({
        ...this.presentation,
        phase: "failed",
        detail: status.textContent,
      });
      return;
    }
    // Keep the original player intact until cache-only preparation succeeds.
    // This also lets the listener continue while the compressed file is built.
    const original = store.activeText;
    const transactional = !!this.forwardFailed;
    const failForward = (message: string): void => {
      if (this.retired) return;
      this.forwardFailed?.();
      this.close(true);
      new Notice(message);
    };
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
      meter.hidden = false;
      meter.max = total;
      meter.value = completed;
      status.textContent = `Preparing cached audio: ${completed}/${total}.`;
      this.show({ ...this.presentation, progress: completed / total });
    };
    const preparation =
      this.format === "concat"
        ? this.manager.prepareCachedConcat(this.job, progress)
        : this.format === "mp3"
          ? this.manager.prepareCachedMp3(this.job, progress, () => {
              check();
              status.textContent = "Saving prepared audio…";
            })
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
        let starting = false;
        const accept = (): void => {
          if (this.retired) return;
          clearTimeout(this.startupTimer);
          this.resumeOriginal = undefined;
          this.committed = true;
          if (!transactional && this.startPosition > 0) {
            this.restoredUntil = Date.now() + 2000;
            this.restoredTimer = setTimeout(() => {
              if (this.session) this.updatePlaybackState(this.session);
            }, 2000);
          }
          this.updatePlaybackState(this.session!);
          this.disposeStable?.();
          store.closePlayer();
          this.disposeStable = mobx.reaction(
            () => store.activeText,
            (active) => {
              if (active && !this.returning) this.close();
            },
          );
          audio.hidden = integrated;
          audio.controls = !integrated;
        };
        const start = async (
          session: PreparedPlaybackSession,
        ): Promise<void> => {
          if (transactional && original?.isPlaying) {
            original.pause();
            this.resumeOriginal = () => {
              if (store.activeText === original) original.play();
            };
            const result = await session.requestPlay();
            if (this.retired) return;
            if (result !== "playing") {
              failForward(
                result === "gesture-required"
                  ? "Obsidian requires a new Play gesture. Stable is still selected."
                  : "Prepared playback could not start. Returned to Stable.",
              );
              return;
            }
          }
          if (!this.resumeOriginal) original?.pause();
          accept();
          if (
            playWhenReady &&
            (this.noteIsActive?.() ?? this.element.isConnected)
          )
            void session.requestPlay();
        };
        this.session = new PreparedPlaybackSession(audio, prepared, () => {
          const session = this.session;
          if (!session || this.retired) return;
          status.textContent = session.message;
          if (this.committed) this.updatePlaybackState(session);
          if (!this.committed) {
            if (transactional && session.error) {
              failForward(session.error);
            } else if (!starting && session.isReady) {
              starting = true;
              void start(session);
            }
            return;
          }
          this.captureCheckpoint();
        });
        if (transactional)
          this.startupTimer = setTimeout(() => {
            failForward(
              "Prepared playback did not start in time. Returned to Stable.",
            );
          }, 15000);
        meter.hidden = true;
        const rate = this.manager.system.settings.playbackSpeed;
        this.session.attach(rate, resolvePosition);
        if (integrated && !this.retired)
          this.disposeRate = mobx.reaction(
            () => this.manager.system.settings.playbackSpeed,
            (speed) => {
              audio.playbackRate = speed;
            },
          );
        copy.disabled = false;
      })
      .catch((error: unknown) => {
        if (this.retired) return;
        if (transactional) {
          failForward(
            error instanceof Error ? error.message : "Preparation failed.",
          );
          return;
        }
        this.session?.close();
        this.session = undefined;
        audio.hidden = true;
        meter.hidden = true;
        status.textContent =
          error instanceof Error ? error.message : "Preparation failed.";
        this.show({
          ...this.presentation,
          phase: "failed",
          detail: status.textContent,
        });
      });
  }

  private updatePlaybackState(session: PreparedPlaybackSession): void {
    mobx.runInAction(() => {
      const state = session.presentation;
      this.position = session.isReady ? state.position : undefined;
      this.isPlaying = state.phase === "playing";
      this.presentation = {
        ...state,
        phase: this.returning ? "seeking" : state.phase,
        restored: Date.now() < this.restoredUntil,
      };
    });
  }

  activatePrimary(): void {
    const phase = this.presentation.phase;
    if (phase === "failed") this.retry();
    else if (phase === "starting" || phase === "waiting" || phase === "seeking")
      this.cancelPending();
    else this.togglePlay();
  }

  startOver(): void {
    if (this.returning || this.retired) return;
    if (!this.committed || !this.session?.isReady) {
      this.restart?.(0);
      return;
    }
    this.session.seekToChunk(0);
    if (!this.session.isPlaying) void this.session.requestPlay();
  }

  togglePlay(): void {
    if (!this.committed || this.returning || !this.session) return;
    if (this.session.isPlaying) this.session.pause();
    else void this.session.requestPlay();
  }

  seek(seconds: number): void {
    if (this.committed && !this.returning) this.session?.seekToTime(seconds);
  }

  timeForSentence(index: number): number | undefined {
    return this.session?.timeForChunk(index);
  }

  sentenceAtTime(seconds: number): number | undefined {
    if (seconds >= (this.presentation.duration ?? Infinity))
      return this.presentation.count - 1;
    return this.session?.chunkAtTime(seconds);
  }

  jump(index: number): void {
    if (this.committed && !this.returning) this.session?.seekToChunk(index);
  }

  retry(): void {
    this.restart?.(this.presentation.position ?? this.startPosition);
  }

  cancelPending(): void {
    if (this.returning) this.cancelReturn();
    else if (!this.committed) this.close(true);
    else if (!this.session?.cancelSeek()) this.session?.pause();
  }

  diagnostics(): unknown {
    return this.session?.diagnostics() ?? this.presentation;
  }

  stepSentence(direction: 1 | -1): void {
    const { position, count } = this.presentation;
    if (position === undefined) return;
    this.jump((position + direction + count) % count);
  }

  cancelReturn(): void {
    this.returnController?.abort();
  }

  async returnToStable(): Promise<void> {
    if (this.returning || this.retired) return;
    const session = this.session;
    if (this.switchBack && !this.committed) {
      this.returnedToStable?.();
      this.close(true);
      return;
    }
    this.returning = true;
    this.show({ ...this.presentation, phase: "seeking" });
    const playing = session?.isPlaying ?? false;
    const position = session?.position;
    const controller = new AbortController();
    this.returnController = controller;
    session?.pause();
    try {
      const checkpoint = session?.checkpointPosition;
      if (
        checkpoint !== undefined &&
        this.saveCheckpoint &&
        !this.manager.system.audioStore.activeText
      ) {
        await this.saveCheckpoint(checkpoint);
        this.lastCheckpoint = checkpoint;
      }
      if (this.retired) return;
      controller.signal.throwIfAborted();
      if (position !== undefined)
        await this.switchBack?.({
          position,
          playing,
          signal: controller.signal,
        });
      if (this.retired) return;
      controller.signal.throwIfAborted();
      this.returnedToStable?.();
      this.close();
    } catch (error) {
      if (this.retired) return;
      if (!this.switchBack) {
        const status = this.element.querySelector("[role=status]");
        if (status)
          status.textContent =
            "Could not save the final bookmark. Retry Close and Return to Stable.";
      } else if (!controller.signal.aborted)
        new Notice(
          isNativeGestureError(error)
            ? "Obsidian requires a new Play gesture. Experimental is still selected."
            : error instanceof Error
              ? error.message
              : "Could not switch to Stable.",
        );
      if (
        playing &&
        (await session?.requestPlay()) === "gesture-required" &&
        !this.retired
      )
        new Notice("Press Play to resume Experimental.");
    } finally {
      this.returning = false;
      if (session && !this.retired) this.updatePlaybackState(session);
      this.returnController = undefined;
    }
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

  close(restoreOriginal = false): void {
    if (this.retired) return;
    this.captureCheckpoint();
    this.retired = true;
    this.returnController?.abort();
    clearTimeout(this.startupTimer);
    clearTimeout(this.restoredTimer);
    this.disposeStable?.();
    this.disposeRate?.();
    this.session?.close();
    this.audio?.remove();
    this.audio = undefined;
    this.session = undefined;
    this.element.replaceChildren();
    this.element.remove();
    this.released();
    if (restoreOriginal) this.resumeOriginal?.();
    this.resumeOriginal = undefined;
  }
}
