import type { DataAdapter } from "obsidian";
import { audioDigest } from "./PreparedAudioCache";

export const KOKORO_ROOT = "_Aloud Models/Kokoro";
export type KokoroPrecision = "fp32" | "fp16" | "q8";
export const DEFAULT_KOKORO_PRECISION: KokoroPrecision = "fp32";
export const KOKORO_REPOSITORY = "onnx-community/Kokoro-82M-v1.0-ONNX";
export const KOKORO_REVISION = "468588286ebb2dd77c25b9771e5d165896538cce";

export interface ModelAsset {
  path: string;
  size: number;
  sha256: string;
}

const AUDITION_VOICE: ModelAsset = {
  path: "voices/am_michael.bin",
  size: 522240,
  sha256: "1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1",
};

export interface KokoroInstallation {
  precision: KokoroPrecision;
  folder: string;
  assets: readonly ModelAsset[];
}

/** Each selection resolves exactly one weight. Never substitute a variant. */
export function kokoroInstallation(
  precision: KokoroPrecision,
): KokoroInstallation {
  let weight: ModelAsset;
  switch (precision) {
    case "fp32":
      weight = {
        path: "onnx/model.onnx",
        size: 325532232,
        sha256:
          "8fbea51ea711f2af382e88c833d9e288c6dc82ce5e98421ea61c058ce21a34cb",
      };
      break;
    case "fp16":
      weight = {
        path: "onnx/model_fp16.onnx",
        size: 163234740,
        sha256:
          "ba4527a874b42b21e35f468c10d326fdff3c7fc8cac1f85e9eb6c0dfc35c334a",
      };
      break;
    case "q8":
      weight = {
        path: "onnx/model_quantized.onnx",
        size: 92361116,
        sha256:
          "fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478",
      };
      break;
    default:
      throw new Error("Unsupported Kokoro precision.");
  }
  return {
    precision,
    folder: `${KOKORO_ROOT}/v1.0-${precision}`,
    assets: [weight, { ...AUDITION_VOICE }],
  };
}

export type AssetStatus = "missing" | "unavailable" | "invalid" | "verified";

type ModelReader = Pick<DataAdapter, "exists" | "readBinary"> &
  Partial<Pick<DataAdapter, "stat">>;

export type ModelAssetRead =
  | { status: "verified"; bytes: ArrayBuffer }
  | { status: Exclude<AssetStatus, "verified"> };

/** Verify the same buffer the runtime will consume; avoid a second model read. */
export async function readVerifiedModelAsset(
  adapter: ModelReader,
  folder: string,
  asset: ModelAsset,
): Promise<ModelAssetRead> {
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
    if (!(await adapter.exists(path))) return { status: "missing" };
    // A known nonzero wrong size is enough to reject before allocating the
    // full weight. A placeholder may report zero, so let the adapter read it.
    const stat = await adapter.stat?.(path);
    if (stat?.type === "folder") return { status: "invalid" };
    if (stat && stat.size > 0 && stat.size !== asset.size)
      return { status: "invalid" };
    const bytes = await adapter.readBinary(path);
    if (
      bytes.byteLength !== asset.size ||
      (await audioDigest(bytes)) !== asset.sha256
    )
      return { status: "invalid" };
    return { status: "verified", bytes };
  } catch {
    return { status: "unavailable" };
  }
}

/** Read-only inspection discards the verified buffer after checking it. */
export async function verifyModelAsset(
  adapter: ModelReader,
  folder: string,
  asset: ModelAsset,
): Promise<AssetStatus> {
  return (await readVerifiedModelAsset(adapter, folder, asset)).status;
}
