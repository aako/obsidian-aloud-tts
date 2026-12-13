import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_KOKORO_PRECISION,
  kokoroInstallation,
  readVerifiedModelAsset,
  verifyModelAsset,
} from "./KokoroAssets";

const asset = {
  path: "model.bin",
  size: 3,
  sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
};

describe("model asset verification", () => {
  beforeEach(() => vi.stubGlobal("crypto", webcrypto));
  afterEach(() => vi.unstubAllGlobals());

  it("defaults to FP32 and selects exactly one isolated weight", () => {
    const fp32 = kokoroInstallation(DEFAULT_KOKORO_PRECISION);
    const q8 = kokoroInstallation("q8");
    const fp16 = kokoroInstallation("fp16");
    expect(fp32.precision).toBe("fp32");
    expect(fp32.folder).toBe("_Aloud Models/Kokoro/v1.0-fp32");
    expect(fp32.assets.map((item) => item.path)).toEqual([
      "onnx/model.onnx",
      "voices/am_michael.bin",
    ]);
    expect(fp32.assets[0].size).toBe(325532232);
    expect(q8.folder).toBe("_Aloud Models/Kokoro/v1.0-q8");
    expect(q8.assets[0].path).toBe("onnx/model_quantized.onnx");
    expect(q8.assets[0].sha256).not.toBe(fp32.assets[0].sha256);
    expect(fp16.folder).toBe("_Aloud Models/Kokoro/v1.0-fp16");
    expect(fp16.assets[0].path).toBe("onnx/model_fp16.onnx");
    expect(fp16.assets[0].size).toBe(163234740);
    expect(() => kokoroInstallation("invalid" as "fp32")).toThrow();
  });

  it("selects the audition voice independently of model precision", () => {
    const michael = kokoroInstallation("fp32", "am_michael");
    const onyx = kokoroInstallation("fp32", "am_onyx");
    expect(onyx.assets[0]).toEqual(michael.assets[0]);
    expect(onyx.assets[1].path).toBe("voices/am_onyx.bin");
    expect(onyx.assets[1].sha256).not.toBe(michael.assets[1].sha256);
    expect(() => kokoroInstallation("fp32", "invalid" as "am_onyx")).toThrow();
  });

  it("returns only the same verified buffer for future inference", async () => {
    const bytes = new TextEncoder().encode("abc").buffer;
    const adapter = {
      exists: vi.fn().mockResolvedValue(true),
      readBinary: vi.fn().mockResolvedValue(bytes),
    };
    const result = await readVerifiedModelAsset(adapter, "Models", asset);
    expect(result.status).toBe("verified");
    if (result.status === "verified") expect(result.bytes).toBe(bytes);
    expect(adapter.readBinary).toHaveBeenCalledOnce();
    adapter.readBinary.mockResolvedValue(new ArrayBuffer(3));
    expect(await readVerifiedModelAsset(adapter, "Models", asset)).toEqual({
      status: "invalid",
    });
  });

  it("checks the exact expected bytes", async () => {
    const adapter = {
      exists: vi.fn().mockResolvedValue(true),
      readBinary: vi
        .fn()
        .mockResolvedValue(new TextEncoder().encode("abc").buffer),
    };
    expect(await verifyModelAsset(adapter, "Models", asset)).toBe("verified");
    expect(adapter.readBinary).toHaveBeenCalledWith("Models/model.bin");
    adapter.readBinary.mockResolvedValue(
      new TextEncoder().encode("xyz").buffer,
    );
    expect(await verifyModelAsset(adapter, "Models", asset)).toBe("invalid");
    adapter.readBinary.mockResolvedValue(new ArrayBuffer(1));
    expect(await verifyModelAsset(adapter, "Models", asset)).toBe("invalid");
  });

  it("distinguishes missing from unreadable assets", async () => {
    const adapter = {
      exists: vi.fn().mockResolvedValue(false),
      readBinary: vi.fn().mockRejectedValue(new Error("Unavailable")),
    };
    expect(await verifyModelAsset(adapter, "Models", asset)).toBe("missing");
    expect(adapter.readBinary).not.toHaveBeenCalled();
    adapter.exists.mockResolvedValue(true);
    expect(await verifyModelAsset(adapter, "Models", asset)).toBe(
      "unavailable",
    );
  });

  it("rejects a known wrong size before reading a large buffer", async () => {
    const adapter = {
      exists: vi.fn().mockResolvedValue(true),
      stat: vi.fn().mockResolvedValue({ type: "file", size: 2 }),
      readBinary: vi
        .fn()
        .mockResolvedValue(new TextEncoder().encode("abc").buffer),
    };
    expect(await verifyModelAsset(adapter, "Models", asset)).toBe("invalid");
    expect(adapter.readBinary).not.toHaveBeenCalled();
    adapter.stat.mockResolvedValue({ type: "file", size: 0 });
    expect(await verifyModelAsset(adapter, "Models", asset)).toBe("verified");
    expect(adapter.readBinary).toHaveBeenCalledOnce();
  });

  it("rejects unsafe asset references before any filesystem access", async () => {
    const adapter = { exists: vi.fn(), readBinary: vi.fn() };
    await expect(
      verifyModelAsset(adapter, "Models", { ...asset, path: "../secret" }),
    ).rejects.toThrow("Invalid model asset reference");
    await expect(verifyModelAsset(adapter, "/Models", asset)).rejects.toThrow();
    expect(adapter.exists).not.toHaveBeenCalled();
  });
});
