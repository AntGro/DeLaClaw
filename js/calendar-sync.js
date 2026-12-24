// ===================================================================
// CALENDAR SYNC — sync habits, todos, birthdays, events to Google Calendar
// ===================================================================
// Creates a dedicated "DeLaClaw" calendar ("DeLaClawDev" off-production,
// via js/drive-folders.js) and maps items via the
// gcal_sync table. Works with Drive and Demo backends only.
// Demo mode: table + settings exist but no actual API calls.
//
// Token: reuses the Drive token (which includes calendar.app.created
// scope). No separate OAuth flow — any device connected to Google Drive
// automatically has calendar access. The sync toggle in shared settings
// is the sole gate for whether sync fires.
// ===================================================================

import state, { SHARED_CATEGORY } from './state.js';
import { t } from './i18n.js';
import { showToast, showConfirmAction, closeConfirmAction } from './utils.js';
import { lucideIcon } from './icons.js';
import { getTodoCategories } from './todos.js';
import { getHabitCategories } from './habits.js';
import { driveFolderSuffix, currentHostname } from './drive-folders.js';
import { isHabitSnoozed, dropInvalidDateOnly } from './calendar-pure.js';

const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';

// ── Token: provided by the Drive adapter ────────────────────────

let _getToken = null;

// ── Settings helpers ────────────────────────────────────────────

async function getSetting(key) {
  const { data } = await state.db.from('settings').select('value').eq('key', key).single();
  return data?.value ?? null;
}

async function setSetting(key, value) {
  await state.db.from('settings').upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' });
}

export async function isCalSyncEnabled() {
  return (await getSetting('gcal_sync_enabled')) === 'true';
}

export async function getCalSyncPrefs() {
  const [enabled, calId, habits, todos, birthdays, events] = await Promise.all([
    getSetting('gcal_sync_enabled'),
    getSetting('gcal_calendar_id'),
    getSetting('gcal_sync_habits'),
    getSetting('gcal_sync_todos'),
    getSetting('gcal_sync_birthdays'),
    getSetting('gcal_sync_events'),
  ]);
  return {
    enabled: enabled === 'true',
    calendarId: calId,
    habits: habits !== 'false',   // default true
    todos: todos !== 'false',     // default true
    birthdays: birthdays !== 'false', // default true
    events: events !== 'false',   // default true
  };
}

// ── Calendar CRUD (API) ─────────────────────────────────────────

async function findOrCreateCalendar(token, name = `DeLaClaw${driveFolderSuffix(currentHostname())}`) {
  // Check if we already have a saved calendar ID
  const savedId = await getSetting('gcal_calendar_id');
  if (savedId) {
    // Verify it still exists by fetching it directly (calendar.app.created allows this)
    const checkResp = await fetch(`${CALENDAR_API}/calendars/${encodeURIComponent(savedId)}`, {
      headers: { 'Authorization': `Bearer ${token}` },
    });
    if (checkResp.ok) return savedId;
    // Gone (404) or forbidden — fall through to create a new one
  }
  // Create a new app-owned calendar (calendar.app.created scope covers this)
  const createResp = await fetch(`${CALENDAR_API}/calendars`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ summary: name, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
  });
  if (createResp.status === 403) throw new Error('Calendar scope not granted (403)');
  if (!createResp.ok) throw new Error(`Calendar create failed: ${createResp.status}`);
  return (await createResp.json()).id;
}

async function createEvent(token, calendarId, event) {
  const resp = await fetch(`${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(event),
  });
  if (!resp.ok) throw new Error(`Event create failed: ${resp.status}`);
  return await resp.json();
}

async function updateEvent(token, calendarId, eventId, event) {
  const resp = await fetch(`${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, {
    method: 'PATCH',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(event),
  });
  if (!resp.ok) {
    if (resp.status === 404) return null; // Event was deleted externally
    throw new Error(`Event update failed: ${resp.status}`);
  }
  return await resp.json();
}

async function deleteEvent(token, calendarId, eventId) {
  const resp = await fetch(`${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${token}` },
  });
  // 404/410 = already deleted, that's fine
  if (!resp.ok && resp.status !== 404 && resp.status !== 410) {
    throw new Error(`Event delete failed: ${resp.status}`);
  }
}

// ── Calendar wipe ───────────────────────────────────────────────
// Delete EVERY event in a calendar: paginated events.list (recurring
// series come back as single masters; an explicit far-past timeMin keeps
// overdue items in the listing) + batch deletes. All-or-nothing: throws
// if any event survives, so callers never clear the gcal_sync ledger
// while events remain. Also removes orphan events that have no ledger
// row (e.g. event created, then the gcal_sync upload failed).

async function wipeCalendarEvents(token, calendarId) {
  const ids = [];
  let pageToken = null;
  do {
    const params = new URLSearchParams({
      maxResults: '2500',
      singleEvents: 'false',
      timeMin: '2000-01-01T00:00:00Z',
      fields: 'items(id),nextPageToken',
    });
    if (pageToken) params.set('pageToken', pageToken);
    const resp = await fetch(
      `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events?${params.toString()}`,
      { headers: { 'Authorization': `Bearer ${token}` } });
    if (resp.status === 404) return; // calendar gone — nothing to wipe
    if (!resp.ok) throw new Error(`Event list failed: HTTP ${resp.status}`);
    const body = await resp.json();
    for (const it of (body.items || [])) if (it && it.id) ids.push(it.id);
    pageToken = body.nextPageToken || null;
  } while (pageToken);

  const calPath = `/calendar/v3/calendars/${encodeURIComponent(calendarId)}`;
  const ops = ids.map(id => ({ method: 'DELETE', path: `${calPath}/events/${encodeURIComponent(id)}` }));
  const results = await sendBatch(token, ops);
  const failed = [];
  for (let i = 0; i < ids.length; i++) {
    const s = results[i] ? (results[i].status || 0) : 0;
    if (!((s >= 200 && s < 300) || s === 404 || s === 410)) failed.push(ids[i]);
  }
  if (failed.length > 0) throw new Error(`${failed.length} event(s) could not be deleted`);
}

// True while a calendar-wide wipe is in flight. _syncTableInner returns
// early without consuming dirty sets, so events created mid-wipe keep
// their dirty marks for the next run instead of being orphaned by the
// ledger clear that follows the wipe.
let _wipeRunning = false;

