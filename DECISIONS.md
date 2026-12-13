<!-- AI-maintained, append-only -->

## Q1 — Prepared Audio First — Tradeoff

**Question:** When should the finite player honor an explicit Play or Resume in the ordinary dock?
**Options considered:** Keep the second tap / request playback at native readiness / start before verifying native duration or position.
**Chosen:** Request playback once after native readiness if the initiating note still owns the dock. Keep the native Play control available if the host refuses delayed playback.
**Decided-by:** agent
**Justification:** Mango QA reproduced a second tap for both a 12-chunk and a 192-chunk cached reading. Waiting for metadata preserves the candidate's duration and position checks. Preparation and engine selection cannot authorize new synthesis, and the cache-manager preview stays opt-in.
**Outcome:** applied
**Ref:** PR #49 at `6a33c14`; Mango runtime evidence in `thoughts/shared/qa/2026-12-08-prepared-audio-mango.md`.

## Q2 — Prepared Audio First — Gate Resolution

**Question:** Which routing decision should Edit View use when the requested range has prepared audio?
**Options considered:** Route Edit View directly to Stable / reuse saved-reading routing with the exact existing editor range.
**Chosen:** Use saved-reading routing with the editor's original source range, text and bookmark.
**Decided-by:** agent
**Justification:** On Mango the ordinary Play control entered Stable with an exact complete 12-chunk job and the Experimental preference already loaded. The editor called the Stable store directly. The existing prepared lookup checks source identity and every cache key, so reusing it keeps mismatched or incomplete ranges on streaming without expanding the request.
**Outcome:** applied
**Ref:** `ObsidianBridge.triggerSelection`; Mango runtime evidence in the QA report.

## Q3 — Prepared Audio First — Gate Resolution

**Question:** How should the stacked draft run GitHub validation?
**Options considered:** Depend solely on local checks / manually dispatch the existing workflow on the development branch / change workflow triggers or target the release branch.
**Chosen:** Dispatch the existing workflow only on the isolated development branch with an input that cannot pass release-version validation.
**Decided-by:** agent
**Justification:** The PR trigger is restricted to main and the stacked review targets the experimental branch. The publish job requires a main-branch ref. The branch dispatch exercises the same validation job without changing workflow triggers or release safeguards.
**Outcome:** applied
**Ref:** `.github/workflows/release.yml`; follow-up draft and exact-head validation run recorded in the Flight Recorder checkpoint.

## Q4 — Prepared Audio First — Gate Resolution

**Question:** What owns playback when Obsidian changes views?
**Chosen:** Stop and checkpoint both engines on the existing Innermaze signal. Keep ordinary playback independent of the active editor and keep the prepared audio element connected outside the note dock.
**Decided-by:** human (Innermaze exclusivity), agent (media placement)
**Justification:** The Mango report measured a pause after detaching and reattaching the same native element. A connected, plugin-owned element lets the visible note controls move independently. Innermaze deliberately ends the session according to the follow-up request. An explicit Play restores the bookmark.
**Outcome:** applied
**Ref:** PR #50; Mango QA report.

## Q5 — Prepared Audio First — Tradeoff

**Question:** How should a live engine change contend for audio output?
**Options considered:** Retire the old player at metadata readiness / trial-start the destination with the source paused and recoverable / create a parallel output.
**Chosen:** Validate the destination position before pausing the source, then commit only after native Play resolves for a playing handoff. Use a cache-only streaming session on the reverse handoff.
**Decided-by:** agent
**Justification:** The Mango baseline dropped play intent at metadata readiness. Keeping the old source paused through the trial bounds the handoff to one audible element and allows recovery on denied or failed starts. A cache miss during an engine change must never authorize synthesis.
**Outcome:** applied
**Ref:** PR #50; Prepared Playback Panel and Audio Store.

## Q6 — ios.51 Prerelease — Gate Resolution

**Question:** May ios.51 be published before physical iPhone acceptance?
**Options considered:** Hold publication for phone testing / publish a prerelease for exact-version BRAT testing.
**Chosen:** Publish the verified stacked candidate through the existing manual main workflow. Stable remains the default. Keep ios.50 available as an exact rollback and finish physical acceptance in a separately synced test vault.
**Decided-by:** human
**Justification:** The user explicitly authorized the merges and prerelease on December 9, 2026 to enable physical iPhone acceptance through BRAT. Mango testing and both exact heads passed validation. The integrated PR and main must pass the full suite before dispatch.
**Outcome:** applied
**Ref:** PRs #50 and #49, ios.51 release and iPhone acceptance checklist.

