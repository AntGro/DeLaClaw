import { lucideIcon } from './icons.js';
import state, { GENERAL_CATEGORY_COLOR, SHARED_CATEGORY, SHARED_CATEGORY_COLOR, ALL_TABS } from './state.js';
import { esc, showToast, showConfirmAction, formatRelativeDate, formatRelativeDay, fetchAll, mdPlainText, renderMd, applySectionGrid, onColorFor, interactionInProgress, autoResizeTextarea, isDesktopLike, isTouchDevice, parseGroupGameHash, groupGameHash } from './utils.js';
import { createRefreshGate } from './refresh-cooldown.js';
import { t, getLang } from './i18n.js';
import { eventSpan, habitDueStatus, instantToDateStr, instantToTimeStr, isDateOnly, isHabitSnoozed, todoDueState, itemEdgeColor, localTimeZone, parseLocalDate, toDateStr } from './calendar-pure.js';
import { sharingGroupCardHtml, sharingGroupStatsHtml, visibleMembers, memberLabel, avatarDot, refreshItemView, groupAvatarImgHtml } from './sharing-ui.js';
import { buildSectionTree, orderKeyOf, compareOrderKeys } from './sections-pure.js';
import { isMasked, privacyChainForItem, privacyChainForNode, privacyKey, privacyMaskHtml, privacyEyeBtn, privacyPathLabel, privacyPathSegments, bucketDisplayName, bucketLabelHtml, privacyLabelEyeKey, PRIVACY_MASK } from './privacy.js';
import { resolveSharedPointers } from './shared-pointers.js';
import { ROUTING_TYPES, sharedItemOrigin, isOwnSharedItem, matchRoutingRule, ruleMatchesOrigin, validRoutingTarget, loadRoutingRules, saveRoutingRules, sortCursors } from './shared-routing.js';
import { bucketPickerTriggerHtml, openBucketPicker, closeBucketPicker } from './bucket-picker.js';
import { MESSAGE_LIMIT, MESSAGE_MAX_CHARS, messageAfterCursor, replyExcerpt } from './group-messages.js';
import { ANNOUNCE_GROUP_ID, TIPS, MASCOT_MEMBER, MASCOT_NAME, mascotAvatarHtml, announceMessages, localized, tipInlineHtml, unreadAnnounceCount, orderedTips, unseenTipCount, loadAnnounceState, saveAnnounceState, loadAnnounceStateLocal, saveAnnounceStateLocal, createAnnounceReader, tipSceneSvg } from './announcements.js';
import { gamesHtml, initGamesPane, gamesSwitch, gamesHashFor, gamesActiveGame, gamesEffectiveGame, parseGamesHash } from './games.js';
import { ensureGamesVisibility, gameIsVisible, gamesAnyVisible } from './games-visibility.js';
import { groupGamesHtml, setGroupGamesContext, setGroupGamesGame, refreshGroupGamesPane, syncGroupGamesPane, groupYourMoveGames, groupGamesActiveGame, groupGamesEffectiveGame } from './group-chess.js';
import { updateScrollEdgeShadows } from './item-utils.js';

// ── Pure groups helpers ──
// Shared-items index, in tab order. The four item types do not share a
// shape: habits carry their fields top-level, while TODOs, events and
// list items wrap theirs in `payload`. Normalising that difference
// here keeps the renderer from caring which file an item came from.
const SHARED_INDEX_TYPES = ['todo', 'habit', 'event', 'list_item'];

function _sharedText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function _sharedDateOnly(value) {
  const d = typeof value === 'string' ? value.slice(0, 10) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const [y, m, day] = d.split('-').map(Number);
  const parsed = new Date(Date.UTC(y, m - 1, day));
  return parsed.getUTCFullYear() === y && parsed.getUTCMonth() === m - 1 && parsed.getUTCDate() === day ? d : null;
}

// An ISO date or instant, as written: a valid calendar day up front
// and a parseable whole. A TODO's due date and its snooze both come
// through here — the snooze can be timed (1h, 3h presets), so it must
// never be coerced to a day, and a member's malformed value reads as
// absent rather than quieting or crashing anything.
function _sharedInstant(value) {
  if (typeof value !== 'string' || !_sharedDateOnly(value)) return null;
  return Number.isFinite(Date.parse(value)) ? value : null;
}

/**
 * One index row's display model: title, the status that
 * matters for its type, and whether it reads as settled (dimmed, sorted
 * last). `span` is the event's viewer-timezone day span, computed by
 * the caller so this stays pure.
 */
function sharedIndexRow(item, todayStr, span) {
  const type = item?.item_type;
  const payload = item?.payload || {};
  let title = '';
  let status = { kind: 'none' };
  let settled = false;
  let dateKey = null;
  // The left edge's inputs, normalised with the rest: a TODO's
  // priority and snooze live in different shapes too (a habit's
  // snooze a local day, a TODO's an instant).
  let priority = null;
  let snoozedUntil = null;
  if (type === 'todo') {
    title = _sharedText(payload.text) || _sharedText(payload.title);
    const due = _sharedInstant(payload.due_date);
    settled = !!item.done;
    dateKey = due;
    priority = typeof payload.priority === 'string' ? payload.priority : null;
    snoozedUntil = _sharedInstant(payload.snooze_until);
    status = settled ? { kind: 'done' } : due ? { kind: 'due', date: due } : { kind: 'none' };
  } else if (type === 'habit') {
    title = _sharedText(item.name);
    const nextDue = _sharedDateOnly(item.next_due);
    settled = !!item.is_finished;
    dateKey = nextDue;
    snoozedUntil = _sharedDateOnly(item.snoozed_until);
    status = settled ? { kind: 'finished' } : nextDue ? { kind: 'next-due', date: nextDue } : { kind: 'none' };
  } else if (type === 'event') {
    title = _sharedText(payload.title);
    settled = !span || span.endDate < todayStr;
    dateKey = span?.startDate || null;
    status = span
      ? { kind: 'event-date', startDate: span.startDate, endDate: span.endDate, allDay: !!payload.all_day, startTs: payload.start_ts || null, endTs: payload.end_ts || null }
      : { kind: 'none' };
  } else if (type === 'list_item') {
    title = _sharedText(payload.text) || _sharedText(payload.title);
    settled = !!item.done;
    status = { kind: settled ? 'checked' : 'unchecked' };
  }
  return { item, type, title, status, settled, dateKey, priority, snoozedUntil, span: span || null };
}

function _sharedTitleOrder(a, b) {
  return a.title.toLowerCase().localeCompare(b.title.toLowerCase())
    || String(a.item.id).localeCompare(String(b.item.id));
}

/**
 * Deterministic row order within a type. Active work comes first, by
 * the date that matters (due, next due, event start), with undated
 * rows after dated ones; settled rows follow, dimmed. Past events run
 * most-recent-first, because the interesting end of that list is the
 * recent one. List items have no date, so they run by title; grouping by the viewer's local category happens once the pointers are known.
 */
function compareSharedIndexRows(a, b) {
  if (a.settled !== b.settled) return a.settled ? 1 : -1;
  if (a.type === 'list_item') return _sharedTitleOrder(a, b);
  if (a.type === 'event' && a.settled) {
    const ae = a.span?.endDate || '';
    const be = b.span?.endDate || '';
    if (ae !== be) return be.localeCompare(ae);
    return _sharedTitleOrder(a, b);
  }
  if (!!a.dateKey !== !!b.dateKey) return a.dateKey ? -1 : 1;
  if (a.dateKey && b.dateKey && a.dateKey !== b.dateKey) return a.dateKey.localeCompare(b.dateKey);
  return _sharedTitleOrder(a, b);
}

/**
 * Group a group's items into the index sections, tab order, empty
 * types omitted. Unknown item types are dropped rather than guessed
 * at — a future file should not render as a broken row.
 */
function buildSharedIndex(items, todayStr, spanFor) {
  const byType = new Map(SHARED_INDEX_TYPES.map(type => [type, []]));
  for (const item of items || []) {
    if (!item || !byType.has(item.item_type) || !item.id) continue;
    const span = item.item_type === 'event' && typeof spanFor === 'function' ? spanFor(item) : null;
    byType.get(item.item_type).push(sharedIndexRow(item, todayStr, span));
  }
  return SHARED_INDEX_TYPES
    .map(type => ({ type, rows: byType.get(type).sort(compareSharedIndexRows) }))
    .filter(section => section.rows.length > 0);
}

/**
 * Group one type's rows under the viewer's local buckets, the way
 * Welcome groups focus TODOs: one flat header per bucket carrying
 * its full path, never nested section headers. Bucket order is the
 * local tree's own (each bucket carries its orderKey — the
 * sort_order chain from the top level down), so the index reads in
 * the order the Todos tab does, not the alphabet's and not first
 * appearance. Rows keep their own order inside a bucket, settled
 * last there rather than collecting at the bottom of the type.
 * Rows whose bucketFor answers null (no pointer yet) form one
 * trailing unplaced group instead of vanishing or pretending to
 * be in General.
 */
function groupSharedRowsByBucket(rows, bucketFor) {
  const byBucket = new Map();
  const unplaced = [];
  for (const row of rows || []) {
    const bucket = bucketFor(row);
    if (!bucket) { unplaced.push(row); continue; }
    if (!byBucket.has(bucket.id)) byBucket.set(bucket.id, { bucket, rows: [] });
    byBucket.get(bucket.id).rows.push(row);
  }
  const compareKeys = (a, b) => {
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) {
      if (a[i] === undefined) return -1;
      if (b[i] === undefined) return 1;
      if (a[i] !== b[i]) return a[i] - b[i];
    }
    return 0;
  };
  const groups = [...byBucket.values()].sort((a, b) =>
    compareKeys(a.bucket.orderKey || [], b.bucket.orderKey || [])
    || String(a.bucket.id).localeCompare(String(b.bucket.id)));
  for (const g of groups) g.rows.sort(compareSharedIndexRows);
  if (unplaced.length) groups.push({ bucket: null, rows: unplaced.sort(compareSharedIndexRows) });
  return groups;
}


/** The reader-local day a message belongs to, or null for a stamp no
 *  clock can read. sent_at is absolute UTC; the separator is local,
 *  so a message near midnight sits under the day its reader lived. */
function messageDayKey(iso) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The tab chip's text: the count itself, capped so three digits
 *  never stretch the chip — 99+ says "a lot" as honestly as 214. */
function unreadBadgeText(total) {
  return total > 99 ? '99+' : String(total || '');
}

/** The spoken form of a merged count: the two parts kept apart —
 *  "3 unread messages, 2 games waiting for your move" — even where
 *  the chip itself shows one summed number. The group row chip and
 *  the tab badge speak through this one composer. */
function spokenCountLabel(messages, games) {
  const parts = [];
  if (messages) parts.push(messages === 1 ? t('groups.messages_unread_one') : t('groups.messages_unread', messages));
  if (games) parts.push(games === 1 ? t('groups.games_badge_one') : t('groups.games_badge_many', games));
  return parts.join(', ');
}

/**
 * Who has seen the latest message: roster members whose cursor reaches
 * it, the author and the reader aside (one wrote it, the other is
 * looking at it). A former member's cursor names nobody the roster
 * still holds, so it speaks for no one. afterCursor is the engine's
 * own log-order comparison, handed in so this stays pure.
 */
function seenByMemberIds(messages, cursors, myId, memberIds, afterCursor) {
  const latest = (messages || [])[messages.length - 1];
  if (!latest) return [];
  const byMember = new Map((cursors || []).map(c => [c.member_id, c]));
  return (memberIds || []).filter(id => id !== myId && id !== latest.author_id
    && byMember.has(id) && !afterCursor(latest, byMember.get(id)));
}

/**
 * Which messages open and close a run of bubbles. Consecutive words
 * from one author on one reader-local day, no more than five minutes
 * apart, read as one utterance: the avatar and name speak once, the
 * bubbles sit closer, and only the run's end takes the squared corner
 * that points at its author. A stamp no clock can read runs alone.
 */
function messageRunFlags(messages) {
  const joins = (a, b) => !!a && !!b && a.author_id === b.author_id
    && messageDayKey(a.sent_at) !== null
    && messageDayKey(a.sent_at) === messageDayKey(b.sent_at)
    && Date.parse(b.sent_at) - Date.parse(a.sent_at) >= 0
    && Date.parse(b.sent_at) - Date.parse(a.sent_at) <= 5 * 60 * 1000;
  return (messages || []).map((message, i) => ({
    first: !joins(messages[i - 1], message),
    last: !joins(message, messages[i + 1]),
  }));
}

// ── End pure groups helpers ──

// ===================================================================
// GROUPS — dedicated tab for managing sharing groups.
// Sidebar lists the groups (+ Add Group at the top); the detail pane shows
// the selected group's management card (members, invite, shared-item count,
// delete/leave) above a read-only index of the items the group holds, whose
// rows click through to each item's own tab. All mutations reuse the
// sharing-ui.js actions through data-action delegation — this module owns
// layout, selection state, and the index, never item editing.
// ===================================================================

let selectedGroupId = null;
let _subscribedTo = null; // the adapter instance subscribed, not a flag: recovery swaps it
let _addMenuOpen = false;

// Dismiss the Add/Join menu on outside click or Escape.
document.addEventListener('click', (e) => {
  if (!_addMenuOpen) return;
  if (e.target?.closest?.('.groups-add-wrap')) return;
  _addMenuOpen = false;
  if (state.currentView === 'groups') renderGroups();
});
document.addEventListener('keydown', (e) => {
  if (!_addMenuOpen || e.key !== 'Escape') return;
  _addMenuOpen = false;
  if (state.currentView === 'groups') renderGroups();
});

// Structural adapter events re-render the whole tab. Item-level changes
// must not: a poll landing mid-invite would wipe the address being typed,
// so they refresh only the items pane and the counts, in place.
const STRUCTURAL_EVENTS = new Set([
  'group-created', 'group-discovered', 'group-deleted', 'group-joined',
  'member-invited', 'member-removed', 'member-joined', 'group-changed',
]);
const ITEM_EVENTS = new Set(['item-added', 'item-updated', 'item-deleted', 'items-changed']);

function ensureSubscribed() {
  if (_subscribedTo === state.sharing || !state.sharing || typeof state.sharing.onUpdate !== 'function') return;
  _subscribedTo = state.sharing;
  state.sharing.onUpdate((event, detail) => {
    if (event === 'games-changed') { _onGamesChanged(detail?.groupId); return; }
    if (event === 'messages-changed') { _onMessagesChanged(detail?.groupId); return; }
    if (event === 'read-cursors-changed') { _onReadCursorsChanged(detail?.groupId); return; }
    if (ITEM_EVENTS.has(event)) {
      if (state.currentView === 'groups') refreshSharedIndex();
      return;
    }
    if (!STRUCTURAL_EVENTS.has(event)) return;
    // Auto-select only on 'group-created' (this device): a group discovered
    // via another device's poll ('group-discovered') must not steal selection.
    if (event === 'group-created' && detail?.group?.id) selectedGroupId = detail.group.id;
    if (event === 'group-deleted' && detail?.groupId === selectedGroupId) selectedGroupId = null;
    // Creating, joining and inviting are this device's own actions and
    // repaint now (an invite just sent should clear its box); every
    // other structural event can arrive from a poll, so it is external
    // — held while something typed is under the user's hands.
    const own = ['group-created', 'group-joined', 'member-invited'].includes(event);
    updateGroupUnreadCounts();
    if (state.currentView === 'groups') renderGroups(false, { external: !own });
  });
}

function skippedGroupItemHtml(s) {
  // A group whose files failed to load transiently this session — shown
  // disabled with a chip instead of being silently dropped; retried
  // automatically (poll discovery and page load). Not selectable: its data
  // isn't loaded.
  return `<div class="groups-list-item groups-list-item-skipped" aria-disabled="true">
    <span class="groups-list-item-icon">${lucideIcon('alert-triangle', 16, 'currentColor')}</span>
    <span class="groups-list-item-text">
      <span class="groups-list-item-name">${esc(s.name)}<span class="sharing-group-skipped-stamp">${lucideIcon('alert-triangle', 14, 'currentColor')} ${t('sharing.group_skipped')}</span></span>
    </span>
  </div>`;
}


// ── Shared-items index ──
// Read-only on purpose: the Group tab answers "what does this group
// hold?", and each row hands over to the surface that already owns
// editing. Item text comes from other members, so titles paint as
// the plain words their markdown reads as (mdPlainText, then esc) —
// never live markup, which would turn another member's links into
// anchors nested inside the row button.

// Each type card wears its tab's own identity — icon, label and the
// colour its Welcome bucket band carries — from ALL_TABS, never a
// second copy of the values.
const SHARED_INDEX_TABS = { todo: 'todos', habit: 'habits', event: 'calendar', list_item: 'lists' };
const SHARED_INDEX_SECTIONS = Object.fromEntries(
  Object.entries(SHARED_INDEX_TABS).map(([type, key]) => [type, ALL_TABS.find(tab => tab.key === key)]));

function _todayStr() {
  const now = new Date();
  return toDateStr(now.getFullYear(), now.getMonth(), now.getDate());
}

function _shortDay(dateStr) {
  return parseLocalDate(dateStr).toLocaleDateString(getLang(), { month: 'short', day: 'numeric' });
}

// ── Index privacy ──
// The index renders what the GROUP holds, but a privacy flag is
// personal: it lives on this device's pointer row and on the bucket
// the pointer sits in, and the group file never carries it. So the
// index needs the pointers and the three category trees beside the
// group items. One batched load per index render — seven narrow
// table reads in parallel, never a query per row — cached so the
// synchronous renderer has something to read and a failed reload can
// keep the last good copy instead of painting everything bare.
//
// Loading always finishes BEFORE the pane paints. Rendering first
// and masking after would flash exactly the titles the user hid,
// which is the one failure this feature can't have; with no copy at
// all, the pane says it's loading rather than guessing.
const INDEX_POINTER_TABLES = {
  todo: { table: 'todos', columns: 'id,shared_id,shared_group_id,category_id,category,privacy,updated_at,sort_order', bucketTable: 'todo_categories', bucketFk: 'category_id' },
  habit: { table: 'habits', columns: 'id,shared_id,shared_group_id,category_id,category,privacy,updated_at,sort_order', bucketTable: 'habit_categories', bucketFk: 'category_id' },
  event: { table: 'events', columns: 'id,shared_id,shared_group_id,privacy,updated_at' },
  list_item: { table: 'list_items', columns: 'id,shared_id,shared_group_id,list_id,privacy,updated_at,sort_order', bucketTable: 'lists', bucketFk: 'list_id' },
};
let _indexPrivacy = null; // { pointers: Map<type, Map<groupId:sharedId, row>>, trees: Map<table, byId> }
let _indexPrivacyLoad = null; // in-flight load, so overlapping renders share one

