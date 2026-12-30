// ===================================================================
// GAMES — playable games inside the announcements group
// ===================================================================
// The announcements group gains a third subview next to
// Announcements and Tips: Games. V1 is chess against Clawderlos,
// the DeLaClaw mascot (js/chess.js — rules and engine, pure), one
// player, offline:
// everything runs locally and the modules ride the service-worker
// precache. The subview lives only on the synthetic announcements
// group; real groups keep their own subviews and never see it.
// Multiplayer in real groups is a later extension — nothing here
// is welded to the announcements pane beyond this view living in
// it; the game state and stats are the user's own.
//
// Persistence follows the announcements-state pattern with one
// deliberate difference. The saved game is its story in compact
// standard form: a PGN movetext string ("1. e4 e5 2. Nf3 …") plus
// the few scalars the movetext can't carry (the player's side,
// the difficulty, the finished status). The position is DERIVED
// by replaying the movetext through the engine on load — no board
// snapshots are ever stored. A finished game's record against
// Clawderlos (played / won / lost / drawn per difficulty level)
// rides in the same blob, counted exactly once per game id.
//
// And retention is best-effort by design: the blob lives in the
// user's personal settings (Drive-synced; localStorage in demo),
// but a failed save — offline, quota, whatever — is swallowed.
// Play is never blocked, never interrupted and never nagged; the
// game continues in memory and that session's retention is simply
// not promised.
//
// The board is keyboard-operable as well as tappable: it renders
// as an ARIA grid — one focusable cell per square under a roving
// tabindex, arrow keys walking the displayed orientation, Enter
// driving the very same square activation a tap does — with a
// spoken name per square (coordinate + occupant) and the turn
// status carried on a live region, so a full game is playable
// without a pointer.

import state from './state.js';
import { t } from './i18n.js';
import { esc, showToast } from './utils.js';
import { lucideIcon } from './icons.js';
import { MASCOT_NAME, mascotAvatarHtml } from './announcements.js';
import {
  startState, applySAN, makeMove, moveToSAN, generateLegalMoves, gameResult,
  inCheck, findBestMove, sanListToPgn, pgnToSanList, squareName,
} from './chess.js';
import {
  BG_BAR, BG_OFF, legalPlays, applyStep, botChoosePlay, botOffersDouble,
  botTakesDouble, openingRoll, replayTranscript, stepsToNotation, notationToSteps, CUBE_MAX,
} from './backgammon.js';

export const GAMES_STATE_KEY = 'games_state';
export const GAMES_LS_KEY = 'claw_cc_games_state';

const BOT_DELAY_MS = 700;      // long enough for the move slide to settle
const MOVE_ANIM_MS = 180;

// ── Stored shape ─────────────────────────────────────────────────
// { chess: { id, pgn, player: 'w'|'b', level: 1|2|3,
//            status: 'playing'|'checkmate'|'stalemate'|'draw'|'resigned',
//            winner: 'player'|'bot'|null },
//   stats: { byLevel: { '1': {played,won,lost,drawn}, … },
//            countedId: <the game id already in the stats> },
//   backgammon: { id, level: 1|2|3, events: [<transcript strings>] },
//   bgStats: { byLevel: { '1': {played,won,lost,points}, … },
//              countedId: <the game id already in the stats> } }
// The backgammon section is additive: a blob written before it
// existed parses with a fresh backgammon game, and the chess
// section's shape is untouched. A backgammon game is stored as
// its transcript (js/backgammon.js) — dice, steps and cube events
// — and its position, cube and result are derived by replay.

function freshStats() {
  return { byLevel: { '1': { played: 0, won: 0, lost: 0, drawn: 0 }, '2': { played: 0, won: 0, lost: 0, drawn: 0 }, '3': { played: 0, won: 0, lost: 0, drawn: 0 } }, countedId: null };
}

function freshBgStats() {
  return { byLevel: { '1': { played: 0, won: 0, lost: 0, points: 0 }, '2': { played: 0, won: 0, lost: 0, points: 0 }, '3': { played: 0, won: 0, lost: 0, points: 0 } }, countedId: null };
}

function newBgGame(level = 2) {
  const opening = openingRoll();
  return {
    id: `b${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`,
    level,
    events: [`o${opening.dice[0]}${opening.dice[1]}`],
  };
}

/** Replay a stored backgammon record; a malformed one degrades
 *  to a fresh game, never a crash (same rule as chess). */
function reviveBgGame(record) {
  if (!record || typeof record !== 'object' || !Array.isArray(record.events)) return null;
  const level = [1, 2, 3].includes(record.level) ? record.level : 2;
  const view = replayTranscript(record.events);
  if (!view) return null;
  const game = {
    id: typeof record.id === 'string' && record.id ? record.id : newBgGame(level).id,
    level,
    events: record.events.slice(),
  };
  return { game, view };
}

function newGame(player = 'w', level = 2) {
  return {
    id: `g${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`,
    pgn: '', player, level, status: 'playing', winner: null,
  };
}

/** Replay a stored game record into a position, or return null
 *  when the record is malformed — a bad blob degrades to a fresh
 *  game, never to a crash. The stored status is trusted only where
 *  the position agrees (resignation is the one finish the position
 *  can't prove, so it is taken on the record's word). */
function reviveGame(record) {
  if (!record || typeof record !== 'object') return null;
  const player = record.player === 'b' ? 'b' : 'w';
  const level = [1, 2, 3].includes(record.level) ? record.level : 2;
  let position = startState();
  const sans = pgnToSanList(record.pgn);
  try {
    for (const san of sans) position = applySAN(position, san);
  } catch { return null; }
  const game = {
    id: typeof record.id === 'string' && record.id ? record.id : newGame(player, level).id,
    pgn: sanListToPgn(sans), player, level, status: 'playing', winner: null,
  };
  const result = gameResult(position);
  if (record.status === 'resigned') { game.status = 'resigned'; game.winner = 'bot'; }
  else if (result) {
    game.status = result.type === 'draw' ? 'draw' : result.type;
    game.winner = result.type === 'checkmate' ? (result.winner === player ? 'player' : 'bot') : null;
    game.resultReason = result.reason || null;
  }
  return { game, position };
}

export function parseGamesBlob(value) {
  let parsed = value;
  if (typeof value === 'string') {
    try { parsed = JSON.parse(value); } catch { parsed = null; }
  }
  const session = { game: null, position: null, stats: freshStats(), bgGame: null, bgView: null, bgStats: freshBgStats() };
  if (parsed && typeof parsed === 'object') {
    const revived = reviveGame(parsed.chess);
    if (revived) { session.game = revived.game; session.position = revived.position; }
    const bgRevived = reviveBgGame(parsed.backgammon);
    if (bgRevived) { session.bgGame = bgRevived.game; session.bgView = bgRevived.view; }
    const bgByLevel = parsed.bgStats?.byLevel;
    if (bgByLevel && typeof bgByLevel === 'object') {
      for (const lvl of ['1', '2', '3']) {
        const line = bgByLevel[lvl];
        if (!line) continue;
        for (const k of ['played', 'won', 'lost']) {
          const n = Number(line[k]);
          if (Number.isFinite(n) && n >= 0) session.bgStats.byLevel[lvl][k] = Math.floor(n);
        }
        const pts = Number(line.points);
        if (Number.isFinite(pts)) session.bgStats.byLevel[lvl].points = Math.floor(pts);
      }
    }
    if (typeof parsed.bgStats?.countedId === 'string') session.bgStats.countedId = parsed.bgStats.countedId;
    const byLevel = parsed.stats?.byLevel;
    if (byLevel && typeof byLevel === 'object') {
      for (const lvl of ['1', '2', '3']) {
        const line = byLevel[lvl];
        if (!line) continue;
        for (const k of ['played', 'won', 'lost', 'drawn']) {
          const n = Number(line[k]);
          if (Number.isFinite(n) && n >= 0) session.stats.byLevel[lvl][k] = Math.floor(n);
        }
      }
    }
    if (typeof parsed.stats?.countedId === 'string') session.stats.countedId = parsed.stats.countedId;
  }
  if (!session.game) {
    session.game = newGame();
    session.position = startState();
  }
  if (!session.bgGame) {
    const fresh = newBgGame();
    session.bgGame = fresh;
    session.bgView = replayTranscript(fresh.events);
  }
  return session;
}

// ── The session store ────────────────────────────────────────────
// In-memory first: the session is playable the moment it exists,
// loaded or not. Loads replace it wholesale when they land (a game
// touched before the load settles yields to the stored one — the
// pane only becomes interactive once painted from a settled load,
// so this is a beat, not a race). Saves are fire-and-forget: the
// whole blob, errors caught and logged, Drive writes serialised
// through a pump so the stored blob converges on the newest state
// — retention is best-effort (see the header), so nothing here
// ever throws into the UI, and read-only mode writes nothing at
// all.

let _session = null;
let _loadPromise = null;

function ensureGamesState() {
  if (_session) return Promise.resolve(_session);
  if (!_loadPromise) {
    _loadPromise = (async () => {
      let loaded = null;
      try {
        if (state.demoMode) {
          loaded = parseGamesBlob(localStorage.getItem(GAMES_LS_KEY));
        } else if (state.db) {
          const { data, error } = await state.db.from('settings').select('value').eq('key', GAMES_STATE_KEY);
          if (error) throw error;
          loaded = parseGamesBlob(data?.[0]?.value);
        }
      } catch (e) { console.warn('games state load:', e); }
      _session = loaded || parseGamesBlob(null);
      _loadPromise = null;
      if (recordBgStatsOnce()) saveGames();
      refreshGamesPane();
      maybeScheduleBot();
      maybeScheduleBgBot();
      return _session;
    })();
  }
  return _loadPromise;
}

function saveGames() {
  if (!_session || state.readOnlyMode) return;
  const blob = JSON.stringify({ chess: _session.game, stats: _session.stats, backgammon: _session.bgGame, bgStats: _session.bgStats });
  try {
    if (state.demoMode) {
      localStorage.setItem(GAMES_LS_KEY, blob);
    } else if (state.db) {
      queueGamesSave(blob);
    }
  } catch (e) { console.warn('games state save:', e); }
}

