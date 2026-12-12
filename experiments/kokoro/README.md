# Isolated Kokoro inference experiment

This branch is based on verified Aloud 69e6c48. It does not change the
plugin or publish a release. The first smoke test uses the actual FP32
ONNX model and verified Onyx style, local tokenizer, official KokoroJS
1.2.1 phonemization and Transformers.js 3.5.1 on Node CPU. The model and
voice checksums come from Aloud's manifest. The small tokenizer/config
files are fetched from the same pinned revision and their hashes logged;
they are not yet independently pinned in the manifest. The first CI run
resolves transitive dependencies, and preserves the generated lockfile
for subsequent review and reproducibility. No model is committed.

The four fixed short passages produce WAV audition files and a JSON
report (cold model load, per-passage generation time, audio duration,
real-time speed, RMS, peak and process RSS). Process RSS is not peak
memory, nor a mobile measurement. The Node CPU run proves actual graph
execution, not iOS/WebGPU support. It blocks JS fetch and disables remote
model loading during generation; this is not OS-level network isolation.

Upstream: https://github.com/hexgrad/kokoro (Apache-2.0).
The forward-input convention follows KokoroJS generate_from_ids;
we use its public model/tokenizer constructor and replace that method
in the experiment to avoid the default voice loader.

Next gate: a browser/WebView build using the same verified assets,
same text and explicit WebGPU or WASM with no silent precision switch.
Measure audio corruption, sustained speed, memory pressure, heat and
battery on an actual iPhone before enabling a provider. Do not distribute
runtime binaries until transitive licenses (including phonemizer/eSpeak)
and required notices are reviewed.

## CPU baseline (verified 2026-12-12)

Run 48998397197 at c780304 completed successfully. Model/tokenizer load
1227.87 ms. Four passages totaled 16.0 seconds of valid non-silent
24 kHz output in 7.286 seconds (2.20x real time). Individual speeds
2.07x–2.29x. Post-generation process RSS reached 1.346 GB; this is not a
peak measurement. Artifact 16626009266 contains the WAVs and report.
The small config and tokenizer file hashes from this run are now pinned
and subsequent runs verify them. The new browser experiment uses a Vite
bundle, localhost-only assets, Chromium, explicit FP32 WASM with one
thread and a request-blocking Playwright route. It is not a WebKit or
Obsidian test. Browser audio uses the staged verified files, no CDN.