async function loadIndexPrivacy() {
  if (_indexPrivacyLoad) return _indexPrivacyLoad;
  _indexPrivacyLoad = (async () => {
    try {
      const specs = Object.entries(INDEX_POINTER_TABLES);
      // Names and colours ride along: the same trees that decide
      // masking also label each row with the bucket it lives in here.
      // Lists have no is_protected column (their shared list is an
      // ordinary row), so the columns differ by table.
      const bucketTables = ['todo_categories', 'habit_categories', 'lists'];
      const bucketColumns = table => table === 'lists'
        ? 'id,parent_id,kind,sort_order,privacy,name,color'
        : 'id,parent_id,kind,sort_order,privacy,name,color,is_protected';
      const [pointerRows, bucketRows] = await Promise.all([
        Promise.all(specs.map(([, spec]) => fetchAll(() => state.db.from(spec.table).select(spec.columns)))),
        Promise.all(bucketTables.map(table => fetchAll(() => state.db.from(table).select(bucketColumns(table))))),
      ]);
      const trees = new Map(bucketTables.map((table, i) => [table, buildSectionTree(bucketRows[i] || []).byId]));
      const pointers = new Map();
      specs.forEach(([type, spec], i) => {
        // Duplicates can be sitting here — a read-only boot keeps
        // them all session, and this load isn't sequenced against an
        // in-flight repair. Resolve them with repair's own function
        // rather than letting fetch order overwrite the map: same
        // keeper, and privacy merged so a visible duplicate can't
        // unmask an item whose other copy says hidden.
        const byId = spec.bucketTable ? trees.get(spec.bucketTable) : null;
        const isSharedPlacement = row => {
          const node = byId && spec.bucketFk ? byId.get(row[spec.bucketFk]) : null;
          return node ? node.row.name === SHARED_CATEGORY : row.category === SHARED_CATEGORY;
        };
        const byShared = new Map();
        for (const { keeper } of resolveSharedPointers(pointerRows[i] || [], isSharedPlacement).values()) {
          byShared.set(`${keeper.shared_group_id}:${keeper.shared_id}`, keeper);
        }
        pointers.set(type, byShared);
      });
      // Raw rows ride along for the Routing pane's sort cursors:
      // a routed item joins the bottom of a bucket that holds
      // personal items too, not just pointers.
      _indexPrivacy = { pointers, trees, rows: new Map(specs.map(([type], i) => [type, pointerRows[i] || []])) };
    } catch (e) {
      // Keep the last good copy: stale flags mask almost everything
      // the fresh ones would, and that's far better than none.
      console.warn('loadIndexPrivacy:', e);
    } finally {
      _indexPrivacyLoad = null;
    }
    return _indexPrivacy;
  })();
  return _indexPrivacyLoad;
}

/**
 * The local half of one index row: the masking verdict (the
 * pointer's own flag, then the bucket it sits in here and the
 * sections above it) and that bucket itself, labelled the way
 * Welcome and the calendar day panel label theirs — colour dot and
 * path, hidden segments masked one by one. The bucket is the
 * viewer's, never the sharer's: the payload's origin bucket is
 * often empty and answers the wrong question when it isn't. An
 * item with no pointer yet (sync hasn't planted one) shows normally
 * and carries no bucket, since there's no personal row to carry
 * either a flag or a placement; events have no bucket at all.
 */
function indexRowLocal(group, row) {
  const spec = INDEX_POINTER_TABLES[row.type];
  const pointer = spec && _indexPrivacy?.pointers.get(row.type)?.get(`${group.id}:${row.item.id}`);
  if (!pointer) return { masked: false, key: null, bucket: null };
  const byId = spec.bucketTable ? _indexPrivacy.trees.get(spec.bucketTable) : null;
  let bucketId = spec.bucketFk ? pointer[spec.bucketFk] : null;
  if (byId && (!bucketId || !byId.has(bucketId)) && spec.bucketTable !== 'lists') {
    // Legacy pointers may carry only the category name, exactly as
    // catIdForTodo/catIdForHabit resolve them on their own tabs;
    // anything still unresolved lives in General there, so it says
    // General here too rather than going unlabelled.
    const nodes = [...byId.values()];
    bucketId = nodes.find(n => n.row.name === (pointer.category ?? ''))?.id
      || nodes.find(n => n.row.is_protected && n.row.name === '')?.id
      || bucketId;
  }
  const chain = privacyChainForItem({
    table: spec.table, row: pointer,
    bucketTable: spec.bucketTable, bucketId,
    byId,
  });
  let bucket = null;
  const node = byId && bucketId ? byId.get(bucketId) : null;
  if (node) {
    const emptyIsGeneral = spec.bucketTable !== 'lists';
    const labelFor = n => bucketDisplayName(n.row, { emptyIsGeneral });
    const nodeChain = privacyChainForNode(spec.bucketTable, node.id, byId);
    const masked = isMasked(nodeChain);
    bucket = {
      id: node.id,
      // A top-level bucket keeps its display name (General, Shared);
      // deeper, each masked segment goes dark on its own.
      label: node.parentId
        ? privacyPathLabel(spec.bucketTable, node, byId, labelFor)
        : (masked ? PRIVACY_MASK : labelFor(node)),
      color: node.row.color || GENERAL_CATEGORY_COLOR,
      masked,
      // The bucket's own eye when masked, the nearest masked
      // ancestor's when only a path segment is dots.
      eyeKey: privacyLabelEyeKey(nodeChain),
      // The tree's own ordering key, so category headers follow
      // the order the item's own tab shows.
      orderKey: orderKeyOf(node, byId),
    };
  }
  return { masked: isMasked(chain), key: privacyKey(spec.table, pointer.id), bucket };
}

function sharedStatusHtml(row) {
  const st = row.status;
  const pill = (icon, label, cls = '') =>
    `<span class="groups-shared-status${cls ? ` ${cls}` : ''}">${lucideIcon(icon, 13, 'currentColor')} ${esc(label)}</span>`;
  // No pill for a state the row already shows: open is the default,
  // and done / checked / finished rows are dimmed and struck through.
  // Pills are for dates — the information the title doesn't carry.
  if (st.kind === 'due') {
    const label = isDateOnly(st.date) ? formatRelativeDay(st.date) : formatRelativeDate(new Date(st.date));
    // A snoozed TODO is not overdue while it sleeps, as on the
    // calendar and as the habit below already said. The date stays;
    // the moon says why it is quiet.
    const { snoozed, overdue } = todoDueState(st.date, row.snoozedUntil);
    return pill(snoozed ? 'moon' : overdue ? 'alert-triangle' : 'calendar', t('groups.item_due', label), overdue ? 'is-overdue' : '');
  }
  if (st.kind === 'next-due') {
    // A snoozed habit is not overdue while it sleeps — the tabs say
    // so, and the muted edge beside this pill would contradict a red
    // one. The date stays; the moon says why it is quiet.
    const snoozed = isHabitSnoozed({ snoozed_until: row.snoozedUntil }, _todayStr());
    const overdue = !snoozed && st.date < _todayStr();
    return pill(snoozed ? 'moon' : overdue ? 'alert-triangle' : 'repeat', t('groups.item_next_due', formatRelativeDay(st.date)), overdue ? 'is-overdue' : '');
  }
  if (st.kind === 'event-date') {
    // A timed event crossing midnight attaches each time to its own
    // day — "Dec 21 – Dec 22 · 22:00" reads as Dec 22 at 22:00. The
    // label's end day is the end instant's day, not the last occupied
    // one, so a midnight end isn't misdated by a day.
    const tz = localTimeZone();
    const labelEnd = (!st.allDay && st.endTs) ? (instantToDateStr(st.endTs, tz) || st.endDate) : st.endDate;
    let label;
    if (!st.allDay && st.startDate !== labelEnd && st.startTs && st.endTs) {
      label = `${_shortDay(st.startDate)} ${instantToTimeStr(st.startTs, tz)} – ${_shortDay(labelEnd)} ${instantToTimeStr(st.endTs, tz)}`;
    } else {
      label = st.startDate === labelEnd
        ? formatRelativeDay(st.startDate)
        : `${_shortDay(st.startDate)} – ${_shortDay(labelEnd)}`;
      if (!st.allDay && st.startTs) label += ` · ${instantToTimeStr(st.startTs, tz)}`;
    }
    if (st.allDay) label += ` · ${t('events.all_day')}`;
    return pill(st.allDay ? 'calendar' : 'clock', label, row.settled ? 'is-settled' : '');
  }
  return '';
}

// The row's left edge, in the tabs' state language (itemEdgeColor):
// priority over overdue for TODOs, due status for habits, the event
// colour, muted for list items and for anything settled. Category
// is the header above, never the edge.
function sharedRowEdge(row) {
  const today = _todayStr();
  if (row.type === 'todo') {
    return itemEdgeColor('todo', { settled: row.settled, priority: row.priority, overdue: row.status.kind === 'due' && todoDueState(row.status.date, row.snoozedUntil).overdue });
  }
  if (row.type === 'habit') {
    return itemEdgeColor('habit', { settled: row.settled, habitStatus: habitDueStatus({ next_due: row.dateKey, snoozed_until: row.snoozedUntil }, today) });
  }
  return itemEdgeColor(row.type, { settled: row.settled });
}

function sharedIndexRowHtml(group, row, local) {
  const { masked, key } = local;
  const title = mdPlainText(row.title) || t('groups.untitled_item');
  const firstLine = title.split('\n')[0];
  // One line: title, status, chevron. The category header above
  // says where the item lives, and the sharer isn't shown at all —
  // in a group you belong to, the item matters more than its
  // author, and the meta line cost every row a second line on the
  // phone. Masked, the title attribute goes with the text, the
  // status stays, and the row still clicks through; the
  // destination lands masked, never auto-revealed. The row is a div,
  // not a button — a button can't hold the eye, and parking the eye
  // beside one left it floating on the card tint. The eye sits
  // inline beside the dots, as on the tabs, and reveals only this
  // item; the header's eye, when the bucket is masked, reveals the
  // subtree, and the two can share the screen because they're
  // visibly attached to different things. Delegation takes the
  // closest data-action, so the eye never navigates, and the
  // chevron is the row's real button — the keyboard control, as the
  // calendar pencil is for a day row.
  const openAttrs = `data-action="groups-open-shared-item" data-group-id="${esc(group.id)}" data-item-type="${esc(row.type)}" data-shared-id="${esc(row.item.id)}"`;
  return `<div class="bucket-item groups-shared-row${row.settled ? ' is-settled' : ''}" style="--item-edge:${sharedRowEdge(row)}" ${openAttrs}${masked ? '' : ` title="${esc(title)}"`}>
      <span class="groups-shared-title">${masked ? privacyMaskHtml() + (key ? privacyEyeBtn(key) : '') : esc(firstLine)}</span>
      ${sharedStatusHtml(row)}
      <button type="button" class="groups-shared-go" ${openAttrs} aria-label="${esc(masked ? t('privacy.hidden_content') : title)}">${lucideIcon('chevron-right', 15, 'currentColor')}</button>
    </div>`;
}

/** The index pane for one group, from the items already in memory.
 *  Callers await loadIndexPrivacy() first; without any copy of the
 *  flags this refuses to paint titles at all. */
function sharedIndexHtml(group) {
  if (!_indexPrivacy) return `<p class="setting-hint">${t('common.loading')}</p>`;
  const items = state.sharing.getItems(group.id);
  const tz = localTimeZone();
  const sections = buildSharedIndex(items, _todayStr(), item => eventSpan(item.payload || {}, tz));
  if (!sections.length) {
    return `<div class="groups-shared-empty">
        ${lucideIcon('users', 22, 'var(--muted)')}
        <p>${t('groups.items_empty')}</p>
      </div>`;
  }
  for (const section of sections) {
    for (const row of section.rows) row.local = indexRowLocal(group, row);
  }
  return sections.map(({ type, rows }) => {
    const meta = SHARED_INDEX_SECTIONS[type];
    // Events have no bucket and stay one flat chronological list.
    // Everything else sits under flat bucket headers carrying the
    // full path, exactly as Welcome groups its focus TODOs and due
    // habits; a masked header keeps its eye, which reveals the
    // subtree, and a visible override still shows beneath it.
    const body = type === 'event'
      ? `<div class="groups-shared-rows">${rows.map(row => sharedIndexRowHtml(group, row, row.local)).join('')}</div>`
      : groupSharedRowsByBucket(rows, row => row.local.bucket).map(({ bucket, rows: bucketRows }) => `
        <div class="groups-shared-category" data-bucket-id="${esc(bucket?.id || '')}">
          ${bucket
            ? bucketLabelHtml(bucket.color, bucket.label, bucket.eyeKey)
            : `<div class="welcome-todo-cat-label groups-shared-unplaced"><span class="bucket-label-name">${esc(t('groups.items_not_synced'))}</span></div>`}
          <div class="groups-shared-rows">${bucketRows.map(row => sharedIndexRowHtml(group, row, row.local)).join('')}</div>
        </div>`).join('');
    return `<section class="groups-shared-section" data-shared-type="${type}" data-node-kind="bucket" data-node-id="shared-${type}" style="--cat-color:${meta.color};--cat-on-color:${onColorFor(meta.color)}">
        <h5 class="groups-shared-heading">${lucideIcon(meta.icon, 18)} <span>${t(meta.labelKey)}</span> <span class="groups-shared-count">(${rows.length})</span></h5>
        ${body}
      </section>`;
  }).join('');
}

/** Paint the index pane and lay its type cards out with the tabs' own
 *  grid: applySectionGrid gives every card one block (400px minimum,
 *  700px cap, centred), wraps by the pane's real width and keeps a
 *  ResizeObserver on it, so a poll repaint and a window resize take
 *  the same path. One card alone still stops at the cap via CSS. */
function paintSharedIndex(pane, group) {
  pane.innerHTML = sharedIndexHtml(group);
  applySectionGrid(pane);
}

function _groupMetaText(group) {
  const memberCount = visibleMembers(group).length;
  const itemCount = state.sharing.getItems(group.id).length;
  const memberStr = memberCount === 1 ? t('sharing.member') : t('sharing.members', memberCount);
  const itemStr = itemCount === 1 ? t('sharing.shared_item') : t('sharing.shared_items', itemCount);
  return `${memberStr} \u00b7 ${itemStr}`;
}

/**
 * Refresh the items pane and every count after an item-level change,
 * touching nothing else. The management card keeps its DOM, so an
 * invite being typed keeps its value and its focus.
 */
let _indexRefreshSeq = 0;
function refreshSharedIndex() {
  const layout = document.querySelector('#groupsView .groups-layout');
  if (!layout || !state.sharing) return;
  const groups = state.sharing.getAllGroups();
  for (const group of groups) {
    const meta = layout.querySelector(`.groups-list-item[data-group-id="${CSS.escape(group.id)}"] .groups-list-item-meta`);
    if (meta) meta.textContent = _groupMetaText(group);
  }
  const selected = selectedGroupId ? groups.find(g => g.id === selectedGroupId) : null;
  if (!selected) return;
  const stats = layout.querySelector('.groups-detail .sharing-group-stats');
  if (stats) stats.innerHTML = sharingGroupStatsHtml(selected);
  // Counts land at once; the pane waits for fresh pointers, because
  // the change that triggered this may be the pointer sync planting
  // a row in a hidden bucket. Only the pane's innerHTML moves, so an
  // invite being typed in the card above keeps value and focus. The
  // sequence guard drops a paint that a newer refresh superseded.
  const seq = ++_indexRefreshSeq;
  loadIndexPrivacy().then(() => {
    if (seq !== _indexRefreshSeq || selectedGroupId !== selected.id) return;
    const pane = document.querySelector('#groupsView .groups-layout .groups-shared-index');
    if (pane && pane.dataset.groupId === selected.id) paintSharedIndex(pane, selected);
  });
}

/** Repaint just the index pane from the flags already loaded — a
 *  privacy eye or the idle re-hide changes what's revealed, not
 *  what's stored, so no reload and no touching the card above it. */
function rerenderSharedIndex() {
  const pane = document.querySelector('#groupsView .groups-shared-index');
  const selected = selectedGroupId && state.sharing
    ? state.sharing.getAllGroups().find(g => g.id === selectedGroupId)
    : null;
  if (pane && selected && pane.dataset.groupId === selected.id) paintSharedIndex(pane, selected);
}

const SHARED_POINTER_TABLES = { todo: 'todos', habit: 'habits', event: 'events', list_item: 'list_items' };
const SHARED_DEEP_LINK_TYPES = { todo: 'todo', habit: 'habit', list_item: 'listitem' };

/**
 * Click-through: resolve the shared id to this device's pointer row,
 * then hand over to the surface that owns the item. The lookup goes
 * to the DB rather than the in-memory caches, which may not have
 * loaded yet (TODOs aren't even in shared state). A pointer that
 * sync hasn't planted yet — the creator grace period, say — toasts
 * instead of failing silently.
 */
export async function groupsOpenSharedItem(groupId, itemType, sharedId, el) {
  const table = SHARED_POINTER_TABLES[itemType];
  if (!table || !groupId || !sharedId || el?.dataset.opening) return;
  if (el) el.dataset.opening = '1';
  try {
    // The index already resolved duplicates to repair's keeper, so
    // land on that row; the DB lookup is only for a click the loaded
    // copy can't answer (limit(1) over duplicates is arbitrary).
    let pointerId = _indexPrivacy?.pointers.get(itemType)?.get(`${groupId}:${sharedId}`)?.id;
    if (!pointerId) {
      const { data, error } = await state.db.from(table)
        .select('id').eq('shared_id', sharedId).eq('shared_group_id', groupId).limit(1);
      pointerId = !error && data?.[0]?.id;
    }
    if (!pointerId) { showToast(t('groups.item_not_synced'), 'error'); return; }
    if (itemType === 'event') {
      const item = (state.sharing?.getItems(groupId, 'event') || []).find(i => i.id === sharedId);
      const span = item ? eventSpan(item.payload || {}, localTimeZone()) : null;
      if (!span) { showToast(t('groups.item_not_synced'), 'error'); return; }
      // An event already under way opens on today, not on its first day.
      const today = _todayStr();
      const date = today > span.startDate && today <= span.endDate ? today : span.startDate;
      if (!window.navigateToCalendarEvent?.(pointerId, date)) showToast(t('groups.item_not_synced'), 'error');
      return;
    }
    window.navigateToItem?.(SHARED_DEEP_LINK_TYPES[itemType], pointerId);
  } catch (e) {
    console.warn('groupsOpenSharedItem:', e);
    showToast(t('groups.item_not_synced'), 'error');
  } finally {
    if (el) delete el.dataset.opening;
  }
}

// ── Routing ──
// Where items other members share land here. The pane lists the
// origins actually received — B never sees A's tree, only the buckets
// items arrived from — grouped by member, then type, each origin with
// the bucket of mine it goes to. The sharer is named here, unlike the
// index: a rule is about a person, so hiding who would make the pane
// unusable; the index invariant is untouched. A hidden origin bucket
// reads by its real name, by decision — sharing an item from it shares
// the name with the group. My own hidden target stays dots with its
// eye, exactly as everywhere else.
//
// Item-level polls never repaint this pane (refreshSharedIndex touches
// only the index and the counts), so an open target picker keeps its
// DOM; the counts catch up on the next visit or rule change. The
// picker is the shared bucket picker (bucket-picker.js): my buckets
// in their own colours, Shared in its violet, a hidden bucket dots
// with its eye. The origin side stays uncoloured — the stamp carries
// a name and an id, never the sharer's colour, and inventing one
// would paint a filing system nobody chose.