## Q7 — ios.52 Prepared Audio — Tradeoff

**Question:** How should completed prepared audio survive app restarts?
**Options considered:** Reassemble on each open / keep a separate database / store immutable derived files alongside verified vault chunks.
**Chosen:** Write a versioned MP3 and timing index inside the existing quota-controlled vault cache. Reuse the verified Blob playback path and measure Obsidian resource URLs separately before adopting them on mobile.
**Decided-by:** agent
**Justification:** The ios.51 path verifies and decodes every chunk, then encodes a new finite MP3. A single verified derivative removes that repeated work while preserving the native handoff. The existing cache folder and quota make size and explicit cleanup visible. Missing synchronized bytes or a corrupt committed index must never trigger synthesis or an automatic replacement.
**Outcome:** applied
**Ref:** PersistentVaultCache, PreparedAudioCache, ios.52 Mango QA.

## Q8 — Aloud V3 — Gate Resolution

**Question:** Which engineering baseline and cache contract should V3 use?
**Options considered:** Restart from ios.51 / build on the released ios.52 derivative cache.
**Chosen:** Start the design worktree from fork main at ios.52. Keep the published derivative format and use its existing finite native player.
**Decided-by:** agent
**Justification:** GitHub shows PR #51 merged at 8289515 and ios.52 published at that revision. The cache already verifies the source, immutable chunk identities and persisted audio and index. The existing Mango evidence observed zero chunk reads or decodes after relaunch.
**Outcome:** applied
**Ref:** PR #51 and thoughts/shared/qa/2026-12-09-ios52-prepared-audio.md.

## Q9 — Aloud V3 — Tradeoff

**Question:** What timeline can each engine safely display?
**Options considered:** Extrapolate timing from the number of prepared sentences / show an exact seek control only when a complete source-relative map exists.
**Chosen:** Use a verified finite timeline for Experimental and an inactive timeline with sentence navigation for Stable. Show recorded Stable cache progress only in the options panel.
**Decided-by:** agent
**Justification:** Stable maps the currently buffered playback epoch, which can restart on a sentence jump. The recorded job state does not verify that synchronized bytes are readable on the device. V3 §4 requires a trustworthy time axis and verified ranges.
**Outcome:** applied
**Ref:** ChunkPlayer, ArticleCache.activePreparationStatus and PreparedPlaybackSession.

## Q10 — Aloud V3 — Tradeoff

**Question:** Should this candidate include a separate full listening view?
**Options considered:** Add an iPhone-only view with temporary host navigation changes / verify the default transport and leave the listening view for a later change.
**Chosen:** Ship the compact presentation and pane dock first. Keep the complete listening view design in the handoff.
**Decided-by:** agent
**Justification:** Physical Mirroring exposed Obsidian's sidebar gesture handler inside the original scrub region. The compact player needs scoped host fixes and verification before introducing an alternate viewport that also owns navigation and the note's editing and scrolling state. V3 §7 explicitly permits this order.
**Outcome:** applied
**Ref:** docs/design/aloud-v3/ALOUD-DESIGN-v3.md and the V3 QA report.

## Q11 — Aloud Listening View — Tradeoff

**Question:** How should the full-height presentation keep the original note and the playback session intact?
**Options considered:** Replace the active leaf / move the article into a new workspace tab / use an Obsidian modal with a view-scoped reading surface.
**Chosen:** Present Listening View through a full-height Obsidian modal on mobile. Move the same transport presentation into it, suspend background note auto-follow, and leave the active Markdown leaf and host navigation in place.
**Decided-by:** agent
**Justification:** Obsidian's modal provides focus and selection restoration. Keeping the Markdown leaf active preserves the source identity checked by prepared startup and engine handoffs. Making the modal's content independently scrollable avoids global navigation overrides and keeps playback outside the presentation lifecycle.
**Outcome:** applied
**Ref:** V3 §7–8, published ios.53 PR #52.
**Supersedes:** Q10 — the compact player is published and the user authorized the Listening View increment.

## Q12 — Mobile Scrubbing — Tradeoff

**Question:** What should own direct scrubbing on the iPhone?
**Options considered:** Keep pointer input on the native range / claim Obsidian's gestures at document scope / isolate direct touches on the rail.
**Chosen:** Keep the native range available to keyboard and accessibility actions. Handle taps and drags in the rail's inset hit area, preserving native vertical panning until a horizontal drag is established.
**Decided-by:** agent
**Justification:** A mirrored iPhone on the first ios.54 build played and highlighted normally, but the native range did not commit a rail tap or thumb drag. Scope the correction to the shared scrubber so both presentations use one behavior and touches outside remain available to Obsidian.
**Outcome:** applied
**Ref:** PlaybackTimeline and the ios.54 device QA report.

