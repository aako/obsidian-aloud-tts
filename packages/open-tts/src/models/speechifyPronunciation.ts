/** Speechify-only plain-text pronunciation substitutions, applied once. */
export interface PronunciationRule {
  word: string;
  spoken: string;
}

export function parseSpeechifyPronunciations(
  source: string,
): PronunciationRule[] {
  if (source.length > 20000) throw new Error("Dictionary is too long.");
  const rules: PronunciationRule[] = [];
  const seen = new Set<string>();
  for (const [index, line] of source.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const separator = line.indexOf("=");
    const word = line.slice(0, separator).trim();
    const spoken = line.slice(separator + 1).trim();
    if (
      separator < 1 ||
      !word ||
      !spoken ||
      word.length > 200 ||
      spoken.length > 200 ||
      /[<>]/.test(word + spoken)
    )
      throw new Error(
        `Invalid pronunciation on line ${index + 1}. Use word = spoken text.`,
      );
    const key = word.toLowerCase();
    if (seen.has(key))
      throw new Error(`Duplicate pronunciation on line ${index + 1}.`);
    seen.add(key);
    rules.push({ word, spoken });
  }
  return rules;
}

export function speechifySpokenText(text: string, source?: string): string {
  if (!source?.trim()) return text;
  const rules = parseSpeechifyPronunciations(source);
  if (!rules.length) return text;
  // Longest phrase first. Literal whole-word matching; no cascading replacements.
  rules.sort((a, b) => b.word.length - a.word.length);
  const byWord = new Map(
    rules.map(({ word, spoken }) => [word.toLowerCase(), spoken]),
  );
  const alternatives = rules
    .map(({ word }) => word.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&"))
    .join("|");
  const pattern = new RegExp(
    "(^|[^\\p{L}\\p{M}\\p{N}_])(" +
      alternatives +
      ")(?![\\p{L}\\p{M}\\p{N}_])",
    "giu",
  );
  return text.replace(
    pattern,
    (_match, prefix: string, word: string) =>
      prefix + (byWord.get(word.toLowerCase()) ?? word),
  );
}
