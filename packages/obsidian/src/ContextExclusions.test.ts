import { describe, expect, it } from "vitest";
import { matchesExclusion, parseExclusions } from "./ContextExclusions";

describe("context exclusions", () => {
  it("has empty public defaults and combines rules with OR", () => {
    expect(matchesExclusion("", { viewType: "custom-player" })).toBe(false);
    const rules = "view: custom-player\nproperty: private_audio = true";
    expect(matchesExclusion(rules, { viewType: "custom-player" })).toBe(true);
    expect(
      matchesExclusion(rules, { frontmatter: { private_audio: true } }),
    ).toBe(true);
    expect(
      matchesExclusion(rules, { frontmatter: { private_audio: "true" } }),
    ).toBe(false);
  });

  it("matches exact paths and folder boundaries", () => {
    const rules = "path: Private/\npath: Exact.md";
    expect(matchesExclusion(rules, { path: "Private/a.md" })).toBe(true);
    expect(matchesExclusion(rules, { path: "Private2/a.md" })).toBe(false);
    expect(matchesExclusion(rules, { path: "Exact.md" })).toBe(true);
    expect(matchesExclusion(rules, { path: "Other/Exact.md" })).toBe(false);
  });

  it("rejects malformed rules and does not silently allow them", () => {
    expect(() => parseExclusions("property: x = [true]")).toThrow("line 1");
    expect(() => parseExclusions("path: ../Private")).toThrow("line 1");
    expect(matchesExclusion("unknown: value", {})).toBe(true);
    expect(matchesExclusion(undefined, {})).toBe(false);
  });
});
