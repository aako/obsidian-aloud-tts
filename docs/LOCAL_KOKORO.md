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

## Initial asset inspection

The initial full-precision option is the Apache-2.0 ONNX Community Kokoro
v1.0 FP32 export, 325,532,232 bytes. FP16 (163,234,740 bytes) and Q8
(92,361,116 bytes) are explicit alternatives. Each installation contains exactly one selected weight and the
522,240-byte selected audition voice (Michael or Onyx). The published FP32 and voice pointer
histories both identify commit 4685882, matching the existing pinned
revision 468588286ebb2dd77c25b9771e5d165896538cce. The exact full-revision
URLs were not independently retrievable in this check; no download is
attempted. Verify bytes against the pinned SHA-256 values.

Use **Advanced: Inspect Kokoro assets** in the test vault and select
FP32 (the initial inspection default), FP16 or Q8. Each has a separate
directory under _Aloud Models/Kokoro/ with suffix v1.0-fp32, v1.0-fp16
or v1.0-q8. Other upstream variants remain unregistered until their exact
asset manifests and runtime compatibility are verified.
The inspector never substitutes another precision. This is a read-only
check with per-file progress and exact size/SHA-256 validation. It does
not download model assets, synthesize speech, or certify a complete
offline runtime. iCloud may hydrate a placeholder on read. Stop playback
first: verifying FP32 requires a large temporary buffer, and may exceed
a mobile WebView's memory allowance. Inference will consume the verified
buffer directly rather than reading the same model twice. A known nonzero
wrong file size is rejected before reading the entire file; zero-size
placeholders can still be hydrated by the vault adapter.

Sources:
- https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX
- https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/blame/main/onnx/model.onnx
- https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/raw/main/onnx/model_fp16.onnx
- https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/blame/main/voices/am_michael.bin
- https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/raw/468588286ebb2dd77c25b9771e5d165896538cce/onnx/model_quantized.onnx

## Desktop staging for the isolated test vault

The repository's scripts/install_kokoro_assets.py reads the same pinned
asset manifest as the plugin. It defaults to a read-only preview; --apply
streams only the selected model and voice from the pinned revision, verifies
size and SHA-256, and publishes without overwriting existing files.
Temporary download files are staged in ~/Work/Temp. Publication uses a
hard link on a supported local filesystem. If the vault is on another
filesystem or hard links are unsupported, the verified file is retained
for manual import and the installer stops. Do not use multiple devices
to install concurrently. The tool does not install an inference runtime.

From the repository root, for an existing isolated test vault:

    python3 scripts/install_kokoro_assets.py "/path/to/test vault" --precision fp32 --voice am_onyx

Add --apply only after reviewing the paths. Other supported voices and
precisions are explicit choices. The inspector can verify either voice
independently of model precision. Source for Onyx:
https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/blob/main/voices/am_onyx.bin

On iOS, keep the chosen vault folder downloaded, and verify the files
before attempting inference. The desktop installer has not been run
against a real iCloud vault; offline fixture tests exercise its safety.

## Integration gate

The provider-declared audioPersistence: temporary policy now skips routine
ChunkLoader and ObsidianPlayer writes, namespaces explicitly saved audio,
and prevents automatic full-note preparation. Explicit article saves
still write verified original chunks to the persistent library. Existing
cloud keys and recovery behavior are unchanged. No selectable provider
currently uses this policy; the tests use synthetic provider options.
Do not infer locality from an API URL. Validate cache-only replay,
historical exports, missing saved bytes and actual inference concurrency
before enabling a local provider.

Use one inference session, bounded outstanding requests, foreground
priority, cancellation of obsolete work, and lazy initialization. Prefer
WebGPU only when it works in the actual host; test a bounded WASM fallback.
Avoid parallel model sessions and unrestricted full-note prefetch.

## Host runtime probe

The asset inspector also has a separate Probe Runtime action. It executes a
minimal WASM function and requests a WebGPU adapter and device, if available,
then destroys the device. It reports adapter buffer limits and shader-f16
availability. This is a host feasibility check only, not a compute shader,
ONNX runtime test, memory budget measurement or Kokoro inference benchmark.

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
