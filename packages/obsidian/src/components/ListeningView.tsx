import * as React from "react";
import {
  getFrontMatterInfo,
  type App,
  type Events,
  type MarkdownView,
} from "obsidian";
import {
  cleanMarkup,
  type AudioText,
  type RecordedAudioSource,
} from "open-tts";
import { readingFingerprint } from "../ReadingProgress";
import { recordingAlignmentStatus } from "../ArticleManifest";
import type { ReaderDiagnosticEvent } from "../ObsidianBridge";
import { TransportIcon } from "./PlaybackDisclosure";
import { formatPlaybackTime } from "./PlaybackPresentation";

interface ListeningPart {
  offset: number;
  text: string;
  position?: number;
}

interface ListeningParagraph {
  offset: number;
  parts: ListeningPart[];
}

type ListeningTrack = Pick<
  AudioText,
  "sourceStart" | "sourceEnd" | "sourceFingerprint"
> & {
  chunks: readonly Pick<
    AudioText["chunks"][number],
    "start" | "end" | "rawText"
  >[];
};

/** Historical speech is independent of the current synthesis configuration. */
export function recordedListeningTrack(
  source: string,
  path: string,
  recording: RecordedAudioSource,
): ListeningTrack | undefined {
  const alignment = recording.alignment;
  if (
    recording.path !== path ||
    !alignment ||
    recordingAlignmentStatus(source, alignment, recording.count) !== "aligned"
  )
    return undefined;
  const chunks = alignment.chunks.map(({ start, end }) => ({
    start: start!,
    end: end!,
    rawText: source.slice(start, end),
  }));
  return {
    sourceStart: alignment.start,
    sourceEnd: alignment.end,
    sourceFingerprint: alignment.fingerprint,
    chunks,
  };
}

/** Keep paragraph layout and use exact source offsets, including repeated text. */
export function listeningParagraphs(
  source: string,
  contentStart: number,
  track: ListeningTrack | undefined,
): ListeningParagraph[] {
  const spans =
    track?.sourceStart != null &&
    track.sourceEnd != null &&
    readingFingerprint(source.slice(track.sourceStart, track.sourceEnd)) ===
      track.sourceFingerprint
      ? track.chunks
      : [];
  const paragraphs: ListeningParagraph[] = [];
  let offset = contentStart;
  let cursor = 0;
  for (const block of source
    .slice(contentStart)
    .split(/(\r?\n(?:[ \t]*\r?\n)+)/)) {
    const end = offset + block.length;
    if (block.trim()) {
      const parts: ListeningPart[] = [];
      let from = offset;
      const append = (to: number, position?: number): void => {
        if (to <= from) return;
        const text = cleanMarkup(source.slice(from, to));
        if (text) parts.push({ offset: from, text, position });
        from = to;
      };
      while (cursor < spans.length && spans[cursor].end <= offset) cursor++;
      for (let position = cursor; position < spans.length; position++) {
        const chunk = spans[position];
        if (chunk.start >= end) break;
        if (source.slice(chunk.start, chunk.end) !== chunk.rawText) continue;
        append(chunk.start);
        append(Math.min(chunk.end, end), position);
      }
      append(end);
      if (parts.some(({ text }) => text.trim()))
        paragraphs.push({ offset, parts });
    }
    offset = end;
  }
  return paragraphs;
}

/** Keep the original leaf behind an Aloud-owned WebView dialog. */
export class ListeningViewModal {
  readonly path: string;
  readonly title: string;
  readonly source: string;
  readonly contentStart: number;
  readonly contentEl: HTMLDialogElement;
  private subscriptions: ReturnType<Events["on"]>[] = [];
  private previousFocus?: HTMLElement;
  private opened = false;

  constructor(
    private readonly app: App,
    private readonly origin: MarkdownView,
    private readonly dismissed: (reason: ReaderDiagnosticEvent) => void,
  ) {
    this.path = origin.file?.path ?? "";
    this.title = origin.file?.basename ?? "";
    this.source = origin.getViewData();
    this.contentStart = getFrontMatterInfo(this.source).contentStart;
    const doc = origin.containerEl.ownerDocument;
    this.contentEl = doc.createElement("dialog");
    this.contentEl.className = "tts-listening-dialog";
    this.contentEl.setAttribute("aria-label", "Listening");
    this.contentEl.addEventListener("cancel", (event) => {
      event.preventDefault();
      this.close();
    });
    this.contentEl.addEventListener("close", () => this.close());
  }

