import * as mobx from "mobx";
import { action, computed, observable } from "mobx";
import { readingFingerprint } from "./ReadingFingerprint";
import { frontMatterEnd } from "../util/cleanMarkdown";
import { randomId, splitParagraphs, splitSentences } from "../util/misc";
import { AudioSystem } from "./AudioSystem";
import { ChunkPlayer } from "./ChunkPlayer";
import { onMultiTextChanged } from "./onMultiTextChanged";
import { TTSErrorInfo } from "../models/tts-model";
import { AudioText, AudioTextChunk, AudioTextOptions } from "./AudioTextChunk";

export interface TextEdit {
  position: number;
  type: "add" | "remove";
  text: string;
}
/** Player interface for loading and controlling a track */
export interface ActiveAudioText {
  audio: AudioText;
  readonly cacheOnly?: boolean;
  queue: ChunkPlayer | undefined;
  isPlaying: boolean;
  isLoading: boolean;
  error: TTSErrorInfo | undefined;
  position: number;
  lastPositionChange: number;
  currentChunk: AudioTextChunk | null;

  play(): void;
  pause(): void;
  destroy(): void;
  goToNext(): void;
  goToPrevious(): void;
  setPosition(position: number): void;
  onTextChanged(position: number, type: "add" | "remove", text: string): void;
  onMultiTextChanged(
    changes: { position: number; type: "add" | "remove"; text: string }[],
  ): void;
}

export class ActiveAudioTextImpl implements ActiveAudioText {
  audio: AudioText;
  private system: AudioSystem;

  private playReaction: mobx.IReactionDisposer;
  queue: ChunkPlayer | undefined = undefined;

  // goes to -1 once completed
  position = 0;
  lastPositionChange = Date.now();
  get currentChunk(): AudioTextChunk | null {
    if (this.position < 0) {
      return null;
    }
    return this.audio.chunks[this.position];
  }

  get isPlaying(): boolean {
    return this.system.audioSink.isPlaying;
  }

  get isLoading(): boolean {
    return !!this.currentChunk?.loading;
  }

  get error(): TTSErrorInfo | undefined {
    const isFailed = this.currentChunk?.failed;
    if (!isFailed) {
      return undefined;
    }
    const error =
      this.currentChunk.failureInfo ??
      new TTSErrorInfo("unknown", {
        error: {
          message: "an unknown error occurred",
          type: "unknown",
          code: "unknown",
          param: undefined,
        },
      });
    return error;
  }

  constructor(
    audio: AudioText,
    system: AudioSystem,
    startPosition = 0,
    readonly cacheOnly = false,
  ) {
    this.audio = audio;
    this.system = system;
    this.position = Math.max(
      0,
      Math.min(startPosition, audio.chunks.length - 1),
    );

    this.queue = new ChunkPlayer({
      activeAudioText: this,
      system: this.system,
    });

    mobx.makeObservable(this, {
      isPlaying: computed,
      isLoading: computed,
      position: observable,
      error: computed,
      queue: observable,
      destroy: action,
      goToNext: action,
      goToPrevious: action,
      setPosition: action,
      onMultiTextChanged: action,
      onTextChanged: action,
    });
  }

  onTextChanged(position: number, type: "add" | "remove", text: string): void {
    if (this.audio.recording) return;
    onMultiTextChanged([{ position, type, text }], this.audio.chunks);
  }
  onMultiTextChanged(
    changes: { position: number; type: "add" | "remove"; text: string }[],
  ): void {
    if (this.audio.recording) return;
    onMultiTextChanged(changes, this.audio.chunks);
  }

  play() {
    this.system.audioSink.play();
  }

  pause(): void {
    this.system.audioSink.pause();
  }

  destroy(): void {
    this.system.audioSink?.pause();
    this.queue?.destroy();
    this.playReaction?.();
  }

  goToNext(): void {
    if (this.position === -1) {
      return;
    }
    let next = this.position + 1;
    if (next >= this.audio.chunks.length) {
      next = -1;
    }
    this.position = next;
  }

  goToPrevious(): void {
    let next;
    if (this.position == -1) {
      next = this.audio.chunks.length - 1;
    } else {
      next = this.position - 1;
      if (next < 0) {
        next = 0;
      }
    }
    this.position = next;
  }
  setPosition(position: number): void {
    this.position = position;
    this.lastPositionChange = Date.now();
  }
}

export function buildTrack(
  opts: AudioTextOptions,
  chunkType: "sentence" | "paragraph" = "sentence",
): AudioText {
  // Strip the properties block before splitting: a chunk may contain only
  // part of that block. Keep the original source identity and offsets.
  const bodyOffset = opts.start === 0 ? frontMatterEnd(opts.text) : 0;
  const body = opts.text.slice(bodyOffset);
  const splits =
    chunkType === "sentence"
      ? splitSentences(body, {
          minLength: opts.minChunkLength ?? 20,
        })
      : splitParagraphs(body, { maxChunkSize: 1000 });

  let start = opts.start + bodyOffset;
  const chunks = [];
  for (const s of splits) {
    const end = start + s.length;
    const chunk: AudioTextChunk = new AudioTextChunk({
      rawText: s,
      start,
      end,
    });
    // Only include chunks that have actual text content after cleaning
    if (chunk.text.trim().length > 0) {
      start = end;
      chunks.push(chunk);
    } else {
      // Skip empty chunks but maintain the character position
      start = end;
    }
  }
  return observable({
    id: randomId(),
    filename: opts.filename,
    friendlyName:
      opts.filename +
      ": " +
      (splits[0] ?? "").slice(0, 20) +
      ((splits[0]?.length ?? 0) > 20 ? "..." : ""),
    created: new Date().valueOf(),
    sourcePath: opts.sourcePath,
    sourceStart: opts.start,
    sourceEnd: opts.end,
    sourceFingerprint: readingFingerprint(opts.text),
    chunks: chunks,
  });
}
