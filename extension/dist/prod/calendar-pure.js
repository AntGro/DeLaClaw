// ===================================================================
// calendar-pure.js — Dependency-free date logic for the Calendar page
// and TODO deadlines.
//
// No imports: safe to load in Node (tests) and in any browser module.
// All dates are local 'YYYY-MM-DD' strings; weeks start on Monday.
// ===================================================================

/** Local 'YYYY-MM-DD' from date parts (month 0-based). */
export function toDateStr(y, m, d) {
  const p = n => String(n).padStart(2, '0');
  return `${y}-${p(m + 1)}-${p(d)}`;
}

/**
 * Parse a date value as a local calendar date.
 * A date-only string ('YYYY-MM-DD') is NOT parsed with `new Date()`:
 * that treats it as UTC midnight, which is the previous local day in
 * every timezone west of UTC. Date-only strings are built from their
 * parts instead. Anything else (a full timestamp) keeps the normal
 * parse, which converts the instant to local time correctly.
 * Shared by every reader of date-only fields (e.g. habit next_due).
 */
/**
 * Plan the auto-validation roll for an automatic habit: every occurrence
 * strictly before `todayStr` that has not been validated yet (the stored
 * next_due is the oldest unvalidated one) is due to be recorded as an
 * automatic completion, stepping with the same nextDueFn the Calendar
 * expansion uses so the two can never disagree. Returns null when there
 * is nothing to do (next due is today or later — today's occurrence is
 * NOT pre-validated, it shows as due today and rolls tomorrow).
 * Otherwise { missed: ['YYYY-MM-DD', ...], nextDue, finished } where
 * nextDue is the first occurrence on/after today, and finished applies
 * the end-date rule to it (strictly past end_date → finished, nextDue
 * null). Occurrences past end_date are never recorded.
 */
export function planAutoRoll(habit, todayStr, nextDueFn) {
  const rule = habit.frequency_rule || '';
  const start = (habit.next_due || '').slice(0, 10);
  if (!rule || !start || start >= todayStr) return null;
  const endDate = (habit.end_date || '').slice(0, 10);
  const missed = [];
  let cursor = start;
  let guard = 0;
  while (cursor && cursor < todayStr && guard++ < 1000) {
    if (endDate && cursor > endDate) break;
    missed.push(cursor);
    const n = nextDueFn(rule, cursor);
    const ns = n ? String(n).slice(0, 10) : null;
    if (!ns || ns <= cursor) { cursor = null; break; }
    cursor = ns;
  }
  const finished = !!(endDate && cursor && cursor > endDate);
  if (!missed.length && !finished) return null;
  return { missed, nextDue: finished ? null : cursor, finished };
}

// A habit is snoozed while its snooze date is still ahead: `snoozed_until`
// is a local YYYY-MM-DD date (same convention as `next_due` / `end_date`)
// and the habit wakes ON that date — snoozed strictly before it. Snoozing
// never moves `next_due`: when the snooze ends, a habit whose due date
// passed during the window is simply overdue (defer, not skip).
export function isHabitSnoozed(habit, todayStr) {
  return !!(habit && habit.snoozed_until && todayStr && habit.snoozed_until > todayStr);
}

// Active TODO snooze, the tabs' exact instant test: timed snoozes
// included, so a snooze expiring at 15:00 is active at 14:59.
export function isTodoSnoozed(snoozeUntil, now = new Date()) {
  return !!(snoozeUntil && new Date(snoozeUntil) > now);
}

/**
 * A TODO's due state for a surface that keeps the row in sight (the
 * Group index): snoozed wins over overdue, so the pill and the edge
 * go quiet together while the due date stays shown. Overdue here is
 * the tabs' instant check — a timed deadline earlier today counts —
 * where the calendar's placement compares date strings, a chip being
 * a day's thing; only the snooze test is shared.
 */
export function todoDueState(due, snoozeUntil, now = new Date()) {
  const snoozed = isTodoSnoozed(snoozeUntil, now);
  return { snoozed, overdue: !snoozed && isDueOverdue(due, now) };
}

