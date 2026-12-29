#!/usr/bin/env node
// ===================================================================
// generate-habits-svg.js — a generated SVG replica of the DeLaClaw
// Habits tab (demo dataset), for the README / docs.
//
// Same approach as generate-lists-svg.js / generate-todos-svg.js:
// the layout is painted from the app's own rules — category rows are
// derived from the demo habits exactly as the demo seed derives them
// (buildCatRows in js/main.js: unique category strings in
// first-appearance order, '>' paths become section chains, palette
// from js/state.js), the level layout uses the app's layout engine
// sliced from js/sections-pure.js, next_due comes from the app's own
// computeNextDue sliced from js/frequency-rule.js, and text is
// measured with the real DM Sans metrics (scripts/font-metrics.json)
// and rendered with the embedded subset (scripts/data/dmsans-subset.woff2).
//
// Dates freeze at REFERENCE_DATE (7 Dec 2026, a Monday): the demo
// data's relative dates (d(-n)) are evaluated against it, and the
// sliced computeNextDue sees it as "today", so the render — due
// labels, last-done relatives, snooze state — is deterministic.
// The painted state is the tab's default: filter All, sort by next
// due. The site footer is painted by the kit (paintFooter) in the
// backend mode given by --mode; its version stat reads the pinned
// replica version (scripts/data/replica-version.txt), so a version
// bump alone does not churn the replicas.
//
// A habit the data marks hidden paints the app's privacy placeholder
// and its eye: name, free-text frequency, attachment chips and group
// name go, while a structured schedule, the status bar and the meta
// dates stay. Categories here are derived from category strings, so
// they carry no stored flag to mask — Lists is where a masked bucket
// paints.
//
// Usage: node scripts/generate-habits-svg.js [--dataset generic|showcase] [--out path]
//   [--mode demo|gdrive|local] [--width N] [--height N]
// Defaults: gdrive mode on a 1440×900 canvas (a 15-inch screen); the
// width drives the layout (grid columns, wrapping) as in the app.
// ===================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const kit = require('./svg-kit.js');

const ROOT = path.resolve(__dirname, '..');
const { escXml, escAttr, isSafeUrl, mixSrgb, onColorFor, textWidth, iconSvg, paintHeaderActions, r1, formatFileSize, loadLucideColors, THEME, CHROME, FONT_SUBSET, FONT_WOFF2_B64, fontFaceCss, textEl, baseline, roundRectPath, rect, pathEl, paintBackground, paintChromeShell, paintFooter, FOOTER_H, viewOpts, footerHeight, scrollClipDef, scrollAnimEl, parseCli, makeFrozenDate, phoneFrame, makePrivacy, paintMaskedLabel, paintPrivacyMask, loadLayoutEngine: kitLoadLayoutEngine, loadCategoryPalette: kitLoadCategoryPalette, sliceArrayLiteral: kitSliceArrayLiteral } = kit;

const LC = loadLucideColors();
const T = THEME;
const FONT_FACE_CSS = fontFaceCss();

// ── Frozen "now" (see the header note) ───────────────────────────────
const REFERENCE_DATE = new Date(2026, 11, 7, 12, 0, 0); // 7 Dec 2026, noon local
const REF_STR = '2026-12-07';

// EN strings the tab shows (js/i18n.js).
const S = {
  addHabit: 'Add a habit...',
  all: 'All',
  overdue: 'Overdue',
  today: 'Today',
  tomorrow: 'Tomorrow',
  nextDue: 'Next due',
  noHabits: 'No habits here',
  sectionEmpty: 'Nothing here yet',
  shared: 'Shared',
  general: 'General',
  dueToday: 'Due today',
  awaiting: 'Awaiting schedule',
  finished: 'Finished',
  draft: 'Draft',
  auto: 'Auto',
  lastDone: 'Last Done',
  neverDone: 'Never done',
};

const SHARED_CATEGORY = '__shared__';
const SHARED_COLOR = '#a78bfa'; // renderHabitCategoryCard's shared-deck override (js/habits.js)

// Status colours (style.css light theme): --red / --yellow / --green.
const RED = '#ef4444';
const YELLOW = '#eab308';
const GREEN = '#10b981';

// ── Geometry (measured in demo mode unless a CSS rule is cited) ──
const G = {
  canvasW: 1440,
  navRowH: 31,            // .category-nav-buttons (measured with DM Sans); chips at +8
  chipH: 23,              // .category-nav-btn: padding 3px 8px, 0.85rem/600 (measured with DM Sans)
  chipFont: 13.6,
  mainPad: 16,            // .main-content padding 1rem
  gridGap: 14,            // .project-grid gap
  gridMin: 400,           // applySectionGrid min block width
  gridMax: 700,           // applySectionGrid max block width
  cardRadius: 11, cardCap: 750, // .project-card radius; max-height at replica viewports
  cardHeaderH: 57,        // .todo-cat-header (measured with DM Sans: name line 20 + stats 16)
  quickAddH: 56.8,        // .todo-cat-add (measured)
  quickInputH: 36.8,      // .todo-cat-input (measured)
  quickBtn: 34,           // quick-add buttons (measured)
  listTopOff: 113.8,      // card top → .habit-list top (57 + 56.8, measured)
  listPadTop: 3,          // first item offset inside the list (measured)
  listPadBottom: 13,      // last item → list bottom (measured)
  listPadX: 8,            // .todo-cat-list padding 0 8px
  itemGap: 3,             // .todo-cat-list gap
  itemPadX: 12,           // .habit-item padding 8px 12px
  itemPadY: 8,
  nameSize: 14.08,        // .habit-name 0.88rem/600
  nameLine: 18.3,         // .habit-name line-height 1.3
  freqSize: 12,           // .habit-frequency 0.75rem italic
  freqLine: 16,           // .habit-frequency line box (measured with DM Sans)
  metaGap: 12,            // .habit-meta gap (both axes)
  metaMargin: 4,          // .habit-meta margin-top
  attachChipH: 27,        // .attachment-chip (measured with DM Sans)
  badgeH: 21.2,           // .shared-badge (as in the Lists/TODOs replicas)
  badgeGap: 4,            // .shared-badge margin-bottom
  sectionBorder: 5,       // .section-block border
  sectionPad: 10,         // .section-block vertical padding
  sectionPadX: 10,        // .section-block side padding (4 on phone)
  sectionHeaderH: 42.5,   // .section-header (measured with DM Sans)
  sectionGap: 10,         // .section-block flex gap
  filterH: 29,            // .filter-btn / .page-sort (measured with DM Sans)
  mainPadY: 16,
  quickPadX: 16,          // .todo-cat-add horizontal padding
};

// Phone overrides (<= 480px, measured live at 402 wide): grid gap
// and main padding shrink, quick-add buttons are 32px, and the
// habit row's height is set by a 44px row (the hover actions grid
// contributes nothing taller on touch layouts).
const G_PHONE = { mainPad: 4, mainPadY: 6, gridGap: 10, sectionPadX: 4, quickBtn: 32, quickPadX: 12 };
const G_DESKTOP = { mainPad: 16, mainPadY: 16, gridGap: 14, sectionPadX: 10, quickBtn: 34, quickPadX: 16 };
let PHONE = false;

// ── The app's own level-layout engine + category palette, sliced
// from the app sources by the kit (the port can never drift).
function loadLayoutEngine() { return kitLoadLayoutEngine(fail); }
function loadCategoryPalette() { return kitLoadCategoryPalette(fail); }