let _groupSubview = 'items'; // 'items' | 'routing' | 'messages' | 'members' | 'games'
let _routing = null;         // { groupId, rules, myId }
const _routingPending = new Set();

async function loadRouting(group) {
  const [rules, myId] = await Promise.all([
    loadRoutingRules(state.db),
    state.sharing.getCurrentMemberId(group.id).catch(() => null),
  ]);
  _routing = { groupId: group.id, rules, myId };
  return _routing;
}

/** One received item's placement here: its pointer and the bucket row
 *  it sits in, resolved exactly as the index resolves it. */
function routingPlacement(group, type, item) {
  const pointer = _indexPrivacy?.pointers.get(type)?.get(`${group.id}:${item.id}`) || null;
  const bucketId = pointer ? indexRowLocal(group, { type, item }).bucket?.id : null;
  const table = ROUTING_TYPES[type].bucketTable;
  const row = bucketId ? _indexPrivacy.trees.get(table)?.get(bucketId)?.row : null;
  return { pointer, bucket: row || null, inShared: !!pointer && (!row || row.name === SHARED_CATEGORY) };
}

/**
 * The pane's model: member → type → origins received, each with its
 * items and its rule, plus the type's catch-all. Pre-stamp items join
 * the stamped origin of the same name when exactly one carries it, so
 * a bucket does not appear twice for having a history. A rule whose
 * origin has no items left (or whose member left) still appears —
 * rules are never silently dropped. Items with no bucket recorded at
 * all have no origin to name; only the catch-all can take them.
 */
function routingModel(group) {
  const { rules, myId } = _routing;
  const members = new Map();
  const slot = (memberId, type) => {
    if (!members.has(memberId)) members.set(memberId, new Map());
    const byType = members.get(memberId);
    if (!byType.has(type)) byType.set(type, { origins: new Map(), items: [] });
    return byType.get(type);
  };
  for (const item of state.sharing.getItems(group.id)) {
    const type = item.item_type;
    if (!ROUTING_TYPES[type] || isOwnSharedItem(item, myId)) continue;
    const origin = sharedItemOrigin(item);
    if (!origin.member_id) continue;
    const s = slot(origin.member_id, type);
    s.items.push(item);
    if (!origin.bucket_id && typeof origin.bucket_name !== 'string') continue;
    const key = origin.bucket_id ? `id:${origin.bucket_id}` : `name:${origin.bucket_name}`;
    if (!s.origins.has(key)) s.origins.set(key, { origin, items: [] });
    s.origins.get(key).items.push(item);
  }
  const groupRules = rules.filter(r => r.group_id === group.id);
  for (const [memberId, byType] of members) {
    for (const [type, s] of byType) {
      for (const [key, entry] of [...s.origins]) {
        if (entry.origin.bucket_id) continue;
        const stamped = [...s.origins.values()]
          .filter(e => e.origin.bucket_id && e.origin.bucket_name === entry.origin.bucket_name);
        if (stamped.length === 1) {
          stamped[0].items.push(...entry.items);
          s.origins.delete(key);
        }
      }
    }
  }
  for (const rule of groupRules) {
    if (rule.member_id === myId) continue;
    const s = slot(rule.member_id, rule.type);
    if (!rule.catch_all && ![...s.origins.values()].some(e => ruleMatchesOrigin(rule, e.origin))) {
      s.origins.set(`rule:${rule.id}`, {
        origin: { member_id: rule.member_id, bucket_id: rule.bucket_id || null, bucket_name: rule.bucket_name ?? null },
        items: [],
      });
    }
  }
  for (const [memberId, byType] of members) {
    for (const [type, s] of byType) {
      const mine = groupRules.filter(r => r.member_id === memberId && r.type === type);
      s.catchAll = mine.find(r => r.catch_all) || null;
      for (const entry of s.origins.values()) {
        entry.rule = mine.find(r => !r.catch_all && ruleMatchesOrigin(r, entry.origin)) || null;
      }
      s.origins = [...s.origins.values()].sort((a, b) =>
        String(a.origin.bucket_name ?? '').localeCompare(String(b.origin.bucket_name ?? '')));
    }
  }
  return members;
}

/** My buckets for one type, tree order: colour, path segment-masked
 *  (whole and in pieces, so the picker can mute the ancestors), and
 *  the eye of any dots in that path. */
function routingBucketOptions(type) {
  const table = ROUTING_TYPES[type].bucketTable;
  const byId = _indexPrivacy?.trees.get(table);
  if (!byId) return [];
  const labelFor = n => bucketDisplayName(n.row, { emptyIsGeneral: table !== 'lists' });
  return [...byId.values()]
    .filter(n => n.kind === 'bucket' && n.row.name !== SHARED_CATEGORY)
    .sort((a, b) => compareOrderKeys(orderKeyOf(a, byId), orderKeyOf(b, byId)))
    .map(n => {
      const segments = privacyPathSegments(table, n, byId, labelFor);
      return {
        id: n.id, row: n.row, segments, label: segments.join(' > '),
        color: n.row.color || GENERAL_CATEGORY_COLOR,
        eyeKey: privacyLabelEyeKey(privacyChainForNode(table, n.id, byId)),
      };
    });
}

function routingTargetHtml(type, rule, attrs) {
  const options = routingBucketOptions(type);
  const table = ROUTING_TYPES[type].bucketTable;
  const byId = _indexPrivacy?.trees.get(table);
  const targetRow = rule ? byId?.get(rule.target_id)?.row : null;
  const broken = !!rule && !validRoutingTarget(targetRow);
  // A hidden target says so under the picker, eye in hand: items
  // routed there mask on arrival, and that must never read as items
  // vanishing. Under, never beside — beside, the note's width pushed
  // the trigger out of its column and stranded the arrow, so the row
  // stopped matching its neighbours. The trigger already wears the
  // dots, so the note does not repeat them. A broken target's note
  // sits in the same place, for the same reason.
  let hiddenNote = '';
  if (rule && !broken) {
    const node = byId.get(rule.target_id);
    const chain = privacyChainForNode(table, node.id, byId);
    if (isMasked(chain)) {
      const eyeKey = privacyLabelEyeKey(chain);
      hiddenNote = `<span class="groups-routing-note groups-routing-hidden">${esc(t('groups.routing_hidden_target'))}${eyeKey ? privacyEyeBtn(eyeKey) : ''}</span>`;
    }
  }
  const target = rule && !broken ? options.find(o => o.id === rule.target_id) : null;
  const label = broken ? t('groups.routing_missing_bucket') : target ? target.label : t('sharing.shared');
  return `<span class="groups-routing-target">
      ${bucketPickerTriggerHtml({
        label,
        color: target ? target.color : SHARED_CATEGORY_COLOR,
        icon: broken ? 'alert-triangle' : null,
        ariaLabel: `${t('groups.routing_goes_to')}: ${label}`,
        attrs: `data-action="groups-routing-target" ${attrs}`,
      })}
      ${broken ? `<span class="groups-routing-note groups-routing-broken">${lucideIcon('alert-triangle', 13, 'currentColor')} ${esc(t('groups.routing_broken'))}</span>` : ''}
      ${hiddenNote}
    </span>`;
}

function routingCountHtml(group, type, items) {
  const inShared = items.filter(item => routingPlacement(group, type, item).inShared).length;
  if (!items.length) return '';
  return `<span class="groups-routing-count">${esc(inShared
    ? t('groups.routing_in_shared', inShared, items.length)
    : items.length === 1 ? t('groups.routing_item_one') : t('groups.routing_items', items.length))}</span>`;
}

function routingHtml(group) {
  if (!_indexPrivacy || _routing?.groupId !== group.id) return `<p class="setting-hint">${t('common.loading')}</p>`;
  const members = routingModel(group);
  if (!members.size) {
    return `<div class="groups-shared-empty">
        ${lucideIcon('git-branch', 22, 'var(--muted)')}
        <p>${t('groups.routing_empty')}</p>
      </div>`;
  }
  const roster = new Map((group.members || []).map(m => [m.member_id, m]));
  const typeOrder = ['todo', 'habit', 'list_item'];
  const cards = [...members.entries()].map(([memberId, byType]) => {
    const member = roster.get(memberId);
    const name = member ? memberLabel(member) : t('groups.routing_former_member');
    const sections = typeOrder.filter(type => byType.has(type)).map(type => {
      const s = byType.get(type);
      const meta = SHARED_INDEX_SECTIONS[type];
      const rows = s.origins.map(entry => {
        const originName = entry.origin.bucket_name === ''
          ? t('common.category_default')
          : (entry.origin.bucket_name ?? t('groups.routing_unnamed_bucket'));
        const attrs = `data-group-id="${esc(group.id)}" data-member-id="${esc(memberId)}" data-item-type="${type}" data-bucket-id="${esc(entry.origin.bucket_id || '')}" data-bucket-name="${esc(entry.origin.bucket_name ?? '')}" data-has-bucket-name="${typeof entry.origin.bucket_name === 'string' ? '1' : ''}"`;
        return `<div class="groups-routing-row">
            <span class="groups-routing-origin">${lucideIcon('folder', 14, 'currentColor')} <span class="groups-routing-origin-name">${esc(originName)}</span> ${routingCountHtml(group, type, entry.items)}</span>
            <span class="groups-routing-arrow">${lucideIcon('arrow-right', 14, 'var(--muted)')}</span>
            ${routingTargetHtml(type, entry.rule, attrs)}
          </div>`;
      }).join('');
      // The catch-all takes what no origin rule does — other buckets,
      // and old items with no bucket recorded.
      const rest = s.items.filter(item => !s.origins.some(e => e.rule && e.items.includes(item)));
      const catchAttrs = `data-group-id="${esc(group.id)}" data-member-id="${esc(memberId)}" data-item-type="${type}" data-catch-all="1"`;
      return `<div class="groups-routing-type">
          <h6 class="groups-routing-type-name">${lucideIcon(meta.icon, 14, 'currentColor')} ${t(meta.labelKey)}</h6>
          ${rows}
          <div class="groups-routing-row groups-routing-catchall">
            <span class="groups-routing-origin">${lucideIcon('layers', 14, 'currentColor')} <span class="groups-routing-origin-name">${esc(t('groups.routing_anything_else'))}</span> ${routingCountHtml(group, type, rest)}</span>
            <span class="groups-routing-arrow">${lucideIcon('arrow-right', 14, 'var(--muted)')}</span>
            ${routingTargetHtml(type, s.catchAll, catchAttrs)}
          </div>
        </div>`;
    }).join('');
    return `<section class="groups-routing-card">
        <h5 class="groups-routing-member">${member ? avatarDot(member, 22) : lucideIcon('users', 16, 'currentColor')} <span>${esc(name)}</span></h5>
        ${sections}
      </section>`;
  }).join('');
  return `<p class="setting-hint groups-routing-hint">${t('groups.routing_hint')}</p>${cards}`;
}

function paintRouting(group) {
  closeBucketPicker(); // the pane it anchored to is about to be replaced
  const pane = document.querySelector('#groupsView .groups-routing');
  if (pane && pane.dataset.groupId === group.id) pane.innerHTML = routingHtml(group);
}

/** One routing row, resolved from its trigger: the rule standing on it
 *  and the rules that would stand beside a new one. The picker and the
 *  apply both ask here, so the row opened is the row written. */
function routingRow(el) {
  const groupId = el?.dataset.groupId;
  const group = state.sharing?.getAllGroups().find(g => g.id === groupId);
  if (!group || _routing?.groupId !== groupId) return null;
  const { memberId, itemType: type } = el.dataset;
  const catchAll = el.dataset.catchAll === '1';
  const key = `${groupId}:${memberId}:${type}:${catchAll ? '*' : el.dataset.bucketId || el.dataset.bucketName}`;
  const sameRule = r => r.group_id === groupId && r.member_id === memberId && r.type === type
    && (catchAll ? r.catch_all : !r.catch_all && ruleMatchesOrigin(r, {
      bucket_id: el.dataset.bucketId || null,
      bucket_name: el.dataset.hasBucketName ? el.dataset.bucketName : null,
    }));
  return {
    group, groupId, memberId, type, catchAll, key,
    others: _routing.rules.filter(r => !sameRule(r)),
    existing: _routing.rules.find(sameRule),
  };
}

/**
 * The target trigger tapped: Shared in its violet above the divider,
 * then my buckets for the type in tree order and their own colours.
 * A broken rule checks no row — its bucket is not there to check — so
 * picking Shared still removes it. Re-picking the standing bucket
 * retries the rule's moves instead of doing nothing: an item can sit
 * in Shared under a standing rule — it landed before the rule synced
 * to this device, say — and normal sync never re-routes an existing
 * pointer, so without this the only retry was removing the rule and
 * making it again. Shared with no rule standing stays the no-op.
 */
export function groupsRoutingTarget(el) {
  const row = routingRow(el);
  if (!row || _routingPending.has(row.key)) return;
  const { type, existing } = row;
  const byId = _indexPrivacy?.trees.get(ROUTING_TYPES[type].bucketTable);
  const selectedValue = !existing ? ''
    : validRoutingTarget(byId?.get(existing.target_id)?.row) ? existing.target_id : null;
  openBucketPicker(el, {
    selectedValue,
    // A function, so an eye reveal inside the picker repaints fresh names.
    options: () => [
      { value: '', name: t('sharing.shared'), color: SHARED_CATEGORY_COLOR, separate: true },
      ...routingBucketOptions(type).map(o => ({
        value: o.id,
        name: o.segments[o.segments.length - 1] || '',
        path: o.segments.slice(0, -1).join(' > '),
        color: o.color,
        eyeKey: o.eyeKey,
      })),
    ],
    onPick: (value) => { if (value !== selectedValue || value) applyRoutingTarget(el, value, value === selectedValue); },
  });
}

/**
 * A target picked. Shared removes the rule and moves nothing. A real
 * bucket asks before moving what is already here — the counts are the
 * point, since a pre-stamp TODO may carry an editor's bucket — with
 * the dispatched sweep as an explicit extra: where an item was put by
 * hand is recorded nowhere, so that sweep takes hand-placed and
 * settled items too, and says so. Nothing to move, no modal. A retry
 * — the standing bucket picked again — runs this same path for the
 * rule already standing, so the counts, the sweep offer and the
 * pending guard are the fresh apply's own, never a second copy.
 */
async function applyRoutingTarget(el, value, retry = false) {
  const row = routingRow(el);
  if (!row) return;
  const { group, groupId, memberId, type, catchAll, key, others, existing } = row;
  if (_routingPending.has(key)) return;
  // Only a valid standing bucket can be re-picked; anything else the
  // picker hands over is a change, broken rule and Shared included.
  retry = retry && !!existing && existing.target_id === value;

  const commit = async (rule, moves) => {
    if (_routingPending.has(key)) return;
    _routingPending.add(key);
    el.disabled = true;
    try {
      // A retry writes pointers only, never the rules blob: the blob
      // merges newer-wins whole, so rewriting it unchanged — from a
      // copy loaded when this pane opened — could clobber another
      // device's concurrent rule edit with a newer stamp on older
      // rules. The standing rule needs no save to keep standing.
      if (!retry) {
        const rules = rule ? [...others, rule] : others;
        await saveRoutingRules(state.db, rules);
        _routing.rules = rules;
      }
      if (moves?.length) {
        const spec = ROUTING_TYPES[type];
        const cursors = sortCursors(_indexPrivacy?.rows.get(type) || [], spec.fk);
        const target = _indexPrivacy.trees.get(spec.bucketTable).get(rule.target_id).row;
        let failed = 0;
        for (const { pointer } of moves) {
          const patch = { [spec.fk]: target.id, sort_order: cursors.next(target.id) };
          if (spec.nameField) patch[spec.nameField] = target.name ?? '';
          const { error } = await state.db.from(spec.pointerTable).update(patch).eq('id', pointer.id);
          if (error) { failed++; console.warn('routing move:', error); }
        }
        if (failed) showToast(t('groups.routing_move_failed', failed), 'error');
        await loadIndexPrivacy();
        // The pointers moved, but nothing else knows: the shared sync
        // sees no planted or dropped pointer and no content change, so
        // it would report nothing, and the item's tab renders from its
        // cache on a switch — the items would still sit in Shared there
        // until an incidental refresh. Re-read the affected type alone,
        // as the sync does for a type it reports. A refresh that fails
        // is not a failed rule: the writes above already landed.
        if (failed < moves.length) {
          await refreshItemView(type).catch(e => console.warn('routing refresh:', e));
        }
      }
    } catch (e) {
      console.warn('groupsRoutingTarget:', e);
      showToast(t('groups.routing_save_failed'), 'error');
      await loadRouting(group).catch(() => {});
    } finally {
      _routingPending.delete(key);
      paintRouting(group);
    }
  };

  if (!value) {
    if (existing) await commit(null, []);
    return;
  }
  // A retry governs by the rule as it stands, not one rebuilt from the
  // row's dataset — a name-only rule whose origin has since arrived
  // stamped must claim exactly what it claims at landing.
  const rule = retry ? existing : {
    id: existing?.id || crypto.randomUUID(),
    group_id: groupId, type, member_id: memberId,
    bucket_id: catchAll ? null : (el.dataset.bucketId || null),
    bucket_name: catchAll || !el.dataset.hasBucketName ? null : el.dataset.bucketName,
    ...(catchAll ? { catch_all: true } : {}),
    target_id: value,
  };
  // What the rule governs, judged by the matcher itself against the
  // rules that will stand beside it — a catch-all never claims an
  // item a specific origin already takes.
  const governed = state.sharing.getItems(groupId)
    .filter(item => item.item_type === type
      && matchRoutingRule([...others, rule], { groupId, type, item, myMemberId: _routing.myId })?.id === rule.id)
    .map(item => ({ item, ...routingPlacement(group, type, item) }))
    .filter(p => p.pointer && p.bucket?.id !== rule.target_id);
  const inShared = governed.filter(p => p.inShared);
  const dispatched = governed.filter(p => !p.inShared);
  // Outstanding, for a retry, is still in Shared and nothing else. An
  // item placed elsewhere was put there — by hand, or by a sweep
  // declined at apply time — and a rule only chooses the landing, so
  // dispatched items alone never prompt: the sweep rides along as the
  // explicit extra only when Shared stragglers open the modal. Quiet
  // means quiet, too — no modal, no save, no repaint owed.
  if (retry && !inShared.length) return;
  if (!inShared.length && !dispatched.length) { await commit(rule, []); return; }
  const targetLabel = routingBucketOptions(type).find(o => o.id === rule.target_id)?.label || '';
  showConfirmAction(
    t('groups.routing_apply_title'),
    inShared.length
      ? (inShared.length === 1 ? t('groups.routing_apply_shared_one', targetLabel) : t('groups.routing_apply_shared', inShared.length, targetLabel))
      : t('groups.routing_apply_future', targetLabel),
    async (sweep) => { await commit(rule, sweep ? governed : inShared); },
    null,
    {
      variant: 'neutral',
      btnText: t('groups.routing_apply_btn'),
      iconSvg: lucideIcon('git-branch', 28),
      btnIconSvg: lucideIcon('check', 15, 'currentColor'),
      ...(dispatched.length ? {
        toggleLabel: dispatched.length === 1 ? t('groups.routing_apply_dispatched_one') : t('groups.routing_apply_dispatched', dispatched.length),
        toggleChecked: false,
      } : {}),
      onCancel: () => paintRouting(group),
    },
  );
}

