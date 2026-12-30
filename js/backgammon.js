// ===================================================================
// BACKGAMMON — pure rules, bot and doubling-cube model
// ===================================================================
// No DOM, no storage: the same discipline as js/chess.js. The
// board is a 24-slot signed array — positive counts are the
// player's checkers ('w', moving from slot 23 down to slot 0,
// home board 0–5), negative counts are the opponent's ('b',
// moving 0 → 23, home board 18–23). A slot holding two or more of
// one side is blocked to the other; a single checker (a blot) can
// be hit and goes to the bar. Steps use slot indices, with FROM
// = 24 for a bar entry and TO = -1 for a bear-off.
//
// A whole turn is generated, never improvised step by step:
// legalPlays() enumerates every play the dice allow under the
// full rules — doubles are four moves, a play must use as many
// dice as the position allows, and when exactly one die can be
// played but each die is playable on its own, the higher die must
// be used. The UI drives a turn by walking the player down this
// play list, so an interactive turn can never break those rules.
//
// The doubling cube is modelled here too: an equity estimate from
// the evaluation feeds a documented take/offer model (below).
//
// A game is stored as a compact event transcript (see
// replayTranscript): an opening roll-off, one event per played
// turn (dice + steps in mover-relative point numbers), and cube
// events. The position is derived by replay — no board snapshots.

export const BG_BAR = 24;   // step.from sentinel: enter from the bar
export const BG_OFF = -1;   // step.to sentinel: bear off

const DIRS = { w: -1, b: 1 };
const HOME = { w: [0, 5], b: [18, 23] };

export function startBgState() {
  const board = new Array(24).fill(0);
  board[23] = 2; board[12] = 5; board[7] = 3; board[5] = 5;      // w
  board[0] = -2; board[11] = -5; board[16] = -3; board[18] = -5; // b
  return { board, bar: { w: 0, b: 0 }, off: { w: 0, b: 0 } };
}

export function cloneBg(state) {
  return { board: state.board.slice(), bar: { ...state.bar }, off: { ...state.off } };
}

export function otherSide(side) { return side === 'w' ? 'b' : 'w'; }

function sign(side) { return side === 'w' ? 1 : -1; }
function ownCount(state, side, i) {
  const v = state.board[i] * sign(side);
  return v > 0 ? v : 0;
}
function foeCount(state, side, i) {
  const v = state.board[i] * sign(side);
  return v < 0 ? -v : 0;
}

/** Pips still to travel for one side (bar checkers count 25). */
export function pipCount(state, side) {
  let pips = state.bar[side] * 25;
  for (let i = 0; i < 24; i++) {
    const n = ownCount(state, side, i);
    if (n) pips += n * (side === 'w' ? i + 1 : 24 - i);
  }
  return pips;
}

function allHome(state, side) {
  if (state.bar[side] > 0) return false;
  const [lo, hi] = HOME[side];
  for (let i = 0; i < 24; i++) {
    if (i >= lo && i <= hi) continue;
    if (ownCount(state, side, i) > 0) return false;
  }
  return true;
}

/** Every legal single step for one die from this position. */
export function legalStepsForDie(state, side, die) {
  const steps = [];
  const dir = DIRS[side];
  const destOpen = (to) => foeCount(state, side, to) <= 1;
  if (state.bar[side] > 0) {
    // Bar first: entering is the only move, into the foe home board.
    const to = side === 'w' ? 24 - die : die - 1;
    if (destOpen(to)) steps.push({ from: BG_BAR, to, die, hit: foeCount(state, side, to) === 1 });
    return steps;
  }
  const home = allHome(state, side);
  for (let i = 0; i < 24; i++) {
    if (ownCount(state, side, i) === 0) continue;
    const to = i + dir * die;
    if (to >= 0 && to < 24) {
      if (destOpen(to)) steps.push({ from: i, to, die, hit: foeCount(state, side, to) === 1 });
    } else if (home) {
      // Bearing off: exact roll, or a higher roll from the
      // rearmost occupied point (no own checker behind it — in
      // travel direction, no checker on a point further from off).
      const dist = side === 'w' ? i + 1 : 24 - i;
      if (die === dist) {
        steps.push({ from: i, to: BG_OFF, die, hit: false });
      } else if (die > dist) {
        let rear = true;
        for (let j = 0; j < 24; j++) {
          if (ownCount(state, side, j) === 0) continue;
          const d2 = side === 'w' ? j + 1 : 24 - j;
          if (d2 > dist) { rear = false; break; }
        }
        if (rear) steps.push({ from: i, to: BG_OFF, die, hit: false });
      }
    }
  }
  return steps;
}

