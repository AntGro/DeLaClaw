// ===================================================================
// CHESS — a self-contained chess engine (pure, no DOM, no imports)
// ===================================================================
// Full legal move generation: castling (rights, empty squares and
// the king's origin/transit/destination squares all checked),
// en passant (including the pinned-pawn case, which falls out of
// making the move and testing the king), promotion, check,
// checkmate and stalemate detection, and the automatic draws —
// insufficient material, the fifty-move rule and threefold
// repetition. On top of the rules sits a small alpha-beta bot
// (material + piece-square tables) with three difficulty levels.
//
// The board is an array of 64 squares, index 0 = a1 … 63 = h8
// (rank = index >> 3, file = index & 7). Pieces are single letters:
// uppercase for White ('P','N','B','R','Q','K'), lowercase for
// Black, null for empty. States are treated as immutable: makeMove
// returns a new state, which carries a `history` of position keys
// (for repetition) alongside the FEN fields.
//
// A move is { from, to, promotion? } with promotion one of
// 'q','r','b','n' (lowercase, colour applied by the mover).

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const FILES = 'abcdefgh';
export const squareName = sq => FILES[sq & 7] + String((sq >> 3) + 1);
export function parseSquare(name) {
  if (typeof name !== 'string' || !/^[a-h][1-8]$/.test(name)) return -1;
  return (name.charCodeAt(1) - 49) * 8 + (name.charCodeAt(0) - 97);
}
const colorOf = p => (p === p.toUpperCase() ? 'w' : 'b');
const other = c => (c === 'w' ? 'b' : 'w');
const onBoard = (r, f) => r >= 0 && r < 8 && f >= 0 && f < 8;

export function parseFEN(fen) {
  const parts = String(fen || '').trim().split(/\s+/);
  const rows = (parts[0] || '').split('/');
  if (rows.length !== 8) throw new Error('bad FEN: piece placement');
  const board = new Array(64).fill(null);
  rows.forEach((row, i) => {
    const rank = 7 - i;
    let file = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) file += Number(ch);
      else { board[rank * 8 + file] = ch; file += 1; }
    }
    if (file !== 8) throw new Error('bad FEN: rank width');
  });
  const state = {
    board,
    turn: parts[1] === 'b' ? 'b' : 'w',
    castling: parts[2] && parts[2] !== '-' ? parts[2] : '',
    ep: parts[3] && parts[3] !== '-' ? parseSquare(parts[3]) : -1,
    half: Number.parseInt(parts[4] || '0', 10) || 0,
    full: Number.parseInt(parts[5] || '1', 10) || 1,
    history: [],
  };
  state.history = [positionKey(state)];
  return state;
}

export function toFEN(state) {
  const rows = [];
  for (let rank = 7; rank >= 0; rank--) {
    let row = '', empty = 0;
    for (let file = 0; file < 8; file++) {
      const p = state.board[rank * 8 + file];
      if (!p) { empty += 1; continue; }
      if (empty) { row += empty; empty = 0; }
      row += p;
    }
    if (empty) row += empty;
    rows.push(row);
  }
  return [rows.join('/'), state.turn, state.castling || '-', state.ep >= 0 ? squareName(state.ep) : '-', state.half, state.full].join(' ');
}

/** The repetition identity of a position: placement, side to move,
 *  castling rights and the en-passant square — but the ep square
 *  only counts when an ep capture is actually legal (FIDE 9.2), so
 *  it is normalised away when no pawn can take it. Legality is the
 *  real test, not pseudo-legality: the capture is played out and
 *  the capturing side's king must not be left in check (an ep
 *  capture can open a rank or file onto its own king), using the
 *  same king-safety filter as generateLegalMoves. The shallow
 *  application keeps this out of the history bookkeeping, so the
 *  key never recurses into itself. */
