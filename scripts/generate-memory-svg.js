'use strict';
// Generates screenshots/memory.svg — a static SVG replica of the
// Memory tab (the flashcards landing view: deck overview) at rest, in
// the state the app's own demo dataset produces: the All filter, the
// default sort, no search. Same approach as the other tab replicas:
// the layout is re-derived from the app's CSS rules, the dataset is
// the app's demo seed (or a showcase file in the same shape), and the
// render is deterministic, so tests/tests.js pins the committed file
// byte-for-byte.
//
// The deck tree is derived exactly like the app's demo store derives
// it (js/main.js buildCatRows): item deck strings become deck rows —
// protected default + __shared__ rows, sections from 'A > B' paths
// (always #3b82f6, no palette slot), buckets taking palette colours
// in encounter order — then sections-pure's buildSectionTree and
// layoutLevel do the grouping and grid placement, the seed's pure
// modules being evaluated whole rather than ported. Card order,
// status and border colours run flashcards.js's own rules: the
// default sort is retrievability ascending (new cards last), the
// badge is New / Due / ceil-days-left, and the left border is the
// FSRS retrievability mapped through the red→amber→green hue ramp
// (muted for new cards). Text items carry their chunk segment bar:
// the segment colour is the chunk's scheduling state (the fill, when
// the chunk has revision scores, is the latest score's width in a
// text-tint overlay), and the item border is the majority state.
//
// Layout notes (measured on the live demo page with the real DM
// Sans): the view is full-width like Calendar — the grid spans the
// page at x16, three 406.7px columns. Deck cards share the
// .project-card frame: a 62px header in the deck colour (name,
// 'N cards/texts' line with the new/due chips, the practice button),
// then the item list — padding 14/8, gap 4, with no cap of its own:
// the card's max-height governs. Cards stretch to their row's
// height at every level, root included, stopping at the cap. Items are
// .bucket-item rows whose height is driven by the taller of the text
// and the (invisible, max-width:0) actions grid: one row of buttons
// is 23.7px, two rows 49.4px — which is why a plain draft (4 buttons
// in a 2-column grid) is taller than a flashcard (3 buttons). The
// Drafts card leads (its nav position defaults to first), with the
// quick-add textarea under its header and proposal blocks inside
// ready drafts. The study session, the day-style modals and every
// hover state are out of scope, like every replica.
//
// A PAO deck is the third deck type: its card spans its whole grid
// row (grid-column: 1/-1, no height cap) and paints the 00-99 grid
// instead of items — ten columns, five when the card itself is
// 680px or narrower (the app's container query, so phone and a
// section-nested grid both drop to five), each cell its number and
// the initials the deck's letter code asks for (js/pao-pure.js,
// evaluated whole), filled cells tinted with the person and their
// three reflex dots (person, action, object, each split left from
// the number and right back to it, hollow when unfilled) under a
// wrapping legend,
// empty ones dashed. Rows are as tall as their tallest cell: the
// dots sit under the person, so a two-line name makes its row
// taller than an empty one. Explicit deck rows in the dataset (the demo's PAO
// deck, which no item deck string can derive) are kept like
// js/main.js keeps them.

const fs = require('fs');
const path = require('path');
const kit = require('./svg-kit.js');
const {
  THEME: T, escXml, r1, textEl, pathEl, roundRectPath, iconSvg, paintHeaderActions, textWidth,
  baseline, mixSrgb, onColorFor,
  FONT_WOFF2_B64, FONT_SUBSET, paintBackground, paintChromeShell, paintFooter, FOOTER_H, loadLucideColors, viewOpts,
  chromeHeights, footerHeight, scrollClipDef, scrollAnimEl,
  evalModule, makeFrozenDate, parseCli, fontFaceCss, phoneFrame,
} = kit;
const LC = loadLucideColors();

// HSL → hex (the flashcard border ramp is an hsl() triple in the app;
// browsers resolve it to rgb, the replica resolves it the same way).
function hslToHex(h, s, l) {
  s /= 100; l /= 100;
  const k = n => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const to = v => Math.round(255 * v).toString(16).padStart(2, '0');
  return `#${to(f(0))}${to(f(8))}${to(f(4))}`;
}

// ── Pure-module evaluation: the kit's evalModule ───────────────────

const REPO = path.join(__dirname, '..');
const VIEWER_TZ = 'Europe/London';

// flashcards.js's retrievability (FSRS power curve), sliced verbatim:
// the block from the FACTOR constant through the function's close.
const FLASH_SRC = fs.readFileSync(path.join(REPO, 'js', 'flashcards.js'), 'utf-8');
const RETR = (() => {
  const start = FLASH_SRC.indexOf('const DECAY');
  const endMarker = '// Interval ≈ stability';
  const end = FLASH_SRC.indexOf(endMarker);
  if (start < 0 || end < 0) throw new Error('generate-memory-svg: retrievability block not found in js/flashcards.js');
  // The two Math.pow calls are rewritten to their exact algebraic
  // forms (0.9^-2 = 1/(0.9·0.9); x^-0.5 = 1/√x): Math.pow is not
  // correctly rounded and differs by 1 ulp between JS engines, which
  // flips a Math.round boundary in the border colour (R·15 = 13.5 for
  // the Titanic card) and would make the render depend on whether it
  // was generated under node or bun. Division and sqrt are IEEE-exact
  // in every engine; the value stays within 1 ulp of the app's.
  const block = FLASH_SRC.slice(start, end)
    .replace('Math.pow(0.9, 1 / -DECAY) - 1', '1 / (0.9 * 0.9) - 1')
    .replace('Math.pow(t / S * FACTOR + 1, -DECAY)', '1 / Math.sqrt(t / S * FACTOR + 1)');
  if (block.includes('Math.pow')) throw new Error('generate-memory-svg: retrievability block changed — pow rewrite no longer applies');
  const fn = new Function(`${block}\nreturn { retrievability, daysBetween };`);
  return fn();
})();

// The demo seed, evaluated under a frozen clock (see extractDemoMemory).
function loadDemoModule() {
  const CAL = evalModule(path.join(REPO, 'js', 'calendar-pure.js'), { Date: FrozenDate });
  const FREQ = evalModule(path.join(REPO, 'js', 'frequency-rule.js'), { parseLocalDate: CAL.parseLocalDate, Date: FrozenDate });
  return evalModule(path.join(REPO, 'js', 'demo-data.js'), {
    computeNextDue: FREQ.computeNextDue,
    parseSceneContent: SCENE.parseSceneContent,
    splitSceneIntoChunks: SCENE.splitSceneIntoChunks,
    localTimeZone: () => VIEWER_TZ,
    wallTimeToInstant: CAL.wallTimeToInstant,
    Date: FrozenDate,
  });
}

// Category palette + the protected rows' colour, sliced from
// js/state.js like the other generators slice them.
function sliceStateConst(name) {
  const src = fs.readFileSync(path.join(REPO, 'js', 'state.js'), 'utf-8');
  const m = src.match(new RegExp(`export const ${name} = (\\[[^\\]]*\\]|'[^']*')`));
  if (!m) throw new Error(`generate-memory-svg: ${name} not found in js/state.js`);
  return new Function(`return (${m[1]});`)();
}
const PALETTE = sliceStateConst('DEFAULT_CATEGORY_PALETTE');
const GENERAL_COLOR = sliceStateConst('GENERAL_CATEGORY_COLOR');
const SECTION_COLOR = '#3b82f6'; // buildCatRows: sections are always this
const FLASH_DEFAULT_COLOR = '#8b5cf6';
const DRAFT_COLOR = '#6b7280';
const FC = { mastered: '#22c55e', ok: '#22c55e', due: '#f59e0b', new: '#6366f1', draft: '#6b7280' };

// ── Frozen reference instant ────────────────────────────────────────
// The demo seed builds its dates from "today": freeze the clock at
// 7 Dec 2026 noon, as in the other replicas.

const REFERENCE_DATE = new Date('2026-12-07T12:00:00.000Z');
const RealDate = Date;
const FrozenDate = makeFrozenDate(REFERENCE_DATE.getTime());
const NOW = REFERENCE_DATE;
const NOW_ISO = NOW.toISOString();

const SCENE = evalModule(path.join(REPO, 'js', 'scene-parse.js'), { Date: FrozenDate });
const SECT = evalModule(path.join(REPO, 'js', 'sections-pure.js'), {});
const PAO = evalModule(path.join(REPO, 'js', 'pao-pure.js'), {});

// ── Geometry (px, measured with DM Sans) ────────────────────────────

const G = {
  gridX: 16, gridW: 1248, gridTop: 169.1, colGap: 14,
  cardRadius: 12, headerH: 62, headerPadX: 16,
  strongSize: 15.2, techSize: 12,
  addTaskH: 58.8,
  listPadTop: 14, listPadBottom: 8, listPadX: 16, cardCap: 750, itemGap: 4,
  itemPadX: 12, itemPadTop: 8, textSize: 13.76, textLine: 18.58,
  actRowH: 23.7, act2RowH: 49.4,
  chipFont: 12.48, chipH: 23, navRowH: 31,
  fcChipSize: 11.2, fcChipH: 18,
  badgeSize: 10.88, badgeH: 18,
  sectionHeaderH: 42.5, sectionPadX: 10,
  rootGap: 14,            // root row gap (10 on phone, as .project-grid)
};
let PHONE = false;

// ── Input handling ──────────────────────────────────────────────────

function fail(msg) { throw new Error(`generate-memory-svg: ${msg}`); }

function normalizeData(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('input must be an object');
  const data = { flashcards: [], flashcard_notes: [], texts: [], text_line_progress: [], flashcard_decks: [], pao_entries: [], pao_stats: [] };
  for (const key of Object.keys(data)) {
    const v = input[key];
    if (v === undefined) continue;
    if (!Array.isArray(v)) fail(`'${key}' must be an array`);
    data[key] = v;
  }
  const seen = new Set();
  const need = (row, table, fields) => {
    if (!row || typeof row !== 'object') fail(`${table} rows must be objects`);
    for (const f of fields) if (row[f] === undefined || row[f] === null || row[f] === '') fail(`${table} row ${row.id || '?'} is missing '${f}'`);
    if (seen.has(`${table}:${row.id}`)) fail(`duplicate ${table} id '${row.id}'`);
    seen.add(`${table}:${row.id}`);
  };
  for (const c of data.flashcards) need(c, 'flashcards', ['id', 'front']);
  for (const d of data.flashcard_notes) need(d, 'flashcard_notes', ['id', 'content']);
  for (const tx of data.texts) need(tx, 'texts', ['id', 'title']);
  for (const d of data.flashcard_decks) need(d, 'flashcard_decks', ['id']);
  for (const e of data.pao_entries) {
    need(e, 'pao_entries', ['id', 'deck_id', 'person']);
    if (!Number.isInteger(e.number) || e.number < 0 || e.number > 99) fail(`pao_entries row ${e.id} needs a number 0-99`);
  }
  for (const p of data.text_line_progress) {
    if (!p || p.text_id === undefined || p.chunk_index === undefined) fail('text_line_progress rows need text_id and chunk_index');
  }
  return data;
}

