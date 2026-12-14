import { describe, expect, it, vi } from "vitest";
import { probeKokoroRuntime } from "./KokoroRuntimeProbe";

describe("local inference host probe", () => {
  it("executes a real minimal WASM module", async () => {
    const progress = vi.fn();
    expect(await probeKokoroRuntime(undefined, WebAssembly, progress)).toEqual({
      wasm: "passed",
      webgpu: "unavailable",
    });
    expect(progress.mock.calls).toEqual([[1], [2]]);
  });

  it("reports an adapter and releases its device", async () => {
    const destroy = vi.fn();
    const requestDevice = vi.fn().mockResolvedValue({ destroy });
    const gpu = {
      requestAdapter: vi.fn().mockResolvedValue({
        limits: {
          maxBufferSize: 256 * 1024 * 1024,
          maxStorageBufferBindingSize: 128 * 1024 * 1024,
        },
        features: new Set(["shader-f16"]),
        requestDevice,
      }),
    };
    expect(await probeKokoroRuntime(gpu, undefined)).toEqual({
      wasm: "unavailable",
      webgpu: "device created",
      maxBufferSize: 256 * 1024 * 1024,
      maxStorageBufferBindingSize: 128 * 1024 * 1024,
      shaderF16: true,
    });
    expect(destroy).toHaveBeenCalledOnce();
    requestDevice.mockRejectedValue(new Error("Private host failure"));
    expect((await probeKokoroRuntime(gpu, undefined)).webgpu).toBe("failed");
  });

  it("distinguishes missing adapters from failed requests", async () => {
    const requestAdapter = vi.fn().mockResolvedValue(null);
    expect(
      (await probeKokoroRuntime({ requestAdapter }, undefined)).webgpu,
    ).toBe("no adapter");
    requestAdapter.mockRejectedValue(new Error("Unavailable"));
    expect(
      (await probeKokoroRuntime({ requestAdapter }, undefined)).webgpu,
    ).toBe("failed");
  });
});
