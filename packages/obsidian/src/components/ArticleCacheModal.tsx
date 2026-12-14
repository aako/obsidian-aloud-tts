import * as React from "react";
import { createRoot, Root } from "react-dom/client";
import { observer } from "mobx-react-lite";
import { App, Modal } from "obsidian";
import {
  TTSPluginSettingsStore,
  IncompatibleMp3Error,
  azureRequestGate,
  googleChirpRequestGate,
  speechifyRequestGate,
} from "open-tts";
import { ArticleCache, ArticleJob, CacheEstimate } from "../ArticleCache";
import { cacheFolder } from "../PersistentVaultCache";
import {
  recordingAlignmentLabel,
  type RecordingAlignmentStatus,
} from "../ArticleManifest";
import type { RetentionPreview } from "../ArticleRetention";

export class ArticleCacheModal extends Modal {
  private root?: Root;
  constructor(
    app: App,
    private manager: ArticleCache,
    private settings: TTSPluginSettingsStore,
    private selected?: ArticleJob,
    private onListen?: (job: ArticleJob) => Promise<void>,
    private version?: string,
    private onRecordedListen?: (job: ArticleJob) => Promise<void>,
    private revisionReview = false,
  ) {
    super(app);
  }
  onOpen(): void {
    this.titleEl.setText(
      this.revisionReview ? "Recording Changed" : "Audio Library",
    );
    this.root = createRoot(this.contentEl);
    this.root.render(
      <ArticleCacheView
        manager={this.manager}
        settings={this.settings}
        initial={this.selected}
        revisionReview={this.revisionReview}
        onDismiss={() => this.close()}
        onListen={
          this.onListen
            ? async (job) => {
                await this.onListen!(job);
                this.close();
              }
            : undefined
        }
        version={this.version}
        onRecordedListen={
          this.onRecordedListen
            ? async (job, keepOpen) => {
                await this.onRecordedListen!(job);
                if (!keepOpen) this.close();
              }
            : undefined
        }
      />,
    );
  }
  onClose(): void {
    this.root?.unmount();
  }
}

