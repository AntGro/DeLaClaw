import { lucideIcon } from './icons.js';
import state, { COMING_SOON, GENERAL_CATEGORY_COLOR, SHARED_CATEGORY, ALL_TABS } from './state.js';
import { esc, showToast, showConfirmAction, formatRelativeDate, formatRelativeDay, fetchAll, mdPlainText, applySectionGrid, onColorFor } from './utils.js';
import { t, getLang } from './i18n.js';
import { eventSpan, habitDueStatus, instantToDateStr, instantToTimeStr, isDateOnly, isHabitSnoozed, todoDueState, itemEdgeColor, localTimeZone, parseLocalDate, toDateStr } from './calendar-pure.js';
import { sharingGroupCardHtml, visibleMembers, memberLabel, avatarDot } from './sharing-ui.js';
import { buildSectionTree, orderKeyOf, compareOrderKeys } from './sections-pure.js';
import { isMasked, privacyChainForItem, privacyChainForNode, privacyKey, privacyMaskHtml, privacyEyeBtn, privacyPathLabel, bucketDisplayName, bucketLabelHtml, privacyLabelEyeKey, PRIVACY_MASK } from './privacy.js';
import { resolveSharedPointers } from './shared-pointers.js';
import { ROUTING_TYPES, sharedItemOrigin, isOwnSharedItem, matchRoutingRule, ruleMatchesOrigin, validRoutingTarget, loadRoutingRules, saveRoutingRules, sortCursors } from './shared-routing.js';

// ── Pure groups helpers ──
const GROUPS_ALPHA_PHRASE = 'alpha group';
const GROUPS_UNLOCK_KEY = 'claw_cc_groups_unlocked';

/** Early-access phrase check: the exact phrase, case-insensitive, trimmed. */
function isGroupsAlphaPhrase(value) {
  return typeof value === 'string' && value.trim().toLowerCase() === GROUPS_ALPHA_PHRASE;
}

/**
 * Whether the Group tab shows the real interface: always once the
 * release gate is off; while it is on, on devices that entered the
 * early-access phrase and for anyone who already belongs to a group.
 */