export function positionKey(state) {
  let ep = state.ep;
  if (ep >= 0 && !generatePseudoMoves(state).some(m => {
    if (!m.ep) return false;
    const next = applyMoveShallow(state, m);
    return !isAttacked(next, kingSquare(next, state.turn), next.turn);
  })) ep = -1;
  const placement = toFEN({ ...state, ep: -1 }).split(' ')[0];
  return `${placement} ${state.turn} ${state.castling || '-'} ${ep >= 0 ? squareName(ep) : '-'}`;
}

export function startState() { return parseFEN(START_FEN); }

function kingSquare(state, color) {
  const k = color === 'w' ? 'K' : 'k';
  return state.board.indexOf(k);
}

const KNIGHT_DELTAS = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const KING_DELTAS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const BISHOP_DIRS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const ROOK_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** Is `sq` attacked by any piece of colour `by`? */
export function isAttacked(state, sq, by) {
  const { board } = state;
  const r = sq >> 3, f = sq & 7;
  // Pawns: a white pawn attacks from one rank below its target.
  const pawn = by === 'w' ? 'P' : 'p';
  const pr = by === 'w' ? r - 1 : r + 1;
  for (const df of [-1, 1]) if (onBoard(pr, f + df) && board[pr * 8 + f + df] === pawn) return true;
  const knight = by === 'w' ? 'N' : 'n';
  for (const [dr, df] of KNIGHT_DELTAS) if (onBoard(r + dr, f + df) && board[(r + dr) * 8 + f + df] === knight) return true;
  const king = by === 'w' ? 'K' : 'k';
  for (const [dr, df] of KING_DELTAS) if (onBoard(r + dr, f + df) && board[(r + dr) * 8 + f + df] === king) return true;
  const bishop = by === 'w' ? 'B' : 'b', rook = by === 'w' ? 'R' : 'r', queen = by === 'w' ? 'Q' : 'q';
  for (const [dirs, a, b] of [[BISHOP_DIRS, bishop, queen], [ROOK_DIRS, rook, queen]]) {
    for (const [dr, df] of dirs) {
      let rr = r + dr, ff = f + df;
      while (onBoard(rr, ff)) {
        const p = board[rr * 8 + ff];
        if (p) { if (p === a || p === b) return true; break; }
        rr += dr; ff += df;
      }
    }
  }
  return false;
}

export const inCheck = (state, color = state.turn) => isAttacked(state, kingSquare(state, color), other(color));

/** Pseudo-legal moves for the side to move (king safety NOT yet
 *  checked, except castling, whose transit rule is checked here
 *  because makeMove alone can't express it). Move shape:
 *  { from, to, piece, captured, promotion, ep, double, castle }. */
export function generatePseudoMoves(state) {
  const { board, turn } = state;
  const moves = [];
  const up = turn === 'w' ? 1 : -1;
  const startRank = turn === 'w' ? 1 : 6;
  const lastRank = turn === 'w' ? 7 : 0;
  const addPawnMove = (from, to, captured) => {
    if ((to >> 3) === lastRank) {
      for (const promotion of ['q', 'r', 'b', 'n']) moves.push({ from, to, piece: board[from], captured, promotion });
    } else moves.push({ from, to, piece: board[from], captured });
  };
  for (let sq = 0; sq < 64; sq++) {
    const p = board[sq];
    if (!p || colorOf(p) !== turn) continue;
    const r = sq >> 3, f = sq & 7, kind = p.toUpperCase();
    if (kind === 'P') {
      const one = sq + up * 8;
      if (!board[one]) {
        addPawnMove(sq, one, null);
        const two = sq + up * 16;
        if (r === startRank && !board[two]) moves.push({ from: sq, to: two, piece: p, captured: null, double: true });
      }
      for (const df of [-1, 1]) {
        if (!onBoard(r + up, f + df)) continue;
        const to = (r + up) * 8 + f + df;
        const target = board[to];
        if (target && colorOf(target) !== turn) addPawnMove(sq, to, target);
        else if (to === state.ep) moves.push({ from: sq, to, piece: p, captured: turn === 'w' ? 'p' : 'P', ep: true });
      }
    } else if (kind === 'N' || kind === 'K') {
      for (const [dr, df] of (kind === 'N' ? KNIGHT_DELTAS : KING_DELTAS)) {
        if (!onBoard(r + dr, f + df)) continue;
        const to = (r + dr) * 8 + f + df;
        const target = board[to];
        if (!target || colorOf(target) !== turn) moves.push({ from: sq, to, piece: p, captured: target || null });
      }
      if (kind === 'K') addCastling(state, moves, sq);
    } else {
      const dirs = kind === 'B' ? BISHOP_DIRS : kind === 'R' ? ROOK_DIRS : KING_DELTAS;
      for (const [dr, df] of dirs) {
        let rr = r + dr, ff = f + df;
        while (onBoard(rr, ff)) {
          const to = rr * 8 + ff;
          const target = board[to];
          if (!target) moves.push({ from: sq, to, piece: p, captured: null });
          else { if (colorOf(target) !== turn) moves.push({ from: sq, to, piece: p, captured: target }); break; }
          rr += dr; ff += df;
        }
      }
    }
  }
  return moves;
}

