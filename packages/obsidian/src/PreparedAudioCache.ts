/** Existing prepared copies are retained until the user explicitly clears them. */
const PREPARED_FILE =
  /^prepared-v1-([a-f0-9]+)-[a-f0-9]{64}(?:-[a-f0-9]{64}\.mp3|\.json)(?:\.[a-f0-9-]+\.tmp)?$/;

export async function audioDigest(data: ArrayBuffer): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function preparedFileBelongsTo(
  name: string,
  jobs?: ReadonlySet<string>,
): boolean {
  const match = PREPARED_FILE.exec(name);
  return !!match && (!jobs || jobs.has(match[1]));
}