// ── Deck derivation: js/main.js buildCatRows, ported ───────────────
// Item deck strings become deck rows: protected default + shared
// rows first, sections from 'A > B' paths in #3b82f6 (no palette
// slot), buckets in palette order of first encounter.

function buildDeckRows(items) {
  const names = [...new Set(items.map(i => i.deck).filter(Boolean))];
  const ts = NOW_ISO;
  const rows = [
    { id: 'demo-cat-flashcard_decks-default', name: '', shortname: null, color: GENERAL_COLOR, sort_order: 0, is_protected: true, kind: 'bucket', parent_id: null, created_at: ts, updated_at: ts },
    { id: 'demo-cat-flashcard_decks-shared', name: '__shared__', shortname: null, color: GENERAL_COLOR, sort_order: 9999, is_protected: true, kind: 'bucket', parent_id: null, created_at: ts, updated_at: ts },
  ];
  const lookup = new Map([['', rows[0].id], ['__shared__', rows[1].id]]);
  const sortCounters = new Map();
  const nextSort = (parentId) => {
    const key = parentId || '__root';
    const v = sortCounters.get(key) ?? (parentId ? 0 : 1);
    sortCounters.set(key, v + 1);
    return v;
  };
  const pathRows = new Map();
  let paletteIdx = 0, pathIdx = 0;
  const mkRow = (name, kind, parentId) => {
    const row = {
      id: null, name, shortname: null,
      color: kind === 'section' ? SECTION_COLOR : PALETTE[paletteIdx++ % PALETTE.length],
      sort_order: nextSort(parentId), is_protected: false,
      kind, parent_id: parentId, created_at: ts, updated_at: ts,
    };
    rows.push(row);
    return row;
  };
  names.forEach((name, idx) => {
    const segments = name.split('>').map(s => s.trim()).filter(Boolean);
    if (segments.length <= 1) {
      const row = mkRow(name, 'bucket', null);
      row.id = `demo-cat-flashcard_decks-${idx}`;
      lookup.set(name, row.id);
      return;
    }
    let parentId = null, key = '';
    segments.forEach((seg, i) => {
      key = key ? `${key}>${seg}` : seg;
      const isLeaf = i === segments.length - 1;
      let row = pathRows.get(key);
      if (!row) {
        row = mkRow(seg, isLeaf ? 'bucket' : 'section', parentId);
        row.id = `demo-cat-flashcard_decks-p${pathIdx++}`;
        pathRows.set(key, row);
      }
      if (isLeaf) lookup.set(name, row.id);
      parentId = row.id;
    });
  });
  return { rows, lookup };
}

// ── Markdown (renderMd port, shared shape with the other replicas) ─

function renderMdSegs(text) {
  const segs = [];
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0, m;
  const push = (t, style) => { if (t) segs.push({ text: t, ...style }); };
  while ((m = re.exec(text)) !== null) {
    push(text.slice(last, m.index), {});
    const tok = m[0];
    if (tok.startsWith('**')) push(tok.slice(2, -2), { bold: true });
    else if (tok.startsWith('*')) push(tok.slice(1, -1), { italic: true });
    else if (tok.startsWith('`')) push(tok.slice(1, -1), { code: true });
    else {
      const link = tok.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
      if (link) push(link[1], { link: true });
      else push(tok, {});
    }
    last = m.index + tok.length;
  }
  push(text.slice(last), {});
  return segs.length ? segs : [{ text: '' }];
}

// Word-wrap styled segments (greedy, per-word kit measurement). Each
// returned line is a list of runs {text, bold, italic, code, link}.
function wrapSegs(segs, width, size, baseWeight) {
  const words = [];
  for (const s of segs) {
    for (const part of String(s.text).split(/(\s+)/)) {
      if (part === '') continue;
      words.push({ text: part, bold: !!s.bold, italic: !!s.italic, code: !!s.code, link: !!s.link, space: /^\s+$/.test(part) });
    }
  }
  const wOf = w => textWidth(w.text, size, w.bold ? 700 : baseWeight);
  const lines = [];
  let line = [], lineW = 0, pendingSpace = null;
  const flush = () => { if (line.length) lines.push(line); line = []; lineW = 0; pendingSpace = null; };
  for (const w of words) {
    if (w.space) { if (line.length) pendingSpace = w; continue; }
    const ww = wOf(w);
    const add = (pendingSpace ? wOf(pendingSpace) : 0) + ww;
    if (line.length && lineW + add > width) flush();
    if (pendingSpace && line.length) { line.push(pendingSpace); lineW += wOf(pendingSpace); }
    pendingSpace = null;
    line.push(w); lineW += ww;
  }
  flush();
  return lines.length ? lines : [[]];
}

function paintSegLine(out, x, top, line, size, baseFill, lineBoxH) {
  const yBase = baseline(top, lineBoxH || size * 1.35, size);
  let cx = x;
  for (const w of line) {
    const weight = w.bold ? 700 : 400;
    const fill = w.link ? T.accent : baseFill;
    const t = textEl(cx, yBase, w.text, { size, weight, fill, italic: w.italic });
    out.push(t);
    cx += textWidth(w.text, size, weight);
  }
  return cx;
}

// ── Model ───────────────────────────────────────────────────────────

function parseScores(v) {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string' && v) { try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch { return []; } }
  return [];
}

function buildModel(input) {
  const data = normalizeData(input);
  const { rows: deckRows, lookup } = buildDeckRows([...data.flashcards, ...data.texts]);
  // Explicit rows no item string derived (a PAO deck points at its
  // entries by id), kept as js/main.js setDemoCategoriesFromData does.
  for (const row of data.flashcard_decks) {
    if (!deckRows.some(r => r.id === row.id)) deckRows.push({ kind: 'bucket', parent_id: null, ...row });
  }
  const deckById = new Map(deckRows.map(r => [r.id, r]));
  const deckByName = new Map();
  for (const r of [...deckRows].sort((a, b) => a.sort_order - b.sort_order)) {
    if (!deckByName.has(r.name)) deckByName.set(r.name, r);
  }
  const defaultDeckId = deckRows[0].id, sharedDeckId = deckRows[1].id;
  const deckIdFor = item => item.deck_id || lookup.get(item.deck ?? '') || defaultDeckId;
  for (const c of data.flashcards) c.deck_id = deckIdFor(c);
  for (const tx of data.texts) tx.deck_id = deckIdFor(tx);

  const tree = SECT.buildSectionTree(deckRows.map(r => ({ ...r })));
  const treeById = tree.byId;

  const cardsOf = id => data.flashcards.filter(c => c.deck_id === id);
  const textsOf = id => data.texts.filter(tx => tx.deck_id === id);
  const paoOf = id => data.pao_entries.filter(e => e.deck_id === id);
  function deckType(id) {
    const row = deckById.get(id);
    if (row && ['text', 'flashcard', 'pao'].includes(row.deck_type)) return row.deck_type;
    if (cardsOf(id).length) return 'flashcard';
    if (textsOf(id).length) return 'text';
    if (paoOf(id).length) return 'pao';
    return 'flashcard';
  }
  const itemCount = id => deckType(id) === 'text' ? textsOf(id).length
    : deckType(id) === 'pao' ? paoOf(id).length : cardsOf(id).length;
  const sectionCount = node => SECT.descendantBucketIds(node).reduce((s, id) => s + itemCount(id), 0);
  const displayName = id => {
    const row = deckById.get(id);
    if (!row || row.name === '') return 'General';
    if (row.name === '__shared__') return 'Shared';
    return row.name;
  };
  const hasSharedItems = cardsOf(sharedDeckId).length > 0 || textsOf(sharedDeckId).length > 0 || paoOf(sharedDeckId).length > 0;

  // Card status (renderFlashcardItem): new / due / ok + days + the
  // retrievability border ramp.
  function cardStatus(c) {
    const isNew = !c.last_review;
    const isDue = !isNew && (!c.next_review || new RealDate(c.next_review) <= NOW);
    const R = c.last_review && c.stability ? RETR.retrievability(c.stability, c.last_review, NOW_ISO) : null;
    let badge;
    if (isNew) badge = { label: 'New', cls: 'new' };
    else if (isDue) badge = { label: 'Due', cls: 'due' };
    else {
      const days = c.next_review ? Math.ceil((new RealDate(c.next_review) - NOW) / 86400000) : 0;
      badge = { label: `${days}d`, cls: 'ok' };
    }
    let border = T.muted;
    if (R !== null) {
      const hue = R <= 0.5 ? Math.round(R * 2 * 38) : Math.round(38 + (R - 0.5) * 2 * 104);
      const sat = 70 + Math.round(R * 15), lum = 40 + Math.round(R * 10);
      border = hslToHex(hue, sat, lum);
    }
    return { isNew, isDue, R, badge, border };
  }
  const sortKey = c => (c.last_review && c.stability ? RETR.retrievability(c.stability, c.last_review, NOW_ISO) : 2);

  function deckCounts(id) {
    if (deckType(id) === 'pao') {
      // Scheduling is per reflex, not per cell: the header is the
      // filled count and the letter code, no new/due chips, and the
      // Train pill a filled grid carries (flashcards.js renderPaoDeck).
      const code = PAO.paoCodeOrDefault(deckById.get(id)?.pao_code);
      return { total: paoOf(id).length, unit: `of 100 filled · ${code}`, newCount: 0, dueCount: 0, code };
    }
    if (deckType(id) === 'text') {
      const chunks = textsOf(id).flatMap(tx => chunkStates(tx).filter(ch => ch.revisable));
      return {
        total: textsOf(id).length, unit: 'texts',
        newCount: chunks.filter(ch => ch.isNew).length,
        dueCount: chunks.filter(ch => !ch.isNew && ch.isDue).length,
      };
    }
    const cards = cardsOf(id);
    return {
      total: cards.length, unit: 'cards',
      newCount: cards.filter(c => !c.last_review).length,
      dueCount: cards.filter(c => c.last_review && (!c.next_review || new RealDate(c.next_review) <= NOW)).length,
    };
  }

  // Chunk states for one text (renderTextItem): the chunk list comes
  // from scene-parse's getTextChunks; progress rows join by index,
  // a missing row is a blank (new) chunk, as after auto-repair.
  function chunkStates(tx) {
    const chunks = SCENE.getTextChunks(tx);
    const total = chunks.length;
    const rows = data.text_line_progress.filter(p => p.text_id === tx.id);
    const states = [];
    for (let i = 0; i < total; i++) {
      const ch = rows.find(p => p.chunk_index === i) || {};
      const isNew = !ch.last_review;
      const isDue = !isNew && (!ch.next_review || new RealDate(ch.next_review) <= NOW);
      const cls = isNew ? 'new' : isDue ? 'due' : (ch.stability >= 21 ? 'mastered' : 'ok');
      const scores = parseScores(ch.recent_scores);
      const revisable = !tx.focus_role || (chunks[i] || []).some(ln => SCENE.sceneSpeakersEqual(ln.speaker, tx.focus_role));
      states.push({ isNew, isDue, revisable, cls, stability: ch.stability || 0, last_review: ch.last_review || null, next_review: ch.next_review || null, latest: scores.length ? scores[scores.length - 1] : null });
    }
    return states;
  }

  // One section practice pill per deck type anywhere below it, even
  // at zero; counts are the decks' due+new totals.
  function sectionPractice(node) {
    const ids = SECT.descendantBucketIds(node);
    return ['flashcard', 'text', 'pao'].flatMap(type => {
      const decks = ids.filter(id => deckType(id) === type);
      if (!decks.length) return [];
      // PAO counts reflexes (due + new, the training menu's own pure
      // counts), never cells; its pill is the grid icon, not the
      // Train pill's brain.
      const count = decks.reduce((sum, id) => {
        if (type === 'pao') {
          const entries = paoOf(id);
          const stats = data.pao_stats.filter(r => entries.some(e => e.id === r.entry_id));
          const c = PAO.paoReflexCounts(PAO.paoReflexItems(entries, stats), NOW);
          return sum + c.due + c.fresh;
        }
        const c = deckCounts(id);
        return sum + c.newCount + c.dueCount;
      }, 0);
      return [{ type, count, icon: type === 'pao' ? 'layout-grid' : undefined }];
    });
  }

  // Buckets in render order (tree roots, drafts spliced first — the
  // stored draft nav position defaults to 0).
  const roots = tree.roots.filter(n => n.kind !== 'bucket' || n.id !== sharedDeckId || hasSharedItems);
  const nodes = [];
  const draftsNode = { kind: 'drafts', id: '__drafts' };
  nodes.push(draftsNode, ...roots);

  // Drafts in fetch order: sort_order asc, created_at desc.
  const drafts = [...data.flashcard_notes].sort((a, b) =>
    ((a.sort_order ?? 0) - (b.sort_order ?? 0)) || String(b.created_at || '').localeCompare(String(a.created_at || '')));

  return {
    data, deckById, treeById, defaultDeckId, sharedDeckId,
    cardsOf, textsOf, paoOf, deckType, itemCount, sectionCount, displayName,
    cardStatus, sortKey, deckCounts, chunkStates, sectionPractice, nodes, drafts,
    // Footer Cards (flashcards.js getFlashcardCounts): the root
    // practice scope only — a card whose deck is gone counts nowhere.
    cardCount: SECT.bucketIdsInScope(tree, '__all')
      .filter(id => deckType(id) === 'flashcard')
      .reduce((s, id) => s + cardsOf(id).length, 0),
    hasPao: deckRows.some(r => r.kind !== 'section' && deckType(r.id) === 'pao'),
    proposalPaths: SECT.flattenTree(tree.roots)
      .filter(n => n.kind === 'bucket' && n.id !== sharedDeckId && deckType(n.id) !== 'pao')
      .map(n => SECT.pathLabelOf(n, treeById)),
    proposalColor: Object.fromEntries(SECT.flattenTree(tree.roots)
      .filter(n => n.kind === 'bucket' && n.id !== sharedDeckId && deckType(n.id) !== 'pao')
      .map(n => [SECT.pathLabelOf(n, treeById), n.row?.color || n.color || '#6c6f7e'])),
  };
}

