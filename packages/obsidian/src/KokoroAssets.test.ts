import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyModelAsset } from "./KokoroAssets";

const asset = {
  path: "model.bin",
  size: 3,
  sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
};

describe("model asset verification", () => {
  beforeEach(() => vi.stubGlobal("crypto", webcrypto));
  afterEach(() => vi.unstubAllGlobals());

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

  it("rejects unsafe asset references before any filesystem access", async () => {
    const adapter = { exists: vi.fn(), readBinary: vi.fn() };
    await expect(
      verifyModelAsset(adapter, "Models", { ...asset, path: "../secret" }),
    ).rejects.toThrow("Invalid model asset reference");
    await expect(verifyModelAsset(adapter, "/Models", asset)).rejects.toThrow();
    expect(adapter.exists).not.toHaveBeenCalled();
  });
});