/** A serialised, coalescing writer for the Drive path: one write
 *  in flight at a time, each waiting for the previous to settle,
 *  and values queued behind it collapsing to the newest — fired
 *  unchained, two whole-blob upserts could land out of order and
 *  let an older snapshot overwrite a newer one. Still
 *  fire-and-forget for the caller and still best-effort: a failed
 *  write is logged and the queue moves on to whatever queued
 *  behind it. Exported for the suite, which drives it with a fake
 *  write whose promises resolve by hand. */
export function createSaveQueue(write) {
  let inFlight = false;
  let pending = null;
  const pump = () => {
    if (inFlight || pending == null) return;
    const value = pending;
    pending = null;
    inFlight = true;
    let result;
    try {
      result = write(value);
    } catch (e) {
      console.warn('games state save:', e);
      inFlight = false;
      pump();
      return;
    }
    Promise.resolve(result)
      .then(({ error } = {}) => { if (error) console.warn('games state save:', error); })
      .catch(e => console.warn('games state save:', e))
      .then(() => { inFlight = false; pump(); });
  };
  return (value) => { pending = value; pump(); };
}

const queueGamesSave = createSaveQueue(blob => state.db.from('settings').upsert(
  { key: GAMES_STATE_KEY, value: blob, updated_at: new Date().toISOString() },
  { onConflict: 'key' }));

// ── Play session (view state, never stored) ─────────────────────

let _selected = -1;          // square index of the tapped piece
let _targets = [];           // legal moves for the selected piece
let _promo = null;           // { from, to } awaiting the promotion choice
let _thinking = false;
let _botTimer = null;
let _lastMove = null;        // { from, to } for the highlight
let _animFrom = null;        // the slide's origin square, consumed by one render
let _actionAt = 0;           // double-fire lock for the control buttons
let _focusSq = -1;           // the roving-tabindex square (keyboard focus position)

function game() { return _session?.game; }
function position() { return _session?.position; }
function sans() { return pgnToSanList(game().pgn); }
function playerTurn() { return position() && position().turn === game().player; }
function live() { return !!game() && game().status === 'playing'; }

function clearBotTimer() { if (_botTimer) { clearTimeout(_botTimer); _botTimer = null; } }

function maybeScheduleBot() {
  if (!_session || !live() || playerTurn() || _thinking) return;
  _thinking = true;
  refreshGamesPane();
  _botTimer = setTimeout(() => {
    _botTimer = null;
    try {
      const move = findBestMove(position(), game().level);
      if (move && live() && !playerTurn()) commitMove(move, true);
    } catch (e) { console.warn('games bot:', e); }
    _thinking = false;
    refreshGamesPane();
  }, BOT_DELAY_MS);
}

/** Play a move (the player's or the bot's): SAN into the movetext,
 *  the position re-derived, a finish recorded at most once. */
function commitMove(move, byBot) {
  const g = game();
  const san = moveToSAN(position(), move);
  _lastMove = { from: move.from, to: move.to };
  _animFrom = { from: move.from, to: move.to };
  _session.position = makeMove(position(), move);
  g.pgn = sanListToPgn([...sans(), san]);
  _selected = -1; _targets = []; _promo = null;
  settleFinish();
  saveGames();
  refreshGamesPane();
  if (!byBot) maybeScheduleBot();
}

function settleFinish() {
  const g = game();
  if (g.status !== 'playing') return;
  const result = gameResult(position());
  if (!result) return;
  g.status = result.type === 'draw' ? 'draw' : result.type;
  g.resultReason = result.reason || null;
  g.winner = result.type === 'checkmate' ? (result.winner === g.player ? 'player' : 'bot') : null;
  recordStatsOnce();
}

function recordStatsOnce() {
  const g = game();
  const stats = _session.stats;
  if (!g || g.status === 'playing' || stats.countedId === g.id) return;
  const line = stats.byLevel[String(g.level)];
  line.played += 1;
  if (g.winner === 'player') line.won += 1;
  else if (g.winner === 'bot') line.lost += 1;
  else line.drawn += 1;
  stats.countedId = g.id;
}

// ══ BACKGAMMON ══════════════════════════════════════════════════
// The second game in the subview, against Clawderlos (the bot of
// js/backgammon.js). The same standing rules as chess: everything
// is local and SVG, the game is stored as a compact replayable
// transcript (dice + steps + cube events — a full game is about a
// kilobyte), stats count exactly once per game id, and saves are
// fire-and-forget. The doubling cube is a first-class part of the
// game: offers go through the modal when Clawderlos offers, and
// his accept/refuse decisions use the engine's equity model.
// Single games only in v1 — no Crawford rule, no match play; the
// stats keep a cumulative point score instead.

function bgGame() { return _session?.bgGame; }
function bgView() { return _session?.bgView; }

/** Record a finished backgammon game in the stats, at most once
 *  per game id (the countedId guard, as for chess). Returns true
 *  when it counted, so the load path can persist the catch-up. */
function recordBgStatsOnce() {
  const g = bgGame(), v = bgView(), stats = _session?.bgStats;
  if (!g || !v || v.status !== 'over' || stats.countedId === g.id) return false;
  const line = stats.byLevel[String(g.level)];
  line.played += 1;
  if (v.winner === 'w') { line.won += 1; line.points += v.points; }
  else { line.lost += 1; line.points -= v.points; }
  stats.countedId = g.id;
  return true;
}

/** Append one transcript event, re-derive the position by replay,
 *  record a finish at most once, save (best-effort) and repaint. */
function appendBgEvent(ev) {
  const g = bgGame();
  if (!g) return;
  g.events.push(ev);
  const view = replayTranscript(g.events);
  if (!view) { g.events.pop(); console.warn('games bg: event rejected by replay:', ev); return; }
  _session.bgView = view;
  recordBgStatsOnce();
  saveGames();
  refreshGamesPane();
}

// Working state for the turn being played right now — never
// stored. _bgWork holds the dice, the position at the turn's
// start, the steps applied so far, and the legal plays still
// consistent with them: a step is only ever offered when a full
// legal play starts with it, so the must-use-both-dice and
// higher-die rules hold by construction.
let _bgWork = null;          // { dice, base, state, plays, steps }
let _bgSel = null;           // selected source: slot index | BG_BAR | null
let _bgThinking = false;
let _bgTimer = null;
let _bgShownDice = null;     // { dice, side } — the last roll, for the board
let _bgFocusCell = 'bar';    // roving-focus cell key for the bg board

function clearBgTimer() { if (_bgTimer) { clearTimeout(_bgTimer); _bgTimer = null; } }

function bgLive() { const v = bgView(); return !!v && v.status === 'playing'; }

/** Can this side offer a double right now? (Before its roll, cube
 *  below the cap, cube centred or already theirs.) */
function bgCanOffer(side) {
  const v = bgView();
  if (!v || v.status !== 'playing' || v.pendingOffer || v.pendingDice) return false;
  if (v.turn !== side || v.cube.value >= CUBE_MAX) return false;
  return v.cube.owner === 'c' || v.cube.owner === side;
}

/** The legal next steps from the working position: the step at
 *  the current depth of every play still consistent with the
 *  steps already applied, deduplicated. */
