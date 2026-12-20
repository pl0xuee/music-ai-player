/**
 * Regression tests for the audio path.
 *
 * Every test here reproduces a defect that shipped: revert the fix it names and
 * it fails. They drive the real `Player` against the fake browser objects in
 * `harness.ts`, on a manual clock, so a crossfade or a ten-second pause takes
 * no wall-clock time at all.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { deferred, flush, install, makeTrack } from "./harness.ts";
import { ShuffleBag } from "../src/audio/shuffle.ts";

/** Play the given list in order, then stop. */
function playInOrder(player, tracks) {
  player.setNextSelector((current) => {
    if (current === null) return tracks[0] ?? null;
    const at = tracks.findIndex((track) => track.id === current.id);
    return at === -1 ? null : (tracks[at + 1] ?? null);
  });
}

/* --- W1: the decks must stay out of the audio graph ------------------------ */

test("W1: no deck is ever wired into the AudioContext", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const [a, b] = [makeTrack(1), makeTrack(2)];
  playInOrder(player, [a, b]);
  await player.play(a);
  await harness.advance(1);

  // This is the whole reason the player sounds at all on Linux. WebKitGTK's
  // Web Audio *output* stops emitting about a second in — proven with a bare
  // OscillatorNode, so it is the destination itself, not the media source node
  // — and `createMediaElementSource` moves an element off the output device
  // and onto that dead path. Wiring a deck up here is silent in every test but
  // this one, and costs the user all sound a second after each track starts.
  for (const id of ["A", "B"]) {
    assert.equal(
      harness.ctx.deckGains.has(harness.deck(id)),
      false,
      `deck ${id} must play straight to the media backend, not through Web Audio`,
    );
  }

  // The analyser still has to be fed, so exactly one element does go through
  // the graph: the silent mirror the visualiser reads.
  assert.equal(harness.analysisIsWired(), true, "the analyser has nothing to measure");
  assert.notEqual(harness.analysisEl(), harness.deck("A"));
  assert.notEqual(harness.analysisEl(), harness.deck("B"));
});

test("W1: the analysis element follows the audible deck", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const [a, b] = [makeTrack(1), makeTrack(2)];
  playInOrder(player, [a, b]);
  await player.play(a);
  await harness.advance(2);

  const analysis = harness.analysisEl();
  assert.equal(analysis.src, harness.activeEl().src, "same track as the one being heard");
  assert.equal(analysis.paused, false, "and running, or the spectrum is flat");
  assert.ok(
    Math.abs(analysis.currentTime - harness.activeEl().currentTime) <= 0.2,
    "and roughly in step with it",
  );

  // A pause has to take the mirror down too, or the visualiser keeps dancing
  // to a track nobody is hearing.
  player.pause();
  assert.equal(analysis.paused, true);
});

test("W1: volume and the crossfade share el.volume", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const [a, b] = [makeTrack(1), makeTrack(2)];
  playInOrder(player, [a, b]);
  await player.play(a);
  await harness.advance(1);

  // A media element has one gain to give, so the deck's fader and the listening
  // volume have to be multiplied together before they reach it.
  player.setVolume(0.5);
  assert.equal(harness.activeEl().volume, 0.5, "full fader times half volume");

  player.setVolume(0);
  assert.equal(harness.activeEl().volume, 0, "silence is reachable");

  player.setVolume(1);
  assert.equal(harness.activeEl().volume, 1);

  // Mid-fade the two decks must still sum to roughly constant power rather
  // than both sitting at the listening volume.
  await harness.advance(12);
  assert.equal(player.isCrossfading, true);
  const outgoing = harness.activeEl().volume;
  const incoming = harness.idleEl().volume;
  assert.ok(
    Math.abs(outgoing * outgoing + incoming * incoming - 1) < 0.05,
    `equal power across the handover (got ${outgoing} and ${incoming})`,
  );
});

