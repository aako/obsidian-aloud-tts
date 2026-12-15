import * as React from "react";
import type { ObsidianBridge } from "../ObsidianBridge";

export interface PlaybackDashboardSnapshot {
  pluginVersion: string;
  buildId?: string;
  actualEngine: "playlist";
  reading?: string;
  activeReading?: boolean;
  rendering?: string;
  native?: {
    playing: boolean;
    stalled: boolean;
    time: number;
    ahead?: number;
  };
  synthesis: {
    provider: string;
    budget?: number;
    gate?: {
      initialized: boolean;
      active: boolean;
      queued: number;
      charactersUsed: number;
      startsInLastMinute: number;
      waitMs: number;
    };
  };
  playback?: unknown;
  reader?: {
    open: boolean;
    events: readonly {
      event: string;
      at: string;
      hidden: boolean;
    }[];
  };
}

/** Sample existing counters only while the dashboard is mounted and visible. */
export function PlaybackDashboard({
  bridge,
}: {
  bridge: ObsidianBridge;
}): React.ReactElement {
  const [snapshot, setSnapshot] = React.useState<PlaybackDashboardSnapshot>();
  React.useEffect(() => {
    const refresh = (): void => {
      if (!document.hidden) setSnapshot(bridge.readPlaybackDashboard?.());
    };
    refresh();
    const timer = window.setInterval(refresh, 1000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [bridge]);
  const native = snapshot?.native;
  const gate = snapshot?.synthesis.gate;
  const budget = snapshot?.synthesis.budget;
  const seconds = (value?: number): string =>
    value === undefined || !Number.isFinite(value)
      ? "Unavailable"
      : `${Math.max(0, value).toFixed(1)} s`;
  return (
    <div className="tts-v3-detail" aria-label="Aloud activity">
      <p>
        Aloud {snapshot?.pluginVersion ?? bridge.version ?? "Unknown"} ·
        Playlist
      </p>
      {snapshot?.buildId && <p>Build: {snapshot.buildId}</p>}
      <h3>Listening</h3>
      <p>{snapshot?.reading ?? "No active reading or saved position."}</p>
      {snapshot?.activeReading === false && (
        <p>No reading is loaded. Saved position refers to the last reading.</p>
      )}
      <p>
        Native playback:{" "}
        {native
          ? native.stalled
            ? "Waiting for audio"
            : native.playing
              ? "Playing"
              : "Paused"
          : "Unavailable"}
        . Native clock: {seconds(native?.time)}.
      </p>
      <p>Buffered ahead: {seconds(native?.ahead)} of media audio.</p>
      <h3>Article rendering</h3>
      <p>{snapshot?.rendering ?? "No matching article job."}</p>
      <p>
        Recorded chunks are progress metadata, not a fresh offline cache check.
        Verify local + vault cache in Article Audio Cache for exact
        availability.
      </p>
      <h3>Synthesis</h3>
      <p>Provider: {snapshot?.synthesis.provider ?? "Unavailable"}.</p>
      {gate ? (
        <>
          <p>
            {gate.initialized
              ? "Local ledger ready"
              : "Local ledger unavailable"}
            .{gate.active ? " Request active." : " No active request."} Queued:{" "}
            {gate.queued}. Starts in last minute: {gate.startsInLastMinute}.
            Gate wait: {seconds(gate.waitMs / 1000)}.
          </p>
          <p>
            Characters used this UTC month:{" "}
            {gate.charactersUsed.toLocaleString()}
            {budget !== undefined &&
              ` / ${budget.toLocaleString()} local budget`}
            . Other devices and provider billing are not included.
          </p>
          {budget !== undefined && budget > 0 && (
            <progress
              aria-label="Local character budget used"
              value={Math.min(gate.charactersUsed, budget)}
              max={budget}
            />
          )}
        </>
      ) : (
        <p>No tracked request gate for this provider.</p>
      )}
      {snapshot?.playback != null && (
        <details>
          <summary>Native events and pipeline timings</summary>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {JSON.stringify(snapshot.playback, null, 2)}
          </pre>
        </details>
      )}
    </div>
  );
}