export const ArticleCacheView = observer(
  ({
    manager,
    settings,
    initial,
    onListen,
    onRecordedListen,
    version,
    revisionReview = false,
    onDismiss,
  }: {
    manager: ArticleCache;
    settings: TTSPluginSettingsStore;
    initial?: ArticleJob;
    onListen?: (job: ArticleJob) => Promise<void>;
    onRecordedListen?: (job: ArticleJob, keepOpen?: boolean) => Promise<void>;
    version?: string;
    revisionReview?: boolean;
    onDismiss?: () => void;
  }): React.ReactElement => {
    // Manage has no implicit job. A prior unrelated article must never be
    // selected silently, especially when destructive actions are available.
    const [id, setId] = React.useState(initial?.id ?? "");
    const [query, setQuery] = React.useState("");
    const [retentionDays, setRetentionDays] = React.useState(90);
    const [retention, setRetention] = React.useState<RetentionPreview>();
    const selectedId = React.useRef(id);
    selectedId.current = id;
    const job = manager.jobs.find((item) => item.id === id);
    const baseline = job ? manager.revisionBaseline?.(job) : undefined;
    const [estimate, setEstimate] = React.useState<CacheEstimate>();
    const [estimatedId, setEstimatedId] = React.useState("");
    const [consent, setConsent] = React.useState(false);
    const [confirmDelete, setConfirmDelete] = React.useState(false);
    const [approveInterrupted, setApproveInterrupted] = React.useState(false);
    const [error, setError] = React.useState("");
    const [exportMessage, setExportMessage] = React.useState("");
    const [exportingMp3, setExportingMp3] = React.useState(false);
    const [offerReencode, setOfferReencode] = React.useState(false);
    const exportController = React.useRef<AbortController>();
    const verifyController = React.useRef<AbortController>();
    const queueController = React.useRef<AbortController>();
    const queueLock = React.useRef(false);
    const [queueWorking, setQueueWorking] = React.useState(false);
    const [queueMessage, setQueueMessage] = React.useState("");
    const listeningQueue = settings.settings.listeningQueue ?? [];
    const [recordedCheck, setRecordedCheck] = React.useState<{
      id: string;
      done: number;
      total: number;
      available?: number;
      alignment?: RecordingAlignmentStatus;
    }>();
    const selectJob = (nextId: string): void => {
      if (
        nextId === selectedId.current ||
        exportController.current ||
        queueLock.current
      )
        return;
      selectedId.current = nextId;
      verifyController.current?.abort();
      verifyController.current = undefined;
      setRecordedCheck(undefined);
      setError("");
      setConfirmDelete(false);
      setApproveInterrupted(false);
      setConsent(false);
      setOfferReencode(false);
      setExportMessage("");
      setEstimatedId("");
      setId(nextId);
    };
    React.useEffect(() => {
      return () => {
        verifyController.current?.abort();
        exportController.current?.abort();
        queueController.current?.abort();
      };
    }, []);
    const exportMp3 = async (
      job: ArticleJob,
      reencode: boolean,
    ): Promise<void> => {
      if (exportController.current) return;
      const controller = new AbortController();
      exportController.current = controller;
      setExportingMp3(true);
      setOfferReencode(false);
      try {
        const path = await manager.exportStandaloneMp3(
          job,
          settings.settings.audioFolder,
          reencode,
          (done, total) =>
            setExportMessage(
              done === total
                ? "Saving MP3…"
                : `${reencode ? "Re-encoding" : "Checking and copying"}: ${done}/${total} chunks.`,
            ),
          controller.signal,
        );
        if (exportController.current === controller)
          setExportMessage(`MP3 saved to ${path}.`);
      } catch (reason) {
        if (exportController.current !== controller) return;
        if (controller.signal.aborted) {
          setExportMessage("MP3 export cancelled.");
        } else {
          setExportMessage("");
          if (!reencode && reason instanceof IncompatibleMp3Error)
            setOfferReencode(true);
          throw reason;
        }
      } finally {
        if (exportController.current === controller) {
          exportController.current = undefined;
          setExportingMp3(false);
        }
      }
    };
    const [bytes, setBytes] = React.useState(0);
    const [folder, setFolder] = React.useState(
      settings.settings.persistentCacheFolder,
    );
    const google = settings.settings.modelProvider === "google_chirp";
    const speechify = settings.settings.modelProvider === "speechify";
    const serviceName = speechify
      ? "Speechify"
      : google
        ? "Google Chirp"
        : "Azure";
    const serviceGate = speechify
      ? speechifyRequestGate
      : google
        ? googleChirpRequestGate
        : azureRequestGate;
    const [budget, setBudget] = React.useState(
      speechify
        ? settings.settings.speechifyMonthlyBudget
        : google
          ? settings.settings.googleChirpMonthlyBudget
          : settings.settings.azureMonthlyBudget,
    );
    const [limit, setLimit] = React.useState(
      settings.settings.persistentCacheMaxMB,
    );
    const metered =
      google || speechify || settings.settings.modelProvider === "azure";
    const [checking, setChecking] = React.useState(false);
    const [reviewWorking, setReviewWorking] = React.useState(false);
    const reviewLock = React.useRef(false);
    const refreshGeneration = React.useRef(0);
    const mounted = React.useRef(true);
    React.useEffect(() => {
      mounted.current = true;
      return () => {
        mounted.current = false;
      };
    }, []);
    const isRendering = job?.state === "running" || job?.state === "waiting";
    const estimateCurrent = estimatedId === id && !checking;
    const fullyVerified =
      estimateCurrent &&
      !!job &&
      job.chunks.length > 0 &&
      estimate?.persistentCached === job.chunks.length;
    const recordedVerified =
      recordedCheck?.id === id &&
      recordedCheck.total > 0 &&
      recordedCheck.available === recordedCheck.total;
    const verifyingRecording =
      recordedCheck?.id === id && recordedCheck.available === undefined;
    const recordedResult =
      recordedCheck?.id === id ? recordedCheck.available : undefined;
    const canExport =
      fullyVerified || recordedVerified || job?.state === "complete";
    const verifyRecording = async (target: ArticleJob): Promise<void> => {
      if (verifyController.current) return;
      const controller = new AbortController();
      verifyController.current = controller;
      setRecordedCheck({ id: target.id, done: 0, total: target.chunks.length });
      try {
        const result = await manager.verifyRecording(
          target,
          (done, total) => {
            if (!controller.signal.aborted && selectedId.current === target.id)
              setRecordedCheck({ id: target.id, done, total });
          },
          controller.signal,
        );
        if (!controller.signal.aborted && selectedId.current === target.id)
          setRecordedCheck({ id: target.id, done: result.total, ...result });
      } catch (reason) {
        if (!controller.signal.aborted) {
          if (selectedId.current === target.id) setRecordedCheck(undefined);
          throw reason;
        }
      } finally {
        if (verifyController.current === controller)
          verifyController.current = undefined;
      }
    };
    const run = (
      operation: () => Promise<unknown>,
      queueOperation = false,
    ): void => {
      if (queueLock.current && !queueOperation) return;
      setError("");
      void operation().catch((reason: unknown) => {
        if (mounted.current)
          setError(
            reason instanceof Error ? reason.message : "Operation failed.",
          );
      });
    };
    const refresh = async (): Promise<void> => {
      const generation = ++refreshGeneration.current;
      setChecking(true);
      setEstimate(undefined);
      setEstimatedId("");
      setConsent(false);
      try {
        // An earlier article's async verification must not populate a newer
        // selection after a slow iCloud read finishes.
        const nextEstimate = job ? await manager.estimate(job) : undefined;
        const nextBytes = revisionReview
          ? 0
          : await manager.vault.getStorageSize();
        if (generation !== refreshGeneration.current) return;
        setEstimate(nextEstimate);
        setEstimatedId(id);
        setBytes(nextBytes);
      } finally {
        if (generation === refreshGeneration.current) setChecking(false);
      }
    };
    React.useEffect(() => {
      setConfirmDelete(false);
      setApproveInterrupted(false);
      run(refresh);
      return () => {
        refreshGeneration.current += 1;
      };
    }, [id]);
    const queue = manager.jobs
      .filter((item) => !!item.queue && item.state !== "complete")
      .sort((a, b) => a.queue!.at - b.queue!.at);
    const busy = manager.jobs.some((item) =>
      ["running", "waiting"].includes(item.state),
    );
    const search = query.toLowerCase();
    const visibleJobs = manager.jobs
      .filter(
        (item) => item.id === id || item.path.toLowerCase().includes(search),
      )
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
    const changeListeningQueue = (
      operation: (ids: string[]) => string[],
    ): void => {
      if (queueLock.current) return;
      queueLock.current = true;
      setQueueWorking(true);
      setQueueMessage("");
      run(async () => {
        try {
          await settings.updateSettings({
            listeningQueue: operation(settings.settings.listeningQueue ?? []),
          });
        } finally {
          queueLock.current = false;
          if (mounted.current) setQueueWorking(false);
        }
      }, true);
    };
    const playNextRecording = (): void => {
      if (
        !onRecordedListen ||
        queueLock.current ||
        busy ||
        manager.isBusy ||
        checking ||
        exportingMp3 ||
        verifyingRecording
      )
        return;
      const target = manager.jobs.find((item) => item.id === listeningQueue[0]);
      if (!target) return;
      queueLock.current = true;
      const controller = new AbortController();
      queueController.current = controller;
      setQueueWorking(true);
      setQueueMessage("Checking saved audio…");
      run(async () => {
        try {
          const result = await manager.verifyRecording(
            target,
            (done, total) => {
              if (mounted.current && !controller.signal.aborted)
                setQueueMessage(`Checking saved audio: ${done}/${total}`);
            },
            controller.signal,
          );
          if (!mounted.current || controller.signal.aborted) return;
          if (!result.total || result.available !== result.total)
            throw new Error(
              "Next recording is not fully available. It remains queued; no synthesis requested.",
            );
          queueController.current = undefined;
          setQueueMessage("Starting recording…");
          await onRecordedListen(target, true);
          await settings.updateSettings({
            listeningQueue: (settings.settings.listeningQueue ?? []).filter(
              (queuedId) => queuedId !== target.id,
            ),
          });
          if (mounted.current) onDismiss?.();
        } catch (reason) {
          if (!controller.signal.aborted) throw reason;
        } finally {
          queueController.current = undefined;
          queueLock.current = false;
          if (mounted.current) {
            setQueueWorking(false);
            setQueueMessage("");
          }
        }
      }, true);
    };
    if (revisionReview && job && baseline) {
      const reasons = [
        job.fingerprint !== baseline.fingerprint || job.end !== baseline.end
          ? "Note text or selection changed."
          : "",
        job.chunkType !== baseline.chunkType ? "Chunking changed." : "",
        job.voice !== baseline.voice
          ? "Voice or pronunciation settings changed."
          : "",
      ].filter(Boolean);
      const currentEstimate = estimateCurrent ? estimate : undefined;
      const locked = reviewWorking || busy || manager.isBusy;
      const act = (operation: () => Promise<unknown>): void => {
        if (reviewLock.current) return;
        reviewLock.current = true;
        setReviewWorking(true);
        run(async () => {
          try {
            await operation();
          } finally {
            reviewLock.current = false;
            if (mounted.current) setReviewWorking(false);
          }
        });
      };
      return (
        <div className="tts-cache-panel tts-cache-review">
          <h3 className="tts-cache-note-title">
            {job.path.split("/").pop()?.replace(/\.md$/, "")}
          </h3>
          <p>
            {reasons.join(" ") || "The saved audio chunk identities differ."}
          </p>
          <p>
            Your previous recording is kept. Nothing is rendered until you
            approve it.
          </p>
          {onRecordedListen && (
            <button
              type="button"
              className="mod-cta"
              disabled={locked}
              onClick={() => act(() => onRecordedListen(baseline))}
            >
              Continue with Existing Recording
            </button>
          )}
          <p>
            Use the previous audio without synthesis. Missing saved chunks may
            prevent playback.
          </p>
          {checking && (
            <>
              <progress aria-label="Checking existing audio" />
              <p role="status">Checking cached audio…</p>
            </>
          )}
          {currentEstimate && (
            <section className="tts-cache-review-update">
              <h3>Update recording</h3>
              <p role="status">
                {currentEstimate.cached}/{job.chunks.length} chunks available on
                this device. {currentEstimate.requests} new requests ·{" "}
                {currentEstimate.additionalCharacters.toLocaleString()}{" "}
                additional characters.
              </p>
              {currentEstimate.revision && (
                <p>
                  {currentEstimate.revision.compatibleCached} unchanged cached ·{" "}
                  {currentEstimate.revision.changedCached} changed cached ·{" "}
                  {currentEstimate.revision.changedMissing} changed missing.
                </p>
              )}
              {currentEstimate.exceedsBudget && (
                <p>
                  Exceeds your local budget. Review in Audio Library before
                  rendering.
                </p>
              )}
              {onListen && (
                <button
                  type="button"
                  disabled={locked || currentEstimate.exceedsBudget}
                  onClick={() =>
                    act(async () => {
                      if (!fullyVerified || job.state !== "complete")
                        await manager.start(
                          job,
                          false,
                          undefined,
                          false,
                          currentEstimate,
                        );
                      if (!mounted.current) return;
                      if (job.state !== "complete")
                        throw new Error(
                          "Revision was not completed. " + job.message,
                        );
                      await onListen(job);
                    })
                  }
                >
                  {currentEstimate.requests
                    ? "Render and Listen"
                    : "Listen to Current Version (no synthesis)"}
                </button>
              )}
              <button
                type="button"
                disabled={locked || !!job.queue || fullyVerified}
                onClick={() =>
                  act(async () => {
                    await manager.queueForLater(job, currentEstimate);
                    if (mounted.current) onDismiss?.();
                  })
                }
              >
                {" "}
                {job.queue ? "Already Queued" : "Queue for Later"}
              </button>
            </section>
          )}
          {isRendering && (
            <>
              <progress
                aria-label="Render progress"
                max={Math.max(1, job.chunks.length)}
                value={
                  job.chunks.filter((chunk) => chunk.state === "cached").length
                }
              />
              <p role="status">{job.message}</p>
              <button
                type="button"
                onClick={() => run(() => manager.pause(job))}
              >
                Pause Render
              </button>
            </>
          )}
          {error && <p role="alert">{error}</p>}
          {!checking && !currentEstimate && !locked && (
            <button type="button" onClick={() => run(refresh)}>
              Check Audio Again
            </button>
          )}
          <button type="button" disabled={reviewWorking} onClick={onDismiss}>
            Cancel
          </button>
        </div>
      );
    }
    return (
      <div className="tts-cache-panel">
        {version && (
          <p className="setting-item-description" aria-label="Aloud version">
            Aloud v{version}
          </p>
        )}
        <details className="tts-cache-help">
          <summary>About stored audio</summary>
          <p>
            Listening caches audio locally first; the separate vault save can
            finish later or fail. Only verified persistent vault audio is
            iCloud-syncable. Render All creates and verifies missing vault
            copies. Let iCloud download the folder before offline playback.
          </p>
        </details>
        <section className="tts-listen-queue">
          <h3>Up Next ({listeningQueue.length})</h3>
          <p className="setting-item-description">
            Saved recordings to listen to later. Playing the next item never
            requests synthesis.
          </p>
          {listeningQueue.length === 0 && (
            <p>Add recordings from your Audio Library.</p>
          )}
          {listeningQueue.length > 0 && (
            <>
              <ol className="tts-listen-queue-items">
                {listeningQueue.map((queuedId, index) => {
                  const item = manager.jobs.find(
                    (candidate) => candidate.id === queuedId,
                  );
                  const title =
                    item?.path.split("/").pop()?.replace(/\.md$/i, "") ??
                    "Unavailable recording";
                  return (
                    <li key={queuedId}>
                      <div className="tts-listen-queue-title">
                        <strong>{title}</strong>
                        {item && <small>{item.path}</small>}
                      </div>
                      <div className="tts-listen-queue-controls">
                        <button
                          type="button"
                          aria-label={`Move ${title} up`}
                          disabled={queueWorking || index === 0}
                          onClick={() =>
                            changeListeningQueue((ids) => {
                              const next = [...ids];
                              [next[index - 1], next[index]] = [
                                next[index],
                                next[index - 1],
                              ];
                              return next;
                            })
                          }
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          aria-label={`Move ${title} down`}
                          disabled={
                            queueWorking || index === listeningQueue.length - 1
                          }
                          onClick={() =>
                            changeListeningQueue((ids) => {
                              const next = [...ids];
                              [next[index], next[index + 1]] = [
                                next[index + 1],
                                next[index],
                              ];
                              return next;
                            })
                          }
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove ${title} from listening queue`}
                          disabled={queueWorking}
                          onClick={() =>
                            changeListeningQueue((ids) =>
                              ids.filter((queued) => queued !== queuedId),
                            )
                          }
                        >
                          Remove
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ol>
              {onRecordedListen && (
                <button
                  className="mod-cta"
                  type="button"
                  disabled={
                    queueWorking ||
                    busy ||
                    manager.isBusy ||
                    exportingMp3 ||
                    checking ||
                    verifyingRecording ||
                    !manager.jobs.some((item) => item.id === listeningQueue[0])
                  }
                  onClick={playNextRecording}
                >
                  Play Next Recording
                </button>
              )}
              {queueMessage && <p role="status">{queueMessage}</p>}
              {queueController.current && (
                <button
                  type="button"
                  onClick={() => queueController.current?.abort()}
                >
                  Cancel Queue Verification
                </button>
              )}
            </>
          )}
        </section>
        {(queue.length > 0 || manager.queueProgress) && (
          <details open={!!manager.queueProgress}>
            <summary>Render Queue ({queue.length})</summary>
            <p>Queued work starts only with your explicit approval.</p>
            <ol>
              {queue.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    disabled={exportingMp3}
                    onClick={() => selectJob(item.id)}
                  >
                    {item.path}
                  </button>{" "}
                  ({item.queue!.requests} requests)
                </li>
              ))}
            </ol>
            <button
              type="button"
              disabled={busy || manager.isBusy || exportingMp3 || !queue.length}
              onClick={() =>
                run(async () => {
                  const next = queue[0];
                  selectJob(next.id);
                  await manager.runNextQueued(next.id);
                })
              }
            >
              Run Next
            </button>
            <button
              type="button"
              disabled={busy || manager.isBusy || exportingMp3 || !queue.length}
              onClick={() =>
                run(() => manager.runQueuedBatch(queue.map((item) => item.id)))
              }
            >
              Run Approved Queue
            </button>
            {manager.queueProgress && (
              <>
                <progress
                  aria-label="Queue progress"
                  max={manager.queueProgress.total}
                  value={manager.queueProgress.done}
                />
                <p role="status">
                  {manager.queueProgress.done}/{manager.queueProgress.total}{" "}
                  jobs complete.
                </p>
                <button type="button" onClick={() => manager.stopQueuedBatch()}>
                  Stop Queue
                </button>
              </>
            )}
          </details>
        )}
        <label>
          Search audio library{" "}
          <input
            type="search"
            placeholder="Find a recording"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <label>
          Article{" "}
          <select
            value={id}
            disabled={exportingMp3 || queueWorking}
            onChange={(event) => selectJob(event.target.value)}
          >
            <option value="">Select An Article</option>
            {visibleJobs.map((item) => (
              <option key={item.id} value={item.id}>
                {item.pinned ? "Pinned · " : ""}
                {item.path} ({item.state}, {item.id.slice(0, 8)})
              </option>
            ))}
          </select>
        </label>
        {!job && (
          <>
            <p role="status">
              Select an article to inspect its cached audio. Nothing is selected
              for rendering or deletion.
            </p>
            <div className="tts-library-recordings">
              {visibleJobs.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  disabled={queueWorking || exportingMp3}
                  onClick={() => selectJob(item.id)}
                >
                  <strong>
                    {item.pinned ? "Pinned · " : ""}
                    {item.path.split("/").pop()?.replace(/\.md$/i, "")}
                  </strong>
                  <small>
                    {
                      item.chunks.filter((chunk) => chunk.state === "cached")
                        .length
                    }
                    /{item.chunks.length} indexed · {item.path}
                  </small>
                </button>
              ))}
              {!visibleJobs.length && <p>No matching recordings.</p>}
            </div>
          </>
        )}
        {job && (
          <>
            <h3 className="tts-cache-note-title">
              {job.path.split("/").pop()?.replace(/\.md$/i, "")}
            </h3>
            <div className="tts-cache-actions">
              <button
                type="button"
                disabled={queueWorking || exportingMp3}
                onClick={() => selectJob("")}
              >
                Browse Library
              </button>
              <button
                type="button"
                disabled={queueWorking || listeningQueue.includes(job.id)}
                onClick={() =>
                  changeListeningQueue((ids) =>
                    ids.includes(job.id) ? ids : [...ids, job.id],
                  )
                }
              >
                {listeningQueue.includes(job.id)
                  ? "In Listening Queue"
                  : "Add to Up Next"}
              </button>
            </div>
            <p role="status">
              {isRendering
                ? `Rendering: ${
                    job.chunks.filter((chunk) => chunk.state === "cached")
                      .length
                  }/${job.chunks.length} job chunks. ${job.message}`
                : `Render job: ${job.state}. ${job.message}`}
            </p>
            {isRendering && (
              <progress
                aria-label="Render progress"
                max={Math.max(1, job.chunks.length)}
                value={
                  job.chunks.filter((chunk) => chunk.state === "cached").length
                }
              />
            )}
            <h3 className="tts-cache-section-label">Recording</h3>
            {onRecordedListen && canExport && (
              <button
                type="button"
                disabled={busy || manager.isBusy || exportingMp3}
                onClick={() => run(() => onRecordedListen(job))}
              >
                Listen to Recorded Version (no synthesis)
              </button>
            )}
            <button
              type="button"
              disabled={busy || manager.isBusy}
              onClick={() => run(() => manager.setPinned(job, !job.pinned))}
            >
              {job.pinned ? "Unpin Recording" : "Pin Recording"}
            </button>
            {job.pinned && (
              <p>Pinned recordings are protected from deletion.</p>
            )}
            <button
              type="button"
              disabled={busy || manager.isBusy || verifyingRecording}
              onClick={() => run(() => verifyRecording(job))}
            >
              Verify Recorded Version (no synthesis)
            </button>
            {verifyingRecording && recordedCheck && (
              <>
                <progress
                  aria-label="Recording verification progress"
                  max={Math.max(1, recordedCheck.total)}
                  value={recordedCheck.done}
                />
                <button
                  type="button"
                  onClick={() => {
                    verifyController.current?.abort();
                    verifyController.current = undefined;
                    setRecordedCheck(undefined);
                  }}
                >
                  Cancel Verification
                </button>
              </>
            )}
            {recordedResult !== undefined && recordedCheck && (
              <p role="status">
                Recorded version: {recordedResult}/{recordedCheck.total} chunks
                verified. Independent of current text and voice. Timing and text
                alignment metadata recovered where verifiable.
                <br />
                Timing indexed:{" "}
                {
                  job.chunks.filter(
                    (chunk) =>
                      typeof chunk.duration === "number" &&
                      Number.isFinite(chunk.duration) &&
                      chunk.duration > 0,
                  ).length
                }
                /{job.chunks.length} chunks.
                {recordedCheck.alignment && (
                  <>
                    <br />
                    {recordingAlignmentLabel[recordedCheck.alignment]}
                  </>
                )}
              </p>
            )}
            <button disabled={checking} onClick={() => run(refresh)}>
              Verify local + vault cache (no synthesis)
            </button>
            {estimate && estimateCurrent && (
              <>
                <p role="status">
                  Verified persistent vault: {estimate.persistentCached}/
                  {job.chunks.length} chunks. Available on this device:{" "}
                  {estimate.cached}/{job.chunks.length}. Local-only:{" "}
                  {estimate.localOnlyCached}; vault unavailable or pending
                  iCloud: {estimate.persistentUnavailable}.
                </p>
                {fullyVerified && (
                  <p>All article chunks are verified. No rendering needed.</p>
                )}
                {estimate.revision && (
                  <p>
                    Compatible cached: {estimate.revision.compatibleCached}.
                    <br />
                    Changed cached: {estimate.revision.changedCached}.
                    <br />
                    Changed missing: {estimate.revision.changedMissing}.
                    <br />
                    Previous recordings are retained.
                  </p>
                )}
                <p>
                  {estimate.characters.toLocaleString()} characters ·{" "}
                  {estimate.missing} missing · approximately {estimate.requests}{" "}
                  new synthesis requests before retries ·{" "}
                  {estimate.additionalCharacters.toLocaleString()} additional
                  characters · about{" "}
                  {(estimate.approximateBytes / 1048576).toFixed(1)} MB. Audio
                  size is a rough 96 kbps speech estimate.
                </p>
              </>
            )}
            {metered && (
              <details>
                <summary>Provider usage and allowance</summary>
                <p>
                  Locally tracked: {serviceGate.used.toLocaleString()}{" "}
                  {serviceName} characters this UTC month.
                  <br />
                  Local allowance remaining:{" "}
                  {Math.max(0, budget - serviceGate.used).toLocaleString()}.
                  <br />
                  Not provider billing. Generate on one device at a time.
                </p>
              </details>
            )}
            {estimate?.exceedsBudget && (
              <label>
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(event) => setConsent(event.target.checked)}
                />
                I approve this job exceeding my local budget by up to{" "}
                {Math.max(
                  0,
                  estimate.additionalCharacters - estimate.remaining,
                ).toLocaleString()}{" "}
                characters. This does not change my provider account or plan.
              </label>
            )}
            {speechify && !fullyVerified && (
              <label>
                <input
                  type="checkbox"
                  checked={approveInterrupted}
                  disabled={isRendering || checking || !estimate}
                  onChange={(event) =>
                    setApproveInterrupted(event.target.checked)
                  }
                />
                Approve retrying interrupted Speechify requests for this
                selection. Speechify may charge again. Close other devices'
                Aloud players, restart Obsidian, and verify the cache first.
                Active or invalid recovery records remain blocked.
              </label>
            )}
            <h3 className="tts-cache-section-label">Listen and update</h3>
            <div className="tts-cache-actions">
              <button
                type="button"
                disabled={checking || isRendering || exportingMp3}
                onClick={() =>
                  run(async () => {
                    const next = await manager.prepareCurrentRevision(job);
                    if (selectedId.current !== job.id) return;
                    if (next.id === job.id) await refresh();
                    else selectJob(next.id);
                  })
                }
              >
                Review Current Whole Note
              </button>
              {exportMessage && <p role="status">{exportMessage}</p>}
              {onRecordedListen && baseline && (
                <button
                  type="button"
                  disabled={busy || manager.isBusy || exportingMp3}
                  onClick={() => run(() => onRecordedListen(baseline))}
                >
                  Continue with Existing Recording
                </button>
              )}

              {onListen && (
                <button
                  type="button"
                  disabled={
                    !estimateCurrent || (!!estimate?.revision && !fullyVerified)
                  }
                  onClick={() => run(() => onListen(job))}
                >
                  Listen Now (play from start)
                </button>
              )}
            </div>
            <h3 className="tts-cache-section-label">Export</h3>
            <div className="tts-cache-actions">
              {canExport && (
                <button
                  type="button"
                  disabled={exportingMp3 || isRendering}
                  onClick={() => run(() => exportMp3(job, false))}
                >
                  Export Standalone MP3
                </button>
              )}
              {offerReencode && (
                <>
                  <p>
                    Frame copying is unavailable for this article. Re-encoding
                    uses more CPU and changes the compressed audio. It uses
                    cached audio only.
                  </p>
                  <button
                    type="button"
                    disabled={exportingMp3 || isRendering}
                    onClick={() => run(() => exportMp3(job, true))}
                  >
                    Re-encode and Export MP3
                  </button>
                </>
              )}
              {exportingMp3 && (
                <button
                  type="button"
                  onClick={() => exportController.current?.abort()}
                >
                  Cancel MP3 Export
                </button>
              )}
              {(recordedVerified || job.state === "complete") && (
                <button
                  type="button"
                  onClick={() =>
                    run(async () => {
                      const path = await manager.exportNativeAudio(
                        job,
                        settings.settings.audioFolder,
                      );
                      setExportMessage(
                        `Exported multipart MP3 ZIP to ${path}. Import it from Files into BookPlayer or another native audiobook app. No synthesis requested.`,
                      );
                    })
                  }
                >
                  Export cached audio ZIP (native player)
                </button>
              )}
            </div>
            <h3 className="tts-cache-section-label">Render queue</h3>
            <div className="tts-cache-actions">
              <button
                className="tts-cache-render"
                disabled={
                  !estimate ||
                  !estimateCurrent ||
                  fullyVerified ||
                  (estimate.exceedsBudget && !consent) ||
                  isRendering ||
                  busy ||
                  manager.isBusy
                }
                onClick={() => {
                  if (!estimate || !estimateCurrent) return;
                  const retry = speechify && approveInterrupted;
                  setApproveInterrupted(false);
                  run(async () => {
                    await manager.start(
                      job,
                      consent,
                      undefined,
                      retry,
                      estimate,
                    );
                    if (selectedId.current === job.id) await refresh();
                  });
                }}
              >
                {fullyVerified
                  ? "All Audio Verified"
                  : speechify && approveInterrupted
                    ? "Retry Interrupted Speechify Render"
                    : job.state === "failed"
                      ? "Retry Failed Render"
                      : "Render All Missing Audio"}
              </button>
              {onListen && estimate?.revision && !fullyVerified && (
                <button
                  type="button"
                  disabled={
                    !estimateCurrent ||
                    (estimate.exceedsBudget && !consent) ||
                    busy ||
                    manager.isBusy ||
                    exportingMp3 ||
                    approveInterrupted
                  }
                  onClick={() => {
                    const generation = refreshGeneration.current;
                    run(async () => {
                      await manager.start(
                        job,
                        consent,
                        undefined,
                        false,
                        estimate,
                      );
                      if (
                        !mounted.current ||
                        selectedId.current !== job.id ||
                        generation !== refreshGeneration.current
                      )
                        return;
                      if (job.state !== "complete")
                        throw new Error(
                          "Revision was not completed. " + job.message,
                        );
                      await onListen(job);
                    });
                  }}
                >
                  Render and Listen to Revision
                </button>
              )}
              {job.queue ? (
                <button
                  type="button"
                  disabled={busy || manager.isBusy}
                  onClick={() => run(() => manager.removeFromQueue(job))}
                >
                  Remove from Queue
                </button>
              ) : (
                <button
                  type="button"
                  disabled={
                    !estimate ||
                    !estimateCurrent ||
                    fullyVerified ||
                    busy ||
                    manager.isBusy
                  }
                  onClick={() => {
                    if (estimate && estimateCurrent)
                      run(() => manager.queueForLater(job, estimate));
                  }}
                >
                  Queue for Later
                </button>
              )}
              {isRendering && (
                <>
                  <button onClick={() => run(() => manager.pause(job))}>
                    Pause Render
                  </button>
                  <button onClick={() => run(() => manager.pause(job, true))}>
                    Cancel Render
                  </button>
                </>
              )}
            </div>
            <details className="tts-cache-delete">
              <summary>Delete audio</summary>
              <label>
                <input
                  type="checkbox"
                  checked={confirmDelete}
                  onChange={(event) => setConfirmDelete(event.target.checked)}
                />
                Delete unshared persistent audio for this article. Audio used by
                other articles or revisions, legacy audio and bookmarks are
                kept.
              </label>
              <button
                disabled={
                  !confirmDelete || job.pinned || busy || manager.isBusy
                }
                onClick={() =>
                  run(async () => {
                    await manager.deleteAudio(job);
                    setConfirmDelete(false);
                    setRecordedCheck(undefined);
                    if (selectedId.current === job.id) await refresh();
                  })
                }
              >
                Delete Selected Audio
              </button>
            </details>
          </>
        )}
        <details>
          <summary>Retention Preview</summary>
          <p>
            Preview old recordings using saved listening checkpoints. No files
            are removed.
          </p>
          <label>
            Days since last recorded activity{" "}
            <input
              type="number"
              min={1}
              max={3650}
              value={retentionDays}
              onChange={(event) => {
                setRetentionDays(Number(event.target.value));
                setRetention(undefined);
              }}
            />
          </label>
          <button
            type="button"
            disabled={busy || manager.isBusy}
            onClick={() =>
              run(async () =>
                setRetention(manager.retentionPreview(retentionDays)),
              )
            }
          >
            Preview Retention
          </button>
          {retention && (
            <>
              <p role="status">
                {retention.candidates.length} candidates ·{" "}
                {retention.reclaimableKeys} unshared chunks · approximately{" "}
                {(retention.estimatedBytes / 1048576).toFixed(1)} MB.
              </p>
              <p>
                {retention.unknownActivity} recordings with unknown activity
                kept; {retention.protectedCount} pinned, queued or active
                recordings protected.
              </p>
              <p>
                Estimate from this device’s loaded index, not a verified
                deletion plan. Refresh after syncing.
              </p>
              <ul>
                {retention.candidates.map((item) => (
                  <li key={item.id}>
                    <button type="button" onClick={() => selectJob(item.id)}>
                      {item.path}
                    </button>{" "}
                    · {new Date(item.activity).toLocaleDateString()}
                  </li>
                ))}
              </ul>
            </>
          )}
        </details>
        <details>
          <summary>Advanced storage and budget</summary>
          <p>
            Persistent vault folder usage on this device (including prepared
            copies): {(bytes / 1048576).toFixed(1)} MB (not the local playback
            cache).
          </p>
          <button
            type="button"
            onClick={() =>
              run(async () => {
                await manager.clearPreparedCopies();
                setBytes(await manager.vault.getStorageSize());
              })
            }
          >
            Clear Prepared Copies
          </button>
          <p>
            Removes the assembled copies. Keeps the original chunks and
            bookmarks.
          </p>
          <label>
            Cache Folder{" "}
            <input
              value={folder}
              onChange={(event) => setFolder(event.target.value)}
            />
          </label>
          <p>
            Changing the folder leaves previous files in place. Switch back to
            access them.
          </p>
          <label>
            Persistent Cache Limit (MB){" "}
            <input
              type="number"
              min="1"
              value={limit}
              onChange={(event) => setLimit(Number(event.target.value))}
            />
          </label>
          {metered && (
            <label>
              Local Monthly {serviceName} Character Budget{" "}
              <input
                type="number"
                min="0"
                value={budget}
                onChange={(event) => setBudget(Number(event.target.value))}
              />
            </label>
          )}
          <button
            onClick={() =>
              run(async () => {
                if (
                  manager.isBusy ||
                  manager.jobs.some((item) =>
                    ["running", "waiting"].includes(item.state),
                  )
                )
                  throw new Error(
                    "Pause and finish the current chunk before changing settings.",
                  );
                if (
                  !Number.isFinite(limit) ||
                  limit < 1 ||
                  !Number.isSafeInteger(budget) ||
                  budget < 0
                )
                  throw new Error(
                    "Enter a positive size limit and a non-negative whole character budget.",
                  );
                const next = cacheFolder(folder);
                await settings.updateSettings({
                  persistentCacheFolder: next,
                  persistentCacheMaxMB: limit,
                  azureMonthlyBudget:
                    metered && !google && !speechify
                      ? budget
                      : settings.settings.azureMonthlyBudget,
                  googleChirpMonthlyBudget: google
                    ? budget
                    : settings.settings.googleChirpMonthlyBudget,
                  speechifyMonthlyBudget: speechify
                    ? budget
                    : settings.settings.speechifyMonthlyBudget,
                });
                await manager.load();
                setRetention(undefined);
                selectJob("");
                setBytes(await manager.vault.getStorageSize());
              })
            }
          >
            Save Cache Settings
          </button>
        </details>
        {error && <p role="alert">{error}</p>}
      </div>
    );
  },
);