/**
 * A TODO's calendar placement (decided 2026-12-23: keep the chip,
 * drop the nag). The chip always sits on the real due date, so the
 * calendar stays a true record of deadlines; but while a snooze is
 * active there is no overdue flag and no mirror onto today — snooze
 * exists to stop the daily chase, and a red edge every morning
 * undid it. The moment the snooze expires, overdue returns in full.
 * Active is the tabs' exact test, an instant comparison, never a
 * date string: TODO snoozes can be timed (1h, 3h presets), so a
 * snooze expiring at 15:00 is active at 14:59 and over at 15:00.
 * Habits differ on purpose — occurrences inside their window are
 * hidden outright, because a cadence has a next occurrence to show;
 * a TODO has one deadline, and hiding it from its own week would
 * make planning lie.
 */
export function todoCalendarPlacement(dueDateStr, todayStr, snoozeUntil, now = new Date()) {
  const snoozed = isTodoSnoozed(snoozeUntil, now);
  const overdue = !!(dueDateStr && todayStr && dueDateStr < todayStr && !snoozed);
  return { snoozed, overdue, mirrorToday: overdue };
}

/**
 * A habit's due status against a local today ('YYYY-MM-DD'): snoozed
 * wins (the wake date is still ahead), then the calendar distance of
 * `next_due` — overdue, due today / tomorrow / within a week, or on
 * track. Draft and finished are the caller's own flags, checked
 * before this. One copy for the Habits tab, Welcome, the calendar
 * day panel and the Group index, so the four can never disagree on
 * what "soon" means. Passing an occurrence date as `next_due` reads
 * that occurrence's own distance, which is what the day panel paints.
 */
export function habitDueStatus(habit, todayStr) {
  if (isHabitSnoozed(habit, todayStr)) return 'snoozed';
  if (!habit?.next_due) return 'no-date';
  // Compare calendar dates, not timestamps: a date-only next_due is
  // that local day, and rounding keeps a 23h/25h DST day one day.
  const due = parseLocalDate(habit.next_due);
  const dueDay = new Date(due.getFullYear(), due.getMonth(), due.getDate());
  const diffDays = Math.round((dueDay - parseLocalDate(todayStr)) / 86400000);
  if (diffDays < 0) return 'overdue';
  if (diffDays === 0) return 'due-today';
  if (diffDays === 1) return 'due-tomorrow';
  if (diffDays <= 7) return 'due-soon';
  return 'on-track';
}

/**
 * The colour of an item row's 3px left edge, in the tabs' own
 * language: the edge encodes STATE, never category (the category
 * already has its header, dot or chip tint). TODOs take their
 * priority colour first, then overdue red, then the plain grey;
 * habits take their due status (red / yellow within the week /
 * green on track, muted with no date or while snoozed — the Habits
 * tab leaves a snoozed row edgeless, but a row that is one of many
 * types needs the edge to stay an item, so it reads muted); list
 * items are muted, events the event colour, birthdays pink, orange
 * in the week they fall due. A settled row — done, checked,
 * finished, a past event — is muted whatever it was. Drafts never
 * reach the surfaces that paint through here (the calendar skips
 * them, a shared habit is never a draft), so there is no dashed
 * case: every edge is solid. Priority is matched against the known
 * levels, never interpolated, so a shared payload cannot smuggle a
 * value into a style attribute.
 */
export function itemEdgeColor(type, { settled = false, priority = null, overdue = false, habitStatus = null, date = null, today = null } = {}) {
  if (settled) return 'var(--muted)';
  if (type === 'todo') {
    const prio = new Map([
      ['urgent', 'var(--priority-urgent, #ef4444)'],
      ['high', 'var(--priority-high, #f97316)'],
      ['medium', 'var(--priority-medium, #eab308)'],
      ['low', 'var(--priority-low, #3b82f6)'],
    ]).get(priority); // a Map, so 'constructor' is just an unknown level
    if (prio) return prio;
    return overdue ? 'var(--red)' : 'var(--fc-draft)';
  }
  if (type === 'habit') {
    if (habitStatus === 'overdue') return 'var(--red)';
    if (habitStatus === 'due-today' || habitStatus === 'due-tomorrow' || habitStatus === 'due-soon') return 'var(--yellow)';
    if (habitStatus === 'on-track') return 'var(--green)';
    return 'var(--muted)';
  }
  if (type === 'event') return 'var(--event-color)';
  if (type === 'birthday') {
    const diff = date && today ? Math.round((parseLocalDate(date) - parseLocalDate(today)) / 86400000) : null;
    return diff !== null && diff >= 0 && diff <= 7 ? '#f97316' : 'var(--pink)';
  }
  return 'var(--muted)'; // list items, and anything unknown
}

