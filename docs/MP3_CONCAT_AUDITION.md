# MP3 frame-copy audition (not the production default)

Baseline: published ios.54. This experiment is deliberately separate from the
persistent prepared-audio encoder and its existing cache identity.

## Evidence and constraints

An FFmpeg stream-copy test with 12 independent 2.137-second, 24 kHz mono,
96 kbps LAME sine files produced 25.6555 seconds when decoded individually and
26.42596 seconds when decoded after concat-demuxer stream copy: approximately
70.04 ms extra per internal seam. This is a synthetic reference measurement,
not a measurement of Speechify chunks or the TypeScript implementation.

- https://ffmpeg.org/ffmpeg-formats.html (concat demuxer, MP3 muxer)
- https://wiki.hydrogenaudio.org/index.php?title=MPEG1_Layer_3
- https://github.com/GoogleChrome/developer.chrome.com/blob/main/site/en/blog/media-source-extensions-for-audio/index.md

MSE splice controls are not a guarantee of sample-accurate trimming in iOS.
Independent MP3 files can have encoder delay, decoder delay and end padding.
One global gapless tag cannot describe all internal seams. Do not trim frames
blindly: Layer III bit reservoirs may depend on earlier frames.

## Implemented

The cache-only audition validates and copies a conservative CBR subset of
MPEG-1/2 Layer III, checks consistent format and complete frame boundaries,
rejects a first audio frame with an external reservoir dependency, strips
recognized outer ID3 and initial Info/Xing metadata, and counts all retained
coded samples in its sentence index. It does not decode, encode, remove
internal padding or guarantee sample-accurate audible sentence boundaries.
Frame structural checks are not a full bitstream decoder. Unsupported
variants fail closed. Existing chunk integrity and identity checks remain
in force, with cancellation checked during preparation.

Open Article Audio Cache in an isolated test vault, select and verify a
fully cached article, then choose **Audition MP3 Frame Copy (Test Only)**.
The existing finite native player checks reported duration against the
frame-clock duration. Use an idle player and explicit Play. Copy diagnostics
and audition seams and seeking. This path has no new provider requests and
does not persist the derived resource or reuse the existing prepared key.
Normal Stable and Experimental playback are unchanged.

## December 9 Evidence

The [Mango and iPhone QA report](../thoughts/shared/qa/2026-12-09-mp3-frame-copy.md)
records the two verified Speechify articles, the 484-chunk benchmark, decoded
seam and seek comparisons, and physical iPhone playback of the synthetic
control. Speechify used 128 kbps mono CBR in both articles. The representative
output needed 56,429,952 bytes, so the test-only limit is now 56 MiB. The
coded timeline includes any padding that the continuous decoder plays.

The results support further testing of the fast path. The audition remains
explicit and ephemeral pending real Speechify iPhone playback and untethered
controls and energy checks.

## Acceptance gates

Before enabling this as a normal playback path, test real cached audio from
each provider/format on the Mac and physical iPhone. Compare full-stream
decoding, seam silence/clicks, first and last spoken samples, seek accuracy
at sentence boundaries and late in long articles, native metadata duration,
rate changes and lock-screen playback. Benchmark 484 chunks against current
encoding; record preparation time, memory and sustained energy on device.
Use offline fixtures or already verified chunks only. Reject unsupported
formats and unacceptable seams; do not silently drop speech. If audible
padding is acceptable to the user, explicitly record this policy rather
than calling the result gapless. If it is not, investigate a container or
playlist with per-segment trim metadata verified on WebKit.

If accepted, integrate the method with a distinct derived-cache algorithm
identity; preserve existing encoded copies and their timelines. A cache hit
must remain cheap. Keep the verified single-encoder path available as a
fallback; do not quietly launch expensive encoding after a failed audition.

No release, automatic routing, or change to production cache is authorized
by this experiment.
