import * as React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { buildTrack, readingFingerprint } from "open-tts";
import type { App, MarkdownView } from "obsidian";
import {
  ListeningView,
  ListeningViewModal,
  listeningParagraphs,
  recordedListeningTrack,
} from "./ListeningView";

vi.mock("obsidian", async (importOriginal) => ({
  ...(await importOriginal<typeof import("obsidian")>()),
  getFrontMatterInfo: () => ({ contentStart: 0 }),
}));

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

describe("Historical recording alignment", () => {
  const recording = {
    id: "recorded",
    path: "Article.md",
    count: 1,
    read: async () => null,
    alignment: {
      start: selectedStart,
      end: note.length,
      fingerprint: readingFingerprint(line),
      chunks: [{ start: selectedStart, end: note.length }],
    },
  };

  it("maps a saved selection independently of current voice or dictionary", () => {
    const aligned = recordedListeningTrack(note, "Article.md", recording);
    expect(aligned).toBeDefined();
    const [first, second] = listeningParagraphs(
      note,
      frontmatter.length,
      aligned,
    );
    expect(first.parts.every((part) => part.position === undefined)).toBe(true);
    expect(second.parts[0].position).toBe(0);
  });

  it("rejects edited text and a different file", () => {
    expect(
      recordedListeningTrack(
        note.replace(/sentence\.$/, "passage."),
        "Article.md",
        recording,
      ),
    ).toBeUndefined();
    expect(recordedListeningTrack(note, "Other.md", recording)).toBeUndefined();
  });

  it("does not guess missing or invalid saved chunk boundaries", () => {
    for (const chunks of [
      [{}],
      [{ start: selectedStart - 1, end: note.length }],
      [{ start: selectedStart, end: note.length + 1 }],
      [],
    ]) {
      expect(
        recordedListeningTrack(note, "Article.md", {
          ...recording,
          alignment: { ...recording.alignment, chunks },
        }),
      ).toBeUndefined();
    }
  });
});

describe("Listening View follow behavior", () => {
  it("preserves following after layout scrolls and pauses it for manual gestures", () => {
    const setFollowing = vi.fn();
    const seekSentence = vi.fn();
    render(
      React.createElement(ListeningView, {
        modal: {
          source: note,
          contentStart: frontmatter.length,
          title: "Article",
        } as ListeningViewModal,
        article: track,
        position: 0,
        seekSentence,
        following: true,
        setFollowing,
        returnRequest: 0,
        returnToText: vi.fn(),
        scrubbing: false,
        more: null,
        transport: null,
      }),
    );
    const reader = screen.getByRole("article");
    fireEvent.click(screen.getByRole("button", { name: line }));
    expect(seekSentence).toHaveBeenCalledWith(0);
    expect(setFollowing).not.toHaveBeenCalled();
    reader.scrollTop = 100;
    fireEvent.scroll(reader);
    expect(setFollowing).not.toHaveBeenCalled();
    fireEvent.touchStart(reader, { touches: [{ clientY: 100 }] });
    fireEvent.touchMove(reader, { touches: [{ clientY: 103 }] });
    expect(setFollowing).not.toHaveBeenCalled();
    fireEvent.touchMove(reader, { touches: [{ clientY: 120 }] });
    expect(setFollowing).toHaveBeenCalledWith(false);
    setFollowing.mockClear();
    fireEvent.wheel(reader, { deltaY: 40 });
    expect(setFollowing).toHaveBeenCalledWith(false);
  });
});

describe("Aloud-owned reader dialog", () => {
  it("opens without host modal chrome and cleans up once on cancellation", () => {
    const origin = {
      file: { path: "Article.md", basename: "Article" },
      getViewData: () => note,
      containerEl: document.createElement("div"),
    } as unknown as MarkdownView;
    const on = vi.fn(() => ({}));
    const offref = vi.fn();
    const app = {
      workspace: { activeLeaf: { view: origin }, on, offref },
    } as unknown as App;
    const dismissed = vi.fn();
    const reader = new ListeningViewModal(app, origin, dismissed);
    reader.contentEl.showModal = function () {
      this.open = true;
    };
    reader.contentEl.close = function () {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    };
    try {
      reader.open();
      expect(reader.contentEl.isConnected).toBe(true);
      expect(reader.contentEl.open).toBe(true);
      expect(reader.contentEl.className).toBe("tts-listening-dialog");
      expect(reader.contentEl.querySelector(".modal-close-button")).toBeNull();
      expect(on).toHaveBeenCalledTimes(3);
      const cancel = new Event("cancel", { cancelable: true });
      reader.contentEl.dispatchEvent(cancel);
      expect(cancel.defaultPrevented).toBe(true);
      expect(reader.contentEl.isConnected).toBe(false);
      expect(offref).toHaveBeenCalledTimes(3);
      expect(dismissed).toHaveBeenCalledExactlyOnceWith("reader-close-host");
      reader.close();
      expect(dismissed).toHaveBeenCalledTimes(1);
    } finally {
      reader.close();
    }
  });
});
