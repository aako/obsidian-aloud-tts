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

## Next steps

Keep the tested native transport and buffering policy unchanged unless new evidence warrants changes.

- PR #66 improves historical alignment feedback and prioritizes cache-only listening in the library. Further interface polish is pending.
- The Lock Screen screenshot shows missing time labels and progress. The Media Session controller currently publishes metadata and play/pause/next/previous handlers but does not publish article position state. Investigate feature-detected setPositionState and seekto using the existing complete article timeline and playlist seek mapping. Never expose a rolling buffer's local clock as article time, or replace the proven next/previous handlers with untested ones. Host support and physical device acceptance required.
- Test a short fresh article with explicit synthesis approval: startup, continuous foreground playback, lock/unlock, pause/resume, modest skips among available chunks, then boundary crossing while more chunks are generated. Check ledger delta, cache reuse, and diagnostics for stalls or failures. Avoid intentional request retries if a provider operation is ambiguous.

The published ios.61 release is unchanged. No new release is authorized by this field report.