function bgNextSteps() {
  if (!_bgWork) return [];
  const depth = _bgWork.steps.length;
  const seen = new Set();
  const out = [];
  for (const play of _bgWork.plays) {
    const step = play.steps[depth];
    if (!step) continue;
    const key = `${step.from}>${step.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(step);
  }
  return out;
}

function bgStartWork(dice) {
  const v = bgView();
  _bgWork = {
    dice,
    base: v.state,
    state: v.state,
    plays: legalPlays(v.state, v.turn, dice),
    steps: [],
  };
  _bgSel = null;
  _bgShownDice = { dice, side: v.turn };
  refreshGamesPane();
  // A roll with no legal move at all commits as a pass at once —
  // the dice stay on the board for a beat so the player sees why.
  if (_bgWork.plays.every(p => p.steps.length === 0)) {
    const gameId = bgGame().id;
    setTimeout(() => {
      if (_bgWork && bgGame()?.id === gameId && bgView()?.turn === 'w') bgCommitWork();
    }, 900);
  }
}

function bgCommitWork() {
  if (!_bgWork) return;
  const ev = `${_bgWork.dice[0]}${_bgWork.dice[1]}:${stepsToNotation(bgView().turn, _bgWork.steps)}`;
  _bgWork = null;
  _bgSel = null;
  appendBgEvent(ev);
  maybeScheduleBgBot();
}

// ── Clawderlos's turn ────────────────────────────────────────────
// One timer chain drives him: answer a pending offer from the
// player, consider offering himself (the offer itself needs the
// player, so it parks as a modal when the backgammon pane is the
// one on screen — and waits, unopened, when it isn't), then roll
// and play the engine's chosen play whole.

function maybeScheduleBgBot() {
  if (!_session || !bgLive() || _bgThinking) return;
  const v = bgView();
  if (v.pendingOffer) {
    if (v.turn === 'w') { scheduleBg(() => bgBotAnswerOffer()); return; }
    // Clawderlos offered and the player must answer: the modal
    // opens when the backgammon pane is shown (gamesSwitch and
    // initGamesPane call back in here).
    if (_activeGame === 'backgammon') openBgCubeModal();
    return;
  }
  if (v.turn !== 'b') return;
  scheduleBg(() => bgBotRollAndPlay());
}

function scheduleBg(fn) {
  _bgThinking = true;
  refreshGamesPane();
  _bgTimer = setTimeout(() => {
    _bgTimer = null;
    _bgThinking = false;
    try { fn(); } catch (e) { console.warn('games bg bot:', e); }
    refreshGamesPane();
  }, BOT_DELAY_MS);
}

function bgBotAnswerOffer() {
  if (!bgLive() || !bgView().pendingOffer || bgView().turn !== 'w') return;
  const g = bgGame();
  if (botTakesDouble(bgView().state, 'b', g.level)) {
    appendBgEvent('A');
    showToast(t('games.bg_cube_bot_accepts', bgView().cube.value), 'success');
  } else {
    appendBgEvent('R');
    showToast(t('games.bg_cube_bot_refuses', bgView().points), 'info');
  }
}

function bgBotRollAndPlay() {
  const v = bgView();
  if (!bgLive() || v.turn !== 'b' || v.pendingOffer) return;
  const g = bgGame();
  if (bgCanOffer('b') && botOffersDouble(v.state, 'b', g.level)) {
    appendBgEvent('D');
    if (_activeGame === 'backgammon') openBgCubeModal();
    return;
  }
  const dice = v.pendingDice || [1 + Math.floor(Math.random() * 6), 1 + Math.floor(Math.random() * 6)];
  _bgShownDice = { dice, side: 'b' };
  _bgThinking = true;
  refreshGamesPane();
  const play = botChoosePlay(v.state, 'b', dice, g.level);
  _bgTimer = setTimeout(() => {
    _bgTimer = null;
    _bgThinking = false;
    if (!bgLive() || bgView().turn !== 'b') { refreshGamesPane(); return; }
    appendBgEvent(`${dice[0]}${dice[1]}:${stepsToNotation('b', play.steps)}`);
  }, 450);
}

// ── The player's actions ─────────────────────────────────────────

export function gamesBgRoll() {
  if (!_session || _bgThinking || _bgWork || !bgLive()) return;
  const v = bgView();
  if (v.turn !== 'w' || v.pendingOffer) return;
  const dice = v.pendingDice || [1 + Math.floor(Math.random() * 6), 1 + Math.floor(Math.random() * 6)];
  bgStartWork(dice);
}

export function gamesBgPoint(target) {
  if (!_session || _bgThinking || !bgLive() || !_bgWork) return;
  const slot = target === 'bar' ? BG_BAR : target === 'off' ? BG_OFF : Number(target);
  _bgFocusCell = target === 'bar' || target === 'off' ? target : slot;
  const options = bgNextSteps();
  if (_bgSel !== null) {
    const step = options.find(s => s.from === _bgSel && s.to === slot);
    if (step) {
      _bgWork.plays = _bgWork.plays.filter(p => {
        const st = p.steps[_bgWork.steps.length];
        return st && st.from === step.from && st.to === step.to;
      });
      _bgWork.steps = [..._bgWork.steps, step];
      _bgWork.state = applyStep(_bgWork.state, 'w', step);
      _bgSel = null;
      refreshGamesPane();
      if (!bgNextSteps().length) bgCommitWork();
      return;
    }
  }
  // (Re)select a source that starts at least one legal step.
  _bgSel = options.some(s => s.from === slot) ? slot : null;
  refreshGamesPane();
}

export function gamesBgUndoTurn() {
  if (!_bgWork || !bgView()) return;
  const v = bgView();
  _bgWork = {
    dice: _bgWork.dice,
    base: v.state,
    state: v.state,
    plays: legalPlays(v.state, 'w', _bgWork.dice),
    steps: [],
  };
  _bgSel = null;
  refreshGamesPane();
}

export function gamesBgDouble() {
  if (!_session || _bgThinking || _bgWork || !bgCanOffer('w')) return;
  appendBgEvent('D');
  scheduleBg(() => bgBotAnswerOffer());
}

export function gamesBgCubeResponse(accept) {
  if (!_session || !bgLive() || !bgView().pendingOffer || bgView().turn !== 'b') return;
  closeBgCubeModal();
  appendBgEvent(accept ? 'A' : 'R');
  if (accept) maybeScheduleBgBot();
}

export function gamesBgNew() {
  if (!_session || actionLocked()) return;
  clearBgTimer(); _bgThinking = false;
  _bgWork = null; _bgSel = null; _bgShownDice = null;
  _session.bgGame = newBgGame(bgGame().level);
  _session.bgView = replayTranscript(_session.bgGame.events);
  saveGames();
  refreshGamesPane();
  maybeScheduleBgBot();
}

export function gamesBgLevel(level) {
  if (!_session) return;
  const lvl = Number(level);
  if (![1, 2, 3].includes(lvl) || lvl === bgGame().level) return;
  clearBgTimer(); _bgThinking = false;
  _bgWork = null; _bgSel = null; _bgShownDice = null;
  _session.bgGame = newBgGame(lvl);
  _session.bgView = replayTranscript(_session.bgGame.events);
  saveGames();
  refreshGamesPane();
  maybeScheduleBgBot();
}

export function gamesBgResign() {
  if (!_session || actionLocked() || !bgLive()) return;
  const v = bgView();
  if (v.turn !== 'w' || v.pendingOffer || _bgWork) return;
  clearBgTimer(); _bgThinking = false;
  appendBgEvent('S');
}

// ── The cube-offer modal ─────────────────────────────────────────
// Clawderlos's offers arrive as a modal with the stakes stated —
// the same overlay pattern as the chess promotion modal.

function openBgCubeModal() {
  if (document.getElementById('gamesBgCubeModal')) return;
  const v = bgView();
  if (!v || !v.pendingOffer || v.turn !== 'b') return;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay visible';
  overlay.id = 'gamesBgCubeModal';
  overlay.innerHTML = `<div class="modal bg-cube-modal">
    <div class="bg-cube-head">${mascotAvatarHtml(36)}<h2>${esc(t('games.bg_cube_offer_title', MASCOT_NAME))}</h2></div>
    <p>${esc(t('games.bg_cube_offer_msg', v.cube.value, v.cube.value * 2, v.cube.value))}</p>
    <div class="modal-actions">
      <button class="modal-cancel" data-action="games-bg-cube-refuse">${esc(t('games.bg_cube_refuse'))}</button>
      <button class="modal-save" data-action="games-bg-cube-accept">${esc(t('games.bg_cube_accept'))}</button>
    </div>
  </div>`;
  document.getElementById('app').appendChild(overlay);
  overlay.querySelector('.modal-save')?.focus();
}

function closeBgCubeModal() {
  document.getElementById('gamesBgCubeModal')?.remove();
}

// ── Bauhaus board, all SVG ───────────────────────────────────────
// Flat geometry and the Bauhaus primaries: red and black points
// on a warm off-white field, a yellow bar, a blue borne-off tray.
// Checkers are flat discs — off-white with a black ring against
// black with an off-white ring — so the two sides read instantly
// at phone size. One SVG carries points, checkers, bar, tray,
// dice and the doubling cube.

const BG_RED = '#c1272d';
const BG_BLACK = '#20232a';
const BG_FIELD = '#efe7d3';
const BG_YELLOW = '#f2b705';
const BG_BLUE = '#00539f';

function bgColX(col) { return col < 6 ? 22 + col * 44 : 316 + (col - 6) * 44; }
// Displayed slots per column: top row runs 13→24 left to right
// (slots 12..23), bottom row 12→1 (slots 11..0) — the player's
// home board is the bottom-right quadrant, as on a real board.
function bgTopSlot(col) { return 12 + col; }
function bgBottomSlot(col) { return 11 - col; }

function bgCheckerDisc(cx, cy, r, side, count) {
  const disc = side === 'w'
    ? `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#f7f2e7" stroke="#191919" stroke-width="2"/><circle cx="${cx}" cy="${cy}" r="${r * 0.62}" fill="none" stroke="#191919" stroke-width="1.4"/>`
    : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#17171a" stroke="#f7f2e7" stroke-width="2"/><circle cx="${cx}" cy="${cy}" r="${r * 0.62}" fill="none" stroke="#f7f2e7" stroke-width="1.4"/>`;
  const label = count > 5
    ? `<text x="${cx}" y="${cy + 4}" text-anchor="middle" class="bg-count" style="fill:${side === 'w' ? '#191919' : '#f7f2e7'}">${count}</text>`
    : '';
  return disc + label;
}

function bgPointCheckers(state, slot, top) {
  const v = state.board[slot];
  if (!v) return '';
  const side = v > 0 ? 'w' : 'b';
  const n = Math.abs(v);
  const col = top ? slot - 12 : 11 - slot;
  const cx = bgColX(col) + 22;
  const step = n <= 5 ? 41 : 160 / n;
  const parts = [];
  for (let k = 0; k < n; k++) {
    const cy = top ? 31 + k * step : 409 - k * step;
    parts.push(bgCheckerDisc(cx, cy, 20, side, k === n - 1 ? n : 0));
  }
  return parts.join('');
}

/** One face per USE of the roll: a normal roll is two uses, a
 *  double is four uses of the same value. Each use is marked
 *  spent once a step has consumed a die of its value — spentDice
 *  is the list of consumed die values, or 'all' when the roll's
 *  turn is over and no use is active any more. Pure: the caller
 *  derives spentDice from the live turn state (the working turn's
 *  steps), never from a counter kept beside it. */
export function diceUseStates(dice, spentDice) {
  const uses = dice[0] === dice[1] ? [dice[0], dice[0], dice[0], dice[0]] : [dice[0], dice[1]];
  const spent = spentDice === 'all' ? uses.slice() : (spentDice || []).slice();
  return uses.map(value => {
    const i = spent.indexOf(value);
    if (i < 0) return { value, spent: false };
    spent.splice(i, 1);
    return { value, spent: true };
  });
}

function bgDiceSvg(entries, side) {
  const PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
  const pipXY = i => [9 + (i % 3) * 9, 9 + Math.floor(i / 3) * 9];
  const n = entries.length;
  const size = n > 2 ? 30 : 36;                    // four faces of a double sit smaller
  const pitch = size + (n > 2 ? 7 : 8);
  const total = size + (n - 1) * pitch;
  const x0 = (side === 'w' ? 448 : 148) - total / 2;   // centred on the mover's half
  const y = 220 - size / 2;
  const face = side === 'w' ? '#f7f2e7' : '#17171a';
  const pip = side === 'w' ? '#191919' : '#f7f2e7';
  return entries.map((e, i) => {
    const dx = x0 + i * pitch;
    const pips = PIPS[e.value].map(p => { const [px, py] = pipXY(p); return `<circle cx="${px}" cy="${py}" r="3.4" fill="${pip}"/>`; }).join('');
    return `<g class="bg-die${e.spent ? ' bg-die-spent' : ''}"${e.spent ? ' opacity="0.32"' : ''} transform="translate(${dx} ${y}) scale(${size / 36})"><rect width="36" height="36" rx="7" fill="${face}" stroke="#191919" stroke-width="1.6"/>${pips}</g>`;
  }).join('');
}

/** The highlight of Clawderlos's latest turn, derived from the
 *  transcript alone (so a reload restores it): when the last
 *  played turn was his, the points he moved from and to, the tray
 *  when he bore a checker off, and the bar halves his turn
 *  touched — the top half when he entered from the bar, the
 *  bottom half when one of his steps hit a player blot onto it.
 *  Returns { slots: Set<slot|BG_OFF>, bar: Set<'top'|'bottom'> }
 *  or null when the last played turn was the player's (or none). */
export function lastBotMoveHighlight(events) {
  let turn = null, lastIdx = -1, lastSide = null;
  events.forEach((ev, i) => {
    if (typeof ev !== 'string') return;
    if (ev.startsWith('o')) { turn = ev[1] > ev[2] ? 'w' : 'b'; return; }
    if (/^[1-6][1-6]:/.test(ev)) { lastIdx = i; lastSide = turn; turn = turn === 'w' ? 'b' : 'w'; }
  });
  if (lastIdx < 0 || lastSide !== 'b') return null;
  const steps = notationToSteps('b', events[lastIdx].slice(3));
  if (!steps.length) return null;
  const slots = new Set();
  const bar = new Set();
  // Replay to just before that turn, then walk its steps: a step
  // landing on a lone white checker (board value +1) is a hit.
  const before = replayTranscript(events.slice(0, lastIdx));
  let st = before ? before.state : null;
  for (const s of steps) {
    if (s.from === BG_BAR) bar.add('top'); else slots.add(s.from);
    if (s.to === BG_OFF) slots.add(BG_OFF); else slots.add(s.to);
    if (st) {
      if (s.to !== BG_OFF && st.board[s.to] === 1) bar.add('bottom');
      st = applyStep(st, 'b', s);
    }
  }
  return { slots, bar };
}

/** The focusable cells of the bg board, in displayed order:
 *  { key: slot index | 'bar' | 'off', col, row } on a 14×2 grid
 *  (column 6 is the bar, column 13 the borne-off tray). */
export const BG_CELLS = (() => {
  const cells = [];
  for (let col = 0; col < 12; col++) cells.push({ key: bgTopSlot(col), col: col < 6 ? col : col + 1, row: 0 });
  for (let col = 0; col < 12; col++) cells.push({ key: bgBottomSlot(col), col: col < 6 ? col : col + 1, row: 1 });
  cells.push({ key: 'bar', col: 6, row: 1 });
  cells.push({ key: 'off', col: 13, row: 1 });
  return cells;
})();

/** One arrow-key step between bg cells, in displayed space,
 *  clamped; a step onto a gap (bar/tray columns on the top row)
 *  stays put. */
export function nextBgFocus(key, dxStep, dyStep) {
  const cell = BG_CELLS.find(c => String(c.key) === String(key));
  if (!cell) return key;
  const col = Math.min(13, Math.max(0, cell.col + dxStep));
  const row = Math.min(1, Math.max(0, cell.row + dyStep));
  const target = BG_CELLS.find(c => c.col === col && c.row === row);
  return target ? target.key : key;
}

/** A bg cell's accessible name: the point (in the player's point
 *  numbers) and who holds it, or the bar / borne-off tray. */
export function bgCellAriaLabel(key, state) {
  if (key === 'bar') {
    return state.bar.w > 0 ? t('games.bg_bar_mine', state.bar.w) : t('games.bg_bar_empty');
  }
  if (key === 'off') {
    return t('games.bg_off_mine', state.off.w);
  }
  const slot = Number(key);
  const point = slot + 1;
  const v = state.board[slot];
  let label;
  if (v > 0) label = t('games.bg_point_mine', point, v);
  else if (v < 0) label = t('games.bg_point_opp', point, -v, MASCOT_NAME);
  else label = t('games.bg_point_empty', point);
  if (_bgSel === slot) label += `, ${t('games.sq_selected')}`;
  if (_bgWork && bgNextSteps().some(st => st.to === slot)) label += `, ${t('games.sq_target')}`;
  return label;
}

function bgBoardSvg() {
  const v = bgView();
  const state = _bgWork ? _bgWork.state : v.state;
  // Clawderlos's latest turn stays marked until the player rolls
  // (a working turn existing is exactly "the player has rolled").
  const hl = !_bgWork && v.status === 'playing' ? lastBotMoveHighlight(bgGame().events) : null;
  const parts = [];
  parts.push(`<rect x="0" y="0" width="632" height="440" fill="#191919"/>`);
  parts.push(`<rect x="10" y="10" width="612" height="420" fill="${BG_FIELD}"/>`);
  const targets = _bgWork ? new Set(bgNextSteps().map(st => st.to)) : new Set();
  // Points (triangles), then the checkers on them.
  for (let col = 0; col < 12; col++) {
    const x = bgColX(col);
    for (const top of [true, false]) {
      const slot = top ? bgTopSlot(col) : bgBottomSlot(col);
      const fill = slot % 2 === 0 ? BG_RED : BG_BLACK;
      const tri = top
        ? `<path d="M${x} 10 L${x + 44} 10 L${x + 22} 182 Z" fill="${fill}"/>`
        : `<path d="M${x} 430 L${x + 44} 430 L${x + 22} 258 Z" fill="${fill}"/>`;
      parts.push(tri);
      if (hl && hl.slots.has(slot)) {
        parts.push(top
          ? `<path class="bg-lastmove-wash" data-hl="${slot}" d="M${x} 10 L${x + 44} 10 L${x + 22} 182 Z" fill="${BG_YELLOW}" opacity="0.5" pointer-events="none"/>`
          : `<path class="bg-lastmove-wash" data-hl="${slot}" d="M${x} 430 L${x + 44} 430 L${x + 22} 258 Z" fill="${BG_YELLOW}" opacity="0.5" pointer-events="none"/>`);
      }
      if (_bgSel === slot) {
        parts.push(`<rect x="${x + 1}" y="${top ? 11 : 259}" width="42" height="170" fill="none" style="stroke:var(--accent)" stroke-width="3" pointer-events="none"/>`);
      }
      if (targets.has(slot)) {
        const cy = top ? 31 + Math.min(Math.abs(state.board[slot]), 5) * 41 : 409 - Math.min(Math.abs(state.board[slot]), 5) * 41;
        parts.push(`<circle cx="${x + 22}" cy="${top ? Math.min(cy, 196) : Math.max(cy, 244)}" r="9" style="fill:var(--chess-dot);stroke:var(--chess-dot-edge)" stroke-width="2" pointer-events="none"/>`);
      }
    }
  }
  for (let slot = 0; slot < 24; slot++) parts.push(bgPointCheckers(state, slot, slot >= 12));
  // Bar (yellow) and its checkers.
  parts.push(`<rect x="286" y="10" width="30" height="420" fill="${BG_YELLOW}"/>`);
  for (let k = 0; k < state.bar.b; k++) parts.push(bgCheckerDisc(301, 31 + k * 41, 13, 'b', 0));
  for (let k = 0; k < state.bar.w; k++) parts.push(bgCheckerDisc(301, 409 - k * 41, 13, 'w', 0));
  // The bar is yellow already, so his turn's touch on it is
  // marked with a red outline on the half it touched: the top
  // half when he entered from it, the bottom when he hit a blot.
  if (hl && hl.bar.has('top')) parts.push(`<rect class="bg-lastmove-wash" data-hl="bar-top" x="288" y="12" width="26" height="200" fill="none" stroke="${BG_RED}" stroke-width="3" pointer-events="none"/>`);
  if (hl && hl.bar.has('bottom')) parts.push(`<rect class="bg-lastmove-wash" data-hl="bar-bottom" x="288" y="228" width="26" height="200" fill="none" stroke="${BG_RED}" stroke-width="3" pointer-events="none"/>`);
  if (_bgSel === BG_BAR) parts.push(`<rect x="287" y="240" width="28" height="189" fill="none" style="stroke:var(--accent)" stroke-width="3" pointer-events="none"/>`);
  // Borne-off tray (blue): bot's checkers banked at the top, the
  // player's at the bottom, drawn as stacked flat discs.
  parts.push(`<rect x="580" y="10" width="42" height="420" fill="${BG_BLUE}"/>`);
  if (hl && hl.slots.has(BG_OFF)) parts.push(`<rect class="bg-lastmove-wash" data-hl="off" x="580" y="10" width="42" height="205" fill="${BG_YELLOW}" opacity="0.5" pointer-events="none"/>`);
  for (let k = 0; k < state.off.b; k++) parts.push(`<rect x="586" y="${16 + k * 11}" width="30" height="9" rx="4" fill="#17171a" stroke="#f7f2e7" stroke-width="1"/>`);
  for (let k = 0; k < state.off.w; k++) parts.push(`<rect x="586" y="${415 - k * 11}" width="30" height="9" rx="4" fill="#f7f2e7" stroke="#191919" stroke-width="1"/>`);
  if (targets.has(BG_OFF)) parts.push(`<circle cx="601" cy="330" r="10" style="fill:var(--chess-dot);stroke:var(--chess-dot-edge)" stroke-width="2" pointer-events="none"/>`);
  // The doubling cube rides the bar: centre when unowned, the
  // owner's end of the bar otherwise. Its face shows the stake.
  const cubeY = v.cube.owner === 'c' ? 202 : v.cube.owner === 'w' ? 330 : 74;
  parts.push(`<g><rect x="283" y="${cubeY}" width="36" height="36" rx="6" fill="#f7f2e7" stroke="#191919" stroke-width="2"/><text x="301" y="${cubeY + 24}" text-anchor="middle" class="bg-cube-num">${v.cube.value}</text></g>`);
  // Dice: the last roll, centred on the mover's side of the
  // field, one face per use with the spent uses dimmed. The
  // spent state derives from the live turn, never a side
  // counter: the working turn's steps name the dice they
  // consumed; while Clawderlos is mid-play his roll is all
  // active (his play lands whole); once a turn has committed,
  // no use of the shown roll is active any more.
  if (_bgShownDice) {
    const { dice, side } = _bgShownDice;
    let spentDice = 'all';
    if (_bgWork && side === 'w') spentDice = _bgWork.steps.map(s => s.die);
    else if (_bgThinking && v.turn === side) spentDice = [];
    parts.push(bgDiceSvg(diceUseStates(dice, spentDice), side));
  }
  // Hit cells (keyboard + pointer share them).
  for (const cell of BG_CELLS) {
    let x, y, w, h;
    if (cell.key === 'bar') { x = 286; y = 230; w = 30; h = 200; }
    else if (cell.key === 'off') { x = 580; y = 230; w = 42; h = 200; }
    else {
      const slot = cell.key;
      const col = slot >= 12 ? slot - 12 : 11 - slot;
      x = bgColX(col); y = cell.row === 0 ? 10 : 230; w = 44; h = 200;
    }
    parts.push(`<rect class="bg-hit" x="${x}" y="${y}" width="${w}" height="${h}" fill="transparent" role="gridcell" tabindex="${String(cell.key) === String(_bgFocusCell) ? '0' : '-1'}" aria-selected="${_bgSel === cell.key ? 'true' : 'false'}" aria-label="${esc(bgCellAriaLabel(cell.key, state))}" data-action="games-bg-point" data-pt="${cell.key}"><title>${esc(bgCellAriaLabel(cell.key, state))}</title></rect>`);
  }
  return `<svg class="bg-board" viewBox="0 0 632 440" role="grid" aria-label="${esc(t('games.bg_board_label'))}" aria-describedby="bgBoardHelp">${parts.join('')}</svg>`;
}

function bgStatusText() {
  const v = bgView();
  if (!v) return '';
  if (v.status === 'over') {
    if (v.kind === 'resigned') return t('games.bg_resigned', MASCOT_NAME, v.points);
    if (v.kind === 'double-refused') return v.winner === 'w' ? t('games.bg_refused_you', v.points) : t('games.bg_refused_bot', MASCOT_NAME, v.points);
    const key = `games.bg_${v.winner === 'w' ? 'won' : 'lost'}_${v.kind}`;
    return v.winner === 'w' ? t(key, v.points) : t(key, MASCOT_NAME, v.points);
  }
  if (v.pendingOffer) return v.turn === 'b' ? t('games.bg_cube_offer_pending') : t('games.bg_cube_your_offer');
  if (_bgThinking) return t('games.bg_bot_thinking', MASCOT_NAME);
  if (v.turn === 'b') return t('games.bg_turn_bot', MASCOT_NAME);
  if (_bgWork) return t('games.bg_turn_you_move');
  if (v.pendingDice) return t('games.bg_opening_move');
  return t('games.bg_turn_you_roll');
}

function bgMovesHtml() {
  const events = bgGame().events;
  const rows = [];
  let turn = null, cube = 1;
  let n = 0;
  for (const ev of events) {
    if (ev.startsWith('o')) { turn = ev[1] > ev[2] ? 'w' : 'b'; continue; }
    if (ev === 'D') { rows.push(`<div class="chess-move-row"><span class="chess-move-num"></span><span class="chess-move-san">${turn === 'w' ? esc(t('games.bg_you')) : esc(MASCOT_NAME)}</span><span class="chess-move-san">${esc(t('games.bg_move_double', cube * 2))}</span></div>`); continue; }
    if (ev === 'A') { cube *= 2; rows.push(`<div class="chess-move-row"><span class="chess-move-num"></span><span class="chess-move-san">${turn === 'w' ? esc(MASCOT_NAME) : esc(t('games.bg_you'))}</span><span class="chess-move-san">${esc(t('games.bg_move_accept'))}</span></div>`); continue; }
    if (ev === 'R') { rows.push(`<div class="chess-move-row"><span class="chess-move-num"></span><span class="chess-move-san">${turn === 'w' ? esc(MASCOT_NAME) : esc(t('games.bg_you'))}</span><span class="chess-move-san">${esc(t('games.bg_move_refuse'))}</span></div>`); continue; }
    if (ev === 'S') { rows.push(`<div class="chess-move-row"><span class="chess-move-num"></span><span class="chess-move-san">${turn === 'w' ? esc(t('games.bg_you')) : esc(MASCOT_NAME)}</span><span class="chess-move-san">${esc(t('games.bg_move_resign'))}</span></div>`); continue; }
    const m = /^([1-6])([1-6]):(.*)$/.exec(ev);
    if (m) {
      n += turn === 'w' ? 1 : 0;
      const steps = m[3] ? m[3].split(',').map(st => st.replace('>', '/')).join(' ') : t('games.bg_move_pass');
      rows.push(`<div class="chess-move-row"><span class="chess-move-num">${turn === 'w' ? `${n}.` : ''}</span><span class="chess-move-san">${turn === 'w' ? esc(t('games.bg_you')) : esc(MASCOT_NAME)}</span><span class="chess-move-san">${m[1]}-${m[2]}: ${esc(steps)}</span></div>`);
      turn = turn === 'w' ? 'b' : 'w';
    }
  }
  if (!rows.length) return '';
  return `<div class="chess-moves" aria-label="${esc(t('games.bg_moves_label'))}">${rows.join('')}</div>`;
}

function bgStatsHtml() {
  const { byLevel } = _session.bgStats;
  const total = { played: 0, won: 0, lost: 0, points: 0 };
  const rows = [];
  for (const lvl of ['1', '2', '3']) {
    const s = byLevel[lvl];
    for (const k of Object.keys(total)) total[k] += s[k];
    if (s.played) rows.push(`<p class="chess-stats-line">${esc(t('games.bg_stats_level_line', t(`games.level_${lvl}`), s.played, s.won, s.lost, s.points))}</p>`);
  }
  if (!rows.length) return '';
  return `<div class="chess-stats">
    <h4 class="chess-stats-title">${esc(t('games.bg_stats_title', MASCOT_NAME))}</h4>
    ${rows.join('')}
    ${rows.length > 1 ? `<p class="chess-stats-line chess-stats-total">${esc(t('games.bg_stats_total_line', total.played, total.won, total.lost, total.points))}</p>` : ''}
  </div>`;
}

function bgBoardHtml() {
  const g = bgGame(), v = bgView();
  const myTurn = bgLive() && v.turn === 'w' && !v.pendingOffer;
  const canRoll = myTurn && !_bgWork && !_bgThinking;
  const canDouble = myTurn && !_bgWork && !_bgThinking && bgCanOffer('w');
  const cubeText = v.cube.owner === 'c' ? t('games.bg_cube_centered', v.cube.value)
    : v.cube.owner === 'w' ? t('games.bg_cube_yours', v.cube.value)
    : t('games.bg_cube_bots', v.cube.value, MASCOT_NAME);
  return `
    <div class="chess-head">
      <h3 class="chess-title">${lucideIcon('dices', 18, 'currentColor')} ${esc(t('games.backgammon'))}</h3>
      <p class="chess-status" role="status">${esc(bgStatusText())}</p>
    </div>
    <div class="chess-layout">
      <div class="chess-board-wrap">${bgBoardSvg()}<p class="chess-sr-only" id="bgBoardHelp">${esc(t('games.bg_help'))}</p></div>
      <div class="chess-side">
        <div class="bg-opp-card">${mascotAvatarHtml(30)}<div class="bg-opp-meta"><span class="bg-opp-name">${esc(MASCOT_NAME)}</span><span class="bg-opp-sub">${esc(t('games.bg_opponent_sub'))}</span></div></div>
        <div class="chess-controls">
          <div class="chess-control-group">
            <span class="chess-control-label">${esc(t('games.difficulty'))}</span>
            <div class="page-filters chess-seg">${[1, 2, 3].map(l => segBtn('games-bg-level', 'level', String(l), g.level === l, t(`games.level_${l}`))).join('')}</div>
          </div>
          <p class="bg-cube-line">${lucideIcon('box', 14, 'currentColor')} ${esc(cubeText)}</p>
          <div class="chess-actions">
            <button type="button" class="btn" data-action="games-bg-roll"${canRoll ? '' : ' disabled'}>${lucideIcon('dices', 14, 'currentColor')} ${esc(t('games.bg_roll'))}</button>
            <button type="button" class="btn" data-action="games-bg-double"${canDouble ? '' : ' disabled'}>${lucideIcon('chevrons-up', 14, 'currentColor')} ${esc(t('games.bg_double'))}</button>
            <button type="button" class="btn" data-action="games-bg-undo-turn"${_bgWork && _bgWork.steps.length ? '' : ' disabled'}>${lucideIcon('undo-2', 14, 'currentColor')} ${esc(t('games.bg_undo_turn'))}</button>
          </div>
          <div class="chess-actions">
            <button type="button" class="btn" data-action="games-bg-new">${lucideIcon('rotate-ccw', 14, 'currentColor')} ${esc(t('games.new_game'))}</button>
            <button type="button" class="btn" data-action="games-bg-resign"${myTurn && !_bgWork ? '' : ' disabled'}>${lucideIcon('flag', 14, 'currentColor')} ${esc(t('games.resign'))}</button>
          </div>
        </div>
        ${bgMovesHtml()}
        ${bgStatsHtml()}
      </div>
    </div>`;
}

// ── Pieces ───────────────────────────────────────────────────────
// One SVG rendering for the whole board (requirement: every visual
// element is SVG — squares, highlights, dots, rings and pieces).
// The pieces follow Josef Hartwig's Bauhaus chess set (1922):
// flat geometric glyphs in a 45×45 space whose form encodes the
// movement — a pawn is a small circle; a rook a square with a
// plus (it moves in straight lines); a bishop a bare X (it moves
// on diagonals); a knight an L; a queen a circle carrying an
// eight-point star (straight × diagonal); a king a square with
// an X and a centre dot, distinct from both the rook's
// square-plus and the bishop's unenclosed X. One fill per side
// with the contrasting tone for stroke and detail, in the
// backgammon board's tones: off-white against near-black.

const PIECE_FILL = { w: '#f7f2e7', b: '#17171a' };
const PIECE_STROKE = { w: '#191919', b: '#f7f2e7' };
const PIECE_DETAIL = { w: '#191919', b: '#f7f2e7' };

/** The outline of a plus centred on (c, c): arm half-extent e,
 *  arm half-width hw. The bishop's X is this outline rotated. */
function plusPath(c, e, hw) {
  const p = [
    [c - hw, c - e], [c + hw, c - e], [c + hw, c - hw], [c + e, c - hw],
    [c + e, c + hw], [c + hw, c + hw], [c + hw, c + e], [c - hw, c + e],
    [c - hw, c + hw], [c - e, c + hw], [c - e, c - hw], [c - hw, c - hw],
  ];
  return `M${p.map(([x, y]) => `${x} ${y}`).join('L')}Z`;
}

/** An eight-point star centred on (c, c) — the queen's mark:
 *  alternating outer and inner radii, first point straight up. */
function starPath(c, rOuter, rInner) {
  const pts = [];
  for (let i = 0; i < 16; i++) {
    const r = i % 2 === 0 ? rOuter : rInner;
    const a = (Math.PI / 8) * i - Math.PI / 2;
    pts.push(`${(c + r * Math.cos(a)).toFixed(2)} ${(c + r * Math.sin(a)).toFixed(2)}`);
  }
  return `M${pts.join('L')}Z`;
}

export function pieceShapes(kind, color) {
  const d = PIECE_DETAIL[color];
  const detail = `fill="none" stroke="${d}" stroke-linecap="round"`;
  switch (kind) {
    case 'P': return `<circle cx="22.5" cy="22.5" r="9"/>`;
    case 'R': return `
      <rect x="10.5" y="10.5" width="24" height="24"/>
      <path d="M22.5 16v13M16 22.5h13" ${detail} stroke-width="3.2"/>`;
    case 'N': return `<path d="M14 9.5h11.5V24H35.5v11.5H14Z"/>`;
    case 'B': return `<path d="${plusPath(22.5, 13.5, 3.75)}" transform="rotate(45 22.5 22.5)"/>`;
    case 'Q': return `
      <circle cx="22.5" cy="22.5" r="14.5"/>
      <path d="${starPath(22.5, 10, 4.4)}" fill="${d}" stroke="none"/>`;
    case 'K': return `
      <rect x="9.5" y="9.5" width="26" height="26"/>
      <path d="M15.5 15.5l14 14M29.5 15.5l-14 14" ${detail} stroke-width="3"/>
      <circle cx="22.5" cy="22.5" r="2.8" fill="${d}" stroke="none"/>`;
    default: return '';
  }
}

function pieceSvg(piece, x, y, animateFrom) {
  const color = piece === piece.toUpperCase() ? 'w' : 'b';
  const kind = piece.toUpperCase();
  const anim = animateFrom
    ? `<animateTransform attributeName="transform" type="translate" values="${animateFrom.x - x} ${animateFrom.y - y};0 0" keyTimes="0;1" dur="${MOVE_ANIM_MS}ms" fill="freeze" additive="sum"/>`
    : '';
  return `<g transform="translate(${x} ${y})" pointer-events="none">${anim}<g transform="scale(${50 / 45})" fill="${PIECE_FILL[color]}" stroke="${PIECE_STROKE[color]}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${pieceShapes(kind, color)}</g></g>`;
}

// ── Board rendering ──────────────────────────────────────────────

function displayXY(sq, player) {
  const file = sq & 7, rank = sq >> 3;
  return player === 'w' ? { dx: file, dy: 7 - rank } : { dx: 7 - file, dy: rank };
}

// ── Keyboard model ───────────────────────────────────────────────
// The board is an ARIA grid: ranks are rows, the hit rect of each
// square is a gridcell carrying the square's spoken name, and a
// roving tabindex parks Tab on one cell — arrow keys then walk
// the DISPLAYED orientation (screen-left is always file-1, for
// Black as for White) and clamp at the edges. Enter and Space
// activate the focused square through gamesChessSquare, the same
// function a pointer tap lands on; Escape clears the selection.

const PIECE_NAME_KEY = { P: 'pawn', N: 'knight', B: 'bishop', R: 'rook', Q: 'queen', K: 'king' };

/** A square's accessible name: coordinate + occupant, with the
 *  selection and legal-target states appended while they hold. */
export function squareAriaLabel(sq, board, selected = -1, targets = null) {
  const name = squareName(sq);
  const piece = board ? board[sq] : null;
  let label;
  if (piece) {
    const color = piece === piece.toUpperCase() ? 'w' : 'b';
    label = t('games.sq_piece', name,
      t(`games.sq_color_${color}`),
      t(`games.piece_${PIECE_NAME_KEY[piece.toUpperCase()]}`));
  } else {
    label = t('games.sq_empty', name);
  }
  if (sq === selected) label += `, ${t('games.sq_selected')}`;
  if (targets && targets.has(sq)) label += `, ${t('games.sq_target')}`;
  return label;
}

/** One arrow-key step from a square, in displayed space, clamped
 *  at the board's edges — no wrap. */
export function nextFocusSquare(sq, dxStep, dyStep, player) {
  const { dx, dy } = displayXY(sq, player);
  const nx = Math.min(7, Math.max(0, dx + dxStep));
  const ny = Math.min(7, Math.max(0, dy + dyStep));
  const file = player === 'w' ? nx : 7 - nx;
  const rank = player === 'w' ? 7 - ny : ny;
  return rank * 8 + file;
}

/** Where the roving tabindex sits: the tracked focus square, or
 *  the player's king square before the board was ever focused. */
function effectiveFocusSq(player, pos) {
  if (_focusSq >= 0 && _focusSq < 64) return _focusSq;
  const king = pos ? pos.board.indexOf(player === 'w' ? 'K' : 'k') : -1;
  return king >= 0 ? king : (player === 'w' ? 0 : 63);
}

function boardSvg() {
  const g = game(), pos = position();
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const checkSq = pos && inCheck(pos) ? pos.board.indexOf(pos.turn === 'w' ? 'K' : 'k') : -1;
  const targetTos = new Set(_targets.map(m => m.to));
  const focusSq = effectiveFocusSq(g.player, pos);
  const rows = [];
  for (let dy = 0; dy < 8; dy++) {
    const parts = [];
    for (let dx = 0; dx < 8; dx++) {
      const file = g.player === 'w' ? dx : 7 - dx;
      const rank = g.player === 'w' ? 7 - dy : dy;
      const sq = rank * 8 + file;
      const x = dx * 50, y = dy * 50;
      const light = (file + rank) % 2 === 1;
      parts.push(`<rect class="chess-sq" x="${x}" y="${y}" width="50" height="50" style="fill:var(${light ? '--chess-sq-light' : '--chess-sq-dark'})"/>`);
      if (_lastMove && (_lastMove.from === sq || _lastMove.to === sq)) {
        parts.push(`<rect x="${x}" y="${y}" width="50" height="50" style="fill:var(--chess-lastmove)" pointer-events="none"/>`);
      }
      if (sq === checkSq) {
        parts.push(`<rect x="${x}" y="${y}" width="50" height="50" style="fill:var(--chess-check)" pointer-events="none"/>`);
      }
      if (sq === _selected) {
        parts.push(`<rect x="${x + 1.5}" y="${y + 1.5}" width="47" height="47" fill="none" style="stroke:var(--chess-select)" stroke-width="3" pointer-events="none"/>`);
      }
      const piece = pos.board[sq];
      if (piece) {
        const isMoved = _animFrom && _animFrom.to === sq && !reduced;
        const fromXY = isMoved ? displayXY(_animFrom.from, g.player) : null;
        parts.push(pieceSvg(piece, x, y, fromXY ? { x: fromXY.dx * 50, y: fromXY.dy * 50 } : null));
      }
      if (targetTos.has(sq)) {
        if (pos.board[sq]) {
          // Capture ring: Bauhaus red on an off-white under-ring,
          // so it reads on the light and the dark squares alike.
          parts.push(`<circle cx="${x + 25}" cy="${y + 25}" r="21" fill="none" style="stroke:var(--chess-ring-edge)" stroke-width="7" pointer-events="none"/>`);
          parts.push(`<circle cx="${x + 25}" cy="${y + 25}" r="21" fill="none" style="stroke:var(--chess-ring)" stroke-width="3.5" pointer-events="none"/>`);
        } else {
          parts.push(`<circle cx="${x + 25}" cy="${y + 25}" r="8" style="fill:var(--chess-dot);stroke:var(--chess-dot-edge)" stroke-width="2" pointer-events="none"/>`);
        }
      }
      // Coordinates on the edge squares, in the opposing square tone.
      const coordFill = `var(${light ? '--chess-sq-dark' : '--chess-sq-light'})`;
      if (dx === 0) parts.push(`<text x="${x + 3}" y="${y + 11}" class="chess-coord" style="fill:${coordFill}" pointer-events="none">${rank + 1}</text>`);
      if (dy === 7) parts.push(`<text x="${x + 40}" y="${y + 46}" class="chess-coord" style="fill:${coordFill}" pointer-events="none">${'abcdefgh'[file]}</text>`);
      parts.push(`<rect class="chess-hit" x="${x}" y="${y}" width="50" height="50" fill="transparent" role="gridcell" tabindex="${sq === focusSq ? '0' : '-1'}" aria-selected="${sq === _selected ? 'true' : 'false'}" aria-label="${esc(squareAriaLabel(sq, pos.board, _selected, targetTos))}" data-action="games-chess-square" data-sq="${sq}"><title>${squareName(sq)}</title></rect>`);
    }
    rows.push(`<g role="row">${parts.join('')}</g>`);
  }
  return `<svg class="chess-board" viewBox="0 0 400 400" role="grid" aria-label="${esc(t('games.board_label'))}" aria-describedby="chessBoardHelp">${rows.join('')}</svg>`;
}

function statusText() {
  const g = game();
  if (!g) return '';
  if (g.status === 'resigned') return t('games.you_resigned');
  if (g.status === 'checkmate') return g.winner === 'player' ? t('games.you_won_checkmate') : t('games.bot_won_checkmate');
  if (g.status === 'stalemate') return t('games.stalemate');
  if (g.status === 'draw') {
    return t(g.resultReason === 'material' ? 'games.draw_material'
      : g.resultReason === 'fifty' ? 'games.draw_fifty'
      : g.resultReason === 'repetition' ? 'games.draw_repetition' : 'games.draw');
  }
  if (_thinking) return t('games.thinking');
  return inCheck(position()) ? `${t('games.your_turn')} · ${t('games.check')}` : t('games.your_turn');
}

function movesHtml() {
  const list = sans();
  if (!list.length) return '';
  const rows = [];
  for (let i = 0; i < list.length; i += 2) {
    rows.push(`<div class="chess-move-row"><span class="chess-move-num">${i / 2 + 1}.</span><span class="chess-move-san${i === list.length - 1 ? ' current' : ''}">${esc(list[i])}</span><span class="chess-move-san${i + 1 === list.length - 1 ? ' current' : ''}">${esc(list[i + 1] || '')}</span></div>`);
  }
  return `<div class="chess-moves" aria-label="${esc(t('games.moves_label'))}">${rows.join('')}</div>`;
}

function statsHtml() {
  const { byLevel } = _session.stats;
  const total = { played: 0, won: 0, lost: 0, drawn: 0 };
  const rows = [];
  for (const lvl of ['1', '2', '3']) {
    const s = byLevel[lvl];
    for (const k of Object.keys(total)) total[k] += s[k];
    if (s.played) rows.push(`<p class="chess-stats-line">${esc(t('games.stats_level_line', t(`games.level_${lvl}`), s.played, s.won, s.lost, s.drawn))}</p>`);
  }
  if (!rows.length) return '';
  return `<div class="chess-stats">
    <h4 class="chess-stats-title">${esc(t('games.stats_title'))}</h4>
    ${rows.join('')}
    ${rows.length > 1 ? `<p class="chess-stats-line chess-stats-total">${esc(t('games.stats_total_line', total.played, total.won, total.lost, total.drawn))}</p>` : ''}
  </div>`;
}

function segBtn(action, dataKey, dataVal, current, label) {
  return `<button type="button" class="filter-btn${current ? ' active' : ''}" data-action="${action}" data-${dataKey}="${dataVal}" aria-pressed="${current ? 'true' : 'false'}">${esc(label)}</button>`;
}

// Which game the subview shows. View state only — never stored:
// each game keeps its own saved state and stats in the blob, and
// switching loses neither.
let _activeGame = 'chess';

export function gamesSwitch(which) {
  if (which !== 'chess' && which !== 'backgammon') return;
  if (_activeGame === which) return;
  _activeGame = which;
  refreshGamesPane();
  // A cube offer Clawderlos made while the chess pane was up is
  // answered now that the backgammon pane is on screen.
  if (which === 'backgammon') maybeScheduleBgBot();
}

function gamesInnerHtml() {
  if (!_session) {
    ensureGamesState();
    return `<p class="chess-loading">${esc(t('common.loading'))}</p>`;
  }
  const switcher = `<div class="page-filters chess-seg games-switch" role="group" aria-label="${esc(t('games.switch_label'))}">${segBtn('games-switch', 'game', 'chess', _activeGame === 'chess', t('games.chess'))}${segBtn('games-switch', 'game', 'backgammon', _activeGame === 'backgammon', t('games.backgammon'))}</div>`;
  if (_activeGame === 'backgammon') return switcher + bgBoardHtml();
  const html = gamesBoardHtml();
  _animFrom = null; // the slide plays on the first render after a move, only
  return switcher + html;
}

function gamesBoardHtml() {
  const g = game();
  const canUndo = live() && sans().length > 0 && !_thinking;
  return `
    <div class="chess-head">
      <h3 class="chess-title">${lucideIcon('gamepad-2', 18, 'currentColor')} ${esc(t('games.chess'))}</h3>
      <p class="chess-status" role="status">${esc(statusText())}</p>
    </div>
    <div class="chess-layout">
      <div class="chess-board-wrap">${boardSvg()}<p class="chess-sr-only" id="chessBoardHelp">${esc(t('games.board_help'))}</p></div>
      <div class="chess-side">
        <div class="chess-controls">
          <div class="chess-player-card">
            ${mascotAvatarHtml(36)}
            <div class="chess-player-main">
              <span class="chess-player-name">${esc(MASCOT_NAME)}</span>
              <div class="page-filters chess-seg" role="group" aria-label="${esc(t('games.difficulty'))}">${[1, 2, 3].map(l => segBtn('games-chess-level', 'level', String(l), g.level === l, t(`games.level_${l}`))).join('')}</div>
            </div>
          </div>
          <div class="chess-player-card">
            <span class="sharing-avatar chess-you-avatar" style="width:36px;height:36px">${lucideIcon('user', 20, 'currentColor')}</span>
            <div class="chess-player-main">
              <span class="chess-player-name">${esc(t('games.you'))}</span>
              <div class="page-filters chess-seg" role="group" aria-label="${esc(t('games.play_as'))}">${segBtn('games-chess-side', 'side', 'w', g.player === 'w', t('games.white'))}${segBtn('games-chess-side', 'side', 'b', g.player === 'b', t('games.black'))}</div>
            </div>
          </div>
          <div class="chess-actions">
            <button type="button" class="btn" data-action="games-chess-new">${lucideIcon('rotate-ccw', 14, 'currentColor')} ${esc(t('games.new_game'))}</button>
            <button type="button" class="btn" data-action="games-chess-undo"${canUndo ? '' : ' disabled'}>${lucideIcon('undo-2', 14, 'currentColor')} ${esc(t('games.undo'))}</button>
            <button type="button" class="btn" data-action="games-chess-resign"${live() ? '' : ' disabled'}>${lucideIcon('flag', 14, 'currentColor')} ${esc(t('games.resign'))}</button>
          </div>
        </div>
        ${movesHtml()}
        ${statsHtml()}
      </div>
    </div>`;
}

/** The Games subview's pane (rendered by groups.js inside the
 *  announcements detail). */
export function gamesHtml() {
  return `<section class="groups-games">${gamesInnerHtml()}</section>`;
}

/** The focus-restore decision for ONE repaint of the Games pane,
 *  as a pure function of the moment just before the swap: hand
 *  focus back to the board only when the board itself holds it
 *  right now, and never while the promotion modal is up (focus
 *  belongs to the modal then; its close path returns it).
 *  Present tense by construction — nothing is remembered across
 *  repaints, so a pane torn down while a cell had focus can never
 *  resurrect that focus when the pane is painted again on entry:
 *  at entry the live focus is on the chip the user activated, and
 *  the decision reads exactly that. */
export function boardFocusRestore(boardFocused, promoModalUp) {
  return !!boardFocused && !promoModalUp;
}

/** Does the board hold focus right now? The live active element
 *  is one of the pane's cells — a present-tense check, never a
 *  remembered flag. */
function boardHasFocus(pane) {
  const ae = document.activeElement;
  return !!(ae && ae.classList && ae.classList.contains('chess-hit')
    && (!pane || pane.contains(ae)));
}

function refreshGamesPane() {
  const el = document.querySelector('#groupsView .groups-games');
  if (!el) return;
  // Decided before the swap, from the live focus state: the
  // repaint blurs the focused cell to <body>, so focus is handed
  // back to the roving square only when THIS repaint is the one
  // taking it away — the board holding focus at this instant.
  // Focus anywhere else (a control button, the subview chip on a
  // fresh entry) never restores, however the pane was left.
  const promoUp = !!document.getElementById('gamesPromoModal');
  const cubeUp = !!document.getElementById('gamesBgCubeModal');
  const restore = _activeGame === 'backgammon'
    ? boardFocusRestore(bgBoardHasFocus(el), cubeUp)
    : boardFocusRestore(boardHasFocus(el), promoUp);
  el.innerHTML = gamesInnerHtml();
  const moves = el.querySelector('.chess-moves');
  if (moves) moves.scrollTop = moves.scrollHeight;
  if (restore && !promoUp && !cubeUp) {
    if (_activeGame === 'backgammon') focusBgCell(); else focusBoardSquare();
  }
}

/** The bg board's focus twin of boardHasFocus / focusBoardSquare
 *  — same present-tense discipline, on the .bg-hit cells. */
function bgBoardHasFocus(pane) {
  const ae = document.activeElement;
  return !!(ae && ae.classList && ae.classList.contains('bg-hit')
    && (!pane || pane.contains(ae)));
}

function focusBgCell() {
  const cell = document.querySelector(`#groupsView .bg-hit[data-pt="${CSS.escape(String(_bgFocusCell))}"]`);
  if (cell) cell.focus({ preventScroll: true });
}

/** Focus the roving square's cell in the painted board. */
function focusBoardSquare() {
  if (_focusSq < 0) return;
  const cell = document.querySelector(`#groupsView .chess-hit[data-sq="${_focusSq}"]`);
  if (cell) cell.focus({ preventScroll: true });
}

/** Called by groups.js when the Games subview is painted: settle
 *  the stored game, then repaint and let the bot open if the
 *  player took Black. */
export function initGamesPane() {
  ensureGamesState().then(() => { refreshGamesPane(); maybeScheduleBot(); maybeScheduleBgBot(); });
}

// ── Actions (data-action delegation targets) ────────────────────

export function gamesChessSquare(sqIndex) {
  if (!_session || !live() || _thinking || !playerTurn() || _promo) return;
  const sq = Number(sqIndex);
  _focusSq = sq; // pointer and keyboard share one focus position
  const pos = position();
  if (_selected >= 0) {
    const move = _targets.find(m => m.to === sq);
    if (move) {
      if (move.promotion) { _promo = { from: move.from, to: move.to }; openPromoModal(); return; }
      commitMove(move, false);
      return;
    }
  }
  const piece = pos.board[sq];
  if (piece && (piece === piece.toUpperCase()) === (pos.turn === 'w')) {
    _selected = sq;
    _targets = generateLegalMoves(pos).filter(m => m.from === sq);
  } else {
    _selected = -1; _targets = [];
  }
  refreshGamesPane();
}

function openPromoModal() {
  document.getElementById('gamesPromoModal')?.remove();
  const color = game().player;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay visible';
  overlay.id = 'gamesPromoModal';
  overlay.addEventListener('click', e => { if (e.target === overlay) gamesChessPromoCancel(); });
  overlay.innerHTML = `<div class="modal chess-promo-modal">
    <h2>${esc(t('games.promote_to'))}</h2>
    <div class="chess-promo-choices">
      ${['q', 'r', 'b', 'n'].map(p => `<button type="button" class="chess-promo-btn" data-action="games-chess-promote" data-promo="${p}" aria-label="${p.toUpperCase()}"><svg viewBox="0 0 45 45" class="chess-promo-piece"><g fill="${PIECE_FILL[color]}" stroke="${PIECE_STROKE[color]}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${pieceShapes(p.toUpperCase(), color)}</g></svg></button>`).join('')}
    </div>
    <div class="modal-actions">
      <button class="modal-save" data-action="games-chess-promo-cancel">${esc(t('games.cancel'))}</button>
    </div>
  </div>`;
  document.getElementById('app').appendChild(overlay);
  // A keyboard-driven promotion lands focus on the first choice;
  // either way out, focus returns to the board (promote/cancel).
  if (boardHasFocus()) overlay.querySelector('.chess-promo-btn')?.focus();
}

export function gamesChessPromote(promo) {
  // Captured before the modal goes: did focus live inside it?
  // The modal borrowed the board's focus at open; closing it
  // hands that focus back explicitly, below — the repaint in
  // between cannot (the modal's removal drops focus to <body>
  // before the repaint reads the live state).
  const modal = document.getElementById('gamesPromoModal');
  const giveBack = !!(modal && modal.contains(document.activeElement));
  modal?.remove();
  if (!_promo || !_session || !live()) { _promo = null; return; }
  const move = generateLegalMoves(position()).find(m =>
    m.from === _promo.from && m.to === _promo.to && m.promotion === promo);
  _promo = null;
  _focusSq = move ? move.to : _focusSq;
  if (move) commitMove(move, false);
  else refreshGamesPane();
  if (giveBack) focusBoardSquare();
}

export function gamesChessPromoCancel() {
  const modal = document.getElementById('gamesPromoModal');
  const giveBack = !!(modal && modal.contains(document.activeElement));
  modal?.remove();
  if (_promo) _focusSq = _promo.from;
  _promo = null;
  _selected = -1; _targets = [];
  refreshGamesPane();
  if (giveBack) focusBoardSquare();
}

function actionLocked() {
  const now = Date.now();
  if (now - _actionAt < 300) return true;
  _actionAt = now;
  return false;
}

export function gamesChessNew() {
  if (!_session || actionLocked()) return;
  clearBotTimer(); _thinking = false;
  const g = game();
  _session.game = newGame(g.player, g.level);
  _session.position = startState();
  _selected = -1; _targets = []; _promo = null; _lastMove = null; _animFrom = null; _focusSq = -1; // a fresh game re-homes the roving focus to the king square
  saveGames();
  refreshGamesPane();
  maybeScheduleBot();
}

export function gamesChessUndo() {
  // Live games only: a finished game stays as it finished until a
  // new game replaces it. Reopening one would strand the result
  // already counted in the stats — countedId names this game, so
  // the replayed finish could never be recorded in its place.
  if (!_session || actionLocked() || _thinking || !live() || !sans().length) return;
  clearBotTimer();
  const list = sans();
  // Take back to the start of the player's last turn: two plies
  // when the bot has already answered, one while it hasn't.
  const drop = list.length >= 2 && position().turn === game().player ? 2 : 1;
  const kept = list.slice(0, list.length - drop);
  let pos = startState();
  for (const san of kept) pos = applySAN(pos, san);
  _session.position = pos;
  const g = game();
  g.pgn = sanListToPgn(kept);
  g.status = 'playing'; g.winner = null; g.resultReason = null;
  _lastMove = kept.length ? lastMoveOf(pos, kept) : null;
  _selected = -1; _targets = []; _promo = null;
  saveGames();
  refreshGamesPane();
}

function lastMoveOf(pos, kept) {
  // The last move's squares, for the highlight: replay once more,
  // diffing the final step is overkill — derive from the SAN by
  // matching the previous position's legal moves.
  let prev = startState();
  for (const san of kept.slice(0, -1)) prev = applySAN(prev, san);
  const move = generateLegalMoves(prev).find(m => moveToSAN(prev, m) === kept[kept.length - 1]);
  return move ? { from: move.from, to: move.to } : null;
}

export function gamesChessResign() {
  if (!_session || actionLocked() || !live()) return;
  clearBotTimer(); _thinking = false;
  const g = game();
  g.status = 'resigned'; g.winner = 'bot';
  recordStatsOnce();
  saveGames();
  refreshGamesPane();
}

export function gamesChessSide(side) {
  if (!_session || (side !== 'w' && side !== 'b')) return;
  const g = game();
  if (side === g.player && g.status === 'playing' && !sans().length) return;
  // A side choice is a setup choice: it starts a fresh game (an
  // abandoned in-progress game is never counted in the stats).
  clearBotTimer(); _thinking = false;
  _session.game = newGame(side, g.level);
  _session.position = startState();
  _selected = -1; _targets = []; _promo = null; _lastMove = null; _animFrom = null; _focusSq = -1; // a fresh game re-homes the roving focus to the king square
  saveGames();
  refreshGamesPane();
  maybeScheduleBot();
}

export function gamesChessLevel(level) {
  if (!_session) return;
  const lvl = Number(level);
  if (![1, 2, 3].includes(lvl)) return;
  const g = game();
  if (lvl === g.level && g.status === 'playing' && !sans().length) return;
  clearBotTimer(); _thinking = false;
  _session.game = newGame(g.player, lvl);
  _session.position = startState();
  _selected = -1; _targets = []; _promo = null; _lastMove = null; _animFrom = null; _focusSq = -1; // a fresh game re-homes the roving focus to the king square
  saveGames();
  refreshGamesPane();
  maybeScheduleBot();
}

// ── Keyboard play ────────────────────────────────────────────────
// Registered like the other modules' own keyboard handlers (the
// bucket picker's, the kebab menu's): delegation owns the clicks,
// and this listener only speaks when the event target is a board
// cell. Alt+arrows stay with the global tab shortcut — the
// modifier check keeps hands off them.

function syncRovingTabindex() {
  document.querySelectorAll('#groupsView .chess-hit').forEach(cell => {
    cell.setAttribute('tabindex', Number(cell.dataset.sq) === _focusSq ? '0' : '-1');
  });
}

document.addEventListener('keydown', (e) => {
  const cell = e.target;
  if (!cell || !cell.classList || !cell.classList.contains('chess-hit')) return;
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const g = game();
  if (!g) return;
  const sq = Number(cell.dataset.sq);
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    gamesChessSquare(sq);
    return;
  }
  if (e.key === 'Escape') {
    if (_selected >= 0) {
      e.preventDefault();
      _selected = -1; _targets = [];
      refreshGamesPane();
    }
    return;
  }
  let next = -1;
  if (e.key === 'ArrowLeft') next = nextFocusSquare(sq, -1, 0, g.player);
  else if (e.key === 'ArrowRight') next = nextFocusSquare(sq, 1, 0, g.player);
  else if (e.key === 'ArrowUp') next = nextFocusSquare(sq, 0, -1, g.player);
  else if (e.key === 'ArrowDown') next = nextFocusSquare(sq, 0, 1, g.player);
  else if (e.key === 'Home') next = nextFocusSquare(sq, -7, 0, g.player);
  else if (e.key === 'End') next = nextFocusSquare(sq, 7, 0, g.player);
  else return;
  e.preventDefault();
  _focusSq = next;
  const target = document.querySelector(`#groupsView .chess-hit[data-sq="${next}"]`);
  if (target) target.focus({ preventScroll: true });
  syncRovingTabindex();
});

