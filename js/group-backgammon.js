// ===================================================================
// GROUP BACKGAMMON — backgammon in a real two-member group
// ===================================================================
// The multiplayer twin of the solo backgammon pane (js/games.js),
// on the group-games engine (js/group-games.js): the match record
// lives in the group's extra_3 file, its transcript is the state,
// and every action is one verify-and-append upload. Group chess
// (js/group-chess.js) is the structural template — this module
// renders the pane body groupGamesHtml dispatches to, and owns
// the backgammon interaction state the same way.
//
// The board is composed in DISPLAY space: the viewer's side is
// always 'w' at the bottom, exactly the solo renderer's
// convention, so the shared renderer (bgBoardSvgFor) and the
// whole turn-composition walk (forced source, combined offers,
// dice-use faces) carry over unchanged. The display view is the
// replay of the display transcript — the real events with the
// roll-off's dice swapped for a black viewer — and the
// transcript's mover-relative notation is invariant under that
// flip, so a turn composed on the display board uploads as the
// very event the real transcript replays.
//
// A turn is two uploads at most: the roll first (an `r` event —
// once it stands in the shared transcript it can neither
// evaporate nor be re-rolled), then the composed turn, built
// locally step by step and uploaded whole once complete.
// Nothing uploads mid-composition, and a finished composition
// still waits: the turn commits only when the player validates
// it from the board cluster (Validate), and until then Cancel
// throws the composed steps away where they were composed —
// a purely local reset, no write, no trace. An uploaded turn
// is played: it is never undone.
//
// The roll's upload does not gate the composition it enables.
// The dice are the rolling client's own, known the moment they
// are cast, so the working turn starts on the roll's
// optimistic record at once and selection and steps run while
// the upload is still in flight — the flight is seconds on a
// real connection, and none of it is the player's to wait out.
// The working turn is bound to that flight (work.flight):
// Validate pressed mid-flight chains the commit behind it and
// the turn appends to the landed record through the standing
// tip check, never on top of a roll that has not landed. The
// flight's outcome is the composition's fate: landed, the work
// is record-bound and ordinary; refused (the record moved),
// the premise is gone and the work drops with it; a transport
// failure suspends the work under the failed bar that now
// carries the roll — Retry re-uploads the roll and restores
// the composition over it, Dismiss discards the roll and the
// composition together and the pane repaints to the pre-roll
// state. The game creation that carries the opening roll is
// the same shape: the opener composes over its flight on the
// same binding. The cube rides the same rule —
// the offer spends the offerer's action, the answer is the
// offeree's — and presents as an inline banner in the pane,
// never a modal: it may wait hours for the answer. The action
// that ends a game folds it into the match in the same upload
// (foldBgRecord): score, tallies, and the retained stub the
// between-games pane holds the final board from.
//
// No bot opponent and no difficulty: both sides are human.
// The one automation is the viewer's own: once a game is a
// pure race the viewer may hand their own turns to race
// auto-play (solo's mode, ported) — it rolls, plays at Hard
// and commits through the same paths their own taps take, so
// an auto-played turn is indistinguishable in the record.
// Demo stays out (D5) — this pane is the real-group one,
// reached only through the sharing adapter's group games.
// ===================================================================

import state from './state.js';
import { esc, showToast, showConfirmAction } from './utils.js';
import { t } from './i18n.js';
import { lucideIcon } from './icons.js';
import {
  BG_BAR, BG_OFF, replayTranscript, legalPlays, applyStep, stepsToNotation,
  notationToSteps, openingRoll, otherSide, cubeAlreadyDecidesMatch,
  cubeMatchContext, matchCrawfordPending, combinedFromPlays,
  botChoosePlay, bgRaceAutoEligible,
} from './backgammon.js';
import {
  bgBoardSvgFor, bgCellAriaLabelFor, bgMovesHtmlFor, bgRollDiceSvg,
  bgTargetSlots, bgForcedSource, lastBotMoveHighlight, diceUseStates,
  nextBgFocus, segBtn, switchBadgeHtml, boardFocusRestore, BG_STEP_MS,
} from './games.js';
import { emptyGameFile, joinedPairOf, pendingActorOf, foldBgRecord, yourMoveGames } from './group-games.js';
import { visibleGameKeys } from './games-visibility.js';
import { avatarDot, memberLabel } from './sharing-ui.js';

const BG_MATCH_LENGTHS = [3, 5, 7, 11];

// ── Session state ───────────────────────────────────────────────
// Interaction state only — the record lives in the adapter and
// is re-read on every render, so a remote install is picked up
// by the next repaint with nothing to reconcile here. The
// working turn is the one exception: it is composed locally
// (display space) and exists only until it uploads whole.

let _ctx = null;          // { groupId, memberId } — the open pane's group and viewer
let _work = null;         // { dice, base, state, plays, steps, localRoll, flight } — the turn being
                          // composed, display space; localRoll is the auto driver's locally-held roll
                          // (its dice, not yet on any record) or null for a record-bound turn;
                          // flight is the upload the composition is bound to while its premise —
                          // the roll, or the creation carrying the opening roll — is still
                          // travelling, or null once the premise stands in the record
let _suspendedWork = null; // a composition whose base upload failed in transport: it waits,
                          // unpainted, under the failed bar that carries its roll — Retry
                          // restores it over the landed roll, Dismiss discards it with the roll
let _flight = null;       // { promise } — the upload now in flight; promise resolves with its
                          // outcome ('landed' | 'transport' | 'refused') once it settles
let _sel = null;          // selected display slot | BG_BAR | null
let _focusCell = 0;       // the roving-tabindex cell key (display space)
let _anim = null;         // the running glide's current frame, or null
let _animTimer = null;
let _passTimer = null;    // the no-legal-play pass beat
let _auto = false;        // race auto-play on/off — session state
                          // only, never written to any record: a
                          // reload mid-race restores the game with
                          // auto-play off
let _autoTimer = null;    // the auto turn's scheduled beat
let _sending = null;      // { record } — the optimistic record while its upload flies
let _failed = null;       // { record, baseTip } — a failed upload, kept for its retry
let _refreshHeld = false; // an external repaint waiting out a send, a glide or a composition
let _painted = null;      // { id, events } — the game the last paint showed, display events
let _matchLength = 11;    // the creation card's race length (D4: default 11)
let _showCreate = false;  // the creation card stands in for a finished match's result
let _focusBoard = false;  // hand focus back to the board on the next paint (a cube answer)
const _pendingUploads = new Set(); // group ids with an upload in flight (the guard)
const _settleAttempts = new Set(); // tips of unfolded finishes this client already tried to settle

/** Name the pane's group and viewer (called from group-chess's
 *  context setter). A new group resets the interaction state —
 *  a turn composed against another group's board must never
 *  survive into this one. */
export function setGroupBgContext(groupId, member) {
  if (_ctx?.groupId !== groupId) {
    _work = null; _suspendedWork = null; _flight = null;
    _sel = null; _sending = null; _failed = null;
    _painted = null; _showCreate = false; _matchLength = 11;
    _settleAttempts.clear();
    _stopAnim();
    _stopAuto();
    if (_passTimer) { clearTimeout(_passTimer); _passTimer = null; }
  }
  _ctx = { groupId, memberId: member?.member_id || null };
}

/** A game switch drops the backgammon interaction state, as the
 *  chess pane drops its selection: a half-composed turn was
 *  never uploaded, so nothing on the record is lost. */
export function resetGroupBgInteraction() {
  _work = null; _suspendedWork = null; _flight = null; _sel = null; _painted = null;
  _stopAnim();
  _stopAuto();
  if (_passTimer) { clearTimeout(_passTimer); _passTimer = null; }
}

function _stopAnim() {
  if (_animTimer) { clearTimeout(_animTimer); _animTimer = null; }
  _anim = null;
}

// ── Reads ───────────────────────────────────────────────────────

function _group() {
  if (!_ctx || !state.sharing?.getAllGroups) return null;
  return state.sharing.getAllGroups().find(g => g.id === _ctx.groupId) || null;
}

function _bgState() {
  if (!_ctx || !state.sharing?.getGroupGame) return null;
  return state.sharing.getGroupGame(_ctx.groupId, 'backgammon');
}

function _pair(group) { return joinedPairOf(group); }

function _opponentId(group) {
  return _pair(group).find(id => id !== _ctx?.memberId) || null;
}

function _memberName(group, memberId) {
  const row = group?.members?.find(m => m.member_id === memberId) || null;
  return row ? memberLabel(row) : t('groups.routing_former_member');
}

/** My side in a record's match ('w' | 'b'), or null with no
 *  match standing. */
function _mySide(record) {
  const players = record?.match?.players;
  if (!players) return null;
  return players.w === _ctx?.memberId ? 'w' : 'b';
}

/** The state the pane paints: while an upload flies, the board
 *  shows the optimistic record (the action is already played
 *  locally); the installed state returns the moment it settles. */
function _displayState() {
  const s = _bgState();
  if (!s) return null;
  if (!_sending) return s;
  const record = _sending.record;
  const view = record.game ? replayTranscript(record.game.events) : null;
  return { ...s, record, view, pendingActor: pendingActorOf('backgammon', record, view) };
}

// ── Display space ───────────────────────────────────────────────
// The transcript as the viewer reads it: for a black viewer the
// roll-off's dice swap places (and with them the opening turn's
// dice prefix, which echoes the pair), which replays to the
// flipped game — 'w' is the viewer, the first mover is who the
// swapped dice say, and every later event is already
// side-agnostic or mover-relative, so nothing else changes.

function _displayEvents(events, mySide) {
  if (!events || mySide === 'w') return events;
  // The roll-off turn echoes the o event's dice in its prefix
  // (the pair in w,b order), so swapping the o digits swaps
  // that one prefix too; every later roll is the mover's own
  // r event and travels unchanged with its turn.
  let swapTurnDice = false;
  return events.map(ev => {
    if (ev.startsWith('o') && ev.length >= 3) { swapTurnDice = true; return `o${ev[2]}${ev[1]}`; }
    if (swapTurnDice && /^[1-6][1-6]:/.test(ev)) { swapTurnDice = false; return `${ev[1]}${ev[0]}${ev.slice(2)}`; }
    return ev;
  });
}

function _displayView(events, mySide) {
  if (!events) return null;
  return replayTranscript(_displayEvents(events, mySide));
}

/** The display transcript, exported for the suite: the
 *  composition pins build their steps from the same swapped
 *  replay the pane composes on. */
export function groupBgDisplayEvents(events, mySide) {
  return _displayEvents(events, mySide);
}

/** Is the standing game a pure race for this member? The
 *  engine's predicate (bgRaceAutoEligible) reads the position
 *  from White's seat, so it is evaluated on the member's
 *  display replay — the same replay the pane composes on,
 *  which deals the member the 'w' seat whatever colour the
 *  record gives them. Exported for the suite: the gate the
 *  auto-play entry and its driver both read is pinned where
 *  it is derived. */
export function groupBgRaceEligible(record, memberId) {
  if (!record?.game || !record.match) return false;
  const side = record.match.players?.w === memberId ? 'w'
    : record.match.players?.b === memberId ? 'b' : null;
  if (!side) return false;
  const dv = _displayView(record.game.events, side);
  return !!dv && dv.status === 'playing' && bgRaceAutoEligible(dv.state);
}

