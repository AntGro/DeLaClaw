// ===================================================================
// calendar.js — Calendar page: month grid of todos, habits & birthdays.
//
// Replaces the Birthdays tab/page (the birthdays table and its CRUD live
// in js/birthdays.js). Date math lives in js/calendar-pure.js.
// ===================================================================

import state, { CALENDAR_PREFS_KEY } from './state.js';
import { esc, renderMd, highlightItem, interactionInProgress } from './utils.js';
import { createRefreshGate } from './refresh-cooldown.js';
import { initItemHoverDelay } from './item-utils.js';
import { lucideIcon } from './icons.js';
import { sharedBadge } from './sharing-ui.js';
import { t, getLang } from './i18n.js';
import { getTodos, catIdForTodo, getCategoryColor, getTodoCatPath, getTodoCatOrderKey, editTodoInline, todoActionsHtml, todoPriorityFlagBtn, todoAttachmentPending, todoPrivacyChain, todoNodePrivacyChain } from './todos.js';
import { isMasked, privacyChainForItem, privacyKey, privacyMaskHtml, privacyEyeBtn, revealPrivacy, privacyActionBtn, bucketLabelHtml, privacyLabelEyeKey } from './privacy.js';
import { normalizeAttachments, attachmentsHtml } from './attachments.js';
import { computeNextDue, isStructuredRule, normalizeFrequencyRule, catIdForHabit, getHabitCategoryColor, getHabitCatPath, getHabitCatOrderKey, isAutoHabit, editHabitInline, habitActionsHtml, habitAttachmentPending, habitPrivacyChain, habitNodePrivacyChain } from './habits.js';
import { compareOrderKeys } from './sections-pure.js';
import { eventShareActionBtn, eventAttachmentPending } from './events.js';
import { captureInnerScrollPositions, restoreInnerScrollPositions, refreshScrollEdgeShadows } from './item-utils.js';
import { toDateStr, getMonthGrid, expandHabitOccurrences, birthdaysInRange, toggleShow, buildFilterDiscBackground, addDays, getWeekDates, isHabitSnoozed, parseLocalDate, overdueDays, eventDatesInRange, eventSpan, eventChipParts, instantToDateStr, instantToTimeStr, localTimeZone, fitChipCount, habitDueStatus, itemEdgeColor, todoCalendarPlacement } from './calendar-pure.js';

let calYear;
let calMonth; // 0-based
let calDate; // 'YYYY-MM-DD' anchor for day/week views (always in sync with calYear/calMonth)
// Display preferences — view granularity and type filters — persist
// per device in localStorage (like the theme and the current tab), so
// they survive reloads without fighting across devices the way a
// synced setting would.
function loadCalPrefs() {
  try { return JSON.parse(localStorage.getItem(CALENDAR_PREFS_KEY)) || {}; } catch { return {}; }
}
const _calPrefs = loadCalPrefs();
let calView = ['day', 'week', 'month', 'year'].includes(_calPrefs.view) ? _calPrefs.view : 'month'; // 'day' | 'week' | 'month' | 'year'
let calPanelDate = null; // date string of the open day panel, if any
let calAddCleanup = null;
let calShow = { // type filters
  todo: _calPrefs.show?.todo !== false,
  habit: _calPrefs.show?.habit !== false,
  birthday: _calPrefs.show?.birthday !== false,
  event: _calPrefs.show?.event !== false,
};
// Filterable calendar types, in disc order (clockwise from the top).
// The filter disc, the funnel menu and the funnel filter all read this
// order. Adding a type: one entry here, its funnel toggle in index.html,
// its calShow default above and its collectRangeEvents branch below —
// the disc re-computes its sectors from this list, no count anywhere
// is hard-coded.
const CAL_FILTER_TYPES = [
  { key: 'todo', color: 'var(--accent)' },
  { key: 'habit', color: 'var(--green)' },
  { key: 'birthday', color: 'var(--pink)' },
  { key: 'event', color: 'var(--event-color)' },
];
// Search query — session-only, deliberately never persisted (unlike the
// view/filters above): a reload starts unfiltered, like other tabs.
let calSearch = '';

function saveCalPrefs() {
  try { localStorage.setItem(CALENDAR_PREFS_KEY, JSON.stringify({ view: calView, show: calShow })); } catch {}
}

// Reflect calView/calShow on the toolbar buttons (the static HTML
// defaults to Month + all filters on, so this also repairs the
// buttons on first paint after a restore).
function syncCalendarToolbar() {
  document.querySelectorAll('#calendarViewMenu [data-action="set-calendar-view"]').forEach(btn => {
    const active = btn.dataset.view === calView;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', String(active));
  });
  document.querySelectorAll('[data-action="toggle-calendar-filter"]').forEach(btn => {
    const active = !!calShow[btn.dataset.filter];
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', String(active));
  });
  // Filter disc: the funnel button's background shows one sector per
  // type — saturated when shown, pale when filtered out.
  document.querySelector('.cal-filter-btn')?.style.setProperty('--cal-disc', buildFilterDiscBackground(CAL_FILTER_TYPES, calShow));
}

const TYPE_ORDER = { birthday: 0, event: 1, todo: 2, habit: 3 };
const MAX_CHIPS = 3;

function setAnchor(dateStr) {
  calDate = dateStr;
  const [y, m] = dateStr.split('-').map(Number);
  calYear = y;
  calMonth = m - 1;
}

function ensureInit() {
  if (calDate === undefined) {
    const now = new Date();
    setAnchor(toDateStr(now.getFullYear(), now.getMonth(), now.getDate()));
  }
}

function todayStr() {
  const now = new Date();
  return toDateStr(now.getFullYear(), now.getMonth(), now.getDate());
}

