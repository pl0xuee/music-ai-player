import type { Track } from "../types";
import { creditFor, isGenerated, meaningfulGenre } from "../types";
import type { DeckId } from "../audio/player";
import { clock, key } from "../format";
import { Icon } from "./icons";

interface Props {
  track: Track | null;
  deck: DeckId;
  onRate: (rating: number) => void;
  /** Falls back to the row's stored length before the element reports one. */
  duration: number;
}

/**
 * The stage: what is playing, in the largest type in the interface.
 *
 * Scrubbing lives in the dock rather than here, where it is reachable whatever
 * the library is doing. This half is for reading at a glance from across a
 * desk, which is how the player is used — it sits behind an editor and gets
 * looked at, not operated.
 */
export function NowPlaying({ track, deck, duration, onRate }: Props) {
  const rating = track?.rating ?? 0;
  const tags = track === null ? [] : splitPrompt(track.prompt);
  const length = duration > 0 ? duration : (track?.duration ?? 0);

  // One plain line of facts rather than a row of labelled chips: everything in
  // it is self-describing ("128 BPM", "A minor", "4 plays"), so labels would
  // only be noise.
  const facts: string[] = [];
  if (track !== null) {
    if (isGenerated(track)) {
      facts.push(track.genre, `${track.bpm} BPM`, key(track.keyScale));
    } else {
      facts.push(creditFor(track).value);
      const genre = meaningfulGenre(track);
      if (genre !== null) facts.push(genre);
    }
    facts.push(clock(length));
    facts.push(track.playCount === 1 ? "1 play" : `${track.playCount} plays`);
  }

  return (
    <section className="now" aria-label="Now playing">
      <Cover track={track} />
      <div className="now-body">
        <div className="now-eyebrow">
          <span>{track === null ? "Ready" : "Now playing"}</span>
          {/* The deck letter is the key to the accent colour, so it is named
              rather than left for the user to infer. */}
          <span className="now-deck">Deck {deck}</span>
        </div>

        {track === null ? (
          <h1 className="now-title is-idle">Nothing playing</h1>
        ) : (
          <h1 className={`now-title ${titleScale(track.title)}`} title={track.title}>
            {track.title}
          </h1>
        )}

        <p className="now-meta">
          {track === null
            ? "Pick a track from the list, or press play to shuffle the library."
            : facts.filter((fact) => fact !== "").join("  ·  ")}
        </p>

        {tags.length > 0 && (
          <div className="prompt" aria-label="Prompt">
            {tags.map((tag) => (
              <span className="tag" key={tag}>
                {tag}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Rating acts on this track, so it sits beside it rather than in the
          transport, among controls that act on playback. */}
      {track !== null && (
        <div className="rate">
          <button
            type="button"
            className={rating === 1 ? "icon is-bordered is-on" : "icon is-bordered"}
            onClick={() => onRate(rating === 1 ? 0 : 1)}
            aria-pressed={rating === 1}
            title={rating === 1 ? "Unstar" : "Star this track"}
            aria-label="Star this track"
          >
            <Icon name="star" />
          </button>
          <button
            type="button"
            className={rating === -1 ? "icon is-bordered is-on" : "icon is-bordered"}
            onClick={() => onRate(rating === -1 ? 0 : -1)}
            aria-pressed={rating === -1}
            title={
              rating === -1 ? "Unbury" : "Bury this track so shuffle stops offering it"
            }
            aria-label="Bury this track"
          >
            <Icon name="bury" />
          </button>
        </div>
      )}
    </section>
  );
}

/**
 * Artwork for a track that has none: a small field of light whose hues come
 * from the title, so each track keeps the same face every time it plays and
 * neighbours in the list are told apart at a glance.
 */
export function Cover({ track, small = false }: { track: Track | null; small?: boolean }) {
  const seed = hash(track?.title ?? "");
  const h1 = seed % 360;
  const h2 = (h1 + 50 + ((seed >> 9) % 90)) % 360;
  const style = {
    "--h1": h1,
    "--h2": h2,
    "--ax": `${20 + ((seed >> 3) % 60)}%`,
    "--ay": `${15 + ((seed >> 5) % 50)}%`,
  } as React.CSSProperties;
  const classes = ["cover"];
  if (track === null) classes.push("is-idle");
  if (small) classes.push("is-small");
  return (
    <div className={classes.join(" ")} style={style} aria-hidden="true">
      <span className="cover-glyph">{track === null ? "♪" : initials(track.title)}</span>
    </div>
  );
}

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

function initials(title: string): string {
  const words = title.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  return words
    .slice(0, 2)
    .map((w) => Array.from(w.replace(/^[^\p{L}\p{N}]+/u, ""))[0] ?? "")
    .join("")
    .toUpperCase();
}

/**
 * Type size for the title, stepped down as it gets longer.
 *
 * A generated title is two or three words and wants to be the biggest thing on
 * screen. A YouTube title is a sentence with the upload date in it, and setting
 * that at the same size fills the stage and still ends in an ellipsis. Scaling
 * by length lets both be read: the short ones stay a headline, the long ones
 * shrink until they fit rather than being cut off.
 */
function titleScale(title: string): string {
  if (title.length > 62) return "is-tiny";
  if (title.length > 34) return "is-long";
  return "";
}

/** The generator writes prompts as comma-joined tags; show them as such. */
function splitPrompt(prompt: string): string[] {
  const seen = new Set<string>();
  return prompt
    .split(",")
    .map((part) => part.trim())
    .filter((part) => {
      if (part.length === 0 || seen.has(part)) return false;
      seen.add(part);
      return true;
    });
}
