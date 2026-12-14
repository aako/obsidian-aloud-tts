import type { App } from "obsidian";
import { TFile } from "obsidian";

/** The future native listening leaf, never a hidden Markdown editor. */
export const NATIVE_LISTENING_VIEW_TYPE = "aloud-native-listening";

/** Only the active leaf is authoritative; never fall back to a sticky editor. */
export function activeNativeListeningFile(app: App): TFile | undefined {
  const view = app.workspace.activeLeaf?.view;
  if (view?.getViewType() !== NATIVE_LISTENING_VIEW_TYPE) return undefined;
  const file = (view as { file?: TFile | null }).file;
  return file instanceof TFile && file.extension === "md" ? file : undefined;
}
