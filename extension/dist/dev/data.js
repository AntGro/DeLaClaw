// ===================================================================
// data.js — pure data logic for the extension (contracts §§3–6).
//
// No chrome.*, no fetch, no I/O: every function here is a pure
// function of its arguments, so Node tests can import this module
// directly. The app's own pure modules are reused, never reimplemented:
//   js/frequency-rule.js  — computeNextDue, isStructuredRule,
//                           normalizeFrequencyRule, localDateStr
//   js/calendar-pure.js   — isHabitSnoozed, instantToDateStr
//   js/privacy-pure.js    — privacy chains, isMasked, session reveals
//   js/sections-pure.js   — buildSectionTree (the app's tree, so a
//                           corrupt parent link degrades the same way)
//   migrations/version-compare.js — compareVersions
// The packaging script copies those files next to this one; there is no
// second maintained copy. sections-pure copies cleanly: it imports
// nothing, and its two migration runners take a db handle as an
// argument rather than reaching for one.
// ===================================================================

import {
  computeNextDue,
  isStructuredRule,
  normalizeFrequencyRule,
  localDateStr,
} from './frequency-rule.js';
import { isHabitSnoozed, instantToDateStr } from './calendar-pure.js';
import { isMasked, privacyChainForItem, privacyChainForNode } from './privacy-pure.js';
import { buildSectionTree } from './sections-pure.js';
import { compareVersions } from './version-compare.js';

export const TODO_PRIORITIES = ['normal', 'low', 'medium', 'high', 'urgent'];
export const SELECTION_MAX_CHARS = 500;

// The app's normalizeHabitNextDue (habits.js): first 10 chars or null —
// dates are local YYYY-MM-DD throughout, never UTC midnight.
export function normalizeDateOnly(value) {
  return value ? String(value).slice(0, 10) : null;
}

export function todayLocalStr(now = new Date()) {
  return localDateStr(now);
}

// --- TODOs -----------------------------------------------------------

// The app's insert shape (todos.js): the UI passes text/priority/
// category/category_id/sort_order/due_date and the adapter supplies id +
// timestamps. The extension has no adapter, so it supplies all of them.
// `done: false` is set explicitly; `snooze_until` is omitted — the app
// reads a missing key as not snoozed (todos.js:346).
export function buildTodoRow({ text, priority = 'normal', category = '', categoryId, sortOrder, dueDate, id }) {
  const now = new Date().toISOString();
  const row = {
    id: id || crypto.randomUUID(),
    text,
    done: false,
    priority,
    category,
    category_id: categoryId,
    sort_order: sortOrder,
    created_at: now,
    updated_at: now,
  };
  if (dueDate) row.due_date = dueDate;
  return row;
}

// The app's sort_order rule (todos.js): the minimum over PENDING todos
// only in that category, minus 1, else 0. Done rows must not drag new
// items down the list (contracts §3).
export function computeMinSortOrder(todos, categoryId) {
  const pending = todos.filter((t) => !t.done && String(t.category_id) === String(categoryId));
  if (pending.length === 0) return 0;
  return Math.min(...pending.map((t) => Number(t.sort_order || 0))) - 1;
}

// --- Categories ------------------------------------------------------

// The default (General) row, resolved at runtime exactly as the app
// does (todos.js:40): protected, and not the __shared__ row. Never
// hardcode the id — live data carries `_default_todo_categories` while
// the seed constant is `_default_todo_cat` (contracts §4).
export function resolveDefaultCategory(categories) {
  return (categories || []).find((c) => c.is_protected && c.name !== '__shared__') || null;
}

// The picker's offer: real user categories only — no __shared__
// pseudo-category, no protected General row (spec §5).
export function userCategories(categories) {
  const def = resolveDefaultCategory(categories);
  return (categories || []).filter((c) => c.name !== '__shared__' && c !== def && c.id !== def?.id);
}

// --- Capture text ----------------------------------------------------

// Page capture (contracts §3): page title as the text, URL appended as
// a Markdown link. Escape [ and ] in titles, ) in URLs.
export function buildCaptureText(title, url) {
  const safeTitle = String(title || '').replace(/[\[\]]/g, '\\$&');
  const safeUrl = String(url || '').replace(/\)/g, '%29');
  return `${safeTitle}\n[${safeTitle}](${safeUrl})`;
}

export function truncateSelection(text) {
  return String(text || '').slice(0, SELECTION_MAX_CHARS);
}

// --- Habits ----------------------------------------------------------

// The completion row the app's Done path inserts (habits.js:2182), with
// the adapter-supplied fields included (the extension has no adapter).
export function buildCompletionRow(habitId, nowIso, id) {
  return {
    id: id || crypto.randomUUID(),
    habit_id: habitId,
    completed_at: nowIso,
    created_at: nowIso,
  };
}

// Idempotent append: a row whose id is already present is never added
// twice. The extension's auth retry re-runs a whole operation after a
// 401 — including one whose write already landed — so quick-add and
// habit-done fix their row id before the retry and append through here
// (006c30f review): a retry finds the row already there and writes
// nothing new.
export function appendRowOnce(rows, row) {
  if (!Array.isArray(rows)) return [row];
  return rows.some((r) => r && r.id === row.id) ? rows : [...rows, row];
}