/* --- W2: the transport must not wait on the engine ------------------------- */

test("W2: resume updates the transport even if play() never settles", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const a = makeTrack(1);
  playInOrder(player, [a]);
  harness.setDuration(a.id, 30);

  await player.play(a);
  await harness.advance(3);
  player.pause();
  assert.equal(harness.last("statechange").playing, false);

  // WebKitGTK does not reliably settle the promise `play()` returns on a
  // resume. Gating the interface on it left the scrub frozen and the button
  // still reading "Play" while the audio ran — so hold it open here and the
  // transport must come back anyway.
  const el = harness.activeEl();
  const gate = { promise: null, resolve: null };
  gate.promise = new Promise((resolve) => {
    gate.resolve = resolve;
  });
  el.pendingPlay = gate;

  const resuming = player.resume();
  await flush();

  assert.equal(
    harness.last("statechange").playing,
    true,
    "the transport must report playback without waiting on the engine",
  );

  // The ticker has to be running, because it is what redraws the scrub and the
  // clock. Counted rather than measured off the element: the fake stays paused
  // until its deferred play() settles, so its own clock cannot move here, while
  // the real one is already playing by this point.
  const before = harness.progressTicks;
  await harness.advance(1);
  assert.ok(
    harness.progressTicks > before,
    "and the ticker must be running, so the scrub keeps being redrawn",
  );

  gate.resolve();
  await resuming;
});

test("W2: the ticker corrects a transport that has drifted out of step", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const a = makeTrack(1);
  playInOrder(player, [a]);
  harness.setDuration(a.id, 30);
  await player.play(a);
  await harness.advance(1);
  assert.equal(harness.last("statechange").playing, true);

  // The element stops without going through the player — an engine giving up
  // on a stream, which is exactly the case that used to leave the button
  // reading "Pause" forever.
  harness.activeEl().pause();
  await harness.advance(0.5);

  assert.equal(
    harness.last("statechange").playing,
    false,
    "whatever the elements are doing wins",
  );
});

test("W2: a deck left running with no track is not reported as playing", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const a = makeTrack(1);
  playInOrder(player, [a]);
  harness.setDuration(a.id, 30);
  await player.play(a);
  await harness.advance(1);
  assert.equal(player.isPlaying, true);

  // `stop` clears the deck. An element the engine leaves running afterwards —
  // an abandoned load whose play() resolved late — must not put the transport
  // back into "Pause" beside a stage reading "nothing playing".
  player.stop();
  const el = harness.activeEl();
  el.paused = false;
  el.ended = false;
  await harness.advance(0.5);

  assert.equal(player.isPlaying, false, "no track means not playing, whatever the element does");
  assert.equal(harness.last("statechange").playing, false);
});

test("W2: an element started from outside the player still updates the transport", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const a = makeTrack(1);
  playInOrder(player, [a]);
  harness.setDuration(a.id, 30);
  await player.play(a);
  await harness.advance(1);
  player.pause();
  assert.equal(harness.last("statechange").playing, false);

  // A media key the engine's own media session picked up: the element starts
  // again without this class being told. The ticker is stopped while paused, so
  // nothing would notice — the music would play on with the button reading
  // "Play" and the clock frozen.
  const el = harness.activeEl();
  el.paused = false;
  el.dispatch("play");
  await flush();

  assert.equal(
    harness.last("statechange").playing,
    true,
    "the transport must follow the element, whoever started it",
  );

  const before = harness.progressTicks;
  await harness.advance(1);
  assert.ok(harness.progressTicks > before, "and the ticker must be running again");
});

/* --- C1: a missing file must not kill the player silently ------------------ */

