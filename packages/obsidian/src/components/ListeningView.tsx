import * as React from "react";
import {
  getFrontMatterInfo,
  Modal,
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
    !Number.isSafeInteger(alignment.start) ||
    !Number.isSafeInteger(alignment.end) ||
    alignment.start < 0 ||
    alignment.end > source.length ||
    alignment.end <= alignment.start ||
    !recording.count ||
    alignment.chunks.length !== recording.count ||
    readingFingerprint(source.slice(alignment.start, alignment.end)) !==
      alignment.fingerprint
  )
    return undefined;

  const chunks: ListeningTrack["chunks"][number][] = [];
  let previousEnd = alignment.start;
  for (const span of alignment.chunks) {
    const { start, end } = span;
    if (
      start === undefined ||
      end === undefined ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < previousEnd ||
      end <= start ||
      end > alignment.end
    )
      return undefined;
    const rawText = source.slice(start, end);
    if (!cleanMarkup(rawText).trim()) return undefined;
    chunks.push({ start, end, rawText });
    previousEnd = end;
  }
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

/** Obsidian retains the original leaf, editor, and selection behind the modal. */
export class ListeningViewModal extends Modal {
  readonly path: string;
  readonly title: string;
  readonly source: string;
  readonly contentStart: number;
  private subscriptions: ReturnType<Events["on"]>[] = [];

  constructor(
    app: App,
    private readonly origin: MarkdownView,
    private readonly dismissed: () => void,
  ) {
    super(app);
    this.path = origin.file?.path ?? "";
    this.title = origin.file?.basename ?? "";
    this.source = origin.getViewData();
    this.contentStart = getFrontMatterInfo(this.source).contentStart;
    this.shouldRestoreSelection = true;
    this.containerEl.classList.add("tts-listening-host");
    this.modalEl.classList.add("tts-listening-modal");
    this.modalEl.setAttribute("aria-label", "Listening");
  }

  onOpen(): void {
    // The reader has its own accessible Back button. Hide the duplicate
    // Obsidian DOM close control even when host mobile styles win the cascade.
    // Native interface controls outside the WebView cannot be styled here.
    for (const close of Array.from(
      this.containerEl.querySelectorAll<HTMLElement>(".modal-close-button"),
    )) {
      close.style.setProperty("display", "none", "important");
    }
    const workspace = this.app.workspace;
    const check = (): void => {
      if (
        workspace.activeLeaf?.view !== this.origin ||
        this.origin.file?.path !== this.path
      )
        this.close();
    };
    this.subscriptions = [
      workspace.on("active-leaf-change", check),
      workspace.on("file-open", check),
      workspace.on("layout-change", check),
    ];
  }

  onClose(): void {
    for (const ref of this.subscriptions) this.app.workspace.offref(ref);
    this.subscriptions = [];
    this.dismissed();
  }
}

export function ListeningView({
  modal,
  article,
  position,
  timeForSentence,
  following,
  recordedVersion = false,
  setFollowing,
  returnRequest,
  returnToText,
  scrubbing,
  more,
  transport,
}: {
  modal: ListeningViewModal;
  article?: ListeningTrack;
  position?: number;
  timeForSentence?: (index: number) => number | undefined;
  following: boolean;
  recordedVersion?: boolean;
  setFollowing: (follow: boolean) => void;
  returnRequest: number;
  returnToText: () => void;
  scrubbing: boolean;
  more: React.ReactNode;
  transport: React.ReactNode;
}): React.ReactElement {
  const paragraphs = React.useMemo(
    () => listeningParagraphs(modal.source, modal.contentStart, article),
    [modal, article],
  );
  const scroller = React.useRef<HTMLElement>(null);
  const back = React.useRef<HTMLButtonElement>(null);
  const expectedScroll = React.useRef(0);
  const lastRequest = React.useRef(returnRequest);
  const shownTitle = paragraphs[0]?.parts
    .map((part) => part.text)
    .join("")
    .trim();
  React.useLayoutEffect(() => {
    back.current?.focus({ preventScroll: true });
  }, []);
  React.useLayoutEffect(() => {
    if (!following || scrubbing || position === undefined) return;
    const region = scroller.current;
    const current = region?.querySelector<HTMLElement>(
      "[data-listening-current]",
    );
    if (!region || !current) return;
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
    expectedScroll.current = region.scrollTop;
  }, [position, following, scrubbing, returnRequest, paragraphs]);

  const prose = React.useMemo(() => {
    const firstCurrentOffset =
      position === undefined
        ? undefined
        : paragraphs
            .find(({ parts }) =>
              parts.some((part) => part.position === position),
            )
            ?.parts.find((part) => part.position === position)?.offset;
    return paragraphs.map(({ parts, offset }, paragraphIndex) => {
      const first = parts.find((part) => part.position !== undefined)?.position;
      const time = first === undefined ? undefined : timeForSentence?.(first);
      // A chunk can span two paragraphs. Label only the boundary where it starts.
      const atBoundary =
        first !== undefined && (article?.chunks[first].start ?? -1) >= offset;
      const Tag =
        paragraphIndex === 0 && shownTitle === modal.title ? "h1" : "p";
      return (
        <section key={offset}>
          {atBoundary && time !== undefined && (
            <span className="tts-listening-time">
              {formatPlaybackTime(time)}
            </span>
          )}
          <Tag>
            {parts.map((part) => {
              const current =
                position !== undefined && part.position === position;
              return (
                <span
                  key={part.offset}
                  aria-current={
                    (current && part.offset === firstCurrentOffset) || undefined
                  }
                  data-listening-current={current || undefined}
                >
                  {part.text}
                </span>
              );
            })}
          </Tag>
        </section>
      );
    });
  }, [article, modal.title, paragraphs, position, shownTitle, timeForSentence]);

  return (
    <div className="tts-listening-view">
      <header className="tts-listening-header">
        <button
          aria-label="Back to note"
          type="button"
          ref={back}
          onClick={() => modal.close()}
        >
          <TransportIcon icon="chevron-left" />
        </button>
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
        onScroll={(event) => {
          const top = event.currentTarget.scrollTop;
          if (Math.abs(top - expectedScroll.current) < 1) return;
          expectedScroll.current = top;
          setFollowing(false);
        }}
      >
        {shownTitle !== modal.title && <h1>{modal.title}</h1>}
        {recordedVersion && (
          <p role="status">
            Previous recording. Text may differ; spoken-text tracking is
            unavailable.
          </p>
        )}
        {prose}
      </article>
      {transport}
    </div>
  );
}