/** The roll the board shows, derived from the display
 *  transcript: the last dice an `r`, the roll-off or a played
 *  turn carries, with their mover — the side to move while the
 *  roll stands unplayed, the mover once it is played. The spent
 *  uses derive from the live turn, exactly as solo's do: a
 *  glide's consumed dice, the working turn's steps, nothing
 *  while a roll still waits to be played. One roll is not on
 *  the transcript yet: the auto driver's, held locally until
 *  its turn's upload carries it — the working turn itself is
 *  its source, mover the viewer, nothing spent but its steps. */
function _shownDice(displayEvents, work, anim) {
  let dice = null, mover = null, played = false, turn = null;
  if (work?.localRoll) {
    // The auto driver's locally-held roll: its dice ride on
    // the working turn, not yet on the transcript the scan
    // below reads — left to the scan, the board would show
    // the opponent's last turn's dice over this composition.
    dice = work.localRoll; mover = 'w'; played = false;
  } else for (const ev of displayEvents) {
    if (ev.startsWith('o')) {
      turn = ev[1] > ev[2] ? 'w' : 'b';
      dice = [Number(ev[1]), Number(ev[2])]; mover = turn; played = false;
      continue;
    }
    if (ev.startsWith('r')) { dice = [Number(ev[1]), Number(ev[2])]; mover = turn; played = false; continue; }
    const m = /^([1-6])([1-6]):/.exec(ev);
    if (m) {
      dice = [Number(m[1]), Number(m[2])]; mover = turn; played = true;
      turn = otherSide(turn);
    }
  }
  if (!dice) return null;
  let spent = 'all';
  if (anim && anim.side === mover) spent = anim.spentDies;
  else if (work && mover === 'w') spent = work.steps.map(s => s.die);
  else if (!played) spent = [];
  return { entries: diceUseStates(dice, spent), side: mover };
}

// ── The working turn ────────────────────────────────────────────
// Solo's composition walk, verbatim in shape: the plays of the
// roll are enumerated once, each tap filters them to the plays
// that take the tapped step, a forced single source selects
// itself, and combined (sum-of-the-dice) landings are offered
// where the engine proves them unambiguous.

