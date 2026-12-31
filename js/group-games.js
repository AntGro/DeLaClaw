// ===================================================================
// GROUP GAMES — the multiplayer engine behind the sharing adapters
// ===================================================================
//
// The solo games (js/games.js) play against Clawderlos and persist in
// the personal settings key `games_state`. A real group's games live
// in the group folder instead: one file per game, claimed from the
// pre-provisioned placeholders exactly as extra_1 was claimed for the
// conversation's read cursors —
//
//   extra_2.json   chess        extra_3.json   backgammon
//   extra_4.json   tarot
//
// — so every group folder already holds the files, every member's
// Picker grant already covers them, and no migration exists. The
// reserved games.json stays an unused placeholder: one shared file
// for all three games would let two members playing different games
// overwrite each other's validated moves (whole-file uploads, no
// ETag to refuse the second), while one file per game makes the
// hazard impossible by construction. A game file is deliberately NOT
// a SHARING_ITEM_TYPES entry: no pointer row, no bucket, no
// placement — each member reads it whole.
//
// A file holds the pair stamp, that game's records and its stats:
//
//   { v: 1, pair: [memberId, memberId],           // sorted, § pair
//     game | match + game | game,                 // per game, below
//     lastGame, stats, matchStats? }
//
// The record shapes are the solo ones with `level` deleted and the
// sides bound to member ids (`players: { w, b }`); the transcript is
// the state — chess PGN, backgammon event list, tarot seed + starter
// + one char per card — and position, turn, cube and score are
// derived by replay on every read, exactly as solo. Stats are keyed
// by member id (sides swap between games; member ids don't) and live
// in the same file as their game, so the upload that ends a game
// folds its result into the stats atomically — the retained
// `lastGame` stub is the idempotence witness solo needed `countedId`
// for.
//
// Pair stamp (the epoch rule): `pair` is the sorted member ids of
// the two joined members when the file was created or reset. A
// downloaded file whose pair differs from the group's current joined
// pair belongs to a dead roster: it is never played from and never
// folded into new stats — the membership change that made it stale
// owns the reset write (and a client that notices the mismatch
// heals it), so the stale record can never leak into a new pair's
// numbers.
//
// A reset is not a move, and the merge knows the difference: the
// fresh empty schema for the current pair, submitted against the
// tip of the record it replaces, is accepted in three places play
// never is — over a frozen file (D8), over a stale-pair file (the
// membership carve-out: the only write a dead roster's file takes),
// and over a live file whose next action belongs to the other
// member (the leaver or remover wiping on their way out holds no
// turn — the wipe is the roster change's own write, not play). The
// tip check still binds every reset: composed against a record
// that has since moved, it aborts game_tip_moved like any late
// write, so a delayed reset can never overwrite a game the new
// pair has started. A frozen file needs one more binding: every
// damaged record shares the same empty tip, so the tip alone
// cannot tell one from another — a frozen reset also carries the
// fingerprint of the damaged content it was composed against
// (gameFingerprint, below), and the merge compares it against
// the fresh download's. A mismatch is a moved tip by another
// name: the reset aborts game_tip_moved and the newer damage
// stays, unseen no longer.
//
// Writes are verify-and-append, never a merge: the writer's upload
// carries a base tip (game id + transcript length + last event) and
// the flush's pre-upload download is re-checked against it — the
// fresh file's tip must equal the base, its pair must be the current
// pair, and its pending actor (below) must be the writer. Any
// mismatch aborts the write BEFORE anything uploads, installs the
// fresh file and rejects with a coded error carrying it: an opponent
// who moved first is never overwritten, and a validated move is
// never cancelled by anyone. Uploads are immediate, not debounced —
// a move is a discrete action its player waits to see land.
//
// For backgammon and tarot the merge judges more than actor and
// tip: it judges the transition — that the staged record is a
// legal continuation of the fresh one, class by class (a pristine
// creation, the next game, a new match, one appended action, the
// combined roll-and-turn append auto-play composes, the
// finisher's fold recomputed over the game it ends — from the
// transcript its stub retains: backgammon's extends the live one
// by its finishing event, tarot's by its last card, or stands as
// the live transcript itself under a concession's recomputed
// stake; an abandonment and the settle of an unfolded finish are
// judged exactly on their own gates). Canonical shape
// alone never sufficed: a record can be canonical and still
// rewrite the match it claims to continue. Chess writes are
// judged by actor and tip only — no chess judge. A judged
// transition is a write-path invariant between honest clients,
// under the trust stated below, not a tamper boundary: what the
// read path accepts is canonicalization's business, and it is
// stated there.
//
// Upload transactions serialize per (group, file) in this engine:
// a second uploadGroupGame call for the same file does not stage
// or flush until the first call's transaction has fully settled
// (installed or rejected), so the single staging slot a flush reads
// can only ever hold its own call's record, and every caller settles
// with its own outcome — a queued call is judged against the state
// the call before it installed, never silently substituted for it.
// What a call uploads is fixed at invocation, not at its turn: the
// record is canonicalized (rebuilt field by field, retaining nothing
// of the caller's object) and pair-checked synchronously before the
// call queues, so an edit to the caller's object while the call
// waits cannot ride into the upload. Different files never wait on
// each other: a chess upload and a backgammon upload in flight
// together both land, each on its own file.
//
// pendingActor(record, view):
//   no live game (none, or the last one finished)  → 'either'
//   backgammon, a cube offer pending              → the offeree
//   backgammon, a finished game standing unfolded → 'either', but
//     the merge accepts only its fold (foldBgRecord) there
//   backgammon, a match abandoned                 → the actor's one
//     clearing write (between games, either member's — the slot is
//     'either' there): match and game nulled, the stub and both
//     tallies carried byte-identical, judged exactly in the merge
//   a live game otherwise                         → the side to move,
//                                                   through `players`
// "Only upload on your turn" reads as "only when the pending action
// is yours": offering the double spends your action, answering it is
// the offeree's. A finished game has no side to move, so creating
// the next one is either member's — still tip-checked, so the race
// to create has exactly one winner.
//
// Validation on read is freeze, never reset (solo degrades a bad
// transcript to a fresh game; doing that to a shared record would
// silently erase the other player's game). A file that fails to
// parse, canonicalize or replay classifies 'invalid' and stays
// exactly as downloaded until a member resets it; a file for another
// roster classifies 'stale-pair'. Neither is ever written over by a
// reconcile.
//
// Trust, stated plainly: the file is member-writable outside the app
// (Drive grants), dice are generated by the acting client and
// tarot's seed derives both hands — the turn gate is a coordination
// protocol between honest clients, not a security boundary, and the
// UI never renders hidden information the file happens to reveal.
//
// ===================================================================

import { replayPgn, pgnToSanList, gameResult } from './chess.js';
import { replayTranscript, otherSide, applyBgGameToMatch, matchCrawfordPending, legalPlays, legalStepsForDie, notationToSteps } from './backgammon.js';
import { replayTarot, tarotPlaysValid, tarotThreshold } from './tarot.js';
import { gameVisible, gamesVisibility } from './games-visibility.js';

export const GAME_FILES = { chess: 'extra_2', backgammon: 'extra_3', tarot: 'extra_4' };
export const GAME_FILE_KEYS = Object.values(GAME_FILES);
export const GAME_NAMES = Object.keys(GAME_FILES);

/** An error a view can toast by code, never by parsing the message. */
export function gameError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

/** The game a group file key carries, or null. */
export function gameForFileKey(fileKey) {
  return GAME_NAMES.find(name => GAME_FILES[name] === fileKey) || null;
}

const samePair = (a, b) => Array.isArray(a) && Array.isArray(b)
  && a.length === b.length && a.every((v, i) => v === b[i]);

/** The group's joined pair: the sorted member ids of its joined
 *  members. Games exist only at exactly two; any other length simply
 *  never equals a record's stamp. */
export function joinedPairOf(group) {
  const ids = (Array.isArray(group?.members) ? group.members : [])
    .filter(m => m && m.status === 'joined' && typeof m.member_id === 'string' && m.member_id)
    .map(m => m.member_id);
  return [...new Set(ids)].sort();
}

const STAT_FIELDS = {
  chess: ['played', 'won', 'lost', 'drawn'],
  backgammon: ['played', 'won', 'lost', 'points'],
  tarot: ['played', 'won', 'lost', 'drawn', 'points'],
};
const MATCH_STAT_FIELDS = ['played', 'won', 'lost'];
const BG_KINDS = ['single', 'gammon', 'backgammon', 'double-refused', 'resigned'];
const BG_MATCH_LENGTHS = [3, 5, 7, 11];

function zeroStats(fields, pair) {
  const out = {};
  for (const mid of pair) {
    out[mid] = {};
    for (const f of fields) out[mid][f] = 0;
  }
  return out;
}

/** The fresh file for a pair: no game, no stub, zeroed tallies. What
 *  a placeholder that was never played reads as, and what a
 *  membership reset writes. */
export function emptyGameFile(game, pair) {
  const p = [...(pair || [])].sort();
  const base = { v: 1, pair: p, game: null, lastGame: null, stats: zeroStats(STAT_FIELDS[game], p) };
  if (game === 'backgammon') {
    base.match = null;
    base.matchStats = zeroStats(MATCH_STAT_FIELDS, p);
  }
  return base;
}

// ── Canonicalization ─────────────────────────────────────────────
// A group file is writable by every member outside the app, so a
// downloaded record is rebuilt field by field into exactly the
// schema — known fields only, stats defaulted per pair member — and
// then proven against the engines: the transcript must replay and
// the stored status must agree with the replayed position. Anything
// that fails is not a record this app stands behind (null here,
// 'invalid' in classifyGameFile) — never guessed at, never repaired
// in place.

const isId = v => typeof v === 'string' && !!v;
const isCount = v => Number.isFinite(v) && v >= 0;
/** A score, as opposed to a count: any finite number, sign
 *  included — a member behind on points is behind, not corrupt. */
const isScore = v => Number.isFinite(v);

/** An optional ISO stamp: absent or null reads null, a present
 *  non-string is a malformed record (undefined = invalid here). */
function stampOrNull(v) {
  if (v === undefined || v === null) return null;
  return typeof v === 'string' ? v : undefined;
}

function canonicalPlayers(raw, pair) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { w, b } = raw;
  if (!isId(w) || !isId(b) || w === b) return null;
  if (!pair.includes(w) || !pair.includes(b)) return null;
  return { w, b };
}

