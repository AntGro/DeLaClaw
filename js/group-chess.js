// Group games — the Games subview of a real group.
//
// The multiplayer counterpart of the solo pane in js/games.js: the
// same Bauhaus chess board, move list, keyboard model, promotion
// modal and result banner, re-pointed at the group backend — one
// file per game in the group folder (chess rides extra_2) through
// the sharing interface's verify-and-append surface
// (js/group-games.js). The solo game against Clawderlos is a
// separate session in a separate module and shares nothing with
// this one but the rendering.
//
// All three games are group games now: the switcher names them
// (their deep links land here), chess renders in this module and
// backgammon / tarot dispatch to their own pane modules
// (js/group-backgammon.js, js/group-tarot.js), which follow the
// same rules. The pane's rules, from the assessment
// (§2.5, §3.4–§3.7, D1/D3/D8/D11):
//   · the tab renders in every real group; a group whose joined
//     count is not exactly 2 gets the explained state, no boards;
//   · one move is one commit, uploaded immediately; the board
//     shows it optimistically, a failure surfaces with a retry —
//     a failed move was never validated, so the retry re-runs the
//     whole tip check;
//   · no Undo; resign is immediate, and (the upload gate being the
//     pending actor) only on your own turn;
//   · a terminal move folds the member-keyed stats into the same
//     upload and drops the transcript to the lastGame stub, whose
//     retained movetext holds the final board on the pane until a
//     member starts the next game, and whose stamped colours
//     alternate into that game's creation;
//   · an invalid file freezes the pane: no board from an unreadable
//     record, and the only action is the reset — the fresh empty
//     schema, the one write the engine accepts against it;
//   · a stale-pair file renders as no games: the dead roster's
//     record is never shown (its reset rides the membership
//     change, or a client's self-heal on noticing the mismatch);
//   · a remote move installed over the painted position glides in:
//     the painted game's movetext extended by exactly that one
//     move is the only install that animates — the previous
//     position and the move are both known, so the piece travels
//     (castling travels both pieces) and settles on the rendered
//     board under its highlight — while a first paint, a tab or
//     group switch and a multi-move catch-up land instantly, and
//     reduced motion lands every move at once.

import state from './state.js';
import { esc, showToast, showConfirmAction, parseGroupGameHash, groupGameHash } from './utils.js';
import { t } from './i18n.js';
import { lucideIcon } from './icons.js';
import {
  generateLegalMoves, moveToSAN, sanListToPgn, pgnToSanList, replayPgn, gameResult, inCheck,
} from './chess.js';
import {
  chessBoardSvg, chessMovesHtml, chessLastMoveOf, chessEffectiveFocusSq,
  openChessPromoModal, nextFocusSquare, boardFocusRestore, segBtn, switchBadgeHtml,
  parseGamesHash,
} from './games.js';
import { emptyGameFile, joinedPairOf, pendingActorOf, yourMoveGames } from './group-games.js';
import { gameVisible, gamesVisibility, visibleGameKeys } from './games-visibility.js';
import {
  groupBgPaneHtml, refreshGroupBgPane, setGroupBgContext, resetGroupBgInteraction,
} from './group-backgammon.js';
import {
  groupTarotPaneHtml, refreshGroupTarotPane, setGroupTarotContext, resetGroupTarotInteraction,
} from './group-tarot.js';
import { avatarDot, memberLabel } from './sharing-ui.js';

const GAME_NAMES = ['chess', 'backgammon', 'tarot'];

// ── Session state ───────────────────────────────────────────────
// View and interaction state only — the record itself lives in the
// adapter and is re-read on every render, so a remote install is
// picked up by the next repaint with nothing to reconcile here.

let _ctx = null;          // { groupId, memberId } — the open pane's group and viewer
let _activeGame = 'chess';
let _selected = -1;       // square index of the tapped piece
let _targets = [];        // legal moves from the selected square
let _promo = null;        // { from, to } awaiting the promotion choice
let _focusSq = -1;        // the roving-tabindex square
let _createSide = 'w';    // my colour when a creation lets me pick (the first game)
let _sending = null;      // { record } — the optimistic record while its upload flies
let _failed = null;       // { record, baseTip } — a failed upload, kept for its retry
let _refreshHeld = false; // an external repaint waiting out a modal or a send
let _painted = null;      // { id, pgn } — the game the last pane paint showed, or null
let _glide = null;        // [{ from, to }] — the remote glide armed for one paint only
const _pendingUploads = new Set(); // group ids with an upload in flight (the guard)

/** Name the pane's group and viewer. A new group resets the
 *  interaction state — a selection made against another group's
 *  board must never survive into this one. */
export function setGroupGamesContext(groupId, member) {
  if (_ctx?.groupId !== groupId) {
    _selected = -1; _targets = []; _promo = null; _focusSq = -1;
    _sending = null; _failed = null; _refreshHeld = false;
    _painted = null; _glide = null;
    _stopLoop();
  }
  _ctx = { groupId, memberId: member?.member_id || null };
  setGroupBgContext(groupId, member);
  setGroupTarotContext(groupId, member);
}

/** Choose the game the pane shows — the deep link names it before
 *  the selection renders, as the solo landing does. */
export function setGroupGamesGame(game) {
  if (GAME_NAMES.includes(game)) _activeGame = game;
}

export function groupGamesActiveGame() { return _activeGame; }

export function groupGamesEffectiveGame() { return _effectiveGame(); }

// ── Reads ───────────────────────────────────────────────────────

function _group() {
  if (!_ctx || !state.sharing?.getAllGroups) return null;
  return state.sharing.getAllGroups().find(g => g.id === _ctx.groupId) || null;
}