export function parseLocalDate(value) {
  const s = String(value ?? '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  return new Date(s);
}

/**
 * Whole days by which a due date ('YYYY-MM-DD') is overdue relative to
 * today ('YYYY-MM-DD'): 1 when due yesterday, 0 when due today or
 * later. Computed on local midnights with rounding, so a 23h/25h
 * daylight-saving day still counts as exactly one day. An invalid or
 * missing date counts as 0 (not overdue).
 */
export function overdueDays(dueStr, todayStr) {
  if (!dueStr || !todayStr) return 0;
  const diff = Math.round((parseLocalDate(dueStr) - parseLocalDate(todayStr)) / 86400000);
  return diff < 0 ? -diff : 0;
}

// ===================================================================
// TODO DEADLINES — date-only vs timed
// ===================================================================
// A TODO deadline is either a date-only 'YYYY-MM-DD' string (no time
// set) or a full UTC ISO timestamp. Date-only deadlines are due at
// the END of their local day: not overdue during that day, and sorted
// after that day's timed deadlines. Timed deadlines keep instant
// semantics. Shared by the TODO list and Welcome render/sort paths
// so both surfaces agree.

/** True when the value is a date-only 'YYYY-MM-DD' string (no time). */
export function isDateOnly(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** Effective end instant of a deadline: day end for date-only, itself for timed. */
export function dueEffectiveEnd(due) {
  if (isDateOnly(due)) {
    const d = parseLocalDate(due);
    d.setHours(23, 59, 59, 999);
    return d;
  }
  return new Date(due);
}

/** Overdue check for a deadline (falsy due → false). */
export function isDueOverdue(due, now = new Date()) {
  return !!due && dueEffectiveEnd(due) < now;
}

/** Compare two set deadlines (nulls handled by callers). */
export function compareDueDates(a, b) {
  return dueEffectiveEnd(a) - dueEffectiveEnd(b);
}

/**
 * True when the value is a real calendar date, not just YYYY-MM-DD-shaped.
 * '2026-02-31' matches the shape but is not a date; the Date constructor
 * would silently normalize it to Mar 3, so the round-trip check rejects it.
 */
export function isValidDateOnly(value) {
  if (!isDateOnly(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/**
 * Drop a date-only value that is not a real calendar date (→ null).
 * Anything else passes through unchanged. Applied at read boundaries
 * (TODO refresh, calendar-sync scan) so corrupt values from shared
 * payloads or direct Drive writes never render as a different day.
 * Batch import rejects such values outright (import-pure.js).
 */
export function dropInvalidDateOnly(value) {
  return (isDateOnly(value) && !isValidDateOnly(value)) ? null : value;
}

/**
 * Due-soon check: not overdue, and the effective end is within 24h.
 * Compared in milliseconds, not rounded hours: rounding made deadlines
 * 23.5–24h out (e.g. a date-only deadline due today, before 00:30)
 * miss the due-soon bell.
 */
export function isDueSoon(due, now = new Date()) {
  if (!due || isDueOverdue(due, now)) return false;
  return dueEffectiveEnd(due) - now < 24 * 60 * 60 * 1000;
}

// ===================================================================
// USER EVENTS — instant model (v2.31.0)
// ===================================================================
// Timed events store absolute instants (start_ts / end_ts, UTC ISO)
// plus the IANA timezone they were entered in. Display converts to
// the VIEWER's timezone: an event's days are the days its instant
// interval overlaps in the viewer's timezone, so it can sit on a
// different date for a viewer in another zone — standard calendar
// semantics. Full-day events store an inclusive date range
// (start_date..end_date) and never convert.

const _tzFormatters = new Map();
function _tzFormatter(timeZone) {
  let fmt = _tzFormatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    _tzFormatters.set(timeZone, fmt);
  }
  return fmt;
}

/** Wall-clock parts of an instant (ms since epoch) in a timezone. */
function _zonedParts(ms, timeZone) {
  const parts = _tzFormatter(timeZone).formatToParts(new Date(ms));
  const out = {};
  for (const p of parts) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return out; // { year, month, day, hour, minute, second }
}

/** The local timezone of the current runtime (IANA name). */
export function localTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** 'YYYY-MM-DD' of an instant (ISO string) as seen in timeZone. */
export function instantToDateStr(isoTs, timeZone) {
  const ms = Date.parse(isoTs);
  if (!Number.isFinite(ms)) return '';
  const p = _zonedParts(ms, timeZone);
  return toDateStr(p.year, p.month - 1, p.day);
}

/** 'HH:MM' of an instant (ISO string) as seen in timeZone. */
export function instantToTimeStr(isoTs, timeZone) {
  const ms = Date.parse(isoTs);
  if (!Number.isFinite(ms)) return '';
  const p = _zonedParts(ms, timeZone);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/** UTC offset (ms) of timeZone at an instant: wall reading minus UTC. */
function _tzOffsetMs(ms, timeZone) {
  const p = _zonedParts(ms, timeZone);
  const wallAsUTC = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wallAsUTC - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant (UTC ISO string) corresponding to a wall-clock date +
 * 'HH:MM' time in timeZone. Two-pass offset correction so the result
 * is right on both sides of a DST transition; a wall time inside the
 * spring-forward gap resolves to the nearest valid instant.
 */
export function wallTimeToInstant(dateStr, timeStr, timeZone) {
  const [y, m, d] = String(dateStr || '').split('-').map(Number);
  const [hh, mm] = String(timeStr || '00:00').split(':').map(Number);
  if (!y || !m || !d) return '';
  const wallAsUTC = Date.UTC(y, m - 1, d, hh || 0, mm || 0);
  let instant = wallAsUTC - _tzOffsetMs(wallAsUTC, timeZone);
  instant = wallAsUTC - _tzOffsetMs(instant, timeZone);
  return new Date(instant).toISOString();
}

/**
 * Timed-event form rules, on real datetimes now the form carries an
 * end date of its own (an event can run 22:00 to 02:00 next day).
 *
 * Moving the start TIME: a still-valid end stays exactly where it is,
 * so moving 09:00-12:00 to a 10:00 start keeps the 12:00 end. Only an
 * end at or before the new start moves, to one hour later, crossing
 * midnight naturally — the old 23:59 clamp is gone. That hour is an
 * INSTANT hour, computed through wallTimeToInstant in the form's
 * timezone: across a spring-forward night a 01:30 start ends at wall
 * 03:30, because 02:30 doesn't exist and the event really lasts an
 * hour. Nonexistent and ambiguous wall times keep whatever policy
 * wallTimeToInstant already has; these rules never invent a second one.
 */
const _validTime = (v) => typeof v === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
function _timedFieldsValid(f) {
  return f && isValidDateOnly(f.startDate) && isValidDateOnly(f.endDate)
    && _validTime(f.startTime) && _validTime(f.endTime);
}
export function timedEventEndAfterStartTimeChange(fields) {
  const { startDate, startTime, endDate, endTime, timeZone } = fields || {};
  if (!_timedFieldsValid(fields)) return { endDate, endTime };
  const tz = timeZone || 'UTC';
  let startMs, endMs;
  try {
    startMs = Date.parse(wallTimeToInstant(startDate, startTime, tz));
    endMs = Date.parse(wallTimeToInstant(endDate, endTime, tz));
  } catch { return { endDate, endTime }; }
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs > startMs) return { endDate, endTime };
  const endIso = new Date(startMs + 3600000).toISOString();
  return { endDate: instantToDateStr(endIso, tz), endTime: instantToTimeStr(endIso, tz) };
}

/**
 * Moving the start DATE shifts the end date by the same number of
 * days, preserving the duration: a three-hour event moved a week
 * later stays three hours, and an overnight event stays overnight.
 * This one is calendar arithmetic on purpose — wall times don't
 * change, so 22:00-02:00 is still 22:00-02:00 after the move, even
 * when a DST transition in between makes the instant duration an
 * hour longer or shorter. Malformed dates change nothing.
 */
export function timedEventEndDateAfterStartDateChange(prevStartDate, startDate, endDate) {
  if (!isValidDateOnly(prevStartDate) || !isValidDateOnly(startDate) || !isValidDateOnly(endDate)) return endDate;
  const delta = Math.round((parseLocalDate(startDate) - parseLocalDate(prevStartDate)) / 86400000);
  return delta ? addDays(endDate, delta) : endDate;
}

/**
 * The all-day end date after the user changes the start date. Equal
 * dates are a valid one-day event, so this fires only when the end
 * has fallen before the start, and then the end comes with the start
 * (a one-day event again, rather than an error on save).
 */
export function allDayEventEndAfterStartChange(startDate, endDate) {
  if (!isValidDateOnly(startDate) || !isValidDateOnly(endDate)) return endDate;
  return endDate < startDate ? startDate : endDate;
}

/**
 * The full day span an event occupies for a viewer in viewerTz:
 * { startDate, endDate } ('YYYY-MM-DD', inclusive) or null when the
 * event carries no usable dates. Timed events: the days overlapped
 * by [start_ts, end_ts) in viewerTz — an end exactly at local
 * midnight does not claim the new day. Full-day: the stored range.
 */
export function eventSpan(ev, viewerTz) {
  if (!ev) return null;
  if (ev.all_day) {
    if (!ev.start_date) return null;
    return { startDate: ev.start_date, endDate: ev.end_date || ev.start_date };
  }
  if (!ev.start_ts || !ev.end_ts) return null;
  const startDate = instantToDateStr(ev.start_ts, viewerTz);
  const endMs = Date.parse(ev.end_ts);
  if (!startDate || !Number.isFinite(endMs)) return null;
  const endDate = instantToDateStr(new Date(endMs - 1).toISOString(), viewerTz);
  return { startDate, endDate: endDate || startDate };
}

/**
 * Placement of an event inside [rangeStart, rangeEnd] for a viewer in
 * viewerTz: one entry per occupied day within the range —
 * { date, startsHere, endsHere } — startsHere/endsHere mark the
 * event's own first/last day (false on days where it merely
 * continues through the range edge). Empty array when outside.
 */
export function eventDatesInRange(ev, rangeStart, rangeEnd, viewerTz) {
  const span = eventSpan(ev, viewerTz);
  if (!span) return [];
  const start = span.startDate < rangeStart ? rangeStart : span.startDate;
  const end = span.endDate > rangeEnd ? rangeEnd : span.endDate;
  if (start > end) return [];
  const out = [];
  for (let d = start; ; d = addDays(d, 1)) {
    out.push({ date: d, startsHere: d === span.startDate, endsHere: d === span.endDate });
    if (d === end) break;
  }
  return out;
}

/**
 * What a calendar chip says around an event's title on one occupied
 * day: { leadingArrow, time, trailingArrow }. The scheme is
 * symmetric, so every chip says where the reader is in the event
 * without opening the day: a 22:00-02:00 party reads "22:00 Party ->"
 * then "-> 02:00 Party", a day in the middle carries an arrow on
 * each side and no time (neither end is that day), and a single-day
 * event keeps just its start time. Full-day events get the same
 * arrows minus the times.
 *
 * Placement already decided the hard cases, and this only reads its
 * flags: an end exactly at midnight claims no part of the next day,
 * so such an event ends where it is painted and never grows a
 * trailing arrow promising a chip that doesn't exist. Times arrive
 * pre-formatted in the viewer's timezone, like the placement itself.
 * The SVG generators call this too, so a replica can't drift from
 * the app's chips.
 */
export function eventChipParts({ allDay, startsHere, endsHere, startTimeLabel, endTimeLabel } = {}) {
  return {
    leadingArrow: startsHere === false,
    time: allDay ? ''
      : startsHere ? (startTimeLabel || '')
      : endsHere ? (endTimeLabel || '') : '',
    trailingArrow: endsHere === false,
  };
}

/**
 * Month grid: array of weeks; each week is 7 { date, inMonth } cells,
 * Monday-first, including leading/trailing days from adjacent months.
 * year: full year, month: 0-based.
 */
export function getMonthGrid(year, month) {
  const lead = (new Date(year, month, 1).getDay() + 6) % 7; // Mon-first offset
  const cur = new Date(year, month, 1 - lead);
  const weeks = [];
  for (;;) {
    const week = [];
    let hasInMonth = false;
    for (let d = 0; d < 7; d++) {
      const inMonth = cur.getMonth() === month;
      if (inMonth) hasInMonth = true;
      week.push({ date: toDateStr(cur.getFullYear(), cur.getMonth(), cur.getDate()), inMonth });
      cur.setDate(cur.getDate() + 1);
    }
    if (!hasInMonth) break; // trailing week fully outside the month
    weeks.push(week);
  }
  return weeks;
}

/**
 * All occurrence dates ('YYYY-MM-DD') of a habit within [monthStart, monthEnd].
 * habit: { frequency_rule, next_due }.
 * nextDueFn(rule, lastDoneDateStr|null) → 'YYYY-MM-DD'|null — injected so this
 * stays pure (the app passes a wrapper around computeNextDue).
 * Free-text / missing rules pin a single occurrence on next_due when in range.
 */
export function expandHabitOccurrences(habit, monthStart, monthEnd, nextDueFn, todayStr = null) {
  const out = [];
  const rule = habit.frequency_rule || '';
  // End date: no occurrence is ever shown strictly past it (an occurrence
  // exactly on the end date still counts). The range end is capped, so
  // stepping also stops there instead of walking to monthEnd.
  const endDate = (habit.end_date || '').slice(0, 10);
  const limit = endDate && endDate < monthEnd ? endDate : monthEnd;
  // Overdue (next due in the past, todayStr provided): the occurrences
  // between the due date and today will never happen — validating the
  // habit makes today its last completion and the following dues are
  // recomputed from today. So show exactly: the due date itself,
  // today, and the cadence stepped from today. (Without todayStr the
  // historical projection below is kept — other callers rely on it.)
  const nd0 = (habit.next_due || '').slice(0, 10);
  if (todayStr && nd0 && nd0 < todayStr && nd0 <= limit) {
    if (nd0 >= monthStart) out.push(nd0);
    if (todayStr >= monthStart && todayStr <= monthEnd) out.push(todayStr);
    let cursor = todayStr;
    let guard = 0;
    while (guard++ < 500) {
      const n = nextDueFn(rule, cursor);
      const ns = n ? String(n).slice(0, 10) : null;
      if (!ns || ns <= cursor || ns > limit) break;
      cursor = ns;
      if (cursor >= monthStart) out.push(cursor);
    }
    return out;
  }
  if (!rule) {
    const nd = (habit.next_due || '').slice(0, 10);
    if (nd && nd >= monthStart && nd <= limit) out.push(nd);
    return out;
  }
  let cursor = (habit.next_due || '').slice(0, 10) || null;
  if (!cursor) {
    const first = nextDueFn(rule, null);
    cursor = first ? String(first).slice(0, 10) : null;
  }
  const step = () => {
    const n = nextDueFn(rule, cursor);
    const ns = n ? String(n).slice(0, 10) : null;
    if (!ns || ns <= cursor) return null; // no progress → bail
    cursor = ns;
    return ns;
  };
  // Safety bound: 500 steps per loop is plenty for real schedules
  // (deliberately not exhaustive years out — his call, Oct 2026).
  let guard = 0;
  while (cursor && cursor < monthStart && guard++ < 500) {
    if (!step()) { cursor = null; break; }
  }
  guard = 0;
  while (cursor && cursor <= limit && guard++ < 500) {
    if (cursor >= monthStart) out.push(cursor);
    if (!step()) break;
  }
  return out;
}

/**
 * Birthday occurrence within a given month: { date, turningAge } | null.
 * birthdayStr: 'YYYY-MM-DD'. Uses JS Date overflow semantics (Feb 29 →
 * Mar 1 on non-leap years), matching getNextBirthday() elsewhere in the app.
 */
export function birthdayInMonth(birthdayStr, year, month) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthdayStr || '');
  if (!m) return null;
  const birthY = +m[1];
  const occ = new Date(year, +m[2] - 1, +m[3]);
  if (occ.getFullYear() !== year || occ.getMonth() !== month) return null;
  return { date: toDateStr(occ.getFullYear(), occ.getMonth(), occ.getDate()), turningAge: year - birthY };
}

/**
 * All birthday occurrences within [start, end] ('YYYY-MM-DD' strings):
 * [{ date, turningAge }]. Iterates every month the range spans — the
 * occurrence depends only on the range, never on a view's anchor month
 * (a year range or a week crossing a month boundary must see them all).
 */
export function birthdaysInRange(birthdayStr, start, end) {
  const out = [];
  const [sy, sm] = start.split('-').map(Number);
  const [ey, em] = end.split('-').map(Number);
  const count = (ey - sy) * 12 + (em - sm) + 1;
  for (let i = 0; i < count; i++) {
    const total = (sm - 1) + i;
    const occ = birthdayInMonth(birthdayStr, sy + Math.floor(total / 12), total % 12);
    if (occ && occ.date >= start && occ.date <= end) out.push(occ);
  }
  return out;
}

/**
 * The next occurrence of a birthday on or after todayStr:
 * { date, turningAge }, or null for an invalid date of birth. Uses the
 * same construction as birthdayInMonth — a Feb 29 birthday rolls to
 * Mar 1 on non-leap years, matching how the calendar places it.
 */
export function nextBirthdayOccurrence(dobStr, todayStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dobStr || '');
  if (!m || !todayStr) return null;
  const birthY = +m[1], mo = +m[2] - 1, da = +m[3];
  const thisYear = +todayStr.slice(0, 4);
  for (const y of [thisYear, thisYear + 1]) {
    const occ = new Date(y, mo, da);
    const ds = toDateStr(occ.getFullYear(), occ.getMonth(), occ.getDate());
    if (ds >= todayStr) return { date: ds, turningAge: y - birthY };
  }
  return null;
}

/**
 * Toggle one key of a { todo, habit, birthday } visibility map.
 * Returns the same object reference when the type is unknown.
 */
export function toggleShow(show, type) {
  if (!show || !(type in show)) return show;
  return { ...show, [type]: !show[type] };
}

/**
 * Filter-status disc background: one radial sector per filterable
 * calendar type, in list order clockwise from the top (a conic
 * gradient starts at the top and runs clockwise, so the separators
 * fall at multiples of 2π/K). A shown type gets its colour pale (15%
 * over the surface); a filtered-out type gets the neutral button
 * background (var(--surface2)), so it reads as switched off. The
 * sector width comes from the list length — never hard-code a count:
 * adding a type is one entry in the caller's list (plus its funnel
 * toggle, its calShow default and its collectRangeEvents branch).
 */
export function buildFilterDiscBackground(types, show) {
  if (!types.length) return 'none';
  const step = 100 / types.length;
  const sectors = types.map((t, i) => {
    const color = show && show[t.key] === false
      ? 'var(--surface2)'
      : `color-mix(in srgb, ${t.color} 15%, var(--surface))`;
    return `${color} ${i * step}% ${(i + 1) * step}%`;
  });
  return `conic-gradient(${sectors.join(', ')})`;
}

/** Add n days to a 'YYYY-MM-DD' string (n may be negative). */
export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + n);
  return toDateStr(dt.getFullYear(), dt.getMonth(), dt.getDate());
}

