# Local TTS Reader source review — 2026-12-12

Reviewed Josh Shearer's Note-Reader-Local at d6c1fddc1bded8d992edea5f91868a14f0168b2b (v0.4.0 source). This is an architectural review, not a copied implementation or an iOS acceptance test.

## Adopt the proven integration boundary

- Build a classic browser-targeted dedicated worker separately from Obsidian's CommonJS plugin. Embed the worker and ONNX executable assets in the reviewed plugin bundle. Lazy-decompress and verify runtime assets; use same-origin blob URLs for worker and explicit ORT glue/WASM paths. No runtime CDN or executable download. This avoids Electron Node detection and Obsidian resource-origin issues. Keep any environment shims inside the worker.
- Transfer the exact verified vault ArrayBuffers to the worker using transfer lists. Keep one model session, serial inference, bounded lookahead, request IDs, epoch cancellation and explicit progress. Yield to the worker message event queue between inference jobs; do not assume an in-flight ORT call can be interrupted.
- Use explicit model precision and backend selection. Report actual backend and thread count. Start with one WASM thread; cross-origin isolation and nested-worker support cannot be assumed. Recover a failed worker by terminating it before a bounded retry, not by repeatedly loading into the same session. Keep machine-specific failure state local, not in synced settings.
- Reject external model/voice fetches and explicitly constrain dynamic executable import paths. The reference matches model paths by suffix; prefer a strict allowlist of the exact local asset URLs instead. Release model byte references once the runtime safely owns them, if supported and measured.
- Keep Aloud's existing MP3 append/timeline, bookmarks, sleep timer and historical recording paths. Reference plugin uses separate per-utterance audio elements and approximate word timings; do not import its player. Our temporary audio policy and verified recording saves already fit this boundary.
- Preserve our checksum-pinned, streaming desktop installer. Reference modelStore buffers downloaded parts then assembles a complete buffer before writing directly to the destination, which can increase memory use and does not implement our no-overwrite publication protocol. Do not replace our verified asset installer with it.
- The reference's automatic weight ordering can favor FP16 over FP32 even when FP32 is available; our user explicitly wants FP32 Onyx as reference configuration and no automatic precision downgrade. Do not copy that policy.

## Evidence and limitations

The README documents real Android execution, but reports a 2.9-second sentence taking 8–20 seconds on single-threaded WASM (roughly 0.15–0.36x real time). That is not a sustainable continuous reader at normal speed unless sufficient audio is generated beforehand. No measured iPhone result was established in the reviewed documentation. Its desktop GPU speed descriptions are not iPhone benchmarks. Dedicated workers improve UI responsiveness, not necessarily thermal or background execution limits. A basic WebGPU device probe is not model execution.

ADR 0031 documents a one-off Expand-node failure whose aftermath poisoned subsequent requests. Recovery is bounded session recycling; it does not fix the cause. ADR 0034 records suppression of repeated unsuccessful threaded loads within a session.

ADR 0028 reports embedded runtime assets adding about 10.6 MB to its main.js; README reports about 13.8 MB total. This can exceed Obsidian Sync Standard's stated 5 MB limit. We have not built or measured an Aloud equivalent.

## Distribution gate

Reference source is MIT (copyright Josh Shearer 2026), but THIRD_PARTY_NOTICES.md states the combined bundle is distributed GPL-3.0-or-later due to eSpeak NG compiled into phonemizer. This is a precedent, not legal advice or automatic permission to relicense Aloud. Retain upstream MIT notices; before distributing any derived code retain relevant copyright/license notices, audit exact resolved dependencies and corresponding source obligations, and decide whether to distribute a GPL-compatible Kokoro-enabled bundle or use an independently verified alternative phonemizer. Do not distribute the experimental runtime yet. No reference code copied into Aloud by this review.

## Immediate next step

The isolated CPU experiment already passed real FP32 Onyx synthesis. Browser experiment run 48998767624 passed actual CPU inference and Vite build, but Playwright 1.57.0 refused Ubuntu 26.04. Pin ubuntu-24.04 for this experimental workflow. The browser test did not execute. After a successful browser smoke test, build an isolated Obsidian worker test artifact with bundled executable dependencies; validate it on an actual iPhone before touching the stable beta. Keep the dependency/license decision explicit.

## Pinned sources

- https://github.com/JoshShearer/Note-Reader-Local/blob/d6c1fddc1bded8d992edea5f91868a14f0168b2b/src/engines/onnx/kokoro.worker.ts
- https://github.com/JoshShearer/Note-Reader-Local/blob/d6c1fddc1bded8d992edea5f91868a14f0168b2b/src/engines/onnx/kokoro.ts
- https://github.com/JoshShearer/Note-Reader-Local/blob/d6c1fddc1bded8d992edea5f91868a14f0168b2b/src/engines/onnx/browser-environment.ts
- https://github.com/JoshShearer/Note-Reader-Local/blob/d6c1fddc1bded8d992edea5f91868a14f0168b2b/esbuild.config.mjs
- https://github.com/JoshShearer/Note-Reader-Local/blob/d6c1fddc1bded8d992edea5f91868a14f0168b2b/src/engines/onnx/runtime.ts
- https://github.com/JoshShearer/Note-Reader-Local/blob/d6c1fddc1bded8d992edea5f91868a14f0168b2b/src/ui/modelStore.ts
- https://github.com/JoshShearer/Note-Reader-Local/blob/d6c1fddc1bded8d992edea5f91868a14f0168b2b/src/audio/player.ts
- https://github.com/JoshShearer/Note-Reader-Local/blob/d6c1fddc1bded8d992edea5f91868a14f0168b2b/docs/adr/0028-bundle-executable-runtime.md
- https://github.com/JoshShearer/Note-Reader-Local/blob/d6c1fddc1bded8d992edea5f91868a14f0168b2b/docs/adr/0031-recycling-a-poisoned-kokoro-session.md
- https://github.com/JoshShearer/Note-Reader-Local/blob/d6c1fddc1bded8d992edea5f91868a14f0168b2b/docs/adr/0034-remembering-a-failed-threaded-load-for-the-session.md
- https://github.com/JoshShearer/Note-Reader-Local/blob/d6c1fddc1bded8d992edea5f91868a14f0168b2b/THIRD_PARTY_NOTICES.md
- https://github.com/JoshShearer/Note-Reader-Local/blob/d6c1fddc1bded8d992edea5f91868a14f0168b2b/README.md