function parseDateStr(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function monthStartStr() { return toDateStr(calYear, calMonth, 1); }
function monthEndStr() {
  return toDateStr(calYear, calMonth, new Date(calYear, calMonth + 1, 0).getDate());
}

// -------------------------------------------------------------------
// Event collection
// -------------------------------------------------------------------

function collectMonthEvents() {
  return collectRangeEvents(monthStartStr(), monthEndStr(), calShow, calSearch);
}

/**
 * Aggregate every item visible on the calendar between start and end
 * (inclusive date strings). `show` overrides the Calendar tab's funnel
 * filter. Defaults to the tab's filter, which the Welcome strip also
 * uses, so a strip cell never shows an item its day panel would hide.
 * Callers that must ignore the filter pass all-true explicitly.
 * `search` is a lowercased query: when non-empty, only items whose
 * title/name contains it are kept. Title/name only — notes are not
 * matched (they are not collected here) and neither are category
 * names. The Welcome strip never passes a query, so a search on the
 * Calendar tab never leaks into Welcome.
 *
 * Privacy masking happens HERE, at collection, not in each renderer:
 * a masked item's title, attachments and avatar are stripped before
 * the object exists, so chips, the day panel, the Welcome strip and
 * search all see only the placeholder flag — search can't match text
 * that was never collected, while a session reveal collects the real
 * fields again. Bucket paths arrive segment-masked from
 * todos.js/habits.js; the label's eye key rides along.
 */
function collectRangeEvents(start, end, show = calShow, search = '') {
  const map = new Map(); // dateStr → [{ type, id, title, sub, avatar }]
  const push = (date, ev) => {
    if (!map.has(date)) map.set(date, []);
    map.get(date).push(ev);
  };
  const today = todayStr();

  // TODOs: on their due date; an overdue TODO also appears on today
  // (it still needs doing today). Overdue instances are flagged for
  // the solid red right edge. A snoozed TODO keeps its chip on the
  // due date but loses the flag and the mirror while the snooze is
  // active (todoCalendarPlacement) — the calendar records the
  // deadline without chasing the user about it.
  for (const td of getTodos()) {
    if (!show.todo) break;
    if (td.done) continue;
    const d = (td.due_date || '').slice(0, 10);
    if (!d) continue;
    const catId = catIdForTodo(td);
    const masked = isMasked(todoPrivacyChain(td));
    const evBase = {
      type: 'todo', id: td.id, title: masked ? '' : (td.text || ''), sub: '', dueDate: d,
      priority: td.priority || null, // the day row's left edge; visible masked on the tab too
      masked, privacyKey: privacyKey('todos', td.id), privacy: td.privacy ?? null,
      catId, catColor: getCategoryColor(catId), catName: getTodoCatPath(catId) /* segment-masked by todos.js */, catOrder: getTodoCatOrderKey(catId),
      catEyeKey: privacyLabelEyeKey(todoNodePrivacyChain(catId)),
      shared_id: td.shared_id || null, shared_group_id: td.shared_group_id || null,
      attachments: masked ? [] : (td.attachments || []),
    };
    const { overdue, mirrorToday } = todoCalendarPlacement(d, today, td.snooze_until);
    if (d >= start && d <= end) push(d, { ...evBase, ...(overdue ? { overdue: true } : {}) });
    if (mirrorToday && today >= start && today <= end) push(today, { ...evBase, overdue: true, dueToday: true });
  }

  // Habits: every occurrence of structured rules within the month;
  // free-text rules pin a single occurrence on next_due.
  for (const h of state.allHabits || []) {
    if (!show.habit) break;
    if (h.is_draft) continue;
    if (h.is_finished) continue;
    const rule = normalizeFrequencyRule(h.frequency_rule || '');
    const hCatId = catIdForHabit(h);
    const hMasked = isMasked(habitPrivacyChain(h));
    const hBase = {
      type: 'habit', id: h.id, title: hMasked ? '' : (h.name || ''), sub: '',
      masked: hMasked, privacyKey: privacyKey('habits', h.id), privacy: h.privacy ?? null,
      catId: hCatId, catColor: getHabitCategoryColor(hCatId), catName: getHabitCatPath(hCatId) /* segment-masked by habits.js */, catOrder: getHabitCatOrderKey(hCatId),
      catEyeKey: privacyLabelEyeKey(habitNodePrivacyChain(hCatId)),
      next_due: (h.next_due || '').slice(0, 10) || null,
      shared_id: h.shared_id || null, shared_group_id: h.shared_group_id || null,
      attachments: hMasked ? [] : (h.attachments || []),
      is_auto: isAutoHabit(h),
    };
    // While a snooze is active, occurrences inside the window are hidden;
    // occurrences on/after the wake date show normally (the habit wakes
    // that day, overdue if its due date passed during the window).
    const snoozed = isHabitSnoozed(h, today);
    const ndStr = (h.next_due || '').slice(0, 10);
    const habitOverdue = !!ndStr && ndStr < today;
    if (rule && !isStructuredRule(rule)) {
      const d = ndStr;
      if (d && d >= start && d <= end && !(h.end_date && d > h.end_date) && !(snoozed && d < h.snoozed_until)) {
        push(d, { ...hBase, ...(habitOverdue ? { overdue: true } : {}) });
      }
      // Overdue free-text habit: no cadence to project, but it still
      // needs doing today — mirror it onto today like structured ones.
      if (habitOverdue && today >= start && today <= end && !(h.end_date && d > h.end_date) && !(snoozed && today < h.snoozed_until)) {
        push(today, { ...hBase, overdue: true, dueToday: true });
      }
      continue;
    }
    const occ = expandHabitOccurrences(
      { frequency_rule: rule, next_due: h.next_due, end_date: h.end_date },
      start, end,
      (r, lastDone) => computeNextDue(r, lastDone),
      today,
    );
    for (const d of occ) {
      if (snoozed && d < h.snoozed_until) continue;
      push(d, {
        ...hBase,
        ...(habitOverdue && (d === ndStr || d === today) ? { overdue: true } : {}),
        ...(habitOverdue && d === today ? { dueToday: true } : {}),
      });
    }
  }

  // Birthdays: yearly occurrence in every month the range spans
  for (const b of state.allBirthdays || []) {
    if (!show.birthday) break;
    // No bucket above a birthday, so its chain is its own row and
    // inherit reads as visible. Masked, the avatar and the age go
    // too — a face or a turning age identifies as surely as a name.
    const bMasked = isMasked(privacyChainForItem({ table: 'birthdays', row: b }));
    for (const occ of birthdaysInRange(b.birthday, start, end)) {
      push(occ.date, {
        type: 'birthday', id: b.id, title: bMasked ? '' : (b.name || ''),
        masked: bMasked, privacyKey: privacyKey('birthdays', b.id),
        sub: bMasked ? '' : t('calendar.turns', occ.turningAge), avatar: bMasked ? null : (b.avatar_url || null),
      });
    }
  }

  // Events: timed events are absolute instants — the days they occupy
  // are computed in the VIEWER's timezone (calendar-pure), so the same
  // event can sit on different dates for different viewers. Full-day
  // events occupy their stored date range as-is.
  if (show.event) {
    const viewerTz = localTimeZone();
    for (const ev of state.allEvents || []) {
      const placements = eventDatesInRange(ev, start, end, viewerTz);
      if (!placements.length) continue;
      const evMasked = isMasked(privacyChainForItem({ table: 'events', row: ev }));
      const evBase = {
        type: 'event', id: ev.id, title: evMasked ? '' : (ev.title || ''), sub: '',
        masked: evMasked, privacyKey: privacyKey('events', ev.id),
        catColor: 'var(--event-color)',
        allDay: !!ev.all_day,
        start_ts: ev.start_ts || null, end_ts: ev.end_ts || null,
        start_date: ev.start_date || null, end_date: ev.end_date || null,
        timezone: ev.timezone || null,
        attachments: evMasked ? [] : normalizeAttachments(ev.attachments),
        startTimeLabel: ev.all_day ? '' : instantToTimeStr(ev.start_ts, viewerTz),
        endTimeLabel: ev.all_day ? '' : instantToTimeStr(ev.end_ts, viewerTz),
        shared_id: ev.shared_id || null, shared_group_id: ev.shared_group_id || null,
      };
      // The full span (not just the in-range part) drives the day
      // modal's time-range label.
      const span = eventSpan(ev, viewerTz);
      evBase.spanStart = span ? span.startDate : placements[0].date;
      evBase.spanEnd = span ? span.endDate : placements[placements.length - 1].date;
      for (const p of placements) {
        push(p.date, { ...evBase, startsHere: p.startsHere, endsHere: p.endsHere });
      }
    }
  }

  for (const evs of map.values()) evs.sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type]);
  if (search) {
    for (const [date, evs] of map) {
      const kept = evs.filter(ev => (ev.title || '').toLowerCase().includes(search)
        || (ev.attachments || []).some(a => (a.name || '').toLowerCase().includes(search)));
      if (kept.length) map.set(date, kept);
      else map.delete(date);
    }
  }
  return map;
}

// -------------------------------------------------------------------
// Grid rendering
// -------------------------------------------------------------------

function weekdayNames() {
  // A known Monday (Oct 5, 2026) + 7 days → locale short weekday names
  const fmt = new Intl.DateTimeFormat(getLang(), { weekday: 'short' });
  return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(2026, 9, 5 + i)));
}

function chipHTML(ev, hidden) {
  // No square dot: the category colour is the chip's 3px left edge
  // now (style.css), the same encoding with the title's width back.
  // A birthday's avatar stays, beside its pink edge.
  const icon = ev.type === 'birthday' && ev.avatar
    ? `<img src="${esc(ev.avatar)}" alt="" class="cal-chip-avatar">`
    : '';
  // TODOs/habits render markdown like their own pages do; birthdays stay plain text.
  // A multi-day event carries symmetric continuation arrows
  // (eventChipParts): the first day keeps its start time and gains a
  // trailing arrow, a middle day has one on each side, and the last
  // day leads with an arrow and the end time, both times in the
  // viewer's timezone. The leading marks sit inside the title's
  // first line, where nothing can truncate them, and the trailing
  // arrow is its own flex item that never shrinks — so a long title
  // on a narrow cell gives up its own room instead of losing the
  // very mark that says the event runs on. A masked chip keeps them too — the mask
  // covers the title, not the schedule — but no eye: the whole cell
  // is one button that opens the day panel, and the eye lives there.
  const parts = ev.type === 'event' ? eventChipParts(ev) : { leadingArrow: false, time: '', trailingArrow: false };
  const title = ev.masked
    ? privacyMaskHtml()
    : ev.type === 'birthday' ? esc(ev.title)
    : renderMd(ev.title);
  // The arrows themselves are decoration for a screen reader, which
  // would otherwise read "rightwards arrow" where a sighted reader
  // sees continuation; the hidden phrases say the same thing in words.
  const arrow = '<span class="cal-chip-arrow" aria-hidden="true">→</span>';
  const sr = (key) => `<span class="cal-sr-only">, ${esc(t(key))}</span>`;
  const lead = parts.leadingArrow || parts.time
    ? `<span class="cal-chip-meta">${parts.leadingArrow ? arrow : ''}${parts.time ? `<span>${esc(parts.time)}</span>` : ''}</span>` : '';
  // A birthday chip annotates the name with the age being turned:
  // the occurrence's sub, the very string the day panel row shows.
  // It rides at the end of the title, so the title's clamp gives up
  // the annotation before the name on a narrow cell. A masked
  // birthday's sub is '' at collection (the age identifies as surely
  // as the name), so a masked chip stays bare.
  const age = ev.type === 'birthday' && !ev.masked && ev.sub
    ? ` <span class="cal-chip-age">${esc(ev.sub)}</span>` : '';
  const body = `<span class="cal-chip-title">${lead}${lead ? ' ' : ''}${title}${age}</span>`
    + (parts.leadingArrow ? sr('calendar.continued_from_previous_day') : '')
    + (parts.trailingArrow ? arrow + sr('calendar.continues_next_day') : '');
  // Background encodes the item's category color (birthdays have no
  // category → type color fallback); all chips share a 2px corner.
  const catColor = ev.catColor || (ev.type === 'birthday' ? 'var(--pink)' : 'var(--accent)');
  return `<span class="cal-chip cal-${ev.type}${ev.overdue ? ' cal-chip-overdue' : ''}" style="--cat-color:${catColor}"${hidden ? ' data-hidden=""' : ''}>${icon}<span class="cal-chip-body">${body}</span></span>`;
}

