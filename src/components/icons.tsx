/**
 * The interface's icon set, in one place so every glyph shares a grid and a
 * stroke. Drawn on a 24-unit box, stroked rather than filled, and sized by CSS
 * (`.ico`) — never by the call site — so a toolbar and a table row agree.
 */
type Name =
  | "library"
  | "playlist"
  | "folder"
  | "download"
  | "sparkle"
  | "settings"
  | "search"
  | "refresh"
  | "plus"
  | "close"
  | "up"
  | "down"
  | "star"
  | "bury"
  | "volume"
  | "mute"
  | "shuffle"
  | "play"
  | "pause"
  | "prev"
  | "next";

const PATHS: Record<Name, React.ReactNode> = {
  library: (
    <>
      <path d="M4 5v14" />
      <path d="M8 5v14" />
      <path d="m12 5.5 3.6 13.3" />
      <path d="M17 5v14" />
    </>
  ),
  playlist: (
    <>
      <path d="M4 6h12" />
      <path d="M4 11h12" />
      <path d="M4 16h7" />
      <path d="M17 13v6" />
      <circle cx="15.2" cy="19" r="1.8" />
      <path d="M17 13l3-1" />
    </>
  ),
  folder: (
    <path d="M3.5 7A1.5 1.5 0 0 1 5 5.5h4l2 2.5h8A1.5 1.5 0 0 1 20.5 9.5V17A1.5 1.5 0 0 1 19 18.5H5A1.5 1.5 0 0 1 3.5 17Z" />
  ),
  download: (
    <>
      <path d="M12 4.5v10" />
      <path d="m8 11 4 4 4-4" />
      <path d="M5 19.5h14" />
    </>
  ),
  sparkle: (
    <>
      <path d="M11 4.5 12.6 9l4.4 1.6-4.4 1.6L11 16.7l-1.6-4.5L5 10.6 9.4 9Z" />
      <path d="M18 15.5l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6Z" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="2.6" />
      <path d="M12 3.5v2.2M12 18.3v2.2M20.5 12h-2.2M5.7 12H3.5M18 6l-1.6 1.6M7.6 16.4 6 18M18 18l-1.6-1.6M7.6 7.6 6 6" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="m15 15 4.5 4.5" />
    </>
  ),
  refresh: (
    <>
      <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" />
      <path d="M19.5 4.5v4h-4" />
    </>
  ),
  plus: (
    <>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </>
  ),
  close: (
    <>
      <path d="m6.5 6.5 11 11" />
      <path d="m17.5 6.5-11 11" />
    </>
  ),
  up: <path d="m6.5 14.5 5.5-5.5 5.5 5.5" />,
  down: <path d="m6.5 9.5 5.5 5.5 5.5-5.5" />,
  star: (
    <path d="M12 4.6l2.3 4.9 5.2.7-3.8 3.6 1 5.2-4.7-2.6-4.7 2.6 1-5.2L4.5 10.2l5.2-.7Z" />
  ),
  bury: (
    <>
      <path d="M5 7.5h14" />
      <path d="M9.5 7.5V5.5h5v2" />
      <path d="M6.7 7.5l.8 11h9l.8-11" />
    </>
  ),
  volume: (
    <>
      <path d="M4.5 9.5h3l4-3.5v12l-4-3.5h-3Z" />
      <path d="M15 9a4 4 0 0 1 0 6" />
      <path d="M17.5 6.5a7.5 7.5 0 0 1 0 11" />
    </>
  ),
  mute: (
    <>
      <path d="M4.5 9.5h3l4-3.5v12l-4-3.5h-3Z" />
      <path d="m15.5 9.5 5 5" />
      <path d="m20.5 9.5-5 5" />
    </>
  ),
  shuffle: (
    <>
      <path d="M4 7h3.5c4.5 0 4.5 10 9 10H20" />
      <path d="M4 17h3.5c1.8 0 2.8-1.6 3.6-3.4M13 10.4c.8-1.8 1.8-3.4 3.5-3.4H20" />
      <path d="m17.5 4.5 2.5 2.5-2.5 2.5" />
      <path d="m17.5 14.5 2.5 2.5-2.5 2.5" />
    </>
  ),
  play: <path className="is-fill" d="M8 5.3v13.4a.8.8 0 0 0 1.2.7l10.6-6.7a.8.8 0 0 0 0-1.4L9.2 4.6a.8.8 0 0 0-1.2.7Z" />,
  pause: (
    <>
      <rect className="is-fill" x="6.5" y="5" width="3.6" height="14" rx="1" />
      <rect className="is-fill" x="13.9" y="5" width="3.6" height="14" rx="1" />
    </>
  ),
  prev: (
    <>
      <path className="is-fill" d="M18 6.2v11.6a.7.7 0 0 1-1.1.6L8.6 12.6a.7.7 0 0 1 0-1.2l8.3-5.8a.7.7 0 0 1 1.1.6Z" />
      <rect className="is-fill" x="5.5" y="5.5" width="2.2" height="13" rx="1" />
    </>
  ),
  next: (
    <>
      <path className="is-fill" d="M6 6.2v11.6a.7.7 0 0 0 1.1.6l8.3-5.8a.7.7 0 0 0 0-1.2L7.1 5.6A.7.7 0 0 0 6 6.2Z" />
      <rect className="is-fill" x="16.3" y="5.5" width="2.2" height="13" rx="1" />
    </>
  ),
};

export function Icon({ name }: { name: Name }) {
  return (
    <svg className="ico" viewBox="0 0 24 24" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}
