import { useEffect, useState } from "react";

import { Icon } from "./icons";
import type { CurationExport, Playlist, PlaylistItem } from "../types";
import { clock, span } from "../format";
import { subtitle } from "./LibraryPanel";

/** How long an armed Delete or Empty waits for its second click. */
const CONFIRM_MS = 3000;

interface Props {
  playlists: Playlist[];
  selectedId: number | null;
  onSelect: (id: number | null) => void;
  items: PlaylistItem[];
  currentId: number | null;
  queuedId: number | null;
  /** True when the transport is drawing its next track from this playlist. */
  playingFrom: boolean;
  onPlay: (item: PlaylistItem) => void;
  onCreate: (name: string) => void;
  onRename: (id: number, name: string) => void;
  onDelete: (id: number) => void;
  onClear: (id: number) => void;
  onRemoveItem: (itemId: number) => void;
  onMoveItem: (itemId: number, position: number) => void;
  onAddUrls: () => void;
  /** The last export, so the panel can show where the files actually went. */
  curation: CurationExport | null;
  curating: boolean;
  onCurateExport: () => void;
  onCurateApply: () => void;
}

export function PlaylistPanel(props: Props) {
  const {
    playlists,
    selectedId,
    onSelect,
    items,
    currentId,
    queuedId,
    playingFrom,
    onPlay,
    onCreate,
    onRename,
    onDelete,
    onClear,
    onRemoveItem,
    onMoveItem,
    onAddUrls,
    curation,
    curating,
    onCurateExport,
    onCurateApply,
  } = props;

  // `null` means the name editor is closed; "" is a legitimate in-progress
  // value while the user is still typing, so the two cannot be conflated.
  const [draft, setDraft] = useState<string | null>(null);
  // The playlist Rename was pressed for, held by id rather than read from the
  // selection at save time: the picker stays usable while the form is open,
  // and saving used to rename whichever playlist was selected by then — so
  // "Chill" typed for one became the name of another.
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const renaming = renamingId !== null;
  const [showCurate, setShowCurate] = useState(false);
  // Delete and Empty cannot be undone and sit right beside Rename, so the first
  // click only arms them and a second within a few seconds does the deed. The
  // id is kept with the action so an armed button never fires on a playlist
  // picked since.
  const [armed, setArmed] = useState<{ action: "delete" | "clear"; id: number } | null>(null);

  const selected = playlists.find((p) => p.id === selectedId) ?? null;

  useEffect(() => {
    if (armed === null) return undefined;
    const timer = window.setTimeout(() => setArmed(null), CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [armed]);

  // Choosing another playlist disarms anything armed, and closes a rename form
  // opened for the old one, pre-filled with a name that is not this one's.
  // Adjusted during render rather than in an effect, so the stale form is
  // never painted for a frame against the new selection.
  const [seenId, setSeenId] = useState(selectedId);
  if (seenId !== selectedId) {
    setSeenId(selectedId);
    setArmed(null);
    if (renamingId !== null) {
      setRenamingId(null);
      setDraft(null);
    }
  }

  const submit = (): void => {
    if (draft === null) return;
    const name = draft.trim();
    if (name.length > 0) {
      if (renamingId !== null) onRename(renamingId, name);
      else onCreate(name);
    }
    setDraft(null);
    setRenamingId(null);
  };

  /** First click arms, second carries out. */
  const confirmThen = (action: "delete" | "clear", run: (id: number) => void): void => {
    if (selected === null) return;
    if (armed?.action === action && armed.id === selected.id) {
      setArmed(null);
      run(selected.id);
    } else {
      setArmed({ action, id: selected.id });
    }
  };
  const armedFor = (action: "delete" | "clear"): boolean =>
    armed !== null && armed.action === action && armed.id === selected?.id;

  const nameForm = draft !== null && (
    <form
      className="pl-name"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <input
        className="input"
        autoFocus
        value={draft}
        placeholder={renaming ? "New name" : "Playlist name"}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setDraft(null);
            setRenamingId(null);
          }
        }}
        aria-label={renaming ? "New playlist name" : "Playlist name"}
      />
      <button type="submit" className="btn is-primary">
        {renaming ? "Save" : "Create"}
      </button>
      <button
        type="button"
        className="btn is-ghost"
        onClick={() => {
          setDraft(null);
          setRenamingId(null);
        }}
      >
        Cancel
      </button>
    </form>
  );

  // No playlist chosen: the overview. Every playlist as a row, plus the two
  // ways to make more — by hand, or by having an assistant sort the library.
  if (selected === null) {
    return (
      <section className="aside" aria-label="Playlists">
        <header className="page-head">
          <div className="page-titles">
            <h2 className="page-title">Playlists</h2>
            <span className="page-sub">
              {playlists.length === 1 ? "1 playlist" : `${playlists.length} playlists`}
            </span>
          </div>
          <div className="page-actions">
            <button
              type="button"
              className="btn"
              onClick={() => setShowCurate(!showCurate)}
              aria-expanded={showCurate}
              title="Have an AI sort the library into playlists"
            >
              Curate with AI
            </button>
            <button
              type="button"
              className="btn is-primary"
              onClick={() => {
                setRenamingId(null);
                setDraft("");
              }}
            >
              <Icon name="plus" />
              New playlist
            </button>
          </div>
        </header>

        <div className="lib-list">
          {nameForm}

          {/* Choosing how a library splits into playlists is the one part of
              this the app has no business guessing at — and exactly what a
              language model is good at. So the app asks the question in a file
              and takes the answer back in another, without ever talking to a
              model itself. */}
          {showCurate && (
            <div className="curate">
              <p className="curate-note">
                Nothing here talks to a model. The library is written to a file and a plan is read
                back from one, so this works with whatever assistant you already have — or none.
              </p>
              <div className="curate-step">
                <button
                  type="button"
                  className="btn"
                  onClick={onCurateExport}
                  disabled={curating}
                >
                  {curation === null ? "1. Export library" : "1. Export again"}
                </button>
                {curation !== null && (
                  <>
                    <p className="curate-note">
                      {curation.tracks} tracks written. Point your AI at this folder and tell it to
                      follow <code>PROMPT.md</code>:
                    </p>
                    <code className="curate-path">{curation.dir}</code>
                  </>
                )}
              </div>
              <div className="curate-step">
                <button type="button" className="btn" onClick={onCurateApply} disabled={curating}>
                  2. Apply plan
                </button>
                <p className="curate-note">
                  Reads <code>plan.json</code> from that folder. It only ever adds — no playlist is
                  emptied or deleted, so running a plan twice is safe.
                </p>
              </div>
            </div>
          )}

          {playlists.length === 0 ? (
            <div className="pl-hint">
              <strong>No playlists yet</strong>
              <span>
                Create one, then paste YouTube links into it — each one is downloaded to the
                library and plays like any other track. Or use + on any library row.
              </span>
            </div>
          ) : (
            <>
              <div className="cols is-pl-index" aria-hidden="true">
                <span />
                <span>Name</span>
                <span className="is-num">Tracks</span>
                <span className="is-num">Length</span>
              </div>
              {playlists.map((playlist) => (
                <div className="row" key={playlist.id}>
                  <button
                    type="button"
                    className="row-main is-pl-index"
                    onClick={() => onSelect(playlist.id)}
                  >
                    <span className="pl-tile" aria-hidden="true">
                      <Icon name="playlist" />
                    </span>
                    <span className="row-stack">
                      <span className="row-title">{playlist.name}</span>
                    </span>
                    <span className="row-num">{playlist.itemCount}</span>
                    <span className="row-num">{span(playlist.seconds)}</span>
                  </button>
                </div>
              ))}
            </>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className="aside" aria-label={`Playlist ${selected.name}`}>
      <header className="page-head">
        <div className="page-titles">
          <button type="button" className="page-crumb" onClick={() => onSelect(null)}>
            Playlists
          </button>
          <h2 className="page-title">{selected.name}</h2>
          <span className="page-sub">
            {selected.itemCount === 1 ? "1 track" : `${selected.itemCount} tracks`}
            {selected.seconds > 0 && ` · ${span(selected.seconds)}`}
            {playingFrom && <span className="page-live"> · Playing in order</span>}
          </span>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn is-ghost"
            onClick={() => {
              setRenamingId(selected.id);
              setDraft(selected.name);
            }}
            title="Rename this playlist"
          >
            Rename
          </button>
          <button
            type="button"
            className={armedFor("clear") ? "btn is-ghost is-confirm" : "btn is-ghost"}
            disabled={items.length === 0}
            onClick={() => confirmThen("clear", onClear)}
            title={
              armedFor("clear")
                ? "Click again to remove every track — this cannot be undone"
                : "Remove every track from this playlist"
            }
          >
            {armedFor("clear") ? `Remove ${items.length}?` : "Empty"}
          </button>
          <button
            type="button"
            className={armedFor("delete") ? "btn is-ghost is-confirm" : "btn is-ghost"}
            onClick={() => confirmThen("delete", onDelete)}
            title={
              armedFor("delete")
                ? "Click again to delete — this cannot be undone"
                : "Delete this playlist — the audio files are kept"
            }
          >
            {armedFor("delete") ? "Delete playlist?" : "Delete"}
          </button>
          <button
            type="button"
            className="btn"
            onClick={onAddUrls}
            title="Paste one or many YouTube links into this playlist"
          >
            <Icon name="download" />
            Add from YouTube
          </button>
        </div>
      </header>

      <div className="lib-list">
        {nameForm}

        {items.length === 0 ? (
          <div className="pl-hint">
            <strong>This playlist is empty</strong>
            <span>Paste YouTube links into it, or add tracks from the library with the + on each row.</span>
          </div>
        ) : (
          <>
            <div className="cols is-pl" aria-hidden="true">
              <span className="is-num">#</span>
              <span>Title</span>
              <span className="is-num">Time</span>
              <span />
              <span />
            </div>
            {items.map((item, index) => {
              const classes = ["row"];
              if (item.id === currentId) classes.push("is-current");
              if (item.rating === -1) classes.push("is-buried");
              const missing = item.path === null;
              if (missing) classes.push("is-missing");

              return (
                <div className={classes.join(" ")} key={item.itemId}>
                  <button
                    type="button"
                    className="row-main is-pl"
                    onClick={() => onPlay(item)}
                    disabled={missing}
                    aria-current={item.id === currentId}
                    title={missing ? "The audio file for this track is missing" : item.title}
                  >
                    <span className="row-index">
                      <span className="row-n">{index + 1}</span>
                      <span className="row-eq" aria-hidden="true">
                        <i />
                        <i />
                        <i />
                      </span>
                    </span>
                    <span className="row-stack">
                      <span className="row-title">{item.title}</span>
                      <span className="row-sub">
                        {subtitle(item)}
                        {missing && <span className="row-warn"> · file missing</span>}
                      </span>
                    </span>
                    <span className="row-num">{clock(item.duration)}</span>
                    <span className={item.id === queuedId ? "row-mark is-next" : "row-mark"}>
                      {item.id === queuedId ? "Next" : ""}
                    </span>
                  </button>
                  <div className="row-tools">
                    <button
                      type="button"
                      className="icon"
                      onClick={() => onMoveItem(item.itemId, index - 1)}
                      disabled={index === 0}
                      aria-label={`Move ${item.title} up`}
                      title="Move up"
                    >
                      <Icon name="up" />
                    </button>
                    <button
                      type="button"
                      className="icon"
                      onClick={() => onMoveItem(item.itemId, index + 1)}
                      disabled={index === items.length - 1}
                      aria-label={`Move ${item.title} down`}
                      title="Move down"
                    >
                      <Icon name="down" />
                    </button>
                    <button
                      type="button"
                      className="icon"
                      onClick={() => onRemoveItem(item.itemId)}
                      aria-label={`Remove ${item.title} from the playlist`}
                      title="Remove from playlist"
                    >
                      <Icon name="close" />
                    </button>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>
    </section>
  );
}