// ── Conversation ──
// The one viewport-filling pane: the log scrolls inside its own card
// and the composer sits in flow below it, so no scroll position can
// put the composer over a word of the log — a sticky bar in page flow
// always covers the strip passing under it, reserved padding or not.
// The log alone repaints on a poll — the composer
// sits outside it, so a draft, its focus and its caret are never in
// a repaint's reach — and an open inline edit holds even the log's
// repaint until it closes, the way the refresh gate holds a typed
// invite. Messages are unmaskable by decision: a conversation the
// user opened is what they came to read, and nothing outside this
// pane (Welcome, toasts, the title) ever carries a word of it, only
// counts.

const _messageDrafts = new Map();   // groupId -> unsent text, this session
const _sendPending = new Set();     // groupIds whose send has not staged yet
const _messagePending = new Set();  // message ids with a retry/edit/delete in flight
let _conversationMe = null;         // { groupId, member } — resolved with the pane
let _editingMessage = null;         // { groupId, messageId, text }
let _replyTo = null;                // { groupId, id, author_id, author_name, excerpt } — the quote the next send carries
let _quoteFlashTimer = null;        // the tap-a-quote highlight's off switch
let _logRefreshHeld = false;
let _pollingGroupId = null;
let _renderedMessageIds = new Set();
let _newMessageCount = 0;
let _logScrollRestore = null; // { groupId, top, stick } — taken before a whole-tab repaint replaces the log

function _conversationGroup() {
  return selectedGroupId && state.sharing
    ? state.sharing.getAllGroups().find(g => g.id === selectedGroupId) || null
    : null;
}
function _conversationOpen(groupId) {
  return state.currentView === 'groups' && _groupSubview === 'messages'
    && selectedGroupId === groupId
    && !!document.querySelector(`#groupsView .groups-conversation[data-group-id="${CSS.escape(groupId)}"]`);
}
function _myMember(group) {
  return _conversationMe?.groupId === group.id ? _conversationMe.member : null;
}
function _canWrite(group) {
  const me = _myMember(group);
  return !state.readOnlyMode && !!me && (!me.status || me.status === 'joined');
}
function _messagesLog() {
  return document.querySelector('#groupsView .groups-messages-log');
}
// Near the end of the log itself, the only thing that scrolls here.
function _nearLogBottom(log = _messagesLog()) {
  return !log || log.scrollHeight - (log.scrollTop + log.clientHeight) < 180;
}
// The latest message on screen is read, wherever the log's bottom
// sits — a long latest bubble can be plainly in view while its end,
// the seen-by line and the log's padding run past the near-bottom
// threshold. On screen means inside the log's own box and the window,
// never merely laid out somewhere in the scrolled-away history.
function _latestMessageVisible() {
  const log = _messagesLog();
  const rows = document.querySelectorAll('#groupsView .groups-message');
  const last = rows[rows.length - 1];
  if (!log || !last) return false;
  const r = last.getBoundingClientRect();
  const box = log.getBoundingClientRect();
  return r.top < Math.min(box.bottom, window.innerHeight) && r.bottom > Math.max(box.top, 0);
}
function _scrollConversationToBottom() {
  const log = _messagesLog();
  if (log) log.scrollTop = log.scrollHeight;
}
// A whole-tab repaint builds a fresh log at its top; the reader's
// place is taken before the old one goes and given back in
// syncGroupConversation, stuck to the end if that is where they were.
function _captureLogScroll() {
  const log = _messagesLog();
  const conv = document.querySelector('#groupsView .groups-conversation');
  _logScrollRestore = log && conv
    ? { groupId: conv.dataset.groupId, top: log.scrollTop, stick: _nearLogBottom(log) }
    : null;
}

function _messageDayLabel(dayKey) {
  const today = _todayStr();
  if (dayKey === today) return t('common.today');
  const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1);
  if (dayKey === toDateStr(yesterday.getFullYear(), yesterday.getMonth(), yesterday.getDate())) {
    return t('common.yesterday');
  }
  const date = parseLocalDate(dayKey);
  return date.toLocaleDateString(getLang(), {
    weekday: 'long', day: 'numeric', month: 'long',
    ...(date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
  });
}

// Who could be named under the latest message, and who has been:
// the roster aside from its author and the reader. One computation
// for the line and the modal it opens, so they can never disagree.
function _seenData(group, messages) {
  const me = _myMember(group);
  const roster = visibleMembers(group);
  const latest = messages[messages.length - 1];
  if (!latest) return { seen: [], unseen: [] };
  const ids = new Set(seenByMemberIds(messages, state.sharing.getReadCursors(group.id),
    me?.member_id || null, roster.map(m => m.member_id), messageAfterCursor));
  const eligible = roster.filter(m => m.member_id !== latest.author_id && m.member_id !== me?.member_id);
  return {
    seen: eligible.filter(m => ids.has(m.member_id)),
    unseen: eligible.filter(m => !ids.has(m.member_id)),
  };
}

const SEEN_NAMES_MAX = 3;    // names past this become a count
const SEEN_AVATARS_MAX = 5;  // the stack never grows with the group

function _seenByHtml(group, messages) {
  const { seen, unseen } = _seenData(group, messages);
  if (!seen.length) return '';
  // Three readers are people; twelve are a number. The line is one
  // quiet button either way — the full list, not-seen included, is a
  // tap away, and fifty members lay out exactly as five do.
  const label = seen.length <= SEEN_NAMES_MAX
    ? t('groups.messages_seen_by', seen.map(m => memberLabel(m)).join(', '))
    : t('groups.messages_seen_count', seen.length, seen.length + unseen.length);
  return `<button type="button" class="groups-message-seen-btn" data-action="groups-message-seen" data-group-id="${esc(group.id)}"><span class="groups-message-seen-avatars">${seen.slice(0, SEEN_AVATARS_MAX).map(m => avatarDot(m, 18)).join('')}</span> ${esc(label)}</button>`;
}

export function groupsMessageSeen(groupId) {
  const group = state.sharing?.getAllGroups().find(g => g.id === groupId);
  if (!group) return;
  const { seen, unseen } = _seenData(group, state.sharing.getMessages(groupId));
  document.getElementById('groupsSeenModal')?.remove();
  const section = (title, members) => members.length ? `<h3 class="groups-seen-heading">${esc(title)}</h3>
      <div class="sharing-members">${members.map(m => `<div class="sharing-member">${avatarDot(m, 24)}<span class="sharing-member-email">${esc(memberLabel(m))}</span></div>`).join('')}</div>` : '';
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay visible';
  overlay.id = 'groupsSeenModal';
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  overlay.innerHTML = `<div class="modal groups-seen-modal">
    <h2>${lucideIcon('eye', 20)} ${t('groups.messages_seen_title')}</h2>
    <div class="groups-seen-scroll">
      ${section(t('groups.messages_seen_section', seen.length), seen)}
      ${section(t('groups.messages_not_seen_section', unseen.length), unseen)}
    </div>
    <div class="modal-actions">
      <button class="modal-save" data-action="close-modal" data-modal-id="groupsSeenModal">${t('common.close')}</button>
    </div>
  </div>`;
  document.getElementById('app').appendChild(overlay);
}

/** A quoted author's name, resolved exactly like a bubble's byline:
 *  the roster name while they are a member, the send-time snapshot
 *  (or the former-member label) after they have gone. */
function _quoteAuthorName(group, ref) {
  const member = visibleMembers(group).find(m => m.member_id === ref.author_id);
  return member ? memberLabel(member) : (ref.author_name || t('groups.routing_former_member'));
}

/** The composer's reply bar: who is being answered, the excerpt the
 *  send will quote, and the way out. It lives inside the composer
 *  wrap, above the input row — in flow, like the composer itself. */
function _replyBarHtml(group) {
  if (!_replyTo || _replyTo.groupId !== group.id || !_canWrite(group)) return '';
  return `<div class="groups-composer-reply">
      <span class="groups-composer-reply-main">
        <span class="groups-composer-reply-label">${esc(t('groups.messages_reply_to', _quoteAuthorName(group, _replyTo)))}</span>
        <span class="groups-composer-reply-excerpt">${esc(_replyTo.excerpt)}</span>
      </span>
      <button type="button" class="groups-message-action groups-composer-reply-cancel" data-action="groups-message-reply-cancel" title="${esc(t('groups.messages_reply_cancel'))}" aria-label="${esc(t('groups.messages_reply_cancel'))}">${lucideIcon('x', 14, 'currentColor')}</button>
    </div>`;
}

/** Repaint just the reply bar inside the standing composer — the
 *  composer is never repainted wholesale (a poll must not reach the
 *  draft, its focus or its caret), so aiming or dropping a reply
 *  touches this one strip and nothing else. */
function _paintReplyBar() {
  const wrap = document.querySelector('#groupsView .groups-composer-wrap');
  const group = _conversationGroup();
  if (!wrap || !group) return;
  wrap.querySelector('.groups-composer-reply')?.remove();
  const html = _replyBarHtml(group);
  if (html) wrap.querySelector('.groups-composer')?.insertAdjacentHTML('beforebegin', html);
}

function _messageHtml(group, message, run = { first: true, last: true }) {
  const me = _myMember(group);
  const mine = !!me && message.author_id === me.member_id;
  const member = visibleMembers(group).find(m => m.member_id === message.author_id);
  // The roster name while they are a member, the send-time snapshot
  // after they leave — their words stay theirs either way.
  const name = member ? memberLabel(member) : (message.author_name || t('groups.routing_former_member'));
  const avatar = member ? avatarDot(member, 28)
    : `<span class="groups-message-former-avatar">${avatarDot({ member_id: message.author_id, display_name: name }, 28)}</span>`;
  const time = new Date(message.sent_at).toLocaleTimeString(getLang(), { hour: '2-digit', minute: '2-digit' });
  const canWrite = _canWrite(group);
  const isCreator = !!me && (me.role === 'creator' || me.role === 'owner');
  const editing = _editingMessage?.groupId === group.id && _editingMessage.messageId === message.id;
  // Reply is everyone's action — any message in the log can be
  // answered — where edit stays the author's and delete the author's
  // or the creator's. All three ride the one actions row, so the
  // hover reveal on desktop covers reply with the rest.
  const actions = canWrite && !editing ? `<span class="groups-message-actions">
      <button type="button" class="groups-message-action" data-action="groups-message-reply" data-group-id="${esc(group.id)}" data-message-id="${esc(message.id)}" title="${esc(t('groups.messages_reply'))}" aria-label="${esc(t('groups.messages_reply'))}">${lucideIcon('reply', 14, 'currentColor')}</button>
      ${mine && message.status !== 'failed' ? `<button type="button" class="groups-message-action" data-action="groups-message-edit" data-group-id="${esc(group.id)}" data-message-id="${esc(message.id)}" title="${esc(t('common.edit'))}" aria-label="${esc(t('common.edit'))}">${lucideIcon('pencil', 14, 'currentColor')}</button>` : ''}
      ${mine || isCreator ? `<button type="button" class="groups-message-action" data-action="groups-message-delete" data-group-id="${esc(group.id)}" data-message-id="${esc(message.id)}" title="${esc(t('common.delete'))}" aria-label="${esc(t('common.delete'))}">${lucideIcon('trash-2', 14, 'currentColor')}</button>` : ''}
    </span>` : '';
  // The quote a reply carries: the stored snapshot, never a fresh
  // read of the original — the author resolves like a byline (roster
  // name while a member, the snapshot after), the words are the
  // excerpt as sent, escaped plain text. Tapping it jumps to the
  // original when the original is still in the log.
  const quote = message.reply_to ? `<button type="button" class="groups-message-quote" data-action="groups-message-quote-jump" data-group-id="${esc(group.id)}" data-message-id="${esc(message.reply_to.id)}">
        <span class="groups-message-quote-author">${esc(_quoteAuthorName(group, message.reply_to))}</span>
        <span class="groups-message-quote-text">${esc(message.reply_to.excerpt)}</span>
      </button>` : '';
  const body = editing ? `<div class="groups-message-editor">
      <textarea class="groups-message-edit-input" data-action="groups-message-edit-input" data-group-id="${esc(group.id)}" data-message-id="${esc(message.id)}" rows="2">${esc(_editingMessage.text)}</textarea>
      <span class="groups-message-editor-btns">
        <button type="button" class="btn" data-action="groups-message-edit-cancel">${t('common.cancel')}</button>
        <button type="button" class="btn groups-message-save" data-action="groups-message-edit-save" data-group-id="${esc(group.id)}" data-message-id="${esc(message.id)}">${t('common.save')}</button>
      </span>
    </div>`
    : `<div class="groups-message-text">${renderMd(message.text)}</div>`;
  const status = message.status === 'sending'
    ? `<span class="groups-message-state">${lucideIcon('clock', 12, 'currentColor')} ${t('groups.messages_sending')}</span>`
    : message.status === 'failed' ? `<span class="groups-message-state is-failed">${lucideIcon('alert-triangle', 12, 'currentColor')} ${t('groups.messages_failed')}
        <button type="button" class="groups-message-retry" data-action="groups-message-retry" data-group-id="${esc(group.id)}" data-message-id="${esc(message.id)}">${lucideIcon('rotate-ccw', 12, 'currentColor')} ${t('groups.messages_retry')}</button></span>`
    : '';
  // Own words need no byline — the side they sit on is the byline.
  // Everyone else is named once per run, above their first bubble,
  // in plain text colour: a name is not a link.
  const byline = !mine && run.first ? `<div class="groups-message-meta">
        <span class="groups-message-author">${esc(name)}</span>
        ${member ? '' : `<span class="groups-message-former">${t('groups.routing_former_member')}</span>`}
      </div>` : '';
  return `<article class="groups-message${mine ? ' is-mine' : ''}${run.first ? ' is-run-first' : ''}${run.last ? ' is-run-last' : ''}${message.status === 'failed' ? ' is-failed' : ''}" data-message-id="${esc(message.id)}">
    <span class="groups-message-reply-gutter" aria-hidden="true">${lucideIcon('reply', 15, 'currentColor')}</span>
    ${mine ? '' : run.first ? avatar : '<span class="groups-message-avatar-spacer" aria-hidden="true"></span>'}
    <div class="groups-message-main">
      ${byline}
      <div class="groups-message-bubble">
        ${quote}
        ${body}
        <div class="groups-message-foot">
          <time class="groups-message-time" datetime="${esc(message.sent_at)}">${esc(time)}</time>
          ${message.edited_at ? `<span class="groups-message-edited">(${t('groups.messages_edited')})</span>` : ''}
          ${status}
          ${actions}
        </div>
      </div>
    </div>
  </article>`;
}

function _messagesLogHtml(group) {
  const messages = state.sharing.getMessages(group.id);
  _renderedMessageIds = new Set(messages.map(m => m.id));
  if (!messages.length) {
    return `<div class="page-empty-state groups-messages-empty">
        <div class="empty-icon">${lucideIcon('message-square', 48, 'var(--muted)')}</div>
        <h3>${t('groups.messages_empty_title')}</h3>
        <p>${t('groups.messages_empty_hint')}</p>
      </div>`;
  }
  let day = null;
  const runs = messageRunFlags(messages);
  const parts = [`<p class="groups-messages-kept">${t('groups.messages_kept_note', MESSAGE_LIMIT)}</p>`];
  messages.forEach((message, i) => {
    const key = messageDayKey(message.sent_at);
    if (key && key !== day) {
      day = key;
      parts.push(`<div class="groups-messages-day"><span>${esc(_messageDayLabel(key))}</span></div>`);
    }
    parts.push(_messageHtml(group, message, runs[i]));
  });
  // Receipts speak once, under the latest message — a seen-by under
  // every line would turn the log into a ledger.
  parts.push(`<div class="groups-message-seen">${_seenByHtml(group, messages)}</div>`);
  return parts.join('');
}

function _composerHtml(group) {
  const draft = _messageDrafts.get(group.id) || '';
  const me = _myMember(group);
  const note = state.readOnlyMode ? t('groups.messages_read_only')
    : me && me.status && me.status !== 'joined' ? t('groups.messages_not_joined') : '';
  const disabled = _canWrite(group) ? '' : ' disabled';
  return `<div class="groups-composer-wrap">
    <button type="button" class="groups-messages-new" data-action="groups-messages-jump" hidden></button>
    ${note ? `<p class="groups-composer-note">${lucideIcon('eye', 13, 'currentColor')} ${esc(note)}</p>` : ''}
    ${_replyBarHtml(group)}
    <div class="groups-composer">
      <textarea class="groups-message-input" data-action="groups-message-composer" data-group-id="${esc(group.id)}" rows="1" placeholder="${esc(t('groups.messages_placeholder'))}" aria-label="${esc(t('groups.messages_placeholder'))}"${disabled}>${esc(draft)}</textarea>
      <button type="button" class="btn groups-message-send" data-action="groups-message-send" data-group-id="${esc(group.id)}" aria-label="${esc(t('groups.messages_send'))}" title="${esc(t('groups.messages_send'))}"${disabled || !draft.trim() ? ' disabled' : ''}>${lucideIcon('send', 16, 'currentColor')}</button>
    </div>
    <div class="char-counter groups-message-counter" hidden></div>
  </div>`;
}

// ===================================================================
// ANNOUNCEMENTS — the built-in DeLaClaw group (js/announcements.js).
// Pinned first in the sidebar in every mode, demo included: it is
// bundled content, not a sharing group, so selecting it never touches
// the sharing adapter or a group file. Three subviews of its own —
// Announcements, Tips and Games (js/games.js: chess against the
// built-in bot, the reader's own state like the rest of this group)
// — and no Items, Routing or Members. The conversation pane borrows
// the messaging UI whole, minus the composer: there is no send path
// here at all.
// ===================================================================

/** The Tips subview's own URL: the Groups view's hash plus the
 *  subview, the way #settings/<pane> addresses a Settings pane.
 *  A view link, not an item deep link — parseDeepLink does not
 *  know it; main.js's hash plumbing (the gate, the startup
 *  restore, hashchange, the markdown-link click handler) routes
 *  it here. welcome-1 links to it. */
