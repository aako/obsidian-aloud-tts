# Beta acceptance and rollback

This is a test plan for the unreleased single-engine candidate. Passing CI
is necessary, not sufficient. Do not publish or upgrade an everyday vault
until acceptance is explicitly approved.

## Install an isolated candidate

1. Open the exact successful PR CI run. Record the source commit, run ID,
   manifest version and artifact checksum from its staging log.
2. Download the PR-only ZIP from the run summary. It is retained for 14
   days and is not a published release.
3. Use a separate Obsidian test vault. With the test plugin disabled, keep
   a backup of its existing plugin files and settings. Extract main.js,
   manifest.json, styles.css and LICENSE.txt into
   .obsidian/plugins/aloud-ios-fork/ within that test vault. Do not replace
   data.json, progress snapshots, usage ledgers or cached audio.
4. Before enabling the candidate, preserve any private exclusion policy in
   the existing settings file or configure it in the test vault before
   opening excluded notes. The distributed defaults have no exclusions.
   Back up the original settings and do not overwrite credentials.
5. Disable other active Aloud copies in the test vault. Enable the
   candidate, restart Obsidian, and verify its settings and source identity.

## Test without buying new audio

Use an already downloaded and verified recording for these checks, and
leave provider budgets at zero where supported. A missing cached recording
must fail without generating replacement audio when using recorded playback.

| Test | Expected outcome |
| --- | --- |
| First play and warm replay | Correct distinct cues, no duplicate or missing sentence |
| Pause, resume and seek | Correct chunk, no position jumps after settling |
| End of article | Stops cleanly; no terminal waiting loop |
| Speaker and Bluetooth | Playback and media controls remain coherent |
| Lock, unlock and background | No repeat, lost position or unsolicited restart |
| Sleep timer, unlocked and locked | Pauses current session; document any iOS suspension delay |
| Top and bottom dock | Controls reachable; no notch or navigation overlap |
| Reading View and Live Preview | Correct note highlighting and control placement |
| Dictionary keyboard | Save and Cancel reachable without losing input |
| Excluded view, property and folder | Player hides, stops and checkpoints; returning stays idle |
| Historical recording | Reads saved chunk keys; current voice/text changes do not synthesize |
| Pin and retention preview | Protected/shared references retained; preview deletes nothing |
| Restart plugin | Bookmarks, pins and queue survive; queue stays idle |
| Background rendering disabled | Ordinary playback works; no automatic full-article render job |

## Explicitly approved generation only

With a disposable note and a separately agreed provider allowance, enable
Advanced > Prepare entire articles while listening only for the opt-in test.
Verify turning it off stops further automatic work while preserving already
completed audio. Ordinary foreground playback still requires provider access
for missing chunks. Then verify
that a changed pronunciation estimates only necessary new chunks, that
Continue with Existing Recording requests no synthesis, and that Render and
Listen activates only a complete verified revision. Test queue order, stop,
stale-job refusal and budget limits. Do not copy an API key or publish
diagnostics containing private text. Never use an everyday vault for a
destructive storage test.

## Rollback

Disable the candidate, restore the exact previous test plugin files and
restart. Preserve the candidate's settings and metadata before replacing
anything. Newer optional manifest fields are additive, but rollback across
all historical builds is not guaranteed to preserve every new feature.
Do not delete cache files or overwrite settings to troubleshoot playback.
If a problem occurs, record the exact commit/run, device, OS, route, source
mode, action and result; sanitize diagnostics before sharing.
