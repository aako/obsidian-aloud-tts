import type { DataAdapter } from "obsidian";
import { audioDigest } from "./PreparedAudioCache";

import manifest from "./kokoro-assets.json";

export const KOKORO_ROOT = manifest.root;
export type KokoroPrecision = keyof typeof manifest.weights;
export type KokoroVoice = keyof typeof manifest.voices;
export const DEFAULT_KOKORO_PRECISION: KokoroPrecision = "fp32";
export const DEFAULT_KOKORO_VOICE: KokoroVoice = "am_michael";
export const KOKORO_REPOSITORY = manifest.repository;
export const KOKORO_REVISION = manifest.revision;

export interface ModelAsset {
  path: string;
  size: number;
  sha256: string;
}

export interface KokoroInstallation {
  precision: KokoroPrecision;
  folder: string;
  assets: readonly ModelAsset[];
}

/** Each selection resolves exactly one weight and voice. No substitution. */
export function kokoroInstallation(
  precision: KokoroPrecision,
  voice: KokoroVoice = DEFAULT_KOKORO_VOICE,
): KokoroInstallation {
  if (!Object.prototype.hasOwnProperty.call(manifest.weights, precision))
    throw new Error("Unsupported Kokoro precision.");
  if (!Object.prototype.hasOwnProperty.call(manifest.voices, voice))
    throw new Error("Unsupported Kokoro voice.");
  return {
    precision,
    folder: `${KOKORO_ROOT}/v1.0-${precision}`,
    assets: [{ ...manifest.weights[precision] }, { ...manifest.voices[voice] }],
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
