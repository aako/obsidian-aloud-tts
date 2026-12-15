import type { ActiveAudioText } from "./ActiveAudioText";
import type { AudioSink } from "./AudioSink";
import type { AudioTextChunk } from "./AudioTextChunk";

export function getLoadedRange(active: ActiveAudioText): [number, number] {
  let low = active.position; // inclusive
  let high = active.position; // exclusive
  const isLoaded = (x?: AudioTextChunk) => x?.audio && x.duration != null;
  while (low > 0 && isLoaded(active.audio.chunks[low - 1])) {
    low--;
  }
  while (
    high < active.audio.chunks.length &&
    isLoaded(active.audio.chunks[high])
  ) {
    high++;
  }
  return [low, high];
}

/** A gap in native ranges never counts as playable listening time. */
export function hasPlaybackRunway(
  sink: AudioSink,
  listeningSeconds: number,
  rate: number,
): boolean {
  const ahead = sink.bufferedAheadSeconds;
  return (
    ahead !== undefined &&
    Number.isFinite(ahead) &&
    ahead >= listeningSeconds * Math.max(0.1, rate)
  );
}

function nextToLoad(
  active: ActiveAudioText,
  maxBufferAhead: number,
): number | null {
  if (active.position === -1) {
    return null;
  }
  const max = Math.min(
    active.audio.chunks.length,
    active.position + maxBufferAhead,
  );
  // Demand only needs the first missing chunk within its forward runway.
  // Looking behind the current position cannot change that answer.
  for (let index = active.position; index < max; index++) {
    const chunk = active.audio.chunks[index];
    if (!chunk?.audio || chunk.duration == null) return index;
  }
  return null;
}

/**
 * Finds the index of the chunk that the audio playback is currently at.
 * @returns
 */
export function getPositionAccordingToPlayback(
  active: ActiveAudioText,
  audioSink: AudioSink,
): PlaybackPosition {
  const [start, end] = getLoadedRange(active);
  const chunks = active.audio.chunks;
  // Ignore older timeline epochs, but do not assume all loaded chunks
  // have timing or that every epoch is contiguous.
  let activeEpoch: number | undefined;
  for (let position = start; position < end; position++) {
    const chunk = chunks[position];
    if (
      chunk.timelineStartSeconds != null &&
      chunk.timelineEndSeconds != null &&
      chunk.timelineEpoch != null
    )
      activeEpoch = Math.max(
        activeEpoch ?? chunk.timelineEpoch,
        chunk.timelineEpoch,
      );
  }

  const audioPosition = audioSink.currentTime;
  let lastLoadedPosition: number | undefined;
  for (let position = start; position < end; position++) {
    const chunk = chunks[position];
    const chunkStart = chunk.timelineStartSeconds;
    const chunkEnd = chunk.timelineEndSeconds;
    if (
      chunkStart == null ||
      chunkEnd == null ||
      (activeEpoch != null && chunk.timelineEpoch !== activeEpoch)
    )
      continue;
    if (audioPosition < chunkStart) {
      return { type: "BeforeLoaded", position: Math.max(0, position - 1) };
    }
    if (audioPosition <= chunkEnd) {
      return { type: "Position", position };
    }
    lastLoadedPosition = position;
  }
  if (lastLoadedPosition === undefined)
    return { type: "BeforeLoaded", position: Math.max(0, start - 1) };
  return {
    type: "AfterLoaded",
    position: Math.min(lastLoadedPosition + 1, chunks.length),
  };
}

export const indexesToLoad = (
  activeAudioText: ActiveAudioText,
  maxBufferAhead: number,
  limit = maxBufferAhead,
) => {
  const next = nextToLoad(activeAudioText, maxBufferAhead);
  if (next === null) {
    return [];
  }
  const max = Math.min(
    activeAudioText.audio.chunks.length,
    activeAudioText.position + maxBufferAhead,
  );
  const indexes: number[] = [];
  for (let index = next; index < max && indexes.length < limit; index++)
    indexes.push(index);
  return indexes;
};

type PlaybackPosition =
  | { type: "BeforeLoaded"; position: number }
  | { type: "AfterLoaded"; position: number }
  | { type: "Position"; position: number };

/**
 * Maps a timeline time (seconds) back to a chunk index using preserved
 * timeline metadata. Evicted chunks retain timelineStartSeconds/timelineEndSeconds
 * even after their audio data is dropped, so this works for seeking into
 * evicted regions. Falls back to chunk 0 if no timeline data is found.
 */
export function getChunkPositionForTimelineTime(
  active: ActiveAudioText,
  timeSeconds: number,
): number {
  const chunks = active.audio.chunks;
  // Search all chunks (including evicted) for one whose timeline range contains the target
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (
      chunk.timelineStartSeconds != null &&
      chunk.timelineEndSeconds != null
    ) {
      if (
        timeSeconds >= chunk.timelineStartSeconds &&
        timeSeconds <= chunk.timelineEndSeconds
      ) {
        return i;
      }
    }
  }
  // If target is before the first chunk with timeline data, return that chunk
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (chunk.timelineStartSeconds != null) {
      if (timeSeconds < chunk.timelineStartSeconds) {
        return i;
      }
    }
  }
  // Fallback: no timeline data at all, go to beginning
  return 0;
}
