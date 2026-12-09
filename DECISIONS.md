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