## Q13 — MP3 Frame-Copy Audition — Tradeoff

**Question:** Should the audition support the existing 484-chunk Speechify article when the encoded result exceeds the original byte limit?
**Options considered:** Reject at 48 MiB / allow a one-hour 128 kbps article with a bounded allocation / add disk-backed assembly during the experiment.
**Chosen:** Allow up to 56 MiB for this cache-only audition and keep the one-hour limit. Retain a single byte view per chunk during validation, then copy into one contiguous output.
**Decided-by:** agent
**Justification:** All 484 verified chunks use CBR at 128 kbps and need 56,429,952 bytes (58:46.872). The original 48 MiB limit would prevent testing the representative article. The experiment still retains input and output bytes, so this decision does not establish an iOS memory budget for production.
**Outcome:** applied
**Ref:** PR #54 and docs/MP3_CONCAT_AUDITION.md.

## Q14 — MP3 Frame-Copy Audition — Gate Resolution

**Question:** Does the evidence justify selecting and persisting frame copy during ordinary playback?
**Options considered:** Change the default for structurally compatible MP3 / select it only for Speechify / keep the cache-only audition pending physical acceptance.
**Chosen:** Keep frame copy in the explicit cache-only audition. Preserve the existing prepared-file lookup and single-encoder fallback, and keep progressive playback independent of assembly.
**Decided-by:** agent
**Justification:** The verified Speechify corpus preserves the decoded speech in macOS tests, and both finite sources played and sought on the physical phone with a synthetic long article. Frame copy preserved 22.365 seconds of additional LAME padding across that fixture, and the 128 kbps Speechify output temporarily holds both inputs and output before attaching a Blob. The actual Speechify article has not been exercised on the iPhone, and mirrored playback cannot establish untethered suspension, AirPods or energy behavior. The saved encoder derivative already eliminates preparation on a valid hit.
**Outcome:** applied
**Ref:** PR #54 and thoughts/shared/qa/2026-12-09-mp3-frame-copy.md.

## Q15 — Playlist-First Playback — Deviation

**Question:** When should Aloud assemble a standalone audio file?
**Options considered:** Assemble after article completion / assemble on first Play / assemble on explicit export and use the cached chunk playlist for ordinary playback.
**Chosen:** Keep the original chunks canonical and assemble standalone audio only on explicit export. Ordinary Play uses the chunk playlist regardless of completion. Keep saved finite copies available through an explicit fallback.
**Decided-by:** human
**Justification:** The user clarified that a complete article is a complete playlist. Automatic assembly duplicates audio and can consume time, CPU and memory before listening.
**Outcome:** applied
**Ref:** PR #54 and the playlist-first requirements.
**Supersedes:** Q14 — production eligibility applies to standalone export. Ordinary playback stays playlist-first even after device acceptance.

## Q16 — Playlist Timing — Tradeoff

**Question:** Where should article timing and the playback clock live?
**Options considered:** Store a second audio index database / use one native element for each sentence / extend existing article records and keep one native rolling SourceBuffer.
**Chosen:** Store verified chunk durations alongside the existing article identities and derive offsets over the contiguous known prefix. Observe native append ranges for timing and retain the existing decode fallback for sinks without usable ranges. Read and verify bytes on demand.
**Decided-by:** agent
**Justification:** The existing sequence buffer already plays across appended boundaries and preserves the media session. Native range timing avoids a second decode at playback. A missing duration cannot establish later cumulative offsets, even though a later cached sentence can still be opened directly. A synced article record is not proof that every binary is resident on the current device.
**Outcome:** applied
**Ref:** PR #54, WebAudioSink, ArticleCache and the ios.52 preparation QA.

## Q17 — Playlist Snapshot Writes — Tradeoff

**Question:** How often should bursts of native lookahead timing reach the synced job file?
**Options considered:** Write one complete snapshot per append / combine each short burst / postpone timing writes until playback ends.
**Chosen:** Update the in-memory index on each verified append. Coalesce disk writes per article and flush pending timing on normal plugin unload.
**Decided-by:** agent
**Justification:** Mango appended 17 chunks during first-play startup for the 484-chunk fixture. Alternating full job snapshot writes at each append would create unnecessary iCloud activity during initial playback. A brief suspension can defer timing writes, while the original cache, billing journal and independently saved bookmarks remain durable.
**Outcome:** applied
**Ref:** PR #54 and the Mango playlist QA report.