function canonicalStats(raw, pair, fields) {
  if (raw === undefined || raw === null) raw = {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const mid of pair) {
    const row = raw[mid];
    if (row === undefined || row === null) {
      out[mid] = {};
      for (const f of fields) out[mid][f] = 0;
      continue;
    }
    if (typeof row !== 'object' || Array.isArray(row)) return null;
    const r = {};
    for (const f of fields) {
      const v = row[f];
      if (v === undefined || v === null) r[f] = 0;
      // Counts (played / won / lost / drawn) keep their floor: a
      // negative count is a record no honest fold writes. Points
      // are exempt — a score, not a count: the folds move it net
      // (the winner gains the points, the loser loses them, as
      // solo's records read), so a member's tally legitimately
      // goes negative and stays a record this app stands behind.
      else if ((f === 'points' ? isScore : isCount)(v)) r[f] = Math.floor(v);
      else return null;
    }
    // The row must add up: every game a member won, lost or drew
    // was a game they played, so the outcomes never outnumber the
    // played count. Points are a score, not a count of games, and
    // never enter the sum.
    const settled = ['won', 'lost', 'drawn']
      .filter(f => fields.includes(f)).reduce((n, f) => n + r[f], 0);
    if (settled > r.played) return null;
    out[mid] = r;
  }
  return out;
}

function canonicalChessGame(raw, pair) {
  if (raw === null || raw === undefined) return { game: null, view: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!isId(raw.id) || typeof raw.pgn !== 'string') return null;
  const players = canonicalPlayers(raw.players, pair);
  if (!players) return null;
  if (!['playing', 'checkmate', 'stalemate', 'draw', 'resigned'].includes(raw.status)) return null;
  if (!(raw.winner === null || raw.winner === 'draw' || pair.includes(raw.winner))) return null;
  if (!pair.includes(raw.created_by)) return null;
  const started_at = stampOrNull(raw.started_at);
  const ended_at = stampOrNull(raw.ended_at);
  if (started_at === undefined || ended_at === undefined) return null;
  // The stamps agree with the status or the record contradicts
  // itself: a game still being played has not ended; a finished
  // one carries the moment it did.
  if (raw.status === 'playing' ? ended_at !== null : ended_at === null) return null;
  let view;
  try { view = replayPgn(raw.pgn); } catch { return null; }
  const result = gameResult(view);
  // The position is the judge of every finish it can prove;
  // resignation is the one finish it can't, taken on the record's
  // word exactly as solo takes it — its winner still a player.
  if (raw.status === 'playing') {
    if (result || raw.winner !== null) return null;
  } else if (raw.status === 'checkmate') {
    if (result?.type !== 'checkmate' || raw.winner !== players[result.winner]) return null;
  } else if (raw.status === 'stalemate') {
    if (result?.type !== 'stalemate' || raw.winner !== 'draw') return null;
  } else if (raw.status === 'draw') {
    if (result?.type !== 'draw' || raw.winner !== 'draw') return null;
  } else {
    // Resigned: the fact of the resignation stays the record's
    // word, but its winner is derivable — a resignation uploads
    // on the resigner's turn (§2.6), so the winner is the player
    // NOT to move. A record naming the side to move as the
    // winner contradicts the transcript it carries.
    if (raw.winner !== players[view.turn === 'w' ? 'b' : 'w']) return null;
  }
  return {
    game: {
      id: raw.id, players, pgn: raw.pgn, status: raw.status, winner: raw.winner,
      created_by: raw.created_by, started_at, ended_at,
    },
    view,
  };
}

function canonicalBgMatch(raw, pair) {
  if (raw === null || raw === undefined) return { match: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!isId(raw.id) || !BG_MATCH_LENGTHS.includes(raw.length)) return null;
  const players = canonicalPlayers(raw.players, pair);
  if (!players) return null;
  if (!raw.score || typeof raw.score !== 'object'
    || !isCount(raw.score.w) || !isCount(raw.score.b)) return null;
  if (!isCount(raw.gamesPlayed)) return null;
  const over = raw.over === true;
  if (over !== (raw.winner !== null && raw.winner !== undefined)) return null;
  if (over && !pair.includes(raw.winner)) return null;
  return {
    match: {
      id: raw.id, length: raw.length, players,
      score: { w: Math.floor(raw.score.w), b: Math.floor(raw.score.b) },
      crawfordUsed: raw.crawfordUsed === true,
      gamesPlayed: Math.floor(raw.gamesPlayed),
      over, winner: over ? raw.winner : null,
    },
  };
}

function canonicalBgGame(raw, pair, match) {
  if (raw === null || raw === undefined) return { game: null, view: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!match || raw.matchId !== match.id) return null;
  if (match.over) return null; // a finished match holds no live game
  if (!isId(raw.id) || !Array.isArray(raw.events) || !raw.events.length) return null;
  if (!raw.events.every(ev => typeof ev === 'string')) return null;
  const view = replayTranscript(raw.events);
  if (!view) return null;
  return { game: { id: raw.id, matchId: raw.matchId, events: raw.events.slice() }, view };
}

/** The stake a concession awards, recomputed from the replayed
 *  taken tallies at the moment of concession (§3.7): 10 plus the
 *  winner's margin over the winner's OWN threshold, floored at
 *  the bare 10 — the formula solo's concede composes with,
 *  signed from 'w''s perspective like every tarot matchPoints.
 *  The winner is the side that did not concede. */
function tarotConcedeStake(view, concededBy) {
  const winner = concededBy === 'w' ? 'b' : 'w';
  const taken = view.taken[winner];
  const stake = 10 + Math.max(0, taken.points - tarotThreshold(taken.bouts));
  return winner === 'w' ? stake : -stake;
}

function canonicalTarotGame(raw, pair) {
  if (raw === null || raw === undefined) return { game: null, view: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!isId(raw.id)) return null;
  const players = canonicalPlayers(raw.players, pair);
  if (!players) return null;
  if (!Number.isInteger(raw.seed)) return null;
  if (raw.starter !== 'w' && raw.starter !== 'b') return null;
  if (!tarotPlaysValid(raw.plays)) return null;
  if (!['playing', 'over', 'conceded'].includes(raw.status)) return null;
  const view = replayTarot({ seed: raw.seed, starter: raw.starter, plays: raw.plays });
  if (!view) return null;
  // The replay is the judge of every finish: a finished game
  // carries exactly the stake it computes, a live one none —
  // and a conceded one (§3.7) names its conceder and carries
  // exactly the stake the replayed tallies at the concession
  // recompute to. Solo's concession rests on the record's word;
  // the group record proves the number or is refused.
  const concededBy = raw.conceded_by ?? null;
  if (raw.status === 'playing') {
    if (view.over || raw.matchPoints !== null || concededBy !== null) return null;
  } else if (raw.status === 'over') {
    if (!view.over || raw.matchPoints !== view.matchPoints || concededBy !== null) return null;
  } else { // conceded
    if (view.over) return null;
    if (concededBy !== 'w' && concededBy !== 'b') return null;
    if (raw.matchPoints !== tarotConcedeStake(view, concededBy)) return null;
  }
  return {
    game: {
      id: raw.id, players, seed: raw.seed, starter: raw.starter,
      plays: raw.plays, status: raw.status,
      matchPoints: raw.status === 'playing' ? null : raw.matchPoints,
      conceded_by: raw.status === 'conceded' ? concededBy : null,
    },
    view,
  };
}

function canonicalLastGame(game, raw, pair) {
  if (raw === null || raw === undefined) return { lastGame: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!isId(raw.id)) return null;
  const ended_at = stampOrNull(raw.ended_at);
  if (ended_at === undefined) return null;
  if (game === 'chess') {
    if (!(raw.winner === 'draw' || pair.includes(raw.winner))) return null;
    const stub = { id: raw.id, winner: raw.winner, ended_at };
    // The finished game's colours ride the stub when the finisher
    // stamped them: the next game's creation alternates from them
    // (D3), so the between-games slot must remember who held White.
    // A stub without them (written before the stamp existed) stays
    // valid — its next creation simply picks a colour afresh.
    if (raw.players !== undefined) {
      const players = canonicalPlayers(raw.players, pair);
      if (!players) return null;
      stub.players = players;
    }
    // The finished game's movetext rides the stub too, when the
    // finisher retained it: the between-games pane holds the final
    // board from it. It is proven like a live transcript — it must
    // replay, and a finish the replay can prove (mate, stalemate,
    // draw) must agree with the recorded winner through the stub's
    // colours, which are therefore required alongside it; a
    // resignation leaves no replayed result and stays on the
    // record's word. A stub without a movetext (written before
    // the retention) stays valid — its pane simply has no board.
    if (raw.pgn !== undefined) {
      if (typeof raw.pgn !== 'string' || !stub.players) return null;
      let view;
      try { view = replayPgn(raw.pgn); } catch { return null; }
      const result = gameResult(view);
      if (result) {
        if (result.type === 'checkmate') {
          if (raw.winner !== stub.players[result.winner]) return null;
        } else if (raw.winner !== 'draw') return null;
      }
      stub.pgn = raw.pgn;
    }
    return { lastGame: stub };
  }
  if (game === 'backgammon') {
    if (!pair.includes(raw.winner) || !isCount(raw.points) || !BG_KINDS.includes(raw.kind)) return null;
    const stub = { id: raw.id, winner: raw.winner, points: raw.points, kind: raw.kind, ended_at };
    // The finished game's colours and transcript ride the stub
    // when the finisher retained them (the chess pattern): the
    // between-games pane holds the final board from the
    // transcript, and the next match's colour swap (D3) reads
    // who held White from the colours. They are proven like a
    // live transcript — the events must replay to a finished
    // game whose winner, points and kind agree with the stub
    // through the stub's colours, which are therefore required
    // alongside them. A stub without them (written before the
    // retention) stays valid — its pane simply has no board.
    if (raw.players !== undefined || raw.events !== undefined) {
      const players = canonicalPlayers(raw.players, pair);
      if (!players) return null;
      if (!Array.isArray(raw.events) || !raw.events.length
        || !raw.events.every(ev => typeof ev === 'string')) return null;
      const view = replayTranscript(raw.events);
      if (!view || view.status !== 'over') return null;
      if (raw.winner !== players[view.winner] || raw.points !== view.points
        || raw.kind !== view.kind) return null;
      stub.players = players;
      stub.events = raw.events.slice();
    }
    return { lastGame: stub };
  }
  if (!pair.includes(raw.winner) && raw.winner !== 'draw') return null;
  if (!Number.isFinite(raw.matchPoints)) return null;
  const stub = { id: raw.id, winner: raw.winner, matchPoints: raw.matchPoints, ended_at };
  // The finished game's transcript rides the stub when the
  // finisher retained it (the chess/backgammon pattern): the
  // between-games pane holds the final table from it, and the
  // next game's creation reads the pair's fixed seats and the
  // starter it must flip from it (D3). Tarot's stub is FULLY
  // replay-provable — stronger than its siblings': the retained
  // transcript is the whole game (seed + starter + one char per
  // card), so a finished stub's winner and stake are recomputed
  // from the replay and a stub that disagrees is refused; a
  // conceded stub's transcript stops mid-game, and its winner
  // and stake are recomputed from the named conceder and the
  // replayed tallies, exactly as a live concession is (§3.7).
  // A stub without a transcript (written before the retention)
  // stays valid — its pane simply has no table.
  if (raw.players !== undefined || raw.seed !== undefined
    || raw.starter !== undefined || raw.plays !== undefined) {
    const players = canonicalPlayers(raw.players, pair);
    if (!players) return null;
    if (!Number.isInteger(raw.seed)) return null;
    if (raw.starter !== 'w' && raw.starter !== 'b') return null;
    if (!tarotPlaysValid(raw.plays)) return null;
    const view = replayTarot({ seed: raw.seed, starter: raw.starter, plays: raw.plays });
    if (!view) return null;
    const concededBy = raw.conceded_by ?? null;
    if (view.over) {
      if (concededBy !== null) return null;
      const winner = view.winner === 'draw' ? 'draw' : players[view.winner];
      if (raw.winner !== winner || raw.matchPoints !== view.matchPoints) return null;
    } else {
      if (concededBy !== 'w' && concededBy !== 'b') return null;
      if (raw.winner !== players[concededBy === 'w' ? 'b' : 'w']
        || raw.matchPoints !== tarotConcedeStake(view, concededBy)) return null;
      stub.conceded_by = concededBy;
    }
    stub.players = players;
    stub.seed = raw.seed;
    stub.starter = raw.starter;
    stub.plays = raw.plays;
  } else if (raw.conceded_by !== undefined && raw.conceded_by !== null) {
    return null; // a conceder with no transcript proves nothing
  }
  return { lastGame: stub };
}

