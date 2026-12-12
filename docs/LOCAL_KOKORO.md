# Local Kokoro: implementation boundary

Keep the single-engine beta stable. Add the first local inference experiment
in an isolated branch after the beta candidate passes acceptance. No model
download, inference runtime, or provider is enabled by this groundwork.

## Reuse the existing pipeline

Kokoro-style mono float samples can pass through monoFloatAudio and the
existing convertToPlayableFormat PCM-to-MP3 adapter, then through the
same chunk player, native timeline and Media Session integration. The
new adapter tests use synthetic PCM, not an actual Kokoro model. Measure
encoding overhead and onset behavior on iOS before choosing another
media container. Never introduce a second playback engine for this work.

## Separate models from recordings

Default proposed model directory: _Aloud Models/Kokoro/ within the vault,
separate from all audio retention and deletion. Model and runtime assets
must be versioned and have a pinned source, license, expected size and
cryptographic digest. Download explicitly with progress, stage incomplete
files, verify all bytes before activation, preserve prior verified versions.
Never silently repair missing or iCloud-placeholder assets by downloading
them again. Show offline readiness only after local bytes are verified.
Allow a device-local alternative later if vault sync limits require it.

Generated local audio should default to bounded temporary playback buffers.
Explicit Save Recording and MP3 Export are durable outputs. No automatic
full-article rendering or cloud usage accounting for local inference.
Keep bookmarks independently of audio persistence.

## Integration gate

The current ChunkLoader always consults storage and saves synthesized
audio; ObsidianPlayer also enqueues shared vault writes. ArticleCache
can automatically prepare the full note. Before enabling a local provider,
introduce a provider-declared storage policy and enforce it at those
boundaries (including explicit saves, cache-only replay and historical
exports). Preserve existing cloud cache identities and billing recovery
guards exactly. Do not infer locality from an API URL.

Use one inference session, bounded outstanding requests, foreground
priority, cancellation of obsolete work, and lazy initialization. Prefer
WebGPU only when it works in the actual host; test a bounded WASM fallback.
Avoid parallel model sessions and unrestricted full-note prefetch.

## Acceptance before shipping

Measure cold/warm startup, real-time factor, maximum memory, heat,
battery, seek/restart, screen lock and offline behavior on physical iOS.
Test downloaded assets after restarting Obsidian with network disabled.
Distinguish missing model assets from failed inference; never silently
fall back to a paid provider. Confirm normal cloud playback and cached
historical recordings still behave identically.

Kokoro browser inference may be feasible, but availability of WebGPU,
runtime asset loading and sustained performance in Obsidian's iOS WebView
are not yet verified. Do not add a companion app or native bridge unless
the in-host experiment demonstrates a blocker.
