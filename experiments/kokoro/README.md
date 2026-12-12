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
