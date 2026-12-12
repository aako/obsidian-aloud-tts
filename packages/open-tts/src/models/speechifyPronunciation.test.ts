import { describe, expect, it } from "vitest";
import { hashAudioInputs, memoryStorage } from "../player/AudioCache";
import { DEFAULT_SETTINGS } from "../player/TTSPluginSettings";
import { speechifyTextToSpeech } from "./speechify";
import {
  normalizeEnglishIpa,
  parseSpeechifyPronunciations,
  speechifyNativePronunciations,
  speechifyRequestPlan,
  speechifySpokenText,
} from "./speechifyPronunciation";

describe("Speechify pronunciation substitutions", () => {
  it("matches whole words and longer phrases without cascading", () => {
    const rules = "name = corrected\nfull name = phrase\ncorrected = other";
    expect(speechifySpokenText("Name, names, full name; name.", rules)).toBe(
      "corrected, names, phrase; corrected.",
    );
  });

  it("matches Unicode boundaries and literal punctuation", () => {
    expect(
      speechifySpokenText(
        "Élan, élané, C++!",
        "élan = e lan\nC++ = C plus plus",
      ),
    ).toBe("e lan, élané, C plus plus!");
  });

  it("rejects invalid and duplicate rules", () => {
    expect(() => parseSpeechifyPronunciations("word")).toThrow();
    expect(() => parseSpeechifyPronunciations("word = ")).toThrow();
    expect(() => parseSpeechifyPronunciations("word = a\nWord = b")).toThrow();
    expect(() => parseSpeechifyPronunciations("word = <tag>")).toThrow();
  });

  it("preserves unaffected cache keys and changes only the corrected audio", async () => {
    const original = speechifyTextToSpeech.convertToOptions(DEFAULT_SETTINGS);
    const corrected = speechifyTextToSpeech.convertToOptions({
      ...DEFAULT_SETTINGS,
      speechifyPronunciations: "name = corrected",
    });
    expect(hashAudioInputs("Other sentence.", corrected, "mp3")).toBe(
      hashAudioInputs("Other sentence.", original, "mp3"),
    );
    expect(hashAudioInputs("The name.", corrected, "mp3")).not.toBe(
      hashAudioInputs("The name.", original, "mp3"),
    );
    const storage = memoryStorage();
    const audio = { format: "mp3" as const, data: new ArrayBuffer(1) };
    await storage.saveAudio("The name.", original, audio);
    await storage.saveAudio("Other sentence.", original, audio);
    expect(await storage.getAudio("The name.", corrected, "mp3")).toBeNull();
    expect(await storage.getAudio("Other sentence.", corrected, "mp3")).toBe(
      audio,
    );
    await storage.saveAudio("The name.", corrected, audio);
    expect(await storage.getAudio("The name.", original, "mp3")).toBe(audio);
  });
});

describe("Native Speechify pronunciation rules", () => {
  it("normalizes compact and separated English IPA", () => {
    expect(normalizeEnglishIpa("/əˈlaʊd/")).toBe("ə l ˈaʊ d");
    expect(normalizeEnglishIpa("w ˈɪ n")).toBe("w ˈɪ n");
    expect(normalizeEnglishIpa("/d͡ʒɪg/")).toBe("dʒ ɪ ɡ");
    expect(() => normalizeEnglishIpa("")).toThrow();
    expect(() => normalizeEnglishIpa("w ˈ")).toThrow();
    expect(() => normalizeEnglishIpa("ʈ")).toThrow();
  });

  it("keeps legacy spelling and native phonetic rules separate", () => {
    const rules = "SQL = sequel\nname = ipa: /wɪn/\nABC = alias: letters";
    const input = speechifySpokenText("Name and SQL.", rules);
    expect(input).toBe("Name and sequel.");
    expect(speechifyNativePronunciations(input, rules)).toEqual([
      { text: "name", ipa: "w ɪ n" },
    ]);
    expect(speechifyNativePronunciations("ABC", rules)).toEqual([
      { text: "ABC", alias: "letters" },
    ]);
    expect(speechifyNativePronunciations("Unrelated.", rules)).toEqual([]);
  });

  it("keeps unchanged and previously spelled audio identities intact", () => {
    const previous = speechifyTextToSpeech.convertToOptions({
      ...DEFAULT_SETTINGS,
      speechifyModel: "simba-3.5",
      speechifyPronunciations: "SQL = sequel",
    });
    const corrected = {
      ...previous,
      speechifyPronunciations: "SQL = sequel\nname = ipa: /wɪn/",
    };
    for (const text of ["SQL report.", "Other sentence."]) {
      expect(hashAudioInputs(text, corrected, "mp3")).toBe(
        hashAudioInputs(text, previous, "mp3"),
      );
    }
    expect(hashAudioInputs("The name.", corrected, "mp3")).not.toBe(
      hashAudioInputs("The name.", previous, "mp3"),
    );
    expect(
      hashAudioInputs(
        "The name.",
        {
          ...corrected,
          speechifyPronunciations: "name = ipa: w ɪ n\nSQL = sequel",
        },
        "mp3",
      ),
    ).toBe(hashAudioInputs("The name.", corrected, "mp3"));
  });
});

