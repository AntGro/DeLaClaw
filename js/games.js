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
import { esc, showToast, showConfirmAction } from './utils.js';
import { lucideIcon } from './icons.js';
import { MASCOT_NAME, mascotAvatarHtml } from './announcements.js';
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

const BG_STEP_MS = 180;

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
    if (_activeGame === 'backgammon') openBgCubeModal();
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
// engine: every player checker home or borne off, the bar empty,
// no foe checker inside the player's home board and the armies
// separated for good, so no hit is possible again), the player
// may hand their remaining turns to the engine. Each auto turn
// rolls and plays at Hard through the same botChoosePlay the
// opponent uses, at the same visible pace as his turns, and
// commits as an ordinary transcript turn — after the fact an
// auto-played race is indistinguishable from a manual one. The
// cube stays manual: auto-play never offers a double, and
// Clawderlos's offer pauses it behind the cube modal — an accept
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
  if (!_session || _bgAuto || !bgLive() || _bgWork) return;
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
      _bgSel = null;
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
      _bgSel = null;
      bgPlaySteps('w', before, [step], BG_STEP_MS, () => {
        if (_bgWork && !bgNextSteps().length) bgCommitWork();
      });
      return;
    }
  }
  // (Re)select a source that starts at least one legal step —
  // a combined move's first step is one, so combined sources
  // select through the same test.
  _bgSel = options.some(s => s.from === slot) ? slot : null;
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
  refreshGamesPane();
}

export function gamesBgDouble() {
  if (!_session || _bgAuto || _bgThinking || _bgAnimating || _bgWork || !bgCanOffer('w')) return;
  appendBgEvent('D');
  scheduleBg(() => bgBotAnswerOffer());
}

export function gamesBgCubeResponse(accept) {
  if (!_session || !bgLive() || !bgView().pendingOffer || bgView().turn !== 'b') return;
  closeBgCubeModal();
  appendBgEvent(accept ? 'A' : 'R');
  if (accept) maybeScheduleBgBot();
}

/** Clear the match (and its current game) back to the chooser.
 *  Nothing is counted by leaving: finished games already landed
 *  in the record when they finished, an unfinished game and an
 *  unfinished match count nothing. */
