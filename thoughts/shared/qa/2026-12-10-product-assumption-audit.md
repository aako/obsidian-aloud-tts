# Aloud product assumption audit — first pass
Date: 2026-12-10. Status: elicitation, not approved architecture or implementation.

Evidence: PR #24 (clock/stall safeguard, cause not proven), #43 (120-second runway / automatic article caching), architecture commit 9cd59e34da8d0b3adefc25bfb5b7a55a9670ff55 (logical playlist and progressive preparation, with experimental finite fallback), #49/#50 (prepared playback), #51 (persisted derived audio), #54 (playlist-first ordinary playback, export-only concatenation, explicit saved finite fallback). Exact earlier successful physical-phone gapless tests remain to be recovered. The #54 QA record explicitly describes its repeated-clip synthetic fixture; it cannot establish sentence identity/order by audible content. Distinct speech fixtures and actual audio capture are required.

Established user requirements: canonical original chunks; concatenate only for explicit export; progressive listening and caching, reuse unaffected audio, source-relative resume, no accidental rebilling, approval of pronunciation replacement scope and queue, automatic pause/handoff for affected current sentence; mobile player safe area and keyboard-safe dictionary editor; inherited Obsidian theme; preserve existing audio. Do not ask these again as undecided. Actual on-device background limitations need measurement.

Unresolved product assumptions for interview (not defaults):
1. Lock-screen tradeoff: wait for native runway, accept boundary pause, or choose explicitly authorized alternative playback if host limits persist? Never silently skip/repeat.
2. Is one normal playback engine plus explicit export enough, or retain a hidden diagnostic finite fallback during transition? Do not retain two user-facing engines by inertia.
3. Full-article generation on Play vs bounded lookahead / explicit preparation: especially whether paused playback or navigating elsewhere should stop generation; clarify queue semantics.
4. Cache as durable personal audio library vs evictable cache; what may be automatically removed, if anything? Separate disposable derivatives from paid originals; no destructive change.
5. Source edits: keep old rendition available, update affected chunks automatically or offer approval, preserve source-relative reading position. Existing explicit pronunciation-update approval is settled.
6. Voice changes: reuse existing per-voice library vs intentionally replace audio; approval scope and defaults.
7. How much provider breadth must be actively maintained and exposed? Preserve existing data and functionality until explicit decisions; Speechify current priority not authorization to remove providers.
8. Exact article timing/seek before all durations known vs truthful partial timeline; display preferences.
9. Device sync and ownership: prefer local availability and explicit cross-device handoff vs automatic sync of all generated audio; preserve paid work and bookmarks.
10. UI scope: compact persistent controls, listening view, library/queue, settings; avoid making internal architecture user-facing.

Engineering policy proposal: require each change to name actual user requirement, measured technical constraint, alternatives, displaced mechanism, test proving audible behavior, and removal criterion for temporary code. Do not replace a proven mechanism until equivalent or stronger real-device evidence exists. Preserve baseline and original cache. Maintain decision record distinguishing user decisions, assumptions, experiments, measured constraints, approved permanent architecture. No paid synthesis, merge, release, or runtime edits in this audit.