describe("Per-chunk Speechify model routing", () => {
  const source = "name = ipa: /wɪn/\nSQL = alias: sequel";

  it("promotes a matching word, including possessives, not a substring", () => {
    expect(
      speechifyRequestPlan("The Name's report.", "simba-3.2", source),
    ).toEqual({
      input: "The Name's report.",
      model: "simba-3.5",
      pronunciations: [{ text: "name", ipa: "w ɪ n" }],
    });
    expect(speechifyRequestPlan("The names.", "simba-3.2", source)).toEqual({
      input: "The names.",
      model: "simba-3.2",
      pronunciations: [],
    });
    expect(speechifyRequestPlan("SQL.", "simba-3.2", source)).toEqual({
      input: "sequel.",
      model: "simba-3.2",
      pronunciations: [],
    });
  });

  it("retains old 3.2 chunks and keys promoted chunks by the actual model", () => {
    const base = speechifyTextToSpeech.convertToOptions({
      ...DEFAULT_SETTINGS,
      speechifyModel: "simba-3.2",
    });
    const hybrid = { ...base, speechifyPronunciations: source };
    expect(hashAudioInputs("The names.", hybrid, "mp3")).toBe(
      hashAudioInputs("The names.", base, "mp3"),
    );
    expect(hashAudioInputs("SQL.", hybrid, "mp3")).toBe(
      hashAudioInputs("sequel.", base, "mp3"),
    );
    expect(hashAudioInputs("The name.", hybrid, "mp3")).not.toBe(
      hashAudioInputs("The name.", base, "mp3"),
    );
    expect(hashAudioInputs("The name.", hybrid, "mp3")).toBe(
      hashAudioInputs("The name.", { ...hybrid, model: "simba-3.5" }, "mp3"),
    );
  });
});

describe("Explicit Speechify language overrides", () => {
  const text = "Lacan discusses jouissance in this passage.";
  const rules = "Lacan = lang: fr-FR\njouissance = lang: fr-fr";

  it("routes the matching chunk exactly like multilingual audition 06", () => {
    expect(speechifyRequestPlan(text, "simba-3.2", rules)).toEqual({
      input: text,
      model: "simba-3.5",
      pronunciations: [],
      language: "fr-FR",
    });
    expect(
      speechifyRequestPlan("Lacanian theory.", "simba-3.2", rules),
    ).toEqual({
      input: "Lacanian theory.",
      model: "simba-3.2",
      pronunciations: [],
    });
  });

  it("preserves ordinary chunk identities and separates language variants", () => {
    const base = speechifyTextToSpeech.convertToOptions({
      ...DEFAULT_SETTINGS,
      speechifyModel: "simba-3.2",
    });
    const french = { ...base, speechifyPronunciations: rules };
    const german = {
      ...base,
      speechifyPronunciations: "Lacan = lang: de-DE",
    };
    expect(hashAudioInputs("Another sentence.", french, "mp3")).toBe(
      hashAudioInputs("Another sentence.", base, "mp3"),
    );
    expect(hashAudioInputs(text, french, "mp3")).not.toBe(
      hashAudioInputs(text, base, "mp3"),
    );
    expect(hashAudioInputs(text, french, "mp3")).not.toBe(
      hashAudioInputs(text, german, "mp3"),
    );
    expect(hashAudioInputs(text, french, "mp3")).toBe(
      hashAudioInputs(
        text,
        { ...base, speechifyPronunciations: "Lacan = lang: fr-FR" },
        "mp3",
      ),
    );
  });

  it("rejects invalid languages and incompatible per-chunk instructions", () => {
    expect(() => parseSpeechifyPronunciations("word = lang: invalid")).toThrow(
      "supported language code",
    );
    expect(() =>
      speechifyRequestPlan(
        text,
        "simba-3.2",
        "Lacan = lang: de-DE\njouissance = lang: fr-FR",
      ),
    ).toThrow("Conflicting language rules");
    expect(() =>
      speechifyRequestPlan(
        text,
        "simba-3.2",
        "Lacan = ipa: /l ə k ˈɑː n/\njouissance = lang: fr-FR",
      ),
    ).toThrow("English IPA cannot be combined");
  });
});

describe("Single dictionary render plan", () => {
  it("matches the public substitution and native helpers for mixed rules", () => {
    const dictionary =
      "SQL = alias: sequel\nname = ipa: /wɪn/\nLacan = lang: fr-FR\nreport = summary";
    for (const model of ["simba-3.2", "simba-3.5"]) {
      for (const text of [
        "SQL report.",
        "Name's report.",
        "Lacan's report.",
        "Unrelated.",
      ]) {
        const input = speechifySpokenText(
          text,
          dictionary,
          model !== "simba-3.5",
        );
        const pronunciations = speechifyNativePronunciations(
          input,
          dictionary,
          model === "simba-3.5",
        );
        const language = text.startsWith("Lacan") ? "fr-FR" : undefined;
        expect(speechifyRequestPlan(text, model, dictionary)).toEqual({
          input,
          model: pronunciations.length || language ? "simba-3.5" : model,
          pronunciations,
          ...(language ? { language } : {}),
        });
      }
    }
  });
});
