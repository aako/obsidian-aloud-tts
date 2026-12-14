import {
  cleanMarkup,
  parseConcatMp3,
  readingFingerprint,
  type AudioData,
  type RecordedAudioSource,
} from "open-tts";

export interface ArticleJob {
  id: string;
  path: string;
  start: number;
  end: number;
  fingerprint: string;
  voice: string;
  chunkType: "sentence" | "paragraph";
  chunks: {
    key: string;
    size: number;
    start?: number;
    end?: number;
    duration?: number;
    state: "missing" | "cached" | "failed";
  }[];
  state: "paused" | "running" | "waiting" | "cancelled" | "complete" | "failed";
  message: string;
  generation: number;
  queue?: { at: number; requests: number; additionalCharacters: number };
  pinned?: boolean;
}

export type RecordingAlignmentStatus =
  | "aligned"
  | "source-changed"
  | "source-unavailable"
  | "missing-offsets"
  | "invalid-offsets"
  | "identity-mismatch";

/** Shared validation for the reader and explicit recording verification. */
export function recordingAlignmentStatus(
  source: string,
  alignment: RecordedAudioSource["alignment"],
  count: number,
): RecordingAlignmentStatus {
  if (!alignment) return "missing-offsets";
  if (
    !Number.isSafeInteger(alignment.start) ||
    !Number.isSafeInteger(alignment.end) ||
    alignment.start < 0 ||
    alignment.end > source.length ||
    alignment.end <= alignment.start ||
    readingFingerprint(source.slice(alignment.start, alignment.end)) !==
      alignment.fingerprint
  )
    return "source-changed";
  if (!count || alignment.chunks.length !== count) return "invalid-offsets";
  let previousEnd = alignment.start;
  for (const { start, end } of alignment.chunks) {
    if (start === undefined || end === undefined) return "missing-offsets";
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < previousEnd ||
      end <= start ||
      end > alignment.end ||
      !cleanMarkup(source.slice(start, end)).trim()
    )
      return "invalid-offsets";
    previousEnd = end;
  }
  return "aligned";
}

export const recordingAlignmentLabel: Record<RecordingAlignmentStatus, string> =
  {
    aligned: "Text tracking verified.",
    "source-changed": "Saved text range no longer matches this note.",
    "source-unavailable": "Original note unavailable for text verification.",
    "missing-offsets": "Saved sentence positions are missing.",
    "invalid-offsets": "Saved sentence positions cannot be verified.",
    "identity-mismatch":
      "Current settings do not reproduce the saved audio keys.",
  };

/** The historical job voice may include a whole-dictionary fingerprint.
 * It identifies a saved revision, not a reason to reject identical audio.
 */
export function voiceFamily(voice: string): string {
  return voice.replace(/^(speechify:[^:]+):pronunciation:[a-f0-9]+$/, "$1");
}

export function sameChunkKeys(job: ArticleJob, keys: readonly string[]) {
  return (
    job.chunks.length === keys.length &&
    keys.every((key, index) => key === job.chunks[index].key)
  );
}

/** Migrate only an unambiguous unchanged audio identity. Never guess. */
export function migrateRecordedPosition(
  previous: ArticleJob,
  next: ArticleJob,
  index: number | undefined,
): number | undefined {
  if (index === undefined || !Number.isInteger(index) || index < 0)
    return undefined;
  if (previous.path !== next.path || previous.start !== next.start)
    return undefined;
  const key = previous.chunks[index]?.key;
  if (!key) return undefined;
  if (
    previous.fingerprint === next.fingerprint &&
    previous.chunkType === next.chunkType &&
    previous.end === next.end &&
    previous.chunks.length === next.chunks.length
  )
    return index;
  if (previous.chunks.filter((chunk) => chunk.key === key).length !== 1)
    return undefined;
  const matches = next.chunks
    .map((chunk, position) => (chunk.key === key ? position : -1))
    .filter((position) => position >= 0);
  return matches.length === 1 ? matches[0] : undefined;
}

