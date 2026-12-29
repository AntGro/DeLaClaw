'use strict';
/**
 * DeLaClaw TODOs-tab SVG renderer.
 *
 * Renders the TODOs tab as a static SVG from a data description of
 * todos — the same shape the app stores (rows of the `todos` table,
 * with the legacy `category` path string each row carries). Built for
 * README use, like the Lists replica: the default run renders the
 * demo dataset (extracted live from js/demo-data.js) to
 * screenshots/todos.svg.
 *
 * Categories are derived from the todos exactly as the demo seed
 * derives them (js/main.js buildCatRows): unique category strings in
 * first-appearance order, 'A > B' paths become section chains,
 * sections are always #3b82f6, buckets take DEFAULT_CATEGORY_PALETTE
 * colours in creation order (sliced from js/state.js), the protected
 * empty-name row is the General bucket. Stored category rows on real
 * backends can override colours/shortnames; the replica's canonical
 * input is the demo derivation.
 *
 * Dates are the one place the replica freezes time: the demo data is
 * built from relative offsets, so the render anchors "now" at
 * REFERENCE_DATE (noon local) and derives every due label from it —
 * the picture shows the demo's relative structure (Tomorrow, in
 * 3 days, Dec 21) deterministically, on any day, exactly as the demo
 * showed on the reference date.
 *
 * The tab is painted in its default state: Pending filter, manual
 * order, search closed. Done todos appear only as header counts and
 * the collapsed "Done (N)" toggle; snoozed todos are hidden by the
 * filter but still counted as pending in the stats, as in the app.
 * Hover-only controls (item actions, header actions, the done row's
 * delete-all button) are absent, as the app looks untouched. A TODO
 * the data marks hidden paints the app's privacy placeholder and its
 * eye instead of its text, attachment chips and group name, while
 * the flag, dates and counts stay. Categories here are derived from
 * the rows' category strings, as the demo seed derives them, so they
 * carry no stored privacy flag to mask — Lists, whose rows are
 * stored, is where a masked bucket and section paint.
 *
 * Run: node scripts/generate-todos-svg.js [--dataset showcase] [--out <path>]
 *   [--mode demo|gdrive|local] [--width N] [--height N]
 * Defaults: gdrive mode on a 1440×900 canvas (a 15-inch screen); the
 * width drives the layout (grid columns, wrapping) as in the app.
 */

const fs = require('fs');
const path = require('path');
const kit = require('./svg-kit.js');

const ROOT = path.resolve(__dirname, '..');
const { escXml, escAttr, isSafeUrl, mixSrgb, onColorFor, textWidth, iconSvg, paintHeaderActions, r1, formatFileSize, loadLucideColors, THEME, CHROME, FONT_SUBSET, FONT_WOFF2_B64, fontFaceCss, textEl, baseline, roundRectPath, rect, pathEl, paintBackground, paintChromeShell, paintFooter, FOOTER_H, viewOpts, footerHeight, scrollClipDef, scrollAnimEl, parseCli, phoneFrame, makePrivacy, paintMaskedLabel, loadLayoutEngine: kitLoadLayoutEngine, loadCategoryPalette: kitLoadCategoryPalette, sliceArrayLiteral: kitSliceArrayLiteral } = kit;

const LC = loadLucideColors();
const T = THEME;
const FONT_FACE_CSS = fontFaceCss();

// ── Frozen "now" (see the header note) ───────────────────────────────
const REFERENCE_DATE = new Date(2026, 11, 7, 12, 0, 0); // 7 Dec 2026, noon local

// EN strings the tab shows (js/i18n.js).
const S = {
  addTodo: 'Add a TODO…',
  pending: 'Pending',
  snoozed: 'Snoozed',
  manualOrder: 'Manual order',
  allCaughtUp: 'All caught up!',
  sectionEmpty: 'Nothing here yet',
  done: 'Done',
  overdue: 'Overdue',
  due: 'Due',
  today: 'Today',
  tomorrow: 'Tomorrow',
  yesterday: 'Yesterday',
  shared: 'Shared',
  general: 'General',
};

const SHARED_CATEGORY = '__shared__';
const SHARED_COLOR = '#a78bfa'; // renderCategoryCard's shared-deck override (js/todos.js)

