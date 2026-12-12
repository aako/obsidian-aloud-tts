import type { ArticleJob } from "./ArticleManifest";

export interface RetentionPreview {
  days: number;
  candidates: { id: string; path: string; activity: number }[];
  unknownActivity: number;
  protectedCount: number;
  reclaimableKeys: number;
  estimatedBytes: number;
}

/** A metadata-only preview. Unknown activity is never grounds for deletion. */
export function previewRetention(
  jobs: readonly ArticleJob[],
  days: number,
  lastActivity: (job: ArticleJob) => number | undefined,
  activeId?: string,
  activePath?: string,
  now = Date.now(),
): RetentionPreview {
  if (!Number.isSafeInteger(days) || days < 1 || days > 3650)
    throw new Error("Choose a retention period between 1 and 3650 days.");
  const cutoff = now - days * 86_400_000;
  const candidates: RetentionPreview["candidates"] = [];
  const keep = new Set<string>();
  let unknownActivity = 0;
  let protectedCount = 0;
  for (const job of jobs) {
    const activity = lastActivity(job);
    const protectedJob =
      job.pinned ||
      job.queue ||
      job.id === activeId ||
      job.path === activePath ||
      job.state === "running" ||
      job.state === "waiting";
    const known =
      activity !== undefined &&
      Number.isFinite(activity) &&
      activity > 0 &&
      activity <= now;
    if (
      !protectedJob &&
      known &&
      activity < cutoff &&
      job.chunks.some((chunk) => chunk.state === "cached")
    ) {
      candidates.push({ id: job.id, path: job.path, activity });
    } else {
      if (protectedJob) protectedCount++;
      else if (!known) unknownActivity++;
      for (const chunk of job.chunks) keep.add(chunk.key);
    }
  }
  const selected = new Set(candidates.map((item) => item.id));
  const sizes = new Map<string, number>();
  for (const job of jobs) {
    if (!selected.has(job.id)) continue;
    for (const chunk of job.chunks) {
      if (chunk.state !== "cached" || keep.has(chunk.key)) continue;
      sizes.set(chunk.key, Math.max(sizes.get(chunk.key) ?? 0, chunk.size));
    }
  }
  return {
    days,
    candidates: candidates.sort((a, b) => a.activity - b.activity),
    unknownActivity,
    protectedCount,
    reclaimableKeys: sizes.size,
    estimatedBytes: [...sizes.values()].reduce((sum, size) => sum + size, 0),
  };
}
