// Aloud native FileView experiment. Intentionally independent of Aloud playback.
const { Plugin, FileView, MarkdownView, Notice } = require("obsidian");

const TYPE = "aloud-native-file-probe";
const PREFIX = "Aloud Native Probe/";

function eligible(file) {
  return !!file && file.extension === "md" && file.path.startsWith(PREFIX);
}

class ProbeView extends FileView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.epoch = 0;
  }
  getViewType() { return TYPE; }
  getIcon() { return "headphones"; }
  canAcceptExtension(extension) { return extension === "md"; }

  async onLoadFile(file) {
    const epoch = ++this.epoch;
    const root = this.contentEl;
    root.empty();
    root.addClass("aloud-native-probe");
    if (!eligible(file)) {
      root.createEl("p", { text: "Returning to native Markdown…" });
      this.plugin.schedule();
      return;
    }
    const toolbar = root.createDiv({ cls: "aloud-native-probe-toolbar" });
    toolbar.createEl("button", { text: "Edit note" }).onclick = () =>
      this.plugin.run(() => this.plugin.edit(this.leaf, file));
    toolbar.createEl("span", { text: "Native view · no audio" });
    root.createEl("h2", { text: file.basename });
    const body = root.createDiv({ cls: "aloud-native-probe-body", text: "Loading…" });
    try {
      const raw = await this.app.vault.cachedRead(file);
      if (epoch !== this.epoch) return;
      body.setText(raw);
    } catch (error) {
      if (epoch === this.epoch) body.setText("Unable to read note: " + String(error));
    }
  }
  async onUnloadFile() {
    ++this.epoch;
    this.contentEl.empty();
  }
  async onClose() {
    ++this.epoch;
    await super.onClose();
  }
}

class NativeProbe extends Plugin {
  onload() {
    this.running = true;
    this.busy = false;
    this.pending = false;
    this.editing = new WeakMap();
    this.previous = new WeakMap();
    this.registerView(TYPE, leaf => new ProbeView(leaf, this));
    const workspace = this.app.workspace;
    this.registerEvent(workspace.on("file-open", () => this.schedule()));
    this.registerEvent(workspace.on("active-leaf-change", () => this.schedule()));
    this.registerEvent(this.app.vault.on("modify", file => {
      const view = workspace.getActiveViewOfType(ProbeView);
      if (view && view.file === file && eligible(file))
        this.run(() => view.onLoadFile(file));
    }));
    this.addCommand({
      id: "return-to-native-listening-probe",
      name: "Return to listening probe",
      checkCallback: checking => {
        const view = workspace.getActiveViewOfType(MarkdownView);
        if (!this.running || !view || !eligible(view.file)) return false;
        if (!checking) {
          this.editing.delete(view.leaf);
          this.schedule();
        }
        return true;
      }
    });
    this.addCommand({
      id: "end-probe",
      name: "End probe and restore Markdown tabs",
      callback: () => this.run(() => this.end())
    });
    workspace.onLayoutReady(() => this.schedule());
  }
  run(task) {
    Promise.resolve().then(task).catch(error => new Notice("Native probe: " + String(error)));
  }
  schedule() {
    if (!this.running) return;
    if (this.busy) { this.pending = true; return; }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.run(() => this.route());
    }, 0);
  }
  async route() {
    if (!this.running || this.busy) return;
    const workspace = this.app.workspace;
    const probe = workspace.getActiveViewOfType(ProbeView);
    if (probe && probe.file && !eligible(probe.file)) {
      await this.switchView(probe.leaf, probe.file, false);
      return;
    }
    const view = workspace.getActiveViewOfType(MarkdownView);
    if (!view || !eligible(view.file)) return;
    const { leaf, file } = view;
    if (this.editing.get(leaf) === file.path) return;
    this.editing.delete(leaf);
    this.previous.set(leaf, leaf.getViewState());
    await this.switchView(leaf, file, true);
  }
  async switchView(leaf, file, toProbe, edit = false) {
    if (this.busy || !this.running || leaf.view.file !== file) return;
    this.busy = true;
    try {
      const state = leaf.getViewState();
      const previous = this.previous.get(leaf);
      const native = previous && previous.state && previous.state.file === file.path
        ? previous.state : { file: file.path, mode: "preview" };
      await leaf.setViewState({
        ...state,
        type: toProbe ? TYPE : "markdown",
        state: toProbe ? { file: file.path } :
          edit ? { ...native, file: file.path, mode: "source", source: true } :
          { ...native, file: file.path },
        active: true
      });
    } finally {
      this.busy = false;
      if (this.pending) {
        this.pending = false;
        this.schedule();
      }
    }
  }
  async edit(leaf, file) {
    if (!eligible(file) || leaf.view.file !== file || this.busy) return;
    this.editing.set(leaf, file.path);
    try {
      await this.switchView(leaf, file, false, true);
    } catch (error) {
      this.editing.delete(leaf);
      throw error;
    }
  }
  async end() {
    if (this.busy) throw new Error("View transition in progress; try again.");
    this.running = false;
    clearTimeout(this.timer);
    const leaves = this.app.workspace.getLeavesOfType(TYPE);
    for (const leaf of leaves) {
      const file = leaf.getViewState().state?.file;
      if (typeof file === "string") {
        const previous = this.previous.get(leaf);
        const state = leaf.getViewState();
        const native = previous?.state?.file === file
          ? previous.state : { file, mode: "preview" };
        await leaf.setViewState({ ...state, type: "markdown", state: native });
      } else {
        leaf.detach();
      }
    }
    new Notice("Probe ended. You can now disable it.");
  }
  onunload() {
    this.running = false;
    clearTimeout(this.timer);
    // The End command restores tabs first. Direct disable uses host cleanup.
    this.app.workspace.detachLeavesOfType(TYPE);
  }
}

module.exports = NativeProbe;
