#!/usr/bin/env node
// ===================================================================
// generate-calendar-svg.js — render the DeLaClaw CALENDAR tab (month
// view) as a static SVG (screenshots/calendar.svg) from the demo
// dataset, in the style of the real app in the light theme. The
// canvas size is an input (--width/--height, default 1440×900 — a
// 15-inch screen) and the grid re-flows with it, as in the app.
//
// The Calendar tab is full-width (no centred container): a toolbar
// (prev / Today / next, the month+year label segments, view and
// funnel-filter buttons, add + search on the right), the weekday
// header and the month grid. This generator ports renderMonthView +
// collectRangeEvents + dayCellHTML (js/calendar.js); the collection
// is the same port the TODAY replica uses for its strip, run over
// the month range with the funnel at its defaults (all types on, no
// search). The demo dataset is the seed's own: getDemoData('en')
// from js/demo-data.js, evaluated whole with its imports supplied
// from the app's pure modules, themselves evaluated from source —
// js/calendar-pure.js (month grid, habit occurrence expansion, event
// placement), js/frequency-rule.js (the frequency engine),
// js/scene-parse.js (text chunking for the seed's sample texts).
//
// Everything is frozen at REFERENCE_DATE (Mon 7 Dec 2026, noon): the
// grid shows December 2026, "today" is the 7th (accent day number,
// overdue items mirror onto it), and habit expansion anchors there.
// The viewer timezone for event placement is Europe/London.
//
// Chip fitting: month rows share the available height equally
// (floored at 92px, below which the page scrolls), and the app's
// fitCalendarChips turns what does not fit into a "+N" counter via
// fitChipCount in calendar-pure.js — evaluated here from source, so
// the replica's cutoff is the app's, counter included, and shown + N
// is the day's total. A month at an ordinary height therefore fits
// its canvas and the --scroll variant has nowhere to travel. The
// Welcome strip is different — nothing un-hides its chips there, so
// it keeps the 3 + counter state (see generate-today-svg.js).
//
// A birthday with an avatar_url shows a round photo in the app; a
// static SVG cannot embed it, so the chip paints a pink disc with
// the initial instead (the demo birthdays have no avatars).
//
// Privacy masking follows collectRangeEvents: a hidden row's title
// is emptied at collection, so no paint site can leak it, and a
// masked birthday loses its avatar with its name. A masked chip
// keeps its colour and a timed event's start time, but carries no
// eye — in the app the whole cell opens the day panel, and the eye
// lives there.
//
// Layout constants were measured on the live demo page with the real
// DM Sans (see the other generators for the injection recipe).
//
// Usage:
//   node scripts/generate-calendar-svg.js
//   node scripts/generate-calendar-svg.js --dataset showcase --out /tmp/x.svg
// ===================================================================
'use strict';

const fs = require('fs');
const path = require('path');

const kit = require('./svg-kit.js');
const {
  escXml, mixSrgb, oklchToHex,
  textWidth,
  loadLucideColors, iconSvg,
  THEME: T, FONT_SUBSET, FONT_WOFF2_B64, fontFaceCss,
  textEl, baseline, roundRectPath, pathEl, makePrivacy, paintPrivacyMask,
  CAL_CHIP_GAP, calChipLeadReservedWidth, calChipTrailingReservedWidth, paintCalChipArrow, paintCalChipLead, calChipTitleBoxWidth,
  paintBackground, paintChromeShell, paintFooter, FOOTER_H, viewOpts,
  chromeHeights, footerHeight, scrollClipDef, scrollAnimEl,
  evalModule, makeFrozenDate, parseCli, phoneFrame,
} = kit;

const REPO = path.join(__dirname, '..');
const VIEWER_TZ = 'Europe/London';

// ── Frozen clock ────────────────────────────────────────────────────
const REFERENCE_DATE = new Date(2026, 11, 7, 12, 0, 0);
const REF_MS = REFERENCE_DATE.getTime();
const FrozenDate = makeFrozenDate(REF_MS);
const REF_STR = '2026-12-07';

// ── Whole-module evaluation of the app's pure modules, via the
// kit's evalModule.

const CAL = evalModule('js/calendar-pure.js', { Date: FrozenDate });
const FREQ = evalModule('js/frequency-rule.js', { parseLocalDate: CAL.parseLocalDate, Date: FrozenDate });
const SCENE = evalModule('js/scene-parse.js', { Date: FrozenDate });
const DEMO = evalModule('js/demo-data.js', {
  computeNextDue: FREQ.computeNextDue,
  parseSceneContent: SCENE.parseSceneContent,
  splitSceneIntoChunks: SCENE.splitSceneIntoChunks,
  localTimeZone: () => VIEWER_TZ,
  wallTimeToInstant: CAL.wallTimeToInstant,
  Date: FrozenDate,
});

function fail(msg) { throw new Error('generate-calendar-svg: ' + msg); }

function extractDemoCalendar() {
  return DEMO.getDemoData('en');
}

