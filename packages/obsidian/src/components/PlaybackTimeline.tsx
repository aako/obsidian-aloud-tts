import * as React from "react";
import {
  formatPlaybackTime,
  playbackStatus,
  type PlaybackPresentation,
} from "./PlaybackPresentation";

interface Gesture {
  id: number;
  x: number;
  y: number;
  horizontal: boolean;
}

export function PlaybackTimeline({
  state,
  seek,
  sentenceAtTime,
  onScrub,
}: {
  state: PlaybackPresentation;
  seek?: (seconds: number) => void;
  sentenceAtTime?: (seconds: number) => number | undefined;
  onScrub?: (scrubbing: boolean) => void;
}): React.ReactElement {
  const rail = React.useRef<HTMLDivElement>(null);
  const input = React.useRef<HTMLInputElement>(null);
  const gesture = React.useRef<Gesture>();
  const [preview, setPreview] = React.useState<number>();
  React.useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    // Obsidian handles swipes on an ancestor of the note. Claim only touches
    // originating on the active scrubber, leaving native vertical scrolling.
    const events = ["touchstart", "touchmove", "touchend", "touchcancel"];
    const keepInScrubber = (event: Event): void => {
      if (!element.disabled) event.stopPropagation();
    };
    for (const name of events)
      element.addEventListener(name, keepInScrubber, { passive: true });
    return () => {
      for (const name of events)
        element.removeEventListener(name, keepInScrubber);
    };
  }, []);
  const duration =
    state.duration && Number.isFinite(state.duration) ? state.duration : 0;
  const current = state.elapsed ?? 0;
  const pending = preview ?? state.pendingTime;
  const previewPosition =
    preview === undefined ? undefined : sentenceAtTime?.(preview);
  const status =
    previewPosition === undefined
      ? playbackStatus(state)
      : `Sentence ${previewPosition + 1}`;
  const at = (seconds: number): string =>
    `${duration ? Math.max(0, Math.min(100, (seconds / duration) * 100)) : 0}%`;
  const timeAt = (x: number): number => {
    const bounds = rail.current?.getBoundingClientRect();
    if (!bounds?.width) return current;
    return (
      duration * Math.max(0, Math.min(1, (x - bounds.left) / bounds.width))
    );
  };
  const cancel = (): void => {
    if (!gesture.current) return;
    gesture.current = undefined;
    setPreview(undefined);
    onScrub?.(false);
  };

  return (
    <div
      className="tts-v3-timeline"
      data-preview={preview !== undefined || undefined}
    >
      <div className="tts-v3-scrub" dir="ltr">
        <div className="tts-v3-rail" ref={rail} aria-hidden="true">
          {state.preparedRanges?.map(([begin, end]) => (
            <span
              className="tts-v3-prepared-range"
              key={begin}
              style={{ left: at(begin), right: `calc(100% - ${at(end)})` }}
            />
          ))}
          {duration > 0 && (
            <>
              <span
                className="tts-v3-played-range"
                style={{ width: at(current) }}
              />
              <span className="tts-v3-thumb" style={{ left: at(current) }} />
              {pending !== undefined && (
                <span
                  className="tts-v3-thumb is-pending"
                  style={{ left: at(pending) }}
                />
              )}
            </>
          )}
        </div>
        <input
          ref={input}
          type="range"
          aria-label="Seek audio"
          aria-valuetext={
            duration
              ? `${formatPlaybackTime(pending ?? current)} of ${formatPlaybackTime(duration)}`
              : "Audio timing unavailable"
          }
          aria-description={
            state.availableOffline ? "Available offline" : undefined
          }
          disabled={!seek || !duration}
          min={0}
          max={duration || 1}
          step="any"
          value={Math.min(current, duration)}
          onChange={(event) => {
            if (!gesture.current) seek?.(event.currentTarget.valueAsNumber);
          }}
          onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0) return;
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture?.(event.pointerId);
            gesture.current = {
              id: event.pointerId,
              x: event.clientX,
              y: event.clientY,
              horizontal: false,
            };
            setPreview(current);
            onScrub?.(true);
          }}
          onPointerMove={(event) => {
            const start = gesture.current;
            if (!start || start.id !== event.pointerId) return;
            event.stopPropagation();
            if (!start.horizontal) {
              const horizontal = Math.abs(event.clientX - start.x);
              const vertical = Math.abs(event.clientY - start.y);
              if (vertical > 6 && vertical > horizontal) {
                cancel();
                return;
              }
              if (horizontal < 5) return;
              start.horizontal = true;
            }
            setPreview(timeAt(event.clientX));
          }}
          onPointerUp={(event) => {
            if (gesture.current?.id !== event.pointerId) return;
            event.stopPropagation();
            cancel();
            seek?.(timeAt(event.clientX));
          }}
          onLostPointerCapture={cancel}
          onPointerCancel={cancel}
          onBlur={cancel}
          onKeyDown={(event) => {
            if (event.key === "Escape" && gesture.current) {
              event.stopPropagation();
              cancel();
              return;
            }
            const target = {
              Home: 0,
              End: duration,
              ArrowLeft: current - 5,
              ArrowDown: current - 5,
              ArrowRight: current + 5,
              ArrowUp: current + 5,
            }[event.key];
            if (target === undefined) return;
            event.preventDefault();
            event.stopPropagation();
            seek?.(Math.max(0, Math.min(duration, target)));
          }}
        />
      </div>
      <div className="tts-v3-time-labels">
        <span>{formatPlaybackTime(pending ?? state.elapsed)}</span>
        <span className={state.phase === "failed" ? "is-error" : undefined}>
          {status === "Available offline" && <span aria-hidden="true">✓ </span>}
          {status}
        </span>
        <span>{formatPlaybackTime(duration || undefined)}</span>
      </div>
      <span className="tts-v3-sr" role="status">
        {state.phase === "starting" ? "Preparing audio" : playbackStatus(state)}
      </span>
    </div>
  );
}
