import { describe, expect, it } from "vitest";
import { PlaybackEnginePreference } from "./PlaybackEnginePreference";

describe("device-local engine preference", () => {
  it("defaults to stable and remembers a preference per vault", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
    const a = new PlaybackEnginePreference("Cabinet", storage);
    expect(a.read()).toBe("stable");
    expect(a.write("experimental")).toBe(true);
    expect(new PlaybackEnginePreference("Cabinet", storage).read()).toBe(
      "experimental",
    );
    expect(new PlaybackEnginePreference("Other", storage).read()).toBe(
      "stable",
    );
    expect(a.write("stable")).toBe(true);
  });

  it("defaults safely when storage is unavailable", () => {
    const preference = new PlaybackEnginePreference("Cabinet", {
      getItem: () => {
        throw new Error("Unavailable");
      },
      setItem: () => {
        throw new Error("Unavailable");
      },
    });
    expect(preference.read()).toBe("stable");
    expect(preference.write("experimental")).toBe(false);
  });
});