// ── Category derivation (port of buildCatRows, js/main.js) ─────────
// Same derivation the other replicas use: categories are created
// from the items' `category` path strings in first-appearance
// order; the protected default ('' → General) takes
// GENERAL_CATEGORY_COLOR, every created row takes the next
// DEFAULT_CATEGORY_PALETTE colour, sliced from js/state.js.
function slicePalette() {
  const src = fs.readFileSync(path.join(REPO, 'js', 'state.js'), 'utf8');
  const pAt = src.indexOf('DEFAULT_CATEGORY_PALETTE');
  if (pAt < 0) fail('DEFAULT_CATEGORY_PALETTE not found in js/state.js');
  const open = src.indexOf('[', pAt);
  const close = src.indexOf(']', open);
  const palette = [...src.slice(open, close).matchAll(/'([^']+)'/g)].map(m => m[1]);
  const gAt = src.indexOf('GENERAL_CATEGORY_COLOR');
  if (gAt < 0) fail('GENERAL_CATEGORY_COLOR not found in js/state.js');
  const general = /'([^']+)'/.exec(src.slice(gAt, gAt + 60))[1];
  return { palette, general };
}
const { palette: PALETTE, general: GENERAL_COLOR } = slicePalette();

function buildCatIndex(items) {
  const byPath = new Map();
  const roots = [];
  let colorIdx = 0;
  const general = { path: '', name: 'General', color: GENERAL_COLOR, kind: 'bucket', children: [] };
  byPath.set('', general);
  roots.push(general);
  const ensure = (pathStr, asSection = false) => {
    if (byPath.has(pathStr)) return byPath.get(pathStr);
    const parts = pathStr.split(' > ');
    const parentPath = parts.slice(0, -1).join(' > ');
    const parent = parts.length > 1 ? ensure(parentPath, true) : null;
    // Sections are always #3b82f6 and do not consume a palette slot —
    // only buckets take palette colours (buildCatRows, js/main.js).
    const node = {
      path: pathStr,
      name: parts[parts.length - 1],
      color: asSection ? '#3b82f6' : PALETTE[colorIdx++ % PALETTE.length],
      kind: asSection ? 'section' : 'bucket',
      children: [],
    };
    byPath.set(pathStr, node);
    if (parent) parent.children.push(node);
    else roots.push(node);
    return node;
  };
  for (const item of items) {
    const p = (item.category || '').trim();
    if (p) ensure(p);
  }
  const bucketPaths = [];
  const walk = (node) => {
    if (node.kind === 'bucket') bucketPaths.push(node.path);
    node.children.forEach(walk);
  };
  roots.forEach(walk);
  return { byPath, bucketPaths, roots };
}
function catNode(index, item) {
  const p = (item.category || '').trim();
  return index.byPath.get(p) || index.byPath.get('');
}

const LC = loadLucideColors();
const EVENT_COLOR = oklchToHex(0.62, 0.13, 195); // --event-color
const PINK = '#ec4899'; // --pink
const GREEN = '#10b981'; // --green (filter disc, habit dots; #22c55e is the TODOs tab colour, not --green)
const RED = '#ef4444';

// ── Markdown (port of renderMd's visible structure) ────────────────
function mdSegments(text) {
  const segs = [];
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]*\]\([^)]*\))/g;
  let last = 0;
  let m;
  const push = (t, flags = {}) => { if (t) segs.push({ text: t, bold: false, italic: false, link: false, code: false, ...flags }); };
  while ((m = re.exec(text)) !== null) {
    push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('**')) push(tok.slice(2, -2), { bold: true });
    else if (tok.startsWith('*')) push(tok.slice(1, -1), { italic: true });
    else if (tok.startsWith('`')) push(tok.slice(1, -1), { code: true });
    else {
      const link = /^\[([^\]]*)\]\(([^)]*)\)$/.exec(tok);
      push(link ? link[1] : tok, { link: true });
    }
    last = m.index + tok.length;
  }
  push(text.slice(last));
  return segs.length ? segs : [{ text: '', bold: false, italic: false, link: false, code: false }];
}
function wrapSegments(segs, maxW, size, firstW = maxW) {
  const lines = [];
  let line = [];
  let lineW = 0;
  // Chip text is weight 400 in the app (.cal-chip inherits the body
  // weight) — at 500 the advances are ~2% wider and borderline
  // titles wrap that the browser keeps on one line.
  const spaceW = textWidth(' ', size, 400);
  const flush = () => { lines.push(line); line = []; lineW = 0; };
  for (const seg of segs) {
    const weight = seg.bold ? 600 : 400;
    const words = seg.text.split(' ');
    words.forEach((word, wi) => {
      if (word === '' && wi !== 0 && wi !== words.length - 1) return;
      const w = textWidth(word, size, weight);
      const add = (line.length ? spaceW : 0) + w;
      if (lineW + add > (lines.length ? maxW : firstW) && line.length) flush();
      if (line.length) { line.push({ text: ' ', w: spaceW, seg }); lineW += spaceW; }
      line.push({ text: word, w, seg });
      lineW += w;
    });
  }
  if (line.length || !lines.length) flush();
  return lines;
}
function paintWrappedLines(out, lines, x, firstBaseline, lineH, size, fill, firstX = x) {
  lines.forEach((words, li) => {
    let cx = li === 0 ? firstX : x;
    for (const word of words) {
      if (word.text !== ' ') {
        out.push(textEl(cx, firstBaseline + li * lineH, word.text, {
          size, weight: word.seg.bold ? 600 : 400,
          fill: word.seg.link ? T.accent : fill,
          italic: word.seg.italic || undefined,
          opacity: word.seg.dim ? 0.72 : undefined,
        }));
      }
      cx += word.w;
    }
  });
  return firstBaseline + lines.length * lineH;
}

