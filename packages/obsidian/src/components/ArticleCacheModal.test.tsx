import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ArticleCacheView } from "./ArticleCacheModal";
import type { ArticleCache, ArticleJob, CacheEstimate } from "../ArticleCache";
import type { TTSPluginSettingsStore } from "open-tts";

const article = {
  id: "leash",
  path: "Reading/Whose Leash.md",
  start: 0,
  end: 20,
  fingerprint: "abc",
  voice: "speechify:test",
  chunkType: "sentence",
  chunks: [
    { key: "a", size: 0, state: "missing" },
    { key: "b", size: 0, state: "missing" },
  ],
  state: "paused",
  message: "Estimate only; no synthesis requested.",
  generation: 0,
} as ArticleJob;

function fixture() {
  const estimate: CacheEstimate = {
    characters: 220,
    cached: 2,
    persistentCached: 2,
    localOnlyCached: 0,
    persistentUnavailable: 0,
    missing: 0,
    requests: 0,
    additionalCharacters: 0,
    approximateBytes: 2500,
    remaining: 100000,
    exceedsBudget: false,
  };
  const manager = {
    jobs: [article],
    recordedCount: (job: ArticleJob) =>
      job.chunks.filter((chunk) => chunk.state === "cached").length,
    estimate: vi.fn().mockResolvedValue(estimate),
    start: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn().mockResolvedValue(undefined),
    verifyRecording: vi.fn().mockResolvedValue({
      available: 2,
      total: 2,
      alignment: "identity-mismatch",
    }),
    setPinned: vi.fn().mockResolvedValue(undefined),
    vault: { getStorageSize: vi.fn().mockResolvedValue(2500) },
  } as unknown as ArticleCache;
  const settings = {
    settings: {
      modelProvider: "speechify",
      speechifyMonthlyBudget: 100000,
      persistentCacheFolder: "_Aloud Audio Cache",
      persistentCacheMaxMB: 500,
      audioFolder: "Aloud",
    },
  } as unknown as TTSPluginSettingsStore;
  return { manager, settings };
}