// ── Item measurement ────────────────────────────────────────────────

const LINE = G.textLine;
const spaceW = (size) => textWidth(' ', size, 400);

function badgeW(label) { return textWidth(label, G.badgeSize, 600) + 16; }

function fcChipW(label) { return textWidth(label, G.fcChipSize, 600) + 16; }

// A flashcard row: front truncated at 90 chars, badge at the right.
function measureCardItem(model, c, itemW) {
  const st = model.cardStatus(c);
  const bw = badgeW(st.badge.label);
  const textW = itemW - 28 - bw - 20;
  const front = c.front.length > 90 ? c.front.slice(0, 90) + '…' : c.front;
  const lines = wrapSegs([{ text: front }], textW, G.textSize, 400);
  const contentH = Math.max(lines.length * LINE, G.actRowH);
  return { kind: 'card', c, st, bw, lines, h: contentH + 18 };
}

// A draft row (+ the proposal block when one is ready).
function measureDraftItem(model, d, itemW) {
  const hasProposal = d.proposal_status === 'ready' && d.proposed_front && d.proposed_back;
  const isPending = d.proposal_status === 'pending';
  const btns = hasProposal || isPending ? 3 : 4;
  const actH = btns <= 3 ? G.actRowH : G.act2RowH;
  const badge = isPending ? { label: 'Generating…', w: badgeW('Generating…') } : null;
  const textW = itemW - 28 - (badge ? badge.w + 20 : 10);
  const content = d.content.length > 120 ? d.content.slice(0, 120) + '…' : d.content;
  const lines = wrapSegs(renderMdSegs(content), textW, G.textSize, 400);
  const rowH = Math.max(lines.length * LINE, actH);
  let h = rowH + 18;
  let proposal = null;
  if (hasProposal) {
    proposal = measureProposal(model, d, itemW - 76);
    h += 4 + proposal.h + 8;
  }
  return { kind: 'draft', d, lines, badge, rowH, proposal, h, border: hasProposal ? FC.mastered : isPending ? FC.due : FC.draft };
}

function measureProposal(model, d, propW) {
  const innerW = propW - 2 - 28;
  const qSegs = [{ text: 'Q:', bold: true }, { text: ' ' }, ...renderMdSegs(d.proposed_front)];
  const aSegs = [{ text: 'A:', bold: true }, { text: ' ' }, ...renderMdSegs(d.proposed_back)];
  const qLines = wrapSegs(qSegs, innerW, 13.44, 400);
  const aLines = wrapSegs(aSegs, innerW, 13.44, 400);
  // The shared bucket picker's trigger: it takes the row's spare
  // width to a 280 cap (measured 272.5x25 in the demo card), dot and
  // Lucide chevron, not the native select's widest-option width.
  const current = d.proposed_deck || '';
  const selLabel = current || 'General';
  const selW = Math.min(280, innerW - textWidth('Deck:', 13.12, 700) - 6);
  const selColor = model.proposalColor[current] || '#6c6f7e';
  // Action buttons, wrapped like flex-wrap with gap 8.
  const btnDefs = [
    { label: 'Accept', icon: 'check', cls: 'accept' },
    { label: 'Edit', icon: 'pencil', cls: 'edit' },
    { label: 'Feedback', icon: 'message-square', cls: 'feedback' },
    { label: 'Reject', icon: 'x', cls: 'reject' },
  ];
  for (const b of btnDefs) b.w = 28 + 14 + 4 + textWidth(b.label, G.chipFont, 600) + (b.cls === 'accept' ? 0 : 2);
  const rows = [];
  let row = [], rowW = 0;
  for (const b of btnDefs) {
    const add = (row.length ? 8 : 0) + b.w;
    if (row.length && rowW + add > innerW) { rows.push(row); row = []; rowW = 0; }
    row.push(b); rowW += (row.length > 1 ? 8 : 0) + b.w;
  }
  if (row.length) rows.push(row);
  const actH = rows.length * 26 + (rows.length - 1) * 8;
  const h = 87 + qLines.length * 20.16 + aLines.length * 20.16 + actH;
  return { qLines, aLines, selLabel, selW, selColor, rows, h };
}

// A text row: title/author line, meta line, chunk segment bar.
function measureTextItem(model, tx, itemW) {
  const innerW = itemW - 28;
  const infoW = innerW - 10;
  const title = tx.title.length > 70 ? tx.title.slice(0, 70) + '...' : tx.title;
  const segs = [{ text: title, bold: true }];
  if (tx.author) segs.push({ text: ` — ${tx.author}` });
  const titleLines = wrapSegs(segs, infoW, G.textSize, 400);
  const states = model.chunkStates(tx);
  const total = states.length;
  // The label counts revisable chunks only, as renderTextItem does:
  // hatched role-less chunks hold neither the total nor a legacy mastery.
  const revisable = states.filter(s => s.revisable);
  const mastered = revisable.filter(s => s.cls === 'mastered').length;
  const chunksTxt = total > 0 && revisable.length === 0
    ? 'no chunks for your role' : `${mastered}/${revisable.length} chunks`;
  const dueCount = states.filter(s => s.revisable && (s.isNew || s.isDue)).length;
  const metaH = tx.focus_role ? 19 : 16;
  const infoH = titleLines.length * LINE + 2 + metaH;
  const rowH = Math.max(infoH, G.act2RowH);
  const shown = Math.min(total, 16);
  const hidden = total - shown;
  let h = rowH + 4 + (total > 0 ? 16 : 0) + (hidden > 0 ? 6 + 30 : 0) + 18;
  if (total === 0) h = rowH + 18;
  // Majority border (renderTextItem's reduce order: mastered, ok, due, new).
  let border = model.deckById.get(tx.deck_id)?.color || FLASH_DEFAULT_COLOR;
  if (total > 0) {
    const counts = ['mastered', 'ok', 'due', 'new'].map(cls => ({ cls, n: states.filter(s => s.revisable && s.cls === cls).length }));
    border = counts.reduce((a, b) => (b.n > a.n ? b : a)).cls;
    border = { mastered: FC.mastered, ok: mixSrgb(FC.ok, T.surface, 60), due: FC.due, new: FC.new }[border];
  }
  const lineCount = String(tx.content || '').split('\n').length;
  return { kind: 'text', tx, titleLines, states, total, shown, hidden, mastered, chunksTxt, dueCount, metaH, rowH, lineCount, border, h };
}

function measureItem(model, kind, row, itemW) {
  if (kind === 'flashcard') return measureCardItem(model, row, itemW);
  if (kind === 'text') return measureTextItem(model, row, itemW);
  return measureDraftItem(model, row, itemW);
}

// ── Bucket / section measurement ────────────────────────────────────

function emptyStateH(listW, hint) {
  // The kit's advances run ~1.3% wide of the browser's on this
  // hint (337.6 vs a measured 333.3px), so wrap with 4.5px slack.
  const pW = listW - 32 + 4.5;
  const lines = wrapSegs([{ text: hint }], pW, 13.6, 400);
  return 24 + lines.length * 20.4 + 20 + 38 + 24;
}