// ── Input handling ──────────────────────────────────────────────────
// Input is a table set in the seed's shape: { todos, habits,
// birthdays, events } plus an optional `anchor` date string — the
// day the page treats as today (default: the frozen reference).
// The grid renders the anchor's month.
function normalizeData(data) {
  if (!data || typeof data !== 'object') fail('input must be a table-set object');
  const out = {};
  for (const key of ['todos', 'habits', 'birthdays', 'events']) {
    const rows = data[key];
    if (rows !== undefined && !Array.isArray(rows)) fail(key + ' must be an array');
    out[key] = rows || [];
  }
  const seen = new Set();
  for (const td of out.todos) {
    if (!td || typeof td.id !== 'string' || typeof td.text !== 'string') fail('todo row needs string id and text');
    if (seen.has(td.id)) fail('duplicate todo id ' + td.id);
    seen.add(td.id);
  }
  seen.clear();
  for (const h of out.habits) {
    if (!h || typeof h.id !== 'string' || typeof h.name !== 'string') fail('habit row needs string id and name');
    if (seen.has(h.id)) fail('duplicate habit id ' + h.id);
    seen.add(h.id);
  }
  let anchor = REF_STR;
  if (data.anchor !== undefined) {
    if (typeof data.anchor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data.anchor)) fail('anchor must be a YYYY-MM-DD string');
    anchor = data.anchor;
  }
  out.anchor = anchor;
  return out;
}

// ── Collection (port of collectRangeEvents, js/calendar.js) ───────
// Run over the anchor's month with the funnel at its defaults. Item
// order inside a day is the app's: TODOs in (sort_order, created_at)
// order, habits and birthdays and events in row order, then a stable
// sort by type (birthday, event, todo, habit).
function collectMonth(data, anchor) {
  const [y, m] = anchor.split('-').map(Number);
  const start = CAL.toDateStr(y, m - 1, 1);
  const end = CAL.toDateStr(y, m - 1, new Date(y, m, 0).getDate());
  const todos = data.todos.slice().sort((a, b) =>
    ((a.sort_order ?? 0) - (b.sort_order ?? 0)) || String(a.created_at || '').localeCompare(String(b.created_at || '')));
  const habits = data.habits.slice().sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  const todoCats = buildCatIndex(data.todos);
  const habitCats = buildCatIndex(data.habits);
  const map = new Map();
  const push = (date, ev) => {
    if (!map.has(date)) map.set(date, []);
    map.get(date).push(ev);
  };
  const today = anchor;
  const privacy = makePrivacy(null, []);

  for (const td of todos) {
    if (td.done) continue;
    const d = (td.due_date || '').slice(0, 10);
    if (!d) continue;
    const node = catNode(todoCats, td);
    const tdMasked = privacy.rowMasked('todos', td);
    const base = { type: 'todo', id: td.id, title: tdMasked ? '' : (td.text || ''), masked: tdMasked, catColor: node.color };
    const { overdue, mirrorToday } = CAL.todoCalendarPlacement(d, today, td.snooze_until, REFERENCE_DATE);
    if (d >= start && d <= end) push(d, { ...base, ...(overdue ? { overdue: true } : {}) });
    if (mirrorToday && today >= start && today <= end) push(today, { ...base, overdue: true, dueToday: true });
  }

  for (const h of habits) {
    if (h.is_draft || h.is_finished) continue;
    const rule = FREQ.normalizeFrequencyRule(h.frequency_rule || '');
    const node = catNode(habitCats, h);
    const hMasked = privacy.rowMasked('habits', h);
    const base = { type: 'habit', id: h.id, title: hMasked ? '' : (h.name || ''), masked: hMasked, catColor: node.color };
    const snoozed = CAL.isHabitSnoozed(h, today);
    const ndStr = (h.next_due || '').slice(0, 10);
    const habitOverdue = !!ndStr && ndStr < today;
    if (rule && !FREQ.isStructuredRule(rule)) {
      const d = ndStr;
      if (d && d >= start && d <= end && !(h.end_date && d > h.end_date) && !(snoozed && d < h.snoozed_until)) {
        push(d, { ...base, ...(habitOverdue ? { overdue: true } : {}) });
      }
      if (habitOverdue && today >= start && today <= end && !(h.end_date && d > h.end_date) && !(snoozed && today < h.snoozed_until)) {
        push(today, { ...base, overdue: true, dueToday: true });
      }
      continue;
    }
    const occ = CAL.expandHabitOccurrences(
      { frequency_rule: rule, next_due: h.next_due, end_date: h.end_date },
      start, end,
      (r, lastDone) => FREQ.computeNextDue(r, lastDone),
      today,
    );
    for (const d of occ) {
      if (snoozed && d < h.snoozed_until) continue;
      push(d, {
        ...base,
        ...(habitOverdue && (d === ndStr || d === today) ? { overdue: true } : {}),
        ...(habitOverdue && d === today ? { dueToday: true } : {}),
      });
    }
  }

  for (const b of data.birthdays) {
    const bMasked = privacy.rowMasked('birthdays', b);
    for (const occ of CAL.birthdaysInRange(b.birthday, start, end)) {
      // The sub mirrors collectRangeEvents: the localised turning
      // age (the replica is English: 'Turns {0}'), '' when masked —
      // a turning age identifies as surely as a name.
      push(occ.date, { type: 'birthday', id: b.id, title: bMasked ? '' : (b.name || ''), sub: bMasked ? '' : `Turns ${occ.turningAge}`, masked: bMasked, avatar: bMasked ? null : (b.avatar_url || null), catColor: PINK });
    }
  }

  for (const ev of data.events) {
    const placements = CAL.eventDatesInRange(ev, start, end, VIEWER_TZ);
    if (!placements.length) continue;
    const evMasked = privacy.rowMasked('events', ev);
    const base = {
      type: 'event', id: ev.id, title: evMasked ? '' : (ev.title || ''), masked: evMasked, catColor: EVENT_COLOR,
      allDay: !!ev.all_day,
      startTimeLabel: ev.all_day ? '' : CAL.instantToTimeStr(ev.start_ts, VIEWER_TZ),
      endTimeLabel: ev.all_day ? '' : CAL.instantToTimeStr(ev.end_ts, VIEWER_TZ),
    };
    for (const p of placements) push(p.date, { ...base, startsHere: p.startsHere, endsHere: p.endsHere });
  }

  const TYPE_ORDER = { birthday: 0, event: 1, todo: 2, habit: 3 };
  for (const evs of map.values()) evs.sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type]);
  return { map, start, end };
}

