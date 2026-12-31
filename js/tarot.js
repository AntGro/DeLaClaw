// Tarot 1v1 — pure engine, no DOM (contract: sharing.md "Games").
//
// The dynamic is Antoine's own 1v1 tarot (github.com/AntGro/tarot),
// NOT the classic four-player game: that repo's shipped code has
// no bidding, no chien and no écart, and this engine implements
// the game the repo actually plays. The 78-card deck is dealt out
// entirely: each side gets seven face-down stacks of 7,6,5,4,3,2,1
// cards — only a stack's top card is face-up and available, even
// to its owner — plus a sorted hand of 11. Thirty-nine tricks
// follow, under the repo's play obligations, and every trick sheds
// exactly one point, so the two final scores always sum to 91.
//
// Cards are deck indices 0..77: 0 is the Excuse (the Fool), 1..21
// the trumps (1 is the Petit), 22..77 the four suits in the repo's
// order (spades, hearts, diamonds, clubs) × ranks 1..14
// (11 Valet, 12 Cavalier, 13 Dame, 14 Roi). Points follow the
// repo: Excuse 5; trumps 1 and 21 five, the rest 1; a suit card
// max(1, rank − 9). The deck totals 130 points; the three bouts
// (oudlers) are the Excuse, the Petit and trump 21.
//
// A game is stored as its transcript (see replayTarot): the deal
// seed, who leads first, and one character per played card —
// 78 characters for a full game. State is derived by replay,
// never stored.

export const TAROT_FOOL = 0;
export const TAROT_STACK_SIZES = [7, 6, 5, 4, 3, 2, 1];
export const TAROT_HAND_SIZE = 11;
export const TAROT_TRICKS = 39;

export function tarotCardKind(card) {
  if (card === TAROT_FOOL) return 'fool';
  if (card >= 1 && card <= 21) return 'trump';
  return 'suit';
}

/** Suit index 0..3 (spades, hearts, diamonds, clubs) of a suit card. */
export function tarotSuit(card) { return Math.floor((card - 22) / 14); }

/** Rank 1..14 of a suit card (11 Valet … 14 Roi). */
export function tarotRank(card) { return ((card - 22) % 14) + 1; }

export function tarotPoint(card) {
  if (card === TAROT_FOOL) return 5;
  if (card <= 21) return card === 1 || card === 21 ? 5 : 1;
  return Math.max(1, tarotRank(card) - 9);
}

export function tarotIsBout(card) {
  return card === TAROT_FOOL || card === 1 || card === 21;
}

/** The repo's hand order: Excuse first, trumps ascending, then
 *  the suits in their order, ranks ascending. Unique per card. */
export function tarotSortKey(card) {
  if (card === TAROT_FOOL) return -1;
  if (card <= 21) return card;
  return 100 + (tarotSuit(card) + 1) * 20 + tarotRank(card);
}

export function tarotDeck() {
  return Array.from({ length: 78 }, (_, i) => i);
}

/** mulberry32 — a small seeded PRNG, so deals are reproducible
 *  from the transcript's seed alone (tests script it directly). */
export function tarotRng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function tarotShuffle(rng) {
  const deck = tarotDeck();
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = deck[i]; deck[i] = deck[j]; deck[j] = tmp;
  }
  return deck;
}

/** The deal, in the repo's order: 'w' first, then 'b'; per side
 *  the seven stacks (sizes 7..1, the top of a stack is its LAST
 *  card) and then the hand of 11, sorted. All 78 cards are dealt;
 *  there is no talon. */
export function tarotDeal(seed) {
  const deck = tarotShuffle(tarotRng(seed));
  let p = 0;
  const dealSide = () => {
    const stacks = TAROT_STACK_SIZES.map(n => { const s = deck.slice(p, p + n); p += n; return s; });
    const hand = deck.slice(p, p + TAROT_HAND_SIZE);
    p += TAROT_HAND_SIZE;
    hand.sort((a, b) => tarotSortKey(a) - tarotSortKey(b));
    return { hand, stacks };
  };
  const w = dealSide();
  const b = dealSide();
  return { w, b };
}