export const ANNOUNCE_TIPS_HASH = '#groups/tips';

let _announceSubview = 'announcements'; // 'announcements' | 'tips' | 'games'
let _tipOrder = null;           // tip ids in this visit's display order
let _tipIndex = 0;
const _tipPending = new Set();  // tip ids whose seen toggle is saving

/** The reader state session: announcements.js owns the caching
 *  rule (a failed load is never cached, and nothing is written
 *  while the state is unavailable, so a transient Drive error can
 *  never overwrite the stored blob); this view supplies where it
 *  loads from and saves to. It loads from the personal settings
 *  blob, which Drive syncs like any personal table — demo has no
 *  personal Drive to sync, so it reads its localStorage fallback
 *  instead — and it saves nowhere in read-only mode. A failed
 *  save propagates: the reader reverts the change it was
 *  persisting and the callers below surface the standard error
 *  toast, so what the view shows is what Drive holds. */
const _announceReader = createAnnounceReader({
  load: async () => (state.demoMode
    ? loadAnnounceStateLocal(localStorage)
    : await loadAnnounceState(state.db)),
  save: async (value) => {
    if (state.readOnlyMode) return;
    if (state.demoMode) saveAnnounceStateLocal(localStorage, value);
    else await saveAnnounceState(state.db, value);
  },
});

function ensureAnnounceState() { return _announceReader.ensure(); }

/** Unread announcements: everything past the stored cursor — the
 *  whole log until the state has loaded and said otherwise. */
export function announceUnread() {
  const loaded = _announceReader.get();
  return loaded ? unreadAnnounceCount(loaded.last_read_id) : unreadAnnounceCount(null);
}

function announceListItemHtml(selected) {
  const unread = announceUnread();
  return `<button class="groups-list-item groups-list-item-announce${selected ? ' selected' : ''}" data-action="groups-select" data-group-id="${esc(ANNOUNCE_GROUP_ID)}" aria-current="${selected ? 'true' : 'false'}">
    <span class="groups-list-item-icon">${mascotAvatarHtml(22)}</span>
    <span class="groups-list-item-text">
      <span class="groups-list-item-name">${esc(t('groups.announce_name'))}</span>
    </span>
    <span class="groups-list-item-unread" aria-label="${esc(unread === 1 ? t('groups.messages_unread_one') : t('groups.messages_unread', unread))}"${unread ? '' : ' hidden'}>${unread || ''}</span>
  </button>`;
}

function _announceMessageHtml(message, run = { first: true, last: true }) {
  const time = new Date(message.sent_at).toLocaleTimeString(getLang(), { hour: '2-digit', minute: '2-digit' });
  const byline = run.first ? `<div class="groups-message-meta">
        <span class="groups-message-author">${esc(MASCOT_NAME)}</span>
      </div>` : '';
  return `<article class="groups-message${run.first ? ' is-run-first' : ''}${run.last ? ' is-run-last' : ''}">
    ${run.first ? mascotAvatarHtml(28) : '<span class="groups-message-avatar-spacer" aria-hidden="true"></span>'}
    <div class="groups-message-main">
      ${byline}
      <div class="groups-message-bubble">
        <div class="groups-message-text">${renderMd(message.text)}</div>
        <div class="groups-message-foot">
          <time class="groups-message-time" datetime="${esc(message.sent_at)}">${esc(time)}</time>
        </div>
      </div>
    </div>
  </article>`;
}

function announceLogHtml() {
  const messages = announceMessages(getLang());
  if (!messages.length) return '';
  let day = null;
  const runs = messageRunFlags(messages);
  const parts = [];
  messages.forEach((message, i) => {
    const key = messageDayKey(message.sent_at);
    if (key && key !== day) {
      day = key;
      parts.push(`<div class="groups-messages-day"><span>${esc(_messageDayLabel(key))}</span></div>`);
    }
    parts.push(_announceMessageHtml(message, runs[i]));
  });
  return parts.join('');
}

function announceConversationHtml() {
  return `<section class="groups-conversation groups-announce-conversation">
    <div class="groups-messages-log scroll-edge-host">${announceLogHtml()}</div>
    <p class="groups-composer-note groups-announce-note">${lucideIcon('lock', 13, 'currentColor')} ${esc(t('groups.announce_read_only'))}</p>
  </section>`;
}

/** The subview the pane can actually show: the standing one,
 *  except that a Games standing whose games the reader has all
 *  hidden (the visibility setting) reads as Announcements — the
 *  chip is gone, so the pane cannot sit on it. */
function announceEffectiveSubview() {
  return _announceSubview === 'games' && !gamesAnyVisible() ? 'announcements' : _announceSubview;
}

function announceSubviewHtml() {
  const tabs = [
    ['announcements', 'megaphone', 'groups.announce_subview'],
    ['tips', 'lightbulb', 'groups.subview_tips'],
    // The Games chip exists only while a game does: hide all
    // three (or the master switch) and the subview goes with it.
    ...(gamesAnyVisible() ? [['games', 'board-games', 'groups.subview_games']] : []),
  ];
  const active = announceEffectiveSubview();
  return `<div class="page-filters groups-subviews" role="tablist">${tabs.map(([key, icon, label]) =>
    `<button type="button" class="filter-btn${active === key ? ' active' : ''}" role="tab" aria-selected="${active === key}" data-action="groups-announce-subview" data-subview="${key}">${lucideIcon(icon, 14, 'currentColor')} ${t(label)}</button>`).join('')}</div>`;
}

