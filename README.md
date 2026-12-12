# Aloud for Obsidian — independent iOS fork

Aloud turns notes, selections and clipboard text into listenable audio. This
independent fork of [Adrian Lyjak's Aloud](https://github.com/adrianlyjak/obsidian-aloud-tts)
focuses on long-form listening, mobile playback and reusable recordings.

> **Development branch:** this README describes the single-engine beta
> candidate, not the currently published prerelease. The candidate is not
> yet approved for general installation. Real iPhone acceptance remains
> outstanding.

## What you can do

- Play a whole Markdown note, a selection, or from the cursor.
- Follow the spoken text, change playback speed, skip by sentence or
  paragraph, and resume from a saved checkpoint.
- Keep original audio chunks in a vault cache, verify availability for
  offline listening, and explicitly export MP3 or multipart ZIP files.
- Review changes to a previously recorded article before regenerating its
  audio; reuse compatible chunks and retain earlier recordings.
- Listen to historical recordings without requesting new synthesis.
- Queue approved rendering work, search the audio library, pin recordings
  and preview possible retention candidates.
- Set a session-scoped sleep timer and configure file, folder, property and
  view exclusions in Advanced settings.

These features use one playback engine. Historical playback does not
highlight current note text because the text may have changed.

## Installation and testing

For an existing published build, use the versioned assets from this
repository's [releases](https://github.com/aako/obsidian-aloud-tts/releases).
The plugin ID is `aloud-ios-fork`. Do not install it alongside another
active copy of Aloud in the same vault without checking for conflicts.

For the unreleased beta candidate, follow the separate test-vault procedure
in [Beta acceptance](docs/BETA_ACCEPTANCE.md). A PR artifact is not a BRAT
release and may retain the previous manifest version; identify it by its
Git commit and CI run instead.

## Voices and services

The code contains integrations for Speechify, Google Chirp, Azure Speech,
OpenAI, OpenAI-compatible endpoints, Gemini, ElevenLabs, Hume, MiniMax,
Fish Audio, Inworld and Polly. Availability depends on your provider,
credentials and model. Provider-specific behavior has not all been tested
on physical iOS devices.

The cloud beta does not expose experimental local synthesis commands. Local
inference experiments remain separate and are not part of this release.
Full-article background rendering is opt-in under Advanced; regular playback
still generates the chunks it needs.

You supply your own API credentials. Cloud synthesis sends the text to the
selected service, and may cost money. Aloud's local budget and request
estimates are not the provider's invoice. Do not enable paid generation in
a test vault unless you intend to incur charges. An OpenAI-compatible
endpoint can be a self-hosted service.

## Storage and privacy

The plugin settings, bookmarks, recording index and cached audio are stored
locally or in the configured vault. If you sync your vault, those files
may be synchronized to other devices. Treat settings files and exported
diagnostics as potentially sensitive. Never include API keys when filing
a report.

Original persistent audio is not automatically expired. Retention Preview
uses the loaded index and saved activity to estimate candidates; it does
not remove files. Pinning protects against explicit article-audio deletion.
Shared references in the loaded index are retained. Cross-device render
and deletion locking is not implemented; use one device at a time for
these operations and check synchronization before deleting anything.

iOS may suspend JavaScript or delay filesystem downloads while locked.
Offline playback requires downloaded audio; a recorded manifest alone is
not proof of local availability. Lock-screen playback and sleep timing
need physical-device verification.

Read [Article audio workflow](docs/ARTICLE_AUDIO_WORKFLOW.md) for details.

## Development

Use the pinned pnpm toolchain with Node 22. The CI workflow checks
TypeScript, lint, formatting, tests, build and release assets. Pull-request
builds cannot publish a release.

## Attribution and license

Original Aloud by [Adrian Lyjak](https://github.com/adrianlyjak).
This is an independently maintained fork, not an official upstream release.
The original MIT license and copyright notice are retained in
[LICENSE.txt](LICENSE.txt) and included in the generated plugin bundle.

You can support the original author's work on [Ko-fi](https://ko-fi.com/adrianlyjak).