// ── Geometry (measured on the live demo page, real DM Sans) ───────
const G = {
  canvasW: 1440,
  toolbarH: 38, mainPad: 16,
  gridX: 16, gridW: 1248, colGap: 4,
  gridPadTop: 4, weekdayH: 24, weekdayMargin: 4, rowGap: 4, gridPadBottom: 24,
  cellPad: 6, headH: 22, headGap: 3, chipGap: 2, chipLine: 17.68,
  minRowH: 92, moreH: 12,
  btnH: 33.7, btnTodayH: 33, segH: 26,
};
// Column and chip widths follow the canvas width (the month grid is
// full-bleed); recomputed by setCanvasWidth on every render.
let COL_W, CHIP_TEXT_W, CHIP_TEXT_W_AVATAR;
let PHONE = false;
function setCanvasWidth(w) {
  PHONE = w <= 480;
  // Phone: tighter main padding and grid inset; the toolbar wraps
  // to two rows (89.4px).
  G.toolbarH = PHONE ? 89.4 : 38;
  G.mainPad = PHONE ? 6 : 16;
  G.gridX = PHONE ? 4 : 16;
  G.canvasW = w;
  G.gridW = w - 2 * G.gridX;
  COL_W = (G.gridW - 6 * G.colGap) / 7; // 174.857 at 1280
  CHIP_TEXT_W = COL_W - 2 - 2 * G.cellPad - 14; // borders + cell padding + chip edge/padding (3+5 left, 3+3 right — the reserved overdue edge)
  CHIP_TEXT_W_AVATAR = COL_W - 2 - 2 * G.cellPad - 33; // edge + avatar chip (3+3+16+5, then 3+3 right)
}
setCanvasWidth(G.canvasW);

function r1(n) { return Math.round(n * 10) / 10; }

function chipTitleSegs(e) {
  // The title alone: an event's time and continuation arrows are
  // their own flex items in the app (chipHTML), so the painter
  // places them beside the wrapped title rather than inside it.
  // A birthday's turning age rides at the title's end as a dim
  // segment (.cal-chip-age), so the wrap spends it before the name.
  if (e.type === 'birthday') {
    const segs = [{ text: e.title, bold: false, italic: false, link: false, code: false, dim: false }];
    if (e.sub) segs.push({ text: e.sub, bold: false, italic: false, link: false, code: false, dim: true });
    return segs;
  }
  if (e.type === 'event') return [{ text: e.title, bold: false, italic: false, link: false, code: false }];
  return mdSegments(e.title);
}
function chipParts(e) {
  return e.type === 'event' ? CAL.eventChipParts(e) : { leadingArrow: false, time: '', trailingArrow: false };
}

