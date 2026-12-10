/** Speechify-only pronunciation rules. Unprefixed aliases retain ios.55 semantics. */
export interface PronunciationRule {
  word: string;
  spoken: string;
  kind?: "ipa" | "alias" | "lang";
}

// Speechify's documented Simba 3.5 language inventory.
const languageCodes = new Set(
  "ar be bn bs my ca zh hr cs da nl en fi fr ka de el gu he hi hu id it ja kk ko la ms mr no fa pl pt ro ru sr sk sl es sv tl ta te th tr uk ur vi".split(
    " ",
  ),
);

function normalizeLanguage(value: string): string {
  const match = /^([a-z]{2})(?:-([a-z]{2}))?$/i.exec(value);
  if (!match || !languageCodes.has(match[1].toLowerCase()))
    throw new Error("Use a supported language code, such as fr-FR or de-DE.");
  return (
    match[1].toLowerCase() + (match[2] ? "-" + match[2].toUpperCase() : "")
  );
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
    const value = line.slice(separator + 1).trim();
    const native = /^(ipa|alias|lang):\s*/i.exec(value);
    const kind = native?.[1].toLowerCase() as PronunciationRule["kind"];
    const spoken = native ? value.slice(native[0].length).trim() : value;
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
    const key = word.normalize("NFC").toLowerCase();
    if (seen.has(key))
      throw new Error(`Duplicate pronunciation on line ${index + 1}.`);
    seen.add(key);
    if (kind) {
      if (
        Array.from(word).length > 64 ||
        /[\p{Cc}]/u.test(word + spoken) ||
        (kind === "ipa" && /\s/u.test(word)) ||
        (kind === "alias" && Array.from(spoken).length > 160)
      )
        throw new Error(`Invalid native pronunciation on line ${index + 1}.`);
      rules.push({
        word,
        spoken:
          kind === "ipa"
            ? normalizeEnglishIpa(spoken)
            : kind === "lang"
              ? normalizeLanguage(spoken)
              : spoken,
        kind,
      });
    } else {
      rules.push({ word, spoken });
    }
  }
  return rules;
}

export function speechifySpokenText(
  text: string,
  source?: string,
  substituteAliases = false,
): string {
  return substitutePronunciations(
    text,
    source?.trim() ? parseSpeechifyPronunciations(source) : [],
    substituteAliases,
  );
}

function substitutePronunciations(
  text: string,
  dictionary: readonly PronunciationRule[],
  substituteAliases: boolean,
): string {
  const rules = dictionary.filter(
    (rule) => !rule.kind || (substituteAliases && rule.kind === "alias"),
  );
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
    "(^|[^\\p{L}\\p{M}\\p{N}_])(" + alternatives + ")(?![\\p{L}\\p{M}\\p{N}_])",
    "giu",
  );
  return text.replace(
    pattern,
    (_match, prefix: string, word: string) =>
      prefix + (byWord.get(word.toLowerCase()) ?? word),
  );
}

/** The English phone inventory documented for Simba 3.5. Spaces disambiguate
 * adjacent phones; compact dictionary IPA is tokenized longest-first. */
const vowels =
  "i o u æ ɐ ɑ ɔ ə ɚ ɛ ɜ ɝ ɪ ʊ ʌ ᵻ iː oː uː æː ɑː ɔː ɛː ɜː ɪː aɪ aʊ eɪ iə oʊ ɔɪ".split(
    " ",
  );
const consonants =
  "b d f h j k l m n p r s t v w x z ð ŋ ɡ ɹ ɾ ʃ ʒ θ bː kː pː tː dʒ d̠ʒ tʃ tʃː t̠ʃ".split(
    " ",
  );
const primary =
  "aɪ aʊ eɪ i iə iː o oʊ oː u uː æ æː ɐ ɑ ɑː ɔ ɔː ə ɛ ɛː ɜː ɪ ʊ ʌ".split(" ");
const secondary = "aɪ aʊ eɪ i iː o oʊ oː u uː æ ɐ ɑ ɑː ɔ ə ɛ ɪ ʊ ʌ".split(" ");
const phones = [...vowels, ...consonants].sort((a, b) => b.length - a.length);

