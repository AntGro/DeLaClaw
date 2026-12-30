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
import { esc } from './utils.js';
import { lucideIcon } from './icons.js';
import { MASCOT_NAME, mascotAvatarHtml } from './announcements.js';
import {
  startState, applySAN, makeMove, moveToSAN, generateLegalMoves, gameResult,
  inCheck, findBestMove, sanListToPgn, pgnToSanList, squareName,
} from './chess.js';

export const GAMES_STATE_KEY = 'games_state';
export const GAMES_LS_KEY = 'claw_cc_games_state';

const BOT_DELAY_MS = 700;      // long enough for the move slide to settle
const MOVE_ANIM_MS = 180;

// ── Stored shape ─────────────────────────────────────────────────
// { chess: { id, pgn, player: 'w'|'b', level: 1|2|3,
//            status: 'playing'|'checkmate'|'stalemate'|'draw'|'resigned',
//            winner: 'player'|'bot'|null },
//   stats: { byLevel: { '1': {played,won,lost,drawn}, … },
//            countedId: <the game id already in the stats> } }

function freshStats() {
  return { byLevel: { '1': { played: 0, won: 0, lost: 0, drawn: 0 }, '2': { played: 0, won: 0, lost: 0, drawn: 0 }, '3': { played: 0, won: 0, lost: 0, drawn: 0 } }, countedId: null };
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
  const session = { game: null, position: null, stats: freshStats() };
  if (parsed && typeof parsed === 'object') {
    const revived = reviveGame(parsed.chess);
    if (revived) { session.game = revived.game; session.position = revived.position; }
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
      refreshGamesPane();
      maybeScheduleBot();
      return _session;
    })();
  }
  return _loadPromise;
}

