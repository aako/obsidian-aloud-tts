import { describe, expect, it } from "vitest";
import { buildTrack } from "open-tts";
import { listeningParagraphs } from "./ListeningView";

const frontmatter = "---\nstatus: draft\n---\n";
const line = "This is enough text to form a complete sentence.";
const paragraphs = `${line} Another sentence completes the opening.\n\n${line}`;
const note = frontmatter + paragraphs;
const selectedStart = note.lastIndexOf(line);
const track = buildTrack({
  filename: "Article.md",
  text: line,
  sourcePath: "Article.md",
  start: selectedStart,
  end: selectedStart + line.length,
});

describe("Listening View source mapping", () => {
  it("keeps paragraph order and highlights the selected occurrence of repeated text", () => {
    const [first, second] = listeningParagraphs(
      note,
      frontmatter.length,
      track,
    );
    expect(first.parts.every((part) => part.position === undefined)).toBe(true);
    expect(first.parts.map((part) => part.text).join("")).toContain(line);
    expect(second.parts).toEqual([
      { offset: selectedStart, position: 0, text: line },
    ]);
  });

  it("leaves changed text readable without attaching a stale spoken position", () => {
    const edited =
      note.slice(0, selectedStart) + line.replace("complete", "long");
    const [, second] = listeningParagraphs(edited, frontmatter.length, track);
    expect(second.parts[0].text).toContain("long sentence");
    expect(second.parts[0].position).toBeUndefined();
  });

  it("keeps sentence mapping across paragraph boundaries", () => {
    const combined = buildTrack(
      {
        filename: "Article.md",
        text: paragraphs,
        start: frontmatter.length,
        end: note.length,
      },
      "paragraph",
    );
    const blocks = listeningParagraphs(note, frontmatter.length, combined);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].parts[0].position).toBe(0);
    expect(blocks[1].parts[0].position).toBe(1);
  });
});
