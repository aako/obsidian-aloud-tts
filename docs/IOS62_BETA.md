# ios.62 development — reader and library

## Physical ios.61 field evidence (December 12, 2026)

- A historical 338-chunk recording verified 338/338 audio and 338/338 indexed durations. The player subsequently showed 32:46 of 40:27. Historical text alignment remained unavailable.
- Ordinary playback and resumption after about 34 minutes paused in the background were reported successful.
- The cached Lock Screen stress test was reported flawless. The retained event window contains one previous-track action and ten consecutive next-track actions over 1.349 seconds, each followed by a distinct native seek completion. The forward native seek targets progress from 35.688 to 102.144 seconds on the rolling native media clock, not on the article clock. Playback continued until an explicit media-pause action. No failure was reported in this trace.
- Hidden cache reads and appends succeeded in the captured pipeline. The local provider ledger remained at 227849 characters. This is not independent provider billing evidence.
- Do not generalize the above to uncached synthesis, long continuous background sessions, or repeated seeks beyond the retained buffer. Fresh article streaming remains an acceptance gate.

## Next steps

Keep the tested native transport and buffering policy unchanged unless new evidence warrants changes.

- PR #66 improves historical alignment feedback and prioritizes cache-only listening in the library. Further interface polish is pending.
- The Lock Screen screenshot shows missing time labels and progress. The Media Session controller currently publishes metadata and play/pause/next/previous handlers but does not publish article position state. Investigate feature-detected setPositionState and seekto using the existing complete article timeline and playlist seek mapping. Never expose a rolling buffer's local clock as article time, or replace the proven next/previous handlers with untested ones. Host support and physical device acceptance required.
- Test a short fresh article with explicit synthesis approval: startup, continuous foreground playback, lock/unlock, pause/resume, modest skips among available chunks, then boundary crossing while more chunks are generated. Check ledger delta, cache reuse, and diagnostics for stalls or failures. Avoid intentional request retries if a provider operation is ambiguous.

The published ios.61 release is unchanged. No new release is authorized by this field report.
