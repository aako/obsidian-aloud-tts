# Aloud ios.57 — iPhone field reports

Date: 2026-12-10. Status: open; field observations, not resolved defects.

## 1. Compact player safe-area intrusion — high

Reported by user: top of player extends into the iPhone system status bar / Dynamic Island area. Fix positioning relative to Obsidian's actual mobile header and safe area, not a hard-coded offset. Avoid double-counting host insets or introducing unnecessary blank space. Coordinate with existing player/V4 work.

Acceptance: no status-bar or notch overlap on physical iPhone; verify portrait, landscape, keyboard and modal transitions. Preserve desktop layout.

## 2. Dictionary Save hidden by software keyboard — high

Screenshot shows dictionary textarea with keyboard open and Save out of view. Keep Save and Cancel/dismiss reachable during editing. Use scrollable content and a keyboard-aware visible action area. Preserve draft when keyboard is dismissed; validation errors must remain readable.

Acceptance: paste/edit/save a long dictionary while keyboard is visible on iPhone, including enlarged text.

## 3. Chunk progress and pronunciation provenance — high

After dictionary change Listening Options showed 3/292 recorded chunks. Read-only verification found 254/292 verified persistent and locally available; 38 missing, estimated 3,389 additional characters. The counter is job progress, not a measurement of existing cache loss.

Design: compact progress bar with discrete distinguishable states (verified reusable, not yet verified, missing/current rules, actively synthesizing, newly ready, failed). Distinguish actual audible source from requested synthesis plan. A tap on current sentence status should show matching rules, effective model/locale, cache hit versus newly synthesized audio, and whether verified audio corresponds to current rules. Legacy provenance can be unknown; never infer actual provider behavior just from current dictionary.

Acceptance: unchanged chunks remain reusable; stale corrected chunks cannot masquerade as current. Cache inspection is free of provider calls and destructive actions. Avoid full scans or repeated hashing each playback tick. No secret or private article text in shared diagnostics. Coordinate with PR #54 playlist-first and PR #57 article-cache compatibility.

## 4. Lacan: inconsistent pronunciation across sentence contexts — critical

User reports two or possibly three readings of Lacan despite explicit French locale in dictionary. Earlier controlled audition preferred sample 06 (same voice, Simba 3.5, whole sentence language fr-FR). Current article experience suggests that success in one sentence does not generalize. Do not conclude Speechify is at fault until actual current playback identity and request have been verified.

Reproduce exact short sentence contexts with sentence-initial, mid-sentence, possessives (straight and curly apostrophes), and adjacent punctuation. Verify current audio key and actual dispatched text, model, voice, locale, pronunciation payload, where evidence exists. Compare explicit French locale, native IPA, and spelling substitution. Test consistency over contexts, not just isolated word. Current language rule affects whole chunk, not individual word. Existing whole-word match includes possessive apostrophes; separate same-language possessive rule should be redundant. Preserve surrounding text and audio continuity. Never delete existing cache or silently fall back to wrong variants; no paid requests without explicit approval. Related PR #58.

## 5. Repeated audible sentence while media clock advances — critical

User reported the same sentence ("twenty years" opening passage) repeated over and over. ios.57, 2026-12-10 15:27:04 UTC. Preferred experimental; actual stable-streaming. At capture playing, not stalled or seeking, currentTime 99.651s, buffered range 33.144–268.488s, 168.837s ahead, readyState 4. Speechify gate active=false, queued=0, startsInLastMinute=0. Earlier resume events reset media clock to zero; a seek moved from roughly 40s to 30.31s. Pipeline shows repeated successful cache reads, appends and decodes, but no per-chunk identity or actual audio digest. This is not proof of provider duplication or a specific race.

Investigation: isolate actual cached MP3 content from MSE playback. Use distinct spoken fixture chunks with unique digests and sequence IDs; compare cached bytes, actual appended bytes, append range, requested chunk index, timeline epoch/session ownership, and decoded audible output. Exercise pause/foreground/background, resume and backward seek; preserve actual note/cache and local diagnostics. Review ChunkPlayer loadCheckLoop: independently selects position with nextToLoad, then loadCheck selects chunk; asynchronous append/decode continuation should bind returned chunk identity and reject obsolete owner/epoch. Do not assume this is the root cause without reproduction. Verify cancellation and stale append handling in sink; test whether multiple loops append same bytes after resume. Compare direct standalone provider audio and saved finite fallback only when verified available. No blanket cache invalidation or paid synthesis. Add regression fixture where all distinct chunks are heard exactly once in order after resume/seek. Capture actual audio, not just advancing clock or green test status. Prioritize before pronunciation-quality optimization. Related #54 (playlist-first) but reproduce on released stable engine too.

## Evidence and status

Screenshots are retained in chat; not uploaded to repository. These are engineering acceptance criteria, not a claim that fixes have shipped. No release changes or synthesis requests. 
