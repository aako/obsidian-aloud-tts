import { App, Modal } from "obsidian";
import type { ArticleCache, ArticleJob } from "../ArticleCache";
import { PreparedPlaybackPanel } from "./PreparedPlaybackPanel";

/** Isolated cache-manager control experiment. Normal playback uses the dock. */
export class PreparedPlaybackModal extends Modal {
  private panel?: PreparedPlaybackPanel;

  constructor(
    app: App,
    private readonly manager: ArticleCache,
    private readonly job: ArticleJob,
    private readonly released: () => void,
    private readonly startPosition = 0,
    private readonly saveCheckpoint?: (position: number) => Promise<void>,
    private readonly followActivePosition = !!saveCheckpoint,
    private readonly returnedToStable?: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText("Saved Prepared Playback");
    const panel = new PreparedPlaybackPanel(
      this.manager,
      this.job,
      () => {
        const wasOpen = this.panel === panel;
        this.panel = undefined;
        this.released();
        if (wasOpen) this.close();
      },
      this.startPosition,
      this.saveCheckpoint,
      this.followActivePosition,
      this.returnedToStable,
    );
    this.panel = panel;
    this.contentEl.appendChild(panel.element);
    panel.open();
  }

  onClose(): void {
    const panel = this.panel;
    this.panel = undefined;
    panel?.close();
    this.contentEl.empty();
  }
}
