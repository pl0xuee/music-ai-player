import { useCallback, useEffect, useRef, useState } from "react";

import {
  onDownloads,
  pickSaveFolder,
  youtubeCancel,
  youtubeCancelAll,
  youtubeClearFinished,
  youtubeImport,
  youtubeJobs,
  youtubeRetry,
  youtubeStatus,
} from "../api";
import type { DownloadJob, ImportReport, JobPhase, Playlist, YtTools } from "../types";
import { EMPTY_TOOLS, isSettled } from "../types";
import { Picker } from "./Picker";
import { saveDestination, useDestination } from "./SettingsPanel";
import { useDrawer } from "./useDrawer";
import { Icon } from "./icons";

interface Props {
  open: boolean;
  onClose: () => void;
  playlists: Playlist[];
  /** Pre-selected target, so the playlist panel's button lands in the right place. */
  targetId: number | null;
  onTarget: (id: number | null) => void;
  /** Fired whenever a download commits a row, so the library reloads. */
  onLibraryChanged: () => void;
  /** Live count for the rail badge. */
  onActiveChange: (count: number) => void;
}

/**
 * The import drawer.
 *
 * A drawer rather than a modal for the same reason the generator is one: a
 * 40-track playlist takes a while and the music has to keep playing behind it.
 * Always mounted, so the queue keeps streaming in with the drawer shut.
 */
