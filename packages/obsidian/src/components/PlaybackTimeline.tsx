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
  playbackRate,
  seek,
  sentenceAtTime,
  onScrub,
}: {
  state: PlaybackPresentation;
  playbackRate?: number;
  seek?: (seconds: number) => void;
  sentenceAtTime?: (seconds: number) => number | undefined;
  onScrub?: (scrubbing: boolean) => void;
}): React.ReactElement {
  const hitArea = React.useRef<HTMLDivElement>(null);
  const rail = React.useRef<HTMLDivElement>(null);
  const input = React.useRef<HTMLInputElement>(null);
  const gesture = React.useRef<Gesture>();
  const lastGesture = React.useRef(-Infinity);
  const [preview, setPreview] = React.useState<number>();
  const chunkPosition = state.position;
  const hasChunkProgress =
    chunkPosition !== undefined &&
    Number.isInteger(chunkPosition) &&
    chunkPosition >= 0 &&
    chunkPosition < state.count;
  const hasTiming =
    state.duration !== undefined &&
    Number.isFinite(state.duration) &&
    state.duration > 0 &&
    state.elapsed !== undefined &&
    Number.isFinite(state.elapsed);
  const chunkProgress = hasChunkProgress && !hasTiming;
  const chunkNumber = (chunkPosition ?? -1) + 1;
  const chunkLabel = chunkProgress
    ? `Chunk ${chunkNumber} of ${state.count}`
    : undefined;
  const duration =
    !chunkProgress && state.duration && Number.isFinite(state.duration)
      ? state.duration
      : 0;
  const current = state.elapsed ?? 0;
  const pending = preview ?? state.pendingTime;
  const previewPosition =
    preview === undefined ? undefined : sentenceAtTime?.(preview);
  const status =
    previewPosition === undefined
      ? playbackStatus(state)
      : `Sentence ${previewPosition + 1}`;
  const remaining =
    hasTiming &&
    !state.durationIsPartial &&
    playbackRate !== undefined &&
    Number.isFinite(playbackRate) &&
    playbackRate > 0
      ? `${formatPlaybackTime((duration - (pending ?? current)) / playbackRate)} left`
      : undefined;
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
    lastGesture.current = performance.now();
    setPreview(undefined);
    onScrub?.(false);
  };

  const begin = (id: number, x: number, y: number): void => {
    gesture.current = { id, x, y, horizontal: false };
    setPreview(current);
    onScrub?.(true);
  };
  const move = (id: number, x: number, y: number): boolean => {
    const start = gesture.current;
    if (!start || start.id !== id) return false;
    if (!start.horizontal) {
      const horizontal = Math.abs(x - start.x);
      const vertical = Math.abs(y - start.y);
      if (vertical > 6 && vertical > horizontal) {
        cancel();
        return false;
      }
      if (horizontal < 5) return false;
      start.horizontal = true;
    }
    setPreview(timeAt(x));
    return true;
  };
  const commit = (id: number, x: number): void => {
    if (gesture.current?.id !== id) return;
    cancel();
    seek?.(timeAt(x));
  };
  const enabled = !!seek && duration > 0;
  const touch = React.useRef({ enabled, begin, move, commit, cancel });
  React.useLayoutEffect(() => {
    touch.current = { enabled, begin, move, commit, cancel };
  });
  React.useLayoutEffect(() => {
    const element = hitArea.current;
    if (!element) return;
    // WebKit's native range UI can swallow pointer release and feed Obsidian's
    // ancestor swipe listener. Keep the native input for keyboard/VoiceOver,
    // and handle direct touches only on this rail's 44px hit area.
    const start = (event: TouchEvent): void => {
      if (!touch.current.enabled) return;
      event.stopPropagation();
      if (event.touches.length !== 1) {
        touch.current.cancel();
        return;
      }
      const point = event.changedTouches[0];
      touch.current.begin(point.identifier, point.clientX, point.clientY);
    };
    const update = (event: TouchEvent): void => {
      if (!touch.current.enabled) return;
      event.stopPropagation();
      const point = Array.from(event.changedTouches).find(
        (item) => item.identifier === gesture.current?.id,
      );
      if (
        point &&
        touch.current.move(point.identifier, point.clientX, point.clientY) &&
        event.cancelable
      )
        event.preventDefault();
    };
    const end = (event: TouchEvent): void => {
      if (!touch.current.enabled) return;
      event.stopPropagation();
      const point = Array.from(event.changedTouches).find(
        (item) => item.identifier === gesture.current?.id,
      );
      if (point) touch.current.commit(point.identifier, point.clientX);
    };
    const abort = (event: TouchEvent): void => {
      if (!touch.current.enabled) return;
      event.stopPropagation();
      touch.current.cancel();
    };
    const view = element.ownerDocument.defaultView;
    const abortWithEscape = (event: KeyboardEvent): void => {
      // Obsidian handles Escape before the range's React handler. Claim it
      // only when this focused scrubber is in the middle of a gesture.
      if (
        event.key !== "Escape" ||
        !gesture.current ||
        !element.contains(element.ownerDocument.activeElement)
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      touch.current.cancel();
    };
    view?.addEventListener("keydown", abortWithEscape, true);
    element.addEventListener("touchstart", start, { passive: true });
    element.addEventListener("touchmove", update, { passive: false });
    element.addEventListener("touchend", end, { passive: true });
    element.addEventListener("touchcancel", abort, { passive: true });
    return () => {
      view?.removeEventListener("keydown", abortWithEscape, true);
      element.removeEventListener("touchstart", start);
      element.removeEventListener("touchmove", update);
      element.removeEventListener("touchend", end);
      element.removeEventListener("touchcancel", abort);
    };
  }, []);
  React.useLayoutEffect(() => {
    if (!enabled) touch.current.cancel();
  }, [enabled]);

  return (
    <div
      className="tts-v3-timeline"
      data-preview={preview !== undefined || undefined}
    >
      <div
        className="tts-v3-scrub"
        dir="ltr"
        ref={hitArea}
        data-enabled={enabled || undefined}
        onPointerDown={(event) => {
          if (
            !enabled ||
            event.pointerType === "touch" ||
            !event.isPrimary ||
            event.button !== 0
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          input.current?.focus({ preventScroll: true });
          event.currentTarget.setPointerCapture?.(event.pointerId);
          begin(event.pointerId, event.clientX, event.clientY);
        }}
        onPointerMove={(event) => {
          if (
            event.pointerType !== "touch" &&
            gesture.current?.id === event.pointerId
          ) {
            event.stopPropagation();
            move(event.pointerId, event.clientX, event.clientY);
          }
        }}
        onPointerUp={(event) => {
          if (
            event.pointerType !== "touch" &&
            gesture.current?.id === event.pointerId
          ) {
            event.stopPropagation();
            commit(event.pointerId, event.clientX);
          }
        }}
        onLostPointerCapture={(event) => {
          if (event.pointerType !== "touch") cancel();
        }}
        onPointerCancel={(event) => {
          if (event.pointerType !== "touch") cancel();
        }}
        onClick={(event) => {
          // Some mediated clicks (including macOS iPhone Mirroring) arrive
          // without a pointer sequence on the rail.
          if (
            enabled &&
            event.detail &&
            performance.now() - lastGesture.current > 500
          )
            seek?.(timeAt(event.clientX));
        }}
      >
        <div className="tts-v3-rail" ref={rail} aria-hidden="true">
          {duration > 0 &&
            state.preparedRanges?.map(([begin, end]) => (
              <span
                className="tts-v3-prepared-range"
                key={begin}
                style={{ left: at(begin), right: `calc(100% - ${at(end)})` }}
              />
            ))}
          {chunkProgress && (
            <span
              className="tts-v3-played-range"
              style={{ width: `${(chunkNumber / state.count) * 100}%` }}
            />
          )}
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
            chunkLabel
              ? `${chunkLabel}; audio timing unavailable`
              : duration
                ? `${formatPlaybackTime(pending ?? current)} of ${formatPlaybackTime(duration)}${state.durationIsPartial ? " cached" : ""}`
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
            if (enabled && !gesture.current)
              seek?.(event.currentTarget.valueAsNumber);
          }}
          onBlur={cancel}
          onKeyDown={(event) => {
            if (!enabled) return;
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
        <span>
          {chunkProgress
            ? "Chunk progress"
            : formatPlaybackTime(pending ?? state.elapsed)}
        </span>
        <span className={state.phase === "failed" ? "is-error" : undefined}>
          {status === "Available offline" && <span aria-hidden="true">✓ </span>}
          {remaining && (!status || status === "Available offline")
            ? remaining
            : status}
        </span>
        <span>
          {chunkProgress
            ? "Timing unavailable"
            : formatPlaybackTime(duration || undefined)}
          {!chunkProgress && state.durationIsPartial && " cached"}
        </span>
      </div>
      <span className="tts-v3-sr" role="status">
        {state.phase === "starting" ? "Preparing audio" : playbackStatus(state)}
      </span>
    </div>
  );
}
