// ===================================================================
// GROUP TAROT — tarot in a real two-member group
// ===================================================================
// The multiplayer twin of the solo tarot pane (js/games.js), on
// the group-games engine (js/group-games.js): the game record
// lives in the group's extra_4 file, its transcript (seed +
// starter + one character per card played) is the state, and
// every card is one verify-and-append upload. Group chess
// (js/group-chess.js) is the structural template — this module
// renders the pane body groupGamesHtml dispatches to, and owns
// the tarot interaction state the same way.
//
// The table is composed in DISPLAY space: the viewer's side is
// always 'w' at the bottom, the solo renderer's convention, so
// the shared renderer (tarotBoardSvgFor) and its geometry carry
// over unchanged — the display view is the replay with the two
// sides swapped for a 'b' viewer, and a card's identity never
// changes under the swap, so a card tapped on the display table
// is the card the transcript records. What the viewer sees is
// what their seat shows: their own hand face-up, the opponent's
// hand as backs, both stack tops face-up (a stack's buried
// cards are hidden even from their owner). The deal derives
// from the seed in the shared file, so a member reading the
// file could derive the hidden cards — the UI never renders
// them (D7): the turn gate is a coordination protocol between
// honest clients, not secrecy, and no commit-reveal or mental
// poker is built.
//
// The pair's seats are fixed at their first game (D3): the
// record's players are set at the first creation and carried
// across games; what flips is the starter, which the record
// carries per game. The card that ends a game folds it in the
// same upload (foldTarotRecord): tallies move exactly once and
// the whole transcript drops to the lastGame stub, whose replay
// the between-games pane holds the final table from — and
// proves, canonicalization recomputing the stub's winner and
// stake from it. A concession names its conceder and carries
// the stake the replayed tallies recompute (§3.7) — the group
// record proves the number, where solo's rests on its word.
//
// No bot, no difficulty, no solo blob: both sides are human.
// Demo stays out (D5) — this pane is the real-group one,
// reached only through the sharing adapter's group games.
// ===================================================================

import state from './state.js';
import { esc, showToast, showConfirmAction } from './utils.js';
import { t } from './i18n.js';
import { lucideIcon } from './icons.js';
import {
  replayTarot, tarotLegalPlays, tarotEncodeCard, tarotThreshold, TAROT_TRICKS,
} from './tarot.js';
import {
  tarotBoardSvgFor, tarotCellGrid, nextTarotFocus, tarotAnimSource, segBtn,
  switchBadgeHtml, boardFocusRestore,
} from './games.js';
import { emptyGameFile, joinedPairOf, pendingActorOf, foldTarotRecord, yourMoveGames } from './group-games.js';
import { visibleGameKeys } from './games-visibility.js';
import { avatarDot, memberLabel } from './sharing-ui.js';

// ── Session state ───────────────────────────────────────────────
// Interaction state only — the record lives in the adapter and
// is re-read on every render, so a remote install is picked up
// by the next repaint with nothing to reconcile here.

let _ctx = null;          // { groupId, memberId } — the open pane's group and viewer
let _focusKey = null;     // the roving-tabindex cell key (display space)
let _anim = null;         // { card, dx, dy } — the glide of my card just played
let _sending = null;      // { record } — the optimistic record while its upload flies
let _failed = null;       // { record, baseTip } — a failed upload, kept for its retry
const _pendingUploads = new Set(); // group ids with an upload in flight (the guard)
const _settleAttempts = new Set(); // tips of unfolded finishes this client already tried to settle

/** Name the pane's group and viewer (called from group-chess's
 *  context setter). A new group resets the interaction state —
 *  a focus position held against another group's table must
 *  never survive into this one. */
export function setGroupTarotContext(groupId, member) {
  if (_ctx?.groupId !== groupId) {
    _focusKey = null; _anim = null; _sending = null; _failed = null;
    _settleAttempts.clear();
  }
  _ctx = { groupId, memberId: member?.member_id || null };
}

/** A game switch drops the tarot interaction state, as the
 *  sibling panes drop theirs. */
export function resetGroupTarotInteraction() {
  _focusKey = null; _anim = null;
}

// ── Reads ───────────────────────────────────────────────────────

function _group() {
  if (!_ctx || !state.sharing?.getAllGroups) return null;
  return state.sharing.getAllGroups().find(g => g.id === _ctx.groupId) || null;
}