export function newTarotState(seed, starter) {
  const deal = tarotDeal(seed);
  return {
    seed,
    starter,
    hand: { w: deal.w.hand, b: deal.b.hand },
    stacks: { w: deal.w.stacks, b: deal.b.stacks },
    taken: { w: { points: 0, bouts: 0 }, b: { points: 0, bouts: 0 } },
    trick: null, // { leader, lead, reply } while a trick is open
    turn: starter,
    tricks: 0,
    lastTrick: null, // { leader, lead, reply, winner }
    // A stack top played this trick exposes the card beneath it,
    // but that card flips face-up only when the trick resolves
    // (the repo's rule) — per side, the stack index or null.
    pendingReveal: { w: null, b: null },
    over: false,
    winner: null, // 'w' | 'b' | 'draw' once over
    matchPoints: 0, // signed, from 'w''s perspective, once over
  };
}

function cloneTarotState(s) {
  return {
    ...s,
    hand: { w: s.hand.w.slice(), b: s.hand.b.slice() },
    stacks: {
      w: s.stacks.w.map(st => st.slice()),
      b: s.stacks.b.map(st => st.slice()),
    },
    taken: { w: { ...s.taken.w }, b: { ...s.taken.b } },
    trick: s.trick ? { ...s.trick } : null,
    lastTrick: s.lastTrick ? { ...s.lastTrick } : null,
    pendingReveal: { ...s.pendingReveal },
  };
}

export function tarotCardsLeft(state, side) {
  return state.hand[side].length
    + state.stacks[side].reduce((n, st) => n + st.length, 0);
}

/** What a side can play from right now: every hand card plus each
 *  stack's top card. Cards buried in a stack are not available —
 *  not even their owner knows them. */
export function tarotAvailable(state, side) {
  const out = [];
  for (const card of state.hand[side]) out.push({ card, from: 'hand', stack: -1 });
  state.stacks[side].forEach((st, i) => {
    if (st.length) out.push({ card: st[st.length - 1], from: 'stack', stack: i });
  });
  return out;
}

/** The legal plays for the side to move, under the repo's
 *  obligations, computed over the AVAILABLE cards only:
 *  — leading, or answering a led Excuse: anything available;
 *  — a trump led: a higher trump if one is available (monter),
 *    else any trump, else anything;
 *  — a suit led: follow the suit if possible, else trump if
 *    possible, else anything.
 *  The Excuse is always playable, on top of any obligation. */
export function tarotLegalPlays(state, side) {
  if (state.over || state.turn !== side) return [];
  const avail = tarotAvailable(state, side);
  if (!state.trick) return avail;
  const led = state.trick.lead;
  if (led === TAROT_FOOL) return avail;
  const trumps = avail.filter(p => p.card >= 1 && p.card <= 21);
  let base;
  if (led <= 21) {
    const higher = trumps.filter(p => p.card > led);
    base = higher.length ? higher : trumps.length ? trumps : avail;
  } else {
    const suit = tarotSuit(led);
    const follow = avail.filter(p => p.card >= 22 && tarotSuit(p.card) === suit);
    base = follow.length ? follow : trumps.length ? trumps : avail;
  }
  const inBase = new Set(base.map(p => p.card));
  return base.concat(avail.filter(p => p.card === TAROT_FOOL && !inBase.has(p.card)));
}

/** Does the reply take the trick over the led card? The Excuse
 *  never takes a trick; anything takes it over a led Excuse. */
export function tarotReplyWins(led, reply) {
  if (reply === TAROT_FOOL) return false;
  if (led === TAROT_FOOL) return true;
  if (led <= 21) return reply >= 1 && reply <= 21 && reply > led;
  if (reply >= 1 && reply <= 21) return true;
  return reply >= 22 && tarotSuit(reply) === tarotSuit(led) && tarotRank(reply) > tarotRank(led);
}

/** Play one card (a member of tarotLegalPlays). The trick is NOT
 *  scored here — tarotResolveTrick does that once both cards are
 *  down, so the pane can hold the completed trick on the table
 *  for a beat before the score moves. */
export function tarotApplyPlay(state, play) {
  const side = state.turn;
  const s = cloneTarotState(state);
  if (play.from === 'hand') {
    const i = s.hand[side].indexOf(play.card);
    if (i < 0) return state;
    s.hand[side].splice(i, 1);
  } else {
    const st = s.stacks[side][play.stack];
    if (!st || st[st.length - 1] !== play.card) return state;
    st.pop();
    s.pendingReveal[side] = st.length ? play.stack : null;
  }
  if (!s.trick) s.trick = { leader: side, lead: play.card, reply: null };
  else s.trick.reply = play.card;
  s.turn = side === 'w' ? 'b' : 'w';
  return s;
}