/**
 * Delete every event in the DeLaClaw calendar, whatever its origin
 * (ledger rows, or orphans with no row). All-or-nothing: throws on
 * failure, so the caller must keep the gcal_sync ledger intact on error.
 */
export async function wipeDeLaClawCalendar() {
  if (state.demoMode) return;
  const prefs = await getCalSyncPrefs();
  if (!prefs.calendarId || !_getToken) return;
  let token = null;
  try { token = await _getToken(); } catch (_) { return; }
  if (!token) return;
  _wipeRunning = true;
  try {
    await wipeCalendarEvents(token, prefs.calendarId);
  } finally {
    _wipeRunning = false;
  }
}

/** Remove every row from the gcal_sync ledger. */
export async function clearSyncEntries() {
  await state.db.from('gcal_sync').delete().neq('item_type', '__never__');
}

// ── gcal_sync table operations ──────────────────────────────────
// The table is a bare set of live (item_type, item_id) pairs. The Google
// event ID is derived from the item ID (dashes stripped from the UUID):
// 32 hex chars, valid base32hex (a-v, 0-9). Rows written before the
// deterministic-ID migration still carry gcal_event_id — it wins while
// present so the migration's delete phase can address the old events.

const EVENT_ID_RE = /^[a-v0-9]{5,1024}$/;

/** Derive the Google event ID for an item, or null if the id is not a valid base. */
export function deterministicEventId(itemId) {
  const stripped = String(itemId).replace(/-/g, '');
  return EVENT_ID_RE.test(stripped) ? stripped : null;
}

/** Event ID for a sync entry: stored id wins during the migration transition, else derived. */
function eventIdForEntry(itemId, entry) {
  return entry?.gcal_event_id || deterministicEventId(itemId);
}

async function getSyncEntry(itemType, itemId) {
  const { data } = await state.db.from('gcal_sync').select('*')
    .eq('item_type', itemType).eq('item_id', itemId).single();
  return data;
}

async function upsertSyncEntry(itemType, itemId) {
  await state.db.from('gcal_sync').delete().eq('item_type', itemType).eq('item_id', itemId);
  await state.db.from('gcal_sync').insert({ item_type: itemType, item_id: itemId });
}

async function deleteSyncEntry(itemType, itemId) {
  await state.db.from('gcal_sync').delete().eq('item_type', itemType).eq('item_id', itemId);
}

// ── Item → Event conversion ─────────────────────────────────────

/**
 * All items of a type that should currently have a calendar event, plus the
 * ids of shared rows whose sharing data isn't loaded yet ('deferred' —
 * their events are kept as-is and never orphan-deleted).
 */
async function getSyncableItems(itemType) {
  const items = [];
  const deferredIds = new Set(); // shared rows skipped: keep their events, don't orphan-delete
  const resolveRow = (type, row) => {
    const r = resolveSharedRow(type, row);
    if (r.status === 'deferred') { deferredIds.add(row.id); return null; }
    if (r.status === 'gone') return null;
    return r.item;
  };
  if (itemType === 'habit') {
    const { data: habits } = await state.db.from('habits').select('*');
    for (const h of (habits || [])) {
      const item = resolveRow('habit', h);
      if (item?.next_due && !isHabitSnoozed(item, toLocalDateStr(new Date()))) items.push({ id: item.id, item });
    }
  } else if (itemType === 'todo') {
    const { data: todos } = await state.db.from('todos').select('*');
    for (const td of (todos || [])) {
      const item = resolveRow('todo', td);
      if (item?.due_date) item.due_date = dropInvalidDateOnly(item.due_date);
      if (item && !item.done && (item.due_date || item.snooze_until)) items.push({ id: item.id, item });
    }
  } else if (itemType === 'birthday') {
    const { data: birthdays } = await state.db.from('birthdays').select('*');
    for (const b of (birthdays || [])) {
      if (b.date || b.birthday) items.push({ id: b.id, item: b });
    }
  } else if (itemType === 'event') {
    const { data: events } = await state.db.from('events').select('*');
    for (const ev of (events || [])) {
      const item = resolveRow('event', ev);
      if (item && (item.start_ts || item.start_date)) items.push({ id: item.id, item });
    }
  }
  return { items, deferredIds };
}

function getCatLabel(catMap, catId) {
  if (!catId) return '';
  const cat = catMap.get(catId);
  if (!cat) return '';
  return cat.shortname || cat.name || '';
}

/**
 * Category label for a shared item's event title. Shared items keep
 * per-member categories on the local pointer row — recategorizing writes
 * only the pointer, never the shared payload. The payload/creator category
 * is just the sharer's value at share time and is meaningless to other
 * members, so a pointer with no real local category (received share, never
 * recategorized: category_id null or the __shared__ pseudo-category) gets
 * no category segment at all.
 */
function sharedItemCatLabel(item, catMap) {
  const cat = item.category_id ? catMap.get(item.category_id) : null;
  if (cat && cat.name !== SHARED_CATEGORY) return cat.shortname || cat.name || '';
  return '';
}

/** Format a Date as YYYY-MM-DD in the device's local timezone. */
function toLocalDateStr(d) {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

/**
 * Calendar date (YYYY-MM-DD) for an event, in the device's local timezone.
 * DeLaClaw stores deadlines as UTC ISO strings, but the calendar is a
 * day-level projection in local time: slicing the UTC string directly puts
 * post-midnight local deadlines (e.g. 00:30 BST) on the previous day, and
 * the same UTC round-trip made nextDay() return the start date instead of
 * the day after during BST. Date-only values (no time component) are
 * already calendar dates and pass through unchanged.
 */
function localDateStr(value) {
  const s = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 10);
  return toLocalDateStr(d);
}

/** Google all-day end.date is exclusive — return the day after (local time). */
function nextDay(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + 1);
  return toLocalDateStr(d);
}