// Show as many chips per month cell as fit its share of the screen,
// hiding the rest behind the +N counter. Rows are height-constrained
// by CSS (equal shares of the available height, floored), so this
// only decides the cutoff: measure every chip once — flex: none, so
// none shrinks to pretend it fits, which is how the old fitter
// converged to showing everything and a busy day set the row height —
// and let fitChipCount pick the prefix. Runs synchronously right
// after render, so there is no un-fitted flash. Week cells scroll
// their chips and the Welcome strip keeps its fixed 3 + counter, so
// only month cells are fitted.
function fitCalendarChips() {
  const grid = document.getElementById('calendarGrid');
  if (!grid || !grid.offsetParent) return; // view hidden
  for (const cell of grid.querySelectorAll('.cal-weeks .cal-day')) {
    const wrap = cell.querySelector('.cal-chips');
    if (!wrap || getComputedStyle(wrap).display === 'none') continue; // dots-only mode
    const chips = [...wrap.querySelectorAll('.cal-chip')];
    const more = wrap.querySelector('.cal-more');
    if (!chips.length || !more) continue;
    for (const c of chips) c.removeAttribute('data-hidden');
    more.removeAttribute('data-hidden');
    more.textContent = `+${chips.length}`;
    const gap = parseFloat(getComputedStyle(wrap).rowGap) || 0;
    const shown = fitChipCount(
      chips.map(c => c.getBoundingClientRect().height),
      wrap.clientHeight, gap, more.getBoundingClientRect().height);
    chips.forEach((c, i) => c.toggleAttribute('data-hidden', i >= shown));
    const remaining = chips.length - shown;
    more.toggleAttribute('data-hidden', remaining === 0);
    if (remaining > 0) more.textContent = `+${remaining}`;
  }
}

let calResizeTimer = null;
// The resize repaint through the one refresh gate (no cooldown). Every
// other external calendar repaint arrives inside a gated data refresh
// (events, birthdays, TODOs, habits), so this is the only direct one.
const repaintCalendarAfterResize = createRefreshGate(async () => {
  if (state.currentView === 'calendar') renderCalendar();
}, { cooldownMs: 0, held: interactionInProgress });
function armCalendarResize() {
  if (armCalendarResize.done) return;
  armCalendarResize.done = true;
  window.addEventListener('resize', () => {
    clearTimeout(calResizeTimer);
    calResizeTimer = setTimeout(() => {
      // External: a resize (a phone rotating, a window dragged) must
      // not tear down an inline edit in the grid or the day panel; the
      // repaint replays when the interaction ends.
      if (state.currentView === 'calendar') repaintCalendarAfterResize(false, { external: true });
    }, 200);
  });
}

function dayCellHTML(date, inMonth, events, dowLabel, { scrollable = false, fitted = false } = {}) {
  const dayNum = parseInt(date.slice(8, 10), 10);
  const evs = events.get(date) || [];
  // A scrollable week cell shows every chip: the cap and the internal
  // scroll replace the +N counter, which is nonsense inside a scroller.
  const chips = evs.map((e, i) => chipHTML(e, !scrollable && i >= MAX_CHIPS)).join('');
  // A fitted month cell always carries its counter: the fitter may
  // need it for a day of two tall chips, not only past MAX_CHIPS.
  const more = !scrollable && evs.length && (fitted || evs.length > MAX_CHIPS)
    ? `<span class="cal-more"${evs.length > MAX_CHIPS ? '' : ' data-hidden=""'}>+${Math.max(0, evs.length - MAX_CHIPS)}</span>` : '';
  const dots = evs.slice(0, 5).map(e => `<i class="cal-dot cal-${e.type}"></i>`).join('');
  // Week view passes its weekday label: when the grid is too narrow
  // for seven 160px days it wraps, the 7-column header no longer
  // aligns, and the weekday is shown inside the cell instead (CSS reveals
  // .cal-day-dow in that layout; the Welcome strip reveals it at
  // every width). The number and the weekday share one header row
  // (.cal-day-head), so the weekday always sits next to the number,
  // never below it.
  const dow = dowLabel ? `<span class="cal-day-dow">${esc(dowLabel)}</span>` : '';
  const cls = `cal-day${inMonth ? '' : ' cal-out'}${date === todayStr() ? ' cal-today' : ''}`;
  if (scrollable) {
    // Not a <button>: a scroll container inside one traps keyboard
    // focus and click handling. The cell opens the day on click, the
    // pinned header button carries keyboard access, chips scroll.
    return `<div class="${cls}" data-action="open-calendar-day" data-date="${date}">
    <button type="button" class="cal-day-head" data-action="open-calendar-day" data-date="${date}"><span class="cal-day-num">${dayNum}</span>${dow}</button>
    <div class="cal-chips" data-date="${date}">${chips}</div>
  </div>`;
  }
  return `<button class="${cls}"
      data-action="open-calendar-day" data-date="${date}">
    <span class="cal-day-head"><span class="cal-day-num">${dayNum}</span>${dow}</span>
    <span class="cal-chips">${chips}${more}</span>
    <span class="cal-dots">${dots}</span>
  </button>`;
}

function fullDateStr(dateStr) {
  return new Intl.DateTimeFormat(getLang(), {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  }).format(parseDateStr(dateStr));
}

/**
 * Day-panel header parts: the main line (weekday, month, day) and a sub
 * line with the year and where the day sits relative to today.
 */
function dayTitleParts(dateStr) {
  const d = parseDateStr(dateStr);
  // Capitalize the weekday and month in every locale: Intl returns them
  // lowercase in French/Spanish ("lundi 2 novembre"). formatToParts keeps
  // each locale's word order and particles ("2 de noviembre de") intact.
  const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
  const main = new Intl.DateTimeFormat(getLang(), {
    weekday: 'long', day: 'numeric', month: 'long',
  }).formatToParts(d)
    .map((p) => (p.type === 'weekday' || p.type === 'month' ? cap(p.value) : p.value))
    .join('');
  const now = new Date();
  const today = toDateStr(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((parseLocalDate(dateStr) - parseLocalDate(today)) / 86400000);
  const rel = diff === 0 ? t('calendar.today')
    : diff === 1 ? t('calendar.tomorrow')
    : diff === -1 ? t('calendar.yesterday')
    : diff > 1 ? t('common.in_days', diff)
    : t('common.days_ago', Math.abs(diff));
  return { main, sub: `${d.getFullYear()} · ${rel}` };
}

/** Jump the day panel (and the grid behind it) to an arbitrary date. */
function jumpToCalendarDay(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')) return;
  setAnchor(dateStr);
  renderCalendar();
  renderCalendarDayPanel(dateStr);
}

/** Swap the panel title for a date input and open its native picker. */
function openDayJumpPicker() {
  const input = document.getElementById('calDayJumpInput');
  const title = document.getElementById('calDayTitle');
  if (!input || !title) return;
  input.value = calPanelDate || '';
  title.style.display = 'none';
  input.style.display = '';
  input.focus();
  try { input.showPicker(); } catch { /* picker opens on click/focus instead */ }
  input.addEventListener('blur', () => {
    // Dismissed without choosing: restore the title.
    if (input.value === calPanelDate && document.getElementById('calDayJumpInput') === input) {
      renderCalendarDayPanel(calPanelDate);
    }
  }, { once: true });
}

function labelSeg(picker, text) {
  return `<button class="cal-label-seg" data-action="open-calendar-picker" data-picker="${picker}">${esc(text)}${lucideIcon('chevron-down', 12)}</button>`;
}

function updateCalendarLabel() {
  const label = document.getElementById('calendarMonthLabel');
  if (!label) return;
  const monthName = new Intl.DateTimeFormat(getLang(), { month: 'long' }).format(new Date(calYear, calMonth, 1));
  if (calView === 'year') {
    label.innerHTML = labelSeg('year', String(calYear));
  } else if (calView === 'day') {
    const dayNum = parseInt(calDate.slice(8, 10), 10);
    label.innerHTML = labelSeg('day', String(dayNum)) + ' ' + labelSeg('month', monthName) + ' ' + labelSeg('year', String(calYear));
  } else {
    label.innerHTML = labelSeg('month', monthName) + ' ' + labelSeg('year', String(calYear));
  }
}

// Jump pickers: pick a month/year/day without repeated prev/next clicks.
// The anchor day is kept when valid in the target month (clamped otherwise).
function daysInMonthOf(y, m) {
  return new Date(y, m + 1, 0).getDate();
}

function openCalendarPicker(kind, btn) {
  const menu = document.getElementById('calendarPickerMenu');
  if (!menu) return;
  closeCalendarAddMenu();
  const cur = { y: calYear, m: calMonth, d: parseInt(calDate.slice(8, 10), 10) };
  if (kind === 'month') {
    let cells = '';
    for (let m = 0; m < 12; m++) {
      const name = new Intl.DateTimeFormat(getLang(), { month: 'short' }).format(new Date(cur.y, m, 1));
      cells += `<button class="${m === cur.m ? 'active' : ''}" data-action="pick-calendar-month" data-month="${m}" role="menuitemradio" aria-checked="${m === cur.m}">${esc(name)}</button>`;
    }
    menu.innerHTML = `<div class="cal-picker-grid">${cells}</div>`;
  } else if (kind === 'year') {
    let cells = '';
    for (let y = cur.y - 6; y <= cur.y + 6; y++) {
      cells += `<button class="${y === cur.y ? 'active' : ''}" data-action="pick-calendar-year" data-year="${y}" role="menuitemradio" aria-checked="${y === cur.y}">${y}</button>`;
    }
    menu.innerHTML = `<div class="cal-picker-grid">${cells}</div>`;
  } else {
    menu.innerHTML = `<input type="date" class="cal-picker-date" data-action="pick-calendar-day" value="${calDate}" aria-label="${t('calendar.day')}">`;
  }
  menu.style.display = '';
  menu.style.left = ''; menu.style.right = '';
  clampMenuToViewport(menu);
  armMenuDismiss(menu, [document.getElementById('calendarMonthLabel')]);
  if (kind === 'day') {
    const input = menu.querySelector('input');
    if (input) {
      input.focus();
      try { input.showPicker && input.showPicker(); } catch (e) { /* keep the inline input */ }
    }
  }
}

function pickCalendarMonth(m) {
  m = parseInt(m, 10);
  const day = Math.min(parseInt(calDate.slice(8, 10), 10), daysInMonthOf(calYear, m));
  setAnchor(toDateStr(calYear, m, day));
  closeCalendarAddMenu();
  renderCalendar();
}

function pickCalendarYear(y) {
  y = parseInt(y, 10);
  const [yy, mm, dd] = calDate.split('-').map(Number);
  const day = Math.min(dd, daysInMonthOf(y, mm - 1));
  setAnchor(toDateStr(y, mm - 1, day));
  closeCalendarAddMenu();
  renderCalendar();
}

function pickCalendarDay(dateStr) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) setAnchor(dateStr);
  closeCalendarAddMenu();
  renderCalendar();
}

