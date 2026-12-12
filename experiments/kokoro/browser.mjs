import { env, StyleTextToSpeech2Model, AutoTokenizer, Tensor, RawAudio } from "@huggingface/transformers";
import { KokoroTTS } from "kokoro-js";

const passages = [
  ["chapter", "Chapter One. The Arrival."],
  ["narration", "The room was quiet. Beyond the window, the city was beginning to wake."],
  ["dialogue", "“Are you coming?” she asked. He hesitated. “Not yet.”"],
  ["numbers", "In 1927, the journey cost three dollars and fifty cents."],
];
const expectedVoiceHash = "da5d135b424164916d75a68ffb4c2abce3d7d5ccc82dd1ee6cf447ce286145e6";
const reportEl = document.querySelector("#report");
const progress = document.querySelector("#progress");
const samples = document.querySelector("#samples");
const button = document.querySelector("#run");

let running = false;
const urls = [];
async function run() {
  if (running) throw new Error("An inference run is already active");
  running = true;
  button.disabled = true;
  progress.value = 0;
  for (const url of urls.splice(0)) URL.revokeObjectURL(url);
  samples.replaceChildren();
  let model;
  try {
    reportEl.textContent = "Verifying the local voice and loading the FP32 graph...";
    const response = await fetch("/models/fp32/voices/am_onyx.bin");
    if (!response.ok) throw new Error("Local voice unavailable");
    const bytes = await response.arrayBuffer();
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))).map(x => x.toString(16).padStart(2, "0")).join("");
    if (bytes.byteLength !== 522240 || hash !== expectedVoiceHash) throw new Error("Voice failed verification");
    const style = new Float32Array(bytes);
    if (!style.every(Number.isFinite)) throw new Error("Invalid voice");
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    env.localModelPath = "/models/";
    env.useBrowserCache = false;
    env.useFSCache = false;
    env.backends.onnx.wasm.wasmPaths = "/ort/";
    env.backends.onnx.wasm.numThreads = 1;
    env.backends.onnx.wasm.proxy = false;
    const loadStart = performance.now();
    model = await StyleTextToSpeech2Model.from_pretrained("fp32", { dtype: "fp32", device: "wasm", local_files_only: true });
    const tokenizer = await AutoTokenizer.from_pretrained("fp32", { local_files_only: true });
    const tts = new KokoroTTS(model, tokenizer);
    tts.generate_from_ids = async (ids, options) => {
      const count = ids.dims.at(-1);
      if (options.voice !== "am_onyx" || count < 3 || count >= 512) throw new Error("Unexpected voice or truncated input");
      const offset = (count - 2) * 256;
      const { waveform } = await model({
        input_ids: ids,
        style: new Tensor("float32", style.slice(offset, offset + 256), [1, 256]),
        speed: new Tensor("float32", [options.speed], [1]),
      });
      if (!(waveform.data instanceof Float32Array)) throw new Error("Unexpected output dtype");
      return new RawAudio(waveform.data, 24000);
    };
    const report = { precision: "fp32", voice: "am_onyx", device: "wasm", threads: 1, loadMs: performance.now() - loadStart, passages: [] };
    for (const [id, text] of passages) {
      reportEl.textContent = "Generating " + id;
      const start = performance.now();
      const audio = await tts.generate(text, { voice: "am_onyx", speed: 1 });
      const elapsedMs = performance.now() - start;
      let sum = 0, peak = 0;
      for (const sample of audio.audio) {
        if (!Number.isFinite(sample)) throw new Error("Non-finite sample");
        sum += sample * sample;
        peak = Math.max(peak, Math.abs(sample));
      }
      const seconds = audio.audio.length / audio.sampling_rate;
      const rms = Math.sqrt(sum / audio.audio.length);
      if (audio.sampling_rate !== 24000 || seconds < .3 || seconds > 60 || !(rms > .0001)) throw new Error("Invalid or silent audio");
      const url = URL.createObjectURL(audio.toBlob());
      urls.push(url);
      const element = document.createElement("audio");
      element.controls = true;
      element.src = url;
      element.setAttribute("aria-label", id);
      samples.append(element);
      report.passages.push({ id, elapsedMs, seconds, realTimeFactor: seconds * 1000 / elapsedMs, rms, peak });
      progress.value++;
    }
    reportEl.textContent = JSON.stringify(report, null, 2);
    return report;
  } catch (error) {
    reportEl.textContent = String(error);
    throw error;
  } finally {
    try { await model?.dispose(); }
    finally { running = false; button.disabled = false; }
  }
}

window.runKokoroExperiment = run;
button.addEventListener("click", () => { void run().catch(console.error); });