function habitToEvent(habit) {
  if (!habit.next_due) return null;
  // Actively snoozed habits produce no event (they return on the wake date,
  // overdue — the sync then recreates the event at the stored next_due).
  if (isHabitSnoozed(habit, toLocalDateStr(new Date()))) return null;
  const date = localDateStr(habit.next_due); // YYYY-MM-DD, local time
  // Shared habits: [Habit][category][group name]; personal: [Habit][category]
  // The category is the member's own (local pointer row), not the creator's.
  const prefix = habit._sharedGroupName
    ? (() => { const catLabel = sharedItemCatLabel(habit, getHabitCategories()); return catLabel ? `[Habit][${catLabel}][${habit._sharedGroupName}]` : `[Habit][${habit._sharedGroupName}]`; })()
    : (() => { const catLabel = getCatLabel(getHabitCategories(), habit.category_id); return catLabel ? `[Habit][${catLabel}]` : '[Habit]'; })();
  return {
    summary: `${prefix} ${habit.name}`,
    start: { date },
    end: { date: nextDay(date) },
    extendedProperties: { private: { delaclaw_type: 'habit', delaclaw_id: habit.id } },
  };
}

function todoToEvent(todo) {
  const date = todo.due_date || todo.snooze_until;
  if (!date) return null;
  const d = localDateStr(date); // YYYY-MM-DD in local time (stored value is UTC)
  // Shared todos: [TODO][category][group name]; personal: [TODO][category]
  // The category is the member's own (local pointer row), not the payload's.
  const prefix = todo._sharedGroupName
    ? (() => { const catLabel = sharedItemCatLabel(todo, getTodoCategories()); return catLabel ? `[TODO][${catLabel}][${todo._sharedGroupName}]` : `[TODO][${todo._sharedGroupName}]`; })()
    : (() => { const catLabel = getCatLabel(getTodoCategories(), todo.category_id); return catLabel ? `[TODO][${catLabel}]` : '[TODO]'; })();
  return {
    summary: `${prefix} ${todo.text}`,
    start: { date: d },
    end: { date: nextDay(d) },
    extendedProperties: { private: { delaclaw_type: 'todo', delaclaw_id: todo.id } },
  };
}

function calEventToEvent(ev) {
  // Shared events: [Event][group name]; personal: [Event]
  const prefix = ev._sharedGroupName ? `[Event][${ev._sharedGroupName}]` : '[Event]';
  const base = {
    summary: `${prefix} ${ev.title || ''}`,
    ...(ev.note ? { description: ev.note } : {}),
    extendedProperties: { private: { delaclaw_type: 'event', delaclaw_id: ev.id } },
  };
  if (ev.all_day) {
    if (!ev.start_date) return null;
    // Google all-day end.date is exclusive: stored end is inclusive.
    return {
      ...base,
      start: { date: ev.start_date },
      end: { date: nextDay(ev.end_date || ev.start_date) },
    };
  }
  if (!ev.start_ts || !ev.end_ts) return null;
  return {
    ...base,
    start: { dateTime: ev.start_ts, ...(ev.timezone ? { timeZone: ev.timezone } : {}) },
    end: { dateTime: ev.end_ts, ...(ev.timezone ? { timeZone: ev.timezone } : {}) },
  };
}

function birthdayToEvent(birthday) {
  const dateStr = birthday.date || birthday.birthday;
  if (!dateStr) return null;
  const mmdd = dateStr.slice(5); // MM-DD
  let year = new Date().getFullYear();
  // Feb 29 guard: advance to the next leap year if current year isn't one
  if (mmdd === '02-29') {
    while ((year % 4 !== 0) || (year % 100 === 0 && year % 400 !== 0)) year++;
  }
  const startDate = `${year}-${mmdd}`;
  return {
    summary: `[Birthday] ${birthday.name}`,
    start: { date: startDate },
    end: { date: nextDay(startDate) },
    recurrence: ['RRULE:FREQ=YEARLY'],
    extendedProperties: { private: { delaclaw_type: 'birthday', delaclaw_id: birthday.id } },
  };
}

function itemToEvent(itemType, item) {
  switch (itemType) {
    case 'habit': return habitToEvent(item);
    case 'todo': return todoToEvent(item);
    case 'birthday': return birthdayToEvent(item);
    case 'event': return calEventToEvent(item);
    default: return null;
  }
}

// ── Public API ──────────────────────────────────────────────────

/**
 * Initialize calendar sync module. Call on page load.
 * @param {Function} getTokenFn — async function that returns a valid Google token (from the Drive adapter)
 */
export function initCalSync(getTokenFn) {
  _getToken = getTokenFn;
}

/**
 * Enable calendar sync: create calendar, save settings.
 * No separate OAuth — reuses the Drive token.
 * Returns the calendar ID on success, null on failure.
 */
export async function enableCalSync() {
  if (state.demoMode) {
    await setSetting('gcal_sync_enabled', 'true');
    await setSetting('gcal_calendar_id', 'demo-calendar-id');
    return 'demo-calendar-id';
  }
  if (!_getToken) return null;
  try {
    const token = await _getToken();
    if (!token) { showToast(t('cal_sync.enable_failed'), 'error'); return null; }
    const calId = await findOrCreateCalendar(token);
    await setSetting('gcal_sync_enabled', 'true');
    await setSetting('gcal_calendar_id', calId);
    return calId;
  } catch (e) {
    console.error('Calendar sync enable failed:', e);
    const msg = String(e?.message || '');
    if (msg.includes('403') || msg.includes('Insufficient')) {
      // Calendar scope not granted — show modal, then request permission
      const adapter = state.driveAdapter;
      if (adapter?.requestCalendarScope) {
        const userConfirmed = await new Promise(resolve => {
          showConfirmAction(
            t('cal_sync.scope_prompt_title'),
            t('cal_sync.scope_prompt_body'),
            () => resolve(true),
            t('cal_sync.scope_prompt_detail'),
            {
              detailHtml: true,
              variant: 'neutral',
              btnText: t('cal_sync.scope_prompt_btn'),
              iconSvg: lucideIcon('calendar-check', 32),
              btnIconSvg: lucideIcon('calendar-check', 16, '#fff'),
              onCancel: () => resolve(false),
            }
          );
        });
        if (!userConfirmed) return null;
        try {
          const newToken = await adapter.requestCalendarScope();
          if (newToken) {
            const calId = await findOrCreateCalendar(newToken);
            await setSetting('gcal_sync_enabled', 'true');
            await setSetting('gcal_calendar_id', calId);
            return calId;
          }
        } catch (e2) {
          console.error('Calendar scope re-request failed:', e2);
          const msg2 = String(e2?.message || '');
          if (msg2.includes('access_denied') || msg2.includes('popup_closed')) {
            // User declined or closed the popup — no toast
          } else if (msg2.includes('403') || msg2.includes('Insufficient')) {
            showToast(t('cal_sync.scope_missing'), 'error');
          } else {
            showToast(t('cal_sync.enable_failed'), 'error');
          }
        }
      } else {
        showToast(t('cal_sync.scope_missing'), 'error');
      }
    } else {
      showToast(t('cal_sync.enable_failed'), 'error');
    }
    return null;
  }
}

