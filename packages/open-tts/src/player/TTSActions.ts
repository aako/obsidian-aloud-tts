import { AudioStore } from "./AudioStore";
import { TTSPluginSettingsStore } from "./TTSPluginSettings";

export interface TTSPlaybackActionBridge {
  playSelection(): void;
  togglePreparedPlayback?(): boolean;
  stepPreparedSentence?(direction: 1 | -1): boolean;
  /** Optional Obsidian context; the shared web player has no active file. */
  activeMarkdownPath?: string | null;
}

/**
 * Interface for TTS player actions.
 * Pure functions that encapsulate player operations.
 */
export interface TTSActions {
  // Playback control
  playSelection(): void;
  playPause(): void;
  stop(): void;
  next(): void;
  previous(): void;

  // Speed control
  speedUp(): void;
  speedDown(): void;
  canSpeedUp(): boolean;
  canSpeedDown(): boolean;

  // Autoscroll
  toggleAutoscroll(): void;

  // State getters
  isPlaying(): boolean;
  isPaused(): boolean;
  hasActiveText(): boolean;
  currentSpeed(): number;
  autoscrollEnabled(): boolean;
}

const MIN_SPEED = 0.5;
const MAX_SPEED = 2.5;
const SPEED_STEP = 0.1;

/**
 * Creates a TTSActions instance from the audio system components.
 */
export function createTTSActions(
  player: AudioStore,
  settings: TTSPluginSettingsStore,
  bridge: TTSPlaybackActionBridge,
): TTSActions {
  return {
    playSelection(): void {
      bridge.playSelection();
    },

    playPause(): void {
      if (bridge.togglePreparedPlayback?.()) return;
      const active = player.activeText;
      // Obsidian retains an old audio session while the reader navigates.
      // Play must begin the note on screen, not silently resume that session.
      if (
        !active ||
        (bridge.activeMarkdownPath &&
          !active.audio?.recording &&
          active.audio?.sourcePath !== bridge.activeMarkdownPath)
      ) {
        bridge.playSelection();
      } else if (active.isPlaying) {
        active.pause();
      } else {
        if (active.audio?.recording && active.position < 0)
          active.setPosition(0);
        active.play();
      }
    },

    stop(): void {
      player.closePlayer();
    },

    next(): void {
      if (!bridge.stepPreparedSentence?.(1)) player.activeText?.goToNext();
    },

    previous(): void {
      if (!bridge.stepPreparedSentence?.(-1)) player.activeText?.goToPrevious();
    },

    speedUp(): void {
      const current = settings.settings.playbackSpeed;
      const next = Math.min(MAX_SPEED, current + SPEED_STEP);
      if (next !== current) {
        settings.setSpeed(next);
      }
    },

    speedDown(): void {
      const current = settings.settings.playbackSpeed;
      const next = Math.max(MIN_SPEED, current - SPEED_STEP);
      if (next !== current) {
        settings.setSpeed(next);
      }
    },

    canSpeedUp(): boolean {
      return settings.settings.playbackSpeed < MAX_SPEED;
    },

    canSpeedDown(): boolean {
      return settings.settings.playbackSpeed > MIN_SPEED;
    },

    toggleAutoscroll(): void {
      const newValue = !player.autoScrollEnabled;
      if (newValue) {
        player.enableAutoScrollAndScrollToCurrent();
      } else {
        player.disableAutoScroll();
      }
      // Persist the setting
      settings.updateSettings({ autoScrollPlayerView: newValue });
    },

    isPlaying(): boolean {
      return player.activeText?.isPlaying ?? false;
    },

    isPaused(): boolean {
      return !!player.activeText && !player.activeText.isPlaying;
    },

    hasActiveText(): boolean {
      return !!player.activeText;
    },

    currentSpeed(): number {
      return settings.settings.playbackSpeed;
    },

    autoscrollEnabled(): boolean {
      return player.autoScrollEnabled;
    },
  };
}
