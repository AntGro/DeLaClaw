#!/usr/bin/env node
// ===================================================================
// generate-today-svg.js — render the DeLaClaw TODAY (Welcome) tab as
// a static SVG (screenshots/today.svg) from the demo dataset, in the
// style of the real app in the light theme. The canvas size is an
// input (--width/--height, default 1440×900 — a 15-inch screen); the
// Welcome container caps at 1200 wide and centres, as in the app.
//
// The Welcome page is an aggregation, so this generator ports
// renderWelcome (js/welcome.js) and the calendar strip's collection
// (collectRangeEvents / dayCellHTML, js/calendar.js) rather than a
// single view. The demo dataset is the seed's own: getDemoData('en')
// from js/demo-data.js, evaluated whole with its imports supplied
// from the app's pure modules, themselves evaluated from source —
// js/calendar-pure.js (date logic, habit occurrence expansion, event
// placement), js/frequency-rule.js (the frequency engine),
// js/scene-parse.js (text chunking for the seed's sample texts).
//
// Everything is frozen at REFERENCE_DATE (Mon 7 Dec 2026, noon): the
// seed's relative dates anchor there, the greeting is the noon one
// ("Good afternoon"), and every "today" derivation (focus TODOs,
// habits due, flashcard due counts, the strip's 7-day window, the
// stats) is computed against it. The viewer timezone for event
// placement is Europe/London, the app's home timezone.
//
// Layout constants were measured on the live demo page with the real
// DM Sans (see the other generators for the injection recipe). The
// two item columns are height-capped like the app (.welcome-section
// max-height: min(100vh, max(750px, 50vh)) → 750 at the measured
// 1000px viewport): overflowing items are clipped at the items-area
// bottom and the scroll-edge shadow is painted, as at rest in the
// app.
//
// Privacy masking has to hold on every surface this page aggregates,
// or hiding something in its own tab would just move the leak here:
// focus TODOs and due habits paint the placeholder and their eye
// (attachment chips and group name gone, dates kept), the strip's
// chips mask without an eye as calendar chips do, and a masked
// birthday loses its name and turning age while the day label stays.
// Titles are emptied at strip collection, as collectRangeEvents does.
//
// Usage:
//   node scripts/generate-today-svg.js
//   node scripts/generate-today-svg.js --dataset showcase --out /tmp/x.svg
//   node scripts/generate-today-svg.js --scroll   (animated variant,
//     screenshots/today-scroll.svg — the page scrolls on a viewport
//     of the requested height with the header pinned; all six page
//     generators support it)
// ===================================================================
'use strict';

const fs = require('fs');
const path = require('path');

const kit = require('./svg-kit.js');
const {
  escXml, hexToRgb, mixSrgb, onColorFor, oklchToHex,
  textWidth, wrapText,
  loadLucideColors, iconSvg,
  THEME: T, TAB_DEFS, CHROME, FONT_SUBSET, FONT_WOFF2_B64, fontFaceCss,
  textEl, baseline, roundRectPath, rect, pathEl,
  paintBackground, paintChromeShell, paintFooter, FOOTER_H, formatFileSize,
  stormLogoSvg, chromeHeights, footerHeight, viewOpts, scrollClipDef, scrollAnimEl,
  evalModule, makeFrozenDate, parseCli, phoneFrame, makePrivacy, paintMaskedLabel, paintPrivacyMask, maskedLabelWidth,
  CAL_CHIP_GAP, calChipLeadReservedWidth, calChipTrailingReservedWidth, paintCalChipArrow, paintCalChipLead, calChipTitleBoxWidth,
} = kit;

const REPO = path.join(__dirname, '..');
const VIEWER_TZ = 'Europe/London';

// ── Frozen clock ────────────────────────────────────────────────────
const REFERENCE_DATE = new Date(2026, 11, 7, 12, 0, 0);
const REF_MS = REFERENCE_DATE.getTime();
const FrozenDate = makeFrozenDate(REF_MS);
const REF_STR = '2026-12-07';

// ── Whole-module evaluation of the app's pure modules, via the
// kit's evalModule (the modules under js/ are dependency-light by
// design — calendar-pure and scene-parse have no imports at all).

const CAL = evalModule('js/calendar-pure.js', { Date: FrozenDate });
const FREQ = evalModule('js/frequency-rule.js', { parseLocalDate: CAL.parseLocalDate, Date: FrozenDate });
const SCENE = evalModule('js/scene-parse.js', { Date: FrozenDate });
const PAO = evalModule('js/pao-pure.js', {});
const DEMO = evalModule('js/demo-data.js', {
  computeNextDue: FREQ.computeNextDue,
  parseSceneContent: SCENE.parseSceneContent,
  splitSceneIntoChunks: SCENE.splitSceneIntoChunks,
  localTimeZone: () => VIEWER_TZ,
  wallTimeToInstant: CAL.wallTimeToInstant,
  Date: FrozenDate,
});

// flashcards.js's retrievability (FSRS power curve), sliced verbatim
// as generate-memory-svg does, Math.pow rewritten to exact forms so
// node and bun render identically. Welcome reads the same function.
const RETR = (() => {
  const src = fs.readFileSync(path.join(REPO, 'js', 'flashcards.js'), 'utf-8');
  const start = src.indexOf('const DECAY');
  const end = src.indexOf('// Interval ≈ stability');
  if (start < 0 || end < 0) throw new Error('generate-today-svg: retrievability block not found in js/flashcards.js');
  const b = src.slice(start, end)
    .replace('Math.pow(0.9, 1 / -DECAY) - 1', '1 / (0.9 * 0.9) - 1')
    .replace('Math.pow(t / S * FACTOR + 1, -DECAY)', '1 / Math.sqrt(t / S * FACTOR + 1)');
  if (b.includes('Math.pow')) throw new Error('generate-today-svg: retrievability block changed');
  return new Function(`${b}\nreturn { retrievability };`)();
})();

function fail(msg) { throw new Error('generate-today-svg: ' + msg); }

// The demo dataset, exactly as the app seeds it (EN).
function extractDemoToday() {
  return DEMO.getDemoData('en');
}

// ── Category derivation (port of buildCatRows, js/main.js) ─────────
// Same derivation the TODOS/HABITS replicas use: categories are
// created from the items' `category` path strings in first-appearance
// order; the protected default ('' → General) takes
// GENERAL_CATEGORY_COLOR, every created row (sections included)
// takes the next DEFAULT_CATEGORY_PALETTE colour, sliced from
// js/state.js so the palette has a single source.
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

// Returns { byPath: Map<path, node>, bucketPaths: [paths in tree
// order] } — node: { path, name, color, kind: 'section'|'bucket' }.
// The General node has path '' and name 'General'.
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

// ── EN strings (js/i18n.js, welcome + shared keys) ─────────────────
const S = {
  goodAfternoon: 'Good afternoon',
  focusTodos: 'TODOs',
  habitsDue: 'Habits Due',
  flashcards: 'Memory Review',
  upcomingBirthdays: 'Upcoming Birthdays',
  stats: 'Overview',
  comingUp: 'Coming Up',
  allClear: 'All clear — nothing urgent',
  noHabitsDue: 'No habits due today',
  noBirthdays: 'No upcoming birthdays this week',
  cardsDue: n => `${n} cards due for review`,
  newCards: n => `${n} new cards`,
  practicedToday: n => `Practiced today (${n} cards reviewed)`,
  cardsStillDue: n => `${n} cards still due`,
  upToDate: "You're up to date!",
  avgRetrievability: 'Avg. retrievability',
  goToFlashcards: 'Practice now',
  continuePracticing: 'Continue practicing',
  chunksDue: n => `${n} chunks due`,
  newChunks: n => `${n} new chunks`,
  reviseNow: 'Revise',
  continueRevising: 'Continue revising',
  revisedToday: n => `Revised today (${n} chunks)`,
  chunksStillDue: n => `${n} chunks still due`,
  textsUpToDate: 'Texts up to date',
  paoReflexesDue: n => `${n} PAO reflexes due`, paoNewReflexes: n => `${n} new reflexes`,
  paoUpToDate: 'PAO reflexes up to date', trainPao: 'Train PAO',
  todayBirthday: 'Today!',
  tomorrowBirthday: 'Tomorrow',
  inDays: n => `in ${n} days`,
  turning: n => `Turning ${n}`,
  todosPending: 'TODOs pending',
  todosDoneWeek: 'Done this week',
  habitsDoneWeek: 'Habits this week',
  totalFlashcards: 'Memory',
  dueWord: 'due',
  eventsNext7: 'Events (next 7 days)',
  addTodo: 'Add a TODO...',
  addHabit: 'Add a habit...',
  today: 'Today',
  tomorrow: 'Tomorrow',
  yesterday: 'Yesterday',
  overdue: 'Overdue',
  due: 'Due',
  lastDone: 'Last Done',
  neverDone: 'Never done',
  awaiting: 'Awaiting schedule',
  shared: 'Shared',
};

const LC = loadLucideColors();
const EVENT_COLOR = oklchToHex(0.62, 0.13, 195); // --event-color
const PINK = '#ec4899'; // --pink (birthday chips)
const GREEN = '#22c55e';
const YELLOW = '#eab308';
const RED = '#ef4444';
const tabBand = key => TAB_DEFS.find(tab => tab.view === key).bandColor;