function bgClearMatch() {
  bgResetTable();
  closeBgCubeModal();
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
function bgRollDiceSvg() {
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
  if (_bgWork && _bgSel !== null && bgCombinedTargets().has(slot)) label += `, ${t('games.bg_target_combined')}`;
  return label;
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

function bgBoardSvg() {
  const v = bgView();
  // The display state: an animation frame while a glide runs,
  // else the working turn's state, else the transcript's.
  const anim = _bgAnim;
  const state = anim ? anim.frame : _bgWork ? _bgWork.state : v.state;
  // Clawderlos's latest turn stays marked until the player rolls
  // (a working turn existing is exactly "the player has rolled").
  const hl = !_bgWork && !anim && v.status === 'playing' ? lastBotMoveHighlight(bgGame().events) : null;
  const parts = [];
  parts.push(`<rect x="0" y="0" width="632" height="440" fill="#191919"/>`);
  parts.push(`<rect x="10" y="10" width="612" height="420" fill="${BG_FIELD}"/>`);
  const targets = _bgWork && !anim ? bgTargetSlots(bgNextSteps(), _bgSel) : new Set();
  const combined = _bgWork && !anim ? bgCombinedTargets() : new Map();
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
      if (_bgSel === slot && !anim) {
        parts.push(`<rect x="${x + 1}" y="${top ? 11 : 259}" width="42" height="170" fill="none" style="stroke:var(--accent)" stroke-width="3" pointer-events="none"/>`);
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
  if (_bgSel === BG_BAR && !anim) parts.push(`<rect x="287" y="240" width="28" height="189" fill="none" style="stroke:var(--accent)" stroke-width="3" pointer-events="none"/>`);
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
  // field, one face per use with the spent uses dimmed. The
  // spent state derives from the live turn, never a side
  // counter: the working turn's steps name the dice they
  // consumed; while Clawderlos plays, the dice his completed
  // glides have consumed read spent; once a turn has committed,
  // no use of the shown roll is active any more.
  if (_bgShownDice) {
    const { dice, side } = _bgShownDice;
    let spentDice = 'all';
    if (anim && anim.side === side) spentDice = anim.spentDies;
    else if (_bgWork && side === 'w') spentDice = _bgWork.steps.map(s => s.die);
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
  if (v.pendingOffer) return v.turn === 'b' ? t('games.bg_cube_offer_pending') : t('games.bg_cube_your_offer');
  if (_bgAuto) return t('games.bg_auto_status');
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
      <h3 class="chess-title">${lucideIcon('dices', 18, 'currentColor')} ${esc(t('games.backgammon'))}</h3>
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
    : (bgLive() && !_bgWork && bgRaceAutoEligible(v.state))
      ? `<button type="button" class="btn" data-action="games-bg-auto">${lucideIcon('fast-forward', 14, 'currentColor')} ${esc(t('games.bg_auto_play'))}</button>`
      : '';
  return `${head}
    <div class="chess-layout">
      <div class="chess-board-wrap bg-board-wrap">${bgBoardSvg()}${turnActions}${resignFlag}<p class="chess-sr-only" id="bgBoardHelp">${esc(t('games.bg_help'))}</p></div>
      <div class="chess-side">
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
  if (!_session || !tarotLive() || _tarotBeat || _tarotThinking) return;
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
 *  in. Computed on the pre-play state. */
function tarotAnimSource(play, view) {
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
  const playable = tarotPlayableCards(view);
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
// Programmatic faces in the board's Bauhaus tones: suit cards by
// geometric pips, the four honours as flat figures on a suit
// band with their letter large, trumps numbered over a rotating
// geometric motif (the 21 under a star, the Petit named), the
// Excuse a yellow field with a black star. No images, no glyph
// fonts — shapes only, so the honours read by silhouette AND by
// letter at hand size.

const TAROT_SUIT_FILL = [BG_BLACK, BG_RED, BG_RED, BG_BLACK]; // spades, hearts, diamonds, clubs

const TAROT_PIPS = {
  1: [[.5, .5]],
  2: [[.5, .22], [.5, .78]],
  3: [[.5, .22], [.5, .5], [.5, .78]],
  4: [[.28, .22], [.72, .22], [.28, .78], [.72, .78]],
  5: [[.28, .22], [.72, .22], [.5, .5], [.28, .78], [.72, .78]],
  6: [[.28, .22], [.72, .22], [.28, .5], [.72, .5], [.28, .78], [.72, .78]],
  7: [[.28, .22], [.72, .22], [.5, .36], [.28, .5], [.72, .5], [.28, .78], [.72, .78]],
  8: [[.28, .22], [.72, .22], [.5, .36], [.28, .5], [.72, .5], [.5, .64], [.28, .78], [.72, .78]],
  9: [[.28, .2], [.72, .2], [.28, .4], [.72, .4], [.5, .5], [.28, .6], [.72, .6], [.28, .8], [.72, .8]],
  10: [[.28, .2], [.72, .2], [.5, .3], [.28, .4], [.72, .4], [.28, .6], [.72, .6], [.5, .7], [.28, .8], [.72, .8]],
};

function tarotSuitGlyph(suit, cx, cy, s, fill, flip) {
  let inner;
  if (suit === 2) inner = '<polygon points="0,-1 0.72,0 0,1 -0.72,0"/>';
  else if (suit === 1) inner = '<circle cx="-0.38" cy="-0.28" r="0.44"/><circle cx="0.38" cy="-0.28" r="0.44"/><polygon points="-0.8,-0.1 0.8,-0.1 0,1"/>';
  else if (suit === 0) inner = '<polygon points="0,-1 0.82,0.38 -0.82,0.38"/><circle cx="-0.4" cy="0.34" r="0.43"/><circle cx="0.4" cy="0.34" r="0.43"/><polygon points="-0.3,0.62 0.3,0.62 0.14,1 -0.14,1"/>';
  else inner = '<circle cx="0" cy="-0.42" r="0.44"/><circle cx="-0.45" cy="0.28" r="0.44"/><circle cx="0.45" cy="0.28" r="0.44"/><polygon points="-0.3,0.55 0.3,0.55 0.14,1 -0.14,1"/>';
  return `<g transform="translate(${cx.toFixed(1)} ${cy.toFixed(1)}) scale(${s.toFixed(2)} ${(flip ? -s : s).toFixed(2)})" fill="${fill}">${inner}</g>`;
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
    const motifFill = card % 3 === 0 ? BG_YELLOW : card % 3 === 1 ? BG_RED : BG_BLUE;
    if (card === 21) parts.push(tarotStar(w / 2, h * 0.30, w * 0.20, BG_YELLOW));
    else if (card % 3 === 0) parts.push(`<circle cx="${w / 2}" cy="${h * 0.30}" r="${w * 0.13}" fill="${motifFill}"/>`);
    else if (card % 3 === 1) parts.push(`<polygon points="${w / 2},${h * 0.17} ${w / 2 + w * 0.15},${h * 0.43} ${w / 2 - w * 0.15},${h * 0.43}" fill="${motifFill}"/>`);
    else parts.push(`<rect x="${w / 2 - w * 0.13}" y="${h * 0.17}" width="${w * 0.26}" height="${w * 0.26}" fill="${motifFill}"/>`);
    parts.push(`<text x="${w / 2}" y="${h * 0.72}" text-anchor="middle" font-size="${(h * 0.34).toFixed(1)}" font-weight="800" fill="${BG_BLACK}">${card}</text>`);
    parts.push(`<text x="${w * 0.15}" y="${h * 0.15}" font-size="${(h * 0.11).toFixed(1)}" font-weight="700" fill="${BG_BLACK}">${card}</text>`);
    if (card === 1) parts.push(`<text x="${w / 2}" y="${h * 0.90}" text-anchor="middle" font-size="${(w * 0.15).toFixed(1)}" font-weight="800" fill="${BG_RED}">PETIT</text>`);
    return parts.join('');
  }
  const suit = tarotSuit(card), rank = tarotRank(card);
  const fill = TAROT_SUIT_FILL[suit];
  const rankLabel = rank <= 10 ? String(rank) : 'VCDR'[rank - 11];
  parts.push(`<text x="${w * 0.14}" y="${h * 0.15}" font-size="${(h * 0.13).toFixed(1)}" font-weight="800" fill="${fill}">${rankLabel}</text>`);
  parts.push(tarotSuitGlyph(suit, w * 0.14, h * 0.235, w * 0.05, fill, false));
  if (rank === 1) {
    parts.push(tarotSuitGlyph(suit, w / 2, h * 0.52, w * 0.20, fill, false));
  } else if (rank <= 10) {
    for (const [fx, fy] of TAROT_PIPS[rank]) {
      parts.push(tarotSuitGlyph(suit, w * fx, h * fy, w * 0.068, fill, fy > 0.5));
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
    const animFor = (card) => _tarotAnim && _tarotAnim.card === card ? _tarotAnim : undefined;
    parts.push(tarotCardGroup(trick.lead, TAROT_TRICK_X.lead, TAROT_TRICK_Y, TAROT_CARD_W, TAROT_CARD_H, { opacity: faded, anim: animFor(trick.lead) }));
    if (complete) {
      parts.push(tarotCardGroup(trick.reply, TAROT_TRICK_X.reply, TAROT_TRICK_Y, TAROT_CARD_W, TAROT_CARD_H, { opacity: faded, anim: animFor(trick.reply) }));
    } else {
      parts.push(`<rect x="${TAROT_TRICK_X.reply}" y="${TAROT_TRICK_Y}" width="${TAROT_CARD_W}" height="${TAROT_CARD_H}" rx="7" fill="none" stroke="${BG_FIELD}" stroke-width="1.5" stroke-dasharray="5 5" opacity="0.5"/>`);
    }
    if (winner === trick.leader) parts.push(`<rect x="${TAROT_TRICK_X.lead - 3}" y="${TAROT_TRICK_Y - 3}" width="${TAROT_CARD_W + 6}" height="${TAROT_CARD_H + 6}" rx="9" fill="none" stroke="${BG_YELLOW}" stroke-width="3" pointer-events="none"/>`);
    else if (winner) parts.push(`<rect x="${TAROT_TRICK_X.reply - 3}" y="${TAROT_TRICK_Y - 3}" width="${TAROT_CARD_W + 6}" height="${TAROT_CARD_H + 6}" rx="9" fill="none" stroke="${BG_YELLOW}" stroke-width="3" pointer-events="none"/>`);
    const leadName = trick.leader === 'w' ? t('games.you') : MASCOT_NAME;
    const replyName = trick.leader === 'w' ? MASCOT_NAME : t('games.you');
    parts.push(`<text x="${TAROT_TRICK_X.lead + TAROT_CARD_W / 2}" y="355" text-anchor="middle" font-size="11" font-weight="600" fill="${BG_FIELD}">${esc(leadName)}</text>`);
    parts.push(`<text x="${TAROT_TRICK_X.reply + TAROT_CARD_W / 2}" y="355" text-anchor="middle" font-size="11" font-weight="600" fill="${BG_FIELD}">${esc(replyName)}</text>`);
  }
  for (let i = 0; i < 7; i++) parts.push(tarotStackGroup(v, 'w', i, TAROT_STACK_X(i), TAROT_MY_STACK_Y));
  // The player's hand: playable cards lift, the rest dim while
  // an answer is owed — both read off the legal surface.
  const playable = tarotPlayableCards(v);
  const n = v.hand.w.length;
  v.hand.w.forEach((card, i) => {
    const lift = playable.has(card) ? 12 : 0;
    const dim = v.turn === 'w' && tarotLive() && !_tarotBeat && !playable.has(card);
    parts.push(tarotCardGroup(card, tarotHandX(n, i), TAROT_HAND_Y - lift, TAROT_HAND_W, TAROT_HAND_H, { opacity: dim ? 0.45 : undefined }));
  });
  // Hit cells (keyboard + pointer share them).
  const focusKey = tarotEffectiveFocusKey(v);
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
    const label = tarotCellAriaLabel(cell.key, v);
    parts.push(`<rect class="tarot-hit" x="${x.toFixed(1)}" y="${y}" width="${w}" height="${h}" fill="transparent" role="gridcell" tabindex="${cell.key === focusKey ? '0' : '-1'}" aria-label="${esc(label)}" data-action="games-tarot-play" data-card="${card}" data-cell="${cell.key}"><title>${esc(label)}</title></rect>`);
  }
  return `<svg class="tarot-board" viewBox="0 0 640 620" role="grid" aria-label="${esc(t('games.tarot_board_label'))}" aria-describedby="tarotBoardHelp">${parts.join('')}</svg>`;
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
      <h3 class="chess-title">${lucideIcon('layers', 18, 'currentColor')} ${esc(t('games.tarot'))}</h3>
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

export function gamesSwitch(which) {
  if (which !== 'chess' && which !== 'backgammon' && which !== 'tarot') return;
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
  const switcher = `<div class="page-filters chess-seg games-switch" role="group" aria-label="${esc(t('games.switch_label'))}">${segBtn('games-switch', 'game', 'chess', _activeGame === 'chess', t('games.chess'))}${segBtn('games-switch', 'game', 'backgammon', _activeGame === 'backgammon', t('games.backgammon'))}${segBtn('games-switch', 'game', 'tarot', _activeGame === 'tarot', t('games.tarot'))}</div>`;
  if (_activeGame === 'backgammon') return switcher + bgBoardHtml();
  if (_activeGame === 'tarot') {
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
      <h3 class="chess-title">${lucideIcon('gamepad-2', 18, 'currentColor')} ${esc(t('games.chess'))}</h3>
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
  const cubeUp = !!document.getElementById('gamesBgCubeModal');
  const restore = _activeGame === 'backgammon'
    ? boardFocusRestore(bgBoardHasFocus(el), cubeUp)
    : _activeGame === 'tarot'
      ? boardFocusRestore(tarotBoardHasFocus(el), false)
      : boardFocusRestore(boardHasFocus(el), promoUp);
  el.innerHTML = gamesInnerHtml();
  const moves = el.querySelector('.chess-moves');
  if (moves) moves.scrollTop = moves.scrollHeight;
  if (restore && !promoUp && !cubeUp) {
    if (_activeGame === 'backgammon') focusBgCell();
    else if (_activeGame === 'tarot') focusTarotCell();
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
  if (e.target && e.target.classList && e.target.classList.contains('tarot-hit')) {
    _tarotFocusKey = e.target.dataset.cell;
  }
});

document.addEventListener('keydown', (e) => {
  const cell = e.target;
  if (!cell || !cell.classList || !cell.classList.contains('tarot-hit')) return;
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