  open(): void {
    if (this.opened) return;
    const doc = this.contentEl.ownerDocument;
    const focus = doc.activeElement;
    if (focus instanceof HTMLElement) this.previousFocus = focus;
    doc.body.append(this.contentEl);
    this.opened = true;
    try {
      this.contentEl.showModal();
      const workspace = this.app.workspace;
      const check = (): void => {
        if (
          workspace.activeLeaf?.view !== this.origin ||
          this.origin.file?.path !== this.path
        )
          this.closeWithReason("reader-close-workspace");
      };
      this.subscriptions.push(workspace.on("active-leaf-change", check));
      this.subscriptions.push(workspace.on("file-open", check));
      this.subscriptions.push(workspace.on("layout-change", check));
    } catch (error) {
      this.close();
      throw error;
    }
  }

  close(): void {
    this.closeWithReason("reader-close-host");
  }

  closeWithReason(reason: ReaderDiagnosticEvent): void {
    if (!this.opened) return;
    this.opened = false;
    for (const ref of this.subscriptions) this.app.workspace.offref(ref);
    this.subscriptions = [];
    if (this.contentEl.open) this.contentEl.close();
    this.contentEl.remove();
    if (this.previousFocus?.isConnected)
      this.previousFocus.focus({ preventScroll: true });
    this.previousFocus = undefined;
    this.dismissed(reason);
  }
}

type ListeningViewSource = Pick<
  ListeningViewModal,
  "source" | "contentStart" | "title"
>;

interface ListeningViewProps {
  article?: ListeningTrack;
  position?: number;
  timeForSentence?: (index: number) => number | undefined;
  seekSentence?: (index: number) => void;
  following: boolean;
  recordedVersion?: boolean;
  alignmentMessage?: string;
  setFollowing: (follow: boolean) => void;
  returnRequest: number;
  returnToText: () => void;
  scrubbing: boolean;
  more: React.ReactNode;
  transport: React.ReactNode;
}

/** Legacy dialog adapter. The reader itself does not own the dialog lifecycle. */
export function ListeningView({
  modal,
  ...props
}: ListeningViewProps & {
  modal: ListeningViewModal;
}): React.ReactElement {
  return (
    <ListeningViewContent
      {...props}
      source={modal}
      onClose={() => modal.closeWithReason("reader-close-back")}
    />
  );
}