/**
 * Disable calendar sync. Deletes every event from the DeLaClaw calendar
 * (wipe-based: ledger rows and orphans alike) but keeps the calendar
 * itself so it can be reused on re-enable (avoids orphaned/duplicate
 * calendars). All-or-nothing: on wipe failure the error propagates and both
 * the ledger and the enabled flag are left untouched, so the user can retry
 * from a consistent state. With deleteCalendar=true (account deletion) the
 * whole calendar is deleted instead; the DELETE response is verified — any
 * failure throws before the ledger or calendar ID are cleared, so a calendar
 * full of user data can never silently orphan.
 */
export async function disableCalSync({ deleteCalendar = false, onProgress } = {}) {
  if (!state.demoMode && _getToken) {
    const token = await _getToken();
    const calId = await getSetting('gcal_calendar_id');
    if (token && calId) {
      if (deleteCalendar) {
        // Account deletion — remove the entire calendar from Google
        const res = await fetch(`${CALENDAR_API}/calendars/${encodeURIComponent(calId)}`, {
          method: 'DELETE',
          headers: { 'Authorization': `Bearer ${token}` },
        });
        if (!res.ok && res.status !== 404) {
          throw new Error(`calendar delete failed: HTTP ${res.status}`);
        }
        // Clear all local sync entries
        await clearSyncEntries();
      } else {
        // Normal toggle — wipe every event, then clear the ledger
        if (onProgress) onProgress({ type: null, index: 0, total: 1 });
        await wipeDeLaClawCalendar();
        await clearSyncEntries();
        if (onProgress) onProgress({ type: null, index: 1, total: 1, done: true });
      }
    }
  } else {
    // Demo or no token — just clear local sync entries
    await clearSyncEntries();
  }
  await setSetting('gcal_sync_enabled', 'false');
  if (deleteCalendar) await setSetting('gcal_calendar_id', '');
}

// ── Table-name → item-type mapping for Drive flush hook ─────────

const TABLE_TO_TYPE = { todos: 'todo', habits: 'habit', birthdays: 'birthday', events: 'event' };
// The inverse, derived so a type can never exist in one direction only
// (hand-written copies once omitted 'event': toggling events on pushed
// nothing, and failed toggle-off deletes were never requeued).
const TYPE_TO_TABLE = Object.fromEntries(Object.entries(TABLE_TO_TYPE).map(([table, type]) => [type, table]));
// Category tables → corresponding item table (shortname rename triggers full scan)
export const CAT_TABLE_TO_ITEM_TABLE = { todo_categories: 'todos', habit_categories: 'habits' };
const BATCH_ENDPOINT = 'https://www.googleapis.com/batch/calendar/v3';
const MAX_BATCH_SIZE = 50; // Google's limit per batch request

// ── Dirty-item tracking ─────────────────────────────────────────
// Views mutate in-memory state → adapter.from(table).update/insert/delete
// → scheduleSave → debounce → flush → _onTableFlushed → syncTable.
// To avoid scanning all items on every flush, track which IDs changed.
// markDirty() is called from the adapter wrapper on every write.

const _dirtyItems = new Map(); // table → Set<id>

// ── Serialization ──
// Calendar mutations (syncTable, deleteTypeEvents) snapshot the gcal_sync
// map at their start and act on it at their end. Two concurrent runs
// interleave at await points and act on stale snapshots: double-POST of the
// same item, or one run clearing an entry the other just upserted (ghost /
// duplicate events in Google Calendar, unrepairable afterwards). A per-table
// promise chain serializes them: each call appends to the tail, a rejection
// never breaks the chain, and a waiter re-runs afterwards, picking up any
// dirty marks that arrived meanwhile.
const _tableChains = new Map(); // table → tail promise

function _withTableLock(tableName, fn) {
  const prev = _tableChains.get(tableName) || Promise.resolve();
  const cur = prev.catch(() => {}).then(fn);
  _tableChains.set(tableName, cur);
  const dropTail = () => { if (_tableChains.get(tableName) === cur) _tableChains.delete(tableName); };
  cur.then(dropTail, dropTail);
  return cur;
}

/**
 * Mark an item as dirty so the next flush syncs only it.
 * Called by the Drive adapter on non-GET mutations.
 * Also handles category tables: a category change triggers a full scan
 * of the corresponding item type (shortname affects event summaries).
 * @param {string} table — table name
 * @param {string|null} id — item ID, or null for bulk ops (forces full scan)
 */
export function markDirty(table, id) {
  // Category tables don't auto-dirty items. Shortname/name renames
  // are handled explicitly by the rename handlers in todos.js / habits.js
  // via markCategoryRenamed().
  if (CAT_TABLE_TO_ITEM_TABLE[table]) return;
  if (!TABLE_TO_TYPE[table]) return; // not a calendar-synced table
  if (!_dirtyItems.has(table)) _dirtyItems.set(table, new Set());
  const set = _dirtyItems.get(table);
  if (id === null) { set.add('__all__'); } // sentinel: full scan needed
  else { set.add(id); }
}

/**
 * Called by category rename handlers when shortname or name actually changed.
 * Marks all items of the corresponding type for a full calendar resync.
 * @param {string} catTable — category table name (e.g. 'habit_categories')
 */
export function markCategoryRenamed(catTable) {
  const itemTable = CAT_TABLE_TO_ITEM_TABLE[catTable];
  if (!itemTable) return;
  if (!_dirtyItems.has(itemTable)) _dirtyItems.set(itemTable, new Set());
  _dirtyItems.get(itemTable).add('__all__');
}

/**
 * Build a multipart/mixed batch body and send it to the Calendar batch endpoint.
 * Each op: { method, path, body? }. Returns an array of per-op { status, body }.
 */
