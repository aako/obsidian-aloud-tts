import { setIcon } from "obsidian";

interface TransportActions {
  playPause: () => void;
  step: (direction: 1 | -1) => void;
  seek: (seconds: number) => void;
  jump: (index: number) => void;
  changeRate: (rate: number) => void;
}

interface TransportState {
  position: number | undefined;
  count: number;
  playing: boolean;
  duration: number;
  elapsed: number;
  rate: number;
}

function formatTime(seconds: number): string {
  const value = Math.max(0, Math.floor(seconds));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

function labelIcon(element: HTMLElement, icon: string, label: string): void {
  element.setAttribute("aria-label", label);
  element.title = label;
  setIcon(element, icon);
}

export function createPreparedTransport(actions: TransportActions): {
  element: HTMLDivElement;
  options: HTMLDivElement;
  render: (state?: TransportState) => void;
} {
  const element = document.createElement("div");
  element.className = "tts-prepared-controls";
  const row = document.createElement("div");
  row.className = "tts-prepared-transport";
  const buttons = document.createElement("div");
  buttons.className = "tts-prepared-buttons";
  const transportButton = (
    icon: string,
    label: string,
    run: () => void,
  ): HTMLButtonElement => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "tts-prepared-icon";
    labelIcon(button, icon, label);
    button.addEventListener("click", run);
    buttons.appendChild(button);
    return button;
  };
  const previous = transportButton("skip-back", "Previous sentence", () =>
    actions.step(-1),
  );
  const play = transportButton(
    "play",
    "Play prepared audio",
    actions.playPause,
  );
  play.classList.add("tts-prepared-primary");
  const next = transportButton("skip-forward", "Next sentence", () =>
    actions.step(1),
  );

  const speed = document.createElement("select");
  speed.className = "tts-prepared-rate";
  speed.setAttribute("aria-label", "Playback speed");
  for (const rate of [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]) {
    speed.add(new Option(`${rate}×`, String(rate)));
  }
  speed.addEventListener("change", () =>
    actions.changeRate(Number(speed.value)),
  );

  const more = document.createElement("button");
  more.type = "button";
  more.className = "tts-prepared-icon";
  labelIcon(more, "ellipsis", "More prepared controls");
  const options = document.createElement("div");
  options.className = "tts-prepared-options";
  options.id = `tts-prepared-options-${crypto.randomUUID()}`;
  more.setAttribute("aria-controls", options.id);
  const showOptions = (open: boolean): void => {
    options.hidden = !open;
    more.setAttribute("aria-expanded", String(open));
  };
  showOptions(false);
  more.addEventListener("click", () => showOptions(options.hidden));
  element.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || options.hidden) return;
    event.stopPropagation();
    showOptions(false);
    more.focus();
  });
  const jump = document.createElement("form");
  const field = document.createElement("input");
  field.type = "number";
  field.min = "1";
  field.step = "1";
  field.required = true;
  field.placeholder = "Sentence";
  field.setAttribute("aria-label", "Sentence number");
  const go = document.createElement("button");
  go.type = "submit";
  go.textContent = "Go to sentence";
  jump.append(field, go);
  jump.addEventListener("submit", (event) => {
    event.preventDefault();
    actions.jump(field.valueAsNumber - 1);
    showOptions(false);
    more.focus();
  });
  options.append(jump);
  row.append(buttons, speed, more);

  const seekRow = document.createElement("div");
  seekRow.className = "tts-prepared-seek";
  const scrub = document.createElement("input");
  scrub.type = "range";
  scrub.min = "0";
  scrub.step = "any";
  scrub.setAttribute("aria-label", "Seek prepared audio");
  const elapsed = document.createElement("span");
  const total = document.createElement("span");
  elapsed.className = total.className = "tts-prepared-time";
  elapsed.setAttribute("aria-hidden", "true");
  total.setAttribute("aria-hidden", "true");
  seekRow.append(elapsed, scrub, total);
  element.append(row, seekRow, options);

  let scrubbing = false;
  let state: TransportState | undefined;
  const preview = (seconds: number): void => {
    if (!state) return;
    const time = formatTime(seconds);
    const duration = formatTime(state.duration);
    if (elapsed.textContent !== time) elapsed.textContent = time;
    if (total.textContent !== duration) total.textContent = duration;
    const description = `${time} of ${duration}`;
    if (scrub.getAttribute("aria-valuetext") !== description)
      scrub.setAttribute("aria-valuetext", description);
  };
  scrub.addEventListener("input", () => {
    scrubbing = true;
    preview(scrub.valueAsNumber);
  });
  scrub.addEventListener("change", () => {
    scrubbing = false;
    actions.seek(scrub.valueAsNumber);
  });
  const cancelPreview = (): void => {
    if (!scrubbing || !state) return;
    scrubbing = false;
    scrub.value = String(state.elapsed);
    preview(state.elapsed);
  };
  scrub.addEventListener("blur", cancelPreview);
  scrub.addEventListener("pointercancel", cancelPreview);

  const render = (nextState?: TransportState): void => {
    state = nextState;
    seekRow.hidden = !state;
    jump.hidden = !state;
    play.disabled = speed.disabled = !state;
    previous.disabled = state?.position === undefined;
    next.disabled =
      !state ||
      state.position === undefined ||
      state.position >= state.count - 1;
    if (!state) return;
    const label = state.playing
      ? "Pause prepared audio"
      : "Play prepared audio";
    if (play.getAttribute("aria-label") !== label)
      labelIcon(play, state.playing ? "pause" : "play", label);
    scrub.max = String(state.duration);
    if (!scrubbing) {
      scrub.value = String(state.elapsed);
      preview(state.elapsed);
    }
    field.max = String(state.count);
    const rate = String(state.rate);
    if (!Array.from(speed.options).some((option) => option.value === rate))
      speed.add(new Option(`${rate}×`, rate));
    speed.value = rate;
  };
  render();
  return { element, options, render };
}