/** Render the current period into any element with the grid's own
 *  layout — the real grid for a plain repaint, the incoming pane of
 *  a period slide for the swipe transition. */
function _renderCalPeriodInto(el) {
  if (calView === 'week') renderWeekView(el);
  else if (calView === 'day') renderDayView(el);
  else if (calView === 'year') renderYearView(el);
  else renderMonthView(el);
}

function renderCalendar() {
  ensureInit();
  const grid = document.getElementById('calendarGrid');
  if (!grid) return;
  // A plain repaint supersedes a running period slide: cancel it
  // where it stands rather than letting its finish repaint over
  // this one.
  _cancelCalSlide();
  syncCalendarToolbar();
  updateCalendarLabel();
  armCalendarResize();
  const gridScroll = captureInnerScrollPositions(grid);
  _renderCalPeriodInto(grid);
  fitCalendarChips();
  restoreInnerScrollPositions(grid, gridScroll);
  // Keep an open day panel in sync (e.g. after add/edit/delete)
  if (calPanelDate) renderCalendarDayPanel(calPanelDate);
}

function renderMonthView(grid) {
  const events = collectMonthEvents();
  const weeks = getMonthGrid(calYear, calMonth);
  let html = `<div class="cal-weekdays">${weekdayNames().map(w => `<span>${esc(w)}</span>`).join('')}</div>`;
  html += '<div class="cal-weeks">';
  for (const week of weeks) {
    html += '<div class="cal-week">';
    for (const cell of week) html += dayCellHTML(cell.date, cell.inMonth, events, undefined, { fitted: true });
    html += '</div>';
  }
  html += '</div>';
  grid.innerHTML = html;
}

function renderWeekView(grid) {
  const dates = getWeekDates(calDate);
  const events = collectRangeEvents(dates[0], dates[6], calShow, calSearch);
  const names = weekdayNames();
  let html = `<div class="cal-weekdays">${names.map(w => `<span>${esc(w)}</span>`).join('')}</div>`;
  html += '<div class="cal-week cal-week-page">';
  dates.forEach((date, i) => { html += dayCellHTML(date, true, events, names[i], { scrollable: true }); });
  html += '</div>';
  grid.innerHTML = html;
}

function monthShortName(m) {
  return new Intl.DateTimeFormat(getLang(), { month: 'short' }).format(new Date(calYear, m, 1));
}

function renderYearView(grid) {
  const events = collectRangeEvents(`${calYear}-01-01`, `${calYear}-12-31`, calShow, calSearch);
  let html = '<div class="cal-year">';
  for (let m = 0; m < 12; m++) {
    html += `<div class="cal-mini">
      <button class="cal-mini-title" data-action="set-calendar-view" data-view="month" data-month="${m}">${esc(monthShortName(m))}</button>
      <div class="cal-mini-grid">`;
    for (const week of getMonthGrid(calYear, m)) {
      for (const cell of week) {
        const dayNum = parseInt(cell.date.slice(8, 10), 10);
        const evs = events.get(cell.date) || [];
        const dots = evs.slice(0, 3).map(e => `<i class="cal-dot cal-${e.type}"></i>`).join('');
        html += `<button class="cal-mini-day${cell.inMonth ? '' : ' cal-out'}${cell.date === todayStr() ? ' cal-today' : ''}"
            data-action="open-calendar-day" data-date="${cell.date}">
          <span>${dayNum}</span><span class="cal-dots">${dots}</span>
        </button>`;
      }
    }
    html += '</div></div>';
  }
  html += '</div>';
  grid.innerHTML = html;
}

function renderDayView(grid) {
  grid.innerHTML = `<div class="cal-dayview">${dayGroupsHTML(calDate)}</div>`;
  initCalDayRowBehaviors(grid);
}

// -------------------------------------------------------------------
// Navigation + add menu
// -------------------------------------------------------------------

/** Move the anchor one period in the current view's granularity.
 *  Shared by the instant nav and the swipe slide, so the two can
 *  never disagree about where a step lands. */
function _advanceCalAnchor(delta) {
  if (calView === 'week') setAnchor(addDays(calDate, 7 * delta));
  else if (calView === 'day') setAnchor(addDays(calDate, delta));
  else if (calView === 'year') setAnchor(toDateStr(calYear + delta, 0, 1));
  else {
    const d = new Date(calYear, calMonth + delta, 1);
    setAnchor(toDateStr(d.getFullYear(), d.getMonth(), 1));
  }
}

function calendarNav(delta) {
  ensureInit();
  _advanceCalAnchor(delta);
  renderCalendar();
}

// ── Period slide transition (swipe only) ───────────────────────
// calendarNavAnimated is the swipe handler's entry point: the old
// and new periods ride a track across the grid (translateX, the
// tip-slide pattern in groups.js) instead of swapping in one
// frame. The anchor moves first — state leads, the toolbar and
// label update with it — the incoming period renders into the
// second pane, and when the track lands the grid settles back to
// the plain renderCalendar(). Button and keyboard navigation keep
// the instant calendarNav above.
//
// The track's height cross-animates between the two periods'
// heights wherever the grid's own height is content-driven (the
// day list, the year grid: the box grows with its content, so an
// un-animated change would jump the page under it). Where the
// grid is flex-filled (a phone month: the box reaches the footer
// whatever the rows say), both panes render at that full box
// height and only the painted content slides — the box cannot
// move, so there is no height to animate. A nav requested
// mid-slide settles the running one instantly first, and any
// other repaint cancels the slide where it stands (renderCalendar
// calls _cancelCalSlide). Under prefers-reduced-motion, or
// without the Web Animations API, the change is the instant nav
// it always was.
let _calSlide = null;

