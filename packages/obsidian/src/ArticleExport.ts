import type { DataAdapter } from "obsidian";
import {
  type AudioData,
  type DecodedAudioData,
  assemblePreparedMp3,
  assembleConcatenatedMp3,
} from "open-tts";
import { cacheFolder, ensureFolder } from "./PersistentVaultCache";

/** Export requires verified cached inputs, never a synthesis provider. */
interface ExportPlan {
  count: number;
  read: (index: number) => Promise<AudioData | null>;
  decode: (data: ArrayBuffer) => Promise<DecodedAudioData>;
  verify: () => Promise<void>;
}

export function articleExportName(sourcePath: string): string {
  return (
    (sourcePath.split("/").pop() ?? "Article")
      .replace(/\.md$/i, "")
      .replace(/[^a-zA-Z0-9_-]/g, "-")
      .slice(0, 70) || "Article"
  );
}

export async function exportStandaloneMp3(
  adapter: DataAdapter,
  sourcePath: string,
  plan: ExportPlan,
  directory: string,
  reencode: boolean,
  progress: (done: number, total: number) => void,
  signal?: AbortSignal,
  download?: (bytes: ArrayBuffer, filename: string) => void,
): Promise<string> {
  const read = async (index: number): Promise<AudioData> => {
    signal?.throwIfAborted();
    const audio = await plan.read(index);
    if (!audio)
      throw new Error(
        "A verified cached audio chunk is unavailable. No synthesis was requested.",
      );
    return audio;
  };
  const report = (done: number, total: number): void => {
    signal?.throwIfAborted();
    progress(done, total);
  };
  const prepared = reencode
    ? await assemblePreparedMp3(plan.count, read, plan.decode, report)
    : await assembleConcatenatedMp3(plan.count, read, report);
  await plan.verify();
  signal?.throwIfAborted();
  const folder = cacheFolder(directory);
  const name = articleExportName(sourcePath);
  const filename = `${name}-${crypto.randomUUID()}.mp3`;
  if (download) {
    download(prepared.mp3, filename);
    return filename;
  }
  const target = `${folder}/${filename}`;
  return writeAudioExport(adapter, target, prepared.mp3, () =>
    signal?.throwIfAborted(),
  );
}

export async function writeAudioExport(
  adapter: DataAdapter,
  target: string,
  bytes: ArrayBuffer,
  check: () => void = () => undefined,
): Promise<string> {
  await ensureFolder(adapter, target.slice(0, target.lastIndexOf("/")));
  if (await adapter.exists(target))
    throw new Error("An export with this name already exists.");
  const temp = `${target}.${crypto.randomUUID()}.tmp`;
  try {
    check();
    await adapter.writeBinary(temp, bytes);
    if ((await adapter.stat(temp))?.size !== bytes.byteLength)
      throw new Error("Audio export write verification failed.");
    if (await adapter.exists(target))
      throw new Error("An export with this name already exists.");
    check();
    await adapter.rename(temp, target);
  } catch (error) {
    if (await adapter.exists(temp)) await adapter.remove(temp);
    throw error;
  }
  return target;
}
