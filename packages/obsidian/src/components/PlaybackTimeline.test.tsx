import * as React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PlaybackTimeline } from "./PlaybackTimeline";

function fixture() {
  const seek = vi.fn();
  const ancestorTouch = vi.fn();
  const { container } = render(
    <div onTouchStart={ancestorTouch}>
      <PlaybackTimeline
        state={{ phase: "paused", elapsed: 20, duration: 100, count: 10 }}
        seek={seek}
        sentenceAtTime={(time) => Math.min(9, Math.floor(time / 10))}
      />
    </div>,
  );
  const area = container.querySelector(".tts-v3-scrub")!;
  const rail = container.querySelector<HTMLElement>(".tts-v3-rail")!;
  vi.spyOn(rail, "getBoundingClientRect").mockReturnValue(
    new DOMRect(40, 0, 200, 4),
  );
  const point = (clientX: number, clientY = 10) => ({
    identifier: 1,
    clientX,
    clientY,
  });
  return { area, ancestorTouch, point, seek };
}

describe("Playback scrubber", () => {
  it("shows read-only chunk progress for a recording without timing", () => {
    const seek = vi.fn();
    const { container } = render(
      <PlaybackTimeline
        state={{ phase: "playing", position: 281, count: 338 }}
        seek={seek}
      />,
    );
    expect(screen.getByText("Chunk progress")).toBeTruthy();
    expect(screen.getByText("Timing unavailable")).toBeTruthy();
    const slider = screen.getByRole("slider");
    expect((slider as HTMLInputElement).disabled).toBe(true);
    expect(slider.getAttribute("aria-valuetext")).toBe(
      "Chunk 282 of 338; audio timing unavailable",
    );
    const progress = container.querySelector<HTMLElement>(
      ".tts-v3-played-range",
    );
    expect(parseFloat(progress?.style.width ?? "")).toBeCloseTo(
      (282 / 338) * 100,
    );
    fireEvent.click(container.querySelector(".tts-v3-scrub")!, {
      clientX: 140,
      detail: 1,
    });
    fireEvent.keyDown(slider, { key: "Home" });
    expect(seek).not.toHaveBeenCalled();
  });

  it("does not show the timed prefix as the position when playing beyond it", () => {
    const { rerender } = render(
      <PlaybackTimeline
        state={{
          phase: "playing",
          position: 7,
          count: 10,
          duration: 30,
          durationIsPartial: true,
        }}
        seek={vi.fn()}
      />,
    );
    expect((screen.getByRole("slider") as HTMLInputElement).disabled).toBe(
      true,
    );
    expect(screen.getByText("Timing unavailable")).toBeTruthy();
    rerender(
      <PlaybackTimeline
        state={{
          phase: "playing",
          position: 7,
          count: 10,
          elapsed: 75,
          duration: 100,
        }}
        seek={vi.fn()}
      />,
    );
    expect((screen.getByRole("slider") as HTMLInputElement).disabled).toBe(
      false,
    );
    expect(screen.getByText("1:15")).toBeTruthy();
    expect(screen.getByText("1:40")).toBeTruthy();
  });

  it("shows speed-adjusted remaining listening time only for complete timing", () => {
    const { rerender } = render(
      <PlaybackTimeline
        state={{ phase: "playing", elapsed: 1966, duration: 2427, count: 338 }}
        playbackRate={1.4}
      />,
    );
    expect(screen.getByText("5:29 left")).toBeTruthy();
    rerender(
      <PlaybackTimeline
        state={{
          phase: "playing",
          elapsed: 1966,
          duration: 2427,
          count: 338,
          durationIsPartial: true,
        }}
        playbackRate={1.4}
      />,
    );
    expect(screen.queryByText("5:29 left")).toBeNull();
  });

  it("previews a touch drag and commits once at the real endpoint", () => {
    const { area, ancestorTouch, point, seek } = fixture();
    fireEvent.touchStart(area, {
      touches: [point(40)],
      changedTouches: [point(40)],
    });
    expect(ancestorTouch).not.toHaveBeenCalled();
    fireEvent.touchMove(area, { changedTouches: [point(140)] });
    expect(screen.getByText("0:50")).toBeTruthy();
    expect(screen.getByText("Sentence 6")).toBeTruthy();
    expect(seek).not.toHaveBeenCalled();
    fireEvent.touchEnd(area, { changedTouches: [point(246)] });
    fireEvent.click(area, { clientX: 246, detail: 1 });
    expect(seek).toHaveBeenCalledExactlyOnceWith(100);
  });

  it("abandons vertical gestures and cancellation while keeping keyboard seeking", () => {
    const { area, point, seek } = fixture();
    fireEvent.touchStart(area, {
      touches: [point(40)],
      changedTouches: [point(40)],
    });
    fireEvent.touchMove(area, { changedTouches: [point(42, 44)] });
    fireEvent.touchEnd(area, { changedTouches: [point(100, 44)] });
    expect(seek).not.toHaveBeenCalled();

    fireEvent.touchStart(area, {
      touches: [point(140)],
      changedTouches: [point(140)],
    });
    fireEvent.touchMove(area, { changedTouches: [point(170)] });
    fireEvent.touchCancel(area, { changedTouches: [point(170)] });
    expect(seek).not.toHaveBeenCalled();
    expect(screen.getByRole("slider").getAttribute("aria-valuetext")).toBe(
      "0:20 of 1:40",
    );

    fireEvent.keyDown(screen.getByRole("slider"), { key: "Home" });
    expect(seek).toHaveBeenCalledExactlyOnceWith(0);
  });

  it("supports a rail click from hosts that deliver only a click", () => {
    const { area, seek } = fixture();
    fireEvent.click(area, { clientX: 140, detail: 1 });
    expect(seek).toHaveBeenCalledExactlyOnceWith(50);
  });
});