// The app's full updateHabitNextDue algorithm (habits.js:317), early
// guard ON (the default; manual last-done edits use false, the Done
// path never does). The rule is normalized first, matching the
// migration helper (frequency-rule.js recomputeNextDueForMigration);
// live rules are already normalized (heartbeat: 51 structured, 0
// free-text), so this agrees with the app on all real data.
export function recomputeNextDueForDone(habit, completedAtIso) {
  const rule = normalizeFrequencyRule(habit.frequency_rule || '');
  const structured = isStructuredRule(rule);
  let nextDue = structured
    ? normalizeDateOnly(computeNextDue(rule, completedAtIso))
    : null;
  const current = normalizeDateOnly(habit.next_due);
  // Early guard: completing early skips the imminent occurrence.
  if (structured && nextDue && current && nextDue <= current) {
    nextDue = normalizeDateOnly(computeNextDue(rule, current));
  }
  // End date: a recomputed due strictly past it finishes the habit.
  // An occurrence exactly ON the end date is still due.
  const endDate = normalizeDateOnly(habit.end_date);
  const isFinished = structured
    ? !!(nextDue && endDate && nextDue > endDate)
    : !!habit.is_finished;
  if (isFinished) nextDue = null;
  return { next_due: nextDue, is_finished: isFinished ? 1 : 0 };
}

// Latest completion for a habit (max completed_at — the file order is
// not guaranteed, so never take the first match).
export function latestCompletion(completions, habitId) {
  let best = null;
  for (const c of completions || []) {
    if (String(c.habit_id) !== String(habitId)) continue;
    if (!best || String(c.completed_at) > String(best.completed_at)) best = c;
  }
  return best;
}

// The due list (contracts §5): next_due set and on or before today;
// not a draft; not finished; no shared_id; not snoozed (decided
// 15 Nov 2026 — a snoozed habit's state is 'snoozed', not 'due');
// not completed today (latest completion's local date).
export function filterDueHabits(habits, completions, todayStr) {
  return (habits || []).filter((h) => {
    if (!h.next_due || normalizeDateOnly(h.next_due) > todayStr) return false;
    if (h.is_draft) return false;
    if (h.is_finished) return false;
    if (h.shared_id) return false;
    if (isHabitSnoozed(h, todayStr)) return false;
    const last = latestCompletion(completions, h.id);
    if (last && instantToDateStr(last.completed_at) === todayStr) return false;
    return true;
  });
}


// --- Privacy masking -------------------------------------------------
//
// The app masks on screen, and the popup is a screen: a habit the user
// hid must not read out in a browser toolbar either. Inheritance is
// the app's own (privacy-pure over sections-pure's tree), so a hidden
// section hides what's under it here exactly as it does there, and an
// explicit 'visible' still wins over a hidden ancestor.
//
// The worker does this work because only the worker sees the category
// rows. Its privacy-pure instance never holds a reveal, and neither
// does the popup: there is no reveal here at all (see below).

// Fixed width on purpose, matching PRIVACY_MASK in js/privacy.js (that
// module is the DOM half, so it can't be copied here): the placeholder
// must not leak how long the hidden name is.
export const PRIVACY_MASK = '••••••••';

// The TODO picker's options, masked. A hidden category or section
// keeps its place and stays selectable — quick-add re-reads the
// category rows in the worker, so the row it writes still carries the
// real name — but the name itself never leaves the worker. Labels stay
// flat, as they were: with no section path in the label, a bucket the
// user marked visible inside a hidden section shows its own name and
// gives nothing away about what's above it.
export function popupCategoryOptions(categories) {
  const { byId } = buildSectionTree(categories || []);
  return userCategories(categories).map((c) => {
    const masked = isMasked(privacyChainForNode('todo_categories', c.id, byId));
    return { id: c.id, name: masked ? PRIVACY_MASK : (c.name ?? ''), masked };
  });
}

// The due list, with each habit's masking decided against the habit
// categories. Only personal habits reach the popup (filterDueHabits
// drops shared_id), so there's no pointer-versus-payload question
// here: the row in hand is the row that carries the flag.
//
// A masked habit's name never leaves the worker. The app may put a
// biometric gate in front of reveals, and the extension can neither
// read the app's per-device gate state nor run its WebAuthn check
// (a different origin, a popup that dies on blur) — so an eye here
// would be a side door around a gate the user turned on. Masked
// stays masked in the popup, gate or no gate; revealing happens in
// the app.
export function popupDueHabits(habits, completions, todayStr, habitCategories) {
  const { byId } = buildSectionTree(habitCategories || []);
  return filterDueHabits(habits, completions, todayStr).map((h) => {
    const masked = isMasked(privacyChainForItem({
      table: 'habits',
      row: h,
      bucketTable: 'habit_categories',
      bucketId: h.category_id,
      byId,
    }));
    return { id: h.id, name: masked ? PRIVACY_MASK : (h.name || ''), next_due: h.next_due, masked };
  });
}

// --- Schema-version guard --------------------------------------------

// Returns null when the write may proceed, else the refusal message.
// Missing live version also refuses: it means setup never completed
// (settings.json is written last).
export function checkSchemaVersion(liveVersion, knownVersion) {
  if (liveVersion == null) {
    return 'DeLaClaw setup looks incomplete (no schema version found). Open the app and sign in there first.';
  }
  if (compareVersions(String(liveVersion), String(knownVersion)) > 0) {
    return `Your DeLaClaw data was migrated to schema ${liveVersion}, newer than this extension knows (${knownVersion}). Update the extension before it writes anything.`;
  }
  return null;
}