/** The score a side needs, from the bouts IT captured: the
 *  repo's thresholds (3 bouts 36, 2 → 41, 1 → 51, 0 → 56). The
 *  two thresholds of a finished game always sum to 92 while the
 *  scores sum to 91, so exactly one side reaches its line. */
export function tarotThreshold(bouts) {
  return [56, 51, 41, 36][Math.min(Math.max(bouts, 0), 3)];
}

/** The end-of-game arithmetic, the repo's: exactly one side at
 *  or over its threshold → that side wins, by 10 plus its margin
 *  over the line; both or neither → the higher score wins, by 10
 *  plus the difference; level scores draw (arithmetically
 *  unreachable in a full game — the scores sum to 91, an odd
 *  number — but the branch is the repo's and stays). Match
 *  points are signed from 'w''s perspective. */
export function tarotGameResult(w, b) {
  const wThreshold = tarotThreshold(w.bouts);
  const bThreshold = tarotThreshold(b.bouts);
  const wIn = w.points >= wThreshold;
  const bIn = b.points >= bThreshold;
  let winner, matchPoints;
  if (wIn !== bIn) {
    winner = wIn ? 'w' : 'b';
    matchPoints = 10 + Math.max(0, (wIn ? w.points - wThreshold : b.points - bThreshold));
  } else if (w.points !== b.points) {
    winner = w.points > b.points ? 'w' : 'b';
    matchPoints = 10 + Math.abs(w.points - b.points);
  } else {
    winner = 'draw';
    matchPoints = 0;
  }
  if (winner === 'b') matchPoints = -matchPoints;
  return { winner, matchPoints, wThreshold, bThreshold };
}

/** Score a completed trick (both cards down) and hand the lead
 *  to its winner. The winner banks both cards' points minus one
 *  — every trick sheds exactly one point — and both cards'
 *  bouts. A trick involving the Excuse is special, as in the
 *  repo: the Excuse's owner keeps it (4 points and its bout) and
 *  the trick winner banks the OTHER card at full value; only on
 *  the very last trick of the game does the Excuse fall to the
 *  trick winner instead. */
export function tarotResolveTrick(state) {
  if (!state.trick || state.trick.reply === null) return state;
  const s = cloneTarotState(state);
  const { leader, lead, reply } = s.trick;
  const other = leader === 'w' ? 'b' : 'w';
  const winner = tarotReplyWins(lead, reply) ? other : leader;
  const bank = (side, card) => {
    s.taken[side].points += tarotPoint(card);
    if (tarotIsBout(card)) s.taken[side].bouts += 1;
  };
  if (lead === TAROT_FOOL || reply === TAROT_FOOL) {
    const foolOwner = lead === TAROT_FOOL ? leader : other;
    const otherCard = lead === TAROT_FOOL ? reply : lead;
    const lastCard = tarotCardsLeft(s, 'w') === 0 && tarotCardsLeft(s, 'b') === 0;
    if (lastCard) {
      s.taken[winner].points += 4;
      s.taken[winner].bouts += 1;
    } else {
      s.taken[foolOwner].points += 4;
      s.taken[foolOwner].bouts += 1;
    }
    bank(winner, otherCard);
  } else {
    s.taken[winner].points += tarotPoint(lead) + tarotPoint(reply) - 1;
    if (tarotIsBout(lead)) s.taken[winner].bouts += 1;
    if (tarotIsBout(reply)) s.taken[winner].bouts += 1;
  }
  s.lastTrick = { leader, lead, reply, winner };
  s.trick = null;
  s.tricks += 1;
  s.pendingReveal = { w: null, b: null };
  s.turn = winner;
  if (tarotCardsLeft(s, 'w') === 0 && tarotCardsLeft(s, 'b') === 0) {
    s.over = true;
    const r = tarotGameResult(s.taken.w, s.taken.b);
    s.winner = r.winner;
    s.matchPoints = r.matchPoints;
  }
  return s;
}

// ── Transcript ─────────────────────────────────────────────────
// One character per played card, from a 78-character JSON-safe
// alphabet indexed by deck index. A full game is 78 characters
// plus the seed and the starter — about 200 bytes stored.

const TAROT_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ!#$%&*+-.:;<=>@^';

export function tarotEncodeCard(card) { return TAROT_ALPHABET[card]; }