function addCastling(state, moves, kingSq) {
  const { board, turn, castling } = state;
  const home = turn === 'w' ? 0 : 7;
  if (kingSq !== home * 8 + 4) return;
  const foe = other(turn);
  const rook = turn === 'w' ? 'R' : 'r';
  const [kingSide, queenSide] = turn === 'w' ? ['K', 'Q'] : ['k', 'q'];
  const safe = sq => !isAttacked(state, sq, foe);
  if (castling.includes(kingSide) && board[home * 8 + 7] === rook
    && !board[home * 8 + 5] && !board[home * 8 + 6]
    && safe(home * 8 + 4) && safe(home * 8 + 5) && safe(home * 8 + 6)) {
    moves.push({ from: kingSq, to: home * 8 + 6, piece: board[kingSq], captured: null, castle: 'K' });
  }
  if (castling.includes(queenSide) && board[home * 8 + 0] === rook
    && !board[home * 8 + 1] && !board[home * 8 + 2] && !board[home * 8 + 3]
    && safe(home * 8 + 4) && safe(home * 8 + 3) && safe(home * 8 + 2)) {
    moves.push({ from: kingSq, to: home * 8 + 2, piece: board[kingSq], captured: null, castle: 'Q' });
  }
}

/** Apply a move, returning the new state. The move need only carry
 *  { from, to, promotion? } — it is matched against the legal list,
 *  so an illegal move throws. */
export function makeMove(state, input) {
  const move = generateLegalMoves(state).find(m => m.from === input.from && m.to === input.to
    && (m.promotion || null) === (input.promotion || null));
  if (!move) throw new Error(`illegal move: ${squareName(input.from)}${squareName(input.to)}${input.promotion || ''}`);
  return applyMove(state, move);
}

// The raw application, no legality check: the move must come from
// generatePseudoMoves/generateLegalMoves. generateLegalMoves uses
// it to test king safety, so it must never validate in turn.
function applyMove(state, move, keepHistory = true) {
  const board = state.board.slice();
  const piece = board[move.from];
  const color = colorOf(piece);
  board[move.from] = null;
  if (move.ep) board[move.to + (color === 'w' ? -8 : 8)] = null;
  board[move.to] = move.promotion
    ? (color === 'w' ? move.promotion.toUpperCase() : move.promotion)
    : piece;
  if (move.castle === 'K') { const home = color === 'w' ? 0 : 56; board[home + 5] = board[home + 7]; board[home + 7] = null; }
  if (move.castle === 'Q') { const home = color === 'w' ? 0 : 56; board[home + 3] = board[home + 0]; board[home + 0] = null; }
  let castling = state.castling;
  if (piece.toUpperCase() === 'K') castling = castling.replace(color === 'w' ? /[KQ]/g : /[kq]/g, '');
  // A rook leaving its home square, or being captured on it, drops
  // that side's right.
  const dropRight = sq => {
    if (sq === 0) castling = castling.replace('Q', '');
    if (sq === 7) castling = castling.replace('K', '');
    if (sq === 56) castling = castling.replace('q', '');
    if (sq === 63) castling = castling.replace('k', '');
  };
  dropRight(move.from); dropRight(move.to);
  const next = {
    board,
    turn: other(state.turn),
    castling,
    ep: move.double ? (move.from + move.to) / 2 : -1,
    half: (piece.toUpperCase() === 'P' || move.captured) ? 0 : state.half + 1,
    full: state.full + (state.turn === 'b' ? 1 : 0),
    history: state.history,
  };
  // The repetition key costs a move generation to normalise the
  // ep square; search and perft skip it, the played game keeps it.
  if (keepHistory) next.history = [...state.history, positionKey(next)];
  return next;
}