async function sendBatch(token, ops) {
  if (ops.length === 0) return [];
  const results = [];
  for (let i = 0; i < ops.length; i += MAX_BATCH_SIZE) {
    const chunk = ops.slice(i, i + MAX_BATCH_SIZE);
    const boundary = `batch_delaclaw_${Date.now()}_${i}`;
    let body = '';
    for (let j = 0; j < chunk.length; j++) {
      const op = chunk[j];
      body += `--${boundary}\r\n`;
      body += `Content-Type: application/http\r\nContent-ID: <item${i + j}>\r\n\r\n`;
      body += `${op.method} ${op.path} HTTP/1.1\r\n`;
      if (op.body) {
        body += `Content-Type: application/json\r\n\r\n${JSON.stringify(op.body)}\r\n`;
      } else {
        body += `\r\n`;
      }
    }
    body += `--${boundary}--\r\n`;

    const resp = await fetch(BATCH_ENDPOINT, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': `multipart/mixed; boundary=${boundary}`,
      },
      body,
      // Lets the batch survive tab close on beforeunload/force-save flushes
      // (64KB body limit — larger batches behave as before).
      keepalive: true,
    });

    if (!resp.ok) {
      console.warn('Calendar batch request failed:', resp.status);
      for (let j = 0; j < chunk.length; j++) results.push({ status: resp.status, body: null });
      continue;
    }

    // Parse multipart response
    const respText = await resp.text();
    const respBoundary = resp.headers.get('Content-Type')?.match(/boundary=(.+)/)?.[1];
    if (respBoundary) {
      const parts = respText.split(`--${respBoundary}`).filter(p => p.trim() && p.trim() !== '--');
      for (const part of parts) {
        const statusMatch = part.match(/HTTP\/1\.1 (\d+)/);
        const status = statusMatch ? parseInt(statusMatch[1]) : 0;
        const jsonMatch = part.match(/\{[\s\S]*\}/);
        let parsed = null;
        if (jsonMatch) try { parsed = JSON.parse(jsonMatch[0]); } catch (_) {}
        results.push({ status, body: parsed });
      }
    }
  }
  return results;
}

// ── Shared-item resolution ────────────────────────────────────────────
// Shared todos/habits live as pointer rows locally (empty text/name, no
// dates); the real data sits in the sharing layer's payload. Resolve a
// pointer into a calendar-ready row, or report why it can't be synced yet.

/** Sentinel: shared row whose sharing data isn't loaded yet — skip it, never delete its event. */
export const SHARED_NOT_READY = Symbol('shared-not-ready');

function sharingLoaded() {
  try { return state.sharing?.isReady?.() === true; }
  catch { return false; }
}

function sharedGroupName(groupId) {
  try {
    if (typeof state.sharing?.getGroupName === 'function') {
      return state.sharing.getGroupName(groupId) || null;
    }
    const g = state.sharing?.getAllGroups?.().find(x => x.id === groupId);
    return g?.name || null;
  } catch { return null; }
}

/**
 * Resolve a DB row into the item the calendar should sync.
 * Returns { status, item } where status is:
 *  - 'personal' — not a shared row, use item as-is
 *  - 'ready'    — shared row merged with its payload (item set)
 *  - 'deferred' — shared row but sharing isn't loaded yet (skip, don't delete)
 *  - 'gone'     — shared row whose item no longer exists remotely (delete event)
 */
function resolveSharedRow(itemType, row) {
  if (!row?.shared_id) return { status: 'personal', item: row };
  if (!sharingLoaded()) return { status: 'deferred' };
  let sh = null;
  try {
    if (itemType === 'todo') {
      sh = state.sharing.getAllSharedItems().find(i => i.item_type === 'todo' && i.id === row.shared_id) || null;
    } else if (itemType === 'habit') {
      sh = state.sharing.getAllSharedHabits().find(h => h.id === row.shared_id) || null;
    } else if (itemType === 'event') {
      sh = state.sharing.getAllSharedItems().find(i => i.item_type === 'event' && i.id === row.shared_id) || null;
    }
  } catch { sh = null; }
  if (!sh) return { status: 'gone' };
  const groupName = sharedGroupName(row.shared_group_id);
  if (itemType === 'todo') {
    return {
      status: 'ready',
      item: {
        ...row,
        text: sh.payload?.text || sh.payload?.title || '',
        due_date: sh.payload?.due_date || null,
        snooze_until: sh.payload?.snooze_until || null,
        done: sh.done ? 1 : 0,
        _sharedCategory: sh.payload?.category || '',
        _sharedGroupName: groupName,
      },
    };
  }
  if (itemType === 'event') {
    const p = sh.payload || {};
    return {
      status: 'ready',
      item: {
        ...row,
        title: p.title || '',
        note: p.note || null,
        all_day: p.all_day ? 1 : 0,
        start_ts: p.start_ts || null,
        end_ts: p.end_ts || null,
        start_date: p.start_date || null,
        end_date: p.end_date || null,
        timezone: p.timezone || null,
        _sharedGroupName: groupName,
      },
    };
  }
  return {
    status: 'ready',
    item: {
      ...row,
      name: sh.name || '',
      next_due: sh.next_due || null,
      snoozed_until: sh.snoozed_until || null,
      frequency_rule: sh.frequency_rule || '',
      _sharedCategory: sh.creator_category || '',
      _sharedGroupName: groupName,
    },
  };
}

/**
 * Look up one item by type + id from the DB. Works regardless of whether
 * the UI refresh functions have populated state arrays.
 * Returns SHARED_NOT_READY for shared rows whose sharing data isn't loaded.
 */
async function getActiveItemFromDb(itemType, itemId) {
  if (itemType === 'habit') {
    const { data } = await state.db.from('habits').select('*').eq('id', itemId);
    const h = data?.[0];
    if (!h) return null;
    const r = resolveSharedRow('habit', h);
    if (r.status === 'deferred') return SHARED_NOT_READY;
    if (r.status === 'gone') return null;
    return (r.item.next_due && !isHabitSnoozed(r.item, toLocalDateStr(new Date()))) ? r.item : null;
  } else if (itemType === 'todo') {
    const { data } = await state.db.from('todos').select('*').eq('id', itemId);
    const td = data?.[0];
    if (!td) return null;
    const r = resolveSharedRow('todo', td);
    if (r.status === 'deferred') return SHARED_NOT_READY;
    if (r.status === 'gone') return null;
    return (!r.item.done && (r.item.due_date || r.item.snooze_until)) ? r.item : null;
  } else if (itemType === 'birthday') {
    const { data } = await state.db.from('birthdays').select('*').eq('id', itemId);
    const b = data?.[0];
    return (b && (b.date || b.birthday)) ? b : null;
  } else if (itemType === 'event') {
    const { data } = await state.db.from('events').select('*').eq('id', itemId);
    const ev = data?.[0];
    if (!ev) return null;
    const r = resolveSharedRow('event', ev);
    if (r.status === 'deferred') return SHARED_NOT_READY;
    if (r.status === 'gone') return null;
    return (r.item.start_ts || r.item.start_date) ? r.item : null;
  }
  return null;
}