function _tarotState() {
  if (!_ctx || !state.sharing?.getGroupGame) return null;
  return state.sharing.getGroupGame(_ctx.groupId, 'tarot');
}

function _pair(group) { return joinedPairOf(group); }

function _opponentId(group) {
  return _pair(group).find(id => id !== _ctx?.memberId) || null;
}

function _memberName(group, memberId) {
  const row = group?.members?.find(m => m.member_id === memberId) || null;
  return row ? memberLabel(row) : t('groups.routing_former_member');
}

/** My side ('w' | 'b') in a players map, or null without one. */
function _mySide(players) {
  if (!players) return null;
  return players.w === _ctx?.memberId ? 'w' : 'b';
}

/** The state the pane paints: while an upload flies, the table
 *  shows the optimistic record (the card is already played
 *  locally); the installed state returns the moment it settles. */
function _displayState() {
  const s = _tarotState();
  if (!s) return null;
  if (!_sending) return s;
  const record = _sending.record;
  const view = record.game
    ? replayTarot(record.game)
    : record.lastGame?.plays !== undefined && record.lastGame?.seed !== undefined
      ? replayTarot(record.lastGame)
      : null;
  return { ...s, record, view, pendingActor: pendingActorOf('tarot', record, view) };
}

// ── Display space ───────────────────────────────────────────────
// The replay as the viewer reads it: for a 'b' viewer the two
// sides swap — hands, stacks, taken tallies, the trick's leader,
// the turn — so 'w' is always the viewer at the bottom and the
// shared renderer needs no second orientation. Card identities
// are untouched by the swap; only seats move.

const _flip = (side) => (side === 'w' ? 'b' : side === 'b' ? 'w' : side);

/** The display-space view of a replay, exported for the suite:
 *  the swap the pane paints, pinned where it is composed. */
export function groupTarotDisplayView(view, mySide) {
  if (!view || mySide === 'w') return view;
  return {
    ...view,
    starter: _flip(view.starter),
    hand: { w: view.hand.b, b: view.hand.w },
    stacks: { w: view.stacks.b, b: view.stacks.w },
    taken: { w: view.taken.b, b: view.taken.w },
    trick: view.trick ? { ...view.trick, leader: _flip(view.trick.leader) } : null,
    lastTrick: view.lastTrick
      ? { ...view.lastTrick, leader: _flip(view.lastTrick.leader), winner: _flip(view.lastTrick.winner) }
      : null,
    pendingReveal: { w: view.pendingReveal.b, b: view.pendingReveal.w },
    turn: _flip(view.turn),
    winner: view.winner ? _flip(view.winner) : view.winner,
  };
}

/** The view the pane paints for a record: the live game's
 *  replay, or — between games — the retained stub's, in the
 *  viewer's orientation either way. Null when the record holds
 *  no replayable game (nothing played yet, a pre-retention
 *  stub). */
function _paintView(record, liveView) {
  if (record.game) {
    return liveView
      ? { view: groupTarotDisplayView(liveView, _mySide(record.game.players)), stub: false }
      : null;
  }
  const stub = record.lastGame;
  if (stub?.plays !== undefined && stub?.seed !== undefined && stub.players) {
    const view = replayTarot(stub);
    if (view) return { view: groupTarotDisplayView(view, _mySide(stub.players)), stub: true };
  }
  return null;
}

function _effectiveFocusKey(view) {
  const cells = tarotCellGrid(view);
  if (!cells.length) return null;
  if (cells.some(c => c.key === _focusKey)) return _focusKey;
  return (cells.find(c => c.row === 1) || cells[0]).key;
}