function _chessState() {
  if (!_ctx || !state.sharing?.getGroupGame) return null;
  return state.sharing.getGroupGame(_ctx.groupId, 'chess');
}

function _pair(group) { return joinedPairOf(group); }

function _opponentId(group) {
  return _pair(group).find(id => id !== _ctx?.memberId) || null;
}

function _memberName(group, memberId) {
  const row = group?.members?.find(m => m.member_id === memberId) || null;
  return row ? memberLabel(row) : t('groups.routing_former_member');
}

/** The state the pane paints: while an upload flies, the board
 *  shows the optimistic record (the move is already played
 *  locally); the installed state returns the moment it settles. */
function _displayState() {
  const s = _chessState();
  if (!s) return null;
  if (!_sending) return s;
  const record = _sending.record;
  const view = record.game ? replayPgn(record.game.pgn) : null;
  return { ...s, record, view, pendingActor: pendingActorOf('chess', record, view) };
}

// ── The remote-move glide ───────────────────────────────────────
// The pane knows the position it last painted and the move the
// install appended to it, so the opponent's piece can travel
// instead of teleporting. The decision is a pure function of the
// two movetexts: the incoming game must be the painted game with
// exactly one move appended — a first paint (no painted game), a
// different game and a multi-move catch-up all land instantly.

/** The glide an install earns over the painted game: the list of
 *  { from, to } the new last move travels — one entry for an
 *  ordinary move (a capture's victim simply is not in the new
 *  position; a promotion glides the pawn's square to the promoted
 *  piece's), two for castling (king, then rook) — or null when the
 *  install is not exactly one new move on the painted game.
 *  Exported for the suite: the trigger is pinned where it is
 *  decided, not where it is painted. */
export function groupChessGlideMoves(prev, next) {
  if (!prev || !next || prev.id !== next.id) return null;
  const before = pgnToSanList(prev.pgn || '');
  const after = pgnToSanList(next.pgn || '');
  if (after.length !== before.length + 1) return null;
  for (let i = 0; i < before.length; i++) if (after[i] !== before[i]) return null;
  const last = chessLastMoveOf(next.pgn);
  if (!last) return null;
  const moves = [{ from: last.from, to: last.to }];
  const piece = replayPgn(next.pgn).board[last.to];
  if ((piece === 'K' || piece === 'k') && Math.abs((last.to & 7) - (last.from & 7)) === 2) {
    const home = last.from & 56;
    moves.push((last.to & 7) === 6
      ? { from: home + 7, to: home + 5 }
      : { from: home, to: home + 3 });
  }
  return moves;
}

/** The { id, pgn } of the game the installed state would paint,
 *  or null when the pane would show no board (no game, a frozen
 *  or a foreign record) — the incoming side of the glide diff,
 *  composed exactly as the paint composes it. */
function _currentSnapshot() {
  const s = _displayState();
  if (!s || s.state === 'invalid' || s.state === 'stale-pair') return null;
  const g = s.record?.game;
  return g ? { id: g.id, pgn: g.pgn || '' } : null;
}

// ── The your-move derivation (§3.6) ─────────────────────────────
// Derived from the game files on read — no cursor, no extra file,
// no write: a group counts when it is eligible (exactly two
// joined), a game is live in it, and the pending actor is me.

export function groupYourMoveGames(group, myId, visibility = gamesVisibility()) {
  if (!state.sharing?.getGroupGame) return [];
  return yourMoveGames((groupId, game) => state.sharing.getGroupGame(groupId, game), group, myId, visibility);
}

// ── Result classification ───────────────────────────────────────

/** The result banner's kind for the viewer: 'win' | 'loss' |
 *  'draw' once a game is over — from the terminal game still in
 *  the slot, or from the lastGame stub once the transcript has
 *  dropped — else null. A pure function of the record and the
 *  viewer's member id, the multiplayer twin of chessResultKind. */
export function groupChessResultKind(record, myId) {
  const g = record?.game;
  if (g && g.status !== 'playing') {
    if (g.status === 'checkmate' || g.status === 'resigned') {
      return g.winner === myId ? 'win' : 'loss';
    }
    return 'draw';
  }
  const stub = record?.lastGame;
  if (!g && stub) {
    return stub.winner === 'draw' ? 'draw' : stub.winner === myId ? 'win' : 'loss';
  }
  return null;
}

function _resultText(record, view, group) {
  const me = _ctx.memberId;
  const oppName = _memberName(group, _opponentId(group));
  const g = record?.game;
  if (g && g.status !== 'playing') {
    if (g.status === 'checkmate') {
      return g.winner === me
        ? t('groups.games_won_checkmate')
        : t('groups.games_lost_checkmate', oppName);
    }
    if (g.status === 'resigned') {
      return g.winner === me
        ? t('groups.games_won_resign', oppName)
        : t('groups.games_lost_resign', oppName);
    }
    if (g.status === 'stalemate') return t('games.stalemate');
    const result = view ? gameResult(view) : null;
    const reason = result?.type === 'draw' ? result.reason : null;
    return t(reason === 'material' ? 'games.draw_material'
      : reason === 'fifty' ? 'games.draw_fifty'
      : reason === 'repetition' ? 'games.draw_repetition' : 'games.draw');
  }
  const stub = record?.lastGame;
  if (!g && stub) {
    if (stub.winner === 'draw') return t('groups.games_last_drawn');
    return stub.winner === me
      ? t('groups.games_last_won')
      : t('groups.games_last_lost', oppName);
  }
  return '';
}

// ── Rendering ───────────────────────────────────────────────────