function _nextSteps() {
  if (!_work) return [];
  const depth = _work.steps.length;
  const seen = new Set();
  const out = [];
  for (const p of _work.plays) {
    const s = p.steps[depth];
    if (!s) continue;
    const k = `${s.from}>${s.to}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s);
  }
  return out;
}

function _combinedTargets() {
  if (!_work || _sel === null) return new Map();
  // Solo's rule (bgCombinedTargets in games.js), on this
  // pane's selection: only the selected source's combined
  // moves are offered — combinedFromPlays keys its offers
  // `${from}>${to}` in slots, the renderer wants them by
  // destination slot — and a destination a single step
  // already reaches from this source is left to that step:
  // a tap there plays the step, never a combined move (this
  // checker's own, or another's that happens to land on the
  // same point).
  const singleTos = new Set(_nextSteps().filter(s => s.from === _sel).map(s => s.to));
  const raw = combinedFromPlays(_work.plays, _work.steps.length, _work.state, 'w');
  const out = new Map();
  for (const [key, pair] of raw) {
    if (pair.steps[0].from !== _sel) continue;
    const to = Number(key.split('>')[1]);
    if (singleTos.has(to)) continue;
    out.set(to, pair);
  }
  return out;
}

function _syncSel() {
  if (!_work) { _sel = null; return; }
  const options = _nextSteps();
  const forced = bgForcedSource(options);
  if (forced !== null) { _sel = forced; return; }
  if (_sel !== null && !options.some(s => s.from === _sel)) _sel = null;
}

function _startWork(dice, displayView, localRoll = null) {
  if (_passTimer) { clearTimeout(_passTimer); _passTimer = null; }
  _work = {
    dice, base: displayView.state, state: displayView.state,
    plays: legalPlays(displayView.state, 'w', dice), steps: [], localRoll,
    flight: null,
  };
  _sel = null;
  _syncSel();
  _armPassBeat();
}

/** A roll with no legal play commits its pass after a beat,
 *  exactly as solo's does — the turn is real, it just has no
 *  steps, and the record must still carry it. It is the one
 *  commit with no validation step: nothing was composed, so
 *  there is nothing to validate and nothing to cancel. Armed
 *  when a working turn starts, and again when a suspended one
 *  is restored (its original beat died with the flight that
 *  failed under it); a beat that fires while the base upload
 *  still flies chains behind it in _commitWork. */
function _armPassBeat() {
  if (!_work || _nextSteps().length) return;
  if (_passTimer) { clearTimeout(_passTimer); _passTimer = null; }
  _passTimer = setTimeout(() => {
    _passTimer = null;
    if (_work) _commitWork();
  }, 900);
}

/** Throw away a working turn's composed steps: the working
 *  turn rebuilt from its own base — the position the standing
 *  roll left — with the roll's plays enumerated afresh. The
 *  composition never left this client, so the reset is purely
 *  local: no upload, no transcript change, the record exactly
 *  as it stood. Solo's Undo turn (gamesBgUndoTurn) is the same
 *  rebuild on the same model. Null when there is nothing to
 *  discard. Exported for the suite, as the turn-event builder
 *  is: the reset is pinned where it is written. */
export function groupBgResetWork(work) {
  if (!work || !work.steps.length) return null;
  return {
    dice: work.dice, base: work.base, state: work.base,
    plays: legalPlays(work.base, 'w', work.dice), steps: [],
    localRoll: work.localRoll || null,
    // The reset composition stands on the same premise as the
    // one it replaces: a base upload still in flight stays its
    // flight, so a commit queued against the old object can
    // never land on the new one, and this one chains the same.
    flight: work.flight || null,
  };
}

/** Begin the working turn when the record says the roll stands
 *  and the action is mine — the opening roll-off, my uploaded
 *  roll (its optimistic paint, or a reload that finds it
 *  standing): the dice are already on the shared record, so
 *  composition starts where the record left it. The record
 *  read here is the display one, optimistic while an upload
 *  flies: a work that starts over a flight — the game creation
 *  carrying the opening roll is the one that reaches this
 *  path mid-flight — binds to that flight, exactly as
 *  groupBgRoll binds its own, and every other flight's
 *  optimistic state fails the premises below on its own (a
 *  turn upload's action has passed, an answered offer's has
 *  moved on), so no flight needs naming here. A suspended
 *  composition bars a fresh start outright: its restore or
 *  discard at its own flight's settle is the only way forward. */
function _maybeStartWork(s, displayView) {
  if (_work || _suspendedWork || _anim || _failed) return;
  if (!s || s.state !== 'ok' || !s.record?.game || !displayView) return;
  if (displayView.status !== 'playing' || displayView.pendingOffer) return;
  if (!displayView.pendingDice || displayView.turn !== 'w') return;
  if (s.pendingActor !== _ctx.memberId) return;
  _startWork(displayView.pendingDice, displayView);
  if (_sending && _flight && _work) _work.flight = _flight;
}

/** The event a completed working turn commits. Its dice
 *  prefix is the CANONICAL record's pending dice, never the
 *  working turn's display dice: the roll-off binds the opening
 *  turn to its dice in record order (white's die first), which
 *  for a black viewer is the reverse of the order the display
 *  replay dealt them — a prefix built from the display dice
 *  replays to nothing against the record, and the turn dies
 *  unbuilt. An `r`-bound turn is the same path: the roll event
 *  is the mover's own, never swapped, so the canonical pending
 *  dice are the order the composition walked. The steps'
 *  notation is mover-relative, identical in both spaces.
 *  Exported for the suite, as the fold is: the prefix is
 *  pinned where it is built. */
export function groupBgTurnEvent(view, steps) {
  if (!view?.pendingDice) return null;
  return `${view.pendingDice[0]}${view.pendingDice[1]}:${stepsToNotation('w', steps)}`;
}

/** Is the standing composition bound to the upload now in
 *  flight — composed over its optimistic record while the
 *  record itself is still travelling? Board input runs in
 *  exactly two states: no upload in flight, or this one. */
function _workOnBaseFlight() {
  return !!(_sending && _work && _work.flight && _work.flight === _flight);
}

/** Start the composition on the record an upload just sent
 *  (a game creation carrying its roll-off), bound to that
 *  upload's flight, and paint the optimistic board at once —
 *  the roll path's treatment (groupBgRoll), for the creations
 *  that have no work-start of their own. _maybeStartWork
 *  starts the work only when the view makes the clicker the
 *  side to move. */
function _startFlightWork() {
  const s = _displayState();
  if (!s?.record?.game) { _paintBgNow(); return; }
  const dv = _displayView(s.record.game.events, _mySide(s.record));
  // The display state's classification still names the
  // pre-creation file ('empty'); the optimistic record is the
  // creation just composed locally, valid by construction —
  // it is presented to _maybeStartWork as the ok state it is.
  if (dv) _maybeStartWork({ ...s, state: 'ok' }, dv);
  _paintBgNow();
}

/** Commit the working turn through the standing upload
 *  path. Two callers only — the Validate action (the one
 *  commit trigger a composition has) and the no-legal-play
 *  pass beat in _startWork (a turn with no steps to validate).
 *  A record-bound composition appends its turn event alone,
 *  built from the canonical view; the auto driver's
 *  locally-rolled composition (work.localRoll) commits its
 *  roll and its turn in the one upload instead — the
 *  combined append the merge's judge admits for exactly
 *  that pair. */
function _commitWork() {
  if (!_work || !_ctx) return;
  // A commit called while the composition's base upload still
  // flies — Validate pressed mid-flight, or the pass beat
  // landing inside the window — cannot append to a record that
  // does not stand yet: it chains behind the flight and runs
  // the standing path against the installed record once the
  // roll lands, its tip check judging as always. The chain
  // names the composition OBJECT, not the flight: a flight
  // that fails leaves the work suspended or dropped, and a
  // Cancel in the window replaces the object — either way the
  // chained call finds a different (or no) work and dies.
  if (_work.flight && _sending) {
    const work = _work;
    const flight = _work.flight;
    flight.promise.then(() => {
      if (_work === work) _commitWork();
    });
    return;
  }
  const s = _bgState();
  if (!s || s.state !== 'ok' || !s.record?.game) { _work = null; _sel = null; return; }
  const work = _work;
  _work = null; _sel = null;
  if (_passTimer) { clearTimeout(_passTimer); _passTimer = null; }
  if (work.localRoll) { _commitCombinedWork(s, work); return; }
  const ev = groupBgTurnEvent(s.view, work.steps);
  if (!ev) {
    // The canonical view carries no standing roll to bind
    // the turn to — the composition's premise is gone. Surface
    // it like a failed upload, with the display-built attempt
    // as the failed record (its retry is refused by
    // canonicalization, honestly) rather than vanishing.
    const attempted = `${work.dice[0]}${work.dice[1]}:${stepsToNotation('w', work.steps)}`;
    _failLocally(s, { ...s.record, game: { ...s.record.game, events: [...s.record.game.events, attempted] } });
    return;
  }
  _appendEvent(s, ev);
}

/** Commit the auto driver's locally-rolled turn: the roll
 *  and the turn it binds in ONE upload, so the opponent's
 *  next poll installs the finished turn whole — one save
 *  where manual play's roll-then-validate takes two. The
 *  dice are the driver's own in the order cast (an `r` event
 *  is the mover's own, never swapped, and the turn's prefix
 *  echoes it exactly — the binding groupBgTurnEvent reads
 *  off a standing roll, struck here against the local one),
 *  the steps the composition's, in mover-relative notation.
 *  A turn that finishes the game folds in the same upload,
 *  as a validated turn does; a transport failure keeps this
 *  whole record — roll and moves together — as the failed
 *  bar's retry unit. */
function _commitCombinedWork(s, work) {
  const [d1, d2] = work.localRoll;
  _appendEvents(s, [`r${d1}${d2}`, `${d1}${d2}:${stepsToNotation('w', work.steps)}`]);
}

// ── The glide ───────────────────────────────────────────────────
// One driver for my own steps and the opponent's installed
// turn: frames in the shared renderer's shape, a step every
// BG_STEP_MS (a long remote turn compresses toward ~1.3s, as
// solo's bot turns do), reduced motion landing instantly.

function _reducedMotion() {
  return typeof window !== 'undefined' && !!window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function _glideSteps(before, steps, side, perStepMs, onDone) {
  if (!steps.length) { onDone?.(); return; }
  if (_reducedMotion()) { _anim = null; onDone?.(); _paintBgNow(); return; }
  let idx = 0;
  let cur = before;
  const tick = () => {
    const step = steps[idx];
    const frame = applyStep(cur, side, step);
    _anim = {
      before: cur, step, side, frame, dur: perStepMs,
      spentDies: steps.slice(0, idx).map(s => s.die),
    };
    _paintBgNow();
    cur = frame;
    idx += 1;
    _animTimer = setTimeout(() => {
      _animTimer = null;
      if (idx < steps.length) { tick(); return; }
      _anim = null;
      onDone?.();
      _paintBgNow();
    }, perStepMs);
  };
  tick();
}

/** The glide an install earns over the painted game: the two
 *  snapshots ({ id, events }, display space) must be the same
 *  game with exactly one new turn event appended — an `r` may
 *  ride with it, since the roll and its turn can land between
 *  two paints. A first paint, a different game, a cube event
 *  and a multi-turn catch-up all land instantly. Exported for
 *  the suite, as the chess glide is: the trigger is pinned
 *  where it is decided, not where it is painted. */
export function groupBgGlideFor(prev, next) {
  if (!prev || !next || prev.id !== next.id) return null;
  let i = 0;
  while (i < prev.events.length && prev.events[i] === next.events[i]) i++;
  if (i < prev.events.length) return null;
  const added = next.events.slice(i);
  const turnAt = added.findIndex(ev => /^[1-6][1-6]:/.test(ev));
  if (turnAt < 0) return null;
  if (!added.every(ev => ev.startsWith('r') || /^[1-6][1-6]:/.test(ev))) return null;
  if (added.filter(ev => /^[1-6][1-6]:/.test(ev)).length !== 1) return null;
  const at = i + turnAt;
  const before = replayTranscript(next.events.slice(0, at));
  if (!before || !before.turn) return null;
  const steps = notationToSteps(before.turn, added[turnAt].slice(3));
  if (!steps.length) return null;
  return { steps, side: before.turn, base: before.state };
}

/** The { id, events } the installed state would paint, in
 *  display space — the live game's transcript, or the retained
 *  stub's between games (a terminal turn's fold carries the
 *  stub in the same upload, and its steps still glide). */
function _snapshot() {
  const s = _displayState();
  if (!s || s.state === 'invalid' || s.state === 'stale-pair' || !s.record) return null;
  const rec = s.record;
  if (rec.game) return { id: rec.game.id, events: _displayEvents(rec.game.events, _mySide(rec)) };
  const stub = rec.lastGame;
  if (stub?.events && stub.players) {
    const side = stub.players.w === _ctx.memberId ? 'w' : 'b';
    return { id: stub.id, events: _displayEvents(stub.events, side) };
  }
  return null;
}

// ── Uploads ─────────────────────────────────────────────────────
// One commit unit per upload, composed whole from the installed
// record and judged by the engine's verify-and-append. The
// board shows the action at once (the optimistic record); the
// installed state replaces it when the upload settles. Every
// upload is a named flight ({ promise } — _flight while it
// travels): a composition composed over an optimistic record
// binds to the flight that carries its premise and follows its
// outcome (see _settleFlightWork).

/** Fold a finished game into the record its terminal upload
 *  carries, from the game's full event list: the pane's half of
 *  foldBgRecord (the engine owns the fold itself). Exported for
 *  the suite, as the chess fold is: the composition is pinned
 *  where it is written. */
export function foldFinishedBgGame(record, events, endedAt) {
  if (!record?.game) return null;
  const view = replayTranscript(events);
  if (!view || view.status !== 'over') return null;
  return foldBgRecord({ ...record, game: { ...record.game, events } }, view, endedAt);
}

/** Start one upload and name its flight: the returned
 *  { promise } is the handle a composition binds to while its
 *  premise travels (the roll, the creation carrying the
 *  opening roll, or the retry of either), and the promise
 *  resolves with the outcome once the upload settles —
 *  'landed', 'transport' (the write never reached the file;
 *  the failed bar carries the record) or 'refused' (the
 *  record moved; the action's premise is gone). A call that
 *  cannot start — another upload for the group in flight —
 *  names no flight and returns null, as every caller but the
 *  composition paths already assumes. One supersede rule: an
 *  upload that is not the suspended composition's own retry
 *  drops the suspended composition where it stands — any other
 *  write (a concede answering the failed roll, above all)
 *  supersedes the premise it was waiting on. */
function _upload(nextRecord, baseTip, opts = {}) {
  const groupId = _ctx?.groupId;
  if (!groupId || _pendingUploads.has(groupId)) return null;
  if (_suspendedWork && (!_failed || nextRecord !== _failed.record)) _suspendedWork = null;
  let settle;
  const promise = new Promise((res) => { settle = res; });
  const flight = { promise };
  _flight = flight;
  _runUpload(groupId, nextRecord, baseTip, opts, flight).then(settle, () => settle('refused'));
  return flight;
}

async function _runUpload(groupId, nextRecord, baseTip, opts, flight) {
  _pendingUploads.add(groupId);
  _sending = { record: nextRecord };
  _failed = null;
  _paintBgNow();
  let outcome = 'landed';
  try {
    await state.sharing.uploadGroupGame(groupId, 'backgammon', nextRecord, { baseTip });
  } catch (err) {
    // Whatever was being composed was composed against the
    // record that just moved (or never landed): it is dropped,
    // and the installed state paints in its place. The one
    // exception is a composition bound to THIS flight — its
    // fate is the flight's own and is settled with it in the
    // finally below, so the catch leaves it standing here.
    if (!_work || _work.flight !== flight) { _work = null; _sel = null; }
    if (_passTimer) { clearTimeout(_passTimer); _passTimer = null; }
    if (err?.code === 'game_tip_moved') {
      outcome = 'refused';
      if (!opts.quiet) showToast(t('groups.games_moved_on'), 'error');
    } else if (err?.code === 'game_not_your_turn' || err?.code === 'game_pair_mismatch'
      || err?.code === 'game_invalid_remote' || err?.code === 'game_invalid_local'
      || err?.code === 'game_forbidden') {
      outcome = 'refused';
      showToast(t('toast.update_failed'), 'error');
    } else {
      // A transport failure: the action was never validated, so
      // it stays composed as a whole record and is offered
      // again — the retry re-runs the whole verify-and-append
      // against whatever the file holds.
      outcome = 'transport';
      _failed = { record: nextRecord, baseTip };
      showToast(t('groups.games_move_failed'), 'error');
    }
    // A failed upload stops race auto-play dead: the driver
    // never retries blind — the failed bar and its retry are
    // the user's to answer. (The quiet settle is exempt: it is
    // no one's action, and its race is benign by design.)
    if (_auto && !opts.quiet) _stopAuto();
  } finally {
    _sending = null;
    _pendingUploads.delete(groupId);
    _refreshHeld = false;
    _settleFlightWork(flight, outcome);
    _paintBgNow();
  }
  return outcome;
}

/** Settle the compositions a flight carries, at its settle —
 *  before the settle's own paint, so the paint shows the
 *  decided state. A standing composition bound to the flight:
 *  landed, its premise stands in the record and it continues
 *  as an ordinary record-bound work; refused, the premise is
 *  gone and it drops; a transport failure suspends it under
 *  the failed bar (the pane repaints to the pre-roll record
 *  while the bar stands — the composition waits unpainted).
 *  A suspended composition bound to the flight — its retry:
 *  landed, it is restored over the roll now standing, its
 *  premise re-checked against the installed record first;
 *  refused, it drops; a fresh transport failure leaves it
 *  suspended under the renewed bar. */
function _settleFlightWork(flight, outcome) {
  if (_work && _work.flight === flight) {
    if (outcome === 'landed') {
      _work.flight = null;
    } else if (outcome === 'transport') {
      _suspendedWork = _work;
      _work = null; _sel = null;
    } else {
      _work = null; _sel = null;
    }
    return;
  }
  if (_suspendedWork && _suspendedWork.flight === flight) {
    if (outcome === 'landed') {
      const work = _suspendedWork;
      _suspendedWork = null;
      if (_workRestorable(work)) {
        work.flight = null;
        _work = work; _sel = null; _syncSel(); _armPassBeat();
      }
    } else if (outcome === 'refused') {
      _suspendedWork = null;
    }
  }
}

/** May a suspended composition resume over the record now
 *  installed? Its premise, re-read present-tense: the game
 *  stands, the action is mine, no offer intervenes, and the
 *  standing roll is the very roll the composition was built
 *  against — anything else means the table moved under it
 *  and the composition is not this record's to resume. */
function _workRestorable(work) {
  const s = _bgState();
  if (!s || s.state !== 'ok' || !s.record?.game || !s.view) return false;
  if (s.pendingActor !== _ctx.memberId) return false;
  const dv = _displayView(s.record.game.events, _mySide(s.record));
  if (!dv || dv.status !== 'playing' || dv.pendingOffer || !dv.pendingDice) return false;
  return String(dv.pendingDice) === String(work.dice);
}

/** Surface an action that could not be applied to the record
 *  it was composed against — a replay or fold failure, which
 *  is a bug, never a state — the way a failed upload surfaces:
 *  the failed bar over the standing record, the attempted
 *  record kept for its retry (canonicalization refuses it,
 *  honestly, with the standard error) instead of the action
 *  vanishing without a word and the board silently resetting. */
function _failLocally(s, record) {
  _failed = { record, baseTip: s.tip };
  // A new failed bar supersedes any suspended composition the
  // way a new upload does: the bar it was waiting under is
  // gone, and with it the premise it would have resumed over.
  _suspendedWork = null;
  if (_auto) _stopAuto();
  showToast(t('groups.games_move_failed'), 'error');
  _paintBgNow();
}

/** Append one event to the live game and upload the result —
 *  the single path every action takes (roll, turn, double,
 *  accept, refuse, concede). An event that ends the game folds
 *  it into the match in the same upload. Returns the upload's
 *  flight (null when the append never reached one). */
function _appendEvent(s, ev) {
  return _appendEvents(s, [ev]);
}

/** Append a whole turn at once — the combined append: the
 *  auto driver's locally-held roll and the turn it binds,
 *  judged as a pair by the merge (bgCombinedAppendRefusal)
 *  and folded here when the turn ends the game, exactly as
 *  a single terminal event is. No other caller appends more
 *  than one event: manual play's roll uploads first and its
 *  turn follows at Validate, two saves by design. */
function _appendEvents(s, evs) {
  const game = s.record.game;
  const events = [...game.events, ...evs];
  const raw = { ...s.record, game: { ...game, events } };
  const view = replayTranscript(events);
  if (!view) { _failLocally(s, raw); return null; }
  const next = view.status === 'over'
    ? foldBgRecord(raw, view, new Date().toISOString())
    : raw;
  if (!next) { _failLocally(s, raw); return null; }
  return _upload(next, s.tip);
}

/** Settle a finished game that stands unfolded in the file —
 *  its finisher's upload never landed, or landed unfolded. The
 *  fold is either member's to upload (the merge verifies it is
 *  exactly the fold), so the first client to paint the state
 *  settles it, once per observed tip; a lost race is silent,
 *  the other client's fold is already the score. */
function _maybeSettle(s) {
  if (_sending || _pendingUploads.has(_ctx.groupId)) return;
  const key = `${s.record.game.id}|${s.tip.length}|${s.tip.last}`;
  if (_settleAttempts.has(key)) return;
  _settleAttempts.add(key);
  const folded = foldBgRecord(s.record, s.view, new Date().toISOString());
  if (folded) _upload(folded, s.tip, { quiet: true });
}

// ── Race auto-play ─────────────────────────────────────────
// Solo's mode, ported (games.js): once the game is a pure
// race — bgRaceAutoEligible, the separation alone is the
// test — the viewer may hand their own remaining turns to
// the engine. Each auto turn rolls and plays at Hard through
// the same botChoosePlay solo's driver uses, composed
// through this pane's own working turn and committed through
// the pane's single commit function. The commit is ONE
// upload, not manual play's two: the roll is cast locally
// and held on the working turn (its localRoll) while the
// turn is chosen and glided, and the commit carries roll
// and turn together — the combined append the merge's
// judge admits for exactly that pair — so the opponent's
// next poll installs the finished turn whole. The
// transcript it writes is still ordinary r/turn events,
// indistinguishable from manual play once landed. A roll
// already standing on the record when the mode arms (the
// opening roll-off's turn, a roll the viewer cast by hand)
// commits its turn alone through the same function, as a
// tapped Validate would. The cube stays manual: the driver
// never offers, and the opponent's offer pauses it behind
// the standing banner — the answer is the viewer's own tap,
// after which the driver resumes if the race still holds.
// Eligibility is re-checked before every auto turn; leaving
// the race, the game's end, a failed upload and the viewer's
// Stop all switch it off. While it runs, board input is
// locked as it is during a glide: Roll, the points and
// Double refuse, concede and abandon stand down, and Stop
// is the way out.

const GB_AUTO_ROLL_BEAT_MS = 700;  // the think beat before a roll, solo's bot delay
const GB_AUTO_PLAY_BEAT_MS = 450;  // the beat between the local roll and its glide

function _stopAuto() {
  if (_autoTimer) { clearTimeout(_autoTimer); _autoTimer = null; }
  _auto = false;
}

/** The driver's commit: the Validate action itself — the one
 *  commit trigger a composition has. Its guards are the
 *  driver's own premises restated (a finishable composition
 *  standing, nothing in flight, no glide running), and they
 *  all hold at the glide's end by construction, so the call
 *  lands exactly as a tapped Validate would — the commit it
 *  runs appends the turn alone for a roll the record already
 *  carries, and roll and turn together for a locally-held
 *  one. An auto turn is a validated turn whose validation
 *  the viewer delegated when they armed the mode. */
function _autoCommit() {
  groupBgValidate();
}

/** Kick the driver when a turn of mine may be due. Called at
 *  the end of every repaint — the one choke point every
 *  state change lands through (my uploads settling, a remote
 *  install painting or gliding in, a cube answer landing) —
 *  and on entry. Every other state simply waits for the next
 *  repaint to call back in: the opponent's turn, an offer
 *  awaiting my answer, a glide or an upload in flight. */
function _maybeAuto() {
  if (!_auto || _autoTimer || !_ctx || _sending || _anim || _failed) return;
  const s = _bgState();
  if (!s || s.state !== 'ok' || !s.record?.game) { _stopAuto(); return; }
  const dv = _displayView(s.record.game.events, _mySide(s.record));
  if (!dv || dv.status !== 'playing') { _stopAuto(); return; }
  if (s.pendingActor !== _ctx.memberId) return;
  if (dv.pendingOffer) return;
  if (!groupBgRaceEligible(s.record, _ctx.memberId)) { _stopAuto(); _paintBgNow(); return; }
  if (_work && _work.steps.length) return;
  const phase = (dv.pendingDice || _work?.localRoll) ? 'play' : 'roll';
  _autoTimer = setTimeout(() => {
    _autoTimer = null;
    _autoTurn(phase);
  }, phase === 'roll' ? GB_AUTO_ROLL_BEAT_MS : GB_AUTO_PLAY_BEAT_MS);
}

/** One driver phase, its premises re-read at the beat — the
 *  table may have moved while it ran. 'roll': the dice are
 *  cast locally and held on the working turn the roll
 *  starts — nothing uploads; the compose phase is a later
 *  kick, off the repaint the local roll paints. 'play': the
 *  turn composed whole from the Hard choice and glided at
 *  the bot's pace before it commits — for a roll the record
 *  already carries, its standing turn; for a locally-held
 *  roll, the composition the roll started, committed with
 *  its roll in the one upload. */
function _autoTurn(phase) {
  if (!_auto || !_ctx || _sending || _anim || _failed || state.readOnlyMode) return;
  const s = _bgState();
  if (!s || s.state !== 'ok' || !s.record?.game) { _stopAuto(); return; }
  const dv = _displayView(s.record.game.events, _mySide(s.record));
  if (!dv || dv.status !== 'playing') { _stopAuto(); return; }
  if (s.pendingActor !== _ctx.memberId || dv.pendingOffer) return;
  if (!groupBgRaceEligible(s.record, _ctx.memberId)) { _stopAuto(); _paintBgNow(); return; }
  if (phase === 'roll') {
    if (dv.pendingDice || _work) return;
    _autoRoll(s, dv);
    return;
  }
  if (!_work || _work.steps.length) return;
  if (_work.localRoll) {
    // The locally-rolled composition: the record must still
    // stand where the dice were cast — its replayed position
    // is the working turn's base. A record that moved under
    // it (a heal, a settle — never the opponent, who holds
    // no action while the turn is mine) is not the driver's
    // to compose over: the dice were never written, so the
    // mode ends with the composition dropped, unwritten.
    if (dv.pendingDice || JSON.stringify(dv.state) !== JSON.stringify(_work.base)) {
      _work = null; _sel = null; _stopAuto(); _paintBgNow(); return;
    }
  } else if (!dv.pendingDice || String(_work.dice) !== String(dv.pendingDice)) {
    // The standing work must be this roll's own: a composition
    // whose dice are not the record's standing dice belongs to
    // another position (a record changed under it) — the driver
    // never composes on a turn it cannot account for.
    return;
  }
  // A roll with no legal play is the pass beat's to commit —
  // it was armed when the working turn started, and its
  // upload's settle calls the driver back in.
  if (!_nextSteps().length) return;
  const work = _work;
  const play = botChoosePlay(work.base, 'w', work.dice, 3);
  if (!play.steps.length) return;
  const before = work.state;
  for (const step of play.steps) {
    work.plays = work.plays.filter(p => {
      const st = p.steps[work.steps.length];
      return st && st.from === step.from && st.to === step.to;
    });
    work.steps = [...work.steps, step];
    work.state = applyStep(work.state, 'w', step);
  }
  _syncSel();
  const perStep = Math.min(BG_STEP_MS, Math.max(110, Math.floor(1300 / play.steps.length)));
  _glideSteps(before, play.steps, 'w', perStep, () => { _autoCommit(); });
}

/** The driver's roll: cast locally and held — no upload
 *  carries it. The working turn starts over the standing
 *  position with the dice riding on it as its localRoll;
 *  the board shows them through the working turn, and the
 *  roll joins the record only inside the turn's own commit,
 *  the combined append. (Manual play keeps its own sequence
 *  — groupBgRoll uploads the roll first, composition
 *  follows — under the tap's premises, not the driver's:
 *  the tap itself refuses while auto-play runs.) */
function _autoRoll(s, dv) {
  if (dv.status !== 'playing' || dv.pendingOffer || dv.pendingDice || dv.turn !== 'w') return;
  const dice = [1 + Math.floor(Math.random() * 6), 1 + Math.floor(Math.random() * 6)];
  _startWork(dice, dv, dice);
  _paintBgNow();
}

export function groupBgAuto() {
  if (!_ctx || _auto || _sending || _anim || _failed || state.readOnlyMode) return;
  const s = _bgState();
  if (!s || s.state !== 'ok' || !s.record?.game) return;
  if (s.pendingActor !== _ctx.memberId) return;
  const dv = _displayView(s.record.game.events, _mySide(s.record));
  if (!dv || dv.status !== 'playing' || dv.pendingOffer) return;
  if (_work && _work.steps.length) return;
  if (!groupBgRaceEligible(s.record, _ctx.memberId)) return;
  _auto = true;
  _paintBgNow();
  _maybeAuto();
}

/** Stop: the turns not yet begun are cancelled — a beat that
 *  has not fired never rolls, and a roll already cast locally
 *  but not yet gliding is dropped with its composition: it
 *  was never written anywhere, so the turn is simply mine to
 *  roll again by hand. A turn already gliding finishes and
 *  commits, as a remote turn does when it lands: stopping
 *  governs what begins, not what is already moving. */
export function groupBgAutoStop() {
  if (!_auto) return;
  if (_work?.localRoll && !_anim && !_sending) {
    _work = null; _sel = null;
    if (_passTimer) { clearTimeout(_passTimer); _passTimer = null; }
  }
  _stopAuto();
  _paintBgNow();
}

// ── Result classification ───────────────────────────────────────

/** The result banner's kind for the viewer, from the retained
 *  stub: 'win' | 'loss' once a game has folded, else null. */
export function groupBgResultKind(record, myId) {
  const stub = record?.lastGame;
  if (!stub) return null;
  return stub.winner === myId ? 'win' : 'loss';
}

function _resultText(record, oppName) {
  const stub = record?.lastGame;
  if (!stub) return '';
  const me = _ctx.memberId;
  if (stub.kind === 'resigned') {
    return stub.winner === me
      ? t('groups.games_bg_they_conceded', oppName, stub.points)
      : t('games.bg_resigned', oppName, stub.points);
  }
  if (stub.kind === 'double-refused') {
    return stub.winner === me
      ? t('games.bg_refused_you', stub.points)
      : t('games.bg_refused_bot', oppName, stub.points);
  }
  const key = `games.bg_${stub.winner === me ? 'won' : 'lost'}_${stub.kind}`;
  return stub.winner === me ? t(key, stub.points) : t(key, oppName, stub.points);
}

/** The same result line read off a terminal display view — a
 *  finished game still standing in the live slot while its fold
 *  settles. Display space: winner 'w' is the viewer. */
function _viewResultText(dv, oppName) {
  if (dv.kind === 'resigned') {
    return dv.winner === 'w'
      ? t('groups.games_bg_they_conceded', oppName, dv.points)
      : t('games.bg_resigned', oppName, dv.points);
  }
  if (dv.kind === 'double-refused') {
    return dv.winner === 'w'
      ? t('games.bg_refused_you', dv.points)
      : t('games.bg_refused_bot', oppName, dv.points);
  }
  const key = `games.bg_${dv.winner === 'w' ? 'won' : 'lost'}_${dv.kind}`;
  return dv.winner === 'w' ? t(key, dv.points) : t(key, oppName, dv.points);
}

// ── Rendering ───────────────────────────────────────────────────

/** The pane's switcher, mirroring group-chess's — the two panes
 *  share the section, and whichever game is active paints it
 *  identically (backgammon the current game here), pending-turn
 *  badges included. */
function _switcherHtml() {
  const group = _group();
  const mine = group && _ctx?.memberId
    ? yourMoveGames((groupId, game) => state.sharing?.getGroupGame?.(groupId, game), group, _ctx.memberId) : [];
  return `<div class="page-filters chess-seg games-switch" role="group" aria-label="${esc(t('games.switch_label'))}">${visibleGameKeys().map(name =>
    segBtn('group-games-switch', 'game', name, name === 'backgammon', t(`games.${name}`),
      switchBadgeHtml(mine.includes(name) && name !== 'backgammon'))).join('')}</div>`;
}

function _frozenHtml() {
  return `<div class="page-empty-state">
    <div class="empty-icon">${lucideIcon('alert-triangle', 48, 'var(--muted)')}</div>
    <h3>${esc(t('groups.games_unreadable_title'))}</h3>
    <p>${esc(t('groups.games_unreadable_body'))}</p>
    <button type="button" class="btn" data-action="group-bg-reset"${_pendingUploads.has(_ctx.groupId) ? ' disabled' : ''}>${lucideIcon('rotate-ccw', 14, 'currentColor')} ${esc(t('groups.games_reset'))}</button>
  </div>`;
}

function _playerCardHtml(group, memberId, side) {
  const row = group.members?.find(m => m.member_id === memberId) || null;
  const mine = memberId === _ctx.memberId;
  const avatar = row
    ? avatarDot(row, 36)
    : `<span class="sharing-avatar chess-you-avatar" style="width:36px;height:36px">${lucideIcon('user', 20, 'currentColor')}</span>`;
  const name = mine ? t('games.you') : _memberName(group, memberId);
  const colour = t(`games.${side === 'w' ? 'white' : 'black'}`);
  const sideLine = mine ? t('groups.games_you_play', colour) : colour;
  return `<div class="chess-player-card">
    ${avatar}
    <div class="chess-player-main">
      <span class="chess-player-name">${esc(name)}</span>
      <span class="chess-player-side">${esc(sideLine)}</span>
    </div>
  </div>`;
}

function _statsHtml(record, group) {
  const rows = [];
  for (const mid of record.pair) {
    const s = record.stats?.[mid];
    const ms = record.matchStats?.[mid];
    if (!s?.played && !ms?.played) continue;
    const name = mid === _ctx.memberId ? t('games.you') : _memberName(group, mid);
    if (s?.played) rows.push(`<p class="chess-stats-line">${esc(t('groups.games_bg_stats_line', name, s.played, s.won, s.lost, s.points))}</p>`);
    if (ms?.played) rows.push(`<p class="chess-stats-line">${esc(t('groups.games_bg_matches_line', name, ms.played, ms.won, ms.lost))}</p>`);
  }
  if (!rows.length) return '';
  return `<div class="chess-stats">
    <h4 class="chess-stats-title">${esc(t('groups.games_score_title'))}</h4>
    ${rows.join('')}
  </div>`;
}

/** Is a double offer legal for the viewer right now, against
 *  the display view? Solo's gate (bgCanOffer) restated on the
 *  group match: live game, no Crawford (the replay already
 *  forbids the event there — this is presentation), pre-roll,
 *  my turn, the cube centred or mine, under the cap, and not a
 *  dead double the standing cube already decides. */
function _canOffer(record, dv) {
  if (!dv || dv.status !== 'playing' || dv.crawford || dv.pendingOffer || dv.pendingDice) return false;
  if (dv.turn !== 'w' || dv.cube.value >= 64) return false;
  if (dv.cube.owner !== 'c' && dv.cube.owner !== 'w') return false;
  const m = record.match;
  const mySide = _mySide(record);
  const displayMatch = {
    score: { w: m.score[mySide], b: m.score[otherSide(mySide)] },
    length: m.length, over: false,
  };
  return !cubeAlreadyDecidesMatch(cubeMatchContext(displayMatch, dv.cube.value), 'w');
}

/** The cube offer banner: the solo banner's shape, the offering
 *  member in place of the mascot — an inline block at the top
 *  of the side column, never an overlay, so the board it asks
 *  about stays uncovered and unmoved however long the answer
 *  waits. Its buttons are the pane's only live game controls
 *  while it stands: every other action's guard reads the
 *  pending offer or the state it implies. */
function _offerBannerHtml(group, dv) {
  const oppName = _memberName(group, _opponentId(group));
  return `<div class="bg-offer-banner">
    <div class="bg-cube-head"><span class="bg-offer-title">${esc(t('games.bg_cube_offer_title', oppName))}</span></div>
    <p>${esc(t('games.bg_cube_offer_msg', dv.cube.value, dv.cube.value * 2, dv.cube.value))}</p>
    <div class="chess-actions">
      <button type="button" class="btn" data-action="group-bg-cube-refuse">${esc(t('games.bg_cube_refuse'))}</button>
      <button type="button" class="btn btn-active" data-action="group-bg-cube-accept">${esc(t('games.bg_cube_accept'))}</button>
    </div>
  </div>`;
}

/** The race auto-play row, under the match card: the Stop
 *  button for as long as the mode runs — it must stay
 *  reachable while the driver waits out the opponent's turn,
 *  so it is not the board cluster's to carry — and the entry
 *  button while the position is a pure race for the viewer
 *  and the action is theirs with nothing under way: no
 *  composition with steps invested (that is manual work in
 *  progress), no offer standing (the banner owns the pane
 *  then), no upload in flight, no failed bar waiting. Solo's
 *  gates, on this pane's states. */
function _autoRowHtml(s, record, dv) {
  if (_auto) {
    return `<div class="chess-actions"><button type="button" class="btn" data-action="group-bg-auto-stop">${lucideIcon('square', 14, 'currentColor')} ${esc(t('games.bg_auto_stop'))}</button></div>`;
  }
  if (_sending || _anim || _failed || state.readOnlyMode) return '';
  if (s.pendingActor !== _ctx.memberId || dv.pendingOffer) return '';
  if (_work && _work.steps.length) return '';
  if (!groupBgRaceEligible(record, _ctx.memberId)) return '';
  return `<div class="chess-actions"><button type="button" class="btn" data-action="group-bg-auto">${lucideIcon('fast-forward', 14, 'currentColor')} ${esc(t('games.bg_auto_play'))}</button></div>`;
}

/** The match card: the creation chooser when no match stands
 *  (or a finished match's successor is being composed), the
 *  score card while one does — score, race, game counter, the
 *  Crawford line on a live Crawford game, the between-games
 *  beat with its Next game button, the match result with its
 *  New match button. A standing unfinished match also offers
 *  its abandonment (solo's button, solo's confirm): one upload
 *  clearing match and game, the stub and the tallies standing
 *  (the merge judges the write exactly). It is gated like the
 *  concede flag — during a game, the holder of the action only,
 *  never under a standing offer or a half-composed turn;
 *  between games the action is 'either', so either member may
 *  end the match there. Outside those states it renders
 *  disabled, as the flag does. */
function _matchCardHtml(record, group, dv, s) {
  const m = record.match;
  const me = _ctx.memberId;
  if (!m || (m.over && _showCreate)) {
    const prev = m?.players || record.lastGame?.players || null;
    const note = prev
      ? t('groups.games_bg_next_match_colours', t(`games.${prev.b === me ? 'white' : 'black'}`))
      : t('groups.games_bg_first_colours');
    return `<div class="bg-match-card">
      <div class="chess-control-group">
        <span class="chess-control-label">${esc(t('games.bg_match_length'))}</span>
        <div class="page-filters chess-seg">${BG_MATCH_LENGTHS.map(len => segBtn('group-bg-match-length', 'length', String(len), _matchLength === len, String(len))).join('')}</div>
      </div>
      <p class="group-games-note">${esc(note)}</p>
      <div class="chess-actions">
        <button type="button" class="btn" data-action="group-bg-match-start"${_sending || _pendingUploads.has(_ctx.groupId) || state.readOnlyMode ? ' disabled' : ''}>${lucideIcon('play', 14, 'currentColor')} ${esc(t('games.bg_match_start'))}</button>
      </div>
    </div>`;
  }
  const mySide = _mySide(record);
  const oppName = _memberName(group, _opponentId(group));
  const myScore = m.score[mySide], oppScore = m.score[otherSide(mySide)];
  const liveGame = !!record.game && dv && dv.status === 'playing';
  const canAbandon = !m.over && !_sending && !_pendingUploads.has(_ctx.groupId) && !state.readOnlyMode && !_auto
    && (record.game
      ? (s?.pendingActor === _ctx.memberId && dv && dv.status === 'playing' && !dv.pendingOffer && !_work && !_suspendedWork && !_anim)
      : true);
  const abandonBtn = `<button type="button" class="btn" data-action="group-bg-abandon"${canAbandon ? '' : ' disabled'}>${lucideIcon('x', 14, 'currentColor')} ${esc(t('games.bg_match_abandon'))}</button>`;
  let inner = `<div class="bg-match-top">
      <span class="bg-match-score">${esc(t('games.bg_match_score', myScore, oppName, oppScore))}</span>
      <span class="bg-match-race">${esc(t('games.bg_match_race', m.length))}${liveGame ? ` · ${esc(t('games.bg_match_game_n', m.gamesPlayed + 1))}` : ''}</span>
    </div>`;
  if (liveGame && dv.crawford) {
    inner += `<p class="bg-match-crawford">${esc(t('games.bg_match_crawford'))}</p>`;
  }
  if (m.over) {
    inner += `<p class="bg-match-beat">${esc(m.winner === me
      ? t('games.bg_match_won', myScore, oppScore)
      : t('games.bg_match_lost', oppName, oppScore, myScore))}</p>
      <div class="chess-actions">
        <button type="button" class="btn" data-action="group-bg-new-match">${lucideIcon('rotate-ccw', 14, 'currentColor')} ${esc(t('games.bg_match_new'))}</button>
      </div>`;
  } else if (!record.game) {
    inner += `${record.lastGame ? `<p class="bg-match-beat">${esc(_resultText(record, oppName))} ${esc(t('games.bg_match_beat_score', myScore, oppScore, m.length))}</p>` : ''}
      <div class="chess-actions">
        <button type="button" class="btn" data-action="group-bg-next-game"${_sending || _pendingUploads.has(_ctx.groupId) || state.readOnlyMode ? ' disabled' : ''}>${lucideIcon('play', 14, 'currentColor')} ${esc(t('games.bg_match_next'))}</button>
        ${abandonBtn}
      </div>`;
  } else {
    inner += `<div class="chess-actions">${abandonBtn}</div>`;
  }
  return `<div class="bg-match-card">${inner}</div>`;
}

function _statusText(s, record, dv, group) {
  // "Sending…" names a wait the player must sit out; while
  // the composition's own base upload flies there is no wait
  // — the composition status below is the true one.
  if (_sending && !_workOnBaseFlight()) return t('groups.games_sending');
  if (_auto && record.game && dv && dv.status === 'playing') return t('games.bg_auto_status');
  const oppName = _memberName(group, _opponentId(group));
  if (!record.match) return t('games.bg_match_start_prompt');
  if (record.game && dv) {
    if (dv.status === 'over') return _viewResultText(dv, oppName);
    if (dv.pendingOffer) {
      return dv.turn === 'w'
        ? t('games.bg_cube_your_offer')
        : t('games.bg_cube_offer_pending', oppName);
    }
    if (s.pendingActor === _ctx.memberId) {
      if (_work) {
        const playedTurn = _displayEvents(record.game.events, _mySide(record))
          .some(ev => /^[1-6][1-6]:/.test(ev));
        return playedTurn ? t('games.bg_turn_you_move') : t('games.bg_opening_move');
      }
      return t('games.bg_turn_you_roll');
    }
    return t('groups.games_waiting_for', oppName);
  }
  if (record.match.over) {
    const mySide = _mySide(record);
    return record.match.winner === _ctx.memberId
      ? t('games.bg_match_won', record.match.score[mySide], record.match.score[otherSide(mySide)])
      : t('games.bg_match_lost', oppName, record.match.score[otherSide(mySide)], record.match.score[mySide]);
  }
  return record.lastGame ? _resultText(record, oppName) : '';
}

/** The pane body for the open group (groupGamesHtml dispatches
 *  here when backgammon is the active game; the pair gate and
 *  the switcher are its caller's). */
export function groupBgPaneHtml(group) {
  const s = _displayState();
  if (!s) { _painted = null; return `<p class="chess-loading">${esc(t('common.loading'))}</p>`; }
  if (s.state === 'invalid') { _painted = null; return _frozenHtml(); }
  const pair = _pair(group);
  // A stale-pair file renders as no games: the pane composes
  // from the fresh schema for the current pair and never shows
  // the dead roster's record.
  const record = (s.state === 'stale-pair' || !s.record) ? emptyGameFile('backgammon', pair) : s.record;
  const mySide = _mySide(record);
  const dv = record.game ? _displayView(record.game.events, mySide) : null;
  // A finished game standing unfolded is settled by the first
  // client to paint it (the merge verifies the fold).
  if (s.state === 'ok' && s.record?.game && s.view?.status === 'over') _maybeSettle(s);
  if (record.game && dv) _maybeStartWork(s, dv);
  const oppId = _opponentId(group);
  const oppName = _memberName(group, oppId);
  const resultKind = !record.game ? groupBgResultKind(record, _ctx.memberId) : null;
  const status = _statusText(s, record, dv, group);
  const failedHtml = _failed ? `<div class="group-games-failed" role="alert">${lucideIcon('alert-triangle', 14, 'currentColor')} <span>${esc(t('groups.games_move_failed'))}</span>
      <button type="button" class="btn" data-action="group-bg-retry">${esc(t('groups.games_retry'))}</button>
      <button type="button" class="btn" data-action="group-bg-dismiss-failed">${esc(t('groups.games_dismiss'))}</button>
    </div>` : '';

  let boardHtml = '';
  let sideTop = '';
  if (record.game && dv) {
    const displayEvents = _displayEvents(record.game.events, mySide);
    const live = dv.status === 'playing';
    // My action, present-tense: while the composition's own
    // base upload flies the action is still mine and the
    // board cluster stands over the composition; any other
    // flight takes the controls until it settles. A suspended
    // composition takes them too — its failed bar is the only
    // live control until it is answered.
    const myAction = live && s.pendingActor === _ctx.memberId
      && (!_sending || _workOnBaseFlight()) && !_suspendedWork;
    const state = _anim ? _anim.frame : _work ? _work.state : dv.state;
    const hl = !_work && !_anim && live ? lastBotMoveHighlight(displayEvents) : null;
    const board = bgBoardSvgFor({
      view: dv, state, highlight: hl,
      targets: _work && !_anim ? bgTargetSlots(_nextSteps(), _sel) : new Set(),
      combined: _work && !_anim ? _combinedTargets() : new Map(),
      sel: _sel, anim: _anim,
      dice: _shownDice(displayEvents, _work, _anim),
      focusCell: _focusCell, action: 'group-bg-point', boardAttr: ' data-board="group-bg"',
      helpId: 'groupBgBoardHelp',
      cellLabel: (key, st) => bgCellAriaLabelFor(key, st, {
        sel: _sel,
        isTarget: !!(_work && _nextSteps().some(x => x.to === (key === 'bar' ? BG_BAR : key === 'off' ? BG_OFF : Number(key)))),
        isCombined: !!(_work && _sel !== null && _combinedTargets().has(key === 'bar' ? BG_BAR : key === 'off' ? BG_OFF : Number(key))),
        oppName,
      }),
    });
    // The turn's primary actions float on the board, as solo's
    // do: Roll while a roll is owed, Double while an offer is
    // legal — rendered only while usable, never as ghosts. A
    // composition rides the same cluster: Cancel from the
    // first composed step, Validate joining it once the turn
    // can be finished (every playable die spent, or no legal
    // continuation left) — the composition commits nowhere
    // else. Both stand disabled while a step glides, as every
    // board input does.
    const canRoll = myAction && !_work && !_anim && !dv.pendingOffer && !dv.pendingDice;
    const canDouble = myAction && !_work && !_anim && _canOffer(record, dv);
    const composing = myAction && !!_work && _work.steps.length > 0;
    const finishable = composing && _nextSteps().length === 0;
    const turnActions = (canRoll || canDouble || composing) ? `<div class="bg-board-actions${composing ? ' bg-board-actions-compose' : ''}">
            ${canRoll ? `<button type="button" class="btn bg-board-action bg-board-action-roll" data-action="group-bg-roll" aria-label="${esc(t('games.bg_roll'))}" title="${esc(t('games.bg_roll'))}">${bgRollDiceSvg()}</button>` : ''}
            ${canDouble ? `<button type="button" class="btn bg-board-action" data-action="group-bg-double" aria-label="${esc(t('games.bg_double'))}" title="${esc(t('games.bg_double'))}">×2</button>` : ''}
            ${composing ? `<button type="button" class="btn bg-board-action bg-board-action-icon" data-action="group-bg-cancel-turn" aria-label="${esc(t('common.cancel'))}" title="${esc(t('common.cancel'))}"${_anim ? ' disabled' : ''}>${lucideIcon('undo-2', 24, 'currentColor')}</button>` : ''}
            ${finishable ? `<button type="button" class="btn bg-board-action bg-board-action-go bg-board-action-icon" data-action="group-bg-validate" aria-label="${esc(t('games.bg_validate'))}" title="${esc(t('games.bg_validate'))}"${_anim ? ' disabled' : ''}>${lucideIcon('check', 24, 'currentColor')}</button>` : ''}
          </div>` : '';
    const resignFlag = live ? `<button type="button" class="bg-board-resign" data-action="group-bg-resign" aria-label="${esc(t('games.bg_concede'))}" title="${esc(t('games.bg_concede'))}"${myAction && !dv.pendingOffer && !_work && !_anim && !_auto ? '' : ' disabled'}><span class="bg-board-resign-chip">${lucideIcon('flag', 16, 'currentColor')}</span></button>` : '';
    boardHtml = `<div class="chess-board-wrap bg-board-wrap">${board}${turnActions}${resignFlag}<p class="chess-sr-only" id="groupBgBoardHelp">${esc(t('games.bg_help'))}</p></div>`;
    sideTop = `${failedHtml}${dv.pendingOffer && dv.turn === 'b' ? _offerBannerHtml(group, dv) : ''}${_matchCardHtml(record, group, dv, s)}${_autoRowHtml(s, record, dv)}`;
  } else {
    sideTop = `${failedHtml}${_matchCardHtml(record, group, null, s)}`;
    // Between games the final board stays up: the stub's
    // retained transcript replays to the position the game
    // ended on, rendered read-only in the viewer's orientation
    // — no selection, no targets — exactly solo's ended board
    // and the chess pane's retained final board. A stub without
    // a transcript (written before the retention) leaves the
    // board column empty.
    const stub = record.lastGame;
    if (stub?.events && stub.players) {
      const stubSide = stub.players.w === _ctx.memberId ? 'w' : 'b';
      const stubEvents = _displayEvents(stub.events, stubSide);
      const stubView = replayTranscript(stubEvents);
      if (stubView) {
        const board = bgBoardSvgFor({
          view: stubView, state: stubView.state, highlight: null,
          targets: new Set(), combined: new Map(), sel: null, anim: null,
          dice: _shownDice(stubEvents, null, null),
          focusCell: _focusCell, action: 'group-bg-point', boardAttr: ' data-board="group-bg"',
          helpId: 'groupBgBoardHelp',
          cellLabel: (key, st) => bgCellAriaLabelFor(key, st, { oppName }),
        });
        boardHtml = `<div class="chess-board-wrap bg-board-wrap">${board}<p class="chess-sr-only" id="groupBgBoardHelp">${esc(t('games.bg_help'))}</p></div>`;
      }
    }
  }

  const playersHtml = record.match ? `<div class="chess-controls">
        ${_playerCardHtml(group, oppId, otherSide(mySide))}
        ${_playerCardHtml(group, _ctx.memberId, mySide)}
      </div>` : '';
  const cubeLine = record.game && dv ? `<p class="bg-cube-line">${lucideIcon('box', 14, 'currentColor')} ${esc(dv.crawford
    ? t('games.bg_cube_dead')
    : dv.cube.owner === 'c' ? t('games.bg_cube_centered', dv.cube.value)
    : dv.cube.owner === 'w' ? t('games.bg_cube_yours', dv.cube.value)
    : t('games.bg_cube_bots', dv.cube.value, oppName))}</p>` : '';
  const movesHtml = record.game
    ? bgMovesHtmlFor(_displayEvents(record.game.events, mySide), { w: t('games.bg_you'), b: oppName })
    : '';

  // The paint ledger: what this render shows is what the next
  // remote install diffs against for its glide.
  _painted = _snapshot();

  return `
    <div class="chess-head">
      <h3 class="chess-title">${lucideIcon('backgammon', 18, 'currentColor')} ${esc(t('games.backgammon'))}</h3>
      <p class="chess-status${resultKind && !_sending ? ` chess-result chess-result-${resultKind}` : ''}" role="status">${esc(status)}</p>
    </div>
    <div class="chess-layout">
      ${boardHtml}
      <div class="chess-side">
        ${sideTop}
        ${playersHtml}
        ${cubeLine}
        ${movesHtml}
        ${_statsHtml(record, group)}
      </div>
    </div>`;
}

// ── Repaint ─────────────────────────────────────────────────────
// The chess pane's present-tense discipline, on this pane's
// cells: focus returns to the roving cell only when the board
// itself holds it at the moment of the swap.

function _bgBoardHasFocus(pane) {
  const ae = document.activeElement;
  return !!(ae && ae.classList && ae.classList.contains('bg-hit')
    && ae.dataset.board === 'group-bg' && (!pane || pane.contains(ae)));
}

function _focusBgCell() {
  const cell = document.querySelector(`#groupsView .groups-group-games .bg-hit[data-pt="${CSS.escape(String(_focusCell))}"]`);
  if (cell) cell.focus({ preventScroll: true });
}

function _paintBgNow() {
  const el = document.querySelector('#groupsView .groups-group-games');
  if (!el || !_ctx || el.dataset.groupId !== _ctx.groupId) return;
  const group = _group();
  if (!group) return;
  const restore = boardFocusRestore(_bgBoardHasFocus(el), false);
  el.innerHTML = _switcherHtml() + groupBgPaneHtml(group);
  const moves = el.querySelector('.chess-moves');
  if (moves) moves.scrollTop = moves.scrollHeight;
  if (restore || _focusBoard) { _focusBoard = false; _focusBgCell(); }
  _maybeAuto();
}

/** Repaint the open pane from the installed state — the
 *  external entry (a remote install, a games-changed event).
 *  Held while one of my uploads flies, a glide runs, or a turn
 *  is mid-composition with steps invested — never dropped: the
 *  upload's settle, the glide's end and the composition's
 *  commit each end in a paint of the latest state. An install
 *  that extends the painted game by exactly one turn arms that
 *  turn's glide; every other repaint lands instantly. */
export function refreshGroupBgPane() {
  if (_sending || _anim || (_work && _work.steps.length)) {
    _refreshHeld = true;
    return;
  }
  _refreshHeld = false;
  const glide = groupBgGlideFor(_painted, _snapshot());
  if (glide) {
    const perStep = glide.steps.length
      ? Math.min(BG_STEP_MS, Math.max(110, Math.floor(1300 / glide.steps.length)))
      : BG_STEP_MS;
    _glideSteps(glide.base, glide.steps, glide.side, perStep, null);
    return;
  }
  _paintBgNow();
}

// ── Actions (data-action delegation targets) ────────────────────

function _newId(prefix) {
  return `${prefix}${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}

/** A game inside a match, composed whole: the roll-off, and
 *  the Crawford arm when the match's Crawford game is due —
 *  spent at game start, as solo spends it, so the state is
 *  consistent mid-game and the transcript's leading 'C' kills
 *  the cube. Returns the (possibly Crawford-armed) match with
 *  its game. */
function _composeGame(match) {
  const opening = openingRoll();
  const crawford = matchCrawfordPending(match);
  return {
    match: crawford ? { ...match, crawfordUsed: true } : match,
    game: {
      id: _newId('b'), matchId: match.id,
      events: [...(crawford ? ['C'] : []), `o${opening.dice[0]}${opening.dice[1]}`],
    },
  };
}

export function groupBgMatchLength(length) {
  const len = Number(length);
  if (!BG_MATCH_LENGTHS.includes(len)) return;
  _matchLength = len;
  _paintBgNow();
}

export function groupBgMatchStart() {
  if (!_ctx || _sending || _pendingUploads.has(_ctx.groupId) || state.readOnlyMode) return;
  const group = _group();
  if (!group || _pair(group).length !== 2) return;
  const s = _bgState();
  if (!s || s.state === 'invalid') return;
  const me = _ctx.memberId;
  const opp = _opponentId(group);
  if (!me || !opp) return;
  const base = s.state === 'ok' && s.record ? s.record : emptyGameFile('backgammon', _pair(group));
  if (base.game) return;
  if (base.match && !base.match.over) return; // a match is already running
  // D3: the creator plays White for the whole match; a successor
  // match swaps the colours its predecessor played.
  const prev = base.match?.players || base.lastGame?.players || null;
  const players = prev ? { w: prev.b, b: prev.w } : { w: me, b: opp };
  const fresh = {
    id: _newId('m'), length: _matchLength, players,
    score: { w: 0, b: 0 }, crawfordUsed: false, gamesPlayed: 0, over: false, winner: null,
  };
  const { match, game } = _composeGame(fresh);
  _showCreate = false;
  _upload({ ...base, match, game }, s.tip);
  // The opener's composition starts on the optimistic record,
  // bound to the creation's flight like a roll's (see
  // groupBgRoll): the roll-off dice are already known, and
  // _maybeStartWork starts the work only when the roll-off
  // made the clicker the opener.
  _startFlightWork();
}

export function groupBgNewMatch() {
  if (!_ctx) return;
  _showCreate = true;
  _paintBgNow();
}

export function groupBgNextGame() {
  if (!_ctx || _sending || _pendingUploads.has(_ctx.groupId) || state.readOnlyMode) return;
  const s = _bgState();
  if (!s || s.state !== 'ok' || !s.record?.match) return;
  const m = s.record.match;
  if (m.over || s.record.game) return;
  const { match, game } = _composeGame(m);
  _upload({ ...s.record, match, game }, s.tip);
  // Same flight binding as the match creation above.
  _startFlightWork();
}

export function groupBgRoll() {
  if (!_ctx || _auto || _sending || _work || _anim || state.readOnlyMode) return;
  const s = _bgState();
  if (!s || s.state !== 'ok' || !s.record?.game || !s.view) return;
  if (s.pendingActor !== _ctx.memberId) return;
  const dv = _displayView(s.record.game.events, _mySide(s.record));
  if (!dv || dv.status !== 'playing' || dv.pendingOffer || dv.pendingDice || dv.turn !== 'w') return;
  const dice = [1 + Math.floor(Math.random() * 6), 1 + Math.floor(Math.random() * 6)];
  const flight = _appendEvent(s, `r${dice[0]}${dice[1]}`);
  // The working turn starts on the optimistic record at once:
  // the roll is already composed into it, and composition
  // continues from the dice just uploaded — selection and
  // steps run while the upload flies, the working turn bound
  // to its flight. The flight's settle decides the work's
  // fate (see _settleFlightWork): landed, it is record-bound;
  // refused, it drops with the premise; a transport failure
  // suspends it under the failed bar that carries the roll.
  // (The upload's own first paint may already have started
  // the work through _maybeStartWork, bound the same way —
  // the start below is then the same composition restarted
  // in the same tick, before any tap can land in it.)
  const opt = _displayState();
  if (opt?.record?.game) {
    const odv = _displayView(opt.record.game.events, _mySide(opt.record));
    if (odv?.pendingDice && odv.turn === 'w') {
      _startWork(odv.pendingDice, odv);
      if (flight) _work.flight = flight;
    }
  }
  _paintBgNow();
}

export function groupBgPoint(target) {
  // Board input runs while no upload flies, and while the
  // composition's own base upload flies (the work is bound to
  // it — the dice are known, the composition is local); any
  // other flight (the turn's own commit, an answer, a concede)
  // still owns the board until it settles.
  if (!_ctx || _auto || _anim || !_work) return;
  if (_sending && !_workOnBaseFlight()) return;
  const slot = target === 'bar' ? BG_BAR : target === 'off' ? BG_OFF : Number(target);
  _focusCell = target === 'bar' || target === 'off' ? target : slot;
  const options = _nextSteps();
  // A single admissible source holds the selection (kept in
  // step by _syncSel; re-asserted here so the tap handling
  // below always sees it).
  const forced = bgForcedSource(options);
  if (forced !== null) _sel = forced;
  if (_sel !== null) {
    // A combined destination first: one tap plays both dice
    // through the intermediate point, as a single glide chain.
    const pair = _combinedTargets().get(slot);
    if (pair) {
      const before = _work.state;
      const depth = _work.steps.length;
      _work.plays = _work.plays.filter(p => {
        const a = p.steps[depth], b = p.steps[depth + 1];
        return a && b && a.from === pair.steps[0].from && a.to === pair.steps[0].to
          && b.from === pair.steps[1].from && b.to === pair.steps[1].to;
      });
      _work.steps = [..._work.steps, pair.steps[0], pair.steps[1]];
      _work.state = applyStep(applyStep(_work.state, 'w', pair.steps[0]), 'w', pair.steps[1]);
      _syncSel();
      // No commit on completion: a finished composition waits
      // for its Validate (the glide's final paint shows the
      // board cluster it rides on).
      _glideSteps(before, pair.steps, 'w', BG_STEP_MS, null);
      return;
    }
    const step = options.find(s => s.from === _sel && s.to === slot);
    if (step) {
      const before = _work.state;
      _work.plays = _work.plays.filter(p => {
        const st = p.steps[_work.steps.length];
        return st && st.from === step.from && st.to === step.to;
      });
      _work.steps = [..._work.steps, step];
      _work.state = applyStep(_work.state, 'w', step);
      _syncSel();
      _glideSteps(before, [step], 'w', BG_STEP_MS, null);
      return;
    }
  }
  // While a single source is admissible its selection is
  // forced: a tap that is not one of its destinations changes
  // nothing — no deselect, no reselect.
  if (forced !== null) return;
  // (Re)select a source that starts at least one legal step —
  // a combined move's first step is one, so combined sources
  // select through the same test. Tapping the selected source
  // itself clears the selection instead: a source is no
  // destination of its own steps, so the tap can only mean
  // "put it back" — the dots un-scope to every source again.
  _sel = slot === _sel ? null : options.some(s => s.from === slot) ? slot : null;
  _paintBgNow();
}

/** Validate: commit the composed turn — the one commit
 *  trigger a composition has. The turn uploads whole through
 *  the standing path (optimistic paint while it flies; the
 *  failed bar and its retry if the transport refuses it).
 *  Pressed while the composition's base upload still flies,
 *  the commit chains behind that flight in _commitWork and
 *  appends to the landed record — never on top of a roll that
 *  has not landed. A composition that can still be continued
 *  — dice remain playable — validates nothing: the button is
 *  not rendered then, and this guard is its twin. */
export function groupBgValidate() {
  if (!_ctx || _anim || state.readOnlyMode) return;
  if (_sending && !_workOnBaseFlight()) return;
  if (!_work || !_work.steps.length || _nextSteps().length) return;
  _commitWork();
}

/** Cancel: throw the composed steps away and start the turn
 *  over from the standing roll — available from the first
 *  composed step until validation, mid-composition and
 *  finishable alike, so a composition is never a trap (the
 *  concede and the abandonment both refuse to move while one
 *  stands; this is the way out). Purely local: the roll is
 *  already the shared record and stays, the composition never
 *  left this client, so nothing uploads and the failed bar is
 *  not involved. Not gated on read-only mode — it writes
 *  nothing, and gating it would strand the composition. */
export function groupBgCancelTurn() {
  if (!_ctx || _anim) return;
  if (_sending && !_workOnBaseFlight()) return;
  const reset = groupBgResetWork(_work);
  if (!reset) return;
  _work = reset;
  _sel = null;
  _syncSel();
  _paintBgNow();
}

export function groupBgDouble() {
  if (!_ctx || _auto || _sending || _work || _anim || state.readOnlyMode) return;
  const s = _bgState();
  if (!s || s.state !== 'ok' || !s.record?.game) return;
  if (s.pendingActor !== _ctx.memberId) return;
  const dv = _displayView(s.record.game.events, _mySide(s.record));
  if (!_canOffer(s.record, dv)) return;
  _appendEvent(s, 'D');
}

export function groupBgCubeAccept() {
  if (!_ctx || _sending || state.readOnlyMode) return;
  const s = _bgState();
  if (!s || s.state !== 'ok' || !s.record?.game || !s.view?.pendingOffer) return;
  if (s.pendingActor !== _ctx.memberId) return;
  _focusBoard = true; // the answer hands focus back to the board
  _appendEvent(s, 'A');
}

export function groupBgCubeRefuse() {
  if (!_ctx || _sending || state.readOnlyMode) return;
  const s = _bgState();
  if (!s || s.state !== 'ok' || !s.record?.game || !s.view?.pendingOffer) return;
  if (s.pendingActor !== _ctx.memberId) return;
  _focusBoard = true;
  _appendEvent(s, 'R');
}

/** The flag on the board asks first, as solo's does: the tap
 *  opens the shared confirm in its neutral tone with the
 *  concrete stake in the body — the opponent scores the game
 *  at the current cube. */
export function groupBgResign() {
  if (!_ctx || _auto || _sending || _work || _anim || state.readOnlyMode) return;
  const s = _bgState();
  if (!s || s.state !== 'ok' || !s.record?.game || !s.view) return;
  if (s.pendingActor !== _ctx.memberId || s.view.pendingOffer) return;
  const group = _group();
  const oppName = _memberName(group, _opponentId(group));
  showConfirmAction(
    t('games.bg_resign_title'),
    t('games.bg_resign_msg', oppName, s.view.cube.value),
    () => _doResign(),
    null,
    {
      variant: 'neutral',
      btnText: t('games.bg_concede'),
      iconSvg: lucideIcon('flag', 28),
      btnIconSvg: lucideIcon('flag', 15, 'currentColor'),
    },
  );
}

/** The concede itself, once confirmed — the guards re-run, as
 *  the table may have moved while the confirm was up. */
function _doResign() {
  if (!_ctx || _auto || _sending || _work || state.readOnlyMode) return;
  const s = _bgState();
  if (!s || s.state !== 'ok' || !s.record?.game || !s.view) return;
  if (s.pendingActor !== _ctx.memberId || s.view.pendingOffer) return;
  _appendEvent(s, 'S');
}

/** May the viewer abandon the standing match right now? The
 *  match card's gate, shared by the button's disabled state,
 *  the confirm's opening and the write itself: a match stands
 *  and is unfinished, nothing of mine is in flight, and the
 *  action is mine — during a game, the pending actor with no
 *  offer standing and no turn half-composed or gliding (the
 *  concede flag's states); between games the slot is 'either',
 *  so the gate is the flight guards alone. */
function _abandonable(s) {
  if (_auto) return false;
  if (_sending || _pendingUploads.has(_ctx.groupId) || state.readOnlyMode) return false;
  if (!s || s.state !== 'ok' || !s.record?.match || s.record.match.over) return false;
  if (!s.record.game) return true;
  if (_work || _suspendedWork || _anim) return false;
  return s.pendingActor === _ctx.memberId
    && !!s.view && s.view.status === 'playing' && !s.view.pendingOffer;
}

/** Abandoning a match asks first, exactly as solo's does: the
 *  shared confirm in its neutral tone, the finished games'
 *  standing made plain in the body. The match is a shared
 *  record, so unlike solo the write is gated — see
 *  _abandonable — and the merge judges it exactly. */
export function groupBgAbandon() {
  if (!_ctx) return;
  const s = _bgState();
  if (!_abandonable(s)) return;
  showConfirmAction(
    t('games.bg_match_abandon_title'),
    t('games.bg_match_abandon_msg'),
    () => _doAbandon(),
    null,
    {
      variant: 'neutral',
      btnText: t('games.bg_match_abandon'),
      iconSvg: lucideIcon('log-out', 28),
      btnIconSvg: lucideIcon('log-out', 15, 'currentColor'),
    },
  );
}

/** The abandonment itself, once confirmed — the guards re-run,
 *  as the table may have moved while the confirm was up. One
 *  upload: match and game cleared, the retained stub and both
 *  tallies carried untouched, so the finished games keep their
 *  stats and the abandoned match counts nothing (D10). Either
 *  member may create the next match from the cleared record. */
function _doAbandon() {
  if (!_ctx) return;
  const s = _bgState();
  if (!_abandonable(s)) return;
  _work = null; _sel = null;
  if (_passTimer) { clearTimeout(_passTimer); _passTimer = null; }
  _upload({ ...s.record, match: null, game: null }, s.tip);
}

export function groupBgRetry() {
  if (!_failed || !_ctx || _sending) return;
  const { record, baseTip } = _failed;
  const flight = _upload(record, baseTip);
  // A composition suspended under this bar follows the retry
  // as it followed the original flight: the retry's settle
  // restores it over the landed roll, or drops it if the
  // premise is gone (see _settleFlightWork).
  if (flight && _suspendedWork) _suspendedWork.flight = flight;
}

export function groupBgDismissFailed() {
  _failed = null;
  // Dismissing a failed roll dismisses the composition built
  // on it with it: the roll never landed, so the turn composed
  // against it has no record to stand on. The pane repaints to
  // the pre-roll state — the roll still owed, nothing composed.
  _suspendedWork = null;
  _paintBgNow();
}

/** Reset a frozen backgammon file (D8): the same neutral
 *  confirm and the same one write as the chess reset — the
 *  fresh empty schema for the current pair, bound to the
 *  frozen file's tip and the fingerprint of the damaged
 *  content this confirm was opened against. The whole file
 *  goes: match, stub and tallies with the game. */
export function groupBgReset() {
  if (!_ctx || _pendingUploads.has(_ctx.groupId) || state.readOnlyMode) return;
  const group = _group();
  if (!group) return;
  const s = _bgState();
  if (!s || s.state !== 'invalid') return;
  const groupId = _ctx.groupId;
  showConfirmAction(
    t('groups.games_reset_confirm_title'),
    t('groups.games_reset_confirm_body'),
    async () => {
      if (_pendingUploads.has(groupId)) return;
      _pendingUploads.add(groupId);
      try {
        await state.sharing.uploadGroupGame(groupId, 'backgammon',
          emptyGameFile('backgammon', _pair(group)),
          { baseTip: s.tip, baseFingerprint: s.fingerprint });
      } catch {
        showToast(t('toast.update_failed'), 'error');
      } finally {
        _pendingUploads.delete(groupId);
        _paintBgNow();
      }
    },
    null,
    { variant: 'neutral', btnText: t('groups.games_reset') },
  );
}

// ── Keyboard model ──────────────────────────────────────────────
// The solo board's model on this pane's cells (they wear the
// same .bg-hit class under their data-board mark, which is what
// keeps games.js's own handler off them): arrows walk the
// displayed orientation, Enter/Space activate through
// groupBgPoint, Escape clears the selection — never a played
// step: discarding composed steps is the board cluster's
// Cancel, not the keyboard's. Between games the
// retained final board takes the arrows too, reading only, as
// on solo's ended board.

function _syncBgRovingTabindex() {
  document.querySelectorAll('#groupsView .groups-group-games .bg-hit').forEach(cell => {
    cell.setAttribute('tabindex', cell.dataset.pt === String(_focusCell) ? '0' : '-1');
  });
}

document.addEventListener('keydown', (e) => {
  const cell = e.target;
  if (!cell || !cell.classList || !cell.classList.contains('bg-hit')) return;
  if (cell.dataset.board !== 'group-bg') return;
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if (!_ctx) return;
  const key = cell.dataset.pt;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    groupBgPoint(key);
    return;
  }
  if (e.key === 'Escape') {
    // A forced selection (a single admissible source) is not
    // cleared — there is nothing else to select.
    if (_work && _sel !== null && bgForcedSource(_nextSteps()) === null) {
      e.preventDefault();
      _sel = null;
      _paintBgNow();
    }
    return;
  }
  let next = null;
  if (e.key === 'ArrowLeft') next = nextBgFocus(key, -1, 0);
  else if (e.key === 'ArrowRight') next = nextBgFocus(key, 1, 0);
  else if (e.key === 'ArrowUp') next = nextBgFocus(key, 0, -1);
  else if (e.key === 'ArrowDown') next = nextBgFocus(key, 0, 1);
  else if (e.key === 'Home') next = nextBgFocus(key, -13, 0);
  else if (e.key === 'End') next = nextBgFocus(key, 13, 0);
  else return;
  e.preventDefault();
  _focusCell = next;
  const target = document.querySelector(`#groupsView .groups-group-games .bg-hit[data-pt="${CSS.escape(String(next))}"]`);
  if (target) target.focus({ preventScroll: true });
  _syncBgRovingTabindex();
});

document.addEventListener('focusin', (e) => {
  if (e.target && e.target.classList && e.target.classList.contains('bg-hit')
    && e.target.dataset.board === 'group-bg') {
    _focusCell = e.target.dataset.pt;
  }
});

// ── Delegation targets ──────────────────────────────────────────

window.groupBgRoll = groupBgRoll;
window.groupBgAuto = groupBgAuto;
window.groupBgAutoStop = groupBgAutoStop;
window.groupBgPoint = groupBgPoint;
window.groupBgValidate = groupBgValidate;
window.groupBgCancelTurn = groupBgCancelTurn;
window.groupBgDouble = groupBgDouble;
window.groupBgCubeAccept = groupBgCubeAccept;
window.groupBgCubeRefuse = groupBgCubeRefuse;
window.groupBgResign = groupBgResign;
window.groupBgAbandon = groupBgAbandon;
window.groupBgMatchLength = groupBgMatchLength;
window.groupBgMatchStart = groupBgMatchStart;
window.groupBgNextGame = groupBgNextGame;
window.groupBgNewMatch = groupBgNewMatch;
window.groupBgReset = groupBgReset;
window.groupBgRetry = groupBgRetry;
window.groupBgDismissFailed = groupBgDismissFailed;