/** Cumulative starts for the contiguous, timed prefix of an article. */
export interface ArticlePlaylistTimeline {
  starts: readonly number[];
  duration: number;
  complete: boolean;
  verifiedOffline: boolean;
}

export function playlistTimeline(
  chunks: ArticleJob["chunks"],
  verifiedOffline: boolean,
): ArticlePlaylistTimeline {
  const starts: number[] = [];
  let duration = 0;
  for (const chunk of chunks) {
    if (chunk.state !== "cached" || !validDuration(chunk.duration)) break;
    starts.push(duration);
    duration += chunk.duration;
  }
  return {
    starts,
    duration,
    complete: starts.length === chunks.length,
    verifiedOffline,
  };
}

export function playlistSentenceAtTime(
  timeline: ArticlePlaylistTimeline,
  seconds: number,
): number | undefined {
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > timeline.duration)
    return undefined;
  // Upper bound: cumulative starts are sorted and strictly increasing.
  let low = 0;
  let high = timeline.starts.length;
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (timeline.starts[mid] <= seconds) low = mid + 1;
    else high = mid;
  }
  return low > 0 ? low - 1 : undefined;
}

export function validDuration(
  duration: number | undefined,
): duration is number {
  return (
    typeof duration === "number" && Number.isFinite(duration) && duration > 0
  );
}

/** Timing for independently decodable CBR chunks without a gapless tag.
 * Tagged and other inputs learn their actual native duration during playback. */
export function codedDuration(audio: AudioData): number | undefined {
  if (audio.format !== "mp3") return undefined;
  try {
    const mp3 = parseConcatMp3(audio.data);
    return mp3.hasTimingTag ? undefined : mp3.samples / mp3.format.sampleRate;
  } catch {
    return undefined;
  }
}

export function validJob(value: unknown): value is ArticleJob {
  if (!value || typeof value !== "object") return false;
  const job = value as ArticleJob;
  return (
    typeof job.id === "string" &&
    /^[a-f0-9]+$/.test(job.id) &&
    typeof job.path === "string" &&
    typeof job.fingerprint === "string" &&
    typeof job.voice === "string" &&
    Number.isSafeInteger(job.start) &&
    job.start >= 0 &&
    Number.isSafeInteger(job.end) &&
    job.end >= job.start &&
    ["sentence", "paragraph"].includes(job.chunkType) &&
    Array.isArray(job.chunks) &&
    job.chunks.every(
      (chunk) =>
        chunk &&
        /^[a-f0-9]+$/.test(chunk.key) &&
        Number.isFinite(chunk.size) &&
        chunk.size >= 0 &&
        ["missing", "cached", "failed"].includes(chunk.state),
    ) &&
    Number.isSafeInteger(job.generation) &&
    job.generation >= 0 &&
    (job.pinned === undefined || typeof job.pinned === "boolean") &&
    (job.queue === undefined ||
      (!!job.queue &&
        Number.isSafeInteger(job.queue.at) &&
        job.queue.at >= 0 &&
        Number.isSafeInteger(job.queue.requests) &&
        job.queue.requests >= 0 &&
        Number.isSafeInteger(job.queue.additionalCharacters) &&
        job.queue.additionalCharacters >= 0))
  );
}

/** Prefer unprocessed chunks at/after the live position, then older gaps. */
export function preparationOrder(count: number) {
  // Zero denotes an unprocessed chunk; completed chunks point forward.
  // Compress traversed runs so repeated seeks do not rescan them.
  const successor = new Uint32Array(count);
  function firstMissing(start: number): number {
    let index = start;
    while (index < count && successor[index]) index = successor[index];
    while (start !== index) {
      const next = successor[start];
      successor[start] = index;
      start = next;
    }
    return index;
  }
  return {
    next(position: number): number | undefined {
      const start =
        Number.isSafeInteger(position) && position >= 0
          ? Math.min(position, count)
          : 0;
      const ahead = firstMissing(start);
      if (ahead < count) return ahead;
      const earlier = firstMissing(0);
      return earlier < count ? earlier : undefined;
    },
    complete(index: number): void {
      successor[index] = firstMissing(index + 1);
    },
  };
}