/** The game the pane can actually show: the standing one while
 *  it is visible, else the first visible game — the per-user
 *  visibility setting (js/games-visibility.js) may hide the
 *  standing game under the pane, and the pane then opens on a
 *  game the viewer kept. Null when every game is hidden (the
 *  subview's chip is gone in that state, so the pane is not
 *  painted at all). */
function _effectiveGame() {
  const visible = visibleGameKeys();
  return visible.includes(_activeGame) ? _activeGame : visible[0] || null;
}

/** The pending-turn badge a switcher button wears, born with
 *  its state from the your-move derivation and repainted by the
 *  counts pass (js/groups.js) from that same derivation when a
 *  file changes under an open pane. A game badges only while it
 *  awaits the viewer and is not the one on screen — the open
 *  board is its own signal. Hidden games are not in the
 *  switcher at all, so no badge can land on one. */
function _switchBadgeHtml(name, mine) {
  return switchBadgeHtml(mine.includes(name) && name !== _effectiveGame());
}

function _switcherHtml() {
  const group = _group();
  const mine = group && _ctx?.memberId ? groupYourMoveGames(group, _ctx.memberId) : [];
  const active = _effectiveGame();
  return `<div class="page-filters chess-seg games-switch" role="group" aria-label="${esc(t('games.switch_label'))}">${visibleGameKeys().map(name =>
    segBtn('group-games-switch', 'game', name, active === name, t(`games.${name}`), _switchBadgeHtml(name, mine))).join('')}</div>`;
}

function _explainedHtml(group) {
  return `<div class="page-empty-state">
    <div class="empty-icon">${lucideIcon('users', 48, 'var(--muted)')}</div>
    <h3>${esc(t('groups.games_need_two_title'))}</h3>
    <p>${esc(t('groups.games_need_two_body', _pair(group).length))}</p>
  </div>`;
}

function _frozenHtml() {
  return `<div class="page-empty-state">
    <div class="empty-icon">${lucideIcon('alert-triangle', 48, 'var(--muted)')}</div>
    <h3>${esc(t('groups.games_unreadable_title'))}</h3>
    <p>${esc(t('groups.games_unreadable_body'))}</p>
    <button type="button" class="btn" data-action="group-chess-reset"${_pendingUploads.has(_ctx.groupId) ? ' disabled' : ''}>${lucideIcon('rotate-ccw', 14, 'currentColor')} ${esc(t('groups.games_reset'))}</button>
  </div>`;
}

function _statsHtml(record, group) {
  const rows = [];
  for (const mid of record.pair) {
    const s = record.stats?.[mid];
    if (!s || !s.played) continue;
    const name = mid === _ctx.memberId ? t('games.you') : _memberName(group, mid);
    rows.push(`<p class="chess-stats-line">${esc(t('groups.games_score_line', name, s.played, s.won, s.lost, s.drawn))}</p>`);
  }
  if (!rows.length) return '';
  return `<div class="chess-stats">
    <h4 class="chess-stats-title">${esc(t('groups.games_score_title'))}</h4>
    ${rows.join('')}
  </div>`;
}

function _playerCardHtml(group, memberId, side) {
  const row = group.members?.find(m => m.member_id === memberId) || null;
  const mine = memberId === _ctx.memberId;
  const avatar = row
    ? avatarDot(row, 36)
    : `<span class="sharing-avatar chess-you-avatar" style="width:36px;height:36px">${lucideIcon('user', 20, 'currentColor')}</span>`;
  const name = mine ? t('games.you') : _memberName(group, memberId);
  const sideLine = mine
    ? t('groups.games_you_play', t(`games.${side === 'w' ? 'white' : 'black'}`))
    : t(`games.${side === 'w' ? 'white' : 'black'}`);
  return `<div class="chess-player-card">
    ${avatar}
    <div class="chess-player-main">
      <span class="chess-player-name">${esc(name)}</span>
      <span class="chess-player-side">${esc(sideLine)}</span>
    </div>
  </div>`;
}

function _newGameButtonHtml() {
  return `<div class="chess-actions">
    <button type="button" class="btn" data-action="group-chess-new"${_sending || _pendingUploads.has(_ctx.groupId) || state.readOnlyMode ? ' disabled' : ''}>${lucideIcon('rotate-ccw', 14, 'currentColor')} ${esc(t('games.new_game'))}</button>
  </div>`;
}

/** The between-games creation card: colours alternate from the
 *  finished game's (D3), so a rematch is one tap; only the pair's
 *  first game (or one whose stub predates the colour stamp) asks
 *  the creator to pick. */
function _creationHtml(record, group) {
  const me = _ctx.memberId;
  const opp = _opponentId(group);
  const prevPlayers = record.game?.players || record.lastGame?.players || null;
  let noteHtml;
  if (prevPlayers) {
    const players = { w: prevPlayers.b, b: prevPlayers.w };
    const mySide = players.w === me ? 'w' : 'b';
    noteHtml = `<p class="group-games-note">${esc(t('groups.games_next_colours', t(`games.${mySide === 'w' ? 'white' : 'black'}`)))}</p>`;
  } else {
    noteHtml = `<p class="group-games-note">${esc(t('groups.games_pick_colour'))}</p>
      <div class="page-filters chess-seg" role="group" aria-label="${esc(t('games.play_as'))}">${segBtn('group-chess-side', 'side', 'w', _createSide === 'w', t('games.white'))}${segBtn('group-chess-side', 'side', 'b', _createSide === 'b', t('games.black'))}</div>`;
  }
  return `<div class="group-games-create">
      ${noteHtml}
      ${_newGameButtonHtml()}
    </div>`;
}