/**
 * A downloaded (or to-be-uploaded) file rebuilt into the canonical
 * record, with the replayed view of its live game — or null when the
 * value is not a record this app stands behind.
 */
export function canonicalizeGameFile(game, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.v !== 1) return null;
  if (!Array.isArray(raw.pair) || raw.pair.length !== 2) return null;
  if (!raw.pair.every(isId) || raw.pair[0] === raw.pair[1]) return null;
  const pair = [...raw.pair].sort();
  const stats = canonicalStats(raw.stats, pair, STAT_FIELDS[game]);
  if (!stats) return null;
  const last = canonicalLastGame(game, raw.lastGame, pair);
  if (!last) return null;
  // The stub witnesses the PREVIOUS finished game. It and the
  // live game are proven independently, so a record whose stub
  // names the game still live in the same file contradicts
  // itself and is refused, whichever game it is.
  const stubNamesLive = (live) => !!(live && last.lastGame && live.id === last.lastGame.id);
  if (game === 'chess') {
    const g = canonicalChessGame(raw.game, pair);
    if (!g || stubNamesLive(g.game)) return null;
    return { record: { v: 1, pair, game: g.game, lastGame: last.lastGame, stats }, view: g.view };
  }
  if (game === 'tarot') {
    const g = canonicalTarotGame(raw.game, pair);
    if (!g || stubNamesLive(g.game)) return null;
    return { record: { v: 1, pair, game: g.game, lastGame: last.lastGame, stats }, view: g.view };
  }
  const m = canonicalBgMatch(raw.match, pair);
  if (!m) return null;
  const matchStats = canonicalStats(raw.matchStats, pair, MATCH_STAT_FIELDS);
  if (!matchStats) return null;
  const g = canonicalBgGame(raw.game, pair, m.match);
  if (!g || stubNamesLive(g.game)) return null;
  return {
    record: { v: 1, pair, match: m.match, game: g.game, lastGame: last.lastGame, stats, matchStats },
    view: g.view,
  };
}

/**
 * The fold of a finished backgammon game into its record — the
 * one composition two writers share: the player whose action ends
 * the game folds it into the SAME upload that carries the ending
 * event, and either member's client settles a finished game that
 * stands unfolded (its finisher's upload never landed, or landed
 * unfolded) by uploading exactly this. The game leaves the live
 * slot for the retained stub (its transcript and the match's
 * colours ride it, so the between-games pane holds the final
 * board and the next match swaps colours off it), its points
 * land in the match score through the engine's own fold and in
 * the game tallies as a net score — the winner's tally gains
 * them, the loser's loses them, the way solo's record against
 * Clawderlos reads — both members' played counts move, and a
 * game that ends the match folds the match
 * tallies too — all of it in the one record, so the score can
 * never land without the game nor the game without the score,
 * and the moved tip makes a second landing impossible. The
 * match's winner is a member id in this schema; the engine's
 * fold names a side, so the translation happens here, once.
 * `view` is the finished game's terminal replay and `endedAt`
 * the folding client's clock. Null when the record's game is
 * not finished (or the record is not a backgammon record at
 * all). Returns the canonical folded record.
 */
export function foldBgRecord(record, view, endedAt) {
  const game = record?.game;
  const match = record?.match;
  if (!game || !match || !view || view.status !== 'over') return null;
  const players = match.players;
  if (!players) return null;
  const winnerId = players[view.winner];
  const loserId = players[otherSide(view.winner)];
  if (!winnerId || !loserId) return null;
  const folded = applyBgGameToMatch(match, view.winner, view.points);
  const nextMatch = folded.over
    ? { ...folded, winner: players[folded.winner] }
    : folded;
  const stats = {};
  for (const mid of record.pair) stats[mid] = { ...(record.stats?.[mid] || {}) };
  if (!stats[winnerId] || !stats[loserId]) return null;
  stats[winnerId].played += 1;
  stats[winnerId].won += 1;
  stats[winnerId].points += view.points;
  stats[loserId].played += 1;
  stats[loserId].lost += 1;
  stats[loserId].points -= view.points;
  const matchStats = {};
  for (const mid of record.pair) matchStats[mid] = { ...(record.matchStats?.[mid] || {}) };
  if (nextMatch.over) {
    if (!matchStats[nextMatch.winner]) return null;
    const mLoser = record.pair.find(id => id !== nextMatch.winner);
    matchStats[nextMatch.winner].played += 1;
    matchStats[nextMatch.winner].won += 1;
    matchStats[mLoser].played += 1;
    matchStats[mLoser].lost += 1;
  }
  const built = {
    v: 1, pair: [...record.pair], match: nextMatch, game: null,
    lastGame: {
      id: game.id, winner: winnerId, points: view.points, kind: view.kind,
      ended_at: endedAt ?? null, players: { ...players }, events: game.events.slice(),
    },
    stats, matchStats,
  };
  const c = canonicalizeGameFile('backgammon', built);
  return c ? c.record : null;
}

/**
 * The fold of a finished tarot game into its record — the one
 * composition two writers share, as foldBgRecord is for
 * backgammon: the player whose card ends the game folds it into
 * the SAME upload that carries the card, a conceder folds their
 * concession the same way, and either member's client settles a
 * finished game that stands unfolded by uploading exactly this.
 * The game leaves the live slot for the retained stub — its
 * whole transcript (seed, starter, plays, and the conceder when
 * there is one) rides the stub, so the between-games pane holds
 * the final table and canonicalization can prove the stub's
 * result by replaying it — and the stake lands in the member
 * tallies as a signed score: the winner's tally gains it, the
 * loser's loses it, the way solo's record against Clawderlos
 * reads (the canonicalStats points exemption covers the row).
 * Both members' played counts move in the same record, so the
 * score can never land without the game nor the game without
 * the score, and the moved tip makes a second landing
 * impossible. `view` is the terminal game's replay (for a
 * concession, the mid-game replay the concession was composed
 * against — canonicalization has already proven the record's
 * stake against it) and `endedAt` the folding client's clock.
 * Null when the record's game is not finished. Returns the
 * canonical folded record.
 */
export function foldTarotRecord(record, view, endedAt) {
  const game = record?.game;
  if (!game || !view) return null;
  let winnerSide, matchPoints, concededBy = null;
  if (game.status === 'conceded') {
    if (view.over || (game.conceded_by !== 'w' && game.conceded_by !== 'b')) return null;
    if (game.matchPoints !== tarotConcedeStake(view, game.conceded_by)) return null;
    concededBy = game.conceded_by;
    winnerSide = concededBy === 'w' ? 'b' : 'w';
    matchPoints = game.matchPoints;
  } else {
    if (!view.over) return null;
    winnerSide = view.winner;
    matchPoints = view.matchPoints;
  }
  const players = game.players;
  if (!players) return null;
  const stats = {};
  for (const mid of record.pair) stats[mid] = { ...(record.stats?.[mid] || {}) };
  if (winnerSide === 'draw') {
    for (const mid of record.pair) {
      if (!stats[mid]) return null;
      stats[mid].played += 1;
      stats[mid].drawn += 1;
    }
  } else {
    const winnerId = players[winnerSide];
    const loserId = players[winnerSide === 'w' ? 'b' : 'w'];
    if (!winnerId || !loserId || !stats[winnerId] || !stats[loserId]) return null;
    const stake = Math.abs(matchPoints);
    stats[winnerId].played += 1;
    stats[winnerId].won += 1;
    stats[winnerId].points += stake;
    stats[loserId].played += 1;
    stats[loserId].lost += 1;
    stats[loserId].points -= stake;
  }
  const stub = {
    id: game.id,
    winner: winnerSide === 'draw' ? 'draw' : players[winnerSide],
    matchPoints, ended_at: endedAt ?? null,
    players: { ...players }, seed: game.seed, starter: game.starter, plays: game.plays,
  };
  if (concededBy) stub.conceded_by = concededBy;
  const built = { v: 1, pair: [...record.pair], game: null, lastGame: stub, stats };
  const c = canonicalizeGameFile('tarot', built);
  return c ? c.record : null;
}

/**
 * A deterministic fingerprint of a parsed JSON value: the FNV-1a
 * hash of its canonical serialization — object keys sorted, no
 * whitespace — so a rewrite that only reorders keys or reflows
 * the text names the same content and hashes the same: the
 * fingerprint identifies the content, not the bytes that carried
 * it. It is a change detector, nothing more (the header's trust
 * paragraph applies): two different values could in principle
 * collide, at the odds any 32-bit hash carries.
 */