// Layout: the month grid with every entry wrapped and every row
// sized. Returns everything the painters and the tests need.
// `layout.rowsAvailable` is the height the week rows and their gaps
// share (the viewport minus chrome, toolbar, padding and footer,
// computed by the renderer); the default is the 900px gdrive canvas
// so a bare buildMonth still describes an ordinary screen.
function buildMonth(data, width, layout = {}) {
  if (width) setCanvasWidth(width);
  const norm = normalizeData(data);
  const anchor = norm.anchor;
  const [y, m] = anchor.split('-').map(Number);
  const { map } = collectMonth(norm, anchor);
  const weeks = CAL.getMonthGrid(y, m - 1);
  const fmt = new Intl.DateTimeFormat('en', { weekday: 'short' });
  const weekdayNames = Array.from({ length: 7 }, (_, i) => fmt.format(new Date(2026, 9, 5 + i)));
  const monthName = new Intl.DateTimeFormat('en', { month: 'long' }).format(new Date(y, m - 1, 1));
  const rows = weeks.map(week => {
    const cells = week.map(cell => {
      const entries = map.get(cell.date) || [];
      const chips = entries.map(e => {
        const textW = e.type === 'birthday' && e.avatar ? CHIP_TEXT_W_AVATAR : CHIP_TEXT_W;
        const parts = chipParts(e);
        const titleW = Math.max(8, textW - calChipTrailingReservedWidth(parts));
        const leadW = calChipLeadReservedWidth(parts, 13.6);
        const lines = e.masked ? [[]] : wrapSegments(chipTitleSegs(e), titleW, 13.6, Math.max(8, titleW - leadW)).slice(0, 2);
        return { e, lines, parts, titleW, h: 2 + lines.length * G.chipLine };
      });
      const chipsH = chips.length
        ? chips.reduce((a, c) => a + c.h, 0) + G.chipGap * (chips.length - 1)
        : 0;
      const contentH = 2 + 2 * G.cellPad + G.headH + G.headGap + chipsH;
      return { date: cell.date, inMonth: cell.inMonth, dayNum: parseInt(cell.date.slice(8, 10), 10), isToday: cell.date === anchor, chips, contentH };
    });
    return { cells, h: 0 };
  });
  // Phone rows are uniform 56px (dots mode). Elsewhere the rows
  // share the available height equally, floored at 92px, and each
  // cell fits its chips into that share with the app's own
  // fitChipCount — the counter rides in the chips area, so it is
  // counted against the same height.
  const rowsAvailable = layout.rowsAvailable
    ?? (900 - 48.1 - G.toolbarH - 2 * G.mainPad
      - (G.gridPadTop + G.weekdayH + G.weekdayMargin + G.gridPadBottom) - 2 - 62);
  const rowH = PHONE ? 56
    : Math.max(G.minRowH, (rowsAvailable - G.rowGap * (rows.length - 1)) / rows.length);
  for (const row of rows) {
    row.h = rowH;
    for (const cell of row.cells) {
      const area = rowH - 2 - 2 * G.cellPad - G.headH - G.headGap;
      cell.shown = PHONE ? cell.chips.length
        : CAL.fitChipCount(cell.chips.map(c => c.h), area, G.chipGap, G.moreH);
      cell.more = cell.chips.length - cell.shown;
    }
  }
  const gridH = G.gridPadTop + G.weekdayH + G.weekdayMargin
    + rows.reduce((a, r) => a + r.h, 0) + G.rowGap * (rows.length - 1)
    + G.gridPadBottom;
  return { anchor, year: y, month: m, weekdayNames, monthName, rows, gridH };
}