describe("Article Audio Cache UI", () => {
  it("adds, reorders and removes listening queue entries without rendering", async () => {
    const { manager, settings } = fixture();
    const other = { ...article, id: "other", path: "Reading/Other.md" };
    manager.jobs = [article, other];
    settings.settings.listeningQueue = ["other"];
    settings.updateSettings = vi.fn(async (update) => {
      Object.assign(settings.settings, update);
    });
    render(
      <ArticleCacheView
        manager={manager}
        settings={settings}
        initial={article}
      />,
    );
    fireEvent.click(screen.getByText("Add to Up Next"));
    await waitFor(() =>
      expect(settings.settings.listeningQueue).toEqual(["other", "leash"]),
    );
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: "Move Whose Leash up",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Move Whose Leash up" }),
    );
    await waitFor(() =>
      expect(settings.settings.listeningQueue).toEqual(["leash", "other"]),
    );
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: "Remove Other from listening queue",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Remove Other from listening queue" }),
    );
    await waitFor(() =>
      expect(settings.settings.listeningQueue).toEqual(["leash"]),
    );
    expect(manager.start).not.toHaveBeenCalled();
    expect(manager.verifyRecording).not.toHaveBeenCalled();
  });

  it("verifies next audio before playing and consumes only a successful start", async () => {
    const { manager, settings } = fixture();
    settings.settings.listeningQueue = ["leash"];
    settings.updateSettings = vi.fn(async (update) => {
      Object.assign(settings.settings, update);
    });
    const listen = vi.fn().mockResolvedValue(undefined);
    const dismiss = vi.fn();
    render(
      <ArticleCacheView
        manager={manager}
        settings={settings}
        onRecordedListen={listen}
        onDismiss={dismiss}
      />,
    );
    const play = screen.getByRole("button", { name: "Play Next Recording" });
    await waitFor(() =>
      expect((play as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(play);
    await waitFor(() => expect(dismiss).toHaveBeenCalledOnce());
    expect(manager.verifyRecording).toHaveBeenCalledWith(
      article,
      expect.any(Function),
      expect.any(AbortSignal),
    );
    expect(listen).toHaveBeenCalledWith(article, true);
    expect(settings.settings.listeningQueue).toEqual([]);
    expect(manager.start).not.toHaveBeenCalled();
  });

  it("retains missing audio and failed playback in Up Next", async () => {
    const { manager, settings } = fixture();
    settings.settings.listeningQueue = ["leash"];
    settings.updateSettings = vi.fn(async (update) => {
      Object.assign(settings.settings, update);
    });
    vi.mocked(manager.verifyRecording).mockResolvedValueOnce({
      available: 1,
      total: 2,
      alignment: "missing-offsets",
    });
    const listen = vi.fn().mockRejectedValue(new Error("Playback unavailable"));
    render(
      <ArticleCacheView
        manager={manager}
        settings={settings}
        onRecordedListen={listen}
      />,
    );
    const play = screen.getByRole("button", { name: "Play Next Recording" });
    await waitFor(() =>
      expect((play as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(play);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "It remains queued",
    );
    expect(listen).not.toHaveBeenCalled();
    fireEvent.click(play);
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "Playback unavailable",
      ),
    );
    expect(settings.updateSettings).not.toHaveBeenCalled();
    expect(settings.settings.listeningQueue).toEqual(["leash"]);
    expect(manager.start).not.toHaveBeenCalled();
  });

  it("cancels verification without starting or removing the queued recording", async () => {
    const { manager, settings } = fixture();
    settings.settings.listeningQueue = ["leash"];
    settings.updateSettings = vi.fn();
    let finish!: () => void;
    vi.mocked(manager.verifyRecording).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ available: 2, total: 2, alignment: "aligned" });
        }),
    );
    const listen = vi.fn();
    render(
      <ArticleCacheView
        manager={manager}
        settings={settings}
        onRecordedListen={listen}
      />,
    );
    const play = screen.getByRole("button", { name: "Play Next Recording" });
    await waitFor(() =>
      expect((play as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(play);
    fireEvent.click(screen.getByText("Cancel Queue Verification"));
    finish();
    await waitFor(() =>
      expect((play as HTMLButtonElement).disabled).toBe(false),
    );
    expect(listen).not.toHaveBeenCalled();
    expect(settings.updateSettings).not.toHaveBeenCalled();
    expect(manager.start).not.toHaveBeenCalled();
  });

  it("offers a focused revision review before a slow estimate finishes", async () => {
    const { manager, settings } = fixture();
    const previous = { ...article, id: "old", fingerprint: "old" };
    manager.jobs = [article, previous];
    manager.revisionBaseline = vi.fn().mockReturnValue(previous);
    vi.mocked(manager.estimate).mockImplementation(() => new Promise(() => {}));
    const listen = vi.fn().mockResolvedValue(undefined);
    render(
      <ArticleCacheView
        manager={manager}
        settings={settings}
        initial={article}
        revisionReview
        onRecordedListen={listen}
      />,
    );
    expect(screen.getByText("Note text or selection changed.")).toBeTruthy();
    expect(screen.getByLabelText("Checking existing audio")).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByText("Delete Selected Audio")).toBeNull();
    fireEvent.click(screen.getByText("Continue with Existing Recording"));
    await waitFor(() => expect(listen).toHaveBeenCalledWith(previous));
    expect(manager.start).not.toHaveBeenCalled();
    expect(manager.vault.getStorageSize).not.toHaveBeenCalled();
  });

  it("previews retention without generating or deleting audio", async () => {
    const { manager, settings } = fixture();
    const preview = vi.fn().mockReturnValue({
      days: 90,
      candidates: [{ id: article.id, path: article.path, activity: 100 }],
      unknownActivity: 3,
      protectedCount: 2,
      reclaimableKeys: 1,
      estimatedBytes: 1048576,
    });
    manager.retentionPreview = preview;
    manager.deleteAudio = vi.fn();
    render(<ArticleCacheView manager={manager} settings={settings} />);
    fireEvent.click(screen.getByText("Retention Preview"));
    fireEvent.click(screen.getByText("Preview Retention"));
    expect(await screen.findByText(/1 candidates/)).toBeTruthy();
    expect(screen.getByText(/approximately 1.0 MB/)).toBeTruthy();
    expect(preview).toHaveBeenCalledWith(90);
    expect(manager.deleteAudio).not.toHaveBeenCalled();
    expect(manager.start).not.toHaveBeenCalled();
  });

  it("does not silently select the first job in Manage mode", async () => {
    const { manager, settings } = fixture();
    render(<ArticleCacheView manager={manager} settings={settings} />);
    const selector = screen.getByRole("combobox") as HTMLSelectElement;
    expect(selector.value).toBe("");
    expect(
      screen.getByText(/Nothing is selected for rendering or deletion/),
    ).toBeTruthy();
    expect(screen.queryByText("Delete Selected Audio")).toBeNull();
    expect(manager.estimate).not.toHaveBeenCalled();
    fireEvent.change(selector, { target: { value: "leash" } });
    await waitFor(() => expect(manager.estimate).toHaveBeenCalled());
  });

  it("filters recordings without silently selecting a different article", async () => {
    const { manager, settings } = fixture();
    manager.jobs.push({ ...article, id: "other", path: "Reading/Other.md" });
    render(<ArticleCacheView manager={manager} settings={settings} />);
    const selector = screen.getByRole("combobox") as HTMLSelectElement;
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "Other" },
    });
    expect(selector.value).toBe("");
    expect(screen.queryByRole("option", { name: /Whose Leash/ })).toBeNull();
    expect(screen.getByRole("option", { name: /Other.md/ })).toBeTruthy();
    expect(manager.start).not.toHaveBeenCalled();
  });

  it("verifies old audio even when the current article cannot be estimated", async () => {
    const { manager, settings } = fixture();
    vi.mocked(manager.estimate).mockRejectedValue(new Error("Article changed"));
    render(
      <ArticleCacheView
        manager={manager}
        settings={settings}
        initial={article}
      />,
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Article changed",
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Verify Recorded Version (no synthesis)",
      }),
    );
    expect(await screen.findByText(/Recorded version: 2\/2/)).toBeTruthy();
    expect(
      screen.getByText(
        /Current settings do not reproduce the saved audio keys/,
      ),
    ).toBeTruthy();
    expect(screen.getByText("Export Standalone MP3")).toBeTruthy();
    expect(manager.start).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Pin Recording"));
    expect(manager.setPinned).toHaveBeenCalledWith(article, true);
  });

  it("renders and activates a selected revision only after completion", async () => {
    const { manager, settings } = fixture();
    const job = { ...article };
    manager.jobs = [job];
    const current = await manager.estimate(job);
    vi.mocked(manager.estimate).mockResolvedValue({
      ...current,
      persistentCached: 1,
      requests: 1,
      additionalCharacters: 50,
      revision: { compatibleCached: 1, changedCached: 0, changedMissing: 1 },
    });
    let finish!: () => void;
    vi.mocked(manager.start).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = () => {
            job.state = "complete";
            resolve();
          };
        }),
    );
    const listen = vi.fn().mockResolvedValue(undefined);
    render(
      <ArticleCacheView
        manager={manager}
        settings={settings}
        initial={job}
        onListen={listen}
      />,
    );
    fireEvent.click(await screen.findByText("Render and Listen to Revision"));
    expect(manager.start).toHaveBeenCalledOnce();
    expect(listen).not.toHaveBeenCalled();
    finish();
    await waitFor(() => expect(listen).toHaveBeenCalledWith(job));
  });

  it("shows verified vault status and blocks redundant rendering", async () => {
    const { manager, settings } = fixture();
    render(
      <ArticleCacheView
        manager={manager}
        settings={settings}
        initial={article}
        version="0.15.1-ios.25"
      />,
    );
    expect(
      await screen.findByText(/All article chunks are verified/),
    ).toBeTruthy();
    expect(
      screen.getByText(/Verified persistent vault:/).textContent,
    ).toContain("2/2");
    expect(screen.queryByText(/0\/2 chunks processed/)).toBeNull();
    const button = screen.getByRole("button", { name: "All Audio Verified" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(manager.start).not.toHaveBeenCalled();
    expect(screen.queryByText("Pause Render")).toBeNull();
    expect(screen.getByLabelText("Aloud version").textContent).toContain(
      "ios.25",
    );
  });
});