export function tarotDecodeChar(ch) {
  const i = TAROT_ALPHABET.indexOf(ch);
  return i >= 0 && i < 78 ? i : -1;
}

export function tarotPlaysValid(plays) {
  if (typeof plays !== 'string' || plays.length > 78) return false;
  for (const ch of plays) if (tarotDecodeChar(ch) < 0) return false;
  return true;
}

/** Replay a stored record { seed, starter, plays } into the
 *  position it encodes — every play re-checked against the legal
 *  surface, tricks resolved as they complete. A malformed record
 *  (bad seed, an illegal or unplayable card) returns null: the
 *  pane degrades to a fresh game, never a crash. */
export function replayTarot(record) {
  if (!record || typeof record !== 'object') return null;
  if (!Number.isInteger(record.seed)) return null;
  if (record.starter !== 'w' && record.starter !== 'b') return null;
  if (!tarotPlaysValid(record.plays)) return null;
  let s = newTarotState(record.seed, record.starter);
  for (const ch of record.plays) {
    if (s.over) return null;
    const card = tarotDecodeChar(ch);
    const play = tarotLegalPlays(s, s.turn).find(p => p.card === card);
    if (!play) return null;
    s = tarotApplyPlay(s, play);
    if (s.trick && s.trick.reply !== null) s = tarotResolveTrick(s);
  }
  return s;
}

// ── Clawderlos ─────────────────────────────────────────────────
// Three levels over the same legal surface the player is offered.
// Easy sheds its cheapest card and takes one play in three at
// random. Normal plays the repo's strategy refined: the cheapest
// winning card (a winning card of the led suit before a trump is
// spent), the cheapest discard that is not a bout. Hard adds
// memory and judgement: it knows every played card, every face-up
// top and its own hand (tarotCardLocated), refuses to burn a high
// trump on a cheap trick, sheds an equal-value stack top before
// a hand card, and in the last six tricks values each lead by
// the trick it produces (a bout counted at 8 points) against
// the worst reply the leader can account for from what it can
// know — the opponent's face-up tops plus every unseen card
// some consistent hidden hand makes legal; the opponent's real
// hand is never read (tarotModelReplies).

function byPointThenKey(a, b) {
  return tarotPoint(a.card) - tarotPoint(b.card) || tarotSortKey(a.card) - tarotSortKey(b.card);
}

function pickDiscard(legal, hard) {
  const nonBouts = legal.filter(p => !tarotIsBout(p.card));
  const pool = nonBouts.length ? nonBouts : legal.slice();
  // Hard sheds an equal-value stack top before a hand card of
  // the same points: turning a new card up is free information.
  pool.sort((a, b) => tarotPoint(a.card) - tarotPoint(b.card)
    || (hard ? (a.from === 'stack' ? 0 : 1) - (b.from === 'stack' ? 0 : 1) : 0)
    || tarotSortKey(a.card) - tarotSortKey(b.card));
  return pool[0];
}

function normalLead(avail) {
  const suits = avail.filter(p => p.card >= 22);
  if (suits.length) {
    const bySuit = new Map();
    for (const p of suits) {
      const s = tarotSuit(p.card);
      if (!bySuit.has(s)) bySuit.set(s, []);
      bySuit.get(s).push(p);
    }
    let best = null;
    for (const list of bySuit.values()) {
      const top = list.reduce((m, p) => (tarotRank(p.card) > tarotRank(m.card) ? p : m));
      if (!best || list.length > best.list.length
        || (list.length === best.list.length && tarotRank(top.card) > tarotRank(best.top.card))) {
        best = { list, top };
      }
    }
    return best.top;
  }
  const trumps = avail.filter(p => p.card >= 1 && p.card <= 21).sort((a, b) => b.card - a.card);
  if (trumps.length) return trumps.find(p => p.card !== 21) || trumps[0];
  return avail[0]; // only the Excuse is left
}

/** Is this card accounted for, from `side`'s seat? Played cards
 *  and face-up tops are public, its own hand is known; the
 *  opponent's hand and the buried stack cards are not. */
export function tarotCardLocated(state, side, card) {
  if (state.hand[side].includes(card)) return true;
  let inPlay = false;
  for (const s of ['w', 'b']) {
    if (state.hand[s].includes(card)) inPlay = true;
    for (const st of state.stacks[s]) {
      if (st.includes(card)) {
        inPlay = true;
        if (st[st.length - 1] === card) return true;
      }
    }
  }
  return !inPlay;
}

