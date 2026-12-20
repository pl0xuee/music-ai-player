import type { PanelView } from "./PanelTabs";
import type { Playlist } from "../types";
import { Icon } from "./icons";

interface Props {
  view: PanelView;
  onView: (view: PanelView) => void;
  trackCount: number;
  playlists: Playlist[];
  /** The playlist open in the main area, if the playlists view is showing one. */
  playlistId: number | null;
  onSelectPlaylist: (id: number | null) => void;
  onAddLocal: () => void;
  onImport: () => void;
  onGenerate: () => void;
  scanning: boolean;
  downloading: number;
  generating: boolean;
  /** Tracks left in the shuffle bag, and how many it holds when full. */
  bagRemaining: number;
  bagSize: number;
  onSettings: () => void;
  /**
   * Which drawer is showing. Each button toggles its drawer, so without these
   * the sidebar cannot say which press would close something rather than open it.
   */
  localOpen: boolean;
  importOpen: boolean;
  generatorOpen: boolean;
  settingsOpen: boolean;
}

function navClass(on: boolean): string {
  return on ? "nav-item is-on" : "nav-item";
}

/**
 * The sidebar: where to look, and the three ways the library grows.
 *
 * All three sources land in the same table and play through the same decks, so
 * they sit together under one heading. Each shows its own activity while it
 * runs, because all three keep going with their drawer shut and the window in
 * the tray.
 */
export function Rail(props: Props) {
  const {
    view,
    onView,
    trackCount,
    playlists,
    playlistId,
    onSelectPlaylist,
    onAddLocal,
    onImport,
    onGenerate,
    scanning,
    downloading,
    generating,
    bagRemaining,
    bagSize,
    onSettings,
    localOpen,
    importOpen,
    generatorOpen,
    settingsOpen,
  } = props;

  return (
    <nav className="rail" aria-label="Sidebar">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24">
            <path d="M5 16V8M9 19V5M13 15V9M17 18V6M21 14v-4" />
          </svg>
        </span>
        <span className="brand-name">Music AI Player</span>
      </div>

      <div className="nav-group">
        <button
          type="button"
          className={navClass(view === "library")}
          onClick={() => onView("library")}
          aria-current={view === "library" ? "page" : undefined}
        >
          <Icon name="library" />
          <span className="nav-label">Library</span>
          <span className="nav-count">{trackCount}</span>
        </button>
        <button
          type="button"
          className={navClass(view === "playlists" && playlistId === null)}
          onClick={() => {
            onSelectPlaylist(null);
            onView("playlists");
          }}
          aria-current={view === "playlists" && playlistId === null ? "page" : undefined}
        >
          <Icon name="playlist" />
          <span className="nav-label">Playlists</span>
          <span className="nav-count">{playlists.length}</span>
        </button>
      </div>

      {playlists.length > 0 && (
        <div className="nav-group is-scroll">
          {playlists.map((playlist) => {
            const on = view === "playlists" && playlistId === playlist.id;
            return (
              <button
                key={playlist.id}
                type="button"
                className={on ? "nav-item is-sub is-on" : "nav-item is-sub"}
                onClick={() => {
                  onSelectPlaylist(playlist.id);
                  onView("playlists");
                }}
                aria-current={on ? "page" : undefined}
                title={playlist.name}
              >
                <span className="nav-label">{playlist.name}</span>
                <span className="nav-count">{playlist.itemCount}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="nav-group">
        <span className="nav-heading">Add music</span>
        <button
          type="button"
          className={navClass(localOpen)}
          onClick={onAddLocal}
          aria-expanded={localOpen}
          title="Add music already on this machine"
        >
          <Icon name="folder" />
          <span className="nav-label">From a folder</span>
          {scanning && <span className="nav-busy" title="Scanning folders" />}
        </button>
        <button
          type="button"
          className={navClass(importOpen)}
          onClick={onImport}
          aria-expanded={importOpen}
          title="Paste YouTube links"
        >
          <Icon name="download" />
          <span className="nav-label">From YouTube</span>
          {downloading > 0 && (
            <span className="nav-busy" title={`${downloading} downloading or waiting`}>
              {downloading}
            </span>
          )}
        </button>
        <button
          type="button"
          className={navClass(generatorOpen)}
          onClick={onGenerate}
          aria-expanded={generatorOpen}
          title="Render new tracks on the GPU"
        >
          <Icon name="sparkle" />
          <span className="nav-label">Generate</span>
          {generating && <span className="nav-busy" title="Generating" />}
        </button>
      </div>

      <div className="rail-spacer" />

      <div className="nav-group">
        {/* The shuffle bag. It empties as the library is played through and
            only refills once everything has had a turn, so this is a real
            reading of how much is left to hear rather than a decoration. */}
        {bagSize > 0 && (
          <div
            className="bag"
            title={`${bagRemaining} of ${bagSize} still to play before anything repeats`}
          >
            <div className="bag-line">
              <Icon name="shuffle" />
              <span>Shuffle</span>
              <span className="bag-count">
                {bagRemaining} of {bagSize} left
              </span>
            </div>
            <div className="bag-tube">
              <div
                className="bag-fill"
                style={{ width: `${Math.round((bagRemaining / bagSize) * 100)}%` }}
              />
            </div>
          </div>
        )}
        <button
          type="button"
          className={navClass(settingsOpen)}
          onClick={onSettings}
          aria-expanded={settingsOpen}
        >
          <Icon name="settings" />
          <span className="nav-label">Settings</span>
        </button>
      </div>
    </nav>
  );
}
