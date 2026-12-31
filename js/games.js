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
import { t, getLang } from './i18n.js';
import { esc, showToast, showConfirmAction } from './utils.js';
import { lucideIcon } from './icons.js';
import { MASCOT_NAME, mascotAvatarHtml } from './announcements.js';
import { ensureGamesVisibility, gameIsVisible, visibleGameKeys } from './games-visibility.js';
import {
  startState, applySAN, makeMove, moveToSAN, generateLegalMoves, gameResult,
  inCheck, findBestMove, sanListToPgn, pgnToSanList, squareName,
} from './chess.js';
import {
  BG_BAR, BG_OFF, legalPlays, applyStep, botChoosePlay, botOffersDouble,
  botTakesDouble, openingRoll, replayTranscript, stepsToNotation, notationToSteps, CUBE_MAX,
  combinedFromPlays, matchCrawfordPending, cubeMatchContext, applyBgGameToMatch,
  cubeAlreadyDecidesMatch, bgRaceAutoEligible,
} from './backgammon.js';
import {
  replayTarot, tarotLegalPlays, tarotBotPlay, tarotApplyPlay, tarotResolveTrick,
  tarotThreshold, tarotPlaysValid, tarotEncodeCard, tarotCardsLeft, tarotReplyWins,
  tarotSuit, tarotRank, TAROT_TRICKS,
} from './tarot.js';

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
//   backgammon: { id, level: 1|2|3, matchId, events: [<transcript>] } | null,
//   bgMatch: { id, length: 3|5|7|11, score: {w, b}, crawfordUsed,
//              gamesPlayed, over, winner } | null,
//   bgStats: { byLevel: { '1': {played,won,lost,points}, … },
//              matches: { played, won, lost }, countedMatchId,
//              countedId: <the game id already in the stats> },
//   tarot: { id, seed, starter: 'w'|'b', level: 1|2|3,
//            plays: '<one char per card played>',
//            status: 'playing'|'over'|'conceded',
//            matchPoints: <the conceded game's stake, signed> | null },
//   tarotStats: { byLevel: { '1': {played,won,lost,drawn,points}, … },
//              countedId: <the game id already in the stats> } }
// The backgammon section is additive: a blob written before it
// existed parses with a fresh backgammon game, and the chess
// section's shape is untouched. A backgammon game is stored as
// its transcript (js/backgammon.js) — dice, steps and cube events
// — and its position, cube and result are derived by replay.
//
// Backgammon is match play: a match is a race to its length and
// the games inside it score into it (see the match block below).
// A blob written before matches existed has no bgMatch key at
// all: its in-progress single game is abandoned cleanly (never
// counted) and its accumulated stats carry over untouched.

function freshStats() {
  return { byLevel: { '1': { played: 0, won: 0, lost: 0, drawn: 0 }, '2': { played: 0, won: 0, lost: 0, drawn: 0 }, '3': { played: 0, won: 0, lost: 0, drawn: 0 } }, countedId: null };
}

function freshBgStats() {
  return {
    byLevel: { '1': { played: 0, won: 0, lost: 0, points: 0 }, '2': { played: 0, won: 0, lost: 0, points: 0 }, '3': { played: 0, won: 0, lost: 0, points: 0 } },
    matches: { played: 0, won: 0, lost: 0 }, countedMatchId: null, countedId: null,
  };
}

export const BG_MATCH_LENGTHS = [3, 5, 7, 11];

function newBgMatch(length, idSuffix = '') {
  return {
    id: `m${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}${idSuffix}`,
    length, score: { w: 0, b: 0 }, crawfordUsed: false, gamesPlayed: 0, over: false, winner: null,
  };
}

/** Validate a stored match record; anything malformed degrades
 *  to null (no match), never a crash. */
function reviveBgMatch(record) {
  if (!record || typeof record !== 'object') return null;
  if (!BG_MATCH_LENGTHS.includes(record.length)) return null;
  const score = record.score;
  if (!score || !Number.isFinite(score.w) || !Number.isFinite(score.b)) return null;
  return {
    id: typeof record.id === 'string' && record.id ? record.id : newBgMatch(record.length).id,
    length: record.length,
    score: { w: Math.max(0, Math.floor(score.w)), b: Math.max(0, Math.floor(score.b)) },
    crawfordUsed: record.crawfordUsed === true,
    gamesPlayed: Number.isFinite(record.gamesPlayed) ? Math.max(0, Math.floor(record.gamesPlayed)) : 0,
    over: record.over === true,
    winner: record.winner === 'w' || record.winner === 'b' ? record.winner : null,
  };
}

/** A fresh game inside a match. When the match's Crawford game
 *  is due it starts here: the match's one Crawford use is spent
 *  at game start (so the state is consistent mid-game) and the
 *  transcript carries the leading 'C' that kills the cube. */
function newBgGame(level = 2, match = null) {
  const opening = openingRoll();
  const crawford = match ? matchCrawfordPending(match) : false;
  if (crawford) match.crawfordUsed = true;
  return {
    id: `b${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`,
    level,
    matchId: match ? match.id : null,
    events: [...(crawford ? ['C'] : []), `o${opening.dice[0]}${opening.dice[1]}`],
  };
}

/** Replay a stored backgammon record; a malformed one degrades
 *  to no game, never a crash (same rule as chess). */
function reviveBgGame(record) {
  if (!record || typeof record !== 'object' || !Array.isArray(record.events)) return null;
  const level = [1, 2, 3].includes(record.level) ? record.level : 2;
  const view = replayTranscript(record.events);
  if (!view) return null;
  const game = {
    id: typeof record.id === 'string' && record.id ? record.id : newBgGame(level).id,
    level,
    matchId: typeof record.matchId === 'string' ? record.matchId : null,
    events: record.events.slice(),
  };
  return { game, view };
}

function freshTarotStats() {
  return {
    byLevel: { '1': { played: 0, won: 0, lost: 0, drawn: 0, points: 0 }, '2': { played: 0, won: 0, lost: 0, drawn: 0, points: 0 }, '3': { played: 0, won: 0, lost: 0, drawn: 0, points: 0 } },
    countedId: null,
  };
}

function tarotId() {
  return `t${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}

/** A fresh tarot game: a new deal seed and the first leader.
 *  The leader alternates from game to game (the repo's rule), so
 *  the pane passes the previous game's starter and this flips
 *  it; the very first game takes its leader from the seed. The
 *  transcript is the seed, the starter and the plays to come. */
function newTarotGame(level = 2, prevStarter = null) {
  const seed = Math.floor(Math.random() * 0x100000000);
  return {
    id: tarotId(),
    seed,
    starter: prevStarter ? (prevStarter === 'w' ? 'b' : 'w') : (seed % 2 ? 'b' : 'w'),
    level,
    plays: '',
    status: 'playing',
    matchPoints: null,
  };
}

/** Replay a stored tarot record; a malformed one degrades to no
 *  game, never a crash (same rule as the other games). A conceded
 *  game's finish rests on the record's word — the replay alone
 *  stops mid-game — so its signed stake must be there. */
function reviveTarotGame(record) {
  if (!record || typeof record !== 'object') return null;
  if (!Number.isInteger(record.seed)) return null;
  if (record.starter !== 'w' && record.starter !== 'b') return null;
  if (!tarotPlaysValid(record.plays)) return null;
  const level = [1, 2, 3].includes(record.level) ? record.level : 2;
  const view = replayTarot(record);
  if (!view) return null;
  const game = {
    id: typeof record.id === 'string' && record.id ? record.id : tarotId(),
    seed: record.seed, starter: record.starter, level,
    plays: record.plays,
    status: record.status === 'conceded' ? 'conceded' : view.over ? 'over' : 'playing',
    matchPoints: Number.isFinite(record.matchPoints) ? record.matchPoints : null,
  };
  if (game.status === 'conceded' && game.matchPoints === null) return null;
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
  const session = { game: null, position: null, stats: freshStats(), bgGame: null, bgView: null, bgMatch: null, bgStats: freshBgStats(), tarotGame: null, tarotView: null, tarotStats: freshTarotStats() };
  if (parsed && typeof parsed === 'object') {
    const revived = reviveGame(parsed.chess);
    if (revived) { session.game = revived.game; session.position = revived.position; }
    // Match-era blobs carry the bgMatch key (possibly null). A
    // blob without it predates match play: its in-progress single
    // game is abandoned cleanly — dropped here, never counted —
    // while its stats (parsed below) carry over untouched.
    if (Object.prototype.hasOwnProperty.call(parsed, 'bgMatch')) {
      session.bgMatch = reviveBgMatch(parsed.bgMatch);
      const bgRevived = reviveBgGame(parsed.backgammon);
      if (bgRevived) { session.bgGame = bgRevived.game; session.bgView = bgRevived.view; }
      // A game that does not belong to the stored match is stale
      // (the match was abandoned around it): drop it, leaving the
      // between-games state.
      if (session.bgGame && session.bgMatch && session.bgGame.matchId !== session.bgMatch.id) {
        session.bgGame = null; session.bgView = null;
      }
      if (session.bgGame && !session.bgMatch) { session.bgGame = null; session.bgView = null; }
    }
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
    const matchesLine = parsed.bgStats?.matches;
    if (matchesLine && typeof matchesLine === 'object') {
      for (const k of ['played', 'won', 'lost']) {
        const n = Number(matchesLine[k]);
        if (Number.isFinite(n) && n >= 0) session.bgStats.matches[k] = Math.floor(n);
      }
    }
    if (typeof parsed.bgStats?.countedMatchId === 'string') session.bgStats.countedMatchId = parsed.bgStats.countedMatchId;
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
    // The tarot section is additive like backgammon's: a blob
    // written before it existed parses with a fresh tarot game.
    const tarotRevived = reviveTarotGame(parsed.tarot);
    if (tarotRevived) { session.tarotGame = tarotRevived.game; session.tarotView = tarotRevived.view; }
    const tarotByLevel = parsed.tarotStats?.byLevel;
    if (tarotByLevel && typeof tarotByLevel === 'object') {
      for (const lvl of ['1', '2', '3']) {
        const line = tarotByLevel[lvl];
        if (!line) continue;
        for (const k of ['played', 'won', 'lost', 'drawn']) {
          const n = Number(line[k]);
          if (Number.isFinite(n) && n >= 0) session.tarotStats.byLevel[lvl][k] = Math.floor(n);
        }
        const pts = Number(line.points);
        if (Number.isFinite(pts)) session.tarotStats.byLevel[lvl].points = Math.floor(pts);
      }
    }
    if (typeof parsed.tarotStats?.countedId === 'string') session.tarotStats.countedId = parsed.tarotStats.countedId;
  }
  if (!session.game) {
    session.game = newGame();
    session.position = startState();
  }
  if (!session.tarotGame) {
    session.tarotGame = newTarotGame();
    session.tarotView = replayTarot(session.tarotGame);
  }
  // No stored backgammon game is a state, not an error: no match
  // (the pane shows the match chooser) or a match between games.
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
      if (_session.bgGame) _bgPendingLevel = _session.bgGame.level;
      if (recordBgStatsOnce()) saveGames();
      if (recordTarotStatsOnce()) saveGames();
      refreshGamesPane();
      maybeScheduleBot();
      maybeScheduleBgBot();
      maybeScheduleTarotBot();
      return _session;
    })();
  }
  return _loadPromise;
}

function saveGames() {
  if (!_session || state.readOnlyMode) return;
  const blob = JSON.stringify({ chess: _session.game, stats: _session.stats, backgammon: _session.bgGame, bgMatch: _session.bgMatch, bgStats: _session.bgStats, tarot: _session.tarotGame, tarotStats: _session.tarotStats });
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
  if (!_session || !gameIsVisible('chess') || !live() || playerTurn() || _thinking) return;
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
// game: his offers arrive as an inline banner in the side
// column (the board is never covered — a double decision is a
// board-reading decision), and his accept/refuse decisions use
// the engine's equity model.
//
// Backgammon is MATCH play: a match is a race to a chosen length
// (3 / 5 / 7 / 11, default 5) and games play back-to-back inside
// it, scoring into the match score. The Crawford rule applies —
// the first game played after a player first reaches one point
// from the length runs with the cube dead, once per match; after
// it the cube returns (post-Crawford). No Holland rule, no
// Jacoby, no beavers. Clawderlos's cube thresholds bend with the
// match score (cubeThresholds in js/backgammon.js); the player's
// own offers stay manual. The stats keep the per-level game
// record (with the cumulative net points) and gain a matches
// record alongside it, each counted exactly once per id.

function bgGame() { return _session?.bgGame; }
function bgView() { return _session?.bgView; }
function bgMatch() { return _session?.bgMatch; }

/** The score context for Clawderlos's cube decisions right now:
 *  the live match plus the stake a refusal would concede. */
function bgCubeCtx() {
  const m = bgMatch(), v = bgView();
  if (!m || !v) return null;
  return cubeMatchContext(m, v.cube.value);
}

/** Record a finished backgammon game in the stats, at most once
 *  per game id (the countedId guard, as for chess). The match
 *  bookkeeping rides the same exactly-once transition: the
 *  game's points land in the match score, and a match that ends
 *  with this game is counted in the matches record under its own
 *  countedMatchId. Returns true when it counted, so the load
 *  path can persist the catch-up. */
function recordBgStatsOnce() {
  const g = bgGame(), v = bgView(), stats = _session?.bgStats;
  if (!g || !v || v.status !== 'over' || stats.countedId === g.id) return false;
  const line = stats.byLevel[String(g.level)];
  line.played += 1;
  if (v.winner === 'w') { line.won += 1; line.points += v.points; }
  else { line.lost += 1; line.points -= v.points; }
  stats.countedId = g.id;
  const m = bgMatch();
  if (m && !m.over && g.matchId === m.id) {
    _session.bgMatch = applyBgGameToMatch(m, v.winner, v.points);
    const after = _session.bgMatch;
    if (after.over && stats.countedMatchId !== after.id) {
      stats.matches.played += 1;
      if (after.winner === 'w') stats.matches.won += 1; else stats.matches.lost += 1;
      stats.countedMatchId = after.id;
    }
  }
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
  if (view.status === 'over') _bgAuto = false;   // auto-play ends with the game
  recordBgStatsOnce();
  saveGames();
  refreshGamesPane();
  maybeBgAuto();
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
let _bgAuto = false;         // race auto-play on/off — session state
                             // only, never written to the blob: a
                             // reload mid-race restores the game
                             // with auto-play off
let _bgAutoTimer = null;     // the auto turn's pre-glide beat
let _bgShownDice = null;     // { dice, side } — the last roll, for the board
let _bgFocusCell = 'bar';    // roving-focus cell key for the bg board
let _bgMatchLength = 5;      // the match chooser's standing selection
let _bgPendingLevel = 2;     // the difficulty the next match starts at

function clearBgTimer() { if (_bgTimer) { clearTimeout(_bgTimer); _bgTimer = null; } }

// ── Checker animation ────────────────────────────────────────────
// A move glides: each step is painted once as a frame (the
// position AFTER the step, with the moved checker — and a hit
// victim — drawn at its origin under a SMIL glide to its
// landing), held for the step's duration, then the next step's
// frame replaces it. Presentation only, exactly like the chess
// slide: the transcript and the working turn are the truth, the
// final frame is always the true state, and a repaint mid-glide
// re-derives the same frame from _bgAnim, so nothing can strand
// a checker. Input is locked while a glide runs. Reduced motion
// skips the glide entirely — steps land instantly.

export const BG_STEP_MS = 180;

let _bgAnim = null;          // { before, step, side, frame, dur, spentDies }
let _bgAnimating = false;
let _bgAnimTimer = null;

function bgReducedMotion() {
  return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

/** Glide `steps` for `side` from `baseState`, one frame per
 *  step, then call onDone. With reduced motion (or no steps) the
 *  steps land at once and onDone runs immediately. */
function bgPlaySteps(side, baseState, steps, perStepMs, onDone) {
  if (!steps.length || bgReducedMotion()) { if (onDone) onDone(); return; }
  _bgAnimating = true;
  let i = 0;
  let cur = baseState;
  const tick = () => {
    if (i >= steps.length) {
      _bgAnim = null; _bgAnimating = false;
      refreshGamesPane();
      if (onDone) onDone();
      return;
    }
    const step = steps[i];
    _bgAnim = {
      before: cur, step, side,
      frame: applyStep(cur, side, step),
      dur: perStepMs,
      spentDies: steps.slice(0, i).map(s => s.die),
    };
    cur = _bgAnim.frame;
    i += 1;
    refreshGamesPane();
    _bgAnimTimer = setTimeout(() => { _bgAnim = null; tick(); }, perStepMs);
  };
  tick();
}

/** Stop any running glide and clear the table's transient state
 *  (timers, working turn, selection) — the match actions' reset. */
function bgResetTable() {
  clearBgTimer();
  if (_bgAnimTimer) { clearTimeout(_bgAnimTimer); _bgAnimTimer = null; }
  if (_bgAutoTimer) { clearTimeout(_bgAutoTimer); _bgAutoTimer = null; }
  _bgAnim = null; _bgAnimating = false; _bgThinking = false;
  _bgWork = null; _bgSel = null; _bgShownDice = null;
  _bgAuto = false;
}

function bgLive() { const v = bgView(); return !!v && v.status === 'playing'; }

/** Can this side offer a double right now? (Before its roll, cube
 *  below the cap, cube centred or already theirs — never in the
 *  Crawford game, where the cube is dead, and never when the
 *  standing cube already decides the match for this side: score
 *  + cube reaching the length makes the offer a no-op, the same
 *  cubeAlreadyDecidesMatch rule the bot's offer reads.) */
function bgCanOffer(side) {
  const v = bgView();
  if (!v || v.status !== 'playing' || v.crawford || v.pendingOffer || v.pendingDice) return false;
  if (v.turn !== side || v.cube.value >= CUBE_MAX) return false;
  if (v.cube.owner !== 'c' && v.cube.owner !== side) return false;
  return !cubeAlreadyDecidesMatch(cubeMatchContext(bgMatch(), v.cube.value), side);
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

/** The slots the step dots mark, from the legal next steps:
 *  every destination while nothing is selected, but once a
 *  source is selected (a point, or the bar) only that source's
 *  own destinations — a dot never advertises another checker’s
 *  move as the selected one’s. The combined rings are scoped
 *  to the selection already; the plain dots follow the same
 *  rule. Pure, so the suite pins the scoping. */
export function bgTargetSlots(steps, sel) {
  return new Set((sel === null ? steps : steps.filter(st => st.from === sel)).map(st => st.to));
}

/** The turn's single admissible source, or null: the distinct
 *  `from` of the legal next steps — when exactly one source can
 *  start a step (the bar with a checker on it, one lone movable
 *  checker), the pane selects it itself and holds the selection
 *  (gamesBgPoint will not move it), so the player only ever has
 *  destinations to tap. Pure over the step list, so the suite
 *  pins the derivation. */
export function bgForcedSource(steps) {
  let from = null;
  for (const s of steps) {
    if (from === null) from = s.from;
    else if (s.from !== from) return null;
  }
  return from;
}

/** Keep the selection honest after the working turn changes:
 *  a single admissible source becomes the selection; with
 *  several sources, a selection that no longer starts a legal
 *  step is dropped. Called wherever the working turn is built
 *  or a step lands — the roll, each played step, Undo-turn. */
function bgSyncSelection() {
  if (!_bgWork) return;
  const steps = bgNextSteps();
  const forced = bgForcedSource(steps);
  if (forced !== null) { _bgSel = forced; return; }
  if (_bgSel !== null && !steps.some(s => s.from === _bgSel)) _bgSel = null;
}

/** The combined (sum-of-the-dice) moves on offer for the
 *  selected source: destination slot → the two-step pair that
 *  lands there in one tap. Built from the working turn's plays
 *  under the engine's unambiguity rule (combinedFromPlays), and
 *  a destination a single step already reaches from this source
 *  is left to that step — the direct bear-off in particular
 *  keeps its one-tap meaning. */
function bgCombinedTargets() {
  if (!_bgWork || _bgSel === null) return new Map();
  const depth = _bgWork.steps.length;
  const singleTos = new Set(bgNextSteps().filter(s => s.from === _bgSel).map(s => s.to));
  const out = new Map();
  for (const pair of combinedFromPlays(_bgWork.plays, depth, _bgWork.state, 'w').values()) {
    if (pair.steps[0].from !== _bgSel) continue;
    const to = pair.steps[1].to;
    if (singleTos.has(to)) continue;
    out.set(to, pair);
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
  bgSyncSelection();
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
// player, so it parks as a banner in the pane's side column —
// part of the render, so it is simply there when the pane is
// shown, and waits when it isn't), then roll and play the
// engine's chosen play whole.

function maybeScheduleBgBot() {
  if (!_session || !gameIsVisible('backgammon') || !bgLive() || _bgThinking) return;
  const v = bgView();
  if (v.pendingOffer) {
    if (v.turn === 'w') { scheduleBg(() => bgBotAnswerOffer()); return; }
    // Clawderlos offered and the player must answer: the offer
    // banner is part of the pane's render (bgOfferBannerHtml) —
    // nothing to open, it waits in the side column until answered.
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
  if (botTakesDouble(bgView().state, 'b', g.level, bgCubeCtx())) {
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
  if (bgCanOffer('b') && botOffersDouble(v.state, 'b', g.level, Math.random, bgCubeCtx())) {
    appendBgEvent('D');
    return;
  }
  const dice = v.pendingDice || [1 + Math.floor(Math.random() * 6), 1 + Math.floor(Math.random() * 6)];
  _bgShownDice = { dice, side: 'b' };
  _bgThinking = true;
  refreshGamesPane();
  const play = botChoosePlay(v.state, 'b', dice, g.level);
  const gameId = g.id;
  _bgTimer = setTimeout(() => {
    _bgTimer = null;
    if (!bgLive() || bgView().turn !== 'b' || bgGame()?.id !== gameId) { _bgThinking = false; refreshGamesPane(); return; }
    // His steps glide one by one — the per-step time shrinks as
    // the turn grows, so a whole turn lands in about a second —
    // and the turn commits to the transcript only when the last
    // glide settles.
    const perStep = play.steps.length
      ? Math.min(BG_STEP_MS, Math.max(110, Math.floor(1300 / play.steps.length)))
      : BG_STEP_MS;
    bgPlaySteps('b', bgView().state, play.steps, perStep, () => {
      _bgThinking = false;
      if (!bgLive() || bgView().turn !== 'b' || bgGame()?.id !== gameId) { refreshGamesPane(); return; }
      appendBgEvent(`${dice[0]}${dice[1]}:${stepsToNotation('b', play.steps)}`);
    });
  }, 450);
}

// ── Race auto-play ─────────────────────────────────────────────
// Once the position is a pure race (bgRaceAutoEligible in the
// engine: every player checker home or borne off, the bar empty
// and the armies separated for good, so no hit is possible
// again), the player
// may hand their remaining turns to the engine. Each auto turn
// rolls and plays at Hard through the same botChoosePlay the
// opponent uses, at the same visible pace as his turns, and
// commits as an ordinary transcript turn — after the fact an
// auto-played race is indistinguishable from a manual one. The
// cube stays manual: auto-play never offers a double, and
// Clawderlos's offer pauses it behind the offer banner — an accept
// resumes it if the race still holds, a refuse ends the game
// anyway. Eligibility is re-checked before every auto turn and
// leaving the race switches the mode off; it also ends by
// itself when the game does (appendBgEvent). While it runs, the
// board input is locked exactly as during Clawderlos's turn.

/** Kick the next auto turn if one is due. Called after every
 *  committed event (appendBgEvent) and on entry; every other
 *  state — his turn, a pending offer, a turn in flight — simply
 *  waits for the next commit to call back in. */
function maybeBgAuto() {
  if (!_bgAuto) return;
  const v = bgView();
  if (!v || v.status !== 'playing') { _bgAuto = false; return; }
  if (!bgRaceAutoEligible(v.state)) { _bgAuto = false; refreshGamesPane(); return; }
  if (v.pendingOffer || v.turn !== 'w' || _bgWork || _bgThinking || _bgAnimating) return;
  scheduleBg(() => bgAutoRollAndPlay());
}

/** One auto turn for the player: roll, choose at Hard, glide,
 *  commit — bgBotRollAndPlay's shape with the sides swapped. */
function bgAutoRollAndPlay() {
  if (!_bgAuto) return;                    // stopped during the beat
  const v = bgView();
  if (!bgLive() || v.turn !== 'w' || v.pendingOffer || _bgWork) return;
  if (!bgRaceAutoEligible(v.state)) { _bgAuto = false; refreshGamesPane(); return; }
  const g = bgGame();
  const dice = v.pendingDice || [1 + Math.floor(Math.random() * 6), 1 + Math.floor(Math.random() * 6)];
  _bgShownDice = { dice, side: 'w' };
  _bgThinking = true;
  refreshGamesPane();
  const play = botChoosePlay(v.state, 'w', dice, 3);
  const gameId = g.id;
  _bgAutoTimer = setTimeout(() => {
    _bgAutoTimer = null;
    if (!bgLive() || bgView().turn !== 'w' || bgGame()?.id !== gameId) { _bgThinking = false; refreshGamesPane(); return; }
    const perStep = play.steps.length
      ? Math.min(BG_STEP_MS, Math.max(110, Math.floor(1300 / play.steps.length)))
      : BG_STEP_MS;
    bgPlaySteps('w', bgView().state, play.steps, perStep, () => {
      _bgThinking = false;
      if (!bgLive() || bgView().turn !== 'w' || bgGame()?.id !== gameId) { refreshGamesPane(); return; }
      appendBgEvent(`${dice[0]}${dice[1]}:${stepsToNotation('w', play.steps)}`);
      maybeScheduleBgBot();
    });
  }, 450);
}

export function gamesBgAuto() {
  if (!_session || _bgAuto || !bgLive() || _bgWork || bgOfferAwaitingPlayer()) return;
  if (!bgRaceAutoEligible(bgView().state)) return;
  _bgAuto = true;
  refreshGamesPane();
  maybeBgAuto();
}

export function gamesBgAutoStop() {
  if (!_bgAuto) return;
  _bgAuto = false;
  // Stopping governs the turns not yet begun: a turn already
  // gliding finishes and commits, as Clawderlos's turn does; a
  // turn still in its pre-glide beat is cancelled outright.
  if (_bgAutoTimer) { clearTimeout(_bgAutoTimer); _bgAutoTimer = null; _bgThinking = false; }
  refreshGamesPane();
}

// ── The player's actions ─────────────────────────────────────────

export function gamesBgRoll() {
  if (!_session || _bgAuto || _bgThinking || _bgAnimating || _bgWork || !bgLive()) return;
  const v = bgView();
  if (v.turn !== 'w' || v.pendingOffer) return;
  const dice = v.pendingDice || [1 + Math.floor(Math.random() * 6), 1 + Math.floor(Math.random() * 6)];
  bgStartWork(dice);
}

export function gamesBgPoint(target) {
  if (!_session || _bgAuto || _bgThinking || _bgAnimating || !bgLive() || !_bgWork) return;
  const slot = target === 'bar' ? BG_BAR : target === 'off' ? BG_OFF : Number(target);
  _bgFocusCell = target === 'bar' || target === 'off' ? target : slot;
  const options = bgNextSteps();
  // A single admissible source holds the selection (it is kept
  // in step by bgSyncSelection; re-asserted here so the tap
  // handling below always sees it).
  const forced = bgForcedSource(options);
  if (forced !== null) _bgSel = forced;
  if (_bgSel !== null) {
    // A combined destination first: one tap plays both dice
    // through the intermediate point, as a single glide chain —
    // and the turn's Undo still restores the whole turn.
    const pair = bgCombinedTargets().get(slot);
    if (pair) {
      const before = _bgWork.state;
      const depth = _bgWork.steps.length;
      _bgWork.plays = _bgWork.plays.filter(p => {
        const a = p.steps[depth], b = p.steps[depth + 1];
        return a && b && a.from === pair.steps[0].from && a.to === pair.steps[0].to
          && b.from === pair.steps[1].from && b.to === pair.steps[1].to;
      });
      _bgWork.steps = [..._bgWork.steps, pair.steps[0], pair.steps[1]];
      _bgWork.state = applyStep(applyStep(_bgWork.state, 'w', pair.steps[0]), 'w', pair.steps[1]);
      bgSyncSelection();
      bgPlaySteps('w', before, pair.steps, BG_STEP_MS, () => {
        if (_bgWork && !bgNextSteps().length) bgCommitWork();
      });
      return;
    }
    const step = options.find(s => s.from === _bgSel && s.to === slot);
    if (step) {
      const before = _bgWork.state;
      _bgWork.plays = _bgWork.plays.filter(p => {
        const st = p.steps[_bgWork.steps.length];
        return st && st.from === step.from && st.to === step.to;
      });
      _bgWork.steps = [..._bgWork.steps, step];
      _bgWork.state = applyStep(_bgWork.state, 'w', step);
      bgSyncSelection();
      bgPlaySteps('w', before, [step], BG_STEP_MS, () => {
        if (_bgWork && !bgNextSteps().length) bgCommitWork();
      });
      return;
    }
  }
  // While a single source is admissible its selection is
  // forced: a tap that is not one of its destinations (handled
  // above) changes nothing — no deselect, no reselect.
  if (forced !== null) return;
  // (Re)select a source that starts at least one legal step —
  // a combined move's first step is one, so combined sources
  // select through the same test. Tapping the selected source
  // itself clears the selection instead: a source is no
  // destination of its own steps, so the tap can only mean
  // "put it back" — the dots un-scope to every source again.
  _bgSel = slot === _bgSel ? null : options.some(s => s.from === slot) ? slot : null;
  refreshGamesPane();
}

export function gamesBgUndoTurn() {
  if (!_bgWork || !bgView() || _bgAnimating) return;
  const v = bgView();
  _bgWork = {
    dice: _bgWork.dice,
    base: v.state,
    state: v.state,
    plays: legalPlays(v.state, 'w', _bgWork.dice),
    steps: [],
  };
  _bgSel = null;
  bgSyncSelection();
  refreshGamesPane();
}

export function gamesBgDouble() {
  if (!_session || _bgAuto || _bgThinking || _bgAnimating || _bgWork || !bgCanOffer('w')) return;
  appendBgEvent('D');
  scheduleBg(() => bgBotAnswerOffer());
}

export function gamesBgCubeResponse(accept) {
  if (!_session || !bgLive() || !bgView().pendingOffer || bgView().turn !== 'b') return;
  appendBgEvent(accept ? 'A' : 'R');
  if (accept) maybeScheduleBgBot();
  // The answer unblocks the board: hand focus back to its roving
  // cell. The banner never took focus when it appeared (appearing
  // steals nothing), so this is the one deliberate focus move in
  // the offer flow — play continues at the board.
  if (_activeGame === 'backgammon') focusBgCell();
}

/** Clear the match (and its current game) back to the chooser.
 *  Nothing is counted by leaving: finished games already landed
 *  in the record when they finished, an unfinished game and an
 *  unfinished match count nothing. */
function bgClearMatch() {
  bgResetTable();
  _session.bgMatch = null;
  _session.bgGame = null;
  _session.bgView = null;
  saveGames();
  refreshGamesPane();
}

export function gamesBgNewMatch() {
  if (!_session || actionLocked()) return;
  bgClearMatch();
}

export function gamesBgNew() {
  // The pre-match "new game" restart: in match play its meaning
  // is the new-match reset — back to the chooser, nothing counted.
  gamesBgNewMatch();
}

export function gamesBgMatchLength(length) {
  if (!_session) return;
  const len = Number(length);
  if (!BG_MATCH_LENGTHS.includes(len)) return;
  _bgMatchLength = len;
  refreshGamesPane();
}

export function gamesBgMatchStart() {
  if (!_session || actionLocked()) return;
  bgResetTable();
  const match = newBgMatch(_bgMatchLength);
  _session.bgMatch = match;
  _session.bgGame = newBgGame(_bgPendingLevel, match);
  _session.bgView = replayTranscript(_session.bgGame.events);
  saveGames();
  refreshGamesPane();
  maybeScheduleBgBot();
}

export function gamesBgNextGame() {
  if (!_session || actionLocked()) return;
  const m = bgMatch();
  if (!m || m.over) return;
  const v = bgView();
  if (bgGame() && v && v.status !== 'over') return;   // a game is still running
  bgResetTable();
  _session.bgGame = newBgGame(bgGame()?.level ?? _bgPendingLevel, m);
  _session.bgView = replayTranscript(_session.bgGame.events);
  saveGames();
  refreshGamesPane();
  maybeScheduleBgBot();
}

export function gamesBgAbandon() {
  if (!_session || !bgMatch()) return;
  // An unanswered offer stands first: the banner's answer
  // buttons are the only live controls while it waits.
  if (bgOfferAwaitingPlayer()) return;
  // Abandoning a match discards a score, it deletes nothing — the
  // confirm wears the shared modal's neutral (blue) tone with a
  // leave icon, never the red delete treatment.
  showConfirmAction(t('games.bg_match_abandon_title'), t('games.bg_match_abandon_msg'), () => bgClearMatch(), null, {
    variant: 'neutral',
    btnText: t('games.bg_match_abandon'),
    iconSvg: lucideIcon('log-out', 28),
    btnIconSvg: lucideIcon('log-out', 15, 'currentColor'),
  });
}

export function gamesBgLevel(level) {
  if (!_session) return;
  // A level change restarts the match — never under an
  // unanswered offer (the banner's buttons are the only live
  // controls while it waits).
  if (bgOfferAwaitingPlayer()) return;
  const lvl = Number(level);
  if (![1, 2, 3].includes(lvl)) return;
  const m = bgMatch();
  const current = bgGame()?.level ?? _bgPendingLevel;
  _bgPendingLevel = lvl;
  if (!m) { refreshGamesPane(); return; }
  if (lvl === current) return;
  // Difficulty is the match's opponent: changing it mid-match
  // starts a fresh match at the new level, same length — the
  // abandoned match counts nothing, as an abandoned game never did.
  bgResetTable();
  const match = newBgMatch(m.length);
  _session.bgMatch = match;
  _session.bgGame = newBgGame(lvl, match);
  _session.bgView = replayTranscript(_session.bgGame.events);
  saveGames();
  refreshGamesPane();
  maybeScheduleBgBot();
}

/** The flag on the board asks first: it is a small icon inside
 *  the play area, where a mis-tap is far likelier than on the
 *  labelled button it replaces, so the tap opens the shared
 *  confirm in its neutral (blue) tone — the abandon-match
 *  pattern — with the concrete stake in the body. Chess resign
 *  keeps its immediate execution; this confirm is backgammon's
 *  alone. */
export function gamesBgResign() {
  if (!_session || actionLocked() || !bgLive()) return;
  const v = bgView();
  if (v.turn !== 'w' || v.pendingOffer || _bgWork || _bgAnimating) return;
  showConfirmAction(t('games.bg_resign_title'), t('games.bg_resign_msg', MASCOT_NAME, v.cube.value), () => bgDoResign(), null, {
    variant: 'neutral',
    btnText: t('games.bg_concede'),
    iconSvg: lucideIcon('flag', 28),
    btnIconSvg: lucideIcon('flag', 15, 'currentColor'),
  });
}

/** The resign itself, once confirmed — the guards re-run, as the
 *  table may have moved while the modal was up. */
function bgDoResign() {
  if (!_session || actionLocked() || !bgLive()) return;
  const v = bgView();
  if (v.turn !== 'w' || v.pendingOffer || _bgWork || _bgAnimating) return;
  clearBgTimer(); _bgThinking = false;
  appendBgEvent('S');
}

// ── The cube-offer banner ────────────────────────────────────────
// Clawderlos's offers arrive as an inline banner at the top of
// the side column, with the stakes stated — never as a modal.
// A double decision is a board-reading decision (pip count,
// blots, the race), so the board is never covered or blurred
// while the offer waits, and the board column never moves: the
// banner lives in the side column, which on wide screens is
// height-capped with its own scroll and on the phone sits below
// the board. While the offer waits, its answer buttons are the
// only live controls in the pane — every other game action's
// guard reads the pending offer (bgOfferAwaitingPlayer) or the
// state it implies (no working turn, not the player's move).

/** Is a cube offer from Clawderlos waiting on the player? The
 *  one state in which the banner renders and the pane's other
 *  game actions stand down. */
function bgOfferAwaitingPlayer() {
  const v = bgView();
  return !!(v && v.pendingOffer && v.turn === 'b');
}

function bgOfferBannerHtml() {
  if (!bgOfferAwaitingPlayer()) return '';
  const v = bgView();
  return `<div class="bg-offer-banner">
    <div class="bg-cube-head">${mascotAvatarHtml(36)}<span class="bg-offer-title">${esc(t('games.bg_cube_offer_title', MASCOT_NAME))}</span></div>
    <p>${esc(t('games.bg_cube_offer_msg', v.cube.value, v.cube.value * 2, v.cube.value))}</p>
    <div class="chess-actions">
      <button type="button" class="btn" data-action="games-bg-cube-refuse">${esc(t('games.bg_cube_refuse'))}</button>
      <button type="button" class="btn btn-active" data-action="games-bg-cube-accept">${esc(t('games.bg_cube_accept'))}</button>
    </div>
  </div>`;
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

/** How many checkers of `side` sit on a stack (a point, the bar
 *  or the borne-off tray). */
function bgStackCount(state, side, key) {
  if (key === BG_BAR) return state.bar[side];
  if (key === BG_OFF) return state.off[side];
  const v = state.board[key] * (side === 'w' ? 1 : -1);
  return v > 0 ? v : 0;
}

/** The centre and radius of the k-th checker (0-based, from the
 *  stack's base) on a stack in the given state — one geometry
 *  for the static board and the glide frames alike, so an
 *  animated checker lands exactly where the static one sits.
 *  Bar stacks grow from their end of the bar toward the centre
 *  and stop at the cube's reserved slot (bgCubeBox): the pitch
 *  compresses past four checkers so the innermost disc's edge
 *  never passes y 182 (black) or y 258 (white) at any count —
 *  the slot's union, triangle tips included, starts at 183 /
 *  ends at 257, so a bar checker and the cube can never meet. */
export function bgStackXY(state, side, key, k) {
  if (key === BG_BAR) {
    const n = state.bar[side];
    const step = n <= 1 ? 41 : Math.min(41, 138 / (n - 1));
    return { cx: 301, cy: side === 'b' ? 31 + k * step : 409 - k * step, r: 13 };
  }
  if (key === BG_OFF) return { cx: 601, cy: side === 'b' ? 16 + k * 11 + 4.5 : 415 - k * 11 + 4.5, r: 12 };
  const n = Math.abs(state.board[key]);
  const step = n <= 5 ? 41 : 160 / n;
  const top = key >= 12;
  const col = top ? key - 12 : 11 - key;
  return { cx: bgColX(col) + 22, cy: top ? 31 + k * step : 409 - k * step, r: 20 };
}

/** Every checker disc on the points and the bar, as SVG — the
 *  borne-off tray keeps its stacked-rect rendering in the board
 *  builder. `skip` names discs (side|key|k) to leave out: the
 *  animation layer draws those itself, mid-glide. */
function bgCheckerItems(state, skip) {
  const parts = [];
  const pushDisc = (side, key, k, count) => {
    if (skip && skip.has(`${side}|${key}|${k}`)) return;
    const { cx, cy, r } = bgStackXY(state, side, key, k);
    parts.push(bgCheckerDisc(cx, cy, r, side, count || 0));
  };
  for (let slot = 0; slot < 24; slot++) {
    const v = state.board[slot];
    if (!v) continue;
    const side = v > 0 ? 'w' : 'b';
    const n = Math.abs(v);
    for (let k = 0; k < n; k++) pushDisc(side, slot, k, k === n - 1 ? n : 0);
  }
  for (const side of ['b', 'w']) {
    const n = state.bar[side];
    for (let k = 0; k < n; k++) pushDisc(side, BG_BAR, k, k === n - 1 ? n : 0);
  }
  return parts.join('');
}

/** One checker mid-glide: drawn at its landing spot in the frame
 *  state, under a SMIL transform that starts it at its origin in
 *  the before state and settles it home — the chess slide's
 *  mechanism, on the shared stack geometry. */
function bgAnimDisc(frame, side, key, k, fromXY, dur, count) {
  const { cx, cy, r } = bgStackXY(frame, side, key, k);
  return `<g><animateTransform attributeName="transform" type="translate" values="${(fromXY.cx - cx).toFixed(1)} ${(fromXY.cy - cy).toFixed(1)};0 0" keyTimes="0;1" dur="${dur}ms" fill="freeze"/>${bgCheckerDisc(cx, cy, r, side, count || 0)}</g>`;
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

const BG_PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };

/** The pips of one die face, in the 36×36 box bgDiceSvg draws. */
function bgDiePips(value, pip) {
  return BG_PIPS[value].map(i => `<circle cx="${9 + (i % 3) * 9}" cy="${9 + Math.floor(i / 3) * 9}" r="3.4" fill="${pip}"/>`).join('');
}

function bgDiceSvg(entries, side) {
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
    return `<g class="bg-die${e.spent ? ' bg-die-spent' : ''}"${e.spent ? ' opacity="0.32"' : ''} transform="translate(${dx} ${y}) scale(${size / 36})"><rect width="36" height="36" rx="7" fill="${face}" stroke="#191919" stroke-width="1.6"/>${bgDiePips(e.value, pip)}</g>`;
  }).join('');
}

/** The Roll button's face: no word, two dice caught mid-tumble —
 *  the board's own die drawing (the player's off-white face),
 *  tilted against each other and offset vertically so the pair
 *  reads as falling, not as a neat row. The faces are fixed
 *  (5 and 3): a repaint must never flicker them. Static tilt
 *  only — no tumble animation on tap; the roll itself is the
 *  motion. The localized word rides as the button's aria-label,
 *  the ×2 pattern beside it. */
export function bgRollDiceSvg() {
  const die = (value, cx, cy, rot) => `<g class="bg-roll-die" transform="translate(${cx} ${cy}) rotate(${rot}) scale(0.78) translate(-18 -18)"><rect width="36" height="36" rx="7" fill="#f7f2e7" stroke="#191919" stroke-width="1.6"/>${bgDiePips(value, '#191919')}</g>`;
  return `<svg class="bg-roll-dice" viewBox="0 0 68 48" aria-hidden="true" focusable="false">${die(5, 21, 20, -14)}${die(3, 46, 26, 11)}</svg>`;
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

/** A bg cell's accessible name, parameterised over the
 *  interaction state the solo pane used to read from its
 *  session: the selection, whether the cell is a step target
 *  or a combined offer, and the opponent's name. The board is
 *  in display space — 'w' is the viewer at the bottom — so the
 *  mine/opp wording is always the viewer's own. */
export function bgCellAriaLabelFor(key, state, o = {}) {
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
  else if (v < 0) label = t('games.bg_point_opp', point, -v, o.oppName ?? MASCOT_NAME);
  else label = t('games.bg_point_empty', point);
  if (o.sel === slot) label += `, ${t('games.sq_selected')}`;
  if (o.isTarget) label += `, ${t('games.sq_target')}`;
  if (o.isCombined) label += `, ${t('games.bg_target_combined')}`;
  return label;
}

/** A bg cell's accessible name: the point (in the player's point
 *  numbers) and who holds it, or the bar / borne-off tray. */
export function bgCellAriaLabel(key, state) {
  const slot = Number(key);
  return bgCellAriaLabelFor(key, state, {
    sel: _bgSel,
    isTarget: !!(_bgWork && bgNextSteps().some(st => st.to === slot)),
    isCombined: !!(_bgWork && _bgSel !== null && bgCombinedTargets().has(slot)),
    oppName: MASCOT_NAME,
  });
}

/** The doubling cube's box on the bar, by owner: a 32×32 slot
 *  at the bar's centre (centre y 220), nudged 14 units toward
 *  the owner's half — the player's cube sits below centre,
 *  Clawderlos's above, an unowned cube dead centre — with the
 *  owner triangle drawn on the owner's side (see bgBoardSvg).
 *  The slot is reserved: at 285..317 the box also clears the
 *  point discs beside the bar (their edges stop at 284 / start
 *  at 318), and bar stacks compress before its union
 *  (y 190..250, bgStackXY) — cube and checkers never overlap,
 *  at any bar count. Pure, so the suite proves the bound. */
export function bgCubeBox(owner) {
  return { x: 285, y: owner === 'c' ? 204 : owner === 'w' ? 218 : 190, size: 32 };
}

/** The Bauhaus board as a pure function of display-space
 *  inputs — one renderer for the solo pane and the group pane.
 *  The caller resolves everything the solo pane used to read
 *  from its session: the view (cube, Crawford) and the state to
 *  paint (an animation frame, a working turn's, the
 *  transcript's own), the last-move highlight, the working
 *  turn's targets and combined offers, the selection, the
 *  animation frame, the dice faces with their spent uses
 *  precomputed, the roving-focus cell, the hit cells' action
 *  and board mark, and each cell's accessible name. Display
 *  space is the viewer's: 'w' always sits at the bottom, so a
 *  caller showing the black side flips its view and state
 *  first — the transcript's mover-relative notation is
 *  invariant under the flip, so composition is unaffected. */
export function bgBoardSvgFor(o) {
  const v = o.view;
  const anim = o.anim || null;
  const state = o.state;
  const hl = o.highlight || null;
  const sel = o.sel ?? null;
  const parts = [];
  parts.push(`<rect x="0" y="0" width="632" height="440" fill="#191919"/>`);
  parts.push(`<rect x="10" y="10" width="612" height="420" fill="${BG_FIELD}"/>`);
  const targets = o.targets || new Set();
  const combined = o.combined || new Map();
  const dotAt = (slot) => {
    const top = slot >= 12;
    const x = bgColX(top ? slot - 12 : 11 - slot);
    const cy = top ? 31 + Math.min(Math.abs(state.board[slot]), 5) * 41 : 409 - Math.min(Math.abs(state.board[slot]), 5) * 41;
    return { cx: x + 22, cy: top ? Math.min(cy, 196) : Math.max(cy, 244) };
  };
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
    }
  }
  // Bar (yellow) and the borne-off tray (blue) — their checkers
  // are drawn with the points' by the items pass below.
  parts.push(`<rect x="286" y="10" width="30" height="420" fill="${BG_YELLOW}"/>`);
  parts.push(`<rect x="580" y="10" width="42" height="420" fill="${BG_BLUE}"/>`);
  if (hl && hl.slots.has(BG_OFF)) parts.push(`<rect class="bg-lastmove-wash" data-hl="off" x="580" y="10" width="42" height="205" fill="${BG_YELLOW}" opacity="0.5" pointer-events="none"/>`);
  // The checkers, with the animation layer's discs held out.
  const skip = new Set();
  let animHtml = '';
  if (anim) {
    const { before, step, side } = anim;
    const foe = side === 'w' ? 'b' : 'w';
    const destK = bgStackCount(state, side, step.to) - 1;
    skip.add(`${side}|${step.to}|${destK}`);
    const fromXY = bgStackXY(before, side, step.from, bgStackCount(before, side, step.from) - 1);
    const destCount = step.to === BG_OFF ? 0 : Math.abs(state.board[step.to]);
    animHtml += bgAnimDisc(state, side, step.to, destK, fromXY, anim.dur, destCount);
    if (step.hit) {
      // The victim glides to the bar in the same beat.
      const barK = state.bar[foe] - 1;
      skip.add(`${foe}|${BG_BAR}|${barK}`);
      animHtml += bgAnimDisc(state, foe, BG_BAR, barK, bgStackXY(before, foe, step.to, 0), anim.dur, 0);
    }
  }
  parts.push(bgCheckerItems(state, skip));
  // The selection: a ring on the topmost checker of the
  // selected source — the checker that will actually move —
  // in the capture ring's dress (Bauhaus red on an off-white
  // under-ring, the chess ring's proportions), so it reads on
  // a white checker, a black one and either point colour
  // alike. Never a column overlay: the empty strip of a
  // selected point stays plain point. It paints with the
  // markers, after the checkers it rings. The selecting side
  // is the viewer's — 'w' in display space on both panes —
  // and a source always holds at least one of their checkers;
  // the count guard keeps a stale selection from ringing air.
  if (sel !== null && !anim) {
    const n = bgStackCount(state, 'w', sel);
    if (n > 0) {
      const { cx, cy, r } = bgStackXY(state, 'w', sel, n - 1);
      parts.push(`<circle class="bg-sel-ring" cx="${cx}" cy="${cy}" r="${r + 4}" fill="none" style="stroke:var(--chess-ring-edge)" stroke-width="7" pointer-events="none"/>`);
      parts.push(`<circle class="bg-sel-ring" cx="${cx}" cy="${cy}" r="${r + 4}" fill="none" style="stroke:var(--chess-ring)" stroke-width="3.5" pointer-events="none"/>`);
    }
  }
  // The destination markers paint AFTER the checkers they
  // annotate — never in the points pass above. dotAt centres a
  // marker on the stack's landing slot, which for a full
  // five-stack (and again once compression pulls a taller
  // stack's topmost disc back over the clamped centre) is the
  // topmost checker's own centre: painted before the checkers,
  // the dot — and the combined ring and badge with it — sat
  // exactly under that disc and the offer was invisible on the
  // very points where it matters most. On top of the stack the
  // same centre reads as "this point": the red dot on the
  // topmost checker, the yellow ring around it, the badge at
  // its shoulder. The tray markers below already paint after
  // the tray's rects, for the same reason. All markers keep
  // pointer-events="none" — the hit cells own the taps.
  for (let slot = 0; slot < 24; slot++) {
    if (targets.has(slot)) {
      const { cx, cy } = dotAt(slot);
      parts.push(`<circle cx="${cx}" cy="${cy}" r="9" style="fill:var(--chess-dot);stroke:var(--chess-dot-edge)" stroke-width="2" pointer-events="none"/>`);
    }
    if (combined.has(slot)) {
      // A combined (both-dice) landing: the same red dot,
      // ringed in the Bauhaus yellow and badged with the sum,
      // so it reads as a different offer from a single step.
      const { cx, cy } = dotAt(slot);
      const sum = combined.get(slot).steps[0].die + combined.get(slot).steps[1].die;
      parts.push(`<circle class="bg-combined-ring" cx="${cx}" cy="${cy}" r="13.5" fill="none" stroke="${BG_YELLOW}" stroke-width="2.5" pointer-events="none"/>`);
      parts.push(`<circle cx="${cx}" cy="${cy}" r="9" style="fill:var(--chess-dot);stroke:var(--chess-dot-edge)" stroke-width="2" pointer-events="none"/>`);
      parts.push(`<g class="bg-combined-badge" pointer-events="none"><circle cx="${cx + 12}" cy="${cy - 12}" r="7.5" fill="${BG_BLACK}"/><text x="${cx + 12}" y="${cy - 8.8}" text-anchor="middle" class="bg-combined-sum">${sum}</text></g>`);
    }
  }
  // The bar is yellow already, so his turn's touch on it is
  // marked with a red outline on the half it touched: the top
  // half when he entered from it, the bottom when he hit a blot.
  if (hl && hl.bar.has('top')) parts.push(`<rect class="bg-lastmove-wash" data-hl="bar-top" x="288" y="12" width="26" height="200" fill="none" stroke="${BG_RED}" stroke-width="3" pointer-events="none"/>`);
  if (hl && hl.bar.has('bottom')) parts.push(`<rect class="bg-lastmove-wash" data-hl="bar-bottom" x="288" y="228" width="26" height="200" fill="none" stroke="${BG_RED}" stroke-width="3" pointer-events="none"/>`);
  // Borne-off stacks: flat rects banked in the tray, the bot's
  // at the top, the player's at the bottom. A checker gliding
  // into the tray is drawn by the animation layer, so its rect
  // waits for the settled frame.
  const offShown = (side) => state.off[side] - (anim && anim.step.to === BG_OFF && anim.side === side ? 1 : 0);
  for (let k = 0; k < offShown('b'); k++) parts.push(`<rect x="586" y="${16 + k * 11}" width="30" height="9" rx="4" fill="#17171a" stroke="#f7f2e7" stroke-width="1"/>`);
  for (let k = 0; k < offShown('w'); k++) parts.push(`<rect x="586" y="${415 - k * 11}" width="30" height="9" rx="4" fill="#f7f2e7" stroke="#191919" stroke-width="1"/>`);
  if (targets.has(BG_OFF)) parts.push(`<circle cx="601" cy="330" r="10" style="fill:var(--chess-dot);stroke:var(--chess-dot-edge)" stroke-width="2" pointer-events="none"/>`);
  if (combined.has(BG_OFF)) {
    const sum = combined.get(BG_OFF).steps[0].die + combined.get(BG_OFF).steps[1].die;
    parts.push(`<circle class="bg-combined-ring" cx="601" cy="330" r="14" fill="none" stroke="${BG_YELLOW}" stroke-width="2.5" pointer-events="none"/>`);
    parts.push(`<circle cx="601" cy="330" r="10" style="fill:var(--chess-dot);stroke:var(--chess-dot-edge)" stroke-width="2" pointer-events="none"/>`);
    parts.push(`<g class="bg-combined-badge" pointer-events="none"><circle cx="613" cy="318" r="7.5" fill="${BG_BLACK}"/><text x="613" y="321.2" text-anchor="middle" class="bg-combined-sum">${sum}</text></g>`);
  }
  // The doubling cube rides the bar in its reserved centre
  // slot (bgCubeBox), nudged toward its owner's half, with a
  // small triangle on the owner's side pointing the same way —
  // ownership reads off the board, and the cube line under it
  // spells it out. Its face shows the stake. In the Crawford
  // game it is dead: greyed, struck through, and never offered
  // by either side.
  const { x: cubeX, y: cubeY, size: cubeSize } = bgCubeBox(v.cube.owner);
  const cubeFace = `<rect x="${cubeX}" y="${cubeY}" width="${cubeSize}" height="${cubeSize}" rx="6" fill="#f7f2e7" stroke="#191919" stroke-width="2"/><text x="301" y="${cubeY + 22}" text-anchor="middle" class="bg-cube-num">${v.cube.value}</text>`;
  const cubeMark = v.cube.owner === 'w'
    ? `<path d="M296 ${cubeY + cubeSize + 2} L306 ${cubeY + cubeSize + 2} L301 ${cubeY + cubeSize + 7}" fill="${BG_BLACK}" pointer-events="none"/>`
    : v.cube.owner === 'b'
      ? `<path d="M296 ${cubeY - 2} L306 ${cubeY - 2} L301 ${cubeY - 7}" fill="${BG_BLACK}" pointer-events="none"/>`
      : '';
  if (v.crawford) {
    parts.push(`<g class="bg-cube-inert" opacity="0.35"><g>${cubeFace}</g><line x1="${cubeX + 2}" y1="${cubeY + cubeSize - 3}" x2="${cubeX + cubeSize - 2}" y2="${cubeY + 3}" stroke="${BG_RED}" stroke-width="3" pointer-events="none"/>${cubeMark}</g>`);
  } else {
    parts.push(`<g class="bg-cube">${cubeFace}</g>${cubeMark}`);
  }
  if (animHtml) parts.push(animHtml);
  // Dice: the last roll, centred on the mover's side of the
  // field, one face per use with the spent uses dimmed — the
  // caller precomputes the faces (diceUseStates) from the live
  // turn, never from a side counter.
  if (o.dice) parts.push(bgDiceSvg(o.dice.entries, o.dice.side));
  // The keyboard focus ring: one per hit cell, emitted as
  // the rect's immediate next sibling and shown by CSS only
  // while that rect holds :focus-visible — keyboard focus,
  // never a pointer tap (pointer focus paints nothing at
  // all). Like the selection it rings a checker, never the
  // column. A point cell rings the topmost checker of
  // whichever side holds the point — focus names the cell,
  // not the mover — and an empty point rings the slot its
  // first checker would take. The bar and the tray are
  // narrower: their hit rects span the viewer's half of
  // the board only (the top-row bar and tray columns are
  // not cells at all, and the two cells' labels count only
  // the viewer's checkers), so their rings follow the
  // viewer's own stacks — the topmost bar checker, a
  // rounded ring on the topmost borne-off checker — or,
  // when the viewer has none there, the bar's first-checker
  // slot and the tray's bear-off landing slot; the
  // opponent's bar and borne-off checkers sit in the other
  // half, outside those cells and their labels, by design.
  // Dashed accent at a wider radius than the selection's
  // red, so the two states read apart when they coincide
  // on one checker. A glide frame carries none, like the
  // selection ring.
  const focusRingShape = (cell) => {
    const dress = `fill="none" style="stroke:var(--accent)" stroke-width="2.5" stroke-dasharray="5 4"`;
    if (cell.key === 'off') {
      const k = state.off.w;
      if (k > 0) return `<rect x="582" y="${415 - (k - 1) * 11 - 3}" width="38" height="15" rx="7" ${dress}/>`;
      return `<rect x="582" y="316" width="38" height="28" rx="9" ${dress}/>`;
    }
    const pos = cell.key === 'bar'
      ? bgStackXY(state, 'w', BG_BAR, Math.max(0, state.bar.w - 1))
      : state.board[cell.key] !== 0
        ? bgStackXY(state, state.board[cell.key] > 0 ? 'w' : 'b', cell.key, Math.abs(state.board[cell.key]) - 1)
        : bgStackXY(state, 'w', cell.key, 0);
    return `<circle cx="${pos.cx}" cy="${pos.cy}" r="${pos.r + 12}" ${dress}/>`;
  };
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
    parts.push(`<rect class="bg-hit" x="${x}" y="${y}" width="${w}" height="${h}" fill="transparent" role="gridcell" tabindex="${String(cell.key) === String(o.focusCell) ? '0' : '-1'}" aria-selected="${sel === cell.key ? 'true' : 'false'}" aria-label="${esc(o.cellLabel(cell.key, state))}" data-action="${o.action}" data-pt="${cell.key}"${o.boardAttr || ''}><title>${esc(o.cellLabel(cell.key, state))}</title></rect>`);
    if (!anim) parts.push(`<g class="bg-focus-ring" pointer-events="none">${focusRingShape(cell)}</g>`);
  }
  return `<svg class="bg-board" viewBox="0 0 632 440" role="grid" aria-label="${esc(t('games.bg_board_label'))}" aria-describedby="${o.helpId}">${parts.join('')}</svg>`;
}

/** The solo pane's board: bgBoardSvgFor over the session's own
 *  state — byte for byte what the renderer produced before the
 *  split (the suite pins it). */
function bgBoardSvg() {
  const v = bgView();
  // The display state: an animation frame while a glide runs,
  // else the working turn's state, else the transcript's.
  const anim = _bgAnim;
  const state = anim ? anim.frame : _bgWork ? _bgWork.state : v.state;
  // Clawderlos's latest turn stays marked until the player rolls
  // (a working turn existing is exactly "the player has rolled").
  const hl = !_bgWork && !anim && v.status === 'playing' ? lastBotMoveHighlight(bgGame().events) : null;
  // The shown roll's spent uses derive from the live turn, never
  // a side counter: the working turn's steps name the dice they
  // consumed; while Clawderlos plays, the dice his completed
  // glides have consumed read spent; once a turn has committed,
  // no use of the shown roll is active any more.
  let dice = null;
  if (_bgShownDice) {
    const { dice: d, side } = _bgShownDice;
    let spentDice = 'all';
    if (anim && anim.side === side) spentDice = anim.spentDies;
    else if (_bgWork && side === 'w') spentDice = _bgWork.steps.map(s => s.die);
    else if (_bgThinking && v.turn === side) spentDice = [];
    dice = { entries: diceUseStates(d, spentDice), side };
  }
  return bgBoardSvgFor({
    view: v, state, highlight: hl,
    targets: _bgWork && !anim ? bgTargetSlots(bgNextSteps(), _bgSel) : new Set(),
    combined: _bgWork && !anim ? bgCombinedTargets() : new Map(),
    sel: _bgSel, anim, dice,
    focusCell: _bgFocusCell, action: 'games-bg-point', boardAttr: '', helpId: 'bgBoardHelp',
    cellLabel: (key, st) => bgCellAriaLabel(key, st),
  });
}

/** A finished game's result line, shared by the status and the
 *  match card's between-games beat. */
function bgResultText(v) {
  if (v.kind === 'resigned') return t('games.bg_resigned', MASCOT_NAME, v.points);
  if (v.kind === 'double-refused') return v.winner === 'w' ? t('games.bg_refused_you', v.points) : t('games.bg_refused_bot', MASCOT_NAME, v.points);
  const key = `games.bg_${v.winner === 'w' ? 'won' : 'lost'}_${v.kind}`;
  return v.winner === 'w' ? t(key, v.points) : t(key, MASCOT_NAME, v.points);
}

function bgStatusText() {
  if (_session && !bgMatch()) return t('games.bg_match_start_prompt');
  const v = bgView();
  if (!v) return '';
  if (v.status === 'over') return bgResultText(v);
  if (v.pendingOffer) return v.turn === 'b' ? t('games.bg_cube_offer_pending', MASCOT_NAME) : t('games.bg_cube_your_offer');
  if (_bgAuto) return t('games.bg_auto_status');
  if (_bgThinking) return t('games.bg_bot_thinking', MASCOT_NAME);
  if (v.turn === 'b') return t('games.bg_turn_bot', MASCOT_NAME);
  if (_bgWork) return t('games.bg_turn_you_move');
  if (v.pendingDice) return t('games.bg_opening_move');
  return t('games.bg_turn_you_roll');
}

/** The transcript as a move list, parameterised over the two
 *  sides' display names — solo names them You and Clawderlos,
 *  the group pane names the members. A recorded roll (the group
 *  transcript's `r` event) names no row of its own: its dice
 *  ride the turn row they belong to, exactly as solo's do. */
export function bgMovesHtmlFor(events, names) {
  const rows = [];
  let turn = null, cube = 1;
  let n = 0;
  for (const ev of events) {
    if (ev.startsWith('o')) { turn = ev[1] > ev[2] ? 'w' : 'b'; continue; }
    if (ev.startsWith('r')) continue;
    if (ev === 'D') { rows.push(`<div class="chess-move-row"><span class="chess-move-num"></span><span class="chess-move-san">${esc(names[turn])}</span><span class="chess-move-san">${esc(t('games.bg_move_double', cube * 2))}</span></div>`); continue; }
    if (ev === 'A') { cube *= 2; rows.push(`<div class="chess-move-row"><span class="chess-move-num"></span><span class="chess-move-san">${esc(names[turn === 'w' ? 'b' : 'w'])}</span><span class="chess-move-san">${esc(t('games.bg_move_accept'))}</span></div>`); continue; }
    if (ev === 'R') { rows.push(`<div class="chess-move-row"><span class="chess-move-num"></span><span class="chess-move-san">${esc(names[turn === 'w' ? 'b' : 'w'])}</span><span class="chess-move-san">${esc(t('games.bg_move_refuse'))}</span></div>`); continue; }
    if (ev === 'S') { rows.push(`<div class="chess-move-row"><span class="chess-move-num"></span><span class="chess-move-san">${esc(names[turn])}</span><span class="chess-move-san">${esc(t('games.bg_move_resign'))}</span></div>`); continue; }
    const m = /^([1-6])([1-6]):(.*)$/.exec(ev);
    if (m) {
      n += turn === 'w' ? 1 : 0;
      const steps = m[3] ? m[3].split(',').map(st => st.replace('>', '/')).join(' ') : t('games.bg_move_pass');
      rows.push(`<div class="chess-move-row"><span class="chess-move-num">${turn === 'w' ? `${n}.` : ''}</span><span class="chess-move-san">${esc(names[turn])}</span><span class="chess-move-san">${m[1]}-${m[2]}: ${esc(steps)}</span></div>`);
      turn = turn === 'w' ? 'b' : 'w';
    }
  }
  if (!rows.length) return '';
  return `<div class="chess-moves" aria-label="${esc(t('games.bg_moves_label'))}">${rows.join('')}</div>`;
}

function bgMovesHtml() {
  return bgMovesHtmlFor(bgGame().events, { w: t('games.bg_you'), b: MASCOT_NAME });
}

function bgStatsHtml() {
  const { byLevel, matches } = _session.bgStats;
  const total = { played: 0, won: 0, lost: 0, points: 0 };
  const rows = [];
  for (const lvl of ['1', '2', '3']) {
    const s = byLevel[lvl];
    for (const k of Object.keys(total)) total[k] += s[k];
    if (s.played) rows.push(`<p class="chess-stats-line">${esc(t('games.bg_stats_level_line', t(`games.level_${lvl}`), s.played, s.won, s.lost, s.points))}</p>`);
  }
  if (!rows.length && !matches.played) return '';
  return `<div class="chess-stats">
    <h4 class="chess-stats-title">${esc(t('games.bg_stats_title', MASCOT_NAME))}</h4>
    ${rows.join('')}
    ${rows.length > 1 ? `<p class="chess-stats-line chess-stats-total">${esc(t('games.bg_stats_total_line', total.played, total.won, total.lost, total.points))}</p>` : ''}
    ${matches.played ? `<p class="chess-stats-line">${esc(t('games.bg_match_stats_line', matches.played, matches.won, matches.lost))}</p>` : ''}
  </div>`;
}

/** The match card: the chooser when no match is running (race
 *  length + difficulty + start), and the score card while one
 *  is — score, race, the Crawford mark on a live Crawford game,
 *  the between-games beat with its Next game button, the match
 *  result with New match, and the abandon control. */
function bgMatchCardHtml() {
  const m = bgMatch();
  if (!m) {
    return `<div class="bg-match-card">
      <div class="chess-control-group">
        <span class="chess-control-label">${esc(t('games.bg_match_length'))}</span>
        <div class="page-filters chess-seg">${BG_MATCH_LENGTHS.map(len => segBtn('games-bg-match-length', 'length', String(len), _bgMatchLength === len, String(len))).join('')}</div>
      </div>
      <div class="chess-control-group">
        <span class="chess-control-label">${esc(t('games.difficulty'))}</span>
        <div class="page-filters chess-seg">${[1, 2, 3].map(l => segBtn('games-bg-level', 'level', String(l), _bgPendingLevel === l, t(`games.level_${l}`))).join('')}</div>
      </div>
      <div class="chess-actions">
        <button type="button" class="btn" data-action="games-bg-match-start">${lucideIcon('play', 14, 'currentColor')} ${esc(t('games.bg_match_start'))}</button>
      </div>
    </div>`;
  }
  const v = bgView();
  const liveGame = v && v.status === 'playing';
  let inner = `<div class="bg-match-top">
      <span class="bg-match-score">${esc(t('games.bg_match_score', m.score.w, m.score.b, MASCOT_NAME))}</span>
      <span class="bg-match-race">${esc(t('games.bg_match_race', m.length))}${liveGame ? ` · ${esc(t('games.bg_match_game_n', m.gamesPlayed + 1))}` : ''}</span>
    </div>`;
  if (liveGame && v.crawford) {
    inner += `<p class="bg-match-crawford">${esc(t('games.bg_match_crawford'))}</p>`;
  }
  if (m.over) {
    inner += `<p class="bg-match-beat">${esc(m.winner === 'w'
      ? t('games.bg_match_won', m.score.w, m.score.b)
      : t('games.bg_match_lost', MASCOT_NAME, m.score.b, m.score.w))}</p>
      <div class="chess-actions">
        <button type="button" class="btn" data-action="games-bg-new-match">${lucideIcon('rotate-ccw', 14, 'currentColor')} ${esc(t('games.bg_match_new'))}</button>
      </div>`;
  } else if (!liveGame) {
    // Between games: the result beat — the finished game's own
    // result, then the match score it produced — and the way
    // into the next one.
    inner += `${v ? `<p class="bg-match-beat">${esc(bgResultText(v))} ${esc(t('games.bg_match_beat_score', m.score.w, m.score.b, m.length))}</p>` : ''}
      <div class="chess-actions">
        <button type="button" class="btn" data-action="games-bg-next-game">${lucideIcon('play', 14, 'currentColor')} ${esc(t('games.bg_match_next'))}</button>
        <button type="button" class="btn" data-action="games-bg-abandon">${lucideIcon('x', 14, 'currentColor')} ${esc(t('games.bg_match_abandon'))}</button>
      </div>`;
  } else {
    inner += `<div class="chess-actions">
        <button type="button" class="btn" data-action="games-bg-abandon">${lucideIcon('x', 14, 'currentColor')} ${esc(t('games.bg_match_abandon'))}</button>
      </div>`;
  }
  return `<div class="bg-match-card">${inner}</div>`;
}

function bgBoardHtml() {
  const head = `
    <div class="chess-head">
      <h3 class="chess-title">${lucideIcon('backgammon', 18, 'currentColor')} ${esc(t('games.backgammon'))}</h3>
      <p class="chess-status" role="status">${esc(bgStatusText())}</p>
    </div>`;
  if (!bgMatch()) {
    return `${head}<div class="bg-match-wrap">${bgMatchCardHtml()}${bgStatsHtml()}</div>`;
  }
  const g = bgGame(), v = bgView();
  if (!g || !v) {
    // A match between games with no finished game on the table
    // (a stale game dropped at load): the card alone carries it.
    return `${head}<div class="bg-match-wrap">${bgMatchCardHtml()}${bgStatsHtml()}</div>`;
  }
  const myTurn = bgLive() && v.turn === 'w' && !v.pendingOffer;
  const canRoll = myTurn && !_bgWork && !_bgThinking && !_bgAnimating;
  const canDouble = myTurn && !_bgWork && !_bgThinking && !_bgAnimating && bgCanOffer('w');
  const cubeText = v.crawford ? t('games.bg_cube_dead')
    : v.cube.owner === 'c' ? t('games.bg_cube_centered', v.cube.value)
    : v.cube.owner === 'w' ? t('games.bg_cube_yours', v.cube.value)
    : t('games.bg_cube_bots', v.cube.value, MASCOT_NAME);
  // The turn's primary actions live on the board: Roll — and
  // Double, while an offer is legal — float in the empty central
  // field of the player's half, the zone the dice take once
  // rolled, clear of the bar, the cube and every point. They
  // render only while usable (never as disabled ghosts) and the
  // cluster is absolutely positioned, so its coming and going
  // moves nothing — the phone board-top stays put across a turn.
  const turnActions = (canRoll || canDouble) ? `<div class="bg-board-actions">
            ${canRoll ? `<button type="button" class="btn bg-board-action bg-board-action-roll" data-action="games-bg-roll" aria-label="${esc(t('games.bg_roll'))}" title="${esc(t('games.bg_roll'))}">${bgRollDiceSvg()}</button>` : ''}
            ${canDouble ? `<button type="button" class="btn bg-board-action" data-action="games-bg-double" aria-label="${esc(t('games.bg_double'))}" title="${esc(t('games.bg_double'))}">×2</button>` : ''}
          </div>` : '';
  // Resign rides the board too: a flag button over the borne-off
  // tray's vertical middle — the one stretch of the tray no
  // borne-off stack can reach (his bank from the top, the
  // player's from the bottom, the middle stays empty) — shown
  // whenever a game is live, on either turn, and disabled
  // outside the exact states the old below-board button allowed.
  // Its tap opens a confirm (gamesBgResign), never the result.
  const resignFlag = bgLive() ? `<button type="button" class="bg-board-resign" data-action="games-bg-resign" aria-label="${esc(t('games.bg_concede'))}" title="${esc(t('games.bg_concede'))}"${myTurn && !_bgWork && !_bgAnimating ? '' : ' disabled'}><span class="bg-board-resign-chip">${lucideIcon('flag', 16, 'currentColor')}</span></button>` : '';
  // Race auto-play rides the controls row under the board: the
  // entry button while the position is a pure race and no turn
  // is under way, the Stop button for as long as the mode runs.
  const autoBtn = _bgAuto
    ? `<button type="button" class="btn" data-action="games-bg-auto-stop">${lucideIcon('square', 14, 'currentColor')} ${esc(t('games.bg_auto_stop'))}</button>`
    : (bgLive() && !_bgWork && !bgOfferAwaitingPlayer() && bgRaceAutoEligible(v.state))
      ? `<button type="button" class="btn" data-action="games-bg-auto">${lucideIcon('fast-forward', 14, 'currentColor')} ${esc(t('games.bg_auto_play'))}</button>`
      : '';
  return `${head}
    <div class="chess-layout">
      <div class="chess-board-wrap bg-board-wrap">${bgBoardSvg()}${turnActions}${resignFlag}<p class="chess-sr-only" id="bgBoardHelp">${esc(t('games.bg_help'))}</p></div>
      <div class="chess-side">
        ${bgOfferBannerHtml()}
        ${bgMatchCardHtml()}
        <div class="bg-opp-card">${mascotAvatarHtml(30)}<div class="bg-opp-meta"><span class="bg-opp-name">${esc(MASCOT_NAME)}</span><span class="bg-opp-sub">${esc(t('games.bg_opponent_sub'))}</span></div></div>
        <div class="chess-controls">
          <div class="chess-control-group">
            <span class="chess-control-label">${esc(t('games.difficulty'))}</span>
            <div class="page-filters chess-seg">${[1, 2, 3].map(l => segBtn('games-bg-level', 'level', String(l), g.level === l, t(`games.level_${l}`))).join('')}</div>
          </div>
          <p class="bg-cube-line">${lucideIcon('box', 14, 'currentColor')} ${esc(cubeText)}</p>
          <div class="chess-actions">
            ${autoBtn}
            <button type="button" class="btn" data-action="games-bg-undo-turn"${_bgWork && _bgWork.steps.length && !_bgAnimating ? '' : ' disabled'}>${lucideIcon('undo-2', 14, 'currentColor')} ${esc(t('games.bg_undo_turn'))}</button>
          </div>
        </div>
        ${bgMovesHtml()}
        ${bgStatsHtml()}
      </div>
    </div>`;
}

// ── Tarot ──────────────────────────────────────────────────────
// The third game (engine: js/tarot.js — the 1v1 dynamic of
// Antoine's tarot repo: no bidding, no chien; stacks and hands).
// The record is the transcript — deal seed, first leader, one
// character per card played — and the position is its replay.
// Live play applies plays to the replayed state directly; a
// completed trick sits on the table for a beat before it is
// scored, the presentation-over-state split the other games'
// glides use, so the score never moves before the cards settle.

const TAROT_BOT_MS = 700;
const TAROT_BEAT_MS = 900;

let _tarotThinking = false;
let _tarotTimer = null;
let _tarotBeat = false;      // a completed trick is on the table, unscored
let _tarotAnim = null;       // { card, dx, dy } — the glide of the card just played
let _tarotFocusKey = null;   // roving-focus cell key ('s<stack>' | 'c<card>')

function tarotGame() { return _session?.tarotGame; }
function tarotView() { return _session?.tarotView; }

function tarotEnded() {
  const g = tarotGame(), v = tarotView();
  return !!g && (g.status === 'conceded' || g.status === 'over' || !!(v && v.over));
}

function tarotLive() { return !!tarotView() && !tarotEnded(); }

function clearTarotTimer() { if (_tarotTimer) { clearTimeout(_tarotTimer); _tarotTimer = null; } }

/** Record a finished tarot game in the stats, at most once per
 *  game id (the countedId guard, as for the other games). Match
 *  points land signed, from the player's side — a win banks them,
 *  a loss (or a concession, whose stake the record carries)
 *  sheds them. Returns true when it counted, so the load path
 *  can persist the catch-up. */
function recordTarotStatsOnce() {
  const g = tarotGame(), v = tarotView(), stats = _session?.tarotStats;
  if (!g || !v || !stats || !tarotEnded() || stats.countedId === g.id) return false;
  const line = stats.byLevel[String(g.level)];
  line.played += 1;
  if (g.status === 'conceded') { line.lost += 1; line.points += g.matchPoints; }
  else if (v.winner === 'w') { line.won += 1; line.points += v.matchPoints; }
  else if (v.winner === 'b') { line.lost += 1; line.points += v.matchPoints; }
  else { line.drawn += 1; }
  stats.countedId = g.id;
  return true;
}

/** A finished tarot game's banner kind, a pure function of the
 *  stored result — the chessResultKind pattern. */
export function tarotResultKind(g, v) {
  if (!g || !v) return null;
  if (g.status === 'conceded') return 'loss';
  if (!v.over) return null;
  return v.winner === 'w' ? 'win' : v.winner === 'b' ? 'loss' : 'draw';
}

/** The cards the player may play right now — empty unless it is
 *  their turn in a live game with no trick settling and no bot
 *  thinking. The hand's lift/dim and the cells' spoken labels
 *  both read this one surface. */
function tarotPlayableCards(view) {
  if (!view || !tarotLive() || _tarotBeat || _tarotThinking || view.turn !== 'w') return new Set();
  return new Set(tarotLegalPlays(view, 'w').map(p => p.card));
}

/** Play one card — the player's tap and Clawderlos's choice land
 *  here alike: the character joins the transcript, the state
 *  advances, and a completed trick starts its beat. */
function tarotCommitPlay(play, animFrom) {
  const g = tarotGame();
  if (!g || !play) return;
  _tarotAnim = !bgReducedMotion() && animFrom ? { card: play.card, dx: animFrom.dx, dy: animFrom.dy } : null;
  _session.tarotView = tarotApplyPlay(tarotView(), play);
  g.plays += tarotEncodeCard(play.card);
  if (tarotView().trick && tarotView().trick.reply !== null) {
    _tarotBeat = true;
    clearTarotTimer();
    const gameId = g.id;
    _tarotTimer = setTimeout(() => {
      _tarotTimer = null;
      if (tarotGame()?.id === gameId) settleTarotTrick();
    }, TAROT_BEAT_MS);
  }
  saveGames();
  refreshGamesPane();
  if (!_tarotBeat) maybeScheduleTarotBot();
}

/** Score the trick sitting on the table, fold a finish into the
 *  stats once, and hand over to whoever leads next. */
function settleTarotTrick() {
  if (!_tarotBeat) return;
  _tarotBeat = false;
  clearTarotTimer();
  _session.tarotView = tarotResolveTrick(tarotView());
  const g = tarotGame(), v = tarotView();
  if (v.over && g.status === 'playing') g.status = 'over';
  recordTarotStatsOnce();
  saveGames();
  refreshGamesPane();
  maybeScheduleTarotBot();
}

function maybeScheduleTarotBot() {
  if (!_session || !gameIsVisible('tarot') || !tarotLive() || _tarotBeat || _tarotThinking) return;
  const v = tarotView();
  if (!v || v.turn !== 'b') return;
  _tarotThinking = true;
  refreshGamesPane();
  const gameId = tarotGame().id;
  clearTarotTimer();
  _tarotTimer = setTimeout(() => {
    _tarotTimer = null;
    _tarotThinking = false;
    if (!_session || tarotGame()?.id !== gameId || !tarotLive() || tarotView().turn !== 'b') { refreshGamesPane(); return; }
    try {
      const play = tarotBotPlay(tarotView(), 'b', tarotGame().level, Math.random);
      if (play) { tarotCommitPlay(play, tarotAnimSource(play, tarotView())); return; }
    } catch (e) { console.warn('games tarot bot:', e); }
    refreshGamesPane();
  }, TAROT_BOT_MS);
}

export function gamesTarotPlay(card) {
  if (!_session || !tarotLive() || _tarotBeat || _tarotThinking) return;
  const v = tarotView();
  if (!v || v.turn !== 'w') return;
  const play = tarotLegalPlays(v, 'w').find(p => p.card === Number(card));
  if (!play) return;
  // Focus follows the play: a stack cell survives its card (the
  // next top takes the cell), a played hand card's cell is gone
  // and focus re-homes at the repaint.
  _tarotFocusKey = play.from === 'stack' ? `s${play.stack}` : null;
  tarotCommitPlay(play, tarotAnimSource(play, v));
}

export function gamesTarotNew() {
  if (!_session || actionLocked()) return;
  clearTarotTimer(); _tarotThinking = false; _tarotBeat = false; _tarotAnim = null;
  const prev = tarotGame();
  _session.tarotGame = newTarotGame(prev ? prev.level : 2, prev ? prev.starter : null);
  _session.tarotView = replayTarot(_session.tarotGame);
  _tarotFocusKey = null;
  saveGames();
  refreshGamesPane();
  maybeScheduleTarotBot();
}

export function gamesTarotLevel(level) {
  if (!_session) return;
  const lvl = Number(level);
  if (![1, 2, 3].includes(lvl)) return;
  const prev = tarotGame();
  if (prev && lvl === prev.level) return;
  // Difficulty is the opponent: changing it starts a fresh game
  // at the new level (the abandoned game counts nothing), as for
  // chess and backgammon.
  clearTarotTimer(); _tarotThinking = false; _tarotBeat = false; _tarotAnim = null;
  _session.tarotGame = newTarotGame(lvl, prev ? prev.starter : null);
  _session.tarotView = replayTarot(_session.tarotGame);
  _tarotFocusKey = null;
  saveGames();
  refreshGamesPane();
  maybeScheduleTarotBot();
}

export function gamesTarotConcede() {
  if (!_session || actionLocked() || !tarotLive() || _tarotBeat) return;
  clearTarotTimer(); _tarotThinking = false;
  const g = tarotGame(), v = tarotView();
  // Conceding ends the game on the spot: Clawderlos takes it,
  // with the match points the end-of-game arithmetic gives him
  // from the current tally — 10 plus his margin over his own
  // threshold, floored at the bare 10. Immediate, like chess's
  // resign: a labelled button, not an in-board icon.
  g.status = 'conceded';
  g.matchPoints = -(10 + Math.max(0, v.taken.b.points - tarotThreshold(v.taken.b.bouts)));
  recordTarotStatsOnce();
  saveGames();
  refreshGamesPane();
}

// ── Tarot table geometry ───────────────────────────────────────
// One SVG, 640×620: Clawderlos's hand backs across the top, his
// stack row, the trick on its ink panel at the centre, the
// player's stack row, and the player's hand fanned at the
// bottom. The layout helpers are shared by the renderer and the
// glide, so a played card starts exactly where it was drawn.

const TAROT_STACK_X = i => 24 + i * 88;
const TAROT_STACK_W = 64, TAROT_STACK_H = 94;
const TAROT_BOT_STACK_Y = 84;
const TAROT_MY_STACK_Y = 378;
const TAROT_TRICK_X = { lead: 216, reply: 328 };
const TAROT_TRICK_Y = 200, TAROT_CARD_W = 96, TAROT_CARD_H = 140;
const TAROT_BOT_HAND_Y = 16, TAROT_BACK_W = 40, TAROT_BACK_H = 58;
const TAROT_HAND_Y = 486, TAROT_HAND_W = 84, TAROT_HAND_H = 122;

function tarotHandPitch(n) {
  return n <= 1 ? 0 : Math.min(56, (640 - TAROT_HAND_W - 16) / (n - 1));
}

function tarotHandX(n, i) {
  const w = TAROT_HAND_W + (n - 1) * tarotHandPitch(n);
  return (640 - w) / 2 + i * tarotHandPitch(n);
}

function tarotBotHandX(n, i) {
  const pitch = n <= 1 ? 0 : Math.min(24, (640 - TAROT_BACK_W - 32) / (n - 1));
  const w = TAROT_BACK_W + (n - 1) * pitch;
  return (640 - w) / 2 + i * pitch;
}

/** Where a card was drawn before it was played, as the offset
 *  the glide starts from: the centre of its fan slot, stack top
 *  or hand back, against the centre of the trick slot it lands
 *  in. Computed on the pre-play state. Exported for the group
 *  pane, whose own card glides from the same geometry (its view
 *  is in display space, where the geometry already stands). */
export function tarotAnimSource(play, view) {
  const slotX = view.trick ? TAROT_TRICK_X.reply : TAROT_TRICK_X.lead;
  const slotCx = slotX + TAROT_CARD_W / 2, slotCy = TAROT_TRICK_Y + TAROT_CARD_H / 2;
  let cx, cy;
  if (play.from === 'hand' && view.turn === 'w') {
    const n = view.hand.w.length;
    const i = view.hand.w.indexOf(play.card);
    cx = tarotHandX(n, i) + TAROT_HAND_W / 2;
    cy = TAROT_HAND_Y - 12 + TAROT_HAND_H / 2;
  } else if (play.from === 'hand') {
    const n = view.hand.b.length;
    const i = view.hand.b.indexOf(play.card);
    cx = tarotBotHandX(n, i) + TAROT_BACK_W / 2;
    cy = TAROT_BOT_HAND_Y + TAROT_BACK_H / 2;
  } else {
    cx = TAROT_STACK_X(play.stack) + TAROT_STACK_W / 2;
    cy = (view.turn === 'w' ? TAROT_MY_STACK_Y : TAROT_BOT_STACK_Y) + TAROT_STACK_H / 2;
  }
  return { dx: Math.round(cx - slotCx), dy: Math.round(cy - slotCy) };
}

// ── Tarot keyboard model ───────────────────────────────────────
/** The focusable cells of the tarot table, in displayed order:
 *  the player's stack tops on row 0, their hand on row 1.
 *  { key: 's<stack>' | 'c<card>', row, col } — col is the index
 *  within the row; nextTarotFocus maps rows proportionally. */
export function tarotCellGrid(view) {
  const cells = [];
  if (!view) return cells;
  let col = 0;
  view.stacks.w.forEach((st, i) => { if (st.length) cells.push({ key: `s${i}`, row: 0, col: col++ }); });
  view.hand.w.forEach((card, i) => cells.push({ key: `c${card}`, row: 1, col: i }));
  return cells;
}

/** One arrow-key step between tarot cells, in displayed space:
 *  Left/Right walk the row, Up/Down change row at the nearest
 *  proportional position, everything clamped. */
export function nextTarotFocus(cells, key, dxStep, dyStep) {
  const cell = cells.find(c => c.key === key);
  if (!cell) return key;
  const rowCells = cells.filter(c => c.row === cell.row);
  if (dyStep !== 0) {
    const target = cells.filter(c => c.row === cell.row + dyStep);
    if (!target.length) return key;
    const frac = rowCells.length <= 1 ? 0 : cell.col / (rowCells.length - 1);
    return target[Math.round(frac * (target.length - 1))].key;
  }
  const idx = Math.min(rowCells.length - 1, Math.max(0, cell.col + dxStep));
  return rowCells[idx].key;
}

function tarotFocusHome(view) {
  const cells = tarotCellGrid(view);
  if (!cells.length) return null;
  return (cells.find(c => c.row === 1) || cells[0]).key;
}

function tarotEffectiveFocusKey(view) {
  const cells = tarotCellGrid(view);
  return cells.some(c => c.key === _tarotFocusKey) ? _tarotFocusKey : tarotFocusHome(view);
}

/** A card's spoken name — the game's own French terms ride the
 *  translations (Petit, Excuse), the rest localises. */
export function tarotCardName(card) {
  if (card === 0) return t('games.tarot_card_excuse');
  if (card <= 21) {
    const base = t('games.tarot_card_trump', card);
    return card === 1 ? `${base} — ${t('games.tarot_card_petit')}` : base;
  }
  const ranks = t('games.tarot_ranks').split('|');
  const suits = t('games.tarot_suits').split('|');
  return t('games.tarot_card_suit', ranks[tarotRank(card) - 1], suits[tarotSuit(card)]);
}

/** A tarot cell's accessible name: the card, where it sits, and
 *  whether it can be played right now. */
export function tarotCellAriaLabel(key, view) {
  return tarotCellAriaLabelFor(key, view, tarotPlayableCards(view));
}

/** tarotCellAriaLabel with the playable surface named by the
 *  caller — the group pane's cells are named against its own
 *  legal surface, not the solo session's. */
export function tarotCellAriaLabelFor(key, view, playable) {
  let card, source;
  if (key.startsWith('s')) {
    const st = view.stacks.w[Number(key.slice(1))];
    card = st[st.length - 1];
    source = t('games.tarot_on_stack', Number(key.slice(1)) + 1, st.length);
  } else {
    card = Number(key.slice(1));
    source = t('games.tarot_in_hand');
  }
  let label = `${tarotCardName(card)} — ${source}`;
  if (playable.has(card)) label += `, ${t('games.tarot_playable')}`;
  return label;
}

// ── Tarot cards, drawn ─────────────────────────────────────────
// Programmatic faces in the board's Bauhaus tones: the four
// honours as flat figures on a suit band with their letter
// large, trumps as two-headed cards — the deck builder's
// numerals on all four corners, a midline, and a seeded
// geometric image mirrored between the halves — and the
// Excuse a yellow field with a black star. No images, no
// glyph fonts — shapes only, so the honours read by
// silhouette AND by letter at hand size. The suit symbols,
// the 1–10 pip layouts and the trump numerals are not
// invented here: they are Antoine's deck-builder designs,
// ported below.

const TAROT_SUIT_FILL = [BG_BLACK, BG_RED, BG_RED, BG_BLACK]; // spades, hearts, diamonds, clubs

// The four suit outlines from the deck builder
// (~/workspace/deck-builder, pipeline/layout_params.py — hearts
// and diamonds are the card-parameter-tuner v16 outlines, clubs
// and spades the v14 ones), normalized the way its SVG renderer
// normalizes them: the outline's bounds centre sits at the
// origin and its largest dimension spans ±1, so a glyph placed
// at scale s has the same footprint whichever the suit. Path
// data generated from the deck builder's own segment functions;
// do not hand-edit — regenerate from the source if it changes.
const TAROT_SUIT_PATHS = [
  // spades
  'M 0 -0.997 C 0.061 -0.755, 0.332 -0.583, 0.582 -0.391 C 0.871 -0.169, 1 -0.045, 1 0.237 C 1 0.52, 0.774 0.766, 0.495 0.766 C 0.258 0.766, 0.136 0.656, 0.068 0.588 C 0.065 0.727, 0.144 0.887, 0.196 0.997 C 0.13 0.978, 0.059 0.971, 0 0.971 C -0.059 0.971, -0.13 0.978, -0.196 0.997 C -0.144 0.887, -0.065 0.727, -0.068 0.588 C -0.136 0.656, -0.258 0.766, -0.495 0.766 C -0.774 0.766, -1 0.52, -1 0.237 C -1 -0.045, -0.871 -0.169, -0.582 -0.391 C -0.332 -0.583, -0.061 -0.755, 0 -0.997 Z',
  // hearts
  'M 0 -0.614 C 0.117 -0.764, 0.262 -0.873, 0.499 -0.873 C 0.737 -0.873, 1 -0.651, 1 -0.358 C 1 -0.214, 0.994 -0.158, 0.871 0.031 C 0.777 0.176, 0.559 0.31, 0.506 0.363 C 0.44 0.43, 0.068 0.679, 0 0.873 C -0.068 0.679, -0.44 0.43, -0.506 0.363 C -0.559 0.31, -0.777 0.176, -0.871 0.031 C -0.994 -0.158, -1 -0.214, -1 -0.358 C -1 -0.651, -0.737 -0.873, -0.499 -0.873 C -0.262 -0.873, -0.117 -0.764, 0 -0.614 Z',
  // diamonds
  'M 0 -1 C 0.128 -0.819, 0.212 -0.671, 0.382 -0.49 C 0.545 -0.316, 0.732 -0.174, 1 0 C 0.732 0.174, 0.545 0.316, 0.382 0.49 C 0.212 0.671, 0.128 0.819, 0 1 C -0.128 0.819, -0.212 0.671, -0.382 0.49 C -0.545 0.316, -0.732 0.174, -1 0 C -0.732 -0.174, -0.545 -0.316, -0.382 -0.49 C -0.212 -0.671, -0.128 -0.819, 0 -1 Z',
  // clubs
  'M 0 -0.943 C 0.182 -0.943, 0.325 -0.821, 0.325 -0.604 C 0.325 -0.379, 0.066 -0.285, 0.048 0.029 C 0.295 0.029, 0.455 -0.248, 0.674 -0.248 C 0.876 -0.248, 1 -0.105, 1 0.077 C 1 0.26, 0.876 0.403, 0.674 0.403 C 0.45 0.403, 0.287 0.125, 0.035 0.125 C 0.032 0.406, 0.122 0.729, 0.208 0.943 C 0.137 0.923, 0.062 0.915, 0 0.915 C -0.062 0.915, -0.137 0.923, -0.208 0.943 C -0.122 0.729, -0.032 0.406, -0.035 0.125 C -0.287 0.125, -0.45 0.403, -0.674 0.403 C -0.876 0.403, -1 0.26, -1 0.077 C -1 -0.105, -0.876 -0.248, -0.674 -0.248 C -0.455 -0.248, -0.295 0.029, -0.048 0.029 C -0.066 -0.285, -0.325 -0.379, -0.325 -0.604 C -0.325 -0.821, -0.182 -0.943, 0 -0.943 Z',
];

// The trump numerals are Antoine's deck-builder designs too
// (~/workspace/deck-builder, pipeline/trump_numerals.py over
// assets/trump_numerals/: the Catel & Farcy set — 1, 2, 5, 8,
// 10, 11, 14, 15, 17, 19, 21 traced, the rest composed from
// digit glyphs). Each entry is the glyph's box on the shared
// 1000-unit cap scale plus its even-odd paths, translates baked
// in, coordinates at 1 decimal — generated from the deck
// builder's own loader; do not hand-edit. Sampled against the
// source outlines flattened with the deck builder's flattener,
// the port's worst point deviation is 0.071 units on the cap
// scale (tolerance 0.5).
const TAROT_TRUMP_NUMERALS = [
  null,
  [343.9, 1000, ['M 165.1 1.2 C 153.1 3.3, 148.7 8, 145.1 22.5 C 144 27.2, 141.3 34.4, 139.1 38.5 C 136.8 42.6, 133.9 49.8, 132.5 54.5 C 130.9 59.9, 128.2 65.2, 125.3 69 C 119.8 75.9, 112.4 87.7, 104.5 102.1 C 93.9 121.5, 86 134.3, 81.6 139.6 C 72 151.1, 69 155.2, 65.1 162.8 C 62.9 167.2, 59.8 171.8, 58.3 173.2 C 53 178, 16.6 223.2, 2.7 242.2 C -2.4 249.3, 0.3 264.3, 7.5 268 C 12.1 270.4, 19.2 268.4, 24.7 263 C 37.5 250.5, 67.9 216.3, 77.3 203.5 C 82.7 196.2, 97.4 183.5, 100.4 183.5 C 104.2 183.5, 106 189.2, 105 197.8 C 103.6 209.9, 104 233.9, 105.7 244 C 106.5 248.8, 106.8 254.1, 106.5 255.7 C 106.1 257.2, 105.5 295.6, 105.1 341 C 104.8 386.3, 104.2 453.2, 103.7 489.7 C 103.2 526.1, 102.8 626.7, 102.7 713.2 C 102.5 930.5, 102 938.4, 88 956.2 C 79.9 966.6, 67.7 973.9, 51.6 978.1 C 33.6 982.9, 28.6 992.2, 41.8 996.2 C 47 997.8, 91.3 998.8, 148.2 998.4 C 174.6 998.3, 204.2 998.4, 213.8 998.8 C 223.5 999.1, 237.2 999.3, 244.2 999.2 C 251.2 999.1, 274.2 999, 295.2 998.9 C 336.5 998.6, 340.1 998.1, 342.9 992 C 345.9 985.4, 338.5 980.5, 316.8 974.8 C 287.7 967.2, 263.7 951.2, 259.5 936.6 C 256.4 925.9, 255.7 881.5, 256.5 750.3 C 258.4 457.4, 259 387.8, 260.1 292.9 C 261 216, 260.9 189.9, 259.9 185.1 C 258.8 180.2, 258.8 176.2, 259.9 168 C 262.4 149.5, 262.1 15, 259.6 10 C 257.1 5.2, 252 2.5, 244.5 1.8 C 232.9 0.8, 170.5 0.3, 165.1 1.2']], // 1
  [498.4, 1039.1, ['M 228.9 1.6 C 207.9 2.5, 200.9 3.4, 185.2 7.6 C 155.8 15.3, 116.5 31.7, 97.1 44.3 C 84 52.8, 48.3 84.8, 41.8 94 C 39.1 97.8, 34.4 104.3, 31.1 108.6 C 23.8 118.5, 16.9 132.3, 8.9 153.1 C 2.7 169.2, 2.6 170, 1.9 193.2 C 0.9 229.5, 8.4 266.6, 21.6 290.4 C 34.6 313.8, 65.3 345, 78.9 348.6 C 82.3 349.6, 91.3 352.1, 98.8 354.3 C 112 358.2, 113 358.2, 134.7 356.6 C 168.9 354.1, 188.1 345, 214.1 318.9 C 235.9 297, 241.5 281.4, 240.3 246.5 C 239.5 225.4, 239.4 224.9, 233.3 212.2 C 229.9 205, 224.1 195.8, 220.5 191.6 C 216.8 187.4, 212.7 182.2, 211.3 180 C 207.4 174.1, 187.3 161.6, 177.8 159.2 C 165.6 156.1, 131.3 156.4, 119.3 159.7 C 105.5 163.5, 92.5 172.4, 83.1 184.4 C 56.9 217.9, 52 251.8, 68.1 289.4 C 74.3 303.9, 74.6 306.2, 70.2 306.2 C 66 306.2, 53.8 293.6, 47 282.1 C 31.7 256.6, 23.8 214.2, 30.2 192.1 C 31.5 187.4, 33.4 179, 34.4 173.4 C 39 147.2, 76.2 94.3, 100.8 78.9 C 103.4 77.2, 107.8 74, 110.6 71.5 C 113.4 69.2, 119.4 65.3, 123.9 63.1 C 128.4 60.8, 133.6 57.7, 135.6 56.2 C 141.3 51.7, 178.1 37.9, 189.7 35.9 C 195.7 34.8, 208 34.3, 217.8 34.7 C 234.3 35.3, 235.9 35.7, 250 42.1 C 258.2 45.9, 266.3 50, 268.1 51.4 C 282 62, 289.1 68.7, 294.5 76.5 C 298 81.5, 302.9 88.7, 305.6 92.4 C 311.6 101, 318.7 117.9, 325.6 139.8 C 333.1 164, 332.7 161.6, 334.9 196.1 C 338.4 249.3, 336.2 295, 328.9 319.8 C 327.7 323.9, 325.3 336.3, 323.5 347.3 C 321.8 358.3, 318.9 370, 317.3 373.2 C 315.6 376.4, 313.1 383.6, 311.7 389.2 C 308 403.8, 295.9 439.6, 292.4 446.5 C 290.7 449.8, 288.2 456.6, 286.7 461.8 C 285.3 466.9, 281.4 475.7, 278.2 481.2 C 275 486.8, 269.3 496.7, 265.6 503.1 C 261.9 509.6, 257.2 517.3, 255.1 520.3 C 253 523.3, 246.7 532.5, 241.2 540.6 C 230.5 556.5, 221 569.4, 213 579.1 C 210.2 582.4, 203.5 590.6, 198.1 597.2 C 177.7 622.2, 170.7 630.5, 155.5 647.6 C 146.9 657.3, 135.6 670.3, 130.5 676.6 C 125.3 682.8, 116.2 693.4, 110.2 700 C 97.5 714, 89.7 723.5, 84.4 731.2 C 82.3 734.3, 77.7 740, 74.2 744 C 68.1 750.9, 56.2 770.2, 48.4 785.9 C 46.5 789.8, 42.6 796.8, 39.7 801.6 C 33.4 811.9, 17 859.1, 12.6 879.6 C 3.4 921.8, -3 1008.1, 1.7 1025.6 C 4.2 1034.7, 9.4 1039.1, 17.7 1039.1 C 30 1039.1, 33 1034.9, 37.6 1011.7 C 41.3 992.8, 50.6 980.5, 68.8 970.6 C 81.8 963.5, 82.3 963.3, 98.4 962.8 C 111.7 962.4, 116.7 962.9, 124.2 965.4 C 144.2 972, 158.4 978.1, 167.7 984.2 C 179.6 991.9, 186.8 995, 197.9 997 C 207 998.7, 249.2 1012.8, 265 1019.4 C 270.2 1021.6, 281.1 1024.5, 289.1 1025.9 C 297.2 1027.3, 306.4 1029.8, 309.6 1031.4 C 321.9 1037.7, 366.8 1035, 390 1026.6 C 397.6 1023.8, 406.9 1020.5, 410.6 1019.2 C 414.4 1017.9, 420.3 1014.5, 423.9 1011.6 C 427.5 1008.7, 435.2 1003.1, 441 999.1 C 457.9 987.6, 467.7 975.6, 473.2 959.6 C 475.8 952.2, 479.7 941.2, 481.8 935.2 C 484.1 928.8, 486.1 919, 486.7 911 C 487.2 903.7, 488.4 894.3, 489.3 890.2 C 491 882.5, 488.3 868.3, 481.7 850.8 C 473 827.7, 469.8 820.5, 464 811.6 C 457 800.9, 453.4 797.9, 449.3 799.4 C 445.2 801, 444.8 807.3, 447.7 824.3 C 452.2 850.5, 448.8 865, 434.9 878.3 C 416.1 896.3, 386.9 902.4, 363.6 893.2 C 357.8 890.9, 349.8 888.3, 345.8 887.4 C 339.4 886, 327.1 880.8, 294.5 865.6 C 271.6 855, 251.5 848.6, 235.4 846.9 C 226.7 845.9, 215.5 844.1, 210.7 842.7 C 198 839.2, 159.3 841.9, 141.4 847.4 C 134.5 849.5, 124.9 852.4, 120.1 853.8 C 115 855.2, 107.4 859.1, 102.1 863.1 C 97.1 866.8, 90.8 871, 88.2 872.3 C 79.8 876.6, 63.7 895.5, 55.5 910.8 C 44.2 931.6, 41.7 935.1, 37.9 935.6 C 31.6 936.6, 31.5 927.8, 37.6 891.4 C 41.5 867.6, 57 828.3, 67.9 814.1 C 71.5 809.3, 76.3 802.7, 78.5 799.2 C 84.3 790, 136.7 737.8, 148.3 729.7 C 153.8 725.8, 162.9 719.2, 168.5 715 C 174.2 710.9, 185.8 702.7, 194.5 696.9 C 203.1 691.1, 211.2 685.2, 212.3 683.8 C 213.5 682.4, 220.1 677.9, 226.9 673.8 C 233.7 669.8, 244.2 662.1, 250.1 656.7 C 256.1 651.4, 264.9 644, 269.9 640.4 C 274.9 636.8, 287.8 625.1, 298.7 614.4 C 309.6 603.7, 320.9 593.5, 323.8 591.6 C 326.7 589.8, 337.4 579.1, 347.5 568 C 357.6 556.8, 373 540.6, 381.8 532 C 390.5 523.4, 401 512.2, 405.1 507 C 409.1 501.9, 416.3 492.8, 421 486.8 C 425.7 480.8, 431.5 472.3, 433.8 468 C 436.1 463.7, 440.1 457.8, 442.6 454.8 C 445.2 451.9, 448.3 446.9, 449.6 443.9 C 450.8 440.8, 453.9 435.1, 456.4 431.1 C 458.9 427.1, 462.7 419.1, 464.8 413.1 C 468.8 401.7, 476.3 383.1, 481.2 372.7 C 482.8 369.2, 484.6 363.2, 485.2 359.4 C 485.8 355.5, 487.6 346.7, 489.2 339.8 C 493.1 323.1, 498.4 280.7, 498.4 266.7 C 498.3 236.7, 488.4 193.4, 474.2 160.9 C 471 153.6, 466.5 142.3, 464.2 135.8 C 461.9 129.2, 457.9 121.1, 455.3 117.8 C 452.7 114.5, 448.9 108.9, 446.9 105.5 C 435.8 86.8, 389.4 48.5, 356.2 30.5 C 345.5 24.7, 336 19.4, 335.2 18.7 C 331.6 16, 300.5 7.8, 293.7 7.8 C 289.7 7.8, 282.6 6.5, 278 4.9 C 266.4 1, 258 0.4, 228.9 1.6']], // 2
  [528, 1000, ['M 319.1 0 C 408.1 0, 481 32, 511.3 92 C 529.5 129.9, 531.6 177.9, 523.5 234.9 C 501.2 314.8, 445.6 397.8, 374.7 441.8 C 438.5 467.8, 489.1 523.7, 505.3 601.7 C 515.4 651.7, 513.4 723.6, 498.2 793.6 C 467.8 907.6, 381.8 983.5, 270.5 999.5 C 185.5 1003.5, 104.5 983.5, 47.8 919.6 C 10.4 876.6, -4.8 823.6, 1.3 781.6 C 9.4 717.6, 58 651.7, 139.9 641.7 C 197.6 641.7, 242.1 679.7, 242.1 733.6 C 242.1 787.6, 197.6 825.6, 139.9 825.6 C 109.6 825.6, 83.3 815.6, 66.1 799.6 C 47.8 821.6, 45.8 854.6, 68.1 891.6 C 101.5 939.5, 172.3 961.5, 236.1 957.5 C 303.9 951.5, 339.3 904.6, 339.3 819.6 C 339.3 719.6, 339.3 619.7, 339.3 529.7 C 339.3 487.8, 300.8 459.8, 217.9 441.8 C 286.7 427.8, 341.3 391.8, 362.6 329.8 C 369.7 287.9, 369.7 214.9, 369.7 159.9 C 369.7 98, 331.2 40, 260.4 30 C 185.5 24, 114.6 70, 80.2 149.9 C 92.4 123.9, 118.7 115.9, 149 118.9 C 209.8 123.9, 246.2 161.9, 246.2 211.9 C 246.2 263.9, 202.7 299.9, 147 299.9 C 91.4 299.9, 49.9 265.9, 47.8 213.9 C 45.8 159.9, 64 98, 124.8 52 C 182.4 8, 246.2 0, 319.1 0 Z']], // 3
  [555.2, 1000, ['M 257.4 1.9 L 227.5 2.8 223.2 7.2 C 219.1 11.3, 218.9 12.2, 219.2 24.3 C 219.4 31.3, 218.6 42, 217.3 48 C 216.1 54, 214.4 64.2, 213.4 70.6 C 212.5 77, 210.4 89.6, 208.7 98.6 C 207 107.6, 204.6 123.2, 203.3 133.1 C 202.1 143.1, 199.3 158.9, 197.2 168.2 C 195.1 177.5, 192.6 189.6, 191.6 195.2 C 190.6 200.8, 188.2 211.3, 186.2 218.6 C 184.1 225.8, 181.7 237.8, 180.8 245.1 C 179.8 252.3, 177 265.3, 174.6 273.9 C 172.1 282.4, 168.3 296.8, 166 305.8 C 155.6 347.4, 151.2 363.7, 146.7 377.4 C 133.7 417.8, 129.4 431.9, 127.9 439.2 C 127 443.7, 122.7 456.6, 118.3 468.1 C 114 479.5, 108.4 494.9, 106 502.2 C 103.7 509.6, 100.2 518.4, 98.4 521.7 C 96.5 525, 93.7 531.6, 92 536.3 C 80.5 569.4, 76.3 580.2, 72.6 587.4 C 64.7 602.8, 56.4 622.9, 54 632.4 C 52.6 637.6, 40 665.3, 25.8 693.9 C 11.6 722.5, 0 747.8, 0 750.1 C 0 755.1, 5.8 760, 14.5 762.3 C 18.9 763.5, 41.8 763.7, 90.2 762.9 C 249.8 760.5, 240.9 759.9, 244.5 772.9 C 249 788.9, 245.6 929.5, 240.6 938.5 C 236.7 945.4, 215 962.9, 207 965.5 C 202.4 967, 194.9 969.9, 190.3 972 C 185.7 974, 175.2 977.1, 166.9 978.9 C 151.6 982.3, 146.4 984.9, 146.4 989.6 C 146.4 997.5, 162.6 1000.9, 189.8 998.6 C 200.4 997.8, 212.2 997.9, 222.4 999 C 231.2 999.9, 239.1 1000.2, 239.9 999.7 C 240.8 999.1, 294.8 998.5, 359.9 998.2 C 470.3 997.7, 478.6 997.5, 481.4 995 C 489.2 987.9, 482.3 981.7, 462.9 978.1 C 438.9 973.7, 418.2 963.5, 404.3 949.1 L 393.9 938.3 394.2 859.2 C 394.3 815.7, 395.1 777.5, 395.9 774.2 C 399.3 760.6, 407.9 758.9, 480.5 758.1 L 539.6 757.4 544.1 753.2 C 552.5 745.2, 552.6 744.5, 552.7 697.5 C 552.8 673.5, 553.6 645.5, 554.5 635.3 C 556.9 608.7, 553.6 595.2, 545.5 597.7 C 541.2 599.1, 528.9 622.7, 525.8 635.4 C 523.7 644, 521.6 648.3, 516.2 654.9 C 512.3 659.5, 508.2 665.6, 506.9 668.5 C 501.6 680.8, 475.7 704.9, 458.2 713.7 C 447.8 719, 423.1 726, 410.2 727.3 C 393.3 729.1, 394.9 746.4, 394.9 559.1 C 394.9 469.9, 395.1 360.6, 395.4 316.3 C 396 227.8, 396 227.9, 387 227.9 C 383.6 227.9, 381.9 230.6, 371 253.2 C 364.3 267.1, 357.8 281, 356.6 284 C 353.6 291.7, 327.3 343.1, 324 347.9 C 322.5 350, 320.4 354.6, 319.3 358 C 318.3 361.4, 310 377.5, 300.9 393.8 C 291.8 410.1, 281.9 428.3, 278.9 434.3 C 275.8 440.3, 271.9 447.3, 270.1 449.9 C 265.4 456.5, 255 473.5, 250.6 481.8 L 246.9 488.8 246.1 607.2 C 245.3 731.9, 245.4 730.4, 238.3 734.2 C 233.7 736.6, 181.1 737.9, 159.7 736 C 147.6 735, 137.9 735, 132.4 735.9 C 120.8 737.9, 50.1 738.5, 48.2 736.6 C 45.6 734, 46.6 728.3, 50.4 723.8 C 52.4 721.3, 56.6 715.5, 59.7 710.8 C 62.8 706.1, 73.4 691.7, 83.3 678.9 C 93.3 666, 104 651.5, 107.2 646.6 C 148.2 583.1, 158.2 567.2, 174.2 540.2 C 180.9 529.1, 190.5 513.4, 195.6 505.4 C 200.7 497.4, 207.6 486.5, 210.9 481.2 C 218.7 469, 222.1 462.9, 237.5 433.5 C 244.5 420.2, 253.6 403.4, 257.7 396.1 C 266.9 380, 288.9 335.9, 293.1 325.3 C 294.8 321, 297.9 314.3, 299.9 310.5 C 303.7 303.4, 315.3 278.1, 327 251.3 C 330.6 243.1, 335.6 231.9, 338.1 226.4 C 340.6 220.8, 343.9 212.4, 345.6 207.7 C 347.2 202.9, 351.8 191.7, 355.9 182.7 C 362.5 168, 372.4 141.5, 382.4 111.9 C 388.4 94.2, 396.4 72.2, 401.9 58.9 C 416 24.3, 416 8.8, 402.1 3.4 C 397.2 1.5, 301.3 0.5, 257.4 1.9']], // 4
  [493.8, 1037.5, ['M 124.3 1.6 C 121.8 2.4, 117.3 5.4, 114.2 8.3 C 111.1 11.3, 106.5 14.8, 103.8 16.1 C 101.2 17.4, 94.5 21.8, 89 25.9 C 83.5 30, 75.4 35.9, 71.1 39.1 C 15.1 80.1, 11.7 83.2, 9.5 94.4 C 8.6 98.8, 7.5 130.1, 7.1 164.1 C 6.7 198, 5.7 232.8, 4.9 241.4 C 4.1 250, 3 284.1, 2.5 317.2 C 2 350.3, 1.1 390, 0.6 405.5 C -0.7 444.9, 0.7 447.9, 27.2 461.2 C 52.9 474.2, 58.5 472.8, 69.1 451.1 C 77.8 433.3, 94.5 413.9, 108.7 405.3 C 136 388.6, 146.2 382.8, 148.4 382.8 C 149.7 382.8, 155 380.8, 160.2 378.4 C 185.8 366.3, 218.2 366.1, 241.6 377.8 C 248.5 381.3, 255.1 385.3, 256.3 386.8 C 257.5 388.3, 261.3 391.2, 264.7 393.4 C 274.6 399.6, 286 411.1, 289.8 418.7 C 291.8 422.6, 295.9 430.4, 298.9 435.9 C 302 441.5, 305.9 452.1, 307.8 459.4 C 309.6 466.7, 312.7 477.9, 314.8 484.4 C 317.7 493.7, 318.7 501.2, 319.5 521.1 C 320.1 534.8, 321.2 554.9, 322.1 565.6 C 322.9 576.4, 324 640.4, 324.4 707.8 C 325.2 825.2, 325.1 832, 321.9 864.8 C 319.7 887.3, 317.5 902.1, 315.5 907.6 C 313.9 912.1, 312.5 917.9, 312.5 920.4 C 312.5 922.9, 310.4 931.5, 307.8 939.4 C 299.9 964.2, 284.9 982.7, 261.1 997.5 C 247.6 1005.8, 219.7 1010.5, 198.3 1008 C 189.7 1007, 177.5 1006.2, 171.2 1006.2 C 156.6 1006.2, 145.1 1002.7, 127.2 992.7 C 119.5 988.4, 110.1 983.3, 106.2 981.5 C 95.9 976.6, 79.8 964.5, 71.2 955.1 C 59.5 942.4, 44.3 910.6, 41.4 893 C 40.9 889.5, 39.1 882.2, 37.4 876.8 C 34.1 866.1, 33.4 849.6, 35.9 843 C 38.6 836, 42.3 838.8, 47.4 851.6 C 52.7 864.7, 71 884.5, 83.5 890.6 C 102.9 900, 141.8 898.7, 163.2 887.9 C 177.3 880.8, 198.5 856.8, 205.6 839.9 C 209.2 831.1, 210.2 799.4, 207.1 787.5 C 202.1 767.8, 182.2 743.4, 161.1 731 C 141.5 719.5, 105.2 717, 84.4 725.7 C 78.8 728, 71.3 731, 67.6 732.3 C 63 734, 57.1 738.8, 47.1 749.2 C 27.2 770, 19.2 784.7, 14.3 809.4 C 13.3 814.1, 11.4 821.8, 10.1 826.6 C 3 851.3, 15.4 900.8, 40.4 946.8 C 49.9 964.4, 71.7 988.8, 82.8 994.5 C 85.8 996, 89.3 998.2, 90.6 999.3 C 95.8 1003.7, 128.3 1019.4, 144.5 1025.2 C 174.3 1035.8, 210.8 1039.5, 236.8 1034.7 C 246.2 1032.9, 257.4 1031, 261.7 1030.4 C 277.1 1028.3, 313.5 1012.6, 334.7 998.9 C 365.6 979, 417.6 924.9, 432.2 897.7 C 434.5 893.4, 437.7 887.9, 439.3 885.6 C 441 883.2, 444 876.4, 446.1 870.3 C 448.1 864.3, 451.2 857.3, 453 854.9 C 465 838.1, 480.3 786.1, 488 736.7 C 495.1 690.5, 495.3 655.5, 488.8 615.6 C 482.1 574.6, 477.2 550.9, 472.9 538.3 C 470.8 532.3, 468.6 524.2, 467.9 520.4 C 466.9 513.7, 462.3 504.2, 445.8 474.2 C 430.1 445.6, 425.1 439.1, 402.8 417.2 C 378.6 393.6, 374 389.4, 368.6 386.7 C 365.7 385.2, 361.2 382, 358.6 379.6 C 356 377.2, 350.4 373.8, 346 372.1 C 341.7 370.4, 333.6 366.6, 328.1 363.6 C 317.5 357.8, 298 350.9, 276.2 345.1 C 264.6 342, 259.4 341.7, 225 341.7 L 186.7 341.7 160.9 350 C 119.2 363.4, 87.2 382.6, 69.5 404.8 C 64.8 410.6, 60.2 415.9, 59.4 416.4 C 58.5 417, 55 421.2, 51.6 425.8 C 44.2 435.7, 39.7 437.8, 35.8 433 C 32.5 429, 33 339, 36.7 282 C 39.7 235.4, 41.2 201.1, 41.3 180.2 C 41.4 156.3, 45.9 150.9, 57.3 161 C 68.8 171.1, 114.1 190.7, 134.4 194.4 C 141.7 195.7, 157.7 198.6, 169.9 200.9 C 193.5 205.2, 196.4 205.2, 216.5 200 C 222.5 198.5, 233.1 196.7, 239.9 196.1 C 281.3 192.6, 325.4 168.2, 364.5 127.5 C 370.4 121.4, 379.5 111.8, 384.9 106.2 C 391.9 99, 395.6 93.4, 398.1 86.7 C 400.1 81.6, 404.8 72.8, 408.6 67.2 C 414.7 58.3, 418.9 49.6, 429.2 24.7 C 432.1 18, 431 11.7, 426.6 9.4 C 421.3 6.6, 413.9 11.2, 400.7 25.6 C 388.9 38.6, 385 41.4, 361.1 55.2 C 336.6 69.3, 304.1 77.8, 282 75.9 C 248.2 72.9, 191.8 53.3, 180.5 40.6 C 178.8 38.7, 173.8 34.5, 169.5 31.3 C 165.2 28.1, 156.4 20.2, 150 13.7 C 137.7 1.3, 132.9 -1, 124.3 1.6']], // 5
  [551.3, 1000, ['M 300.1 1.2 C 265.1 3.9, 222.6 12, 190.1 30.2 C 157.6 48.4, 129.3 76, 105.1 110.3 C 80.9 144.5, 60.6 190.3, 45.1 235.4 C 29.6 280.4, 19.6 331.2, 12.1 380.5 C 4.6 429.7, -0.9 473.8, 0.1 530.6 C 1.1 587.3, 5.6 664, 18.1 720.7 C 30.6 777.4, 48.9 828.3, 75.1 870.8 C 101.3 913.3, 141.8 954.4, 175.1 975.9 C 208.4 997.4, 238.4 1000.7, 275.1 999.9 C 311.8 999.1, 356.3 992.4, 395.1 970.9 C 433.9 949.4, 482.9 898.3, 508.1 870.8 C 533.3 843.3, 539.1 832.5, 546.1 805.8 C 553.1 779, 551.4 750.7, 550.1 710.7 C 548.8 670.7, 553.9 605.6, 538.1 565.6 C 522.3 525.6, 486.4 495.8, 455.1 470.5 C 423.8 445.2, 383.4 422.5, 350.1 413.5 C 316.8 404.5, 278.8 411.5, 255.1 416.5 C 231.4 421.5, 223.8 434.5, 208.1 443.5 C 200.1 443.2, 187.8 466.3, 184.1 442.5 C 180.4 418.7, 184.4 346.6, 186.1 300.4 C 187.8 254.2, 187.6 203.6, 194.1 165.3 C 200.6 127, 209.9 93.8, 225.1 70.2 C 240.3 46.7, 260.9 31.7, 285.1 24.2 C 309.3 16.7, 344.3 16.2, 370.1 25.2 C 395.9 34.2, 416.8 60.5, 440.1 78.3 C 448.8 104, 471.9 147.6, 466.1 155.3 C 460.3 163, 428.6 128.1, 405.1 124.3 C 381.6 120.5, 343.4 118.8, 325.1 132.3 C 306.8 145.8, 296.8 180.6, 295.1 205.3 C 293.4 230.1, 300.1 263.7, 315.1 280.4 C 330.1 297.1, 360.1 308.7, 385.1 305.4 C 410.1 302.1, 447.3 281.2, 465.1 260.4 C 482.9 239.6, 490.4 208.6, 492.1 180.3 C 493.8 152, 490.4 118, 475.1 90.3 C 459.8 62.5, 429.3 29, 400.1 14.2 C 370.9 -0.6, 335.1 -1.5, 300.1 1.2 Z M 292.1 438.5 C 272.1 439.5, 233.4 441.5, 215.1 458.5 C 196.8 475.5, 189.1 501.8, 182.1 540.6 C 175.1 579.3, 174.8 645.6, 173.1 690.7 C 171.4 735.7, 168.9 770.7, 172.1 810.8 C 175.3 850.8, 174.8 902.5, 192.1 930.8 C 209.4 959.2, 250.6 979.2, 276.1 980.9 C 301.6 982.6, 329.4 970.9, 345.1 940.9 C 360.8 910.8, 365.3 850.8, 370.1 800.8 C 374.9 750.7, 374.1 688.2, 374.1 640.6 C 374.1 593.1, 376.6 546.9, 370.1 515.6 C 363.6 484.2, 348.1 465.3, 335.1 452.5 C 322.1 439.7, 312.1 437.5, 292.1 438.5 Z']], // 6
  [447.8, 1000, ['M 330.3 1.8 C 326.4 2.1, 254.9 3, 171.5 3.8 C 14.6 5.2, 11.3 5.4, 5.5 11.8 C 1.3 16.5, 0.3 38.6, 0.1 137.6 C -0.2 227.4, 0 229.4, 7.4 231.3 C 16.1 233.5, 22.1 223.7, 22.1 207.1 C 22.1 201.7, 23.4 196.2, 25.7 191.3 C 30 182.4, 43.8 162.7, 45.7 162.7 C 46.4 162.7, 51.5 159.6, 57 155.8 C 75.2 143.4, 92.9 140.9, 136.9 144.6 C 216.5 151.2, 250.4 152.3, 264.2 148.6 C 270.4 147, 282.6 141.9, 306.1 131.3 C 313.6 127.9, 330.6 113.4, 346.6 96.8 C 377.8 64.2, 391.9 51.1, 395.6 51.1 C 401.5 51.1, 400.5 58.1, 393.2 68.4 C 389.8 73.1, 385 80.4, 382.6 84.6 C 380.2 88.8, 375.9 95.2, 373 98.7 C 370.1 102.2, 366 108.3, 364 112.3 C 360.1 119.6, 350.1 135.7, 342.7 146.5 C 340.4 149.8, 333.6 160.6, 327.6 170.6 C 283.5 243.4, 281.6 246.8, 258.3 291.6 C 251.8 304.2, 241.8 323.3, 236.2 334.1 C 224.2 357.2, 210.1 387.6, 194.8 423.7 C 188.8 438, 179.7 458.9, 174.7 470.1 C 169.7 481.3, 164.3 494.4, 162.9 499.2 C 161.4 503.9, 158.9 510, 157.2 512.6 C 155.6 515.2, 152.6 524.2, 150.4 532.6 C 148.2 540.9, 144.7 551.2, 142.6 555.3 C 140.5 559.5, 138.3 565.3, 137.8 568.4 C 137.2 571.4, 133.9 582, 130.6 591.9 C 120.7 621.2, 113.8 645.2, 111 660.2 C 109.6 668, 106.4 680.7, 103.9 688.5 C 101.5 696.4, 98 708.8, 96.2 716.2 C 94.3 723.5, 91.5 734.8, 89.8 741.3 C 83.4 766.9, 75.6 800.8, 74 810.5 C 73 816.1, 70.9 825.3, 69.2 830.9 C 65.8 842.6, 60.1 872.8, 51 926.9 C 49.6 935.1, 47.8 945.3, 47.1 949.6 C 46.3 954, 46 959.3, 46.5 961.4 C 46.9 963.6, 45.9 970.9, 44.1 977.7 C 37.9 1001.4, 38.1 1001.5, 93.4 998.4 C 117.3 997.1, 153.8 996, 174.5 996 C 226.4 996, 228.1 995.2, 228.1 970.9 C 228.1 962.6, 229.1 947.7, 230.3 937.8 C 231.6 927.9, 233.4 909.9, 234.3 897.8 C 235.3 885.7, 236.7 871.5, 237.5 866.3 C 238.4 861.1, 239.7 845.1, 240.6 830.8 C 242.1 804.6, 243.7 789.3, 247.9 758.6 C 249.2 749.5, 250.9 735.7, 251.8 728 C 253.6 711.3, 258.7 680.3, 261.9 665.8 C 263.2 660.2, 264.9 646.8, 265.9 636 C 266.8 625.2, 269.9 605.7, 272.8 592.7 C 275.7 579.8, 278.6 564.5, 279.1 558.9 C 279.7 553.3, 281.8 542.7, 283.9 535.3 C 285.9 528, 289.4 511.4, 291.7 498.4 C 293.9 485.4, 297.1 470.2, 298.8 464.6 C 300.5 459, 302.9 449.4, 304.1 443.4 C 307.6 425.8, 322.3 368.8, 324.9 362.6 C 326.3 359.4, 328.1 352.7, 328.9 347.6 C 329.7 342.4, 332.5 332.9, 335 326.3 C 340 313.2, 345.6 294.8, 352.2 269.6 C 356.3 254, 366.2 224.4, 378.5 191 C 381.5 182.8, 385.7 170.1, 387.8 162.7 C 389.9 155.3, 393.4 145.8, 395.6 141.5 C 397.8 137.2, 401.2 128.7, 403.3 122.6 C 408.9 106, 414.5 92.4, 421.2 79.4 C 424.6 72.9, 428.2 64.8, 429.3 61.4 C 430.4 58.1, 434.7 48.5, 438.9 40.2 C 448.8 20.6, 450 13.4, 444.5 7.9 C 440.1 3.6, 439 3.4, 411.2 2.9 C 402.6 2.7, 382.4 2.3, 366.4 1.9 C 350.4 1.5, 334.1 1.4, 330.3 1.8']], // 7
  [584.4, 1026.6, ['M 246.9 2.6 C 237.8 3.9, 225.9 6.6, 220.3 8.6 C 214.7 10.6, 207 13.3, 203.1 14.6 C 158.2 29.2, 124.5 50.8, 86.6 89.4 C 51.3 125.3, 38.1 150.1, 26.3 203.1 C 21 226.8, 20.2 284.4, 24.8 299.9 C 26.5 305.6, 29.1 315.1, 30.4 321.1 C 34.3 338.1, 48.4 366.9, 60.4 382.4 C 62.8 385.6, 67.3 391.9, 70.3 396.4 C 80.5 411.6, 96 429.3, 104.6 435.4 C 109.3 438.7, 116 444, 119.5 447.1 C 126.3 453.3, 167.2 475, 181.1 479.9 C 200.6 486.7, 199 495.4, 177.5 500 C 168.5 501.9, 144.7 513.7, 128.9 524.1 C 122.9 528, 113.2 534.2, 107.3 537.9 C 73.1 559.1, 28.4 623.3, 13.5 672.7 C -3.7 729.2, -3.8 800.6, 13.1 831.4 C 15.2 835.2, 17.4 841.3, 17.9 844.9 C 18.6 848.6, 21.9 855.9, 25.8 861.8 C 29.5 867.4, 33 873.9, 33.5 876.1 C 35.9 885.4, 65.8 923, 78 931.9 C 82 934.7, 90.3 941.7, 96.7 947.4 C 103 953.2, 111.4 959.8, 115.2 962.1 C 119.1 964.5, 125.5 969.3, 129.5 972.8 C 140.5 982.5, 150.5 988.8, 161.4 992.9 C 166.9 995, 175.9 999.1, 181.4 1002 C 220.8 1023.2, 280.4 1031.8, 329.7 1023.2 C 367.8 1016.6, 387.2 1010.7, 428.1 993.3 C 463.4 978.3, 508.6 942.3, 528.8 913.3 C 560.5 867.6, 566.6 855.9, 571.9 830.9 C 573.8 822.1, 576.7 809.9, 578.5 803.9 C 582.8 789, 584.4 777.4, 585.1 757 C 585.4 747.4, 585.2 742.9, 584.6 746.9 C 583.8 752.3, 583.3 749, 582.5 732.8 C 581.3 708.5, 574.2 675.5, 565.1 652.2 C 562.2 644.5, 559.2 636.7, 558.6 634.7 C 553.7 618.5, 505.3 556, 489.2 544.9 C 485.3 542.2, 479.2 537.4, 475.8 534.4 C 459.7 520, 435.7 506.3, 419.5 502.4 C 406.2 499.2, 401.6 496.4, 401.6 491.6 C 401.6 486.1, 405.6 483.6, 421.6 479.1 C 439.7 474, 448.8 468.8, 488.9 440.9 C 516.7 421.6, 547.1 380.2, 567.3 334.1 C 574.8 317, 582.8 271.2, 582.8 245.5 C 582.8 212.8, 574.6 172.4, 563.8 151.7 C 560.5 145.3, 557.8 139.3, 557.8 138.3 C 557.8 132.5, 528.4 92.7, 509.5 72.8 C 495.1 57.8, 449.7 28, 437.9 25.9 C 434.7 25.3, 422.9 21.7, 411.7 17.9 C 373 4.8, 350.8 1.3, 303.9 0.7 C 273.7 0.3, 259.1 0.8, 246.9 2.6 M 278.5 31.3 C 250.3 36.9, 218.1 64.9, 203.8 96.2 C 192.3 121.4, 182.8 167.7, 182.8 198.8 C 182.7 210.8, 181.8 223.8, 180.5 229.7 C 176.8 246.5, 177.3 314.2, 181.2 334.4 C 183 343.4, 184.4 356.6, 184.4 365 C 184.4 382.2, 187.1 391.9, 198 412.9 C 207.2 430.8, 223.4 448.6, 233.1 451.5 C 236.8 452.6, 243.9 455.5, 248.8 458 C 263 465.1, 305.6 471.4, 322.4 468.9 C 358 463.4, 372.2 457, 390.8 438 C 402.7 425.8, 404.5 423.3, 406 416 C 407 411.5, 409.6 403.4, 411.9 398 C 418.9 381.5, 421.9 368.8, 421.9 355.5 C 421.9 348.6, 423.1 336.6, 424.5 328.9 C 427.6 312.7, 427.9 240.3, 425 227.3 C 424.1 223.3, 422.7 204.4, 421.9 185.4 C 419.6 134.5, 413.6 107, 400.2 87.1 C 397.7 83.5, 393 75.6, 389.8 69.6 C 379.9 51.4, 367.1 41.7, 340.8 32.6 C 331.6 29.4, 292.2 28.6, 278.5 31.3 M 266.4 504.2 C 246.3 505.6, 229 509.6, 220.3 514.9 C 193.1 531.6, 174.8 561.5, 164 607 L 159.2 627.3 158 690.6 C 156.1 794.5, 158 865.1, 163.8 897 C 166.3 911.3, 169.6 925.3, 171.1 928.2 C 185.5 956.6, 212 979.2, 243 989.5 C 256.2 993.9, 258.8 994.2, 286.7 994.9 L 316.4 995.5 337.2 989.3 C 361.4 982.1, 365 979.9, 386.7 958.7 C 403.9 941.9, 412.6 928.1, 415.7 912.8 C 420.7 888, 425 868.2, 427.4 859.4 C 429.8 850.1, 430 841, 429.1 753.1 C 428.6 700.3, 427.6 653.5, 426.8 649.2 C 426.1 644.9, 424.3 635.4, 422.9 628.1 C 421.6 620.8, 419.6 609.4, 418.7 602.7 C 417.2 591.9, 407.5 561.3, 402.9 552.7 C 397.2 542, 378.4 522.3, 369.3 517.5 C 350 507.2, 306.2 501.5, 266.4 504.2']], // 8
  [505, 1000, ['M 231.6 1 C 221.7 1.6, 213.5 3, 206.2 5.3 C 203.2 6.3, 197.8 7.3, 194.1 7.6 C 189.5 8, 186.2 8.7, 183.2 10.1 C 180.8 11.2, 177.2 12.6, 175.2 13.2 C 173.1 13.7, 170.3 15.1, 168.9 16.1 C 167.5 17.2, 164.8 18.5, 162.8 19 C 160.9 19.5, 158.2 20.7, 156.7 21.6 C 155.2 22.6, 152 24.3, 149.6 25.5 C 145.2 27.6, 135.6 34.1, 129.3 39.2 C 127.4 40.8, 124.8 42.7, 123.5 43.5 C 112.3 50.5, 91.6 70.4, 86.6 79 C 85.5 81, 83.5 84, 82.3 85.7 C 81.1 87.3, 80.2 89.1, 80.2 89.6 C 80.2 90.1, 79 91.9, 77.6 93.6 C 74.3 97.5, 69 104.5, 64.7 110.6 C 62.8 113.2, 60.1 116.6, 58.8 118.1 C 54.9 122.4, 50.5 129.4, 49.6 132.7 C 49.1 134.3, 47.6 137.3, 46.2 139.2 C 44.9 141.1, 42.9 144.7, 42 147.2 C 41 149.6, 39.7 152, 39.2 152.5 C 38.6 152.9, 37.6 154.9, 36.8 157 C 36 159, 34.4 162.2, 33.2 164.1 C 32 165.9, 30.8 168.6, 30.6 169.9 C 30.3 171.3, 28.9 174.7, 27.4 177.6 C 25.7 181, 24.6 184.4, 24.3 187.7 C 23.9 191.2, 23 194.1, 21.1 197.5 C 19.4 200.6, 18.2 204.1, 17.8 207.5 C 17.3 210.6, 16.1 214.6, 14.6 217.4 C 12.7 221, 12 223.7, 11.4 228.9 C 10.7 236.3, 8.1 250.4, 6.7 254.7 C 6.2 256.2, 5.6 261.7, 5.2 266.8 C 4.9 272, 4 279.4, 3.3 283.2 C 2.3 288.4, 2 292.5, 2.3 299 C 2.6 305.5, 2.4 310.1, 1.3 316.7 C -0.8 329.3, -0.1 344.8, 2.7 350.2 C 4.4 353.6, 4.7 355.2, 5.2 367 C 5.6 376.5, 6.1 380.8, 7 382.9 C 7.8 384.5, 8.3 387.2, 8.3 388.8 C 8.3 390.4, 9.1 394.6, 9.9 398 C 10.8 401.4, 11.4 404.8, 11.4 405.5 C 11.5 406.2, 12.5 408.8, 13.8 411.2 C 15.5 414.4, 16.4 417.4, 16.9 421.8 C 17.3 425.1, 18.5 430.1, 19.6 432.8 C 20.8 435.6, 22.4 440.5, 23.2 443.8 C 24 447.1, 26 452.3, 27.5 455.5 C 29 458.6, 30.2 461.7, 30.2 462.3 C 30.2 463.4, 33.9 470, 38.5 477.4 C 39.5 479, 41.2 482.2, 42.2 484.4 C 45.3 491.4, 49.4 497.4, 58 507.5 C 59.3 509.1, 61 511.5, 61.6 512.8 C 63.5 516.5, 69.8 523.1, 74.2 526.1 C 81 530.6, 87.3 535.9, 94.6 543 C 98.5 546.8, 102.9 550.6, 104.5 551.4 C 106.1 552.2, 107.6 553.3, 107.9 553.8 C 108.2 554.2, 110.5 555.6, 113.2 556.9 C 115.8 558.2, 118.7 559.9, 119.5 560.7 C 120.4 561.5, 122.7 562.9, 124.7 563.9 C 126.6 564.9, 129.1 566.3, 130.2 567.1 C 131.3 567.9, 134.3 569, 136.9 569.6 C 139.4 570.2, 143.8 572, 146.8 573.5 C 149.7 575.1, 152.6 576.4, 153.2 576.4 C 153.9 576.4, 156.6 577.5, 159.3 579 C 163.7 581.3, 165.3 581.7, 172.4 582.2 C 176.8 582.5, 183.2 583.5, 186.5 584.4 C 192.1 585.8, 193.1 585.9, 199 585 C 204.5 584.2, 206.3 584.2, 211.2 585.3 C 219.1 587, 227.9 586.9, 233.5 585 C 238.2 583.4, 248 581.9, 254.2 581.8 C 256.2 581.8, 259.2 581.2, 260.9 580.5 C 262.6 579.9, 266.9 578.3, 270.4 577.1 C 273.9 575.9, 278.2 574.2, 279.9 573.3 C 281.6 572.4, 285 571, 287.3 570.1 C 289.6 569.2, 292.9 567.5, 294.5 566.2 C 296.1 564.9, 297.8 563.9, 298.4 563.9 C 302.6 563.9, 329.2 546.7, 341.7 536 C 344.8 533.2, 346.4 532.8, 347.8 534.4 C 349 536, 348.2 682.3, 346.9 705.2 C 346.3 714.8, 346 728.3, 346.2 735 C 346.5 746.3, 346.4 747.6, 344.9 751.2 C 342.9 755.7, 342.6 761.4, 342.1 803.1 C 341.7 829.7, 341 842.8, 339.9 844.7 C 338.6 846.7, 336.8 855.4, 336.2 862.3 C 335.7 868.9, 335.3 870.4, 333.1 873.8 C 330.9 877.1, 330.4 878.9, 329.9 884.6 C 329.2 891.5, 323.9 907.8, 320.6 913.3 C 319.7 914.6, 318.5 917.2, 317.9 919 C 316.6 922.5, 303.8 942.5, 302.8 942.5 C 302.4 942.5, 300.5 944, 298.6 945.8 C 291.6 952.3, 290.3 953.4, 285.6 956.5 C 283 958.2, 279 960.5, 276.6 961.5 C 274.2 962.6, 271.1 964.3, 269.7 965.4 C 268.3 966.5, 265 968.1, 262.4 969.1 C 259.9 970, 257.4 971.1, 256.9 971.5 C 254.3 973.5, 244.1 974.6, 222.6 975.4 C 187.2 976.6, 173.5 975.9, 165.2 972.2 C 161.7 970.6, 157.6 969.5, 151.6 968.8 C 143 967.6, 134.6 964.2, 126.8 958.8 C 125.7 957.9, 123.6 956.8, 122.2 956.2 C 120.7 955.5, 116.6 952.9, 112.9 950.3 C 109.3 947.7, 104.9 944.9, 103.2 944.1 C 100.1 942.7, 79.4 922.4, 79.4 920.9 C 79.4 919.8, 72.6 911.2, 70.7 909.9 C 69.9 909.3, 68.5 907.5, 67.7 905.8 C 66.9 904.2, 65.3 901.9, 64.3 900.6 C 63.2 899.4, 61.8 896.6, 61.2 894.5 C 60.5 892.3, 59 888.4, 57.7 885.6 C 56.3 882.8, 55.1 878.6, 54.8 875.9 C 54.5 873.2, 53.5 869.7, 52.7 868.1 C 51 864.8, 50.9 863.1, 51.7 849.6 C 52.3 838.9, 53.2 836.3, 56.4 836.3 C 59.1 836.3, 60.7 839.3, 61.5 846 C 62.2 853, 62.8 854.1, 66.9 857.4 C 68.8 858.9, 70 860.5, 70 861.6 C 70.1 864.7, 71.9 867.4, 77.2 872 C 86.3 880, 88.5 881.5, 92.3 882.4 C 94.3 882.8, 97.5 884.1, 99.3 885.1 C 101.1 886.2, 105.4 887.6, 108.8 888.3 C 112.1 888.9, 116.1 889.8, 117.6 890.3 C 119.1 890.8, 123.5 891.3, 127.4 891.4 C 131.2 891.4, 136.7 891.7, 139.5 892.1 C 144.1 892.6, 145.4 892.4, 154.6 889.5 C 160.2 887.8, 165.5 885.8, 166.6 885.1 C 167.6 884.4, 169.8 883.4, 171.5 882.8 C 175.4 881.4, 185.1 874.1, 189.1 869.7 C 206.5 849.7, 211.8 839, 215.7 814.9 C 217.2 806.1, 216.7 796.2, 214.4 789.9 C 213.6 787.3, 212.3 783.1, 211.6 780.5 C 210.9 777.9, 209.5 774.2, 208.3 772.3 C 206.3 768.9, 205.7 767.5, 200.1 754.5 C 195.6 743.9, 180.7 729.4, 170.8 725.9 C 169.2 725.3, 165.8 723.8, 163.2 722.5 C 152.3 717, 141.5 714.8, 131.5 716 C 127.5 716.5, 118.7 717.4, 112 718 C 100 719.1, 96.4 720.1, 94.2 722.7 C 93.7 723.4, 91.3 724.5, 89 725.1 C 86.7 725.8, 83.9 727.2, 82.7 728.2 C 81.5 729.2, 79.2 730.5, 77.7 731.2 C 74.4 732.5, 58.5 747.6, 55 752.6 C 53.8 754.4, 51.9 756.8, 50.8 758 C 49.8 759.1, 48.9 760.3, 48.9 760.6 C 48.9 760.9, 47.3 763.2, 45.4 765.8 C 40.9 771.5, 37.5 778.5, 36.5 783.7 C 36.1 785.9, 34.9 790, 33.8 792.9 C 30.1 802.5, 29.3 806.9, 28.4 819.9 C 27.4 835, 27.5 844.8, 28.7 847.8 C 29.2 849, 29.9 853, 30.2 856.6 C 30.6 860.3, 31.9 866.1, 33 869.5 C 34.1 872.9, 35.5 878.1, 36.1 881 C 37.3 887.1, 48.1 907.9, 52.8 913.4 C 54.4 915.2, 57.3 919.9, 59.3 923.9 C 65.1 935.5, 75.2 946, 91.3 957.5 C 102 965, 106.8 968.3, 109.2 969.5 C 110.6 970.2, 112.7 971.6, 113.7 972.6 C 117.7 976.2, 127.2 981.5, 131.6 982.3 C 134 982.8, 137.6 984.1, 139.5 985.3 C 142.7 987.1, 144 987.3, 154.5 987.8 L 166 988.2 168.6 990.6 C 172.4 994.2, 173.9 994.8, 180.5 994.8 C 185.5 994.8, 187.3 995.2, 192 997.3 C 197.6 999.8, 197.8 999.9, 209 999.8 C 217.7 999.7, 221 999.3, 223.4 998.3 C 225.1 997.6, 229.5 996.7, 233.2 996.3 C 251 994.5, 255.5 993.8, 261.6 991.6 C 265 990.3, 270.7 988.9, 274 988.5 C 278.4 988, 281.3 987.2, 284.2 985.5 C 286.4 984.3, 290.3 982.7, 292.9 981.9 C 295.4 981.2, 298.5 979.9, 299.7 979.1 C 300.8 978.2, 303.8 976.9, 306.2 976 C 308.7 975.2, 311.8 973.7, 313.1 972.6 C 314.4 971.6, 316.8 970.2, 318.2 969.4 C 319.8 968.6, 322 967.2, 323.2 966.1 C 324.5 965.1, 326.7 963.8, 328.2 963.2 C 329.6 962.5, 334.1 959, 338 955.2 C 342 951.4, 348.9 945.2, 353.4 941.3 C 371.7 925.7, 388.7 906.8, 393.2 897.1 C 394.1 895.2, 395.8 892.3, 397 890.6 C 402.7 882.7, 409.8 871, 411.2 867.2 C 412.1 864.8, 413.1 862.7, 413.5 862.5 C 413.9 862.2, 416.6 858.1, 419.5 853.3 C 422.4 848.5, 425.9 843, 427.3 841.2 C 428.7 839.3, 430 836.6, 430.3 835.2 C 430.6 833.7, 432 830.7, 433.4 828.5 C 434.8 826.3, 436.2 823.2, 436.5 821.7 C 436.8 820.1, 438.4 816.2, 440.1 813.1 C 441.8 809.9, 443.1 806.9, 443.1 806.4 C 443.1 805.8, 444.2 803.8, 445.4 801.9 C 446.6 800, 448.2 796.5, 449 794.1 C 449.8 791.8, 451.2 788.3, 452.2 786.4 C 453.2 784.4, 454.6 780.2, 455.3 777 C 456 773.8, 457.4 769.7, 458.4 768 C 459.4 766.2, 460.8 762.3, 461.5 759.4 C 463.3 751.2, 467.3 739.8, 470.2 733.8 C 471.7 730.8, 473.4 725.7, 474.1 722.5 C 474.7 719.2, 476 714, 477.1 711 C 478.1 708, 479.3 702.7, 479.8 699.3 C 480.2 695.7, 481.5 690.7, 482.8 687.6 C 484.1 684.6, 485.4 680, 485.6 677.5 C 487.6 658.3, 488.7 650.3, 490 646.2 C 491.9 640.5, 493.1 632, 493.1 623.2 C 493.2 616.1, 494.3 609.3, 496.9 599.5 C 498.2 594.5, 498.6 591.1, 498.6 582.1 C 498.6 575.9, 499.1 567.6, 499.7 563.7 C 500.3 559.7, 501.2 546.4, 501.7 534.2 C 502.2 522, 503.1 509.3, 503.7 506.1 C 504.6 501.5, 504.8 492.6, 504.8 464.7 C 504.6 421.3, 503.4 396.6, 500.5 382.4 C 499.9 378.9, 499 368.4, 498.5 358.9 C 497.9 345, 497.3 339.8, 495.5 331.2 C 494.3 325.4, 492.9 316.3, 492.4 310.9 C 491.8 304.2, 490.9 298.8, 489.2 293.4 C 487.7 288.7, 486.5 282.5, 486.1 277.8 C 485.4 270.1, 484.8 267.4, 481.4 255.1 C 478.7 245.3, 477.8 242.2, 476 237.3 C 475.1 234.8, 474 230.2, 473.6 227 C 473.1 223.3, 472.1 219.7, 470.5 216.8 C 469.2 214.2, 467.9 210.4, 467.7 208.3 C 467.4 206.1, 465.9 201.6, 464.2 198.1 C 462.6 194.7, 460.5 189.8, 459.7 187.2 C 457.2 179.6, 453.5 169.9, 451.8 166.7 C 450.9 165, 449.8 161.9, 449.3 159.8 C 448.8 157.7, 447.4 154.2, 446.2 152 C 445 149.8, 443.4 145.8, 442.7 143 C 442 140.3, 440.7 136.8, 439.8 135.3 C 438.8 133.8, 437.5 131.3, 436.8 129.8 C 436.1 128.2, 434.3 125.3, 432.7 123.3 C 431.2 121.2, 429.9 119.2, 429.9 118.7 C 429.9 117.7, 422.9 106, 420.1 102.1 C 419.1 100.8, 417.8 98.5, 417.2 97 C 416.6 95.5, 413.9 91.7, 411.3 88.4 C 408.7 85.1, 405.8 80.9, 404.9 79 C 403.9 77.2, 400.6 73.2, 397.6 70.1 C 394.5 67, 391.3 63.7, 390.4 62.6 C 389.6 61.6, 386 58.4, 382.6 55.4 C 379.2 52.5, 375.5 49.3, 374.5 48.3 C 373.4 47.4, 370.9 45.5, 369 44.2 C 367.1 42.9, 363.8 40, 361.7 37.8 C 359.6 35.6, 356.7 33.3, 355.2 32.6 C 353.7 32, 350.9 30.1, 348.9 28.4 C 347 26.6, 344.9 25.2, 344.4 25.2 C 343.9 25.2, 341.7 24.1, 339.6 22.7 C 335 19.6, 323.8 14, 319 12.5 C 317.1 11.8, 313.3 10.4, 310.5 9.2 C 306.5 7.5, 303.6 7, 296.1 6.5 C 289.1 6, 285.3 5.4, 281.5 3.9 C 272.3 0.5, 256.6 -0.5, 231.6 1 M 245.3 21.2 C 241.8 21.6, 238.2 22.2, 237.3 22.7 C 236.4 23.2, 233 23.7, 229.8 23.7 C 226.5 23.7, 223 24, 221.8 24.4 C 220.7 24.9, 217 25.6, 213.5 25.9 C 208.4 26.5, 206.8 27, 204.4 28.9 C 202.8 30.2, 200.3 31.9, 198.8 32.6 C 197.3 33.4, 194.9 35, 193.5 36.3 C 192.1 37.5, 190.6 38.5, 190.3 38.5 C 189 38.5, 181.5 45.4, 179.9 48 C 179 49.4, 176.4 52.7, 174.1 55.2 C 171.8 57.8, 169 61.8, 167.9 64.2 C 166.8 66.6, 163.7 73, 160.9 78.3 C 157.2 85.6, 155.8 89.5, 155.1 93.5 C 154.6 96.5, 153.3 100.9, 152.3 103.3 C 151 106.1, 149.9 110.5, 149.3 115.8 C 148.7 120.7, 147.6 125.3, 146.7 127.2 C 144.7 131.1, 143.6 136.8, 143 146.6 C 142.7 150.9, 141.8 157.3, 141 160.8 C 138.4 172.1, 136.5 193.8, 135.6 222.3 C 135.1 237.5, 134.2 252.8, 133.6 256.7 C 130.8 274.5, 129.5 378.6, 131.9 393.3 C 132.8 398.4, 133.1 403.3, 132.8 405.4 C 132.6 407.4, 132.9 412.1, 133.5 416 C 134.1 419.8, 135.1 430.2, 135.6 439 C 136.3 452, 137 457.1, 139.1 466.3 C 140.5 472.5, 141.9 479.7, 142.2 482.3 C 142.5 484.9, 143.9 490, 145.4 493.6 C 146.8 497.3, 148.3 501.7, 148.8 503.4 C 149.2 505.2, 150.7 508.2, 152 510.1 C 153.3 512.1, 154.8 515.3, 155.4 517.3 C 156.8 521.8, 160.8 527.5, 167.9 534.9 C 178 545.5, 181.1 548.2, 185.9 550.6 C 188.5 552, 191.2 553.6, 191.8 554.2 C 192.5 554.8, 194.8 555.8, 197 556.5 C 199.2 557.1, 202.2 558.6, 203.8 559.9 C 206.4 562, 210 563.1, 220.3 565.1 C 222.5 565.5, 228 564.9, 246.7 562.3 C 249.6 561.8, 254.1 560.6, 256.6 559.5 C 259.2 558.5, 263.8 557.1, 266.8 556.4 C 269.9 555.8, 274.7 554.2, 277.5 553 C 280.4 551.8, 284.1 550.5, 285.7 550.2 C 287.4 549.9, 289.7 548.8, 290.9 547.8 C 292.1 546.7, 294.8 545.1, 296.9 544.2 C 299 543.3, 301.8 541.8, 303.2 540.7 C 304.6 539.7, 307.2 538.2, 309 537.4 C 310.9 536.6, 314.7 533.9, 317.6 531.4 C 320.4 528.9, 325.3 524.9, 328.4 522.5 C 336 516.8, 340.3 512.1, 344.7 504.8 L 348.3 498.7 348.4 488.5 C 348.4 483, 349.1 474.9, 349.8 470.6 C 353.4 448.7, 353.7 446, 352.8 437.6 C 352.1 431.1, 352.2 427.8, 353.2 420 C 354.3 411.6, 354.5 396, 354.5 288.7 L 354.6 166.9 352.8 161.3 C 350.8 154.9, 350.7 153.1, 352 146.8 C 352.9 142.6, 352.8 141.8, 350.9 136.2 C 349.1 131.2, 348.7 128.6, 348.5 120.1 C 348.2 110.3, 348.1 109.7, 345.3 103.6 C 343.8 100.1, 342.4 96.3, 342.4 95.1 C 342.4 88.8, 336.6 72.1, 332.8 67.6 C 331.6 66.2, 329.5 62.7, 328.1 59.8 C 325.1 53.7, 318.9 47.4, 313.5 44.9 C 311.6 44, 308 41.6, 305.5 39.5 C 294.6 30.5, 289.5 27.9, 274.9 24 C 263.2 20.9, 256.5 20.3, 245.3 21.2']], // 9
  [890.9, 1048.5, ['M 595.1 1.9 C 569.8 6.7, 559.6 10, 539.4 19.9 C 528.4 25.3, 516.8 31.8, 513.5 34.3 C 510.3 36.8, 507.3 38.8, 506.7 38.8 C 505.6 38.8, 467.7 79.4, 463.5 85.1 C 461.9 87.3, 458.7 91.5, 456.4 94.5 C 454 97.5, 450.1 103, 447.7 106.7 C 445.3 110.3, 441.4 115.4, 439.1 118 C 436.8 120.5, 433.9 125, 432.7 128 C 431.4 130.9, 427.7 137.6, 424.5 142.7 C 409.4 166.9, 404.4 176.5, 399 191.7 C 397 197.5, 393.6 205.6, 391.5 209.7 C 386.8 219, 381.3 233.8, 377.6 247.3 C 376 252.9, 373 262.5, 370.9 268.5 C 368.8 274.5, 365.5 286.5, 363.6 295.1 C 359.4 314, 356.8 324.2, 353.9 333.9 C 352.6 337.9, 351 345.9, 350.3 351.5 C 349.5 357.2, 347.9 367.3, 346.6 373.9 C 345.3 380.6, 343.4 394, 342.4 403.6 C 341.4 413.3, 339.4 427.8, 338.1 435.8 C 335.4 451.1, 334 470.4, 332.2 515.5 C 331.6 530.6, 330.8 543.5, 330.5 544 C 329.1 546.2, 332.2 637.5, 334 647.9 C 335 653.9, 336.4 661.8, 337 665.5 C 338.1 671.9, 342.3 701.7, 343.7 712.7 C 344.1 715.7, 345.1 720.6, 346.1 723.6 C 347 726.6, 348.3 733, 349 737.8 C 353.6 768.7, 383.5 863.4, 392.9 876.6 C 394.2 878.4, 396.6 883, 398.3 886.9 C 400 890.8, 402.6 895.6, 404.1 897.6 C 405.6 899.6, 411.1 908.8, 416.3 918 C 421.5 927.3, 427.5 936.9, 429.7 939.3 C 431.9 941.7, 435.5 946.4, 437.7 949.8 C 447.8 965.1, 452.6 971.2, 463.7 982.9 C 470.2 989.7, 478.1 997, 481.1 999.1 C 484.2 1001.2, 489.6 1005.5, 493.1 1008.6 C 498.8 1013.8, 518.5 1026.5, 529.5 1032 C 551.3 1043.1, 599.6 1051.2, 621.2 1047.5 C 645.6 1043.2, 650.8 1042, 661.7 1037.6 C 668.3 1034.9, 674.2 1032.7, 674.9 1032.7 C 675.5 1032.7, 678.9 1030.8, 682.4 1028.4 C 685.9 1026, 692.3 1022.4, 696.6 1020.5 C 701 1018.5, 708.6 1013.6, 713.6 1009.6 C 724.1 1001.2, 753.3 971.5, 756.7 965.7 C 758 963.6, 760.6 960.1, 762.6 958.1 C 766.1 954.4, 773.5 944.1, 780.2 933.5 C 782.1 930.5, 785.4 925.6, 787.6 922.5 C 789.7 919.5, 793.9 912.3, 796.8 906.7 C 799.7 901, 805.1 890.6, 808.8 883.6 C 814.6 872.8, 841.2 808.1, 841.2 805 C 841.2 804.4, 842.9 799.9, 845 795 C 851.2 780.3, 860.3 751.5, 861.7 741.8 C 862.5 736.8, 864.1 728.9, 865.4 724.2 C 869.1 710.7, 877.5 673.4, 878.9 663.9 C 879.6 659.1, 881 651.3, 881.9 646.7 C 885.5 627.8, 887.6 610.4, 888.8 589.7 C 890.6 557.4, 891.2 462.1, 889.7 449.1 C 889 443.1, 887.9 431.4, 887.3 423 C 885.1 395.3, 878.7 345.1, 875 327.3 C 867.8 292.9, 861.5 267.1, 858.2 258.2 C 856.3 253.2, 853.6 244.7, 852.2 239.4 C 850.7 234.1, 848.2 225.6, 846.7 220.6 C 845.1 215.6, 842.4 206.6, 840.6 200.6 C 834.6 180.5, 822.2 154.1, 811.5 138.8 C 808.7 134.8, 804.4 127.5, 802 122.6 C 799.5 117.7, 794.5 109.8, 790.8 105.1 C 787.1 100.3, 783.2 94.8, 782.1 92.8 C 774.2 77.4, 743 46.7, 727.2 38.8 C 723.4 36.9, 718.8 34, 716.9 32.4 C 709 25.8, 683 12.4, 673 9.8 C 667.4 8.3, 660.6 6.3, 657.8 5.3 C 644.3 0.5, 612 -1.2, 595.1 1.9 M 156.7 18.1 C 151.3 21.5, 148.9 25.6, 147.1 35.1 C 145.1 45.9, 133.7 73.3, 128 81 C 125.6 84.3, 122.8 89.2, 121.9 91.8 C 120.4 96.1, 112.2 109, 103.6 120.6 C 102.1 122.6, 99.8 126.7, 98.4 129.7 C 97.1 132.7, 91.8 140.9, 86.8 147.9 C 81.8 154.9, 75.5 164.2, 72.8 168.6 C 70.2 173, 67.1 177.3, 66 178.2 C 65 179.1, 63.2 181.5, 62.2 183.6 C 61.1 185.6, 57.8 190.1, 54.7 193.4 C 43.7 205.6, 35.6 215.3, 30.1 223 C 27 227.4, 21.7 233.6, 18.2 237 C 11.9 243.1, 2.3 256.6, 0.7 261.7 C -1.4 268, 4.4 283.2, 9.2 284.4 C 16.1 286.1, 20.8 283.1, 34.8 268.2 C 42.1 260.4, 53.5 248.5, 60 241.8 C 66.5 235.2, 75.9 224.2, 80.7 217.6 C 94.6 198.6, 95.6 197.6, 99.5 197.6 C 108.4 197.6, 108.7 202.1, 107.4 329.7 C 107.1 361.4, 106.5 422.2, 106.2 464.9 C 105.8 507.5, 104.9 563.1, 104.2 588.5 C 103.5 613.8, 102.4 694.5, 101.7 767.9 C 101 841.2, 100 912.5, 99.5 926.2 C 98.3 954.1, 98 955.2, 88.4 970.2 C 83.3 978.1, 82.5 978.7, 72.1 983.6 C 66.1 986.4, 56.7 990.2, 51.1 992 C 33.6 997.8, 27.7 1002.8, 32.6 1007.7 C 36.2 1011.3, 49.7 1011.8, 166.6 1012.7 C 221.3 1013.1, 280.9 1014, 299 1014.7 C 328.5 1015.8, 332.3 1015.7, 335.7 1014 C 342.4 1010.5, 342.2 1003.6, 335.4 1000.6 C 326.2 996.5, 314.7 992.1, 299.2 986.6 C 281.5 980.4, 279.6 979.4, 268.8 971.1 C 263.7 967.2, 260.9 963.8, 258.2 958.4 L 254.6 951.1 254.5 891 C 254.5 858, 255.1 799.5, 255.8 761.2 C 258.9 589.3, 259.5 548, 260.6 424.9 C 261.2 352.9, 262.3 235, 263.1 163 C 264.5 26.2, 264.6 28.2, 259.2 23 C 252.1 16.2, 250.2 16, 203.6 15.8 C 162.8 15.7, 160.4 15.8, 156.7 18.1 M 600.6 27.5 C 589.7 28.6, 581.2 31.1, 570.3 36.4 C 549.1 46.7, 541.1 57.2, 524.6 96.2 C 513.8 121.8, 508 169.1, 507.2 238.8 C 506.7 286.2, 504.1 395.4, 502.4 437 C 502.1 446.3, 501.5 504.9, 501.2 567.3 C 500.9 629.6, 500.3 698.9, 499.7 721.2 C 498.4 778.1, 498.8 869.6, 500.4 879 C 501.2 883.2, 502.3 895.5, 503 906.2 C 504.2 925.4, 508.6 950.9, 511.7 956.6 C 514.9 962.7, 538.4 996.1, 542 999.9 C 550.7 1008.7, 571.3 1019.8, 584.1 1022.5 C 601.1 1026.1, 625 1024.4, 637.4 1018.8 C 651.5 1012.3, 677.1 982.8, 683.5 965.7 C 684.9 961.8, 687 956.9, 688 954.9 C 689.1 952.9, 690.4 947.9, 691 943.8 C 691.6 939.7, 693 930.5, 694 923.2 C 695 916, 697 904.8, 698.5 898.4 C 700.7 888.3, 701 883.3, 700.8 861.8 C 700.7 848.1, 701.1 831.7, 701.8 825.3 C 702.5 818.9, 703.3 779, 703.6 736.8 C 703.9 694.6, 704.4 615, 704.9 560 C 706.4 388.2, 706 198.1, 704.2 179.4 C 703.6 173.1, 702.5 159.7, 701.8 149.7 C 701.1 139.7, 699.8 127.4, 698.8 122.4 C 697.9 117.4, 696.7 110.1, 696.3 106.1 C 694.5 90.7, 681 63.7, 668.5 50.5 C 653.4 34.6, 625.4 25.2, 600.6 27.5']], // 10
  [690.6, 1003.1, ['M 152.9 3.4 C 145.6 6.7, 142.4 11.5, 140.7 22.1 C 138.6 35.1, 137.3 39.2, 133.2 47.7 C 124.5 65, 81.9 136.7, 75.1 145.3 C 72.7 148.3, 69.5 153.2, 68 156.2 C 66.5 159.3, 63.3 163.8, 60.9 166.4 C 58.5 169, 54.1 174.4, 51.3 178.4 C 39 195.7, 22.3 217.1, 14.5 225.3 C 3.7 236.8, 0.1 244.9, 0 257.5 C 0 267.2, 4.1 275, 9.2 275 C 16.2 275, 24.5 268.5, 32 257 C 34.8 252.7, 42.2 243.9, 48.5 237.5 C 54.7 231.1, 61.6 223.3, 63.9 220.3 C 68.2 214.6, 81.9 197.6, 88.2 190.2 C 93 184.6, 97.7 184.7, 100.7 190.6 C 104 196.9, 105.5 394.5, 103 504.7 C 102 548.1, 101 636.3, 100.8 700.8 C 100 908, 98.9 929.6, 87.9 950.5 C 82.2 961.5, 81.8 961.8, 69.5 967.7 C 62.7 971, 51.8 974.7, 45.4 976 C 30.4 978.8, 24.4 982.3, 23.8 988.4 C 23 995.6, 29.4 1000.8, 38.8 1000.6 C 46 1000.4, 244.7 1000.4, 283.6 1000.7 C 294.8 1000.7, 310.6 1001.4, 318.8 1002.1 C 332.7 1003.4, 333.8 1003.3, 337.9 1000.1 C 347.9 992.1, 341.6 983.1, 322.7 978.4 C 286.3 969.3, 258.2 954.8, 253.3 942.5 C 251 936.7, 250.7 906.8, 251.9 826.6 C 252.5 789.2, 253.4 661.6, 254 543 C 255.8 153.5, 256.2 71.3, 256.5 55.1 C 256.6 46.3, 256.6 32.9, 256.4 25.4 C 255.8 0.2, 257.7 1.1, 201.6 0.9 C 164.8 0.8, 157.9 1.1, 152.9 3.4 M 511.4 7 C 506.2 9.2, 506.1 9.5, 501.1 30.5 C 498 43.2, 490.1 61.3, 484.6 68.4 C 482.1 71.6, 479.5 76, 478.9 78.1 C 478.2 80.3, 475.2 86.4, 472.1 91.7 C 468.9 97, 464.4 104.7, 462 108.8 C 446.5 135.7, 426.2 167, 418 176.8 C 404.1 193.2, 392.5 209.9, 391.5 214.6 C 389.4 225.2, 390.5 244.9, 393.5 248.5 C 399.8 256.3, 409.5 247.6, 439.1 207.8 C 457.2 183.5, 460.4 180.9, 464.4 187.9 C 468.5 195.1, 466.9 880.4, 462.6 924.6 C 460.5 946.4, 451.9 961, 436.3 968.9 C 429.6 972.3, 420.8 975.2, 414 976.4 C 394.5 979.6, 389.2 983.1, 391.3 991.4 C 393.4 1000, 391.7 999.9, 511.1 999.9 C 571.6 999.9, 633.4 1000.4, 648.5 1001 C 677.7 1002.1, 686.1 1000.9, 689.1 995.3 C 691.7 990.3, 690.9 984.6, 687.1 982.1 C 681.4 978.4, 657.5 969.2, 650.4 968 C 639.1 966.1, 622.6 952.6, 617.8 941.4 C 614.9 934.5, 614.6 787.8, 616.9 473.4 C 617.5 393.9, 618 258.9, 618 173.4 C 618 0.5, 618.6 10.2, 607.6 6.4 C 599.9 3.7, 517.8 4.2, 511.4 7']], // 11
  [817.9, 1000, ['M 100 0 L 202 0 C 217 0, 225 9, 225 26 L 225 950 C 225 976, 238 989, 256.4 993 C 252 998, 246 1000, 238 1000 L 48 1000 C 40 1000, 35 998, 32 994 C 54 990, 84 978, 84 950 L 84 108 C 78 114, 72 128, 66 144 C 56 170, 42 198, 24 222 C 18 230, 14 235, 10 237 C 3 238, 0 233, 0 224 C 8 204, 22 182, 36 162 C 48 144, 58 124, 66 102 C 76 72, 86 34, 100 0 Z', 'M 558.6 1.5 C 538.4 2.4, 531.6 3.3, 516.5 7.3 C 488.2 14.7, 450.4 30.5, 431.7 42.6 C 419.1 50.8, 384.8 81.6, 378.5 90.5 C 375.9 94.1, 371.3 100.4, 368.2 104.5 C 361.1 114.1, 354.5 127.4, 346.8 147.4 C 340.9 162.8, 340.7 163.6, 340.1 185.9 C 339.1 220.9, 346.3 256.6, 359.1 279.5 C 371.6 302, 401.1 332, 414.2 335.5 C 417.5 336.4, 426.1 338.9, 433.3 341 C 446.1 344.7, 447 344.8, 467.9 343.2 C 500.8 340.8, 519.3 332, 544.3 306.9 C 565.3 285.8, 570.7 270.8, 569.5 237.3 C 568.8 217, 568.6 216.4, 562.8 204.2 C 559.5 197.3, 553.9 188.4, 550.4 184.4 C 546.9 180.3, 543 175.3, 541.6 173.2 C 537.9 167.6, 518.5 155.5, 509.4 153.2 C 497.7 150.2, 464.6 150.5, 453.1 153.7 C 439.8 157.4, 427.2 165.9, 418.2 177.4 C 393 209.7, 388.3 242.3, 403.8 278.6 C 409.8 292.4, 410.1 294.7, 405.8 294.7 C 401.8 294.7, 390.1 282.5, 383.4 271.5 C 368.8 246.9, 361.2 206.2, 367.3 184.9 C 368.6 180.4, 370.4 172.3, 371.4 166.9 C 375.8 141.7, 411.6 90.8, 435.2 75.9 C 437.7 74.3, 442 71.2, 444.7 68.9 C 447.4 66.5, 453.2 62.9, 457.5 60.7 C 461.8 58.5, 466.9 55.5, 468.8 54 C 474.3 49.7, 509.6 36.5, 520.8 34.5 C 526.6 33.5, 538.4 33, 547.8 33.4 C 563.8 34, 565.3 34.3, 578.9 40.5 C 586.7 44.1, 594.6 48.1, 596.3 49.5 C 609.7 59.6, 616.5 66.2, 621.7 73.7 C 625 78.4, 629.8 85.3, 632.3 88.9 C 638.2 97.2, 645 113.5, 651.6 134.6 C 658.8 157.8, 658.4 155.6, 660.6 188.7 C 664 239.9, 661.8 283.9, 654.8 307.8 C 653.7 311.8, 651.3 323.7, 649.6 334.3 C 647.9 344.9, 645.2 356.1, 643.6 359.2 C 642 362.3, 639.6 369.2, 638.3 374.5 C 634.7 388.6, 623 423.1, 619.6 429.7 C 618 432.9, 615.6 439.5, 614.2 444.4 C 612.8 449.3, 609.1 457.8, 606 463.2 C 602.9 468.5, 597.5 478, 593.9 484.2 C 590.4 490.4, 585.8 497.9, 583.8 500.8 C 581.7 503.6, 575.7 512.4, 570.4 520.3 C 560.1 535.6, 551 548, 543.2 557.3 C 540.6 560.5, 534.1 568.4, 528.9 574.8 C 509.3 598.8, 502.5 606.8, 487.9 623.3 C 479.6 632.6, 468.8 645.1, 463.8 651.1 C 458.9 657.1, 450.1 667.3, 444.3 673.7 C 432.1 687.2, 424.6 696.3, 419.5 703.8 C 417.5 706.6, 413.1 712.2, 409.7 716 C 403.8 722.6, 392.4 741.2, 384.9 756.4 C 383 760.1, 379.2 766.9, 376.5 771.4 C 370.4 781.4, 354.6 826.8, 350.4 846.6 C 341.6 887.2, 335.4 970.2, 339.9 987 C 342.3 995.8, 347.3 1000, 355.3 1000 C 367.1 1000, 370 996, 374.4 973.7 C 378 955.5, 387 943.7, 404.4 934.1 C 417 927.2, 417.4 927.1, 433 926.6 C 445.7 926.2, 450.5 926.7, 457.8 929.1 C 477 935.4, 490.7 941.4, 499.6 947.2 C 511.1 954.6, 518 957.6, 528.7 959.6 C 537.5 961.2, 578.1 974.7, 593.3 981 C 598.3 983.1, 608.8 986, 616.5 987.3 C 624.3 988.6, 633.2 991, 636.3 992.6 C 648.1 998.6, 691.3 996.1, 713.6 988 C 721 985.3, 729.9 982.1, 733.5 980.9 C 737 979.6, 742.8 976.3, 746.2 973.5 C 749.7 970.8, 757.1 965.4, 762.7 961.5 C 779 950.4, 788.4 938.9, 793.7 923.5 C 796.2 916.4, 799.9 905.8, 802 900.1 C 804.2 893.8, 806.1 884.5, 806.6 876.8 C 807.2 869.7, 808.3 860.7, 809.2 856.7 C 810.8 849.3, 808.2 835.6, 801.8 818.8 C 793.5 796.5, 790.4 789.7, 784.8 781 C 778.1 770.8, 774.6 767.9, 770.7 769.3 C 766.7 770.9, 766.3 776.9, 769.1 793.3 C 773.5 818.6, 770.1 832.5, 756.8 845.3 C 738.8 862.6, 710.7 868.5, 688.2 859.6 C 682.6 857.4, 674.9 854.9, 671.1 854.1 C 664.9 852.7, 653.1 847.7, 621.7 833.1 C 599.6 822.8, 580.3 816.7, 564.9 815 C 556.4 814.1, 545.7 812.3, 541 811 C 528.9 807.7, 491.6 810.2, 474.4 815.5 C 467.7 817.6, 458.5 820.4, 453.8 821.7 C 448.9 823, 441.6 826.8, 436.5 830.6 C 431.7 834.2, 425.7 838.2, 423.1 839.5 C 415.1 843.6, 399.6 861.8, 391.6 876.5 C 380.8 896.6, 378.4 899.9, 374.7 900.5 C 368.6 901.4, 368.6 893, 374.4 857.9 C 378.2 835, 393.1 797.1, 403.6 783.5 C 407.1 778.9, 411.7 772.5, 413.8 769.2 C 419.4 760.3, 469.8 710.1, 481 702.2 C 486.3 698.5, 495 692.2, 500.5 688.2 C 505.9 684.1, 517.1 676.3, 525.4 670.7 C 533.8 665.1, 541.5 659.4, 542.6 658.1 C 543.7 656.7, 550 652.4, 556.6 648.5 C 563.2 644.6, 573.3 637.2, 579 632 C 584.7 626.9, 593.2 619.8, 598 616.4 C 602.8 612.9, 615.2 601.6, 625.7 591.3 C 636.2 581, 647 571.2, 649.9 569.4 C 652.7 567.6, 663 557.4, 672.7 546.6 C 682.4 535.9, 697.2 520.3, 705.7 512 C 714.1 503.8, 724.2 492.9, 728.1 488 C 732 483, 738.9 474.2, 743.4 468.5 C 748 462.7, 753.5 454.6, 755.7 450.4 C 758 446.3, 761.8 440.5, 764.3 437.7 C 766.7 434.9, 769.7 430.1, 770.9 427.2 C 772.1 424.2, 775.1 418.7, 777.5 414.9 C 779.9 411.1, 783.5 403.3, 785.5 397.6 C 789.4 386.6, 796.7 368.6, 801.4 358.6 C 802.9 355.3, 804.6 349.6, 805.2 345.9 C 805.8 342.1, 807.5 333.7, 809.1 327.1 C 812.8 311, 818 270.2, 817.9 256.7 C 817.9 227.8, 808.3 186.2, 794.6 154.9 C 791.5 147.9, 787.2 136.9, 785 130.7 C 782.8 124.3, 778.9 116.6, 776.4 113.4 C 773.9 110.2, 770.3 104.8, 768.3 101.5 C 757.7 83.6, 713.1 46.6, 681.1 29.3 C 670.8 23.8, 661.6 18.6, 660.8 18 C 657.4 15.4, 627.5 7.5, 620.9 7.5 C 617.1 7.5, 610.3 6.3, 605.8 4.7 C 594.7 0.9, 586.6 0.4, 558.6 1.5']], // 12
  [866.4, 1000, ['M 100 0 L 202 0 C 217 0, 225 9, 225 26 L 225 950 C 225 976, 238 989, 256.4 993 C 252 998, 246 1000, 238 1000 L 48 1000 C 40 1000, 35 998, 32 994 C 54 990, 84 978, 84 950 L 84 108 C 78 114, 72 128, 66 144 C 56 170, 42 198, 24 222 C 18 230, 14 235, 10 237 C 3 238, 0 233, 0 224 C 8 204, 22 182, 36 162 C 48 144, 58 124, 66 102 C 76 72, 86 34, 100 0 Z', 'M 657.5 0 C 746.5 0, 819.4 32, 849.7 92 C 867.9 129.9, 870 177.9, 861.9 234.9 C 839.6 314.8, 784 397.8, 713.1 441.8 C 776.9 467.8, 827.5 523.7, 843.7 601.7 C 853.8 651.7, 851.8 723.6, 836.6 793.6 C 806.2 907.6, 720.2 983.5, 608.9 999.5 C 523.9 1003.5, 442.9 983.5, 386.2 919.6 C 348.8 876.6, 333.6 823.6, 339.7 781.6 C 347.8 717.6, 396.4 651.7, 478.3 641.7 C 536 641.7, 580.5 679.7, 580.5 733.6 C 580.5 787.6, 536 825.6, 478.3 825.6 C 448 825.6, 421.7 815.6, 404.5 799.6 C 386.2 821.6, 384.2 854.6, 406.5 891.6 C 439.9 939.5, 510.7 961.5, 574.5 957.5 C 642.3 951.5, 677.7 904.6, 677.7 819.6 C 677.7 719.6, 677.7 619.7, 677.7 529.7 C 677.7 487.8, 639.2 459.8, 556.3 441.8 C 625.1 427.8, 679.7 391.8, 701 329.8 C 708.1 287.9, 708.1 214.9, 708.1 159.9 C 708.1 98, 669.6 40, 598.8 30 C 523.9 24, 453 70, 418.6 149.9 C 430.8 123.9, 457.1 115.9, 487.4 118.9 C 548.2 123.9, 584.6 161.9, 584.6 211.9 C 584.6 263.9, 541.1 299.9, 485.4 299.9 C 429.8 299.9, 388.3 265.9, 386.2 213.9 C 384.2 159.9, 402.4 98, 463.2 52 C 520.8 8, 584.6 0, 657.5 0 Z']], // 13
  [853.1, 1006.2, ['M 553.5 1.4 L 523.5 2.3 519.2 6.7 C 515.1 10.8, 514.9 11.7, 515.2 23.9 C 515.4 30.9, 514.6 41.6, 513.3 47.7 C 512.1 53.7, 510.4 63.9, 509.4 70.3 C 508.5 76.8, 506.4 89.4, 504.7 98.4 C 503 107.5, 500.6 123, 499.3 133.1 C 498 143.1, 495.3 158.9, 493.1 168.2 C 491 177.5, 488.5 189.7, 487.5 195.3 C 486.5 200.9, 484.1 211.4, 482 218.8 C 480 226.1, 477.6 238, 476.6 245.3 C 475.7 252.6, 472.9 265.6, 470.4 274.2 C 468 282.8, 464.1 297.2, 461.8 306.2 C 451.4 348, 446.9 364.4, 442.5 378.1 C 429.5 418.6, 425.1 432.7, 423.6 440.1 C 422.7 444.6, 418.4 457.6, 414 469 C 409.6 480.5, 404.1 495.9, 401.7 503.3 C 399.3 510.7, 395.8 519.5, 394 522.8 C 392.1 526.2, 389.3 532.8, 387.6 537.5 C 376 570.6, 371.9 581.5, 368.2 588.7 C 360.3 604.2, 351.9 624.3, 349.5 633.9 C 348.1 639.1, 335.4 666.9, 321.2 695.6 C 306.9 724.3, 295.3 749.6, 295.3 751.9 C 295.3 757, 301.1 761.8, 309.9 764.2 C 314.3 765.4, 337.3 765.6, 385.8 764.8 C 545.9 762.4, 537 761.8, 540.6 774.8 C 545.1 790.9, 541.7 931.9, 536.6 940.9 C 532.7 947.9, 511 965.4, 502.9 968 C 498.4 969.6, 490.8 972.5, 486.2 974.5 C 481.6 976.5, 471.1 979.7, 462.8 981.5 C 447.3 984.8, 442.2 987.5, 442.2 992.2 C 442.2 1000.1, 458.4 1003.5, 485.7 1001.3 C 496.3 1000.4, 508.1 1000.5, 518.4 1001.6 C 527.2 1002.5, 535.1 1002.8, 536 1002.3 C 536.9 1001.8, 591 1001.1, 656.4 1000.8 C 767.1 1000.4, 775.4 1000.1, 778.2 997.6 C 786 990.5, 779.1 984.2, 759.6 980.7 C 735.6 976.3, 714.8 966, 700.9 951.5 L 690.5 940.8 690.7 861.4 C 690.8 817.8, 691.6 779.4, 692.4 776.2 C 695.8 762.5, 704.5 760.8, 777.3 760 L 836.6 759.3 841.1 755 C 849.5 747, 849.6 746.3, 849.8 699.2 C 849.8 675.2, 850.6 647, 851.5 636.8 C 853.9 610.1, 850.7 596.5, 842.5 599.1 C 838.2 600.5, 825.8 624.1, 822.8 636.9 C 820.7 645.5, 818.6 649.8, 813.1 656.4 C 809.2 661, 805.1 667.2, 803.8 670.1 C 798.5 682.5, 772.5 706.6, 755 715.5 C 744.5 720.7, 719.7 727.8, 706.8 729.1 C 689.8 730.9, 691.4 748.2, 691.4 560.4 C 691.4 470.9, 691.6 361.2, 692 316.8 C 692.5 228.1, 692.5 228.1, 683.6 228.1 C 680.1 228.1, 678.4 230.8, 667.5 253.5 C 660.7 267.5, 654.3 281.4, 653.1 284.4 C 650 292.1, 623.6 343.7, 620.4 348.4 C 618.9 350.6, 616.7 355.2, 615.6 358.6 C 614.6 362, 606.2 378.2, 597.1 394.5 C 588 410.9, 578.1 429.1, 575 435.2 C 572 441.2, 568 448.2, 566.2 450.8 C 561.5 457.4, 551.1 474.5, 546.7 482.8 L 543 489.8 542.2 608.6 C 541.4 733.7, 541.5 732.1, 534.3 736 C 529.7 738.4, 477 739.7, 455.5 737.8 C 443.4 736.8, 433.7 736.7, 428.1 737.7 C 416.5 739.7, 345.6 740.3, 343.7 738.4 C 341.1 735.8, 342.1 730.1, 345.9 725.5 C 347.9 723.1, 352.1 717.2, 355.2 712.5 C 358.3 707.8, 368.9 693.4, 378.9 680.5 C 388.9 667.6, 399.7 653, 402.8 648.1 C 444 584.4, 454 568.4, 470.1 541.4 C 476.7 530.2, 486.4 514.5, 491.5 506.5 C 496.6 498.4, 503.5 487.5, 506.9 482.2 C 514.7 470, 518.1 463.9, 533.6 434.4 C 540.6 421.1, 549.7 404.2, 553.9 396.9 C 563.1 380.6, 585.1 336.5, 589.4 325.8 C 591.1 321.5, 594.1 314.8, 596.2 310.9 C 600 303.8, 611.5 278.5, 623.4 251.6 C 626.9 243.4, 631.9 232.2, 634.4 226.6 C 637 221, 640.3 212.5, 642 207.8 C 643.6 203.1, 648.2 191.8, 652.3 182.8 C 658.9 168, 668.9 141.5, 678.9 111.7 C 684.9 94, 693 72, 698.5 58.6 C 712.6 23.9, 712.6 8.3, 698.6 2.9 C 693.8 1, 597.5 0, 553.5 1.4 M 99.2 7.7 C 85.8 11, 79.9 17.6, 78.2 31.1 C 77.1 38.9, 68.6 70, 56.8 109.4 C 54.6 116.7, 52.1 127.6, 51.4 133.6 C 50.5 141.1, 48.3 147.8, 44.5 155 C 41.5 160.8, 34.8 176.3, 29.5 189.4 C 24.3 202.5, 17.5 217, 14.5 221.7 C -3.6 250, -4.2 276.6, 13.2 276.6 C 20 276.6, 25.1 270.2, 39.5 243.8 C 42.1 239, 45.4 233.8, 46.9 232 C 50.8 227.6, 55.3 218.1, 59.3 205.9 C 64.9 188.8, 74 181.6, 76.5 192.2 C 77 194.3, 77.4 366.9, 77.4 575.8 C 77.3 1013.1, 79.5 962.3, 60.2 975.3 C 39.5 989.1, 37.5 991.9, 42.8 999.3 C 45.8 1003.4, 74.6 1004.7, 168.2 1005.2 C 237.8 1005.5, 238.9 1005.4, 243.2 1002.2 C 251.9 995.8, 250.3 990.2, 237.7 982.1 C 224.6 973.5, 220.8 969, 219.5 960.4 C 219 956.9, 218.3 750, 218 500.8 C 217.5 48, 217.2 24.4, 212.2 14.5 C 208.6 7.3, 202.6 6.5, 151.5 6.6 C 125.3 6.6, 101.8 7.1, 99.2 7.7']], // 14
  [836.2, 1050.2, ['M 499.2 1.5 C 495.3 3.3, 486.3 9.4, 476.6 16.9 C 472.7 19.8, 469.3 22.2, 468.9 22.2 C 468.6 22.2, 466.9 23.5, 465.2 25 C 461.9 28, 449.6 36.2, 448.5 36.2 C 448.1 36.2, 444.2 38.6, 439.9 41.6 C 435.5 44.5, 430.8 47.5, 429.3 48.3 C 427.9 49, 425.6 50.6, 424.3 51.8 C 420.8 55, 404.5 66.7, 399.7 69.4 C 394.9 72.2, 383.7 83.4, 382.3 86.8 C 381.7 88.2, 381 91.5, 380.7 94.2 C 380.4 97, 379.6 101.8, 379 104.9 C 376.1 119.7, 375.3 127.6, 375.3 142.3 C 375.3 152.6, 374.9 158.8, 374.1 162 C 373.5 164.6, 372.6 171.5, 372.1 177.4 C 371.6 183.2, 370.8 191, 370.4 194.7 C 369.1 205, 367.9 222.1, 367.9 228.5 C 367.9 231.7, 367 239.2, 365.9 245 C 363.4 258, 362.4 270, 361.7 291.8 C 361.4 300.8, 360.7 310.6, 360.1 313.6 C 358.4 321.6, 355.6 354.7, 355.6 367 C 355.6 370.9, 354.8 380.6, 353.9 388.5 C 353 396.4, 351.9 407.8, 351.4 413.8 C 351 419.8, 350.2 426.4, 349.8 428.4 C 349.3 430.5, 349.3 432.8, 349.7 433.9 C 351.1 437.6, 363.9 449.9, 368.7 452.2 C 371.2 453.4, 375.7 455.8, 378.6 457.6 C 386.9 462.6, 389.9 463.9, 398.1 465.5 L 405.8 467 408.3 464.6 C 412.4 460.6, 414 458, 414.8 453.4 C 415.4 450.5, 416.4 448.2, 418.1 446.5 C 419.4 445.2, 421 442.7, 421.6 441.1 C 424 435.6, 442 414.9, 446.5 412.6 C 447.9 411.9, 450.4 410.1, 452.1 408.5 C 453.8 407, 455.5 405.8, 455.9 405.8 C 456.4 405.8, 458.6 404.1, 460.9 402.1 C 463.2 400, 465.6 398.4, 466.1 398.4 C 466.7 398.4, 468.4 397.4, 469.9 396.3 C 471.5 395.2, 474.4 393.6, 476.5 392.9 C 478.6 392.1, 481.8 390.4, 483.7 389.1 C 485.6 387.8, 488.6 386.3, 490.4 385.6 C 492.1 385, 495.6 383.4, 498 382 C 500.5 380.7, 504.1 379.1, 506.2 378.6 C 508.2 378.1, 511.6 376.7, 513.7 375.6 C 515.8 374.6, 520.3 373.3, 523.6 372.8 C 526.9 372.3, 531.7 371.4, 534.2 370.8 C 539 369.7, 567.6 370.9, 579.9 372.8 C 586.8 373.8, 597.8 378.6, 600.6 381.9 C 601.6 383.2, 604.3 384.9, 606.4 385.7 C 611.7 387.7, 615 390.4, 627.9 402.9 C 637.4 412.1, 639.3 414.5, 642.2 420.2 C 644 423.8, 646.6 428.3, 647.9 430.3 C 649.2 432.2, 651 435.9, 651.9 438.4 C 652.8 441, 654.1 444, 654.8 445.1 C 655.5 446.2, 657 450.5, 658 454.6 C 659.1 458.8, 660.9 464.4, 662.1 467.1 C 663.4 470.1, 664.2 473.6, 664.2 476.1 C 664.2 478.4, 665.5 485.6, 667.2 492.2 C 670.6 505.9, 670.7 509.7, 670.6 566.3 C 670.5 583.2, 670.6 601.9, 670.6 607.8 C 671 645, 670.7 667.1, 669.9 670.6 C 669.4 672.7, 668.9 679.7, 668.7 686 C 668.6 694, 668.1 699.2, 667.1 702.9 C 665.8 707.4, 665.6 712.1, 665.5 733.4 C 665.4 747.3, 665 759, 664.7 759.5 C 664.4 760, 664 768.5, 663.7 778.4 C 663.1 809.2, 662 824.7, 660.1 829.2 C 659.6 830.6, 658.8 838.7, 658.4 847.7 C 657.6 866, 656.7 873.8, 654.8 878.9 C 654 881.1, 653.5 885.2, 653.5 889.2 C 653.5 893.3, 652.6 899.4, 651.4 904.9 C 650.2 909.9, 649 915.7, 648.6 917.7 C 648.3 919.7, 647.2 923.7, 646.2 926.5 C 645.2 929.3, 644.4 933.2, 644.4 935.2 C 644.4 939.4, 642.5 947.5, 640.8 950 C 640.1 951, 639 954.3, 638.3 957.3 C 635.1 971.1, 616.6 998.5, 607.3 1003.3 C 605.7 1004.1, 601.4 1007.5, 597.6 1010.6 C 593.9 1013.8, 590.6 1016.5, 590.3 1016.5 C 589.9 1016.5, 587.7 1017.7, 585.3 1019.3 C 582.1 1021.3, 579.3 1022.4, 575 1023 C 571.8 1023.5, 565.6 1025, 561.3 1026.4 C 549.7 1030, 538.7 1030.6, 523.5 1028.6 C 516.9 1027.7, 508.4 1027, 504.5 1027.1 C 500.5 1027.1, 496 1026.6, 493.8 1026 C 491.8 1025.3, 487.2 1024.4, 483.5 1023.9 C 479 1023.3, 475.4 1022.2, 472 1020.5 C 469.3 1019.1, 465.6 1017.5, 463.8 1016.9 C 461.9 1016.4, 458.5 1014.5, 456.1 1012.9 C 453.6 1011.2, 451.3 1009.9, 450.8 1009.9 C 449.8 1009.9, 442.4 1005.2, 436 1000.6 C 433.7 998.9, 430.5 997.3, 429.1 997 C 427.3 996.7, 423.3 993.8, 416.8 988.2 C 411.6 983.6, 405.5 978.5, 403.4 976.9 C 397.6 972.4, 390.9 964.2, 389.1 959.4 C 388.3 957.1, 386.4 954, 385.1 952.6 C 383.7 951.1, 382.2 948.3, 381.5 945.9 C 380.9 943.6, 379.5 940.4, 378.3 938.9 C 377.1 937.3, 375.6 934.4, 375 932.3 C 374.4 930.2, 373.1 927.5, 372.2 926.2 C 369.7 922.5, 368.7 918.7, 367.9 910 C 367.3 904.2, 366.6 900.9, 365.3 898.5 C 359.9 888.6, 360.5 841.5, 366.2 828.2 C 367.7 824.6, 368.7 820.9, 368.7 818.7 C 368.7 812.5, 370.1 809.7, 373.1 810 C 375.6 810.3, 375.7 810.5, 376 814.4 C 376.1 816.7, 375.9 821.9, 375.4 825.9 C 373.9 838.5, 375.2 856.4, 378 860.5 C 379.2 862.3, 380.8 865.4, 381.4 867.3 C 384.2 875.3, 410.1 897.8, 418 899.3 C 419.6 899.5, 424.3 901.1, 428.4 902.8 L 435.8 905.7 452.3 905.7 L 468.7 905.7 476.1 902.7 C 480.2 901.1, 485.4 899.5, 487.6 899.1 C 492.5 898.5, 493.2 898.1, 500.6 893.2 C 507.5 888.7, 523.7 871.7, 528.8 863.7 C 531.4 859.7, 533 855.8, 534.2 851 C 535.1 847.2, 536.7 842.6, 537.7 840.8 C 539.4 837.6, 539.5 836.4, 539.5 817.3 L 539.5 797.1 537.3 793 C 536.1 790.7, 534.5 786.6, 533.7 783.9 C 532.3 779, 525.6 767.1, 524.2 767.1 C 523.8 767.1, 522.1 765.1, 520.3 762.8 C 512 751.5, 502 743.4, 491.7 739.5 C 488.8 738.4, 484.9 736.6, 482.9 735.5 C 481 734.4, 477.5 733.1, 475.2 732.6 C 472.9 732.1, 468.1 730.8, 464.6 729.6 C 454.3 726.1, 433.9 726.4, 427 730 C 424.4 731.4, 420.7 732.7, 418.9 733 C 417.1 733.3, 413.5 734.8, 411 736.3 C 408.5 737.8, 405.1 739.4, 403.4 739.9 C 399.6 740.9, 390 747.2, 387.2 750.5 C 386 752, 383 754.4, 380.6 756.1 C 378.1 757.7, 376.1 759.3, 376.1 759.6 C 376.1 759.9, 373.3 763.1, 369.9 766.7 C 366.5 770.3, 362.5 775.1, 360.9 777.5 C 359.4 779.8, 357.8 781.9, 357.3 782.2 C 356.9 782.5, 355.9 784.7, 355.1 787 C 354.3 789.4, 352.8 792.7, 351.7 794.3 C 350.6 796, 349.4 799.9, 348.7 803.8 C 348 807.4, 346.6 812.2, 345.5 814.5 C 344.3 816.7, 343.1 820.6, 342.8 823 C 342.5 825.5, 341.5 829.8, 340.7 832.5 C 339.8 835.2, 339.1 839.3, 339.1 841.6 C 339.1 843.9, 338.7 848, 338.2 850.6 C 336 862.3, 341.5 901.9, 346.3 909.2 C 347 910.3, 348.1 913.6, 348.7 916.7 C 349.6 920.8, 350.5 922.9, 352.4 924.8 C 354.6 927.1, 355 928.1, 355.3 933 C 355.7 939.4, 356.8 942.8, 358.8 944.3 C 359.6 944.8, 362.4 949.7, 365 955.1 C 368.6 962.5, 371.2 966.6, 375.2 971.1 C 378.2 974.4, 382.7 979.6, 385.2 982.7 C 390.6 989.3, 406.3 1004.4, 411.5 1008 C 413.6 1009.3, 419.5 1012.5, 424.7 1015.1 C 429.9 1017.6, 435.1 1020.6, 436.1 1021.7 C 437.2 1022.9, 439.1 1024, 440.3 1024.3 C 441.6 1024.5, 444.5 1026, 446.8 1027.5 C 449.3 1029.1, 452.8 1030.5, 455 1030.8 C 457.1 1031.2, 460.3 1032.3, 462.1 1033.3 C 463.9 1034.3, 468.2 1036, 471.6 1037 C 475 1038, 479.1 1039.5, 480.7 1040.3 C 484.3 1042.2, 500.1 1046.1, 503.9 1046.1 C 505.5 1046.1, 508.9 1046.8, 511.4 1047.7 C 523 1051.7, 559 1050.6, 575.8 1045.7 C 578 1045.1, 583.4 1044.2, 587.6 1043.8 C 592.8 1043.2, 597 1042.2, 600 1040.9 C 602.5 1039.7, 607.7 1038.3, 611.6 1037.6 C 616 1036.9, 620.1 1035.6, 622.4 1034.3 C 624.3 1033.1, 628 1031.7, 630.5 1031.2 C 635.7 1030.1, 648.7 1024.1, 654.6 1020 C 656.8 1018.5, 659.1 1017.3, 659.7 1017.3 C 660.4 1017.3, 662.1 1016.2, 663.5 1014.9 C 665 1013.6, 667.8 1011.8, 669.7 1010.8 C 674.4 1008.4, 682.3 1002.8, 683.6 1000.9 C 684.2 1000.1, 686.7 998.2, 689.1 996.8 C 699.9 990.3, 704.8 985.8, 712.6 975.2 C 714.4 972.6, 717.7 969.1, 719.8 967.4 C 727.2 961.3, 736.8 951.8, 738 949.4 C 739.5 946.6, 747.3 937.3, 753 931.6 C 755.5 929.1, 758.3 924.9, 761.3 918.9 C 763.7 913.9, 766.2 909.3, 766.8 908.6 C 767.4 907.9, 770.4 902.5, 773.3 896.6 C 776.3 890.8, 779.5 885.2, 780.3 884.3 C 781.2 883.4, 782.6 880.6, 783.4 878.1 C 784.3 875.7, 786.1 871.8, 787.5 869.6 C 789 867.4, 790.1 865.1, 790.1 864.6 C 790.1 864.1, 791.7 861.6, 793.7 859.1 C 797.5 854.2, 798.7 851.3, 801.6 840.3 C 802.7 836.5, 804.7 830.6, 806.2 827.2 C 807.7 823.8, 809.3 818.6, 809.8 815.8 C 810.3 812.9, 811.5 809, 812.6 807.1 C 813.7 805.2, 815.2 800.6, 816 796.7 C 816.8 792.9, 818.2 787.3, 819.3 784.4 C 820.3 781.4, 822 774.4, 823 768.7 C 824 763.1, 825.6 756, 826.5 752.9 C 827.3 749.9, 828.4 743.7, 828.8 739.2 C 829.2 734.8, 830 729.3, 830.5 727.1 C 831 724.9, 831.5 717.3, 831.6 710.3 C 831.8 700.4, 832.1 697, 833.1 695 C 834.1 693.2, 834.4 690.3, 834.4 684.3 C 834.4 679.8, 834.8 673.7, 835.3 670.7 C 836.4 664.2, 835.4 645.8, 833.8 642.9 C 832.6 640.6, 831.6 632.9, 830.5 615.6 C 829.7 604, 826.8 587.1, 824.7 581.6 C 824.2 580.3, 823.9 577, 823.9 574.2 C 823.9 566.5, 822.5 559.6, 819.8 553.8 C 818 549.9, 817.1 546.4, 816.4 540.3 C 815.4 530.3, 814.6 527.2, 812 522.5 C 810.9 520.5, 809.8 517.6, 809.4 516 C 808.6 512.1, 802.8 500.6, 800 497.4 C 798.5 495.6, 797.5 493.4, 797.1 490.6 C 796.7 487.8, 795.9 485.9, 794.5 484.6 C 793.4 483.6, 790.7 478.9, 788.5 474.2 C 783.9 464.7, 778.7 456.9, 772.4 450.2 C 770.1 447.7, 767.2 444.2, 766 442.4 C 764.8 440.6, 761.2 436.9, 758.2 434.2 C 755.1 431.4, 751.4 427.6, 749.9 425.5 C 740.6 412.3, 731.5 403.9, 719.8 397.4 C 717.1 395.9, 712.8 392.6, 710.3 390 C 706.8 386.5, 703.7 384.4, 696.7 381.1 C 691.7 378.7, 686.5 375.9, 685.1 374.8 C 683.7 373.8, 680.7 372.2, 678.5 371.4 C 676.3 370.5, 673.1 368.9, 671.5 367.8 C 669.4 366.4, 666.8 365.5, 663.4 365.1 C 659.7 364.8, 657 363.9, 653.6 361.8 C 650.5 359.9, 647.1 358.7, 643.3 358.1 C 640.1 357.5, 636.8 356.7, 636 356.2 C 635.1 355.8, 630 355.1, 624.8 354.7 C 619.5 354.3, 612.8 353.4, 609.9 352.7 C 600.1 350.4, 563.9 348.8, 552.1 350.2 C 546.5 350.8, 538.1 351.6, 533.3 351.9 C 528.1 352.2, 522.2 353.2, 518.5 354.3 C 510.2 356.9, 501.8 358.9, 499.3 358.9 C 498.2 358.9, 495.2 359.9, 492.7 361.2 C 490.2 362.6, 486 364.3, 483.4 365 C 480.8 365.8, 477.4 367.3, 476 368.4 C 474.5 369.5, 470.9 370.9, 467.8 371.6 C 462.1 373, 457.3 375.8, 453.1 380.2 C 451.7 381.7, 448.6 383.8, 446.2 384.9 C 439.3 387.9, 397.7 430.4, 395.1 437 C 393.3 441.5, 391.9 442.8, 388.9 442.8 C 383.3 442.8, 381.9 438.1, 381.9 419.3 C 382 399.1, 383.3 375.7, 384.8 369.6 C 386.5 362.1, 388.6 338.8, 388.4 328.4 C 388.2 317.9, 389.8 300.3, 391.6 293 C 392.3 290.1, 393.1 282.6, 393.4 276.5 C 394.8 250.4, 397 223.8, 398.3 218.5 C 399.9 212, 401.7 191.9, 401.7 180.2 C 401.6 171.4, 402 167, 403 163.7 C 403.7 161.3, 404.4 156.6, 404.4 153.4 C 404.7 142, 408.9 140.1, 416.4 148.1 C 418.9 150.8, 422.5 153.7, 424.3 154.6 C 426.1 155.5, 428.3 157, 429.2 158 C 430.1 159, 432.7 160.8, 435 161.9 C 437.2 163, 440 164.8, 441.1 165.8 C 443.9 168.2, 452.1 173.1, 457.1 175.3 C 459.3 176.2, 462.1 177.7, 463.3 178.5 C 464.5 179.3, 467.6 180.7, 470.2 181.4 C 472.8 182.2, 476.7 183.9, 478.8 185.2 C 481.4 186.8, 483.7 187.7, 486 187.7 C 489.2 187.7, 490.3 188, 499.6 191.8 C 502.1 192.8, 508.2 194.1, 513.3 194.7 C 518.9 195.3, 524.6 196.5, 527.7 197.8 C 539.6 202.4, 585.4 202.5, 599.2 197.8 C 601.2 197.1, 606.6 196.2, 611.1 195.8 C 623.6 194.8, 631 193.5, 635.2 191.7 C 637.4 190.7, 642.4 189.2, 646.5 188.4 C 650.6 187.5, 655.1 186, 656.6 185.2 C 658 184.3, 661.8 182.9, 664.9 181.9 C 668 181, 671.2 179.5, 672.1 178.5 C 673 177.6, 675.6 175.9, 678.1 174.8 C 680.5 173.7, 683.8 171.7, 685.3 170.4 C 686.9 169, 688.6 167.9, 689.1 167.9 C 689.7 167.9, 692 166.6, 694.2 165 C 696.4 163.4, 698.7 162.1, 699.2 162.1 C 699.8 162.1, 703.3 159.1, 707.1 155.3 C 711 151.6, 716.9 146.5, 720.4 144 C 733.4 134.7, 735.8 132.8, 739 128.7 C 740.8 126.3, 742.8 123.2, 743.5 121.7 C 744.1 120.1, 746 118, 747.6 116.9 C 749.3 115.7, 754 110.3, 758.1 104.8 C 762.2 99.3, 766.1 94.3, 766.8 93.7 C 767.5 93.2, 769.1 90.6, 770.4 88 C 771.7 85.4, 773.2 83, 773.7 82.7 C 774.1 82.4, 775.3 80.7, 776.2 78.9 C 777.1 77.1, 779.1 74, 780.7 71.9 C 782.3 69.9, 783.5 67.7, 783.5 67.1 C 783.5 66.5, 784.5 64.6, 785.7 62.9 C 788.6 58.6, 795.9 44.6, 795.9 43.2 C 795.9 42.6, 797.2 39.6, 798.8 36.6 C 802.3 30.1, 802.4 26.6, 799.1 24.8 C 795.8 22.9, 792.9 24.3, 786.1 30.8 C 775 41.4, 767.6 47.5, 763.7 49.3 C 761.6 50.3, 759 52, 758 53.1 C 756.9 54.2, 755.6 55.1, 755 55.1 C 754.4 55.1, 752.5 56.4, 750.8 57.9 C 749.1 59.4, 746.2 61.5, 744.3 62.4 C 742.4 63.4, 739.5 65.1, 738 66.1 C 736.4 67.2, 733.5 68.3, 731.6 68.7 C 729.6 69, 726.2 70.3, 723.9 71.6 C 721.6 72.9, 717.5 74.5, 714.7 75.2 C 712 76, 707.6 77.5, 705.1 78.7 C 701.5 80.3, 698.2 80.9, 691.2 81.5 C 686.1 81.9, 680.4 82.6, 678.6 83 C 674.4 84, 651.5 84, 647.7 83.1 C 646.1 82.7, 639.9 82, 633.7 81.5 C 624.4 80.7, 621.8 80.2, 617.3 78.2 C 614.3 76.9, 609.6 75.2, 606.9 74.5 C 604 73.8, 599.4 72.1, 596.6 70.8 C 593.7 69.4, 590.3 68.3, 589 68.3 C 586.4 68.3, 582.7 66.6, 581.1 64.6 C 580.4 63.9, 577.9 62.1, 575.4 60.8 C 567.4 56.6, 562.4 53.2, 556.2 47.9 C 552.9 45, 547.1 40.5, 543.4 37.8 C 539.7 35.1, 535.1 31, 533.4 28.8 C 531.6 26.5, 526.7 20.9, 522.5 16.4 C 518.3 11.8, 514.2 6.9, 513.4 5.3 C 510.6 -0.1, 505.6 -1.4, 499.2 1.5 M 104.4 28.9 C 100.4 33.3, 98 38.1, 98 42 C 98 43.6, 96.7 47.5, 95.2 50.6 C 93.7 53.8, 91.8 58.6, 91.1 61.3 C 89 69.5, 84.9 80.7, 83.1 83.2 C 82.2 84.5, 80.2 89.3, 78.6 94 C 72.5 112.4, 70.6 117.4, 68.7 120.7 C 67.6 122.6, 66.4 126, 66.2 128.2 C 65.5 134.1, 64.2 137.6, 61.7 140.5 C 60.5 141.9, 59 144.5, 58.4 146.2 C 57.9 148, 56.6 151.1, 55.5 153.1 C 54.5 155.1, 53.3 158.8, 52.8 161.2 C 52.2 163.9, 50.9 166.7, 49.5 168.4 C 48 170, 46.7 172.8, 46.2 175.3 C 45.7 177.6, 44.4 180.7, 43.3 182.2 C 42.2 183.6, 40.9 186.3, 40.4 188.2 C 39.9 190.2, 38 193.4, 36.3 195.4 C 34.5 197.4, 32.8 200.2, 32.5 201.6 C 32.2 203, 30.5 206.1, 28.7 208.4 C 27 210.8, 25.5 213, 25.5 213.4 C 25.5 213.8, 24.1 216.2, 22.3 218.8 C 20.6 221.3, 18.1 225.1, 16.8 227.1 C 15.5 229.1, 12.8 232.5, 10.9 234.6 C -1.5 248.4, -2.2 251.2, 4.6 259.6 C 10.2 266.5, 14.4 265.4, 20.9 255.4 C 22.8 252.3, 27.4 246, 31.1 241.4 C 34.8 236.8, 38.7 231.3, 39.9 229.1 C 41.9 225.3, 44.9 221, 50.8 213.2 C 52.3 211.2, 53.5 209.3, 53.5 208.8 C 53.5 208.3, 54.4 206.8, 55.4 205.4 C 56.5 204, 57.8 201.4, 58.4 199.6 C 59 197.8, 60.5 194.8, 61.8 193 C 63 191.2, 64.5 188.1, 65 186.2 C 65.5 184.2, 67.3 180.4, 69.1 177.8 C 70.8 175.1, 72.5 171.5, 72.8 169.8 C 73.1 168.1, 74.4 165, 75.7 163 C 80.4 155.5, 85.6 144.2, 85.6 141.7 C 85.6 137.2, 87.7 133.3, 90 133.3 C 91.7 133.3, 92.5 134.3, 95.1 139.3 L 98.1 145.4 96.4 151.1 C 95.3 155.1, 94.6 160.4, 94.3 169.1 C 94.1 175.9, 93.4 187.3, 92.9 194.4 C 92.1 204.8, 92.1 208.6, 93 214.2 C 93.8 219.8, 93.9 222.2, 93.1 226.4 C 92.5 229.6, 92 242.4, 91.8 258.4 C 91.6 273.1, 91.2 289.1, 91 293.8 C 90.7 298.6, 90.2 315.6, 89.7 331.7 C 89.2 347.8, 88.4 365.2, 88 370.4 C 87.5 375.6, 87 387.6, 86.9 397.1 C 86.7 406.6, 86.4 432.7, 86 455.1 C 85.7 477.6, 85.1 497.4, 84.7 499.3 C 84.2 501.5, 84.3 504.4, 84.9 507.5 C 85.5 510.9, 85.6 520.9, 85.1 541.1 C 84.8 557, 84.4 575, 84.3 581.2 C 84.3 587.4, 83.8 594, 83.2 596.2 C 82.3 599.1, 82.3 600.8, 83 603.6 C 84.2 608.3, 84.2 612.4, 83.1 615.4 C 82 618.2, 81.5 632.2, 81.1 667.5 C 81 682.2, 80.4 698.7, 79.9 704.1 C 79.2 711.6, 79.2 715.8, 79.9 721.6 C 80.6 727.3, 80.6 730.8, 79.9 735.4 C 79.4 738.8, 79 749.7, 79 759.5 C 78.9 770.5, 78.5 779.7, 77.8 783.4 C 77.2 787.3, 77 790.6, 77.5 792.5 C 77.8 794.1, 77.8 802.9, 77.5 811.9 C 77.1 821, 76.8 830.8, 76.8 833.7 C 76.7 836.7, 76.3 844.5, 75.7 851 C 74.4 866.4, 74.2 871.8, 73.8 912.4 C 73.3 954.2, 72.5 977.1, 71.5 981.8 C 70 988.5, 63 997, 52.4 1004.8 C 47.1 1008.7, 45.9 1009.2, 40.1 1010.8 C 33.9 1012.3, 31.3 1018.8, 35.6 1021.8 C 38 1023.5, 49.7 1022.7, 56.3 1020.4 L 61.1 1018.7 68.6 1020.5 C 74.9 1022, 78 1022.3, 88.1 1022.1 C 94.6 1022, 105.7 1022.4, 112.7 1023 C 124 1023.9, 126 1023.9, 132.2 1022.7 C 137.5 1021.6, 140.1 1021.5, 143.8 1022.1 C 149.7 1023.1, 168.5 1023.7, 209.9 1024.3 C 227.3 1024.5, 243.3 1024.9, 245.4 1025.2 C 250.9 1025.8, 255.8 1024.3, 256.5 1021.8 C 257.2 1018.9, 256.1 1018, 247.1 1013.5 C 242.2 1011, 237.7 1008, 235.4 1005.7 C 231.7 1002.1, 230.7 1000.5, 222.1 985.2 L 217.7 977.4 217.8 888.1 C 217.8 839, 218.1 788.4, 218.5 775.7 C 219.1 751.6, 219.5 726.4, 220 691.8 C 220.2 680.4, 220.7 669.5, 221.3 667.4 C 222.7 661.7, 224.3 552.3, 223.1 544.9 C 222.7 542.2, 222.7 538.7, 223 536.9 C 223.4 535.2, 223.9 515, 224.2 492.2 C 224.8 443, 226.1 392, 226.9 390.8 C 227.2 390.3, 227.3 386.1, 227.3 381.4 C 227.2 376.3, 227.7 370.6, 228.4 367.4 C 229.4 363.1, 229.5 361.1, 228.8 357.1 C 228.2 353.6, 228.1 348.4, 228.8 339.2 C 229.6 326.8, 229.8 315.5, 230.9 247.7 C 231.5 210.4, 232.7 171.2, 233.7 157.2 C 236.3 121.5, 237.1 60.5, 235.1 55.2 C 234.4 53.3, 233.7 50.3, 233.7 48.6 C 233.7 41.6, 222.7 31.1, 213.6 29.6 C 211.2 29.2, 194.4 28.7, 176.4 28.4 C 144.4 27.9, 118.4 26.8, 111.3 25.8 C 108 25.4, 107.6 25.5, 104.4 28.9']], // 15
  [889.7, 1000, ['M 100 0 L 202 0 C 217 0, 225 9, 225 26 L 225 950 C 225 976, 238 989, 256.4 993 C 252 998, 246 1000, 238 1000 L 48 1000 C 40 1000, 35 998, 32 994 C 54 990, 84 978, 84 950 L 84 108 C 78 114, 72 128, 66 144 C 56 170, 42 198, 24 222 C 18 230, 14 235, 10 237 C 3 238, 0 233, 0 224 C 8 204, 22 182, 36 162 C 48 144, 58 124, 66 102 C 76 72, 86 34, 100 0 Z', 'M 638.5 1.2 C 603.5 3.9, 561 12, 528.5 30.2 C 496 48.4, 467.7 76, 443.5 110.3 C 419.3 144.5, 399 190.3, 383.5 235.4 C 368 280.4, 358 331.2, 350.5 380.5 C 343 429.7, 337.5 473.8, 338.5 530.6 C 339.5 587.3, 344 664, 356.5 720.7 C 369 777.4, 387.3 828.3, 413.5 870.8 C 439.7 913.3, 480.2 954.4, 513.5 975.9 C 546.8 997.4, 576.8 1000.7, 613.5 999.9 C 650.2 999.1, 694.7 992.4, 733.5 970.9 C 772.3 949.4, 821.3 898.3, 846.5 870.8 C 871.7 843.3, 877.5 832.5, 884.5 805.8 C 891.5 779, 889.8 750.7, 888.5 710.7 C 887.2 670.7, 892.3 605.6, 876.5 565.6 C 860.7 525.6, 824.8 495.8, 793.5 470.5 C 762.2 445.2, 721.8 422.5, 688.5 413.5 C 655.2 404.5, 617.2 411.5, 593.5 416.5 C 569.8 421.5, 562.2 434.5, 546.5 443.5 C 538.5 443.2, 526.2 466.3, 522.5 442.5 C 518.8 418.7, 522.8 346.6, 524.5 300.4 C 526.2 254.2, 526 203.6, 532.5 165.3 C 539 127, 548.3 93.8, 563.5 70.2 C 578.7 46.7, 599.3 31.7, 623.5 24.2 C 647.7 16.7, 682.7 16.2, 708.5 25.2 C 734.3 34.2, 755.2 60.5, 778.5 78.3 C 787.2 104, 810.3 147.6, 804.5 155.3 C 798.7 163, 767 128.1, 743.5 124.3 C 720 120.5, 681.8 118.8, 663.5 132.3 C 645.2 145.8, 635.2 180.6, 633.5 205.3 C 631.8 230.1, 638.5 263.7, 653.5 280.4 C 668.5 297.1, 698.5 308.7, 723.5 305.4 C 748.5 302.1, 785.7 281.2, 803.5 260.4 C 821.3 239.6, 828.8 208.6, 830.5 180.3 C 832.2 152, 828.8 118, 813.5 90.3 C 798.2 62.5, 767.7 29, 738.5 14.2 C 709.3 -0.6, 673.5 -1.5, 638.5 1.2 Z M 630.5 438.5 C 610.5 439.5, 571.8 441.5, 553.5 458.5 C 535.2 475.5, 527.5 501.8, 520.5 540.6 C 513.5 579.3, 513.2 645.6, 511.5 690.7 C 509.8 735.7, 507.3 770.7, 510.5 810.8 C 513.7 850.8, 513.2 902.5, 530.5 930.8 C 547.8 959.2, 589 979.2, 614.5 980.9 C 640 982.6, 667.8 970.9, 683.5 940.9 C 699.2 910.8, 703.7 850.8, 708.5 800.8 C 713.3 750.7, 712.5 688.2, 712.5 640.6 C 712.5 593.1, 715 546.9, 708.5 515.6 C 702 484.2, 686.5 465.3, 673.5 452.5 C 660.5 439.7, 650.5 437.5, 630.5 438.5 Z']], // 16
  [803.1, 993.8, ['M 685.9 1 C 682.1 1.3, 611 2.2, 528.1 3 C 372.3 4.4, 369 4.6, 363.2 11 C 359 15.7, 358.1 37.6, 357.8 136 C 357.6 225.3, 357.7 227.3, 365.1 229.1 C 373.8 231.3, 379.7 221.6, 379.7 205.1 C 379.7 199.7, 380.9 194.3, 383.3 189.3 C 387.6 180.5, 401.2 160.9, 403.2 160.9 C 403.9 160.9, 409 157.9, 414.4 154.1 C 432.4 141.8, 450.1 139.3, 493.8 142.9 C 572.9 149.5, 606.5 150.6, 620.3 146.9 C 626.5 145.3, 638.5 140.3, 661.9 129.7 C 669.4 126.3, 686.3 111.9, 702.1 95.4 C 733.2 63.1, 747.2 50, 750.9 50 C 756.8 50, 755.8 57, 748.5 67.2 C 745.1 71.9, 740.4 79.2, 738 83.4 C 735.6 87.5, 731.2 93.8, 728.4 97.3 C 725.5 100.8, 721.5 106.9, 719.4 110.8 C 715.6 118.1, 705.6 134.1, 698.2 144.8 C 696 148.1, 689.3 158.9, 683.3 168.8 C 639.5 241.2, 637.6 244.5, 614.4 289.1 C 607.9 301.5, 598 320.5, 592.5 331.2 C 580.5 354.2, 566.5 384.5, 551.4 420.3 C 545.4 434.5, 536.4 455.2, 531.4 466.4 C 526.4 477.6, 521 490.6, 519.6 495.3 C 518.1 500, 515.6 506, 514 508.6 C 512.4 511.2, 509.3 520.2, 507.2 528.5 C 505 536.8, 501.6 547, 499.5 551.1 C 497.4 555.2, 495.2 561, 494.6 564.1 C 494.1 567.1, 490.9 577.6, 487.5 587.5 C 477.7 616.6, 470.9 640.4, 468.1 655.4 C 466.6 663, 463.4 675.7, 461 683.5 C 458.6 691.3, 455.1 703.6, 453.3 710.9 C 451.5 718.2, 448.6 729.5, 447 735.9 C 440.6 761.4, 432.9 795, 431.2 804.7 C 430.3 810.3, 428.2 819.4, 426.5 825 C 423.2 836.5, 417.5 866.6, 408.4 920.3 C 407 928.5, 405.3 938.7, 404.5 943 C 403.7 947.3, 403.5 952.5, 403.9 954.7 C 404.4 956.8, 403.3 964.1, 401.5 970.9 C 395.4 994.4, 395.6 994.5, 450.6 991.5 C 474.3 990.1, 510.6 989.1, 531.1 989.1 C 582.7 989.1, 584.4 988.3, 584.4 964.1 C 584.4 955.9, 585.4 941, 586.6 931.2 C 587.9 921.3, 589.7 903.4, 590.6 891.4 C 591.5 879.4, 593 865.3, 593.8 860.2 C 594.6 855, 596 839.1, 596.8 824.8 C 598.3 798.8, 599.9 783.6, 604.1 753.1 C 605.4 744.1, 607.1 730.4, 608 722.7 C 609.8 706.1, 614.8 675.3, 618 660.9 C 619.3 655.4, 621 642, 622 631.2 C 622.9 620.5, 626 601.2, 628.9 588.3 C 631.8 575.4, 634.6 560.3, 635.1 554.7 C 635.7 549.1, 637.8 538.5, 639.9 531.2 C 641.9 524, 645.4 507.4, 647.6 494.5 C 649.8 481.6, 653 466.5, 654.7 460.9 C 656.4 455.4, 658.8 445.9, 660 439.8 C 663.4 422.4, 678 365.7, 680.7 359.5 C 682 356.4, 683.7 349.7, 684.6 344.6 C 685.4 339.6, 688.1 330.1, 690.6 323.6 C 695.6 310.5, 701.1 292.2, 707.7 267.2 C 711.8 251.7, 721.6 222.2, 733.8 189.1 C 736.8 180.9, 741 168.2, 743.1 160.9 C 745.2 153.6, 748.7 144.1, 750.9 139.8 C 753 135.6, 756.5 127.1, 758.5 121.1 C 764.1 104.5, 769.7 91.1, 776.4 78.1 C 779.7 71.7, 783.3 63.7, 784.4 60.3 C 785.5 57, 789.7 47.5, 793.9 39.2 C 803.7 19.7, 804.9 12.6, 799.5 7.1 C 795.1 2.8, 794 2.6, 766.4 2.1 C 757.8 1.9, 737.8 1.5, 721.9 1.1 C 706 0.7, 689.8 0.7, 685.9 1 M 119.5 7.7 C 98 8.2, 79.4 9.1, 78.1 9.8 C 72.7 12.5, 64.1 34.2, 60.2 54.7 C 58.7 62.9, 56 74.8, 54.4 81.2 C 46 113.3, 42.3 126.3, 40.1 132 C 38.7 135.5, 36.5 143.1, 35.2 149 C 33.9 154.9, 31 164.3, 28.7 169.8 C 26.5 175.4, 23 185, 21.1 191.2 C 19.1 197.3, 13.8 210.7, 9.3 221 C -0.7 243.8, -1.6 249.4, 3.1 256.9 C 7.4 263.9, 12 267.2, 17.4 267.2 C 22.3 267.2, 30.6 260.8, 32.2 255.8 C 32.8 253.9, 35.9 246.7, 39.1 239.8 C 42.4 233, 47.9 218.2, 51.5 207.1 C 58.3 185.6, 61.2 179.7, 64.8 179.7 C 69.8 179.7, 70.3 185.7, 70.3 257.7 C 70.3 297.3, 70.6 331.3, 71 333.2 C 73.2 343.1, 75.1 422, 76 536.7 C 76.6 607.2, 77.2 669.4, 77.3 675 C 77.6 690.1, 77.8 904, 77.5 926.6 C 77.2 952.9, 76.9 953.5, 52 967.4 C 45.7 970.9, 43.8 972.8, 43.8 975.6 C 43.8 983.3, 43 983.2, 132.5 983.8 C 178.6 984.1, 220.2 985, 224.9 985.8 C 235.6 987.5, 243.3 985.5, 245.6 980.4 C 247.8 975.7, 245.2 972.4, 233.6 964.9 C 221.9 957.3, 219.2 953.5, 213.9 937.4 L 209.2 922.7 207.8 851.6 C 207 812.5, 205.9 610, 205.4 401.6 C 204.4 34.3, 204.2 22.5, 201.4 16.9 C 196.1 6.4, 191.9 5.9, 119.5 7.7']], // 17
  [908, 1000, ['M 100 0 L 202 0 C 217 0, 225 9, 225 26 L 225 950 C 225 976, 238 989, 256.4 993 C 252 998, 246 1000, 238 1000 L 48 1000 C 40 1000, 35 998, 32 994 C 54 990, 84 978, 84 950 L 84 108 C 78 114, 72 128, 66 144 C 56 170, 42 198, 24 222 C 18 230, 14 235, 10 237 C 3 238, 0 233, 0 224 C 8 204, 22 182, 36 162 C 48 144, 58 124, 66 102 C 76 72, 86 34, 100 0 Z', 'M 578.4 2.6 C 569.6 3.9, 558 6.5, 552.5 8.5 C 547.1 10.4, 539.5 13, 535.8 14.2 C 492 28.5, 459.2 49.6, 422.3 87.1 C 387.8 122.2, 375 146.3, 363.5 197.9 C 358.4 221, 357.6 277.1, 362.1 292.2 C 363.8 297.7, 366.2 307, 367.6 312.9 C 371.4 329.4, 385.1 357.5, 396.7 372.6 C 399.1 375.6, 403.5 381.8, 406.4 386.2 C 416.3 401, 431.5 418.2, 439.8 424.2 C 444.3 427.4, 450.9 432.6, 454.3 435.6 C 461 441.6, 500.8 462.8, 514.4 467.5 C 533.3 474.1, 531.8 482.6, 510.8 487.1 C 502.1 489, 478.9 500.5, 463.5 510.6 C 457.6 514.4, 448.1 520.5, 442.4 524 C 409.1 544.7, 365.6 607.2, 351 655.3 C 334.3 710.4, 334.2 779.9, 350.7 809.9 C 352.7 813.6, 354.8 819.5, 355.4 823.1 C 356 826.8, 359.3 833.8, 363 839.5 C 366.6 845.1, 370 851.3, 370.6 853.4 C 372.9 862.6, 402.1 899.2, 413.9 907.8 C 417.7 910.6, 425.9 917.4, 432.1 923 C 438.3 928.6, 446.4 935, 450.2 937.3 C 453.9 939.6, 460.2 944.3, 464.1 947.7 C 474.8 957.1, 484.5 963.3, 495.2 967.3 C 500.5 969.3, 509.2 973.3, 514.6 976.2 C 553 996.8, 611.1 1005.1, 659.1 996.8 C 696.2 990.3, 715.1 984.6, 755 967.6 C 789.3 953, 833.4 918, 853 889.7 C 883.9 845.2, 889.9 833.8, 895 809.5 C 896.9 800.9, 899.7 789, 901.4 783.2 C 905.6 768.7, 907.2 757.3, 907.9 737.5 C 908.2 728.1, 908 723.8, 907.4 727.6 C 906.6 732.9, 906.1 729.7, 905.3 713.9 C 904.1 690.3, 897.2 658.1, 888.4 635.4 C 885.5 627.9, 882.7 620.2, 882.1 618.3 C 877.3 602.6, 830.2 541.6, 814.5 530.8 C 810.6 528.2, 804.7 523.6, 801.4 520.6 C 785.8 506.6, 762.4 493.3, 746.6 489.5 C 733.6 486.4, 729.1 483.6, 729.1 478.9 C 729.1 473.6, 733 471.2, 748.7 466.8 C 766.2 461.8, 775.1 456.7, 814.2 429.6 C 841.2 410.8, 870.8 370.4, 890.5 325.6 C 897.9 308.9, 905.7 264.2, 905.6 239.2 C 905.6 207.4, 897.6 168, 887.2 147.8 C 883.9 141.6, 881.3 135.8, 881.3 134.8 C 881.3 129.2, 852.6 90.4, 834.2 71 C 820.2 56.3, 776 27.3, 764.5 25.2 C 761.4 24.7, 749.9 21.2, 739 17.5 C 701.3 4.7, 679.6 1.3, 634 0.8 C 604.5 0.4, 590.3 0.9, 578.4 2.6 M 609.2 30.6 C 581.8 36, 550.3 63.3, 536.5 93.7 C 525.3 118.3, 516 163.4, 515.9 193.7 C 515.9 205.4, 515 218.1, 513.7 223.8 C 510.1 240.2, 510.6 306.1, 514.5 325.8 C 516.2 334.6, 517.5 347.4, 517.5 355.6 C 517.5 372.4, 520.2 381.8, 530.8 402.3 C 539.7 419.7, 555.5 437, 565 439.8 C 568.6 440.9, 575.5 443.8, 580.3 446.2 C 594.1 453.2, 635.6 459.3, 652 456.8 C 686.7 451.5, 700.5 445.2, 718.6 426.7 C 730.2 414.8, 731.9 412.4, 733.4 405.3 C 734.4 400.9, 737 393, 739.2 387.8 C 746 371.7, 748.9 359.3, 748.9 346.3 C 748.9 339.6, 750 328, 751.5 320.5 C 754.4 304.7, 754.8 234.2, 751.9 221.5 C 751 217.6, 749.7 199.2, 748.9 180.7 C 746.7 131.1, 740.8 104.3, 727.7 84.9 C 725.3 81.4, 720.8 73.7, 717.6 67.9 C 708 50.1, 695.5 40.7, 669.9 31.8 C 660.9 28.7, 622.6 27.9, 609.2 30.6 M 597.4 491.2 C 577.9 492.6, 561 496.5, 552.5 501.6 C 526 517.9, 508.2 547.1, 497.7 591.4 L 493 611.2 491.8 672.8 C 489.9 774, 491.9 842.8, 497.4 873.8 C 499.9 887.7, 503.1 901.4, 504.6 904.3 C 518.6 931.9, 544.4 953.9, 574.6 964 C 587.5 968.3, 590 968.6, 617.2 969.2 L 646.1 969.8 666.4 963.8 C 690 956.8, 693.4 954.6, 714.6 933.9 C 731.3 917.5, 739.8 904.1, 742.8 889.3 C 747.7 865.1, 751.9 845.8, 754.2 837.2 C 756.6 828.2, 756.8 819.3, 756 733.7 C 755.5 682.2, 754.5 636.7, 753.7 632.5 C 753 628.3, 751.2 619, 749.9 611.9 C 748.5 604.8, 746.7 593.7, 745.8 587.2 C 744.3 576.6, 734.9 546.8, 730.4 538.5 C 724.8 528, 706.5 508.9, 697.6 504.1 C 678.8 494.1, 636.2 488.6, 597.4 491.2']], // 18
  [877.6, 1045.7, ['M 591.8 0.8 C 581.5 1.4, 572.9 2.9, 565.3 5.3 C 562.2 6.3, 556.5 7.4, 552.6 7.7 C 547.8 8.1, 544.4 8.9, 541.2 10.3 C 538.8 11.5, 535 12.9, 532.8 13.5 C 530.6 14.1, 527.7 15.5, 526.2 16.6 C 524.8 17.7, 521.9 19.1, 519.9 19.6 C 518 20.1, 515 21.4, 513.5 22.4 C 511.9 23.4, 508.6 25.2, 506.1 26.4 C 501.5 28.6, 491.4 35.4, 484.9 40.7 C 482.9 42.4, 480.1 44.4, 478.8 45.2 C 467.1 52.5, 445.4 73.3, 440.2 82.3 C 439 84.4, 437 87.6, 435.8 89.3 C 434.5 91.1, 433.5 92.9, 433.5 93.4 C 433.5 94, 432.3 95.8, 430.8 97.6 C 427.4 101.7, 421.8 109, 417.3 115.4 C 415.3 118.2, 412.5 121.7, 411.1 123.3 C 407.1 127.7, 402.4 135, 401.5 138.5 C 401 140.2, 399.4 143.3, 398 145.3 C 396.6 147.3, 394.5 151.1, 393.5 153.6 C 392.5 156.2, 391.2 158.7, 390.6 159.2 C 390.1 159.6, 388.9 161.8, 388.1 163.9 C 387.3 166, 385.6 169.3, 384.4 171.3 C 383.1 173.3, 381.9 176, 381.6 177.4 C 381.3 178.8, 379.8 182.4, 378.3 185.4 C 376.6 189, 375.4 192.6, 375.1 196 C 374.7 199.7, 373.7 202.7, 371.8 206.2 C 370 209.5, 368.7 213.2, 368.2 216.7 C 367.8 220, 366.4 224.1, 364.9 227.1 C 362.9 230.8, 362.2 233.7, 361.6 239.1 C 360.8 246.8, 358.1 261.6, 356.7 266.1 C 356.2 267.7, 355.5 273.4, 355.1 278.8 C 354.8 284.2, 353.8 291.9, 353.1 295.9 C 352 301.4, 351.8 305.6, 352.1 312.4 C 352.4 319.2, 352.1 324.1, 351 330.9 C 348.9 344.1, 349.5 360.3, 352.5 365.9 C 354.3 369.5, 354.6 371.2, 355.1 383.5 C 355.5 393.4, 356 398, 357 400.2 C 357.8 401.9, 358.4 404.6, 358.4 406.3 C 358.4 408, 359.1 412.3, 360 415.9 C 360.9 419.5, 361.6 423, 361.6 423.8 C 361.6 424.5, 362.8 427.2, 364.1 429.8 C 365.9 433.1, 366.8 436.2, 367.3 440.8 C 367.7 444.3, 369 449.5, 370.2 452.4 C 371.4 455.2, 373 460.4, 373.9 463.8 C 374.8 467.3, 376.8 472.8, 378.4 476 C 379.9 479.3, 381.2 482.5, 381.2 483.2 C 381.2 484.3, 385.1 491.3, 389.9 499 C 391 500.6, 392.7 504, 393.8 506.3 C 397 513.6, 401.3 519.9, 410.3 530.5 C 411.7 532.1, 413.4 534.6, 414.1 536 C 416.1 539.8, 422.6 546.7, 427.3 549.9 C 434.3 554.6, 440.9 560.1, 448.6 567.6 C 452.6 571.5, 457.3 575.5, 458.9 576.4 C 460.6 577.2, 462.2 578.3, 462.5 578.8 C 462.8 579.3, 465.2 580.8, 468 582.1 C 470.7 583.4, 473.7 585.2, 474.6 586 C 475.6 586.9, 478 588.4, 480 589.4 C 482 590.4, 484.6 591.9, 485.8 592.8 C 487 593.6, 490.1 594.8, 492.8 595.4 C 495.4 596, 500.1 597.9, 503.1 599.5 C 506.2 601.1, 509.2 602.5, 509.9 602.5 C 510.6 602.5, 513.4 603.7, 516.3 605.2 C 520.8 607.6, 522.5 608, 529.9 608.5 C 534.6 608.8, 541.2 609.9, 544.7 610.8 C 550.5 612.4, 551.6 612.4, 557.8 611.5 C 563.5 610.6, 565.4 610.7, 570.5 611.8 C 578.8 613.6, 588 613.4, 593.8 611.4 C 598.7 609.8, 609 608.2, 615.5 608.1 C 617.5 608.1, 620.6 607.5, 622.5 606.8 C 624.2 606.1, 628.7 604.5, 632.4 603.2 C 636.1 601.9, 640.6 600.1, 642.4 599.2 C 644.2 598.3, 647.6 596.8, 650.1 595.9 C 652.5 595, 655.9 593.1, 657.6 591.8 C 659.3 590.5, 661.1 589.4, 661.7 589.4 C 666.1 589.4, 693.9 571.5, 706.9 560.2 C 710.2 557.4, 711.9 556.9, 713.3 558.6 C 714.6 560.2, 713.8 713.3, 712.4 737.1 C 711.8 747.2, 711.4 761.3, 711.6 768.4 C 712 780.1, 711.9 781.6, 710.3 785.2 C 708.3 790, 707.9 796, 707.3 839.6 C 707 867.4, 706.2 881.1, 705 883 C 703.7 885.2, 701.9 894.2, 701.2 901.4 C 700.7 908.4, 700.2 909.9, 697.9 913.5 C 695.7 917, 695.2 918.8, 694.6 924.7 C 693.9 932, 688.4 949, 684.9 954.8 C 684 956.2, 682.7 958.8, 682.1 960.7 C 680.8 964.4, 667.3 985.3, 666.3 985.3 C 665.9 985.3, 663.9 986.9, 661.9 988.8 C 654.6 995.6, 653.2 996.7, 648.4 999.9 C 645.6 1001.8, 641.4 1004.1, 638.9 1005.2 C 636.4 1006.3, 633.1 1008.2, 631.6 1009.3 C 630.2 1010.4, 626.8 1012.1, 624.1 1013.1 C 621.4 1014.1, 618.8 1015.2, 618.3 1015.6 C 615.6 1017.7, 604.9 1018.9, 582.5 1019.7 C 545.4 1021, 531 1020.2, 522.5 1016.3 C 518.7 1014.7, 514.4 1013.6, 508.2 1012.8 C 499.2 1011.6, 490.4 1008.1, 482.3 1002.3 C 481.1 1001.5, 478.9 1000.2, 477.4 999.6 C 475.9 999, 471.6 996.2, 467.8 993.5 C 463.9 990.8, 459.4 987.9, 457.6 987 C 454.3 985.5, 432.6 964.4, 432.6 962.7 C 432.6 961.6, 425.6 952.6, 423.6 951.2 C 422.7 950.6, 421.3 948.7, 420.4 947 C 419.6 945.3, 418 942.8, 416.9 941.5 C 415.8 940.2, 414.3 937.3, 413.6 935.1 C 413 932.9, 411.3 928.7, 410 925.9 C 408.6 922.9, 407.2 918.5, 406.9 915.7 C 406.6 912.9, 405.6 909.2, 404.8 907.5 C 403 904, 402.9 902.3, 403.7 888.2 C 404.3 877, 405.3 874.3, 408.6 874.3 C 411.5 874.3, 413.1 877.4, 413.9 884.5 C 414.7 891.8, 415.3 892.9, 419.6 896.3 C 421.6 897.9, 422.9 899.6, 422.9 900.7 C 423 904, 424.9 906.8, 430.3 911.6 C 439.9 920, 442.2 921.6, 446.1 922.5 C 448.3 922.9, 451.6 924.2, 453.5 925.4 C 455.4 926.5, 459.8 927.9, 463.4 928.6 C 466.9 929.3, 471.1 930.2, 472.6 930.8 C 474.2 931.3, 478.8 931.8, 482.9 931.9 C 486.9 931.9, 492.6 932.2, 495.5 932.6 C 500.4 933.1, 501.7 932.9, 511.3 929.9 C 517.1 928.1, 522.8 926, 523.8 925.3 C 524.9 924.6, 527.2 923.5, 529 922.9 C 533.1 921.4, 543.2 913.8, 547.4 909.2 C 565.6 888.3, 571.1 877.1, 575.2 851.8 C 576.8 842.7, 576.2 832.4, 573.9 825.7 C 573 823, 571.6 818.6, 570.9 815.9 C 570.2 813.2, 568.7 809.4, 567.5 807.4 C 565.4 803.7, 564.7 802.3, 558.9 788.8 C 554.2 777.6, 538.6 762.5, 528.3 758.8 C 526.6 758.2, 523 756.6, 520.4 755.3 C 508.9 749.5, 497.6 747.2, 487.1 748.5 C 483 749, 473.8 749.9, 466.7 750.6 C 454.2 751.8, 450.5 752.8, 448.2 755.5 C 447.6 756.2, 445.2 757.3, 442.7 758 C 440.3 758.7, 437.3 760.1, 436.1 761.2 C 434.9 762.2, 432.5 763.6, 430.9 764.3 C 427.4 765.8, 410.8 781.5, 407.2 786.7 C 405.9 788.6, 403.9 791.2, 402.8 792.4 C 401.7 793.5, 400.8 794.8, 400.8 795.1 C 400.8 795.5, 399.1 797.9, 397.1 800.5 C 392.5 806.5, 388.8 813.8, 387.8 819.2 C 387.4 821.5, 386.1 825.9, 384.9 828.9 C 381.2 838.9, 380.3 843.5, 379.4 857.1 C 378.3 873, 378.4 883.1, 379.7 886.3 C 380.1 887.5, 380.9 891.7, 381.3 895.5 C 381.7 899.3, 383 905.4, 384.1 909 C 385.3 912.6, 386.7 918, 387.4 921 C 388.7 927.4, 400 949.2, 404.9 954.9 C 406.5 956.7, 409.6 961.7, 411.7 965.9 C 417.7 978, 428.2 989, 445.1 1001 C 456.3 1008.9, 461.4 1012.3, 463.8 1013.5 C 465.3 1014.3, 467.4 1015.7, 468.6 1016.8 C 472.8 1020.6, 482.7 1026.1, 487.2 1027 C 489.8 1027.5, 493.5 1028.9, 495.5 1030 C 498.9 1032, 500.2 1032.2, 511.2 1032.7 L 523.2 1033.1 525.9 1035.7 C 529.9 1039.4, 531.5 1040, 538.4 1040 C 543.6 1040, 545.5 1040.4, 550.5 1042.7 C 556.3 1045.3, 556.4 1045.3, 568.2 1045.2 C 577.3 1045.1, 580.8 1044.8, 583.3 1043.7 C 585.1 1042.9, 589.6 1042, 593.5 1041.6 C 612.1 1039.8, 616.8 1039, 623.2 1036.6 C 626.8 1035.3, 632.7 1033.8, 636.2 1033.4 C 640.8 1032.9, 643.8 1032, 646.8 1030.3 C 649.1 1029, 653.2 1027.3, 655.9 1026.6 C 658.6 1025.8, 661.8 1024.4, 663 1023.6 C 664.2 1022.7, 667.3 1021.2, 669.9 1020.4 C 672.5 1019.5, 675.7 1017.9, 677.1 1016.9 C 678.5 1015.8, 680.9 1014.3, 682.5 1013.5 C 684 1012.7, 686.4 1011.1, 687.6 1010.1 C 688.9 1009, 691.3 1007.6, 692.8 1006.9 C 694.4 1006.3, 699 1002.5, 703.1 998.6 C 707.3 994.6, 714.5 988.1, 719.2 984.1 C 738.3 967.7, 756.1 948, 760.8 937.9 C 761.7 935.9, 763.5 932.8, 764.8 931 C 770.8 922.8, 778.1 910.6, 779.7 906.5 C 780.6 904.1, 781.7 901.9, 782.1 901.6 C 782.5 901.4, 785.3 897, 788.3 892 C 791.3 887, 795 881.3, 796.5 879.4 C 797.9 877.5, 799.4 874.6, 799.6 873.1 C 799.9 871.6, 801.4 868.4, 802.9 866.1 C 804.3 863.8, 805.8 860.6, 806.1 859 C 806.4 857.4, 808.1 853.3, 809.9 850 C 811.6 846.7, 813.1 843.5, 813.1 843 C 813.1 842.4, 814.1 840.3, 815.4 838.3 C 816.7 836.3, 818.4 832.6, 819.2 830.2 C 820 827.7, 821.5 824.1, 822.5 822 C 823.6 820, 825 815.6, 825.8 812.2 C 826.5 808.9, 828 804.6, 829 802.8 C 830.1 801, 831.5 796.9, 832.2 793.8 C 834.2 785.2, 838.3 773.3, 841.4 767 C 842.9 764, 844.7 758.6, 845.4 755.2 C 846 751.8, 847.4 746.4, 848.5 743.3 C 849.6 740.1, 850.9 734.6, 851.4 731 C 851.8 727.2, 853.2 722, 854.6 718.8 C 855.9 715.6, 857.2 710.9, 857.5 708.2 C 859.5 688.1, 860.7 679.8, 862.1 675.5 C 864 669.5, 865.2 660.6, 865.3 651.4 C 865.4 644, 866.5 636.9, 869.3 626.6 C 870.7 621.4, 871 617.8, 871 608.4 C 871 602, 871.5 593.3, 872.2 589.2 C 872.8 585, 873.8 571.2, 874.3 558.4 C 874.8 545.6, 875.8 532.4, 876.4 529 C 877.3 524.2, 877.5 514.8, 877.5 485.7 C 877.4 440.3, 876 414.5, 873.1 399.6 C 872.4 396, 871.4 385, 871 375.1 C 870.3 360.6, 869.7 355.1, 867.8 346.1 C 866.5 340.1, 865 330.5, 864.6 324.9 C 864 317.8, 862.9 312.2, 861.2 306.5 C 859.7 301.6, 858.4 295.1, 858 290.2 C 857.2 282.1, 856.6 279.3, 853.1 266.5 C 850.2 256.3, 849.2 253, 847.4 247.9 C 846.4 245.3, 845.3 240.4, 844.9 237.2 C 844.4 233.2, 843.3 229.5, 841.7 226.4 C 840.3 223.8, 839 219.8, 838.7 217.6 C 838.5 215.3, 836.8 210.5, 835.1 206.9 C 833.4 203.3, 831.2 198.2, 830.4 195.5 C 827.7 187.5, 823.9 177.4, 822.1 174 C 821.2 172.3, 820 169, 819.5 166.8 C 819 164.7, 817.5 161, 816.2 158.7 C 815 156.4, 813.3 152.2, 812.6 149.3 C 811.9 146.4, 810.5 142.8, 809.5 141.2 C 808.5 139.7, 807.2 137.1, 806.4 135.4 C 805.7 133.8, 803.8 130.8, 802.1 128.7 C 800.5 126.5, 799.2 124.3, 799.2 123.8 C 799.2 122.8, 791.9 110.6, 788.9 106.5 C 787.9 105.2, 786.6 102.8, 785.9 101.2 C 785.2 99.7, 782.5 95.6, 779.8 92.2 C 777.1 88.8, 774 84.4, 773 82.4 C 772 80.5, 768.6 76.2, 765.4 73 C 762.2 69.8, 758.8 66.3, 757.9 65.2 C 757 64.2, 753.3 60.8, 749.8 57.7 C 746.2 54.6, 742.4 51.3, 741.2 50.3 C 740.1 49.3, 737.5 47.3, 735.5 46 C 733.5 44.6, 730.1 41.6, 727.9 39.2 C 725.7 37, 722.6 34.5, 721.1 33.9 C 719.5 33.2, 716.6 31.2, 714.5 29.4 C 712.5 27.6, 710.3 26.1, 709.8 26.1 C 709.2 26.1, 707 24.9, 704.8 23.4 C 699.9 20.2, 688.3 14.4, 683.3 12.8 C 681.2 12.1, 677.2 10.6, 674.4 9.4 C 670.2 7.6, 667.2 7, 659.3 6.5 C 652 6, 648 5.3, 644.1 3.9 C 634.4 0.2, 617.9 -0.8, 591.8 0.8 M 120.8 14.8 C 112.9 18, 103.9 27.6, 100.7 36.4 C 99.7 39.2, 97.8 43.2, 96.4 45.4 C 95 47.5, 93.9 49.9, 93.9 50.7 C 93.9 51.4, 92.8 54.2, 91.4 56.8 C 90 59.5, 88.6 63.6, 88.2 66.1 C 87.6 69.2, 86.7 71.2, 85 73 C 83.7 74.4, 81.7 77.6, 80.6 80.1 C 79.4 82.7, 76.7 87.4, 74.5 90.7 C 72.3 94, 69.9 98.3, 69 100.2 C 68.2 102, 66.6 104.4, 65.5 105.5 C 64.4 106.5, 62.2 109.3, 60.5 111.8 C 58.9 114.2, 56.3 118.1, 54.7 120.4 C 53.1 122.7, 50.6 126.4, 49.2 128.6 C 41.3 140.7, 34.9 149.4, 30 154.8 C 26.9 158.1, 23.8 162.2, 23.2 163.8 C 22.5 165.4, 19.1 170, 15.7 174 C -1.5 193.6, -2 195.4, 3.4 218.1 C 4.6 223.1, 11.3 224.4, 14.3 220.2 C 15 219.2, 17.4 215.5, 19.8 212 C 22.1 208.5, 24.8 205, 25.7 204.2 C 26.7 203.5, 29.2 200.3, 31.4 197.1 C 33.6 194, 36.9 189.8, 38.7 187.7 C 40.5 185.7, 43.5 182, 45.3 179.6 C 47.1 177.2, 50.6 173, 53.1 170.2 C 69.6 151.8, 71.1 149.9, 77.1 140.4 C 79.5 136.6, 82.8 131.6, 84.5 129.4 C 89.9 121.8, 93 117.2, 94.7 114.1 C 99.1 105.9, 104.5 114.8, 102 126.1 C 101.1 129.9, 101.2 131.3, 102.4 135.9 C 103.3 139.4, 103.6 142, 103.2 143.5 C 102.8 144.7, 102.4 150.3, 102.3 155.9 C 102.1 161.5, 101.9 169.6, 101.7 173.9 C 101.4 181.6, 100.8 235.4, 100 322.9 C 99.3 404.8, 98.9 424, 98 428.5 C 97.5 430.9, 97.1 434.9, 97.1 437.4 C 97.1 439.8, 96.7 443.3, 96.2 445 C 95.4 447.6, 95.5 449, 96.7 452.9 C 97.9 457, 98 459.2, 97.5 467 C 97.2 472.1, 97 480.7, 97 486.1 C 97.1 491.5, 96.8 503.1, 96.3 511.8 C 95.9 520.6, 95.2 545.2, 94.9 566.5 C 94.3 609.2, 94.3 608.2, 95.1 620.4 C 95.7 631.4, 95.7 631, 94.8 644.5 C 94.1 655, 92.4 911.5, 92.9 934.5 C 93.1 942.9, 92.8 945.6, 91 952.4 C 89.9 956.8, 89 961.1, 89 962 C 88.9 966, 82.2 976.5, 75.8 982.6 C 73.1 985.1, 67.2 988.7, 60.9 991.6 C 52 995.7, 42.9 1000.6, 42.2 1001.7 C 40.5 1004.4, 42.3 1007.4, 46.8 1009.4 C 51.3 1011.4, 55.9 1011.6, 108.2 1011.4 C 114.9 1011.4, 123.9 1011.6, 128.2 1011.8 C 132.4 1012, 149.3 1012.3, 165.7 1012.5 C 182.1 1012.7, 209 1013.1, 225.4 1013.4 C 259.1 1014.1, 257.9 1014.3, 263.2 1008 C 268 1002.4, 267.7 1001.7, 254.4 988.2 C 249.6 983.2, 244.9 977.9, 244 976.3 C 243.1 974.8, 241.6 972.3, 240.7 970.8 C 239.5 968.8, 238.4 963.9, 236.6 951.6 C 234.2 935.4, 234.2 934.5, 234.2 901.2 C 234.2 859.4, 234.2 865.7, 234 844.5 C 233.8 834.6, 234.1 819.9, 234.5 811.8 C 235.8 788, 236.2 765.2, 235.8 746.1 C 235.5 729.4, 236.5 597.8, 237.1 574.3 C 237.4 563.5, 238 526.8, 238.4 492.6 C 238.8 458.5, 239.7 418.7, 240.4 404.1 C 241.1 389.5, 241.6 374.8, 241.6 371.4 C 241.6 368.1, 241.8 360.2, 242 353.9 C 243 327.3, 243.7 285.8, 244.5 205.7 C 244.8 177.2, 245.4 151.8, 245.9 146.9 C 246.9 138.5, 247.1 124.8, 246.5 112.7 C 246.4 109.3, 246.6 102.3, 247.2 97.1 C 250.6 62.3, 251.8 27.4, 249.7 23.4 C 249.2 22.4, 247.3 19.9, 245.4 17.7 L 242.2 13.7 226.6 14.2 C 218 14.5, 209.2 14.8, 206.9 14.8 C 196.4 14.7, 146.8 14.8, 142 15 C 139.1 15, 133.6 14.8, 129.8 14.5 C 125.6 14.2, 122 14.3, 120.8 14.8 M 606.1 22 C 602.5 22.3, 598.8 23, 597.8 23.5 C 596.8 24.1, 593.3 24.5, 589.9 24.5 C 586.5 24.5, 582.8 24.9, 581.6 25.3 C 580.5 25.8, 576.5 26.4, 572.9 26.9 C 567.5 27.5, 565.9 28, 563.4 30 C 561.8 31.3, 559.1 33.1, 557.5 33.9 C 556 34.7, 553.5 36.4, 552 37.7 C 550.5 39, 549 40, 548.6 40 C 547.3 40, 539.4 47.2, 537.8 49.9 C 536.9 51.4, 534.1 54.8, 531.7 57.5 C 529.3 60.2, 526.4 64.4, 525.2 66.9 C 524.1 69.4, 520.8 76, 518 81.6 C 514.1 89.3, 512.5 93.3, 511.8 97.5 C 511.3 100.7, 510 105.3, 508.9 107.8 C 507.6 110.7, 506.4 115.3, 505.8 120.9 C 505.1 126, 504 130.8, 503.1 132.7 C 501 136.8, 499.8 142.8, 499.2 153.1 C 498.9 157.6, 498 164.2, 497.1 167.9 C 494.4 179.7, 492.4 202.4, 491.4 232.2 C 490.9 248.1, 490 264.1, 489.4 268.2 C 486.4 286.8, 485.1 395.7, 487.6 411 C 488.5 416.4, 488.9 421.5, 488.6 423.7 C 488.3 425.8, 488.6 430.7, 489.3 434.7 C 489.9 438.8, 490.9 449.6, 491.4 458.8 C 492.2 472.4, 492.9 477.7, 495.1 487.4 C 496.6 493.9, 498.1 501.4, 498.4 504.1 C 498.7 506.8, 500.1 512.1, 501.6 515.9 C 503.2 519.7, 504.8 524.4, 505.2 526.2 C 505.7 528, 507.2 531.2, 508.6 533.2 C 509.9 535.3, 511.5 538.6, 512.2 540.7 C 513.6 545.4, 517.8 551.4, 525.2 559.1 C 535.8 570.1, 539 573, 544 575.6 C 546.8 577, 549.6 578.6, 550.3 579.2 C 551 579.9, 553.4 581, 555.7 581.6 C 557.9 582.3, 561.1 583.9, 562.8 585.2 C 565.5 587.4, 569.2 588.6, 580.1 590.7 C 582.3 591.1, 588 590.5, 607.6 587.7 C 610.7 587.3, 615.4 586, 618 584.9 C 620.7 583.8, 625.5 582.3, 628.7 581.6 C 631.8 581, 636.9 579.3, 639.9 578 C 642.9 576.7, 646.7 575.4, 648.4 575.1 C 650.1 574.8, 652.6 573.6, 653.9 572.5 C 655.1 571.5, 658 569.8, 660.1 568.9 C 662.3 567.9, 665.3 566.3, 666.7 565.2 C 668.1 564.1, 670.9 562.6, 672.8 561.7 C 674.8 560.9, 678.8 558.1, 681.7 555.4 C 684.7 552.8, 689.8 548.6, 693.1 546.1 C 701 540.1, 705.5 535.3, 710.1 527.6 L 713.9 521.2 714 510.6 C 714 504.8, 714.7 496.3, 715.4 491.8 C 719.2 469, 719.5 466.1, 718.6 457.4 C 717.9 450.5, 718 447.1, 719 439 C 720.2 430.2, 720.3 413.9, 720.4 301.6 L 720.4 174.3 718.6 168.4 C 716.5 161.7, 716.4 159.9, 717.7 153.3 C 718.6 148.8, 718.6 148.1, 716.5 142.2 C 714.7 136.9, 714.3 134.2, 714.1 125.3 C 713.8 115.1, 713.7 114.4, 710.8 108.1 C 709.1 104.4, 707.8 100.4, 707.8 99.2 C 707.8 92.6, 701.6 75.1, 697.6 70.4 C 696.4 69, 694.2 65.3, 692.7 62.3 C 689.6 55.9, 683.1 49.3, 677.5 46.7 C 675.5 45.8, 671.7 43.3, 669.1 41.1 C 657.7 31.6, 652.4 28.9, 637.1 24.9 C 624.9 21.6, 617.9 20.9, 606.1 22']], // 19
  [1027, 1000, ['M 220.3 1.3 C 200.1 2.1, 193.3 3, 178.2 7 C 150 14.5, 112.2 30.3, 93.4 42.4 C 80.8 50.5, 46.5 81.4, 40.2 90.3 C 37.6 93.8, 33.1 100.1, 30 104.3 C 22.9 113.8, 16.2 127.1, 8.5 147.1 C 2.6 162.6, 2.5 163.4, 1.8 185.7 C 0.8 220.6, 8.1 256.3, 20.8 279.3 C 33.3 301.8, 62.8 331.8, 75.9 335.3 C 79.2 336.2, 87.8 338.6, 95.1 340.7 C 107.8 344.4, 108.7 344.5, 129.7 343 C 162.5 340.6, 181.1 331.8, 206.1 306.6 C 227 285.6, 232.4 270.6, 231.2 237 C 230.5 216.7, 230.4 216.2, 224.5 203.9 C 221.2 197.1, 215.7 188.2, 212.2 184.1 C 208.7 180.1, 204.7 175.1, 203.3 173 C 199.6 167.3, 180.2 155.3, 171.1 152.9 C 159.4 149.9, 126.4 150.2, 114.8 153.4 C 101.6 157.1, 89 165.7, 80 177.2 C 54.7 209.4, 50.1 242.1, 65.6 278.3 C 71.5 292.2, 71.8 294.5, 67.6 294.5 C 63.5 294.5, 51.8 282.3, 45.2 271.2 C 30.5 246.7, 22.9 205.9, 29 184.6 C 30.3 180.1, 32.1 172, 33.1 166.7 C 37.5 141.4, 73.3 90.5, 97 75.7 C 99.5 74.1, 103.7 70.9, 106.5 68.6 C 109.2 66.3, 114.9 62.6, 119.2 60.5 C 123.5 58.3, 128.6 55.3, 130.5 53.8 C 136 49.5, 171.4 36.2, 182.6 34.2 C 188.3 33.2, 200.2 32.8, 209.6 33.1 C 225.5 33.7, 227 34.1, 240.6 40.3 C 248.5 43.9, 256.3 47.9, 258.1 49.2 C 271.4 59.4, 278.3 65.9, 283.5 73.4 C 286.8 78.2, 291.5 85.1, 294.1 88.7 C 299.9 97, 306.8 113.2, 313.3 134.3 C 320.6 157.5, 320.2 155.3, 322.4 188.5 C 325.7 239.7, 323.6 283.6, 316.6 307.5 C 315.4 311.5, 313.1 323.4, 311.4 334 C 309.6 344.6, 307 355.8, 305.4 358.9 C 303.8 362.1, 301.4 368.9, 300 374.3 C 296.4 388.4, 284.8 422.9, 281.4 429.5 C 279.8 432.6, 277.3 439.2, 275.9 444.2 C 274.5 449.1, 270.9 457.5, 267.8 462.9 C 264.6 468.3, 259.2 477.8, 255.6 484 C 252.1 490.2, 247.5 497.6, 245.5 500.5 C 243.5 503.4, 237.4 512.2, 232.1 520 C 221.8 535.3, 212.7 547.7, 205 557.1 C 202.3 560.3, 195.9 568.1, 190.7 574.5 C 171 598.5, 164.2 606.6, 149.6 623 C 141.3 632.3, 130.5 644.9, 125.6 650.9 C 120.6 656.9, 111.8 667, 106 673.5 C 93.9 686.9, 86.3 696, 81.2 703.5 C 79.2 706.4, 74.8 711.9, 71.4 715.8 C 65.5 722.4, 54.1 741, 46.6 756.1 C 44.8 759.9, 41 766.6, 38.2 771.2 C 32.2 781.2, 16.4 826.6, 12.1 846.3 C 3.3 886.9, -2.9 969.9, 1.7 986.8 C 4 995.5, 9 999.8, 17 999.8 C 28.9 999.8, 31.8 995.8, 36.2 973.4 C 39.8 955.3, 48.7 943.4, 66.2 933.9 C 78.8 927, 79.2 926.9, 94.7 926.4 C 107.5 925.9, 112.3 926.4, 119.5 928.8 C 138.8 935.2, 152.4 941.1, 161.4 946.9 C 172.8 954.4, 179.8 957.4, 190.4 959.3 C 199.2 960.9, 239.8 974.5, 255 980.8 C 260 982.9, 270.5 985.7, 278.3 987.1 C 286 988.4, 294.9 990.8, 298 992.4 C 309.8 998.4, 353 995.8, 375.3 987.7 C 382.7 985, 391.6 981.9, 395.2 980.6 C 398.8 979.4, 404.5 976.1, 408 973.3 C 411.4 970.5, 418.9 965.1, 424.4 961.3 C 440.7 950.2, 450.1 938.7, 455.5 923.3 C 457.9 916.1, 461.7 905.6, 463.7 899.8 C 465.9 893.6, 467.8 884.2, 468.4 876.5 C 468.9 869.5, 470.1 860.4, 470.9 856.4 C 472.6 849.1, 469.9 835.4, 463.6 818.5 C 455.2 796.3, 452.1 789.5, 446.5 780.8 C 439.8 770.5, 436.3 767.6, 432.4 769.1 C 428.5 770.6, 428.1 776.7, 430.9 793.1 C 435.2 818.3, 431.9 832.2, 418.5 845.1 C 400.5 862.4, 372.4 868.2, 350 859.4 C 344.4 857.2, 336.6 854.7, 332.8 853.8 C 326.6 852.4, 314.9 847.4, 283.5 832.8 C 261.4 822.6, 242.1 816.4, 226.6 814.8 C 218.2 813.9, 207.4 812.1, 202.8 810.8 C 190.6 807.4, 153.3 810, 136.1 815.3 C 129.5 817.4, 120.2 820.1, 115.6 821.4 C 110.7 822.8, 103.3 826.6, 98.3 830.4 C 93.4 834, 87.4 838, 84.9 839.3 C 76.8 843.4, 61.3 861.6, 53.4 876.3 C 42.5 896.3, 40.1 899.7, 36.5 900.2 C 30.4 901.1, 30.3 892.7, 36.1 857.6 C 40 834.7, 54.8 796.9, 65.3 783.2 C 68.9 778.7, 73.4 772.2, 75.5 768.9 C 81.2 760, 131.6 709.8, 142.7 702 C 148 698.3, 156.8 692, 162.2 687.9 C 167.6 683.9, 178.9 676, 187.2 670.5 C 195.5 664.9, 203.2 659.2, 204.3 657.8 C 205.5 656.5, 211.8 652.2, 218.4 648.2 C 224.9 644.3, 235 636.9, 240.7 631.8 C 246.4 626.6, 255 619.6, 259.8 616.1 C 264.5 612.6, 277 601.4, 287.4 591.1 C 297.9 580.8, 308.8 570.9, 311.6 569.1 C 314.4 567.4, 324.7 557.1, 334.4 546.4 C 344.1 535.6, 359 520, 367.4 511.8 C 375.8 503.5, 385.9 492.7, 389.8 487.7 C 393.7 482.8, 400.6 474, 405.2 468.2 C 409.7 462.5, 415.2 454.3, 417.5 450.2 C 419.7 446, 423.6 440.3, 426 437.4 C 428.4 434.6, 431.4 429.9, 432.6 426.9 C 433.9 424, 436.8 418.4, 439.2 414.6 C 441.7 410.8, 445.3 403.1, 447.3 397.3 C 451.1 386.4, 458.4 368.4, 463.1 358.4 C 464.6 355.1, 466.4 349.3, 466.9 345.6 C 467.5 341.9, 469.2 333.4, 470.8 326.8 C 474.6 310.7, 479.7 269.9, 479.7 256.5 C 479.6 227.5, 470.1 185.9, 456.4 154.6 C 453.3 147.6, 448.9 136.7, 446.7 130.4 C 444.5 124.1, 440.6 116.3, 438.1 113.1 C 435.7 109.9, 432 104.6, 430.1 101.2 C 419.4 83.3, 374.8 46.4, 342.9 29.1 C 332.5 23.5, 323.4 18.4, 322.6 17.8 C 319.2 15.2, 289.2 7.3, 282.7 7.3 C 278.8 7.3, 272 6, 267.5 4.5 C 256.4 0.7, 248.3 0.1, 220.3 1.3', 'M 744.7 1.9 C 720.5 6.4, 710.8 9.6, 691.5 19 C 681 24.2, 669.9 30.3, 666.8 32.7 C 663.8 35.1, 660.9 37, 660.4 37 C 659.3 37, 623.1 75.7, 619.1 81.2 C 617.6 83.3, 614.5 87.3, 612.3 90.2 C 610.1 93, 606.4 98.2, 604 101.7 C 601.7 105.2, 598 110.1, 595.9 112.5 C 593.7 115, 590.9 119.2, 589.7 122.1 C 588.5 124.9, 585 131.2, 581.9 136.1 C 567.5 159.2, 562.7 168.4, 557.6 182.8 C 555.6 188.3, 552.5 196.1, 550.5 200 C 546 208.9, 540.7 223, 537.2 235.8 C 535.7 241.2, 532.8 250.3, 530.8 256.1 C 528.8 261.8, 525.7 273.2, 523.8 281.5 C 519.8 299.5, 517.4 309.2, 514.5 318.5 C 513.4 322.3, 511.9 329.9, 511.1 335.3 C 510.4 340.7, 508.8 350.3, 507.6 356.6 C 506.4 363, 504.6 375.8, 503.6 385 C 502.6 394.2, 500.8 408, 499.5 415.6 C 497 430.3, 495.6 448.7, 493.9 491.6 C 493.3 506.1, 492.6 518.3, 492.3 518.8 C 491 520.9, 493.9 608, 495.6 617.9 C 496.6 623.6, 497.9 631.2, 498.5 634.7 C 499.5 640.9, 503.5 669.2, 504.9 679.8 C 505.2 682.6, 506.2 687.3, 507.1 690.2 C 508 693, 509.2 699.1, 509.9 703.7 C 514.3 733.1, 542.9 823.5, 551.8 836.1 C 553 837.8, 555.3 842.2, 557 845.9 C 558.6 849.6, 561.1 854.2, 562.5 856.1 C 563.9 858, 569.1 866.8, 574.1 875.6 C 579.1 884.4, 584.8 893.5, 586.9 895.8 C 588.9 898.1, 592.4 902.7, 594.5 905.9 C 604.2 920.5, 608.8 926.3, 619.3 937.4 C 625.5 943.9, 633 950.9, 635.9 952.9 C 638.8 954.9, 644 959, 647.3 962 C 652.7 966.9, 671.6 979, 682 984.3 C 702.8 994.9, 748.9 1002.6, 769.5 999 C 792.8 995, 797.8 993.8, 808.1 989.6 C 814.4 987, 820.1 985, 820.7 985 C 821.4 985, 824.6 983.1, 827.9 980.8 C 831.2 978.5, 837.3 975.1, 841.5 973.3 C 845.6 971.4, 852.9 966.8, 857.7 962.9 C 867.7 954.9, 895.5 926.5, 898.8 921 C 900 919, 902.5 915.7, 904.4 913.8 C 907.7 910.3, 914.8 900.4, 921.2 890.3 C 923 887.5, 926.1 882.8, 928.2 879.9 C 930.3 877, 934.2 870.1, 937 864.7 C 939.8 859.3, 944.9 849.5, 948.4 842.8 C 953.9 832.4, 979.4 770.7, 979.4 767.7 C 979.4 767.2, 981 762.9, 983 758.2 C 988.9 744.2, 997.6 716.8, 998.9 707.5 C 999.6 702.8, 1001.2 695.2, 1002.4 690.8 C 1006 677.8, 1014 642.2, 1015.3 633.2 C 1016 628.6, 1017.3 621.2, 1018.1 616.8 C 1021.8 597.9, 1023.6 582, 1024.3 563 C 1024.8 551.9, 1025.6 542, 1026.1 541.1 C 1027.5 539, 1027 439.5, 1025.6 427.9 C 1025 423.1, 1024 412.3, 1023.3 404.1 C 1021.2 376.8, 1015.2 329.2, 1011.6 312.1 C 1004.8 279.4, 998.8 254.8, 995.6 246.2 C 993.8 241.5, 991.2 233.4, 989.8 228.3 C 988.4 223.2, 986.1 215.2, 984.6 210.4 C 983.1 205.6, 980.5 197.1, 978.8 191.3 C 973.1 172.2, 961.2 147, 951 132.4 C 948.4 128.6, 944.3 121.6, 941.9 116.9 C 939.6 112.2, 934.8 104.7, 931.3 100.2 C 927.7 95.7, 924 90.4, 923 88.5 C 915.4 73.8, 885.7 44.6, 870.6 37 C 867 35.1, 862.6 32.4, 860.8 30.9 C 853.2 24.6, 828.5 11.9, 818.9 9.3 C 813.6 7.9, 807.1 6, 804.4 5.1 C 791.5 0.5, 760.7 -1.2, 744.7 1.9 M 749.9 26.3 C 739.5 27.3, 731.4 29.6, 721 34.7 C 700.8 44.5, 693.1 54.5, 677.4 91.7 C 667.1 116.2, 661.6 161.2, 660.8 227.8 C 660.3 273, 657.8 377.1, 656.2 416.8 C 655.9 425.7, 655.4 481.6, 655.1 541 C 654.8 600.5, 654.2 666.6, 653.7 687.9 C 652.4 742.1, 652.8 829.4, 654.4 838.4 C 655 842.4, 656.1 854.1, 656.8 864.3 C 658 882.6, 662.1 906.9, 665 912.4 C 668.1 918.2, 690.5 950, 694 953.6 C 702.3 962, 721.9 972.6, 734.1 975.2 C 750.3 978.6, 773.1 977, 784.9 971.6 C 798.4 965.5, 822.8 937.3, 828.9 921 C 830.3 917.3, 832.2 912.7, 833.2 910.7 C 834.2 908.8, 835.5 904, 836.1 900.1 C 836.7 896.2, 838 887.4, 839 880.5 C 839.9 873.6, 841.9 863, 843.2 856.8 C 845.3 847.2, 845.6 842.4, 845.4 822 C 845.3 808.9, 845.8 793.2, 846.4 787.1 C 847.1 781, 847.9 743, 848.1 702.7 C 848.4 662.4, 848.9 586.6, 849.4 534.1 C 850.7 370.3, 850.4 188.9, 848.7 171.1 C 848.1 165.1, 847.1 152.3, 846.4 142.8 C 845.7 133.2, 844.4 121.5, 843.5 116.8 C 842.6 112, 841.5 105, 841.1 101.2 C 839.5 86.5, 826.6 60.8, 814.6 48.2 C 800.2 33, 773.5 24, 749.9 26.3']], // 20
  [888.2, 1041.3, ['M 227.2 0.8 C 225.6 1, 220.9 2, 216.9 3 C 212.9 4, 204.4 5.7, 198.1 6.8 C 181.5 9.7, 152.3 19.6, 135.8 28.1 C 132 30, 128.2 31.6, 127.5 31.6 C 124.9 31.6, 97.5 48.6, 91.5 53.9 C 88.3 56.8, 83.2 60.5, 80.2 62.3 C 59.1 74.6, 26.7 118.5, 16.6 148.5 C 4.3 184.7, 7.9 247.8, 24 280.1 C 31.8 295.6, 34.6 299.3, 52 317 C 69.2 334.4, 73.3 337, 95.8 344.8 L 108.8 349.3 134.3 349.3 C 162 349.2, 160.5 349.4, 183.6 340.5 C 198.8 334.7, 209.8 326.9, 227.6 309.5 L 244.1 293.4 247.2 283.1 C 253.7 261.2, 255.6 238, 252.1 222.9 C 248.2 206.4, 234.1 183.6, 220.2 171.2 C 201.4 154.5, 165.2 147, 135.4 153.7 C 107.3 159.9, 94.2 170.7, 74.5 203.9 C 64.9 220.1, 64.9 257.2, 74.5 280.1 C 78.3 289.4, 82 302.4, 81 303.4 C 75.8 308.6, 47 271.6, 40.2 250.9 C 33.8 231.5, 33 207, 37.7 174.7 C 42.1 144.5, 77.8 94.6, 111.2 72.1 C 116.5 68.5, 124.7 62.8, 129.4 59.5 C 143.5 49.4, 170.2 37.6, 195.9 30.2 C 214.1 25, 235.5 25.1, 252.4 30.5 C 282.9 40.3, 293.4 47, 312.5 69.1 C 325.5 84.1, 330.5 94, 341.4 126.2 C 351.7 156.8, 353.6 171.4, 353.5 216.7 C 353.4 235.5, 352.9 255, 352.3 260 C 351.8 265, 350.7 276, 349.9 284.3 C 347.5 310.1, 342.6 330.4, 329.3 371.2 C 324.7 385.2, 320.6 398.6, 320.1 401 C 319.3 405.1, 314.8 416.9, 305.6 439.2 C 303.1 445.3, 300.3 452.7, 299.4 455.8 C 296.5 465.2, 286.9 483.4, 275.2 501.2 C 269.1 510.6, 260.6 523.7, 256.3 530.3 C 247.6 543.8, 238.8 555.3, 227.3 568 C 223.1 572.7, 217.7 579.6, 215.4 583.2 C 213 586.9, 206.3 594.9, 200.6 600.9 C 194.9 606.9, 186.6 616.1, 182.3 621.4 C 177.9 626.6, 169.4 636.3, 163.4 643 C 157.4 649.6, 148.8 659.3, 144.3 664.4 C 139.8 669.5, 132.5 677.6, 128.2 682.3 C 123.9 686.9, 114.9 696.8, 108.3 704.1 C 101.7 711.5, 93.1 720.5, 89.3 724.2 C 85.5 727.9, 78.6 736.3, 74 743 C 69.3 749.7, 64 757.4, 62.1 760 C 53.9 771.5, 48.1 781, 45.3 787.3 C 43.6 791, 40.4 797.2, 38.1 801 C 28.1 817.4, 17.4 847, 11.6 874.4 C 3.1 913.9, 1.5 930.5, 0.5 985 L -0.3 1033.9 3.6 1037.8 C 7.4 1041.6, 7.6 1041.6, 15.8 1041 C 28.7 1039.9, 33.2 1035.2, 36.1 1020.4 C 38.6 1006.8, 47.9 988.9, 57.3 979.3 C 69.5 966.9, 77.4 964.4, 103.4 965 L 123.3 965.5 145.2 973.7 C 157.2 978.2, 175.4 985.7, 185.7 990.4 C 195.9 995.1, 208.2 1000.3, 213 1002 C 217.8 1003.6, 225.8 1006.8, 230.9 1009.1 C 269.6 1026.7, 286.5 1031.8, 326.6 1037.7 C 356.5 1042.1, 387.6 1039.4, 408.2 1030.5 C 412.6 1028.6, 418.9 1026.1, 422.3 1025 C 425.7 1024, 432.5 1020.2, 437.5 1016.7 C 469.3 994.4, 482.1 981.2, 488.4 964.2 C 489.8 960.1, 492.9 952.7, 495.2 947.6 C 508 919.2, 507.5 875.5, 494 845.5 C 480.9 816.4, 470.5 803.5, 460.9 804.6 C 453.7 805.4, 453.1 812.4, 458.7 832.3 C 462.1 844.8, 459.7 860.1, 451.9 874.3 C 446.8 883.7, 445.6 885, 437.4 889.8 C 434.4 891.6, 430 894.7, 427.6 896.7 C 420 903.2, 401.6 905.6, 384.6 902.4 C 373.6 900.3, 348.1 891.2, 327 881.9 C 317.9 877.9, 302.2 871.2, 292.2 867 C 282.2 862.8, 272.1 858.5, 269.7 857.4 C 267.3 856.4, 260.4 854.7, 254.5 853.7 C 248.5 852.6, 241.7 851.2, 239.4 850.5 C 194.9 837.1, 133.8 845.4, 95.2 870.2 C 90.6 873.1, 84.3 877, 81.1 878.9 C 77.5 881, 73.7 884.7, 70.6 889.2 C 68 893, 64.7 897.2, 63.2 898.5 C 61.7 899.9, 59.1 903.7, 57.4 907 C 55.8 910.3, 52.8 915, 51 917.3 C 49.1 919.7, 45.6 925.9, 43.1 931 C 38.2 941.5, 34.2 943.7, 31.4 937.5 C 29.8 933.9, 31.8 911.1, 35.1 896.4 C 36.3 890.9, 38.3 882, 39.5 876.7 C 43.9 856.7, 57.3 826.4, 66.7 815.4 C 69.9 811.7, 74.2 806, 76.3 802.9 C 87.7 785.6, 123.8 749.4, 144 735.1 C 150 730.9, 158.8 724.6, 163.4 721.1 C 168.1 717.6, 174.1 713.5, 176.8 711.9 C 181.7 709, 188 704.5, 199.1 696 C 202.3 693.6, 207.4 690.4, 210.3 688.9 C 221 683.4, 245.1 667.7, 253.9 660.4 C 259 656.3, 265.8 651.1, 269.1 648.8 C 277.3 643.3, 289 633.5, 300.1 622.9 C 305.1 618.1, 312 612, 315.3 609.4 C 323 603.3, 352.7 576.1, 353.9 574 C 354.4 573.1, 358 569.9, 361.7 566.8 C 365.5 563.7, 370.4 558.6, 372.6 555.5 C 374.9 552.4, 378.5 548.5, 380.7 546.8 C 390.6 539.4, 406.8 523.5, 414.1 514 C 418.6 508.3, 425.8 499.3, 430.3 493.9 C 434.7 488.6, 440.4 480.9, 442.8 476.9 C 448.3 468.1, 454.5 459.1, 459.8 452.6 C 462 449.9, 464.9 445.2, 466.2 442.2 C 467.6 439.1, 470.6 433.9, 472.8 430.6 C 480.4 419.4, 501.8 372.7, 504.8 360.9 C 505.9 356.5, 508.4 348.1, 510.3 342 C 513.1 333.2, 514.3 325.6, 516.3 303.2 C 521.3 249.1, 517.1 206, 504.1 177.6 C 502.1 173.2, 498.8 164.6, 496.8 158.6 C 494.8 152.6, 490.8 143.8, 487.9 139.1 C 485 134.4, 481.5 128.2, 480 125.3 C 477.4 120.2, 471.6 112.3, 455.3 92.1 C 448.2 83.3, 440.6 76.3, 423.9 63.2 C 420.1 60.2, 414 55.4, 410.5 52.7 C 400.1 44.6, 369.8 26.7, 360.1 22.9 C 355.2 21, 349.5 18.6, 347.4 17.6 C 345.4 16.5, 333.8 12.9, 321.6 9.6 C 299.9 3.6, 299 3.5, 271 1.8 C 243 0.1, 233.3 -0.1, 227.2 0.8 M 719.8 19.7 C 715.9 23.1, 707.2 45.3, 707.1 51.9 C 707.1 55.3, 699.5 71.7, 694.6 78.8 C 692.2 82.4, 690.2 85.8, 690.2 86.5 C 690.2 87.2, 688.3 90.3, 686 93.4 C 683.8 96.5, 681 101.1, 680 103.7 C 678.9 106.3, 675.8 111.5, 673.1 115.3 C 670.4 119, 663.9 128.9, 658.7 137.3 C 653.5 145.7, 645.9 157.1, 641.8 162.8 C 637.7 168.5, 632.8 176.2, 631 179.8 C 629.1 183.5, 625.9 188.4, 623.9 190.8 C 621.8 193.1, 618.3 197.5, 616 200.5 C 613.7 203.5, 608.4 209.8, 604.1 214.5 C 594.6 224.9, 593.2 227.5, 591.1 238.8 C 588 254.9, 592.5 265.2, 602.1 263.8 C 608.1 262.9, 632.6 238.1, 640.2 225.2 C 642.6 221.1, 646.7 215.3, 649.2 212.4 C 651.8 209.5, 655.6 204.7, 657.8 201.7 C 662.7 194.8, 667.1 193.8, 670.3 198.8 C 673.8 204.1, 674.3 232.9, 674.1 407.1 C 674 493.6, 673.9 611.4, 674 668.9 C 674.2 969.4, 674.6 943.3, 670.1 956.2 C 665.1 970.5, 658.3 977.7, 640.9 987.1 C 630.9 992.5, 625.9 994.4, 619.8 995.3 C 603.4 997.6, 598.8 1006.6, 611.2 1012 C 614.8 1013.5, 624.7 1013.9, 674.4 1014.1 C 706.8 1014.3, 763.7 1014.7, 801 1015.1 C 872.5 1015.8, 878.3 1015.5, 884.1 1010.5 C 891.5 1004.2, 887 993, 875.1 987.7 C 839.3 971.7, 835 968.2, 829.6 950.8 C 828.5 947, 828.2 279.1, 829.3 137.9 C 830 46.2, 829.3 27, 825.1 22.6 C 820.2 17.3, 816.7 16.9, 769.1 16.5 L 723.9 16.1 719.8 19.7']], // 21
];

function tarotSuitGlyph(suit, cx, cy, s, fill, flip) {
  return `<g transform="translate(${cx.toFixed(1)} ${cy.toFixed(1)}) scale(${s.toFixed(2)} ${(flip ? -s : s).toFixed(2)})" fill="${fill}"><path d="${TAROT_SUIT_PATHS[suit]}"/></g>`;
}

/** The deck builder's low-card layout (pipeline/layout_params.py
 *  LAYOUT_PARAMS over svg_card_pipeline._get_layout), run on the
 *  game's own card box: the pip box is 27% of the card width,
 *  the top row is centred on 14% of the height, the side columns
 *  are inset 15.5% of the width, and each pip renders at 0.9 of
 *  its box. Returns the glyph scale plus each pip's centre and
 *  orientation — lower-half pips inverted, the 6/7/8 middle row
 *  split (left upright, right inverted), the 9's ninth pip in
 *  the exact middle, upright. The four suits share the layout. */
function tarotPipLayout(rank, w, h) {
  const sym = Math.round(w * 0.27);
  const r1 = Math.round(h * 0.14) - Math.floor(sym / 2);
  const r7 = h - r1 - sym;
  const mid = Math.floor(h / 2 - sym / 2);
  const cL = Math.round(w * 0.155);
  const cR = w - cL - sym;
  const cC = Math.floor(w / 2 - sym / 2);
  const P = (x, y, up) => ({ x: x + sym / 2, y: y + sym / 2, flip: !up });
  let pips;
  switch (rank) {
    case 1: pips = [P(cC, mid, true)]; break;
    case 2: pips = [P(cC, r1, true), P(cC, r7, false)]; break;
    case 3: pips = [P(cC, r1, true), P(cC, mid, true), P(cC, r7, false)]; break;
    case 4: pips = [P(cL, r1, true), P(cR, r1, true), P(cL, r7, false), P(cR, r7, false)]; break;
    case 5: pips = [P(cL, r1, true), P(cR, r1, true), P(cC, mid, true), P(cL, r7, false), P(cR, r7, false)]; break;
    case 6: pips = [P(cL, r1, true), P(cR, r1, true), P(cL, mid, true), P(cR, mid, false), P(cL, r7, false), P(cR, r7, false)]; break;
    case 7: {
      const r12 = Math.round((r1 + mid) / 2);
      pips = [P(cL, r1, true), P(cR, r1, true), P(cL, mid, true), P(cR, mid, false), P(cL, r7, false), P(cR, r7, false), P(cC, r12, true)];
      break;
    }
    case 8: {
      const r12 = Math.round((r1 + mid) / 2);
      pips = [P(cL, r1, true), P(cR, r1, true), P(cL, mid, true), P(cR, mid, false), P(cL, r7, false), P(cR, r7, false), P(cC, r12, true), P(cC, h - r12 - sym, false)];
      break;
    }
    case 9: case 10: {
      const sp = (r7 - r1) / 3;
      const re = [0, 1, 2].map(i => Math.round(r1 + i * sp)).concat(r7);
      pips = [];
      for (let i = 0; i < 4; i++) {
        const up = re[i] + sym / 2 < h / 2;
        pips.push(P(cL, re[i], up), P(cR, re[i], up));
      }
      if (rank === 9) pips.push(P(cC, mid, true));
      else {
        const r12m = Math.round((re[0] + re[1]) / 2);
        pips.push(P(cC, r12m, true), P(cC, h - r12m - sym, false));
      }
      break;
    }
    default: pips = [];
  }
  return { s: sym * 0.45, pips };
}

function tarotStar(cx, cy, r, fill) {
  const pts = [];
  for (let i = 0; i < 16; i++) {
    const rad = i % 2 ? r * 0.45 : r;
    const a = (Math.PI / 8) * i - Math.PI / 2;
    pts.push(`${(cx + rad * Math.cos(a)).toFixed(1)},${(cy + rad * Math.sin(a)).toFixed(1)}`);
  }
  return `<polygon points="${pts.join(' ')}" fill="${fill}"/>`;
}

/** The four honours' flat figures, in the card's paper tone on
 *  the suit band: Valet a triangle, Cavalier an angular horse
 *  head, Dame a crown over a gown, Roi a spiked crown over a
 *  block — silhouettes first, the letter below settles it. */
function tarotHonourFigure(rank, cx, cy, s, fill) {
  let inner;
  if (rank === 11) inner = '<polygon points="0,-0.85 0.8,0.65 -0.8,0.65"/><circle cx="0" cy="-0.95" r="0.22"/>';
  else if (rank === 12) inner = '<polygon points="-0.55,-0.8 0.28,-0.98 0.62,-0.32 0.34,0.02 0.68,0.4 0.22,0.52 0.3,0.95 -0.42,0.95 -0.34,0.2 -0.62,-0.18"/>';
  else if (rank === 13) inner = '<polygon points="-0.62,-0.6 -0.62,-0.08 -0.31,-0.34 0,-0.04 0.31,-0.34 0.62,-0.08 0.62,-0.6"/><polygon points="-0.3,0.08 0.3,0.08 0.56,0.92 -0.56,0.92"/>';
  else inner = '<polygon points="-0.66,-0.52 -0.66,0.02 0.66,0.02 0.66,-0.52 0.33,-0.2 0,-0.66 -0.33,-0.2"/><circle cx="-0.66" cy="-0.66" r="0.13"/><circle cx="0" cy="-0.82" r="0.13"/><circle cx="0.66" cy="-0.66" r="0.13"/><rect x="-0.45" y="0.18" width="0.9" height="0.72"/>';
  return `<g transform="translate(${cx.toFixed(1)} ${cy.toFixed(1)}) scale(${s.toFixed(2)})" fill="${fill}">${inner}</g>`;
}

/** One corner numeral of a trump: the deck builder's glyph
 *  with its box centre at (cx, cy), at cap height capH on the
 *  glyph's 1000-unit scale — the deck builder's own trump
 *  cards run their numerals at a cap of about 12% of the card
 *  height, and the corners here match it. flip rotates the
 *  glyph 180° in place, for the bottom corners. */
function tarotTrumpNumeral(card, cx, cy, capH, flip) {
  const [gw, gh, paths] = TAROT_TRUMP_NUMERALS[card];
  const s = (flip ? -capH : capH) / 1000;
  const inner = paths.map(d => `<path d="${d}"/>`).join('');
  return `<g transform="translate(${cx.toFixed(1)} ${cy.toFixed(1)}) scale(${s.toFixed(5)}) translate(${(-gw / 2).toFixed(1)} ${(-gh / 2).toFixed(1)})" fill="${BG_BLACK}" fill-rule="evenodd">${inner}</g>`;
}

/** Deterministic per-trump seed (mulberry32): a trump's motif
 *  is a pure function of its number, so the same composition
 *  renders in the hand, the trick and the stacks. */
function tarotMotifRand(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TAROT_MOTIF_TONES = [BG_RED, BG_BLACK, BG_BLUE, BG_YELLOW];

/** The top half's image of a trump: a small Bauhaus composition
 *  — discs, rings, a triangle, bars, a dome, a diagonal — picked
 *  from eight templates by the trump's seed, in two of the
 *  board's tones, sometimes mirrored. It draws inside the box
 *  centred on the card's axis between the corner numerals
 *  (x within ±0.27w of centre, y from 0.16h to 0.46h); the
 *  caller rotates the same string 180° for the bottom half, the
 *  two-headed convention. Two trumps are set pieces, not draws:
 *  the Petit (1) is a single ringed disc, the Monde (21) a star
 *  inside a wreath of discs. */
function tarotTrumpMotif(card, w, h) {
  const bw = w * 0.54, bh = h * 0.30, ty = h * 0.16;
  const X = u => (w / 2 + u * bw).toFixed(1);
  const Y = v => (ty + v * bh).toFixed(1);
  const R = f => (f * bh).toFixed(1);
  if (card === 1) {
    return `<circle cx="${X(0)}" cy="${Y(0.5)}" r="${R(0.34)}" fill="none" stroke="${BG_BLACK}" stroke-width="${R(0.07)}"/>`
      + `<circle cx="${X(0)}" cy="${Y(0.5)}" r="${R(0.13)}" fill="${BG_RED}"/>`;
  }
  if (card === 21) {
    let discs = '';
    for (let i = 0; i < 8; i++) {
      const a = (Math.PI / 4) * i - Math.PI / 2;
      discs += `<circle cx="${(w / 2 + Math.cos(a) * bh * 0.46).toFixed(1)}" cy="${(ty + bh * 0.5 + Math.sin(a) * bh * 0.46).toFixed(1)}" r="${R(0.06)}" fill="${BG_RED}"/>`;
    }
    return discs + tarotStar(w / 2, ty + bh * 0.5, bh * 0.30, BG_BLACK);
  }
  const rand = tarotMotifRand(card * 1013 + 77);
  const ai = Math.floor(rand() * 4);
  let bi = Math.floor(rand() * 3);
  if (bi >= ai) bi++;
  const A = TAROT_MOTIF_TONES[ai], B = TAROT_MOTIF_TONES[bi];
  let inner;
  switch (Math.floor(rand() * 8)) {
    case 0: // a sun and a satellite over a horizon bar
      inner = `<circle cx="${X(-0.18)}" cy="${Y(0.5)}" r="${R(0.33)}" fill="${A}"/>`
        + `<circle cx="${X(0.27)}" cy="${Y(0.26)}" r="${R(0.12)}" fill="${B}"/>`
        + `<rect x="${X(-0.44)}" y="${Y(0.86)}" width="${(bw * 0.88).toFixed(1)}" height="${R(0.09)}" fill="${B}"/>`;
      break;
    case 1: // concentric rings, a satellite disc
      inner = `<circle cx="${X(0)}" cy="${Y(0.5)}" r="${R(0.36)}" fill="none" stroke="${A}" stroke-width="${R(0.1)}"/>`
        + `<circle cx="${X(0)}" cy="${Y(0.5)}" r="${R(0.15)}" fill="${B}"/>`
        + `<circle cx="${X(0.36)}" cy="${Y(0.16)}" r="${R(0.08)}" fill="${A}"/>`;
      break;
    case 2: // a peak, a disc, a block
      inner = `<polygon points="${X(0)},${Y(0.06)} ${X(0.36)},${Y(0.9)} ${X(-0.36)},${Y(0.9)}" fill="${A}"/>`
        + `<circle cx="${X(0.31)}" cy="${Y(0.14)}" r="${R(0.1)}" fill="${B}"/>`
        + `<rect x="${X(-0.4)}" y="${Y(0.68)}" width="${R(0.15)}" height="${R(0.15)}" fill="${B}"/>`;
      break;
    case 3: // a dome on a baseline, a mast through it
      inner = `<path d="M ${X(-0.32)} ${Y(0.88)} A ${(bw * 0.32).toFixed(1)} ${(bw * 0.32).toFixed(1)} 0 0 1 ${X(0.32)} ${Y(0.88)} Z" fill="${A}"/>`
        + `<rect x="${(w / 2 - bw * 0.035).toFixed(1)}" y="${Y(0.14)}" width="${(bw * 0.07).toFixed(1)}" height="${(bh * 0.74).toFixed(1)}" fill="${B}"/>`
        + `<circle cx="${X(0)}" cy="${Y(0.1)}" r="${R(0.085)}" fill="${B}"/>`;
      break;
    case 4: { // three bars of uneven height on a baseline
      const hs = [0.42 + rand() * 0.12, 0.72, 0.52 + rand() * 0.12];
      inner = hs.map((hv, i) => {
        const u = [-0.33, -0.055, 0.22][i];
        return `<rect x="${(w / 2 + u * bw - bw * 0.055).toFixed(1)}" y="${Y(0.88 - hv)}" width="${(bw * 0.11).toFixed(1)}" height="${(hv * bh).toFixed(1)}" fill="${A}"/>`;
      }).join('')
        + `<circle cx="${X(-0.055)}" cy="${Y(0.07)}" r="${R(0.09)}" fill="${B}"/>`
        + `<rect x="${X(-0.45)}" y="${Y(0.88)}" width="${(bw * 0.9).toFixed(1)}" height="${R(0.08)}" fill="${B}"/>`;
      break;
    }
    case 5: // a diagonal band, a triangle, a disc
      inner = `<g transform="rotate(-24 ${X(0)} ${Y(0.48)})"><rect x="${X(-0.46)}" y="${Y(0.42)}" width="${(bw * 0.92).toFixed(1)}" height="${R(0.13)}" fill="${A}"/></g>`
        + `<polygon points="${X(-0.44)},${Y(0.94)} ${X(-0.08)},${Y(0.94)} ${X(-0.44)},${Y(0.6)}" fill="${B}"/>`
        + `<circle cx="${X(0.36)}" cy="${Y(0.12)}" r="${R(0.08)}" fill="${B}"/>`;
      break;
    case 6: { // a quarter disc, a square, a disc
      const r = bw * 0.3;
      inner = `<path d="M ${X(-0.44)} ${Y(0.06)} L ${(w / 2 - bw * 0.44 + r).toFixed(1)} ${Y(0.06)} A ${r.toFixed(1)} ${r.toFixed(1)} 0 0 1 ${X(-0.44)} ${(ty + bh * 0.06 + r).toFixed(1)} Z" fill="${A}"/>`
        + `<rect x="${X(0.16)}" y="${Y(0.6)}" width="${R(0.26)}" height="${R(0.26)}" fill="${B}"/>`
        + `<circle cx="${X(-0.18)}" cy="${Y(0.72)}" r="${R(0.11)}" fill="${B}"/>`;
      break;
    }
    default: // steps rising to a disc
      inner = [0, 1, 2].map(i => `<rect x="${X(-0.44 + i * 0.3)}" y="${Y(0.8 - i * 0.24)}" width="${(bw * 0.26).toFixed(1)}" height="${R(0.1)}" fill="${A}"/>`).join('')
        + `<circle cx="${X(0.31)}" cy="${Y(0.21)}" r="${R(0.09)}" fill="${B}"/>`;
  }
  return rand() < 0.5 ? `<g transform="translate(${w.toFixed(1)} 0) scale(-1 1)">${inner}</g>` : inner;
}

/** A suit card's rank as printed on its face: the number for
 *  1–10, a letter for the courts. The letters are the French
 *  V/C/D/R (Valet, Cavalier, Dame, Roi) only under a French UI;
 *  every other language reads the English J/K/Q/K for the same
 *  four ranks. Display only — the transcript encodes cards by
 *  index (tarotEncodeCard) and the spoken names ride
 *  games.tarot_ranks; neither moves with this letter. */
export function tarotRankLetter(rank) {
  if (rank <= 10) return String(rank);
  return (getLang() === 'fr' ? 'VCDR' : 'JKQK')[rank - 11];
}

/** A card's face, drawn in a 0..w × 0..h box (the caller wraps
 *  it in a positioned group). */
function tarotCardFace(card, w, h) {
  const parts = [];
  parts.push(`<rect x="0" y="0" width="${w}" height="${h}" rx="${Math.max(4, w * 0.08)}" fill="${BG_FIELD}" stroke="${BG_BLACK}" stroke-width="2"/>`);
  if (card === 0) {
    parts.push(`<rect x="4" y="4" width="${w - 8}" height="${h - 8}" rx="${Math.max(3, w * 0.06)}" fill="${BG_YELLOW}"/>`);
    parts.push(tarotStar(w / 2, h * 0.40, w * 0.27, BG_BLACK));
    parts.push(`<text x="${w / 2}" y="${h * 0.80}" text-anchor="middle" font-size="${(w * 0.16).toFixed(1)}" font-weight="800" fill="${BG_BLACK}">EXCUSE</text>`);
    return parts.join('');
  }
  if (card <= 21) {
    // A two-headed card in the traditional manner: the deck
    // builder's numeral on all four corners (the bottom pair
    // rotated), a midline, and the seeded motif in the top
    // half, rotated 180° into the bottom half.
    const motif = tarotTrumpMotif(card, w, h);
    parts.push(`<line x1="5" y1="${h / 2}" x2="${w - 5}" y2="${h / 2}" stroke="${BG_BLACK}" stroke-width="${Math.max(1.2, w * 0.018).toFixed(2)}"/>`);
    parts.push(motif);
    parts.push(`<g transform="rotate(180 ${(w / 2).toFixed(1)} ${(h / 2).toFixed(1)})">${motif}</g>`);
    const capH = h * 0.12, ncx = w * 0.145, ncy = h * 0.09;
    parts.push(tarotTrumpNumeral(card, ncx, ncy, capH, false));
    parts.push(tarotTrumpNumeral(card, w - ncx, ncy, capH, false));
    parts.push(tarotTrumpNumeral(card, ncx, h - ncy, capH, true));
    parts.push(tarotTrumpNumeral(card, w - ncx, h - ncy, capH, true));
    return parts.join('');
  }
  const suit = tarotSuit(card), rank = tarotRank(card);
  const fill = TAROT_SUIT_FILL[suit];
  const rankLabel = tarotRankLetter(rank);
  // The corner index sits in the strip left of the pip field:
  // the deck builder's top row is centred on 14% of the height —
  // the old label's height — and its left column's ink starts at
  // ~17% of the width, so the label is centred on 10% of the
  // width and sized in width units to keep even "10" inside the
  // strip (the deck builder's own corner index lives in the same
  // strip and never touches its pips). The glyph beneath it
  // keeps its size and height, aligned on the same axis.
  parts.push(`<text x="${w * 0.10}" y="${h * 0.15}" text-anchor="middle" font-size="${(w * 0.105).toFixed(1)}" font-weight="800" fill="${fill}">${rankLabel}</text>`);
  parts.push(tarotSuitGlyph(suit, w * 0.10, h * 0.235, w * 0.05, fill, false));
  if (rank <= 10) {
    const layout = tarotPipLayout(rank, w, h);
    for (const pip of layout.pips) {
      parts.push(tarotSuitGlyph(suit, pip.x, pip.y, layout.s, fill, pip.flip));
    }
  } else {
    parts.push(`<rect x="${w * 0.14}" y="${h * 0.30}" width="${w * 0.72}" height="${h * 0.40}" fill="${fill}"/>`);
    parts.push(tarotHonourFigure(rank, w / 2, h * 0.50, w * 0.30, BG_FIELD));
    parts.push(`<text x="${w / 2}" y="${h * 0.88}" text-anchor="middle" font-size="${(h * 0.20).toFixed(1)}" font-weight="800" fill="${fill}">${rankLabel}</text>`);
  }
  return parts.join('');
}

/** A card's back, in the same box: ink, a red frame, a yellow
 *  diamond and a red heart-of-the-table disc. */
function tarotCardBack(w, h) {
  return `<rect x="0" y="0" width="${w}" height="${h}" rx="${Math.max(4, w * 0.08)}" fill="${BG_BLACK}" stroke="${BG_FIELD}" stroke-width="2"/>`
    + `<rect x="5" y="5" width="${w - 10}" height="${h - 10}" fill="none" stroke="${BG_RED}" stroke-width="2"/>`
    + `<polygon points="${w / 2},${h * 0.22} ${w * 0.76},${h / 2} ${w / 2},${h * 0.78} ${w * 0.24},${h / 2}" fill="none" stroke="${BG_YELLOW}" stroke-width="2"/>`
    + `<circle cx="${w / 2}" cy="${h / 2}" r="${w * 0.10}" fill="${BG_RED}"/>`;
}

function tarotCardGroup(card, x, y, w, h, opts = {}) {
  const inner = opts.back ? tarotCardBack(w, h) : tarotCardFace(card, w, h);
  const anim = opts.anim
    ? `<animateTransform attributeName="transform" type="translate" from="${opts.anim.dx} ${opts.anim.dy}" to="0 0" dur="0.18s" begin="0s" fill="freeze" additive="sum"/>`
    : '';
  return `<g transform="translate(${x} ${y})"${opts.opacity !== undefined ? ` opacity="${opts.opacity}"` : ''}>${anim}${inner}</g>`;
}

/** One stack: offset backs for depth, the top card (a back while
 *  its reveal is pending), and a count badge past one card. */
function tarotStackGroup(view, side, i, x, y) {
  const st = view.stacks[side][i];
  if (!st.length) {
    return `<rect x="${x}" y="${y}" width="${TAROT_STACK_W}" height="${TAROT_STACK_H}" rx="6" fill="none" stroke="${BG_BLACK}" stroke-width="1.5" stroke-dasharray="4 4" opacity="0.35"/>`;
  }
  const parts = [];
  for (let d = Math.min(st.length - 1, 2); d >= 1; d--) {
    parts.push(`<g transform="translate(${x + d * 3} ${y + d * 3})">${tarotCardBack(TAROT_STACK_W, TAROT_STACK_H)}</g>`);
  }
  const top = st[st.length - 1];
  const faceDown = view.pendingReveal[side] === i;
  parts.push(tarotCardGroup(top, x, y, TAROT_STACK_W, TAROT_STACK_H, { back: faceDown }));
  if (st.length > 1) {
    parts.push(`<g><circle cx="${x + TAROT_STACK_W - 10}" cy="${y + TAROT_STACK_H - 10}" r="11" fill="${BG_BLACK}"/><text x="${x + TAROT_STACK_W - 10}" y="${y + TAROT_STACK_H - 6}" text-anchor="middle" font-size="11" font-weight="700" fill="${BG_FIELD}">${st.length}</text></g>`);
  }
  return parts.join('');
}

function tarotBoardSvg() {
  const v = tarotView();
  return tarotBoardSvgFor(v, {
    playable: tarotPlayableCards(v),
    focusKey: tarotEffectiveFocusKey(v),
    anim: _tarotAnim,
    dimInactive: tarotLive() && !_tarotBeat,
  });
}

/** The tarot table, drawn for one replayed view — the solo pane
 *  above and the group pane (js/group-tarot.js) share this one
 *  renderer, the bgBoardSvgFor pattern. The view is in DISPLAY
 *  space: 'w' is the viewer at the bottom, 'b' the opponent
 *  across the table — solo's replay already stands that way,
 *  and the group pane hands in its side-swapped replay, so the
 *  drawing code never learns which seat is whose. What the
 *  renderer draws of the opponent is their hand as backs and
 *  their stack tops: the deal derives from the seed both
 *  clients hold, so a file reader could derive the buried
 *  cards and the opponent's hand — the UI never renders that
 *  hidden information (D7); it shows each viewer only what
 *  their seat at the table shows. opts:
 *    playable    the viewer's playable cards (their lift, their
 *                cells' spoken state) — a Set of card ids
 *    focusKey    the roving-tabindex cell key, or null
 *    anim        { card, dx, dy } — the glide of the card just
 *                played, or null
 *    action      the hit cells' data-action (the group pane's
 *                cells answer to its own handler)
 *    boardAttr   extra attributes on the hit cells (the group
 *                pane's board mark, which keeps the solo
 *                keyboard handler off them)
 *    helpId      the help paragraph the board names
 *    meName / oppName  the names under the trick's two slots
 *    dimInactive dim the viewer's unplayable hand cards while
 *                an answer is owed (solo: a live game outside
 *                its beat; the group pane: a live game on the
 *                viewer's turn) */
export function tarotBoardSvgFor(view, opts = {}) {
  const v = view;
  const playable = opts.playable || new Set();
  const focusKey = opts.focusKey ?? null;
  const anim = opts.anim || null;
  const action = opts.action || 'games-tarot-play';
  const boardAttr = opts.boardAttr || '';
  const helpId = opts.helpId || 'tarotBoardHelp';
  const meName = opts.meName ?? t('games.you');
  const oppName = opts.oppName ?? MASCOT_NAME;
  const parts = [];
  parts.push(`<rect x="0" y="0" width="640" height="620" fill="#191919"/>`);
  parts.push(`<rect x="10" y="10" width="620" height="600" fill="${BG_FIELD}"/>`);
  // Clawderlos's hand: one back per card he holds.
  const botN = v.hand.b.length;
  for (let i = 0; i < botN; i++) {
    parts.push(`<g transform="translate(${tarotBotHandX(botN, i).toFixed(1)} ${TAROT_BOT_HAND_Y})">${tarotCardBack(TAROT_BACK_W, TAROT_BACK_H)}</g>`);
  }
  for (let i = 0; i < 7; i++) parts.push(tarotStackGroup(v, 'b', i, TAROT_STACK_X(i), TAROT_BOT_STACK_Y));
  // The trick, on its ink panel. A finished trick stays, faded,
  // until the next lead; the winner's card wears the yellow edge.
  parts.push(`<rect x="204" y="190" width="236" height="172" rx="10" fill="${BG_BLACK}"/>`);
  const trick = v.trick || v.lastTrick;
  if (trick) {
    const complete = trick.reply !== null && trick.reply !== undefined;
    const winner = complete
      ? (tarotReplyWins(trick.lead, trick.reply) ? (trick.leader === 'w' ? 'b' : 'w') : trick.leader)
      : null;
    const faded = v.trick ? undefined : 0.45;
    const animFor = (card) => anim && anim.card === card ? anim : undefined;
    parts.push(tarotCardGroup(trick.lead, TAROT_TRICK_X.lead, TAROT_TRICK_Y, TAROT_CARD_W, TAROT_CARD_H, { opacity: faded, anim: animFor(trick.lead) }));
    if (complete) {
      parts.push(tarotCardGroup(trick.reply, TAROT_TRICK_X.reply, TAROT_TRICK_Y, TAROT_CARD_W, TAROT_CARD_H, { opacity: faded, anim: animFor(trick.reply) }));
    } else {
      parts.push(`<rect x="${TAROT_TRICK_X.reply}" y="${TAROT_TRICK_Y}" width="${TAROT_CARD_W}" height="${TAROT_CARD_H}" rx="7" fill="none" stroke="${BG_FIELD}" stroke-width="1.5" stroke-dasharray="5 5" opacity="0.5"/>`);
    }
    if (winner === trick.leader) parts.push(`<rect x="${TAROT_TRICK_X.lead - 3}" y="${TAROT_TRICK_Y - 3}" width="${TAROT_CARD_W + 6}" height="${TAROT_CARD_H + 6}" rx="9" fill="none" stroke="${BG_YELLOW}" stroke-width="3" pointer-events="none"/>`);
    else if (winner) parts.push(`<rect x="${TAROT_TRICK_X.reply - 3}" y="${TAROT_TRICK_Y - 3}" width="${TAROT_CARD_W + 6}" height="${TAROT_CARD_H + 6}" rx="9" fill="none" stroke="${BG_YELLOW}" stroke-width="3" pointer-events="none"/>`);
    const leadName = trick.leader === 'w' ? meName : oppName;
    const replyName = trick.leader === 'w' ? oppName : meName;
    parts.push(`<text x="${TAROT_TRICK_X.lead + TAROT_CARD_W / 2}" y="355" text-anchor="middle" font-size="11" font-weight="600" fill="${BG_FIELD}">${esc(leadName)}</text>`);
    parts.push(`<text x="${TAROT_TRICK_X.reply + TAROT_CARD_W / 2}" y="355" text-anchor="middle" font-size="11" font-weight="600" fill="${BG_FIELD}">${esc(replyName)}</text>`);
  }
  for (let i = 0; i < 7; i++) parts.push(tarotStackGroup(v, 'w', i, TAROT_STACK_X(i), TAROT_MY_STACK_Y));
  // The player's hand: playable cards lift, the rest dim while
  // an answer is owed — both read off the legal surface.
  const n = v.hand.w.length;
  v.hand.w.forEach((card, i) => {
    const lift = playable.has(card) ? 12 : 0;
    const dim = v.turn === 'w' && !!opts.dimInactive && !playable.has(card);
    parts.push(tarotCardGroup(card, tarotHandX(n, i), TAROT_HAND_Y - lift, TAROT_HAND_W, TAROT_HAND_H, { opacity: dim ? 0.45 : undefined }));
  });
  // Hit cells (keyboard + pointer share them).
  for (const cell of tarotCellGrid(v)) {
    let x, y, w, h, card;
    if (cell.key.startsWith('s')) {
      const i = Number(cell.key.slice(1));
      const st = v.stacks.w[i];
      card = st[st.length - 1];
      x = TAROT_STACK_X(i); y = TAROT_MY_STACK_Y; w = TAROT_STACK_W; h = TAROT_STACK_H;
    } else {
      card = Number(cell.key.slice(1));
      const i = v.hand.w.indexOf(card);
      x = tarotHandX(n, i); y = TAROT_HAND_Y - (playable.has(card) ? 12 : 0); w = TAROT_HAND_W; h = TAROT_HAND_H;
    }
    const label = tarotCellAriaLabelFor(cell.key, v, playable);
    parts.push(`<rect class="tarot-hit" x="${x.toFixed(1)}" y="${y}" width="${w}" height="${h}" fill="transparent" role="gridcell" tabindex="${cell.key === focusKey ? '0' : '-1'}" aria-label="${esc(label)}" data-action="${action}"${boardAttr} data-card="${card}" data-cell="${cell.key}"><title>${esc(label)}</title></rect>`);
  }
  return `<svg class="tarot-board" viewBox="0 0 640 620" role="grid" aria-label="${esc(t('games.tarot_board_label'))}" aria-describedby="${helpId}">${parts.join('')}</svg>`;
}

function tarotStatusText() {
  const g = tarotGame(), v = tarotView();
  if (!g || !v) return '';
  if (g.status === 'conceded') return t('games.tarot_conceded', MASCOT_NAME, -g.matchPoints);
  if (v.over) {
    if (v.winner === 'w') return t('games.tarot_won', v.taken.w.points, v.taken.b.points);
    if (v.winner === 'b') return t('games.tarot_lost', MASCOT_NAME, v.taken.b.points, v.taken.w.points);
    return t('games.tarot_draw', v.taken.w.points);
  }
  if (_tarotBeat && v.trick) {
    const winner = tarotReplyWins(v.trick.lead, v.trick.reply) ? (v.trick.leader === 'w' ? 'b' : 'w') : v.trick.leader;
    return winner === 'w' ? t('games.tarot_trick_you') : t('games.tarot_trick_bot', MASCOT_NAME);
  }
  if (_tarotThinking) return t('games.thinking');
  if (v.turn === 'b') return t('games.tarot_turn_bot', MASCOT_NAME);
  return v.trick ? t('games.tarot_turn_reply') : t('games.tarot_turn_lead');
}

function tarotStatsHtml() {
  const { byLevel } = _session.tarotStats;
  const total = { played: 0, won: 0, lost: 0, drawn: 0, points: 0 };
  const rows = [];
  for (const lvl of ['1', '2', '3']) {
    const s = byLevel[lvl];
    for (const k of Object.keys(total)) total[k] += s[k];
    if (s.played) rows.push(`<p class="chess-stats-line">${esc(t('games.tarot_stats_level_line', t(`games.level_${lvl}`), s.played, s.won, s.lost, s.drawn, s.points))}</p>`);
  }
  if (!rows.length) return '';
  return `<div class="chess-stats">
    <h4 class="chess-stats-title">${esc(t('games.tarot_stats_title', MASCOT_NAME))}</h4>
    ${rows.join('')}
    ${rows.length > 1 ? `<p class="chess-stats-line chess-stats-total">${esc(t('games.tarot_stats_total_line', total.played, total.won, total.lost, total.drawn, total.points))}</p>` : ''}
  </div>`;
}

function tarotBoardHtml() {
  const g = tarotGame(), v = tarotView();
  const kind = tarotResultKind(g, v);
  const scoreLine = (name, taken) => `<p class="tarot-score-line">${esc(t('games.tarot_score_line', name, taken.points, taken.bouts, tarotThreshold(taken.bouts)))}</p>`;
  let detail = '';
  if (v.over) {
    const mp = v.matchPoints;
    detail = `<p class="tarot-result-detail">${esc(t('games.tarot_result_detail', v.taken.w.points, v.taken.w.bouts, tarotThreshold(v.taken.w.bouts), MASCOT_NAME, v.taken.b.points, v.taken.b.bouts, tarotThreshold(v.taken.b.bouts)))}</p>
      <p class="tarot-result-detail">${esc(t('games.tarot_match_points', mp > 0 ? `+${mp}` : `${mp}`))}</p>`;
  } else if (g.status === 'conceded') {
    detail = `<p class="tarot-result-detail">${esc(t('games.tarot_match_points', `${g.matchPoints}`))}</p>`;
  }
  return `
    <div class="chess-head">
      <h3 class="chess-title">${lucideIcon('tarot-card', 18, 'currentColor')} ${esc(t('games.tarot'))}</h3>
      <p class="chess-status${kind ? ` chess-result chess-result-${kind}` : ''}" role="status">${esc(tarotStatusText())}</p>
    </div>
    <div class="chess-layout">
      <div class="chess-board-wrap tarot-board-wrap">${tarotBoardSvg()}<p class="chess-sr-only" id="tarotBoardHelp">${esc(t('games.tarot_help'))}</p></div>
      <div class="chess-side">
        <div class="chess-controls">
          <div class="chess-player-card">
            ${mascotAvatarHtml(36)}
            <div class="chess-player-main">
              <span class="chess-player-name">${esc(MASCOT_NAME)}</span>
              <div class="page-filters chess-seg" role="group" aria-label="${esc(t('games.difficulty'))}">${[1, 2, 3].map(l => segBtn('games-tarot-level', 'level', String(l), g.level === l, t(`games.level_${l}`))).join('')}</div>
            </div>
          </div>
          <div class="chess-player-card">
            <span class="sharing-avatar chess-you-avatar" style="width:36px;height:36px">${lucideIcon('user', 20, 'currentColor')}</span>
            <div class="chess-player-main">
              <span class="chess-player-name">${esc(t('games.you'))}</span>
              <span class="tarot-lead-line">${esc(t('games.tarot_leads', g.starter === 'w' ? t('games.you') : MASCOT_NAME))}</span>
            </div>
          </div>
          <div class="tarot-scores">
            ${scoreLine(t('games.you'), v.taken.w)}
            ${scoreLine(MASCOT_NAME, v.taken.b)}
            <p class="tarot-score-line tarot-trick-line">${esc(t('games.tarot_trick_n', Math.min(v.tricks + 1, TAROT_TRICKS), TAROT_TRICKS))}</p>
          </div>
          ${detail}
          <div class="chess-actions">
            <button type="button" class="btn" data-action="games-tarot-new">${lucideIcon('rotate-ccw', 14, 'currentColor')} ${esc(t('games.new_game'))}</button>
            <button type="button" class="btn" data-action="games-tarot-concede"${tarotLive() ? '' : ' disabled'}>${lucideIcon('flag', 14, 'currentColor')} ${esc(t('games.tarot_concede'))}</button>
          </div>
        </div>
        ${tarotStatsHtml()}
      </div>
    </div>`;
}

// ── Pieces ───────────────────────────────────────────────────────
// One SVG rendering for the whole board (requirement: every visual
// element is SVG — squares, highlights, dots, rings and pieces).
// The pieces are the classic silhouettes — a pawn's ball head on
// its collar, the rook's battlements, the knight's horse head in
// profile, the bishop's mitre with its diagonal cut, the queen's
// coronet, the king's crown under a cross — drawn the Bauhaus
// way: flat single-fill geometry in a 45×45 space, straight
// lines and perfect circles/arcs only, no gradients or shading.
// (They began as Josef Hartwig's 1922 form-encodes-movement
// glyphs; recognisability won, the execution stayed.) One fill
// per side with the contrasting tone for stroke and detail, in
// the backgammon board's tones: off-white against near-black.

const PIECE_FILL = { w: '#f7f2e7', b: '#17171a' };
const PIECE_STROKE = { w: '#191919', b: '#f7f2e7' };
const PIECE_DETAIL = { w: '#191919', b: '#f7f2e7' };

export function pieceShapes(kind, color) {
  const d = PIECE_DETAIL[color];
  const detail = `fill="none" stroke="${d}" stroke-linecap="round"`;
  switch (kind) {
    case 'P': return `
      <circle cx="22.5" cy="13" r="5.8"/>
      <path d="M16 20.5h13l1.8 4.6H14.2Z"/>
      <path d="M18.6 25.1h7.8l1.7 8.4H16.9Z"/>
      <rect x="13" y="33.5" width="19" height="4.2" rx="1.8"/>`;
    case 'R': return `
      <path d="M14.8 33L15.5 13.8V9.5h3.4v3.6h1.9V9.5h3.4v3.6h1.9V9.5h3.4v4.3L30.2 33Z"/>
      <path d="M16.4 18h12.2" ${detail} stroke-width="1.8"/>
      <rect x="12.8" y="33" width="19.4" height="4.4" rx="1.8"/>`;
    case 'N': return `
      <path d="M15.5 37.5L14.8 29.5L11.5 25.2L12.2 19.2L16.4 15.8L17.2 10.2L20.6 12.6L23.8 6.8L25.8 12.8C30.5 16.5 32.8 21.5 33.2 27.5L33.6 37.5Z"/>
      <path d="M25.2 14.6C28.8 18.2 30.6 22.6 30.9 27.8" ${detail} stroke-width="1.8"/>
      <circle cx="20.3" cy="16.8" r="1.7" fill="${d}" stroke="none"/>
      <circle cx="14.4" cy="21.6" r="1.1" fill="${d}" stroke="none"/>`;
    case 'B': return `
      <circle cx="22.5" cy="7.4" r="2.6"/>
      <path d="M22.5 10.8A8.6 13.2 0 1 0 22.5 31.2A8.6 13.2 0 1 0 22.5 10.8Z"/>
      <path d="M19.2 18.8L25.8 26.4" ${detail} stroke-width="2.8"/>
      <rect x="14.6" y="30.6" width="15.8" height="3.6" rx="1.7"/>
      <rect x="12.8" y="34.2" width="19.4" height="4" rx="1.8"/>`;
    case 'Q': return `
      <path d="M12.6 31.5L10.8 14.5L13.8 19.5L16.8 12.8L19.6 17.8L22.5 10.8L25.4 17.8L28.2 12.8L31.2 19.5L34.2 14.5L32.4 31.5Z"/>
      <circle cx="10.8" cy="12" r="1.9"/>
      <circle cx="16.8" cy="10.3" r="1.9"/>
      <circle cx="22.5" cy="8.3" r="1.9"/>
      <circle cx="28.2" cy="10.3" r="1.9"/>
      <circle cx="34.2" cy="12" r="1.9"/>
      <circle cx="22.5" cy="25" r="2" fill="${d}" stroke="none"/>
      <rect x="11.8" y="31.5" width="21.4" height="4.2" rx="1.8"/>`;
    case 'K': return `
      <path d="M21.2 3.2h2.6v3.2h3.2v2.6h-3.2v3.4h-2.6V9H18V6.4h3.2Z"/>
      <rect x="21.3" y="12.4" width="2.4" height="3.2"/>
      <path d="M13 31.5L11.8 16L18.5 21.5L22.5 15.5L26.5 21.5L33.2 16L32 31.5Z"/>
      <circle cx="22.5" cy="25.5" r="2" fill="${d}" stroke="none"/>
      <rect x="12" y="31.5" width="21" height="4.2" rx="1.8"/>`;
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
  return chessEffectiveFocusSq(_focusSq, player, pos);
}

/** The roving square for any chess board: the tracked focus square
 *  when one is held, else the viewing side's king square. Shared
 *  with the group pane (js/group-chess.js), which tracks its own
 *  focus square against the same rule. */
export function chessEffectiveFocusSq(focusSq, player, pos) {
  if (focusSq >= 0 && focusSq < 64) return focusSq;
  const king = pos ? pos.board.indexOf(player === 'w' ? 'K' : 'k') : -1;
  return king >= 0 ? king : (player === 'w' ? 0 : 63);
}

/** The one chess board rendering — squares, highlights, pieces and
 *  the keyboard grid — parameterised over everything a session
 *  holds, so the solo pane and the group pane paint the identical
 *  board. `action` names the hit cells' data-action (the group
 *  pane's cells carry `boardAttr` too, marking them as its own so
 *  the solo keyboard handler leaves them alone), and `helpId` is
 *  the board's described-by target in the hosting pane. A move
 *  glide is presentation over the painted position: `animFrom`
 *  (the solo pane's just-played move) or `animMoves` (the group
 *  pane's remote move — a list, because castling travels two
 *  pieces) names the squares the pieces at the destinations set
 *  out from; either is suppressed under reduced motion. */
export function chessBoardSvg({ pos, player, selected = -1, targets = [], lastMove = null, animFrom = null, animMoves = null, focusSq = -1, action = 'games-chess-square', boardAttr = '', helpId = 'chessBoardHelp' }) {
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const checkSq = pos && inCheck(pos) ? pos.board.indexOf(pos.turn === 'w' ? 'K' : 'k') : -1;
  const targetTos = new Set(targets.map(m => m.to));
  const rows = [];
  for (let dy = 0; dy < 8; dy++) {
    const parts = [];
    for (let dx = 0; dx < 8; dx++) {
      const file = player === 'w' ? dx : 7 - dx;
      const rank = player === 'w' ? 7 - dy : dy;
      const sq = rank * 8 + file;
      const x = dx * 50, y = dy * 50;
      const light = (file + rank) % 2 === 1;
      parts.push(`<rect class="chess-sq" x="${x}" y="${y}" width="50" height="50" style="fill:var(${light ? '--chess-sq-light' : '--chess-sq-dark'})"/>`);
      if (lastMove && (lastMove.from === sq || lastMove.to === sq)) {
        parts.push(`<rect x="${x}" y="${y}" width="50" height="50" style="fill:var(--chess-lastmove)" pointer-events="none"/>`);
      }
      if (sq === checkSq) {
        parts.push(`<rect x="${x}" y="${y}" width="50" height="50" style="fill:var(--chess-check)" pointer-events="none"/>`);
      }
      if (sq === selected) {
        parts.push(`<rect x="${x + 1.5}" y="${y + 1.5}" width="47" height="47" fill="none" style="stroke:var(--chess-select)" stroke-width="3" pointer-events="none"/>`);
      }
      const piece = pos.board[sq];
      if (piece) {
        const glide = animMoves
          ? animMoves.find(m => m.to === sq) || null
          : (animFrom && animFrom.to === sq ? animFrom : null);
        const fromXY = glide && !reduced ? displayXY(glide.from, player) : null;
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
      parts.push(`<rect class="chess-hit" x="${x}" y="${y}" width="50" height="50" fill="transparent" role="gridcell" tabindex="${sq === focusSq ? '0' : '-1'}" aria-selected="${sq === selected ? 'true' : 'false'}" aria-label="${esc(squareAriaLabel(sq, pos.board, selected, targetTos))}" data-action="${action}"${boardAttr ? ` ${boardAttr}` : ''} data-sq="${sq}"><title>${squareName(sq)}</title></rect>`);
    }
    rows.push(`<g role="row">${parts.join('')}</g>`);
  }
  return `<svg class="chess-board" viewBox="0 0 400 400" role="grid" aria-label="${esc(t('games.board_label'))}" aria-describedby="${helpId}">${rows.join('')}</svg>`;
}

function boardSvg() {
  const g = game(), pos = position();
  return chessBoardSvg({
    pos, player: g.player, selected: _selected, targets: _targets,
    lastMove: _lastMove, animFrom: _animFrom, focusSq: effectiveFocusSq(g.player, pos),
  });
}

/** The result treatment for a chess game: 'win' | 'loss' | 'draw'
 *  once it is over, null while it is live. A pure function of the
 *  stored game's status/winner, so the suite can pin the whole
 *  table. The pane renders a non-null kind as a filled banner on
 *  the status element itself — the element stays the single
 *  role="status" live region, so the result is announced exactly
 *  as a turn change is, and there is never a second status line. */
export function chessResultKind(g) {
  if (!g) return null;
  if (g.status === 'checkmate') return g.winner === 'player' ? 'win' : 'loss';
  if (g.status === 'resigned') return 'loss';
  if (g.status === 'stalemate' || g.status === 'draw') return 'draw';
  return null;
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

/** The move list for a SAN sequence — shared with the group pane,
 *  whose games carry the same movetext. */
export function chessMovesHtml(list) {
  if (!list.length) return '';
  const rows = [];
  for (let i = 0; i < list.length; i += 2) {
    rows.push(`<div class="chess-move-row"><span class="chess-move-num">${i / 2 + 1}.</span><span class="chess-move-san${i === list.length - 1 ? ' current' : ''}">${esc(list[i])}</span><span class="chess-move-san${i + 1 === list.length - 1 ? ' current' : ''}">${esc(list[i + 1] || '')}</span></div>`);
  }
  return `<div class="chess-moves" aria-label="${esc(t('games.moves_label'))}">${rows.join('')}</div>`;
}

function movesHtml() {
  return chessMovesHtml(sans());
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

/** One segment button of a .filter-btn group — the pane's shared
 *  selector component, exported for the group pane's switcher and
 *  colour picker, which wear the same component. `extra` is raw
 *  HTML appended inside the button after the label (the group
 *  switcher's pending-turn badge); callers that pass none render
 *  exactly the button above. */
export function segBtn(action, dataKey, dataVal, current, label, extra = '') {
  return `<button type="button" class="filter-btn${current ? ' active' : ''}" data-action="${action}" data-${dataKey}="${dataVal}" aria-pressed="${current ? 'true' : 'false'}">${esc(label)}${extra}</button>`;
}

/** The pending-turn badge a group pane's switcher button wears
 *  for the one game its button names — the same .tab-badge the
 *  tab and subview chips carry, counting that single game. The
 *  group panes render it through segBtn's extra; the solo
 *  switcher never does — its opponent answers on the spot, so
 *  no game there ever stands awaiting anyone. */
export function switchBadgeHtml(show) {
  return `<span class="tab-badge" aria-label="${esc(t('groups.games_your_move'))}"${show ? '' : ' hidden'}><span class="tab-badge-num">1</span></span>`;
}

// Which game the subview shows. View state only — never stored:
// each game keeps its own saved state and stats in the blob, and
// switching loses neither.
let _activeGame = 'chess';

// Each game has its own URL, in the #groups/tips shape: the
// Groups view's hash plus the subview plus the game. main.js
// routes a cold load or a hashchange on one of these here (via
// groups.js's openAnnounceGame), and gamesSwitch keeps the hash
// current as the player moves between the games.
export const GAMES_CHESS_HASH = '#groups/games/chess';
export const GAMES_BG_HASH = '#groups/games/backgammon';
export const GAMES_TAROT_HASH = '#groups/games/tarot';

export function gamesHashFor(which) {
  return which === 'backgammon' ? GAMES_BG_HASH : which === 'tarot' ? GAMES_TAROT_HASH : GAMES_CHESS_HASH;
}

export function parseGamesHash(hash) {
  return hash === GAMES_CHESS_HASH ? 'chess' : hash === GAMES_BG_HASH ? 'backgammon' : hash === GAMES_TAROT_HASH ? 'tarot' : null;
}

export function gamesActiveGame() { return _activeGame; }

/** Keep the per-game URL current — only the group view hashes
 *  are ever rewritten, exactly the set the Tips link rewrites. */
function syncGamesHash(which) {
  const hash = window.location?.hash;
  if (!hash) return;
  if (hash === '#groups' || hash === '#groups/tips' || parseGamesHash(hash)) {
    const want = gamesHashFor(which);
    if (hash !== want) history.replaceState(null, '', want);
  }
}

/** The game the pane can actually show: the standing one while
 *  it is visible, else the first visible game — the per-user
 *  visibility setting (js/games-visibility.js) may hide the
 *  standing game under the pane, and the pane then opens on a
 *  game the user kept. Null when every game is hidden (the
 *  subview's chip is gone in that state, so the pane is not
 *  painted at all). */
function effectiveGame() {
  const visible = visibleGameKeys();
  return visible.includes(_activeGame) ? _activeGame : visible[0] || null;
}

export function gamesEffectiveGame() { return effectiveGame(); }

export function gamesSwitch(which) {
  if (which !== 'chess' && which !== 'backgammon' && which !== 'tarot') return;
  if (!gameIsVisible(which)) return;
  syncGamesHash(which);
  if (_activeGame === which) return;
  // Leaving the tarot table mid-beat settles the trick first, so
  // the state the pane returns to is the scored one.
  if (_activeGame === 'tarot') {
    if (_tarotBeat) settleTarotTrick();
    clearTarotTimer(); _tarotThinking = false;
  }
  _activeGame = which;
  refreshGamesPane();
  // A cube offer Clawderlos made while the chess pane was up is
  // answered now that the backgammon pane is on screen.
  if (which === 'backgammon') maybeScheduleBgBot();
  if (which === 'tarot') maybeScheduleTarotBot();
}

function gamesInnerHtml() {
  if (!_session) {
    ensureGamesState();
    return `<p class="chess-loading">${esc(t('common.loading'))}</p>`;
  }
  const visible = visibleGameKeys();
  if (!visible.length) return '';
  const active = effectiveGame();
  const switcher = `<div class="page-filters chess-seg games-switch" role="group" aria-label="${esc(t('games.switch_label'))}">${visible.map(name => segBtn('games-switch', 'game', name, active === name, t(`games.${name}`))).join('')}</div>`;
  if (active === 'backgammon') return switcher + bgBoardHtml();
  if (active === 'tarot') {
    const html = tarotBoardHtml();
    _tarotAnim = null; // the glide plays on the first render after a play, only
    return switcher + html;
  }
  const html = gamesBoardHtml();
  _animFrom = null; // the slide plays on the first render after a move, only
  return switcher + html;
}

function gamesBoardHtml() {
  const g = game();
  const canUndo = live() && sans().length > 0 && !_thinking;
  const resultKind = chessResultKind(g);
  return `
    <div class="chess-head">
      <h3 class="chess-title">${lucideIcon('crown', 18, 'currentColor')} ${esc(t('games.chess'))}</h3>
      <p class="chess-status${resultKind ? ` chess-result chess-result-${resultKind}` : ''}" role="status">${esc(statusText())}</p>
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
  const active = effectiveGame();
  const restore = active === 'backgammon'
    ? boardFocusRestore(bgBoardHasFocus(el), false)
    : active === 'tarot'
      ? boardFocusRestore(tarotBoardHasFocus(el), false)
      : boardFocusRestore(boardHasFocus(el), promoUp);
  el.innerHTML = gamesInnerHtml();
  const moves = el.querySelector('.chess-moves');
  if (moves) moves.scrollTop = moves.scrollHeight;
  if (restore && !promoUp) {
    if (active === 'backgammon') focusBgCell();
    else if (active === 'tarot') focusTarotCell();
    else focusBoardSquare();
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

/** The tarot board's focus twins — same present-tense
 *  discipline, on the .tarot-hit cells. */
function tarotBoardHasFocus(pane) {
  const ae = document.activeElement;
  return !!(ae && ae.classList && ae.classList.contains('tarot-hit')
    && (!pane || pane.contains(ae)));
}

function focusTarotCell() {
  const key = tarotEffectiveFocusKey(tarotView());
  if (!key) return;
  const cell = document.querySelector(`#groupsView .tarot-hit[data-cell="${CSS.escape(key)}"]`);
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
  // The visibility record rides along: the pane paints its
  // switcher from it, so a repaint follows when the record lands
  // (a cached record makes that a no-op beat).
  ensureGamesVisibility().then(() => refreshGamesPane());
  ensureGamesState().then(() => { refreshGamesPane(); maybeScheduleBot(); maybeScheduleBgBot(); maybeScheduleTarotBot(); });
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

/** The promotion choice modal — one builder for both chess panes:
 *  the solo pane's ids and actions by default, the group pane's
 *  when it asks. `hadFocus` is the caller's present-tense read of
 *  its own board, taken before the modal opens. */
export function openChessPromoModal({ color, modalId = 'gamesPromoModal', promoteAction = 'games-chess-promote', cancelAction = 'games-chess-promo-cancel', onCancel = null, hadFocus = false }) {
  document.getElementById(modalId)?.remove();
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay visible';
  overlay.id = modalId;
  if (onCancel) overlay.addEventListener('click', e => { if (e.target === overlay) onCancel(); });
  overlay.innerHTML = `<div class="modal chess-promo-modal">
    <h2>${esc(t('games.promote_to'))}</h2>
    <div class="chess-promo-choices">
      ${['q', 'r', 'b', 'n'].map(p => `<button type="button" class="chess-promo-btn" data-action="${promoteAction}" data-promo="${p}" aria-label="${p.toUpperCase()}"><svg viewBox="0 0 45 45" class="chess-promo-piece"><g fill="${PIECE_FILL[color]}" stroke="${PIECE_STROKE[color]}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${pieceShapes(p.toUpperCase(), color)}</g></svg></button>`).join('')}
    </div>
    <div class="modal-actions">
      <button class="modal-save" data-action="${cancelAction}">${esc(t('games.cancel'))}</button>
    </div>
  </div>`;
  document.getElementById('app').appendChild(overlay);
  // A keyboard-driven promotion lands focus on the first choice;
  // either way out, focus returns to the board (promote/cancel).
  if (hadFocus) overlay.querySelector('.chess-promo-btn')?.focus();
}

function openPromoModal() {
  openChessPromoModal({
    color: game().player,
    onCancel: () => gamesChessPromoCancel(),
    hadFocus: boardHasFocus(),
  });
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

/** The last move of a PGN movetext, for the highlight — the group
 *  pane derives it from the shared record on every render, holding
 *  no session copy of its own. */
export function chessLastMoveOf(pgn) {
  const list = pgnToSanList(pgn);
  if (!list.length) return null;
  let pos = startState();
  for (const san of list) pos = applySAN(pos, san);
  return lastMoveOf(pos, list);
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
  // The group pane's cells wear the same class under their own
  // data-board mark — js/group-chess.js runs their keyboard model.
  if (cell.dataset.board === 'group') return;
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
  // The group pane's cells wear the same class under their own
  // data-board mark — js/group-backgammon.js runs their model.
  if (cell.dataset.board === 'group-bg') return;
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if (!bgGame()) return;
  const key = cell.dataset.pt;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    gamesBgPoint(key);
    return;
  }
  if (e.key === 'Escape') {
    // A forced selection (a single admissible source) is not
    // cleared — there is nothing else to select.
    if (_bgSel !== null && bgForcedSource(bgNextSteps()) === null) {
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
  if (e.target && e.target.classList && e.target.classList.contains('chess-hit')
    && e.target.dataset.board !== 'group') {
    _focusSq = Number(e.target.dataset.sq);
  }
  if (e.target && e.target.classList && e.target.classList.contains('bg-hit')
    && e.target.dataset.board !== 'group-bg') {
    _bgFocusCell = e.target.dataset.pt;
  }
  if (e.target && e.target.classList && e.target.classList.contains('tarot-hit')
    && e.target.dataset.board !== 'group-tarot') {
    _tarotFocusKey = e.target.dataset.cell;
  }
});

document.addEventListener('keydown', (e) => {
  const cell = e.target;
  if (!cell || !cell.classList || !cell.classList.contains('tarot-hit')) return;
  if (cell.dataset.board === 'group-tarot') return; // the group pane's own handler
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if (!tarotGame()) return;
  const key = cell.dataset.cell;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    gamesTarotPlay(cell.dataset.card);
    return;
  }
  const cells = tarotCellGrid(tarotView());
  let next = null;
  if (e.key === 'ArrowLeft') next = nextTarotFocus(cells, key, -1, 0);
  else if (e.key === 'ArrowRight') next = nextTarotFocus(cells, key, 1, 0);
  else if (e.key === 'ArrowUp') next = nextTarotFocus(cells, key, 0, -1);
  else if (e.key === 'ArrowDown') next = nextTarotFocus(cells, key, 0, 1);
  else if (e.key === 'Home') next = nextTarotFocus(cells, key, -99, 0);
  else if (e.key === 'End') next = nextTarotFocus(cells, key, 99, 0);
  else return;
  e.preventDefault();
  _tarotFocusKey = next;
  const target = document.querySelector(`#groupsView .tarot-hit[data-cell="${CSS.escape(String(next))}"]`);
  if (target) target.focus({ preventScroll: true });
  document.querySelectorAll('#groupsView .tarot-hit').forEach(c => {
    c.setAttribute('tabindex', c.dataset.cell === String(_tarotFocusKey) ? '0' : '-1');
  });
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
window.gamesBgAuto = gamesBgAuto;
window.gamesBgAutoStop = gamesBgAutoStop;
window.gamesBgDouble = gamesBgDouble;
window.gamesBgCubeResponse = gamesBgCubeResponse;
window.gamesBgNew = gamesBgNew;
window.gamesBgLevel = gamesBgLevel;
window.gamesBgResign = gamesBgResign;
window.gamesBgMatchLength = gamesBgMatchLength;
window.gamesBgMatchStart = gamesBgMatchStart;
window.gamesBgNextGame = gamesBgNextGame;
window.gamesBgNewMatch = gamesBgNewMatch;
window.gamesBgAbandon = gamesBgAbandon;
window.gamesTarotPlay = gamesTarotPlay;
window.gamesTarotNew = gamesTarotNew;
window.gamesTarotLevel = gamesTarotLevel;
window.gamesTarotConcede = gamesTarotConcede;
