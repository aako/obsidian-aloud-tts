import { describe, expect, it } from "vitest";
import { AudioTextChunk } from "./AudioTextChunk";
import { buildTrack } from "./ActiveAudioText";
import { DecodedAudioData } from "./AudioSink";

describe("AudioTextChunk.evictAudioData", () => {
  it("clears heavy audio payloads while preserving timeline metadata", () => {
    const chunk = new AudioTextChunk({
      rawText: "Hello world.",
      start: 0,
      end: 12,
    });
    chunk.audio = { data: new ArrayBuffer(4), format: "mp3" };
    chunk.decodedAudio = { duration: 1.25 } as DecodedAudioData;
    chunk.duration = 1.25;
    chunk.timelineEpoch = 3;
    chunk.timelineStartSeconds = 42;
    chunk.timelineEndSeconds = 43.25;
    chunk.loading = true;
    chunk.failed = true;
    chunk.failureInfo = new Error("stale") as never;

    chunk.evictAudioData();

    expect(chunk.audio).toBeUndefined();
    expect(chunk.decodedAudio).toBeUndefined();
    expect(chunk.loading).toBe(false);
    expect(chunk.failed).toBeUndefined();
    expect(chunk.failureInfo).toBeUndefined();
    expect(chunk.duration).toBe(1.25);
    expect(chunk.timelineEpoch).toBe(3);
    expect(chunk.timelineStartSeconds).toBe(42);
    expect(chunk.timelineEndSeconds).toBe(43.25);
  });
});

describe("AudioTextChunk.reset", () => {
  it("invalidates timeline metadata for a new epoch", () => {
    const chunk = new AudioTextChunk({
      rawText: "Hello world.",
      start: 0,
      end: 12,
    });
    chunk.duration = 1.25;
    chunk.timelineEpoch = 3;
    chunk.timelineStartSeconds = 42;
    chunk.timelineEndSeconds = 43.25;

    chunk.reset();

    expect(chunk.duration).toBeUndefined();
    expect(chunk.timelineEpoch).toBeUndefined();
    expect(chunk.timelineStartSeconds).toBeUndefined();
    expect(chunk.timelineEndSeconds).toBeUndefined();
  });
});

describe("whole-note metadata exclusion", () => {
  it.each(["sentence", "paragraph"] as const)(
    "skips a complete YAML block before %s chunking",
    (chunkType) => {
      const metadata =
        "---\r\ntags:\r\n  - philosophy\r\ncreated: 2026-12-15\r\n" +
        "description: A long metadata sentence. Another metadata sentence.\r\n---\r\n";
      const body =
        "# The title\r\n\r\nThe first real sentence is long enough to read.";
      const text = metadata + body;
      const track = buildTrack(
        { text, filename: "Note.md", start: 0, end: text.length },
        chunkType,
      );
      expect(track.chunks.length).toBeGreaterThan(0);
      const spoken = track.chunks.map((chunk) => chunk.text).join(" ");
      expect(spoken).toContain("The title");
      expect(spoken).toContain("The first real sentence");
      expect(spoken).not.toMatch(/metadata|philosophy|2026-12-15|created:/);
      expect(track.chunks[0].start).toBe(metadata.length);
      for (const chunk of track.chunks)
        expect(text.slice(chunk.start, chunk.end)).toBe(chunk.rawText);
    },
  );

  it("creates no audio chunks for a properties-only note", () => {
    const text = "---\ntags: [private]\ncreated: 2026-12-15\n---";
    expect(
      buildTrack({ text, filename: "Note.md", start: 0, end: text.length })
        .chunks,
    ).toHaveLength(0);
  });

  it("does not discard an unfinished leading block", () => {
    const text = "---\nA real sentence with enough words for speech.";
    expect(
      buildTrack({ text, filename: "Note.md", start: 0, end: text.length })
        .chunks[0].text,
    ).toContain("A real sentence");
  });
});
