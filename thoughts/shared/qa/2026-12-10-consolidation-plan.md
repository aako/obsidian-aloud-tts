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