export function normalizeEnglishIpa(value: string): string {
  let input = value.trim().normalize("NFC");
  if (
    (input.startsWith("/") && input.endsWith("/")) ||
    (input.startsWith("[") && input.endsWith("]"))
  )
    input = input.slice(1, -1);
  input = input.replace(/g/g, "ɡ").replace(/:/g, "ː").replace(/[͜͡]/g, "");
  const result: string[] = [];
  let stress = "";
  for (let rest of input.split(/[\s|.]+/u)) {
    while (rest.length) {
      if (rest.startsWith("ˈ") || rest.startsWith("ˌ")) {
        if (stress) throw new Error("IPA has consecutive stress marks.");
        stress = rest[0];
        rest = rest.slice(1);
        continue;
      }
      const phone = phones.find(
        (candidate) =>
          rest.startsWith(candidate) &&
          (!stress ||
            !vowels.includes(candidate) ||
            (stress === "ˈ" ? primary : secondary).includes(candidate)),
      );
      if (!phone)
        throw new Error(
          `Unsupported English IPA phone near: ${rest.slice(0, 8)}`,
        );
      if (stress && vowels.includes(phone)) {
        result.push(stress + phone);
        stress = "";
      } else {
        result.push(phone);
      }
      rest = rest.slice(phone.length);
    }
  }
  if (stress || !result.length || result.length > 64)
    throw new Error(
      "IPA must contain 1–64 phones and no dangling stress mark.",
    );
  return result.join(" ");
}

export type SpeechifyNativePronunciation =
  | { text: string; ipa: string }
  | { text: string; alias: string };

function matchesRule(input: string, word: string): boolean {
  const escaped = word.normalize("NFC").replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
  return new RegExp(
    "(^|[^\\p{L}\\p{M}\\p{N}_])" + escaped + "(?![\\p{L}\\p{M}\\p{N}_])",
    "iu",
  ).test(input.normalize("NFC"));
}

/** Match complete words or phrases in normalized input. */
export function speechifyNativePronunciations(
  input: string,
  source?: string,
  includeAliases = true,
): SpeechifyNativePronunciation[] {
  return nativePronunciations(
    input,
    source?.trim() ? parseSpeechifyPronunciations(source) : [],
    includeAliases,
  );
}

function nativePronunciations(
  input: string,
  dictionary: readonly PronunciationRule[],
  includeAliases: boolean,
): SpeechifyNativePronunciation[] {
  const matches = dictionary
    .filter(
      (rule) =>
        (rule.kind === "ipa" || (includeAliases && rule.kind === "alias")) &&
        matchesRule(input, rule.word),
    )
    .sort((a, b) => (a.word < b.word ? -1 : a.word > b.word ? 1 : 0));
  if (matches.length > 200)
    throw new Error("Speechify accepts at most 200 native rules per request.");
  return matches.map(({ word, spoken, kind }) =>
    kind === "ipa"
      ? { text: word, ipa: spoken }
      : { text: word, alias: spoken },
  );
}

/** One plan for synthesis, cache identity, billing estimates and recovery.
 * Keep the configured English model for ordinary chunks. Promote only chunks
 * with matching IPA or language instructions. On older models, aliases are ordinary text
 * substitutions, never a reason to switch models.
 */
export function speechifyRequestPlan(
  text: string,
  model: string,
  source?: string,
): {
  input: string;
  model: string;
  pronunciations: SpeechifyNativePronunciation[];
  language?: string;
} {
  if (!source?.trim()) return { input: text, model, pronunciations: [] };
  const dictionary = parseSpeechifyPronunciations(source);
  const nativeAliases = model === "simba-3.5";
  const input = substitutePronunciations(text, dictionary, !nativeAliases);
  const pronunciations = nativePronunciations(input, dictionary, nativeAliases);
  const languages = new Set(
    dictionary
      .filter((rule) => rule.kind === "lang" && matchesRule(input, rule.word))
      .map((rule) => rule.spoken),
  );
  if (languages.size > 1)
    throw new Error("Conflicting language rules in one audio chunk.");
  const language = languages.values().next().value;
  if (
    language &&
    language.split("-")[0] !== "en" &&
    pronunciations.some((rule) => "ipa" in rule)
  )
    throw new Error(
      "English IPA cannot be combined with a non-English language override in the same chunk. Use language rules for both words.",
    );
  return {
    input,
    model: pronunciations.length || language ? "simba-3.5" : model,
    pronunciations,
    ...(language ? { language } : {}),
  };
}