export function gameFingerprint(raw) {
  const canon = (v) => {
    if (v === null || v === undefined) return 'null';
    if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
    if (typeof v === 'object') {
      return `{${Object.keys(v).sort()
        .map(k => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
    }
    return JSON.stringify(v);
  };
  const s = canon(raw);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `fp${(h >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * What a downloaded file IS, against the group's current joined pair:
 *   'empty'      the pristine placeholder ([] — every game file is
 *                created holding the JSON array) or nothing at all;
 *                the record is the implied fresh file for this pair
 *   'ok'         a canonical record stamped with the current pair
 *   'stale-pair' a canonical record stamped with another roster —
 *                kept for inspection, never played from, never folded
 *   'invalid'    anything else — frozen exactly as downloaded; the
 *                classification carries the content's fingerprint
 *                (gameFingerprint), the one handle a frozen reset
 *                can bind to, every damaged record's tip being the
 *                same empty one
 */
export function classifyGameFile(game, raw, currentPair) {
  const pair = [...(currentPair || [])].sort();
  if (raw === null || raw === undefined || (Array.isArray(raw) && raw.length === 0)) {
    return { state: 'empty', record: emptyGameFile(game, pair), view: null, fingerprint: null };
  }
  if (Array.isArray(raw)) {
    return { state: 'invalid', record: null, view: null, fingerprint: gameFingerprint(raw) };
  }
  const c = canonicalizeGameFile(game, raw);
  if (!c) return { state: 'invalid', record: null, view: null, fingerprint: gameFingerprint(raw) };
  if (!samePair(c.record.pair, pair)) {
    return { state: 'stale-pair', record: c.record, view: null, fingerprint: null };
  }
  return { state: 'ok', record: c.record, view: c.view, fingerprint: null };
}

/**
 * The tip of a record: everything an upload extends, in three
 * primitives whose equality is the whole comparison. A live game
 * tips at its transcript; between games the tip rides the match
 * counters (a fold moves them) or the retained stub, so a creation
 * or a fold changes the tip and a stale writer is always caught.
 */
export function gameTipOf(game, record) {
  if (!record) return { id: null, length: 0, last: null };
  const live = record.game;
  if (game === 'chess' && live) {
    const sans = pgnToSanList(live.pgn);
    return { id: live.id, length: sans.length, last: sans[sans.length - 1] ?? null };
  }
  if (game === 'backgammon' && live) {
    return { id: live.id, length: live.events.length, last: live.events[live.events.length - 1] ?? null };
  }
  if (game === 'tarot' && live) {
    return { id: live.id, length: live.plays.length, last: live.plays[live.plays.length - 1] ?? null };
  }
  if (game === 'backgammon' && record.match) {
    const m = record.match;
    return {
      id: m.id, length: m.gamesPlayed,
      last: `m:${m.score.w}:${m.score.b}:${m.gamesPlayed}:${m.over ? 1 : 0}`,
    };
  }
  if (record.lastGame) {
    return { id: record.lastGame.id, length: 0, last: `lg:${record.lastGame.id}` };
  }
  return { id: null, length: 0, last: null };
}

const tipsEqual = (a, b) => !!a && !!b
  && a.id === b.id && a.length === b.length && a.last === b.last;

/** Is this record exactly the fresh empty schema for the pair —
 *  no game, no stub, every tally zeroed? The reset shape (D8): the
 *  only record an unreadable file may be replaced by, and the one
 *  write a stale-pair file or a membership wipe ever makes.
 *  Structural, not a string comparison — the canonical key order
 *  is the canonicalizer's business, not the reset's. */
export function isFreshReset(game, record, pair) {
  if (!record || record.game !== null || record.lastGame !== null) return false;
  if (!samePair(record.pair, [...(pair || [])].sort())) return false;
  const zeroed = (stats, fields) => Array.isArray(pair) && pair.every(mid => {
    const row = stats?.[mid];
    return !!row && fields.every(f => row[f] === 0);
  });
  if (!zeroed(record.stats, STAT_FIELDS[game])) return false;
  if (game === 'backgammon') {
    if (record.match !== null) return false;
    if (!zeroed(record.matchStats, MATCH_STAT_FIELDS)) return false;
  }
  return true;
}

/**
 * Is this staged record exactly the abandonment of the fresh
 * one — the match and its live game cleared, the retained stub
 * and both tallies carried byte-identical? The abandonment is
 * the one write that dissolves a match (D10: an abandoned match
 * counts nothing — no tally moves, and the finished games
 * already folded keep theirs), so the merge judges it exactly,
 * the way it judges a fold: a record that clears a match while
 * touching anything else is not an abandonment but a forgery of
 * one. Both records are canonical, so their key order is the
 * canonicalizer's and a string comparison is a content one (the
 * installRecord idiom). No marker distinguishes the result from
 * "no match yet": a fold always leaves its match standing, so a
 * null match beside a retained stub arises only here.
 */
function isBgAbandonOf(next, fresh) {
  if (!next || next.match !== null || next.game !== null) return false;
  return JSON.stringify(next.lastGame) === JSON.stringify(fresh.lastGame)
    && JSON.stringify(next.stats) === JSON.stringify(fresh.stats)
    && JSON.stringify(next.matchStats) === JSON.stringify(fresh.matchStats);
}

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** A match no game has touched: 0–0, no games counted, the
 *  Crawford arm unspent, nobody the winner. The only shape a
 *  match may be CREATED in — a record that arrives already
 *  holding a score is a history nobody played. */
function isPristineBgMatch(m) {
  return !!m && m.score.w === 0 && m.score.b === 0 && m.gamesPlayed === 0
    && m.crawfordUsed === false && m.over === false && m.winner === null;
}

/** A fresh opening and nothing else: the roll-off alone, or
 *  the Crawford arm in front of it. A game is created at its
 *  first event; a transcript that arrives half-played is a
 *  history nobody played either. (Canonicalization has already
 *  proven the roll-off itself replays — this judges its
 *  company, or lack of it.) */
function isBgOpening(events, crawford) {
  if (!Array.isArray(events)) return false;
  const rest = crawford
    ? (events[0] === 'C' ? events.slice(1) : null)
    : events;
  return !!rest && rest.length === 1 && /^o[1-6][1-6]$/.test(rest[0]);
}

/**
 * The combined append, judged as a pair: [roll, turn] — the
 * one two-event append an honest client composes (race
 * auto-play's turn: the roll is held locally while the
 * heuristics choose, so roll and moves land in a single
 * upload and the opponent's next poll installs the finished
 * turn). The fresh game must stand at its roll point — the
 * side to move holding the action, no dice rolled, no cube
 * offer standing — the first event that side's roll, the
 * second the turn those dice bind, and the turn COMPLETE
 * for them: an exact legal play of the dice (legalPlays
 * enumerates maximal plays only, so the match itself is
 * the maximality proof), with every die the play leaves
 * unspent stranded on the position it reaches. Anything
 * else — a second roll, a turn bound to other dice, a turn
 * that stops while a die could still move — is refused
 * here, whichever class the pair was staged under.
 * Returns a refusal message, or null for the pair an honest
 * auto-play turn composes.
 */
function bgCombinedAppendRefusal(fresh, view, rollEv, turnEv) {
  if (!view || view.status !== 'playing' || view.pendingDice || view.pendingOffer) {
    return 'A combined roll and turn lands only on a game awaiting its roll; nothing was written';
  }
  const rm = /^r([1-6])([1-6])$/.exec(rollEv || '');
  if (!rm) {
    return 'A combined append opens with the roll itself; nothing was written';
  }
  const dice = [Number(rm[1]), Number(rm[2])];
  const tm = /^([1-6])([1-6]):(.*)$/.exec(turnEv || '');
  if (!tm || Number(tm[1]) !== dice[0] || Number(tm[2]) !== dice[1]) {
    return 'A combined append’s turn is bound to the dice its roll cast; nothing was written';
  }
  const rolled = replayTranscript([...fresh.game.events, rollEv]);
  if (!rolled || rolled.turn !== view.turn || !rolled.pendingDice
    || rolled.pendingDice[0] !== dice[0] || rolled.pendingDice[1] !== dice[1]) {
    return 'The roll does not stand on the game it was appended to; nothing was written';
  }
  let steps = null;
  try { steps = notationToSteps(view.turn, tm[3]); } catch { steps = null; }
  const play = steps && legalPlays(rolled.state, view.turn, dice).find(p =>
    p.steps.length === steps.length
    && p.steps.every((s, i) => s.from === steps[i].from && s.to === steps[i].to));
  if (!play) {
    return 'A combined append’s turn is a whole legal play of its dice, never a part of one; nothing was written';
  }
  const unspent = dice[0] === dice[1] ? [dice[0], dice[0], dice[0], dice[0]] : [...dice];
  for (const step of play.steps) {
    const at = unspent.indexOf(step.die);
    if (at >= 0) unspent.splice(at, 1);
  }
  if (unspent.some(die => legalStepsForDie(play.state, view.turn, die).length)) {
    return 'A combined append’s turn spends its dice or strands them — a die that could still move is a turn cut short; nothing was written';
  }
  return null;
}

/**
 * The backgammon transition judge: is the staged record a
 * legal CONTINUATION of the fresh one? Canonicalization proves
 * each record on its own — shape, replay, self-consistency —
 * but a record can be canonical and still be a forgery of the
 * match it claims to continue: created already won, its score
 * rewritten between games, its length changed mid-match, a
 * fold invented over a game still standing. The merge's gates
 * judge three writes exactly (the reset, the settle of an
 * unfolded finish, the abandonment); this judges the rest, one
 * class per state the fresh record can stand in, reusing the
 * settle gate's idiom — what may change is named, everything
 * else is byte-identical (both records are canonical, so a
 * string comparison is a content one):
 *
 *   creation (no match stands): the match is pristine, the
 *     game a fresh opening bound to it, the tallies and the
 *     retained stub carried untouched — length and players
 *     remain the creator's choice (D3/D4).
 *   next game (a match stands, unfinished, no live game):
 *     the match is identical, except the one sanctioned
 *     change — crawfordUsed flips to true exactly when the
 *     staged game IS the Crawford game (its leading 'C', and
 *     the fresh match standing at matchpoint with the arm
 *     unspent). And when the Crawford game is due, it is
 *     owed: a plain opening while the arm stands unspent at
 *     matchpoint is refused — the cube does not slip back
 *     into the one game the rule protects. The game is a
 *     fresh opening of the standing match; tallies and stub
 *     carried.
 *   new match (the standing match is over): pristine again,
 *     a new match id, the colours swapped from the finished
 *     match (D3), a fresh opening, tallies and stub carried.
 *   ordinary action (a game stands live): the staged game is
 *     the same game with exactly one event appended — one
 *     upload is one action (a roll, a turn, a cube offer or
 *     its answer, a concession), so the fresh transcript is
 *     a strict prefix of the staged one and nobody's turn is
 *     played for them — and match, tallies and stub are
 *     byte-identical: an action moves the transcript by one
 *     event and nothing else.
 *   the combined append (a game stands live): the staged
 *     game is the same game with exactly two events appended
 *     — a roll and the turn it binds, in one upload. Race
 *     auto-play composes it: its roll is held locally while
 *     the heuristics choose, so the pair lands together and
 *     the opponent's next poll installs the finished turn.
 *     The pair is judged by bgCombinedAppendRefusal (below):
 *     the fresh game stands at its roll point, the turn is
 *     bound to the roll's dice and complete for them; match,
 *     tallies and stub ride byte-identical, as for one
 *     action. A pair whose turn finishes the game does not
 *     stand as a game here: it lands under the fold, the one
 *     two-event extension a fold accepts — judged by the
 *     same pair rule before the fold is recomputed, so an
 *     offer and its refusal, a roll and a concession, never
 *     ride a fold as a pair however exactly they recompute.
 *   the finisher's fold (the staged game is null over a live
 *     game): the stub's retained transcript must first extend
 *     the fresh game's events — a fold finishes the game
 *     that stands, it does not substitute another one under
 *     the same id, and the extension is the finishing action
 *     alone or the combined pair above, never a longer
 *     sequence — and the staged record then equals
 *     foldBgRecord recomputed over that extended game, which
 *     makes retention mandatory for the fold transition: a
 *     fold whose stub carries no transcript cannot be
 *     recomputed, and is refused. (A pre-retention stub stays
 *     readable; it just cannot be PRODUCED by a fold any
 *     more.)
 *
 * Returns a refusal message, or null when the transition is
 * one an honest client composes. Backgammon only — tarot has
 * its own judge below (tarotTransitionRefusal), and chess
 * records pass through the merge exactly as before.
 */
function bgTransitionRefusal(fresh, next, view) {
  const carried = sameJson(next.stats, fresh.stats)
    && sameJson(next.matchStats, fresh.matchStats)
    && sameJson(next.lastGame, fresh.lastGame);
  if (fresh.game) {
    if (view?.status === 'over') {
      // Unreachable — the settle gate above judges this state
      // first — but a finished game standing is never an
      // ordinary transition either.
      return 'A finished game can only be settled by its fold; nothing was written';
    }
    if (next.game) {
      if (next.game.id !== fresh.game.id) {
        return 'A game in progress can only be continued, not replaced; nothing was written';
      }
      const fe = fresh.game.events, ne = next.game.events;
      const extendsFresh = fe.every((ev, i) => ne[i] === ev);
      if (ne.length === fe.length + 2 && extendsFresh) {
        // The combined append, judged as a pair — and a pair
        // whose turn finishes the game does not stand as a
        // game: it lands as its fold (below) or not at all.
        const refusal = bgCombinedAppendRefusal(fresh, view, ne[fe.length], ne[fe.length + 1]);
        if (refusal) return refusal;
        if (replayTranscript(ne)?.status === 'over') {
          return 'A turn that finishes the game lands as its fold, its roll carried with it; nothing was written';
        }
        if (!sameJson(next.match, fresh.match) || !carried) {
          return 'A combined roll and turn moves the transcript and nothing else; nothing was written';
        }
        return null;
      }
      if (!(ne.length === fe.length + 1 && extendsFresh)) {
        return 'An action appends exactly one event to the transcript — never a rewrite, never another’s turn in the same upload; nothing was written';
      }
      if (!sameJson(next.match, fresh.match) || !carried) {
        return 'An action moves the transcript and nothing else; nothing was written';
      }
      return null;
    }
    if (!next.match) {
      // Unreachable — the abandon gate above judges a cleared
      // match first — kept so the classes stay exhaustive.
      return 'A match can only be cleared by its abandonment, on the holder of the action; nothing was written';
    }
    const stub = next.lastGame;
    if (!stub || !Array.isArray(stub.events) || !stub.events.length) {
      return 'A fold must retain the finished game’s transcript on its stub; nothing was written';
    }
    const fe = fresh.game.events;
    if (!(stub.events.length > fe.length && fe.every((ev, i) => stub.events[i] === ev))) {
      return 'A fold finishes the game that stands: the retained transcript extends its events, it never replaces them; nothing was written';
    }
    const added = stub.events.length - fe.length;
    if (added !== 1 && added !== 2) {
      // The extension is bounded like every other class: the
      // merge's actor check reads the fresh record alone, so
      // an event past the writer's own finishing action — the
      // opponent's turn, or their resignation — would stand
      // folded with nobody having verified it was theirs.
      return 'A fold finishes the game with one action, or with the one combined roll and turn — never a sequence spanning both players; nothing was written';
    }
    if (added === 2) {
      // A fold carrying two new events carries them as the
      // combined append or not at all — the roll and the
      // turn that finished the game, in one upload. Two
      // actions that merely recompute — an offer and its
      // refusal, a roll and a concession — are refused here,
      // before the fold below is ever recomputed.
      const refusal = bgCombinedAppendRefusal(fresh, view, stub.events[fe.length], stub.events[fe.length + 1]);
      if (refusal) return refusal;
    }
    const candidate = { ...fresh, game: { ...fresh.game, events: stub.events.slice() } };
    const foldView = replayTranscript(stub.events);
    if (!foldView || foldView.status !== 'over') {
      return 'The retained transcript does not finish the game it folds; nothing was written';
    }
    const expected = foldBgRecord(candidate, foldView, stub.ended_at ?? null);
    if (!expected || !sameJson(expected, next)) {
      return 'The record is not the fold of the game it ends; nothing was written';
    }
    return null;
  }
  if (!fresh.match) {
    if (!isPristineBgMatch(next.match)) {
      return 'A match is created scoreless, with no games played; nothing was written';
    }
    if (!next.game || next.game.matchId !== next.match.id || !isBgOpening(next.game.events, false)) {
      return 'A match is created with a fresh first game; nothing was written';
    }
    if (!carried) {
      return 'Creating a match leaves the tallies and the retained stub untouched; nothing was written';
    }
    return null;
  }
  if (fresh.match.over) {
    if (!isPristineBgMatch(next.match)) {
      return 'A new match starts scoreless, with no games played; nothing was written';
    }
    if (next.match.id === fresh.match.id) {
      return 'A new match is a new match, not the finished one rewritten; nothing was written';
    }
    if (next.match.players.w !== fresh.match.players.b
      || next.match.players.b !== fresh.match.players.w) {
      return 'A new match swaps the colours the finished one played; nothing was written';
    }
    if (!next.game || next.game.matchId !== next.match.id || !isBgOpening(next.game.events, false)) {
      return 'A new match opens with a fresh first game; nothing was written';
    }
    if (!carried) {
      return 'A new match carries the tallies and the retained stub untouched; nothing was written';
    }
    return null;
  }
  if (!next.game || next.game.matchId !== fresh.match.id) {
    return 'The next game belongs to the match that stands; nothing was written';
  }
  if (!carried) {
    return 'Starting the next game leaves the tallies and the retained stub untouched; nothing was written';
  }
  if (next.game.events[0] === 'C') {
    if (!isBgOpening(next.game.events, true)) {
      return 'The Crawford game opens with its arm and its roll-off, nothing else; nothing was written';
    }
    if (fresh.match.crawfordUsed || !matchCrawfordPending(fresh.match)
      || !sameJson(next.match, { ...fresh.match, crawfordUsed: true })) {
      return 'The Crawford arm is spent exactly when its game starts, and only then; nothing was written';
    }
    return null;
  }
  if (matchCrawfordPending(fresh.match)) {
    return 'The Crawford game is due: the next game must be that game, its arm spent — not a plain opening; nothing was written';
  }
  if (!isBgOpening(next.game.events, false)) {
    return 'The next game opens with its roll-off, nothing else; nothing was written';
  }
  if (!sameJson(next.match, fresh.match)) {
    return 'The next game changes nothing about the match it continues; nothing was written';
  }
  return null;
}

/**
 * The tarot transition judge: is the staged record a legal
 * CONTINUATION of the fresh one? The backgammon judge's idiom,
 * tarot's classes — canonicalization proves each record on its
 * own, but a record can be canonical and still be a forgery of
 * the game it claims to continue: created already played, its
 * transcript rewritten mid-game, a fold invented over a game
 * still standing. The merge's gates judge the reset exactly;
 * this judges the rest, one class per state the fresh record
 * can stand in (a terminal game standing unfolded never
 * reaches it — the settle gate judges that state first):
 *
 *   creation (no game stands): the staged game is unplayed —
 *     no cards, no stake, no conceder — and the tallies and
 *     the retained stub are carried untouched. The seats are
 *     the pair's own business at the FIRST game (either order
 *     is the creator's choice, the starter the seed's), but
 *     they are FIXED from then on (D3): once a stub carries
 *     the finished game's seats, a creation must carry the
 *     same players in the same seats, and its starter is the
 *     flip of the finished game's — the one change a new game
 *     makes to who leads.
 *   ordinary action (a game stands live): the staged game is
 *     the same game — same seats, seed and starter — with
 *     exactly one card appended: one upload is one card, so
 *     the fresh transcript is a strict prefix of the staged
 *     one and nobody's card is played for them; it is still
 *     live (a finish never stands as a game — it folds), and
 *     the tallies and the stub are byte-identical.
 *   the fold (the staged game is null over a live game): the
 *     record equals foldTarotRecord recomputed over the game
 *     it ends — by its last card (the retained transcript
 *     extends the fresh one by exactly that card and the
 *     replay finishes) or by its concession (the transcript
 *     unchanged, the conceder the side to move, the stake the
 *     one the tallies recompute). Retention is mandatory for
 *     the fold transition, as for backgammon: a fold whose
 *     stub carries no transcript cannot be recomputed, and is
 *     refused. (A pre-retention stub stays readable; it just
 *     cannot be PRODUCED by a fold any more.)
 *
 * Returns a refusal message, or null when the transition is
 * one an honest client composes. Tarot only: the merge calls
 * it for no other game.
 */
function tarotTransitionRefusal(fresh, next, view) {
  const carried = sameJson(next.stats, fresh.stats)
    && sameJson(next.lastGame, fresh.lastGame);
  if (fresh.game) {
    if (fresh.game.status !== 'playing') {
      // Unreachable — the settle gate in the merge judges this
      // state first — but a finished game standing is never an
      // ordinary transition either.
      return 'A finished game can only be settled by its fold; nothing was written';
    }
    if (next.game) {
      if (next.game.id !== fresh.game.id) {
        return 'A game in progress can only be continued, not replaced; nothing was written';
      }
      if (!sameJson(next.game.players, fresh.game.players)
        || next.game.seed !== fresh.game.seed
        || next.game.starter !== fresh.game.starter) {
        return 'A game continues with its own seats, deal and first leader; nothing was written';
      }
      const fp = fresh.game.plays, np = next.game.plays;
      if (!(np.length === fp.length + 1 && np.startsWith(fp))) {
        return 'An action appends exactly one card to the transcript — never a rewrite, never another’s card in the same upload; nothing was written';
      }
      if (next.game.status !== 'playing' || next.game.matchPoints !== null
        || next.game.conceded_by !== null) {
        return 'A card played leaves the game live — a finish folds in the same upload, it never stands; nothing was written';
      }
      if (!carried) {
        return 'An action moves the transcript and nothing else; nothing was written';
      }
      return null;
    }
    const stub = next.lastGame;
    if (!stub || typeof stub.plays !== 'string' || !stub.players) {
      return 'A fold must retain the finished game’s transcript on its stub; nothing was written';
    }
    // By its last card: the retained transcript is the fresh
    // one plus exactly the card that finishes it.
    if (stub.plays.length === fresh.game.plays.length + 1
      && stub.plays.startsWith(fresh.game.plays) && !stub.conceded_by) {
      const candidate = {
        ...fresh.game, plays: stub.plays, status: 'over', conceded_by: null,
      };
      const foldView = replayTarot(candidate);
      if (!foldView || !foldView.over) {
        return 'The retained transcript does not finish the game it folds; nothing was written';
      }
      candidate.matchPoints = foldView.matchPoints;
      const expected = foldTarotRecord({ ...fresh, game: candidate }, foldView, stub.ended_at ?? null);
      if (!expected || !sameJson(expected, next)) {
        return 'The record is not the fold of the game it ends; nothing was written';
      }
      return null;
    }
    // By concession: the transcript unchanged, the conceder the
    // side to move, the fold recomputed over the standing game.
    if (stub.plays === fresh.game.plays && stub.conceded_by
      && view && stub.conceded_by === view.turn) {
      const candidate = {
        ...fresh.game, status: 'conceded', conceded_by: stub.conceded_by,
        matchPoints: tarotConcedeStake(view, stub.conceded_by),
      };
      const expected = foldTarotRecord({ ...fresh, game: candidate }, view, stub.ended_at ?? null);
      if (!expected || !sameJson(expected, next)) {
        return 'The record is not the fold of the game it ends; nothing was written';
      }
      return null;
    }
    return 'A game ends only by its last card or by its concession, folded in the same upload; nothing was written';
  }
  // No game stands: a creation, and nothing else.
  if (!next.game) {
    return 'With no game standing, the only write is a creation; nothing was written';
  }
  const g = next.game;
  if (g.plays !== '' || g.status !== 'playing' || g.matchPoints !== null
    || g.conceded_by !== null) {
    return 'A game is created unplayed, with no stake; nothing was written';
  }
  if (!carried) {
    return 'Creating a game leaves the tallies and the retained stub untouched; nothing was written';
  }
  const stub = fresh.lastGame;
  if (stub && stub.players && (stub.starter === 'w' || stub.starter === 'b')) {
    if (!sameJson(g.players, stub.players)) {
      return 'The seats are fixed at the pair’s first game and carried across games; nothing was written';
    }
    if (g.starter !== (stub.starter === 'w' ? 'b' : 'w')) {
      return 'The first leader flips from one game to the next; nothing was written';
    }
  }
  return null;
}

/** What a membership change would destroy in one game file — the
 *  facts behind the wipe warning (D2), read off an installed slot
 *  ({ state, record }, as getGroupGame returns) with no download.
 *  Null when the file holds nothing: pristine, already fresh, or
 *  unreadable (a frozen file's contents cannot be named, so they
 *  are not claimed). A live game or match outranks the tallies; a
 *  bare lastGame stub is what remains when neither stands. `won`
 *  carries each pair member's games-won count for the score line;
 *  `anyStats` says any tally in the file is non-zero. */
export function gameWipeFacts(game, slot) {
  const record = slot?.record;
  if (!record || (slot.state !== 'ok' && slot.state !== 'stale-pair')) return null;
  const anyNonZero = (stats, fields) => record.pair.some(mid => {
    const row = stats?.[mid];
    return !!row && fields.some(f => row[f] !== 0);
  });
  const anyStats = anyNonZero(record.stats, STAT_FIELDS[game])
    || (game === 'backgammon' && anyNonZero(record.matchStats, MATCH_STAT_FIELDS));
  const live = !!record.game
    || (game === 'backgammon' && !!record.match && !record.match.over);
  if (!live && !record.lastGame && !anyStats) return null;
  const won = {};
  for (const mid of record.pair) won[mid] = record.stats?.[mid]?.won || 0;
  return { live, stub: !!record.lastGame, anyStats, won, pair: [...record.pair] };
}

/**
 * Who may upload the next write to this record (the header's rule).
 * A record carrying a terminal chess game frees the slot: creating
 * the next game is either member's, tip-checked as always.
 * Backgammon's and tarot's finished games free the slot the same
 * way — but the merge accepts exactly one write there, the game's
 * own fold (foldBgRecord / foldTarotRecord), so 'either' settles
 * an unfolded finish without opening the slot to anything else:
 * a creation composed over an unfolded finish is refused, the
 * fold must land first.
 */
export function pendingActorOf(game, record, view) {
  if (!record || !Array.isArray(record.pair) || record.pair.length !== 2) return null;
  const live = record.game;
  if (!live) return 'either';
  if (game === 'chess') {
    return live.status === 'playing' && view ? live.players[view.turn] : 'either';
  }
  if (game === 'tarot') {
    return live.status === 'playing' && view && !view.over ? live.players[view.turn] : 'either';
  }
  // Backgammon: the match's players bind the sides; a pending cube
  // offer is the offeree's action, the roll/turn/double/concede the
  // side to move's. A game whose replay already ended stands
  // unfolded only until a client settles it — either member's,
  // through the fold the merge verifies.
  if (!view) return null;
  if (view.status === 'over') return 'either';
  const players = record.match?.players;
  if (!players) return null;
  return view.pendingOffer ? players[otherSide(view.turn)] : players[view.turn];
}

/** The games of one group whose pending actor is `myId` — the
 *  your-move derivation, reader-bound so every surface reads the
 *  one rule (the counts pass in js/groups.js, the three panes'
 *  switchers): an eligible pair (exactly two joined), a live
 *  game standing in an ok file, its pending actor the viewer.
 *  A game the viewer has hidden (the per-user visibility
 *  setting, js/games-visibility.js) is out of the derivation
 *  entirely — no chip, no badge, no title count: the exclusion
 *  lives here, in the shared rule, so every reader inherits it;
 *  the record defaults to the live one and tests bind their own. */
export function yourMoveGames(getGame, group, myId, visibility = gamesVisibility()) {
  if (!group || !myId || !getGame) return [];
  if (joinedPairOf(group).length !== 2) return [];
  const out = [];
  for (const game of GAME_NAMES) {
    if (!gameVisible(visibility, game)) continue;
    const s = getGame(group.id, game);
    if (s && s.state === 'ok' && s.record?.game && s.pendingActor === myId) out.push(game);
  }
  return out;
}

/** The game state one group entry carries, created lazily. Slots are
 *  keyed by file key: entry.games[extra_2] = { state, record, view,
 *  fingerprint } — the fingerprint naming the installed content only
 *  while the slot is frozen ('invalid'), null in every other state;
 *  entry.gamesPending[fileKey] stages one upload's record until its
 *  flush's merge has judged it. */
export function ensureGameState(entry) {
  if (!entry.games || typeof entry.games !== 'object') entry.games = {};
  if (!entry.gamesPending || typeof entry.gamesPending !== 'object') entry.gamesPending = {};
  return entry;
}

/**
 * Install a downloaded game file into an entry: classified against
 * the entry's current joined pair, the view computed only for a
 * record that is ours to play. Returns the classification.
 */
export function installGameFile(entry, game, raw) {
  ensureGameState(entry);
  const cls = classifyGameFile(game, raw, joinedPairOf(entry.group));
  entry.games[GAME_FILES[game]] = {
    state: cls.state, record: cls.record, view: cls.view, fingerprint: cls.fingerprint,
  };
  return cls;
}

/**
 * The engine. Host:
 *   entry(groupId)   the loaded group entry, or null
 *   me(groupId)      Promise<member|null> — my roster row
 *   myId(groupId)    my member id synchronously, or null
 *   flush(groupId, fileKey)  Promise — upload one game file NOW
 *                    (immediate, never debounced); omitted, the file
 *                    settles locally against the installed record
 *                    (demo) through the very same verify-and-append
 *   emit(event, detail)
 */
export function createGroupGames(host) {
  const emit = host.emit || (() => {});

  // The per-(group, file) upload queue: the tail promise of the
  // last transaction queued for the file, stored never-rejecting so
  // one call's failure frees the queue instead of poisoning it. See
  // uploadGroupGame.
  const _uploadTails = new Map();

  // The stale tips this engine has already tried to heal (below):
  // one attempt per observed stale record, so a file that stays
  // stale (the heal raced, the write failed) is not retried on
  // every poll that re-installs it — a new stale tip is a new
  // record and earns its own attempt.
  const _healAttempts = new Set();

  function entryOrThrow(groupId) {
    const e = host.entry(groupId);
    if (!e) throw gameError('game_group_not_loaded', `Group ${groupId} not loaded`);
    return ensureGameState(e);
  }

  function gameOrThrow(game) {
    if (!GAME_FILES[game]) throw gameError('game_unknown', `Unknown game: ${game}`);
    return GAME_FILES[game];
  }

  /** The installed slot for a game, the implied empty record when the
   *  file was never installed (a group loaded before games, or none). */
  function slotOf(entry, game) {
    const slot = entry.games[GAME_FILES[game]];
    if (slot) return slot;
    return {
      state: 'empty', record: emptyGameFile(game, joinedPairOf(entry.group)),
      view: null, fingerprint: null,
    };
  }

  /** The public read: the classification, the canonical record, the
   *  replayed view, the tip an upload must name as its base, who
   *  may write next, and — while the file stands frozen — the
   *  fingerprint of the damaged content a reset must name as its
   *  base alongside the tip. Null for a group this adapter has not
   *  loaded. */
  function getGroupGame(groupId, game) {
    gameOrThrow(game);
    const e = host.entry(groupId);
    if (!e) return null;
    ensureGameState(e);
    const slot = slotOf(e, game);
    return {
      game,
      fileKey: GAME_FILES[game],
      state: slot.state,
      record: slot.record,
      view: slot.view,
      tip: gameTipOf(game, slot.record),
      fingerprint: slot.fingerprint ?? null,
      pendingActor: (slot.state === 'ok' || slot.state === 'empty')
        ? pendingActorOf(game, slot.record, slot.view) : null,
    };
  }

  /** Install a record (already canonical) as the entry's game state,
   *  announcing a real change. Returns whether anything changed. */
  function installRecord(entry, groupId, game, record) {
    const fileKey = GAME_FILES[game];
    const before = entry.games[fileKey];
    const changed = !before
      || before.state !== 'ok'
      || JSON.stringify(before.record) !== JSON.stringify(record);
    entry.games[fileKey] = {
      state: 'ok', record, view: canonicalizeGameFile(game, record)?.view ?? null,
      fingerprint: null,
    };
    if (changed) emit('games-changed', { groupId, game });
    return changed;
  }

  /** Heal a stale-pair slot, if this client is one of the pair the
   *  roster has now: fire-and-forget the membership reset through
   *  the same verify-and-append every write takes (the merge's
   *  stale-pair carve-out), never a blind write. Silent on failure —
   *  a failed heal leaves the file stale, the pane renders the dead
   *  roster's file exactly as before, and the membership flows'
   *  own resets remain the primary path; this is the backstop for
   *  a wipe that never landed. One attempt per observed stale tip
   *  (see _healAttempts). A client outside the pair does not spend
   *  the attempt: the pair's own clients heal their file, and an
   *  identity that is not established yet must not burn the one
   *  shot either. */
  function maybeHealStalePair(groupId, game) {
    const e = host.entry(groupId);
    if (!e) return;
    ensureGameState(e);
    const slot = e.games[GAME_FILES[game]];
    if (!slot || slot.state !== 'stale-pair' || !slot.record) return;
    const pair = joinedPairOf(e.group);
    if (pair.length !== 2) return;
    const myId = host.myId ? host.myId(groupId) : null;
    if (!myId || !pair.includes(myId)) return;
    const tip = gameTipOf(game, slot.record);
    const signature = `${groupId}|${GAME_FILES[game]}|${tip.id}|${tip.length}|${tip.last}`;
    if (_healAttempts.has(signature)) return;
    _healAttempts.add(signature);
    uploadGroupGame(groupId, game, emptyGameFile(game, pair), { baseTip: tip })
      .catch(() => {});
  }

  /** Install a downloaded raw file, announcing a real change — the
   *  poll's path. Every parsed JSON value installs: classification
   *  is the only judge of shape, so a file replaced by a string or
   *  a number lands as 'invalid' exactly like a malformed object —
   *  refusing it here would leave the pane showing a game the file
   *  no longer holds, the frozen state unreachable. (Null keeps
   *  its standing meaning: nothing there — 'empty'.) Frozen and
   *  stale-pair installs announce too: the pane must learn its
   *  game became unreadable or another roster's, and one damaged
   *  record swapped for another announces through its fingerprint,
   *  the only part of it that changed. A stale-pair install also
   *  offers the file to the self-heal. */
  function installRemote(groupId, fileKey, data) {
    const e = host.entry(groupId);
    if (!e) return false;
    ensureGameState(e);
    const game = gameForFileKey(fileKey);
    if (!game) return false;
    const before = e.games[fileKey];
    const cls = installGameFile(e, game, data);
    const changed = !before || before.state !== cls.state
      || JSON.stringify(before.record) !== JSON.stringify(cls.record)
      || (before.fingerprint ?? null) !== cls.fingerprint;
    if (changed) emit('games-changed', { groupId, game });
    if (cls.state === 'stale-pair') maybeHealStalePair(groupId, game);
    return changed;
  }

  /** The load path's heal trigger: a group load installs its game
   *  files directly (normalizeEntry), and a stale file installed
   *  there has its version recorded as seen — the poll will not
   *  download it again, so installRemote alone would never offer
   *  it to the heal. The adapter calls this once per load; slots
   *  that are not stale cost a lookup each. */
  function noteLoaded(groupId) {
    for (const game of GAME_NAMES) maybeHealStalePair(groupId, game);
  }

  async function flush(groupId, fileKey) {
    if (host.flush) return host.flush(groupId, fileKey);
    // No transport (demo): the staged upload is judged against the
    // installed record by the same verify-and-append the Drive flush
    // runs against its fresh download, and settles where it stands.
    // A frozen slot's record is null — judging the implied empty
    // schema instead would wave a write past a file the Drive path
    // refuses — so the merge is handed the installed slot's own
    // classification, fingerprint included, as its fresh download.
    const spec = fileSpec(groupId, fileKey);
    const game = gameForFileKey(fileKey);
    const e = entryOrThrow(groupId);
    const slot = e.games[fileKey];
    const installed = slot?.record ?? emptyGameFile(game, joinedPairOf(e.group));
    const installedCls = slot?.state === 'invalid'
      ? { state: 'invalid', record: null, view: null, fingerprint: slot.fingerprint ?? null }
      : undefined;
    spec.install(spec.merge(spec.readLocal(), installed, installedCls), spec.readLocal());
  }

  /**
   * The transport-free half of one game file, in the shape
   * reconcileAndUploadGroupFile consumes. readLocal is the staged
   * upload while one is staged, else the installed record; merge is
   * verify-and-append (below); install lands the verified record.
   */
  function fileSpec(groupId, fileKey) {
    const e = entryOrThrow(groupId);
    const game = gameForFileKey(fileKey);
    return {
      // Every parsed value is usable here — the opposite of the
      // item files' shape check, and deliberately: this merge never
      // merges, it classifies and judges, so a download of any
      // shape (a record, the pristine array, a bare string where a
      // record should be) is safe to hand it — it lands as its
      // classification or not at all. Deferring a primitive as
      // unusable would strand it outside the judge's reach: the
      // frozen reset could never be verified against it.
      remoteUsable: () => true,
      readLocal: () => {
        ensureGameState(e);
        const pending = e.gamesPending[fileKey];
        if (pending) return pending.record;
        return slotOf(e, game).record;
      },
      // Verify-and-append: the fresh download is classified, and the
      // staged upload is judged against IT — never merged with it.
      // Every rejection installs the fresh file first, so the caller
      // (and the pane) always ends up holding what Drive holds.
      // remoteCls, when a caller passes it (the local settle judging
      // its own installed frozen slot), IS the remote's
      // classification — the settle holds no raw value to classify.
      merge: (local, remote, remoteCls) => {
        const pending = e.gamesPending[fileKey];
        const cls = remoteCls || classifyGameFile(game, remote, joinedPairOf(e.group));
        // Installing the judged download ahead of a refusal is how
        // the caller ends up holding what the file holds. A caller
        // that supplied the classification already holds exactly it
        // installed — and its `remote` is a stand-in record that
        // must never be installed over the frozen slot it stands
        // for. Only the invalid branch needs the distinction: every
        // other branch classified `remote` itself, so there the
        // download and the classification are the same content.
        const installJudged = () => { if (!remoteCls) installGameFile(e, game, remote); };
        if (cls.state === 'invalid') {
          // The one write an unreadable file accepts: a reset (D8) —
          // the staged record is exactly the fresh empty schema for
          // the current pair, tip-checked against the frozen file's
          // empty tip AND bound to its fingerprint: every damaged
          // record shares that tip, so the tip alone would let a
          // reset confirmed against one damaged file land over a
          // different one that replaced it meanwhile. A fingerprint
          // mismatch is a moved tip by another name — the reset
          // aborts game_tip_moved and the fresh damage is installed
          // to be seen, exactly like a moved tip. Either joined
          // member may reset (the upload itself already gates the
          // writer to one), and nothing readable is lost: an
          // invalid record holds nothing this app stands behind,
          // stats included.
          if (pending && isFreshReset(game, pending.record, joinedPairOf(e.group))
            && tipsEqual(pending.baseTip, gameTipOf(game, cls.record))) {
            if ((pending.baseFingerprint ?? null) !== cls.fingerprint) {
              installJudged();
              emit('games-changed', { groupId, game });
              throw gameError('game_tip_moved',
                'The damaged record changed since the reset was composed; nothing was written');
            }
            return pending.record;
          }
          installJudged();
          emit('games-changed', { groupId, game });
          throw gameError('game_invalid_remote',
            'The game record on Drive cannot be read; nothing was written');
        }
        if (cls.state === 'stale-pair') {
          // The membership carve-out: the one write a dead roster's
          // file accepts — the staged record is exactly the fresh
          // empty schema for the CURRENT pair, tip-checked against
          // the stale record's observed tip. The join completing, a
          // leaver's or remover's wipe racing a stale file, and a
          // client's self-heal all ride this path; anything else
          // against a stale file aborts like any foreign write, and
          // a reset composed against a tip the file has since left
          // (the new pair already healed or started) aborts with it.
          if (pending && isFreshReset(game, pending.record, joinedPairOf(e.group))
            && tipsEqual(pending.baseTip, gameTipOf(game, cls.record))) {
            return pending.record;
          }
          installGameFile(e, game, remote);
          emit('games-changed', { groupId, game });
          throw gameError('game_pair_mismatch',
            'The game record belongs to a previous roster; nothing was written');
        }
        if (!pending) {
          // A flush with nothing staged (never how uploads run —
          // they stage first): the fresh file is simply installed.
          installGameFile(e, game, remote);
          return cls.record;
        }
        if (!tipsEqual(gameTipOf(game, cls.record), pending.baseTip)) {
          installGameFile(e, game, remote);
          emit('games-changed', { groupId, game });
          throw gameError('game_tip_moved',
            'The game has moved on since this action was composed; nothing was written');
        }
        // A membership reset is not a move: the fresh empty schema
        // for the current pair, tip-checked just above, is accepted
        // from either member of the pair whatever the pending
        // action — the leaver wiping on their way out may not hold
        // the turn, and the wipe is the roster change's own write.
        // The turn gate below governs the game's actions, never
        // its dissolution.
        if (isFreshReset(game, pending.record, joinedPairOf(e.group))) {
          return pending.record;
        }
        if (game === 'backgammon' && cls.record.game && cls.view?.status === 'over') {
          // A finished game standing unfolded: the fold that
          // should have ridden its ending upload never landed (or
          // landed unfolded). pendingActorOf reads 'either' here,
          // but the one write the slot accepts is the game's own
          // fold, recomputed from the fresh download and compared
          // whole — the finisher's clock (the stub's ended_at) is
          // the only part taken from the staged record, since
          // either member's client may be the one settling. Any
          // other write over an unfolded finish — a creation that
          // would skip the score, a second game over the first —
          // is refused like a foreign turn, and the fold itself is
          // tip-bound above, so two clients settling the same
          // finish race to exactly one landing.
          const expected = foldBgRecord(cls.record, cls.view,
            pending.record?.lastGame?.ended_at ?? null);
          if (expected && JSON.stringify(expected) === JSON.stringify(pending.record)) {
            return pending.record;
          }
          installGameFile(e, game, remote);
          emit('games-changed', { groupId, game });
          throw gameError('game_not_your_turn',
            'A finished game can only be settled by its fold; nothing was written');
        }
        if (game === 'tarot' && cls.record.game
          && cls.record.game.status !== 'playing') {
          // A finished tarot game standing unfolded — played out
          // or conceded, its fold never landed (or landed
          // unfolded). pendingActorOf reads 'either' here, but
          // the one write the slot accepts is the game's own
          // fold, recomputed from the fresh download and compared
          // whole — the finisher's clock (the stub's ended_at) is
          // the only part taken from the staged record, since
          // either member's client may be the one settling. Any
          // other write over an unfolded finish is refused like a
          // foreign turn, and the fold itself is tip-bound above,
          // so two clients settling the same finish race to
          // exactly one landing.
          const expected = foldTarotRecord(cls.record, cls.view,
            pending.record?.lastGame?.ended_at ?? null);
          if (expected && JSON.stringify(expected) === JSON.stringify(pending.record)) {
            return pending.record;
          }
          installGameFile(e, game, remote);
          emit('games-changed', { groupId, game });
          throw gameError('game_not_your_turn',
            'A finished game can only be settled by its fold; nothing was written');
        }
        if (game === 'backgammon' && cls.record.match && !pending.record.match) {
          // A staged record that clears a standing match is an
          // abandonment or a forgery of one — the fresh-reset
          // shape was already accepted above, so what remains is
          // judged exactly: the match unfinished (a folded match
          // is history, not a match to abandon), the staged
          // record precisely the fresh one with match and game
          // nulled (stub and tallies byte-identical — an abandon
          // that also alters stats is refused with the rest),
          // and the writer holding the action: the pending actor
          // during a game (never the offerer while their offer
          // stands — the answer is the offeree's action — and
          // never under a standing offer at all: the offeree
          // answers first, exactly as a concession must wait for
          // the answer), either member between games, where the
          // slot reads 'either' as it does for a creation. An
          // unfolded finish never reaches this branch: the fold
          // gate above refuses anything but the fold over one.
          const actor = pendingActorOf(game, cls.record, cls.view);
          const actorHolds = actor === pending.writerId
            || (actor === 'either' && !cls.record.game);
          if (cls.record.match.over || cls.view?.pendingOffer || !actorHolds
            || !isBgAbandonOf(pending.record, cls.record)) {
            installGameFile(e, game, remote);
            emit('games-changed', { groupId, game });
            throw gameError('game_not_your_turn',
              'A match can only be cleared by its abandonment, on the holder of the action; nothing was written');
          }
          return pending.record;
        }
        if (game === 'backgammon') {
          // The transition judge (bgTransitionRefusal): the
          // gates above judged the reset, the settle and the
          // abandonment exactly; every other backgammon write
          // must be a legal continuation of the fresh record —
          // a creation, the next game, a new match, an appended
          // action, a combined roll-and-turn append, the
          // finisher's own fold — judged class by class
          // against what the fresh download stands at.
          // Canonical shape alone never sufficed: a record can
          // be canonical and still rewrite the match it claims
          // to continue. Chess does not pass through a judge;
          // its writes are the actor check's, as before.
          const refusal = bgTransitionRefusal(cls.record, pending.record, cls.view);
          if (refusal) {
            installGameFile(e, game, remote);
            emit('games-changed', { groupId, game });
            throw gameError('game_not_your_turn', refusal);
          }
        }
        if (game === 'tarot') {
          // The tarot transition judge (tarotTransitionRefusal),
          // the backgammon judge's twin: the gates above judged
          // the reset and the settle of an unfolded finish
          // exactly; every other tarot write must be a legal
          // continuation of the fresh record — a creation (the
          // seats fixed, the starter flipped), an appended card,
          // the finisher's own fold — judged class by class
          // against what the fresh download stands at.
          const refusal = tarotTransitionRefusal(cls.record, pending.record, cls.view);
          if (refusal) {
            installGameFile(e, game, remote);
            emit('games-changed', { groupId, game });
            throw gameError('game_not_your_turn', refusal);
          }
        }
        const actor = pendingActorOf(game, cls.record, cls.view);
        if (actor !== pending.writerId && actor !== 'either') {
          installGameFile(e, game, remote);
          emit('games-changed', { groupId, game });
          throw gameError('game_not_your_turn',
            'It is not your action to upload; nothing was written');
        }
        return pending.record;
      },
      install: (merged) => {
        delete e.gamesPending[fileKey];
        installRecord(e, groupId, game, merged);
      },
    };
  }

  /**
   * One upload transaction, run under the per-file queue (below):
   * stage the record the wrapper snapshotted at invocation into the
   * file's single staging slot, flush, and settle with this call's
   * own outcome. Never call it directly — the slot it stages into is
   * read by its flush at flush time, so two of these overlapping for
   * one file would let the second staging replace the first's record
   * before its flush reads it: the first caller would upload the
   * second's action and resolve for a record that never landed.
   */
  async function uploadGroupGameNow(groupId, game, record, opts = {}) {
    const fileKey = gameOrThrow(game);
    const e = entryOrThrow(groupId);
    const me = await host.me(groupId);
    if (!me) throw gameError('game_forbidden', 'Current group member not found');
    // A pending invitee holds Drive access and can read the records;
    // writing waits for the join that names them in the roster (the
    // messaging engine's posture, for the same reason).
    if (me.status && me.status !== 'joined') {
      throw gameError('game_forbidden', 'Join the group before writing to it');
    }
    e.gamesPending[fileKey] = {
      record, baseTip: opts.baseTip || null,
      baseFingerprint: opts.baseFingerprint ?? null, writerId: me.member_id,
    };
    try {
      await flush(groupId, fileKey);
    } catch (err) {
      if (err && typeof err === 'object' && !err.gameState) {
        err.gameState = getGroupGame(groupId, game);
      }
      throw err;
    } finally {
      // A landed flush consumed the staging in install; a rejected
      // one leaves it behind — either way nothing staged survives
      // the call, so a later flush can never carry a dead upload.
      if (e.gamesPending[fileKey]?.record === record) delete e.gamesPending[fileKey];
    }
    return getGroupGame(groupId, game);
  }

  /**
   * Upload one new record for a game: a creation, a move, a cube
   * answer, a concede — the caller composes the whole next record
   * (transcript extended, any fold already applied) and names the tip
   * it extends in opts.baseTip — and, for the one write a frozen
   * file accepts, the fingerprint of the damaged content it was
   * composed against in opts.baseFingerprint. Resolves with the
   * installed state;
   * rejects with a coded error (game_tip_moved | game_not_your_turn |
   * game_pair_mismatch | game_invalid_remote | game_invalid_local |
   * game_forbidden | game_group_not_loaded) carrying that state as
   * err.gameState.
   *
   * The record is snapshotted at invocation: canonicalization (which
   * rebuilds the record field by field, so nothing of the caller's
   * object is retained) and the local pair check run synchronously,
   * before the call takes its place in the queue — a malformed
   * composition or a foreign roster rejects at once, and a caller
   * editing its object while the call waits uploads the record as
   * invoked, never as mutated. The flush's verify-and-append remains
   * the only judge of the write itself.
   *
   * Calls serialize per (group, file): the transaction — stage,
   * flush — runs only once the previous call for the same file has
   * fully settled, so the staging slot a flush reads holds its own
   * call's record and each caller settles with its own outcome. A
   * call composed against the tip the call before it moved rejects
   * game_tip_moved, exactly as if the two had been made sequentially.
   * Different files queue independently and run in parallel.
   */
  async function uploadGroupGame(groupId, game, next, opts = {}) {
    const fileKey = gameOrThrow(game);
    const e = entryOrThrow(groupId);
    const c = canonicalizeGameFile(game, next);
    if (!c) {
      throw gameError('game_invalid_local',
        'The game record to upload is not valid', { gameState: getGroupGame(groupId, game) });
    }
    if (!samePair(c.record.pair, joinedPairOf(e.group))) {
      throw gameError('game_pair_mismatch',
        'The game record is stamped with a different roster than the group now has',
        { gameState: getGroupGame(groupId, game) });
    }
    const key = `${groupId}|${fileKey}`;
    const tail = _uploadTails.get(key) || Promise.resolve();
    const run = tail.then(() => uploadGroupGameNow(groupId, game, c.record, opts));
    // The stored tail never rejects: a failed transaction settles
    // its own promise and frees the queue for the next call. The
    // entry clears itself once it is the settled tail, so an idle
    // file keeps no chain behind.
    const stored = run.catch(() => {});
    _uploadTails.set(key, stored);
    stored.then(() => {
      if (_uploadTails.get(key) === stored) _uploadTails.delete(key);
    });
    return run;
  }

  return {
    getGroupGame, uploadGroupGame,
    // Adapter plumbing, not the interface: the file specs a transport
    // flushes through, the poll's install, the load path's heal
    // trigger, and the upload queue's depth (the suite's witness
    // that settled transactions leave no tail behind).
    fileSpec, installRemote, noteLoaded,
    queuedUploadCount: () => _uploadTails.size,
  };
}