/** Fully legal moves for the side to move. */
export function generateLegalMoves(state) {
  return generatePseudoMoves(state).filter(move => {
    const next = applyMoveShallow(state, move);
    return !isAttacked(next, kingSquare(next, state.turn), next.turn);
  });
}

// applyMove without the history append (perft and legality checks
// don't need repetition keys, and perft counts would drown in them).
function applyMoveShallow(state, move) {
  return applyMove(state, move, false);
}

/** SAN for a legal move in the given state. */
export function moveToSAN(state, move) {
  const legal = generateLegalMoves(state);
  const full = legal.find(m => m.from === move.from && m.to === move.to && (m.promotion || null) === (move.promotion || null));
  if (!full) throw new Error('illegal move (SAN)');
  if (full.castle === 'K') return finishSAN(state, full, 'O-O');
  if (full.castle === 'Q') return finishSAN(state, full, 'O-O-O');
  const kind = full.piece.toUpperCase();
  let san = '';
  if (kind === 'P') {
    if (full.captured) san += FILES[full.from & 7] + 'x';
    san += squareName(full.to);
    if (full.promotion) san += '=' + full.promotion.toUpperCase();
  } else {
    san += kind;
    // Disambiguation: another same-kind piece that can also reach
    // the target — by file if no rival shares the file, else rank,
    // else both.
    const rivals = legal.filter(m => m.to === full.to && m.from !== full.from && m.piece === full.piece);
    if (rivals.length) {
      const sameFile = rivals.some(m => (m.from & 7) === (full.from & 7));
      const sameRank = rivals.some(m => (m.from >> 3) === (full.from >> 3));
      if (!sameFile) san += FILES[full.from & 7];
      else if (!sameRank) san += String((full.from >> 3) + 1);
      else san += squareName(full.from);
    }
    if (full.captured) san += 'x';
    san += squareName(full.to);
  }
  return finishSAN(state, full, san);
}

function finishSAN(state, move, san) {
  const next = applyMoveShallow(state, move);
  if (inCheck(next)) san += generateLegalMoves(next).length ? '+' : '#';
  return san;
}

/** Apply a move given in SAN: the legal list is scanned for the
 *  move whose own SAN matches, so the engine stays the single
 *  source of truth for notation. Throws on no match. */
export function applySAN(state, san) {
  const move = generateLegalMoves(state).find(m => moveToSAN(state, m) === san);
  if (!move) throw new Error(`no legal move matches SAN: ${san}`);
  return applyMove(state, move);
}

/** A PGN movetext string for a SAN list: "1. e4 e5 2. Nf3 …". */
export function sanListToPgn(sans) {
  const parts = [];
  sans.forEach((san, i) => {
    if (i % 2 === 0) parts.push(`${i / 2 + 1}.`);
    parts.push(san);
  });
  return parts.join(' ');
}

/** The SAN list inside a PGN movetext string — move numbers and a
 *  trailing result token (1-0, 0-1, 1/2-1/2, *) are stripped. */
export function pgnToSanList(pgn) {
  return String(pgn || '').split(/\s+/).filter(tok =>
    tok && !/^\d+\.(\.\.)?$/.test(tok) && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(tok)
    && !/^\d+\.\.\.$/.test(tok))
    .map(tok => tok.replace(/^\d+\.+/, ''));
}

