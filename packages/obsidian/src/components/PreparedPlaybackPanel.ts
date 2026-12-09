import * as mobx from "mobx";
import { Notice } from "obsidian";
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
  position: number | undefined = undefined;
  isPlaying = false;

  constructor(
    private readonly manager: ArticleCache,
    private readonly job: ArticleJob,
    private readonly released: () => void,
    private readonly format: "wav" | "mp3" = "wav",
    private readonly startPosition = 0,
    private readonly saveCheckpoint?: (position: number) => Promise<void>,
    private readonly followActivePosition = !!saveCheckpoint,
    private readonly returnedToStable?: () => void,
    private readonly switchBack?: (request: StableSwitch) => Promise<void>,
    private readonly forwardFailed?: () => void,
  ) {
    this.element.className = "tts-prepared-player";
    mobx.makeObservable(this, {
      position: mobx.observable,
      isPlaying: mobx.observable,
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

  open(
    playWhenReady = false,
    updateRate?: (rate: number) => Promise<void>,
  ): void {
    if (this.retired || this.element.childElementCount) return;
    const status = this.add("p", "Checking cached audio…");
    status.setAttribute("role", "status");
    const meter = this.add("progress");
    meter.setAttribute("aria-label", "Preparing cached audio");
    meter.max = 1;
    meter.value = 0;
    const audio = document.createElement("audio");
    this.audio = audio;
    audio.style.width = "100%";
    audio.hidden = true;
    if (updateRate) document.body.appendChild(audio);
    else this.element.appendChild(audio);
    const updateControls = updateRate
      ? this.addTransportControls(audio, updateRate)
      : undefined;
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
    const done = this.add(
      "button",
      this.switchBack ? "Switch to Stable" : "Close and Return to Stable",
    );
    done.type = "button";
    done.addEventListener("click", () => {
      done.disabled = true;
      void this.returnToStable().finally(() => {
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
        let starting = false;
        const accept = (): void => {
          if (this.retired) return;
          clearTimeout(this.startupTimer);
          this.resumeOriginal = undefined;
          this.committed = true;
          this.updatePlaybackState(this.session!);
          this.disposeStable?.();
          store.closePlayer();
          this.disposeStable = mobx.reaction(
            () => store.activeText,
            (active) => {
              if (active && !this.returning) this.close();
            },
          );
          audio.hidden = !!updateControls;
          audio.controls = !updateControls;
          updateControls?.();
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
          if (playWhenReady && this.element.isConnected)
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
          updateControls?.();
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
        if (updateRate && !this.retired)
          this.disposeRate = mobx.reaction(
            () => this.manager.system.settings.playbackSpeed,
            (speed) => {
              audio.playbackRate = speed;
              updateControls?.();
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
      });
  }

  private updatePlaybackState(session: PreparedPlaybackSession): void {
    mobx.runInAction(() => {
      this.position = session.isReady ? session.position : undefined;
      this.isPlaying = session.isPlaying;
    });
  }

  togglePlay(): void {
    if (!this.committed || this.returning || !this.session) return;
    if (this.session.isPlaying) this.session.pause();
    else void this.session.requestPlay();
  }

  stepSentence(direction: 1 | -1): void {
    const session = this.session;
    if (
      !this.committed ||
      this.returning ||
      !session ||
      session.position === undefined
    )
      return;
    const next = session.position + direction;
    session.seekToChunk(next < 0 ? session.chunkCount - 1 : next);
  }

  private addTransportControls(
    audio: HTMLAudioElement,
    updateRate: (rate: number) => Promise<void>,
  ): () => void {
    const controls = this.add("div");
    controls.className = "tts-prepared-controls";
    controls.hidden = true;
    const button = (label: string, action: () => void): HTMLButtonElement => {
      const control = document.createElement("button");
      control.type = "button";
      control.textContent = label;
      control.addEventListener("click", action);
      controls.appendChild(control);
      return control;
    };
    const previous = button("Previous sentence", () => this.stepSentence(-1));
    const play = button("Play prepared audio", () => this.togglePlay());
    const next = button("Next sentence", () => this.stepSentence(1));
    const scrub = document.createElement("input");
    scrub.type = "range";
    scrub.min = "0";
    scrub.step = "0.1";
    scrub.setAttribute("aria-label", "Seek prepared audio");
    const elapsed = document.createElement("output");
    const formatTime = (seconds: number): string => {
      const value = Math.max(0, Math.floor(seconds));
      return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
    };
    const updateTime = (time: number): void => {
      const value = `${formatTime(time)} / ${formatTime(audio.duration)}`;
      if (elapsed.value !== value) elapsed.value = value;
    };
    let scrubbing = false;
    scrub.addEventListener("input", () => {
      scrubbing = true;
      updateTime(scrub.valueAsNumber);
    });
    scrub.addEventListener("change", () => {
      scrubbing = false;
      audio.currentTime = scrub.valueAsNumber;
    });
    scrub.addEventListener("blur", () => {
      scrubbing = false;
    });
    controls.append(scrub, elapsed);

    const jump = document.createElement("input");
    jump.type = "number";
    jump.min = "1";
    jump.step = "1";
    jump.placeholder = "Sentence";
    jump.setAttribute("aria-label", "Sentence number");
    controls.appendChild(jump);
    button("Go to sentence", () => {
      if (jump.reportValidity())
        this.session?.seekToChunk(jump.valueAsNumber - 1);
    });
    const speed = document.createElement("select");
    speed.setAttribute("aria-label", "Playback speed");
    for (const rate of [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]) {
      speed.add(new Option(`${rate}×`, String(rate)));
    }
    speed.addEventListener("change", () => {
      void updateRate(Number(speed.value)).catch(
        () => new Notice("Could not save playback speed."),
      );
    });
    controls.appendChild(speed);
    return () => {
      const session = this.session;
      if (!session?.isReady) {
        controls.hidden = true;
        return;
      }
      controls.hidden = false;

      play.textContent = session.isPlaying
        ? "Pause prepared audio"
        : "Play prepared audio";
      previous.disabled = session.position === undefined;
      next.disabled =
        session.position === undefined ||
        session.position >= session.chunkCount - 1;
      scrub.max = String(audio.duration);
      if (!scrubbing) {
        scrub.value = String(audio.currentTime);
        updateTime(audio.currentTime);
      }
      jump.max = String(session.chunkCount);
      const rate = String(audio.playbackRate);
      if (!Array.from(speed.options).some((option) => option.value === rate))
        speed.add(new Option(`${rate}×`, rate));
      speed.value = rate;
    };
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
    const transport = this.element.querySelector<HTMLElement>(
      ".tts-prepared-controls",
    );
    if (transport) transport.inert = true;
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
      if (transport) transport.inert = false;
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