/**
 * Sync only changed items for one table after a Drive flush.
 * Uses the dirty-item set to avoid scanning all items.
 * On first enable (empty gcal_sync), pushes all items.
 */
export function syncTable(tableName) {
  return _withTableLock(tableName, () => _syncTableInner(tableName));
}

async function _syncTableInner(tableName) {
  const itemType = TABLE_TO_TYPE[tableName];
  if (!itemType) return;

  const prefs = await getCalSyncPrefs();
  if (!prefs.enabled || !prefs.calendarId || state.demoMode || !_getToken) return;
  if (!prefs[itemType + 's']) return;
  if (_wipeRunning) return; // wipe in flight — keep dirty marks for the next run

  let token;
  try { token = await _getToken(); } catch (_) { return; }
  if (!token) return;

  const calPath = `/calendar/v3/calendars/${encodeURIComponent(prefs.calendarId)}`;

  // Consume dirty set for this table
  const dirtySet = _dirtyItems.get(tableName);
  _dirtyItems.delete(tableName);
  if (!dirtySet || dirtySet.size === 0) return; // nothing dirty → nothing to sync
  const fullScan = dirtySet.has('__all__');

  // ── Gather items to process ──
  const ops = [];
  const opMeta = [];

  if (fullScan) {
    // Full push: all items with dates → create or update; orphaned sync entries → delete
    const { items: wantSync, deferredIds } = await getSyncableItems(itemType);

    const { data: syncEntries } = await state.db.from('gcal_sync').select('*').eq('item_type', itemType);
    const syncMap = new Map((syncEntries || []).map(e => [e.item_id, e]));
    const handledIds = new Set();

    for (const { id, item } of wantSync) {
      handledIds.add(id);
      const event = itemToEvent(itemType, item);
      if (!event) continue;
      const existing = syncMap.get(id);
      const existingEventId = existing && eventIdForEntry(id, existing);
      if (existingEventId) {
        ops.push({ method: 'PATCH', path: `${calPath}/events/${encodeURIComponent(existingEventId)}`, body: event });
        opMeta.push({ action: 'update', id, eventId: existingEventId, event });
      } else {
        const newEventId = deterministicEventId(id);
        if (!newEventId) { console.warn(`Calendar sync: skipping ${itemType} ${id} — id cannot map to an event id`); continue; }
        ops.push({ method: 'POST', path: `${calPath}/events`, body: { ...event, id: newEventId } });
        opMeta.push({ action: 'create', id, event });
      }
    }

    for (const [itemId, entry] of syncMap) {
      if (handledIds.has(itemId) || deferredIds.has(itemId)) continue;
      const eventId = eventIdForEntry(itemId, entry);
      if (!eventId) continue;
      ops.push({ method: 'DELETE', path: `${calPath}/events/${encodeURIComponent(eventId)}` });
      opMeta.push({ action: 'delete', id: itemId });
    }
  } else {
    // Targeted sync: only dirty IDs
    for (const itemId of dirtySet) {
      const syncEntry = await getSyncEntry(itemType, itemId);
      const item = await getActiveItemFromDb(itemType, itemId);

      if (item === SHARED_NOT_READY) continue; // sharing not loaded yet — keep any existing event

      if (item) {
        const event = itemToEvent(itemType, item);
        if (!event) continue;
        const existingEventId = syncEntry && eventIdForEntry(itemId, syncEntry);
        if (existingEventId) {
          // Update existing event
          ops.push({ method: 'PATCH', path: `${calPath}/events/${encodeURIComponent(existingEventId)}`, body: event });
          opMeta.push({ action: 'update', id: itemId, eventId: existingEventId, event });
        } else {
          // Create new event with the deterministic id
          const newEventId = deterministicEventId(itemId);
          if (!newEventId) { console.warn(`Calendar sync: skipping ${itemType} ${itemId} — id cannot map to an event id`); continue; }
          ops.push({ method: 'POST', path: `${calPath}/events`, body: { ...event, id: newEventId } });
          opMeta.push({ action: 'create', id: itemId, event });
        }
      } else if (syncEntry) {
        // Item deleted or lost its date → remove event
        const eventId = eventIdForEntry(itemId, syncEntry);
        if (!eventId) continue;
        ops.push({ method: 'DELETE', path: `${calPath}/events/${encodeURIComponent(eventId)}` });
        opMeta.push({ action: 'delete', id: itemId });
      }
    }
  }

  if (ops.length === 0) return;

  // ── Execute batch ──
  let results;
  try {
    results = await sendBatch(token, ops);
  } catch (e) {
    // Whole batch failed (e.g. network down): nothing was applied, so keep
    // every attempted id dirty for a later run instead of dropping them.
    requeueFailedOps(tableName, opMeta.map(m => m.id));
    throw e;
  }

  // ── Process results ──
  const failedIds = new Set();
  // Retryable: unknown outcome, rate-limited, or server error. Other 4xx are
  // not retried — the request itself won't succeed on a later attempt.
  const isRetryable = (s) => s === 0 || s === 429 || s >= 500;
  for (let i = 0; i < opMeta.length; i++) {
    const meta = opMeta[i];
    const result = results[i] || { status: 0, body: null };
    const s = result.status;
    const ok2xx = s >= 200 && s < 300;

    try {
      if (meta.action === 'create') {
        if (ok2xx && result.body?.id) {
          await upsertSyncEntry(itemType, meta.id);
        } else if (s === 409) {
          // The deterministic id is already taken: the event was created by
          // an earlier attempt that never recorded its entry (crash between
          // insert and entry write, or an interrupted id migration). Patch it
          // into shape and record the entry — never create a duplicate.
          const eventId = deterministicEventId(meta.id);
          if (eventId && meta.event) {
            try {
              const patchResp = await fetch(`${CALENDAR_API}/calendars/${encodeURIComponent(prefs.calendarId)}/events/${encodeURIComponent(eventId)}`, {
                method: 'PATCH',
                headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(meta.event),
              });
              if (patchResp.ok) await upsertSyncEntry(itemType, meta.id);
              else failedIds.add(meta.id); // retried via the dirty set
            } catch (_) {
              failedIds.add(meta.id);
            }
          }
        } else if (isRetryable(s)) {
          failedIds.add(meta.id);
        }
      } else if (meta.action === 'delete') {
        // Only clear the sync entry if the delete actually succeeded (or the
        // event was already gone). Status 0 means "no parseable result" — not
        // success: keep the entry so a later run retries the delete (a 404
        // then clears it).
        if (ok2xx || s === 404 || s === 410) {
          await deleteSyncEntry(itemType, meta.id);
        } else if (isRetryable(s)) {
          failedIds.add(meta.id);
        }
      } else if (meta.action === 'update') {
        // update: sync entry stays as-is (event ID unchanged).
        // 404: the event was deleted out-of-band (e.g. in Google Calendar) —
        // keep the entry and don't retry (no resurrection, no retry loop).
        if (!ok2xx && isRetryable(s)) failedIds.add(meta.id);
      }
    } catch (e) {
      console.warn(`Calendar sync failed for ${itemType} ${meta.id}:`, e);
      failedIds.add(meta.id);
    }
  }
  // Failed ops go back in the dirty set so a later syncTable run retries
  // them. Without this the dirty set is consumed up front and a failed op
  // (e.g. an event delete lost on a 500) is never retried.
  requeueFailedOps(tableName, [...failedIds]);
}

