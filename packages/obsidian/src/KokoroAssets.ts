import type { DataAdapter } from "obsidian";
import { audioDigest } from "./PreparedAudioCache";

export const KOKORO_FOLDER = "_Aloud Models/Kokoro/v1.0-q8";
export const KOKORO_REPOSITORY = "onnx-community/Kokoro-82M-v1.0-ONNX";
export const KOKORO_REVISION = "468588286ebb2dd77c25b9771e5d165896538cce";

export interface ModelAsset {
  path: string;
  size: number;
  sha256: string;
}

/** Only the initial weight and audition voice, not a complete runtime manifest. */
export const KOKORO_ASSETS: readonly ModelAsset[] = [
  {
    path: "onnx/model_quantized.onnx",
    size: 92361116,
    sha256: "fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478",
  },
  {
    path: "voices/am_michael.bin",
    size: 522240,
    sha256: "1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1",
  },
];

export type AssetStatus = "missing" | "unavailable" | "invalid" | "verified";

/** Read exactly one known asset; no writes, inference, or network requests. */
export async function verifyModelAsset(
  adapter: Pick<DataAdapter, "exists" | "readBinary">,
  folder: string,
  asset: ModelAsset,
): Promise<AssetStatus> {
  if (
    !folder ||
    !asset.path ||
    [folder, asset.path].some(
      (path) =>
        /[\\:]/.test(path) ||
        path.split("/").some((part) => !part || part.startsWith(".")),
    ) ||
    !Number.isSafeInteger(asset.size) ||
    asset.size <= 0 ||
    !/^[a-f0-9]{64}$/.test(asset.sha256)
  )
    throw new Error("Invalid model asset reference.");
  const path = `${folder}/${asset.path}`;
  try {
    if (!(await adapter.exists(path))) return "missing";
    const bytes = await adapter.readBinary(path);
    if (bytes.byteLength !== asset.size) return "invalid";
    return (await audioDigest(bytes)) === asset.sha256 ? "verified" : "invalid";
  } catch {
    return "unavailable";
  }
}