function _reducedMotion() {
  return typeof window !== 'undefined' && !!window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// ── Uploads ─────────────────────────────────────────────────────
// One commit unit per upload, composed whole from the installed
// record and judged by the engine's verify-and-append. The
// table shows the card at once (the optimistic record); the
// installed state replaces it when the upload settles.

async function _upload(nextRecord, baseTip, opts = {}) {
  const groupId = _ctx?.groupId;
  if (!groupId || _pendingUploads.has(groupId)) return;
  _pendingUploads.add(groupId);
  _sending = { record: nextRecord };
  _failed = null;
  _paintTarotNow();
  try {
    await state.sharing.uploadGroupGame(groupId, 'tarot', nextRecord, { baseTip });
  } catch (err) {
    if (err?.code === 'game_tip_moved') {
      // The opponent played first: my card was never validated
      // and the installed table is already theirs — say so,
      // repaint.
      if (!opts.quiet) showToast(t('groups.games_moved_on'), 'error');
    } else if (err?.code === 'game_not_your_turn' || err?.code === 'game_pair_mismatch'
      || err?.code === 'game_invalid_remote' || err?.code === 'game_invalid_local'
      || err?.code === 'game_forbidden') {
      showToast(t('toast.update_failed'), 'error');
    } else {
      // A transport failure: the card was never validated, so
      // it stays composed and offered again — the retry re-runs
      // the whole verify-and-append against whatever the file
      // holds.
      _failed = { record: nextRecord, baseTip };
      showToast(t('groups.games_move_failed'), 'error');
    }
  } finally {
    _sending = null;
    _anim = null;
    _pendingUploads.delete(groupId);
    _paintTarotNow();
  }
}

/** Surface an action that could not be applied to the record
 *  it was composed against — a replay or fold failure, which is
 *  a bug, never a state — the way a failed upload surfaces: the
 *  failed bar over the standing record, the attempted record
 *  kept for its retry (canonicalization refuses it, honestly)
 *  instead of the card vanishing without a word. */
function _failLocally(s, record) {
  _failed = { record, baseTip: s.tip };
  showToast(t('groups.games_move_failed'), 'error');
  _paintTarotNow();
}

/** Play one card: the character joins the transcript, and a
 *  card that ends the game folds it in the same upload. */
function _playCard(s, play) {
  const game = s.record.game;
  const plays = game.plays + tarotEncodeCard(play.card);
  const raw = { ...s.record, game: { ...game, plays } };
  const view = replayTarot(raw.game);
  if (!view) { _failLocally(s, raw); return; }
  const next = view.over
    ? foldTarotRecord({ ...raw, game: { ...raw.game, status: 'over', matchPoints: view.matchPoints } },
      view, new Date().toISOString())
    : raw;
  if (!next) { _failLocally(s, raw); return; }
  _upload(next, s.tip);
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
  const folded = foldTarotRecord(s.record, s.view, new Date().toISOString());
  if (folded) _upload(folded, s.tip, { quiet: true });
}

// ── Result classification ───────────────────────────────────────

/** The result banner's kind for the viewer: 'win' | 'loss' |
 *  'draw' once a game is over — from the terminal game still in
 *  the slot, or from the lastGame stub once the transcript has
 *  dropped — else null. A pure function of the record and the
 *  viewer's member id, the multiplayer twin of tarotResultKind. */
export function groupTarotResultKind(record, myId) {
  const g = record?.game;
  if (g && g.status !== 'playing') {
    if (g.status === 'conceded') {
      const winner = g.players[g.conceded_by === 'w' ? 'b' : 'w'];
      return winner === myId ? 'win' : 'loss';
    }
    return null; // a played-out finish reads off its replay, not the record
  }
  const stub = record?.lastGame;
  if (!g && stub) {
    return stub.winner === 'draw' ? 'draw' : stub.winner === myId ? 'win' : 'loss';
  }
  return null;
}

/** The stake a concession by `side` awards right now, from the
 *  replayed tallies: 10 plus the winner's margin over their own
 *  threshold, floored at 10 — the formula the record's stake is
 *  recomputed against (§3.7), stated live in the confirm. */
function _concedeStake(view, concederSide) {
  const winner = concederSide === 'w' ? 'b' : 'w';
  const taken = view.taken[winner];
  return 10 + Math.max(0, taken.points - tarotThreshold(taken.bouts));
}

function _resultText(record, pv, group) {
  const me = _ctx.memberId;
  const oppName = _memberName(group, _opponentId(group));
  const dv = pv?.view;
  const g = record?.game;
  // A concession still standing in the slot (its settle in
  // flight): the record names the conceder and the stake.
  if (g && g.status === 'conceded') {
    const stake = Math.abs(g.matchPoints);
    return g.players[g.conceded_by === 'w' ? 'b' : 'w'] === me
      ? t('groups.games_tarot_they_conceded', oppName, stake)
      : t('games.tarot_conceded', oppName, stake);
  }
  const stub = record?.lastGame;
  if (!g && stub && dv) {
    if (stub.conceded_by) {
      const stake = Math.abs(stub.matchPoints);
      return stub.winner === me
        ? t('groups.games_tarot_they_conceded', oppName, stake)
        : t('games.tarot_conceded', oppName, stake);
    }
    if (stub.winner === 'draw') return t('games.tarot_draw', dv.taken.w.points);
    return stub.winner === me
      ? t('games.tarot_won', dv.taken.w.points, dv.taken.b.points)
      : t('games.tarot_lost', oppName, dv.taken.b.points, dv.taken.w.points);
  }
  return '';
}

// ── Rendering ───────────────────────────────────────────────────

/** The pane's switcher, mirroring group-chess's — the panes
 *  share the section, and whichever game is active paints it
 *  identically (tarot the current game here), pending-turn
 *  badges included. */
function _switcherHtml() {
  const group = _group();
  const mine = group && _ctx?.memberId
    ? yourMoveGames((groupId, game) => state.sharing?.getGroupGame?.(groupId, game), group, _ctx.memberId) : [];
  return `<div class="page-filters chess-seg games-switch" role="group" aria-label="${esc(t('games.switch_label'))}">${visibleGameKeys().map(name =>
    segBtn('group-games-switch', 'game', name, name === 'tarot', t(`games.${name}`),
      switchBadgeHtml(mine.includes(name) && name !== 'tarot'))).join('')}</div>`;
}

function _frozenHtml() {
  return `<div class="page-empty-state">
    <div class="empty-icon">${lucideIcon('alert-triangle', 48, 'var(--muted)')}</div>
    <h3>${esc(t('groups.games_unreadable_title'))}</h3>
    <p>${esc(t('groups.games_unreadable_body'))}</p>
    <button type="button" class="btn" data-action="group-tarot-reset"${_pendingUploads.has(_ctx.groupId) ? ' disabled' : ''}>${lucideIcon('rotate-ccw', 14, 'currentColor')} ${esc(t('groups.games_reset'))}</button>
  </div>`;
}

function _playerCardHtml(group, memberId) {
  const row = group.members?.find(m => m.member_id === memberId) || null;
  const mine = memberId === _ctx.memberId;
  const avatar = row
    ? avatarDot(row, 36)
    : `<span class="sharing-avatar chess-you-avatar" style="width:36px;height:36px">${lucideIcon('user', 20, 'currentColor')}</span>`;
  const name = mine ? t('games.you') : _memberName(group, memberId);
  return `<div class="chess-player-card">
    ${avatar}
    <div class="chess-player-main">
      <span class="chess-player-name">${esc(name)}</span>
    </div>
  </div>`;
}

function _statsHtml(record, group) {
  const rows = [];
  for (const mid of record.pair) {
    const s = record.stats?.[mid];
    if (!s || !s.played) continue;
    const name = mid === _ctx.memberId ? t('games.you') : _memberName(group, mid);
    rows.push(`<p class="chess-stats-line">${esc(t('groups.games_tarot_stats_line', name, s.played, s.won, s.lost, s.drawn, s.points))}</p>`);
  }
  if (!rows.length) return '';
  return `<div class="chess-stats">
    <h4 class="chess-stats-title">${esc(t('groups.games_score_title'))}</h4>
    ${rows.join('')}
  </div>`;
}

function _newGameButtonHtml() {
  return `<div class="chess-actions">
    <button type="button" class="btn" data-action="group-tarot-new"${_sending || _pendingUploads.has(_ctx.groupId) || state.readOnlyMode ? ' disabled' : ''}>${lucideIcon('rotate-ccw', 14, 'currentColor')} ${esc(t('games.new_game'))}</button>
  </div>`;
}

/** The between-games creation card: the seats are the pair's,
 *  fixed at their first game (D3), so a rematch is one tap —
 *  the note names who leads the next game (the starter flips),
 *  or, at the pair's first game, that the seats are set here
 *  and the deal names the first leader. */
function _creationHtml(record, group) {
  const stub = record.lastGame;
  let noteHtml;
  if (stub?.players && (stub.starter === 'w' || stub.starter === 'b')) {
    const nextStarter = stub.starter === 'w' ? 'b' : 'w';
    const starterId = stub.players[nextStarter];
    const name = starterId === _ctx.memberId ? t('games.you') : _memberName(group, starterId);
    noteHtml = `<p class="group-games-note">${esc(t('games.tarot_leads', name))}</p>`;
  } else {
    noteHtml = `<p class="group-games-note">${esc(t('groups.games_tarot_first'))}</p>`;
  }
  return `<div class="group-games-create">
      ${noteHtml}
      ${_newGameButtonHtml()}
    </div>`;
}

/** The pane body for the open group (groupGamesHtml dispatches
 *  here when tarot is the active game; the pair gate and the
 *  switcher are its caller's). */
export function groupTarotPaneHtml(group) {
  const s = _displayState();
  if (!s) { return `<p class="chess-loading">${esc(t('common.loading'))}</p>`; }
  if (s.state === 'invalid') { return _frozenHtml(); }
  const pair = _pair(group);
  // A stale-pair file renders as no games: the pane composes
  // from the fresh schema for the current pair and never shows
  // the dead roster's record.
  const record = (s.state === 'stale-pair' || !s.record) ? emptyGameFile('tarot', pair) : s.record;
  const view = s.state === 'stale-pair' ? null : s.view;
  // A finished game standing unfolded is settled by the first
  // client to paint it (the merge verifies the fold).
  if (s.state === 'ok' && s.record?.game && s.record.game.status !== 'playing' && s.view) {
    _maybeSettle(s);
  }
  const game = record.game;
  const pv = _paintView(record, view);
  const dv = pv?.view || null;
  const oppId = _opponentId(group);
  const oppName = _memberName(group, oppId);
  const liveGame = !!game && game.status === 'playing';
  const myTurn = liveGame && !_sending && s.pendingActor === _ctx.memberId;
  // A played-out finish still standing in the slot reads its
  // kind off the replay; a folded or conceded one off the
  // record (groupTarotResultKind).
  let resultKind = groupTarotResultKind(record, _ctx.memberId);
  if (!resultKind && game && game.status === 'over' && view) {
    resultKind = view.winner === 'draw' ? 'draw'
      : game.players[view.winner] === _ctx.memberId ? 'win' : 'loss';
  }
  let status;
  if (_sending) status = t('groups.games_sending');
  else if (resultKind) status = _resultText(record, pv, group)
    || (game && game.status === 'over' && dv
      ? (dv.winner === 'w'
        ? t('games.tarot_won', dv.taken.w.points, dv.taken.b.points)
        : dv.winner === 'b'
          ? t('games.tarot_lost', oppName, dv.taken.b.points, dv.taken.w.points)
          : t('games.tarot_draw', dv.taken.w.points))
      : '');
  else if (liveGame) {
    status = myTurn
      ? (view?.trick ? t('games.tarot_turn_reply') : t('games.tarot_turn_lead'))
      : t('groups.games_waiting_for', oppName);
  } else status = '';

  const failedHtml = _failed ? `<div class="group-games-failed" role="alert">${lucideIcon('alert-triangle', 14, 'currentColor')} <span>${esc(t('groups.games_move_failed'))}</span>
      <button type="button" class="btn" data-action="group-tarot-retry">${esc(t('groups.games_retry'))}</button>
      <button type="button" class="btn" data-action="group-tarot-dismiss-failed">${esc(t('groups.games_dismiss'))}</button>
    </div>` : '';

  let boardHtml = '';
  let sideHtml = '';
  if (dv) {
    const players = game ? game.players : record.lastGame.players;
    const mySide = _mySide(players);
    const playable = myTurn && view
      ? new Set(tarotLegalPlays(view, mySide).map(p => p.card))
      : new Set();
    boardHtml = `<div class="chess-board-wrap tarot-board-wrap">${tarotBoardSvgFor(dv, {
      playable,
      focusKey: _effectiveFocusKey(dv),
      anim: _anim,
      // Between games the retained table's cells start the
      // next game, as the sibling panes' final boards do.
      action: game ? 'group-tarot-play' : 'group-tarot-new',
      boardAttr: ' data-board="group-tarot"',
      helpId: 'groupTarotBoardHelp',
      meName: t('games.you'),
      oppName,
      dimInactive: myTurn,
    })}<p class="chess-sr-only" id="groupTarotBoardHelp">${esc(t('games.tarot_help'))}</p></div>`;
    const scoreLine = (name, taken) => `<p class="tarot-score-line">${esc(t('games.tarot_score_line', name, taken.points, taken.bouts, tarotThreshold(taken.bouts)))}</p>`;
    let detail = '';
    if (!game && record.lastGame) {
      const mp = record.lastGame.matchPoints;
      const mine = mySide === 'w' ? mp : -mp;
      detail = `<p class="tarot-result-detail">${esc(t('games.tarot_result_detail', dv.taken.w.points, dv.taken.w.bouts, tarotThreshold(dv.taken.w.bouts), oppName, dv.taken.b.points, dv.taken.b.bouts, tarotThreshold(dv.taken.b.bouts)))}</p>
      <p class="tarot-result-detail">${esc(t('games.tarot_match_points', mine > 0 ? `+${mine}` : `${mine}`))}</p>`;
    }
    const starterName = players[game ? game.starter : record.lastGame.starter] === _ctx.memberId
      ? t('games.you') : oppName;
    sideHtml = `${failedHtml}<div class="chess-controls">
        ${_playerCardHtml(group, oppId)}
        ${_playerCardHtml(group, _ctx.memberId)}
        <div class="tarot-scores">
          ${scoreLine(t('games.you'), dv.taken.w)}
          ${scoreLine(oppName, dv.taken.b)}
          <p class="tarot-score-line tarot-trick-line">${esc(t('games.tarot_trick_n', Math.min(dv.tricks + 1, TAROT_TRICKS), TAROT_TRICKS))}</p>
          <p class="tarot-score-line">${esc(t('games.tarot_leads', starterName))}</p>
        </div>
        ${detail}
        ${liveGame ? `<div class="chess-actions">
          <button type="button" class="btn" data-action="group-tarot-concede"${myTurn && !state.readOnlyMode ? '' : ' disabled'}>${lucideIcon('flag', 14, 'currentColor')} ${esc(t('games.tarot_concede'))}</button>
        </div>` : _creationHtml(record, group)}
      </div>`;
  } else {
    sideHtml = failedHtml + _creationHtml(record, group);
  }

  return `
    <div class="chess-head">
      <h3 class="chess-title">${lucideIcon('tarot-card', 18, 'currentColor')} ${esc(t('games.tarot'))}</h3>
      <p class="chess-status${resultKind && !_sending ? ` chess-result chess-result-${resultKind}` : ''}" role="status">${esc(status)}</p>
    </div>
    <div class="chess-layout">
      ${boardHtml}
      <div class="chess-side">
        ${sideHtml}
        ${_statsHtml(record, group)}
      </div>
    </div>`;
}

// ── Repaint ─────────────────────────────────────────────────────
// The sibling panes' present-tense discipline, on this pane's
// cells: focus returns to the roving cell only when the board
// itself holds it at the moment of the swap.

function _tarotBoardHasFocus(pane) {
  const ae = document.activeElement;
  return !!(ae && ae.classList && ae.classList.contains('tarot-hit')
    && ae.dataset.board === 'group-tarot' && (!pane || pane.contains(ae)));
}

function _focusTarotCell() {
  if (!_focusKey) return;
  const cell = document.querySelector(`#groupsView .groups-group-games .tarot-hit[data-cell="${CSS.escape(_focusKey)}"]`);
  if (cell) cell.focus({ preventScroll: true });
}

function _paintTarotNow() {
  const el = document.querySelector('#groupsView .groups-group-games');
  if (!el || !_ctx || el.dataset.groupId !== _ctx.groupId) return;
  const group = _group();
  if (!group) return;
  const restore = boardFocusRestore(_tarotBoardHasFocus(el), false);
  el.innerHTML = _switcherHtml() + groupTarotPaneHtml(group);
  if (restore) _focusTarotCell();
}

/** Repaint the open pane from the installed state — the
 *  external entry (a remote install, a games-changed event).
 *  Held while one of my uploads flies — never dropped: the
 *  upload's settle repaints with the installed state. */
export function refreshGroupTarotPane() {
  if (_sending) return;
  _paintTarotNow();
}

// ── Actions (data-action delegation targets) ────────────────────

function _newId(prefix) {
  return `${prefix}${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}

export function groupTarotPlay(card) {
  if (!_ctx || _sending || state.readOnlyMode) return;
  const s = _tarotState();
  if (!s || s.state !== 'ok' || !s.record?.game || !s.view) return;
  const game = s.record.game;
  if (game.status !== 'playing' || s.pendingActor !== _ctx.memberId) return;
  const mySide = _mySide(game.players);
  const play = tarotLegalPlays(s.view, mySide).find(p => p.card === Number(card));
  if (!play) return;
  // Focus follows the play, as solo's does: a stack cell
  // survives its card (the next top takes the cell), a played
  // hand card's cell is gone and focus re-homes at the repaint.
  _focusKey = play.from === 'stack' ? `s${play.stack}` : null;
  if (!_reducedMotion()) {
    const dv = groupTarotDisplayView(s.view, mySide);
    _anim = { card: play.card, ...tarotAnimSource(play, dv) };
  }
  _playCard(s, play);
}

export function groupTarotNew() {
  if (!_ctx || _sending || _pendingUploads.has(_ctx.groupId) || state.readOnlyMode) return;
  const group = _group();
  if (!group || _pair(group).length !== 2) return;
  const s = _tarotState();
  if (!s || s.state === 'invalid') return;
  const me = _ctx.memberId;
  const opp = _opponentId(group);
  if (!me || !opp) return;
  const base = s.state === 'ok' && s.record ? s.record : emptyGameFile('tarot', _pair(group));
  if (base.game) return; // a game stands (a finished one settles first)
  const stub = base.lastGame;
  const seed = Math.floor(Math.random() * 0x100000000);
  let players, starter;
  if (stub?.players && (stub.starter === 'w' || stub.starter === 'b')) {
    // D3: the seats are the pair's, fixed at their first game;
    // the starter flips from the finished game's.
    players = { ...stub.players };
    starter = stub.starter === 'w' ? 'b' : 'w';
  } else {
    // The pair's first game: the creator takes the first seat,
    // and the deal names the first leader, as solo's first game
    // takes its leader from the seed.
    players = { w: me, b: opp };
    starter = seed % 2 ? 'b' : 'w';
  }
  const record = {
    ...base,
    game: {
      id: _newId('t'), players, seed, starter,
      plays: '', status: 'playing', matchPoints: null, conceded_by: null,
    },
  };
  _upload(record, s.tip);
}

/** Conceding asks first: the shared confirm in its neutral
 *  tone, with the live stake in the body — the opponent takes
 *  the game at the score as it stands (10 plus their margin
 *  over their own threshold, floored at 10). The concede is
 *  the holder of the action's alone: the upload gate is the
 *  pending actor, so the button disables off-turn and this
 *  check is the same rule enforced. */
export function groupTarotConcede() {
  if (!_ctx || _sending || state.readOnlyMode) return;
  const s = _tarotState();
  if (!s || s.state !== 'ok' || !s.record?.game || !s.view) return;
  const game = s.record.game;
  if (game.status !== 'playing' || s.pendingActor !== _ctx.memberId) return;
  const group = _group();
  const oppName = _memberName(group, _opponentId(group));
  const stake = _concedeStake(s.view, _mySide(game.players));
  showConfirmAction(
    t('games.bg_resign_title'),
    t('groups.games_tarot_concede_body', oppName, stake),
    () => _doConcede(),
    null,
    {
      variant: 'neutral',
      btnText: t('games.tarot_concede'),
      iconSvg: lucideIcon('flag', 28),
      btnIconSvg: lucideIcon('flag', 15, 'currentColor'),
    },
  );
}

/** The concession itself, once confirmed — the guards re-run,
 *  as the table may have moved while the confirm was up. The
 *  record names the conceder and carries the recomputed stake;
 *  the fold lands in the same upload. */
function _doConcede() {
  if (!_ctx || _sending || state.readOnlyMode) return;
  const s = _tarotState();
  if (!s || s.state !== 'ok' || !s.record?.game || !s.view) return;
  const game = s.record.game;
  if (game.status !== 'playing' || s.pendingActor !== _ctx.memberId) return;
  const mySide = _mySide(game.players);
  const stake = _concedeStake(s.view, mySide);
  // matchPoints is signed from 'w' like every tarot score — and
  // the winner here is the other side, so the sign follows them.
  const winner = mySide === 'w' ? 'b' : 'w';
  const conceded = {
    ...game, status: 'conceded', conceded_by: mySide,
    matchPoints: winner === 'w' ? stake : -stake,
  };
  const next = foldTarotRecord({ ...s.record, game: conceded }, s.view, new Date().toISOString());
  if (!next) { _failLocally(s, { ...s.record, game: conceded }); return; }
  _upload(next, s.tip);
}

export function groupTarotRetry() {
  if (!_failed || !_ctx || _sending) return;
  const { record, baseTip } = _failed;
  _upload(record, baseTip);
}

export function groupTarotDismissFailed() {
  _failed = null;
  _paintTarotNow();
}

/** Reset a frozen tarot file (D8): the same neutral confirm and
 *  the same one write as the sibling resets — the fresh empty
 *  schema for the current pair, bound to the frozen file's tip
 *  and the fingerprint of the damaged content this confirm was
 *  opened against. */
export function groupTarotReset() {
  if (!_ctx || _pendingUploads.has(_ctx.groupId) || state.readOnlyMode) return;
  const group = _group();
  if (!group) return;
  const s = _tarotState();
  if (!s || s.state !== 'invalid') return;
  const groupId = _ctx.groupId;
  showConfirmAction(
    t('groups.games_reset_confirm_title'),
    t('groups.games_reset_confirm_body'),
    async () => {
      if (_pendingUploads.has(groupId)) return;
      _pendingUploads.add(groupId);
      try {
        await state.sharing.uploadGroupGame(groupId, 'tarot',
          emptyGameFile('tarot', _pair(group)),
          { baseTip: s.tip, baseFingerprint: s.fingerprint });
      } catch {
        showToast(t('toast.update_failed'), 'error');
      } finally {
        _pendingUploads.delete(groupId);
        _paintTarotNow();
      }
    },
    null,
    { variant: 'neutral', btnText: t('groups.games_reset') },
  );
}

// ── Keyboard model ──────────────────────────────────────────────
// The solo table's model on this pane's cells (they wear the
// same .tarot-hit class under their data-board mark, which is
// what keeps games.js's own handler off them): arrows walk the
// displayed rows, Enter/Space play the focused card through
// groupTarotPlay — the same handler a tap lands on. Between
// games the retained final table takes the arrows too —
// reading, as on solo's ended table; playing stays inert
// there, since groupTarotPlay answers only to a live game.

function _syncTarotRovingTabindex() {
  document.querySelectorAll('#groupsView .groups-group-games .tarot-hit').forEach(cell => {
    cell.setAttribute('tabindex', cell.dataset.cell === _focusKey ? '0' : '-1');
  });
}

document.addEventListener('keydown', (e) => {
  const cell = e.target;
  if (!cell || !cell.classList || !cell.classList.contains('tarot-hit')) return;
  if (cell.dataset.board !== 'group-tarot') return;
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if (!_ctx) return;
  const key = cell.dataset.cell;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    groupTarotPlay(cell.dataset.card);
    return;
  }
  const s = _tarotState();
  if (!s || s.state !== 'ok' || !s.record) return;
  const pv = _paintView(s.record, s.view);
  if (!pv) return;
  const cells = tarotCellGrid(pv.view);
  let next = null;
  if (e.key === 'ArrowLeft') next = nextTarotFocus(cells, key, -1, 0);
  else if (e.key === 'ArrowRight') next = nextTarotFocus(cells, key, 1, 0);
  else if (e.key === 'ArrowUp') next = nextTarotFocus(cells, key, 0, -1);
  else if (e.key === 'ArrowDown') next = nextTarotFocus(cells, key, 0, 1);
  else if (e.key === 'Home') next = nextTarotFocus(cells, key, -99, 0);
  else if (e.key === 'End') next = nextTarotFocus(cells, key, 99, 0);
  else return;
  e.preventDefault();
  _focusKey = next;
  const target = document.querySelector(`#groupsView .groups-group-games .tarot-hit[data-cell="${CSS.escape(String(next))}"]`);
  if (target) target.focus({ preventScroll: true });
  _syncTarotRovingTabindex();
});

document.addEventListener('focusin', (e) => {
  if (e.target && e.target.classList && e.target.classList.contains('tarot-hit')
    && e.target.dataset.board === 'group-tarot') {
    _focusKey = e.target.dataset.cell;
  }
});

// ── Delegation targets ──────────────────────────────────────────

window.groupTarotPlay = groupTarotPlay;
window.groupTarotNew = groupTarotNew;
window.groupTarotConcede = groupTarotConcede;
window.groupTarotReset = groupTarotReset;
window.groupTarotRetry = groupTarotRetry;
window.groupTarotDismissFailed = groupTarotDismissFailed;