/**
 * Put ids back in the dirty set so a later syncTable run retries them.
 * Targeted retry (never '__all__'): the diff logic re-derives the right op
 * from the row + sync entry.
 */
function requeueFailedOps(tableName, ids) {
  if (!ids.length) return;
  if (!_dirtyItems.has(tableName)) _dirtyItems.set(tableName, new Set());
  const set = _dirtyItems.get(tableName);
  for (const id of ids) set.add(id);
}

/**
 * Full push: sync all items for all enabled types.
 * Called on first enable only (not on page load).
 */
export async function reconcileAll(onProgress) {
  const prefs = await getCalSyncPrefs();
  if (!prefs.enabled || !prefs.calendarId || state.demoMode || !_getToken) return;

  const types = [];
  if (prefs.habits) types.push({ table: 'habits', type: 'habit' });
  if (prefs.todos) types.push({ table: 'todos', type: 'todo' });
  if (prefs.birthdays) types.push({ table: 'birthdays', type: 'birthday' });
  if (prefs.events) types.push({ table: 'events', type: 'event' });

  for (let i = 0; i < types.length; i++) {
    const { table, type } = types[i];
    if (onProgress) onProgress({ type, index: i, total: types.length });
    markDirty(table, null);
    await syncTable(table);
  }
  if (onProgress) onProgress({ type: null, index: types.length, total: types.length, done: true });
}

/**
 * Startup ledger reconciliation: for every syncable item (dated todo /
 * habit / birthday), verify a gcal_sync ledger entry exists. Items without
 * one — event created but the entry write/upload was lost, or the sync
 * never ran for them — are marked dirty so the next syncTable run creates
 * the event, or 409-adopts it when the event already exists. Purely local:
 * no calendar API calls unless something is actually missing.
 * Called once at startup, after the tables load and before polling starts.
 */
export async function reconcileLedger() {
  const prefs = await getCalSyncPrefs();
  if (!prefs.enabled || !prefs.calendarId || state.demoMode || !_getToken) return;

  const types = [];
  if (prefs.habits) types.push({ table: 'habits', type: 'habit' });
  if (prefs.todos) types.push({ table: 'todos', type: 'todo' });
  if (prefs.birthdays) types.push({ table: 'birthdays', type: 'birthday' });
  if (prefs.events) types.push({ table: 'events', type: 'event' });

  for (const { table, type } of types) {
    const { items } = await getSyncableItems(type);
    if (!items.length) continue;
    const { data: entries } = await state.db.from('gcal_sync').select('item_id').eq('item_type', type);
    const have = new Set((entries || []).map(e => e.item_id));
    let marked = false;
    for (const { id } of items) {
      if (!have.has(id)) { markDirty(table, id); marked = true; }
    }
    if (marked) await syncTable(table);
  }
}

/**
 * Delete all calendar events for one item type and clear sync entries.
 * Called when a type toggle is turned off.
 */
export function deleteTypeEvents(itemType) {
  const tableName = TYPE_TO_TABLE[itemType];
  return _withTableLock(tableName, () => _deleteTypeEventsInner(itemType));
}

async function _deleteTypeEventsInner(itemType) {
  const prefs = await getCalSyncPrefs();
  if (!prefs.calendarId || state.demoMode || !_getToken) return;

  let token;
  try { token = await _getToken(); } catch (_) { return; }
  if (!token) return;

  const calPath = `/calendar/v3/calendars/${encodeURIComponent(prefs.calendarId)}`;

  // Load all sync entries for this type
  const { data: syncEntries } = await state.db.from('gcal_sync').select('*').eq('item_type', itemType);
  if (!syncEntries || syncEntries.length === 0) return;

  // Build delete ops
  const ops = [];
  for (const e of syncEntries) {
    const eventId = eventIdForEntry(e.item_id, e);
    if (!eventId) continue;
    ops.push({
      method: 'DELETE',
      path: `${calPath}/events/${encodeURIComponent(eventId)}`,
    });
  }

  const tableName = TYPE_TO_TABLE[itemType];
  let results;
  try {
    results = await sendBatch(token, ops);
  } catch (_) {
    // Batch failed wholesale (retryable): keep the ledger rows and requeue
    // the ids so a later syncTable run retries the deletion.
    for (const e of syncEntries) markDirty(tableName, e.item_id);
    return;
  }

  // Only clear sync entries for events actually deleted (or already gone).
  // Status 0 means "no parseable result" — not success: keep the entry and
  // requeue the id so a later toggle-off retries the delete (a 404 then
  // clears it).
  for (let i = 0; i < syncEntries.length; i++) {
    const s = results[i]?.status || 0;
    if ((s >= 200 && s < 300) || s === 404 || s === 410) {
      await deleteSyncEntry(itemType, syncEntries[i].item_id);
    } else {
      markDirty(tableName, syncEntries[i].item_id);
    }
  }
}

/**
 * Full push for one item type. Called when a type toggle is re-enabled.
 */
