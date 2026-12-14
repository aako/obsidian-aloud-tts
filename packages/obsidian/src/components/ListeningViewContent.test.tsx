import * as React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ListeningViewContent } from "./ListeningView";
import { buildTrack } from "open-tts";

describe("host-independent listening presentation", () => {
  it("renders an article inside a workspace without a close action", () => {
    const view = render(
      <ListeningViewContent
        source={{
          source: "The first sentence. The second sentence.",
          contentStart: 0,
          title: "Example",
        }}
        following={false}
        setFollowing={vi.fn()}
        returnRequest={0}
        returnToText={vi.fn()}
        scrubbing={false}
        more={<button>More actions</button>}
        transport={<button>Play</button>}
      />,
    );
    expect(
      screen.getByText("The first sentence. The second sentence."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back to note" })).toBeNull();
    expect(view.container.querySelector("dialog")).toBeNull();
  });

  it("updates only current sentence markers and catches up on visibility return", () => {
    const source =
      "The first sentence has enough words to stand alone. The second sentence also has enough words to stand alone.";
    const track = buildTrack(
      { text: source, filename: "Example.md", start: 0, end: source.length },
      "sentence",
    );
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const props = {
      source: { source, contentStart: 0, title: "Example" },
      article: track,
      following: false,
      setFollowing: vi.fn(),
      returnRequest: 0,
      returnToText: vi.fn(),
      scrubbing: false,
      more: null,
      transport: null,
      seekSentence: vi.fn(),
    };
    try {
      const { container, rerender } = render(
        <ListeningViewContent {...props} position={0} />,
      );
      const first = container.querySelector('[data-listening-position="0"]');
      const second = container.querySelector('[data-listening-position="1"]');
      expect(first?.getAttribute("aria-current")).toBe("true");
      expect(second?.hasAttribute("data-listening-current")).toBe(false);
      hidden.mockReturnValue(true);
      rerender(<ListeningViewContent {...props} position={1} />);
      expect(first?.getAttribute("aria-current")).toBe("true");
      expect(second?.hasAttribute("data-listening-current")).toBe(false);
      hidden.mockReturnValue(false);
      fireEvent(document, new Event("visibilitychange"));
      expect(first?.hasAttribute("aria-current")).toBe(false);
      expect(second?.getAttribute("aria-current")).toBe("true");
      expect(container.querySelector('[data-listening-position="0"]')).toBe(
        first,
      );
      expect(container.querySelector('[data-listening-position="1"]')).toBe(
        second,
      );
      fireEvent.click(first!);
      expect(props.seekSentence).toHaveBeenCalledWith(0);
    } finally {
      hidden.mockRestore();
    }
  });

  it("delegates dismissal to the host when one is supplied", () => {
    const onClose = vi.fn();
    render(
      <ListeningViewContent
        source={{ source: "Example text.", contentStart: 0, title: "Example" }}
        onClose={onClose}
        following={false}
        setFollowing={vi.fn()}
        returnRequest={0}
        returnToText={vi.fn()}
        scrubbing={false}
        more={null}
        transport={null}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Back to note" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
