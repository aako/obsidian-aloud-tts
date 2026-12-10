# Standalone MP3 Export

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

## Export From Verified Chunks

Choose **Export Standalone MP3** in Article Audio Cache. The exporter checks
the saved source revision and synthesis identity, verifies each original
chunk, and copies compatible MPEG-1/2 Layer III CBR frames. Recognized outer
tags and initial Info/Xing metadata are omitted. Retained coded samples
determine duration, including internal padding. Malformed or unavailable
audio stops before a file is committed. For supported-but-incompatible
inputs, the cache manager offers an explicit re-encoding action. ZIP export
keeps the individual compressed chunks.

Ordinary playback loads the ordered original chunks into the existing native
buffer. It leaves saved prepared copies available through the playback
engine menu. Export uses a separate cache reader and does not switch playback.

## December 9 Evidence

The [Mango and iPhone QA report](../thoughts/shared/qa/2026-12-09-mp3-frame-copy.md)
records the two verified Speechify articles, the 484-chunk benchmark, decoded
seam and seek comparisons, and physical iPhone playback of the synthetic
control. Speechify used 128 kbps mono CBR in both articles. The representative
output needed 56,429,952 bytes, so the test-only limit is now 56 MiB. The
coded timeline includes any padding that the continuous decoder plays.

The sample results above apply to export. The earlier finite-source
audition was a test procedure. The user confirmed that ordinary playback
stays on the playlist even after the entire article is cached. See
[decision Q15](../DECISIONS.md#q15--playlist-first-playback--deviation).