/** Replay a whole movetext from the start position. */
export function replayPgn(pgn) {
  let state = startState();
  for (const san of pgnToSanList(pgn)) state = applySAN(state, san);
  return state;
}

/** Leaf-node count of the legal move tree — the engine's
 *  correctness yardstick (startpos: 20 / 400 / 8902 / 197281). */
export function perft(state, depth) {
  if (depth === 0) return 1;
  const moves = generateLegalMoves(state);
  if (depth === 1) return moves.length;
  let nodes = 0;
  for (const move of moves) nodes += perft(applyMoveShallow(state, move), depth - 1);
  return nodes;
}

function insufficientMaterial(board) {
  const pieces = board.filter(Boolean);
  if (pieces.some(p => ['P', 'R', 'Q', 'p', 'r', 'q'].includes(p))) return false;
  const minors = pieces.filter(p => p.toUpperCase() !== 'K');
  if (minors.length <= 1) return true; // bare kings, or one bishop/knight
  // K+B vs K+B with bishops on the same colour is dead too.
  if (minors.length === 2 && minors.every(p => p.toUpperCase() === 'B')) {
    const squares = board.map((p, i) => p && p.toUpperCase() === 'B' ? i : -1).filter(i => i >= 0);
    return ((squares[0] >> 3) + (squares[0] & 7)) % 2 === ((squares[1] >> 3) + (squares[1] & 7)) % 2;
  }
  return false;
}

/** The game's outcome from the position alone (resignation is a
 *  view-level fact, layered on top by the caller). Returns null
 *  while the game is live. The fifty-move and threefold rules are
 *  applied as automatic draws — strictly they are claimable at
 *  fifty/threefold and automatic at seventy-five/fivefold, but a
 *  casual game against the bot ends cleaner at the first mark. */
export function gameResult(state) {
  const moves = generateLegalMoves(state);
  if (!moves.length) {
    if (inCheck(state)) return { type: 'checkmate', winner: other(state.turn) };
    return { type: 'stalemate' };
  }
  if (insufficientMaterial(state.board)) return { type: 'draw', reason: 'material' };
  if (state.half >= 100) return { type: 'draw', reason: 'fifty' };
  const key = positionKey(state);
  if (state.history.filter(k => k === key).length >= 3) return { type: 'draw', reason: 'repetition' };
  return null;
}

// ── The bot ──────────────────────────────────────────────────────
// Material values and piece-square tables (the widely used
// simplified-evaluation set), from White's point of view; Black
// reads the tables mirrored. Search is negamax with alpha-beta
// pruning and capture-first ordering.

const VALUES = { P: 100, N: 320, B: 330, R: 500, Q: 900, K: 20000 };
const PST = {
  P: [0, 0, 0, 0, 0, 0, 0, 0, 50, 50, 50, 50, 50, 50, 50, 50, 10, 10, 20, 30, 30, 20, 10, 10, 5, 5, 10, 25, 25, 10, 5, 5, 0, 0, 0, 20, 20, 0, 0, 0, 5, -5, -10, 0, 0, -10, -5, 5, 5, 10, 10, -20, -20, 10, 10, 5, 0, 0, 0, 0, 0, 0, 0, 0],
  N: [-50, -40, -30, -30, -30, -30, -40, -50, -40, -20, 0, 0, 0, 0, -20, -40, -30, 0, 10, 15, 15, 10, 0, -30, -30, 5, 15, 20, 20, 15, 5, -30, -30, 0, 15, 20, 20, 15, 0, -30, -30, 5, 10, 15, 15, 10, 5, -30, -40, -20, 0, 5, 5, 0, -20, -40, -50, -40, -30, -30, -30, -30, -40, -50],
  B: [-20, -10, -10, -10, -10, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 10, 10, 5, 0, -10, -10, 5, 5, 10, 10, 5, 5, -10, -10, 0, 10, 10, 10, 10, 0, -10, -10, 10, 10, 10, 10, 10, 10, -10, -10, 5, 0, 0, 0, 0, 5, -10, -20, -10, -10, -10, -10, -10, -10, -20],
  R: [0, 0, 0, 0, 0, 0, 0, 0, 5, 10, 10, 10, 10, 10, 10, 5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, 5, 0, 0, 5, 5, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0, 0],
  Q: [-20, -10, -10, -5, -5, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 5, 5, 5, 0, -10, -5, 0, 5, 5, 5, 5, 0, -5, 0, 0, 5, 5, 5, 5, 0, -5, -10, 5, 5, 5, 5, 5, 0, -10, -10, 0, 5, 0, 0, 0, 0, -10, -20, -10, -10, -5, -5, -10, -10, -20],
  K: [-30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -20, -30, -30, -40, -40, -30, -30, -20, 20, 30, 30, 0, 0, 30, 30, 20, 20, 30, 50, 60, 60, 50, 30, 20, 30, 10, 40, 50, 50, 40, 10, 30],
};
// The tables above are written rank 8 first (a8 → h1) like a FEN
// string; the board here is a1-first, so reads mirror the rank.
function pstValue(kind, sq, color) {
  const table = PST[kind];
  const idx = color === 'w' ? (7 - (sq >> 3)) * 8 + (sq & 7) : (sq >> 3) * 8 + (sq & 7);
  return table[idx];
}

