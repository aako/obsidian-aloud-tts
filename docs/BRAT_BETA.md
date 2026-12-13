# BRAT cloud beta 0.15.1-ios.58

The user requested a versioned BRAT beta for Cabinet, not manual replacement
of plugin files. The cloud candidate is kept on refactor/single-playback-engine
and may be published as this exact numbered prerelease only by explicit
workflow_dispatch of Aloud - Verify and publish with version 0.15.1-ios.58.
The workflow runs all checks before publishing. No PR or push publishes.
Main need not be merged; ios.57 remains the previous published rollback.
Do not move an existing release tag.

## Compatibility audit against published ios.57

Published ios.57 target: 3b074d017d72bf268753c2b3bb193a2c3aea4ff4.
Verified unversioned cloud candidate: 9f48515fd35de42a715d7f0d60fcf6035cc08848
(run 49000334740: 730 tests in 87 files).

- Settings: schema version 2, same plugin ID, additive fields. Background
  full-article rendering defaults off. Context exclusions must be configured
  privately before using excluded views; no Innermaze-specific defaults.
- Vault cache: same original MP3s and digest-addressed references, same
  alternating generation snapshots. Cloud cache identity is preserved;
  bounded polynomial hash is covered by exact legacy hash tests. No
  mandatory bulk conversion or audio re-render.
- Article jobs: same article-ID filenames and base fields; timing, pin and
  queue fields optional. Old jobs can be read without these fields. A fixture
  explicitly tests old-shaped manifest loading and ordered cache-key reads
  without writes or synthesis. Old prepared derivative files are retained;
  the new player does not use those derivative copies.
- Reading progress: same version 1 and alternating files. Optional separate
  historical-recording positions are new; live note bookmarks unchanged.
- Device cache: same IndexedDB database and version 2. Device-local cache is
  not a vault backup.
- Old clients do not understand new pin/queue/exclusion policies. A downgrade
  is not a promise that new feature metadata survives old-client writes or
  that old clients honor those safeguards. Avoid deletion and automatic
  background work after downgrade until settings are checked. Do not run
  mixed versions against the same vault concurrently.
- No actual Cabinet files inspected in this audit. Existing missing iCloud
  bytes, damaged metadata, previously changed voice/dictionary or old
  incompatible rendering identities can still cause cache misses.

## User-managed upgrade and rollback

Stop playback/rendering on all devices and close other vault instances.
Preserve a copy of the existing plugin folder (contains credentials, keep
private) and the configured persistent audio cache including both metadata
slots, manifests, original MP3s and usage/recovery metadata. Confirm iCloud
files are locally available or rely on independently verified backup coverage.
BRAT installs a specific frozen version; select 0.15.1-ios.58 after it is
published. Do not uninstall the plugin in Obsidian. Verify existing recordings
in Audio Library before requesting new audio. Keep the existing cache folder.
Configure private exclusions and opt into background rendering only if desired.

To revert select 0.15.1-ios.57 in BRAT's version editor and reload all devices.
Preserve any newer settings/metadata before recovery; do not blindly restore
old usage/recovery ledgers, which could permit duplicate paid requests.
Never delete new audio merely to downgrade. If rollback needs metadata
repair, compare saved snapshots with current ones first.

This is an early human beta, not general release approval. No local inference
runtime is shipped. Test daily listening; destructive storage tests stay in
a disposable vault. Actual Cabinet migration and physical iOS remain unverified.
