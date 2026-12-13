# ios.62 development — reader and library

## Physical ios.61 field evidence (December 12, 2026)

- A historical 338-chunk recording verified 338/338 audio and 338/338 indexed durations. The player subsequently showed 32:46 of 40:27. Historical text alignment remained unavailable.
- Ordinary playback and resumption after about 34 minutes paused in the background were reported successful.
- The cached Lock Screen stress test was reported flawless. The retained event window contains one previous-track action and ten consecutive next-track actions over 1.349 seconds, each followed by a distinct native seek completion. The forward native seek targets progress from 35.688 to 102.144 seconds on the rolling native media clock, not on the article clock. Playback continued until an explicit media-pause action. No failure was reported in this trace.
- Hidden cache reads and appends succeeded in the captured pipeline. The local provider ledger remained at 227849 characters. This is not independent provider billing evidence.
- Do not generalize the cached stress test to uncached synthesis, long continuous background sessions, or repeated seeks beyond the retained buffer.

### Fresh streaming field test (ios.61)

- A new 257-group article reached group 35, native media time 293.831 seconds. First native playing arrived 3.620 seconds after play. A single foreground waiting interval at 75.86 media seconds lasted 4.068 wall-clock seconds and recovered without a reset or reported fatal failure.
- Between 21:06:41 and 21:07:27 UTC the WebView was hidden for about 46 seconds while audio advanced about 64.5 media seconds. Successful synthesis completions, cache-write outcomes and appends occurred while hidden. This demonstrates short-duration hidden synthesis and playback, not indefinite background operation or a separately confirmed lock-screen state.
- Final state was explicitly paused, readyState 4, 80.28 media seconds buffered ahead, no reported interruption snapshot. Local tracked characters increased by 4875 to 232724; final gate showed 12 starts in the preceding minute and one queued request. Synthesis elapsed timings include scheduling/queue effects; do not attribute long values to network latency alone.
- The active preparation label initially reported 0/257 recorded vault chunks, paused. Subsequent explicit device verification confirmed 48/257 original audio chunks present in the persistent vault, all 48 available on device and duration-indexed, zero local-only and zero vault-unavailable chunks. Remaining estimate: 209 missing chunks, 22201 additional characters out of 27076. The difference of 4875 characters exactly matches the local ledger increase from 227849 to 232724; verification did not increase the ledger. This resolves the observed persistent storage concern for this sample, but the stale or incomplete live manifest count still merits investigation. It does not establish cross-device hydration, indefinite durability, or independent provider billing.
- User confirmed deliberate app switching during the fresh streaming test. Hidden visibility transitions are consistent with that account, but the logs do not distinguish app switching from locking. Long synthesis timings cannot be assigned exclusively to provider latency.
- User reported that Listening View may have disappeared or become unavailable. Screenshot shows the reader open, Follow spoken text off. This does not establish a modal dismissal cause. Inspect workspace/visibility transitions and follow-state changes; do not weaken note exclusions or remove lifecycle guards blindly.
- Fresh streaming and short hidden synthesis are demonstrated with one self-recovering interruption. Fresh-stream locked skips, replay without further synthesis, full completion, cross-device vault hydration and extended background operation remain unverified. No additional device testing requested today.

## Candidate implementation

Keep the tested native transport and buffering policy unchanged unless new evidence warrants changes.

- PR #66 improves historical alignment feedback, prioritizes cache-only listening in the library, and collapses routine provider accounting without removing safety approvals.
- Listening View distinguishes touch, wheel, keyboard and mouse scrollbar gestures from incidental layout scroll events. Diagnostics retain the last 40 reader lifecycle/follow events with fixed event names, timestamp and hidden flag. Workspace/context closure guards remain unchanged until a real dismissal trace establishes their cause. Native visibility, focus and pageshow events now have distinct labels.
- Tap or keyboard-activate verified text to seek using the existing sentence navigation. Unaligned text remains noninteractive. Full timelines show speed-adjusted remaining listening time; partial timing does not invent a total. Avoid duplicate recording label in Listening View.
- Fresh synthesis saves locally before an asynchronous verified persistent write. The manifest append callback only records audio already carrying a verified key, explaining why a fresh stream can show an incomplete index. Rename the count to Indexed vault chunks and record separate bounded vault-write start/ok/error events. No new disk scan or inferred manifest timing; live index reconciliation remains a separate task.
- Feature-detected Media Session position state and seekto use the existing complete article timeline and playlist seek mapping. Incomplete/invalid timelines clear our published position state; unsupported hosts keep existing transport. No polling or rolling native media time masquerading as article time. The original Next/Previous actions are unchanged. Physical iOS host support and behavior remain to be verified.
- Test a short fresh article with explicit synthesis approval: startup, continuous foreground playback, lock/unlock, pause/resume, modest skips among available chunks, then boundary crossing while more chunks are generated. Check ledger delta, cache reuse, and diagnostics for stalls or failures. Avoid intentional request retries if a provider operation is ambiguous.

## Release and acceptance

The ios.62 candidate manifest and exact branch/version publication gate are prepared. PR #66 is a stacked successor to #65, based on the frozen ios.61 release. Do not merge stacked PRs independently. Require full exact-head CI before manual publication. Preserve settings and audio; roll back to ios.61 if needed. No new release is authorized by this field report.

On the next normal listening session (not a required exhaustive QA exercise), check following after app switches, explicit tap-to-seek, complete article time and remaining-time labels, and optional system scrubber. If the reader disappears, capture the new reader event history before restarting Obsidian. No new synthesis is needed to verify these interface changes with existing recordings. Native floating X provenance, legacy alignment where keys cannot be reproduced, actual live manifest reconciliation, cross-device hydration, and extended fresh streaming remain outstanding.