// ── Toolbar ─────────────────────────────────────────────────────────
function paintBtn(out, x, y, w, h) {
  out.push(pathEl(roundRectPath(x, y, w, h, 8, 8, 8, 8), T.surface2, `stroke="${T.border}"`));
}
function iconC(name) { return LC[name] || T.text; }
function paintFilterDisc(out, filterX, fy) {
  const cx = filterX + 23, cy = fy + G.btnH / 2;
  const sectors = [
    [T.accent, [cx, cy - 24], [cx + 24, cy]],
    [GREEN, [cx + 24, cy], [cx, cy + 24]],
    [PINK, [cx, cy + 24], [cx - 24, cy]],
    [EVENT_COLOR, [cx - 24, cy], [cx, cy - 24]],
  ];
  out.push(`<clipPath id="cal-disc-clip"><path d="${roundRectPath(filterX, fy, 46, G.btnH, 8, 8, 8, 8)}"/></clipPath>`);
  out.push(`<g clip-path="url(#cal-disc-clip)">`);
  for (const [color, [x1, y1], [x2, y2]] of sectors) {
    out.push(`<path d="M ${r1(cx)} ${r1(cy)} L ${x1} ${y1} A 24 24 0 0 1 ${x2} ${y2} Z" fill="${mixSrgb(color, T.surface, 15)}"/>`);
  }
  out.push('</g>');
  out.push(pathEl(roundRectPath(filterX, fy, 46, G.btnH, 8, 8, 8, 8), 'none', `stroke="${T.border}"`));
  out.push(iconSvg('funnel', 16, iconC('funnel'), filterX + 15, fy + (G.btnH - 16) / 2));
}
function paintCalendarToolbar(out, ty, month) {
  if (PHONE) {
    // Phone toolbar (89.4px): nav trio on row 1 with the add button
    // at the right; search under it; month/year segments on row 2
    // with the view and filter buttons.
    const fy = ty + 8;
    paintBtn(out, 6, fy, 46, G.btnH);
    out.push(iconSvg('chevron-left', 16, iconC('chevron-left'), 6 + 15, fy + (G.btnH - 16) / 2));
    paintBtn(out, 58, ty + 8.3, 67.1, G.btnTodayH);
    out.push(textEl(58 + 15, baseline(ty + 8.3, G.btnTodayH, 13.12), 'Today', { size: 13.12, weight: 500, fill: T.text }));
    paintBtn(out, 131.1, fy, 46, G.btnH);
    out.push(iconSvg('chevron-right', 16, iconC('chevron-right'), 131.1 + 15, fy + (G.btnH - 16) / 2));
    // Add and search are bare ghost icons on phone (no button box).
    const addX = G.canvasW - 40;
    out.push(iconSvg('plus', 16, iconC('plus'), addX + 9, fy + 9));
    out.push(iconSvg('search', 16, iconC('search'), addX + 9, ty + 44 + 9));
    let lx = 14;
    const segY = ty + 52.9;
    const paintSeg = (text) => {
      const tw = textWidth(text, 16.8, 700);
      const w = 4 + tw + 2 + 12 + 4;
      out.push(textEl(lx + 4, baseline(segY, 24, 16.8), text, { size: 16.8, weight: 700, fill: T.text }));
      out.push(iconSvg('chevron-down', 12, T.muted, lx + 4 + tw + 2, segY + (24 - 12) / 2));
      lx += w + 3.7;
      return w;
    };
    paintSeg(month.monthName);
    paintSeg(String(month.year));
    const viewX = lx - 3.7 + 6.1;
    paintBtn(out, viewX, ty + 48.1, 46, G.btnH);
    out.push(iconSvg('calendar-days', 16, iconC('calendar-days'), viewX + 15, ty + 48.1 + (G.btnH - 16) / 2));
    paintFilterDisc(out, viewX + 52, ty + 48.1);
    return ty + G.toolbarH;
  }
  const fy = ty + 4;
  // Prev / Today / next.
  paintBtn(out, 16, fy, 46, G.btnH);
  out.push(iconSvg('chevron-left', 16, iconC('chevron-left'), 16 + 15, fy + (G.btnH - 16) / 2));
  // Measured width: the kit's advance sum overstates 'Today' by the
  // 'To' kern (canvas: 37.07 at 500/13.12 vs 38.49 summed).
  const todayW = 67.1;
  paintBtn(out, 70, ty + 4.3, todayW, G.btnTodayH);
  out.push(textEl(70 + 15, baseline(ty + 4.3, G.btnTodayH, 13.12), 'Today', { size: 13.12, weight: 500, fill: T.text }));
  const nextX = 70 + todayW + 8;
  paintBtn(out, nextX, fy, 46, G.btnH);
  out.push(iconSvg('chevron-right', 16, iconC('chevron-right'), nextX + 15, fy + (G.btnH - 16) / 2));
  // Month / year label segments.
  let lx = nextX + 46 + 16;
  const segY = ty + 7.8;
  const paintSeg = (text) => {
    const tw = textWidth(text, 16.8, 700);
    const w = 4 + tw + 2 + 12 + 4;
    out.push(textEl(lx + 4, baseline(segY, G.segH, 16.8), text, { size: 16.8, weight: 700, fill: T.text }));
    out.push(iconSvg('chevron-down', 12, T.muted, lx + 4 + tw + 2, segY + (G.segH - 12) / 2));
    lx += w + 4.1;
    return w;
  };
  paintSeg(month.monthName);
  paintSeg(String(month.year));
  // View button.
  const viewX = lx - 4.1 + 8;
  paintBtn(out, viewX, fy, 46, G.btnH);
  out.push(iconSvg('calendar-days', 16, iconC('calendar-days'), viewX + 15, fy + (G.btnH - 16) / 2));
  // Filter button: the four-sector disc under the funnel icon.
  // The disc IS the button's background — only the border goes over it.
  paintFilterDisc(out, viewX + 46 + 8, fy);
  // Right: add + search toggle.
  const searchX = G.canvasW - 16 - 34;
  const addX = searchX - 2 - 34;
  paintBtn(out, addX, fy, 34, 34);
  out.push(iconSvg('plus', 16, iconC('plus'), addX + 9, fy + 9));
  paintBtn(out, searchX, fy, 34, 34);
  out.push(iconSvg('search', 16, iconC('search'), searchX + 9, fy + 9));
  return ty + G.toolbarH;
}