function _calReducedMotion() {
  return typeof window !== 'undefined' && !!window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function _cancelCalSlide() {
  if (!_calSlide) return;
  const slide = _calSlide;
  _calSlide = null;
  slide.grid.classList.remove('is-sliding');
  for (const anim of [slide.trackAnim, slide.heightAnim]) {
    if (anim) { try { anim.cancel(); } catch { /* already gone */ } }
  }
}

function _settleCalSlide() {
  if (!_calSlide) return;
  _cancelCalSlide();
  renderCalendar();
}

function calendarNavAnimated(delta) {
  ensureInit();
  const grid = document.getElementById('calendarGrid');
  if (!grid) { calendarNav(delta); return; }
  _settleCalSlide();
  if (_calReducedMotion() || typeof grid.animate !== 'function'
      || !grid.offsetParent || !grid.firstElementChild) {
    calendarNav(delta);
    return;
  }
  const step = delta < 0 ? -1 : 1;
  const fromRect = _calContentRectIn(grid);
  const fromH = fromRect ? fromRect.bottom - fromRect.top : 0;
  // The outgoing pane holds the very nodes on screen — nothing is
  // re-rendered on its side of the track.
  const fromPane = document.createElement('div');
  fromPane.className = 'cal-slide-pane';
  while (grid.firstChild) fromPane.appendChild(grid.firstChild);
  // With the grid emptied, its height is the flex floor: the box
  // the layout assigns it however short the content is. The track
  // starts at the taller of floor and outgoing content (the
  // height the grid actually showed) and lands at the taller of
  // floor and incoming content (the height the settled grid will
  // show).
  const flexFloor = grid.clientHeight;
  const startH = Math.max(flexFloor, fromH);
  _advanceCalAnchor(step);
  syncCalendarToolbar();
  updateCalendarLabel();
  const toPane = document.createElement('div');
  toPane.className = 'cal-slide-pane';
  const track = document.createElement('div');
  track.className = 'cal-slide-track';
  if (step > 0) track.append(fromPane, toPane); else track.append(toPane, fromPane);
  track.style.height = `${startH}px`;
  grid.appendChild(track);
  grid.classList.add('is-sliding');
  _renderCalPeriodInto(toPane);
  // The plain render's restore pass also marks the scroll-edge
  // hosts, and the host class carries height (the edge strips):
  // without it the incoming pane lays out a few pixels shorter
  // than the render it settles into, and the height below is
  // measured against the wrong box.
  refreshScrollEdgeShadows(toPane);
  fitCalendarChips();
  const toRect = _calContentRectIn(toPane);
  const toH = toRect ? toRect.bottom - toRect.top : 0;
  const endH = Math.max(flexFloor, toH);
  const timing = { duration: 300, easing: 'cubic-bezier(0.22, 0.61, 0.36, 1)', fill: 'forwards' };
  const trackAnim = track.animate(
    [{ transform: step > 0 ? 'translateX(0)' : 'translateX(-100%)' },
     { transform: step > 0 ? 'translateX(-100%)' : 'translateX(0)' }],
    timing);
  const heightAnim = endH === startH ? null
    : track.animate([{ height: `${startH}px` }, { height: `${endH}px` }], timing);
  _calSlide = { grid, trackAnim, heightAnim };
  trackAnim.onfinish = () => {
    if (_calSlide && _calSlide.trackAnim === trackAnim) _settleCalSlide();
  };
}

function setCalendarView(view, opts) {
  if (!['day', 'week', 'month', 'year'].includes(view)) return;
  calView = view;
  saveCalPrefs();
  if (opts && opts.month !== undefined && opts.month !== '') {
    const m = parseInt(opts.month, 10);
    if (m >= 0 && m < 12) setAnchor(toDateStr(calYear, m, 1));
  }
  if (opts && opts.date) setAnchor(opts.date);
  syncCalendarToolbar();
  renderCalendar();
}

// Keep a dropdown menu fully on-screen: default is right-aligned to its
// button; flip to left-aligned when it would overflow the left edge.
function clampMenuToViewport(menu) {
  const rect = menu.getBoundingClientRect();
  if (rect.left < 8) {
    menu.style.left = '0';
    menu.style.right = 'auto';
  } else if (rect.right > window.innerWidth - 8) {
    menu.style.left = 'auto';
    menu.style.right = '0';
  }
}

function toggleCalendarFilter(type) {
  const next = toggleShow(calShow, type);
  if (next === calShow) return;
  calShow = next;
  saveCalPrefs();
  syncCalendarToolbar();
  renderCalendar();
}

// Calendar search: the query is session-only (never persisted) and the
// input lives in the static toolbar, so re-rendering the grid never
// steals its focus. The generic toggle-search/clear-search actions own
// the wrapper: collapsing an empty input dispatches an input event,
// which lands here with an empty value and clears the filter.
function filterCalendarSearch(e) {
  calSearch = (e.target?.value || '').trim().toLowerCase();
  renderCalendar();
}

function openCalendarDate(dateStr) {
  ensureInit();
  setAnchor(dateStr);
  if (state.currentView !== 'calendar' && window.switchView) window.switchView('calendar');
  else renderCalendar();
  openCalendarDay(dateStr);
}

/**
 * Land on one event: open its day panel and highlight its row. A click
 * that names an event outranks the funnel and search filters that
 * would hide it, so both give way here. Privacy doesn't give way:
 * landing on a masked event highlights the masked row and never
 * auto-reveals it — the eye in the panel is the user's call.
 * Returns false when the row still isn't there (the local copy
 * hasn't synced into state yet).
 */
function navigateToCalendarEvent(eventId, dateStr) {
  if (!eventId || !dateStr) return false;
  if (!calShow.event) { calShow = { ...calShow, event: true }; saveCalPrefs(); }
  if (calSearch) {
    calSearch = '';
    const input = document.querySelector('[data-action="filter-calendar-search"]');
    if (input) input.value = '';
  }
  openCalendarDate(dateStr);
  const row = document.querySelector(`#calendarDayModal [data-action="calendar-event-edit"][data-id="${CSS.escape(eventId)}"]`);
  if (!row) return false;
  highlightItem(row.closest('.cal-row-wrap') || row);
  return true;
}

function calendarToday() {
  const now = new Date();
  setAnchor(toDateStr(now.getFullYear(), now.getMonth(), now.getDate()));
  renderCalendar();
}

function closeCalendarAddMenu() {
  document.querySelectorAll('.calendar-add-menu').forEach(m => {
    m.style.display = 'none';
    m.style.left = ''; m.style.right = '';
  });
  document.querySelectorAll('[data-action="toggle-calendar-add"]').forEach(b => b.setAttribute('aria-expanded', 'false'));
  if (calAddCleanup) { calAddCleanup(); calAddCleanup = null; }
}

// Dismiss a menu on outside click / Escape. keepEls are toggle elements
// whose own clicks shouldn't close it (the menu may have several).
function armMenuDismiss(menu, keepEls) {
  const onDocClick = (e) => {
    if (menu.contains(e.target)) return;
    if ((keepEls || []).some(el => el && el.contains(e.target))) return;
    closeCalendarAddMenu();
  };
  const onKey = (e) => { if (e.key === 'Escape') closeCalendarAddMenu(); };
  calAddCleanup = () => {
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onKey);
  };
  // Defer so the opening click doesn't immediately close the menu
  setTimeout(() => {
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onKey);
  }, 0);
}

function toggleCalendarAddMenu(btnEl) {
  const menu = document.getElementById(btnEl.dataset.menu || 'calendarAddMenu');
  if (!menu) return;
  const wasOpen = menu.style.display !== 'none';
  closeCalendarAddMenu();
  if (wasOpen) return;
  menu.style.display = '';
  menu.style.left = ''; menu.style.right = '';
  btnEl.setAttribute('aria-expanded', 'true');
  clampMenuToViewport(menu);
  armMenuDismiss(menu, [btnEl]);
}

// -------------------------------------------------------------------
// Day panel
// -------------------------------------------------------------------

// Same shared group chip as the TODO/Habit pages (members tooltip on
// hover/click comes from the document-level badge handlers in sharing-ui.js).
function calSharedBadge(ev) {
  if (!ev.shared_id || !ev.shared_group_id || !state.sharing) return '';
  const group = state.sharing.getAllGroups().find(g => g.id === ev.shared_group_id);
  // Masked, the badge keeps the fact it's shared but loses the group
  // name — and the group id, whose tooltip would list the members.
  return sharedBadge(ev.masked ? '' : (group?.name || ''), ev.masked ? null : ev.shared_group_id);
}

// Overdue rows carry the same information as the item's home bucket —
// the due date and by how much it is overdue — not just the red border.
// (Buckets: formatHabitDue's overdue line; TODOs use the same
// date + days-ago composition with their own i18n keys.)
function calShortDate(dateStr) {
  return parseLocalDate(dateStr).toLocaleDateString(getLang(), { month: 'short', day: 'numeric' });
}

// Time-range sub-line for an event row in the day modal, in the
// viewer's timezone. Full-day: "All day" (plus the range when it
// spans days). Timed: "09:00 – 10:00", or "Oct 24 23:00 → Oct 25
// 01:00" when the converted span crosses midnight; the event's own
// timezone is appended when it differs from the viewer's.
function calEventSub(ev) {
  const viewerTz = localTimeZone();
  if (ev.allDay) {
    if (!ev.end_date || ev.end_date === ev.start_date) return t('events.all_day');
    return `${calShortDate(ev.start_date)} – ${calShortDate(ev.end_date)} · ${t('events.all_day')}`;
  }
  const startT = instantToTimeStr(ev.start_ts, viewerTz);
  const endT = instantToTimeStr(ev.end_ts, viewerTz);
  // The label's end date is the end instant's own day, not the last
  // occupied day: spanEnd backs off a midnight end for placement,
  // and borrowing it here would misdate that end by a day.
  const labelEnd = instantToDateStr(ev.end_ts, viewerTz) || ev.spanEnd;
  let label = (ev.spanStart && labelEnd && ev.spanStart !== labelEnd)
    ? `${calShortDate(ev.spanStart)} ${startT} → ${calShortDate(labelEnd)} ${endT}`
    : `${startT} – ${endT}`;
  if (ev.timezone && ev.timezone !== viewerTz) label += ` · ${ev.timezone.replace(/_/g, ' ')}`;
  return label;
}

