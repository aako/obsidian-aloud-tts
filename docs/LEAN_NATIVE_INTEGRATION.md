# Lean native Aloud integration — 2026-12-14

## Objective
Bring the separately verified native FileView and performance changes together without rewriting the proven playback engine. This is an isolated test candidate, not a release.

## Inputs
- Common base: `0.15.1-ios.68`.
- Native UI: `72fe05f9ef119952f33c3c86efe78caa928a461a`, CI 49335068481.
- Performance: `fa0d4e34cb630cee9b37360aae215c532dad71c9`, CI 49336282959.
- Only overlapping production file: `packages/obsidian/src/TTSPlugin.ts`. Combine native registration/cleanup with revision-token initialization and constructor argument; preserve the rest of both inputs. The standalone native probe is intentionally not carried into production.
- Both input branches are preserved. Never merge their stacked PRs independently.

## Development contract
- Markdown is the source, article index is the timeline, compressed MP3 chunks are the audio. Prefer one persistent store and a small playback buffer.
- New Speechify output: 24 kHz, 64 kbps MP3; no legacy transcoding, migration, or mixed-bitrate export project.
- Preserve the established playback and locked-screen controls. Do not add another playback engine.
- Read audio directly on the recorded-playback path; explicit integrity verification is separate.
- Preserve the paid-request reservation, in-flight deduplication and recovery boundary; no automatic paid retry after an ambiguous outcome.
- Existing local disk cache still protects generated audio if the vault write fails. Do not remove it until the replacement durable-save path and failure behavior are proven.
- Simplify by removing responsibilities first; use measurements before adding mechanisms. No new UI or cache-format changes in this integration.

## Acceptance: exact commit, then physical devices
Use CI's PR-only test plugin artifact in the isolated Aloud V3 Test vault, not a production release. Disable the standalone FileView probe in that vault first. Open a disposable note and invoke "Open native Listening View (test)" in the command palette; automatic routing is intentionally not implemented yet.

### Required
1. Cached article, airplane mode: Play, pause, seek, rapid skips, AirPods play/pause and locked-screen skips. No provider requests. Check timing and highlight on unlock.
2. Native view: left-edge swipe opens the actual vault drawer. Select a second note, return to Markdown editing, save, and reopen native view. Verify correct text and article identity; no extra player or accidental playback.
3. Fresh short article: request generation once, confirm 64 kbps output, observe first-audible latency, pause/resume and persisted chunk count. Explicit Render All may use up to three requests. Keep within agreed character allowance; stop on unexpected repeated generation or rate limit.
4. Render on Mango and play the same note on iPhone after audio arrives: check available chunks, no duplicate paid requests, no false offline-ready label.
5. Change one sentence or pronunciation in a test note: check unaffected cached audio is retained. Do not regenerate existing large recordings for testing.
6. Compare ios.68 and integration candidate on the same device and same cached article, with matching playback speed, screen/lock state and duration. Record CPU/memory where available and subjective thermal behavior; do not claim energy savings from CI alone.
7. Simulate a persistent save failure using test fixtures, not by damaging real audio. Verify provider request count does not increase for the already-generated chunk.

## Decision gate
If basic playback or native navigation regresses, fix that narrow regression before expanding the candidate. If stable, next replace the cache/rendering path behind explicit contracts and remove redundant disk copies only after failure tests. Keep existing recordings and installed release untouched. No merge, tag or publication until physical acceptance and explicit release approval.

## Postmortem checkpoint
The parallel retrospective identified incremental symptom fixes, growth in storage/bridge/sink code, dual-engine prepared-audio complexity, and treating CI as device evidence. Use that lesson to constrain scope. This branch is a convergence point, not permission to introduce another subsystem.

## ios.71 navigation acceptance (2026-12-15)

The intended mobile experience is the native Listening View by default on note
navigation, independent of playback. Keep the existing auto-open preference and
context exclusions. An explicit Edit note action keeps that note in Markdown
until another note is selected or Listening View is opened manually.

- After updating or restarting, select a note without pressing Play. The reader
  should open with no new synthesis, including for a previously unheard note.
- Select another note while the current note has unsaved edits. Verify that the
  latest selection wins and edits survive the transition.
- Return to editing, interact with the keyboard and drawer, and verify that
  ordinary layout events do not reopen the reader.
- Verify the disabled preference, excluded notes, and desktop behavior.
- With multiple reader tabs open, update or disable/re-enable the plugin. Verify
  Obsidian preserves their positions and files. Follow the official plugin
  guidelines: never detach leaves on unload; each view owns its own cleanup.
- Repeat the ios.70 lock-screen directional and absolute-scrubbing checks.
- Verify desktop-rendered audio discovered on iPhone without paid synthesis.

Automated tests are necessary but not physical-device acceptance. No new storage
format, playback engine, timer, or provider behavior is introduced here.

## Physical ios.71 feedback: resume regression (2026-12-15)

Confirmed on iPhone: published ios.71, commit `e7a815c49624a1428cf8ad5dc5c6a0428843efbb`,
release run 49635564922. The reader opened automatically (request to open:
26 ms). The saved bookmark remains at sentence group 48, but the diagnostic
shows no active reading, media at time zero, and no playback or pipeline events.
The user reports resume failed. This snapshot does not identify whether a
resume command was attempted, whether the intended behavior was automatic
session restoration, or why no session was initialized.

### Priority: restore resume before further architectural cleanup

- Reproduce with a previously played note, including plugin update/relaunch.
- Restore the correct saved position and paused/resumable session; verify the
  explicit resume/Play path starts at the bookmark rather than at zero.
- Confirm intended automatic resume semantics separately from reader opening;
  do not introduce unsolicited playback merely on navigation.
- Diagnose bookmark identity, session initialization, and cached-playback
  entry points before changing the playback engine.
- Test with existing cached audio, no new paid synthesis; preserve note
  navigation, exclusions, explicit editing, and locked-screen controls.
- Keep this regression open until verified on the physical iPhone.

Remaining roadmap: tab preservation across updates (device verification),
remove redundant reader-opening triggers, event-driven cross-device recording
discovery, and cross-device billing-safety verification. Keep the released
ios.71 build unchanged.

## Follow-on features: favorites and actual provider usage (2026-12-15)

After the current stabilization roadmap, add user-managed Favorites for quick switching between provider/voice pairs. Switching preferences must not invalidate existing recordings or silently trigger synthesis. Preserve settings and existing audio.

Add a compact provider usage dashboard, following the parallel chat proposal: retrieve authoritative Speechify account balance/usage where a supported API exists; verify endpoint and units before implementation. Refresh on settings/dashboard open and after rendering where appropriate. Distinguish provider-reported usage, local request ledger, and pre-render estimates; never present local estimates as account balance. Cached playback consumes no new synthesis credits. Show unavailable/stale data explicitly. User reports Speechify credits exhausted for this month; avoid paid Speechify synthesis during development and testing. Do not automatically switch providers or spend credits.
