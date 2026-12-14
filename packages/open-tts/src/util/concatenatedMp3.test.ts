import { describe, expect, it, vi } from "vitest";
import type { AudioData } from "../models/tts-model";
import { assembleConcatenatedMp3, parseConcatMp3 } from "./concatenatedMp3";
import { assemblePreparedMp3 } from "./preparedMp3";

function frame(): Uint8Array {
  // MPEG-2 Layer III, 96 kbps, 24 kHz mono, 288 bytes / 576 samples.
  const data = new Uint8Array(288);
  data.set([255, 243, 164, 192]);
  return data;
}

function join(...parts: Uint8Array[]): ArrayBuffer {
  const result = new Uint8Array(
    parts.reduce((sum, part) => sum + part.byteLength, 0),
  );
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.byteLength;
  }
  return result.buffer;
}

function audio(data: ArrayBuffer): AudioData {
  return { data, format: "mp3" };
}

describe("compressed MP3 concatenation experiment", () => {
  it("copies only audio frames and indexes the complete coded timeline", async () => {
    const id3 = new Uint8Array([73, 68, 51, 3, 0, 0, 0, 0, 0, 0]);
    const info = frame();
    info.set([73, 110, 102, 111], 13);
    const tag = new Uint8Array(128);
    tag.set([84, 65, 71]);
    const a = frame();
    const b = frame();
    a[100] = 1;
    b[100] = 2;
    const inputs = [audio(join(id3, info, a, tag)), audio(join(b, b))];
    const progress = vi.fn();
    const result = await assembleConcatenatedMp3(
      2,
      async (index) => inputs[index],
      progress,
    );
    expect(result.mp3).toEqual(join(a, b, b));
    expect(result.sampleRate).toBe(24000);
    expect(result.channels).toBe(1);
    expect(result.duration).toBe(1728 / 24000);
    expect(result.chunks).toEqual([
      { startFrame: 0, endFrame: 576 },
      { startFrame: 576, endFrame: 1728 },
    ]);
    expect(progress.mock.calls).toEqual([
      [0, 2],
      [1, 2],
      [2, 2],
    ]);
  });

  it("rejects truncated frames and unexpected bytes rather than resyncing", () => {
    expect(() => parseConcatMp3(join(frame().subarray(0, 287)))).toThrow();
    expect(() => parseConcatMp3(join(frame(), new Uint8Array(1)))).toThrow();
  });

  it("rejects a reservoir dependency on a previous independent file", () => {
    const dependent = frame();
    dependent[4] = 1;
    expect(() => parseConcatMp3(join(dependent))).toThrow();
    expect(parseConcatMp3(join(frame(), dependent)).samples).toBe(1152);
  });

  it("preserves a frame with audio side information and a tag-like payload", () => {
    const data = frame();
    data[5] = 1;
    data.set([73, 110, 102, 111], 13);
    expect(parseConcatMp3(join(data)).frames).toEqual(data);
  });

  it("indexes old 128 kbps and new 64 kbps mono chunks independently", () => {
    const old = new Uint8Array(384);
    old.set([255, 243, 196, 192]);
    const next = new Uint8Array(192);
    next.set([255, 243, 132, 192]);
    const previous = parseConcatMp3(join(old, old));
    const current = parseConcatMp3(join(next, next));
    expect(previous.format.bitrate).toBe(128);
    expect(current.format.bitrate).toBe(64);
    expect(current.format.sampleRate).toBe(24000);
    expect(current.format.channels).toBe(1);
    expect(current.samples).toBe(previous.samples);
    expect(current.frames.byteLength).toBe(previous.frames.byteLength / 2);
  });

  it("rejects an incompatible sample rate or bitrate", async () => {
    const incompatible = new Uint8Array(240);
    incompatible.set([255, 243, 148, 192]);
    const inputs = [audio(join(frame())), audio(join(incompatible))];
    await expect(
      assembleConcatenatedMp3(2, async (index) => inputs[index]),
    ).rejects.toThrow();
  });

  it("rejects missing chunks and honors cancellation", async () => {
    const read = vi.fn().mockResolvedValueOnce(audio(join(frame())));
    read.mockResolvedValueOnce(null);
    await expect(assembleConcatenatedMp3(3, read)).rejects.toThrow();
    expect(read).toHaveBeenCalledTimes(2);
    const source = vi.fn().mockResolvedValue(audio(join(frame())));
    await expect(
      assembleConcatenatedMp3(3, source, (done) => {
        if (done === 1) throw new Error("Cancelled");
      }),
    ).rejects.toThrow("Cancelled");
    expect(source).toHaveBeenCalledOnce();
  });

  it("keeps a complete timeline for a 484-chunk, 128 kbps article", async () => {
    const frameBytes = 384;
    const framesPerChunk = 304;
    const chunkCount = 484;
    const chunk = new Uint8Array(frameBytes * framesPerChunk);
    for (let offset = 0; offset < chunk.length; offset += frameBytes) {
      chunk.set([255, 243, 196, 192], offset);
    }

    const result = await assembleConcatenatedMp3(chunkCount, async () =>
      audio(chunk.buffer),
    );
    const chunkSamples = framesPerChunk * 576;
    expect(result.mp3.byteLength).toBe(chunk.byteLength * chunkCount);
    expect(result.duration).toBe((chunkSamples * chunkCount) / 24000);
    expect(result.chunks[chunkCount - 1]).toEqual({
      startFrame: chunkSamples * (chunkCount - 1),
      endFrame: chunkSamples * chunkCount,
    });
  });

  it("copies real independently encoded LAME streams without modifying audio frames", async () => {
    const encode = async (frequency: number) =>
      assemblePreparedMp3(
        1,
        async () => audio(new ArrayBuffer(4)),
        async () => {
          const samples = Float32Array.from(
            { length: 24000 },
            (_, i) => Math.sin((2 * Math.PI * frequency * i) / 24000) * 0.2,
          );
          return {
            sampleRate: 24000,
            numberOfChannels: 1,
            length: samples.length,
            duration: 1,
            getChannelData: () => samples,
          };
        },
      );
    const first = await encode(440);
    const second = await encode(660);
    const inputs = [first.mp3, second.mp3];
    const parsed = inputs.map(parseConcatMp3);
    const result = await assembleConcatenatedMp3(2, async (index) =>
      audio(inputs[index]),
    );
    expect(result.mp3).toEqual(join(...parsed.map((part) => part.frames)));
    expect(result.chunks[0].endFrame).toBe(parsed[0].samples);
    expect(result.duration).toBe(
      (parsed[0].samples + parsed[1].samples) / 24000,
    );
  });
});