function calOverdueSub(ev) {
  if (!ev.overdue) return '';
  const dueStr = ev.type === 'todo' ? ev.dueDate : ev.next_due;
  if (!dueStr) return '';
  const days = overdueDays(dueStr, todayStr());
  if (days <= 0) return '';
  const dateStr = parseLocalDate(dueStr).toLocaleDateString(getLang(), { month: 'short', day: 'numeric' });
  const label = ev.type === 'todo'
    ? `${t('todos.overdue')} (${dateStr}, ${t('common.days_ago', days)})`
    : `${t('habits.overdue')} (${dateStr}, ${t('habits.days_ago', days)})`;
  return `<span class="cal-row-sub cal-row-sub-overdue">${lucideIcon('alert-triangle', 12)} ${label}</span>`;
}

// The row title, masked or not. Collection already stripped a masked
// item's text, so this only chooses the placeholder; birthdays stay
// plain text while the other types render markdown, as before. The
// masked eye rides inline beside the dots, as on the tabs — always
// visible, never in the actions cluster, which holds the privacy
// setting instead.
function calRowTitle(ev) {
  if (ev.masked) return privacyMaskHtml() + privacyEyeBtn(ev.privacyKey);
  return ev.type === 'birthday' ? esc(ev.title) : renderMd(ev.title);
}

// A day row's left edge, in the tabs' state language
// (itemEdgeColor), read for THIS day: a habit occurrence takes its
// own distance from today — yellow inside the week, green beyond —
// rather than the habit's current status, which would paint a
// weekly habit's occurrence next month yellow because the habit is
// due tomorrow. The overdue flag still wins in the status (the due
// date itself and its mirror on today), but the left edge is
// itemEdgeColor unmodified — priority first — because the red
// right edge carries overdue. Snooze needs no case: a habit
// occurrence inside the window is never collected, and a snoozed
// TODO is collected without the overdue flag, so its edge is its
// priority or the plain grey — no overdue red while it sleeps,
// though its Todos-tab row stays red in the Snoozed filter. A past event is
// settled, a birthday orange in its week.
function calRowEdge(ev, dateStr) {
  const today = todayStr();
  if (ev.type === 'event') return itemEdgeColor('event', { settled: !!(ev.spanEnd && ev.spanEnd < today) });
  if (ev.type === 'birthday') return itemEdgeColor('birthday', { date: dateStr, today });
  if (ev.type === 'todo') return itemEdgeColor('todo', { priority: ev.priority, overdue: !!ev.overdue });
  return itemEdgeColor('habit', { habitStatus: ev.overdue ? 'overdue' : habitDueStatus({ next_due: dateStr }, today) });
}

function dayPanelRow(ev, dateStr) {
  // Every row carries the tabs' one actions cluster
  // (.cal-row-actions: hidden until hover, click, tap or keyboard
  // focus) and the masked eye inline in its title, so no row type
  // invents its own button placement. No row is a <button> any more:
  // a button can't hold the eye or the cluster, and parking the eye
  // beside it broke the wrapper's transparent-row selector, which
  // painted a grey strip down the card's right edge.
  // The cluster is the tab's own builder on the real row (collection
  // stripped a masked item's content, and the builders interpolate
  // only ids, state and counts), so the set, the order and the
  // handlers cannot drift from the tabs; events and birthdays
  // surface their modal's operations in the same order.
  // On the card, not the row inside it: an event's wrapper carries
  // its attachments, so the edge runs the card's full height.
  const edge = `style="--item-edge:${calRowEdge(ev, dateStr)}"`;
  if (ev.type === 'event') {
    // Read-only chips under the row, outside it, so a chip click
    // never opens the edit modal. The wrapper is the card (see
    // .cal-row-wrap in style.css): it carries the surface background
    // so the chips sit inside the same white card as the row, like
    // the chips on the other tabs. The row itself still edits on
    // click — delegation takes the closest data-action, so the eye
    // and the cluster's buttons win over it. Pending uploads show
    // with their cancel/retry: the paperclip is here now, and an
    // upload with no chip would read as nothing happening.
    return `<div class="cal-row-wrap" ${edge}><div class="cal-row" data-action="calendar-event-edit" data-id="${esc(ev.id)}" data-cal-type="event" data-cal-id="${esc(ev.id)}">
      <span class="cal-row-avatar cal-row-icon">${lucideIcon(ev.allDay ? 'calendar-days' : 'clock', 15)}</span>
      <span class="cal-row-main">${calSharedBadge(ev)}<strong>${calRowTitle(ev)}</strong><span class="cal-row-sub">${esc(calEventSub(ev))}</span></span>
      ${calEventActions(ev)}
    </div>${attachmentsHtml({ id: ev.id, attachments: ev.attachments, shared_group_id: ev.shared_group_id }, { pending: ev.masked ? [] : eventAttachmentPending(ev.id), actions: { cancel: 'cancel-event-attachment', retry: 'retry-event-attachment' }, removable: false, i18nPrefix: 'events' })}</div>`;
  }
  if (ev.type === 'birthday') {
    // Masked, even the initial goes — a first letter is a hint.
    const thumb = ev.masked
      ? `<span class="cal-row-avatar cal-row-icon">${lucideIcon('user', 15)}</span>`
      : ev.avatar
      ? `<img src="${esc(ev.avatar)}" alt="" class="cal-row-avatar">`
      : `<span class="cal-row-avatar cal-row-initial">${esc((ev.title || '?').charAt(0).toUpperCase())}</span>`;
    return `<div class="cal-row" ${edge} data-action="calendar-birthday-edit" data-id="${esc(ev.id)}" data-cal-type="birthday" data-cal-id="${esc(ev.id)}">
      ${thumb}
      <span class="cal-row-main"><strong>${calRowTitle(ev)}</strong>${ev.sub ? `<span class="cal-row-sub">${esc(ev.sub)}</span>` : ''}</span>
      ${calBirthdayActions(ev)}
    </div>`;
  }
  if (ev.type === 'todo') {
    const td = getTodos().find(x => x.id === ev.id);
    const doneBtn = `<button class="todo-done-btn" data-todo-id="${esc(ev.id)}" data-action="calendar-toggle-todo"
        data-done="true" data-date="${dateStr}" title="${t('common.done')}">${lucideIcon('circle-check', 16)}</button>`;
    // The priority flag sits beside the text, always visible, as on
    // the tab — it says the priority as well as setting it.
    return `<div class="cal-row${ev.overdue ? ' cal-row-overdue' : ''}" ${edge} data-cal-type="todo" data-cal-id="${esc(ev.id)}">
      ${td ? todoPriorityFlagBtn(td) : ''}
      <span class="cal-row-main">${calSharedBadge(ev)}<strong>${calRowTitle(ev)}</strong>${calOverdueSub(ev)}</span>
      ${td ? `<div class="cal-row-actions">${todoActionsHtml(td, { doneBtn, editBtn: calRowEditBtn('todo', ev) })}</div>` : ''}
      ${attachmentsHtml({ id: ev.id, attachments: ev.attachments, shared_group_id: ev.shared_group_id }, { pending: ev.masked ? [] : todoAttachmentPending(ev.id), actions: { cancel: 'cancel-todo-attachment', retry: 'retry-todo-attachment' }, removable: false, i18nPrefix: 'todos' })}
    </div>`;
  }
  const habit = (state.allHabits || []).find(x => x.id === ev.id);
  // Only the next due occurrence can be marked done — plus its overdue
  // mirror on today: completing a future occurrence would complete the
  // current next_due instead (markHabitDone always completes the
  // habit's current due date, stamped today). An automatic habit
  // validates itself and a snoozed one wakes first: neither has a
  // Done on the tab, so neither has one here — the snoozed row (only
  // occurrences on or after the wake date are collected) unsnoozes.
  // The rest of the cluster is habit-level, future occurrence or not,
  // exactly as on the tab. The auto badge stays visible outside the
  // cluster: it is a state, not an action.
  const snoozed = habit && isHabitSnoozed(habit, todayStr());
  const canComplete = (ev.next_due && dateStr === ev.next_due) || ev.dueToday;
  const doneBtn = ev.is_auto || snoozed ? '' : `<button class="habit-done-btn" data-habit-id="${esc(ev.id)}" data-action="calendar-habit-done"
      data-date="${dateStr}" ${canComplete ? `title="${t('common.done')}"` : `disabled title="${esc(t('calendar.only_next_due'))}"`}>${lucideIcon('circle-check', 16)}</button>`;
  return `<div class="cal-row${ev.overdue ? ' cal-row-overdue' : ''}" ${edge} data-cal-type="habit" data-cal-id="${esc(ev.id)}">
    <span class="cal-row-main">${calSharedBadge(ev)}<strong>${calRowTitle(ev)}</strong>${calOverdueSub(ev)}</span>
    ${habit ? `<div class="cal-row-actions">${habitActionsHtml(habit, { doneBtn, editBtn: calRowEditBtn('habit', ev) })}</div>` : ''}
    ${ev.is_auto ? `<span class="habit-auto-badge">${lucideIcon('zap', 12)} ${t('habits.auto_badge')}</span>` : ''}
    ${attachmentsHtml({ id: ev.id, attachments: ev.attachments, shared_group_id: ev.shared_group_id }, { pending: ev.masked ? [] : habitAttachmentPending(ev.id), actions: { cancel: 'cancel-habit-attachment', retry: 'retry-habit-attachment' }, removable: false, i18nPrefix: 'habits' })}
  </div>`;
}