test("C1: a resolver that rejects mid-session does not strand the player", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const [a, b, c] = [makeTrack(1), makeTrack(2), makeTrack(3)];
  playInOrder(player, [a, b, c]);
  // The real resolver rejects when the row's file has gone; the type says it
  // resolves null, and nothing used to guard the difference.
  harness.unresolvable(b.id);

  assert.equal(await player.play(a), true);
  await harness.advance(1);
  // B could not be armed, so the preload asks again and queues C instead of
  // leaving the deck empty and the end of A to a hard cut.
  assert.equal(player.queuedTrack?.id, c.id);
  assert.equal(harness.last("queued").track?.id, c.id);

  // Run A out. The end of a track is where the unhandled rejection used to
  // escape: `advance()` threw, no event was emitted, and the transport was
  // left insisting it was still playing.
  await harness.advance(25);

  assert.equal(player.currentTrack?.id, c.id, "the bad row is stepped over, not fatal");
  assert.equal(player.isPlaying, true);
  assert.equal(harness.last("statechange").playing, true);
  assert.ok(
    harness.named("error").some((event) => event.payload.message.includes(b.title)),
    "the missing file is reported",
  );
});

test("C1: play() on a track with no file says the player stopped", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const track = makeTrack(1);
  harness.unresolvable(track.id);

  assert.equal(await player.play(track), false);
  assert.equal(harness.last("error").message.includes(track.title), true);
  // Without this the button keeps reading "Pause" for a player that will never
  // make another sound. `statechange` is deduplicated, so the guarantee is
  // about the state the transport is left holding rather than about an event
  // arriving: nothing may ever have claimed playback.
  assert.equal(
    harness.named("statechange").some((event) => event.payload.playing),
    false,
    "nothing may report playback for a track that never started",
  );
  assert.equal(player.isPlaying, false);
});

test("C1: a library whose files have all gone stops instead of spinning", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const tracks = [makeTrack(1), makeTrack(2), makeTrack(3), makeTrack(4)];
  // A selector that keeps offering rows, as the shuffle bag does.
  let at = 0;
  player.setNextSelector(() => {
    at += 1;
    return tracks[at % tracks.length] ?? null;
  });
  for (const track of tracks) harness.unresolvable(track.id);

  await player.skip();

  assert.equal(player.currentTrack, null);
  assert.equal(
    harness.named("statechange").some((event) => event.payload.playing),
    false,
    "nothing may report playback when every file has gone",
  );
  assert.equal(player.isPlaying, false);
  assert.ok(harness.resolveCalls.length <= 12, "the retry loop is bounded");
});

/* --- M1: a fade must not complete on wall-clock time while paused ---------- */

test("M1: pausing mid-crossfade freezes it until the user comes back", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const [a, b] = [makeTrack(1), makeTrack(2)];
  playInOrder(player, [a, b]);
  harness.setDuration(a.id, 20);
  harness.setDuration(b.id, 20);

  await player.play(a);
  // 20s track, 8s fade: the handover starts at t = 12.
  await harness.advance(13);
  assert.equal(player.isCrossfading, true);
  const incoming = harness.idleEl();
  assert.equal(incoming.paused, false);

  const changesBeforePause = harness.named("trackchange").length;
  player.pause();
  assert.equal(incoming.paused, true);
  const incomingAt = incoming.currentTime;
  // The fade is measured against the outgoing element's own clock, so this is
  // the clock that must stop. Nothing else has to be suspended to freeze the
  // handover — a paused element simply stops counting.
  const outgoingAt = harness.activeEl().currentTime;

  // Ten seconds away from the keyboard. The fade is eight seconds long.
  await harness.advance(10);
  assert.equal(
    harness.named("trackchange").length,
    changesBeforePause,
    "no track may change hands while nothing is playing",
  );
  assert.equal(player.isCrossfading, true);
  assert.equal(incoming.currentTime, incomingAt, "the incoming deck stayed put");
  assert.equal(
    harness.activeEl().currentTime,
    outgoingAt,
    "the clock the fade reads must stop too",
  );
  assert.equal(player.currentTrack?.id, a.id);

  // Coming back finishes the handover from where it was, not from where the
  // wall clock got to.
  await player.resume();
  assert.equal(harness.activeEl().paused, false);
  await harness.advance(2);
  assert.equal(player.isCrossfading, true, "about 5s of the fade were still to run");
  await harness.advance(6);
  assert.equal(player.currentTrack?.id, b.id, "the handover completes after the fade, not before");
});