export function YouTubePanel(props: Props) {
  const { open, onClose, playlists, targetId, onTarget, onLibraryChanged, onActiveChange } = props;

  const [tools, setTools] = useState<YtTools>(EMPTY_TOOLS);
  const [jobs, setJobs] = useState<DownloadJob[]>([]);
  const [text, setText] = useState("");
  const [wholePlaylist, setWholePlaylist] = useState(false);
  // Remembered across restarts: somewhere to keep music is a decision made
  // once, not every time the drawer opens. Shared with Settings, which can set
  // it too — see `useDestination`.
  const destination = useDestination();
  /**
   * What is in the box, which is not the setting until it is committed.
   *
   * Kept separate so a half-typed path is never saved, and so Escape can put
   * back what was there before. Follows the setting whenever that changes, so
   * a folder chosen in Settings shows up here — and so committing the box on
   * blur writes back what is really set, not a copy from when it mounted.
   */
  const [draft, setDraft] = useState<string>(destination ?? "");
  useEffect(() => setDraft(destination ?? ""), [destination]);
  const commitDraft = useCallback((): void => {
    const trimmed = draft.trim();
    saveDestination(trimmed === "" ? null : trimmed);
  }, [draft]);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Committed-row count from the last snapshot. A change in it — not a change
  // in job state — is what actually means "there is new audio in the library".
  const committedRef = useRef(0);
  const onLibraryChangedRef = useRef(onLibraryChanged);
  const onActiveChangeRef = useRef(onActiveChange);
  useEffect(() => {
    onLibraryChangedRef.current = onLibraryChanged;
    onActiveChangeRef.current = onActiveChange;
  });

  const absorb = useCallback((next: DownloadJob[]) => {
    setJobs(next);
    onActiveChangeRef.current(next.filter((job) => !isSettled(job)).length);

    const committed = next.reduce((total, job) => total + job.added, 0);
    if (committed !== committedRef.current) {
      committedRef.current = committed;
      onLibraryChangedRef.current();
    }
  }, []);

  useEffect(() => {
    void youtubeJobs().then(absorb);
    return onDownloads(absorb);
  }, [absorb]);

  const drawerRef = useDrawer(open, onClose);

  // Re-checked on every open so installing yt-dlp mid-session is noticed.
  useEffect(() => {
    if (!open) return;
    void youtubeStatus().then(setTools);
  }, [open]);

  const submit = (): void => {
    if (text.trim().length === 0) return;
    setBusy(true);
    setError(null);
    void youtubeImport(text, targetId, wholePlaylist, destination)
      .then((next) => {
        setReport(next);
        // Keep whatever was rejected in the box so it can be fixed, and clear
        // the rest — retyping 30 good URLs to fix one typo is not a workflow.
        // A duplicate is not a rejection: the song is already held, nothing
        // about the link needs fixing, and leaving it in the box only means
        // the next Download reports it as already held all over again.
        const failed = next.lines.filter((line) => !line.accepted && !line.duplicate);
        setText(failed.map((line) => line.input).join("\n"));
        // A held song sent to a playlist is appended there and then, with no
        // job — so the committed-row count `absorb` watches never moves, and
        // without this the playlist would show its old contents.
        if (next.duplicates > 0 && targetId !== null) onLibraryChangedRef.current();
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  };

  const active = jobs.filter((job) => !isSettled(job));
  const blocked = tools.blocker !== null;

  return (
    <>
      <div
        className={open ? "gp-scrim is-open" : "gp-scrim"}
        onClick={onClose}
        aria-hidden="true"
      />
      <section
        ref={drawerRef}
        className={open ? "genpanel is-open" : "genpanel"}
        aria-label="Add from YouTube"
        aria-hidden={!open}
      >
        <header className="gp-head">
          <span className="gp-title">Add from YouTube</span>
          <button type="button" className="gp-close" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </header>

        <div className="gp-body">
          <section className="gp-section">
            <h2 className="gp-section-key">Downloader</h2>
            <div className="gp-engine">
              <span className={blocked ? "gp-dot" : "gp-dot is-online"} aria-hidden="true" />
              <span className="gp-state">{blocked ? "unavailable" : "ready"}</span>
              <span className="gp-detail">
                {tools.version !== null ? `yt-dlp ${tools.version}` : "yt-dlp not found"}
              </span>
            </div>
            {tools.blocker !== null && <p className="gp-note is-warn">{tools.blocker}</p>}

            <div className="gp-row gp-dest">
              <span className="gp-label">Save to</span>
              {/* Typed as well as browsed. The system folder chooser only lists
                  the XDG folders in its sidebar, and anything else — a NAS
                  mount, /mnt, an external disk — is several clicks down "Other
                  Locations". Pasting the path is faster and always works. */}
              <input
                className="input is-grow"
                type="text"
                value={draft}
                spellCheck={false}
                placeholder={
                  tools.tracksDir === "" ? "the library’s tracks folder" : tools.tracksDir
                }
                onChange={(event) => setDraft(event.target.value)}
                onBlur={commitDraft}
                onKeyDown={(event) => {
                  if (event.key === "Enter") commitDraft();
                  // Escape first puts back an edited path, and only closes the
                  // drawer once there is nothing left to undo.
                  if (event.key === "Escape" && draft !== (destination ?? "")) {
                    event.preventDefault();
                    setDraft(destination ?? "");
                  }
                }}
                aria-label="Folder to save downloads in"
              />
              <button
                type="button"
                className="btn is-small"
                onClick={() => {
                  void pickSaveFolder(destination).then((chosen) => {
                    if (chosen !== null) saveDestination(chosen);
                  });
                }}
              >
                Browse
              </button>
              {destination !== null && (
                <button
                  type="button"
                  className="btn is-small"
                  onClick={() => saveDestination(null)}
                  title="Go back to the library’s own tracks folder"
                >
                  Reset
                </button>
              )}
            </div>
            {destination !== null && (
              <p className="gp-note">
                Only the audio files land there. Rows still go in the library, so everything plays
                the same way. The folder is created if it does not exist, and a download refuses to
                start rather than fall back somewhere else if it cannot be written to.
              </p>
            )}
          </section>

          <section className="gp-section">
            <h2 className="gp-section-key">Paste one or many links</h2>
            <textarea
              className="input is-area"
              rows={5}
              data-autofocus
              value={text}
              disabled={blocked}
              placeholder={"https://youtu.be/…\nhttps://www.youtube.com/watch?v=…\n…one per line"}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                // Enter is a newline in a textarea; Ctrl/Cmd-Enter submits.
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  submit();
                }
              }}
              aria-label="YouTube URLs"
            />

            <div className="gp-row">
              <Picker
                className="is-wide"
                label="Add to playlist"
                value={targetId === null ? "" : String(targetId)}
                disabled={blocked}
                onChange={(next) => onTarget(next === "" ? null : Number(next))}
                options={[
                  { value: "", label: "Library only" },
                  ...playlists.map((playlist) => ({
                    value: String(playlist.id),
                    label: `Add to “${playlist.name}”`,
                    hint: String(playlist.itemCount),
                  })),
                ]}
              />
            </div>

            <label className="gp-check">
              <input
                type="checkbox"
                checked={wholePlaylist}
                disabled={blocked}
                onChange={(event) => setWholePlaylist(event.target.checked)}
              />
              <span>
                Expand playlists — a link with a <code>list=</code> downloads every entry, not
                just the one video.
              </span>
            </label>

            <div className="gp-row">
              <button
                type="button"
                className="btn is-primary"
                onClick={submit}
                disabled={blocked || busy || text.trim().length === 0}
              >
                {busy ? "Queueing…" : "Download"}
              </button>
              {active.length > 0 && (
                <button type="button" className="btn" onClick={() => void youtubeCancelAll()}>
                  Cancel all
                </button>
              )}
              {jobs.some(isSettled) && (
                <button type="button" className="btn" onClick={() => void youtubeClearFinished()}>
                  Clear finished
                </button>
              )}
            </div>

            {error !== null && <p className="gp-note is-warn">{error}</p>}
            {report !== null && <Report report={report} />}
          </section>

          <section className="gp-section">
            <h2 className="gp-section-key">
              Queue{active.length > 0 ? ` — ${active.length} running` : ""}
            </h2>
            {jobs.length === 0 ? (
              <p className="gp-note">Nothing queued.</p>
            ) : (
              <div className="dl-list">
                {[...jobs].reverse().map((job) => (
                  <JobRow key={job.id} job={job} onRetryError={setError} />
                ))}
              </div>
            )}
          </section>
        </div>
      </section>
    </>
  );
}

