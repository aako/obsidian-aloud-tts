import { describe, expect, it } from "vitest";
import type { ArticleJob } from "./ArticleManifest";
import { previewRetention } from "./ArticleRetention";

const day = 86_400_000;
const now = 200 * day;

function job(id: string, keys: string[], extra: Partial<ArticleJob> = {}) {
  return {
    id,
    path: id + ".md",
    start: 0,
    end: 10,
    fingerprint: "abc",
    voice: "test",
    chunkType: "sentence",
    chunks: keys.map((key) => ({ key, size: 100, state: "cached" })),
    state: "complete",
    message: "",
    generation: 0,
    ...extra,
  } as ArticleJob;
}

describe("retention preview", () => {
  it("protects pinned, queued, active, recent and unknown recordings", () => {
    const jobs = [
      job("old", ["a", "b", "c"]),
      job("older", ["a", "d"]),
      job("pinned", ["b"], { pinned: true }),
      job("queued", ["c"], {
        queue: { at: 1, requests: 0, additionalCharacters: 0 },
      }),
      job("active", ["e"]),
      job("unknown", ["d"]),
      job("recent", ["f"]),
    ];
    const result = previewRetention(
      jobs,
      30,
      (item) =>
        item.id === "unknown"
          ? undefined
          : item.id === "recent"
            ? now - day
            : now - 60 * day,
      "active",
      undefined,
      now,
    );
    expect(result.candidates.map((item) => item.id)).toEqual(["old", "older"]);
    expect(result.protectedCount).toBe(3);
    expect(result.unknownActivity).toBe(1);
    expect(result.reclaimableKeys).toBe(1);
    expect(result.estimatedBytes).toBe(100);
    expect(jobs.every((item) => item.state === "complete")).toBe(true);
  });

  it("does not treat invalid activity or a future timestamp as old", () => {
    const jobs = [job("a", ["a"]), job("b", ["b"]), job("c", ["c"])];
    const result = previewRetention(
      jobs,
      30,
      (item) => (item.id === "a" ? 0 : item.id === "b" ? NaN : now + day),
      undefined,
      undefined,
      now,
    );
    expect(result.unknownActivity).toBe(3);
    expect(result.candidates).toHaveLength(0);
    expect(() => previewRetention(jobs, 0, () => 1)).toThrow();
  });
});
