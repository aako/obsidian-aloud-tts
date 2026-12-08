import { describe, expect, it, vi } from "vitest";
import type { AudioData } from "../models/tts-model";
import type { DecodedAudioData } from "../player/AudioSink";
import { assemblePreparedMp3 } from "./preparedMp3";

const input: AudioData = { data: new ArrayBuffer(4), format: "mp3" };
const read = async (): Promise<AudioData> => input;

function decoded(length: number, rate = 44100): DecodedAudioData {
  return {
    length,
    duration: length / rate,
    numberOfChannels: 1,
    sampleRate: rate,
    getChannelData: () => new Float32Array(length),
  };
}

describe("continuous prepared MP3", () => {
  it("encodes a single MP3 with ordered PCM boundaries", async () => {
    const decode = vi
      .fn()
      .mockResolvedValueOnce(decoded(1000))
      .mockResolvedValueOnce(decoded(44100));
    const progress = vi.fn();
    const result = await assemblePreparedMp3(2, read, decode, progress);
    const bytes = new Uint8Array(result.mp3);
    expect(bytes.length).toBeGreaterThan(1000);
    expect(bytes[0]).toBe(255);
    expect(bytes[1] & 224).toBe(224);
    expect(result.duration).toBe(45100 / 44100);
    expect(result.chunks).toEqual([
      { startFrame: 0, endFrame: 1000 },
      { startFrame: 1000, endFrame: 45100 },
    ]);
    expect(progress.mock.calls).toEqual([
      [0, 2],
      [1, 2],
      [2, 2],
    ]);
  });

  it("rejects an unavailable chunk without reading later chunks", async () => {
    const missing = vi.fn();
    missing.mockResolvedValueOnce(input);
    missing.mockResolvedValueOnce(null);
    const decode = vi.fn().mockResolvedValue(decoded(1000));
    const result = assemblePreparedMp3(3, missing, decode);
    await expect(result).rejects.toThrow("unavailable");
    expect(missing).toHaveBeenCalledTimes(2);
  });

  it("rejects incompatible sample rates", async () => {
    const decode = vi
      .fn()
      .mockResolvedValueOnce(decoded(1000))
      .mockResolvedValueOnce(decoded(1000, 48000));
    const result = assemblePreparedMp3(2, read, decode);
    await expect(result).rejects.toThrow("incompatible");
  });

  it("honors cancellation before reading another chunk", async () => {
    const source = vi.fn().mockResolvedValue(input);
    const decode = async (): Promise<DecodedAudioData> => decoded(1000);
    const progress = (done: number): void => {
      if (done === 1) throw new Error("Cancelled");
    };
    const result = assemblePreparedMp3(3, source, decode, progress);
    await expect(result).rejects.toThrow("Cancelled");
    expect(source).toHaveBeenCalledOnce();
  });

  it("rejects an excessive chunk count before reading anything", async () => {
    const source = vi.fn();
    const decode = async (): Promise<DecodedAudioData> => decoded(1000);
    const result = assemblePreparedMp3(4097, source, decode);
    await expect(result).rejects.toThrow("Unsupported chunk count");
    expect(source).not.toHaveBeenCalled();
  });
});