function measureBucket(model, node, w) {
  const listW = w - 2 - G.listPadX * 2;
  const itemW = listW;
  let items = [], addH = 0, counts, unit;
  if (node.kind === 'drafts') {
    items = model.drafts.map(d => measureDraftItem(model, d, itemW));
    addH = G.addTaskH;
    counts = {
      total: model.drafts.length, unit: 'items',
      pending: model.drafts.filter(d => d.proposal_status === 'pending').length,
      ready: model.drafts.filter(d => d.proposal_status === 'ready').length,
    };
    unit = 'items';
  } else if (model.deckType(node.id) === 'pao') {
    // The 00-99 grid: columns follow the card's own width (the app's
    // container query) and the card has no height cap.
    counts = model.deckCounts(node.id);
    const cols = w <= 680 ? 5 : 10;
    const cellW = (listW - 4 * (cols - 1)) / cols;
    const entries = model.paoOf(node.id);
    const byNumber = new Map(entries.map(e => [e.number, e]));
    // Rows as tall as their tallest cell (.pao-cell): the empty
    // minimum, or a filled cell's number, person lines and dot row
    // under them — 62.4px for a one-line name, 76.8 for two, the
    // measured 56.4/70.8 of the 8px dots plus the split dots' 14px
    // (both replica widths carry 14px: the app's 12px is for cards
    // narrower than the phone replica's, and the ten-column band
    // just above its switch).
    const minH = cols === 5 ? 58 : 54;
    const personLines = (e) => Math.min(2,
      wrapSegs([{ text: e.person }], cellW - 14, 12.48, 400).length || 1);
    const rowHs = Array.from({ length: 100 / cols }, (_, r) => Math.max(minH,
      ...Array.from({ length: cols }, (_, c) => byNumber.get(r * cols + c))
        .filter(Boolean).map(e => 48 + personLines(e) * 14.4)));
    // The dots legend (.pao-legend): one muted wrapping flex line,
    // only once a cell is filled. The lead names the halves and is
    // long enough to wrap inside its own flex item on a phone, so a
    // row is as tall as its tallest item, like the browser's. At this
    // length the kit's advances run 2.5% narrow of the embedded
    // subset as Chromium renders it (489.9 vs a measured 502px), so
    // the lead is measured and wrapped with that correction or the
    // first swatch lands on its full stop.
    const lead = 'Dots: person, action, object. Left half from the number, right back to it. A hollow half sits out.';
    const leadLines = wrapSegs([{ text: lead }], (listW - 4) / 1.025, 11.52, 400)
      .map(line => line.map(wd => wd.text).join('').trim());
    const legendItems = entries.length ? [
      { text: lead, lines: leadLines, state: undefined, h: leadLines.length * 14,
        w: Math.min(textWidth(lead, 11.52, 400) * 1.025, listW - 4) },
      ...[['New', 'new'], ['Due', 'due'], ['On track', 'ok'], ['Mastered', 'mastered'], ['Empty', null]]
        .map(([text, state]) => ({ text, state, h: 14 })),
    ] : [];
    const legendRows = [];
    let lx = 2, lrow = [];
    const flushLegend = () => {
      if (lrow.length) legendRows.push({ items: lrow, h: Math.max(...lrow.map(i => i.h)) });
      lrow = []; lx = 2;
    };
    for (const item of legendItems) {
      const iw = item.state === undefined ? item.w : 19 + textWidth(item.text, 11.52, 400);
      if (lrow.length && lx + iw > listW - 2) flushLegend();
      lrow.push({ ...item, x: lx }); lx += iw + 12;
    }
    flushLegend();
    const legendH = legendRows.length
      ? 6 + legendRows.reduce((a, r) => a + r.h, 0) + (legendRows.length - 1) * 4 : 0;
    const stats = model.data.pao_stats.filter(r => entries.some(e => e.id === r.entry_id));
    const listContentH = G.listPadTop + (legendH ? legendH + 4 : 0)
      + rowHs.reduce((a, h) => a + h, 0) + 4 * (rowHs.length - 1) + G.listPadBottom;
    return {
      node, w, items: [], counts, unit: counts.unit, listContentH,
      listH: listContentH, natural: G.headerH + listContentH + 1, addH: 0,
      pao: { cols, cellW, rowHs, code: counts.code, byNumber, legendRows, legendH,
        states: PAO.paoGridStates(entries, stats, NOW) },
    };
  } else {
    const type = model.deckType(node.id);
    const rows = type === 'text' ? model.textsOf(node.id) : [...model.cardsOf(node.id)].sort((a, b) => model.sortKey(a) - model.sortKey(b));
    items = rows.map(r => measureItem(model, type, r, itemW));
    counts = model.deckCounts(node.id);
    unit = counts.unit;
  }
  const listContentH = items.length === 0
    ? G.listPadTop + emptyStateH(listW, 'This deck is empty. Add your first item to get started.') + G.listPadBottom
    : G.listPadTop + items.reduce((s, i) => s + i.h, 0) + G.itemGap * (items.length - 1) + G.listPadBottom;
  const listH = Math.min(listContentH, G.cardCap - G.headerH - addH - 1); // the card caps, the list doesn't
  const natural = G.headerH + (node.kind === 'drafts' && PHONE ? 0.5 : 0) + addH + listH + 1;
  return { node, w, items, counts, unit, listContentH, listH, natural, addH };
}

function abstractNode(model, node) {
  if (node.kind === 'drafts') return { id: '__drafts', kind: 'bucket', children: [] };
  return {
    id: node.id, kind: node.kind,
    children: node.kind === 'section' ? node.children.map(ch => abstractNode(model, ch)) : [],
  };
}

function measureSection(model, node, w, spanCols) {
  const levelW = w - 2 * (5 + G.sectionPadX);
  const abs = node.children.map(ch => abstractNode(model, ch));
  const lay = SECT.layoutLevel(abs, Math.max(1, spanCols));
  const m = Math.max(1, lay.maxBlocks);
  const colW = Math.min(700, (levelW - (m - 1) * G.colGap) / m);
  const usedW = m * colW + (m - 1) * G.colGap;
  const xOff = (levelW - usedW) / 2;
  // Flow the children into rows at their widths.
  const rows = [];
  let cur = [], col = 0;
  node.children.forEach((child, i) => {
    const p = lay.placements[i];
    if (p.rows > 1) fail('a section needing a multi-row span is outside the replica\'s envelope');
    if (child.kind === 'bucket' && model.deckType(child.id) === 'pao') {
      // grid-column: 1/-1 — the grid takes its level's whole width.
      if (cur.length) { rows.push(cur); cur = []; col = 0; }
      rows.push([{ child, meas: measureBucket(model, child, usedW), cols: m, x: xOff, w: usedW }]);
      return;
    }
    if (col > 0 && col + p.cols > m) { rows.push(cur); cur = []; col = 0; }
    const cw = p.cols * colW + (p.cols - 1) * G.colGap;
    const meas = child.kind === 'section' ? measureSection(model, child, cw, p.cols) : measureBucket(model, child, cw);
    cur.push({ child, meas, cols: p.cols, x: xOff + col * (colW + G.colGap), w: cw });
    col += p.cols;
  });
  if (cur.length) rows.push(cur);
  const rowHs = rows.map(r => Math.max(...r.map(c => c.meas.natural)));
  const levelH = rowHs.reduce((s, h) => s + h, 0) + G.colGap * (rows.length - 1);
  const chipsZone = 10 + (node.children.length > 1 ? G.chipH : 0) + 10;
  const practice = model.sectionPractice(node);
  const headerH = practice.length ? 46 : G.sectionHeaderH;
  const natural = 5 + headerH + chipsZone + levelH + 15;
  return { node, w, rows, rowHs, levelH, natural, practice, headerH, isSection: true };
}

function measureNode(model, node, w, spanCols) {
  return node.kind === 'section' ? measureSection(model, node, w, spanCols) : measureBucket(model, node, w);
}

// ── Painting: toolbar ───────────────────────────────────────────────

function paintToolbar(out, ty, hasPao) {
  if (PHONE) {
    // Phone toolbar (86px): filter pills (36px) + the sort select
    // under them at the left; the right cluster wraps — practice
    // buttons as icon-only circles + import on row 1 (four circles
    // with a PAO grid, measured live at 390), new-deck and search
    // on row 2.
    let x = 6;
    const filters = [['All', true], ['Due', false], ['New', false], ['Mastered', false]];
    for (const [label, active] of filters) {
      // Phone filter buttons carry a 60.3px minimum width.
      const w = Math.max(60.3, textWidth(label, 13.12, active ? 600 : 500) + 10);
      if (active) out.push(pathEl(roundRectPath(x, ty + 8, w, 36, 18, 18, 18, 18), mixSrgb(T.accent, T.bg, 10)));
      out.push(textEl(x + 5, baseline(ty + 8, 36, 13.12), label, { size: 13.12, weight: active ? 600 : 500, fill: active ? T.accent : T.filterText }));
      x += w + 4;
    }
    out.push(textEl(16, baseline(ty + 44, 36, 13.12), 'Default', { size: 13.12, weight: 500, fill: T.muted }));
    out.push(iconSvg('chevron-down', 12, T.muted, 6 + 126 - 24, ty + 44 + 12));
    const W = CANVAS_W;
    const row1 = [['play', LC['play']], ['book-open', LC['book-open']],
      ...(hasPao ? [['layout-grid', '#14b8a6']] : []), ['upload', T.text]];
    row1.forEach(([icon, col], i) => {
      const bx = W - 6 - 34 - (row1.length - 1 - i) * 36;
      if (icon !== 'upload') out.push(`<circle cx="${r1(bx + 17)}" cy="${r1(ty + 8 + 17)}" r="17" fill="${escXml(mixSrgb(col, T.surface, 12))}"/>`);
      out.push(iconSvg(icon, 16, col, bx + 9, ty + 8 + 9));
    });
    out.push(iconSvg('folder-plus', 16, LC['folder-plus'], W - 6 - 34 - 36 + 9, ty + 44 + 9));
    out.push(iconSvg('search', 16, LC['search'], W - 6 - 34 + 9, ty + 44 + 9));
    return;
  }
  // Filters (left): All / Due / New / Mastered + the sort select.
  let x = 16;
  const filters = [['All', true], ['Due', false], ['New', false], ['Mastered', false]];
  for (const [label, active] of filters) {
    const w = textWidth(label, 13.12, active ? 600 : 500) + 10;
    if (active) out.push(pathEl(roundRectPath(x, ty + 4, w, 29, 20, 20, 20, 20), mixSrgb(T.accent, T.bg, 10)));
    out.push(textEl(x + 5, baseline(ty + 4, 29, 13.12), label, { size: 13.12, weight: active ? 600 : 500, fill: active ? T.accent : T.filterText }));
    x += w + 4;
  }
  // Sort select ('Default'), native width measured live.
  out.push(textEl(x + 10, baseline(ty + 4, 29, 13.12), 'Default', { size: 13.12, weight: 500, fill: T.muted }));
  out.push(iconSvg('chevron-down', 12, T.muted, x + 126 - 24, ty + 4 + 8.5));
  // Right: labelled practice buttons (PAO only with a grid, like the
  // app), import, new deck, search.
  const right = [];
  const lab = (icon, label) => 12 + 14 + 5 + textWidth(label, G.chipFont, 500) + 12 + 2;
  right.push({ w: lab('play', 'Flashcards'), icon: 'play', label: 'Flashcards' });
  right.push({ w: lab('book-open', 'Texts'), icon: 'book-open', label: 'Texts' });
  if (hasPao) right.push({ w: lab('layout-grid', 'PAO'), icon: 'layout-grid', label: 'PAO', color: '#14b8a6' });
  right.push({ w: 34, icon: 'upload' });
  right.push({ w: 34, icon: 'folder-plus' });
  right.push({ w: 34, icon: 'search' });
  let rx = CANVAS_W - 16 - right.reduce((s, b) => s + b.w, 0) - 2 * (right.length - 1);
  for (const b of right) {
    if (b.label) {
      out.push(pathEl(roundRectPath(rx, ty + 6, b.w, 30, 8, 8, 8, 8), T.surface, `stroke="${T.border}"`));
      out.push(iconSvg(b.icon, 14, b.color || LC[b.icon] || T.muted, rx + 13, ty + 6 + 8));
      out.push(textEl(rx + 13 + 14 + 5, baseline(ty + 6, 30, G.chipFont), b.label, { size: G.chipFont, weight: 500, fill: T.muted }));
    } else {
      out.push(pathEl(roundRectPath(rx, ty + 4, 34, 34, 8, 8, 8, 8), T.surface, `stroke="${T.border}"`));
      out.push(iconSvg(b.icon, 16, LC[b.icon] || T.muted, rx + 9, ty + 4 + 9));
    }
    rx += b.w + 2;
  }
}