/* --- M2: a cancelled fade must stay cancelled ------------------------------ */

test("M2: picking a track mid-fade is not undone by the fade that was cancelled", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const [a, b, chosen] = [makeTrack(1), makeTrack(2), makeTrack(3)];
  playInOrder(player, [a, b]);
  harness.setDuration(a.id, 20);
  harness.setDuration(b.id, 20);
  harness.setDuration(chosen.id, 20);

  await player.play(a);
  // Hold the incoming deck's play() open: that await is the window where a
  // user's click used to be silently reversed.
  const idle = harness.idleEl();
  const gate = { promise: null, resolve: null };
  gate.promise = new Promise((resolve) => {
    gate.resolve = resolve;
  });
  idle.pendingPlay = gate;

  await harness.advance(13);
  assert.equal(player.isCrossfading, true, "the fade has been claimed");

  // The user clicks a library row while the handover is still starting up.
  const chosenDeckId = player.activeDeck;
  await player.play(chosen);
  assert.equal(player.isCrossfading, false);
  const chosenVolume = harness.deck(chosenDeckId).volume;
  assert.ok(chosenVolume > 0, "the chosen track is audible");

  // …and only now does the incoming deck report that it started.
  gate.resolve();
  await harness.advance(1);

  assert.equal(player.currentTrack?.id, chosen.id);
  assert.equal(player.isCrossfading, false, "the cancelled fade must not be re-armed");
  assert.equal(
    harness.deck(chosenDeckId).volume,
    chosenVolume,
    "nothing may fade down the track the user just chose",
  );

  // Long enough for the resurrected fade to have completed and promoted the
  // deck `cancelFade` had already paused.
  await harness.advance(10);
  assert.equal(player.currentTrack?.id, chosen.id, "the chosen track is still the one playing");
  assert.equal(player.isPlaying, true);
});

test("M2: completeFade refuses to promote a deck that is not running", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const [a, b] = [makeTrack(1), makeTrack(2)];
  playInOrder(player, [a, b]);
  harness.setDuration(a.id, 20);
  harness.setDuration(b.id, 20);

  await player.play(a);
  await harness.advance(13);
  assert.equal(player.isCrossfading, true);

  // Something pauses the incoming deck behind the player's back.
  harness.idleEl().pause();
  await harness.advance(8);

  assert.equal(player.currentTrack, null, "a silent deck is never promoted");
  assert.deepEqual(harness.last("statechange"), { playing: false });
});

/* --- m1: a cancelled fade rewinds the deck it had started ------------------ */

test("m1: cancelling a fade rewinds the queued track to the top", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const [a, b] = [makeTrack(1), makeTrack(2)];
  playInOrder(player, [a, b]);
  harness.setDuration(a.id, 20);
  harness.setDuration(b.id, 20);

  await player.play(a);
  await harness.advance(15);
  const incoming = harness.idleEl();
  assert.ok(incoming.currentTime > 1, "the queued deck has been running for a few seconds");

  player.seek(2);
  assert.equal(player.isCrossfading, false);
  assert.equal(incoming.currentTime, 0, "or it would start further in every time");
});

/* --- m2: a short track must not fade from t = 0 ---------------------------- */

