import * as React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ListeningViewContent } from "./ListeningView";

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