// ── Painting: nav chips ─────────────────────────────────────────────

function chipW(label, count, iconSize) {
  const text = count === null || count === undefined ? label : `${label} (${count})`;
  return 8 + iconSize + 5 + textWidth(text, G.chipFont, 600) + 8;
}

function buildNavChips(model) {
  const chips = [];
  chips.push({ label: 'Card Drafts', count: model.drafts.length, icon: 'file-edit', iconSize: 14, color: DRAFT_COLOR });
  for (const n of model.nodes.slice(1)) {
    const row = model.deckById.get(n.id);
    const color = row?.color || FLASH_DEFAULT_COLOR;
    if (n.kind === 'section') {
      chips.push({ label: row.shortname || row.name || '', count: model.sectionCount(n), icon: 'folder', iconSize: 12, color });
    } else {
      chips.push({
        label: row.shortname || model.displayName(n.id),
        count: model.itemCount(n.id),
        icon: model.deckType(n.id) === 'text' ? 'book-open' : model.deckType(n.id) === 'pao' ? 'layout-grid' : 'layers', iconSize: 12, color,
      });
    }
  }
  return chips;
}

function navChipRows(model) {
  const chips = buildNavChips(model);
  const widths = chips.map(c => chipW(c.label, c.count, c.iconSize));
  if (!PHONE) return [chips.map((_, i) => i)];
  const rows = [];
  let row = [], rowW = 0;
  chips.forEach((c, i) => {
    if (row.length && rowW + 5 + widths[i] > CANVAS_W - 32) { rows.push(row); row = []; rowW = 0; }
    row.push(i); rowW += (rowW ? 5 : 0) + widths[i];
  });
  if (row.length) rows.push(row);
  return rows;
}

function paintNavChips(out, model, cy) {
  const chips = buildNavChips(model);
  const widths = chips.map(c => chipW(c.label, c.count, c.iconSize));
  const rows = navChipRows(model);
  rows.forEach((r, ri) => {
    const total = r.reduce((s, i) => s + widths[i], 0) + (r.length - 1) * 5;
    let x = (CANVAS_W - total) / 2;
    for (const i of r) {
      const c = chips[i], w = widths[i];
      const text = `${c.label} (${c.count})`;
      out.push(pathEl(roundRectPath(x, cy + ri * 28, w, G.chipH, 11.5, 11.5, 11.5, 11.5), mixSrgb(c.color, T.surface, 12)));
      out.push(iconSvg(c.icon, c.iconSize, c.color, x + 8, cy + ri * 28 + (G.chipH - c.iconSize) / 2));
      out.push(textEl(x + 8 + c.iconSize + 5, baseline(cy + ri * 28, G.chipH, G.chipFont), text, { size: G.chipFont, weight: 600, fill: mixSrgb(c.color, T.text, 80) }));
      x += w + 5;
    }
  });
}

// ── Painting: items ─────────────────────────────────────────────────

function itemFrame(out, x, y, w, h, borderColor) {
  out.push(pathEl(roundRectPath(x, y, w, h, 8, 8, 8, 8), T.surface));
  // Left accent: the 3px border-left, clipped to the rounded corner.
  // The clip id derives from the position so repeated renders in one
  // process stay byte-identical.
  const cid = `ic${Math.round(x * 10)}-${Math.round(y * 10)}`;
  out.push(`<clipPath id="${cid}"><path d="${roundRectPath(x, y, w, h, 8, 8, 8, 8)}"/></clipPath>`);
  out.push(`<g clip-path="url(#${cid})"><rect x="${r1(x)}" y="${r1(y)}" width="3" height="${r1(h)}" fill="${escXml(borderColor)}"/></g>`);
}

function badgeColors(cls) {
  if (cls === 'new') return { bg: mixSrgb(FC.new, T.surface, 15), fg: FC.new };
  if (cls === 'due') return { bg: mixSrgb(FC.due, T.surface, 15), fg: FC.due };
  return { bg: mixSrgb(FC.mastered, T.surface, 12), fg: FC.mastered };
}

function paintBadge(out, rightX, cy, label, cls) {
  const { bg, fg } = badgeColors(cls);
  const w = badgeW(label);
  out.push(pathEl(roundRectPath(rightX - w, cy - G.badgeH / 2, w, G.badgeH, 4, 4, 4, 4), bg));
  out.push(textEl(rightX - w + 8, baseline(cy - G.badgeH / 2, G.badgeH, G.badgeSize), label, { size: G.badgeSize, weight: 600, fill: fg }));
  return w;
}

function paintCardItem(out, m, x, y, w) {
  itemFrame(out, x, y, w, m.h, m.st.border);
  const textX = x + 15;
  const rowTop = y + 9 + (Math.max(m.lines.length * LINE, G.actRowH) - m.lines.length * LINE) / 2;
  m.lines.forEach((line, i) => {
    paintSegLine(out, textX, rowTop + i * LINE, line, G.textSize, T.text, LINE);
  });
  const cy = y + 9 + Math.max(m.lines.length * LINE, G.actRowH) / 2;
  paintBadge(out, x + w - 13, cy, m.st.badge.label, m.st.badge.cls);
}

function paintDraftItem(out, m, x, y, w) {
  itemFrame(out, x, y, w, m.h, m.border);
  const textX = x + 15;
  const rowTop = y + 9 + (m.rowH - m.lines.length * LINE) / 2;
  m.lines.forEach((line, i) => {
    paintSegLine(out, textX, rowTop + i * LINE, line, G.textSize, T.text, LINE);
  });
  if (m.badge) {
    const cy = y + 9 + m.rowH / 2;
    paintBadge(out, x + w - 13, cy, m.badge.label, 'due');
  }
  if (m.proposal) paintProposal(out, m.proposal, x + 47, y + 9 + m.rowH + 4, w - 76);
}

function paintProposal(out, p, x, y, w) {
  const bg = mixSrgb(FC.mastered, T.surface, 6);
  const bd = mixSrgb(FC.mastered, T.surface, 15);
  out.push(pathEl(roundRectPath(x, y, w, p.h, 8, 8, 8, 8), bg, `stroke="${bd}"`));
  const ix = x + 15;
  let cy = y + 11;
  out.push(iconSvg('sparkles', 14, FC.mastered, ix + 1, cy + 1));
  out.push(textEl(ix + 19, baseline(cy, 16, 12), 'Proposed card:', { size: 12, weight: 600, fill: FC.mastered }));
  cy += 16 + 6;
  for (const line of p.qLines) { paintSegLine(out, ix, cy, line, 13.44, T.text, 20.16); cy += 20.16; }
  cy += 4;
  for (const line of p.aLines) { paintSegLine(out, ix, cy, line, 13.44, T.text, 20.16); cy += 20.16; }
  cy += 6;
  // Deck row: 'Deck:' + the bucket picker trigger.
  out.push(textEl(ix, baseline(cy, 25, 13.12), 'Deck:', { size: 13.12, weight: 700, fill: T.muted }));
  const selX = ix + textWidth('Deck:', 13.12, 700) + 6;
  out.push(pathEl(roundRectPath(selX, cy, p.selW, 25, 6, 6, 6, 6), T.bg, `stroke="${T.border}"`));
  out.push(`<circle cx="${r1(selX + 13)}" cy="${r1(cy + 12.5)}" r="5" fill="${p.selColor}"/>`);
  out.push(textEl(selX + 25, baseline(cy, 25, 13.12), p.selLabel, { size: 13.12, fill: T.text }));
  out.push(iconSvg('chevron-down', 14, T.muted, selX + p.selW - 22, cy + (25 - 14) / 2));
  cy += 25 + 8;
  for (const row of p.rows) {
    let bx = ix;
    for (const b of row) {
      const isAccept = b.cls === 'accept';
      if (isAccept) out.push(pathEl(roundRectPath(bx, cy, b.w, 26, 6, 6, 6, 6), FC.mastered));
      else out.push(pathEl(roundRectPath(bx, cy, b.w, 26, 6, 6, 6, 6), bg, `stroke="${T.border}"`));
      out.push(iconSvg(b.icon, 14, isAccept ? '#ffffff' : (LC[b.icon] || T.muted), bx + 14, cy + 6));
      out.push(textEl(bx + 14 + 14 + 4, baseline(cy, 26, G.chipFont), b.label, { size: G.chipFont, weight: 600, fill: isAccept ? '#ffffff' : T.muted }));
      bx += b.w + 8;
    }
    cy += 26 + 8;
  }
}

