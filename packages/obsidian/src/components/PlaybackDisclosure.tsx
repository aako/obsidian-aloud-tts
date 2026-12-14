import * as React from "react";
import { createPortal } from "react-dom";
import { setIcon } from "obsidian";

export type PlaybackDisclosurePage =
  | "sentence"
  | "speed"
  | "more"
  | "reading"
  | "prepare"
  | "render"
  | "advanced"
  | "diagnostics";

const titles: Record<PlaybackDisclosurePage, string> = {
  sentence: "Go to Sentence",
  speed: "Playback Speed",
  more: "Listening Options",
  reading: "Read from",
  prepare: "Prepare Audio",
  render: "Audio Preparation",
  advanced: "Advanced",
  diagnostics: "Playback Diagnostics",
};

export function TransportIcon({ icon }: { icon: string }): React.ReactElement {
  const ref = React.useRef<HTMLSpanElement>(null);
  React.useLayoutEffect(() => {
    if (ref.current) setIcon(ref.current, icon);
  }, [icon]);
  return <span className="tts-v3-icon" ref={ref} aria-hidden="true" />;
}

export function PlaybackDisclosure({
  anchor,
  mobile,
  page,
  onClose,
  onBack,
  children,
}: {
  anchor: HTMLElement;
  mobile: boolean;
  page: PlaybackDisclosurePage;
  onClose: () => void;
  onBack?: () => void;
  children: React.ReactNode;
}): React.ReactElement {
  const titleId = React.useId();
  const panel = React.useRef<HTMLDialogElement>(null);

  React.useLayoutEffect(() => {
    const element = panel.current;
    if (!element) return;
    const doc = anchor.ownerDocument;
    const win = doc.defaultView;
    if (!win) return;
    const position = (): void => {
      const bounds = anchor.getBoundingClientRect();
      const width = Math.min(336, win.innerWidth - 16);
      const availableAbove = bounds.top - 14;
      const availableBelow = win.innerHeight - bounds.bottom - 14;
      const below = availableAbove < 160 && availableBelow > availableAbove;
      element.style.left = `${Math.max(8, Math.min(win.innerWidth - width - 8, bounds.right - width))}px`;
      element.style.width = `${width}px`;
      element.style.maxHeight = `${Math.max(0, below ? availableBelow : availableAbove)}px`;
      element.style.top = below ? `${bounds.bottom + 6}px` : "auto";
      element.style.bottom = below
        ? "auto"
        : `${win.innerHeight - bounds.top + 6}px`;
    };
    const outside = (event: PointerEvent): void => {
      if (
        !element.contains(event.target as Node) &&
        !anchor.contains(event.target as Node)
      )
        onClose();
    };
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    const positionSheet = (): void => {
      const viewport = win.visualViewport;
      if (!viewport) return;
      const bottom = Math.max(
        0,
        win.innerHeight - viewport.height - viewport.offsetTop,
      );
      element.style.bottom = `${bottom}px`;
      element.style.maxHeight = `${viewport.height * 0.8}px`;
    };
    if (mobile) {
      element.showModal();
      positionSheet();
      win.visualViewport?.addEventListener("resize", positionSheet);
      win.visualViewport?.addEventListener("scroll", positionSheet);
    } else {
      element.show();
      position();
      win.addEventListener("resize", position);
      doc.addEventListener("scroll", position, true);
      doc.addEventListener("pointerdown", outside);
      doc.addEventListener("keydown", escape, true);
    }
    return () => {
      element.close();
      win.removeEventListener("resize", position);
      win.visualViewport?.removeEventListener("resize", positionSheet);
      win.visualViewport?.removeEventListener("scroll", positionSheet);
      doc.removeEventListener("scroll", position, true);
      doc.removeEventListener("pointerdown", outside);
      doc.removeEventListener("keydown", escape, true);
      if (anchor.isConnected && anchor.getClientRects().length)
        anchor.focus({ preventScroll: true });
    };
  }, [anchor, mobile, onClose]);

  React.useLayoutEffect(() => {
    panel.current
      ?.querySelector<HTMLElement>("[data-initial-focus]")
      ?.focus({ preventScroll: true });
  }, [page]);

  return createPortal(
    <dialog
      ref={panel}
      className={`tts-v3-disclosure ${mobile ? "is-sheet" : "is-popover"}`}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (!mobile || event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (
          event.clientY < bounds.top ||
          event.clientY > bounds.bottom ||
          event.clientX < bounds.left ||
          event.clientX > bounds.right
        )
          onClose();
      }}
    >
      <header>
        {onBack && (
          <button
            type="button"
            aria-label={
              page === "diagnostics"
                ? "Back to advanced"
                : "Back to listening options"
            }
            onClick={onBack}
          >
            <TransportIcon icon="chevron-left" />
          </button>
        )}
        <h2 id={titleId}>{titles[page]}</h2>
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          data-initial-focus={page !== "sentence" ? "" : undefined}
        >
          <TransportIcon icon="x" />
        </button>
      </header>
      {children}
    </dialog>,
    anchor.ownerDocument.body,
  );
}
