# ios.61 candidate — historical recordings and playback evidence

This candidate is based on the published ios.60 commit 5d86a47. It is not
a new playback engine, storage migration, or audio regeneration release.
PR #65 incorporates #64; do not merge both independently. Main still
contains the older ios.57 manifest.

## Changes

- When exact elapsed time is unavailable, show read-only chunk progress
  rather than a blank or misleading time rail. Normal time seeking returns
  when both elapsed time and duration are known.
- Historical Listening View can follow speech when the note path, saved
  range fingerprint, chunk count, and saved source spans match. Rendering
  settings are independent of this read-only mapping. Edited or insufficiently
  documented recordings remain unaligned.
- Audio Library > Verify Recorded Version reads original ordered audio keys
  without synthesis. During that existing scan, it can fill missing durations
  for supported untagged CBR MP3 files and recover missing source spans when
  the original source range and every ordered audio key can be reproduced.
  Existing valid timing and conflicting stored offsets are not overwritten.
  Cancellation before the metadata commit leaves staged repairs unapplied.
  Unsupported duration formats remain untimed until verified native timing
  is available. New jobs save their source spans at preparation.
- Verification reports the number of indexed durations. Reopen a historical
  recording after verification to use newly recovered source offsets.
- Native diagnostics include bounded Media Session play/pause/next/previous
  requests, programmatic native seek targets, buffer resets, and the last
  reported interruption snapshot. The snapshot survives rolling history
  eviction and native buffer resets within the same sink. It does not
  survive a plugin reload, WebView replacement, or process termination.
  There is no persistent diagnostic log or background logging timer.

## Verification and acceptance

Prior checkpoint 5734563 passed all CI checks, including 746 tests in
87 files and model installer fixtures (run 49015004611). Subsequent changes
require independent exact-head CI. No physical device acceptance is claimed.

Use a separate test vault before a general release. For Cabinet beta testing
use an existing recording, without approving new synthesis. Check:

1. Read an old recording with missing timing, confirm sensible chunk progress.
2. Verify Recorded Version, check indexed duration count, reopen the recording.
3. Confirm historical text tracking only for a matching source with valid spans.
4. Check ordinary playback and repeated locked skips at the usual rate.
5. If playback stops, copy diagnostics before restarting Obsidian. The latest
   interruption snapshot should remain after a buffer reset or closing the
   reading, but not after the plugin or WebView is destroyed.

## Compatibility and publication

Preserve settings, audio and both manifest snapshots before upgrading.
Do not replace data.json or delete original audio. No automatic regeneration,
local inference provider, or bulk cache rebuild is introduced. Restore the
frozen ios.60 build for rollback, preserving newer metadata and usage ledgers.
Only explicit workflow dispatch with the matching candidate branch and
version is authorized to publish a new beta; a successful PR run does not
publish anything.
