// Isolated runtime experiment. No changes to the Aloud provider registry.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { env, StyleTextToSpeech2Model, AutoTokenizer, Tensor, RawAudio } from "@huggingface/transformers";
import { KokoroTTS } from "kokoro-js";

const here = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(await readFile(resolve(here, "../../packages/obsidian/src/kokoro-assets.json"), "utf8"));
const passages = [
  ["chapter", "Chapter One. The Arrival."],
  ["narration", "The room was quiet. Beyond the window, the city was beginning to wake."],
  ["dialogue", "“Are you coming?” she asked. He hesitated. “Not yet.”"],
  ["numbers", "In 1927, the journey cost three dollars and fifty cents."],
];

async function checkAsset(folder, asset) {
  const path = join(folder, asset.path);
  const hash = createHash("sha256");
  let size = 0;
  for await (const block of createReadStream(path)) {
    size += block.length;
    hash.update(block);
  }
  if (size !== asset.size || hash.digest("hex") !== asset.sha256)
    throw new Error("Unverified asset: " + asset.path);
}

async function main() {
  const [folderArg, outputArg, precision = "fp32", voice = "am_onyx"] = process.argv.slice(2);
  if (!folderArg || !outputArg || !Object.hasOwn(manifest.weights, precision) || !Object.hasOwn(manifest.voices, voice))
    throw new Error("Usage: node inference.mjs MODEL_FOLDER OUTPUT_FOLDER [fp32|fp16|q8] [am_onyx|am_michael]");
  const folder = resolve(folderArg);
  const output = resolve(outputArg);
  await mkdir(output, { recursive: true });
  console.log("[1/4] Verifying exact weight and voice");
  await checkAsset(folder, manifest.weights[precision]);
  await checkAsset(folder, manifest.voices[voice]);
  const voiceBytes = await readFile(join(folder, manifest.voices[voice].path));
  const style = new Float32Array(voiceBytes.buffer.slice(voiceBytes.byteOffset, voiceBytes.byteOffset + voiceBytes.byteLength));
  if (style.length !== 510 * 256 || !style.every(Number.isFinite))
    throw new Error("Invalid voice style");
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.useFSCache = false;
  env.useBrowserCache = false;
  // Any JS fetch attempted after this boundary is an experiment failure.
  globalThis.fetch = async () => { throw new Error("Network fetch blocked during local inference"); };
  console.log("[2/4] Loading selected ONNX graph and tokenizer on CPU");
  const loadStart = performance.now();
  const model = await StyleTextToSpeech2Model.from_pretrained(folder, {
    dtype: precision, device: "cpu", local_files_only: true,
  });
  try {
    const tokenizer = await AutoTokenizer.from_pretrained(folder, { local_files_only: true });
    const tts = new KokoroTTS(model, tokenizer);
    // Upstream KokoroJS generate() supplies phonemization/tokenization.
    // Bind the already verified selected voice rather than its default voice loader.
    // Forward input convention follows Apache-2.0 KokoroJS generate_from_ids.
    tts.generate_from_ids = async (ids, options) => {
      const tokens = ids.dims.at(-1);
      if (options.voice !== voice || tokens < 3 || tokens >= 512)
        throw new Error("Unexpected voice or truncated/invalid input");
      const offset = (tokens - 2) * 256;
      const inputs = {
        input_ids: ids,
        style: new Tensor("float32", style.slice(offset, offset + 256), [1, 256]),
        speed: new Tensor("float32", [options.speed], [1]),
      };
      const { waveform } = await model(inputs);
      if (!(waveform.data instanceof Float32Array)) throw new Error("Unexpected output dtype");
      return new RawAudio(waveform.data, 24000);
    };
    const loadMs = performance.now() - loadStart;
    const report = { precision, voice, device: "cpu", revision: manifest.revision, loadMs, passages: [] };
    console.log("[3/4] Synthesizing fixed listening passages");
    for (const [index, [id, text]] of passages.entries()) {
      console.log(`  [${index + 1}/${passages.length}] ${id}`);
      const start = performance.now();
      const audio = await tts.generate(text, { voice, speed: 1 });
      const elapsedMs = performance.now() - start;
      let square = 0, peak = 0;
      for (const sample of audio.audio) {
        if (!Number.isFinite(sample)) throw new Error("Non-finite audio sample");
        square += sample * sample;
        peak = Math.max(peak, Math.abs(sample));
      }
      const seconds = audio.audio.length / audio.sampling_rate;
      const rms = Math.sqrt(square / audio.audio.length);
      if (audio.sampling_rate !== 24000 || seconds < 0.3 || seconds > 60 || !(rms > 0.0001))
        throw new Error("Invalid or silent audio");
      await writeFile(join(output, id + ".wav"), Buffer.from(audio.toWav()));
      report.passages.push({ id, text, elapsedMs, seconds, realTimeFactor: seconds * 1000 / elapsedMs, rms, peak, rssBytes: process.memoryUsage().rss });
    }
    console.log("[4/4] Writing benchmark report");
    await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await model.dispose();
  }
}

await main();