document.addEventListener('keydown', (e) => {
  const cell = e.target;
  if (!cell || !cell.classList || !cell.classList.contains('bg-hit')) return;
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if (!bgGame()) return;
  const key = cell.dataset.pt;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    gamesBgPoint(key);
    return;
  }
  if (e.key === 'Escape') {
    if (_bgSel !== null) {
      e.preventDefault();
      _bgSel = null;
      refreshGamesPane();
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
  _bgFocusCell = next;
  const target = document.querySelector(`#groupsView .bg-hit[data-pt="${CSS.escape(String(next))}"]`);
  if (target) target.focus({ preventScroll: true });
  document.querySelectorAll('#groupsView .bg-hit').forEach(c => {
    c.setAttribute('tabindex', c.dataset.pt === String(_bgFocusCell) ? '0' : '-1');
  });
});

document.addEventListener('focusin', (e) => {
  // Track the roving square from wherever focus actually lands
  // (Tab arrival, the arrow walk, a tap). Nothing else is
  // remembered: the repaint restore reads the LIVE focus state
  // (boardHasFocus), never a "had focus" flag — a flag whose
  // clearing depends on focus-transfer events stays set when a
  // pane is torn down mid-focus and would resurrect that focus
  // on the next visit.
  if (e.target && e.target.classList && e.target.classList.contains('chess-hit')) {
    _focusSq = Number(e.target.dataset.sq);
  }
  if (e.target && e.target.classList && e.target.classList.contains('bg-hit')) {
    _bgFocusCell = e.target.dataset.pt;
  }
});

window.gamesChessSquare = gamesChessSquare;
window.gamesChessNew = gamesChessNew;
window.gamesChessUndo = gamesChessUndo;
window.gamesChessResign = gamesChessResign;
window.gamesChessSide = gamesChessSide;
window.gamesChessLevel = gamesChessLevel;
window.gamesChessPromote = gamesChessPromote;
window.gamesChessPromoCancel = gamesChessPromoCancel;
window.gamesSwitch = gamesSwitch;
window.gamesBgRoll = gamesBgRoll;
window.gamesBgPoint = gamesBgPoint;
window.gamesBgUndoTurn = gamesBgUndoTurn;
window.gamesBgDouble = gamesBgDouble;
window.gamesBgCubeResponse = gamesBgCubeResponse;
window.gamesBgNew = gamesBgNew;
window.gamesBgLevel = gamesBgLevel;
window.gamesBgResign = gamesBgResign;