test("m2: a track shorter than the crossfade fades over half its length", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const [a, b] = [makeTrack(1, { duration: 6 }), makeTrack(2)];
  playInOrder(player, [a, b]);
  harness.setDuration(a.id, 6);
  harness.setDuration(b.id, 20);

  await player.play(a);
  const active = player.activeDeck;
  await harness.advance(1);
  assert.equal(player.isCrossfading, false, "a 6s track must be heard on its own first");
  await harness.advance(1.5);
  assert.equal(player.isCrossfading, false);

  // Half of six is three: the handover starts at t = 3, not t = 0.
  await harness.advance(1);
  assert.equal(player.isCrossfading, true);

  const fullVolume = harness.deck(active).volume;
  await harness.advance(0.5);
  assert.ok(
    harness.deck(active).volume < fullVolume,
    "the outgoing deck is on its way down",
  );

  // The fade being three seconds rather than the full eight is what lets it
  // finish inside what is left of the track. An 8-second fade would still be
  // climbing when the file ran out, and the handover would never complete.
  await harness.advance(3);
  assert.equal(
    player.currentTrack?.id,
    b.id,
    "the 3s handover completed within the 6s track",
  );
});

test("m2: a duration that is not a number never triggers a fade", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const [a, b] = [makeTrack(1), makeTrack(2)];
  playInOrder(player, [a, b]);
  await player.play(a);
  harness.activeEl().duration = Number.NaN;
  await harness.advance(2);
  assert.equal(player.isCrossfading, false);

  harness.activeEl().duration = 0;
  await harness.advance(2);
  assert.equal(player.isCrossfading, false);
});

/* --- m7: the last click wins ---------------------------------------------- */

test("m7: a second click while the first is still resolving wins", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const [slow, chosen] = [makeTrack(1), makeTrack(2)];
  player.setNextSelector(() => null);
  const gate = harness.stall(slow.id);

  const first = player.play(slow);
  await Promise.resolve();
  // Impatient second click, resolving immediately.
  assert.equal(await player.play(chosen), true);
  assert.equal(player.currentTrack?.id, chosen.id);

  // The first click's IPC finally answers.
  gate.resolve();
  assert.equal(await first, false, "the overtaken call reports that it did not start");
  await harness.advance(0.5);

  assert.equal(player.currentTrack?.id, chosen.id, "the track that landed last is the one playing");
  assert.equal(harness.activeEl().src, `track:${chosen.id}`);
  const changes = harness.named("trackchange").map((event) => event.payload.track?.id);
  assert.deepEqual(changes, [chosen.id], "and the stale one announced nothing");
});

/* --- transport basics ------------------------------------------------------ */

test("pause/resume keeps the position and reports both states", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const track = makeTrack(1);
  player.setNextSelector(() => null);
  await player.play(track);
  await harness.advance(3);
  const at = harness.activeEl().currentTime;

  player.pause();
  assert.deepEqual(harness.last("statechange"), { playing: false });
  await harness.advance(5);
  assert.equal(harness.activeEl().currentTime, at, "a paused deck does not move");

  await player.resume();
  assert.deepEqual(harness.last("statechange"), { playing: true });
  await harness.advance(1);
  assert.ok(harness.activeEl().currentTime > at);
});

test("a track that ends with nothing queued stops the player", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const track = makeTrack(1);
  harness.setDuration(track.id, 5);
  player.setNextSelector(() => null);

  await player.play(track);
  await harness.advance(6);

  assert.equal(player.currentTrack, null);
  assert.deepEqual(harness.last("statechange"), { playing: false });
});

/* --- m8: a skip plays the track the transport announced -------------------- */

test("m8: skip plays the queued track, so a shuffle cycle loses no draw", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const library = Array.from({ length: 6 }, (_, i) => makeTrack(i + 1));
  const bag = new ShuffleBag();
  bag.setLibrary(library);
  player.setNextSelector((current) => bag.next(current));

  const first = bag.next(null);
  assert.ok(first !== null);
  await player.play(first);
  await flush();

  const played = [first.id];
  for (let i = 0; i < 5; i += 1) {
    const announced = player.queuedTrack?.id;
    await player.skip();
    await flush();
    assert.equal(player.currentTrack?.id, announced, "skip plays what Next said");
    played.push(player.currentTrack?.id ?? -1);
  }
  assert.equal(new Set(played).size, 6, "six skips through six tracks hear all six");
});

