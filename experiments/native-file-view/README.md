# Aloud native workspace experiment
Base: published 0.15.1-ios.68. Separate plugin ID; no production code, audio, credentials or cache changes.

## Hypothesis
Obsidian can own the native mobile drawer, file selection, tabs and navigation while Aloud owns the note's presentation. Test a public-API FileView first. Mindmap Mode (https://github.com/phantom-nw/obsidian-mindmap-mode) uses registerView and same-leaf setViewState with the file path; its editable view extends TextFileView. This read-only experiment uses FileView. No copied third-party code, global Markdown registry changes, monkey patching, body overlays or custom edge gesture handlers.

## Install
In a dedicated test vault accessible from the iPhone, with regular Aloud disabled, place main.js, manifest.json and styles.css in .obsidian/plugins/aloud-native-file-probe. Create two disposable Markdown notes under "Aloud Native Probe/" and a control note elsewhere. Enable the experiment in Community plugins. Run node test.cjs alongside main.js on Mango to exercise the mocked host contract.

## Acceptance (physical phone; not established by mocks)
1. Open note A from the native file picker: native probe content appears in the existing tab.
2. Swipe from the left edge: native vault drawer appears. Select B: correct content, no modal or extra tab.
3. Use native back/forward, switch tabs and reopen a note: check file identity and navigation history.
4. Edit note: native Markdown editor, no automatic routing loop. Add text, run "Return to listening probe" in command palette, verify text.
5. Select outside control note: ordinary Markdown, no probe UI. Test rapid A/B/control selection.
6. Restart app: verify workspace restoration and native navigation; no note changes from probe itself.
7. Run "End probe and restore Markdown tabs", then disable plugin. Direct disable may close probe tabs, not alter files.
8. Report any drawer, toolbar, safe area or focus problem. Test Mango separately.
The prototype only shows plain Markdown text, not the approved transcript or playback controls. It intentionally does not implement rendering, synthesis, cache migration, automatic routing outside the test folder, or history deduplication. Mock tests do not prove Obsidian event order, sidebar behavior, or save timing.

## Performance audit (before production changes)
Reference ios.67 device trace 2026-12-13: foreground paused preparation showed synthesis roughly 1.2–2.5 s, vault-write roughly 4.2–4.8 s, about 10 starts/minute. ios.68 batches quota stats but no comparable after-measurement yet. Do not compare these samples as a controlled benchmark.
- Run direct Speechify benchmark on Mango separately, with other devices not synthesizing. Observe provider allowance and stop on 429.
- Compare same-size synthetic article, small vs large cache, local vs synced vault; log first audible time, wall-clock rendering duration, starts/minute, stat/read/write counts and time per stage. Do not spend credits on repeated identical paid runs when a stub can isolate local work.
- Cached replay with airplane mode, foreground vs screen locked, reader open vs closed: time to audio, provider requests (zero), CPU/time, memory and battery/heat observation.
- Test pause/resume, rapid skip, app suspend, interrupted writes, edits and dictionary changes. Record retained audio and duplicate requests.
- Audit incremental quota accounting, note rereads, per-chunk metadata and checksums; retain durable paid audio and charge guards, move rare integrity checks off hot path where evidence warrants. No new features until native view and baseline are established.

## Device checkpoint — 2026-12-13, Aloud V3 Test vault
User supplied physical iPhone screenshots showing Article A and B in the native FileView, native vault drawer open over Article B, native Markdown editor, and Article B after return with newly added "Hello there". Native header and bottom navigation remained visible; screenshots show one tab. User reports "Seems all good". Native gesture/navigation and edit-return concept accepted. Exact back/forward history semantics, restart restoration, exclusion control and disable cleanup are not independently shown; retain them as regression tests rather than assume.

## Migration checkpoint
The production transcript in ListeningView.tsx now has a host-independent ListeningViewContent component; the existing ListeningView wrapper retains modal behavior. Added two component tests, pending real repository test run. No production release or audio changes. Next: wire native FileView to the existing bridge through an explicit active-note context (file/path, read source, optional editor); preserve exclusions as Markdown semantics; keep one AudioStore and render scheduler. Do not fake a MarkdownView or keep a hidden editor. Port playback entry, render status and actions incrementally; ensure switching file or editor cannot dispatch playback against stale context. Reuse the approved transport and toolbar after this seam works. Preserve native Obsidian navigation and leave desktop behavior alone initially. Measure actual performance before changing cache policy.
