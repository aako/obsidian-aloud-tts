# Aloud consolidation — execution order (2026-12-10)

Product authority: [assumption audit](2026-12-10-product-assumption-audit.md), [field reports](2026-12-10-ios57-field-reports.md). User explicitly prefers efficient elegant code over heat, redundant audio and unnecessary iCloud activity. One ordinary playback engine; no routine assembled MP3. No decision to build a separate application or adopt a native implementation language.

## Sequence and gates

1. Preserve ios.57 and current unmerged branches. Resolve repeated-sentence correctness with distinct audible fixtures; recover earlier gapless device evidence. Check local Codex work before touching playback files.
2. Integrate the logical playlist work (#54) and identity compatibility (#57) on a fresh candidate from current main, checking real diffs and exact-head tests. Do not blindly merge old branches. Ensure the current Speechify locale/IPA changes remain intact. Prove playback, source-relative seek/resume, no skipped or repeated sentences, and cache-only replay with distinct audio fixtures on iPhone. Treat actual locked-screen limitations as limitations, not justification for heavy workarounds.
3. Retire user-facing engine selection and the routine finite prepared-MP3/WAV playback path once the playlist route meets the correctness gate. Audit references to prepareCachedMp3, prepareCachedWav, PreparedAudioCache, prepared playback panels, engine preferences and tests before removal. Preserve existing paid chunks and old prepared files; do not auto-delete them. Keep a verified rollback release and explicit cache-only export. Preserve the useful native streaming infrastructure. Delete obsolete implementation/tests/settings only when no live caller remains. Do not substitute another independent player or silently produce an assembled audio file.
4. Consolidate ArticleCache's responsibilities around one article revision/ordered chunk manifest, one cache lookup and verification path, one rendering coordinator, and separate explicit export. Move pure identity/manifest operations away from Obsidian host/UI only where needed by real callers; avoid introducing a second database or a general cross-platform framework. Likewise narrow ObsidianBridge to host navigation, integration and UI.
5. Build approved update/queue, retention/pinning, library and Nitpicky Details behavior against that single model. Reuse existing cost/attempt safety and verified writes. Do not put new controls on top of contradictory job state.
6. Native companion remains a possible later isolated read-only experiment with an actual iCloud test vault and existing audio assets. Retain TypeScript for the existing core. Keep data contracts language-neutral; no Swift requirement, no new native framework dependency now. Evaluate platform AVFoundation and native bridges only when scope is approved. No promise of direct Obsidian Sync access.

## First independent cleanup

Draft #59 removes triple parsing of the same pronunciation dictionary within a single effective request plan. Preserve behavior and cache identities; no new memoization state. CI pending. This is deliberately separate from in-flight playback work.

## Review rules

Every change must explain the user requirement, measured constraint, existing mechanism it replaces, what can be deleted, and evidence. Prefer fewer state owners and less repeated work over fewer files or arbitrary line counts. Preserve all provider support and paid audio. Characterize old working behavior before replacing it. Real audible order, distinct fixture content, local CPU/energy/IO and iPhone tests matter more than successful timing logs alone. No release or destructive migration without explicit approval.


## Second cleanup: vault reference verification

PR #59 completed full CI successfully (run 48618653209). PR #60 removes repeat cache key / two-slot metadata resolution from duplicate saves while retaining byte verification. Both playback and duplicate-save verification use one helper. Tests cover exactly two metadata reads rather than four and refusal to overwrite corrupt audio. Folder is captured consistently. CI required. Neither candidate merged or released.

Identified next larger storage concern: PersistentVaultCache.writeAudio scans/stats the entire cache directory to enforce quota for each new chunk. Across a growing article this can become quadratic work and unnecessary iCloud metadata traffic. Do not bypass quota or use an unbounded stale total. Measure operations and design an incremental/reconciled quota inventory with explicit cross-device limitations, only if benefit warrants complexity. Existing integrity, orphan recovery, and billing barriers remain essential. Also defer ArticleCache/ChunkPlayer refactoring until playlist and current local playback changes are reconciled.


## Third cleanup: bounded legacy hashing

Draft PR #61 changes the existing polynomial hash recurrence to reduce modulo 2^32 or 2^64 at each step instead of growing a huge intermediate BigInt until the final mask. Algebraically identical keys (including the historical 32-bit offset), not a new algorithm. Independent legacy recurrence regression covers both widths, Unicode/UTF-16 and long article text. Standalone Node 22 synthetic benchmark: 100/1,000/10,000/100,000 UTF-16 units, old 0.0214/0.184/11.40/1286 ms, new 0.0073/0.0591/0.547/5.67 ms per hash. This is Linux runtime microbenchmark, not iPhone/Obsidian end-to-end performance. No cache key changes, new state or dependency. CI pending. PR #60 passed typecheck/lint but formatter blocked tests; revised test formatting at ac5c31d, validation required. Quota inventory work deferred rather than introducing a stale accounting cache. No runtime changes merged or deployed.


## Fourth cleanup: single-pass bulk cache selection

PR #61 full CI passed (48623649347). Independently reran the legacy-versus-bounded polynomial microbenchmark in Node v22.16.0 on Linux with Unicode synthetic text and equal 32/64-bit hashes. At 100,000 UTF-16 units, 1295.25 ms vs 5.92 ms per hash (3 repetitions each). Not device or end-to-end performance. PR #60 formatting still blocked tests in 48623790151; latest c96f720 simplifies fixture formatting and removes quadratic bulk-removal selection. Capture folder once; validate all selected keys up front; use one filename pass with a Set; preserve matching scope, leave unrelated/temporary files and article metadata untouched; deduplicate keys. Mock tests only, no actual vault deletion. Exact-head CI pending. No quota weakening or new accounting index. User requested cleanup before features; retain single-engine consolidation as primary goal rather than indefinite micro-optimization. No merge, release or paid synthesis.


## Stage-one integration (2026-12-10)

PR #60 full CI passed (48626615611); #59 and #61 previously passed. PR #57 also passed independently. Created draft #62 from exact current released ios.57 main 3b074d0, integrating #57/#59/#60/#61: no overlapping changed paths; main changes since #57 base do not overlap its four files. Checked all ten resulting content hashes against the respective source PRs, and exact combined diff against main. Kept original branches/PRs unchanged. Added integrated regression covering ios.57 language override article reuse/reversion. Also reused one legacy .tts store in ObsidianPlayer and eliminated duplicate legacy miss when vault mode selects that same store; retained persistent-first lookup, local IndexedDB fallback and original persistent failure behavior. Tests exercise single legacy lookup and fail-closed error. Current #62 head 2e019f902cf878cd614722286215fb2af7ff8c74, run 48630354829 pending. No runtime deployment, provider calls, cache deletion, or merge.

Next architectural reconciliation: #54 has overlapping ArticleCache, PersistentVaultCache, TTSPlugin, index and model interface changes relative to ios.54 baseline; do not overwrite current language/IPA or integrated reuse logic. Confirm local Codex correctness status before changing player. Integrate against reviewed candidate, prove distinct audible identities and remove obsolete finite preparation route after device acceptance. Avoid more small independent PRs; use stage-one as consolidation candidate and keep features paused. Full quota scans and duplicated read/write paths across cache router and article rendering remain unresolved; retain billing safety and measure before changing persistence guarantees.