/* --- review fixes: the interface lets go of what the player let go of ------- */

test("a fade cancelled by a skip clears the handover in the interface", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const [a, b, c] = [makeTrack(1), makeTrack(2), makeTrack(3)];
  playInOrder(player, [a, b, c]);
  await player.play(a);
  await harness.advance(13);
  assert.equal(player.isCrossfading, true);
  assert.ok(harness.last("crossfade").progress < 1);

  // The UI only drops `fade` on progress >= 1. Without a closing event a skip
  // left the accent blended and "Handing to" showing for the next track.
  await player.skip();
  assert.equal(player.isCrossfading, false);
  assert.ok(harness.last("crossfade").progress >= 1, "the cancelled fade is announced as over");
});

test("stop resets the scrub rather than leaving the last track's clock", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  let last = null;
  player.on("progress", (event) => {
    last = event;
  });
  const a = makeTrack(1);
  playInOrder(player, [a]);
  harness.setDuration(a.id, 30);
  await player.play(a);
  await harness.advance(5);
  assert.ok(last.position > 0);

  player.stop();
  assert.deepEqual(last, { track: null, position: 0, duration: 0 });
});

/* --- review fixes: two skips move two tracks ------------------------------- */

test("a second skip while the first is still resolving moves past it", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const tracks = [makeTrack(1), makeTrack(2), makeTrack(3), makeTrack(4)];
  const [a, b, c] = tracks;
  // Nothing armed, so the first skip has to go through a resolve.
  playInOrder(player, tracks);
  await player.play(a);
  await flush();
  // Throw the preload away so the skip cannot simply promote the idle deck.
  player.setNextSelector(() => null);
  player.requeue();
  await flush();
  assert.equal(player.queuedTrack, null);
  playInOrder(player, tracks);

  const gate = harness.stall(b.id);
  const first = player.skip();
  await Promise.resolve();
  // Second press lands while B's URL is still on its way.
  const second = player.skip();
  gate.resolve();
  await Promise.all([first, second]);
  await flush();

  assert.equal(player.currentTrack?.id, c.id, "two presses of Next, two tracks on");
});

test("skip hands over to the buffered idle deck instead of reloading it", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const [a, b, c] = [makeTrack(1), makeTrack(2), makeTrack(3)];
  playInOrder(player, [a, b, c]);
  await player.play(a);
  await flush();
  const idle = player.activeDeck === "A" ? "B" : "A";
  assert.equal(player.queuedTrack?.id, b.id);
  const resolvedBefore = harness.resolveCalls.filter((id) => id === b.id).length;

  await player.skip();
  await flush();

  assert.equal(player.currentTrack?.id, b.id);
  assert.equal(player.activeDeck, idle, "the deck B was buffered on is the one now playing");
  assert.equal(
    harness.resolveCalls.filter((id) => id === b.id).length,
    resolvedBefore,
    "B's file was not resolved a second time",
  );
  // A double skip right after a promotion goes on from B, not from A.
  await player.skip();
  await flush();
  assert.equal(player.currentTrack?.id, c.id);
});

test("the pause that precedes ended does not flip the transport to Play", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const a = makeTrack(1);
  playInOrder(player, [a]);
  await player.play(a);
  await harness.advance(1);
  const el = harness.activeEl();
  const reports = harness.named("statechange").length;

  el.paused = true;
  el.ended = true;
  el.dispatch("pause");
  assert.equal(harness.named("statechange").length, reports, "ended will advance; say nothing yet");
});

/* --- review fixes: a queued file that will not play is replaced ------------ */