/** The trick's swing from `side`'s seat if this play is made:
 *  points banked, a bout counted at 8, net of the opponent's. */
function trickSwing(before, after, side) {
  const other = side === 'w' ? 'b' : 'w';
  const d = (t) => (after.taken[t].points - before.taken[t].points)
    + 8 * (after.taken[t].bouts - before.taken[t].bouts);
  return d(side) - d(other);
}

/** The replies Hard prices against a card `side` has just led
 *  (state: the trick open, the opponent to move), built ONLY
 *  from what the leader can know — tarotCardLocated from its
 *  seat. The set is the opponent's face-up stack tops (genuinely
 *  available, genuinely known) plus hypothetical hand cards
 *  drawn from the unseen pool: the cards no seat-side knowledge
 *  accounts for, i.e. the opponent's hand cards and the buried
 *  stack cards, indistinguishable from this seat. The opponent's
 *  real hand is never read.
 *
 *  A candidate is a PLAUSIBLE reply when some hidden hand
 *  consistent with that knowledge makes it legal: a hand of the
 *  opponent's actual hand size (a public count), drawn from the
 *  unseen pool and holding the candidate when the candidate is
 *  itself unseen, under which the play satisfies the obligations
 *  (follow the led suit, trump when void, monter on a trump
 *  lead) judged over that hand plus the opponent's real stack
 *  tops. Legality under a hypothesis turns only on which
 *  categories stand available — a higher trump than the led
 *  one, any trump, a card of the led suit — so plausibility is
 *  decided by categories: what the tops already fix, and whether
 *  a hand of the required size can be drawn from the pool
 *  avoiding the category the candidate needs absent (the
 *  candidate never belongs to that category, so it counts
 *  toward its own hand). Every plausible candidate is returned —
 *  the walk never stops at the first illegal one.
 *
 *  Stack plays apply to `state` itself; an unseen candidate is
 *  returned as a hand play flagged `unseen`, and applies to the
 *  hypothesis state tarotHypothesisState builds for it — the
 *  card moved out of its true hidden place into the opponent's
 *  hand, never a copy laid over the real state. */
export function tarotModelReplies(state, side) {
  const other = side === 'w' ? 'b' : 'w';
  if (!state.trick || state.trick.reply !== null || state.turn !== other) return [];
  const led = state.trick.lead;
  const handSize = state.hand[other].length;
  const tops = [];
  state.stacks[other].forEach((st, i) => {
    if (st.length) tops.push({ card: st[st.length - 1], from: 'stack', stack: i });
  });
  const pool = tarotDeck().filter(c => !tarotCardLocated(state, side, c));
  const isTrump = c => c >= 1 && c <= 21;
  const topHas = pred => tops.some(p => pred(p.card));
  // A hand of handSize cards avoiding `avoid` can be drawn from
  // the pool iff enough pool cards stand outside the category.
  const canAvoid = avoid => pool.reduce((n, c) => n + (avoid(c) ? 0 : 1), 0) >= handSize;
  const plausible = (card, isTop) => {
    if (!isTop && handSize === 0) return false; // no hand to hide in
    if (card === TAROT_FOOL || led === TAROT_FOOL) return true;
    if (led <= 21) {
      // A trump was led: monter — a higher trump answers freely;
      // a lower one only when no higher trump stands available;
      // a plain card only when no trump stands available at all.
      if (isTrump(card)) {
        if (card > led) return true;
        return !topHas(c => isTrump(c) && c > led) && canAvoid(c => isTrump(c) && c > led);
      }
      return !topHas(isTrump) && canAvoid(isTrump);
    }
    // A suit was led: following answers freely; a trump only
    // when the led suit stands unavailable; anything else only
    // when neither the suit nor a trump stands available.
    const suit = tarotSuit(led);
    const follows = c => c >= 22 && tarotSuit(c) === suit;
    if (follows(card)) return true;
    if (isTrump(card)) return !topHas(follows) && canAvoid(follows);
    return !topHas(c => follows(c) || isTrump(c)) && canAvoid(c => follows(c) || isTrump(c));
  };
  const out = [];
  for (const p of tops) if (plausible(p.card, true)) out.push(p);
  for (const card of pool) {
    if (plausible(card, false)) out.push({ card, from: 'hand', stack: -1, unseen: true });
  }
  return out;
}