// The day row's own Edit: the tabs' inline editors, anchored on this
// row (editCalendarRowInline), where the Habits tab opens a modal.
function calRowEditBtn(type, ev) {
  return `<button data-action="calendar-edit-row" data-cal-type="${type}" data-cal-id="${esc(ev.id)}" title="${t('common.edit')}">${lucideIcon('pencil', 16)}</button>`;
}

function calModalEditBtn(action, ev) {
  return `<button data-action="${action}" data-id="${esc(ev.id)}" title="${t('common.edit')}" aria-label="${t('common.edit')}">${lucideIcon('pencil', 16)}</button>`;
}

// Events have no tab: the cluster surfaces the edit modal's own
// operations — share/unshare/copy (events.js's builder), the
// paperclip (Drive only, as in the modal), the privacy setting,
// edit, delete — in the tabs' order, each the modal's own handler,
// confirmations and guards included. No copy link: events have no
// deep link to copy. The real row is read for state only; a masked
// title never reaches a button, and the delete confirmation already
// substitutes the hidden-item wording.
function calEventActions(ev) {
  const row = (state.allEvents || []).find(x => x.id === ev.id);
  if (!row) return '';
  const canAttach = typeof state.driveAdapter?.uploadAttachment === 'function';
  return `<div class="cal-row-actions">
    ${eventShareActionBtn(row)}
    ${canAttach ? `<button data-action="attach-to-event" data-id="${esc(ev.id)}" title="${t('events.attach_file')}" aria-label="${t('events.attach_file')}">${lucideIcon('paperclip', 16)}</button>` : ''}
    ${privacyActionBtn('events', row)}
    ${calModalEditBtn('calendar-event-edit', ev)}
    <button data-action="delete-event" data-id="${esc(ev.id)}" title="${t('common.delete')}" aria-label="${t('common.delete')}">${lucideIcon('trash-2', 16)}</button>
  </div>`;
}

// A birthday's whole surface is its modal: the privacy setting,
// edit and delete are all it offers (no sharing, no attachments, and
// the #birthday deep link resolves nowhere, so no copy link either).
// The avatar stays in the modal, where the photo it changes is.
function calBirthdayActions(ev) {
  const row = (state.allBirthdays || []).find(x => x.id === ev.id);
  if (!row) return '';
  return `<div class="cal-row-actions">
    ${privacyActionBtn('birthdays', row)}
    ${calModalEditBtn('calendar-birthday-edit', ev)}
    <button data-action="delete-birthday" data-id="${esc(ev.id)}" title="${t('common.delete')}" aria-label="${t('common.delete')}">${lucideIcon('trash-2', 16)}</button>
  </div>`;
}

// The calendar surfaces after an item change, wherever it was made:
// on the Calendar tab the grid (which re-renders an open panel), on
// any other view the open panel alone — Welcome's strip follows its
// own *-changed listeners. The attachment queues call this through
// window, their renders otherwise touching only their home tab.
function refreshCalendarSurfaces() {
  if (state.currentView === 'calendar') renderCalendar();
  else if (calPanelDate) renderCalendarDayPanel(calPanelDate);
}

// Calendar rows open the SAME inline editors as the TODOs/Habits tabs
// (text + deadline + category for TODOs; name + frequency + category +
// end date for habits), anchored on the row title, refreshing the
// calendar surfaces instead of the native views on finish.
function editCalendarTodoInline(row, id) {
  const titleEl = row.querySelector('.cal-row-main strong');
  if (!titleEl) return;
  const actionsEl = row.querySelector('.cal-row-actions');
  if (actionsEl) actionsEl.classList.remove('visible');
  editTodoInline(id, row, { textEl: titleEl, containerEl: row, refreshFn: refreshCalendarSurfaces, attachments: true });
}

function editCalendarHabitInline(row, id) {
  const titleEl = row.querySelector('.cal-row-main strong');
  if (!titleEl) return;
  const actionsEl = row.querySelector('.cal-row-actions');
  if (actionsEl) actionsEl.classList.remove('visible');
  editHabitInline(id, row, { nameEl: titleEl, containerEl: row, refreshFn: refreshCalendarSurfaces, attachments: true });
}

async function editCalendarRowInline(row, type, id) {
  // Editing is an explicit ask to see the text, so a masked row
  // reveals first — without a re-render, which would destroy the
  // row the inline editor is about to anchor on.
  const key = row?.querySelector('.privacy-eye-btn')?.dataset.privacyKey;
  if (key && !await revealPrivacy(key, { rerender: false })) return;
  if (type === 'todo') editCalendarTodoInline(row, id);
  else if (type === 'habit') editCalendarHabitInline(row, id);
}

// Shared hover/click reveal + dblclick edit, wired after every day render
// (the panel rebuilds via innerHTML, so listeners must be re-attached).
// Event/birthday rows carry a cal type for touch compaction, but
// editCalendarRowInline knows only todos and habits — their single
// click already opens the edit modal.
function initCalDayRowBehaviors(container) {
  if (!container) return;
  initItemHoverDelay(container, {
    itemSelector: '.cal-row',
    actionsSelector: '.cal-row-actions',
    rowSelector: '.cal-row-main',
    textSelector: '.cal-row-main',
    editingSelector: '.task-edit-input, .todo-edit-wrapper',
    onDblClick: (row) => {
      if (row.dataset.calType && row.dataset.calId) {
        editCalendarRowInline(row, row.dataset.calType, row.dataset.calId);
      }
    },
  });
}

// Background scroll lock while the day modal is open (same pattern as
// Settings: the body is fixed at the current scroll offset, so the page
// behind the modal cannot scroll on Welcome or Calendar). Owned by the
// day modal via a flag, so closing it never steals another modal's lock.
function lockDayModalScroll() {
  if (document.body.dataset.dayModalScroll) return;
  const scrollY = window.scrollY;
  document.body.classList.add('no-scroll');
  document.body.style.top = `-${scrollY}px`;
  document.body.dataset.dayModalScrollY = scrollY;
  document.body.dataset.dayModalScroll = '1';
}

function unlockDayModalScroll() {
  if (!document.body.dataset.dayModalScroll) return;
  document.body.classList.remove('no-scroll');
  const scrollY = parseInt(document.body.dataset.dayModalScrollY || '0', 10);
  document.body.style.top = '';
  delete document.body.dataset.dayModalScrollY;
  delete document.body.dataset.dayModalScroll;
  window.scrollTo(0, scrollY);
}

// Stacking: when an item modal opens above the day modal, the day modal
// stays open underneath, blurred and below the item overlay, instead of
// closing. Exiting the item modal restores it to the front.
function setCalendarDayBehind(on) {
  const overlay = document.getElementById('calendarDayOverlay');
  if (overlay) overlay.classList.toggle('cal-day-behind', !!on);
}

function openCalendarDay(dateStr) {
  closeCalendarAddMenu();
  calPanelDate = dateStr;
  let overlay = document.getElementById('calendarDayOverlay');
  if (overlay) overlay.remove();
  overlay = document.createElement('div');
  overlay.id = 'calendarDayOverlay';
  overlay.className = 'modal-overlay visible';
  overlay.innerHTML = `<div class="modal modal-wide cal-day-modal" id="calendarDayModal"></div>`;
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeCalendarDay();
  });
  document.getElementById('app').appendChild(overlay);
  renderCalendarDayPanel(dateStr);
  lockDayModalScroll();
}

function closeCalendarDay() {
  calPanelDate = null;
  const overlay = document.getElementById('calendarDayOverlay');
  if (overlay) overlay.remove();
  unlockDayModalScroll();
}

// Prev/next day from inside the day modal: re-render the panel for the
// adjacent date (the modal, its add menu and its rows all follow).
function calendarDayNav(dir) {
  if (!calPanelDate) return;
  closeCalendarAddMenu();
  renderCalendarDayPanel(addDays(calPanelDate, parseInt(dir, 10) || 0));
}