// ── Markdown (port of renderMd's visible structure, from the other
// generators): **bold**, *italic*, [label](url) links in the accent,
// `code` in DM Mono-less fallback (same face, muted bg skipped — the
// demo texts use none). Returns [{ text, bold, italic, link, code }].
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
function mdPlain(text) {
  return mdSegments(text).map(s => s.text).join('');
}
// Wrap md segments into lines of { segs: [{ text, ...flags, w }] } at
// (size, weight) — same word-wrap contract as the kit's wrapText but
// style-aware (bold words measure at 600, links at 500).
function wrapSegments(segs, maxW, size, baseWeight = 500, firstW = maxW) {
  const lines = [];
  let line = [];
  let lineW = 0;
  const spaceW = textWidth(' ', size, baseWeight);
  const flush = () => { lines.push(line); line = []; lineW = 0; };
  for (const seg of segs) {
    const weight = seg.bold ? 600 : baseWeight;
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
// Paint wrapped lines; returns the y after the last line.
function paintWrappedLines(out, lines, x, firstBaseline, lineH, size, fill, baseWeight = 500, firstX = x) {
  lines.forEach((words, li) => {
    let cx = li === 0 ? firstX : x;
    for (const word of words) {
      if (word.text !== ' ') {
        out.push(textEl(cx, firstBaseline + li * lineH, word.text, {
          size, weight: word.seg.bold ? 600 : baseWeight,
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
// habit_completions, flashcards, birthdays, events, texts,
// text_line_progress }. Demo rows arrive from getDemoData (habits
// already carry their computed next_due); showcase rows provide the
// same fields directly.
function normalizeData(data) {
  if (!data || typeof data !== 'object') fail('input must be a table-set object');
  const out = {};
  for (const key of ['todos', 'habits', 'habit_completions', 'flashcards', 'birthdays', 'events', 'texts', 'text_line_progress', 'flashcard_decks', 'pao_entries', 'pao_stats']) {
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
  // Privacy through the app's own chains (svg-kit), decided once on
  // the rows so every aggregated surface reads the same verdict.
  const privacy = makePrivacy(null, []);
  for (const [table, rows] of [['todos', out.todos], ['habits', out.habits], ['birthdays', out.birthdays], ['events', out.events]]) {
    for (const row of rows) row.masked = privacy.rowMasked(table, row);
  }
  return out;
}

// ── Derivations (ports of js/welcome.js renderWelcome) ───────────
function startOfDayMs(y, m, d) { return new Date(y, m, d).getTime(); }
const REF_Y = 2026, REF_M = 11, REF_D = 7;
const TODAY_START_MS = startOfDayMs(REF_Y, REF_M, REF_D);

function derive(data) {
  const todos = data.todos.slice().sort((a, b) =>
    ((a.sort_order ?? 0) - (b.sort_order ?? 0)) || String(a.created_at || '').localeCompare(String(b.created_at || '')));
  const habits = data.habits.slice().sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  const todoCats = buildCatIndex(data.todos);
  const habitCats = buildCatIndex(data.habits);
  const completions = data.habit_completions.slice().sort((a, b) => String(b.completed_at).localeCompare(String(a.completed_at)));
  const lastDoneByHabit = new Map();
  const countByHabit = new Map();
  for (const c of completions) {
    if (!lastDoneByHabit.has(c.habit_id)) lastDoneByHabit.set(c.habit_id, c.completed_at);
    countByHabit.set(c.habit_id, (countByHabit.get(c.habit_id) || 0) + 1);
  }

  // 1. Focus TODOs: flagged, or due today/overdue; not done/snoozed.
  const focusTodos = todos.filter(td => {
    if (td.done) return false;
    if (td.snooze_until && new Date(td.snooze_until) > REFERENCE_DATE) return false;
    if (td.priority && td.priority !== 'normal') return true;
    if (td.due_date) {
      const due = CAL.parseLocalDate(td.due_date);
      if (startOfDayMs(due.getFullYear(), due.getMonth(), due.getDate()) <= TODAY_START_MS) return true;
    }
    return false;
  });
  const priOrd = { urgent: 0, high: 1, medium: 2, low: 3 };
  focusTodos.sort((a, b) => {
    const pa = priOrd[a.priority] ?? 4;
    const pb = priOrd[b.priority] ?? 4;
    if (pa !== pb) return pa - pb;
    if (a.due_date && b.due_date) return CAL.compareDueDates(a.due_date, b.due_date);
    if (a.due_date) return -1;
    if (b.due_date) return 1;
    return 0;
  });
  // Group by category in first-appearance order.
  const focusGroups = [];
  const groupByPath = new Map();
  for (const td of focusTodos) {
    const node = catNode(todoCats, td);
    if (!groupByPath.has(node.path)) { const g = { node, items: [] }; groupByPath.set(node.path, g); focusGroups.push(g); }
    groupByPath.get(node.path).items.push(td);
  }

  // 2. Habits due: next_due <= today; not draft/snoozed/auto.
  const habitsDue = habits.filter(h => {
    if (h.is_draft) return false;
    if (!h.next_due) return false;
    if (CAL.isHabitSnoozed(h, REF_STR)) return false;
    if (h.is_auto) return false;
    const nd = CAL.parseLocalDate(h.next_due);
    return startOfDayMs(nd.getFullYear(), nd.getMonth(), nd.getDate()) <= TODAY_START_MS;
  });
  habitsDue.sort((a, b) => String(a.next_due).slice(0, 10).localeCompare(String(b.next_due).slice(0, 10)));
  const habitGroups = [];
  const hGroupByPath = new Map();
  for (const h of habitsDue) {
    const node = catNode(habitCats, h);
    if (!hGroupByPath.has(node.path)) { const g = { node, items: [] }; hGroupByPath.set(node.path, g); habitGroups.push(g); }
    hGroupByPath.get(node.path).items.push(h);
  }
  const habitsDueNavCount = habits.filter(h => {
    if (h.is_draft || !h.next_due) return false;
    const nd = CAL.parseLocalDate(h.next_due);
    return startOfDayMs(nd.getFullYear(), nd.getMonth(), nd.getDate()) <= TODAY_START_MS;
  }).length;

  // 3. Flashcards + texts. The app counts the root practice scope
  // only (a card or text whose deck is gone counts nowhere); this
  // seed shape cannot carry such an orphan — demo boot derives every
  // deck from the item strings and remaps deck_id by name
  // (setDemoCategoriesFromData) — so the arrays here are that scope.
  const fcDayStartMs = TODAY_START_MS + 6 * 3600000; // 06:00
  const dueCards = data.flashcards.filter(c => c.last_review && (!c.next_review || new Date(c.next_review) <= REFERENCE_DATE));
  const newCards = data.flashcards.filter(c => !c.last_review);
  const reviewedToday = data.flashcards.filter(c => c.last_review && new Date(c.last_review) >= new Date(fcDayStartMs));
  const practicedToday = reviewedToday.length >= 10;
  const reviewedCards = data.flashcards.filter(c => c.last_review && c.stability);
  let avgR = 0;
  if (reviewedCards.length) {
    avgR = reviewedCards.reduce((acc, c) => acc + RETR.retrievability(c.stability, c.last_review, REFERENCE_DATE.toISOString()), 0) / reviewedCards.length;
  }
  // Welcome counts only chunks a picker can serve: scene chunks
  // with none of the focus role's lines stay out.
  const textProgress = data.texts.flatMap(tx => {
    const rows = data.text_line_progress.filter(c => c.text_id === tx.id);
    if (!tx.focus_role) return rows;
    const chunks = SCENE.getTextChunks(tx);
    return rows.filter(c => (chunks[c.chunk_index] || []).some(ln => SCENE.sceneSpeakersEqual(ln.speaker, tx.focus_role)));
  });
  const textDueChunks = textProgress.filter(c => c.last_review && (!c.next_review || new Date(c.next_review) <= REFERENCE_DATE));
  const textNewChunks = textProgress.filter(c => !c.last_review);
  const textReviewedToday = textProgress.filter(c => c.last_review && new Date(c.last_review) >= new Date(fcDayStartMs));
  const flash = {
    due: dueCards.length, newCount: newCards.length,
    practicedToday, practicedCount: reviewedToday.length,
    avgR: reviewedCards.length ? avgR : null,
    total: data.flashcards.length,
    textDue: textDueChunks.length, textNew: textNewChunks.length,
    textTotalDue: textDueChunks.length + textNewChunks.length,
    textPracticedToday: textReviewedToday.length >= 1,
    textRevisedCount: textReviewedToday.length,
    textTotal: textProgress.length,
    hasTexts: data.texts.length > 0,
    ...(() => {
      // PAO grids with cells only (js/welcome.js): reflex counts are
      // the training menu's own pure counts, summed over the grids.
      const decks = data.flashcard_decks.filter(d => d.deck_type === 'pao'
        || data.pao_entries.some(e => e.deck_id === d.id));
      const filled = decks.map(d => {
        const entries = data.pao_entries.filter(e => e.deck_id === d.id);
        const stats = data.pao_stats.filter(r => entries.some(e => e.id === r.entry_id));
        return { filled: entries.length, ...PAO.paoReflexCounts(PAO.paoReflexItems(entries, stats), REFERENCE_DATE) };
      }).filter(d => d.filled > 0);
      return {
        hasPao: filled.length > 0,
        paoDue: filled.reduce((a, d) => a + d.due, 0),
        paoNew: filled.reduce((a, d) => a + d.fresh, 0),
        paoTotal: filled.reduce((a, d) => a + d.total, 0),
      };
    })(),
  };

  // 4. Birthdays in the next 7 days.
  const upcomingBirthdays = data.birthdays.map(b => {
    const bd = new Date(b.birthday + 'T00:00:00');
    let next = new Date(REF_Y, bd.getMonth(), bd.getDate());
    if (next.getTime() < TODAY_START_MS) next = new Date(REF_Y + 1, bd.getMonth(), bd.getDate());
    const daysUntil = Math.round((next.getTime() - TODAY_START_MS) / 86400000);
    let age = REF_Y - bd.getFullYear();
    const m = REF_M - bd.getMonth();
    if (m < 0 || (m === 0 && REF_D < bd.getDate())) age--;
    return { row: b, daysUntil, turningAge: age + (daysUntil === 0 ? 0 : 1), showAge: age > 0 };
  }).filter(b => b.daysUntil >= 0 && b.daysUntil <= 7)
    .sort((a, b) => a.daysUntil - b.daysUntil);

  // 5. Stats.
  const todosPending = todos.filter(td => !td.done).length;
  const dow = (new Date(REF_Y, REF_M, REF_D).getDay() + 6) % 7; // Mon = 0
  const weekStartMs = TODAY_START_MS - dow * 86400000;
  const todosDoneWeek = todos.filter(td => td.done && td.updated_at && new Date(td.updated_at) >= new Date(weekStartMs)).length;
  const weekAgoMs = REF_MS - 7 * 86400000;
  const habitCompletionsWeek = completions.filter(c => new Date(c.completed_at) >= new Date(weekAgoMs)).length;

  // 6. The calendar strip (collectRangeEvents port, all filters on).
  const strip = collectStrip(data, { todos, habits, todoCats, habitCats });
  const eventsNext7 = new Set();
  for (const evs of strip.values()) for (const ev of evs) if (ev.type === 'event') eventsNext7.add(ev.id);

  return {
    todos, habits, todoCats, habitCats, lastDoneByHabit, countByHabit,
    focusGroups, habitGroups, habitsDueNavCount, flash, upcomingBirthdays,
    stats: { todosPending, todosDoneWeek, habitCompletionsWeek, eventsNext7: eventsNext7.size },
    strip,
  };
}

// Port of collectRangeEvents (js/calendar.js) for the strip window:
// today + 6 days, the Calendar tab's funnel left at its defaults (all
// types on, no search).
function collectStrip(data, ctx) {
  const start = REF_STR;
  const end = CAL.addDays(REF_STR, 6);
  const map = new Map();
  const push = (date, ev) => {
    if (!map.has(date)) map.set(date, []);
    map.get(date).push(ev);
  };
  const today = REF_STR;

  for (const td of ctx.todos) {
    if (td.done) continue;
    const d = (td.due_date || '').slice(0, 10);
    if (!d) continue;
    const node = catNode(ctx.todoCats, td);
    const base = { type: 'todo', id: td.id, title: td.masked ? '' : (td.text || ''), masked: !!td.masked, catColor: node.color };
    const { overdue, mirrorToday } = CAL.todoCalendarPlacement(d, today, td.snooze_until, REFERENCE_DATE);
    if (d >= start && d <= end) push(d, { ...base, ...(overdue ? { overdue: true } : {}) });
    if (mirrorToday && today >= start && today <= end) push(today, { ...base, overdue: true, dueToday: true });
  }

  for (const h of ctx.habits) {
    if (h.is_draft || h.is_finished) continue;
    const rule = FREQ.normalizeFrequencyRule(h.frequency_rule || '');
    const node = catNode(ctx.habitCats, h);
    const base = { type: 'habit', id: h.id, title: h.masked ? '' : (h.name || ''), masked: !!h.masked, catColor: node.color };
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
    for (const occ of CAL.birthdaysInRange(b.birthday, start, end)) {
      // The sub mirrors collectRangeEvents: the localised turning
      // age (the replica is English: 'Turns {0}'), '' when masked.
      push(occ.date, { type: 'birthday', id: b.id, title: b.masked ? '' : (b.name || ''), sub: b.masked ? '' : `Turns ${occ.turningAge}`, masked: !!b.masked, avatar: b.masked ? null : (b.avatar_url || null), catColor: PINK });
    }
  }

  for (const ev of data.events) {
    const placements = CAL.eventDatesInRange(ev, start, end, VIEWER_TZ);
    if (!placements.length) continue;
    const base = {
      type: 'event', id: ev.id, title: ev.masked ? '' : (ev.title || ''), masked: !!ev.masked, catColor: EVENT_COLOR,
      allDay: !!ev.all_day,
      startTimeLabel: ev.all_day ? '' : CAL.instantToTimeStr(ev.start_ts, VIEWER_TZ),
      endTimeLabel: ev.all_day ? '' : CAL.instantToTimeStr(ev.end_ts, VIEWER_TZ),
    };
    for (const p of placements) push(p.date, { ...base, startsHere: p.startsHere, endsHere: p.endsHere });
  }

  const TYPE_ORDER = { birthday: 0, event: 1, todo: 2, habit: 3 };
  for (const evs of map.values()) evs.sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type]);
  return map;
}

// ── Geometry (measured on the live demo page, real DM Sans) ───────
const G = {
  containerX: 40, containerW: 1200, containerPadX: 16, containerPadTop: 16, containerPadBottom: 40,
  contentW: 1168,
  greetingH: 31, headerMargin: 16,
  shortcutsH: 23, shortcutsMargin: 20, chipGap: 6,
  gridGap: 14, colW: 577,
  sectionPadX: 20, sectionPadBottom: 18,
  sectionHeaderH: 46, sectionHeaderNavH: 50, sectionHeaderMargin: 12,
  sectionCapH: 750,
  quickAddMarginTop: 10, quickAddH: 32.3, selectW: 120, selectH: 29,
  itemsGap: 2, catLabelH: 24,
  itemPadY: 8, itemContentX: 15, itemContentRight: 13,
  todoTextSize: 13.76, todoTextLine: 18.6, todoRowMinH: 49.4,
  habitNameSize: 14.08, habitNameLine: 18.3, habitFreqSize: 12, habitFreqLine: 16,
  metaH: 17, metaGap: 8, blockGap: 4,
  chipH: 22, chipGap: 4,
  stripMarginTop: 6, stripGap: 6, cellPad: 6, cellHeadH: 22, cellHeadGap: 3,
  chipLine: 17.68, moreH: 13,
  flashCountsH: 18, flashDetailH: 17, flashBtnH: 32.4,
  birthdayMainH: 30, birthdayMetaH: 17,
  statCardPadTop: 14, statCardPadBottom: 12, statTopH: 25.6, statLabelH: 16, statGap: 10,
  memRowH: 20.8, memRowGap: 4,
  contentMargin: 12, bottomPad: 19, mainPadY: 16, habitRowMinH: 77.4,
};
// Phone overrides (<= 480px, measured live at 402 wide): the
// container fills the main padding, sections stack in one column
// with 38px headers (42px for the nav headers), content sits 10px
// under the header and 15px above the section foot, item rows use
// the 44px touch row, and the strip days stack full-width.
const G_PHONE = {
  containerPadX: 4, containerPadTop: 0, greetingH: 25, gridGap: 10,
  sectionHeaderH: 38, sectionHeaderNavH: 42, sectionPadX: 10,
  contentMargin: 10, bottomPad: 15, todoRowMinH: 44, habitRowMinH: 44,
  mainPadY: 6, selectW: 96,
};
const G_DESKTOP = {
  containerPadX: 16, containerPadTop: 16, greetingH: 31, gridGap: 14,
  sectionHeaderH: 46, sectionHeaderNavH: 50, sectionPadX: 20,
  contentMargin: 12, bottomPad: 19, todoRowMinH: 49.4, habitRowMinH: 77.4,
  mainPadY: 16, selectW: 120,
};
let PHONE = false;
// The welcome container is capped at 1200 and centred, so only its x
// (and, below the cap, its width) moves with the canvas width. Set by
// renderTodaySvg from the requested width.
let CONTENT_X = G.containerX + G.containerPadX; // 56 at 1280
let SECTION_CONTENT_W = G.contentW - 2 * G.sectionPadX - 2; // 1126 (inside borders)
let CANVAS_W = 1440;

function daysBetween(aStr, bStr) {
  const a = CAL.parseLocalDate(aStr);
  const b = CAL.parseLocalDate(bStr);
  return Math.round((startOfDayMs(b.getFullYear(), b.getMonth(), b.getDate()) - startOfDayMs(a.getFullYear(), a.getMonth(), a.getDate())) / 86400000);
}
function shortDate(dateStr) {
  const d = CAL.parseLocalDate(dateStr);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
function longDate(dateStr) {
  const d = CAL.parseLocalDate(dateStr);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}
function ordinalSuffix(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}
// Port of formatFrequency (js/habits.js) with the EN strings.
const DAY_LABELS = { Mon: 'Mon', Tue: 'Tue', Wed: 'Wed', Thu: 'Thu', Fri: 'Fri', Sat: 'Sat', Sun: 'Sun' };
function formatFrequency(rule) {
  if (!rule) return '';
  if (!FREQ.isStructuredRule(rule)) return rule;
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
    const pos = parts[2];
    const day = DAY_LABELS[parts[3]] || parts[3];
    return n === 1 ? `${pos} ${day} of each month` : `Every ${n} months on the ${pos} ${day}`;
  }
  if (rule.startsWith('yearly:')) {
    const [, md] = rule.split(':');
    const [mm, dd] = md.split('-').map(Number);
    const month = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][mm - 1];
    return `Every ${month} ${dd}`;
  }
  return rule;
}
function habitStatus(h) {
  if (h.is_finished) return 'finished';
  if (h.is_draft) return 'draft';
  if (CAL.isHabitSnoozed(h, REF_STR)) return 'snoozed';
  if (!h.next_due) return 'no-date';
  const diff = daysBetween(REF_STR, String(h.next_due).slice(0, 10));
  if (diff < 0) return 'overdue';
  if (diff === 0) return 'due-today';
  if (diff === 1) return 'due-tomorrow';
  if (diff <= 7) return 'due-soon';
  return 'on-track';
}
function duePresentation(h, status) {
  if (status === 'finished') return { icon: 'flag', iconSize: 16, text: 'Finished', color: T.muted, weight: 400, italic: false };
  if (status === 'draft') return { icon: 'file-text', iconSize: 16, text: 'Draft', color: T.muted, weight: 400, italic: true };
  if (status === 'snoozed') return { icon: 'moon', iconSize: 16, text: `Snoozed until ${longDate(h.snoozed_until)}`, color: T.muted, weight: 400, italic: false };
  if (!h.next_due) return { icon: null, iconSize: 0, text: S.awaiting, color: T.muted, weight: 400, italic: true };
  const diff = daysBetween(REF_STR, String(h.next_due).slice(0, 10));
  if (status === 'overdue') return { icon: 'alert-triangle', iconSize: 14, text: `${S.overdue} (${shortDate(h.next_due)}, ${Math.abs(diff)}d ago)`, color: RED, weight: 600, italic: false };
  if (status === 'due-today') return { icon: 'bell', iconSize: 16, text: 'Due today', color: YELLOW, weight: 500, italic: false };
  if (status === 'due-tomorrow') return { icon: 'calendar', iconSize: 16, text: `${S.tomorrow} (${shortDate(h.next_due)})`, color: YELLOW, weight: 500, italic: false };
  if (status === 'due-soon') return { icon: 'calendar', iconSize: 16, text: `${shortDate(h.next_due)} (in ${diff}d)`, color: YELLOW, weight: 400, italic: false };
  return { icon: 'circle-check', iconSize: 16, text: `${shortDate(h.next_due)} (in ${diff}d)`, color: GREEN, weight: 400, italic: false };
}
// Relative label for a completion instant (port of formatHabitRelative).
function habitRelative(iso) {
  const d = new Date(iso);
  const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const diff = daysBetween(dateStr, REF_STR);
  if (diff <= 0) return 'today';
  if (diff === 1) return 'yesterday';
  if (diff < 7) return `${diff}d ago`;
  if (diff < 30) return `${Math.floor(diff / 7)}w ago`;
  return `${Math.floor(diff / 30)}mo ago`;
}
function spanW(text, size, weight, icon, iconSize) {
  return (icon ? iconSize + 4 : 0) + textWidth(text, size, weight);
}
// Flow spans into lines at contentW (the .habit-meta / .todo-meta wrap).
function flowSpans(spans, contentW) {
  const lines = [];
  let line = [], lineW = 0;
  for (const s of spans) {
    if (line.length && lineW + G.metaGap + s.w > contentW) { lines.push(line); line = []; lineW = 0; }
    lineW += (line.length ? G.metaGap : 0) + s.w;
    line.push(s);
  }
  if (line.length) lines.push(line);
  return lines;
}
function paintSpanLine(out, spans, x, yTop, lineH) {
  let cx = x;
  for (const s of spans) {
    if (s.icon) {
      out.push(iconSvg(s.icon, s.iconSize, LC[s.icon], cx, yTop + (lineH - s.iconSize) / 2));
      cx += s.iconSize + 4;
    }
    out.push(textEl(cx, baseline(yTop, lineH, s.size), s.text, { size: s.size, weight: s.weight, fill: s.color, italic: s.italic || undefined }));
    cx += textWidth(s.text, s.size, s.weight) + G.metaGap;
  }
}

// ── Attachment chips (the Welcome variant: no remove button, 22px) ─
function chipLayout(item, contentW) {
  const atts = Array.isArray(item.attachments) ? item.attachments : [];
  if (item.masked || !atts.length) return null; // filenames leak
  const chips = atts.map(a => {
    const name = a.name || '';
    const size = formatFileSize(a.size || 0);
    const w = textWidth(name, 12, 500) + textWidth(size, 12, 400) + 28;
    return { name, size, w };
  });
  const rows = [];
  let row = [], rowW = 0;
  for (const chip of chips) {
    const w = Math.min(chip.w, contentW);
    if (row.length && rowW + G.chipGap + w > contentW) { rows.push(row); row = []; rowW = 0; }
    rowW += (row.length ? G.chipGap : 0) + w;
    row.push({ ...chip, w });
  }
  if (row.length) rows.push(row);
  return { rows, height: rows.length * G.chipH + (rows.length - 1) * G.chipGap };
}
function paintChips(out, layout, x, y, contentW) {
  layout.rows.forEach((row, ri) => {
    let cx = x;
    const cy = y + ri * (G.chipH + G.chipGap);
    for (const chip of row) {
      out.push(pathEl(roundRectPath(cx, cy, chip.w, G.chipH, 6, 6, 6, 6), T.surface2, `stroke="${T.border}"`));
      out.push(iconSvg('paperclip', 12, LC['paperclip'], cx + 5, cy + (G.chipH - 12) / 2));
      const nameW = textWidth(chip.name, 12, 500);
      out.push(textEl(cx + 20, baseline(cy, G.chipH, 12), chip.name, { size: 12, weight: 500, fill: T.accent }));
      out.push(textEl(cx + 20 + nameW + 3, baseline(cy, G.chipH, 12), chip.size, { size: 12, fill: T.muted }));
      cx += chip.w + G.chipGap;
    }
  });
}

// ── Shared badge (same component as the other tabs) ────────────────
function paintSharedBadge(out, x, y, groupName, masked) {
  const label = masked ? '' : (groupName || S.shared); // badge stays, group name goes
  const w = 8 + 12 + 4 + textWidth(label, 10.88, 500) + 8;
  out.push(pathEl(roundRectPath(x, y, w, 21.2, 9, 9, 9, 9), mixSrgb(T.accent, T.surface, 12), `stroke="${mixSrgb(T.accent, T.surface, 25)}"`));
  out.push(iconSvg('users', 12, LC['users'], x + 8, y + (21.2 - 12) / 2));
  out.push(textEl(x + 24, baseline(y, 21.2, 10.88), label, { size: 10.88, weight: 500, fill: T.accent }));
  return w;
}

// ── Item layouts ────────────────────────────────────────────────────
// Truncation port (truncateWithShowMore, js/utils.js): texts longer
// than 150 visible characters, or containing a newline, render as
// the first line cut at 150 visible characters (link labels count,
// link syntax does not); the painter appends the '…' + drawn ▼
// toggle after the last line (DM Sans has no ▼ glyph).
function truncateText(text) {
  const firstLine = text.split('\n')[0];
  if (mdPlain(firstLine).length <= 150 && !text.includes('\n')) return text;
  let cut = '', vis = 0, last = 0, m;
  const linkRe = /\[([^\]]*)\]\([^)]*\)/g;
  while ((m = linkRe.exec(firstLine)) !== null) {
    const plain = firstLine.slice(last, m.index);
    if (vis + plain.length >= 150) { cut += plain.slice(0, 150 - vis); vis = 150; break; }
    cut += plain; vis += plain.length;
    if (vis + m[1].length > 150) { cut += ''; vis = 150; break; }
    cut += m[0]; vis += m[1].length;
    last = m.index + m[0].length;
  }
  if (vis < 150) cut += firstLine.slice(last, last + (150 - vis));
  return cut;
}
function isTruncated(text) {
  return text.includes('\n') || mdPlain(text.split('\n')[0]).length > 150;
}
// The ▼ affordance of a collapsed text (drawn, as in the other replicas).
function caretDown(out, cx, cy, fill) {
  out.push(`<path d="M ${r1(cx - 4)} ${r1(cy - 3)} H ${r1(cx + 4)} L ${r1(cx)} ${r1(cy + 3.4)} Z" fill="${fill}"/>`);
}
function todoDueInfo(td) {
  if (!td.due_date) return null;
  const label = todoRelativeLabel(td.due_date);
  if (CAL.isDueOverdue(td.due_date, REFERENCE_DATE) && !td.done) {
    return { icon: 'alert-triangle', iconSize: 14, text: `${S.overdue} (${label})`, color: RED, weight: 500 };
  }
  if (CAL.isDueSoon(td.due_date, REFERENCE_DATE)) {
    return { icon: 'bell', iconSize: 16, text: `${S.due} ${label}`, color: YELLOW, weight: 400 };
  }
  return { icon: 'calendar', iconSize: 16, text: label, color: T.muted, weight: 400 };
}
function todoRelativeLabel(due) {
  const dayDiff = (d) => Math.round((startOfDayMs(d.getFullYear(), d.getMonth(), d.getDate()) - TODAY_START_MS) / 86400000);
  if (CAL.isDateOnly(due)) {
    const diff = dayDiff(CAL.parseLocalDate(due));
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Tomorrow';
    if (diff === -1) return 'Yesterday';
    if (diff > 1 && diff <= 7) return `in ${diff} days`;
    if (diff < -1 && diff >= -7) return `${-diff} days ago`;
    return shortDate(due);
  }
  const d = new Date(due);
  const diff = dayDiff(d);
  const time = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  if (diff === 0) return `Today at ${time}`;
  if (diff === 1) return `Tomorrow at ${time}`;
  if (diff === -1) return `Yesterday at ${time}`;
  if (diff > 1 && diff <= 7) return `in ${diff} days`;
  if (diff < -1 && diff >= -7) return `${-diff} days ago`;
  return `${shortDate(due)} at ${time}`;
}
const PRIO_COLORS = { urgent: RED, high: '#f97316', medium: YELLOW, low: '#3b82f6' };

function todoItemLayout(td, itemW) {
  const flagged = td.priority && td.priority !== 'normal';
  const bar = flagged ? PRIO_COLORS[td.priority] : null;
  const borderLeft = bar ? 3 : 1;
  const contentXOff = borderLeft + 12;
  const contentW = itemW - contentXOff - (1 + 12);
  const textW = contentW - 32 - 10; // flag + the row's two flex gaps
  const truncated = !td.masked && isTruncated(td.text);
  const lines = td.masked ? [[]] : wrapSegments(mdSegments(truncateText(td.text)), textW, G.todoTextSize);
  const rowH = Math.max(G.todoRowMinH, lines.length * G.todoTextLine);
  const chips = chipLayout(td, contentW);
  const due = todoDueInfo(td);
  let height = 1 + G.itemPadY + rowH + G.itemPadY + 1;
  if (td.shared_group) height += 21.2 + 4;
  if (chips) height += G.blockGap + chips.height;
  if (due) height += G.blockGap + G.metaH;
  return { td, bar, itemW, contentXOff, contentW, lines, truncated, rowH, chips, due, height };
}

const HABIT_BAR_COLORS = { overdue: RED, 'due-today': YELLOW, 'due-tomorrow': YELLOW, 'due-soon': YELLOW, 'on-track': '#10b981', 'no-date': '#71717a', snoozed: null, draft: null, finished: null };
const HABIT_OPACITY = { overdue: 1, 'due-today': 1, 'due-tomorrow': 0.95, 'due-soon': 0.9, 'on-track': 0.85, 'no-date': 0.7, snoozed: 0.65, draft: 0.55, finished: 0.55 };

function habitItemLayout(h, itemW, ctx) {
  const status = habitStatus(h);
  const bar = HABIT_BAR_COLORS[status];
  const borderLeft = bar ? 3 : 1;
  const contentXOff = borderLeft + 12;
  const contentW = itemW - contentXOff - (1 + 12);
  const infoW = contentW - 10;
  const names = h.masked ? [[]] : wrapSegments(mdSegments(h.name), infoW, G.habitNameSize);
  const rule = FREQ.normalizeFrequencyRule(h.frequency_rule || '');
  // A structured rule is schedule and stays; a free-text one masks.
  const freqMasked = !!(h.masked && rule && !FREQ.isStructuredRule(rule));
  const freqText = formatFrequency(rule);
  const freqLines = freqMasked ? [null] : (freqText ? wrapText(freqText, infoW, G.habitFreqSize, 400) : []);
  const infoH = names.length * G.habitNameLine + 2 + freqLines.length * G.habitFreqLine;
  const rowH = Math.max(infoH, G.habitRowMinH); // 7 action buttons → 3 grid rows
  const chips = chipLayout(h, contentW);
  const due = duePresentation(h, status);
  const spans = [{
    ...due, size: 13.12,
    w: spanW(due.text, 13.12, due.weight, due.icon, due.iconSize),
    h: due.iconSize === 14 ? 16 : 17,
  }];
  if (!h.is_draft) {
    const lastIso = ctx.lastDoneByHabit.get(h.id);
    const lastText = lastIso
      ? `${S.lastDone}: ${new Date(lastIso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} (${habitRelative(lastIso)})`
      : S.neverDone;
    spans.push({ icon: null, iconSize: 0, text: lastText, size: 13.12, weight: 400, color: T.muted, italic: false, w: textWidth(lastText, 13.12, 400), h: 17 });
  }
  const metaLines = flowSpans(spans, contentW);
  const metaH = metaLines.reduce((a, l) => a + Math.max(...l.map(s => s.h)), 0) + 4 * (metaLines.length - 1);
  let height = 1 + G.itemPadY + rowH + G.blockGap + metaH + G.itemPadY + 1;
  if (h.shared_group) height += 21.2 + 4;
  if (chips) height += G.blockGap + chips.height;
  return { h, status, bar, itemW, contentXOff, contentW, infoW, names, freqLines, infoH, rowH, chips, metaLines, metaH, height };
}

// ── Item painters ───────────────────────────────────────────────────
let clipSeq = 0;
function paintItemBody(out, x, y, w, h, barColor) {
  const clipId = 'wclip' + (++clipSeq);
  out.push(`<clipPath id="${clipId}"><path d="${roundRectPath(x, y, w, h, 8, 8, 8, 8)}"/></clipPath>`);
  out.push(`<g clip-path="url(#${clipId})">`);
  out.push(rect(x, y, w, h, T.surface));
  if (barColor) out.push(rect(x, y, 3, h, barColor));
  out.push('</g>');
  out.push(pathEl(roundRectPath(x, y, w, h, 8, 8, 8, 8), 'none', `stroke="${T.border}"`));
}
function paintTodoItem(out, lay, x, y) {
  const { td } = lay;
  paintItemBody(out, x, y, lay.itemW, lay.height, lay.bar);
  let cy = y + 1 + G.itemPadY;
  const contentX = x + lay.contentXOff;
  if (td.shared_group) { paintSharedBadge(out, contentX, cy, td.shared_group, td.masked); cy += 21.2 + 4; }
  const rowY = cy;
  // Flag button (centred in the row)
  const flagged = td.priority && td.priority !== 'normal';
  const flagIcon = td.priority === 'urgent' ? 'alert-triangle' : 'flag';
  const flagColor = flagged ? PRIO_COLORS[td.priority] : T.muted;
  out.push(iconSvg(flagIcon, 14, flagged ? flagColor : LC['flag'], contentX + 4, rowY + (lay.rowH - 21) / 2 + 3.5));
  const textX = contentX + 32;
  const textTop = rowY + (lay.rowH - lay.lines.length * G.todoTextLine) / 2;
  const firstBase = baseline(textTop, G.todoTextLine, G.todoTextSize);
  if (td.masked) paintMaskedLabel(out, textX, textTop, G.todoTextLine, { size: G.todoTextSize, weight: 500, fill: T.text });
  else paintWrappedLines(out, lay.lines, textX, firstBase, G.todoTextLine, G.todoTextSize, T.text);
  if (lay.truncated) {
    const lastLine = lay.lines[lay.lines.length - 1].slice();
    if (lastLine.length && lastLine[lastLine.length - 1].text === ' ') lastLine.pop();
    const endX = textX + lastLine.reduce((a, w) => a + w.w, 0);
    const lastTop = textTop + (lay.lines.length - 1) * G.todoTextLine;
    out.push(textEl(endX + 2, baseline(lastTop, G.todoTextLine, G.todoTextSize), '…', { size: G.todoTextSize, fill: T.muted }));
    caretDown(out, endX + 2 + textWidth('…', G.todoTextSize, 500) + 7, lastTop + G.todoTextLine / 2, T.accent);
  }
  cy += lay.rowH;
  if (lay.chips) { cy += G.blockGap; paintChips(out, lay.chips, contentX, cy, lay.contentW); cy += lay.chips.height; }
  if (lay.due) {
    cy += G.blockGap;
    paintSpanLine(out, [{ ...lay.due, size: 13.12, w: 0, h: G.metaH }], contentX, cy, G.metaH);
    cy += G.metaH;
  }
  return lay.height;
}
function paintHabitItem(out, lay, x, y) {
  const { h } = lay;
  const opacity = HABIT_OPACITY[lay.status];
  if (opacity < 1) out.push(`<g opacity="${opacity}">`);
  paintItemBody(out, x, y, lay.itemW, lay.height, lay.bar);
  let cy = y + 1 + G.itemPadY;
  const contentX = x + lay.contentXOff;
  if (h.shared_group) { paintSharedBadge(out, contentX, cy, h.shared_group, h.masked); cy += 21.2 + 4; }
  const rowY = cy;
  const infoY = rowY + (lay.rowH - lay.infoH) / 2;
  const nameBase = baseline(infoY, G.habitNameLine, G.habitNameSize);
  if (h.masked) paintMaskedLabel(out, contentX, infoY, G.habitNameLine, { size: G.habitNameSize, weight: 600, fill: T.text });
  else paintNameLines(out, lay.names, contentX, nameBase, G.habitNameLine, G.habitNameSize, T.text);
  lay.freqLines.forEach((line, i) => {
    const top = infoY + lay.names.length * G.habitNameLine + 2 + i * G.habitFreqLine;
    if (line === null) paintPrivacyMask(out, contentX, baseline(top, G.habitFreqLine, G.habitFreqSize), { size: G.habitFreqSize, fill: T.muted });
    else out.push(textEl(contentX, baseline(top, G.habitFreqLine, G.habitFreqSize), line, { size: G.habitFreqSize, fill: T.muted, italic: true }));
  });
  cy += lay.rowH;
  if (lay.chips) { cy += G.blockGap; paintChips(out, lay.chips, contentX, cy, lay.contentW); cy += lay.chips.height; }
  cy += G.blockGap;
  for (const line of lay.metaLines) {
    const lh = Math.max(...line.map(s => s.h));
    paintSpanLine(out, line, contentX, cy, lh);
    cy += lh + 4;
  }
  if (HABIT_OPACITY[lay.status] < 1) out.push('</g>');
  return lay.height;
}

// ── Section painters ────────────────────────────────────────────────
const r1 = (n) => Math.round(n * 10) / 10;
function paintNameLines(out, lines, x, firstBaseline, lineH, size, fill) {
  lines.forEach((words, li) => {
    let cx = x;
    for (const word of words) {
      if (word.text !== ' ') {
        out.push(textEl(cx, firstBaseline + li * lineH, word.text, {
          size, weight: word.seg.bold ? 700 : 600,
          fill: word.seg.link ? T.accent : fill,
          italic: word.seg.italic || undefined,
        }));
      }
      cx += word.w;
    }
  });
}
function paintSectionFrame(out, x, y, w, h, color, headerH) {
  out.push(pathEl(roundRectPath(x, y, w, h, 11, 11, 11, 11), mixSrgb(color, T.surface, 6), `stroke="${T.border}"`));
  out.push(pathEl(roundRectPath(x, y, w, headerH, 11, 11, 0, 0), color));
}
function paintSectionTitle(out, x, y, headerH, icon, title, color) {
  const on = onColorFor(color);
  out.push(iconSvg(icon, 18, on, x + 21, y + (headerH - 18) / 2));
  out.push(textEl(x + 47, baseline(y, headerH, 15.2), title, { size: 15.2, weight: 600, fill: on }));
  return x + 47 + textWidth(title, 15.2, 600);
}
function paintNavButton(out, x, y, w, on, painter) {
  const [r, g, b] = hexToRgb(on);
  out.push(pathEl(roundRectPath(x, y, w, 24, 8, 8, 8, 8), 'none', `stroke="rgba(${r},${g},${b},0.45)"`));
  painter(x, y, w);
}
// The bucket picker's closed trigger (js/bucket-picker.js): 10px
// bucket dot, name, Lucide chevron — measured 120x29, 96 wide phone.
function paintQuickAdd(out, x, y, w, kind, cat) {
  const selectY = y + (G.quickAddH - G.selectH) / 2;
  out.push(pathEl(roundRectPath(x, selectY, G.selectW, G.selectH, 6, 6, 6, 6), T.surface, `stroke="${T.border}"`));
  let label = cat.name;
  while (label.length > 1 && textWidth(label, 13.12, 400) > G.selectW - 54) label = label.slice(0, -2) + '…';
  out.push(`<circle cx="${r1(x + 13)}" cy="${r1(selectY + G.selectH / 2)}" r="5" fill="${cat.color}"/>`);
  out.push(textEl(x + 25, baseline(selectY, G.selectH, 13.12), label, { size: 13.12, fill: T.text }));
  out.push(iconSvg('chevron-down', 14, T.muted, x + G.selectW - 22, selectY + (G.selectH - 14) / 2));
  const inputX = x + G.selectW + 6;
  const tailW = kind === 'todos' ? 6 + 32 + 6 + 32 + 6 + 30 : 6 + 30;
  const inputW = w - G.selectW - 6 - tailW;
  out.push(pathEl(roundRectPath(inputX, y, inputW, G.quickAddH, 6, 6, 6, 6), T.surface, `stroke="${T.border}"`));
  out.push(textEl(inputX + 12, baseline(y, G.quickAddH, 13.12), kind === 'todos' ? S.addTodo : S.addHabit, { size: 13.12, fill: T.muted }));
  let bx = inputX + inputW + 6;
  if (kind === 'todos') {
    out.push(pathEl(roundRectPath(bx, y + (G.quickAddH - 32) / 2, 32, 32, 6, 6, 6, 6), T.surface, `stroke="${T.border}"`));
    out.push(iconSvg('flag', 16, '#eab308', bx + 8, y + (G.quickAddH - 16) / 2));
    bx += 38;
    out.push(pathEl(roundRectPath(bx, y + (G.quickAddH - 32) / 2, 32, 32, 6, 6, 6, 6), T.surface, `stroke="${T.border}"`));
    out.push(iconSvg('calendar', 16, LC['calendar'], bx + 8, y + (G.quickAddH - 16) / 2));
    bx += 38;
  }
  out.push(pathEl(roundRectPath(bx, y + (G.quickAddH - 28) / 2, 30, 28, 6, 6, 6, 6), T.surface, `stroke="${T.border}"`));
  out.push(textEl(bx + 15, baseline(y + (G.quickAddH - 28) / 2, 28, 14.08), '+', { size: 14.08, weight: 600, fill: T.text, anchor: 'middle' }));
}
function paintCatLabel(out, x, y, color, label) {
  out.push(`<circle cx="${r1(x + 4)}" cy="${r1(y + 12)}" r="4" fill="${color}"/>`);
  out.push(textEl(x + 14, baseline(y + 6, 16, 12), label.toUpperCase(), { size: 12, weight: 600, fill: color, spacing: 0.36 }));
}
function paintEmptyText(out, x, y, w, text) {
  out.push(textEl(x + w / 2, baseline(y, 26.3, 14.08), text, { size: 14.08, fill: T.muted, italic: true, anchor: 'middle' }));
}
// Stack of elements (labels + items) clipped to the items area, with
// the scroll-edge shadow when the content overflows. The shadow runs
// full-bleed since v2.34.6: the app's .welcome-items takes the
// section's padding into itself, so the strip spans the section's
// inner width (border to border) while the items stay inset.
function paintItemsColumn(out, x, y, w, areaH, elements) {
  const total = 2 + elements.reduce((a, e) => a + e.h, 0) + 2 * (elements.length - 1);
  const clipId = 'wclip' + (++clipSeq);
  out.push(`<clipPath id="${clipId}"><rect x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(areaH)}"/></clipPath>`);
  out.push(`<g clip-path="url(#${clipId})">`);
  let cy = y + 2;
  for (const e of elements) { e.paint(x, cy); cy += e.h + 2; }
  out.push('</g>');
  if (total > areaH) out.push(rect(x - G.sectionPadX, y + areaH - 14, w + 2 * G.sectionPadX, 14, 'url(#wedge)'));
  return total;
}
function itemsSectionHeight(groups, headerH) {
  if (!groups.length) return headerH + 42.3 + 26.3 + G.bottomPad;
  let elements = 0, sum = 0;
  for (const g of groups) { elements += 1 + g.layouts.length; sum += 24 + g.layouts.reduce((a, l) => a + l.height, 0); }
  const contentH = 2 + sum + 2 * (elements - 1);
  return Math.min(headerH + 42.3 + contentH + G.bottomPad, G.sectionCapH);
}
function paintItemsSection(out, x, y, w, color, icon, title, kind, groups, paintItem, emptyText, firstCat, stretchH) {
  const headerH = G.sectionHeaderH;
  const sectionH = Math.max(itemsSectionHeight(groups.map(g => ({ layouts: g.layouts })), headerH), stretchH || 0);
  paintSectionFrame(out, x, y, w, sectionH, color, headerH);
  paintSectionTitle(out, x, y, headerH, icon, title, color);
  paintQuickAdd(out, x + G.sectionPadX + 1, y + headerH + G.quickAddMarginTop, w - 2 * (G.sectionPadX + 1), kind, firstCat);
  const itemsY = y + headerH + 42.3;
  const contentW = w - 2 * (G.sectionPadX + 1);
  if (!groups.length) { paintEmptyText(out, x + G.sectionPadX + 1, itemsY, contentW, emptyText); return sectionH; }
  const elements = [];
  for (const g of groups) {
    elements.push({ h: G.catLabelH, paint: (ex, ey) => paintCatLabel(out, ex, ey, g.node.color, g.node.path || 'General') });
    for (const lay of g.layouts) elements.push({ h: lay.height, paint: (ex, ey) => paintItem(out, lay, ex, ey) });
  }
  paintItemsColumn(out, x + G.sectionPadX + 1, itemsY, contentW, sectionH - headerH - 42.3 - G.bottomPad, elements);
  return sectionH;
}
function firstCat(cats) {
  const node = cats.byPath.get(cats.bucketPaths[0]);
  return node || { name: 'General', color: GENERAL_COLOR };
}

// ── Calendar strip ──────────────────────────────────────────────────
const DOWS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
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
// A strip chip's text, phone and desktop alike. The strip paints the
// calendar's own day cells, so a multi-day event carries the same
// symmetric arrows and times here. Masked chips keep those marks and
// their colour, with no eye — the cell opens the day panel, and the
// eye lives there (js/calendar.js).
function paintStripChipText(out, chip, chipX, chipY) {
  const base = baseline(chipY + 1, G.chipLine, 13.6);
  let mx = chipX + 8; // 3px edge + 5px padding
  const leadPainted = paintCalChipLead(out, chip.parts, mx, base, { size: 13.6, fill: T.text });
  const firstX = mx + (leadPainted ? leadPainted + CAL_CHIP_GAP : 0);
  let titleBoxW;
  if (chip.e.masked) {
    paintPrivacyMask(out, firstX, base, { size: 13.6, fill: T.text });
    titleBoxW = chip.titleW;
  } else {
    paintWrappedLines(out, chip.lines, mx, base, G.chipLine, 13.6, T.text, 400, firstX);
    titleBoxW = calChipTitleBoxWidth(chip.lines, chip.titleW);
  }
  if (chip.parts.trailingArrow) paintCalChipArrow(out, mx + titleBoxW + CAL_CHIP_GAP, base, { size: 13.6, fill: T.text });
}
function buildStripCells(ctx) {
  const cellW = PHONE ? SECTION_CONTENT_W : (SECTION_CONTENT_W - 6 * G.stripGap) / 7;
  // Available text width: cell minus its border (2) and padding,
  // minus the chip's edge + padding (3+5 left, 3+3 right — the reserved overdue edge).
  const textW = cellW - 2 - 2 * G.cellPad - 14;
  const cells = [];
  for (let i = 0; i < 7; i++) {
    const dateStr = CAL.addDays(REF_STR, i);
    const entries = ctx.strip.get(dateStr) || [];
    const chips = entries.slice(0, 3).map(e => {
      // Chip text is weight 400 in the app (.cal-chip inherits the
      // body weight); at 500 borderline titles wrap that the browser
      // keeps on one line.
      const parts = chipParts(e);
      const titleW = Math.max(8, textW - calChipTrailingReservedWidth(parts));
      const leadW = calChipLeadReservedWidth(parts, 13.6);
      const lines = e.masked ? [[]] : wrapSegments(chipTitleSegs(e), titleW, 13.6, 400, Math.max(8, titleW - leadW)).slice(0, 2);
      return { e, lines, parts, titleW, h: 2 + lines.length * G.chipLine };
    });
    let chipsH = chips.reduce((a, c) => a + c.h, 0) + 2 * Math.max(0, chips.length - 1);
    if (entries.length > 3) chipsH += 2 + G.moreH;
    const contentH = 1 + G.cellPad + G.cellHeadH + G.cellHeadGap + chipsH + G.cellPad + 1;
    cells.push({ dateStr, entries, chips, contentH, isToday: i === 0, dayNum: REF_D + i, dow: DOWS[new Date(REF_Y, REF_M, REF_D + i).getDay()] });
  }
  const cellH = Math.max(92, ...cells.map(c => c.contentH));
  // Phone: days stack full-width, each at its own height (92px
  // .cal-day min-height), with a 4px gap.
  const stackH = cells.reduce((a, c) => a + Math.max(92, c.contentH), 0) + 4 * (cells.length - 1);
  return { cells, cellH, cellW, stackH };
}
function stripSectionHeight(sc) { return G.sectionHeaderNavH + G.contentMargin + G.stripMarginTop + sc.cellH + G.bottomPad; }
function paintStripSection(out, x, y, w, sc) {
  const headerH = G.sectionHeaderNavH;
  if (PHONE) {
    const natural = headerH + G.contentMargin + G.stripMarginTop + sc.stackH + G.bottomPad;
    const sectionH = Math.min(natural, G.sectionCapH);
    paintSectionFrame(out, x, y, w, sectionH, T.accent, headerH);
    const titleEnd = paintSectionTitle(out, x, y, headerH, 'calendar-days', S.comingUp, T.accent);
    const contentRight = x + w - (G.sectionPadX + 1);
    const todayBtnW = textWidth(S.today, 12.48, 500) + 20;
    const navW = 28 + 4 + todayBtnW + 4 + 28;
    const navX = contentRight - navW;
    const navY = y + (headerH - 24) / 2;
    paintNavButton(out, navX, navY, 28, onColorFor(T.accent), (bx, by) => out.push(iconSvg('chevron-left', 14, '#ffffff', bx + 7, by + 5)));
    paintNavButton(out, navX + 32, navY, todayBtnW, onColorFor(T.accent), (bx, by, bw) => out.push(textEl(bx + bw / 2, baseline(by, 24, 12.48), S.today, { size: 12.48, weight: 500, fill: '#ffffff', anchor: 'middle' })));
    paintNavButton(out, navX + 36 + todayBtnW, navY, 28, onColorFor(T.accent), (bx, by) => out.push(iconSvg('chevron-right', 14, '#ffffff', bx + 7, by + 5)));
    // The strip scrolls inside the capped section on phone; the
    // replica shows the unscrolled top, clipped at the section foot.
    const stripY = y + headerH + G.contentMargin + G.stripMarginTop;
    const clipId = 'wclip' + (++clipSeq);
    out.push(`<clipPath id="${clipId}"><rect x="${r1(x + 1)}" y="${r1(stripY)}" width="${r1(w - 2)}" height="${r1(y + sectionH - G.bottomPad - stripY)}"/></clipPath>`);
    out.push(`<g clip-path="url(#${clipId})">`);
    let cy = stripY;
    for (const cell of sc.cells) {
      const cx = x + G.sectionPadX + 1;
      const cellH = Math.max(92, cell.contentH);
      out.push(pathEl(roundRectPath(cx, cy, sc.cellW, cellH, 10, 10, 10, 10), T.surface, `stroke="${T.border}"`));
      const headY = cy + 1 + G.cellPad;
      if (cell.isToday) {
        out.push(`<circle cx="${r1(cx + G.cellPad + 11)}" cy="${r1(headY + 11)}" r="11" fill="${T.accent}"/>`);
        out.push(textEl(cx + G.cellPad + 11, baseline(headY, G.cellHeadH, 13.6), String(cell.dayNum), { size: 13.6, weight: 600, fill: '#ffffff', anchor: 'middle' }));
      } else {
        out.push(textEl(cx + G.cellPad + 11, baseline(headY, G.cellHeadH, 13.6), String(cell.dayNum), { size: 13.6, weight: 600, fill: T.muted, anchor: 'middle' }));
      }
      out.push(textEl(cx + G.cellPad + 28, baseline(headY, G.cellHeadH, 10.88), cell.dow, { size: 10.88, weight: 600, fill: T.muted, spacing: 0.4352 }));
      let chipY = headY + G.cellHeadH + G.cellHeadGap;
      for (const chip of cell.chips) {
        const chipX = cx + G.cellPad;
        const chipW = sc.cellW - 2 * G.cellPad;
        const bg = mixSrgb(chip.e.catColor, T.surface, 14);
        out.push(pathEl(roundRectPath(chipX, chipY, chipW, chip.h, 2, 2, 2, 2), bg));
        // Category edge, not a dot (.cal-chip); overdue is the red right edge.
        out.push(pathEl(roundRectPath(chipX, chipY, 3, chip.h, 2, 0, 0, 2), chip.e.catColor));
        if (chip.e.overdue) out.push(pathEl(roundRectPath(chipX + chipW - 3, chipY, 3, chip.h, 0, 2, 2, 0), RED));
        paintStripChipText(out, chip, chipX, chipY);
        chipY += chip.h + 2;
      }
      if (cell.entries.length > 3) {
        out.push(textEl(cx + G.cellPad + 6, baseline(chipY, G.moreH, 10.56), `+${cell.entries.length - 3}`, { size: 10.56, fill: T.muted }));
      }
      cy += cellH + 4;
    }
    out.push('</g>');
    return sectionH;
  }
  const sectionH = stripSectionHeight(sc);
  paintSectionFrame(out, x, y, w, sectionH, T.accent, headerH);
  const titleEnd = paintSectionTitle(out, x, y, headerH, 'calendar-days', S.comingUp, T.accent);
  const contentRight = x + w - (G.sectionPadX + 1);
  const todayBtnW = textWidth(S.today, 12.48, 500) + 20;
  const navW = 28 + 4 + todayBtnW + 4 + 28;
  const navX = contentRight - navW;
  const monthText = REFERENCE_DATE.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  out.push(textEl((titleEnd + navX) / 2, baseline(y, headerH, 15.2), monthText, { size: 15.2, fill: '#ffffff', anchor: 'middle' }));
  const navY = y + (headerH - 24) / 2;
  paintNavButton(out, navX, navY, 28, onColorFor(T.accent), (bx, by) => out.push(iconSvg('chevron-left', 14, '#ffffff', bx + 7, by + 5)));
  paintNavButton(out, navX + 32, navY, todayBtnW, onColorFor(T.accent), (bx, by, bw) => out.push(textEl(bx + bw / 2, baseline(by, 24, 12.48), S.today, { size: 12.48, weight: 500, fill: '#ffffff', anchor: 'middle' })));
  paintNavButton(out, navX + 36 + todayBtnW, navY, 28, onColorFor(T.accent), (bx, by) => out.push(iconSvg('chevron-right', 14, '#ffffff', bx + 7, by + 5)));
  const stripY = y + headerH + G.contentMargin + G.stripMarginTop;
  sc.cells.forEach((cell, i) => {
    const cx = x + 21 + i * (sc.cellW + G.stripGap);
    out.push(pathEl(roundRectPath(cx, stripY, sc.cellW, sc.cellH, 10, 10, 10, 10), T.surface, `stroke="${T.border}"`));
    const headY = stripY + 1 + G.cellPad;
    if (cell.isToday) {
      out.push(`<circle cx="${r1(cx + G.cellPad + 11)}" cy="${r1(headY + 11)}" r="11" fill="${T.accent}"/>`);
      out.push(textEl(cx + G.cellPad + 11, baseline(headY, G.cellHeadH, 13.6), String(cell.dayNum), { size: 13.6, weight: 600, fill: '#ffffff', anchor: 'middle' }));
    } else {
      out.push(textEl(cx + G.cellPad + 11, baseline(headY, G.cellHeadH, 13.6), String(cell.dayNum), { size: 13.6, weight: 600, fill: T.muted, anchor: 'middle' }));
    }
    out.push(textEl(cx + G.cellPad + 28, baseline(headY, G.cellHeadH, 10.88), cell.dow, { size: 10.88, weight: 600, fill: T.muted, spacing: 0.4352 }));
    let chipY = headY + G.cellHeadH + G.cellHeadGap;
    for (const chip of cell.chips) {
      const chipX = cx + G.cellPad;
      const chipW = sc.cellW - 2 * G.cellPad;
      const bg = mixSrgb(chip.e.catColor, T.surface, 14);
      out.push(pathEl(roundRectPath(chipX, chipY, chipW, chip.h, 2, 2, 2, 2), bg));
      // Category edge, not a dot (.cal-chip); overdue is the red right edge.
      out.push(pathEl(roundRectPath(chipX, chipY, 3, chip.h, 2, 0, 0, 2), chip.e.catColor));
      if (chip.e.overdue) out.push(pathEl(roundRectPath(chipX + chipW - 3, chipY, 3, chip.h, 0, 2, 2, 0), RED));
      paintStripChipText(out, chip, chipX, chipY);
      chipY += chip.h + 2;
    }
    if (cell.entries.length > 3) {
      out.push(textEl(cx + G.cellPad + 6, baseline(chipY, G.moreH, 10.56), `+${cell.entries.length - 3}`, { size: 10.56, fill: T.muted }));
    }
  });
  return sectionH;
}

// ── Flashcards section ──────────────────────────────────────────────
function flashBlocks(f) {
  const blocks = [];
  const detail = (text) => ({ h: 17, mt: 4, mb: 0, paint: (out, x, y) => out.push(textEl(x, baseline(y, 17, 12.8), text, { size: 12.8, fill: T.muted })) });
  const doneLine = (text) => ({ h: 18.7, mt: 0, mb: 2, paint: (out, x, y) => {
    out.push(iconSvg('circle-check', 16, GREEN, x, y + (18.7 - 16) / 2));
    out.push(textEl(x + 22, baseline(y, 18.7, 14.4), text, { size: 14.4, weight: 500, fill: GREEN }));
  } });
  const counts = (dueText, newText) => ({ h: 18, mt: 0, mb: 4, paint: (out, x, y) => {
    if (dueText) out.push(textEl(x, baseline(y, 18, 14.4), dueText, { size: 14.4, weight: 500, fill: YELLOW }));
    if (newText) out.push(textEl(x + (dueText ? textWidth(dueText, 14.4, 500) + 10 : 0), baseline(y, 18, 14.4), newText, { size: 14.4, fill: T.muted }));
  } });
  const emptyLine = (text) => ({ h: 26.3, mt: 0, mb: 0, paint: (out, x, y, w) => paintEmptyText(out, x, y, w, text) });
  const btn = (label, primary, icon = 'play') => ({ h: G.flashBtnH, mt: 8, mb: 0, paint: (out, x, y, w) => {
    if (primary) out.push(pathEl(roundRectPath(x, y, w, G.flashBtnH, 8, 8, 8, 8), T.accent));
    else out.push(pathEl(roundRectPath(x, y, w, G.flashBtnH, 8, 8, 8, 8), T.surface, `stroke="${T.border}"`));
    out.push(iconSvg(icon, 14, primary ? '#ffffff' : LC[icon] || T.text, x + 16, y + (G.flashBtnH - 14) / 2));
    out.push(textEl(x + 36, baseline(y, G.flashBtnH, 13.12), label, { size: 13.12, weight: 600, fill: primary ? '#ffffff' : T.text }));
  } });
  const avg = f.avgR != null ? detail(`${S.avgRetrievability}: ${Math.round(f.avgR * 100)}%`) : null;
  if (f.practicedToday) {
    blocks.push(doneLine(S.practicedToday(f.practicedCount)));
    if (f.due > 0) blocks.push(detail(S.cardsStillDue(f.due)));
    if (avg) blocks.push(avg);
    if (f.due > 0) blocks.push(btn(S.continuePracticing, false));
  } else if (f.due + f.newCount > 0) {
    blocks.push(counts(S.cardsDue(f.due), S.newCards(f.newCount)));
    if (avg) blocks.push(avg);
    blocks.push(btn(S.goToFlashcards, true));
  } else {
    blocks.push(emptyLine(S.upToDate));
    if (avg) blocks.push(avg);
  }
  if (f.hasTexts) {
    blocks.push({ h: 1, mt: 8, mb: 8, paint: (out, x, y, w) => out.push(rect(x, y, w, 1, T.border)) });
    if (f.textPracticedToday) {
      blocks.push(doneLine(S.revisedToday(f.textRevisedCount)));
      if (f.textDue > 0) blocks.push(detail(S.chunksStillDue(f.textDue)));
      blocks.push(btn(S.continueRevising, false, 'book-open'));
    } else if (f.textTotalDue > 0) {
      blocks.push(counts(S.chunksDue(f.textDue), S.newChunks(f.textNew)));
      blocks.push(btn(S.reviseNow, true, 'book-open'));
    } else {
      blocks.push(emptyLine(S.textsUpToDate));
    }
  }
  if (f.hasPao) {
    blocks.push({ h: 1, mt: 8, mb: 8, paint: (out, x, y, w) => out.push(rect(x, y, w, 1, T.border)) });
    if (f.paoDue + f.paoNew > 0) {
      blocks.push(counts(f.paoDue ? S.paoReflexesDue(f.paoDue) : '', f.paoNew ? S.paoNewReflexes(f.paoNew) : ''));
    } else {
      blocks.push(doneLine(S.paoUpToDate));
    }
    // The button stays caught up (scenes and long numbers train
    // whatever the schedule says), secondary then, like the app.
    blocks.push(btn(S.trainPao, f.paoDue + f.paoNew > 0, 'layout-grid'));
  }
  return blocks;
}
function blocksHeight(blocks) { return blocks.reduce((a, b) => a + b.mt + b.h + b.mb, 0); }
function paintFlashSection(out, x, y, w, blocks, stretchH) {
  const headerH = G.sectionHeaderH;
  const sectionH = Math.max(headerH + G.contentMargin + blocksHeight(blocks) + G.bottomPad, stretchH || 0);
  paintSectionFrame(out, x, y, w, sectionH, tabBand('flashcards'), headerH);
  paintSectionTitle(out, x, y, headerH, 'brain', S.flashcards, tabBand('flashcards'));
  let cy = y + headerH + G.contentMargin;
  const contentW = w - 2 * (G.sectionPadX + 1);
  for (const b of blocks) { cy += b.mt; b.paint(out, x + G.sectionPadX + 1, cy, contentW); cy += b.h + b.mb; }
  return sectionH;
}

// ── Birthdays section ───────────────────────────────────────────────
function birthdayItemLayout(b) {
  const badgeText = b.daysUntil === 0 ? S.todayBirthday : b.daysUntil === 1 ? S.tomorrowBirthday : S.inDays(b.daysUntil);
  return {
    b, badgeText,
    nameW: b.row.masked ? maskedLabelWidth(14.4, 400) : textWidth(b.row.name || '', 14.4, 400),
    badgeW: textWidth(badgeText, 12, 400) + 14,
    height: 8 + G.birthdayMainH + (b.showAge && !b.row.masked ? 2 + G.birthdayMetaH : 0) + 8,
  };
}
function paintBirthdayItem(out, lay, x, y, sectionBg) {
  const { b } = lay;
  const grad = b.daysUntil === 0 ? 'url(#bdGradToday)' : 'url(#bdGrad)';
  out.push(`<circle cx="${r1(x + 25)}" cy="${r1(y + 8 + 15)}" r="15" fill="${grad}"/>`);
  out.push(iconSvg('user', 16, '#ffffff', x + 25 - 8, y + 8 + 15 - 8));
  const nameX = x + 10 + 38;
  // Masked, the name and the turning age go; the generic user disc
  // the replica already paints (never a photo) and the day label stay.
  if (b.row.masked) paintMaskedLabel(out, nameX, y + 8, G.birthdayMainH, { size: 14.4, fill: T.text });
  else out.push(textEl(nameX, baseline(y + 8, G.birthdayMainH, 14.4), b.row.name || '', { size: 14.4, fill: T.text }));
  const badgeX = nameX + lay.nameW + 8;
  const badgeY = y + 8 + (G.birthdayMainH - 17.6) / 2;
  out.push(pathEl(roundRectPath(badgeX, badgeY, lay.badgeW, 17.6, 4, 4, 4, 4), mixSrgb(T.accent, sectionBg, 12)));
  out.push(textEl(badgeX + lay.badgeW / 2, baseline(badgeY, 17.6, 12), lay.badgeText, { size: 12, fill: T.muted, anchor: 'middle' }));
  if (b.showAge && !b.row.masked) {
    out.push(textEl(nameX, baseline(y + 8 + G.birthdayMainH + 2, G.birthdayMetaH, 12.48), S.turning(b.turningAge), { size: 12.48, fill: T.muted }));
  }
  return lay.height;
}
function birthdaysSectionHeight(layouts) {
  if (!layouts.length) return G.sectionHeaderNavH + G.contentMargin + 26.3 + G.bottomPad;
  const contentH = 2 + layouts.reduce((a, l) => a + l.height, 0) + 2 * (layouts.length - 1);
  return Math.min(G.sectionHeaderNavH + G.contentMargin + contentH + G.bottomPad, G.sectionCapH);
}
function paintBirthdaysSection(out, x, y, w, layouts, stretchH) {
  const headerH = G.sectionHeaderNavH;
  const sectionH = Math.max(birthdaysSectionHeight(layouts), stretchH || 0);
  const color = tabBand('calendar');
  paintSectionFrame(out, x, y, w, sectionH, color, headerH);
  paintSectionTitle(out, x, y, headerH, 'cake', S.upcomingBirthdays, color);
  paintNavButton(out, x + w - (G.sectionPadX + 1) - 32, y + (headerH - 24) / 2, 32, onColorFor(color), (bx, by) => out.push(iconSvg('plus', 14, onColorFor(color), bx + 9, by + 5)));
  const itemsY = y + headerH + G.contentMargin;
  const contentW = w - 2 * (G.sectionPadX + 1);
  if (!layouts.length) { paintEmptyText(out, x + G.sectionPadX + 1, itemsY, contentW, S.noBirthdays); return sectionH; }
  const sectionBg = mixSrgb(color, T.surface, 6);
  const elements = layouts.map(lay => ({ h: lay.height, paint: (ex, ey) => paintBirthdayItem(out, lay, ex, ey, sectionBg) }));
  paintItemsColumn(out, x + G.sectionPadX + 1, itemsY, contentW, sectionH - headerH - G.contentMargin - G.bottomPad, elements);
  return sectionH;
}

// ── Overview (stats) section ────────────────────────────────────────
function paintStatCard(out, x, y, w, h, color, paintContent) {
  const sectionBg = mixSrgb(T.accent, T.surface, 6);
  const cardBg = mixSrgb(color, sectionBg, 4);
  out.push(pathEl(roundRectPath(x, y, w, h, 10, 10, 10, 10), cardBg, `stroke="${mixSrgb(color, T.border, 18)}"`));
  paintContent(x, y, w, cardBg);
}
function paintSimpleStat(out, x, y, w, h, card) {
  paintStatCard(out, x, y, w, h, card.color, (cx, cy, cw, cardBg) => {
    const valueW = textWidth(String(card.value), 25.6, 800);
    const groupW = 22 + 8 + valueW;
    const gx = cx + (cw - groupW) / 2;
    const innerY = cy + 15;
    out.push(iconSvg(card.icon, 22, card.color, gx, innerY + (25.6 - 22) / 2));
    out.push(textEl(gx + 30, baseline(innerY, 25.6, 25.6), String(card.value), { size: 25.6, weight: 800, fill: T.text }));
    out.push(textEl(cx + cw / 2, baseline(innerY + 25.6 + 6, 16, 12.48), card.label, { size: 12.48, weight: 500, fill: mixSrgb(T.text, cardBg, 75), anchor: 'middle' }));
  });
}
function paintMemoryStat(out, x, y, w, h, f) {
  const color = tabBand('flashcards');
  paintStatCard(out, x, y, w, h, color, (cx, cy, cw, cardBg) => {
    // Due means due, all three rows: new material keeps its own
    // line in Memory Review, never the overview's due count.
    const rows = [
      { icon: 'brain', value: f.due, total: f.total },
      ...(f.hasTexts ? [{ icon: 'book-open', value: f.textDue, total: f.textTotal }] : []),
      ...(f.hasPao ? [{ icon: 'layout-grid', value: f.paoDue, total: f.paoTotal }] : []),
    ];
    rows.forEach((row, ri) => {
      const rowY = cy + 15 + ri * (G.memRowH + G.memRowGap);
      const valueStr = String(row.value);
      const totalStr = `/ ${row.total}`;
      const groupW = 18 + 6 + textWidth(valueStr, 20.8, 800) + 6 + textWidth(S.dueWord, 12.48, 400) + 6 + textWidth(totalStr, 12.48, 400);
      let gx = cx + (cw - groupW) / 2;
      out.push(iconSvg(row.icon, 18, color, gx, rowY + (G.memRowH - 18) / 2));
      gx += 24;
      out.push(textEl(gx, baseline(rowY, G.memRowH, 20.8), valueStr, { size: 20.8, weight: 800, fill: T.text }));
      gx += textWidth(valueStr, 20.8, 800) + 6;
      out.push(textEl(gx, baseline(rowY + 2.4, 16, 12.48), S.dueWord, { size: 12.48, fill: T.text }));
      gx += textWidth(S.dueWord, 12.48, 400) + 6;
      out.push(textEl(gx, baseline(rowY + 2.4, 16, 12.48), totalStr, { size: 12.48, fill: T.muted }));
    });
    const rowsH = rows.length * G.memRowH + (rows.length - 1) * G.memRowGap;
    out.push(textEl(cx + cw / 2, baseline(cy + 15 + rowsH + 6, 16, 12.48), S.totalFlashcards, { size: 12.48, weight: 500, fill: mixSrgb(T.text, cardBg, 75), anchor: 'middle' }));
  });
}
// The Memory overview card is as tall as its rows: cards, plus texts
// and PAO when they exist.
const memCardH = (f) => {
  const n = 1 + (f.hasTexts ? 1 : 0) + (f.hasPao ? 1 : 0);
  return 15 + (n * G.memRowH + (n - 1) * G.memRowGap) + 6 + 16 + 12 + 1;
};
function paintStatsSection(out, x, y, w, ctx) {
  const headerH = G.sectionHeaderH;
  if (PHONE) {
    // Phone: the five stat cards flow two per row (173px cells),
    // each row as tall as its tallest card.
    const cardW = (SECTION_CONTENT_W - G.statGap) / 2;
    const simpleH = 15 + 25.6 + 6 + 16 + 12 + 1;
    const memH = memCardH(ctx.flash);
    const s = ctx.stats;
    const cards = [
      { h: simpleH, paint: (cx, cy, ch) => paintSimpleStat(out, cx, cy, cardW, ch, { icon: 'list-checks', color: tabBand('todos'), value: s.todosPending, label: S.todosPending }) },
      { h: simpleH, paint: (cx, cy, ch) => paintSimpleStat(out, cx, cy, cardW, ch, { icon: 'circle-check', color: '#10b981', value: s.todosDoneWeek, label: S.todosDoneWeek }) },
      { h: simpleH, paint: (cx, cy, ch) => paintSimpleStat(out, cx, cy, cardW, ch, { icon: 'repeat', color: tabBand('habits'), value: s.habitCompletionsWeek, label: S.habitsDoneWeek }) },
      { h: memH, paint: (cx, cy, ch) => paintMemoryStat(out, cx, cy, cardW, ch, ctx.flash) },
      { h: simpleH, paint: (cx, cy, ch) => paintSimpleStat(out, cx, cy, cardW, ch, { icon: 'calendar-days', color: EVENT_COLOR, value: s.eventsNext7, label: S.eventsNext7 }) },
    ];
    const rows = [];
    for (let i = 0; i < cards.length; i += 2) rows.push(cards.slice(i, i + 2));
    const rowHs = rows.map(r => Math.max(...r.map(c => c.h)));
    const sectionH = headerH + G.contentMargin + rowHs.reduce((a, b) => a + b, 0) + G.statGap * (rows.length - 1) + G.bottomPad;
    paintSectionFrame(out, x, y, w, sectionH, T.accent, headerH);
    paintSectionTitle(out, x, y, headerH, 'bar-chart-3', S.stats, T.accent);
    let cy = y + headerH + G.contentMargin;
    rows.forEach((r, ri) => {
      r.forEach((c, ci) => c.paint(x + G.sectionPadX + 1 + ci * (cardW + G.statGap), cy, rowHs[ri]));
      cy += rowHs[ri] + G.statGap;
    });
    return sectionH;
  }
  const cardW = (SECTION_CONTENT_W - 2 * G.statGap) / 3;
  const simpleH = 15 + 25.6 + 6 + 16 + 12 + 1;
  const memH = memCardH(ctx.flash);
  const row1H = simpleH, row2H = Math.max(memH, simpleH);
  const sectionH = headerH + G.contentMargin + row1H + G.statGap + row2H + G.bottomPad;
  paintSectionFrame(out, x, y, w, sectionH, T.accent, headerH);
  paintSectionTitle(out, x, y, headerH, 'bar-chart-3', S.stats, T.accent);
  const gridY = y + headerH + G.contentMargin;
  const gx = x + G.sectionPadX + 1;
  const s = ctx.stats;
  paintSimpleStat(out, gx, gridY, cardW, simpleH, { icon: 'list-checks', color: tabBand('todos'), value: s.todosPending, label: S.todosPending });
  paintSimpleStat(out, gx + cardW + G.statGap, gridY, cardW, simpleH, { icon: 'circle-check', color: '#10b981', value: s.todosDoneWeek, label: S.todosDoneWeek });
  paintSimpleStat(out, gx + 2 * (cardW + G.statGap), gridY, cardW, simpleH, { icon: 'repeat', color: tabBand('habits'), value: s.habitCompletionsWeek, label: S.habitsDoneWeek });
  const row2Y = gridY + row1H + G.statGap;
  paintMemoryStat(out, gx, row2Y, cardW, memH, ctx.flash);
  paintSimpleStat(out, gx + cardW + G.statGap, row2Y, cardW, row2H, { icon: 'calendar-days', color: EVENT_COLOR, value: s.eventsNext7, label: S.eventsNext7 });
  return sectionH;
}

// ── Page header (greeting + shortcuts) ──────────────────────────────
function paintGreeting(out, y) {
  const hour = REFERENCE_DATE.getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? S.goodAfternoon : 'Good evening';
  const dateText = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(REFERENCE_DATE);
  const greetW = textWidth(greet, 24, 600) - 0.3 * (greet.length - 1);
  // Phone keeps the same centred greeting + date line (the pair
  // centres in the container, which spans the canvas at 402px).
  const totalW = greetW + 12 + textWidth(dateText, 14.08, 400);
  const gx = CANVAS_W / 2 - totalW / 2;
  const base = baseline(y, G.greetingH, 24);
  out.push(textEl(gx, base, greet, { size: 24, weight: 600, fill: T.text, spacing: -0.3 }));
  out.push(textEl(gx + greetW + 12, base, dateText, { size: 14.08, fill: T.muted }));
}
function shortcutChips(ctx) {
  const f = ctx.flash;
  return [
    { icon: 'list-checks', color: tabBand('todos'), label: S.focusTodos + (ctx.stats.todosPending ? ` (${ctx.stats.todosPending})` : '') },
    { icon: 'repeat', color: tabBand('habits'), label: S.habitsDue + (ctx.habitsDueNavCount ? ` (${ctx.habitsDueNavCount})` : '') },
    { icon: 'brain', color: tabBand('flashcards'), label: S.flashcards + ((f.due + f.newCount) ? ` (${f.due + f.newCount})` : '') },
    { icon: 'cake', color: tabBand('calendar'), label: S.upcomingBirthdays + (ctx.upcomingBirthdays.length ? ` (${ctx.upcomingBirthdays.length})` : '') },
    { icon: 'bar-chart-3', color: T.accent, label: S.stats },
    { icon: 'calendar-days', color: T.accent, label: S.comingUp },
  ];
}
function shortcutRows(ctx) {
  const chips = shortcutChips(ctx);
  const widths = chips.map(c => 32 + textWidth(c.label, 13.6, 600));
  if (!PHONE) return [chips.map((_, i) => i)];
  const rows = [];
  let row = [], rowW = 0;
  chips.forEach((c, i) => {
    if (row.length && rowW + G.chipGap + widths[i] > G.contentW) { rows.push(row); row = []; rowW = 0; }
    row.push(i); rowW += (rowW ? G.chipGap : 0) + widths[i];
  });
  if (row.length) rows.push(row);
  return rows;
}
function paintShortcuts(out, y, ctx) {
  const chips = shortcutChips(ctx);
  const widths = chips.map(c => 32 + textWidth(c.label, 13.6, 600));
  const rows = shortcutRows(ctx);
  rows.forEach((r, ri) => {
    const totalW = r.reduce((a, i) => a + widths[i], 0) + G.chipGap * (r.length - 1);
    let cx = CANVAS_W / 2 - totalW / 2;
    const ry = y + ri * (G.shortcutsH + 6);
    for (const i of r) {
      const chip = chips[i], w = widths[i];
      out.push(pathEl(roundRectPath(cx, ry, w, G.shortcutsH, 11.5, 11.5, 11.5, 11.5), mixSrgb(chip.color, T.bg, 12), `stroke="${mixSrgb(chip.color, T.bg, 30)}"`));
      out.push(iconSvg(chip.icon, 12, chip.color, cx + 8, ry + (G.shortcutsH - 12) / 2));
      out.push(textEl(cx + 24, baseline(ry, G.shortcutsH, 13.6), chip.label, { size: 13.6, weight: 600, fill: chip.color }));
      cx += w + G.chipGap;
    }
  });
}

// ── Assembly ────────────────────────────────────────────────────────
function renderTodaySvg(rawData, opts = {}) {
  const { mode, width, phone, height: viewH, scroll, scrollWindow } = viewOpts(opts);
  PHONE = phone;
  Object.assign(G, phone ? G_PHONE : G_DESKTOP);
  CANVAS_W = width;
  G.containerW = phone ? width : Math.min(1200, width);
  G.containerX = (width - G.containerW) / 2;
  G.contentW = G.containerW - 2 * G.containerPadX;
  G.colW = phone ? G.contentW : (G.contentW - G.gridGap) / 2;
  CONTENT_X = G.containerX + G.containerPadX;
  SECTION_CONTENT_W = G.contentW - 2 * G.sectionPadX - 2;
  const data = normalizeData(rawData);
  const ctx = derive(data);
  clipSeq = 0;
  const colItemW = G.colW - 42;
  const todoGroups = ctx.focusGroups.map(g => ({ node: g.node, layouts: g.items.map(td => todoItemLayout(td, colItemW)) }));
  const habitGroups = ctx.habitGroups.map(g => ({ node: g.node, layouts: g.items.map(h => habitItemLayout(h, colItemW, ctx)) }));
  const blocks = flashBlocks(ctx.flash);
  const bdLayouts = ctx.upcomingBirthdays.map(b => birthdayItemLayout(b));
  const sc = buildStripCells(ctx);
  const grid1H = Math.max(itemsSectionHeight(todoGroups, G.sectionHeaderH), itemsSectionHeight(habitGroups, G.sectionHeaderH));
  const stripH = stripSectionHeight(sc);
  const grid2H = Math.max(G.sectionHeaderH + G.contentMargin + blocksHeight(blocks) + G.bottomPad, birthdaysSectionHeight(bdLayouts));
  const simpleStatH = 15 + 25.6 + 6 + 16 + 12 + 1;
  const memStatH = memCardH(ctx.flash);
  const statsH = G.sectionHeaderH + G.contentMargin + simpleStatH + G.statGap + Math.max(memStatH, simpleStatH) + G.bottomPad;
  const sRows = shortcutRows(ctx).length;
  const shortcutsZoneH = phone ? sRows * G.shortcutsH + (sRows - 1) * 6 : G.shortcutsH;
  let contentH, phoneStack = null;
  if (phone) {
    // Single column: every section at its own natural height, the
    // strip and the item sections capped by their own painters.
    const todoH = itemsSectionHeight(todoGroups, G.sectionHeaderH);
    const habitH = itemsSectionHeight(habitGroups, G.sectionHeaderH);
    const stripNat = G.sectionHeaderNavH + G.contentMargin + G.stripMarginTop + sc.stackH + G.bottomPad;
    const stripH2 = Math.min(stripNat, G.sectionCapH);
    const flashH = G.sectionHeaderH + G.contentMargin + blocksHeight(blocks) + G.bottomPad;
    const bdH = birthdaysSectionHeight(bdLayouts);
    const statsRowsH = simpleStatH + G.statGap + Math.max(simpleStatH, memStatH) + G.statGap + simpleStatH;
    const statsH2 = G.sectionHeaderH + G.contentMargin + statsRowsH + G.bottomPad;
    phoneStack = { todoH, habitH, stripH: stripH2, flashH, bdH, statsH: statsH2 };
    contentH = G.containerPadTop + G.greetingH + G.headerMargin + shortcutsZoneH + G.shortcutsMargin
      + todoH + G.gridGap + habitH + G.gridGap + stripH2 + G.gridGap + flashH + G.gridGap + bdH + G.gridGap + statsH2;
  } else {
    contentH = G.containerPadTop + G.greetingH + G.headerMargin + G.shortcutsH + G.shortcutsMargin
      + grid1H + G.gridGap + stripH + G.gridGap + grid2H + G.gridGap + statsH;
  }
  const { bannerH, headerH } = chromeHeights({ mode, width });
  const footerOpts = { mode, width, year: 2026, stats: [{ icon: 'home', text: 'Today' }] };
  const totalH = bannerH + headerH + contentH + G.containerPadBottom + G.mainPadY + footerHeight(footerOpts);
  // Scrolling variant: the page body scrolls inside a viewport of
  // the requested height; the chrome shell is repainted after the
  // clipped group so the header stays pinned (see svg-kit).
  const travel = totalH - viewH;
  const scrolling = scroll && travel > 0;
  const canvasH = scrolling ? viewH : totalH;

  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANVAS_W} ${r1(canvasH)}" width="${CANVAS_W}" height="${r1(canvasH)}" font-family="${kit.escAttr(T.font)}">`);
  out.push('<defs>');
  out.push(`<style>${fontFaceCss()}</style>`);
  out.push('<linearGradient id="wedge" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000000" stop-opacity="0"/><stop offset="1" stop-color="#000000" stop-opacity="0.3"/></linearGradient>');
  out.push('<linearGradient id="bdGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6366f1"/><stop offset="1" stop-color="#8b5cf6"/></linearGradient>');
  out.push('<linearGradient id="bdGradToday" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f97316"/><stop offset="1" stop-color="#ec4899"/></linearGradient>');
  out.push('</defs>');
  if (scrolling) {
    out.push(scrollClipDef(CANVAS_W, viewH));
    out.push('<g clip-path="url(#scrollClip)"><g>');
    out.push(scrollAnimEl(travel, scrollWindow));
  }
  paintBackground(out, CANVAS_W, totalH);
  // The shell's banner + header are captured separately: in the
  // app only the header is sticky (the Welcome page has no toolbar
  // row), so the scrolling variant repaints the shell after the
  // clipped group and the header stays pinned.
  const chromeLines = [];
  const contentTop = paintChromeShell(chromeLines, 'welcome', (o, ty) => ty, { mode, width });
  if (!scrolling) out.push(...chromeLines);
  let y = contentTop + G.containerPadTop;
  paintGreeting(out, y);
  y += G.greetingH + G.headerMargin;
  paintShortcuts(out, y, ctx);
  y += shortcutsZoneH + G.shortcutsMargin;
  if (phone) {
    paintItemsSection(out, CONTENT_X, y, G.contentW, tabBand('todos'), 'list-checks', S.focusTodos, 'todos', todoGroups, paintTodoItem, S.allClear, firstCat(ctx.todoCats), phoneStack.todoH);
    y += phoneStack.todoH + G.gridGap;
    paintItemsSection(out, CONTENT_X, y, G.contentW, tabBand('habits'), 'repeat', S.habitsDue, 'habits', habitGroups, paintHabitItem, S.noHabitsDue, firstCat(ctx.habitCats), phoneStack.habitH);
    y += phoneStack.habitH + G.gridGap;
    paintStripSection(out, CONTENT_X, y, G.contentW, sc);
    y += phoneStack.stripH + G.gridGap;
    paintFlashSection(out, CONTENT_X, y, G.contentW, blocks, phoneStack.flashH);
    y += phoneStack.flashH + G.gridGap;
    paintBirthdaysSection(out, CONTENT_X, y, G.contentW, bdLayouts, phoneStack.bdH);
    y += phoneStack.bdH + G.gridGap;
    paintStatsSection(out, CONTENT_X, y, G.contentW, ctx);
  } else {
    paintItemsSection(out, CONTENT_X, y, G.colW, tabBand('todos'), 'list-checks', S.focusTodos, 'todos', todoGroups, paintTodoItem, S.allClear, firstCat(ctx.todoCats), grid1H);
    paintItemsSection(out, CONTENT_X + G.colW + G.gridGap, y, G.colW, tabBand('habits'), 'repeat', S.habitsDue, 'habits', habitGroups, paintHabitItem, S.noHabitsDue, firstCat(ctx.habitCats), grid1H);
    y += grid1H + G.gridGap;
    paintStripSection(out, CONTENT_X, y, G.contentW, sc);
    y += stripH + G.gridGap;
    paintFlashSection(out, CONTENT_X, y, G.colW, blocks, grid2H);
    paintBirthdaysSection(out, CONTENT_X + G.colW + G.gridGap, y, G.colW, bdLayouts, grid2H);
    y += grid2H + G.gridGap;
    paintStatsSection(out, CONTENT_X, y, G.contentW, ctx);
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
function main(argv) {
  const cli = parseCli(argv.slice(2), ['dataset', 'out', 'mode', 'width', 'height'], ['scroll'], fail);
  const dataset = cli.dataset ?? 'generic';
  const mode = cli.mode ?? 'gdrive';
  const width = cli.width !== undefined ? Number(cli.width) : 1440;
  const height = cli.height !== undefined ? Number(cli.height) : 900;
  const scroll = cli.scroll === true;
  let outPath = cli.out !== undefined ? path.resolve(cli.out) : path.join(REPO, 'screenshots', 'today.svg');
  if (scroll && cli.out === undefined) outPath = path.join(REPO, 'screenshots', 'today-scroll.svg');
  if (!(width > 0) || !(height > 0)) fail('width and height must be positive');
  let data;
  if (dataset === 'generic') {
    data = extractDemoToday();
  } else if (dataset === 'showcase') {
    data = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'today-svg-showcase.json'), 'utf8'));
  } else {
    fail('unknown dataset "' + dataset + '"');
  }
  if (!['demo', 'gdrive', 'local'].includes(mode)) fail('unknown mode "' + mode + '"');
  const svg = renderTodaySvg(data, { mode, width, height, scroll });
  fs.writeFileSync(outPath, svg);
  console.log(`generate-today-svg: wrote ${path.relative(REPO, outPath)} (${svg.length} bytes)`);
}

if (require.main === module) main(process.argv);

module.exports = { renderTodaySvg, extractDemoToday, normalizeData, derive, collectStrip, todoItemLayout, habitItemLayout, GEOMETRY: G, STRINGS: S, REFERENCE_DATE, FONT_SUBSET, FONT_WOFF2_B64 };