/** Static evaluation in centipawns, from the side-to-move's view. */
export function evaluate(state) {
  let score = 0;
  for (let sq = 0; sq < 64; sq++) {
    const p = state.board[sq];
    if (!p) continue;
    const kind = p.toUpperCase();
    const value = VALUES[kind] + pstValue(kind, sq, colorOf(p));
    score += colorOf(p) === 'w' ? value : -value;
  }
  return state.turn === 'w' ? score : -score;
}

function orderMoves(state, moves) {
  for (const m of moves) {
    m._score = 0;
    if (m.captured) m._score = 10 * VALUES[m.captured.toUpperCase()] - VALUES[m.piece.toUpperCase()] / 10;
    if (m.promotion) m._score += VALUES[m.promotion.toUpperCase()];
  }
  moves.sort((a, b) => b._score - a._score);
  return moves;
}

function search(state, depth, alpha, beta, ply) {
  if (depth === 0) return evaluate(state);
  const moves = orderMoves(state, generateLegalMoves(state));
  if (!moves.length) return inCheck(state) ? -100000 + ply : 0;
  if (state.half >= 100 || insufficientMaterial(state.board)) return 0;
  let best = -Infinity;
  for (const move of moves) {
    const score = -search(applyMoveShallow(state, move), depth - 1, -beta, -alpha, ply + 1);
    if (score > best) best = score;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

export const BOT_LEVELS = [1, 2, 3];
const LEVEL_DEPTH = { 1: 1, 2: 2, 3: 3 };

/** The bot's move for the side to move, or null when the game is
 *  over. Level 1 searches one ply and plays loosely — a real
 *  chance of a blunder; level 2 searches two plies; level 3 three.
 *  Among near-equal best moves the choice is randomised slightly
 *  at every level so games vary. `rng` is injectable for tests. */
export function findBestMove(state, level = 2, rng = Math.random) {
  const moves = orderMoves(state, generateLegalMoves(state));
  if (!moves.length) return null;
  const depth = LEVEL_DEPTH[level] || 2;
  const scored = moves.map(move => ({
    move,
    score: -search(applyMoveShallow(state, move), depth - 1, -Infinity, Infinity, 1),
  }));
  scored.sort((a, b) => b.score - a.score);
  if (level === 1 && rng() < 0.25 && scored.length > 3) {
    // The blunder: a plainly worse move, one time in four.
    const rest = scored.slice(3);
    return rest[Math.floor(rng() * rest.length)].move;
  }
  const window = level === 1 ? 80 : 15;
  const nearBest = scored.filter(s => s.score >= scored[0].score - window);
  return nearBest[Math.floor(rng() * nearBest.length)].move;
}