/** The finished game's final board, for the between-games pane:
 *  the stub's retained movetext replayed — or null when the stub
 *  predates the retention, in which case the pane keeps its
 *  board-less shape. The canonicalizer has already proven the
 *  movetext replays and agrees with the recorded winner; the
 *  replay here is presentation, and its try/catch is only the
 *  pane's never-throw discipline. */
function _stubBoard(record) {
  const stub = record?.lastGame;
  if (!stub?.pgn || !stub.players) return null;
  let view = null;
  try { view = replayPgn(stub.pgn); } catch { view = null; }
  return view ? { stub, view } : null;
}

function _chessPaneHtml(group, glide = null) {
  const s = _displayState();
  if (!s) { _painted = null; return `<p class="chess-loading">${esc(t('common.loading'))}</p>`; }
  if (s.state === 'invalid') { _painted = null; return _frozenHtml(); }
  const pair = _pair(group);
  // A stale-pair file renders as no games: the pane composes from
  // the fresh schema for the current pair and never shows the dead
  // roster's record (the record is never played from: the
  // membership change owns its reset, and a client that notices
  // the mismatch heals the file itself — maybeHealStalePair in
  // group-games.js).
  const record = (s.state === 'stale-pair' || !s.record) ? emptyGameFile('chess', pair) : s.record;
  const view = s.state === 'stale-pair' ? null : s.view;
  const game = record.game;
  // The paint ledger: what this render shows is what the next
  // remote install diffs against for its glide.
  _painted = game && view ? { id: game.id, pgn: game.pgn || '' } : null;
  const resultKind = groupChessResultKind(record, _ctx.memberId);
  const liveGame = !!game && game.status === 'playing';
  const myTurn = liveGame && !_sending && s.pendingActor === _ctx.memberId;
  let status;
  if (_sending) status = t('groups.games_sending');
  else if (resultKind) status = _resultText(record, view, group);
  else if (liveGame) {
    status = myTurn
      ? (view && inCheck(view) ? `${t('games.your_turn')} · ${t('games.check')}` : t('games.your_turn'))
      : t('groups.games_waiting_for', _memberName(group, _opponentId(group)));
  } else status = '';

  const failedHtml = _failed ? `<div class="group-games-failed" role="alert">${lucideIcon('alert-triangle', 14, 'currentColor')} <span>${esc(t('groups.games_move_failed'))}</span>
      <button type="button" class="btn" data-action="group-chess-retry">${esc(t('groups.games_retry'))}</button>
      <button type="button" class="btn" data-action="group-chess-dismiss-failed">${esc(t('groups.games_dismiss'))}</button>
    </div>` : '';
  let boardHtml = '';
  let sideHtml = '';
  if (game && view) {
    const mySide = game.players.w === _ctx.memberId ? 'w' : 'b';
    const list = pgnToSanList(game.pgn);
    boardHtml = `<div class="chess-board-wrap">${chessBoardSvg({
      pos: view, player: mySide,
      selected: myTurn ? _selected : -1,
      targets: myTurn ? _targets : [],
      lastMove: chessLastMoveOf(game.pgn),
      animMoves: glide,
      focusSq: chessEffectiveFocusSq(_focusSq, mySide, view),
      action: 'group-chess-square', boardAttr: 'data-board="group"', helpId: 'groupChessBoardHelp',
    })}<p class="chess-sr-only" id="groupChessBoardHelp">${esc(t('games.board_help'))}</p></div>`;
    const oppId = _opponentId(group);
    const oppSide = mySide === 'w' ? 'b' : 'w';
    sideHtml = `${failedHtml}<div class="chess-controls">
        ${_playerCardHtml(group, oppId, oppSide)}
        ${_playerCardHtml(group, _ctx.memberId, mySide)}
        ${liveGame ? `<div class="chess-actions">
          <button type="button" class="btn" data-action="group-chess-resign"${myTurn && !state.readOnlyMode ? '' : ' disabled'}>${lucideIcon('flag', 14, 'currentColor')} ${esc(t('games.resign'))}</button>
        </div>` : _newGameButtonHtml()}
      </div>
      ${chessMovesHtml(list)}`;
  } else {
    sideHtml = failedHtml + _creationHtml(record, group);
    // Between games the final board stays up: the stub's retained
    // movetext replays to the position the game ended on, rendered
    // read-only — no selection, no targets — with the last move
    // highlighted and the grid's roving focus kept for reading,
    // exactly solo's ended board. A stub without a movetext (or a
    // pane before any game) leaves the board column empty, as
    // before the retention.
    const fin = _stubBoard(record);
    if (fin) {
      const mySide = fin.stub.players.w === _ctx.memberId ? 'w' : 'b';
      boardHtml = `<div class="chess-board-wrap">${chessBoardSvg({
        pos: fin.view, player: mySide,
        selected: -1, targets: [],
        lastMove: chessLastMoveOf(fin.stub.pgn),
        focusSq: chessEffectiveFocusSq(_focusSq, mySide, fin.view),
        action: 'group-chess-square', boardAttr: 'data-board="group"', helpId: 'groupChessBoardHelp',
      })}<p class="chess-sr-only" id="groupChessBoardHelp">${esc(t('games.board_help'))}</p></div>`;
    }
  }

  return `
    <div class="chess-head">
      <h3 class="chess-title">${lucideIcon('crown', 18, 'currentColor')} ${esc(t('games.chess'))}</h3>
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

/** The pane's full HTML for the open group (groups.js renders it
 *  inside the detail's games section). The switcher always leads;
 *  what follows is the explained state, the frozen state, or the
 *  active game's pane. A paint that
 *  shows no chess board forgets the painted game — the next chess
 *  paint is a first paint again, and lands instantly. `glide` is
 *  the remote move a refresh armed for this one paint; structural
 *  renders (groups.js) never pass one. */
export function groupGamesHtml(group, glide = null) {
  if (!group) return '';
  const active = _effectiveGame();
  if (!active) return '';
  let body;
  if (_pair(group).length !== 2) { _painted = null; body = _explainedHtml(group); }
  else if (active === 'backgammon') {
    _painted = null;
    body = groupBgPaneHtml(group);
  } else if (active === 'tarot') {
    _painted = null;
    body = groupTarotPaneHtml(group);
  } else body = _chessPaneHtml(group, glide);
  return _switcherHtml() + body;
}

// ── Repaint ─────────────────────────────────────────────────────
// The solo pane's present-tense discipline, on this pane's cells:
// focus returns to the roving square only when the board itself
// holds it at the moment of the swap, and never while the
// promotion modal is up — its close path hands focus back itself.

function _groupBoardHasFocus(pane) {
  const ae = document.activeElement;
  return !!(ae && ae.classList && ae.classList.contains('chess-hit')
    && ae.dataset.board === 'group' && (!pane || pane.contains(ae)));
}

function _focusGroupBoardSquare() {
  if (_focusSq < 0) return;
  const cell = document.querySelector(`#groupsView .groups-group-games .chess-hit[data-sq="${_focusSq}"]`);
  if (cell) cell.focus({ preventScroll: true });
}

