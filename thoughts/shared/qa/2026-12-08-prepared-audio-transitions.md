# Prepared Audio Transitions on Mango

## Test Builds and Environment

- Draft [PR #50](https://github.com/aako/obsidian-aloud-tts/pull/50) targets `experiment/prepared-wav-proof`. Transition and controls commit `a50c84428c4d5fc25c87adc05ea434b05f218715`. Cancellation follow-up `571ed46aa5a83dbd6f9e0113e15f0e231ca3603d`.
- Obsidian 1.15.1 on Apple Silicon macOS 26.4, using the isolated `~/Documents/test-plugin` vault and an isolated Electron profile. The final locally installed `main.js` SHA-256 is `a176488494f7308e97861d65acba3ea87984a0a40dbed2c8c62033736873df84`. The manifest remains `0.15.1-ios.51`.
- The QA evidence directory on Mango is `~/Documents/aloud-transitions-7_rscgu8`. It contains the raw system-audio captures, screenshots, matrix scripts, results, fixture traffic log and the test plugin ZIP. The recorder on this host has no `protect` subcommand. Each install used exclusive writes and verified backups of the preceding build.
- The offline playback matrix used the existing 12-chunk and 192-chunk synthetic fixtures, their verified vault cache, an offline renderer and a stopped fixture endpoint. The progressive test enabled only the loopback speech fixture. There were no paid TTS requests.

## Actual Obsidian Results

| Flow | Observed Outcome | Mango Evidence |
| --- | --- | --- |
| Playing and paused engine changes | Playing Stable → Experimental → Stable held the same sentence and 1.5×. The paused round trip restored sentence index 1 and stayed paused. The playing round trip retired the prepared element on commit. No overlap was observed in the approximately 8 ms media samples. | `final-matrix.json`, `engine-switch-and-note-browsing.mp3` |
| Failed startup, late events and cancellation | Experimental gesture rejection returned to the same playing Stable track and explained the new gesture requirement. A distinct Stable startup failure left the same Experimental element playing. Revoking the finite URL reproduced native failure and preserved Stable. Cancelling a reverse handoff whose native Play promise never settled restored the source in about 27 ms. | `final-matrix.json`, `cancellation-and-bookmark.json` |
| Ordinary notes and file picker | Visiting another Markdown note and returning kept the prepared element attached outside the dock. All 11 capture windows in the 2.54 s navigation interval contained audio. The long article continued while Obsidian's real quick switcher was open. | `output-summary.json`, `final-output.caf`, `file-picker-playback.mp3` |
| Innermaze entry and return | Entry stopped both routes, detached the prepared element, cleared its source, and hid the controls. Rapid selection during long preparation did not resurrect playback in Innermaze. Returning stayed idle. One explicit Play restored the saved index after return and again after restarting Obsidian. The final restart resumed at displayed sentence 7 of 12. | `final-matrix.json`, `cancellation-and-bookmark.json`, `restart-resumed.png` |
| Navigation and speed | Reading View Play From Here started at the selected sentence, highlighted it, and left the note bytes intact. Previous at the first sentence wrapped to the last. Direct jump selected sentence 5. The same verified range highlighted in Edit View. The long finite file reported 1,013.736 s and settled at sentence 117 after seeking to 615 s. | `controls.json`, `prepared-controls.png`, `final-matrix.json` |
| Incomplete and offline replay | Incomplete Experimental preference fell through to Stable, which played before the next chunk was written. The cache grew from 105 to 107 MP3s through two loopback fixture POSTs, including an in-flight chunk retained after entering Innermaze. The fully cached offline matrix made zero fixture requests and kept the same 105 files during replay. | `progressive.json`, `progressive-provider.log`, `final-matrix.json` |

Typecheck, lint, formatting, all 651 tests and the full build passed locally. The first runtime pass exposed Chromium settling a paused MP3 seek just before a sentence boundary. The fix keeps the intended sentence within a 25 ms tolerance near an explicit anchor. A dedicated regression covers the undershoot. The full matrix passed after initializing the new observable playback fields. The final follow-up added immediate cancellation of a pending reverse startup and rechecked cancellation, revoked-URL recovery and restart.

## Reproduce on Mango

1. Reuse the isolated test vault and the synthetic cache described in the [first Mango report](2026-12-08-prepared-audio-mango.md). Build with `pnpm install --frozen-lockfile` and `pnpm obsidian:build`. Install the three plugin artifacts into the test vault using fresh test output paths and checksummed backups. Launch Obsidian with its isolated profile.
2. Replay the short and long notes with the loopback fixture stopped. Use the dock for Play, the engine selector for Stable → Experimental and Switch to Stable for the reverse. Repeat while paused. Open the quick switcher while audible and visit another ordinary note. Enter the note marked `voice_archive: true`; watch the dock disappear and return to the original note before explicitly pressing Play.
3. For fault checks, use the isolated renderer and the evidence-directory scripts. Reject native Play for only the destination element, revoke one prepared MP3 URL, or hold Stable startup pending and cancel it. Capture actual app output with the existing ScreenCaptureKit harness. Verify that the cache file count is stable during offline replay and that the player remains idle across repeated note navigation through Innermaze.
4. For progressive preparation, use the existing orchard fixture over loopback, start an incomplete reading, and watch the verified audio files appear while it plays. Enter Innermaze while a chunk is in flight. Compare the loopback log and vault file count after cancellation.

Moving the same audio element with the dock had already caused it to pause on Mango. The current dock controls a media element that stays connected for the prepared session, and both the visible transport and the source are released on Innermaze entry. Stable retains its plugin-owned sink and clears the closed track's buffer. Engine transitions pause the source for the native trial and use a cache-only Stable route on return. No automatic physical-source promotion is used.

## Install ios.51 Through BRAT

Use a separately synced iPhone test vault with BRAT enabled. Keep a backup of the installed test plugin files and use fully downloaded synthetic or non-private cached audio for replay.

1. In Obsidian, open **Settings → BRAT**. If `aako/obsidian-aloud-tts` is in the beta plugin list, tap its edit button, choose `0.15.1-ios.51`, and tap **Change version**. For a fresh install, run **BRAT: Plugins: Add a beta plugin for testing (with or without version)**, enter `aako/obsidian-aloud-tts`, select `0.15.1-ios.51`, and add the plugin. The exact version pins this test vault to the prerelease.
2. In **Settings → Community plugins**, confirm **Aloud (iOS Fork)** reports `0.15.1-ios.51` and is enabled. Reopen Obsidian if the version is installed but the old interface is still loaded.
3. Open a cached reading and establish a Stable baseline. In the Aloud controls, set **Preferred engine** to **Experimental** to test prepared playback. The preference is local to this device and vault. A fresh preference defaults to Stable.
4. To roll back the installed build, use the same BRAT edit control to select the frozen version `0.15.1-ios.50`. Confirm the installed version after the change. Keep the cache and reading progress files in place.

BRAT's **Latest** setting can pick up prereleases. Exact-version selection controls which package the test vault receives. [BRAT version and tracked-plugin documentation](https://github.com/TfTHacker/obsidian42-brat/blob/main/BRAT-DEVELOPER-GUIDE.md#github-releases-and-manifestjson)

## Outstanding Physical iPhone Acceptance

Record the iPhone model, iOS, Obsidian and BRAT versions, installed Aloud version, engine, and whether speech was actually audible. Run the comparison on verified cached audio.

- [ ] Confirm one Play from Edit View and Reading View. Check a short note and a long article. Measure time to audible output and verify seek, 1.5× playback, sentence navigation and bookmark restoration after reopening Obsidian.
- [ ] Switch between Stable and Experimental while playing and while paused. Check the sentence, speed, audibility, and whether recovery is clear if iOS requires a new Play gesture.
- [ ] Keep audio playing while browsing ordinary notes and using the file picker. Enter Innermaze during playback and preparation. Confirm Aloud stops, Innermaze can play independently, and returning stays idle until one explicit Play resumes the saved sentence.
- [ ] With verified audio fully downloaded from iCloud, go offline. Confirm both engines can replay their cached path, then restart and verify the bookmark. Record any downloaded-cache failure separately.
- [ ] Compare actual audible playback during at least ten minutes locked, then test AirPods and Lock Screen play and pause with both short and longer locked pauses. Check foreground recovery. An earlier control reproduced long locked-pause failure with Aloud disabled, so record the observed host behavior independently of the engine.

The December 9 authorization permits this prerelease to enable physical testing. Device acceptance is still pending.