/**
 * 'YYYY-MM-DD' of the coming Saturday strictly after the given local
 * date: this week's Saturday (Mon–Fri), next Saturday when the date is
 * already a Saturday (snoozing to today would wake at once) or a Sunday
 * (this week's Saturday has passed). Used by the "This week-end"
 * snooze presets on TODOs and habits.
 */
export function nextSaturdayStr(dateStr) {
  const d = parseLocalDate(dateStr);
  const add = ((6 - d.getDay() + 7) % 7) || 7;
  return addDays(dateStr, add);
}

/**
 * The 7 date strings ('YYYY-MM-DD') of the Monday-first week containing dateStr.
 */
/**
 * 'GMT+2' / 'GMT-4' style offset label for a zone on a date (DST-aware:
 * the offset is read on the given date, default today). '' when the zone
 * is unknown to Intl.
 */
export function gmtOffsetLabel(timeZone, dateStr) {
  try {
    const d = dateStr ? parseLocalDate(dateStr) : new Date();
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' }).formatToParts(d);
    const part = parts.find(p => p.type === 'timeZoneName');
    return part ? part.value : '';
  } catch { return ''; }
}

export function getWeekDates(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const mondayOffset = (dt.getDay() + 6) % 7;
  const monday = new Date(y, m - 1, d - mondayOffset);
  return Array.from({ length: 7 }, (_, i) => {
    const t = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    return toDateStr(t.getFullYear(), t.getMonth(), t.getDate());
  });
}

/**
 * How many month-cell chips fit a chips area of `available` px, the
 * rest going behind a "+N" counter of `counterH` px (items separated
 * by `gap`). All chips fitting without a counter always wins, so the
 * counter never hides one chip that would have fitted in the
 * counter's own space; otherwise the largest prefix that leaves room
 * for the counter, possibly none. Shown + N is the day's total by
 * construction — the caller counts the same list it measured.
 */
export function fitChipCount(chipHeights, available, gap, counterH) {
  const heights = chipHeights || [];
  const stack = (list) => (list.length ? list.reduce((a, h) => a + h, 0) + gap * (list.length - 1) : 0);
  if (stack(heights) <= available) return heights.length;
  let shown = 0;
  for (let n = 1; n < heights.length; n++) {
    if (stack(heights.slice(0, n)) + gap + counterH <= available) shown = n;
    else break;
  }
  return shown;
}