// ── Geometry (measured in demo mode unless a CSS rule is cited) ──
const G = {
  canvasW: 1440,
  navRowH: 31,            // .category-nav-buttons (measured with DM Sans); chips at +8
  chipH: 23,              // .category-nav-btn: padding 3px 8px, 0.85rem/600
  chipFont: 13.6,
  mainPad: 16,            // .main-content padding 1rem
  gridGap: 14,            // .project-grid gap
  gridMin: 400,           // applySectionGrid min block width
  gridMax: 700,           // applySectionGrid max block width
  cardRadius: 11, cardCap: 750, // .project-card radius; max-height at replica viewports
  cardHeaderH: 57,        // .todo-cat-header: padding 14 16 5, name line 20 + stats 16 (DM Sans)
  quickAddH: 56.8,        // .todo-cat-add (measured)
  quickInputH: 36.8,      // .todo-cat-input (measured)
  quickBtn: 34,           // quick-add buttons (measured)
  listTopOff: 111.8,      // card top → .todo-cat-list top (measured: the list overlaps the add row by 2)
  listPadTop: 3,          // first item offset inside the list (measured)
  listPadBottom: 13,      // last item → list bottom (measured)
  listPadX: 8,            // .todo-cat-list padding 0 8px
  itemGap: 3,             // .todo-cat-list gap
  itemPadX: 12,           // .bucket-item padding 8px 12px
  itemPadY: 8,
  rowMinH: 49.4,          // .todo-row height, set by the (hidden) actions grid (DM Sans)
  textSize: 13.76,        // .todo-text 0.86rem
  textLine: 18.6,         // .todo-text line-height 1.35
  metaH: 17,              // .todo-meta row (measured with DM Sans)
  attachChipH: 27,        // .attachment-chip (measured with DM Sans)
  badgeH: 21.2,           // .shared-badge (as in the Lists replica)
  badgeGap: 4,
  archiveH: 39,           // .archive-toggle (measured)
  sectionBorder: 5,       // .section-block border
  sectionPad: 10,         // .section-block vertical padding
  sectionPadX: 10,        // .section-block side padding (4 on phone)
  sectionHeaderH: 42.5,   // .section-header (measured with DM Sans)
  sectionGap: 10,         // .section-block flex gap
  filterH: 29,            // .filter-btn / .page-sort (measured with DM Sans)
  mainPadY: 16,
  quickPadX: 16,          // .todo-cat-add horizontal padding
};

// Phone overrides (<= 480px, measured live at 402 wide): the card
// chrome is unchanged (header 57, add row 56.8), but the grid gap
// and main padding shrink, the todo row's min height drops to 44
// (smaller touch action buttons), quick-add buttons are 32px and
// the meta row indents 38px instead of 56.
const G_PHONE = { mainPad: 4, mainPadY: 6, gridGap: 10, sectionPadX: 4, rowMinH: 44, quickBtn: 32, quickPadX: 12 };
const G_DESKTOP = { mainPad: 16, mainPadY: 16, gridGap: 14, sectionPadX: 10, rowMinH: 49.4, quickBtn: 34, quickPadX: 16 };
let PHONE = false;

// ── The app's own level-layout engine + category palette, sliced
// from the app sources by the kit (the port can never drift).
function loadLayoutEngine() { return kitLoadLayoutEngine(fail); }
function loadCategoryPalette() { return kitLoadCategoryPalette(fail); }

// ── Input handling ───────────────────────────────────────────────────

function fail(msg) { throw new Error('generate-todos-svg: ' + msg); }

// Array-literal slicing: the kit's sliceArrayLiteral.
function sliceArrayLiteral(src, marker, fromIdx) { return kitSliceArrayLiteral(src, marker, fromIdx, fail); }

// The generic demo dataset, extracted from js/demo-data.js (the en()
// builder). The date helpers are anchored at REFERENCE_DATE, so the
// evaluated due dates are the ones the demo showed on that date.
function extractDemoTodos() {
  const src = fs.readFileSync(path.join(ROOT, 'js', 'demo-data.js'), 'utf8');
  const enAt = src.indexOf('function en()');
  if (enAt < 0) fail('en() not found in js/demo-data.js');
  const lit = sliceArrayLiteral(src, 'const todos = ', enAt);
  const DAY = 86400000;
  const d = offset => new Date(REFERENCE_DATE.getTime() + offset * DAY).toISOString();
  const dateOnly = offset => {
    const dt = new Date(REFERENCE_DATE.getTime() + offset * DAY);
    const p = n => String(n).padStart(2, '0');
    return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
  };
  const todos = new Function('d', 'dateOnly', 'wallTimeToInstant', '_tz',
    `'use strict'; return (${lit});`)(d, dateOnly, () => 0, 'UTC');
  return { todos };
}

function normalizeAttachments(raw) {
  let arr = raw;
  if (typeof raw === 'string') { try { arr = JSON.parse(raw); } catch { arr = []; } }
  if (!Array.isArray(arr)) return [];
  return arr.filter(a => a && typeof a.name === 'string')
    .map(a => ({ name: a.name, size: Number(a.size) || 0 }));
}

const PRIORITIES = ['normal', 'urgent', 'high', 'medium', 'low'];
// js/todos.js prioColors (+ the CSS left-border rules use the same hexes).
const PRIO_COLORS = { urgent: '#ef4444', high: '#f97316', medium: '#eab308', low: '#3b82f6' };
const NORMAL_BORDER = '#6b7280'; // .todo-item border-left: var(--fc-draft)

