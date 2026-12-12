import { describe, expect, it, vi } from "vitest";
import { systemVoiceReport } from "./SystemVoiceCapabilities";

describe("system voice capabilities", () => {
  it("distinguishes an unavailable API from an empty initial voice list", () => {
    expect(systemVoiceReport(undefined)).toEqual({
      available: false,
      voices: [],
    });
    expect(systemVoiceReport({ getVoices: () => [] })).toEqual({
      available: true,
      voices: [],
    });
  });

  it("reports local and remote voices without exposing voice identifiers", () => {
    const getVoices = vi.fn(() => [
      {
        name: "Example",
        lang: "en-US",
        localService: true,
        default: true,
        voiceURI: "private-identifier",
      },
      {
        name: "Remote",
        lang: "en-GB",
        localService: false,
        default: false,
        voiceURI: "remote-identifier",
      },
    ]);
    expect(systemVoiceReport({ getVoices })).toEqual({
      available: true,
      voices: [
        { name: "Example", language: "en-US", local: true, default: true },
        { name: "Remote", language: "en-GB", local: false, default: false },
      ],
    });
    expect(getVoices).toHaveBeenCalledOnce();
  });

  it("contains host enumeration failures", () => {
    expect(
      systemVoiceReport({
        getVoices: () => {
          throw new Error("Private host details");
        },
      }),
    ).toEqual({
      available: true,
      voices: [],
      error: "The host could not enumerate system voices.",
    });
  });
});