function _paintNow() {
  const glide = _glide;
  _glide = null; // the glide plays on the first paint after the install, only
  const el = document.querySelector('#groupsView .groups-group-games');
  if (!el || !_ctx || el.dataset.groupId !== _ctx.groupId) return;
  const group = _group();
  if (!group) return;
  const restore = boardFocusRestore(_groupBoardHasFocus(el), !!document.getElementById('groupChessPromoModal'));
  el.innerHTML = groupGamesHtml(group, glide);
  const moves = el.querySelector('.chess-moves');
  if (moves) moves.scrollTop = moves.scrollHeight;
  if (restore) _focusGroupBoardSquare();
}

/** Repaint the open pane from the installed state. An external
 *  repaint (a remote install) is held while the promotion modal is
 *  up or one of my uploads is in flight — never dropped: the
 *  modal's close and the upload's settle both replay it. An
 *  install that extends the painted game by exactly one move arms
 *  that move's glide for the paint; every other repaint — a local
 *  interaction, a first paint, a catch-up — lands instantly, and
 *  the paint consumes the glide either way, so a viewer's tap
 *  mid-glide simply repaints the settled board. */
export function refreshGroupGamesPane() {
  _noteActivity();
  const active = _effectiveGame();
  if (!active) return;
  // The standing game is hidden under the pane: the paint falls
  // back to a visible game whole, never the hidden game's own
  // refresher painting over it.
  if (active !== _activeGame) { _paintNow(); return; }
  if (_activeGame === 'backgammon') { refreshGroupBgPane(); return; }
  if (_activeGame === 'tarot') { refreshGroupTarotPane(); return; }
  if (document.getElementById('groupChessPromoModal') || _sending) {
    _refreshHeld = true;
    return;
  }
  _glide = groupChessGlideMoves(_painted, _currentSnapshot());
  _paintNow();
}

// ── Uploads ─────────────────────────────────────────────────────
// One commit unit per upload, composed whole from the installed
// record and judged by the engine's verify-and-append. The board
// shows the move at once (the optimistic record); the installed
// state replaces it when the upload settles.

/** Fold a finished game into the record its terminal upload
 *  carries: the tallies move exactly once (the upload itself is
 *  the fold — a retry of it is tip-checked away), the transcript
 *  drops to the lastGame stub, and the stub keeps the finished
 *  game's colours so the next creation alternates from them, and
 *  its movetext so the between-games pane holds the final board.
 *  Exported for the suite: the fold is a composition rule, and it
 *  is pinned where it is written. */
export function foldFinishedChessGame(record, finishedGame) {
  const stats = {};
  for (const mid of record.pair) {
    const row = record.stats?.[mid] || { played: 0, won: 0, lost: 0, drawn: 0 };
    stats[mid] = { ...row, played: row.played + 1 };
  }
  if (finishedGame.winner === 'draw') {
    for (const mid of record.pair) stats[mid].drawn += 1;
  } else {
    const loser = record.pair.find(id => id !== finishedGame.winner);
    stats[finishedGame.winner].won += 1;
    if (loser) stats[loser].lost += 1;
  }
  return {
    ...record,
    game: null,
    lastGame: {
      id: finishedGame.id, winner: finishedGame.winner,
      ended_at: finishedGame.ended_at, players: finishedGame.players,
      pgn: finishedGame.pgn,
    },
    stats,
  };
}

async function _upload(nextRecord, baseTip) {
  const groupId = _ctx?.groupId;
  if (!groupId || _pendingUploads.has(groupId)) return;
  _pendingUploads.add(groupId);
  _sending = { record: nextRecord };
  _failed = null;
  _noteActivity();
  _paintNow();
  try {
    await state.sharing.uploadGroupGame(groupId, 'chess', nextRecord, { baseTip });
  } catch (err) {
    if (err?.code === 'game_tip_moved') {
      // The opponent moved first: my move was never validated and
      // the installed board is already theirs — say so, repaint.
      showToast(t('groups.games_moved_on'), 'error');
    } else if (err?.code === 'game_not_your_turn' || err?.code === 'game_pair_mismatch'
      || err?.code === 'game_invalid_remote' || err?.code === 'game_invalid_local'
      || err?.code === 'game_forbidden') {
      showToast(t('toast.update_failed'), 'error');
    } else {
      // A transport failure: the move was never validated, so it
      // stays composed and offered again — the retry re-runs the
      // whole verify-and-append against whatever the file holds.
      _failed = { record: nextRecord, baseTip };
      showToast(t('groups.games_move_failed'), 'error');
    }
  } finally {
    _sending = null;
    _pendingUploads.delete(groupId);
    _refreshHeld = false;
    _noteActivity();
    _paintNow();
    syncGroupGamesPane();
  }
}