function Report({ report }: { report: ImportReport }) {
  const summary = [
    report.queued > 0 ? `${report.queued} queued` : null,
    // The same words the per-line reasons use, so the summary and the lines
    // under it are plainly talking about the same thing.
    report.duplicates > 0 ? `${report.duplicates} already in the library` : null,
    report.rejected > 0 ? `${report.rejected} not a YouTube link` : null,
  ].filter((part): part is string => part !== null);

  return (
    <div className="dl-report">
      <p className="gp-note">{summary.length > 0 ? summary.join(" · ") : "Nothing to do."}</p>
      {report.lines
        .filter((line) => !line.accepted)
        .map((line, index) => (
          <p className="dl-report-line" key={`${line.input}-${index}`}>
            <span className="dl-report-input">{line.input}</span>
            <span className="dl-report-reason">{line.reason}</span>
          </p>
        ))}
    </div>
  );
}

function JobRow({ job, onRetryError }: { job: DownloadJob; onRetryError: (why: string) => void }) {
  const running = job.phase === "running";
  const live = running && job.percent > 0;
  // A download that failed or was cancelled left no row behind, so the same
  // link can simply go round again. "done" and "skipped" are already in the
  // library and would only come back as duplicates.
  const retryable = job.phase === "failed" || job.phase === "cancelled";

  return (
    <div className={`dl-job is-${job.phase}`}>
      <div className="dl-job-head">
        <span className="dl-job-title" title={job.url}>
          {job.label}
        </span>
        {job.phase === "queued" || running ? (
          <button
            type="button"
            className="icon"
            onClick={() => void youtubeCancel(job.id)}
            aria-label={`Cancel ${job.label}`}
            title="Cancel"
          >
            <Icon name="close" />
          </button>
        ) : (
          <span className="dl-job-actions">
            <span className="dl-job-phase">{PHASE_LABEL[job.phase]}</span>
            {retryable && (
              <button
                type="button"
                className="btn is-small"
                onClick={() => {
                  void youtubeRetry(job.id).catch((err: unknown) =>
                    onRetryError(err instanceof Error ? err.message : String(err)),
                  );
                }}
                aria-label={`Try ${job.label} again`}
                title="Queue this link again"
              >
                Retry
              </button>
            )}
          </span>
        )}
      </div>
      <div className="gp-bar">
        <div
          className={live ? "gp-bar-fill is-live" : "gp-bar-fill"}
          style={{ width: `${barWidth(job)}%` }}
        />
      </div>
      <p className="dl-job-detail">
        {running && job.percent > 0 && (
          <span className="dl-job-pct">{job.percent.toFixed(0)}%</span>
        )}
        {job.detail}
      </p>
    </div>
  );
}

/**
 * What each phase is called on screen.
 *
 * "skipped" is the backend's word for a song it found already held, which on
 * its own reads like something went wrong; to the user it is the same good
 * outcome as a finished download, just quicker.
 */
const PHASE_LABEL: Record<JobPhase, string> = {
  queued: "Waiting",
  running: "Downloading",
  done: "Added",
  skipped: "Already in library",
  failed: "Failed",
  cancelled: "Cancelled",
};

/**
 * A skipped job is drawn full, like a done one — the song is in the library
 * either way. An empty bar beside full ones read as most of a playlist having
 * failed when most of it was simply held already.
 */
function barWidth(job: DownloadJob): number {
  if (job.phase === "running") return job.percent;
  return job.phase === "done" || job.phase === "skipped" ? 100 : 0;
}