test("a queued track whose file will not decode is replaced, not retried every tick", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const [a, b, c] = [makeTrack(1), makeTrack(2), makeTrack(3)];
  let skipB = false;
  player.setNextSelector((current) => {
    if (current === null || current.id === a.id) return skipB ? c : b;
    if (current.id === b.id) return c;
    return null;
  });
  const unplayable = [];
  player.on("unplayable", ({ track }) => unplayable.push(track.id));

  await player.play(a);
  await flush();
  assert.equal(player.queuedTrack?.id, b.id);

  // The engine refuses B's file after it was armed.
  skipB = true;
  harness.idleEl().dispatch("error");
  await flush();

  assert.deepEqual(unplayable, [b.id], "the selector's owner is told B is dead");
  assert.equal(player.queuedTrack?.id, c.id, "and something else is queued in its place");

  await harness.advance(25);
  assert.equal(player.currentTrack?.id, c.id);
});

test("a fade whose incoming play() fails is not re-attempted every tick", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const [a, b] = [makeTrack(1), makeTrack(2)];
  playInOrder(player, [a, b]);
  await player.play(a);
  await flush();
  const idle = harness.idleEl();
  idle.play = () => Promise.reject(new Error("unsupported codec"));

  await harness.advance(14);
  const errors = harness.named("error").filter((e) => e.payload.message === "unsupported codec");
  assert.equal(errors.length, 1, "one failure, one notice");
  assert.equal(player.isCrossfading, false);
  assert.ok(harness.last("crossfade").progress >= 1, "and the interface lets go of the fade");
});

/* --- review fixes: a discarded draw goes back into the bag ----------------- */

test("clicking another row returns the discarded shuffle draw", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const library = Array.from({ length: 6 }, (_, i) => makeTrack(i + 1));
  const bag = new ShuffleBag();
  bag.setLibrary(library);
  player.setNextSelector((current) => bag.next(current));
  player.on("discarded", ({ track }) => bag.unmark(track.id));

  const first = bag.next(null);
  await player.play(first);
  await flush();
  const remaining = bag.remaining;
  const drawn = player.queuedTrack;
  assert.ok(drawn !== null);

  // Audition a row that is neither playing nor queued.
  const pick = library.find((track) => track.id !== first.id && track.id !== drawn.id);
  bag.markPlayed(pick.id);
  await player.play(pick);
  await flush();

  // The click itself took one track and the new preload drew another; the
  // draw it replaced was handed back, so the bag is down by exactly those two.
  assert.equal(bag.remaining, remaining - 2 + 1);
  assert.notEqual(player.queuedTrack, null);
});

test("requeue replaces what is armed with what the selector says now", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const [a, b, c] = [makeTrack(1), makeTrack(2), makeTrack(3)];
  let next = b;
  player.setNextSelector(() => next);
  const discarded = [];
  player.on("discarded", ({ track }) => discarded.push(track.id));

  await player.play(a);
  await flush();
  assert.equal(player.queuedTrack?.id, b.id);

  next = c;
  player.requeue();
  await flush();
  assert.equal(player.queuedTrack?.id, c.id);
  assert.deepEqual(discarded, [b.id]);
});

test("a requeue while play() settles does not swallow the track change", async (t) => {
  const harness = install();
  t.after(() => harness.dispose());
  const { player } = harness;

  const [a, b] = [makeTrack(1), makeTrack(2)];
  player.setNextSelector(() => b);
  const hold = deferred();
  harness.activeEl().pendingPlay = hold;

  const started = player.play(a);
  await flush();
  // The URL has resolved and `a` is current, but its play() has not settled —
  // the moment a genre change or a library reload calls requeue.
  player.requeue();
  hold.resolve();
  assert.equal(await started, true, "the start still counts as started");
  await flush();

  const changes = harness.named("trackchange").map((event) => event.payload.track?.id);
  assert.deepEqual(changes, [a.id], "and the interface was told about it");
  assert.equal(player.queuedTrack?.id, b.id, "the start queued the next track itself");
});