function dayGroupsHTML(dateStr) {
  const events = collectRangeEvents(dateStr, dateStr, calShow, calSearch).get(dateStr) || [];
  // Token colours are not hex for onColorFor(): event, accent and pink
  // clear the 3:1 white-text floor in both themes; green does not.
  const groups = [
    { type: 'event', label: t('calendar.events'), color: 'var(--event-color)', onColor: '#fff', icon: 'calendar-days' },
    { type: 'habit', label: t('calendar.habits'), color: 'var(--green)', onColor: '#111', icon: 'repeat' },
    { type: 'todo', label: t('calendar.todos'), color: 'var(--accent)', onColor: '#fff', icon: 'list-checks' },
    { type: 'birthday', label: t('calendar.birthdays'), color: 'var(--pink)', onColor: '#fff', icon: 'cake' },
  ];
  let body = '';
  for (const g of groups) {
    let evs = events.filter(e => e.type === g.type);
    if (!evs.length) continue;
    if (g.type === 'event') {
      // Full-day first, then by start instant (viewer-day order).
      evs = [...evs].sort((a, b) =>
        (a.allDay ? 0 : 1) - (b.allDay ? 0 : 1) ||
        String(a.start_ts || a.start_date || '').localeCompare(String(b.start_ts || b.start_date || '')));
    }
    let items = '';
    if (g.type === 'birthday') {
      items = evs.map(e => dayPanelRow(e, dateStr)).join('');
    } else {
      // Subsections per category, like the welcome buckets — ordered
      // by tree order, labelled by full path, chips keep bucket colour
      const byCat = new Map();
      for (const e of evs) {
        const key = e.catId || '__none';
        if (!byCat.has(key)) byCat.set(key, { name: e.catName, color: e.catColor, order: e.catOrder || [0], catEyeKey: e.catEyeKey, items: [] });
        byCat.get(key).items.push(e);
      }
      const orderedGroups = [...byCat.values()].sort((a, b) => compareOrderKeys(a.order, b.order));
      for (const { name, color, catEyeKey, items: catItems } of orderedGroups) {
        if (byCat.size > 1 || name) {
          // The label's eye is the bucket's own when it's masked,
          // or the nearest masked ancestor's when only a path
          // segment is dots; either reveals that subtree here.
          items += bucketLabelHtml(color, name || '', catEyeKey);
        }
        items += catItems.map(e => dayPanelRow(e, dateStr)).join('');
      }
    }
    body += `<div class="welcome-section cal-day-section" style="--cat-color:${g.color};--cat-on-color:${g.onColor}">
      <div class="welcome-section-header">${lucideIcon(g.icon, 18)}<span>${g.label}</span></div>
      <div class="welcome-items">${items}</div>
    </div>`;
  }
  if (!body) body = `<div class="page-empty-state"><p>${t('calendar.no_events')}</p></div>`;
  else body = `<div class="cal-day-sections">${body}</div>`;
  return body;
}

function renderCalendarDayPanel(dateStr) {
  const modal = document.getElementById('calendarDayModal');
  if (!modal) return;
  // Rebuilding via innerHTML recreates the .cal-day-list scroller at
  // the top. On a same-day refresh (e.g. after validating an item)
  // keep the scroll position, like the standard buckets do via the
  // shared capture/restore; navigating to another day starts at top.
  const scrollMap = calPanelDate === dateStr ? captureInnerScrollPositions(modal) : null;
  calPanelDate = dateStr;
  const title = dayTitleParts(dateStr);

  modal.innerHTML = `
    <div class="cal-day-header">
      <button class="btn" data-action="calendar-day-nav" data-dir="-1" title="${t('calendar.prev_day')}">${lucideIcon('chevron-left', 16)}</button>
      <button class="cal-day-title" id="calDayTitle" data-action="calendar-day-jump" title="${t('calendar.jump_to_date')}">
        <span class="cal-day-title-main">${esc(title.main)}</span>
        <span class="cal-day-title-sub">${esc(title.sub)}</span>
      </button>
      <input type="date" class="cal-day-jump-input" id="calDayJumpInput" data-action="jump-to-calendar-day" style="display:none" aria-label="${t('calendar.jump_to_date')}">
      <button class="btn" data-action="calendar-day-nav" data-dir="1" title="${t('calendar.next_day')}">${lucideIcon('chevron-right', 16)}</button>
      <div class="calendar-add-wrap">
        <button class="btn" data-action="toggle-calendar-add" data-menu="calendarDayAddMenu"
          title="${t('common.add')}" aria-expanded="false" aria-haspopup="true">${lucideIcon('plus', 16)}</button>
        <div class="calendar-add-menu" id="calendarDayAddMenu" style="display:none" role="menu">
          <button data-action="open-add-birthday" data-date="${dateStr}" role="menuitem">${lucideIcon('cake', 15)} <span>${t('birthdays.add_birthday')}</span></button>
          <button data-action="open-add-event" data-date="${dateStr}" role="menuitem">${lucideIcon('calendar-plus', 15)} <span>${t('events.add_event')}</span></button>
        </div>
      </div>
    </div>
    <div class="cal-day-list">${dayGroupsHTML(dateStr)}</div>
    <div class="modal-actions">
      <button class="modal-cancel" data-action="close-calendar-day">${t('common.close')}</button>
    </div>`;
  if (scrollMap) restoreInnerScrollPositions(modal, scrollMap);
  initCalDayRowBehaviors(modal);
}

/** Repaint the open day panel, if any — privacy reveals and re-hides
 *  must reach a panel sitting over Welcome, whose render doesn't
 *  touch the modal (renderCalendar already covers the Calendar tab). */
function rerenderOpenCalendarDayPanel() {
  if (calPanelDate) renderCalendarDayPanel(calPanelDate);
}

export { renderCalendar, collectRangeEvents, dayCellHTML, rerenderOpenCalendarDayPanel };

// Keep the grid fresh when todo/habit data changes elsewhere
// (same pattern as the Welcome view); birthdays refresh via refreshBirthdays().
// A day row's snooze, delete, share or priority lands here through
// refreshTodos/refreshHabits: the grid on the Calendar tab, the open
// panel alone over Welcome, so no ghost row survives the action.
for (const evt of ['todos-changed', 'habits-changed']) {
  document.addEventListener(evt, refreshCalendarSurfaces);
}

// Keep an open day panel in sync on views where the refresh functions
// don't re-render the grid (Welcome): on the Calendar tab,
// renderCalendar() inside refreshEvents()/refreshBirthdays() already
// re-renders the panel, so this skips that view to avoid double work.
for (const evt of ['events-changed', 'birthdays-changed']) {
  document.addEventListener(evt, () => {
    if (calPanelDate && state.currentView !== 'calendar') renderCalendarDayPanel(calPanelDate);
  });
}

/** The bounding box of what the current view actually rendered
 *  inside #calendarGrid — the weekday header, the day cells, the
 *  mini-months, the day list — measured live on every call, so it
 *  tracks the current view, scroll and rotation. #calendarGrid
 *  itself flex-fills the whole height between the toolbar and the
 *  footer, so its box is mostly empty space under a short month;
 *  the swipe scope in main.js reads this rect (plus a small margin)
 *  so a swipe starting in that emptiness switches tabs instead of
 *  paging the calendar. The week and month rows are deliberately
 *  not measured: their boxes stretch with the flex chain while
 *  their cells (.cal-day) are the painted content. Null when
 *  nothing is rendered. */
function _calContentRectIn(root) {
  let out = null;
  root.querySelectorAll('.cal-weekdays, .cal-day, .cal-mini, .cal-dayview').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    if (!out) { out = { top: r.top, left: r.left, bottom: r.bottom, right: r.right }; return; }
    out.top = Math.min(out.top, r.top);
    out.left = Math.min(out.left, r.left);
    out.bottom = Math.max(out.bottom, r.bottom);
    out.right = Math.max(out.right, r.right);
  });
  return out;
}

function calendarContentRect() {
  const grid = document.getElementById('calendarGrid');
  return grid ? _calContentRectIn(grid) : null;
}

window.renderCalendar = renderCalendar;
window.calendarNav = calendarNav;
window.calendarNavAnimated = calendarNavAnimated;
window.calendarContentRect = calendarContentRect;
window.calendarToday = calendarToday;
window.toggleCalendarFilter = toggleCalendarFilter;
window.filterCalendarSearch = filterCalendarSearch;
window.openCalendarDate = openCalendarDate;
window.navigateToCalendarEvent = navigateToCalendarEvent;
window.setCalendarView = setCalendarView;
window.openCalendarPicker = openCalendarPicker;
window.pickCalendarMonth = pickCalendarMonth;
window.pickCalendarYear = pickCalendarYear;
window.pickCalendarDay = pickCalendarDay;
window.toggleCalendarAddMenu = toggleCalendarAddMenu;
window.closeCalendarAddMenu = closeCalendarAddMenu;
window.openCalendarDay = openCalendarDay;
window.jumpToCalendarDay = jumpToCalendarDay;
window.openDayJumpPicker = openDayJumpPicker;
window.closeCalendarDay = closeCalendarDay;
window.setCalendarDayBehind = setCalendarDayBehind;
window.calendarDayNav = calendarDayNav;
window.renderCalendarDayPanel = renderCalendarDayPanel;
window.editCalendarRowInline = editCalendarRowInline;
window.refreshCalendarSurfaces = refreshCalendarSurfaces;