export function applyStep(state, side, step) {
  const next = cloneBg(state);
  const s = sign(side), foe = otherSide(side);
  if (step.from === BG_BAR) next.bar[side] -= 1;
  else next.board[step.from] -= s;
  if (step.to === BG_OFF) {
    next.off[side] += 1;
  } else {
    if (foeCount(next, side, step.to) === 1) {
      next.board[step.to] = 0;
      next.bar[foe] += 1;
    }
    next.board[step.to] += s;
  }
  return next;
}

function bgStateKey(state) {
  return `${state.board.join(',')}|${state.bar.w},${state.bar.b}|${state.off.w},${state.off.b}`;
}

/** Every legal play for a roll: [{ steps, state }], deduplicated
 *  by the position reached AND the step sequence (two orders can
 *  reach the same position by different steps — both are offered,
 *  since the path matters to the player walking the turn). */
export function legalPlays(state, side, dice) {
  const [d1, d2] = dice;
  const isDouble = d1 === d2;
  const orders = isDouble ? [[d1, d1, d1, d1]] : [[d1, d2], [d2, d1]];
  let plays = [];
  const walk = (st, diceLeft, steps) => {
    if (!diceLeft.length) { plays.push({ steps, state: st }); return; }
    const options = legalStepsForDie(st, side, diceLeft[0]);
    if (!options.length) { plays.push({ steps, state: st }); return; }
    for (const step of options) {
      walk(applyStep(st, side, step), diceLeft.slice(1), [...steps, step]);
    }
  };
  for (const order of orders) walk(state, order, []);
  const maxLen = Math.max(0, ...plays.map(p => p.steps.length));
  plays = plays.filter(p => p.steps.length === maxLen);
  if (!isDouble && maxLen === 1) {
    // Only one die can be played, but if each die is playable on
    // its own the higher one must be used.
    const hi = Math.max(d1, d2), lo = Math.min(d1, d2);
    if (legalStepsForDie(state, side, hi).length && legalStepsForDie(state, side, lo).length) {
      plays = plays.filter(p => p.steps[0].die === hi);
    }
  }
  const seen = new Set();
  return plays.filter(p => {
    const key = `${bgStateKey(p.state)}#${p.steps.map(s => `${s.from}>${s.to}`).join(',')}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The game is over when a side has borne off all 15 checkers.
 *  Gammon: the loser bore off none. Backgammon: the loser also
 *  has a checker on the bar or in the winner's home board. */
export function bgOutcome(state) {
  for (const side of ['w', 'b']) {
    if (state.off[side] < 15) continue;
    const foe = otherSide(side);
    let kind = 'single';
    if (state.off[foe] === 0) {
      kind = 'gammon';
      const [lo, hi] = HOME[side];
      let trapped = state.bar[foe] > 0;
      for (let i = lo; i <= hi && !trapped; i++) if (ownCount(state, foe, i) > 0) trapped = true;
      if (trapped) kind = 'backgammon';
    }
    return { winner: side, kind };
  }
  return null;
}

export const BG_KIND_POINTS = { single: 1, gammon: 2, backgammon: 3 };

// ── Evaluation and the bot ───────────────────────────────────────
// A compact positional score from one side's perspective: racing
// (pip count) dominates late, structure dominates early — made
// points (especially in the home board), blot exposure priced by
// the shots that hit it, bar checkers are expensive, borne-off
// checkers are banked value.

export function evaluateBg(state, side) {
  const foe = otherSide(side);
  let score = 0;
  score += (pipCount(state, foe) - pipCount(state, side)) * 2;
  score += (state.off[side] - state.off[foe]) * 30;
  score -= (state.bar[side] - state.bar[foe]) * 45;
  const [hLo, hHi] = HOME[side];
  const [fLo, fHi] = HOME[foe];
  for (let i = 0; i < 24; i++) {
    const mine = ownCount(state, side, i);
    const theirs = ownCount(state, foe, i);
    if (mine >= 2) {
      score += 6;
      if (i >= hLo && i <= hHi) score += 10;             // home-board point
      if ((side === 'w' && i === 7) || (side === 'b' && i === 16)) score += 3; // the bar point (each side's 8-point)
    } else if (mine === 1) {
      // A blot is priced by how hittable it is: the number of
      // dice combinations (of 36) that land a foe checker on it.
      let shots = 0;
      for (let j = 0; j < 24; j++) {
        if (ownCount(state, foe, j) === 0) continue;
        const dist = Math.abs(i - j);
        if (dist >= 1 && dist <= 6) shots += 1;
      }
      if (state.bar[foe] > 0) shots += 2;                // a foe on the bar can hit entering
      score -= Math.min(shots, 11) * (i >= fLo && i <= fHi ? 3 : 1.6);
    }
    if (theirs >= 2 && i >= fLo && i <= fHi) score -= 4;  // foe home-board points block and hold
  }
  return score;
}

/** Win probability estimate for a side, from the evaluation gap —
 *  a logistic squash calibrated so an even position reads 0.5 and
 *  a ~120-point eval lead reads ≈ 0.75. The gap is the DIFFERENCE
 *  of the two sides' evaluations: evaluateBg carries absolute
 *  structural terms (both sides score for their own made points),
 *  so a bare eval is not zero-sum — at the start both sides read
 *  the same score and only the difference is 0. */
export function winProbability(state, side) {
  const gap = evaluateBg(state, side) - evaluateBg(state, otherSide(side));
  return 1 / (1 + Math.exp(-gap / 55));
}

// ── The doubling-cube model ──────────────────────────────────────
// Offer and take decisions read the same win probability. The
// textbook take point is ~25%: a player who is doubled and holds
// at least a quarter of the wins (counting the value of owning
// the cube) should take. Offers want a real lead but not a
// "too good" position the opponent would be right to refuse and
// where gammon chances outrun the doubled stake.
//   Hard:   offer at p in [0.70, 0.90]; take at q >= 0.24
//   Normal: offer at p in [0.68, 0.92]; take at q >= 0.27
//   Easy:   loose both ways — offers from p >= 0.60 half the time
//           it could, takes down to q >= 0.15 (it hates folding)
//
// In a match the thresholds bend with the score (a simplified,
// documented adjustment — full match-equity tables are out of
// scope). `match` is { score: {w, b}, length, cubeValue } read
// from the deciding side's perspective:
//   decider 1-away (at match point): never offer — a single-game
//     win already takes the match, so the cube can only give the
//     opponent a way back in.
//   dead cube: once the standing cube alone reaches the points
//     the decider needs (score + cube value >= length), no offer
//     at all — a plain win at the current cube already takes the
//     match and a refusal concedes at least the target, so the
//     double is a no-op (cubeAlreadyDecidesMatch, read by the
//     bot's offer and by the pane's offer gate alike). It
//     generalises the match-point rule to every cube value;
//     doubling INTO the state stays live — needing 11 at cube 8
//     may still offer to 16.
//   opponent 1-away: offer floor drops to 0.50 — a lost game ends
//     the match anyway, so doubling is free upside (this is the
//     post-Crawford trailer double, and it holds pre-Crawford too).
//   trailing by 3+: offer floor −0.05, take point −0.03 (earlier
//     doubles, lighter takes); leading by 3+: floor +0.03, take
//     point +0.02 (protect the lead).
//   a refusal that hands the opponent the match (their score +
//     the current cube value reaches the length): take point
//     drops to 0.05 — take almost anything rather than concede.
//   decider 1-away and the refusal does NOT end the match: take
//     point rises to 0.45 — the "free drop": only take clear
//     favourites, the next game still has you at match point.
// With no match (null) the base table applies unchanged.

export const CUBE_MAX = 64;

export function cubeThresholds(level, side, match) {
  let th = level === 1 ? { lo: 0.60, hi: 1.01, take: 0.15 }
    : level === 3 ? { lo: 0.70, hi: 0.90, take: 0.24 }
    : { lo: 0.68, hi: 0.92, take: 0.27 };
  if (!match) return th;
  th = { ...th };
  const self = match.score[side], foe = match.score[otherSide(side)];
  const awaySelf = match.length - self, awayFoe = match.length - foe;
  if (awaySelf <= 1) th.lo = Infinity;
  else if (awayFoe <= 1) th.lo = Math.min(th.lo, 0.50);
  else if (foe - self >= 3) th.lo -= 0.05;
  else if (self - foe >= 3) th.lo += 0.03;
  if (foe + match.cubeValue >= match.length) th.take = 0.05;
  else if (awaySelf <= 1) th.take = Math.max(th.take, 0.45);
  else if (foe - self >= 3) th.take -= 0.03;
  else if (self - foe >= 3) th.take += 0.02;
  return th;
}

export function botOffersDouble(state, side, level, rng = Math.random, match = null) {
  if (cubeAlreadyDecidesMatch(match, side)) return false;
  const { lo, hi } = cubeThresholds(level, side, match);
  if (!Number.isFinite(lo)) return false;
  const p = winProbability(state, side);
  if (level === 1) return p >= lo && rng() < 0.5;
  return p >= lo && p <= hi;
}

export function botTakesDouble(state, side, level, match = null) {
  const { take } = cubeThresholds(level, side, match);
  return winProbability(state, side) >= take;
}

// ── Match play ───────────────────────────────────────────────────
// A match is a race to `length` points; games inside it score
// into match.score. The Crawford rule: the first time a player
// reaches one point from winning, the NEXT game is played with
// the cube dead. It applies once per match — the caller marks
// crawfordUsed when that game starts, so later games at the same
// score play with a live cube again (post-Crawford). No Holland
// rule, no Jacoby, no beavers.

/** Is the game about to start the match's Crawford game? Pure
 *  score arithmetic: unused Crawford + either side exactly one
 *  point from the length. */
export function matchCrawfordPending(match) {
  if (!match || match.crawfordUsed || match.over) return false;
  return match.length - match.score.w === 1 || match.length - match.score.b === 1;
}

/** The cube-decision context for one side, from a match record
 *  and the cube's current value (the stake a refusal concedes). */
export function cubeMatchContext(match, cubeValue) {
  if (!match || match.over) return null;
  return { score: { ...match.score }, length: match.length, cubeValue };
}

/** Dead double: in a match, when the standing cube alone
 *  already reaches the points this side needs to win it
 *  (score + cube value >= length), the game at the current
 *  cube decides the match either way — a plain win takes it,
 *  a refusal concedes at least the target — so an offer is a
 *  no-op and is never made, by the bot or by the player's
 *  control. Reads the cubeMatchContext shape; a null context
 *  (no match, or the match is over) is never dead. */
export function cubeAlreadyDecidesMatch(match, side) {
  if (!match) return false;
  return match.score[side] + match.cubeValue >= match.length;
}

/** Fold one finished game into a match: the winner's points
 *  land in the score, the game counts, and reaching the length
 *  ends the match. Pure — returns the next match record (the
 *  same one, untouched, when the match is already over). */
export function applyBgGameToMatch(match, winner, points) {
  if (!match || match.over) return match;
  const next = { ...match, score: { ...match.score } };
  next.score[winner] += points;
  next.gamesPlayed += 1;
  if (next.score.w >= next.length || next.score.b >= next.length) {
    next.over = true;
    next.winner = next.score.w >= next.length ? 'w' : 'b';
  }
  return next;
}

// ── Race auto-play ─────────────────────────────────────────────
// The pane may offer to play the player's remaining turns itself
// once the game has become a pure race: no hit is possible any
// more, so what is left is dice and bear-off arithmetic.
// Eligibility is exact, and stricter than "no contact" alone:
//   (a) every player checker is in the player's home board
//       (slots 0–5) or borne off;
//   (b) no checker of either side is on the bar — a bar checker
//       re-enters in the foe's home board, where contact lives
//       again;
//   (c) no foe checker stands inside the player's home board,
//       and the armies are strictly separated — every foe
//       checker on a higher slot than every player checker, so
//       neither side, moving its own way (the player down, the
//       foe up), can ever land on the other again.
export function bgRaceAutoEligible(state) {
  if (state.bar.w > 0 || state.bar.b > 0) return false;
  for (let i = 6; i < 24; i++) if (state.board[i] > 0) return false;
  for (let i = 0; i <= 5; i++) if (state.board[i] < 0) return false;
  let maxW = -1, minB = 24;
  for (let i = 0; i < 24; i++) {
    if (state.board[i] > 0 && i > maxW) maxW = i;
    if (state.board[i] < 0 && i < minB) minB = i;
  }
  return maxW < minB;
}

/** Choose the bot's play for a roll. Hard takes the best
 *  evaluation; Normal blurs it with noise; Easy blurs it a lot
 *  and sometimes just picks any legal play. */
export function botChoosePlay(state, side, dice, level, rng = Math.random) {
  const plays = legalPlays(state, side, dice);
  if (!plays.length) return { steps: [], state };
  if (level === 1 && rng() < 0.2) return plays[Math.floor(rng() * plays.length)];
  const noise = level === 1 ? 60 : level === 2 ? 18 : 0;
  let best = null, bestScore = -Infinity;
  for (const play of plays) {
    const s = evaluateBg(play.state, side) + (noise ? (rng() * 2 - 1) * noise : 0);
    if (s > bestScore) { bestScore = s; best = play; }
  }
  return best;
}

// ── Combined (sum-of-the-dice) moves ─────────────────────────────
/** Two-step pairs inside the legal plays that may be offered as
 *  ONE move to the sum of the dice, under the unambiguity rule —
 *  unambiguity of OUTCOME, not of path. From the position the
 *  plays are walked at `depth` (the caller passes that position
 *  as `state`, and the moving `side`), a pair (steps[depth],
 *  steps[depth+1]) moving the SAME checker twice (the second
 *  step starts where the first landed) qualifies for its
 *  (from, to) when EVERY pair reaching that destination produces
 *  the same resulting position — the full board state after the
 *  pair, compared, captures included, wherever they occur: a
 *  capture every path makes is part of the identical outcome,
 *  not an ambiguity. With two distinct dice the only landing
 *  the two orders share besides the origin is the destination
 *  itself, so an identical-outcome capture is the blot on the
 *  destination, hit by either order; a capture on one order
 *  only (or on differing intermediate points, each order leaving
 *  the other order's blot standing) changes the resulting
 *  position and keeps the move step-by-step, as does any other
 *  divergence. A destination reached by exactly one legal
 *  sequence is unambiguous by the same test — one sequence, one
 *  outcome, capture or not. A bear-off as the second step
 *  qualifies on the same terms; a bear-off can never be the
 *  first step, since nothing continues after it. The pair
 *  returned for an offered destination is the canonical one —
 *  the higher die first; by construction the choice cannot
 *  change the outcome, it only fixes the glide path.
 *  Returns a Map keyed `${from}>${to}` → { steps: [s1, s2] }. */
export function combinedFromPlays(plays, depth, state, side) {
  const byDest = new Map();   // destKey → [{ steps, key }]
  for (const play of plays) {
    const s1 = play.steps[depth], s2 = play.steps[depth + 1];
    if (!s1 || !s2) continue;
    if (s2.from !== s1.to) continue;                    // the same checker moves on
    const destKey = `${s1.from}>${s2.to}`;
    const landed = applyStep(applyStep(state, side, s1), side, s2);
    if (!byDest.has(destKey)) byDest.set(destKey, []);
    byDest.get(destKey).push({ steps: [s1, s2], key: bgStateKey(landed) });
  }
  const out = new Map();
  for (const [destKey, pairs] of byDest) {
    if (pairs.some(p => p.key !== pairs[0].key)) continue; // divergent outcomes: ambiguous
    let best = pairs[0];
    for (const p of pairs) if (p.steps[0].die > best.steps[0].die) best = p;
    out.set(destKey, { steps: best.steps });
  }
  return out;
}

// ── Transcript: opening, turns, cube events ──────────────────────
// Events (strings, stored as an array on the game record):
//   C                the Crawford game of a match — legal only as
//                    the very first event; the cube is dead for
//                    the whole game (a D anywhere after it makes
//                    the transcript invalid)
//   o<a><b>          opening roll-off: a is 'w''s die, b is 'b''s;
//                    the higher die's side moves first, playing
//                    those two dice as the first roll (they can
//                    never be a double — the roll-off re-rolls ties)
//   <d1><d2>:<steps> a played turn for the side to move; steps are
//                    comma-joined f>t in the MOVER's point numbers
//                    (24 → 1 in its travel direction; f = 25 is the
//                    bar, t = 0 is borne off); empty steps = pass
//   D                the side to move offers a double (pre-roll)
//   A                the offer is accepted: the cube value doubles
//                    and its owner becomes the accepting side
//   R                the offer is refused: the game ends, the
//                    offerer wins the pre-double cube value
//   S                the side to move resigns: the other side wins
//                    the current cube value as a single game

/** Point number (mover-relative) ↔ slot index. */
export function pointToSlot(side, point) {
  if (point === 25) return BG_BAR;
  if (point === 0) return BG_OFF;
  return side === 'w' ? point - 1 : 24 - point;
}
export function slotToPoint(side, slot) {
  if (slot === BG_BAR) return 25;
  if (slot === BG_OFF) return 0;
  return side === 'w' ? slot + 1 : 24 - slot;
}

export function stepsToNotation(side, steps) {
  return steps.map(s => `${slotToPoint(side, s.from)}>${slotToPoint(side, s.to)}`).join(',');
}
export function notationToSteps(side, text) {
  if (!text) return [];
  return text.split(',').map(part => {
    const [f, t] = part.split('>').map(Number);
    return { from: pointToSlot(side, f), to: pointToSlot(side, t) };
  });
}

/** The opening roll-off, ties re-rolled: returns the decisive
 *  pair and who moves first. */
export function openingRoll(rng = Math.random) {
  const die = () => 1 + Math.floor(rng() * 6);
  let a = die(), b = die();
  while (a === b) { a = die(); b = die(); }
  return { dice: [a, b], first: a > b ? 'w' : 'b' };
}

/** Fold an event transcript into the full game picture. Pure:
 *  the same fold validates a stored record on load, so a corrupt
 *  transcript degrades to null rather than a half-built board. */
export function replayTranscript(events) {
  if (!Array.isArray(events) || !events.length) return null;
  let state = startBgState();
  let cube = { value: 1, owner: 'c' };
  let turn = null;
  let pendingDice = null;      // the roll the side to move must play
  let pendingOffer = false;
  let status = 'opening';      // opening → playing → over
  let winner = null, points = 0, kind = null;
  // A leading 'C' marks the match's Crawford game: the cube is
  // dead, so any double offered in it invalidates the transcript.
  let crawford = false;
  let first = 0;
  if (events[0] === 'C') { crawford = true; first = 1; }
  try {
    for (let ei = first; ei < events.length; ei++) {
      const ev = events[ei];
      if (typeof ev !== 'string') return null;
      if (status === 'over') return null;              // nothing after the end
      if (ev.startsWith('o')) {
        if (turn !== null) return null;
        const a = Number(ev[1]), b = Number(ev[2]);
        if (!(a >= 1 && a <= 6 && b >= 1 && b <= 6) || a === b) return null;
        turn = a > b ? 'w' : 'b';
        pendingDice = [a, b];
        status = 'playing';
        continue;
      }
      if (turn === null) return null;
      if (ev === 'D') {
        if (crawford) return null;                     // no cube in the Crawford game
        if (pendingOffer || pendingDice || cube.value >= CUBE_MAX) return null;
        if (cube.owner !== 'c' && cube.owner !== turn) return null;
        pendingOffer = true;
        continue;
      }
      if (ev === 'A' || ev === 'R') {
        if (!pendingOffer) return null;
        pendingOffer = false;
        if (ev === 'R') {
          status = 'over'; winner = turn; points = cube.value; kind = 'double-refused';
        } else {
          cube = { value: cube.value * 2, owner: otherSide(turn) };
        }
        continue;
      }
      if (ev === 'S') {
        if (pendingOffer) return null;
        status = 'over'; winner = otherSide(turn); points = cube.value; kind = 'resigned';
        continue;
      }
      // A played turn: "<d1><d2>:<steps>".
      const m = /^([1-6])([1-6]):(.*)$/.exec(ev);
      if (!m || pendingOffer) return null;
      const dice = [Number(m[1]), Number(m[2])];
      if (pendingDice && (dice[0] !== pendingDice[0] || dice[1] !== pendingDice[1])) return null;
      pendingDice = null;
      const steps = notationToSteps(turn, m[3]);
      const legal = legalPlays(state, turn, dice);
      const play = legal.find(p => p.steps.length === steps.length
        && p.steps.every((s, i) => s.from === steps[i].from && s.to === steps[i].to));
      if (!play) return null;
      state = play.state;
      const outcome = bgOutcome(state);
      if (outcome) {
        status = 'over'; winner = outcome.winner; kind = outcome.kind;
        points = cube.value * BG_KIND_POINTS[outcome.kind];
      }
      turn = otherSide(turn);
    }
  } catch { return null; }
  if (turn === null) return null;
  return { state, cube, turn, pendingDice, pendingOffer, status, winner, points, kind, crawford };
}