function paintTextItem(out, m, x, y, w) {
  itemFrame(out, x, y, w, m.h, m.border);
  const ix = x + 15;
  const infoTop = y + 9 + (m.rowH - (m.titleLines.length * LINE + 2 + m.metaH)) / 2;
  m.titleLines.forEach((line, i) => {
    paintSegLine(out, ix, infoTop + i * LINE, line, G.textSize, T.text, LINE);
  });
  // Meta line: 'N lines' + layers icon + 'M/T chunks' + badges.
  const metaY = infoTop + m.titleLines.length * LINE + 2;
  let mx = ix;
  const metaBase = baseline(metaY, m.metaH, 12);
  out.push(textEl(mx, metaBase, `${m.lineCount} lines`, { size: 12, fill: T.muted }));
  mx += textWidth(`${m.lineCount} lines`, 12, 400) + 4;
  out.push(iconSvg('layers', 12, LC['layers'] || T.muted, mx, metaY + (m.metaH - 12) / 2));
  mx += 12 + 4;
  const chunksTxt = m.chunksTxt;
  out.push(textEl(mx, metaBase, chunksTxt, { size: 12, fill: T.muted }));
  mx += textWidth(chunksTxt, 12, 400) + 4;
  if (m.dueCount > 0) {
    const label = `${m.dueCount} due`;
    const bw = textWidth(label, G.badgeSize, 600) + 12;
    out.push(pathEl(roundRectPath(mx, metaY + (m.metaH - 16) / 2, bw, 16, 4, 4, 4, 4), mixSrgb(FC.due, T.surface, 15)));
    out.push(textEl(mx + 6, baseline(metaY + (m.metaH - 16) / 2, 16, G.badgeSize), label, { size: G.badgeSize, weight: 600, fill: FC.due }));
    mx += bw + 4;
  }
  if (m.tx.focus_role) {
    const label = `as ${m.tx.focus_role}`;
    const bw = textWidth(label, 11.52, 600) + 18;
    out.push(pathEl(roundRectPath(mx + 6, metaY + (m.metaH - 19) / 2, bw, 19, 9.5, 9.5, 9.5, 9.5), mixSrgb('#646cff', T.surface, 10), `stroke="${mixSrgb('#646cff', T.surface, 30)}"`));
    out.push(textEl(mx + 6 + 9, baseline(metaY + (m.metaH - 19) / 2, 19, 11.52), label, { size: 11.52, weight: 600, fill: T.accent }));
  }
  // Segment bar.
  if (m.total > 0) {
    const barY = y + 9 + m.rowH + 4;
    const barW = w - 28;
    const segW = (barW - (m.shown - 1) * 3) / m.shown;
    const segFill = {
      new: mixSrgb(FC.new, T.surface, 30),
      due: mixSrgb(FC.due, T.surface, 50),
      ok: mixSrgb(FC.ok, T.surface, 60),
      mastered: FC.mastered,
    };
    for (let i = 0; i < m.shown; i++) {
      const s = m.states[i];
      const sx = ix + i * (segW + 3);
      if (!s.revisable) {
        // .tr-seg-no-role: green hatching (45deg, 6px pitch, 2.5px
        // stripes on an 18% tint), no score fill — fine as it is.
        const cid = `trHatch-${Math.round(sx * 10)}-${Math.round(barY * 10)}-${i}`;
        out.push(pathEl(roundRectPath(sx, barY, segW, 16, 2, 2, 2, 2), mixSrgb(FC.mastered, T.surface, 18)));
        out.push(`<clipPath id="${cid}"><path d="${roundRectPath(sx, barY, segW, 16, 2, 2, 2, 2)}"/></clipPath>`);
        const stripes = [];
        for (let d = -16; d < segW + 16; d += 6 * Math.SQRT2) {
          stripes.push(`<line x1="${r1(sx + d)}" y1="${r1(barY)}" x2="${r1(sx + d + 16)}" y2="${r1(barY + 16)}" stroke="${FC.mastered}" stroke-width="2.5"/>`);
        }
        out.push(`<g clip-path="url(#${cid})">${stripes.join('')}</g>`);
        continue;
      }
      out.push(pathEl(roundRectPath(sx, barY, segW, 16, 2, 2, 2, 2), segFill[s.cls]));
      if (s.latest !== null && s.latest > 0) {
        out.push(pathEl(roundRectPath(sx, barY, Math.max(2, segW * Math.min(1, s.latest)), 16, 2, 0, 0, 2), mixSrgb(T.text, segFill[s.cls], 32)));
      }
      if (s.latest === 0) out.push(`<rect x="${r1(sx)}" y="${r1(barY)}" width="3" height="16" fill="${escXml(RED)}"/>`);
    }
    if (m.hidden > 0) {
      const label = `Show more (${m.hidden})`;
      const tw = textWidth(label, G.chipFont, 600) + 12 + 14 + 6 + 12 + 2;
      const tx = ix, ty = barY + 16 + 6;
      out.push(pathEl(roundRectPath(tx, ty, tw, 30, 15, 15, 15, 15), mixSrgb(T.accent, T.surface, 10), `stroke="${T.accent}"`));
      out.push(textEl(tx + 12, baseline(ty, 30, G.chipFont), label, { size: G.chipFont, weight: 600, fill: T.text }));
      out.push(iconSvg('chevron-down', 14, T.text, tx + 12 + textWidth(label, G.chipFont, 600) + 6, ty + 8));
    }
  }
}

function paintItem(out, m, x, y, w) {
  if (m.kind === 'card') paintCardItem(out, m, x, y, w);
  else if (m.kind === 'text') paintTextItem(out, m, x, y, w);
  else paintDraftItem(out, m, x, y, w);
}

// ── Painting: buckets and sections ──────────────────────────────────

const RED = '#ef4444';

function paintPracticePill(out, type, count, right, top, on, color, icon) {
  const label = String(count);
  const bw = 28 + 14 + 4 + textWidth(label, G.chipFont, 600);
  const bx = right - bw;
  out.push(pathEl(roundRectPath(bx, top, bw, 26, 8, 8, 8, 8), mixSrgb(on, color, 20)));
  out.push(iconSvg(icon || (type === 'text' ? 'book-open' : type === 'pao' ? 'brain' : 'play'), 14, on, bx + 14, top + 6));
  out.push(textEl(bx + 14 + 14 + 4, baseline(top, 26, G.chipFont), label, { size: G.chipFont, weight: 600, fill: on }));
  return bw;
}

function paintBucketHeader(out, model, meas, x, y, w) {
  const node = meas.node;
  const isDrafts = node.kind === 'drafts';
  const row = isDrafts ? null : model.deckById.get(node.id);
  const color = isDrafts ? DRAFT_COLOR : (row?.color || FLASH_DEFAULT_COLOR);
  const on = onColorFor(color);
  out.push(pathEl(roundRectPath(x + 1, y, w - 2, G.headerH, 11, 11, 0, 0), color));
  const type = isDrafts ? null : model.deckType(node.id);
  const icon = isDrafts ? 'file-edit' : type === 'text' ? 'book-open' : type === 'pao' ? 'layout-grid' : 'layers';
  const iconSize = isDrafts ? 16 : 14;
  const name = isDrafts ? 'Card Drafts' : model.displayName(node.id);
  const ix = x + 17;
  out.push(iconSvg(icon, iconSize, on, ix, y + 14 + (20 - iconSize) / 2));
  out.push(textEl(ix + iconSize + 5, baseline(y + 14, 20, G.strongSize), name, { size: G.strongSize, weight: 600, fill: on, spacing: -0.2 }));
  // Tech line: 'N cards/texts/items' + status chips.
  const techY = y + 40;
  let tx = ix;
  const techFill = mixSrgb(on, color, 75);
  const totalTxt = `${meas.counts.total} ${meas.unit}`;
  out.push(textEl(tx, baseline(techY, 16, G.techSize), totalTxt, { size: G.techSize, fill: techFill }));
  tx += textWidth(totalTxt, G.techSize, 400);
  const chip = (label, cls) => {
    const cw = fcChipW(label);
    tx += spaceW(G.techSize);
    const bg = mixSrgb(on, color, 20);
    out.push(pathEl(roundRectPath(tx, y + 39, cw, G.fcChipH, 9, 9, 9, 9), bg));
    out.push(textEl(tx + 8, baseline(y + 39, G.fcChipH, G.fcChipSize), label, { size: G.fcChipSize, weight: 600, fill: on }));
    tx += cw;
  };
  if (isDrafts) {
    if (meas.counts.pending > 0) chip(`${meas.counts.pending} Generating…`, 'due');
    if (meas.counts.ready > 0) chip(`${meas.counts.ready} ready`, 'new');
  } else {
    if (meas.counts.newCount > 0) chip(`${meas.counts.newCount} new`, 'new');
    if (meas.counts.dueCount > 0) chip(`${meas.counts.dueCount} due`, 'due');
  }
  // Practice button (or the all-done check), then the management
  // cluster: add item + edit + kebab, or the fewer actions a default
  // deck or Drafts has. Desktop reserves the cluster's width
  // while hover-hidden; touch paints it.
  const practice = meas.counts.newCount + meas.counts.dueCount;
  const acts = isDrafts ? [['link', 14]]
    : type === 'pao' ? [['upload', 14], ['pencil', 14], ['more-vertical', 16]]
      : node.id === model.defaultDeckId ? [['plus', 16], ['link', 14]]
        : [['plus', 16], ['pencil', 14], ['more-vertical', 16]];
  const actsW = acts.reduce((sum, [, size]) => sum + size + 12, 0) + 6 * (acts.length - 1);
  const right = x + w - (PHONE ? 13 : 17);
  const paoTrain = type === 'pao' && meas.counts.total > 0;
  if (PHONE) paintHeaderActions(out, acts, right, y + (!isDrafts && (practice > 0 || paoTrain) ? 27 : 24.5), on, 6);
  const practiceRight = right - actsW - 6;
  if (!isDrafts && paoTrain) {
    paintPracticePill(out, type, 'Train', practiceRight, y + 14, on, color);
  } else if (!isDrafts && practice > 0) {
    paintPracticePill(out, type, practice, practiceRight, y + 14, on, color);
  } else if (!isDrafts && type !== 'pao' && meas.counts.total > 0) {
    out.push(iconSvg('circle-check', 14, mixSrgb(on, color, 85), practiceRight - 14, y + 17.5));
  }
}

