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
