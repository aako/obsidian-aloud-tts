// Node-only mock host tests; no Obsidian, filesystem writes or provider calls.
const assert = require("node:assert/strict");
async function verify(load) {
  let count = 0;
  const check = (value, message) => { assert.ok(value, message); count++; };
  class Element {
    constructor() { this.children = []; this.text = ""; }
    empty() { this.children = []; }
    addClass() {}
    createEl(tag, opts) {
      const child = new Element();
      child.text = opts?.text ?? "";
      this.children.push(child);
      return child;
    }
    createDiv(opts) { return this.createEl("div", opts); }
    setText(text) { this.text = text; }
  }
  class FileView {
    constructor(leaf) { this.leaf = leaf; this.app = leaf.app; this.contentEl = new Element(); }
    async onClose() {}
  }
  class MarkdownView extends FileView {}
  class Plugin {
    constructor(app) { this.app = app; }
    registerView(type, factory) { this.app.factory = factory; this.app.type = type; }
    registerEvent() {}
    addCommand(command) { this.app.commands.set(command.id, command); }
  }
  const NativeProbe = load({ Plugin, FileView, MarkdownView, Notice: class {} });
  const file = path => ({ path, extension: "md", basename: path.split("/").pop().slice(0, -3) });
  const a = file("Aloud Native Probe/A.md"), b = file("Aloud Native Probe/B.md"), outside = file("Control.md");
  const app = { commands: new Map(), vault: { cachedRead: async f => f.path, on() {} } };
  let active;
  const leaves = [];
  app.workspace = {
    on() {}, onLayoutReady() {},
    getActiveViewOfType(Type) { return active?.view instanceof Type ? active.view : null; },
    getLeavesOfType(type) { return leaves.filter(l => l.state.type === type); },
    detachLeavesOfType(type) { for (const l of this.getLeavesOfType(type)) l.detach(); }
  };
  function leafFor(f) {
    const leaf = {
      app, state: { type: "markdown", state: { file: f.path, mode: "preview" }, pinned: true },
      getViewState() { return this.state; },
      async setViewState(state) {
        if (this.view.onUnloadFile) await this.view.onUnloadFile(this.view.file);
        this.state = state;
        this.view = state.type === app.type ? app.factory(this) : new MarkdownView(this);
        this.view.file = [a,b,outside].find(f => f.path === state.state.file);
        if (this.view.onLoadFile) await this.view.onLoadFile(this.view.file);
      },
      detach() { this.detached = true; }
    };
    leaf.view = new MarkdownView(leaf); leaf.view.file = f;
    leaves.push(leaf); return leaf;
  }
  const plugin = new NativeProbe(app);
  plugin.onload();
  plugin.schedule = () => {};
  active = leafFor(outside);
  await plugin.route();
  check(active.state.type === "markdown", "outside note untouched");
  active = leafFor(a);
  const original = active;
  await plugin.route();
  check(active === original && active.state.type === app.type, "same leaf");
  check(active.state.pinned && active.view.file === a, "pin and file retained");
  check(active.view.contentEl.children[2].text === a.path, "vault content");
  await plugin.route();
  check(active.view.file === a && active.state.type === app.type, "idempotent routing");
  await plugin.edit(active, a);
  check(active.state.type === "markdown" && active.state.state.mode === "source", "native edit");
  await plugin.route();
  check(active.state.type === "markdown", "edit exemption");
  app.commands.get("return-to-native-listening-probe").checkCallback(false);
  await plugin.route();
  check(active.state.type === app.type, "explicit return");
  await active.setViewState({ type: app.type, state: { file: outside.path } });
  await plugin.route();
  check(active.state.type === "markdown" && active.view.file === outside, "out-of-scope fallback");
  await active.setViewState({ type: "markdown", state: { file: b.path } });
  await plugin.route();
  check(active.state.type === app.type && active.view.file === b, "another note");
  const view = active.view;
  let release;
  app.vault.cachedRead = () => new Promise(resolve => { release = resolve; });
  const reading = view.onLoadFile(b), oldBody = view.contentEl.children[2];
  await view.onUnloadFile(b); release("stale text"); await reading;
  check(oldBody.text === "Loading…", "late read discarded");
  app.vault.cachedRead = async f => f.path;
  active = leafFor(a); await plugin.route(); await plugin.end();
  check(leaves.every(l => l.state.type === "markdown"), "restore all tabs");
  check(!plugin.running && !leaves.some(l => l.detached), "preserve tabs");
  await plugin.route();
  check(active.state.type === "markdown", "end stops routing");
  return count;
}
module.exports = verify;
if (require.main === module) {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname,"main.js"),"utf8");
  verify(stub => {
    const target = { exports: {} };
    new Function("require","module",source)(() => stub,target);
    return target.exports;
  }).then(count => console.log("Native FileView host-contract checks: " + count + " passed"))
    .catch(error => { console.error(error); process.exitCode = 1; });
}
