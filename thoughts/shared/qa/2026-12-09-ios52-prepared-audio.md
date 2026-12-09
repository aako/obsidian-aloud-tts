# ios.52 Prepared Audio and Mobile Controls QA

Base and rollback target [0.15.1-ios.51](https://github.com/aako/obsidian-aloud-tts/releases/tag/0.15.1-ios.51) at `07f8b909fbc69f98fa83d5df4c73b1cb1885c10a`. The candidate manifest is `0.15.1-ios.52`. Stable is the default and the prepared engine is device-local and opt-in.

## Mango Performance

Used the isolated Mango vault with Obsidian 1.15.1 and a synthetic full-note article containing 484 verified MP3 chunks. Native duration was 3,532.176 seconds (58:52). Timings are wall-clock from the play action until the native source was playing and had settled its initial seek. The renderer was offline and the fixture endpoint was stopped.

| Run | Time to Playback | Chunk Reads | Decodes | Encoder Calls |
| --- | ---: | ---: | ---: | ---: |
| Published ios.51 startup | 41.97 s | 484 | 484 | Reassembled full article |
| ios.52 first preparation and save | 40.69 s | 484 | 484 | 147,621, including flush |
| ios.52 same-process persisted hit | 75 ms | 0 | 0 | 0 |
| ios.52 persisted hit after quitting and relaunching Obsidian | 213 ms | 0 | 0 | 0 |

First preparation spent 1.83 s looking up chunk references, 0.81 s reading chunk binaries, 26 ms verifying them, 3.73 s decoding, 0.50 s assembling PCM and copies, 33.50 s encoding, and 0.20 ms building the frame timeline. The prepared-copy lookup took about 22 ms and quota check, hashing and save took about 80 ms. The warm hit took 0.3 ms for the index, 16 ms for the single binary read, 19 ms for SHA-256 verification, 4 ms to construct the Blob URL and 9 ms for native metadata. After restart, the single read and verification took 16 ms and 21 ms respectively. Native playback startup after attaching the source was 11–112 ms in the hit runs.

The MP3 and timing index add 42,386,112 and 21,938 bytes respectively (40.44 MiB combined) to 28,550,676 bytes of source MP3s in this fixture. Staged writes and committed copies use the existing cache quota. Chromium's sampled used JS heap moved from about 36 to 90 MiB during the first ios.52 run, 96 to 120 MiB on the same-process hit, and 36 to 123 MiB after restart. These are individual snapshots affected by JS heap reuse and garbage collection. They do not measure native memory, peak memory or iOS eviction.

## Cache and Playback Checks

- The prepared MP3 and JSON are derivatives in the vault cache. Their identity keys the exact note text and source range, ordered chunk identities, voice and rendering options, chunk mode and preparation schema. The index records duration, format, sample rate, channels, size, digest and contiguous chunk frame bounds. A new index becomes visible after its staged MP3 and index are complete. Existing chunk names, data and metadata remain compatible.
- Simulated an unavailable prepared binary, a same-size corruption and a temporarily unobservable index while the MP3 was visible. All three showed the recovery error and performed zero chunk reads, decodes, progress callbacks or provider requests. Restoring normal reads recovered the same prepared hit. Simulated source edits and voice changes rejected the old job before audio work. Regression tests cover the digest, invalid timeline, interrupted index, quota and the ownership filter used by **Clear Prepared Copies**.
- An instrumented miss showed no progress meter during lookup, counts from 1 through 484 during assembly, a saving state, then the sentence position. The original benchmark copy was retained during this run by rejecting its staged index promotion. The verified in-memory result still played, offline, with zero fetches.
- A seek to displayed sentence 251 saved the conservative bookmark at displayed sentence 250 (zero-based index 249). After quitting the isolated process and starting it again, a single play action resumed at index 249. ScreenCaptureKit captured only the isolated Obsidian process. Its 7.36-second playback sample measured −21.0 dBFS mean and −4.1 dBFS peak.
- Tested playing Stable → Experimental → Stable on the long fixture, including a simulated unavailable prepared copy that left the same Stable track playing. Successful switches retained position and rate. The 10 ms overlap sampler detected no simultaneous audio. Tested 1.25× selection, direct sentence entry, next/previous, source highlighting, continued playback across ordinary note navigation and the quick switcher, Innermaze release and idle return, then explicit bookmarked resumption. Recorded zero provider fetches.
- A direct Obsidian `DataAdapter.getResourcePath` probe loaded the verified MP3 via `app:` on Mango, then sought to 30:00 and played offline. The production path continues to read and verify the finite MP3 and hand it to the existing native element as a Blob. Physical iOS range seeks, native lifetime and iCloud behavior require separate validation. [Obsidian resource path API](https://obsidian-developer-docs.pages.dev/Reference/TypeScript-API/DataAdapter/getResourcePath)

## Layout Evidence

Used the actual Mango renderer and production transport, with Chromium viewport emulation and the dock placed at the top of the note content as in the mobile shell. At 320, 360 and 390 CSS px, the range input's entire hit area started and ended 32 px in from the viewport edges at zero safe-area inset. The CSS adds the respective safe-area inset. The icons, speed control and range had 44 px interaction heights. Checked endpoint values and elapsed previews before commit, light/dark themes, the disclosed controls, and source highlighting in the article. The emulation does not test Obsidian's iOS gesture recognizer.

Local evidence on Mango is under `~/Documents/Aloud-ios52-qa-_049qdmi`. Open `final-disclosure-layout/` for the 320 px, 360 px, 390 px and desktop captures, geometry and seek results. `restart-audio.mp3` contains the captured offline playback. The benchmark JSONs, restart bookmark, `cache-faults.json`, `cold-progress.json`, `resource-probe.json`, and `final-transition-matrix.json` record the underlying observations. The Flight Recorder's `protect` command was unavailable. We used fresh evidence paths and retained hash-verified copies of replaced test plugin assets. The everyday vault and installed production plugin were left alone.

## Physical iPhone Acceptance

1. Use a separate test vault. Download the verified PR artifact from GitHub Actions and extract `main.js`, `manifest.json` and `styles.css` into `.obsidian/plugins/aloud-ios-fork/` in that vault. Back up any pre-existing test plugin files before replacement. Enable Aloud, restart Obsidian and confirm `0.15.1-ios.52`. ios.51 remains available through BRAT with an exact-version pin.
2. Confirm a fresh setup starts with Stable selected. Opt into Experimental from the Aloud playback controls. Fully download the iCloud note and chunk cache, then go offline. Use a cached long article and capture first-preparation and warm-hit diagnostics from the secondary controls. Force-quit Obsidian, and repeat after real memory eviction. Check the saved sentence, audible output, zero chunk reads/decodes/encoder calls and absence of the preparation meter on a hit.
3. Repeat with a derivative that iCloud has evicted while the original chunks stay downloaded. When either member of the committed pair is visible to the app, an unreadable pair should show recovery guidance. Finish the download or deliberately use **Clear Prepared Copies** and retry from verified chunks. If iOS hides both files during hydration, a missing copy and an unavailable copy may look identical to the adapter. Record the actual download and replay behavior.
4. Drag to both scrubber endpoints and use Obsidian's edge gestures independently in both orientations. Verify thumb clearance, accurate previews, large touch targets, accessible labels, light and dark themes, and that the secondary controls stay within the note layout.
5. Repeat paused and playing engine switches, bookmark resumption, navigation and Innermaze release. Check screen-lock and route changes on the long source. Test a direct iCloud resource URL only as a separate compatibility probe before any production adoption.
