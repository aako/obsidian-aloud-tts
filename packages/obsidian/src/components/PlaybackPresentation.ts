export type PlaybackPhase =
  | "idle"
  | "starting"
  | "playing"
  | "paused"
  | "waiting"
  | "seeking"
  | "failed"
  | "finished";

export interface PlaybackPresentation {
  phase: PlaybackPhase;
  position?: number;
  count: number;
  elapsed?: number;
  duration?: number;
  durationIsPartial?: boolean;
  pendingTime?: number;
  preparedRanges?: readonly (readonly [number, number])[];
  availableOffline?: boolean;
  progress?: number;
  restored?: boolean;
  detail?: string;
}

export const idlePlayback: PlaybackPresentation = { phase: "idle", count: 0 };

export function playbackStatus(state: PlaybackPresentation): string {
  switch (state.phase) {
    case "failed":
      return "Playback interrupted";
    case "starting":
      return state.progress === undefined
        ? "Preparing audio…"
        : `Preparing audio · ${Math.floor(state.progress * 100)}%`;
    case "waiting":
      return "Waiting for audio…";
    case "seeking":
      return "Seeking…";
    case "finished":
      return "Finished";
    default:
      return state.restored
        ? "Position restored"
        : state.availableOffline
          ? "Available offline"
          : "";
  }
}

export function formatPlaybackTime(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds)) return "—:—";
  const whole = Math.floor(Math.max(0, seconds));
  const minutes = Math.floor(whole / 60);
  const remainder = String(whole % 60).padStart(2, "0");
  if (minutes < 60) return `${minutes}:${remainder}`;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${remainder}`;
}

export function playbackRateLabel(rate: number): string {
  return `${Number(rate.toFixed(2))}×`;
}

const rates = Array.from({ length: 21 }, (_, index) => (index + 5) / 10);

export function adjacentPlaybackRate(
  rate: number,
  direction: -1 | 1,
): number | undefined {
  return direction === -1
    ? rates.filter((candidate) => candidate < rate - 0.001).at(-1)
    : rates.find((candidate) => candidate > rate + 0.001);
}
