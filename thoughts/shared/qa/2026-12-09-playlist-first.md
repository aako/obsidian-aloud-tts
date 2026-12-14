# QA: Playlist-First Playback and Standalone Export

December 9, 2026 (America/Chicago). [Draft PR #54](https://github.com/aako/obsidian-aloud-tts/pull/54) continued from `6323f6d`, the tested frame-copy audition. [Published ios.54](https://github.com/aako/obsidian-aloud-tts/releases/tag/0.15.1-ios.54) at `18ca5f5` remains the rollback release. The earlier [frame-copy QA](2026-12-09-mp3-frame-copy.md) contains the two real cached Speechify articles and the prior mirrored iPhone results. This increment changed the playback routing under decision Q15. The existing vault keys, prepared files, bookmark format and provider safeguards remain in use.

## Earlier Playback Work

The durable records at `07f8b90`, `a628095` and `6323f6d` corroborate the ios.51 transition and ios.52 warm-hit measurements. Git history traces OS-integrated playback to `31ead78`, upcoming-chunk preloading to `7a8f34a`, and the bounded runway to `6485f6b`. The [earlier logical playlist plan](https://github.com/aako/obsidian-aloud-tts/commit/9cd59e34da8d0b3adefc25bfb5b7a55a9670ff55) already separates ordered article identities, the synthesis cache, and the playback session.

The existing rolling media buffer continues to append at the native buffered end. The native media clock handles playback through already-buffered boundaries. The playlist uses the existing article records, ordered cache keys, source revision and synthesis identity. It stores source spans and known durations and derives cumulative offsets over the contiguous timed prefix. Each loaded chunk is verified on demand. Tagged or unsupported formats learn timing from a usable native append range as they are played. The previous decode path covers sinks that cannot report a range. A synced index provides navigation data even on a cold open, while the local verification indicator requires local evidence. A partial index gives a cached time range, and direct sentence navigation can reach material beyond the first untimed chunk.

A local HLS resource would require a separately verified vault URL and compatible segment packaging. Per-sentence audio elements would add source switches to normal boundaries. Neither is needed for the existing single native SourceBuffer. The bounded buffer can sustain playback only while enough audio remains appended. Prolonged WebView suspension remains a device acceptance requirement. [W3C byte-stream registry](https://www.w3.org/TR/mse-byte-stream-format-registry/) · [WebKit Managed Media Source](https://webkit.org/blog/14735/webkit-features-in-safari-17-1/)

## Mango Runtime Checks

Used the previous synthetic 484-chunk fixture in a fresh Obsidian profile on Mango with the renderer offline and no provider connection. The playback, seek, concurrent export and finite fallback matrix used `f9b63bd`. The process-restart and foreground CPU probes used `c8ab03b`. The fixture repeats the same speech clip and is useful for proving buffer transitions, but its audio cannot identify a particular sentence. The input revision, timing and source boundaries were verified independently. No synthesis took place.

| Check | Observed Result |
| --- | --- |
| Ordinary Play with an old Experimental preference | The native clock advanced after **364 ms**. The player was cache-only with 24 chunk reads, 17 appends, zero secondary decodes, zero prepared lookups, and zero fetches at startup. After 8.4 s it had crossed into the second chunk and persisted timing for the buffered prefix. |
| Whole-article seek | After verifying that all 484 synthetic chunks shared one digest, the harness extended the measured native duration of that repeated clip to all matching entries using the production timing recorder. The timeline was 3,554.496 s. A seek to 3,526.320 s targeted chunk 481 and rebuilt the native buffer about 1.2 s into the requested chunk. |
| Cold restart | The test process quit and reopened. All 484 timing entries were available. Resuming late advanced the native clock after **143 ms** with nine chunk reads, zero secondary decodes, zero prepared lookups, and zero fetches. |
| Compact transport and Listening View | The Play command started the playlist on the first activation. The native element capture contained 9.19 s of speech across the first chunk boundary (−3.5 dBFS peak). The keyboard speed control changed the native rate from 1.0× to 1.1×. The desktop mobile-width harness opened Listening View, retained the same playing session and used its timeline to seek back to the first chunk. |
| Navigation | Opening the ordinary short note kept the same playing session. Opening the fixture marked for Innermaze closed the session once Obsidian reported the marker. |
| Explicit MP3 export during playback | Verified and copied the 484 chunks in **227 ms**, including the local output write. FFprobe reported the expected 3,554.496 s, mono, 64 kbps, and 28,435,968 audio bytes. The same playback session advanced throughout. |
| Explicit saved finite fallback | The prior prepared file opened as an existing cache hit with zero chunk reads, decodes, and encodes inside the fallback lookup. It used one prepared binary and the existing player. |

The ordinary playback benchmark excludes the one-time, user-visible **Verify Local + Vault Cache** scan. The scan for the 484-chunk fixture took 255 ms wall time and 278 ms renderer CPU. The earlier real Speechify cold export comparison measured **143 ms versus 46.36 s**, with results documented in the prior QA report. Ordinary playback does not invoke either assembly method.

## Energy Investigation

One foreground run per condition measured process CPU over ten seconds on Mango. The sampled results were 409 ms CPU with playlist auto-scroll active, 220 ms with auto-scroll disabled, and 493 ms for the saved finite source. Renderer RSS snapshots at the end of those intervals were approximately 253, 255 and 316 MiB. These runs included renderer and player activity, used a fixed order, and are neither peak RSS nor battery measurements. They suggest measuring scrolling separately. They do not rank the two engines on iPhone.

Initial downloads, iCloud activity and locked-screen behavior were outside the offline desktop sample. The playlist reads ahead within the existing bounded runway, hashes bytes when read, and coalesces timing snapshots so a burst of lookahead does not write one synced job copy per native append. The actual cost of cellular access, iCloud and lock-screen playback still needs an instrumented device run.

## Evidence and Device Checks

The isolated vault, restart harness, run JSON, screenshot of the indexed seek, audio captures and asset hashes are retained under `~/Documents/Aloud-Playlist-QA.saxdLRLl` on Mango. The PR tests exercise missing or malformed cached MP3s, refusal to generate a missing prepared fallback, zero-synthesis explicit export, and timing index recovery without original audio reads. The billable OpenAI browser suite was excluded.

Mango reported that the iPhone was in use. The user directed this increment to continue with desktop checks. The candidate was not installed in the iPhone test vault. The prior physical-phone results cover mirrored native prepared playback and frame-copy playback at `6323f6d`. For physical acceptance, use the verified PR artifact in **Aloud V3 Test**, compare the same downloaded source in both engines, and confirm audible speech through at least three boundaries and after a late seek. Then disconnect Mirroring and compare local-only playback at equal speed, brightness and output route, including short and prolonged AirPods and Lock Screen pauses. A separate run with iCloud activity can isolate that workload. Keep the ios.54 rollback available.