// The PAO grid (.pao-grid / .pao-cell): number + the initials the
// letter code asks for, the person under them on a filled cell
// (two lines at most, ellipsised like the line clamp) and the three
// reflex dots on its floor under the legend, dashed and muted when
// empty, the deck colour as the filled cell's left edge. A 14px dot
// is two halves with the app's 1px seam between them: left the
// forward reflex, right the reverse, each its own state; a reverse
// sitting out ('off') stays hollow inside the dot's muted outline,
// and an unfilled field is the hollow dot. Dot colours are the chunk
// bar's: ok is the mastered green at 60% (--fc-ok).
function paintPaoDot(out, cx, cy, role, bg) {
  if (!role) {
    out.push(`<circle cx="${r1(cx)}" cy="${r1(cy)}" r="6.25" fill="none" stroke="${T.muted}" stroke-width="1.5" opacity="0.65"/>`);
    return;
  }
  if (role.reverse === 'off') {
    out.push(`<circle cx="${r1(cx)}" cy="${r1(cy)}" r="6.25" fill="none" stroke="${T.muted}" stroke-width="1.5" opacity="0.65"/>`);
  }
  // The chord 0.5px from the centre, so the seam is the 1px the CSS
  // gap leaves; its half-height is sqrt(7^2 - 0.5^2).
  const dy = 6.98;
  const half = (state, side) => {
    if (!state || state === 'off') return;
    const x = cx + side * 0.5;
    const fill = state === 'ok' ? mixSrgb(FC.ok, bg, 60) : FC[state];
    out.push(`<path d="M ${r1(x)} ${r1(cy - dy)} A 7 7 0 0 ${side < 0 ? 0 : 1} ${r1(x)} ${r1(cy + dy)} Z" fill="${fill}"/>`);
  };
  half(role.forward, -1);
  half(role.reverse, 1);
}
function paintPaoGrid(out, meas, color, x, y, w) {
  const { cols, cellW, rowHs, code, byNumber, legendRows, legendH, states } = meas.pao;
  const body = mixSrgb(color, T.surface, 6);
  let legendY = y + 2;
  for (const row of legendRows) {
    for (const item of row.items) {
      let tx = x + item.x;
      // The flex line centres its items, so a swatch beside a
      // wrapped lead sits at the row's middle, not its top.
      const iy = legendY + (row.h - item.h) / 2;
      if (item.state !== undefined) {
        paintPaoDot(out, tx + 7, iy + 7,
          item.state ? { forward: item.state, reverse: item.state } : null, body);
        tx += 19;
      }
      (item.lines || [item.text]).forEach((line, i) =>
        out.push(textEl(tx, baseline(iy + i * 14, 14, 11.52), line, { size: 11.52, fill: T.muted })));
    }
    legendY += row.h + 4;
  }
  if (legendH) y += legendH + 4;
  const rowYs = []; let acc = y;
  for (const h of rowHs) { rowYs.push(acc); acc += h + 4; }
  for (let n = 0; n < 100; n++) {
    const cx = x + (n % cols) * (cellW + 4);
    const cy = rowYs[Math.floor(n / cols)];
    const cellH = rowHs[Math.floor(n / cols)];
    const entry = byNumber.get(n);
    if (entry) {
      out.push(pathEl(roundRectPath(cx, cy, cellW, cellH, 8, 8, 8, 8), mixSrgb(color, body, 10),
        `stroke="${mixSrgb(color, body, 45)}"`));
      out.push(`<path d="${roundRectPath(cx, cy, 3, cellH, 8, 0, 0, 8)}" fill="${color}"/>`);
    } else {
      out.push(pathEl(roundRectPath(cx, cy, cellW, cellH, 8, 8, 8, 8), mixSrgb(T.surface, body, 55),
        `stroke="${T.border}" stroke-dasharray="3 3"`));
    }
    out.push(textEl(cx + 7, baseline(cy + 6, 15, 12.48), PAO.paoNumberLabel(n),
      { size: 12.48, weight: 700, fill: entry ? T.text : T.muted }));
    out.push(textEl(cx + cellW - 7, baseline(cy + 6, 15, 11.2), PAO.paoInitials(n, code),
      { size: 11.2, weight: 700, anchor: 'end', fill: entry ? mixSrgb(color, T.text, 65) : T.muted })); // .pao-cell-filled .pao-cell-initials: cat colour 65% + text
    if (entry) {
      const maxW = cellW - 14;
      let lines = wrapSegs([{ text: entry.person }], maxW, 12.48, 400)
        .map(line => line.map(wd => wd.text).join('').trim());
      if (lines.length > 2) lines = [lines[0], lines[1] + '…'];
      lines = lines.map(line => {
        let t = line;
        while (t.length > 1 && textWidth(t, 12.48, 400) > maxW) t = t.slice(0, -2) + '…';
        return t;
      });
      lines.forEach((line, i) => out.push(textEl(cx + 7, baseline(cy + 23 + i * 15.6, 15.6, 12.48), line,
        { size: 12.48, fill: T.text })));
      // The three dots, person / action / object, on the cell's floor.
      const roles = states.get(entry.id) || {};
      PAO.PAO_ROLES.forEach((role, i) =>
        paintPaoDot(out, cx + 14 + i * 19, cy + cellH - 13, roles[role], mixSrgb(color, body, 10)));
    }
  }
}
function paintBucket(out, model, meas, x, y, w, stretchH) {
  const node = meas.node;
  const isDrafts = node.kind === 'drafts';
  const row = isDrafts ? null : model.deckById.get(node.id);
  const color = isDrafts ? DRAFT_COLOR : (row?.color || FLASH_DEFAULT_COLOR);
  const h = stretchH || meas.natural;
  out.push(pathEl(roundRectPath(x, y, w, h, G.cardRadius, G.cardRadius, G.cardRadius, G.cardRadius), mixSrgb(color, T.surface, 6), `stroke="${T.border}"`));
  paintBucketHeader(out, model, meas, x, y, w);
  let listY = y + G.headerH;
  if (isDrafts) {
    // Quick-add row: textarea + plus button.
    const taX = x + 17, taW = w - 2 - 32 - 34 - 6;
    out.push(pathEl(roundRectPath(taX, listY + 8, taW, 36.8, 6, 6, 6, 6), T.bg, `stroke="${T.border}"`));
    out.push(textEl(taX + 12, baseline(listY + 8, 36.8, 13.44), 'Add draft…', { size: 13.44, fill: T.muted }));
    const bx = taX + taW + 6;
    out.push(pathEl(roundRectPath(bx, listY + 10.8, 34, 34, 6, 6, 6, 6), T.surface, `stroke="${T.border}"`));
    out.push(iconSvg('plus', 16, LC['plus'] || T.muted, bx + 9, listY + 10.8 + 9));
    listY += G.addTaskH;
  }
  const listH = h - G.headerH - meas.addH - 1;
  const itemsX = x + 1 + G.listPadX, itemsW = w - 2 - G.listPadX * 2;
  const clipped = meas.listContentH > listH + 0.05;
  if (meas.pao) {
    paintPaoGrid(out, meas, color, itemsX, listY + G.listPadTop, itemsW);
    return;
  }
  if (meas.items.length === 0) {
    if (isDrafts) {
      const hint = 'Jot down topics to learn — generate flashcard proposals from them.';
      const lines = wrapSegs([{ text: hint }], itemsW - 16, 13.12, 400);
      lines.forEach((line, i) => {
        const lw = line.reduce((s, wd) => s + textWidth(wd.text, 13.12, 400), 0);
        paintSegLine(out, itemsX + (itemsW - lw) / 2, listY + G.listPadTop + 8 + i * 18.4, line, 13.12, T.muted);
      });
    } else {
      const type = model.deckType(node.id);
      const ey = listY + G.listPadTop;
      const hint = 'This deck is empty. Add your first item to get started.';
      const lines = wrapSegs([{ text: hint }], itemsW - 32, 13.6, 400);
      lines.forEach((line, i) => {
        const lw = line.reduce((s, wd) => s + textWidth(wd.text, 13.6, 400), 0);
        paintSegLine(out, itemsX + (itemsW - lw) / 2, ey + 24 + i * 20.4, line, 13.6, T.muted);
      });
      const cta = type === 'text' ? 'Add Text' : 'Add Flashcard';
      const bw = 20 + 16 + 6 + textWidth(cta, 14.08, 500) + 20;
      const bx = x + (w - bw) / 2;
      const by = ey + 24 + lines.length * 20.4 + 20;
      out.push(pathEl(roundRectPath(bx, by, bw, 38, 8, 8, 8, 8), T.accent));
      out.push(iconSvg('plus', 16, '#ffffff', bx + 20, by + 11));
      out.push(textEl(bx + 20 + 16 + 6, baseline(by, 38, 14.08), cta, { size: 14.08, weight: 500, fill: '#ffffff' }));
    }
    return;
  }
  const inner = [];
  let iy = listY + G.listPadTop;
  meas.items.forEach((m, i) => {
    paintItem(inner, m, itemsX, iy, itemsW);
    iy += m.h + (i < meas.items.length - 1 ? G.itemGap : 0);
  });
  if (clipped) {
    const cid = `lc${Math.round(x * 10)}-${Math.round(listY * 10)}`;
    out.push(`<clipPath id="${cid}"><rect x="${r1(x + 1)}" y="${r1(listY)}" width="${r1(w - 2)}" height="${r1(listH)}"/></clipPath>`);
    out.push(`<g clip-path="url(#${cid})">${inner.join('')}</g>`);
    // Scroll-edge shadow at the list's bottom edge.
    out.push(`<rect x="${r1(x + 1)}" y="${r1(listY + listH - 28)}" width="${r1(w - 2)}" height="28" fill="url(#edgeFade)"/>`);
  } else {
    out.push(...inner);
  }
}