function saveGames() {
  if (!_session || state.readOnlyMode) return;
  const blob = JSON.stringify({ chess: _session.game, stats: _session.stats });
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

// ── Pieces ───────────────────────────────────────────────────────
// One SVG rendering for the whole board (requirement: every visual
// element is SVG — squares, highlights, dots, rings and pieces).
// Pieces are compact path groups in a 45×45 space, drawn in the
// classic two-tone treatment: near-white or near-black fill, the
// opposite tone for the detail strokes. No glyphs, no images.

const PIECE_FILL = { w: '#fafafa', b: '#26262b' };
const PIECE_STROKE = { w: '#1c1c1e', b: '#0a0a0c' };
const PIECE_DETAIL = { w: '#1c1c1e', b: '#d9d9de' };

function pieceShapes(kind, color) {
  const d = PIECE_DETAIL[color];
  const detail = `fill="none" stroke="${d}" stroke-width="1.4"`;
  switch (kind) {
    case 'P': return `
      <circle cx="22.5" cy="12.8" r="5.1"/>
      <path d="M16.9 20.9h11.2l-1.5 3.5h-8.2z"/>
      <path d="M19.1 24.4c-.7 3.2-2.1 5.4-4.1 7.1h14.9c-2-1.7-3.4-3.9-4.1-7.1z"/>
      <path d="M12.9 31.5h19.2l1.6 4.3H11.3z"/>`;
    case 'R': return `
      <path d="M14 9.5h17V15h-3.2v-2.8h-3.9V15h-2.8v-2.8h-3.9V15H14z"/>
      <path d="M17.2 15h10.6l-1.1 11.2c-.2 1.9.4 3.2 1.6 4.3H16.7c1.2-1.1 1.8-2.4 1.6-4.3z"/>
      <path d="M13.6 30.5h17.8l1.8 4.5H11.8z"/>`;
    case 'N': return `
      <path d="M10.6 24.6l1-6.4 4.9-7.4 3.4-4.6 3.1 4.2c4 2.5 7.4 8 8.4 14.6l.1 10.5H15.2l.7-6.9-3-2z"/>
      <circle cx="19.6" cy="15.2" r="1.15" fill="${d}" stroke="none"/>
      <path d="M11.2 21.2l4.4 1" ${detail}/>`;

    case 'B': return `
      <circle cx="22.5" cy="4.9" r="1.9"/>
      <path d="M22.5 6.8c3.9 3.5 7.1 7.5 7.1 11.5 0 3.3-2 5.6-4.5 6.4.9.8 1.4 1.9 1.4 3.1H18.5c0-1.2.5-2.3 1.4-3.1-2.5-.8-4.5-3.1-4.5-6.4 0-4 3.2-8 7.1-11.5z"/>
      <path d="M22.5 11.5v6.6M19.9 14.8h5.2" ${detail}/>
      <path d="M16.4 27.8h12.2l1.6 3.2H14.8z"/>
      <path d="M12.9 31.5h19.2l1.6 4.3H11.3z"/>`;
    case 'Q': return `
      <circle cx="8.6" cy="12.6" r="1.6"/><circle cx="17.4" cy="11" r="1.6"/><circle cx="27.6" cy="11" r="1.6"/><circle cx="36.4" cy="12.6" r="1.6"/>
      <path d="M10.6 27.2L8.8 14.5l5.4 4.7 3.4-6.4 4.9 5.6 4.9-5.6 3.4 6.4 5.4-4.7-1.8 12.7z"/>
      <path d="M15.2 23.6h14.6" ${detail}/>
      <path d="M13.4 27.2h18.2l1.2 3.1H12.2z"/>
      <path d="M11.6 30.3h21.8l1.5 4.2H10.1z"/>`;
    case 'K': return `
      <path d="M21.3 2.4h2.4v2.3h2.3v2.4h-2.3v3h-2.4v-3H19V4.7h2.3z"/>
      <path d="M12.6 28.6c0-6.1 2-10.2 4.6-12.7 1.7 2.7 3.5 4.1 5.3 4.1s3.6-1.4 5.3-4.1c2.6 2.5 4.6 6.6 4.6 12.7z"/>
      <path d="M22.5 17v9.6M17.6 19.4c1.2 1.7 2.9 2.6 4.9 2.6s3.7-.9 4.9-2.6" ${detail}/>
      <path d="M14.4 28.6h16.2l1.4 3.2H13z"/>
      <path d="M11.9 31.8h21.2l1.6 4H10.3z"/>`;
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
        parts.push(`<rect x="${x + 1.5}" y="${y + 1.5}" width="47" height="47" fill="none" style="stroke:var(--accent)" stroke-width="3" pointer-events="none"/>`);
      }
      const piece = pos.board[sq];
      if (piece) {
        const isMoved = _animFrom && _animFrom.to === sq && !reduced;
        const fromXY = isMoved ? displayXY(_animFrom.from, g.player) : null;
        parts.push(pieceSvg(piece, x, y, fromXY ? { x: fromXY.dx * 50, y: fromXY.dy * 50 } : null));
      }
      if (targetTos.has(sq)) {
        if (pos.board[sq]) {
          parts.push(`<circle cx="${x + 25}" cy="${y + 25}" r="21" fill="none" style="stroke:var(--chess-ring)" stroke-width="4" pointer-events="none"/>`);
        } else {
          parts.push(`<circle cx="${x + 25}" cy="${y + 25}" r="8" style="fill:var(--chess-dot)" pointer-events="none"/>`);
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

function gamesInnerHtml() {
  if (!_session) {
    ensureGamesState();
    return `<p class="chess-loading">${esc(t('common.loading'))}</p>`;
  }
  const html = gamesBoardHtml();
  _animFrom = null; // the slide plays on the first render after a move, only
  return html;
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
  const restore = boardFocusRestore(boardHasFocus(el), !!document.getElementById('gamesPromoModal'));
  el.innerHTML = gamesInnerHtml();
  const moves = el.querySelector('.chess-moves');
  if (moves) moves.scrollTop = moves.scrollHeight;
  if (restore) focusBoardSquare();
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
  ensureGamesState().then(() => { refreshGamesPane(); maybeScheduleBot(); });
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
});

window.gamesChessSquare = gamesChessSquare;
window.gamesChessNew = gamesChessNew;
window.gamesChessUndo = gamesChessUndo;
window.gamesChessResign = gamesChessResign;
window.gamesChessSide = gamesChessSide;
window.gamesChessLevel = gamesChessLevel;
window.gamesChessPromote = gamesChessPromote;
window.gamesChessPromoCancel = gamesChessPromoCancel;
