import {
  Extension,
  RangeSetBuilder,
  StateEffect,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewUpdate,
} from "@codemirror/view";
import * as mobx from "mobx";
import { AudioStore } from "open-tts";
import { AudioTextChunk } from "open-tts";
import { TextEdit } from "open-tts";

// Unified bridge interface - common subset that both implementations need
export interface TTSEditorBridge {
  /** editor that is currently playing audio */
  activeEditor: EditorView | undefined;
  /** editor that has cursor */
  focusedEditor: EditorView | undefined;
  /** set true when playing from the clipboard or other transient audio */
  detachedAudio: boolean;
  playSelection: () => void;
  playDetached: (text: string) => void;
  onTextChanged: (
    position: number,
    type: "add" | "remove",
    text: string,
  ) => void;
  openSettings: () => void;
  destroy: () => void;
  isMobile: () => boolean;
  exportAudio: (text: string, replaceSelection?: boolean) => Promise<void>;
  /** Export the entire active document as an audio file. Destination is
   * controlled by the `audioExportDestination` setting (vault folder, OS
   * download, or prompt). Does not modify the editor contents. */
  saveDocumentAudio: () => Promise<void>;
}

export interface TTSAutoscrollRange {
  from: number;
  to: number;
}

// State Management
export const setViewState = StateEffect.define<TTSCodeMirrorState>();

export interface TTSCodeMirrorState {
  playerState?: {
    isPlaying: boolean;
    playingTrack?: AudioTextChunk;
    tracks?: AudioTextChunk[];
    verifySource?: boolean;
  };
  decoration?: DecorationSet;
}

export function playerToCodeMirrorState(
  player: AudioStore,
): TTSCodeMirrorState {
  if (player.activeText) {
    const currentTrack = player.activeText.currentChunk;

    return {
      playerState: {
        isPlaying: player.activeText.isPlaying && !!currentTrack,
        playingTrack: currentTrack || undefined,
        tracks: mobx.toJS(player.activeText.audio.chunks) || [],
      },
    };
  } else {
    return {};
  }
}

/** Highlights the currently selected and playing text */
function createTTSHighlightField(
  autoscrollSetting: { autoScrollPlayerView: boolean },
  player: AudioStore,
  onAutoscroll?: (range: TTSAutoscrollRange) => void,
) {
  return StateField.define<TTSCodeMirrorState>({
    create() {
      return {};
    },
    update(value, tr): TTSCodeMirrorState {
      const effects: StateEffect<TTSCodeMirrorState>[] = tr.effects.flatMap(
        (e) => (e.is(setViewState) ? [e] : []),
      );
      if (!effects.length && !tr.docChanged) {
        return value;
      }

      const currentState = effects.reverse()[0]?.value || value;

      let currentTextPosition: { from: number; to: number } | undefined;

      if (currentState.playerState?.playingTrack) {
        const active = currentState.playerState.playingTrack;
        if (
          active &&
          (!currentState.playerState.verifySource ||
            (active.end <= tr.newDoc.length &&
              tr.newDoc.sliceString(active.start, active.end) ===
                active.rawText))
        ) {
          currentTextPosition = {
            from: active.start,
            to: active.end,
          };
        }
      }

      if (!currentTextPosition) {
        return {
          playerState: currentState.playerState,
        };
      } else {
        const b = new RangeSetBuilder<Decoration>();
        b.add(
          currentTextPosition.from,
          currentTextPosition.to,
          Decoration.mark({
            class: "tts-cm-playing-now",
          }),
        );
        const newDecoration = b.finish();

        if (
          onAutoscroll &&
          autoscrollSetting.autoScrollPlayerView &&
          currentState.playerState?.isPlaying &&
          currentState.playerState?.playingTrack &&
          player.autoScrollEnabled
        ) {
          const { from, to } = currentTextPosition;
          onAutoscroll({ from, to });
        }

        return {
          playerState: currentState.playerState,
          decoration: newDecoration,
        };
      }
    },
    provide: (field) => {
      return EditorView.decorations.from(
        field,
        (x) => x.decoration || Decoration.none,
      );
    },
  });
}

/** Handle text changes for TTS */
export function createTextChangeHandler(
  player: AudioStore,
  bridge: TTSEditorBridge,
) {
  return EditorView.updateListener.of((update: ViewUpdate) => {
    if (update.docChanged && bridge.activeEditor === update.view) {
      // Loop through each change in the transaction
      update.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
        const addedText = inserted.toString();
        const removedText = update.startState.doc.sliceString(fromA, toA);

        // Defer the update to avoid updating during update
        setTimeout(() => {
          const updates: TextEdit[] = [];
          if (removedText) {
            updates.push({
              position: fromA,
              type: "remove",
              text: removedText,
            });
          }
          if (addedText) {
            updates.push({ position: fromA, type: "add", text: addedText });
          }
          if (updates.length && player.activeText) {
            player.activeText.onMultiTextChanged(updates);
          }
        }, 0);
      });
    }

    // Handle scroll events - disable autoscroll when user scrolls
    if (update.viewportChanged && bridge.activeEditor === update.view) {
      // Check if this viewport change happened shortly after our programmatic scroll
      const lastProgrammaticScroll = player.getLastProgrammaticScroll();
      const timeSinceProgrammatic = Date.now() - lastProgrammaticScroll;

      // If it's been more than 100ms since our last programmatic scroll,
      // this is likely a user scroll
      if (timeSinceProgrammatic > 100) {
        player.disableAutoScroll();
      }
    }
  });
}

interface EditorPlaybackState {
  state: TTSCodeMirrorState;
  editorView: EditorView | undefined;
}

/** Synchronize player state with editor highlighting */
export function createPlayerSynchronizer(
  player: AudioStore,
  bridge: TTSEditorBridge,
  preparedState?: () => EditorPlaybackState | undefined,
): () => void {
  return mobx.reaction(
    () =>
      preparedState?.() ?? {
        state: playerToCodeMirrorState(player),
        editorView: bridge.activeEditor,
      },
    ({ state: newState, editorView: newEditor }, previous) => {
      if (previous?.editorView && previous.editorView !== newEditor) {
        previous.editorView.dispatch({
          effects: setViewState.of({}),
        });
      }
      if (newEditor) {
        newEditor.dispatch({
          effects: setViewState.of(newState),
        });
      }
    },
    {
      fireImmediately: true,
      equals: mobx.comparer.structural,
    },
  );
}

/** Core TTS highlighting extension */
export function createTTSHighlightExtension(
  player: AudioStore,
  bridge: TTSEditorBridge,
  autoscrollSetting: { autoScrollPlayerView: boolean },
  customTheme?: Extension,
  onAutoscroll?: (range: TTSAutoscrollRange) => void,
): Extension {
  const ttsHighlightField = createTTSHighlightField(
    autoscrollSetting,
    player,
    onAutoscroll,
  );
  const defaultTheme = EditorView.theme({
    ".tts-cm-playing-now": {
      backgroundColor: "rgba(128, 0, 128, 0.4)",
    },
  });

  return [
    ttsHighlightField,
    customTheme || defaultTheme,
    createTextChangeHandler(player, bridge),
  ];
}