/** Shared article presentation, suitable for a workspace FileView or dialog. */
export function ListeningViewContent({
  source,
  onClose,
  article,
  position,
  timeForSentence,
  seekSentence,
  following,
  recordedVersion = false,
  alignmentMessage,
  setFollowing,
  returnRequest,
  returnToText,
  scrubbing,
  more,
  transport,
}: ListeningViewProps & {
  source: ListeningViewSource;
  onClose?: () => void;
}): React.ReactElement {
  const paragraphs = React.useMemo(
    () => listeningParagraphs(source.source, source.contentStart, article),
    [source.source, source.contentStart, article],
  );
  const scroller = React.useRef<HTMLElement>(null);
  const back = React.useRef<HTMLButtonElement>(null);
  const touchStart = React.useRef<number>();
  const mouseScrolling = React.useRef(false);
  const manualScroll = (): void => {
    if (following && !document.hidden) setFollowing(false);
  };
  const lastRequest = React.useRef(returnRequest);
  const shownTitle = paragraphs[0]?.parts
    .map((part) => part.text)
    .join("")
    .trim();
  React.useLayoutEffect(() => {
    back.current?.focus({ preventScroll: true });
  }, []);
  const prose = React.useMemo(() => {
    return paragraphs.map(({ parts, offset }, paragraphIndex) => {
      const first = parts.find((part) => part.position !== undefined)?.position;
      const time = first === undefined ? undefined : timeForSentence?.(first);
      // A chunk can span two paragraphs. Label only the boundary where it starts.
      const atBoundary =
        first !== undefined && (article?.chunks[first].start ?? -1) >= offset;
      const Tag =
        paragraphIndex === 0 && shownTitle === source.title ? "h1" : "p";
      return (
        <section key={offset}>
          {atBoundary && time !== undefined && (
            <span className="tts-listening-time">
              {formatPlaybackTime(time)}
            </span>
          )}
          <Tag>
            {parts.map((part) => {
              const index = part.position;
              const canSeek = index !== undefined && !!seekSentence;
              const seek = (): void => {
                if (
                  index !== undefined &&
                  window.getSelection()?.isCollapsed !== false
                )
                  seekSentence?.(index);
              };
              return (
                <span
                  key={part.offset}
                  role={canSeek ? "button" : undefined}
                  tabIndex={canSeek ? 0 : undefined}
                  onClick={canSeek ? seek : undefined}
                  onKeyDown={
                    canSeek
                      ? (event) => {
                          if (event.key !== "Enter" && event.key !== " ")
                            return;
                          event.preventDefault();
                          event.stopPropagation();
                          seek();
                        }
                      : undefined
                  }
                  data-listening-position={index}
                >
                  {part.text}
                </span>
              );
            })}
          </Tag>
        </section>
      );
    });
  }, [
    article,
    source.title,
    paragraphs,
    shownTitle,
    timeForSentence,
    seekSentence,
  ]);

  // The article's React tree is independent of the playback cursor. Index
  // its DOM spans once per prose change, then touch only the old and new
  // sentence. A hidden WebView does no highlight or scrolling work.
  const spans = React.useRef(new Map<number, HTMLElement[]>());
  const highlighted = React.useRef<HTMLElement[]>([]);
  React.useLayoutEffect(() => {
    const index = new Map<number, HTMLElement[]>();
    scroller.current
      ?.querySelectorAll<HTMLElement>("[data-listening-position]")
      .forEach((element) => {
        const key = Number(element.dataset.listeningPosition);
        const parts = index.get(key);
        if (parts) parts.push(element);
        else index.set(key, [element]);
      });
    spans.current = index;
  }, [prose]);
  React.useLayoutEffect(() => {
    const region = scroller.current;
    if (!region) return;
    const doc = region.ownerDocument;
    const update = (): void => {
      if (doc.hidden) return;
      const next =
        position === undefined ? [] : (spans.current.get(position) ?? []);
      if (highlighted.current !== next) {
        for (const part of highlighted.current) {
          part.removeAttribute("data-listening-current");
          part.removeAttribute("aria-current");
        }
        for (const part of next) {
          part.setAttribute("data-listening-current", "true");
        }
        next[0]?.setAttribute("aria-current", "true");
        highlighted.current = next;
      }
      const current = next[0];
      if (!following || scrubbing || !current) return;
      const viewport = region.getBoundingClientRect();
      const bounds = current.getBoundingClientRect();
      const explicit = returnRequest !== lastRequest.current;
      lastRequest.current = returnRequest;
      if (
        !explicit &&
        bounds.top >= viewport.top + 12 &&
        bounds.bottom <= viewport.bottom - 12
      )
        return;
      region.scrollTop +=
        bounds.top - viewport.top - Math.min(viewport.height / 4, 96);
    };
    update();
    doc.addEventListener("visibilitychange", update);
    return () => doc.removeEventListener("visibilitychange", update);
  }, [prose, position, following, scrubbing, returnRequest]);

  return (
    <div className="tts-listening-view">
      <header className="tts-listening-header">
        {onClose ? (
          <button
            aria-label="Back to note"
            type="button"
            ref={back}
            onClick={onClose}
          >
            <TransportIcon icon="x" />
          </button>
        ) : (
          <span aria-hidden="true" />
        )}
        <span>Listening</span>
        <div>
          <button
            aria-label="Return to spoken text"
            title="Return to spoken text"
            type="button"
            data-listening-return
            hidden={following || position === undefined}
            onClick={returnToText}
          >
            <TransportIcon icon="locate-fixed" />
          </button>
          {more}
        </div>
      </header>
      <article
        className="tts-listening-article"
        aria-label="Article text"
        ref={scroller}
        tabIndex={0}
        onTouchStart={(event) => {
          touchStart.current = event.touches[0]?.clientY;
        }}
        onTouchMove={(event) => {
          const y = event.touches[0]?.clientY;
          if (
            y !== undefined &&
            touchStart.current !== undefined &&
            Math.abs(y - touchStart.current) >= 8
          )
            manualScroll();
        }}
        onTouchEnd={() => {
          touchStart.current = undefined;
        }}
        onTouchCancel={() => {
          touchStart.current = undefined;
        }}
        onWheel={(event) => {
          if (event.deltaY) manualScroll();
        }}
        onKeyDown={(event) => {
          if (
            [
              "ArrowUp",
              "ArrowDown",
              "PageUp",
              "PageDown",
              "Home",
              "End",
              " ",
            ].includes(event.key)
          )
            manualScroll();
        }}
        onPointerDown={(event) => {
          mouseScrolling.current =
            event.pointerType === "mouse" &&
            event.clientX >=
              event.currentTarget.getBoundingClientRect().left +
                event.currentTarget.clientWidth;
        }}
        onPointerUp={() => {
          mouseScrolling.current = false;
        }}
        onPointerCancel={() => {
          mouseScrolling.current = false;
        }}
        onPointerLeave={() => {
          mouseScrolling.current = false;
        }}
        onScroll={() => {
          if (mouseScrolling.current) manualScroll();
        }}
      >
        {shownTitle !== source.title && <h1>{source.title}</h1>}
        {recordedVersion && (
          <p className="setting-item-description" role="status">
            Text tracking unavailable. {alignmentMessage}
          </p>
        )}
        {prose}
      </article>
      {transport}
    </div>
  );
}
