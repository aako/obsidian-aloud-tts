import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { IndexedDBAudioStorage } from "./IndexedDBAudioStorage";

// Mock the idb library
vi.mock("idb", () => ({
  openDB: vi.fn(() =>
    Promise.resolve({
      get: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
      transaction: vi.fn(() => ({
        objectStore: vi.fn(() => ({
          delete: vi.fn(),
          put: vi.fn(),
          iterate: vi.fn(() => Promise.resolve()),
          index: vi.fn(() => ({
            getAll: vi.fn(() => Promise.resolve([])),
          })),
        })),
        done: Promise.resolve(),
      })),
      getAllFromIndex: vi.fn(() => Promise.resolve([])),
    }),
  ),
}));

describe("IndexedDBAudioStorage", () => {
  let storage: IndexedDBAudioStorage;

  beforeEach(() => {
    storage = new IndexedDBAudioStorage();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("should instantiate without crashing", () => {
    expect(storage).toBeDefined();
    expect(storage).toBeInstanceOf(IndexedDBAudioStorage);
  });

  it("should have ready method", async () => {
    expect(typeof storage.ready).toBe("function");

    // The ready method should return a promise
    const readyPromise = storage.ready();
    expect(readyPromise).toBeInstanceOf(Promise);

    // Should resolve without error
    await expect(readyPromise).resolves.toBeUndefined();
  });

  it("should have getStorageSize method", () => {
    expect(typeof storage.getStorageSize).toBe("function");
  });

  it("should have getAudio method", () => {
    expect(typeof storage.getAudio).toBe("function");
  });

  it("should have saveAudio method", () => {
    expect(typeof storage.saveAudio).toBe("function");
  });

  it("reads recovery audio without updating age metadata", async () => {
    const recovery = new IndexedDBAudioStorage(false);
    await recovery.ready();
    const data = new ArrayBuffer(4);
    vi.mocked(recovery.db.get).mockResolvedValue({
      hash: "fixture",
      blob: { arrayBuffer: async () => data } as Blob,
      format: "mp3",
    });
    expect(
      await recovery.getAudio("Sentence.", { model: "test" }, "mp3"),
    ).toEqual({ data, format: "mp3" });
    expect(recovery.db.get).toHaveBeenCalledTimes(1);
    expect(recovery.db.put).not.toHaveBeenCalled();
  });

  it("commits recovery bytes and metadata in a single transaction", async () => {
    await storage.ready();
    const data = new ArrayBuffer(4);
    await storage.saveAudio(
      "Sentence.",
      { model: "test" },
      { data, format: "mp3" },
    );
    expect(storage.db.transaction).toHaveBeenCalledExactlyOnceWith(
      ["audio", "audioMetadata"],
      "readwrite",
    );
    expect(storage.db.put).not.toHaveBeenCalled();
    const tx = vi.mocked(storage.db.transaction).mock.results[0].value;
    expect(tx.objectStore).toHaveBeenCalledWith("audio");
    expect(tx.objectStore).toHaveBeenCalledWith("audioMetadata");
  });

  it("should have expire method", () => {
    expect(typeof storage.expire).toBe("function");
  });
});
