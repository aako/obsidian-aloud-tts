import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { audioDigest, preparedFileBelongsTo } from "./PreparedAudioCache";

describe("legacy prepared file cleanup", () => {
  beforeEach(() => vi.stubGlobal("crypto", webcrypto));
  afterEach(() => vi.unstubAllGlobals());

  it("matches only exact prepared files belonging to selected jobs", () => {
    const digest = "a".repeat(64);
    const prefix = `prepared-v1-abc-${digest}`;
    const jobs = new Set(["abc"]);
    expect(preparedFileBelongsTo(`${prefix}.json`, jobs)).toBe(true);
    expect(preparedFileBelongsTo(`${prefix}-${digest}.mp3`, jobs)).toBe(true);
    const staged = `${prefix}.json.abc-def.tmp`;
    expect(preparedFileBelongsTo(staged, jobs)).toBe(true);
    expect(preparedFileBelongsTo(`${prefix}.json`, new Set(["def"]))).toBe(
      false,
    );
    expect(preparedFileBelongsTo(`abc-${digest}.mp3`, jobs)).toBe(false);
    expect(preparedFileBelongsTo("article-abc.a.json", jobs)).toBe(false);
    expect(preparedFileBelongsTo(`other/${prefix}.json`, jobs)).toBe(false);
  });

  it("keeps the historical SHA-256 digest of source bytes", async () => {
    const bytes = new TextEncoder().encode("abc").buffer;
    expect(await audioDigest(bytes)).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});
