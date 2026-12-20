import type { PlayerCrossfade } from "../audio/player";
import type { Track } from "../types";
import { isGenerated } from "../types";
import { clock } from "../format";
import { Icon } from "./icons";
import { Cover } from "./NowPlaying";
import { subtitle } from "./LibraryPanel";

interface Props {
  playing: boolean;
  canPlay: boolean;
  onToggle: () => void;
  onPrevious: () => void;
  onSkip: () => void;
  volume: number;
  onVolume: (level: number) => void;
  current: Track | null;
  queued: Track | null;
  fade: PlayerCrossfade | null;
  position: number;
  duration: number;
  onSeek: (seconds: number) => void;
  /** The arriving deck's colour, or null when nothing is handing over. */
  incoming: string | null;
}

/**
 * The dock: the controls that must work whatever the library is showing.
 *
 * The scrub bar doubles as the handover display. During a crossfade the
 * arriving deck's colour washes in from the right end in step with the fade,
 * so the one place the eye already goes for position also answers "what is
 * coming, and how soon" — no second meter to read or explain.
 */
export function Transport(props: Props) {
  const {
    playing,
    canPlay,
    onToggle,
    onPrevious,
    onSkip,
    volume,
    onVolume,
    current,
    queued,
    fade,
    position,
    duration,
    onSeek,
    incoming,
  } = props;

  const fading = fade !== null && fade.progress < 1;
  const length = duration > 0 ? duration : (current?.duration ?? 0);
  const played = length > 0 ? Math.min(position / length, 1) : 0;

  return (
    <footer className={playing ? "dock is-playing" : "dock"} aria-label="Transport">
      <div className="dock-now">
        <Cover track={current} small />
        <div className="dock-now-text">
          <span className="dock-now-title" title={current?.title}>
            {current === null ? "Nothing playing" : current.title}
          </span>
          <span className="dock-now-sub">{current === null ? "" : subtitle(current)}</span>
        </div>
      </div>

      <div className="dock-center">
        <div className="dock-controls">
          <button
            type="button"
            className="step"
            onClick={onPrevious}
            disabled={!canPlay || current === null}
            aria-label="Restart, or back to the previous track"
            title="Restart · press again for the previous track"
          >
            <Icon name="prev" />
          </button>
          <button
            type="button"
            className="play"
            onClick={onToggle}
            disabled={!canPlay}
            aria-label={playing ? "Pause" : "Play"}
            title={playing ? "Pause" : "Play"}
          >
            <Icon name={playing ? "pause" : "play"} />
          </button>
          <button
            type="button"
            className="step"
            onClick={onSkip}
            disabled={!canPlay}
            aria-label="Skip to next track"
            title="Next track"
          >
            <Icon name="next" />
          </button>
        </div>

        <div className="scrub">
          <span className="scrub-time is-elapsed">{length > 0 ? clock(position) : "–:––"}</span>
          <div className="scrub-rail">
            <div className="scrub-track" />
            <div className="scrub-played" style={{ width: `${played * 100}%` }} />
            {/* Grows from the right as the handover runs, in the colour of the
                deck that is arriving. */}
            <div
              className="scrub-incoming"
              style={{
                width: fading ? `${(fade?.progress ?? 0) * 100}%` : "0%",
                // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
                ...({ "--incoming": incoming ?? "transparent" } as React.CSSProperties),
              }}
            />
            <div className="scrub-head" style={{ left: `${played * 100}%` }} />
            <input
              className="scrub-input"
              type="range"
              min={0}
              max={length > 0 ? length : 1}
              step={0.1}
              value={Math.min(position, length)}
              disabled={current === null || length === 0}
              aria-label="Seek"
              aria-valuetext={`${clock(Math.min(position, length))} of ${clock(length)}`}
              onChange={(event) => onSeek(Number(event.target.value))}
              onKeyDown={(event) => {
                // The fine step is for the mouse, so a drag lands where the
                // pointer is. From the keyboard it would make every arrow press
                // a tenth of a second, so the keys get the jumps every player
                // uses instead.
                const jump: Record<string, number> = {
                  ArrowRight: 5,
                  ArrowUp: 5,
                  ArrowLeft: -5,
                  ArrowDown: -5,
                  PageUp: 30,
                  PageDown: -30,
                };
                const by = jump[event.key];
                if (by === undefined || length === 0) return;
                event.preventDefault();
                onSeek(Math.max(0, Math.min(length, position + by)));
              }}
            />
          </div>
          <span className="scrub-time">
            {length > 0 ? `-${clock(Math.max(0, length - position))}` : "–:––"}
          </span>
        </div>
      </div>

      <div className="dock-side">
        <div
          className={fading ? "next is-fading" : "next"}
          style={
            // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
            ({ "--incoming": incoming ?? "transparent" } as React.CSSProperties)
          }
          title={queued?.title}
        >
          <span className="next-key">{fading ? "Fading into" : "Up next"}</span>
          <span className="next-title">
            {queued === null
              ? "Nothing queued"
              : isGenerated(queued)
                ? `${queued.title} · ${queued.bpm} BPM`
                : queued.title}
          </span>
        </div>

        <div className="vol">
          <Icon name={volume === 0 ? "mute" : "volume"} />
          <input
            className="range is-vol"
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            onChange={(event) => onVolume(Number(event.target.value))}
            aria-label="Volume"
            // Drawn on the track itself, so the level reads without hunting
            // for the handle.
            // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
            style={({ "--level": volume } as React.CSSProperties)}
          />
        </div>
      </div>
    </footer>
  );
}
