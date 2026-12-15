import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, voiceHash } from "../player/TTSPluginSettings";
import {
  listSpeechifyVoices,
  speechifySynthesize,
  speechifyRequestGate,
  speechifyTextToSpeech,
  configureSpeechifyTransport,
  type SpeechifyHttpRequest,
  type SpeechifyHttpResponse,
} from "./speechify";

const settings = {
  ...DEFAULT_SETTINGS,
  speechifyApiKey: "test-only-key",
  speechifyVoice: "geffen_32",
  speechifyModel: "simba-3.2" as const,
  speechifyMonthlyBudget: 1000,
};
const options = speechifyTextToSpeech.convertToOptions(settings);

beforeEach(() => {
  vi.restoreAllMocks();
  configureSpeechifyTransport();
  speechifyRequestGate.initialize(
    {
      month: new Date().toISOString().slice(0, 7),
      characters: 0,
      starts: [],
      blockedUntil: 0,
    },
    async () => undefined,
  );
});

describe("Speechify streaming", () => {
  it("sends an explicit French locale only when a language rule matches", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: { get: () => "audio/mpeg" },
      json: async () => ({ audio_format: "mp3", audio_data: "//uQAQ==" }),
    } as unknown as Response);
    const queued = speechifyTextToSpeech.convertToOptions({
      ...settings,
      speechifyPronunciations: "Lacan = lang: fr-FR",
    });
    const input = "Lacan discusses jouissance in this passage.";
    await speechifySynthesize(input, queued, settings);
    const body = JSON.parse(
      String((fetchSpy.mock.calls[0][1] as RequestInit).body),
    );
    expect(body).toEqual({
      input,
      voice_id: "geffen_32",
      model: "simba-3.5",
      language: "fr-FR",
      audio_format: "mp3",
      output_format: "mp3_24000_64",
    });
    await speechifySynthesize("Another sentence.", queued, settings);
    const next = JSON.parse(
      String((fetchSpy.mock.calls[1][1] as RequestInit).body),
    );
    expect(next.model).toBe("simba-3.2");
    expect(next).not.toHaveProperty("language");
    expect(speechifyRequestGate.used).toBe(
      input.length + "Another sentence.".length,
    );
  });

  it("sends native pronunciation instructions without altering the source or billing count", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: { get: () => "audio/mpeg" },
      json: async () => ({ audio_format: "mp3", audio_data: "//uQAQ==" }),
    } as unknown as Response);
    const queued = speechifyTextToSpeech.convertToOptions({
      ...settings,
      speechifyPronunciations:
        "name = ipa: /wɪn/\nother = alias: long replacement",
    });
    await speechifySynthesize("The name.", queued, settings);
    const config = fetchSpy.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(config.body))).toMatchObject({
      input: "The name.",
      model: "simba-3.5",
      pronunciations: [{ text: "name", ipa: "w ɪ n" }],
    });
    expect(speechifyRequestGate.used).toBe("The name.".length);
  });

  it("keeps non-IPA chunks on Simba 3.2, including aliases", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: { get: () => "audio/mpeg" },
      json: async () => ({ audio_format: "mp3", audio_data: "//uQAQ==" }),
    } as unknown as Response);
    const queued = speechifyTextToSpeech.convertToOptions({
      ...settings,
      speechifyPronunciations: "name = ipa: w ɪ n\nSQL = alias: sequel",
    });
    await speechifySynthesize("The names and SQL.", queued, settings);
    const config = fetchSpy.mock.calls[0][1] as RequestInit;
    const body = JSON.parse(String(config.body));
    expect(body).toMatchObject({
      input: "The names and sequel.",
      model: "simba-3.2",
    });
    expect(body).not.toHaveProperty("pronunciations");
    expect(speechifyRequestGate.used).toBe("The names and sequel.".length);
  });

  it("sends the queued pronunciation substitution and counts its actual characters", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: { get: () => "audio/mpeg" },
      json: async () => ({ audio_format: "mp3", audio_data: "//uQAQ==" }),
    } as unknown as Response);
    const queued = speechifyTextToSpeech.convertToOptions({
      ...settings,
      speechifyPronunciations: "name = corrected",
    });
    await speechifySynthesize("The name.", queued, settings);
    const config = fetchSpy.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(config.body)).input).toBe("The corrected.");
    expect(speechifyRequestGate.used).toBe("The corrected.".length);
  });

  it("routes both catalog and MP3 through an injected native transport, never browser fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const calls: SpeechifyHttpRequest[] = [];
    configureSpeechifyTransport(
      async (request): Promise<SpeechifyHttpResponse> => {
        calls.push(request);
        return {
          ok: true,
          status: 200,
          headers: {
            get: (name) =>
              name.toLowerCase() === "content-type" ? "audio/mpeg" : null,
          },
          json: async () =>
            request.method === "GET"
              ? {
                  voices: [
                    {
                      id: "geffen_32",
                      display_name: "Geffen",
                      locale: "en-US",
                      gender: "male",
                    },
                  ],
                  has_more: false,
                }
              : { audio_format: "mp3", audio_data: "//uQAQ==" },
          arrayBuffer: async () =>
            new Uint8Array([0xff, 0xfb, 0x90, 0x01]).buffer,
        };
      },
    );
    expect(
      await listSpeechifyVoices("test-only-key", "simba-3.2"),
    ).toHaveLength(1);
    expect(
      (await speechifySynthesize("Hello!", options, settings)).format,
    ).toBe("mp3");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(calls.map((request) => request.method)).toEqual(["GET", "POST"]);
    expect(new URL(calls[0].url).searchParams.get("locale")).toBe("en");
    expect(calls[1].url).toBe("https://api.speechify.ai/v1/audio/speech");
    expect(calls[1].headers.Authorization).toBe("Bearer test-only-key");
    expect(JSON.parse(String(calls[1].body))).toEqual({
      input: "Hello!",
      voice_id: "geffen_32",
      model: "simba-3.2",
      audio_format: "mp3",
      output_format: "mp3_24000_64",
    });
    expect(speechifyRequestGate.used).toBe(6);
  });

  it("reports the native HTTP error rather than retrying a billable request", async () => {
    const requests: SpeechifyHttpRequest[] = [];
    configureSpeechifyTransport(
      async (request): Promise<SpeechifyHttpResponse> => {
        requests.push(request);
        return {
          ok: false,
          status: 401,
          headers: { get: () => "application/json" },
          json: async () => ({ error: { code: "unauthorized" } }),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      },
    );
    await expect(
      speechifySynthesize("Hello!", options, settings),
    ).rejects.toThrow("401");
    expect(requests).toHaveLength(1);
    expect(speechifyRequestGate.used).toBe(6);
  });

  it("sends a bearer token and receives MP3 bytes without sending a real request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: { get: () => "audio/mpeg" },
      json: async () => ({ audio_format: "mp3", audio_data: "//uQAQ==" }),
    } as unknown as Response);
    const audio = await speechifySynthesize("Hello!", options, settings);
    expect(audio.format).toBe("mp3");
    expect(new Uint8Array(audio.data)).toEqual(
      new Uint8Array([0xff, 0xfb, 0x90, 0x01]),
    );
    expect(speechifyRequestGate.used).toBe(6);
    const [url, request] = fetchSpy.mock.calls[0];
    expect(url).toBe("https://api.speechify.ai/v1/audio/speech");
    const config = request as RequestInit;
    expect(config.headers).toMatchObject({
      Authorization: "Bearer test-only-key",
      Accept: "audio/mpeg",
    });
    expect(JSON.parse(String(config.body))).toEqual({
      input: "Hello!",
      voice_id: "geffen_32",
      model: "simba-3.2",
      audio_format: "mp3",
      output_format: "mp3_24000_64",
    });
  });

  it("runs the durable guard only after budget reservation and before HTTP dispatch", async () => {
    const events: string[] = [];
    configureSpeechifyTransport(async () => {
      events.push("post");
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        json: async () => ({ audio_format: "mp3", audio_data: "//uQAQ==" }),
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    });
    const beforeDispatch = vi.fn(async () => {
      events.push("journal");
    });
    await speechifySynthesize("Hello!", options, settings, {
      request: { beforeDispatch },
    });
    expect(events).toEqual(["journal", "post"]);
    const blocked = vi.fn();
    await expect(
      speechifySynthesize(
        "No budget",
        options,
        {
          ...settings,
          speechifyMonthlyBudget: 0,
        },
        { request: { beforeDispatch: blocked } },
      ),
    ).rejects.toThrow("budget reached");
    expect(blocked).not.toHaveBeenCalled();
  });

  it("starts with synthesis blocked and makes no request when the cap is zero", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(
      speechifySynthesize("Hello!", options, {
        ...settings,
        speechifyMonthlyBudget: 0,
      }),
    ).rejects.toThrow("budget reached");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects oversized chunks before the reservation or network", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(
      speechifySynthesize("A".repeat(20001), options, settings),
    ).rejects.toThrow("exceeds stream input limit");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("fails closed on unsuccessful or non-audio responses", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({
        ok: false,
        status: 402,
        json: async () => ({ error: { code: "payment_required" } }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        headers: { get: () => "application/json" },
        json: async () => ({ audio_format: "mp3", audio_data: "" }),
      } as unknown as Response);
    await expect(speechifySynthesize("One", options, settings)).rejects.toThrow(
      "402",
    );
    await expect(speechifySynthesize("Two", options, settings)).rejects.toThrow(
      "MP3",
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(speechifyRequestGate.used).toBe(6);
  });

  it("retains raw MP3 streaming for long chunks, without a second request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      headers: { get: () => "audio/mpeg" },
      arrayBuffer: async () => new Uint8Array([0xff, 0xfb, 0x90, 1]).buffer,
    } as unknown as Response);
    const longText = "A".repeat(2001);
    const audio = await speechifySynthesize(longText, options, {
      ...settings,
      speechifyMonthlyBudget: 3000,
    });
    expect(audio.format).toBe("mp3");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe(
      "https://api.speechify.ai/v1/audio/stream",
    );
    expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body))).toMatchObject({
      output_format: "mp3_24000_64",
    });
  });

  it("turns native transport exceptions into safe diagnostic errors", async () => {
    configureSpeechifyTransport(async () => {
      throw new TypeError("private-secret-value");
    });
    await expect(
      speechifySynthesize("Test", options, settings),
    ).rejects.toThrow("Speechify HTTP transport failed (TypeError)");
  });

  it("has unique cache identities for different voices and models", () => {
    const changedVoice = speechifyTextToSpeech.convertToOptions({
      ...settings,
      speechifyVoice: "beatrice_32",
    });
    const changedModel = speechifyTextToSpeech.convertToOptions({
      ...settings,
      speechifyModel: "simba-3.5",
    });
    expect(voiceHash(options)).not.toBe(voiceHash(changedVoice));
    expect(voiceHash(options)).not.toBe(voiceHash(changedModel));
  });

  it("lists English voices using the documented envelope without billable synthesis", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({
        voices: [
          {
            id: "geffen_32",
            display_name: "Geffen",
            locale: "en-US",
            gender: "male",
          },
          {
            id: "french",
            display_name: "French",
            locale: "fr-FR",
            gender: "male",
          },
        ],
        has_more: false,
      }),
    } as Response);
    expect(await listSpeechifyVoices("fake", "simba-3.2")).toEqual([
      { id: "geffen_32", name: "Geffen", locale: "en-US", gender: "male" },
    ]);
    expect(String(spy.mock.calls[0][0])).toContain("locale=en");
    expect(String(spy.mock.calls[0][0])).toContain("limit=200");
    expect(String(spy.mock.calls[0][0])).toContain("model=simba-3.2");
  });
});