// Validate + normalise the input model. Returns todo rows in input order.
function normalizeData(data) {
  if (!data || !Array.isArray(data.todos)) fail('input must be { todos: [...] }');
  const todos = [];
  const seen = new Set();
  for (const row of data.todos) {
    if (!row || typeof row.id !== 'string' || typeof row.text !== 'string') fail('todo row needs string id and text');
    if (seen.has(row.id)) fail('duplicate todo id ' + row.id);
    seen.add(row.id);
    const priority = row.priority === undefined ? 'normal' : row.priority;
    if (!PRIORITIES.includes(priority)) fail('unknown priority "' + row.priority + '" for todo ' + row.id);
    todos.push({
      id: row.id, text: row.text, done: !!row.done, priority,
      category: typeof row.category === 'string' ? row.category : '',
      due_date: row.due_date || null,
      snooze_until: row.snooze_until || null,
      sort_order: Number(row.sort_order) || 0,
      attachments: normalizeAttachments(row.attachments),
      shared_group: row.shared_group ? String(row.shared_group) : null,
      privacy: row.privacy ?? null,
    });
  }
  // Privacy through the app's own chains (svg-kit). The derived
  // categories hold no flag, so a TODO's chain is its own row here.
  const privacy = makePrivacy('todo_categories', []);
  for (const td of todos) td.masked = privacy.rowMasked('todos', td);
  return todos;
}

// ── Dates (ports of js/calendar-pure.js + js/utils.js, frozen at REFERENCE_DATE) ──

function isDateOnly(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v); }

function parseLocalDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function dueEffectiveEnd(due) {
  if (isDateOnly(due)) {
    const d = parseLocalDate(due);
    d.setHours(23, 59, 59, 999);
    return d;
  }
  return new Date(due);
}

function isDueOverdue(due) { return !!due && dueEffectiveEnd(due) < REFERENCE_DATE; }

function isDueSoon(due) {
  if (!due || isDueOverdue(due)) return false;
  return dueEffectiveEnd(due) - REFERENCE_DATE < 24 * 60 * 60 * 1000;
}

function dayDiff(target) {
  const today = new Date(REFERENCE_DATE.getFullYear(), REFERENCE_DATE.getMonth(), REFERENCE_DATE.getDate());
  const t = new Date(target.getFullYear(), target.getMonth(), target.getDate());
  return Math.round((t - today) / 86400000);
}