function groupsGateOpen({ gateOn, unlocked, groupCount }) {
  if (!gateOn) return true;
  return !!unlocked || groupCount > 0;
}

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
let _subscribed = false;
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
  if (_subscribed || !state.sharing || typeof state.sharing.onUpdate !== 'function') return;
  _subscribed = true;
  state.sharing.onUpdate((event, detail) => {
    if (ITEM_EVENTS.has(event)) {
      if (state.currentView === 'groups') refreshSharedIndex();
      return;
    }
    if (!STRUCTURAL_EVENTS.has(event)) return;
    // Auto-select only on 'group-created' (this device): a group discovered
    // via another device's poll ('group-discovered') must not steal selection.
    if (event === 'group-created' && detail?.group?.id) selectedGroupId = detail.group.id;
    if (event === 'group-deleted' && detail?.groupId === selectedGroupId) selectedGroupId = null;
    if (state.currentView === 'groups') renderGroups();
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
  if (stats) stats.textContent = _groupMetaText(selected);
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
// only the index and the counts), so a select being used keeps its DOM;
// the counts catch up on the next visit or rule change.

let _groupSubview = 'items'; // 'items' | 'routing' | 'members'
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

/** My buckets for one type, tree order, paths segment-masked. */
function routingBucketOptions(type) {
  const table = ROUTING_TYPES[type].bucketTable;
  const byId = _indexPrivacy?.trees.get(table);
  if (!byId) return [];
  const labelFor = n => bucketDisplayName(n.row, { emptyIsGeneral: table !== 'lists' });
  return [...byId.values()]
    .filter(n => n.kind === 'bucket' && n.row.name !== SHARED_CATEGORY)
    .sort((a, b) => compareOrderKeys(orderKeyOf(a, byId), orderKeyOf(b, byId)))
    .map(n => ({ id: n.id, row: n.row, label: privacyPathLabel(table, n, byId, labelFor) }));
}

function routingTargetHtml(type, rule, attrs) {
  const options = routingBucketOptions(type);
  const table = ROUTING_TYPES[type].bucketTable;
  const byId = _indexPrivacy?.trees.get(table);
  const targetRow = rule ? byId?.get(rule.target_id)?.row : null;
  const broken = !!rule && !validRoutingTarget(targetRow);
  // A hidden target says so beside the picker, dots and eye: items
  // routed there mask on arrival, and that must never read as items
  // vanishing. The option itself stays dots, as in every picker.
  let hiddenNote = '';
  if (rule && !broken) {
    const node = byId.get(rule.target_id);
    const chain = privacyChainForNode(table, node.id, byId);
    if (isMasked(chain)) {
      const labelFor = n => bucketDisplayName(n.row, { emptyIsGeneral: table !== 'lists' });
      hiddenNote = `<span class="groups-routing-hidden">${esc(t('groups.routing_hidden_target'))} ${bucketLabelHtml(node.row.color || GENERAL_CATEGORY_COLOR, privacyPathLabel(table, node, byId, labelFor), privacyLabelEyeKey(chain))}</span>`;
    }
  }
  return `<span class="groups-routing-target">
      <select class="groups-routing-select" data-action="groups-routing-target" ${attrs} aria-label="${esc(t('groups.routing_goes_to'))}">
        <option value=""${rule && !broken ? '' : ' selected'}>${esc(t('sharing.shared'))}</option>
        ${broken ? `<option value="${esc(rule.target_id)}" selected disabled>${esc(t('groups.routing_missing_bucket'))}</option>` : ''}
        ${options.map(o => `<option value="${esc(o.id)}"${rule && !broken && rule.target_id === o.id ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}
      </select>
      ${broken ? `<span class="groups-routing-broken">${lucideIcon('alert-triangle', 13, 'currentColor')} ${esc(t('groups.routing_broken'))}</span>` : ''}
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
            ${lucideIcon('arrow-right', 14, 'var(--muted)')}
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
            ${lucideIcon('arrow-right', 14, 'var(--muted)')}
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
  const pane = document.querySelector('#groupsView .groups-routing');
  if (pane && pane.dataset.groupId === group.id) pane.innerHTML = routingHtml(group);
}

/**
 * A target picked. Shared removes the rule and moves nothing. A real
 * bucket asks before moving what is already here — the counts are the
 * point, since a pre-stamp TODO may carry an editor's bucket — with
 * the dispatched sweep as an explicit extra: where an item was put by
 * hand is recorded nowhere, so that sweep takes hand-placed and
 * settled items too, and says so. Nothing to move, no modal.
 */
export async function groupsRoutingTarget(el) {
  const groupId = el?.dataset.groupId;
  const group = state.sharing?.getAllGroups().find(g => g.id === groupId);
  if (!group || _routing?.groupId !== groupId) return;
  const { memberId, itemType: type } = el.dataset;
  const catchAll = el.dataset.catchAll === '1';
  const key = `${groupId}:${memberId}:${type}:${catchAll ? '*' : el.dataset.bucketId || el.dataset.bucketName}`;
  if (_routingPending.has(key)) return;
  const sameRule = r => r.group_id === groupId && r.member_id === memberId && r.type === type
    && (catchAll ? r.catch_all : !r.catch_all && ruleMatchesOrigin(r, {
      bucket_id: el.dataset.bucketId || null,
      bucket_name: el.dataset.hasBucketName ? el.dataset.bucketName : null,
    }));
  const others = _routing.rules.filter(r => !sameRule(r));
  const existing = _routing.rules.find(sameRule);

  const commit = async (rule, moves) => {
    if (_routingPending.has(key)) return;
    _routingPending.add(key);
    el.disabled = true;
    try {
      const rules = rule ? [...others, rule] : others;
      await saveRoutingRules(state.db, rules);
      _routing.rules = rules;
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

  if (!el.value) {
    if (existing) await commit(null, []);
    return;
  }
  const rule = {
    id: existing?.id || crypto.randomUUID(),
    group_id: groupId, type, member_id: memberId,
    bucket_id: catchAll ? null : (el.dataset.bucketId || null),
    bucket_name: catchAll || !el.dataset.hasBucketName ? null : el.dataset.bucketName,
    ...(catchAll ? { catch_all: true } : {}),
    target_id: el.value,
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

/** Switch the detail subview. View state only, so read-only may. */
export function groupsSubview(subview) {
  if (!['items', 'routing', 'members'].includes(subview) || subview === _groupSubview) return;
  _groupSubview = subview;
  if (selectedGroupId) selectGroup(selectedGroupId);
  else renderGroups();
}

function groupSubviewHtml() {
  const tabs = [
    ['items', 'list', 'groups.subview_items'],
    ['routing', 'git-branch', 'groups.subview_routing'],
    ['members', 'users', 'groups.subview_members'],
  ];
  return `<div class="page-filters groups-subviews" role="tablist">${tabs.map(([key, icon, label]) =>
    `<button type="button" class="filter-btn${_groupSubview === key ? ' active' : ''}" role="tab" aria-selected="${_groupSubview === key}" data-action="groups-subview" data-subview="${key}">${lucideIcon(icon, 14, 'currentColor')} ${t(label)}</button>`).join('')}</div>`;
}

/** Detail pane HTML for the selected group (or the empty state). */
async function detailPaneHtml(selected) {
  const groups = state.sharing.getAllGroups();
  // This was already async for the management card, so the pointer
  // load rides along and the index never paints before its flags.
  if (selected) await loadIndexPrivacy();
  if (selected && _groupSubview === 'routing') await loadRouting(selected);
  // Slim header, then one subview: what the group holds, where its
  // arrivals land, or who is in it. The management card used to sit
  // above the index whether or not anyone came to manage anything.
  const subview = !selected ? ''
    : _groupSubview === 'routing'
      ? `<div class="groups-routing" data-group-id="${esc(selected.id)}">${routingHtml(selected)}</div>`
      : _groupSubview === 'members'
        ? await sharingGroupCardHtml(selected, { part: 'members' })
        : `<div class="groups-shared-index" data-group-id="${esc(selected.id)}">${sharedIndexHtml(selected)}</div>`;
  return selected
    ? `<button class="btn groups-back-btn" data-action="groups-back">${lucideIcon('chevron-left', 16)} ${t('groups.back_to_groups')}</button>
       ${await sharingGroupCardHtml(selected, { part: 'header' })}
       ${groupSubviewHtml()}
       ${subview}`
    : `<div class="page-empty-state">
        <div class="empty-icon">${lucideIcon('users', 48, 'var(--muted)')}</div>
        <h3>${t('sharing.groups')}</h3>
        <p>${groups.length === 0 ? t('sharing.no_groups_hint') : t('groups.select_prompt')}</p>
      </div>`;
}

/**
 * Select a group (null = back to the list). Exposed for data-action delegation.
 * Updates the panes in place and toggles the layout class so narrow screens
 * animate the master-detail slide (list slides left out, detail slides in
 * from the right, and the reverse on back). A full re-render here would
 * destroy the DOM and skip the transition; on wide screens the class is
 * inert so the in-place update is visually identical to a re-render.
 */
export function selectGroup(groupId) {
  selectedGroupId = groupId || null;
  const layout = document.querySelector('#groupsView .groups-layout');
  if (!layout || !state.sharing) { renderGroups(); return; }
  const mySelection = selectedGroupId;
  const selected = mySelection
    ? state.sharing.getAllGroups().find(g => g.id === mySelection)
    : null;
  if (mySelection && !selected) { renderGroups(); return; }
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
    if (mySelection && window.matchMedia('(max-width: 900px)').matches) window.scrollTo(0, 0);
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
  return `<button class="groups-list-item${selected ? ' selected' : ''}" data-action="groups-select" data-group-id="${esc(group.id)}" aria-current="${selected ? 'true' : 'false'}">
    <span class="groups-list-item-icon">${lucideIcon('users', 16)}</span>
    <span class="groups-list-item-text">
      <span class="groups-list-item-name">${esc(group.name)}</span>
      <span class="groups-list-item-meta">${esc(_groupMetaText(group))}</span>
    </span>
  </button>`;
}

/** Render the Group tab. */
export async function renderGroups() {
  const container = document.getElementById('groupsView');
  if (!container) return;

  // Release gate: group management rolls out gradually. While the gate
  // is on, the tab shows a coming-soon placeholder with an early-access
  // phrase box — entering the phrase unlocks the real interface on this
  // device (persisted), and anyone who already belongs to a group gets
  // in automatically. Sharing logic and existing groups are untouched;
  // only this interface is gated.
  const groupCount = state.sharing?.getAllGroups?.().length || 0;
  const unlocked = localStorage.getItem(GROUPS_UNLOCK_KEY) === '1';
  if (!groupsGateOpen({ gateOn: COMING_SOON.groups, unlocked, groupCount })) {
    container.innerHTML = `<div class="page-empty-state">
      <div class="empty-icon">${lucideIcon('users', 48, 'var(--muted)')}</div>
      <h3>${t('coming_soon.groups_title')}</h3>
      <p>${t('coming_soon.groups_hint')}</p>
      <div class="groups-unlock">
        <label for="groupsUnlockInput">${t('coming_soon.groups_unlock_label')}</label>
        <input id="groupsUnlockInput" class="page-search groups-unlock-input" type="text" data-action="groups-alpha-phrase" placeholder="${t('coming_soon.groups_unlock_placeholder')}" autocomplete="off" spellcheck="false">
      </div>
    </div>`;
    return;
  }

  const activeMode = localStorage.getItem('claw_cc_active_mode');

  // Demo mode — group management is not available in the demo.
  if (activeMode === 'demo') {
    container.innerHTML = `<div class="page-empty-state">
      <div class="empty-icon">${lucideIcon('users', 48, 'var(--muted)')}</div>
      <h3>${t('sharing.demo_title')}</h3>
      <p>${t('sharing.demo_hint')}</p>
    </div>`;
    return;
  }

  if (!state.sharing) {
    container.innerHTML = activeMode === 'googledrive' && !state.sharingInitFailed
      ? `<p class="setting-hint">${t('common.loading')}</p>`
      : `<p class="setting-hint">${t('sharing.no_drive')}</p>`;
    return;
  }

  ensureSubscribed();

  const groups = state.sharing.getAllGroups();
  if (selectedGroupId && !groups.some(g => g.id === selectedGroupId)) selectedGroupId = null;
  const selected = selectedGroupId ? groups.find(g => g.id === selectedGroupId) : null;

  // Groups whose files failed to load transiently this session — listed
  // disabled with a chip instead of being silently dropped.
  const skippedGroups = state.sharing.getSkippedGroups?.() || [];

  const listHtml = groups.length === 0 && skippedGroups.length === 0
    ? `<p class="setting-hint">${t('sharing.no_groups_hint')}</p>`
    : groups.map(g => groupListItemHtml(g, g.id === selectedGroupId)).join('')
      + skippedGroups.map(skippedGroupItemHtml).join('');

  const detailHtml = await detailPaneHtml(selected);

  container.innerHTML = `<div class="groups-layout${selected ? ' groups-detail-active' : ''}">
    <aside class="groups-sidebar" aria-label="${t('sharing.groups')}">
      <div class="groups-sidebar-actions">
        ${addMenuHtml()}
      </div>
      <div class="groups-list">${listHtml}</div>
    </aside>
    <section class="groups-detail">${detailHtml}</section>
  </div>`;
  const pane = container.querySelector('.groups-shared-index');
  if (pane) applySectionGrid(pane);
}

/** Early-access phrase box: a match persists the unlock on this device and re-renders into the real interface. Exposed for data-action delegation. */
export function groupsAlphaPhrase(el) {
  if (!isGroupsAlphaPhrase(el?.value)) return;
  localStorage.setItem(GROUPS_UNLOCK_KEY, '1');
  renderGroups();
}

window.selectGroup = selectGroup;
window.groupsAddMenu = groupsAddMenu;
window.groupsAddChoice = groupsAddChoice;
window.groupsAlphaPhrase = groupsAlphaPhrase;
window.renderGroups = renderGroups;
window.groupsOpenSharedItem = groupsOpenSharedItem;
window.groupsSubview = groupsSubview;
window.groupsRoutingTarget = groupsRoutingTarget;
export { rerenderSharedIndex, refreshSharedIndex };