function _tipLabels() {
  return {
    work: esc(t('groups.tip_scene_work')), home: esc(t('groups.tip_scene_home')),
    personal: esc(t('groups.tip_scene_personal')), projects: esc(t('groups.tip_scene_projects')),
    hint: esc(t('groups.tip_scene_drag_hint')),
    visit: esc(t('groups.tip_scene_visit')), today: esc(t('groups.tip_scene_today')),
    becomes: esc(t('groups.tip_scene_becomes')),
    // The miniature page speaks with the app's own strings: the tab
    // names, the TODOs toolbar and card stats, one item per bucket.
    tabs: ['nav.today', 'nav.todos', 'nav.habits', 'nav.flashcards', 'nav.lists', 'nav.calendar', 'nav.groups'].map(k => esc(t(k))),
    pending: esc(t('todos.pending')), sort: esc(t('todos.sort_manual')),
    addTodo: esc(t('todos.add_todo_placeholder')),
    pendingWord: esc(t('todos.pending').toLowerCase()), doneWord: esc(t('todos.done').toLowerCase()),
    doneLabel: esc(t('todos.done')),
    itemWork: esc(t('groups.tip_scene_item_work')), itemProjects: esc(t('groups.tip_scene_item_projects')),
    itemHome: esc(t('groups.tip_scene_item_home')), itemPersonal: esc(t('groups.tip_scene_item_personal')),
    // The swipe scene lands on the Habits page: its filter
    // pills, sort, quick-add placeholder and frequency line
    // from the habits namespace, one habit per bucket from the
    // tip-scene keys, and the gesture hint the drag hint's
    // sibling.
    habitsAll: esc(t('habits.filter_all')), habitsOverdue: esc(t('habits.filter_overdue')),
    habitsToday: esc(t('habits.filter_today')), habitsTomorrow: esc(t('habits.filter_tomorrow')),
    habitsSort: esc(t('habits.sort_due')),
    addHabit: esc(t('habits.quick_add_placeholder')),
    freqDaily: esc(t('habits.freq_display_daily')),
    habitsWord: esc(t('nav.habits').toLowerCase()),
    habitWork: esc(t('groups.tip_scene_habit_work')), habitProjects: esc(t('groups.tip_scene_habit_projects')),
    habitHome: esc(t('groups.tip_scene_habit_home')), habitPersonal: esc(t('groups.tip_scene_habit_personal')),
    swipeHint: esc(t('groups.tip_scene_swipe_hint')),
    // The birthday scene's Calendar speaks with the app's own
    // strings too: the toolbar and modal words through t(), the
    // month and weekday names through Intl — the same known-Monday
    // trick calendar.js uses for its weekday header — and the
    // birthday's date formatted the way a date field shows it.
    // The names are data, not UI text: the same in every language.
    monthLabel: esc(_capMonth(new Intl.DateTimeFormat(getLang(), { month: 'long', year: 'numeric' }).format(new Date(2027, 2, 1)))),
    monthName: esc(_capMonth(new Intl.DateTimeFormat(getLang(), { month: 'long' }).format(new Date(2027, 2, 1)))),
    yearLabel: '2027',
    dow: Array.from({ length: 7 }, (_, i) => esc(new Intl.DateTimeFormat(getLang(), { weekday: 'short' }).format(new Date(2026, 9, 5 + i)))),
    todayBtn: esc(t('calendar.today')),
    addBirthday: esc(t('birthdays.add_birthday')), addEvent: esc(t('events.add_event')),
    nameLabel: esc(t('common.name')), bdayLabel: esc(t('birthdays.birthday_label')),
    noteLabel: esc(t('birthdays.note_label')),
    addBtn: esc(t('common.add')), cancelBtn: esc(t('common.cancel')),
    bdayName: 'Emma', bdayExisting: 'Léa',
    bdayDate: esc(new Intl.DateTimeFormat(getLang(), { day: 'numeric', month: 'numeric', year: 'numeric' }).format(new Date(1990, 2, 14))),
    // Emma's landed chip carries her turning age, as the app's
    // chips do: born 14 Mar 1990, the scene's month is Mar 2027.
    bdayTurns: esc(t('calendar.turns', 37)),
    calEvent: esc(t('groups.tip_scene_cal_event')), calTime: '12:30',
    // The event scene's modal speaks with the app's own strings
    // too: the form's labels through t(), its date formatted the
    // way a date field shows it, and the live summary composed
    // the way updateEventSummary composes it — the day, the
    // form's default 09:00 – 10:00, and the timezone's city. The
    // title is data, the same in every language.
    evtTitle: 'Yoga',
    evtTitleLabel: esc(t('events.title_label')),
    evtDate: esc(new Intl.DateTimeFormat(getLang(), { day: 'numeric', month: 'numeric', year: 'numeric' }).format(new Date(2027, 2, 14))),
    evtStart: '09:00', evtEnd: '10:00',
    evtTimed: esc(t('events.timed')), evtAllDay: esc(t('events.all_day')),
    evtStartLabel: esc(t('events.start_label')), evtEndLabel: esc(t('events.end_label')),
    evtTzLabel: esc(t('events.timezone_label')),
    evtTimezone: esc(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'),
    evtSummary: esc(`${new Intl.DateTimeFormat(getLang(), { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(2027, 2, 14))} · 09:00 – 10:00 ${(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC').split('/').pop().replace(/_/g, ' ')}`),
    evtNoteLabel: esc(t('events.note_label')),
    // The privacy scene speaks with the app's privacy strings:
    // the popover's title, states and hints, and the overflow
    // menu's Copy link / Delete rows. Face ID is the platform's
    // name for its own prompt — not app text, so no key.
    privacyTitle: esc(t('privacy.title')),
    privacyInherit: esc(t('privacy.inherit')), privacyHidden: esc(t('privacy.hidden')),
    privacyVisible: esc(t('privacy.visible')),
    privacyInheritHint: esc(t('privacy.inherit_hint')), privacyHiddenHint: esc(t('privacy.hidden_hint')),
    privacyVisibleHint: esc(t('privacy.visible_hint')),
    copyLink: esc(t('common.copy_link')), deleteLabel: esc(t('common.delete')),
    faceId: 'Face ID',
    // The privacy scene's gate-enabling beat speaks with the
    // header menu's and Settings' own strings: the menu rows,
    // the pane title and nav, and the gate group's label, hint,
    // buttons and on-toast from privacy-gate.js's Settings box.
    langLabel: esc(t('menu.language')), themeLabel: esc(t('menu.toggle_theme')),
    settingsLabel: esc(t('menu.settings')), disconnectLabel: esc(t('menu.disconnect')),
    settingsTitle: esc(t('menu.settings_title')), settingsGeneral: esc(t('menu.settings_general')),
    settingsData: esc(t('menu.settings_data')), settingsStats: esc(t('menu.settings_stats')),
    settingsAgents: esc(t('agents.nav')), settingsAccount: esc(t('account.nav')),
    gateTitle: esc(t('privacy.gate_title')), gateHint: esc(t('privacy.gate_hint')),
    gateEnable: esc(t('privacy.gate_enable')), gateOn: esc(t('privacy.gate_on')),
    gateDisable: esc(t('privacy.gate_disable')), gateRemove: esc(t('privacy.gate_remove')),
    gateEnabled: esc(t('privacy.gate_enabled')),
  };
}

/** Intl month names come back lowercase in French and Spanish
 *  ("mars 2027"); the Calendar's label capitalises them, as
 *  calendar.js's day title does. */
function _capMonth(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** This visit's tip order: unseen first when the pane opens, then
 *  frozen — ticking a tip seen must not reshuffle the deck under the
 *  reader's finger. Recomputed on the next opening. */
function _currentTips() {
  const byId = new Map(TIPS.map(tip => [tip.id, tip]));
  if (!_tipOrder) _tipOrder = orderedTips(_announceReader.get()?.seen_tips || []).map(tip => tip.id);
  return _tipOrder.map(id => byId.get(id)).filter(Boolean);
}

function tipCardHtml() {
  const tips = _currentTips();
  if (!tips.length) return '';
  _tipIndex = Math.max(0, Math.min(_tipIndex, tips.length - 1));
  return _tipCardHtmlAt(_tipIndex);
}

/** A tip's body as paragraphs: the bundled text separates its
 *  blocks with a blank line, and each block renders as its own
 *  <p> — a single-block tip renders exactly as it always has.
 *  Inside a block, tipInlineHtml adds the small structure subset
 *  (bold lead-ins, [icon:name] tokens resolved against icons.js)
 *  on the ESCAPED text, so the escape-first discipline holds and
 *  a block without markers renders byte-identically to before. */
function tipTextHtml(tip) {
  return localized(tip.text, getLang()).split('\n\n')
    .map(block => `<p class="groups-tip-text">${tipInlineHtml(esc(block), name => lucideIcon(name, 15, 'currentColor'))}</p>`).join('');
}

/** One tip's card, rendered for the given index without touching
 *  _tipIndex — the slide transition needs the outgoing and incoming
 *  cards side by side, each with its own nav state. */
function _tipCardHtmlAt(index) {
  const tips = _currentTips();
  const tip = tips[index];
  if (!tip) return '';
  const seen = new Set(_announceReader.get()?.seen_tips || []);
  const unseen = unseenTipCount(seen);
  const labels = _tipLabels();
  const isSeen = seen.has(tip.id);
  return `<div class="groups-tip-card">
    <div class="groups-tip-scene">${tipSceneSvg(tip.scene, 'desktop', labels)}${tipSceneSvg(tip.scene, 'phone', labels)}</div>
    <div class="groups-tip-head">
      <h3 class="groups-tip-title">${esc(localized(tip.title, getLang()))}</h3>
      ${unseen ? `<span class="groups-tip-new">${esc(unseen === 1 ? t('groups.tip_new_one') : t('groups.tip_new', unseen))}</span>` : ''}
    </div>
    ${tipTextHtml(tip)}
    <label class="groups-tip-seen">
      <input type="checkbox" data-action="groups-tip-seen" data-tip-id="${esc(tip.id)}"${isSeen ? ' checked' : ''}${state.readOnlyMode ? ' disabled' : ''}>
      <span>${esc(t('groups.tip_seen_label'))}</span>
    </label>
    <div class="groups-tip-nav">
      <button type="button" class="btn groups-tip-step" data-action="groups-tip-step" data-dir="-1" aria-label="${esc(t('groups.tip_prev'))}" title="${esc(t('groups.tip_prev'))}"${index === 0 ? ' disabled' : ''}>${lucideIcon('chevron-left', 16, 'currentColor')}</button>
      <span class="groups-tip-dots">${tips.map((tp, i) => `<button type="button" class="groups-tip-dot${i === index ? ' active' : ''}${seen.has(tp.id) ? ' seen' : ''}" data-action="groups-tip-goto" data-index="${i}" aria-label="${esc(t('groups.tip_position', i + 1, tips.length))}"></button>`).join('')}</span>
      <span class="groups-tip-position">${esc(t('groups.tip_position', index + 1, tips.length))}</span>
      <button type="button" class="btn groups-tip-step" data-action="groups-tip-step" data-dir="1" aria-label="${esc(t('groups.tip_next'))}" title="${esc(t('groups.tip_next'))}"${index === tips.length - 1 ? ' disabled' : ''}>${lucideIcon('chevron-right', 16, 'currentColor')}</button>
    </div>
  </div>`;
}

function tipsHtml() {
  return `<div class="groups-tips">${tipCardHtml()}</div>`;
}

function announceDetailHtml() {
  const header = `<div class="sharing-group-card sharing-group-card-header"><div class="sharing-group-header">
      <div class="sharing-group-info">
        <h4 title="${esc(t('groups.announce_name'))}"><span class="sharing-group-name">${esc(t('groups.announce_name'))}</span></h4>
      </div>
      <div class="sharing-group-actions">${mascotAvatarHtml(26)}</div>
    </div></div>`;
  const subview = announceEffectiveSubview();
  return `<div class="groups-detail-head"><button class="btn groups-back-btn" data-action="groups-back" title="${esc(t('groups.back_to_groups'))}" aria-label="${esc(t('groups.back_to_groups'))}">${lucideIcon('chevron-left', 18, 'currentColor')}</button>
       ${header}</div>
       ${announceSubviewHtml()}
       ${subview === 'tips' ? tipsHtml() : subview === 'games' ? gamesHtml() : announceConversationHtml()}`;
}

/** Opening the announcements pane reads it, like opening a real
 *  conversation: the cursor advances past everything in it. The
 *  pane itself lands at the TOP of the log — announcements are a
 *  reading pane, newest last, read from the top down, where a real
 *  conversation end-anchors (the CSS half of the split is the
 *  .groups-announce-conversation rule in style.css). The layout
 *  class is shared with the real conversation — the pane fills the
 *  viewport the same way. */
function syncAnnouncePane() {
  if (selectedGroupId !== ANNOUNCE_GROUP_ID) return;
  const conv = document.querySelector('#groupsView .groups-announce-conversation');
  const open = _announceSubview === 'announcements' && !!conv && state.currentView === 'groups';
  document.body.classList.toggle('groups-conversation-open', open);
  if (!open) return;
  const log = conv.querySelector('.groups-messages-log');
  if (log) {
    log.scrollTop = 0;
    updateScrollEdgeShadows(log);
  }
  markAnnouncementsRead();
}

function markAnnouncementsRead() {
  if (state.readOnlyMode || !_announceReader.get()) return;
  // The counts settle after the save does: on success they clear,
  // on failure the reader has reverted the cursor, so they show
  // the announcement unread again — and the toast says why.
  _announceReader.markRead()
    .catch(() => showToast(t('toast.update_failed'), 'error'))
    .then(() => updateGroupUnreadCounts());
}

/** Switch the announcements group's own subview. View state only. */
export function groupsAnnounceSubview(subview) {
  if (!['announcements', 'tips', 'games'].includes(subview) || subview === _announceSubview) return;
  if (subview === 'games' && !gamesAnyVisible()) return; // the chip is gone; the subview is too
  _announceSubview = subview;
  if (subview === 'tips') { _tipOrder = null; _tipIndex = 0; }
  if (selectedGroupId === ANNOUNCE_GROUP_ID) selectGroup(ANNOUNCE_GROUP_ID);
  // The Tips subview and each game own a URL: keep it current as
  // the reader moves between the subviews, the way
  // switchSettingsPane syncs #settings/<pane>. Only the group
  // view hashes are ever rewritten — any other hash (an item
  // deep link, #setup) is left exactly as it stands.
  if (selectedGroupId === ANNOUNCE_GROUP_ID
    && (location.hash === ANNOUNCE_TIPS_HASH || location.hash === '#groups' || parseGamesHash(location.hash))) {
    const want = subview === 'tips' ? ANNOUNCE_TIPS_HASH
      : subview === 'games' ? gamesHashFor(gamesEffectiveGame() || gamesActiveGame())
      : '#groups';
    if (location.hash !== want) history.replaceState(null, '', want);
  }
}

/** Land on the Tips subview — the #groups/tips deep link's
 *  destination (main.js routes the hash here once the app has
 *  booted). The subview is named at selection time: the standing
 *  unread flip would otherwise pull a fresh reader with unread
 *  announcements back to the Announcements pane. Landing on Tips
 *  does not mark the announcements read — the cursor advances
 *  only when the Announcements pane itself opens. */
export function openAnnounceTips() {
  selectGroup(ANNOUNCE_GROUP_ID, { subview: 'tips' });
}

/** Land on one game — the #groups/games/<game> deep link's
 *  destination (main.js routes the hash here, as for Tips). The
 *  game is chosen before the selection renders the pane, and
 *  the subview is named at selection time, so neither the
 *  standing game nor the unread flip can pull the landing
 *  elsewhere. */
export function openAnnounceGame(game) {
  if (game !== 'chess' && game !== 'backgammon' && game !== 'tarot') return;
  // A game the reader has hidden does not open its pane: the
  // link lands on the group as a plain selection would.
  if (!gameIsVisible(game)) { selectGroup(ANNOUNCE_GROUP_ID); return; }
  gamesSwitch(game);
  selectGroup(ANNOUNCE_GROUP_ID, { subview: 'games' });
}

/** Land on one game of a real group — the
 *  #groups/<groupId>/games/<game> deep link's destination (main.js
 *  routes the hash here, as for the solo links). The game is
 *  chosen before the selection renders the pane, and the subview
 *  is named at selection time, so the unread flip cannot pull the
 *  landing back to the conversation. */
export function openGroupGame(groupId, game) {
  if (!groupId) return;
  // A game the reader has hidden does not open its pane: the
  // link lands on the group as a plain selection would.
  if (!gameIsVisible(game)) { selectGroup(groupId); return; }
  setGroupGamesGame(game);
  selectGroup(groupId, { subview: 'games' });
}

export function groupsTipStep(dir) {
  const tips = _currentTips();
  const next = Math.max(0, Math.min(_tipIndex + (Number(dir) || 0), tips.length - 1));
  if (next === _tipIndex) return;
  _slideToTip(next);
}

export function groupsTipGoto(index) {
  const tips = _currentTips();
  const next = Math.max(0, Math.min(Number(index) || 0, tips.length - 1));
  if (next === _tipIndex) return;
  _slideToTip(next);
}

// ── Tip slide transition ────────────────────────────────────────
// Stepping used to swap the card's innerHTML in one frame — a flash
// cut. Now the outgoing and incoming cards ride a track across the
// clipped wrap (translateX, with the wrap's height cross-animated
// between the two cards' heights), then the wrap settles back to
// the plain single-card render at the new index. Buttons, dots and
// the scoped swipe all land here, so every path feels the same.
// _tipIndex moves first — state leads, visuals follow — and a step
// requested mid-slide settles the running one instantly before
// starting its own. Under prefers-reduced-motion, or without the
// Web Animations API, the swap stays the instant repaint it was.
let _tipSlide = null;

function _tipReducedMotion() {
  return typeof window !== 'undefined' && !!window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function _settleTipSlide() {
  if (!_tipSlide) return;
  const slide = _tipSlide;
  _tipSlide = null;
  for (const anim of [slide.trackAnim, slide.heightAnim]) {
    if (anim) { try { anim.cancel(); } catch { /* already gone */ } }
  }
  _repaintTipCard();
}

function _slideToTip(next) {
  const wrap = document.querySelector('#groupsView .groups-tips');
  if (!wrap || next === _tipIndex) return;
  _settleTipSlide();
  const prev = _tipIndex;
  _tipIndex = next;
  if (_tipReducedMotion() || typeof wrap.animate !== 'function') { _repaintTipCard(); return; }
  const forward = next > prev;
  const fromHtml = _tipCardHtmlAt(prev);
  const toHtml = _tipCardHtmlAt(next);
  wrap.innerHTML = `<div class="groups-tip-track">${forward ? fromHtml + toHtml : toHtml + fromHtml}</div>`;
  wrap.classList.add('is-sliding');
  const track = wrap.firstElementChild;
  const fromCard = forward ? track.children[0] : track.children[1];
  const toCard = forward ? track.children[1] : track.children[0];
  const fromH = fromCard.offsetHeight, toH = toCard.offsetHeight;
  const timing = { duration: 300, easing: 'cubic-bezier(0.22, 0.61, 0.36, 1)', fill: 'forwards' };
  const trackAnim = track.animate(
    [{ transform: forward ? 'translateX(0)' : 'translateX(-100%)' },
     { transform: forward ? 'translateX(-100%)' : 'translateX(0)' }],
    timing);
  const heightAnim = fromH === toH ? null
    : wrap.animate([{ height: `${fromH}px` }, { height: `${toH}px` }], timing);
  _tipSlide = { trackAnim, heightAnim };
  trackAnim.onfinish = () => {
    if (_tipSlide && _tipSlide.trackAnim === trackAnim) _settleTipSlide();
  };
}

function _repaintTipCard() {
  const wrap = document.querySelector('#groupsView .groups-tips');
  if (!wrap) return;
  // A repaint supersedes any running slide: cancel it where it
  // stands rather than letting its finish repaint over this one.
  if (_tipSlide) {
    const slide = _tipSlide;
    _tipSlide = null;
    for (const anim of [slide.trackAnim, slide.heightAnim]) {
      if (anim) { try { anim.cancel(); } catch { /* already gone */ } }
    }
  }
  wrap.classList.remove('is-sliding');
  wrap.style.height = '';
  wrap.innerHTML = tipCardHtml();
}

/** The seen tick is a state write: guarded per tip until it settles,
 *  and the card repaints from the stored state, never from the
 *  checkbox's own say-so. A failed save reverts the tick in the
 *  reader, so the repaint shows the unticked truth and the toast
 *  says the save failed. */
export async function groupsTipSeenToggle(el) {
  const tipId = el?.dataset.tipId;
  if (!tipId || !_announceReader.get() || _tipPending.has(tipId)) { if (el) el.checked = _announceReader.get()?.seen_tips.includes(tipId) || false; return; }
  _tipPending.add(tipId);
  el.disabled = true;
  try { await _announceReader.setTipSeen(tipId, el.checked); }
  catch { showToast(t('toast.update_failed'), 'error'); }
  finally { _tipPending.delete(tipId); _repaintTipCard(); }
}

function conversationHtml(group) {
  // scroll-edge-host in the markup, not left to the first measurement:
  // the strips' flex gaps are part of the log's height, and adding them
  // after the arrival scroll-to-end would leave the reader a few pixels
  // short of it, wearing a bottom shadow at the very bottom. The group
  // list in paintGroups wears it for the same reason.
  return `<section class="groups-conversation" data-group-id="${esc(group.id)}">
    <div class="groups-messages-log scroll-edge-host">${_messagesLogHtml(group)}</div>
    ${_composerHtml(group)}
  </section>`;
}

/** The count speaks everywhere a count belongs and nowhere a word
 *  would: the group row, a round chip on the Group tab's top right
 *  (the label itself stays the word — a "(n)" suffix stretched the
 *  tab and vanished when the tabs collapsed to icons), and the
 *  document title. No Welcome line, no toast, no preview. */
// My own member id, for the your-move surface: it is the same in
// every group (a hash of the account email), so one resolution
// serves all rows. Resolved lazily — the counts run before any
// detail visit — and re-run when it lands.
let _myMemberId = null;
let _myMemberIdAdapter = null;
let _myMemberIdAsked = false;

function _resolveMyMemberId() {
  if (_myMemberIdAdapter !== state.sharing) {
    _myMemberId = null;
    _myMemberIdAsked = false;
    _myMemberIdAdapter = state.sharing;
  }
  if (_myMemberId || _myMemberIdAsked || !state.sharing?.getCurrentUserMemberId) return;
  _myMemberIdAsked = true;
  state.sharing.getCurrentUserMemberId()
    .then(id => { if (id) { _myMemberId = id; updateGroupUnreadCounts(); } })
    .catch(() => { _myMemberIdAsked = false; });
}

export function updateGroupUnreadCounts() {
  // The built-in announcements group counts like any group — its
  // cursor is the reader's own state, loaded with the pane.
  let total = announceUnread();
  const announcePill = document.querySelector(`#groupsView .groups-list-item[data-group-id="${CSS.escape(ANNOUNCE_GROUP_ID)}"] .groups-list-item-unread`);
  if (announcePill) {
    announcePill.textContent = total || '';
    announcePill.hidden = !total;
    announcePill.setAttribute('aria-label', total === 1 ? t('groups.messages_unread_one') : t('groups.messages_unread', total));
  }
  // The your-move surface rides the same pass: derived from the
  // game files (eligible group, live game, the pending actor is
  // me) — no cursor, no write on read. One derivation, kept per
  // group as an { unread, games } pair: the row chip sums the
  // pair into a single number, the tab badge sums the rows, and
  // the deeper badges below read the games half — no surface
  // derives its own version of either count.
  let yourMoveTotal = 0;
  const perGroup = new Map();
  if (state.sharing?.getAllGroups) {
    _resolveMyMemberId();
    for (const group of state.sharing.getAllGroups()) {
      const unread = state.sharing.getUnreadCount?.(group.id) || 0;
      total += unread;
      const games = _myMemberId ? groupYourMoveGames(group, _myMemberId) : [];
      yourMoveTotal += games.length;
      perGroup.set(group.id, { unread, games });
      const rowTotal = unread + games.length;
      const pill = document.querySelector(`#groupsView .groups-list-item[data-group-id="${CSS.escape(group.id)}"] .groups-list-item-unread`);
      if (pill) {
        pill.textContent = unreadBadgeText(rowTotal);
        pill.hidden = !rowTotal;
        pill.setAttribute('aria-label', spokenCountLabel(unread, games.length));
      }
    }
  }
  // The open group's Messages subview chip: the same engine count
  // its row chip folds in, for the group the chip was rendered
  // with — messages only, never the your-move state (games speak
  // on the row chip, the Games chip below and in the tab total).
  // Opening Messages advances the cursor, the count falls to zero
  // and the chip hides here.
  const subChip = document.querySelector('#groupsView .groups-subviews [data-subview="messages"] .tab-badge');
  if (subChip) {
    const count = subChip.dataset.groupId
      ? (state.sharing?.getUnreadCount?.(subChip.dataset.groupId) || 0) : 0;
    const num = subChip.querySelector('.tab-badge-num');
    if (num) num.textContent = unreadBadgeText(count); else subChip.textContent = unreadBadgeText(count);
    subChip.hidden = !count;
    subChip.setAttribute('aria-label', count === 1 ? t('groups.messages_unread_one') : t('groups.messages_unread', count));
  }
  // The open group's Games subview chip: the games half of the
  // same pair, the mirror of the Messages chip — except while the
  // Games subview itself is open, where the pane's switcher
  // badges carry the signal game by game instead.
  const gamesChip = document.querySelector('#groupsView .groups-subviews [data-subview="games"] .tab-badge');
  if (gamesChip) {
    const count = gamesChip.dataset.groupId
      ? (perGroup.get(gamesChip.dataset.groupId)?.games.length || 0) : 0;
    const num = gamesChip.querySelector('.tab-badge-num');
    if (num) num.textContent = unreadBadgeText(count); else gamesChip.textContent = unreadBadgeText(count);
    gamesChip.hidden = !count || _groupSubview === 'games';
    gamesChip.setAttribute('aria-label', count === 1 ? t('groups.games_badge_one') : t('groups.games_badge_many', count));
  }
  // The open pane's switcher badges, from the same pair: a game
  // awaiting me badges its button — never the game on screen,
  // whose board is the signal. The pane renders the badges with
  // its switcher; this pass keeps them true when a file changes
  // under an open pane (a remote move landing in another game
  // lights its button with no repaint owed).
  const gamesPane = document.querySelector('#groupsView .groups-group-games');
  if (gamesPane) {
    const games = perGroup.get(gamesPane.dataset.groupId)?.games || [];
    gamesPane.querySelectorAll('.games-switch [data-action="group-games-switch"]').forEach(btn => {
      const badge = btn.querySelector('.tab-badge');
      if (badge) badge.hidden = !(games.includes(btn.dataset.game) && btn.dataset.game !== groupGamesActiveGame());
    });
  }
  const badgeTotal = total + yourMoveTotal;
  const tab = document.querySelector('#tabGroups');
  const badge = tab?.querySelector('.tab-badge');
  if (badge) {
    const num = badge.querySelector('.tab-badge-num');
    if (num) num.textContent = unreadBadgeText(badgeTotal); else badge.textContent = unreadBadgeText(badgeTotal);
    badge.hidden = !badgeTotal;
    const spoken = spokenCountLabel(total, yourMoveTotal);
    badge.setAttribute('aria-label', badgeTotal ? spoken : '');
    if (badgeTotal) tab.setAttribute('aria-label', `${t('nav.groups')}, ${spoken}`);
    else tab.removeAttribute('aria-label');
  }
  document.title = badgeTotal ? `(${badgeTotal}) DeLaClaw` : 'DeLaClaw';
}

function _updateNewPill() {
  const pill = document.querySelector('#groupsView .groups-messages-new');
  if (!pill) return;
  pill.hidden = !_newMessageCount;
  pill.innerHTML = _newMessageCount
    ? `${lucideIcon('chevron-down', 14, 'currentColor')} ${t(_newMessageCount === 1 ? 'groups.messages_new_one' : 'groups.messages_new', _newMessageCount)}`
    : '';
}

function _markConversationRead(groupId) {
  if (state.readOnlyMode) return; // a cursor this boot cannot publish would only pretend
  state.sharing.markMessagesRead(groupId)
    .then(() => updateGroupUnreadCounts())
    .catch(e => console.warn('markMessagesRead:', e));
}

/** Repaint the log alone, then settle scroll and receipts by where
 *  the reader stood before it moved: near the bottom stays with the
 *  conversation and reads it, up in the history stays put and gets
 *  the new-messages pill instead of a yank. */
function _refreshMessagesLog(groupId, { forceBottom = false } = {}) {
  const group = _conversationGroup();
  const log = document.querySelector('#groupsView .groups-messages-log');
  if (!group || group.id !== groupId || !log) return;
  const wasNearBottom = _nearLogBottom(log);
  const keepTop = log.scrollTop;
  const before = _renderedMessageIds;
  const me = _myMember(group);
  const arrived = state.sharing.getMessages(groupId).filter(m => !before.has(m.id));
  const ownArrival = arrived.some(m => m.author_id === me?.member_id);
  log.innerHTML = _messagesLogHtml(group);
  if (forceBottom || wasNearBottom || ownArrival) {
    _newMessageCount = 0;
    _scrollConversationToBottom();
    _markConversationRead(groupId);
  } else {
    // Up in the history the reader keeps the exact place: replacing
    // the log's insides must not let the scroller clamp or drift.
    log.scrollTop = keepTop;
    if (_latestMessageVisible()) {
      _newMessageCount = 0;
      _markConversationRead(groupId);
    } else {
      _newMessageCount += arrived.filter(m => m.author_id !== me?.member_id).length;
    }
  }
  _updateNewPill();
  updateGroupUnreadCounts();
  // The repaint changed the content, not necessarily the card's size
  // or the scroll position, so neither the observer nor a scroll
  // event is owed: re-measure the edge shadows here.
  updateScrollEdgeShadows(log);
}

function _gamesPaneOpen(groupId) {
  return state.currentView === 'groups' && _groupSubview === 'games'
    && selectedGroupId === groupId
    && !!document.querySelector(`#groupsView .groups-group-games[data-group-id="${CSS.escape(groupId)}"]`);
}

/** A game file changed — ours landed, or a poll installed the
 *  opponent's move (or a freeze). The counts re-derive the
 *  your-move surface from the files, and the open pane repaints
 *  through its own hold discipline (js/group-chess.js holds the
 *  repaint out of a promotion modal or an in-flight upload, and
 *  replays it after — delayed, never dropped). */
function _onGamesChanged(groupId) {
  updateGroupUnreadCounts();
  if (!_gamesPaneOpen(groupId)) return;
  refreshGroupGamesPane();
  syncGroupGamesPane();
}

function _onMessagesChanged(groupId) {
  updateGroupUnreadCounts();
  if (!_conversationOpen(groupId)) return;
  if (_editingMessage?.groupId === groupId || _bubbleDrag) {
    // The edit under the user's hands wins: the log waits, the pill
    // counts what arrived meanwhile, and closing the edit replays it.
    _logRefreshHeld = true;
    const me = _myMember(_conversationGroup());
    _newMessageCount = state.sharing.getMessages(groupId)
      .filter(m => !_renderedMessageIds.has(m.id) && m.author_id !== me?.member_id).length;
    _updateNewPill();
    return;
  }
  _refreshMessagesLog(groupId);
}

function _onReadCursorsChanged(groupId) {
  updateGroupUnreadCounts();
  if (!_conversationOpen(groupId) || _editingMessage?.groupId === groupId) return;
  const group = _conversationGroup();
  const seen = document.querySelector('#groupsView .groups-message-seen');
  if (group && seen) { seen.innerHTML = _seenByHtml(group, state.sharing.getMessages(groupId)); updateScrollEdgeShadows(_messagesLog()); }
}

function _stopConversationPolling() {
  if (_pollingGroupId) state.sharing?.stopMessagePolling?.();
  _pollingGroupId = null;
}

/** Polling follows the open conversation and nothing else: leaving
 *  the subview, the group or the tab stops the 4s poll (the 15s group
 *  poll still carries counts), and arriving starts it, lands at the
 *  log's end and reads the conversation whole — a fresh joiner's
 *  retained 200 included, by decision. */
export function syncGroupConversation() {
  const group = _groupSubview === 'messages' ? _conversationGroup() : null;
  // A reply aim belongs to the conversation it was set in: another
  // group, another subview or another tab drops it. The draft, by
  // contrast, is per-group session state and survives all three.
  if (_replyTo && (state.currentView !== 'groups' || !group || _replyTo.groupId !== group.id)) {
    _replyTo = null;
  }
  const open = !!group && state.currentView === 'groups'
    && !!document.querySelector(`#groupsView .groups-conversation[data-group-id="${CSS.escape(group.id)}"]`);
  // The layout class lives and dies with the pane: it fills the
  // viewport and hides the site footer, so it must never outlive the
  // conversation onto another tab whose DOM still holds it.
  document.body.classList.toggle('groups-conversation-open', open);
  if (!open) { _logScrollRestore = null; _stopConversationPolling(); return; }
  const input = document.querySelector('#groupsView .groups-message-input');
  if (input) { autoResizeTextarea(input, 140); _updateComposerMeta(input); }
  if (_pollingGroupId === group.id) {
    // A repaint, not an arrival: the fresh log starts at its top, so
    // the reader gets their captured place (or the end they were
    // stuck to) and the standing pill back, never a yank.
    if (_logScrollRestore?.groupId === group.id) {
      if (_logScrollRestore.stick) _scrollConversationToBottom();
      else if (_messagesLog()) _messagesLog().scrollTop = _logScrollRestore.top;
      _logScrollRestore = null;
    }
    _updateNewPill();
    updateScrollEdgeShadows(_messagesLog());
    return;
  }
  _logScrollRestore = null;
  _stopConversationPolling();
  _pollingGroupId = group.id;
  _newMessageCount = 0;
  _updateNewPill();
  _scrollConversationToBottom();
  state.sharing.startMessagePolling(group.id);
  _markConversationRead(group.id);
  updateGroupUnreadCounts();
  updateScrollEdgeShadows(_messagesLog());
}

// Scrolling back to the end is reading it: the pill goes, the cursor
// advances. No advance, no write — the engine decides. Capture,
// because an element's scroll does not bubble; only the log's own
// scroll (and the page's, on a window too short for the shell) counts,
// never a bucket's or the sidebar's.
document.addEventListener('scroll', e => {
  if (e.target !== document && !e.target?.classList?.contains('groups-messages-log')) return;
  if (!_pollingGroupId || state.currentView !== 'groups' || !(_nearLogBottom() || _latestMessageVisible())) return;
  if (!_newMessageCount && !(state.sharing?.getUnreadCount?.(_pollingGroupId) > 0)) return;
  _newMessageCount = 0;
  _updateNewPill();
  _markConversationRead(_pollingGroupId);
}, { passive: true, capture: true });

function _messageErrorToast(err) {
  const code = err?.code;
  if (code === 'message_empty') showToast(t('groups.messages_error_empty'), 'error');
  else if (code === 'message_too_long') showToast(t('groups.messages_error_too_long', err.limit || MESSAGE_MAX_CHARS), 'error');
  else if (code === 'message_rate_limited') showToast(t('groups.messages_error_rate_limited', Math.max(1, Math.ceil((err.retryAfterMs || 0) / 1000))), 'error');
  else if (code === 'message_forbidden') showToast(t('groups.messages_error_forbidden'), 'error');
  else if (code === 'message_not_found') showToast(t('groups.messages_error_not_found'), 'error');
  else showToast(t('groups.messages_error_failed'), 'error');
}

function _updateComposerMeta(input) {
  const wrap = input.closest('.groups-composer-wrap');
  if (!wrap) return;
  const len = input.value.trim().length;
  const counter = wrap.querySelector('.groups-message-counter');
  // A count only when it is news: near the limit, not under every line.
  counter.hidden = len < MESSAGE_MAX_CHARS * 0.9;
  counter.textContent = `${len} / ${MESSAGE_MAX_CHARS}`;
  counter.className = 'char-counter groups-message-counter' + (len > MESSAGE_MAX_CHARS ? ' danger' : len >= MESSAGE_MAX_CHARS * 0.9 ? ' warn' : '');
  const send = wrap.querySelector('.groups-message-send');
  if (send) send.disabled = input.disabled || !len || _sendPending.has(input.dataset.groupId);
}

export function groupsMessageComposerInput(el) {
  _messageDrafts.set(el.dataset.groupId, el.value);
  // A growing draft takes its height from the log; a reader stuck to
  // the end stays stuck, one up in the history keeps their place.
  const stick = _nearLogBottom();
  autoResizeTextarea(el, 140);
  _updateComposerMeta(el);
  if (stick) _scrollConversationToBottom();
  updateScrollEdgeShadows(_messagesLog());
}

/** Enter sends where Shift+Enter is a real chord; on a phone Enter is
 *  the newline it looks like and the send button sends. */
export function groupsMessageComposerKeydown(e, el) {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing || !isDesktopLike()) return;
  e.preventDefault();
  groupsMessageSend(el.dataset.groupId);
}

/**
 * Send the draft. The guard holds only until the message stages — a
 * double Enter cannot send twice, and the next line need not wait out
 * the upload. The id is minted here, so even a re-entry the guard
 * somehow missed returns the standing message, never a copy. A gate
 * refusal keeps the draft; a failed upload leaves the message in the
 * log, marked, with its retry.
 */
export async function groupsMessageSend(groupId) {
  const input = document.querySelector(`#groupsView .groups-message-input[data-group-id="${CSS.escape(groupId)}"]`);
  const text = input?.value ?? _messageDrafts.get(groupId) ?? '';
  if (!text.trim() || _sendPending.has(groupId)) return;
  _sendPending.add(groupId);
  if (input) _updateComposerMeta(input);
  const release = () => { _sendPending.delete(groupId); if (input?.isConnected) _updateComposerMeta(input); };
  // The quote snapshot rides the send; staging is what spends it —
  // a gate refusal throws before staging and keeps aim and draft
  // together, a landed or failed send has the reference on its row.
  const reply = _replyTo?.groupId === groupId
    ? { id: _replyTo.id, author_id: _replyTo.author_id, author_name: _replyTo.author_name, excerpt: _replyTo.excerpt }
    : null;
  try {
    await state.sharing.sendMessage(groupId, text, {
      id: crypto.randomUUID(),
      ...(reply ? { reply } : {}),
      onStaged: () => {
        if (_messageDrafts.get(groupId) === text) _messageDrafts.delete(groupId);
        if (_replyTo?.groupId === groupId) { _replyTo = null; _paintReplyBar(); }
        if (input?.isConnected && input.value === text) {
          input.value = '';
          autoResizeTextarea(input, 140);
        }
        release();
        input?.focus();
      },
    });
  } catch (err) {
    release();
    _messageErrorToast(err);
  }
}

/**
 * Aim the composer at a message. The snapshot is captured now, from
 * the message as it stands — author identity and a bounded excerpt —
 * so an edit or a delete landing before the send cannot change the
 * words the reply quotes. Local state only: setting or dropping the
 * aim writes nothing, so it needs no guard and never double-fires.
 * Two gestures land here: the reply button in the message's actions
 * (the hover row on desktop, the standing row on touch), and the
 * swipe-to-reply drag below.
 */
export function groupsMessageReply(groupId, messageId) {
  const group = _conversationGroup();
  if (!group || group.id !== groupId || !_canWrite(group)) return;
  const message = state.sharing.getMessages(groupId).find(m => m.id === messageId);
  if (!message) return;
  _replyTo = {
    groupId,
    id: message.id,
    author_id: message.author_id,
    author_name: message.author_name || '',
    excerpt: replyExcerpt(message.text),
  };
  _paintReplyBar();
  document.querySelector('#groupsView .groups-message-input')?.focus();
}

export function groupsMessageReplyCancel() {
  if (!_replyTo) return;
  _replyTo = null;
  _paintReplyBar();
}

/**
 * Tap a quote: go to the original and flash it, when the original
 * is in the loaded log. Deleted or pruned out of the retained
 * window, there is nothing to jump to — the tap does nothing and
 * the snapshot in the bubble still reads as what was answered.
 */
export function groupsMessageQuoteJump(groupId, messageId) {
  const log = _messagesLog();
  const el = log?.querySelector(`.groups-message[data-message-id="${CSS.escape(messageId)}"]`);
  if (!el) return;
  el.scrollIntoView({ block: 'center', behavior: _tipReducedMotion() ? 'auto' : 'smooth' });
  el.classList.remove('is-highlight');
  void el.offsetWidth; // a second tap on the same quote restarts the flash
  el.classList.add('is-highlight');
  clearTimeout(_quoteFlashTimer);
  _quoteFlashTimer = setTimeout(() => el.classList.remove('is-highlight'), 2000);
}

// ── Swipe to reply ──
// A rightward drag on a bubble aims the reply at it. The bubble's
// column follows the finger 1:1, the reply icon fills in in the
// gutter behind it — armed, accent-filled, past the threshold —
// and releasing past the threshold spends the aim; below it the
// column simply comes home. The gesture is the bubble's own, by
// the scoped-swipe system's one decision: main.js yields any swipe
// that STARTS on a conversation bubble (the 'message' scope), so
// the tab never also switches, while a start anywhere else in the
// pane — composer, log gaps, headers — keeps the tab behaviour.
// The peace treaty with the scroll is the angle lock, backed by
// touch-action: pan-y on the rows: the column claims the touch
// only once horizontal travel clearly dominates, and a
// vertical-dominant start is the log's scroll from its first
// pixel — the bubble never moves and the scroll never stutters.
const REPLY_SWIPE_CLAIM_PX = 12;      // horizontal travel before the bubble owns the touch
const REPLY_SWIPE_THRESHOLD_PX = 64;  // travel past which releasing aims the reply
const REPLY_SWIPE_MAX_PX = 96;        // the column travels no further than the gutter it reveals
let _bubbleDrag = null; // { article, main, gutter, groupId, messageId, startX, startY, travel, claimed }

/** The bubble a touch may drag, or null: a message article of the
 *  open, writable conversation — never the announcements pane
 *  (same article class, no group id on its section), never from an
 *  editable field inside the bubble (the inline editor). */
function _bubbleDragTarget(e) {
  const article = e.target?.closest?.('.groups-message');
  if (!article || e.target.closest('textarea, input, select, [contenteditable="true"]')) return null;
  const conv = article.closest('.groups-conversation[data-group-id]');
  if (!conv || article.closest('.groups-announce-conversation')) return null;
  const groupId = conv.dataset.groupId;
  if (!_conversationOpen(groupId)) return null;
  const group = _conversationGroup();
  if (!group || group.id !== groupId || !_canWrite(group)) return null;
  return { article, groupId, messageId: article.dataset.messageId };
}

function _bubbleDragSnapBack(drag) {
  const { main, gutter } = drag;
  drag.article.classList.remove('is-swiping');
  gutter?.classList.remove('is-armed');
  if (_tipReducedMotion()) {
    main.style.transform = '';
    if (gutter) { gutter.style.opacity = ''; gutter.style.transform = ''; }
    return;
  }
  // The FLIP ease the rest of the app's drags settle with; the
  // gutter fades on the same clock, then both forget the gesture.
  main.classList.add('is-snapping');
  main.style.transform = '';
  if (gutter) {
    gutter.style.transition = 'opacity .25s ease, transform .25s ease';
    gutter.style.opacity = '';
    gutter.style.transform = '';
  }
  setTimeout(() => {
    main.classList.remove('is-snapping');
    if (gutter) gutter.style.transition = '';
  }, 280);
}

function _onBubbleTouchStart(e) {
  _bubbleDrag = null;
  if (e.touches.length !== 1) return;
  const hit = _bubbleDragTarget(e);
  if (!hit) return;
  const t = e.touches[0];
  _bubbleDrag = {
    ...hit,
    main: hit.article.querySelector('.groups-message-main'),
    gutter: hit.article.querySelector('.groups-message-reply-gutter'),
    startX: t.clientX, startY: t.clientY, travel: 0, claimed: false,
  };
}

/** A repaint held by the drag (a poll arrival mid-gesture) lands
 *  once the gesture is over, as a held repaint lands when an edit
 *  closes. */
function _replayHeldLogRefresh(groupId) {
  if (!_logRefreshHeld) return;
  _logRefreshHeld = false;
  _newMessageCount = 0;
  if (_conversationOpen(groupId)) _refreshMessagesLog(groupId);
}

function _onBubbleTouchMove(e) {
  const drag = _bubbleDrag;
  if (!drag || e.touches.length !== 1) return;
  const t = e.touches[0];
  const dx = t.clientX - drag.startX, dy = t.clientY - drag.startY;
  if (!drag.claimed) {
    // Angle lock: vertical dominance before the claim hands the
    // touch to the scroll for good; clear horizontal dominance
    // (past the claim distance, past the swipe ratio) claims it.
    if (Math.abs(dy) > REPLY_SWIPE_CLAIM_PX && Math.abs(dy) >= Math.abs(dx)) {
      _bubbleDrag = null;
      _replayHeldLogRefresh(drag.groupId);
      return;
    }
    if (Math.abs(dx) <= REPLY_SWIPE_CLAIM_PX || Math.abs(dx) <= Math.abs(dy) * 1.5) return;
    drag.claimed = true;
    drag.article.classList.add('is-swiping');
  }
  e.preventDefault(); // the claim is the scroll's end for this touch
  drag.travel = Math.max(0, Math.min(dx, REPLY_SWIPE_MAX_PX));
  drag.main.style.transform = `translateX(${drag.travel}px)`;
  if (drag.gutter) {
    const p = Math.min(1, drag.travel / REPLY_SWIPE_THRESHOLD_PX);
    drag.gutter.style.opacity = String(p);
    drag.gutter.style.transform = `translateY(-50%) scale(${0.6 + 0.4 * p})`;
    drag.gutter.classList.toggle('is-armed', drag.travel >= REPLY_SWIPE_THRESHOLD_PX);
  }
}

function _onBubbleTouchEnd() {
  const drag = _bubbleDrag;
  if (!drag) return;
  _bubbleDrag = null;
  if (drag.claimed) {
    // The gesture was the bubble's, so its trailing click is not a
    // tap: swallow it once, the way the tab swipe swallows its own.
    const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); cleanup(); };
    const timer = setTimeout(cleanup, 350);
    function cleanup() { document.removeEventListener('click', swallow, true); clearTimeout(timer); }
    document.addEventListener('click', swallow, true);
    if (drag.travel >= REPLY_SWIPE_THRESHOLD_PX) groupsMessageReply(drag.groupId, drag.messageId);
  }
  _bubbleDragSnapBack(drag);
  _replayHeldLogRefresh(drag.groupId);
}