function _playMove(s, move) {
  const game = s.record.game;
  const san = moveToSAN(s.view, move);
  const list = [...pgnToSanList(game.pgn), san];
  const pgn = sanListToPgn(list);
  const result = gameResult(replayPgn(pgn));
  _selected = -1; _targets = [];
  if (result) {
    const winner = result.type === 'checkmate' ? game.players[result.winner] : 'draw';
    const finished = {
      ...game, pgn, status: result.type, winner,
      ended_at: new Date().toISOString(),
    };
    _upload(foldFinishedChessGame(s.record, finished), s.tip);
  } else {
    _upload({ ...s.record, game: { ...game, pgn } }, s.tip);
  }
}

// ── Actions (data-action delegation targets) ────────────────────

export function groupGamesSwitch(game) {
  if (!GAME_NAMES.includes(game)) return;
  if (!gameVisible(gamesVisibility(), game)) return;
  _syncHash(game);
  if (game === _activeGame) return;
  _activeGame = game;
  _selected = -1; _targets = []; _promo = null;
  resetGroupBgInteraction();
  resetGroupTarotInteraction();
  refreshGroupGamesPane();
  syncGroupGamesPane();
}

/** Keep this group's game URL current — the hashes the Groups
 *  view owns (the plain Groups hash, a group-game hash, the
 *  solo game addresses and #groups/tips) promote to this
 *  group's address for the game on screen, the same owned set
 *  syncGroupGameHash admits in groups.js; any other hash is
 *  never rewritten, exactly the solo rule's shape. */
function _syncHash(game) {
  if (!_ctx) return;
  const hash = window.location?.hash;
  if (!hash) return;
  if (hash === '#groups' || hash === '#groups/tips' || parseGamesHash(hash) || parseGroupGameHash(hash)) {
    const want = groupGameHash(_ctx.groupId, game);
    if (hash !== want) history.replaceState(null, '', want);
  }
}

export function groupChessSquare(sqIndex) {
  if (!_ctx || _sending || _promo || state.readOnlyMode) return;
  const s = _chessState();
  if (!s || s.state !== 'ok' || !s.record?.game || !s.view) return;
  const game = s.record.game;
  if (game.status !== 'playing' || s.pendingActor !== _ctx.memberId) return;
  const sq = Number(sqIndex);
  _focusSq = sq; // pointer and keyboard share one focus position
  _noteActivity();
  if (_selected >= 0) {
    const move = _targets.find(m => m.to === sq);
    if (move) {
      if (move.promotion) { _promo = { from: move.from, to: move.to }; _openGroupPromo(); return; }
      _playMove(s, move);
      return;
    }
  }
  const piece = s.view.board[sq];
  if (piece && (piece === piece.toUpperCase()) === (s.view.turn === 'w')) {
    _selected = sq;
    _targets = generateLegalMoves(s.view).filter(m => m.from === sq);
  } else {
    _selected = -1; _targets = [];
  }
  refreshGroupGamesPane();
}

function _openGroupPromo() {
  const s = _chessState();
  const game = s?.record?.game;
  if (!game) return;
  const mySide = game.players.w === _ctx.memberId ? 'w' : 'b';
  openChessPromoModal({
    color: mySide,
    modalId: 'groupChessPromoModal',
    promoteAction: 'group-chess-promote',
    cancelAction: 'group-chess-promo-cancel',
    onCancel: () => groupChessPromoCancel(),
    hadFocus: _groupBoardHasFocus(document.querySelector('#groupsView .groups-group-games')),
  });
}

export function groupChessPromote(promo) {
  const modal = document.getElementById('groupChessPromoModal');
  const giveBack = !!(modal && modal.contains(document.activeElement));
  modal?.remove();
  if (!_promo || !_ctx) { _promo = null; return; }
  const { from, to } = _promo;
  _promo = null;
  const s = _chessState();
  const move = s?.view && s.record?.game?.status === 'playing' && s.pendingActor === _ctx.memberId
    ? generateLegalMoves(s.view).find(m => m.from === from && m.to === to && m.promotion === promo)
    : null;
  _refreshHeld = false;
  if (move) {
    _focusSq = move.to;
    _playMove(s, move);
  } else refreshGroupGamesPane();
  if (giveBack) _focusGroupBoardSquare();
}

export function groupChessPromoCancel() {
  const modal = document.getElementById('groupChessPromoModal');
  const giveBack = !!(modal && modal.contains(document.activeElement));
  modal?.remove();
  if (_promo) _focusSq = _promo.from;
  _promo = null;
  _selected = -1; _targets = [];
  _refreshHeld = false;
  refreshGroupGamesPane();
  if (giveBack) _focusGroupBoardSquare();
}