// ── The app's frequency engine, sliced whole ─────────────────────────
// js/frequency-rule.js is pure except for its parseLocalDate import
// (sliced from js/calendar-pure.js). It is evaluated with a frozen
// Date so computeNextDue's no-history path anchors at REFERENCE_DATE
// instead of the wall clock — the port can never drift.
function loadFrequencyEngine() {
  const calSrc = fs.readFileSync(path.join(ROOT, 'js', 'calendar-pure.js'), 'utf8');
  const pAt = calSrc.indexOf('export function parseLocalDate');
  if (pAt < 0) fail('parseLocalDate not found in js/calendar-pure.js');
  let i = calSrc.indexOf('{', pAt), depth = 0, pEnd = -1;
  for (; i < calSrc.length; i++) {
    if (calSrc[i] === '{') depth++;
    else if (calSrc[i] === '}') { depth--; if (depth === 0) { pEnd = i + 1; break; } }
  }
  if (pEnd < 0) fail('unterminated parseLocalDate in js/calendar-pure.js');
  const parseLocalDateBody = calSrc.slice(pAt, pEnd).replace('export function parseLocalDate', 'function parseLocalDate');

  const src = fs.readFileSync(path.join(ROOT, 'js', 'frequency-rule.js'), 'utf8');
  const body = src
    .replace(/^import .*$/m, '')
    .replace(/export const /g, 'const ')
    .replace(/export function /g, 'function ');
  if (/^\s*(import|export)\s/m.test(body)) fail('frequency-rule.js slicing left module syntax behind');
  return new Function('Date', `'use strict';\n${parseLocalDateBody}\n${body}\nreturn { computeNextDue, isStructuredRule, normalizeFrequencyRule };`)(makeFrozenDate(REFERENCE_DATE.getTime()));
}

// ── Input handling ───────────────────────────────────────────────────

function fail(msg) { throw new Error('generate-habits-svg: ' + msg); }

// Array-literal slicing: the kit's sliceArrayLiteral.
function sliceArrayLiteral(src, marker, fromIdx) { return kitSliceArrayLiteral(src, marker, fromIdx, fail); }

// The generic demo dataset, extracted from js/demo-data.js (the en()
// builder + the language-independent sharedHabitCompletions()). The
// date helpers are anchored at REFERENCE_DATE, so the evaluated
// completion timestamps are the ones the demo showed on that date.
function extractDemoHabits() {
  const src = fs.readFileSync(path.join(ROOT, 'js', 'demo-data.js'), 'utf8');
  const enAt = src.indexOf('function en()');
  if (enAt < 0) fail('en() not found in js/demo-data.js');
  const habitsLit = sliceArrayLiteral(src, 'const habits = ', enAt);
  const sharedAt = src.indexOf('function sharedHabitCompletions()');
  if (sharedAt < 0) fail('sharedHabitCompletions() not found in js/demo-data.js');
  const compsLit = sliceArrayLiteral(src, 'return ', sharedAt);
  const DAY = 86400000;
  const d = offset => new Date(REFERENCE_DATE.getTime() + offset * DAY).toISOString();
  const dateOnly = offset => {
    const dt = new Date(REFERENCE_DATE.getTime() + offset * DAY);
    const p = n => String(n).padStart(2, '0');
    return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
  };
  const habits = new Function('d', 'dateOnly', `'use strict'; return (${habitsLit});`)(d, dateOnly);
  const habit_completions = new Function('d', `'use strict'; return (${compsLit});`)(d);
  return { habits, habit_completions };
}

function normalizeAttachments(raw) {
  let arr = raw;
  if (typeof raw === 'string') { try { arr = JSON.parse(raw); } catch { arr = []; } }
  if (!Array.isArray(arr)) return [];
  return arr.filter(a => a && typeof a.name === 'string')
    .map(a => ({ name: a.name, size: Number(a.size) || 0 }));
}

// ── Dates (frozen at REFERENCE_DATE) ─────────────────────────────────

function isDateOnly(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v); }

function parseLocalDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function dateStr(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Local calendar date of a completion timestamp (an ISO instant).
function completionDate(iso) {
  const d = new Date(iso);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function daysBetween(fromStr, toStr) {
  return Math.round((parseLocalDate(toStr) - parseLocalDate(fromStr)) / 86400000);
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// en-US { month: 'short', day: 'numeric' } — "Dec 5".
function shortDate(str) {
  const d = parseLocalDate(str);
  return `${MONTHS_SHORT[d.getMonth()]} ${d.getDate()}`;
}

// en-US { month: 'short', day: 'numeric', year: 'numeric' } — "Dec 13, 2026".
function longDate(str) {
  const d = parseLocalDate(str);
  return `${MONTHS_SHORT[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

// ── Habit model ──────────────────────────────────────────────────────

const FREQ = loadFrequencyEngine();

// Validate + normalise the input model, then derive everything the
// renderer needs: completions per habit, last done, next_due (the
// app's own computeNextDue over the latest completion, as the demo
// seed does), and the display status. Rules are normalised first,
// as the app does on load.
function normalizeData(data) {
  if (!data || !Array.isArray(data.habits)) fail('input must be { habits: [...] }');
  if (data.habit_completions !== undefined && !Array.isArray(data.habit_completions)) fail('habit_completions must be an array');
  const completions = new Map();
  for (const c of data.habit_completions || []) {
    if (!c || typeof c.habit_id !== 'string' || typeof c.completed_at !== 'string') fail('completion row needs string habit_id and completed_at');
    if (!completions.has(c.habit_id)) completions.set(c.habit_id, []);
    completions.get(c.habit_id).push(c.completed_at);
  }
  const habits = [];
  const seen = new Set();
  for (const row of data.habits) {
    if (!row || typeof row.id !== 'string' || typeof row.name !== 'string') fail('habit row needs string id and name');
    if (seen.has(row.id)) fail('duplicate habit id ' + row.id);
    seen.add(row.id);
    const rule = FREQ.normalizeFrequencyRule(typeof row.frequency_rule === 'string' ? row.frequency_rule : '');
    const stamps = (completions.get(row.id) || []).slice().sort();
    const lastDoneIso = stamps.length ? stamps[stamps.length - 1] : null;
    const lastDone = lastDoneIso ? dateStr(completionDate(lastDoneIso)) : null;
    const is_draft = !!row.is_draft;
    const is_finished = !!row.is_finished;
    // Drafts carry no next_due in the app; finished habits have it
    // cleared. Everyone else: the seed's own derivation.
    const next_due = (is_draft || is_finished) ? null : FREQ.computeNextDue(rule, lastDoneIso);
    habits.push({
      id: row.id,
      name: row.name,
      frequency_rule: rule,
      category: typeof row.category === 'string' ? row.category : '',
      sort_order: Number(row.sort_order) || 0,
      is_draft, is_finished,
      is_auto: !!row.is_auto,
      end_date: isDateOnly(row.end_date) ? row.end_date : null,
      snoozed_until: isDateOnly(row.snoozed_until) ? row.snoozed_until : null,
      attachments: normalizeAttachments(row.attachments),
      shared_group: row.shared_group ? String(row.shared_group) : null,
      privacy: row.privacy ?? null,
      completionCount: stamps.length,
      lastDone,
      next_due: isDateOnly(next_due) ? next_due : null,
    });
  }
  const privacy = makePrivacy('habit_categories', []);
  for (const h of habits) h.masked = privacy.rowMasked('habits', h);
  const extraCategories = Array.isArray(data.extra_categories)
    ? data.extra_categories.filter(c => typeof c === 'string')
    : [];
  return { habits, extraCategories };
}

// Port of isHabitSnoozed (js/calendar-pure.js): snoozed strictly
// before the wake date; the habit wakes ON it.
function isSnoozed(h) {
  return !!(h.snoozed_until && h.snoozed_until > REF_STR);
}

// Port of habitDueStatus (js/habits.js), frozen at REFERENCE_DATE.
function habitStatus(h) {
  if (h.is_finished) return 'finished';
  if (h.is_draft) return 'draft';
  if (isSnoozed(h)) return 'snoozed';
  if (!h.next_due) return 'no-date';
  const diff = daysBetween(REF_STR, h.next_due);
  if (diff < 0) return 'overdue';
  if (diff === 0) return 'due-today';
  if (diff === 1) return 'due-tomorrow';
  if (diff <= 7) return 'due-soon';
  return 'on-track';
}

// The 3px status bar (style.css .habit-item.habit-status-*): colour,
// or 'dashed' for drafts; snoozed habits have no status bar (their
// 1px card border stands alone).
function statusBar(status) {
  switch (status) {
    case 'overdue': return RED;
    case 'due-today': case 'due-tomorrow': case 'due-soon': return YELLOW;
    case 'on-track': return GREEN;
    case 'no-date': case 'finished': return T.muted;
    case 'draft': return 'dashed';
    default: return null; // snoozed
  }
}

function statusOpacity(status) {
  switch (status) {
    case 'due-tomorrow': return 0.95;
    case 'due-soon': return 0.9;
    case 'on-track': return 0.85;
    case 'no-date': return 0.7;
    case 'snoozed': return 0.65;
    case 'draft': case 'finished': return 0.55;
    default: return 1;
  }
}

// The (hover-hidden) .habit-actions grid still sets the row height:
// button count for the painted state (demo mode: sharing on, no
// Drive adapter, so no paperclip). Rows of 3, except exactly 4
// buttons which the CSS wraps to 2 columns; the grid measures
// 77.4 for 3 rows and 49.4 for 2 (DM Sans), i.e. 28 per row − 6.6.
function actionsHeight(h, status) {
  if (PHONE) return 44;
  let n = 4; // history, copy-link, edit, delete
  if (h.is_draft) n += 1; // promote
  else {
    n += 1; // share / unshare / copy-to-personal
    if (status === 'snoozed') n += 1; // unsnooze
    else if (!h.is_finished && !h.is_auto) n += 2; // done + snooze
  }
  const cols = n === 4 ? 2 : 3;
  const rows = Math.ceil(n / cols);
  return rows * 28 - 6.6;
}

// Port of formatFrequency (js/habits.js) with the EN strings.
const DAY_LABELS = { Mon: 'Mon', Tue: 'Tue', Wed: 'Wed', Thu: 'Thu', Fri: 'Fri', Sat: 'Sat', Sun: 'Sun' };

function ordinalSuffix(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function formatFrequency(rule) {
  if (!rule) return '';
  if (!FREQ.isStructuredRule(rule)) return rule; // free-text: as-is
  if (rule.startsWith('every_N_days:')) {
    const n = parseInt(rule.split(':')[1], 10);
    return n === 1 ? 'Daily' : `Every ${n} days`;
  }
  if (rule.startsWith('every_N_weeks:')) {
    const parts = rule.split(':');
    const n = parseInt(parts[1], 10);
    const daysStr = parts[2] || '';
    if (!daysStr) return n === 1 ? 'Weekly' : `Every ${n} weeks`;
    const days = daysStr.split(',').map(d => DAY_LABELS[d] || d).join(', ');
    return n === 1 ? `Every ${days}` : `Every ${n} weeks on ${days}`;
  }
  if (rule.startsWith('every_N_months:')) {
    const parts = rule.split(':');
    const n = parseInt(parts[1], 10);
    if (!isNaN(parseInt(parts[2], 10))) {
      const dom = parseInt(parts[2], 10);
      return n === 1 ? `${ordinalSuffix(dom)} of each month` : `Every ${n} months on the ${ordinalSuffix(dom)}`;
    }
    if (parts[2] === 'first' || parts[2] === 'last') {
      const days = (parts[3] || '').split(',').map(d => DAY_LABELS[d] || d).join(', ');
      return n === 1 ? `${parts[2]} ${days} of each month` : `Every ${n} months on the ${parts[2]} ${days}`;
    }
    return rule;
  }
  if (rule.startsWith('yearly:')) {
    const [mm, dd] = rule.split(':')[1].split('-').map(Number);
    return `Every ${MONTHS_LONG[mm - 1]} ${dd}`;
  }
  return rule;
}

// Port of formatHabitRelative (js/habits.js), frozen at REFERENCE_DATE.
function relativeLabel(lastDoneStr) {
  const diff = daysBetween(lastDoneStr, REF_STR);
  if (diff <= 0) return 'today';
  if (diff === 1) return 'yesterday';
  if (diff < 7) return `${diff}d ago`;
  if (diff < 30) return `${Math.floor(diff / 7)}w ago`;
  return `${Math.floor(diff / 30)}mo ago`;
}

// The due presentation of formatHabitDue (js/habits.js):
// { icon, iconSize, text, color, weight, italic } or null icon.
function duePresentation(h, status) {
  if (status === 'finished') return { icon: 'flag', iconSize: 16, text: S.finished, color: T.muted, weight: 400, italic: false };
  if (status === 'draft') return { icon: 'file-text', iconSize: 16, text: S.draft, color: T.muted, weight: 400, italic: true };
  if (status === 'snoozed') return { icon: 'moon', iconSize: 16, text: `Snoozed until ${longDate(h.snoozed_until)}`, color: T.muted, weight: 400, italic: false };
  if (!h.next_due) return { icon: null, iconSize: 0, text: S.awaiting, color: T.muted, weight: 400, italic: true };
  const diff = daysBetween(REF_STR, h.next_due);
  if (status === 'overdue') return { icon: 'alert-triangle', iconSize: 14, text: `${S.overdue} (${shortDate(h.next_due)}, ${Math.abs(diff)}d ago)`, color: RED, weight: 600, italic: false };
  if (status === 'due-today') return { icon: 'bell', iconSize: 16, text: S.dueToday, color: YELLOW, weight: 500, italic: false };
  if (status === 'due-tomorrow') return { icon: 'calendar', iconSize: 16, text: `${S.tomorrow} (${shortDate(h.next_due)})`, color: YELLOW, weight: 500, italic: false };
  if (status === 'due-soon') return { icon: 'calendar', iconSize: 16, text: `${shortDate(h.next_due)} (in ${diff}d)`, color: YELLOW, weight: 400, italic: false };
  return { icon: 'circle-check', iconSize: 16, text: `${shortDate(h.next_due)} (in ${diff}d)`, color: GREEN, weight: 400, italic: false };
}

// ── Category tree (port of the demo seed's buildCatRows, js/main.js) ──
// Unique category strings in first-appearance order; 'A > B' paths
// become section chains; buckets take palette colours in creation
// order; sections are always #3b82f6; the protected empty-name row
// is the General bucket. Extra categories (rows with no habits, as
// the app also renders) come from the input's extra_categories.
function buildTree(habits, extraCategories) {
  const { palette, general } = loadCategoryPalette();
  const rows = [];
  let seq = 0;
  const mkRow = (name, kind, parent, color) => {
    const row = { id: 'cat-' + (seq++), name, kind, parent, color, children: [], items: [] };
    rows.push(row);
    if (parent) parent.children.push(row);
    return row;
  };
  const generalRow = mkRow('', 'bucket', null, general);
  const sharedRow = mkRow(SHARED_CATEGORY, 'bucket', null, SHARED_COLOR);
  const lookup = new Map([['', generalRow], [SHARED_CATEGORY, sharedRow]]);
  const pathRows = new Map();
  let paletteIdx = 0;
  const names = [...new Set([...habits.map(h => h.category), ...extraCategories].filter(Boolean))];
  for (const name of names) {
    if (lookup.has(name)) continue;
    const segments = name.split('>').map(s => s.trim()).filter(Boolean);
    if (segments.length <= 1) {
      lookup.set(name, mkRow(name, 'bucket', null, palette[paletteIdx++ % palette.length]));
      continue;
    }
    let parent = null, key = '';
    segments.forEach((seg, i) => {
      key = key ? `${key}>${seg}` : seg;
      const isLeaf = i === segments.length - 1;
      let row = pathRows.get(key);
      if (!row) {
        row = mkRow(seg, isLeaf ? 'bucket' : 'section', parent,
          isLeaf ? palette[paletteIdx++ % palette.length] : '#3b82f6');
        pathRows.set(key, row);
      }
      if (isLeaf) lookup.set(name, row);
      parent = row;
    });
  }
  // Sibling order is creation order (sort counters per parent in
  // buildCatRows); the Shared bucket is not part of the tree order —
  // renderHabits paints it first, outside the root level.
  for (const h of habits) {
    const leaf = h.shared_group ? sharedRow : (lookup.get(h.category) || generalRow);
    leaf.items.push(h);
  }
  // Default sort: next due ascending, no-date last (stable).
  for (const r of rows) {
    r.items.sort((a, b) => {
      if (!a.next_due && !b.next_due) return 0;
      if (!a.next_due) return 1;
      if (!b.next_due) return -1;
      return a.next_due < b.next_due ? -1 : a.next_due > b.next_due ? 1 : 0;
    });
  }
  const finish = node => {
    node.total = node.items.length + node.children.reduce((a, c) => a + finish(c).total, 0);
    node.overdue = node.items.filter(h => habitStatus(h) === 'overdue').length
      + node.children.reduce((a, c) => a + c.overdue, 0);
    return node;
  };
  const roots = rows.filter(r => !r.parent && r !== sharedRow);
  roots.forEach(finish);
  finish(sharedRow);
  return { roots, sharedRow };
}

function nodeColor(node) {
  return node.name === SHARED_CATEGORY ? SHARED_COLOR : node.color;
}

function nodeDisplayName(node) {
  if (node.name === SHARED_CATEGORY) return S.shared;
  if (node.name === '') return S.general;
  return node.name;
}

// ── Rich text: [label](url) segments (as in the TODOs replica) ──────
// Habit names go through renderMd in the app; the replica covers
// plain text and markdown links, the cases the name field produces.

function parseSegments(text) {
  const segs = [];
  const re = /\[([^\]]*)\]\(([^)]*)\)/g;
  let last = 0, m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) segs.push({ t: text.slice(last, m.index), link: false });
    segs.push({ t: m[1], link: isSafeUrl(m[2]) });
    last = m.index + m[0].length;
  }
  if (last < text.length) segs.push({ t: text.slice(last), link: false });
  return segs.length ? segs : [{ t: '', link: false }];
}

function wrapSegments(segs, maxWidth, px, weight) {
  const words = [];
  for (const seg of segs) {
    for (const p of seg.t.split(/(\s+)/)) {
      if (p === '') continue;
      words.push({ t: p, link: seg.link, space: /^\s+$/.test(p) });
    }
  }
  const lines = [];
  let line = [], lineW = 0;
  const pushLine = () => { while (line.length && line[line.length - 1].space) line.pop(); if (line.length) lines.push(line); line = []; lineW = 0; };
  for (const w of words) {
    const ww = textWidth(w.t, px, weight);
    if (!w.space && lineW + ww > maxWidth && line.length) pushLine();
    if (w.space && line.length === 0) continue;
    line.push(w); lineW += ww;
  }
  pushLine();
  return lines.length ? lines : [[]];
}

// Name lines: '\n' breaks lines (white-space: pre-wrap), each
// paragraph then wraps at the info width.
function nameLines(name, maxWidth) {
  const lines = [];
  for (const para of String(name).split('\n')) {
    for (const l of wrapSegments(parseSegments(para), maxWidth, G.nameSize, 600)) lines.push(l);
  }
  return lines.length ? lines : [[]];
}

function paintSegmentsLine(out, x, yBase, line, { size, weight = 400, fill = T.text } = {}) {
  let cx = x;
  for (const w of line) {
    out.push(textEl(cx, yBase, w.t, { size, weight, fill: w.link ? T.accent : fill }));
    cx += textWidth(w.t, size, weight);
  }
  return cx;
}

function wrapPlain(text, maxWidth, px, weight) {
  return wrapSegments([{ t: text, link: false }], maxWidth, px, weight)
    .map(line => line.map(w => w.t).join(''));
}

// ── Item geometry + paint ────────────────────────────────────────────

function chipWidth(a) {
  // Live anatomy: border 2 + padding 8 + paperclip 12 + gap 3 +
  // name + gap 3 + size + gap 2 + remove button 16.
  return 46 + textWidth(a.name, 12, 400) + textWidth(formatFileSize(a.size), 12, 400);
}

function chipRowsFor(habit, contentW) {
  if (habit.masked || !habit.attachments.length) return 0; // filenames leak
  let rows = 1, rowW = 0;
  for (const a of habit.attachments) {
    const w = chipWidth(a);
    if (rowW > 0 && rowW + 4 + w > contentW) { rows++; rowW = w; }
    else rowW += (rowW ? 4 : 0) + w;
  }
  return rows;
}

// The meta row's spans, in render order (js/habits.js renderHabitItem):
// due, auto badge, ends, last done. Widths from DM Sans metrics;
// heights are the measured line boxes.
function metaSpans(h, status) {
  const due = duePresentation(h, status);
  // Span line boxes measured with DM Sans: due 17 (16 when overdue —
  // the 14px alert icon sets a shorter box), badge 16, ends 16,
  // last-done 17. A meta line is as tall as its tallest span.
  const spans = [{
    kind: 'due', ...due,
    w: (due.icon ? due.iconSize + 3 : 0) + textWidth(due.text, 12, due.weight),
    h: status === 'overdue' ? 16 : 17,
  }];
  if (h.is_auto && !h.is_finished) {
    spans.push({ kind: 'badge', text: S.auto, w: 7 + 12 + 3 + textWidth(S.auto, 10.88, 600) + 7, h: 16 });
  }
  if (!h.is_finished && !h.is_draft && h.end_date) {
    const text = `Ends ${longDate(h.end_date)}`;
    spans.push({ kind: 'ends', text, w: textWidth(text, 12, 400), h: 16 });
  }
  if (!h.is_draft) {
    const text = h.lastDone ? `${S.lastDone}: ${shortDate(h.lastDone)} (${relativeLabel(h.lastDone)})` : S.neverDone;
    spans.push({ kind: 'last', text, w: textWidth(text, 12, 400), h: 17 });
  }
  return spans;
}

function metaLayout(h, status, contentW) {
  const spans = metaSpans(h, status);
  const lines = [];
  let line = [], lineW = 0;
  for (const s of spans) {
    if (line.length && lineW + G.metaGap + s.w > contentW) { lines.push(line); line = []; lineW = 0; }
    lineW += (line.length ? G.metaGap : 0) + s.w;
    line.push(s);
  }
  if (line.length) lines.push(line);
  const height = lines.reduce((a, l) => a + Math.max(...l.map(s => s.h)), 0) + G.metaGap * (lines.length - 1);
  return { lines, height };
}

function itemBlock(h, itemW) {
  const status = habitStatus(h);
  const bar = statusBar(status);
  const borderLeft = bar ? 3 : 1;
  const contentW = itemW - borderLeft - 1 - G.itemPadX * 2;
  const infoW = contentW - 10; // .habit-row gap; the actions grid is 0 wide at rest
  const names = h.masked ? [null] : nameLines(h.name, infoW);
  // A structured rule is schedule and stays; a free-text one is the
  // user's own words, so it masks with the name (habitFrequencyHtml).
  const freqMasked = !!(h.masked && h.frequency_rule && !FREQ.isStructuredRule(h.frequency_rule));
  const freqText = formatFrequency(h.frequency_rule);
  const freqs = freqMasked ? [null] : (freqText ? wrapPlain(freqText, infoW, G.freqSize, 400) : []);
  const infoH = names.length * G.nameLine + 2 + freqs.length * G.freqLine;
  const rowH = Math.max(infoH, actionsHeight(h, status));
  const chipRows = chipRowsFor(h, contentW);
  const meta = metaLayout(h, status, contentW);
  let height = 1 + G.itemPadY + rowH + G.metaMargin + meta.height + G.itemPadY + 1;
  if (h.shared_group) height += G.badgeH + G.badgeGap;
  if (chipRows) height += G.metaMargin + chipRows * G.attachChipH + (chipRows - 1) * 4;
  return { status, bar, borderLeft, contentW, infoW, names, freqs, infoH, rowH, chipRows, meta, height };
}

function measureItem(h, itemW) {
  return itemBlock(h, itemW).height;
}

function paintItem(out, h, x, y, w) {
  const b = itemBlock(h, w);
  const opacity = statusOpacity(b.status);
  const g = [];
  g.push(pathEl(roundRectPath(x, y, w, b.height, 8, 8, 8, 8), T.surface));
  g.push(pathEl(roundRectPath(x, y, w, b.height, 8, 8, 8, 8), 'none', `stroke="${T.border}"`));
  if (b.bar) {
    const clipId = `hclip-${String(r1(x)).replace('.', '_')}-${String(r1(y)).replace('.', '_')}`;
    g.push(`<clipPath id="${clipId}"><path d="${roundRectPath(x, y, w, b.height, 8, 8, 8, 8)}"/></clipPath>`);
    if (b.bar === 'dashed') {
      g.push(`<g clip-path="url(#${clipId})"><path d="M ${r1(x + 1.5)} ${r1(y)} V ${r1(y + b.height)}" stroke="${T.muted}" stroke-width="3" stroke-dasharray="5 4" fill="none"/></g>`);
    } else {
      g.push(`<g clip-path="url(#${clipId})">${rect(x, y, 3, b.height, b.bar)}</g>`);
    }
  }
  const contentX = x + b.borderLeft + G.itemPadX;
  let cy = y + 1 + G.itemPadY;
  if (h.shared_group) {
    const label = h.masked ? '' : h.shared_group; // badge stays, group name goes
    const bw = 8 + 12 + 4 + textWidth(label, 10.88, 400) + 8;
    g.push(pathEl(roundRectPath(contentX, cy, bw, G.badgeH, 4, 4, 4, 4), mixSrgb(T.accent, T.surface, 12), `stroke="${mixSrgb(T.accent, T.surface, 25)}"`));
    g.push(iconSvg('users', 12, LC['users'], contentX + 8, cy + (G.badgeH - 12) / 2));
    g.push(textEl(contentX + 24, baseline(cy, G.badgeH, 10.88), label, { size: 10.88, fill: T.accent }));
    cy += G.badgeH + G.badgeGap;
  }
  // Info block, vertically centred in the row (the hidden actions
  // grid usually sets the row height).
  const infoTop = cy + (b.rowH - b.infoH) / 2;
  b.names.forEach((line, li) => {
    if (line === null) paintMaskedLabel(g, contentX, infoTop, G.nameLine, { size: G.nameSize, weight: 600, fill: T.text });
    else paintSegmentsLine(g, contentX, baseline(infoTop + li * G.nameLine, G.nameLine, G.nameSize), line, { size: G.nameSize, weight: 600 });
  });
  const freqTop = infoTop + b.names.length * G.nameLine + 2;
  b.freqs.forEach((line, li) => {
    if (line === null) paintPrivacyMask(g, contentX, baseline(freqTop, G.freqLine, G.freqSize), { size: G.freqSize, fill: T.muted });
    else g.push(textEl(contentX, baseline(freqTop + li * G.freqLine, G.freqLine, G.freqSize), line, { size: G.freqSize, fill: T.muted, italic: true }));
  });
  let below = cy + b.rowH;
  if (b.chipRows) {
    let cx = contentX, rowY = below + G.metaMargin;
    for (const a of h.attachments) {
      const cw = chipWidth(a);
      if (cx > contentX && cx - contentX + cw > b.contentW) { cx = contentX; rowY += G.attachChipH + 4; }
      g.push(pathEl(roundRectPath(cx, rowY, cw, G.attachChipH, 6, 6, 6, 6), T.surface2, `stroke="${T.border}"`));
      g.push(iconSvg('paperclip', 12, LC['paperclip'], cx + 5, rowY + (G.attachChipH - 12) / 2));
      const nameX = cx + 5 + 12 + 3;
      g.push(textEl(nameX, baseline(rowY, G.attachChipH, 12), a.name, { size: 12, fill: T.accent }));
      g.push(textEl(nameX + textWidth(a.name, 12, 400) + 3, baseline(rowY, G.attachChipH, 12), formatFileSize(a.size), { size: 12, fill: T.muted }));
      g.push(iconSvg('x', 12, T.muted, cx + cw - 19, rowY + (G.attachChipH - 12) / 2));
      cx += cw + 4;
    }
    below = rowY + G.attachChipH;
  }
  // Meta row: spans flow left to right with a 12px gap, wrapping.
  let lineY = below + G.metaMargin;
  for (const line of b.meta.lines) {
    const lineH = Math.max(...line.map(s => s.h));
    let mx = contentX;
    for (const s of line) {
      const spanTop = lineY + (lineH - s.h) / 2;
      if (s.kind === 'due') {
        if (s.icon) g.push(iconSvg(s.icon, s.iconSize, s.color, mx, spanTop + (s.h - s.iconSize) / 2));
        g.push(textEl(mx + (s.icon ? s.iconSize + 3 : 0), baseline(spanTop, s.h, 12), s.text, { size: 12, weight: s.weight, fill: s.color, italic: s.italic }));
      } else if (s.kind === 'badge') {
        g.push(pathEl(roundRectPath(mx, spanTop, s.w, s.h, 7.5, 7.5, 7.5, 7.5), mixSrgb(T.accent, T.surface, 12)));
        g.push(iconSvg('zap', 12, T.accent, mx + 7, spanTop + (s.h - 12) / 2));
        g.push(textEl(mx + 7 + 12 + 3, baseline(spanTop, s.h, 10.88), s.text, { size: 10.88, weight: 600, fill: T.accent }));
      } else if (s.kind === 'ends') {
        g.push(textEl(mx, baseline(spanTop, s.h, 12), s.text, { size: 12, fill: T.muted }));
      } else { // last done, with its dashed underline
        g.push(textEl(mx, baseline(spanTop, s.h, 12), s.text, { size: 12, fill: T.muted }));
        g.push(`<path d="M ${r1(mx)} ${r1(spanTop + s.h - 0.5)} H ${r1(mx + s.w)}" stroke="${T.border}" stroke-width="1" stroke-dasharray="3 2" fill="none"/>`);
      }
      mx += s.w + G.metaGap;
    }
    lineY += lineH + G.metaGap;
  }
  if (opacity < 1) out.push(`<g opacity="${opacity}">`, ...g, '</g>');
  else out.push(...g);
  return b.height;
}

// ── Chips (nav + section) ────────────────────────────────────────────
// .category-nav-btn: colour-mix background 12% over surface, text
// colour-mix 80% colour / 20% text. Habit chips carry counts.

function measureChip(label, count) {
  const text = count === null || count === undefined ? label : `${label} (${count})`;
  return 8 + textWidth(text, G.chipFont, 600) + 8;
}

function paintChip(out, x, y, label, count, color) {
  const w = measureChip(label, count);
  const text = count === null || count === undefined ? label : `${label} (${count})`;
  out.push(pathEl(roundRectPath(x, y, w, G.chipH, 12, 12, 12, 12), mixSrgb(color, T.surface, 12)));
  out.push(textEl(x + 8, baseline(y, G.chipH, G.chipFont), text, { size: G.chipFont, weight: 600, fill: mixSrgb(color, T.text, 80) }));
  return w;
}

// A centred row of chips; returns its height.
function paintChipRow(out, chips, cx, cy, containerW) {
  const widths = chips.map(c => measureChip(c.label, c.count));
  const total = widths.reduce((a, b) => a + b, 0) + (chips.length - 1) * 5;
  let x = cx + (containerW - total) / 2;
  chips.forEach((c, i) => { x += paintChip(out, x, cy, c.label, c.count, c.color) + 5; });
  return G.chipH;
}

// ── Measure + paint: buckets and sections ────────────────────────────

function itemsAreaH(node, itemW) {
  if (node.items.length === 0) return 31; // .empty-msg box: padding 8 + line 15 + padding 8
  return node.items.reduce((a, h) => a + measureItem(h, itemW), 0) + G.itemGap * (node.items.length - 1);
}

function measureBucket(node, w) {
  const itemW = w - 2 - G.listPadX * 2;
  return G.listTopOff + G.listPadTop + itemsAreaH(node, itemW) + G.listPadBottom + 1;
}

function paintBucket(out, node, x, y, w, stretchH) {
  const color = nodeColor(node);
  const on = onColorFor(color);
  const h = Math.min(stretchH || measureBucket(node, w), G.cardCap); // stretch stops at the card cap
  const name = nodeDisplayName(node);
  const isShared = node.name === SHARED_CATEGORY;
  out.push(pathEl(roundRectPath(x, y, w, h, G.cardRadius, G.cardRadius, G.cardRadius, G.cardRadius), mixSrgb(color, T.surface, 6), `stroke="${T.border}"`));
  out.push(pathEl(roundRectPath(x + 1, y + 1, w - 2, G.cardHeaderH, 10, 10, 0, 0), color));
  // Header: the shared deck prefixes a users icon (renderHabitCategoryCard).
  let nameX = x + 17;
  if (isShared) {
    out.push(iconSvg('users', 16, on, nameX, y + 14 + (20 - 16) / 2));
    nameX += 16 + 6;
  }
  out.push(textEl(nameX, baseline(y + 14, 20, 15.2), name, { size: 15.2, weight: 600, fill: on }));
  // Stats: "N habit(s)", plus a red "· K overdue" when any are.
  const statsBase = `${node.total} habit${node.total !== 1 ? 's' : ''}`;
  out.push(textEl(x + 17, baseline(y + 36, 16, 12), statsBase, { size: 12, fill: on, opacity: 0.75 }));
  if (node.overdue > 0) {
    const mid = ' · ';
    const midX = x + 17 + textWidth(statsBase, 12, 400);
    out.push(textEl(midX, baseline(y + 36, 16, 12), mid, { size: 12, fill: on, opacity: 0.75 }));
    out.push(textEl(midX + textWidth(mid, 12, 400), baseline(y + 36, 16, 12), `${node.overdue} ${S.overdue.toLowerCase()}`, { size: 12, fill: RED, opacity: 0.75 }));
  }
  // Quick-add row: input + add / share buttons (no share on the
  // shared deck itself — the app omits the whole row there).
  if (PHONE) {
    // Touch shows two management actions plus the kebab for extras.
    const acts = isShared || (node.name === '' && node.total === 0) ? [['link', 14]]
      : node.name === '' ? [['share', 14], ['link', 14]]
        : [['share', 14], ['pencil', 14], ['more-vertical', 16]];
    paintHeaderActions(out, acts, x + w - 17, y + 24.5, on);
  }
  if (!isShared) {
    const inputX = x + 1 + G.quickPadX, inputW = w - 2 - G.quickPadX * 2 - G.quickBtn * 2 - 6 * 2;
    const inputY = y + 67;
    out.push(pathEl(roundRectPath(inputX, inputY, inputW, G.quickInputH, 6, 6, 6, 6), T.bg, `stroke="${T.border}"`));
    out.push(textEl(inputX + 12, baseline(inputY, G.quickInputH, 13.44), S.addHabit, { size: 13.44, fill: T.muted }));
    const btnY = y + 69.8 + (PHONE ? 1 : 0);
    [['plus', LC['plus']], ['share', LC['share']]].forEach(([icon, col], i) => {
      const bx = inputX + inputW + 6 + i * (G.quickBtn + 6);
      out.push(pathEl(roundRectPath(bx, btnY, G.quickBtn, G.quickBtn, 6, 6, 6, 6), T.surface, `stroke="${T.border}"`));
      out.push(iconSvg(icon, 16, col, bx + (G.quickBtn - 16) / 2, btnY + (G.quickBtn - 16) / 2));
    });
  }
  // Items.
  const itemX = x + 1 + G.listPadX, itemW = w - 2 - G.listPadX * 2;
  let iy = y + G.listTopOff + G.listPadTop;
  if (node.items.length === 0) {
    out.push(textEl(x + w / 2, baseline(iy + 8, 15, 13.12), S.noHabits, { size: 13.12, fill: T.muted, anchor: 'middle', italic: true }));
  } else {
    node.items.forEach((habit, i) => {
      iy += paintItem(out, habit, itemX, iy, itemW) + (i < node.items.length - 1 ? G.itemGap : 0);
    });
  }
  return h;
}

function sectionChromeH(node) {
  let h = G.sectionBorder + G.sectionHeaderH + G.sectionGap;
  if (node.children.length > 1) h += G.chipH + G.sectionGap;
  return h;
}

function measureSection(node, w, engine) {
  const innerW = w - (G.sectionBorder + G.sectionPadX) * 2;
  let levelH;
  if (node.children.length === 0) {
    levelH = 8 + 18.4 + 8; // .empty-msg
  } else {
    levelH = layoutLevelPx(node.children, innerW, node.spanCols || 1, engine).height;
  }
  return sectionChromeH(node) + levelH + G.sectionPad + G.sectionBorder;
}

function paintSection(out, node, x, y, w, stretchH, engine) {
  const color = nodeColor(node);
  const on = onColorFor(color);
  const h = stretchH || measureSection(node, w, engine);
  // The 5px border is filled geometry, not a stroke (see Lists).
  out.push(pathEl(roundRectPath(x, y, w, h, G.cardRadius, G.cardRadius, G.cardRadius, G.cardRadius), color));
  out.push(pathEl(roundRectPath(x + G.sectionBorder, y + G.sectionBorder, w - G.sectionBorder * 2, h - G.sectionBorder * 2, 6, 6, 6, 6), mixSrgb(color, T.surface, 6)));
  const hx = x + G.sectionBorder, hw = w - G.sectionBorder * 2;
  out.push(pathEl(roundRectPath(hx, y + G.sectionBorder, hw, G.sectionHeaderH, 6, 6, 0, 0), color));
  out.push(iconSvg('folder', 16, on, hx + 14, y + G.sectionBorder + (G.sectionHeaderH - 16) / 2));
  const nameX = hx + 14 + 16 + 6;
  out.push(textEl(nameX, baseline(y + G.sectionBorder, G.sectionHeaderH, 16), node.name, { size: 16, weight: 700, fill: on }));
  const stats = `${node.total} habit${node.total !== 1 ? 's' : ''}`;
  out.push(textEl(nameX + textWidth(node.name, 16, 700) + 8, baseline(y + G.sectionBorder, G.sectionHeaderH, 12), stats, { size: 12, fill: on, opacity: 0.75 }));
  if (PHONE) paintHeaderActions(out, [['folder-plus', 14], ['pencil', 14], ['more-vertical', 16]], hx + hw - 14, y + G.sectionBorder + 20.5, on);
  let cy = y + G.sectionBorder + G.sectionHeaderH + G.sectionGap;
  const innerX = x + G.sectionBorder + G.sectionPadX;
  const innerW = w - (G.sectionBorder + G.sectionPadX) * 2;
  if (node.children.length > 1) {
    paintChipRow(out, node.children.map(c => ({ label: nodeDisplayName(c), count: c.total, color: nodeColor(c) })), innerX, cy, innerW);
    cy += G.chipH + G.sectionGap;
  }
  if (node.children.length === 0) {
    out.push(textEl(x + w / 2, baseline(cy + 8, 18.4, 13.12), S.sectionEmpty, { size: 13.12, fill: T.muted, anchor: 'middle', italic: true }));
  } else {
    layoutLevelPx(node.children, innerW, node.spanCols || 1, engine, (child, cx, cyy, cw, stretch) => {
      paintNode(out, child, cx, cyy, cw, stretch, engine);
    }, innerX, cy, true);
  }
  return h;
}

function measureNode(node, w, engine) {
  return node.kind === 'section' ? measureSection(node, w, engine) : measureBucket(node, w);
}

function paintNode(out, node, x, y, w, stretchH, engine) {
  return node.kind === 'section' ? paintSection(out, node, x, y, w, stretchH, engine) : paintBucket(out, node, x, y, w, stretchH);
}

// Lay out one level with the app's algorithm (same as the Lists/TODOs replicas).
function layoutLevelPx(nodes, W, cap, engine, paint, ox = 0, oy = 0, stretchRows = false, isRoot = false) {
  const abstract = nodes.map(n => ({ id: n.id, kind: n.kind, children: n.children }));
  const lay = engine.layoutLevel(abstract, Math.max(1, cap));
  const m = Math.max(1, lay.maxBlocks);
  const gap = G.gridGap;
  let colW, gridW;
  if (m <= 1 && isRoot) { colW = W; gridW = W; }
  else { colW = Math.min(G.gridMax, (W - (m - 1) * gap) / m); gridW = m * colW + (m - 1) * gap; }
  const startX = ox + (W - gridW) / 2;
  const rows = [];
  let row = [], rowWidth = 0;
  lay.placements.forEach((p, i) => {
    if (row.length && p.cols > cap - rowWidth) { rows.push(row); row = []; rowWidth = 0; }
    row.push({ node: nodes[i], cols: p.cols });
    rowWidth += p.cols;
    nodes[i].spanCols = p.cols;
  });
  if (row.length) rows.push(row);
  let y = oy, totalH = 0;
  rows.forEach((r) => {
    let cx = startX;
    const widths = r.map(({ cols }) => cols * colW + (cols - 1) * gap);
    const heights = r.map(({ node }, i) => measureNode(node, widths[i], engine));
    const rowH = Math.max(...heights);
    if (paint) {
      r.forEach(({ node }, i) => {
        paint(node, cx, y, widths[i], stretchRows ? rowH : heights[i]);
        cx += widths[i] + gap;
      });
    }
    y += rowH + gap;
    totalH = y - gap - oy;
  });
  return { height: totalH, colW, maxBlocks: m };
}

// ── Habits toolbar (filters left, ghost buttons right) + nav chips ──

function paintHabitsToolbar(out, ty, roots) {
  const W = G.canvasW;
  if (PHONE) {
    // Phone toolbar (86px): the filter pills on one line (36px),
    // the sort select under them at the left; the right cluster
    // wraps — three buttons on the first row, search under them.
    const fy = ty + 8, fh = 36;
    let px = 6;
    [[S.all, true], [S.overdue, false], [S.today, false], [S.tomorrow, false]].forEach(([label, active]) => {
      // Phone filter buttons carry a 60.3px minimum width.
      const w = Math.max(60.3, 10 + textWidth(label, 13.12, active ? 600 : 500));
      if (active) out.push(pathEl(roundRectPath(px, fy, w, fh, 18, 18, 18, 18), mixSrgb(T.accent, T.bg, 10)));
      out.push(textEl(px + 5, baseline(fy, fh, 13.12), label, { size: 13.12, weight: active ? 600 : 500, fill: active ? T.accent : T.filterText }));
      px += w + 4;
    });
    const selY = fy + 36;
    const selW = 10 + textWidth(S.nextDue, 13.12, 500) + 35;
    out.push(textEl(6 + 10, baseline(selY, fh, 13.12), S.nextDue, { size: 13.12, weight: 500, fill: T.muted }));
    out.push(`<path d="M ${r1(6 + selW - 18)} ${r1(selY + fh / 2 - 3)} H ${r1(6 + selW - 10)} L ${r1(6 + selW - 14)} ${r1(selY + fh / 2 + 3.4)} Z" fill="${escAttr(T.muted)}"/>`);
    const searchX = W - 6 - 34, catX = searchX - 2 - 34, importX = catX - 2 - 34, addX = importX - 2 - 34;
    out.push(iconSvg('plus', 16, T.text, addX + 9, ty + 8 + 9));
    out.push(iconSvg('upload', 16, T.text, importX + 9, ty + 8 + 9));
    out.push(iconSvg('folder-plus', 16, LC['folder-plus'], catX + 9, ty + 8 + 9));
    out.push(iconSvg('search', 16, LC['search'], searchX + 9, ty + 44 + 9));
    const chips = roots.map(n => ({ label: nodeDisplayName(n), count: n.total, color: nodeColor(n) }));
    const widths = chips.map(c => measureChip(c.label, c.count));
    const rows = [];
    let row = [], rowW = 0;
    chips.forEach((c, i) => {
      if (row.length && rowW + 5 + widths[i] > W - 32) { rows.push(row); row = []; rowW = 0; }
      row.push(i); rowW += (rowW ? 5 : 0) + widths[i];
    });
    if (row.length) rows.push(row);
    let cy = ty + 86 + 8;
    for (const r of rows) {
      const total = r.reduce((a, i) => a + widths[i], 0) + (r.length - 1) * 5;
      let x = (W - total) / 2;
      for (const i of r) x += paintChip(out, x, cy, chips[i].label, chips[i].count, chips[i].color) + 5;
      cy += 28;
    }
    return ty + 86 + 8 + rows.length * 23 + (rows.length - 1) * 5;
  }
  const fy = ty + 4;
  // Filter pills: All (active: accent text on the accent-dim wash),
  // Overdue, Today, Tomorrow (filter-text, transparent at rest).
  let px = 16;
  [[S.all, true], [S.overdue, false], [S.today, false], [S.tomorrow, false]].forEach(([label, active]) => {
    const w = 10 + textWidth(label, 13.12, active ? 600 : 500);
    if (active) out.push(pathEl(roundRectPath(px, fy, w, G.filterH, 14, 14, 14, 14), mixSrgb(T.accent, T.bg, 10)));
    out.push(textEl(px + 5, baseline(fy, G.filterH, 13.12), label, { size: 13.12, weight: active ? 600 : 500, fill: active ? T.accent : T.filterText }));
    px += w + 4;
  });
  // Sort select (native <select> at rest: label + chevron zone).
  const selW = 10 + textWidth(S.nextDue, 13.12, 500) + 35;
  out.push(textEl(px + 10, baseline(fy, G.filterH, 13.12), S.nextDue, { size: 13.12, weight: 500, fill: T.muted }));
  out.push(`<path d="M ${r1(px + selW - 18)} ${r1(fy + G.filterH / 2 - 3)} H ${r1(px + selW - 10)} L ${r1(px + selW - 14)} ${r1(fy + G.filterH / 2 + 3.4)} Z" fill="${escAttr(T.muted)}"/>`);
  // Right ghost buttons: add habit / import / add category / search.
  const searchX = W - 16 - 34, catX = searchX - 2 - 34, importX = catX - 2 - 34, addX = importX - 2 - 34;
  out.push(iconSvg('plus', 16, T.text, addX + 9, ty + 4 + 9));
  out.push(iconSvg('upload', 16, T.text, importX + 9, ty + 4 + 9));
  out.push(iconSvg('folder-plus', 16, LC['folder-plus'], catX + 9, ty + 4 + 9));
  out.push(iconSvg('search', 16, LC['search'], searchX + 9, ty + 4 + 9));
  // Nav chips: root level only, tree order, with counts.
  const ny = ty + CHROME.toolbarH;
  paintChipRow(out, roots.map(n => ({ label: nodeDisplayName(n), count: n.total, color: nodeColor(n) })), 0, ny + 8, W);
  return ny + G.navRowH;
}

// ── Top-level render ─────────────────────────────────────────────────

function renderHabitsSvg(data, opts = {}) {
  const { mode, width, phone, height: viewH, scroll, scrollWindow } = viewOpts(opts);
  PHONE = phone;
  Object.assign(G, phone ? G_PHONE : G_DESKTOP);
  G.canvasW = width;
  const { habits, extraCategories } = normalizeData(data);
  const { roots, sharedRow } = buildTree(habits, extraCategories);
  // renderHabits paints the Shared deck first, outside the root level.
  const top = sharedRow.items.length ? [sharedRow, ...roots] : roots;
  const engine = loadLayoutEngine();
  const out = [];
  // The shell's banner + header are captured separately from the
  // toolbar: in the app only the header is sticky, the toolbar
  // scrolls with the page (it matters for the --scroll variant).
  const chromeLines = [], toolbarLines = [];
  const contentTop = paintChromeShell(chromeLines, 'habits', (o, ty) => paintHabitsToolbar(toolbarLines, ty, top), { mode, width });
  const gridX = G.mainPad, gridW = G.canvasW - G.mainPad * 2;
  const gridY = contentTop + G.mainPadY;
  const cap = Math.max(1, Math.floor((gridW + G.gridGap) / (G.gridMin + G.gridGap)));
  const gridH = layoutLevelPx(top, gridW, cap, engine, (node, cx, cy, cw, stretch) => {
    paintNode(out, node, cx, cy, cw, stretch, engine);
  }, gridX, gridY, true, true).height;
  const contentBottom = gridY + gridH + G.mainPadY;
  const footerOpts = {
    mode, width, year: 2026,
    stats: [
      { icon: 'repeat', text: `Habits: ${habits.length}` },
      { icon: 'alert-triangle', text: `Overdue: ${habits.filter(h => habitStatus(h) === 'overdue').length}` },
    ],
  };
  paintFooter(out, contentBottom, footerOpts);
  const totalH = contentBottom + footerHeight(footerOpts);
  const bg = [];
  paintBackground(bg, G.canvasW, totalH);
  // Scrolling variant: the page body scrolls inside a viewport of
  // the requested height; the chrome shell is repainted after the
  // clipped group so the header stays pinned (see svg-kit).
  const travel = totalH - viewH;
  const scrolling = scroll && travel > 0;
  const canvasH = scrolling ? viewH : totalH;
  const head = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${G.canvasW} ${r1(canvasH)}" width="${G.canvasW}" height="${r1(canvasH)}" font-family="${escAttr(T.font)}">`,
    `<title>DeLaClaw — Habits</title>`,
    `<desc>Vector replica of the DeLaClaw Habits tab, generated by scripts/generate-habits-svg.js from the demo dataset. Not a screenshot.</desc>`,
    `<style>${FONT_FACE_CSS}</style>`,
  ];
  const svg = (scrolling
    ? [...head, scrollClipDef(G.canvasW, viewH), '<g clip-path="url(#scrollClip)"><g>', scrollAnimEl(travel, scrollWindow), ...bg, ...toolbarLines, ...out, '</g></g>', ...chromeLines, '</svg>', '']
    : [...head, ...bg, ...chromeLines, ...toolbarLines, ...out, '</svg>', '']
  ).join('\n');
  return phone && opts.frame !== false ? phoneFrame(svg) : svg;
}

// ── CLI ──────────────────────────────────────────────────────────────

function main(argv) {
  const cli = parseCli(argv.slice(2), ['dataset', 'out', 'mode', 'width', 'height'], ['scroll'], fail);
  const dataset = cli.dataset ?? 'generic';
  const mode = cli.mode ?? 'gdrive';
  const width = cli.width !== undefined ? Number(cli.width) : 1440;
  const height = cli.height !== undefined ? Number(cli.height) : 900;
  const scroll = cli.scroll === true;
  let outPath = cli.out !== undefined ? path.resolve(cli.out) : path.join(ROOT, 'screenshots', 'habits.svg');
  if (scroll && cli.out === undefined) outPath = path.join(ROOT, 'screenshots', 'habits-scroll.svg');
  if (!(width > 0) || !(height > 0)) fail('width and height must be positive');
  let data;
  if (dataset === 'generic') {
    data = extractDemoHabits();
  } else if (dataset === 'showcase') {
    data = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'habits-svg-showcase.json'), 'utf8'));
  } else {
    fail('unknown dataset "' + dataset + '"');
  }
  if (!['demo', 'gdrive', 'local'].includes(mode)) fail('unknown mode "' + mode + '"');
  const svg = renderHabitsSvg(data, { mode, width, height, scroll });
  fs.writeFileSync(outPath, svg);
  console.log(`generate-habits-svg: wrote ${path.relative(ROOT, outPath)} (${svg.length} bytes)`);
}

if (require.main === module) main(process.argv);

module.exports = { renderHabitsSvg, extractDemoHabits, normalizeData, buildTree, formatFrequency, habitStatus, duePresentation, itemBlock, metaLayout, GEOMETRY: G, STRINGS: S, REFERENCE_DATE, FONT_SUBSET, FONT_WOFF2_B64 };