// ── Grid ────────────────────────────────────────────────────────────
function paintCellPhone(out, cell, cx, cy) {
  const inner = [];
  inner.push(pathEl(roundRectPath(cx, cy, COL_W, cell.rowH, 10, 10, 10, 10), T.surface, `stroke="${T.border}"`));
  const midX = cx + COL_W / 2;
  const headY = cy + 1 + 4;
  if (cell.isToday) {
    inner.push(`<circle cx="${r1(midX)}" cy="${r1(headY + 11)}" r="11" fill="${T.accent}"/>`);
    inner.push(textEl(midX, baseline(headY, G.headH, 12), String(cell.dayNum), { size: 12, weight: 600, fill: '#ffffff', anchor: 'middle' }));
  } else {
    inner.push(textEl(midX, baseline(headY, G.headH, 12), String(cell.dayNum), { size: 12, weight: 600, fill: T.muted, anchor: 'middle' }));
  }
  // Dots mode: up to five 6px dots coloured by entry type, centred.
  const dots = cell.chips.slice(0, 5);
  if (dots.length) {
    const totalW = dots.length * 6 + (dots.length - 1) * 3;
    let dx = midX - totalW / 2;
    const dy = headY + G.headH + G.headGap + 1;
    for (const chip of dots) {
      const col = chip.e.type === 'habit' ? GREEN : chip.e.type === 'birthday' ? PINK : chip.e.type === 'event' ? EVENT_COLOR : T.accent;
      inner.push(`<circle cx="${r1(dx + 3)}" cy="${r1(dy + 3)}" r="3" fill="${col}"/>`);
      dx += 9;
    }
  }
  if (cell.inMonth) out.push(...inner);
  else out.push(`<g opacity="0.38">`, ...inner, `</g>`);
}
function paintCell(out, cell, cx, cy) {
  if (PHONE) return paintCellPhone(out, cell, cx, cy);
  const inner = [];
  inner.push(pathEl(roundRectPath(cx, cy, COL_W, cell.rowH, 10, 10, 10, 10), T.surface, `stroke="${T.border}"`));
  const headY = cy + 1 + G.cellPad;
  if (cell.isToday) {
    inner.push(`<circle cx="${r1(cx + G.cellPad + 11)}" cy="${r1(headY + 11)}" r="11" fill="${T.accent}"/>`);
    inner.push(textEl(cx + G.cellPad + 11, baseline(headY, G.headH, 12.8), String(cell.dayNum), { size: 12.8, weight: 600, fill: '#ffffff', anchor: 'middle' }));
  } else {
    inner.push(textEl(cx + G.cellPad + 11, baseline(headY, G.headH, 12.8), String(cell.dayNum), { size: 12.8, weight: 600, fill: T.muted, anchor: 'middle' }));
  }
  let chipY = headY + G.headH + G.headGap;
  const chipX = cx + 1 + G.cellPad;
  const chipW = COL_W - 2 - 2 * G.cellPad;
  for (const chip of cell.chips.slice(0, cell.shown)) {
    const bg = mixSrgb(chip.e.catColor, T.surface, 14);
    inner.push(pathEl(roundRectPath(chipX, chipY, chipW, chip.h, 2, 2, 2, 2), bg));
    // The category colour is the chip's 3px left edge (.cal-chip in
    // style.css), not a square dot; overdue is the solid red right
    // edge, reserved in the CSS padding, so the title width the
    // layout measured is unchanged.
    inner.push(pathEl(roundRectPath(chipX, chipY, 3, chip.h, 2, 0, 0, 2), chip.e.catColor));
    if (chip.e.overdue) inner.push(pathEl(roundRectPath(chipX + chipW - 3, chipY, 3, chip.h, 0, 2, 2, 0), RED));
    const isAvatar = chip.e.type === 'birthday' && chip.e.avatar;
    if (isAvatar) {
      const acx = chipX + 3 + 3 + 8, acy = chipY + chip.h / 2;
      inner.push(`<circle cx="${r1(acx)}" cy="${r1(acy)}" r="8" fill="${PINK}"/>`);
      inner.push(textEl(acx, baseline(acy - 8, 16, 10), (chip.e.title || '?').charAt(0).toUpperCase(), { size: 10, weight: 600, fill: '#ffffff', anchor: 'middle' }));
    }
    {
      const base = baseline(chipY + 1, G.chipLine, 13.6);
      let mx = chipX + (isAvatar ? 27 : 8);
      const leadPainted = paintCalChipLead(inner, chip.parts, mx, base, { size: 13.6, fill: T.text });
      const firstX = mx + (leadPainted ? leadPainted + CAL_CHIP_GAP : 0);
      let titleBoxW;
      if (chip.e.masked) {
        paintPrivacyMask(inner, firstX, base, { size: 13.6, weight: 500, fill: T.text });
        titleBoxW = chip.titleW;
      } else {
        paintWrappedLines(inner, chip.lines, mx, base, G.chipLine, 13.6, T.text, firstX);
        titleBoxW = calChipTitleBoxWidth(chip.lines, chip.titleW);
      }
      if (chip.parts.trailingArrow) paintCalChipArrow(inner, mx + titleBoxW + CAL_CHIP_GAP, base, { size: 13.6, fill: T.text });
    }
    chipY += chip.h + G.chipGap;
  }
  if (cell.more > 0) {
    inner.push(textEl(chipX + 6, baseline(chipY, G.moreH, 10.56), `+${cell.more}`, { size: 10.56, fill: T.muted }));
  }
  if (cell.inMonth) out.push(...inner);
  else out.push(`<g opacity="0.38">`, ...inner, `</g>`);
}