/** The state an unseen modelled reply is priced on: a copy of
 *  `state` in which the candidate has been MOVED from its true
 *  hidden location into the opponent's hand — never a second
 *  copy of it. The candidate stands in exactly one hidden
 *  place: the opponent's hand itself (the hypothesis is then
 *  the state as it stands), or a buried slot of either side's
 *  stacks — the leader's own buried cards are as unknown to it
 *  as the opponent's, so both stacks are searched. The move
 *  relocates the card, so the hypothesis holds exactly the
 *  state's cards — the total never changes — and when the
 *  reply is played from the hand, the opponent's cards-left
 *  count drops by one like any real play. That count is
 *  load-bearing —
 *  tarotResolveTrick reads it to tell the last trick, where
 *  the Excuse changes hands — so a copied-in candidate (its
 *  true place keeping it too) would leave the modelled
 *  opponent still holding the card it just played, and a
 *  genuinely final trick would not read as final. Works on a
 *  clone; the real state is never mutated. A stack play, or
 *  any located reply, prices on `state` itself. */
export function tarotHypothesisState(state, reply) {
  if (!reply.unseen) return state;
  const other = state.turn;
  const s = cloneTarotState(state);
  const card = reply.card;
  if (s.hand[other].includes(card)) return s;
  for (const sd of ['w', 'b']) {
    for (const st of s.stacks[sd]) {
      const i = st.indexOf(card);
      if (i >= 0) {
        st.splice(i, 1);
        s.hand[other].push(card);
        return s;
      }
    }
  }
  return s;
}

function lookaheadPlay(state, side, legal) {
  let best = null;
  let bestVal = -Infinity;
  for (const play of legal) {
    const s1 = tarotApplyPlay(state, play);
    let val;
    if (s1.trick && s1.trick.reply !== null) {
      val = trickSwing(state, tarotResolveTrick(s1), side);
    } else {
      // We led. The opponent answers with the reply that hurts
      // most — over the replies the leader can account for
      // (tarotModelReplies): their face-up tops, and the unseen
      // cards some consistent hidden hand makes legal. An
      // unseen reply is priced on its hypothesis state — the
      // card moved into the opponent's hand — never on the
      // opponent's real hand.
      let worst = Infinity;
      for (const reply of tarotModelReplies(s1, side)) {
        const st = tarotHypothesisState(s1, reply);
        const swing = trickSwing(state, tarotResolveTrick(tarotApplyPlay(st, reply)), side);
        if (swing < worst) worst = swing;
      }
      val = worst === Infinity ? 0 : worst;
    }
    if (val > bestVal) { bestVal = val; best = play; }
  }
  return best;
}

export function tarotBotPlay(state, side, level, rng = Math.random) {
  const legal = tarotLegalPlays(state, side);
  if (!legal.length) return null;
  if (level <= 1) {
    if (rng() < 0.3) return legal[Math.floor(rng() * legal.length)];
    return legal.slice().sort(byPointThenKey)[0];
  }
  const hard = level >= 3;
  if (hard && tarotCardsLeft(state, side) <= 6) {
    const best = lookaheadPlay(state, side, legal);
    if (best) return best;
  }
  if (!state.trick) return normalLead(legal);
  const led = state.trick.lead;
  if (led === TAROT_FOOL) {
    // A led Excuse hands the trick to the reply: bank the
    // richest card available (its points and bout are safe).
    const nonFool = legal.filter(p => p.card !== TAROT_FOOL);
    if (!nonFool.length) return legal[0];
    return nonFool.sort((a, b) => tarotPoint(b.card) - tarotPoint(a.card)
      || tarotSortKey(b.card) - tarotSortKey(a.card))[0];
  }
  const winners = legal.filter(p => tarotReplyWins(led, p.card));
  if (winners.length) {
    const suitWinners = winners.filter(p => p.card >= 22);
    const pick = suitWinners.length
      ? suitWinners.sort((a, b) => tarotRank(a.card) - tarotRank(b.card))[0]
      : winners.sort((a, b) => a.card - b.card)[0];
    // Hard keeps a high trump back from a cheap trick: the led
    // card is worth little, is no bout, and the game is young.
    if (hard && pick.card >= 17 && pick.card <= 21 && tarotPoint(led) <= 2
      && !tarotIsBout(led) && tarotCardsLeft(state, side) > 6) {
      return pickDiscard(legal, true);
    }
    return pick;
  }
  return pickDiscard(legal, hard);
}