function shortDate(d) {
  // The app formats with getLang() = 'en', which Chromium resolves to
  // US ordering ("Dec 21"), as the live demo shows.
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// formatRelativeDay / formatRelativeDate (js/utils.js), EN, frozen now.
function relativeLabel(due) {
  if (isDateOnly(due)) {
    const diff = dayDiff(parseLocalDate(due));
    if (diff === 0) return S.today;
    if (diff === 1) return S.tomorrow;
    if (diff === -1) return S.yesterday;
    if (diff > 1 && diff <= 7) return `in ${diff} days`;
    if (diff < -1 && diff >= -7) return `${-diff} days ago`;
    return shortDate(parseLocalDate(due));
  }
  const d = new Date(due);
  const diff = dayDiff(d);
  const time = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  if (diff === 0) return `${S.today} at ${time}`;
  if (diff === 1) return `${S.tomorrow} at ${time}`;
  if (diff === -1) return `${S.yesterday} at ${time}`;
  if (diff > 1 && diff <= 7) return `in ${diff} days`;
  if (diff < -1 && diff >= -7) return `${-diff} days ago`;
  return `${shortDate(d)} at ${time}`;
}

// The .todo-due span for a todo: [icon, icon colour, text, text colour, weight].
function dueInfo(todo) {
  if (!todo.due_date) return null;
  const label = relativeLabel(todo.due_date);
  if (isDueOverdue(todo.due_date) && !todo.done) {
    return { icon: 'alert-triangle', iconSize: 14, iconColor: LC['alert-triangle'], text: `${S.overdue} (${label})`, color: '#ef4444', weight: 500 };
  }
  if (isDueSoon(todo.due_date)) {
    return { icon: 'bell', iconSize: 16, iconColor: LC['bell'], text: `${S.due} ${label}`, color: '#eab308', weight: 400 };
  }
  return { icon: 'calendar', iconSize: 16, iconColor: LC['calendar'], text: label, color: T.muted, weight: 400 };
}

function isSnoozed(todo) {
  return !!todo.snooze_until && new Date(todo.snooze_until) > REFERENCE_DATE;
}

// ── Category derivation (port of buildCatRows, js/main.js, todos only) ──
// Returns { roots, byLeafName } — a tree of nodes:
// { id, name, kind, color, items, doneItems, children, pending, doneCount, total }
function buildTree(todos) {
  const { palette, general } = loadCategoryPalette();
  const rows = [];
  let seq = 0;
  const mkRow = (name, kind, parent, color) => {
    const row = { id: 'cat-' + (seq++), name, kind, parent, color, children: [], items: [], doneItems: [] };
    rows.push(row);
    if (parent) parent.children.push(row);
    return row;
  };
  const generalRow = mkRow('', 'bucket', null, general);
  const sharedRow = mkRow(SHARED_CATEGORY, 'bucket', null, general);
  sharedRow.sortKey = 9999;
  const lookup = new Map([['', generalRow], [SHARED_CATEGORY, sharedRow]]);
  const pathRows = new Map();
  let paletteIdx = 0;
  const names = [...new Set(todos.map(t => t.category).filter(Boolean))];
  for (const name of names) {
    if (lookup.has(name) && name !== SHARED_CATEGORY) continue;
    const segments = name.split('>').map(s => s.trim()).filter(Boolean);
    if (segments.length <= 1) {
      if (name === SHARED_CATEGORY) continue; // resolves to the protected row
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
  // sort_order: root rows count from 1, children from 0, per sibling group.
  const assignSort = (siblings, from) => siblings.forEach((r, i) => { if (r.sortKey === undefined) r.sortKey = from + i; });
  const roots = rows.filter(r => !r.parent);
  assignSort(roots.filter(r => r !== generalRow && r !== sharedRow), 1);
  generalRow.sortKey = 0;
  const byParent = new Map();
  for (const r of rows) if (r.parent) {
    if (!byParent.has(r.parent)) byParent.set(r.parent, []);
    byParent.get(r.parent).push(r);
  }
  // Children were created in path order; their creation sequence is the
  // sibling order (sort counters per parent in buildCatRows).
  for (const kids of byParent.values()) kids.forEach((r, i) => { r.sortKey = i; });
  roots.sort((a, b) => a.sortKey - b.sortKey);
  for (const r of rows) r.children.sort((a, b) => a.sortKey - b.sortKey);
  // Distribute todos: visible = pending filter (not done, not snoozed).
  for (const todo of todos) {
    const leaf = lookup.get(todo.category) || generalRow;
    if (todo.done) leaf.doneItems.push(todo);
    else if (!isSnoozed(todo)) leaf.items.push(todo);
    leaf.allCount = (leaf.allCount || 0) + 1;
    if (!todo.done) leaf.pendingCount = (leaf.pendingCount || 0) + 1;
  }
  for (const r of rows) {
    r.items.sort((a, b) => a.sort_order - b.sort_order);
    r.doneItems.sort((a, b) => a.sort_order - b.sort_order);
  }
  const finish = node => {
    node.pending = (node.pendingCount || 0) + node.children.reduce((a, c) => a + finish(c).pending, 0);
    node.doneCount = node.doneItems.length + node.children.reduce((a, c) => a + c.doneCount, 0);
    node.total = (node.allCount || 0) + node.children.reduce((a, c) => a + c.total, 0);
    return node;
  };
  roots.forEach(finish);
  // The Shared bucket renders only when it holds todos (as in the app:
  // an empty shared category still exists, but the demo's chooser state
  // shows it only with content — the root nav and grid both come from
  // the same category list, so keep it always; it matches the app's
  // renderCategoryCard for an empty shared deck only when present in
  // the tree. The app shows every category card, shared included.)
  return roots;
}

function nodeColor(node) {
  return node.name === SHARED_CATEGORY ? SHARED_COLOR : node.color;
}

function nodeDisplayName(node) {
  if (node.name === SHARED_CATEGORY) return S.shared;
  if (node.name === '') return S.general;
  return node.name;
}

// ── Rich text: [label](url) segments + the app's truncation ─────────
// (Same machinery as the Lists replica; todo text truncates at 150
// visible chars, js/todos.js renderTodoItem.)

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

function visibleText(text) {
  return parseSegments(text).map(s => s.t).join('');
}

function truncateSegments(text, maxLen) {
  const vis = visibleText(text);
  if (!text.includes('\n') && vis.length <= maxLen) return { segs: parseSegments(text), truncated: false };
  const firstVis = visibleText(text.split('\n')[0]);
  return { segs: [{ t: firstVis.slice(0, maxLen), link: false }], truncated: true };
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

function paintSegmentsLine(out, x, yBase, line, { size, weight = 400, fill = T.text, decoration } = {}) {
  let cx = x;
  for (const w of line) {
    out.push(textEl(cx, yBase, w.t, { size, weight, fill: w.link ? T.accent : fill, decoration }));
    cx += textWidth(w.t, size, weight);
  }
  return cx;
}

// The ▼ affordance of a collapsed text (drawn, as in the Lists replica).
function caretDown(out, cx, cy, fill) {
  out.push(`<path d="M ${r1(cx - 4)} ${r1(cy - 3)} H ${r1(cx + 4)} L ${r1(cx)} ${r1(cy + 3.4)} Z" fill="${escAttr(fill)}"/>`);
}

// ── Item geometry + paint ────────────────────────────────────────────

function chipWidth(a) {
  // Live anatomy: border 2 + padding 8 + paperclip 12 + gap 3 +
  // name + gap 3 + size + gap 2 + remove button 16.
  return 46 + textWidth(a.name, 12, 400) + textWidth(formatFileSize(a.size), 12, 400);
}

function itemTextAvail(itemW) {
  // content box (border-left 3 + padding 12 each side + right border 1)
  // minus the flag button (22) and the row gap (10).
  return itemW - 28 - 32;
}

function itemBlock(todo, itemW) {
  // Masked: one placeholder line, no attachment chips (filenames leak).
  if (todo.masked) return { masked: true, lines: [], truncated: false, textH: G.textLine, chipRows: 0 };
  const avail = itemTextAvail(itemW);
  const { segs, truncated } = truncateSegments(todo.text, 150);
  const lines = wrapSegments(segs, avail, G.textSize, 400);
  const textH = lines.length * G.textLine;
  let chipRows = 0;
  if (todo.attachments.length) {
    const chipAvail = itemW - 28;
    let rowW = 0;
    chipRows = 1;
    for (const a of todo.attachments) {
      const w = chipWidth(a);
      if (rowW > 0 && rowW + 4 + w > chipAvail) { chipRows++; rowW = w; }
      else rowW += (rowW ? 4 : 0) + w;
    }
  }
  return { lines, truncated, textH, chipRows };
}

function measureItem(todo, itemW) {
  const b = itemBlock(todo, itemW);
  let h = 1 + G.itemPadY + Math.max(G.rowMinH, b.textH);
  if (todo.shared_group) h += G.badgeH + G.badgeGap;
  if (b.chipRows) h += 4 + b.chipRows * G.attachChipH + (b.chipRows - 1) * 4;
  if (dueInfo(todo)) h += 4 + G.metaH;
  return h + G.itemPadY + 1;
}

// Left border: priority colour wins over the overdue red (the CSS
// rules sit later in style.css at equal specificity), then the
// normal grey. Overdue applies only to pending todos.
function itemBorderColor(todo) {
  if (PRIO_COLORS[todo.priority]) return PRIO_COLORS[todo.priority];
  if (todo.due_date && !todo.done && isDueOverdue(todo.due_date)) return '#ef4444';
  return NORMAL_BORDER;
}

function paintItem(out, todo, x, y, w) {
  const h = measureItem(todo, w);
  const b = itemBlock(todo, w);
  const borderColor = itemBorderColor(todo);
  out.push(pathEl(roundRectPath(x, y, w, h, 8, 8, 8, 8), T.surface));
  out.push(pathEl(roundRectPath(x, y, w, h, 8, 8, 8, 8), 'none', `stroke="${T.border}"`));
  // Left border (3px): filled bar clipped to the rounded rect, as in Lists.
  const clipId = `itemclip-${String(r1(x)).replace('.', '_')}-${String(r1(y)).replace('.', '_')}`;
  out.push(`<clipPath id="${clipId}"><path d="${roundRectPath(x, y, w, h, 8, 8, 8, 8)}"/></clipPath>`);
  out.push(`<g clip-path="url(#${clipId})">${rect(x, y, 3, h, borderColor)}</g>`);
  const contentX = x + 3 + G.itemPadX;
  let cy = y + 1 + G.itemPadY;
  if (todo.shared_group) {
    const label = todo.masked ? '' : todo.shared_group; // badge stays, group name goes
    const bw = 8 + 12 + 4 + textWidth(label, 10.88, 400) + 8;
    out.push(pathEl(roundRectPath(contentX, cy, bw, G.badgeH, 4, 4, 4, 4), mixSrgb(T.accent, T.surface, 12), `stroke="${mixSrgb(T.accent, T.surface, 25)}"`));
    out.push(iconSvg('users', 12, LC['users'], contentX + 8, cy + (G.badgeH - 12) / 2));
    out.push(textEl(contentX + 24, baseline(cy, G.badgeH, 10.88), label, { size: 10.88, fill: T.accent }));
    cy += G.badgeH + G.badgeGap;
  }
  const rowH = Math.max(G.rowMinH, b.textH);
  // Flag / alert button: 14px icon in a 22×20 button, vertically
  // centred in the row. Flagged: priority colour at full opacity;
  // normal: the text colour at 0.45 (the button's resting opacity).
  const flagged = todo.priority !== 'normal';
  const flagName = todo.priority === 'urgent' ? 'alert-triangle' : 'flag';
  const flagColor = PRIO_COLORS[todo.priority] || T.text;
  out.push(`<g${flagged ? '' : ' opacity="0.45"'}>${iconSvg(flagName, 14, flagColor, contentX + 4, cy + (rowH - 20) / 2 + 3)}</g>`);
  const textX = contentX + 22 + 10;
  const textTop = cy + (rowH - b.textH) / 2;
  if (b.masked) paintMaskedLabel(out, textX, textTop, G.textLine, { size: G.textSize, fill: T.text });
  b.lines.forEach((line, li) => {
    const lineTop = textTop + li * G.textLine;
    const endX = paintSegmentsLine(out, textX, baseline(lineTop, G.textLine, G.textSize), line, { size: G.textSize });
    if (b.truncated && li === b.lines.length - 1) {
      const ty = lineTop + G.textLine / 2;
      out.push(textEl(endX + 2, baseline(lineTop, G.textLine, G.textSize), '…', { size: G.textSize, fill: T.muted }));
      caretDown(out, endX + 2 + textWidth('…', G.textSize, 400) + 7, ty, T.accent);
    }
  });
  let below = cy + rowH;
  if (b.chipRows) {
    let cx = contentX, rowY = below + 4;
    const chipAvail = w - 28;
    for (const a of todo.attachments) {
      const cw = chipWidth(a);
      if (cx > contentX && cx - contentX + cw > chipAvail) { cx = contentX; rowY += G.attachChipH + 4; }
      out.push(pathEl(roundRectPath(cx, rowY, cw, G.attachChipH, 6, 6, 6, 6), T.surface2, `stroke="${T.border}"`));
      out.push(iconSvg('paperclip', 12, LC['paperclip'], cx + 5, rowY + (G.attachChipH - 12) / 2));
      const nameX = cx + 5 + 12 + 3;
      out.push(textEl(nameX, baseline(rowY, G.attachChipH, 12), a.name, { size: 12, fill: T.accent }));
      out.push(textEl(nameX + textWidth(a.name, 12, 400) + 3, baseline(rowY, G.attachChipH, 12), formatFileSize(a.size), { size: 12, fill: T.muted }));
      out.push(iconSvg('x', 12, T.muted, cx + cw - 19, rowY + (G.attachChipH - 12) / 2));
      cx += cw + 4;
    }
    below = rowY + G.attachChipH;
  }
  const due = dueInfo(todo);
  if (due) {
    const metaY = below + 4;
    const metaX = x + (PHONE ? 53 : 71); // border 3 + padding 12 + .todo-meta padding-left (38 on phone, 56 desktop)
    out.push(iconSvg(due.icon, due.iconSize, due.iconColor, metaX, metaY + (G.metaH - due.iconSize) / 2));
    out.push(textEl(metaX + due.iconSize + 4, baseline(metaY, G.metaH, 12), due.text, { size: 12, weight: due.weight, fill: due.color }));
  }
  return h;
}

// ── Chips (nav + section) ────────────────────────────────────────────
// .category-nav-btn: colour-mix background 12% over surface, text
// colour-mix 80% colour / 20% text. Root chips carry no count;
// section chips append " (N)" with the child's total.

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
  if (node.items.length === 0) return PHONE ? 34 : 31; // .empty-msg box: padding 8 + line 15 + padding 8
  return node.items.reduce((a, t) => a + measureItem(t, itemW), 0) + G.itemGap * (node.items.length - 1);
}

function measureBucket(node, w) {
  const itemW = w - 2 - G.listPadX * 2;
  return G.listTopOff + G.listPadTop + itemsAreaH(node, itemW) + G.listPadBottom
    + (node.doneCount > 0 ? G.archiveH : 0) + 1;
}

function paintBucket(out, node, x, y, w, stretchH) {
  const color = nodeColor(node);
  const on = onColorFor(color);
  const h = Math.min(stretchH || measureBucket(node, w), G.cardCap); // stretch stops at the card cap
  const name = nodeDisplayName(node);
  out.push(pathEl(roundRectPath(x, y, w, h, G.cardRadius, G.cardRadius, G.cardRadius, G.cardRadius), mixSrgb(color, T.surface, 6), `stroke="${T.border}"`));
  out.push(pathEl(roundRectPath(x + 1, y + 1, w - 2, G.cardHeaderH, 10, 10, 0, 0), color));
  const stats = `${node.pending} ${S.pending.toLowerCase()}` + (node.doneCount > 0 ? ` · ${node.doneCount} ${S.done.toLowerCase()}` : '');
  out.push(textEl(x + 17, baseline(y + 14, 20, 15.2), name, { size: 15.2, weight: 600, fill: on }));
  out.push(textEl(x + 17, baseline(y + 36, 16, 12), stats, { size: 12, fill: on, opacity: 0.75 }));
  if (PHONE) {
    // Touch shows two management actions plus the kebab for extras.
    const acts = node.name === SHARED_CATEGORY || (node.name === '' && node.pending === 0) ? [['link', 14]]
      : node.name === '' ? [['share', 14], ['link', 14]]
        : [['share', 14], ['pencil', 14], ['more-vertical', 16]];
    paintHeaderActions(out, acts, x + w - 17, y + 24.5, on);
  }
  // Quick-add row: input + priority / deadline / add / share buttons.
  const inputX = x + 1 + G.quickPadX, inputW = w - 2 - G.quickPadX * 2 - G.quickBtn * 4 - 6 * 4;
  const inputY = y + 67;
  out.push(pathEl(roundRectPath(inputX, inputY, inputW, G.quickInputH, 6, 6, 6, 6), T.bg, `stroke="${T.border}"`));
  out.push(textEl(inputX + 12, baseline(inputY, G.quickInputH, 13.44), S.addTodo, { size: 13.44, fill: T.muted }));
  const btnY = y + 69.8 + (PHONE ? 1 : 0);
  const btnIcons = [['circle-off', T.muted], ['calendar', T.muted], ['plus', LC['plus']], ['share', LC['share']]];
  btnIcons.forEach(([icon, col], i) => {
    const bx = inputX + inputW + 6 + i * (G.quickBtn + 6);
    out.push(pathEl(roundRectPath(bx, btnY, G.quickBtn, G.quickBtn, 6, 6, 6, 6), T.surface, `stroke="${T.border}"`));
    out.push(iconSvg(icon, 16, col, bx + (G.quickBtn - 16) / 2, btnY + (G.quickBtn - 16) / 2));
  });
  // Items.
  const itemX = x + 1 + G.listPadX, itemW = w - 2 - G.listPadX * 2;
  let iy = y + G.listTopOff + G.listPadTop;
  if (node.items.length === 0) {
    out.push(textEl(x + w / 2, baseline(iy + 8, 15, 13.12), S.allCaughtUp, { size: 13.12, fill: T.muted, anchor: 'middle', italic: true }));
  } else {
    node.items.forEach((todo, i) => {
      iy += paintItem(out, todo, itemX, iy, itemW) + (i < node.items.length - 1 ? G.itemGap : 0);
    });
  }
  // Collapsed done toggle, pinned to the card bottom (the list flexes).
  if (node.doneCount > 0) {
    const ty = y + h - 1 - G.archiveH;
    out.push(rect(x + 1, ty, w - 2, 1, T.border));
    out.push(`<path d="M ${r1(x + 17)} ${r1(ty + 15.5)} L ${r1(x + 17)} ${r1(ty + 24.5)} L ${r1(x + 25.5)} ${r1(ty + 20)} Z" fill="${escAttr(T.muted)}"/>`);
    out.push(textEl(x + 32, baseline(ty, G.archiveH, 12.48), `${S.done} (${node.doneCount})`, { size: 12.48, fill: T.muted }));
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
  const stats = `${node.pending} ${S.pending.toLowerCase()} · ${node.total}`;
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

// Lay out one level with the app's algorithm (same as the Lists replica).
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

// ── TODOs toolbar (filters left, ghost buttons right) + nav chips ────

function paintTodosToolbar(out, ty, roots) {
  const W = G.canvasW;
  if (PHONE) {
    // Phone toolbar (52px): filters + sort on one line at the left
    // (36px pills), the three ghost buttons at the right; the nav
    // chips wrap into centred rows below (wrap width W - 32).
    const fy = ty + 8, fh = 36;
    const pw = 10 + textWidth(S.pending, 13.12, 600);
    out.push(pathEl(roundRectPath(6, fy, pw, fh, 18, 18, 18, 18), mixSrgb(T.accent, T.bg, 10)));
    out.push(textEl(6 + 5, baseline(fy, fh, 13.12), S.pending, { size: 13.12, weight: 600, fill: T.accent }));
    const sx = 6 + pw + 4;
    const sw = 10 + 14 + 4 + textWidth(S.snoozed, 13.12, 500);
    out.push(iconSvg('moon', 14, LC['moon'], sx + 5, fy + (fh - 14) / 2));
    out.push(textEl(sx + 5 + 14 + 4, baseline(fy, fh, 13.12), S.snoozed, { size: 13.12, weight: 500, fill: T.filterText }));
    const selX = sx + sw + 4, selW = 10 + textWidth(S.manualOrder, 13.12, 500) + 28;
    out.push(textEl(selX + 10, baseline(fy, fh, 13.12), S.manualOrder, { size: 13.12, weight: 500, fill: T.muted }));
    caretDown(out, selX + selW - 14, fy + fh / 2, T.muted);
    const searchX = W - 6 - 34, importX = searchX - 2 - 34, addX = importX - 2 - 34;
    out.push(iconSvg('folder-plus', 16, LC['folder-plus'], addX + 9, ty + 8 + 9));
    out.push(iconSvg('upload', 16, T.text, importX + 9, ty + 8 + 9));
    out.push(iconSvg('search', 16, LC['search'], searchX + 9, ty + 8 + 9));
    const chips = roots.map(n => ({ label: nodeDisplayName(n), count: null, color: nodeColor(n) }));
    const widths = chips.map(c => measureChip(c.label, c.count));
    const rows = [];
    let row = [], rowW = 0;
    chips.forEach((c, i) => {
      if (row.length && rowW + 5 + widths[i] > W - 32) { rows.push(row); row = []; rowW = 0; }
      row.push(i); rowW += (rowW ? 5 : 0) + widths[i];
    });
    if (row.length) rows.push(row);
    let cy = ty + 52 + 8;
    for (const r of rows) {
      const total = r.reduce((a, i) => a + widths[i], 0) + (r.length - 1) * 5;
      let x = (W - total) / 2;
      for (const i of r) x += paintChip(out, x, cy, chips[i].label, chips[i].count, chips[i].color) + 5;
      cy += 28;
    }
    return ty + 52 + 8 + rows.length * 23 + (rows.length - 1) * 5;
  }
  const fy = ty + 4;
  // Pending (active filter pill: accent text on the accent-dim wash).
  const pw = 10 + textWidth(S.pending, 13.12, 600);
  out.push(pathEl(roundRectPath(16, fy, pw, G.filterH, 14, 14, 14, 14), mixSrgb(T.accent, T.bg, 10)));
  out.push(textEl(16 + 5, baseline(fy, G.filterH, 13.12), S.pending, { size: 13.12, weight: 600, fill: T.accent }));
  // Snoozed.
  const sx = 16 + pw + 4;
  const sw = 10 + 14 + 4 + textWidth(S.snoozed, 13.12, 500);
  out.push(iconSvg('moon', 14, LC['moon'], sx + 5, fy + (G.filterH - 14) / 2));
  out.push(textEl(sx + 5 + 14 + 4, baseline(fy, G.filterH, 13.12), S.snoozed, { size: 13.12, weight: 500, fill: T.filterText }));
  // Sort select (native <select> at rest: label + chevron).
  const selX = sx + sw + 4, selW = 127;
  out.push(textEl(selX + 10, baseline(fy, G.filterH, 13.12), S.manualOrder, { size: 13.12, weight: 500, fill: T.muted }));
  caretDown(out, selX + selW - 14, fy + G.filterH / 2, T.muted);
  // Right ghost buttons: add category / import / search.
  const searchX = W - 16 - 34, importX = searchX - 2 - 34, addX = importX - 2 - 34;
  out.push(iconSvg('folder-plus', 16, LC['folder-plus'], addX + 9, ty + 4 + 9));
  out.push(iconSvg('upload', 16, T.text, importX + 9, ty + 4 + 9));
  out.push(iconSvg('search', 16, LC['search'], searchX + 9, ty + 4 + 9));
  // Nav chips: root level only, tree order, no counts.
  const ny = ty + CHROME.toolbarH;
  paintChipRow(out, roots.map(n => ({ label: nodeDisplayName(n), count: null, color: nodeColor(n) })), 0, ny + 8, W);
  return ny + G.navRowH;
}

// ── Top-level render ─────────────────────────────────────────────────

function renderTodosSvg(data, opts = {}) {
  const { mode, width, phone, height: viewH, scroll, scrollWindow } = viewOpts(opts);
  PHONE = phone;
  Object.assign(G, phone ? G_PHONE : G_DESKTOP);
  G.canvasW = width;
  const todos = normalizeData(data);
  const roots = buildTree(todos).filter(n => n.name !== SHARED_CATEGORY || n.total > 0);
  const engine = loadLayoutEngine();
  const out = [];
  // The shell's banner + header are captured separately from the
  // toolbar: in the app only the header is sticky, the toolbar
  // scrolls with the page (it matters for the --scroll variant).
  const chromeLines = [], toolbarLines = [];
  const contentTop = paintChromeShell(chromeLines, 'todos', (o, ty) => paintTodosToolbar(toolbarLines, ty, roots), { mode, width });
  const gridX = G.mainPad, gridW = G.canvasW - G.mainPad * 2;
  const gridY = contentTop + G.mainPadY;
  const cap = Math.max(1, Math.floor((gridW + G.gridGap) / (G.gridMin + G.gridGap)));
  const gridH = layoutLevelPx(roots, gridW, cap, engine, (node, cx, cy, cw, stretch) => {
    paintNode(out, node, cx, cy, cw, stretch, engine);
  }, gridX, gridY, true, true).height;
  const contentBottom = gridY + gridH + G.mainPadY;
  const footerOpts = {
    mode, width, year: 2026,
    stats: [
      { icon: null, text: `Pending: ${todos.filter(t => !t.done).length}` },
      { icon: 'circle-check', text: `Done: ${todos.filter(t => t.done).length}` },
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
    `<title>DeLaClaw — TODOs</title>`,
    `<desc>Vector replica of the DeLaClaw TODOs tab, generated by scripts/generate-todos-svg.js from the demo dataset. Not a screenshot.</desc>`,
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
  let outPath = cli.out !== undefined ? path.resolve(cli.out) : path.join(ROOT, 'screenshots', 'todos.svg');
  if (scroll && cli.out === undefined) outPath = path.join(ROOT, 'screenshots', 'todos-scroll.svg');
  if (!(width > 0) || !(height > 0)) fail('width and height must be positive');
  let data;
  if (dataset === 'generic') {
    data = extractDemoTodos();
  } else if (dataset === 'showcase') {
    data = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'todos-svg-showcase.json'), 'utf8'));
  } else {
    fail('unknown dataset "' + dataset + '"');
  }
  if (!['demo', 'gdrive', 'local'].includes(mode)) fail('unknown mode "' + mode + '"');
  const svg = renderTodosSvg(data, { mode, width, height, scroll });
  fs.writeFileSync(outPath, svg);
  console.log(`generate-todos-svg: wrote ${path.relative(ROOT, outPath)} (${svg.length} bytes)`);
}

if (require.main === module) main(process.argv);

module.exports = { renderTodosSvg, extractDemoTodos, normalizeData, buildTree, dueInfo, relativeLabel, GEOMETRY: G, STRINGS: S, REFERENCE_DATE, FONT_SUBSET, FONT_WOFF2_B64 };