function renderCalendarSvg(data, opts = {}) {
  const { mode, width, phone, height: viewH, scroll, scrollWindow } = viewOpts(opts);
  const { bannerH, headerH } = chromeHeights({ mode, width });
  const footerOpts = { mode, width, year: 2026, stats: [] };
  // setCanvasWidth inside buildMonth decides the toolbar height, so
  // the available height is computed after a first sizing pass.
  setCanvasWidth(width);
  const rowsAvailable = viewH - bannerH - headerH - G.toolbarH - 2 * G.mainPad
    - (G.gridPadTop + G.weekdayH + G.weekdayMargin + G.gridPadBottom) - 2 - footerHeight(footerOpts);
  const month = buildMonth(data, width, { rowsAvailable });
  let totalH = r1(bannerH + headerH + G.toolbarH + G.mainPad + month.gridH + G.mainPad + 2 + footerHeight(footerOpts));
  // Scrolling variant: the page body scrolls inside a viewport of
  // the requested height; the chrome shell is repainted after the
  // clipped group so the header stays pinned (see svg-kit).
  const travel = totalH - viewH;
  const scrolling = scroll && travel > 0;
  // A month shorter than the viewport still fills it (the footer
  // sits at the bottom) when a canvas height was requested.
  if (!scrolling && opts.height && totalH < opts.height) totalH = opts.height;
  const canvasH = scrolling ? viewH : totalH;
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${G.canvasW} ${canvasH}" width="${G.canvasW}" height="${canvasH}" font-family="'DM Sans',sans-serif">`);
  out.push(`<style>${fontFaceCss()}</style>`);
  if (scrolling) {
    out.push(scrollClipDef(G.canvasW, viewH));
    out.push('<g clip-path="url(#scrollClip)"><g>');
    out.push(scrollAnimEl(travel, scrollWindow));
  }
  paintBackground(out, G.canvasW, totalH);
  // The shell's banner + header are captured separately from the
  // toolbar: in the app only the header is sticky, the toolbar
  // scrolls with the page (it matters for the --scroll variant).
  const chromeLines = [], toolbarLines = [];
  const contentTop = paintChromeShell(chromeLines, 'calendar', (o, ty) => paintCalendarToolbar(toolbarLines, ty, month), { mode, width });
  out.push(...(scrolling ? toolbarLines : [...chromeLines, ...toolbarLines]));
  const gridY = contentTop + G.mainPad;
  // Weekday header.
  const wdY = gridY + G.gridPadTop;
  month.weekdayNames.forEach((name, i) => {
    const cx = G.gridX + i * (COL_W + G.colGap);
    out.push(textEl(cx + COL_W / 2, baseline(wdY + 4, 15.62, 12), name.toUpperCase(), { size: 12, weight: 600, fill: T.muted, anchor: 'middle', spacing: 0.48 }));
  });
  // Weeks.
  let rowY = wdY + G.weekdayH + G.weekdayMargin;
  for (const row of month.rows) {
    row.cells.forEach((cell, i) => {
      cell.rowH = row.h;
      paintCell(out, cell, G.gridX + i * (COL_W + G.colGap), rowY);
    });
    rowY += row.h + G.rowGap;
  }
  paintFooter(out, totalH - footerHeight(footerOpts), footerOpts);
  if (scrolling) {
    out.push('</g></g>');
    out.push(...chromeLines);
  }
  out.push('</svg>');
  const svg = out.join('\n');
  return phone && opts.frame !== false ? phoneFrame(svg) : svg;
}

// ── CLI ─────────────────────────────────────────────────────────────
function main() {
  const cli = parseCli(process.argv.slice(2), ['dataset', 'out', 'mode', 'width', 'height'], ['scroll'], fail);
  const dataset = cli.dataset ?? 'demo';
  const mode = cli.mode ?? 'gdrive';
  const width = cli.width !== undefined ? Number(cli.width) : 1440;
  const height = cli.height !== undefined ? Number(cli.height) : 900;
  const scroll = cli.scroll === true;
  let outPath = cli.out !== undefined ? cli.out : path.join(REPO, 'screenshots', 'calendar.svg');
  if (scroll && cli.out === undefined) outPath = path.join(REPO, 'screenshots', 'calendar-scroll.svg');
  if (!(width > 0) || !(height > 0)) fail('width and height must be positive');
  let data;
  if (dataset === 'demo') data = extractDemoCalendar();
  else if (dataset === 'showcase') data = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'calendar-svg-showcase.json'), 'utf8'));
  else fail('unknown dataset ' + dataset);
  if (!['demo', 'gdrive', 'local'].includes(mode)) fail('unknown mode "' + mode + '"');
  const svg = renderCalendarSvg(data, { mode, width, height, scroll });
  fs.writeFileSync(outPath, svg);
  console.log(`wrote ${outPath} (${svg.length} bytes)`);
}

if (require.main === module) main();

module.exports = { renderCalendarSvg, extractDemoCalendar, normalizeData, collectMonth, buildMonth, REFERENCE_DATE, FONT_SUBSET, FONT_WOFF2_B64 };