export async function pushType(itemType) {
  const tableName = TYPE_TO_TABLE[itemType];
  if (!tableName) return;
  markDirty(tableName, null);
  await syncTable(tableName);
}

/**
 * Reset calendar after a backup import: delete the old DeLaClaw calendar,
 * clear all sync entries, create a fresh calendar, and push everything.
 * This avoids stale events when the backup's gcal_sync doesn't match
 * the current Google Calendar state.
 */
export async function resetCalendar() {
  const prefs = await getCalSyncPrefs();
  if (!prefs.enabled || state.demoMode || !_getToken) return;

  let token;
  try { token = await _getToken(); } catch (_) { return; }
  if (!token) return;

  // Delete the old calendar if one exists
  if (prefs.calendarId) {
    try {
      await fetch(`${CALENDAR_API}/calendars/${encodeURIComponent(prefs.calendarId)}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` },
      });
    } catch (_) { /* calendar may already be gone */ }
  }

  // Clear all sync entries
  try {
    await state.db.from('gcal_sync').delete().neq('item_id', '___nonexistent___');
  } catch (_) {}

  // Create a fresh calendar and push all items
  const calId = await findOrCreateCalendar(token);
  await setSetting('gcal_calendar_id', calId);
  await reconcileAll();
}

// ── One-shot migration to deterministic event IDs ───────────────
// Old gcal_sync rows map (item_type, item_id) → server-generated
// gcal_event_id. New rows are bare (item_type, item_id) pairs; the event id
// is derived from the item id.
//
// Row-driven gate: migration work remains iff a gcal_sync row still carries
// a gcal_event_id. The migration verifies (or creates) the DeLaClaw
// calendar, wipes it (paginated list + batch delete — this also removes
// orphan events that have no ledger row), clears the ledger, then
// repopulates it from the current items, so every event ends up at its
// deterministic ID.
//
// Runs as a login gate (see connect() in main.js): 'deferred' blocks app
// access until the next successful run. A 403 (calendar scope
// missing/revoked) turns calendar sync off instead of blocking the app
// forever — re-enabling it in Settings re-requests the scope. Safe to
// re-run: any failure before the final flag aborts without marking done,
// and the 409-on-create path heals partial runs (recreate → 409 → patch +
// entry).

const ID_MIGRATION_FLAG = 'gcal_event_id_migration';

export async function migrateEventIdsToDeterministic() {
  if (state.demoMode) return 'skipped';
  let flag = null;
  try { flag = await getSetting(ID_MIGRATION_FLAG); } catch (_) { return 'deferred'; }
  if (flag === 'done') return 'done';

  // Row-driven gate: any old-shaped row means work remains.
  let oldRows = false;
  try {
    const { data } = await state.db.from('gcal_sync').select('gcal_event_id');
    oldRows = (data || []).some(r => r.gcal_event_id);
  } catch (_) { return 'deferred'; }
  if (!oldRows) {
    try { await setSetting(ID_MIGRATION_FLAG, 'done'); } catch (_) { return 'deferred'; }
    return 'done';
  }

  let token = null;
  try { token = _getToken ? await _getToken() : null; } catch (_) { return 'deferred'; }
  if (!token) return 'deferred';

  let calId;
  try {
    // Verify the saved calendar (or create it): also heals a stale calendarId.
    calId = await findOrCreateCalendar(token);
    const prefs0 = await getCalSyncPrefs();
    if (calId !== prefs0.calendarId) await setSetting('gcal_calendar_id', calId);
  } catch (e) {
    if (String((e && e.message) || '').includes('403')) {
      // Calendar scope missing/revoked: turn sync off rather than block the
      // app forever. Re-enabling in Settings re-requests the scope.
      try {
        await clearSyncEntries();
        await setSetting('gcal_sync_enabled', 'false');
        await setSetting('gcal_scope_missing', 'true');
        await setSetting(ID_MIGRATION_FLAG, 'done');
      } catch (_) { return 'deferred'; }
      return 'done';
    }
    return 'deferred';
  }

  try {
    // Category maps must be loaded before (re)building event titles.
    const { loadTodoCategories } = await import('./todos.js');
    const { loadHabitCategories } = await import('./habits.js');
    await loadTodoCategories();
    await loadHabitCategories();

    const prefs = await getCalSyncPrefs();
    const types = [];
    if (prefs.habits) types.push(['habit', 'habits']);
    if (prefs.todos) types.push(['todo', 'todos']);
    if (prefs.birthdays) types.push(['birthday', 'birthdays']);
    if (prefs.events) types.push(['event', 'events']);

    // Precondition: every syncable item id must be derivable — fail before
    // touching the calendar, never leave a half-wiped state.
    for (const [itemType] of types) {
      const { items } = await getSyncableItems(itemType);
      for (const { id } of items) {
        if (!deterministicEventId(id)) throw new Error(`non-derivable id for ${itemType} ${id}`);
      }
    }

    // Wipe phase: delete every event in the calendar (ledger rows and
    // orphans alike), then clear the ledger. All-or-nothing: a failed wipe
    // throws before the ledger is touched.
    _wipeRunning = true;
    try {
      await wipeCalendarEvents(token, calId);
    } finally {
      _wipeRunning = false;
    }
    await clearSyncEntries();

    if (prefs.enabled) {
      // Recreate phase: the normal sync machinery, now writing
      // deterministic ids (full scan per enabled type).
      for (const [, table] of types) {
        markDirty(table, null);
        await syncTable(table);
      }

      // Validation: no failed ops still pending (failures requeue into the
      // dirty set) and every syncable item has a ledger row.
      for (const [itemType, table] of types) {
        const dirty = _dirtyItems.get(table);
        if (dirty && dirty.size > 0) throw new Error(`${itemType} resync incomplete (${dirty.size} ids still dirty)`);
        const { items } = await getSyncableItems(itemType);
        const { data: entries } = await state.db.from('gcal_sync').select('item_id').eq('item_type', itemType);
        const entryIds = new Set((entries || []).map(e => e.item_id));
        const missing = items.filter(({ id }) => !entryIds.has(id)).length;
        if (missing > 0) throw new Error(`${itemType} resync incomplete (${missing} items without ledger row)`);
      }
    }

    await setSetting(ID_MIGRATION_FLAG, 'done');
    return 'done';
  } catch (e) {
    console.warn('[cal-migration] deferred:', (e && e.message) || e);
    return 'deferred';
  }
}
