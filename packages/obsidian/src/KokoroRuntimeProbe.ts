/** Minimal host capability probe. Never loads a model or executes inference. */
export interface ProbeGPU {
  requestAdapter(): Promise<{
    limits: { maxBufferSize: number; maxStorageBufferBindingSize: number };
    features: { has(feature: string): boolean };
    requestDevice(): Promise<{ destroy(): void }>;
  } | null>;
}

export interface KokoroRuntimeReport {
  wasm: "unavailable" | "failed" | "passed";
  webgpu: "unavailable" | "no adapter" | "failed" | "device created";
  maxBufferSize?: number;
  maxStorageBufferBindingSize?: number;
  shaderF16?: boolean;
}

// A minimal WASM module exporting a function returning the integer 42.
const wasmProbe = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127, 3, 2, 1, 0, 7, 7, 1, 3,
  114, 117, 110, 0, 0, 10, 6, 1, 4, 0, 65, 42, 11,
]);

export async function probeKokoroRuntime(
  gpu: ProbeGPU | undefined,
  wasm: typeof WebAssembly | undefined,
  progress: (done: number) => void = () => {},
): Promise<KokoroRuntimeReport> {
  const report: KokoroRuntimeReport = {
    wasm: wasm ? "failed" : "unavailable",
    webgpu: gpu ? "failed" : "unavailable",
  };
  if (wasm) {
    try {
      const module = await wasm.instantiate(wasmProbe);
      const run = module.instance.exports.run;
      if (typeof run === "function" && run() === 42) report.wasm = "passed";
    } catch {
      // Only report capability, not host exception contents.
    }
  }
  progress(1);
  if (gpu) {
    try {
      const adapter = await gpu.requestAdapter();
      if (!adapter) {
        report.webgpu = "no adapter";
      } else {
        report.maxBufferSize = adapter.limits.maxBufferSize;
        report.maxStorageBufferBindingSize =
          adapter.limits.maxStorageBufferBindingSize;
        report.shaderF16 = adapter.features.has("shader-f16");
        const device = await adapter.requestDevice();
        device.destroy();
        report.webgpu = "device created";
      }
    } catch {
      report.webgpu = "failed";
    }
  }
  progress(2);
  return report;
}