export function groupChessNew() {
  if (!_ctx || _sending || state.readOnlyMode) return;
  const group = _group();
  if (!group || _pair(group).length !== 2) return;
  const s = _chessState();
  if (!s || s.state === 'invalid') return;
  const me = _ctx.memberId;
  const opp = _opponentId(group);
  if (!me || !opp) return;
  const base = s.state === 'ok' && s.record ? s.record : emptyGameFile('chess', _pair(group));
  if (base.game && base.game.status === 'playing') return;
  const prevPlayers = base.game?.players || base.lastGame?.players || null;
  const players = prevPlayers
    ? { w: prevPlayers.b, b: prevPlayers.w }
    : _createSide === 'w' ? { w: me, b: opp } : { w: opp, b: me };
  const record = {
    ...base,
    game: {
      id: `g${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`,
      players, pgn: '', status: 'playing', winner: null,
      created_by: me, started_at: new Date().toISOString(), ended_at: null,
    },
  };
  _upload(record, s.tip);
}

export function groupChessSide(side) {
  if (side !== 'w' && side !== 'b') return;
  _createSide = side;
  refreshGroupGamesPane();
}

export function groupChessResign() {
  if (!_ctx || _sending || state.readOnlyMode) return;
  const s = _chessState();
  if (!s || s.state !== 'ok' || !s.record?.game) return;
  const game = s.record.game;
  // The upload gate is the pending actor: a resignation is a write
  // like any other, so it lands on my turn only — the button is
  // disabled otherwise, and this check is the same rule enforced.
  if (game.status !== 'playing' || s.pendingActor !== _ctx.memberId) return;
  const winner = game.players.w === _ctx.memberId ? game.players.b : game.players.w;
  const finished = { ...game, status: 'resigned', winner, ended_at: new Date().toISOString() };
  _selected = -1; _targets = []; _promo = null;
  _upload(foldFinishedChessGame(s.record, finished), s.tip);
}

export function groupChessRetry() {
  if (!_failed || !_ctx || _sending) return;
  const { record, baseTip } = _failed;
  _upload(record, baseTip);
}

export function groupChessDismissFailed() {
  _failed = null;
  refreshGroupGamesPane();
}

/** Reset a frozen game file (D8): a neutral confirm naming what is
 *  dropped, then the one write the engine accepts against an
 *  unreadable record — the fresh empty schema for the current
 *  pair, bound like every other upload to what it replaces: the
 *  frozen file's tip (an empty one, shared by every damaged
 *  record) and the fingerprint of the damaged content this
 *  confirm was opened against, so a file damaged differently
 *  meanwhile refuses the reset instead of being overwritten
 *  unseen. */
export function groupChessReset() {
  if (!_ctx || _pendingUploads.has(_ctx.groupId) || state.readOnlyMode) return;
  const group = _group();
  if (!group) return;
  const s = _chessState();
  if (!s || s.state !== 'invalid') return;
  const groupId = _ctx.groupId;
  showConfirmAction(
    t('groups.games_reset_confirm_title'),
    t('groups.games_reset_confirm_body'),
    async () => {
      if (_pendingUploads.has(groupId)) return;
      _pendingUploads.add(groupId);
      try {
        await state.sharing.uploadGroupGame(groupId, 'chess',
          emptyGameFile('chess', _pair(group)),
          { baseTip: s.tip, baseFingerprint: s.fingerprint });
      } catch {
        showToast(t('toast.update_failed'), 'error');
      } finally {
        _pendingUploads.delete(groupId);
        _noteActivity();
        _paintNow();
        syncGroupGamesPane();
      }
    },
    null,
    { variant: 'neutral', btnText: t('groups.games_reset') },
  );
}

// ── Keyboard model ──────────────────────────────────────────────
// The solo board's model on this pane's cells (they wear the same
// .chess-hit class under their data-board mark, which is what
// keeps games.js's own handler off them): arrows walk the
// displayed orientation, Enter/Space activate through
// groupChessSquare, Escape clears the selection. Between games
// the retained final board takes the arrows too — reading, as on
// solo's ended board; activation stays inert there, since
// groupChessSquare answers only to a live game.

function _syncGroupRovingTabindex() {
  document.querySelectorAll('#groupsView .groups-group-games .chess-hit').forEach(cell => {
    cell.setAttribute('tabindex', Number(cell.dataset.sq) === _focusSq ? '0' : '-1');
  });
}

document.addEventListener('keydown', (e) => {
  const cell = e.target;
  if (!cell || !cell.classList || !cell.classList.contains('chess-hit')) return;
  if (cell.dataset.board !== 'group') return;
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const s = _chessState();
  if (!s || !_ctx) return;
  const game = s?.record?.game;
  const fin = game ? null : _stubBoard(s.record);
  if ((!game || !s.view) && !fin) return;
  const mySide = (game ? game.players : fin.stub.players).w === _ctx.memberId ? 'w' : 'b';
  const sq = Number(cell.dataset.sq);
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    groupChessSquare(sq);
    return;
  }
  if (e.key === 'Escape') {
    if (_selected >= 0) {
      e.preventDefault();
      _selected = -1; _targets = [];
      refreshGroupGamesPane();
    }
    return;
  }
  let next = -1;
  if (e.key === 'ArrowLeft') next = nextFocusSquare(sq, -1, 0, mySide);
  else if (e.key === 'ArrowRight') next = nextFocusSquare(sq, 1, 0, mySide);
  else if (e.key === 'ArrowUp') next = nextFocusSquare(sq, 0, -1, mySide);
  else if (e.key === 'ArrowDown') next = nextFocusSquare(sq, 0, 1, mySide);
  else if (e.key === 'Home') next = nextFocusSquare(sq, -7, 0, mySide);
  else if (e.key === 'End') next = nextFocusSquare(sq, 7, 0, mySide);
  else return;
  e.preventDefault();
  _focusSq = next;
  const target = document.querySelector(`#groupsView .groups-group-games .chess-hit[data-sq="${next}"]`);
  if (target) target.focus({ preventScroll: true });
  _syncGroupRovingTabindex();
});