function paintSection(out, model, meas, x, y, w, stretchH) {
  const node = meas.node;
  const row = model.deckById.get(node.id);
  const color = row?.color || SECTION_COLOR;
  const on = onColorFor(color);
  const h = stretchH || meas.natural;
  // .section-block: a 5px border in the section colour (radius 11)
  // around the 6%-tinted body (inner radius 6).
  out.push(pathEl(roundRectPath(x, y, w, h, 11, 11, 11, 11), color));
  out.push(pathEl(roundRectPath(x + 5, y + 5, w - 10, h - 10, 6, 6, 6, 6), mixSrgb(color, T.surface, 6)));
  out.push(pathEl(roundRectPath(x + 5, y + 5, w - 10, meas.headerH, 6, 6, 6, 6), color));
  out.push(iconSvg('folder', 16, on, x + 5 + 14, y + 5 + (G.sectionHeaderH - 16) / 2));
  const name = row.name || '';
  out.push(textEl(x + 5 + 14 + 16 + 8, baseline(y + 5, G.sectionHeaderH, 16), name, { size: 16, weight: 700, fill: on }));
  out.push(textEl(x + 5 + 14 + 16 + 8 + textWidth(name, 16, 700) + 6, baseline(y + 5, G.sectionHeaderH, G.chipFont), `(${model.sectionCount(node)})`, { size: G.chipFont, fill: on, opacity: 0.75 }));
  // Practice pills stay visible; add deck + edit + kebab are hover-hidden
  // on desktop (their width reserved) and painted on touch.
  const acts = [['folder-plus', 14], ['pencil', 14], ['more-vertical', 16]];
  const right = x + w - 5 - 14;
  if (PHONE) paintHeaderActions(out, acts, right, y + 5 + (meas.practice.length ? 23 : 20.5), on);
  let practiceRight = right - 88 - 6;
  for (const pill of [...meas.practice].reverse()) {
    practiceRight -= paintPracticePill(out, pill.type, pill.count, practiceRight, y + 15, on, color, pill.icon) + 6;
  }
  let cy = y + 5 + meas.headerH + 10;
  if (node.children.length > 1) {
    // Chips row: one chip per child, left-aligned at the level inset.
    let cx = x + 5 + G.sectionPadX;
    for (const child of node.children) {
      const crow = model.deckById.get(child.id);
      const ccolor = crow?.color || FLASH_DEFAULT_COLOR;
      const label = crow.shortname || crow.name || '';
      const count = child.kind === 'section' ? model.sectionCount(child) : model.itemCount(child.id);
      const icon = child.kind === 'section' ? 'folder' : model.deckType(child.id) === 'text' ? 'book-open' : model.deckType(child.id) === 'pao' ? 'layout-grid' : 'layers';
      const text = `${label} (${count})`;
      const cw = 8 + 12 + 5 + textWidth(text, G.chipFont, 600) + 8;
      out.push(pathEl(roundRectPath(cx, cy, cw, G.chipH, 11.5, 11.5, 11.5, 11.5), mixSrgb(ccolor, T.surface, 12)));
      out.push(iconSvg(icon, 12, ccolor, cx + 8, cy + (G.chipH - 12) / 2));
      out.push(textEl(cx + 8 + 12 + 5, baseline(cy, G.chipH, G.chipFont), text, { size: G.chipFont, weight: 600, fill: mixSrgb(ccolor, T.text, 80) }));
      cx += cw + 5;
    }
    cy += G.chipH;
  }
  cy += 10;
  // Level rows.
  for (let r = 0; r < meas.rows.length; r++) {
    for (const cell of meas.rows[r]) {
      const cx = x + 5 + G.sectionPadX + cell.x;
      if (cell.meas.isSection) paintSection(out, model, cell.meas, cx, cy, cell.w, meas.rowHs[r]);
      else paintBucket(out, model, cell.meas, cx, cy, cell.w, cell.meas.pao ? meas.rowHs[r] : Math.min(meas.rowHs[r], G.cardCap));
    }
    cy += meas.rowHs[r] + G.colGap;
  }
}

// ── Render ──────────────────────────────────────────────────────────

// Canvas width of the current render (the grid is full-bleed, the
// nav chips centre on it); set by renderMemorySvg.
let CANVAS_W = 1440;

function renderMemorySvg(input, opts = {}) {
  const { mode, width, phone, height: viewH, scroll, scrollWindow } = viewOpts(opts);
  PHONE = phone;
  CANVAS_W = width;
  // Phone card anatomy (measured live at 402): deck headers are
  // 56px, the item row zone is a 44px touch row (62px items), text
  // items get a 56px row zone, and the drafts add row is 50.8px.
  G.headerH = phone ? 56 : 62;
  G.actRowH = phone ? 44 : 23.7;
  G.act2RowH = phone ? 56 : 49.4;
  G.addTaskH = phone ? 50.8 : 58.8;
  // Phone .task-list: padding 10px 12px 4px, with 8px more of
  // effective bottom space in the live box (282px deck lists).
  G.listPadTop = phone ? 10 : 14;
  G.listPadBottom = phone ? 12 : 8;
  G.listPadX = phone ? 12 : 16;
  G.gridX = phone ? 4 : 16;
  G.rootGap = phone ? 10 : 14;
  G.colGap = phone ? 10 : 14;
  G.sectionPadX = phone ? 4 : 10;
  G.gridW = width - 2 * G.gridX;
  itemFrame.n = 0;
  paintBucket.n = 0;
  const model = buildModel(input);
  // Abstract layout at the top level (max 3 blocks at 1248px;
  // a single column on phone, where the grid min is 400px).
  const abs = model.nodes.map(n => abstractNode(model, n));
  const lay = SECT.layoutLevel(abs, phone ? 1 : 3);
  const m = Math.max(1, lay.maxBlocks);
  const colW = Math.min(700, (G.gridW - (m - 1) * G.colGap) / m);
  const usedW = m * colW + (m - 1) * G.colGap;
  const xOff = G.gridX + (G.gridW - usedW) / 2;
  // Flow into rows, measuring each node at its width.
  const rows = [];
  let cur = [], col = 0;
  model.nodes.forEach((node, i) => {
    const p = lay.placements[i];
    if (p.rows > 1) fail('a section needing a multi-row span is outside the replica\'s envelope');
    if (node.kind === 'bucket' && model.deckType(node.id) === 'pao') {
      // grid-column: 1/-1 — a PAO grid is its own full-width row,
      // the buckets before it keeping the row they were in.
      if (cur.length) { rows.push(cur); cur = []; col = 0; }
      rows.push([{ node, meas: measureBucket(model, node, usedW), x: xOff, w: usedW }]);
      return;
    }
    if (col > 0 && col + p.cols > m) { rows.push(cur); cur = []; col = 0; }
    const w = p.cols * colW + (p.cols - 1) * G.colGap;
    const meas = measureNode(model, node, w, p.cols);
    cur.push({ node, meas, x: xOff + col * (colW + G.colGap), w });
    col += p.cols;
  });
  if (cur.length) rows.push(cur);
  const rowHs = rows.map(r => Math.max(...r.map(c => c.meas.natural)));
  const gridH = rowHs.reduce((s, h) => s + h, 0) + G.rootGap * (rows.length - 1);
  const { bannerH, headerH } = chromeHeights({ mode, width });
  const topOff = bannerH + headerH;
  const chipRows = navChipRows(model).length;
  const toolbarZone = phone ? 86 : 38;
  const navZone = phone ? 8 + chipRows * 23 + (chipRows - 1) * 5 : G.navRowH;
  const mainPadY = phone ? 6 : 16;
  const footerOpts = {
    mode, width, year: 2026,
    stats: [
      { icon: 'book-open', text: `Cards: ${model.cardCount}` },
      { icon: 'file-text', text: `Drafts: ${model.drafts.length}` },
    ],
  };
  const H = topOff + toolbarZone + navZone + mainPadY + gridH + mainPadY + 2 + footerHeight(footerOpts);
  // Scrolling variant: the page body scrolls inside a viewport of
  // the requested height; the chrome shell is repainted after the
  // clipped group so the header stays pinned (see svg-kit).
  const travel = H - viewH;
  const scrolling = scroll && travel > 0;
  const canvasH = scrolling ? viewH : H;

  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANVAS_W} ${r1(canvasH)}" width="${CANVAS_W}" height="${r1(canvasH)}" role="img" aria-label="DeLaClaw Memory tab replica">`);
  out.push(`<style>${fontFaceCss()}</style>`);
  out.push(`<defs><linearGradient id="edgeFade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${T.surface}" stop-opacity="0"/><stop offset="1" stop-color="${T.surface}" stop-opacity="0.85"/></linearGradient></defs>`);
  // The page background (flat fill + gradient washes), painted
  // like every other tab — inside the scroll group when
  // scrolling, so it moves with the page.
  const bg = [];
  paintBackground(bg, CANVAS_W, H);
  if (scrolling) {
    out.push(scrollClipDef(CANVAS_W, viewH));
    out.push('<g clip-path="url(#scrollClip)"><g>');
    out.push(scrollAnimEl(travel, scrollWindow));
  }
  out.push(...bg);
  // The shell's banner + header are captured separately from the
  // toolbar: in the app only the header is sticky, the toolbar
  // scrolls with the page.
  const chromeLines = [], toolbarLines = [];
  paintChromeShell(chromeLines, 'flashcards', (o, ty) => paintToolbar(toolbarLines, ty, model.hasPao), { mode, width });
  out.push(...(scrolling ? toolbarLines : [...chromeLines, ...toolbarLines]));
  paintNavChips(out, model, topOff + toolbarZone + 8);
  let y = topOff + toolbarZone + navZone + mainPadY;
  rows.forEach((row, ri) => {
    for (const cell of row) {
      if (cell.meas.isSection) paintSection(out, model, cell.meas, cell.x, y, cell.w, rowHs[ri]);
      else paintBucket(out, model, cell.meas, cell.x, y, cell.w, cell.meas.pao ? rowHs[ri] : Math.min(rowHs[ri], G.cardCap));
    }
    y += rowHs[ri] + G.rootGap;
  });
  paintFooter(out, H - footerHeight(footerOpts), footerOpts);
  if (scrolling) {
    out.push('</g></g>');
    out.push(...chromeLines);
  }
  out.push('</svg>');
  const svg = out.join('\n');
  return phone && opts.frame !== false ? phoneFrame(svg) : svg;
}

// The demo dataset, exactly as the app seeds it (EN).
function extractDemoMemory() {
  const DEMO = loadDemoModule();
  const d = DEMO.getDemoData('en');
  return {
    flashcards: d.flashcards || [],
    flashcard_notes: d.flashcard_notes || [],
    texts: d.texts || [],
    text_line_progress: d.text_line_progress || [],
    flashcard_decks: d.flashcard_decks || [],
    pao_entries: d.pao_entries || [],
    pao_stats: d.pao_stats || [],
  };
}

module.exports = {
  renderMemorySvg, extractDemoMemory, normalizeData, buildModel,
  REFERENCE_DATE, FONT_SUBSET, FONT_WOFF2_B64,
};

if (require.main === module) {
  const cli = parseCli(process.argv.slice(2), ['dataset', 'out', 'mode', 'width', 'height'], ['scroll'], fail);
  const dataset = cli.dataset ?? 'generic';
  const scroll = cli.scroll === true;
  const outPath = cli.out ?? path.join(__dirname, '..', 'screenshots', scroll ? 'memory-scroll.svg' : 'memory.svg');
  const mode = cli.mode ?? 'gdrive';
  const width = cli.width !== undefined ? Number(cli.width) : 1440;
  const height = cli.height !== undefined ? Number(cli.height) : 900;
  if (!['demo', 'gdrive', 'local'].includes(mode)) { console.error('unknown mode ' + mode); process.exit(1); }
  if (!(width > 0) || !(height > 0)) { console.error('width and height must be positive'); process.exit(1); }
  const data = dataset === 'showcase'
    ? JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'memory-svg-showcase.json'), 'utf-8'))
    : extractDemoMemory();
  fs.writeFileSync(outPath, renderMemorySvg(data, { mode, width, height, scroll }));
  console.log(`generate-memory-svg: wrote ${outPath} (${fs.statSync(outPath).size} bytes)`);
}