if (isTouchDevice()) {
  document.addEventListener('touchstart', _onBubbleTouchStart, { passive: true });
  document.addEventListener('touchmove', _onBubbleTouchMove, { passive: false });
  document.addEventListener('touchend', _onBubbleTouchEnd);
  document.addEventListener('touchcancel', _onBubbleTouchEnd);
}

export async function groupsMessageRetry(groupId, messageId, el) {
  if (_messagePending.has(messageId)) return;
  _messagePending.add(messageId);
  if (el) el.disabled = true;
  try { await state.sharing.retryMessage(groupId, messageId); }
  catch (err) { _messageErrorToast(err); }
  finally { _messagePending.delete(messageId); if (_conversationOpen(groupId)) _refreshMessagesLog(groupId); }
}

export function groupsMessageEdit(groupId, messageId) {
  const message = state.sharing.getMessages(groupId).find(m => m.id === messageId);
  if (!message) return;
  _editingMessage = { groupId, messageId, text: message.text };
  _refreshMessagesLog(groupId);
  const input = document.querySelector('#groupsView .groups-message-edit-input');
  if (input) { autoResizeTextarea(input, 180); input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
}

export function groupsMessageEditInput(el) {
  if (_editingMessage) _editingMessage.text = el.value;
  autoResizeTextarea(el, 180);
  updateScrollEdgeShadows(_messagesLog());
}

function _closeMessageEdit(groupId) {
  _editingMessage = null;
  _logRefreshHeld = false;
  _newMessageCount = 0; // the replay recounts what arrived, once
  if (_conversationOpen(groupId)) _refreshMessagesLog(groupId);
}

export async function groupsMessageEditSave(groupId, messageId, el) {
  if (_messagePending.has(messageId) || !_editingMessage) return;
  _messagePending.add(messageId);
  if (el) el.disabled = true;
  try {
    await state.sharing.editMessage(groupId, messageId, _editingMessage.text);
    _closeMessageEdit(groupId);
  } catch (err) {
    _messageErrorToast(err); // the editor stays open, words intact
    if (el) el.disabled = false;
  } finally { _messagePending.delete(messageId); }
}

export function groupsMessageEditCancel() {
  if (_editingMessage) _closeMessageEdit(_editingMessage.groupId);
}

export function groupsMessageDelete(groupId, messageId) {
  if (_messagePending.has(messageId)) return;
  showConfirmAction(t('groups.messages_delete_title'), t('groups.messages_delete_confirm'), async () => {
    if (_messagePending.has(messageId)) return;
    _messagePending.add(messageId);
    try {
      await state.sharing.deleteMessage(groupId, messageId);
      if (_editingMessage?.messageId === messageId) _editingMessage = null;
    } catch (err) { _messageErrorToast(err); }
    finally {
      _messagePending.delete(messageId);
      if (_conversationOpen(groupId) && !_editingMessage) _refreshMessagesLog(groupId);
    }
  }, null, { btnText: t('common.delete'), keepOpen: true });
}

export function groupsMessagesJump() {
  if (_editingMessage) _closeMessageEdit(_editingMessage.groupId);
  _newMessageCount = 0;
  _updateNewPill();
  _scrollConversationToBottom();
  if (_pollingGroupId) _markConversationRead(_pollingGroupId);
}

/** Switch the detail subview. View state only, so read-only may. */
export function groupsSubview(subview) {
  if (!['items', 'routing', 'messages', 'members', 'games'].includes(subview) || subview === _groupSubview) return;
  if (subview === 'games' && !gamesAnyVisible()) return; // the chip is gone; the subview is too
  _stopConversationPolling(); // arriving again is an arrival: scroll, read, poll
  _groupSubview = subview;
  if (selectedGroupId) selectGroup(selectedGroupId);
  else renderGroups();
}

function groupSubviewHtml(groupId) {
  const tabs = [
    ['items', 'list', 'groups.subview_items'],
    ['routing', 'git-branch', 'groups.subview_routing'],
    ['messages', 'message-square', 'groups.subview_messages'],
    // The Games chip exists only while a game does (the
    // per-user visibility setting): hide all three, or the
    // master switch, and the subview goes with it — for this
    // viewer only; the group and its files are untouched.
    ...(gamesAnyVisible() ? [['games', 'board-games', 'groups.subview_games']] : []),
    ['members', 'users', 'groups.subview_members'],
  ];
  // The Messages button wears the group's unread chip and the
  // Games button the group's pending-turn count — the same
  // .tab-badge the Group tab carries, rendered empty and painted
  // by updateGroupUnreadCounts from the one derivation, so a
  // member on any other subview sees what waits on each. Each
  // chip carries its group id: the painter reads that group alone.
  return `<div class="page-filters groups-subviews" role="tablist">${tabs.map(([key, icon, label]) =>
    `<button type="button" class="filter-btn${_groupSubview === key ? ' active' : ''}" role="tab" aria-selected="${_groupSubview === key}" data-action="groups-subview" data-subview="${key}">${lucideIcon(icon, 14, 'currentColor')} ${t(label)}${key === 'messages' || key === 'games' ? `<span class="tab-badge" data-group-id="${esc(groupId)}" hidden><span class="tab-badge-num"></span></span>` : ''}</button>`).join('')}</div>`;
}

/** Detail pane HTML for the selected group (or the empty state). */
async function detailPaneHtml(selected) {
  const groups = state.sharing.getAllGroups();
  // A Games standing whose games the viewer has all hidden (the
  // visibility setting) reads as the items index — the chip is
  // gone, so the pane cannot sit on the subview either.
  const sub = _groupSubview === 'games' && !gamesAnyVisible() ? 'items' : _groupSubview;
  // This was already async for the management card, so the pointer
  // load rides along and the index never paints before its flags.
  if (selected && sub !== 'messages') await loadIndexPrivacy();
  if (selected && sub === 'routing') await loadRouting(selected);
  if (selected && sub === 'messages') {
    // Async on Drive, synchronous on the stubs — await, never .catch.
    let member = null;
    try { member = await state.sharing.getCurrentMember(selected.id); } catch { member = null; }
    _conversationMe = { groupId: selected.id, member };
  }
  if (selected && sub === 'games') {
    // The games pane needs the viewer's roster row the same way:
    // whose turn it is, and whose name the result banner speaks
    // to, are read off it.
    let member = null;
    try { member = await state.sharing.getCurrentMember(selected.id); } catch { member = null; }
    setGroupGamesContext(selected.id, member);
  }
  // Slim header, then one subview: what the group holds, where its
  // arrivals land, or who is in it. The management card used to sit
  // above the index whether or not anyone came to manage anything.
  const subview = !selected ? ''
    : sub === 'routing'
      ? `<div class="groups-routing" data-group-id="${esc(selected.id)}">${routingHtml(selected)}</div>`
      : sub === 'messages'
        ? conversationHtml(selected)
        : sub === 'games'
          ? `<section class="groups-group-games" data-group-id="${esc(selected.id)}">${groupGamesHtml(selected)}</section>`
          : sub === 'members'
            ? await sharingGroupCardHtml(selected, { part: 'members' })
            : `<div class="groups-shared-index" data-group-id="${esc(selected.id)}">${sharedIndexHtml(selected)}</div>`;
  return selected
    ? `<div class="groups-detail-head"><button class="btn groups-back-btn" data-action="groups-back" title="${esc(t('groups.back_to_groups'))}" aria-label="${esc(t('groups.back_to_groups'))}">${lucideIcon('chevron-left', 18, 'currentColor')}</button>
       ${await sharingGroupCardHtml(selected, { part: 'header' })}</div>
       ${groupSubviewHtml(selected.id)}
       ${subview}`
    : `<div class="page-empty-state">
        <div class="empty-icon">${lucideIcon('users', 48, 'var(--muted)')}</div>
        <h3>${t('sharing.groups')}</h3>
        <p>${groups.length === 0 ? t('sharing.no_groups_hint') : t('groups.select_prompt')}</p>
      </div>`;
}

/** Keep a real group's Games address current, the announcements
 *  side's discipline (groupsAnnounceSubview): entering the Games
 *  subview promotes the plain Groups hash to the open game's own
 *  address, switching groups re-names the newly opened one, and
 *  leaving the subview — or the group, the announcements group
 *  included — drops the address back to `#groups`, all by
 *  replaceState, so no history entries appear. The hashes this
 *  helper may re-point are the ones the Groups view owns:
 *  `#groups` itself, the group-game addresses, and the
 *  announcements family's view addresses (the solo game
 *  addresses, `#groups/tips`) — one of those left standing over
 *  a real group names the wrong pane, and a refresh on it lands
 *  on the solo game, so a real-group selection (or the list)
 *  re-points it like any other owned hash. On the announcements
 *  group itself those addresses are that pane's own, kept
 *  current by its own sync (groupsAnnounceSubview, gamesSwitch);
 *  this helper's one job there is dropping a standing group
 *  address. Any other hash (an item deep link, #setup, a
 *  settings hash) is left exactly as it stands. The other
 *  subviews have no address of their own. */
function syncGroupGameHash() {
  const hash = location.hash;
  if (!hash) return;
  const announceAddr = hash === ANNOUNCE_TIPS_HASH || !!parseGamesHash(hash);
  if (hash !== '#groups' && !parseGroupGameHash(hash) && !announceAddr) return;
  if (announceAddr && selectedGroupId === ANNOUNCE_GROUP_ID) return;
  const onGames = !!selectedGroupId && selectedGroupId !== ANNOUNCE_GROUP_ID
    && _groupSubview === 'games' && gamesAnyVisible();
  const want = onGames
    ? groupGameHash(selectedGroupId, groupGamesEffectiveGame() || groupGamesActiveGame())
    : '#groups';
  if (hash !== want) history.replaceState(null, '', want);
}

/**
 * Select a group (null = back to the list). Exposed for data-action delegation.
 * Updates the panes in place and toggles the layout class so narrow screens
 * animate the master-detail slide (list slides left out, detail slides in
 * from the right, and the reverse on back). A full re-render here would
 * destroy the DOM and skip the transition; on wide screens the class is
 * inert so the in-place update is visually identical to a re-render.
 */
export function selectGroup(groupId, opts = {}) {
  closeBucketPicker();
  _stopConversationPolling();
  // The built-in announcements group is not the adapter's to know:
  // it renders from bundled content and the reader's own state, in
  // every mode, and no group file is ever loaded for it.
  if (groupId === ANNOUNCE_GROUP_ID) {
    // A caller may name the subview (the Tips deep link does);
    // a plain selection keeps the standing rule — a row wearing
    // an unread count lands in Announcements.
    if (opts.subview === 'tips' || opts.subview === 'announcements' || opts.subview === 'games') {
      _announceSubview = opts.subview;
      if (opts.subview === 'tips') { _tipOrder = null; _tipIndex = 0; }
    } else if (announceUnread() > 0) _announceSubview = 'announcements';
    selectedGroupId = groupId;
    syncGroupGameHash();
    const layout = document.querySelector('#groupsView .groups-layout');
    if (!layout) { renderGroups(); return; }
    ensureAnnounceState().then(() => {
      if (selectedGroupId !== ANNOUNCE_GROUP_ID) return; // superseded by a newer tap
      const detail = layout.querySelector('.groups-detail');
      if (detail) detail.innerHTML = announceDetailHtml();
      layout.querySelectorAll('.groups-list-item').forEach(el => {
        const on = el.dataset.groupId === ANNOUNCE_GROUP_ID;
        el.classList.toggle('selected', on);
        el.setAttribute('aria-current', on ? 'true' : 'false');
      });
      layout.classList.add('groups-detail-active');
      if (window.matchMedia('(max-width: 900px)').matches && _announceSubview !== 'announcements') window.scrollTo(0, 0);
      syncAnnouncePane();
      if (announceEffectiveSubview() === 'games') initGamesPane();
      updateGroupUnreadCounts();
    });
    return;
  }
  // Demo paints its groups through paintGroups alone (its sidebar
  // holds no real groups), so a selection there is a repaint, not the
  // in-place update below.
  if (localStorage.getItem('claw_cc_active_mode') === 'demo') {
    selectedGroupId = groupId || null;
    renderGroups();
    return;
  }
  // A row wearing an unread count is a row asking to be read: it lands
  // in the conversation. Any other selection keeps the standing subview.
  if (groupId && state.sharing?.getUnreadCount?.(groupId) > 0) _groupSubview = 'messages';
  // A caller may name the subview (the group-game deep link does):
  // the named landing wins over the unread flip, as the
  // announcements landings do over theirs.
  if (opts.subview === 'games') _groupSubview = 'games';
  selectedGroupId = groupId || null;
  const layout = document.querySelector('#groupsView .groups-layout');
  if (!layout || !state.sharing) { renderGroups(); return; }
  const mySelection = selectedGroupId;
  const selected = mySelection
    ? state.sharing.getAllGroups().find(g => g.id === mySelection)
    : null;
  if (mySelection && !selected) { renderGroups(); return; }
  syncGroupGameHash();
  detailPaneHtml(selected).then(html => {
    if (selectedGroupId !== mySelection) return; // superseded by a newer tap
    const detail = layout.querySelector('.groups-detail');
    if (detail) detail.innerHTML = html;
    const pane = layout.querySelector('.groups-shared-index');
    if (pane) applySectionGrid(pane);
    layout.querySelectorAll('.groups-list-item').forEach(el => {
      const on = el.dataset.groupId === mySelection;
      el.classList.toggle('selected', on);
      el.setAttribute('aria-current', on ? 'true' : 'false');
    });
    layout.classList.toggle('groups-detail-active', !!mySelection);
    // In the slider the detail replaces the list, so it starts at
    // its top: carrying a long list's scroll over would land deep
    // inside the group with the back button far above. Wide screens
    // keep both panes, and their scroll, untouched; back needs no
    // reset, since its button is only reachable from the top.
    if (mySelection && window.matchMedia('(max-width: 900px)').matches && _groupSubview !== 'messages') window.scrollTo(0, 0);
    syncGroupConversation();
    syncGroupGamesPane();
    updateGroupUnreadCounts();
  }).catch(e => { console.error('selectGroup:', e); renderGroups(); });
}

/** Toggle the Add/Join chooser menu. Exposed for data-action delegation. */
export function groupsAddMenu() {
  _addMenuOpen = !_addMenuOpen;
  renderGroups();
}

/** Run the chosen Add/Join action and close the menu. Exposed for data-action delegation. */
export function groupsAddChoice(choice) {
  _addMenuOpen = false;
  renderGroups();
  if (choice === 'create') window.sharingCreateGroup?.();
  else window.sharingOpenJoinCodeModal?.();
}

function addMenuHtml() {
  return `<div class="groups-add-wrap${_addMenuOpen ? ' open' : ''}">
    <button class="btn groups-add-btn" data-action="groups-add-menu" aria-haspopup="menu" aria-expanded="${_addMenuOpen ? 'true' : 'false'}">${lucideIcon('plus', 16)} ${t('groups.add_join_group')} ${lucideIcon('chevron-down', 14)}</button>
    ${_addMenuOpen ? `<div class="groups-add-menu" role="menu">
      <button class="header-menu-item" role="menuitem" data-action="groups-add-choice" data-choice="create"><span class="header-menu-icon">${lucideIcon('plus', 16)}</span> ${t('sharing.create_group')}</button>
      <button class="header-menu-item" role="menuitem" data-action="groups-add-choice" data-choice="join"><span class="header-menu-icon">${lucideIcon('log-in', 16)}</span> ${t('sharing.join_group')}</button>
    </div>` : ''}
  </div>`;
}

function groupListItemHtml(group, selected) {
  const unread = state.sharing.getUnreadCount?.(group.id) || 0;
  const games = _myMemberId ? groupYourMoveGames(group, _myMemberId).length : 0;
  const rowTotal = unread + games;
  return `<button class="groups-list-item${selected ? ' selected' : ''}" data-action="groups-select" data-group-id="${esc(group.id)}" aria-current="${selected ? 'true' : 'false'}">
    <span class="groups-list-item-icon">${groupAvatarImgHtml(group, 22) || lucideIcon('users', 16)}</span>
    <span class="groups-list-item-text">
      <span class="groups-list-item-name">${esc(group.name)}</span>
      <span class="groups-list-item-meta">${esc(_groupMetaText(group))}</span>
    </span>
    <span class="groups-list-item-unread" aria-label="${esc(spokenCountLabel(unread, games))}"${rowTotal ? '' : ' hidden'}>${unreadBadgeText(rowTotal)}</span>
  </button>`;
}

/** Render the Group tab. */
// No cooldown: the gate holds a structural poll's whole-tab repaint
// while an invite is typed (or any other interaction
// runs) and replays it after; the user's own renders run now, and one
// behind a render in flight queues one successor instead of racing it.
export const renderGroups = createRefreshGate(paintGroups, { cooldownMs: 0, held: interactionInProgress });

async function paintGroups() {
  closeBucketPicker(); // a repaint must not leave a stale picker on <body>
  const container = document.getElementById('groupsView');
  if (!container) return;
  if (!state.sharing) _stopConversationPolling();

  await ensureAnnounceState();
  // The games-visibility record rides the same beat: the subview
  // chips, the switchers and the your-move counts all derive
  // from it, so it settles before the paint reads any of them.
  await ensureGamesVisibility();
  const activeMode = localStorage.getItem('claw_cc_active_mode');
  const announceSelected = selectedGroupId === ANNOUNCE_GROUP_ID;

  // The announcements group exists in every mode — bundled content
  // and the reader's own state, nothing to load from Drive — so the
  // sidebar and its detail render around whatever the mode does with
  // real groups: in demo (or without a sharing adapter) it is the
  // only row, and the standing empty states keep the detail pane
  // when it is not selected.
  const paintShell = (sidebarListHtml, detailHtml, { actions = '' } = {}) => {
    container.innerHTML = `<div class="groups-layout${announceSelected ? ' groups-detail-active' : ''}">
      <aside class="groups-sidebar" aria-label="${t('sharing.groups')}">
        ${actions}
        <div class="groups-list scroll-edge-host">${sidebarListHtml}</div>
      </aside>
      <section class="groups-detail">${detailHtml}</section>
    </div>`;
    syncAnnouncePane();
    if (announceSelected && announceEffectiveSubview() === 'games') initGamesPane();
    updateGroupUnreadCounts();
    updateScrollEdgeShadows(container.querySelector('.groups-list'));
  };

  // Demo mode — group management is not available in the demo. The
  // hint rides in the sidebar, under the one row the demo has: on a
  // phone the detail pane is off-canvas until a group is picked, so
  // a hint living there would never be seen.
  if (activeMode === 'demo') {
    paintShell(announceListItemHtml(announceSelected) + `<p class="setting-hint groups-demo-hint">${esc(t('sharing.demo_hint'))}</p>`,
      announceSelected ? announceDetailHtml() : `<div class="page-empty-state">
      <div class="empty-icon">${lucideIcon('users', 48, 'var(--muted)')}</div>
      <h3>${t('sharing.demo_title')}</h3>
      <p>${t('sharing.demo_hint')}</p>
    </div>`);
    return;
  }

  if (!state.sharing) {
    paintShell(announceListItemHtml(announceSelected), announceSelected ? announceDetailHtml()
      : activeMode === 'googledrive' && !state.sharingInitFailed
        ? `<p class="setting-hint">${t('common.loading')}</p>`
        : `<p class="setting-hint">${t('sharing.no_drive')}</p>`);
    return;
  }

  ensureSubscribed();

  const groups = state.sharing.getAllGroups();
  if (selectedGroupId && !announceSelected && !groups.some(g => g.id === selectedGroupId)) selectedGroupId = null;
  const selected = selectedGroupId && !announceSelected ? groups.find(g => g.id === selectedGroupId) : null;

  // Groups whose files failed to load transiently this session — listed
  // disabled with a chip instead of being silently dropped.
  const skippedGroups = state.sharing.getSkippedGroups?.() || [];

  const listHtml = announceListItemHtml(announceSelected)
    + (groups.length === 0 && skippedGroups.length === 0
      ? `<p class="setting-hint">${t('sharing.no_groups_hint')}</p>`
      : groups.map(g => groupListItemHtml(g, g.id === selectedGroupId)).join('')
        + skippedGroups.map(skippedGroupItemHtml).join(''));

  const detailHtml = announceSelected ? announceDetailHtml() : await detailPaneHtml(selected);

  _captureLogScroll();
  container.innerHTML = `<div class="groups-layout${selected || announceSelected ? ' groups-detail-active' : ''}">
    <aside class="groups-sidebar" aria-label="${t('sharing.groups')}">
      <div class="groups-sidebar-actions">
        ${addMenuHtml()}
      </div>
      <div class="groups-list scroll-edge-host">${listHtml}</div>
    </aside>
    <section class="groups-detail">${detailHtml}</section>
  </div>`;
  const pane = container.querySelector('.groups-shared-index');
  if (pane) applySectionGrid(pane);
  syncGroupConversation();
  syncGroupGamesPane();
  syncAnnouncePane();
  if (announceSelected && announceEffectiveSubview() === 'games') initGamesPane();
  updateGroupUnreadCounts();
  updateScrollEdgeShadows(container.querySelector('.groups-list'));
}

window.selectGroup = selectGroup;
window.groupsAddMenu = groupsAddMenu;
window.groupsAddChoice = groupsAddChoice;
window.renderGroups = renderGroups;
window.groupsOpenSharedItem = groupsOpenSharedItem;
window.groupsSubview = groupsSubview;
window.groupsRoutingTarget = groupsRoutingTarget;
window.groupsMessageSend = groupsMessageSend;
window.groupsMessageReply = groupsMessageReply;
window.groupsMessageReplyCancel = groupsMessageReplyCancel;
window.groupsMessageQuoteJump = groupsMessageQuoteJump;
window.groupsMessageRetry = groupsMessageRetry;
window.groupsMessageEdit = groupsMessageEdit;
window.groupsMessageEditInput = groupsMessageEditInput;
window.groupsMessageEditSave = groupsMessageEditSave;
window.groupsMessageEditCancel = groupsMessageEditCancel;
window.groupsMessageDelete = groupsMessageDelete;
window.groupsMessagesJump = groupsMessagesJump;
window.groupsMessageSeen = groupsMessageSeen;
window.groupsMessageComposerInput = groupsMessageComposerInput;
window.groupsMessageComposerKeydown = groupsMessageComposerKeydown;
window.groupsAnnounceSubview = groupsAnnounceSubview;
window.groupsTipStep = groupsTipStep;
window.groupsTipGoto = groupsTipGoto;
window.groupsTipSeenToggle = groupsTipSeenToggle;

/** Subscribe once sharing exists, before the tab is ever opened: the
 *  unread count on the tab and in the title must not wait for a visit. */
export function initGroupConversation() {
  ensureSubscribed();
  updateGroupUnreadCounts();
  // The announcements cursor rides along: the tab chip must include
  // it before the Group tab is ever opened, so its state loads here
  // too and the counts repaint when it lands.
  ensureAnnounceState().then(() => updateGroupUnreadCounts()).catch(() => {});
  // The games-visibility record likewise: a hidden game must be
  // out of the your-move total before the tab is ever opened.
  ensureGamesVisibility().then(() => updateGroupUnreadCounts()).catch(() => {});
}
export { rerenderSharedIndex, refreshSharedIndex };