document.addEventListener('focusin', (e) => {
  if (e.target && e.target.classList && e.target.classList.contains('chess-hit')
    && e.target.dataset.board === 'group') {
    _focusSq = Number(e.target.dataset.sq);
  }
});

// ── The fast loop (§2.4) ────────────────────────────────────────
// While the Games subview stands open on a live game (chess,
// backgammon or tarot) and the pending action is the opponent's — their
// move, their cube answer, or the between-games slot either
// member may fill — the group's file for the active game is
// polled on its own clock: 1s for the first 30 seconds since the
// last change or interaction, 4s out to 90 seconds, then nothing
// extra — the standing 15s group poll carries it. Paused while
// the document is hidden, while no game is live and none is
// awaited, and on my own turn (my uploads and
// the 15s poll suffice). Single-flight, an immediate first tick,
// and the lifecycle of the message poll: arriving starts it,
// leaving the subview, the group or the tab stops it.

let _loopTimer = null;
let _loopGroupId = null;
let _loopBusy = false;
let _lastActivityAt = 0;

function _noteActivity() { _lastActivityAt = Date.now(); }

function _stopLoop() {
  if (_loopTimer) { clearTimeout(_loopTimer); _loopTimer = null; }
  _loopGroupId = null;
}

function _paneOpen() {
  return !!_ctx && state.currentView === 'groups'
    && !!document.querySelector(`#groupsView .groups-group-games[data-group-id="${CSS.escape(_ctx.groupId)}"]`);
}

function _loopShouldRun() {
  if (!_ctx || _loopGroupId !== _ctx.groupId) return false;
  if (state.currentView !== 'groups' || document.hidden) return false;
  if (!_paneOpen()) return false;
  // The loop serves the game the pane shows — never a hidden
  // one: a game the viewer hid (the visibility setting) is out
  // of the fast loop as it is out of the switcher.
  const active = _effectiveGame();
  if (!active) return false;
  const s = active === 'chess' ? _chessState()
    : active === 'backgammon' ? _bgLoopState() : _tarotLoopState();
  if (!s || (s.state !== 'ok' && s.state !== 'empty')) return false;
  // Waiting on the opponent — never on myself, and never on a
  // frozen or foreign record. A pending cube answer counts:
  // the offeree is the pending actor, so the offerer's pane
  // polls for the answer exactly as for a move.
  return s.pendingActor !== null && s.pendingActor !== undefined
    && s.pendingActor !== _ctx.memberId;
}

/** The backgammon file's installed state, for the loop's
 *  condition (the pane module owns the rendering reads). */
function _bgLoopState() {
  if (!_ctx || !state.sharing?.getGroupGame) return null;
  return state.sharing.getGroupGame(_ctx.groupId, 'backgammon');
}

/** The tarot file's installed state, for the loop's condition
 *  (the pane module owns the rendering reads). */
function _tarotLoopState() {
  if (!_ctx || !state.sharing?.getGroupGame) return null;
  return state.sharing.getGroupGame(_ctx.groupId, 'tarot');
}

/** The fast loop's cadence as a pure function of the wait's age
 *  (milliseconds since the last change or interaction on the
 *  pane): 1s for the first 30 seconds, 4s out to 90 seconds,
 *  then 0 — the fast loop retires and the standing 15s group
 *  poll carries the file from there. */
export function fastLoopDelay(ageMs) {
  if (ageMs < 30 * 1000) return 1000;
  if (ageMs < 90 * 1000) return 4000;
  return 0;
}

function _loopDelay() {
  return fastLoopDelay(Date.now() - _lastActivityAt);
}

async function _loopTick() {
  _loopTimer = null;
  if (!_loopShouldRun()) { _stopLoop(); return; }
  if (!_loopBusy) {
    _loopBusy = true;
    try { await state.sharing.pollGroupGame(_ctx.groupId, _effectiveGame()); }
    catch { /* a failed tick is the 15s poll's to mend */ }
    _loopBusy = false;
  }
  if (!_loopShouldRun()) { _stopLoop(); return; }
  const delay = _loopDelay();
  if (!delay) { _stopLoop(); return; }
  _loopTimer = setTimeout(_loopTick, delay);
}

/** Polling follows the open games pane and nothing else — the
 *  message poll's lifecycle, cloned: groups.js calls this wherever
 *  it syncs the conversation, and leaving (another subview, group
 *  or tab, or the pane unpainted) stops the loop. */
export function syncGroupGamesPane() {
  if (!_paneOpen()) { _stopLoop(); return; }
  if (_loopGroupId !== _ctx.groupId) {
    _stopLoop();
    _loopGroupId = _ctx.groupId;
    _noteActivity();
  }
  if (_loopTimer || _loopBusy) return; // running; the tick re-evaluates
  if (!_loopShouldRun()) return;
  _loopTimer = setTimeout(_loopTick, 0); // the first tick is immediate
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) syncGroupGamesPane();
});

// ── Delegation targets ──────────────────────────────────────────

window.groupGamesSwitch = groupGamesSwitch;
window.groupChessSquare = groupChessSquare;
window.groupChessNew = groupChessNew;
window.groupChessSide = groupChessSide;
window.groupChessResign = groupChessResign;
window.groupChessPromote = groupChessPromote;
window.groupChessPromoCancel = groupChessPromoCancel;
window.groupChessReset = groupChessReset;
window.groupChessRetry = groupChessRetry;
window.groupChessDismissFailed = groupChessDismissFailed;
