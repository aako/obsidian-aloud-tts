import { describe, expect, it, vi } from "vitest";
import type { AudioData, DecodedAudioData } from "open-tts";
import { assemblePreparedWav, preparedChunkAtTime } from "./PreparedWav";

const mp3: AudioData = { data: new ArrayBuffer(4), format: "mp3" };
const readMp3 = async (): Promise<AudioData> => mp3;

function decoded(samples: number[][], rate = 8000): DecodedAudioData {
  return {
    length: samples[0].length,
    duration: samples[0].length / rate,
    numberOfChannels: samples.length,
    sampleRate: rate,
    getChannelData: (channel) => new Float32Array(samples[channel]),
  };
}

describe("bounded prepared WAV prototype", () => {
  it("preserves ordered samples and exact frame boundaries", async () => {
    const decode = vi
      .fn()
      .mockResolvedValueOnce(decoded([[-1, 0]]))
      .mockResolvedValueOnce(decoded([[1, 0.5, 0]]));
    const progress = vi.fn();
    const result = await assemblePreparedWav(2, readMp3, decode, progress);
    const view = new DataView(result.wav);
    expect(view.getUint32(4, true)).toBe(46);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(8000);
    expect(view.getUint32(40, true)).toBe(10);
    expect(view.getInt16(44, true)).toBe(-32768);
    expect(view.getInt16(46, true)).toBe(0);
    expect(view.getInt16(48, true)).toBe(32767);
    expect(result.chunks).toEqual([
      { startFrame: 0, endFrame: 2 },
      { startFrame: 2, endFrame: 5 },
    ]);
    expect(result.duration).toBe(5 / 8000);
    expect(preparedChunkAtTime(result, 0)).toBe(0);
    expect(preparedChunkAtTime(result, 2 / 8000)).toBe(1);
    expect(preparedChunkAtTime(result, result.duration)).toBeUndefined();
    expect(preparedChunkAtTime(result, -1)).toBeUndefined();
    expect(progress.mock.calls).toEqual([
      [0, 2],
      [1, 2],
      [2, 2],
    ]);
  });

  it("interleaves stereo channels correctly", async () => {
    const decode = async (): Promise<DecodedAudioData> =>
      decoded([
        [1, 0],
        [-1, 0.5],
      ]);
    const result = await assemblePreparedWav(1, readMp3, decode);
    const view = new DataView(result.wav);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint16(32, true)).toBe(4);
    expect(view.getInt16(44, true)).toBe(32767);
    expect(view.getInt16(46, true)).toBe(-32768);
    expect(view.getInt16(48, true)).toBe(0);
    expect(view.getInt16(50, true)).toBe(16384);
  });

  it("fails on missing audio rather than skipping a chunk", async () => {
    const read = vi.fn();
    read.mockResolvedValueOnce(mp3);
    read.mockResolvedValueOnce(null);
    const decode = vi.fn().mockResolvedValue(decoded([[0]]));
    const result = assemblePreparedWav(3, read, decode);
    await expect(result).rejects.toThrow("unavailable");
    expect(read).toHaveBeenCalledTimes(2);
    expect(decode).toHaveBeenCalledOnce();
  });

  it("rejects mixed sample rates and channel counts", async () => {
    const decode = vi
      .fn()
      .mockResolvedValueOnce(decoded([[0]]))
      .mockResolvedValueOnce(decoded([[0]], 16000));
    const mixedRates = assemblePreparedWav(2, readMp3, decode);
    await expect(mixedRates).rejects.toThrow("incompatible");
    decode.mockReset();
    decode
      .mockResolvedValueOnce(decoded([[0]]))
      .mockResolvedValueOnce(decoded([[0], [0]]));
    const mixedChannels = assemblePreparedWav(2, readMp3, decode);
    await expect(mixedChannels).rejects.toThrow("incompatible");
  });

  it("rejects oversize output before allocating the PCM buffer", async () => {
    const data = decoded([[0]]);
    data.length = 8000 * 301;
    const result = assemblePreparedWav(1, readMp3, async () => data);
    await expect(result).rejects.toThrow("exceeds five minutes");
  });

  it("rejects invalid samples and invalid chunk counts", async () => {
    const decode = async (): Promise<DecodedAudioData> => decoded([[NaN]]);
    const invalid = assemblePreparedWav(1, readMp3, decode);
    await expect(invalid).rejects.toThrow("Invalid decoded sample");
    const read = vi.fn();
    const tooMany = assemblePreparedWav(257, read, decode);
    await expect(tooMany).rejects.toThrow("Unsupported chunk count");
    expect(read).not.toHaveBeenCalled();
  });
});
