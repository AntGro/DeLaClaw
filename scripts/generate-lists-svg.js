'use strict';
/**
 * DeLaClaw Lists-tab SVG renderer.
 *
 * Renders the Lists tab as a static SVG from a data description of
 * lists — the same shape the app stores (rows of the `lists` and
 * `list_items` tables). Built for README use: the default run renders
 * the demo mode generic dataset (extracted live from js/demo-data.js,
 * so the picture always shows what the demo shows) to
 * screenshots/lists.svg.
 *
 * Layout is not invented: the section/bucket grid follows the app's
 * own algorithm — applySectionGrid() (js/utils.js) for column widths
 * and layoutLevel() (js/sections-pure.js, sliced and evaluated at
 * runtime so the port can never drift) for section spans. Box geometry
 * was measured against the running app in demo mode; each constant
 * cites the style.css rule or the measurement it comes from.
 *
 * Text is measured with real DM Sans glyph advances (scripts/svg-kit.js
 * + font-metrics.json, extracted from the exact variable font the app
 * loads) and wrapped before painting — SVG has no flow layout. Any
 * string that still cannot fit fails the render loudly.
 *
 * The typeface itself is embedded: one variable DM Sans subset
 * (scripts/data/dmsans-subset.woff2, built by
 * scripts/build-dmsans-subset.py) rides in the file as a data-URI
 * @font-face, with the font stack left as fallback. Without it, every
 * viewer without DM Sans installed — it is not a system font anywhere
 * — renders a wider fallback into positions measured for DM Sans and
 * the text collides (measured mean error 4.8px, worst 38px; with the
 * subset the render is metrically exact). The subset covers exactly
 * the codepoints the canonical renders use; the suite fails if a
 * dataset change outgrows it.
 *
 * Resting state only: controls the app shows only on hover (item
 * actions, card header actions) are absent, exactly as the app looks
 * untouched. Privacy masking is the exception that proves it: a
 * hidden item, bucket or section paints the app's fixed placeholder
 * and its eye (the one control masking adds to the resting screen),
 * resolved through js/privacy-pure.js itself, and the real text —
 * name, item text, note, attachment names — never reaches the SVG.
 * An item marked visible still shows inside a hidden bucket. Cards render at full content height (the app's internal
 * scroll cap on very long lists is not reproduced). Collapsed notes
 * show the app's own collapsed form (first line + … + ▼).
 *
 * Run: node scripts/generate-lists-svg.js [--dataset showcase] [--out <path>]
 *   [--mode demo|gdrive|local] [--width N] [--height N]
 * Defaults: gdrive mode on a 1440×900 canvas (a 15-inch screen). The
 * width drives the layout (grid columns, wrapping) as in the app;
 * page replicas are full-height, so height only bounds the viewport
 * replicas (settings, revision).
 */

const fs = require('fs');
const path = require('path');
const kit = require('./svg-kit.js');

const ROOT = path.resolve(__dirname, '..');
const { escXml, escAttr, isSafeUrl, mixSrgb, compositeOver, onColorFor, listColorFor, oklchToHex, textWidth, iconSvg, paintHeaderActions, stormLogoSvg, r1, formatFileSize, loadLucideColors, wrapText, THEME, CHROME, FONT_SUBSET, FONT_WOFF2_B64, fontFaceCss, textEl, baseline, roundRectPath, rect, pathEl, paintBackground, paintChromeShell, paintFooter, FOOTER_H, viewOpts, footerHeight, scrollClipDef, scrollAnimEl, parseCli, phoneFrame, makePrivacy, privacyMaskWidth, paintPrivacyMask, paintMaskedLabel, maskedLabelWidth, loadLayoutEngine: kitLoadLayoutEngine, sliceArrayLiteral: kitSliceArrayLiteral } = kit;

// Per-icon colours, parsed from js/icons.js LUCIDE_COLORS — the colour
// lucideIcon() paints when a call site passes none. Used only where
// the app itself lets the map decide (no explicit colour argument, no
// CSS override at that site).
const LC = loadLucideColors();

// ── Embedded font (see the header note; the subset lives in the kit) ──
const FONT_FACE_CSS = fontFaceCss();

// ── Theme: the shared light theme from the kit, plus the Lists-only
// default section colour (SECTION_DEFAULT_COLOR, js/lists.js). ───────
const T = { ...THEME, sectionDefault: '#3b82f6' };

// EN strings the tab shows (js/i18n.js).
const S = {
  addItem: 'Add item…',
  noItems: 'No items yet',
  sectionEmpty: 'Nothing here yet',
  shared: 'Shared',
  emptyTitle: 'No lists yet',
  emptyHint: 'Create a list to start organising.',
  emptyCta: 'Create first list',
};

// ── Geometry (measured in demo mode unless a CSS rule is cited) ──
const G = {
  canvasW: 1440,
  navRowH: 31,            // #listsNavButtons (measured with DM Sans); chips at +8
  chipH: 23,              // .category-nav-btn: padding 3px 8px, 0.85rem/600
  chipFont: 13.6,
  mainPad: 16,            // .main-content padding 1rem
  mainPadY: 16,
  gridGap: 14,            // applySectionGrid gap / .project-grid gap
  gridMin: 400,           // applySectionGrid min block width
  gridMax: 700,           // applySectionGrid max block width
  cardRadius: 11, cardCap: 750, // .project-card radius; max-height at replica viewports
  cardHeaderH: 40,        // .project-card-header (measured with DM Sans)
  quickAddH: 56.8,        // .list-quick-add (measured)
  quickInputH: 36.8,      // .list-quick-input (measured)
  quickBtn: 34,           // .list-quick-add-btn (measured)
  itemsPadTop: 4,         // .task-list top padding (measured with DM Sans)
  itemsPadBottom: 12,     // .task-list bottom padding (measured with DM Sans)
  itemGap: 8,             // items stack (measured)
  itemPadX: 12,           // .bucket-item padding 8px 12px
  itemPadY: 8,
  itemBorder: 1,
  rowMinH: 48,            // .list-item-row height, set by the (hidden) actions grid (DM Sans)
  textSize: 14.08,        // .list-item-text (measured computed size)
  textWeight: 500,        // .list-item-text (measured computed weight)
  textLine: 18,           // single-line content box (measured with DM Sans)
  textWrapLH: 19,         // line-height for wrapped lines (~1.35 × size)
  noteSize: 12,           // .list-item-note 0.75rem
  noteLine: 16.2,         // note line box (measured with DM Sans)
  attachChipH: 27,        // .attachment-chip (measured with DM Sans)
  badgeH: 21.2,           // .shared-badge padding 2 + 0.68rem/1.4 + border
  badgeGap: 4,            // .shared-badge margin-bottom
  sectionBorder: 5,       // .section-block border
  sectionPad: 10,         // .section-block vertical padding
  sectionPadX: 10,        // .section-block side padding (4 on phone)
  sectionHeaderH: 42.5,   // .section-header (measured with DM Sans)
  sectionGap: 10,         // .section-block flex gap
  quickPadX: 16,          // .list-quick-add horizontal padding
};

// Phone overrides (<= 480px, measured live at 402 wide): tighter
// main padding and grid gap, the touch card chrome (header 36,
// quick-add 58.8 with 32px buttons, task-list padding 10/4) and
// bigger bucket-item tap targets (padding 10px, row min 40).
const G_PHONE = {
  mainPad: 4, mainPadY: 6, gridGap: 10, sectionPadX: 4, cardHeaderH: 36,
  quickAddH: 58.8, quickInputH: 40.8, quickBtn: 32, quickPadX: 12,
  itemsPadTop: 10, itemsPadBottom: 4, itemPadX: 10, itemPadY: 10, rowMinH: 40,
};
const G_DESKTOP = {
  mainPad: 16, mainPadY: 16, gridGap: 14, sectionPadX: 10, cardHeaderH: 40,
  quickAddH: 56.8, quickInputH: 36.8, quickBtn: 34, quickPadX: 16,
  itemsPadTop: 4, itemsPadBottom: 12, itemPadX: 12, itemPadY: 8, rowMinH: 48,
};

// ── The app's own level-layout engine, sliced from js/sections-pure.js
// by the kit (slicing keeps the replica's spans identical to the
// app's by construction).
function loadLayoutEngine() { return kitLoadLayoutEngine(fail); }

// ── Input handling ───────────────────────────────────────────────────

const SHARED_LIST_NAME = '__shared__';

function fail(msg) { throw new Error('generate-lists-svg: ' + msg); }

// Array-literal slicing: the kit's sliceArrayLiteral.
function sliceArrayLiteral(src, marker, fromIdx) { return kitSliceArrayLiteral(src, marker, fromIdx, fail); }

// The generic demo dataset, extracted from js/demo-data.js (the en()
// builder) so the render tracks the demo. Date helpers are stubbed —
// the SVG keeps no dates.
function extractDemoLists() {
  const src = fs.readFileSync(path.join(ROOT, 'js', 'demo-data.js'), 'utf8');
  const enAt = src.indexOf('function en()');
  if (enAt < 0) fail('en() not found in js/demo-data.js');
  const listsLit = sliceArrayLiteral(src, 'const lists = ', enAt);
  const itemsLit = sliceArrayLiteral(src, 'const list_items = ', enAt);
  const evalLit = lit => new Function('d', 'dateOnly', 'wallTimeToInstant', '_tz',
    `'use strict'; return (${lit});`)(() => '', () => '', () => 0, 'UTC');
  return { lists: evalLit(listsLit), items: evalLit(itemsLit) };
}

function normalizeAttachments(raw) {
  let arr = raw;
  if (typeof raw === 'string') { try { arr = JSON.parse(raw); } catch { arr = []; } }
  if (!Array.isArray(arr)) return [];
  return arr.filter(a => a && typeof a.name === 'string')
    .map(a => ({ name: a.name, size: Number(a.size) || 0 }));
}

// Validate + normalise the input model. Returns { lists, itemsByList }.
function normalizeData(data) {
  if (!data || !Array.isArray(data.lists) || !Array.isArray(data.items)) {
    fail('input must be { lists: [...], items: [...] }');
  }
  const lists = [];
  const seen = new Set();
  for (const row of data.lists) {
    if (!row || typeof row.id !== 'string' || typeof row.name !== 'string') fail('list row needs string id and name');
    if (seen.has(row.id)) fail('duplicate list id ' + row.id);
    seen.add(row.id);
    const kind = row.kind === undefined ? 'bucket' : row.kind;
    if (kind !== 'bucket' && kind !== 'section') fail('unknown kind "' + row.kind + '" for list ' + row.id);
    if (row.archived) continue;
    lists.push({
      id: row.id, name: row.name, shortname: row.shortname || null,
      color: row.color || null, icon: row.icon || null, kind,
      parent_id: row.parent_id || null, sort_order: Number(row.sort_order) || 0,
      privacy: row.privacy ?? null,
    });
  }
  const byId = new Map(lists.map(l => [l.id, l]));
  for (const l of lists) {
    if (l.parent_id && !byId.has(l.parent_id)) fail('list ' + l.id + ' has dangling parent_id ' + l.parent_id);
    if (l.parent_id && byId.get(l.parent_id).kind !== 'section') fail('list ' + l.id + ' parent ' + l.parent_id + ' is not a section');
  }
  const itemsByList = new Map(lists.map(l => [l.id, []]));
  for (const row of data.items) {
    if (!row || typeof row.text !== 'string') fail('item row needs string text');
    const owner = byId.get(row.list_id);
    if (!owner) fail('item ' + (row.id || '?') + ' points at missing list ' + row.list_id);
    if (owner.kind !== 'bucket') fail('item ' + (row.id || '?') + ' sits in section ' + row.list_id + ' (sections hold no items)');
    itemsByList.get(row.list_id).push({
      id: row.id || '', text: row.text, note: row.note || null,
      checked: row.checked ? 1 : 0, sort_order: Number(row.sort_order) || 0,
      attachments: normalizeAttachments(row.attachments),
      shared_group: row.shared_group && typeof row.shared_group.name === 'string'
        ? { name: row.shared_group.name } : null,
      privacy: row.privacy ?? null,
    });
  }
  // Privacy, resolved once through the app's own chains (svg-kit):
  // painters read `masked` and never re-derive inheritance, and a
  // masked row's content stops here rather than at each paint site.
  // The flag sits on the personal row, so a shared item in the input
  // carries its pointer's setting, exactly as the app stores it.
  const privacy = makePrivacy('lists', lists);
  for (const l of lists) l.masked = privacy.nodeMasked(l.id);
  for (const [listId, items] of itemsByList) {
    for (const item of items) item.masked = privacy.itemMasked('list_items', item, listId);
  }
  // The app's item order: unchecked first, then sort_order (renderLists).
  for (const items of itemsByList.values()) {
    items.sort((a, b) => (a.checked - b.checked) || (a.sort_order - b.sort_order));
  }
  return { lists, itemsByList };
}

// Build the section/bucket tree. Node: { row, kind, id, children, items, total }.
function buildTree({ lists, itemsByList }) {
  const nodes = new Map();
  for (const row of lists) {
    nodes.set(row.id, {
      row, id: row.id, kind: row.kind, children: [],
      items: itemsByList.get(row.id) || [], total: 0,
    });
  }
  const roots = [];
  for (const node of nodes.values()) {
    if (node.row.parent_id) nodes.get(node.row.parent_id).children.push(node);
    else roots.push(node);
  }
  const byOrder = (a, b) => a.row.sort_order - b.row.sort_order;
  roots.sort(byOrder);
  const finish = (node, depth) => {
    if (depth > 4) fail('nesting deeper than 4 at ' + node.row.id);
    node.children.sort(byOrder);
    node.total = node.items.length + node.children.reduce((sum, c) => sum + finish(c, depth + 1), 0);
    return node.total;
  };
  roots.forEach(n => finish(n, 0));
  return roots;
}

// ── Rich text: [label](url) segments + the app's truncation ─────────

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

// Mirrors truncateWithShowMore: full render when the text is a single
// line whose visible length fits; otherwise the collapsed form — the
// first line cut to maxLen visible chars, plus the … ▼ affordance.
function truncateSegments(text, maxLen) {
  const vis = visibleText(text);
  if (!text.includes('\n') && vis.length <= maxLen) return { segs: parseSegments(text), truncated: false };
  const firstVis = visibleText(text.split('\n')[0]);
  return { segs: [{ t: firstVis.slice(0, maxLen), link: false }], truncated: true };
}

// Wrap rich segments into lines of segment pieces (word-granular).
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

// ── Paint helpers come from the kit (textEl, baseline, roundRectPath,
// rect, pathEl). ─────────────────────────────────────────────────────

// The ▼ affordance of a collapsed text (the app uses the U+25BC glyph,
// which DM Sans lacks — a drawn triangle is the same shape everywhere).
function caretDown(out, cx, cy, fill) {
  out.push(`<path d="M ${r1(cx - 4)} ${r1(cy - 3)} H ${r1(cx + 4)} L ${r1(cx)} ${r1(cy + 3.4)} Z" fill="${escAttr(fill)}"/>`);
}

// ── Item geometry ────────────────────────────────────────────────────

function chipWidth(a) {
  // Live anatomy: border 2 + padding 8 + paperclip 12 + gap 3 +
  // name + gap 3 + size + gap 2 + remove button 16.
  return 46 + textWidth(a.name, 12, 400) + textWidth(formatFileSize(a.size), 12, 400);
}

function itemTextAvail(itemW) {
  // item content box minus checkbox (20) + gap (8); the actions column
  // is max-width:0 at rest, so it takes no space.
  return itemW - G.itemBorder * 2 - G.itemPadX * 2 - 28;
}

function itemBlock(item, avail) {
  // A masked item is one placeholder line: its note and its
  // attachment chips are content too, so they don't paint, while
  // the checkbox, the shared badge and the row's place stay.
  if (item.masked) {
    return { masked: true, lines: [], truncated: false, textH: G.textLine, chipRows: 0, blockH: G.textLine };
  }
  const { segs, truncated } = truncateSegments(item.text, 120);
  const lines = wrapSegments(segs, avail, G.textSize, G.textWeight);
  const textH = lines.length === 1 ? G.textLine : lines.length * G.textWrapLH;
  let h = textH;
  let chipRows = 0;
  if (item.note) h += 2 + G.noteLine;
  if (item.attachments.length) {
    let rowW = 0;
    chipRows = 1;
    for (const a of item.attachments) {
      const w = chipWidth(a);
      if (rowW > 0 && rowW + 4 + w > avail) { chipRows++; rowW = w; }
      else rowW += (rowW ? 4 : 0) + w;
    }
    h += (PHONE ? 7 : 4) + chipRows * G.attachChipH + (chipRows - 1) * 4;
  }
  return { lines, truncated, textH, chipRows, blockH: h };
}

function measureItem(item, itemW) {
  const block = itemBlock(item, itemTextAvail(itemW));
  const badge = item.shared_group ? G.badgeH + G.badgeGap : 0;
  return G.itemBorder * 2 + G.itemPadY * 2 + badge + Math.max(G.rowMinH, block.blockH);
}

// ── Paint: item ──────────────────────────────────────────────────────

function paintSegmentsLine(out, x, yBase, line, { size, weight = 400, fill = T.text, decoration } = {}) {
  let cx = x;
  for (const w of line) {
    out.push(textEl(cx, yBase, w.t, { size, weight, fill: w.link ? T.accent : fill, decoration }));
    cx += textWidth(w.t, size, weight);
  }
  return cx;
}

function paintItem(out, item, x, y, w) {
  const avail = itemTextAvail(w);
  const block = itemBlock(item, avail);
  const badge = item.shared_group ? G.badgeH + G.badgeGap : 0;
  const rowH = Math.max(G.rowMinH, block.blockH);
  const h = G.itemBorder * 2 + G.itemPadY * 2 + badge + rowH;
  const checked = item.checked === 1;
  out.push(`<g${checked ? ' opacity="0.5"' : ''}>`);
  out.push(pathEl(roundRectPath(x, y, w, h, 8, 8, 8, 8), T.surface));
  // .list-item's left border (3px solid var(--muted)): a plain bar
  // clipped to the item's rounded rect, so its corners follow the
  // 8px radius the way the CSS border does. Paint only — the content
  // insets already sum to the real 3px border + 10px padding
  // (G.itemBorder 1 + G.itemPadX 12 = 13), so nothing moves.
  const clipId = `itemclip-${String(r1(x)).replace('.', '_')}-${String(r1(y)).replace('.', '_')}`;
  out.push(`<clipPath id="${clipId}"><path d="${roundRectPath(x, y, w, h, 8, 8, 8, 8)}"/></clipPath>`);
  out.push(`<g clip-path="url(#${clipId})">${rect(x, y, 3, h, T.muted)}</g>`);
  const contentX = x + G.itemBorder + G.itemPadX;
  let cy = y + G.itemBorder + G.itemPadY;
  if (item.shared_group) {
    // A masked shared item keeps the badge and loses the group name
    // (the app passes an empty name to sharedBadge) — who you share
    // it with is content too.
    const label = item.masked ? '' : item.shared_group.name;
    const bw = 8 + 12 + 4 + textWidth(label, 10.88, 400) + 8;
    out.push(pathEl(roundRectPath(contentX, cy, bw, G.badgeH, 4, 4, 4, 4), mixSrgb(T.accent, T.surface, 12), `stroke="${mixSrgb(T.accent, T.surface, 25)}"`));
    out.push(iconSvg('users', 12, LC['users'], contentX + 8, cy + (G.badgeH - 12) / 2));
    out.push(textEl(contentX + 24, baseline(cy, G.badgeH, 10.88), label, { size: 10.88, fill: T.accent }));
    cy += badge;
  }
  const textX = contentX + 28;
  // The row's content column is vertically centred in the row area.
  const blockTop = cy + (rowH - block.blockH) / 2;
  out.push(iconSvg(checked ? 'check-square' : 'square', 16, checked ? T.accent : T.muted,
    contentX + 2, cy + (rowH - 20) / 2 + 2));
  if (block.masked) {
    paintMaskedLabel(out, textX, blockTop, G.textLine,
      { size: G.textSize, weight: G.textWeight, fill: T.text });
  }
  block.lines.forEach((line, li) => {
    const lineTop = blockTop + (li === 0 ? 0 : G.textLine + (li - 1) * G.textWrapLH + (G.textWrapLH - G.textLine));
    const endX = paintSegmentsLine(out, textX, baseline(lineTop, G.textLine, G.textSize), line,
      { size: G.textSize, weight: G.textWeight, decoration: checked ? 'line-through' : undefined });
    if (block.truncated && li === block.lines.length - 1) {
      const ty = lineTop + G.textLine / 2;
      out.push(textEl(endX + 2, baseline(lineTop, G.textLine, G.textSize), '…', { size: G.textSize, weight: G.textWeight, fill: T.muted }));
      caretDown(out, endX + 2 + textWidth('…', G.textSize, G.textWeight) + 7, ty, T.accent);
    }
  });
  let below = blockTop + block.textH;
  if (item.note && !item.masked) {
    const n = truncateSegments(item.note, 500);
    const firstLine = n.segs.map(s => s.t).join('');
    const noteY = below + 2;
    // Collapsed note: one line; if the first line itself overflows,
    // it is clipped with the ellipsis like the app's inline span.
    let shown = firstLine, clipped = false;
    const afford = n.truncated ? textWidth('…', G.noteSize, 400) + 15 : 0;
    if (textWidth(shown, G.noteSize, 400) + afford > avail) {
      while (shown.length && textWidth(shown, G.noteSize, 400) + afford > avail) shown = shown.slice(0, -1);
      clipped = true;
    }
    const noteLine = clipped
      ? [{ t: shown, link: false, space: false }]
      : wrapSegments(n.segs, avail, G.noteSize, 400)[0];
    const endX = paintSegmentsLine(out, textX, baseline(noteY, G.noteLine, G.noteSize),
      noteLine, { size: G.noteSize, fill: T.muted });
    if (n.truncated) {
      out.push(textEl(endX + 1, baseline(noteY, G.noteLine, G.noteSize), '…', { size: G.noteSize, fill: T.muted }));
      caretDown(out, endX + 1 + textWidth('…', G.noteSize, 400) + 7, noteY + G.noteLine / 2, T.accent);
    }
    below = noteY + G.noteLine;
  }
  if (item.attachments.length && !item.masked) {
    let cx = textX, rowY = below + (PHONE ? 7 : 4);
    for (const a of item.attachments) {
      const cw = chipWidth(a);
      if (cx > textX && cx + cw > textX + avail) { cx = textX; rowY += G.attachChipH + 4; }
      out.push(pathEl(roundRectPath(cx, rowY, cw, G.attachChipH, 6, 6, 6, 6), T.surface2, `stroke="${T.border}"`));
      out.push(iconSvg('paperclip', 12, LC['paperclip'], cx + 5, rowY + (G.attachChipH - 12) / 2));
      const nameX = cx + 5 + 12 + 3;
      out.push(textEl(nameX, baseline(rowY, G.attachChipH, 12), a.name, { size: 12, fill: T.accent }));
      out.push(textEl(nameX + textWidth(a.name, 12, 400) + 3, baseline(rowY, G.attachChipH, 12), formatFileSize(a.size), { size: 12, fill: T.muted }));
      out.push(iconSvg('x', 12, T.muted, cx + cw - 19, rowY + (G.attachChipH - 12) / 2));
      cx += cw + 4;
    }
  }
  out.push('</g>');
  return h;
}

// ── Paint: chips (nav + section) ─────────────────────────────────────

function measureChip(label, count, masked) {
  // A masked chip keeps its count and loses its name; it carries no
  // eye of its own — the bucket or section header below does.
  const labelW = masked ? privacyMaskWidth(G.chipFont, 600) : textWidth(label, G.chipFont, 600);
  return 8 + labelW + textWidth(` (${count})`, G.chipFont, 600) + 8;
}

function paintChip(out, x, y, label, count, color, masked) {
  const w = measureChip(label, count, masked);
  const bg = mixSrgb(color, T.surface, 12);
  const fg = mixSrgb(color, T.text, 80);
  out.push(pathEl(roundRectPath(x, y, w, G.chipH, 12, 12, 12, 12), bg));
  if (masked) {
    const mw = paintPrivacyMask(out, x + 8, baseline(y, G.chipH, G.chipFont), { size: G.chipFont, weight: 600, fill: fg });
    out.push(textEl(x + 8 + mw, baseline(y, G.chipH, G.chipFont), ` (${count})`, { size: G.chipFont, weight: 600, fill: fg }));
  } else {
    out.push(textEl(x + 8, baseline(y, G.chipH, G.chipFont), `${label} (${count})`, { size: G.chipFont, weight: 600, fill: fg }));
  }
  return w;
}

// A centred row of chips; returns its height.
function paintChipRow(out, chips, cx, cy, containerW) {
  const widths = chips.map(c => measureChip(c.label, c.count, c.masked));
  const total = widths.reduce((a, b) => a + b, 0) + (chips.length - 1) * 5;
  let x = cx + (containerW - total) / 2;
  chips.forEach((c, i) => { x += paintChip(out, x, cy, c.label, c.count, c.color, c.masked) + 5; });
  return G.chipH;
}

function chipLabel(node) {
  if (node.row.name === SHARED_LIST_NAME) return S.shared;
  return node.row.shortname || node.row.name;
}

function chipFor(node) {
  return { label: chipLabel(node), count: node.total, color: listColorFor(node.row, 0), masked: !!node.row.masked };
}

// ── Measure + paint: buckets and sections ────────────────────────────

// Title width on phone: the icon zone plus, except on the shared
// list, two management actions plus the kebab.
function bucketTitleW(node, w) {
  return w - (node.row.name === SHARED_LIST_NAME ? 58 : 150);
}

// Bucket header height: a constant on desktop; on phone the title
// wraps inside the narrower header, growing it by 20.8 per extra line.
function bucketHeaderH(node, w) {
  if (!PHONE) return G.cardHeaderH;
  // The placeholder and its eye are one short line, whatever the
  // hidden name's length — that's the point of a fixed width.
  if (node.row.masked) return 15.2 + 20.8;
  const name = node.row.name === SHARED_LIST_NAME ? S.shared : node.row.name;
  const avail = bucketTitleW(node, w);
  const lines = wrapText(name, avail, 16, 700);
  let n = lines.length;
  const countW = textWidth(`(${node.items.length})`, 12.48, 400) + 6;
  if (n > 0 && textWidth(lines[n - 1], 16, 700) + countW > avail) n++;
  return 15.2 + n * 20.8;
}

function measureBucket(node, w) {
  const innerW = w - 2 - 32; // card border + .task-list horizontal padding
  // The header's negative top margin absorbs the card's top border,
  // so the stack counts only the bottom border.
  let h = 1 + bucketHeaderH(node, w);
  const isShared = node.row.name === SHARED_LIST_NAME;
  if (!isShared) h += G.quickAddH;
  h += G.itemsPadTop + G.itemsPadBottom;
  if (node.items.length === 0) {
    h += 12 + 18.4 + 12; // .list-empty-cat padding 12px 0, 0.82rem/1.4
  } else {
    node.items.forEach((item, i) => { h += measureItem(item, innerW) + (i ? G.itemGap : 0); });
  }
  return h;
}

function paintBucket(out, node, x, y, w, stretchH) {
  const color = listColorFor(node.row, 0);
  const on = onColorFor(color);
  const h = Math.min(stretchH || measureBucket(node, w), G.cardCap); // stretch stops at the card cap
  const isShared = node.row.name === SHARED_LIST_NAME;
  const name = isShared ? S.shared : node.row.name;
  out.push(pathEl(roundRectPath(x, y, w, h, G.cardRadius, G.cardRadius, G.cardRadius, G.cardRadius), mixSrgb(color, T.surface, 6), `stroke="${T.border}"`));
  const headerH = bucketHeaderH(node, w);
  out.push(pathEl(roundRectPath(x + 1, y, w - 2, headerH, 10, 10, 0, 0), color));
  const nameX = x + 16 + 18 + 8;
  if (PHONE) {
    out.push(iconSvg(isShared ? 'users' : (node.row.masked ? 'list' : (node.row.icon || 'list')), 18, on, x + 16, y + (headerH - 18) / 2));
    // A masked header keeps its colour and its count, but wears
    // the generic icon — a chosen one can say as much as a name; the
    // eye here is the one that reveals the whole bucket.
    const lines = node.row.masked ? [null] : wrapText(name, bucketTitleW(node, w), 16, 700);
    lines.forEach((line, li) => {
      if (line === null) paintMaskedLabel(out, nameX, y + 7.6, 20.8, { size: 16, weight: 700, fill: on });
      else out.push(textEl(nameX, baseline(y + 7.6 + li * 20.8, 20.8, 16), line, { size: 16, weight: 700, fill: on }));
    });
    const lastW = node.row.masked ? maskedLabelWidth(16, 700) : textWidth(lines[lines.length - 1], 16, 700);
    const countY = y + 7.6 + (lines.length - 1) * 20.8;
    const countOnOwnLine = lastW + 6 + textWidth(`(${node.items.length})`, 12.48, 400) > bucketTitleW(node, w);
    if (countOnOwnLine) {
      out.push(textEl(nameX, baseline(countY + 20.8, 20.8, 12.48), `(${node.items.length})`, { size: 12.48, fill: on, opacity: 0.75 }));
    } else {
      out.push(textEl(nameX + lastW + 6, baseline(countY, 20.8, 12.48), `(${node.items.length})`, { size: 12.48, fill: on, opacity: 0.75 }));
    }
    // Touch shows share + edit + kebab (hover-only on desktop, which
    // the desktop render omits); the shared list has no actions.
    if (!isShared) paintHeaderActions(out, [['share', 14], ['pencil', 14], ['more-vertical', 16]], x + w - 13, y + headerH / 2, on, 6);
  } else {
    out.push(iconSvg(isShared ? 'users' : (node.row.masked ? 'list' : (node.row.icon || 'list')), 18, on, x + 16, y + (G.cardHeaderH - 18) / 2));
    const nameW = node.row.masked
      ? paintMaskedLabel(out, nameX, y, G.cardHeaderH, { size: 16, weight: 700, fill: on })
      : (out.push(textEl(nameX, baseline(y, G.cardHeaderH, 16), name, { size: 16, weight: 700, fill: on })), textWidth(name, 16, 700));
    out.push(textEl(nameX + nameW + 6, baseline(y, G.cardHeaderH, 12.48), `(${node.items.length})`, { size: 12.48, fill: on, opacity: 0.75 }));
  }
  let cy = y + headerH;
  if (!isShared) {
    const inputX = x + 1 + G.quickPadX, inputW = w - 2 - G.quickPadX * 2 - G.quickBtn - 6 - G.quickBtn - 6;
    const inputY = cy + 10;
    out.push(pathEl(roundRectPath(inputX, inputY, inputW, G.quickInputH, 6, 6, 6, 6), T.bg, `stroke="${T.border}"`));
    out.push(textEl(inputX + 12, baseline(inputY, G.quickInputH, 13.44), S.addItem, { size: 13.44, fill: T.muted }));
    const btnY = inputY + (G.quickInputH - G.quickBtn);
    const b1x = inputX + inputW + 6;
    out.push(pathEl(roundRectPath(b1x, btnY, G.quickBtn, G.quickBtn, 6, 6, 6, 6), T.surface, `stroke="${T.border}"`));
    out.push(iconSvg('plus', 16, LC['plus'], b1x + 9, btnY + 9));
    const b2x = b1x + G.quickBtn + 6;
    out.push(pathEl(roundRectPath(b2x, btnY, G.quickBtn, G.quickBtn, 6, 6, 6, 6), T.surface, `stroke="${T.border}"`));
    out.push(iconSvg('share', 16, LC['share'], b2x + 9, btnY + 9));
    cy += G.quickAddH;
  }
  const itemsX = x + 1 + 16, itemsW = w - 2 - 32;
  let iy = cy + G.itemsPadTop;
  if (node.items.length === 0) {
    out.push(textEl(x + w / 2, baseline(iy + 12, 18.4, 13.12), S.noItems, { size: 13.12, fill: T.muted, anchor: 'middle' }));
  } else {
    node.items.forEach((item, i) => {
      iy += paintItem(out, item, itemsX, iy, itemsW) + (i < node.items.length - 1 ? G.itemGap : 0);
    });
  }
  return h;
}

function sectionChromeH(node) {
  // The header's negative margins cancel the block's top padding, so
  // the stack is: border, header, gap, [chips, gap], level.
  let h = G.sectionBorder + G.sectionHeaderH + G.sectionGap;
  if (node.children.length > 1) h += G.chipH + G.sectionGap;
  return h; // level content starts here; bottom adds sectionPad + sectionBorder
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
  const color = node.row.color || T.sectionDefault;
  const on = onColorFor(color);
  const h = stretchH || measureSection(node, w, engine);
  // The 5px border is filled geometry, not a stroke: a CSS border
  // paints fully inside the box, while a centred SVG stroke would
  // sit half outside it and leave a pale strip between border and
  // header. Outer rect in the section colour, tint body inset by
  // the border width (inner radius = outer − border, as in CSS).
  out.push(pathEl(roundRectPath(x, y, w, h, G.cardRadius, G.cardRadius, G.cardRadius, G.cardRadius), color));
  out.push(pathEl(roundRectPath(x + G.sectionBorder, y + G.sectionBorder, w - G.sectionBorder * 2, h - G.sectionBorder * 2, 6, 6, 6, 6), mixSrgb(color, T.surface, 6)));
  const hx = x + G.sectionBorder, hw = w - G.sectionBorder * 2;
  out.push(pathEl(roundRectPath(hx, y + G.sectionBorder, hw, G.sectionHeaderH, 6, 6, 0, 0), color));
  out.push(iconSvg('folder', 16, on, hx + 14, y + G.sectionBorder + (G.sectionHeaderH - 16) / 2));
  const nameX = hx + 14 + 16 + 6;
  // A masked section masks its own name and, through inheritance,
  // everything under it that didn't say otherwise; its eye reveals
  // the whole subtree, so it paints here like a bucket's does.
  const nameW = node.row.masked
    ? paintMaskedLabel(out, nameX, y + G.sectionBorder, G.sectionHeaderH, { size: 16, weight: 700, fill: on })
    : (out.push(textEl(nameX, baseline(y + G.sectionBorder, G.sectionHeaderH, 16), node.row.name, { size: 16, weight: 700, fill: on })), textWidth(node.row.name, 16, 700));
  out.push(textEl(nameX + nameW + 8, baseline(y + G.sectionBorder, G.sectionHeaderH, 12), `(${node.total})`, { size: 12, fill: on, opacity: 0.75 }));
  if (PHONE) paintHeaderActions(out, [['folder-plus', 14], ['pencil', 14], ['more-vertical', 16]], hx + hw - 14, y + G.sectionBorder + 20.5, on);
  let cy = y + G.sectionBorder + G.sectionHeaderH + G.sectionGap;
  const innerX = x + G.sectionBorder + G.sectionPadX;
  const innerW = w - (G.sectionBorder + G.sectionPadX) * 2;
  if (node.children.length > 1) {
    paintChipRow(out, node.children.map(chipFor), innerX, cy, innerW);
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

// Lay out one level with the app's algorithm: spans from layoutLevel,
// column width from applySectionGrid. When `paint` is given, nodes are
// painted row by row (stretch = row height when `stretchRows` is set,
// at every level — root and sections share one policy).
function layoutLevelPx(nodes, W, cap, engine, paint, ox = 0, oy = 0, stretchRows = false, isRoot = false) {
  const abstract = nodes.map(n => ({ id: n.id, kind: n.kind, children: n.children }));
  const lay = engine.layoutLevel(abstract, Math.max(1, cap));
  const m = Math.max(1, lay.maxBlocks);
  // The root level is the .project-grid (gap 10 on phone); section
  // levels use the same phone/desktop gap.
  const gap = G.gridGap;
  let colW, gridW;
  if (m <= 1 && isRoot) { colW = W; gridW = W; } // applySectionGrid: '1fr' at the root
  else { colW = Math.min(G.gridMax, (W - (m - 1) * gap) / m); gridW = m * colW + (m - 1) * gap; }
  const startX = ox + (W - gridW) / 2; // justify-content: center
  // Group placements into rows exactly as the engine packed them.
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
  rows.forEach((r, ri) => {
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

// ── Lists toolbar + nav chips (the banner/header/tabs shell is the
// kit's paintChromeShell). ────────────────────────────────────────────

let PHONE = false;

function paintListsToolbar(out, ty, roots) {
  const W = G.canvasW;
  if (PHONE) {
    // Phone toolbar (50px): the right cluster only — ghost icon
    // buttons at the measured spots; the nav chips wrap into
    // centred rows below (row stride 29).
    const searchX = W - 16 - 34, addX = searchX - 2 - 34;
    out.push(iconSvg('folder-plus', 16, LC['folder-plus'], addX + 9, ty + 8 + 9));
    out.push(iconSvg('search', 16, LC['search'], searchX + 9, ty + 8 + 9));
    const navRoots = roots.filter(n => n.row.name !== SHARED_LIST_NAME || n.items.length > 0)
      .sort((a, b) => (a.row.name === SHARED_LIST_NAME ? 0 : 1) - (b.row.name === SHARED_LIST_NAME ? 0 : 1));
    const chips = navRoots.map(chipFor);
    const widths = chips.map(c => measureChip(c.label, c.count, c.masked));
    const rows = [];
    let row = [], rowW = 0;
    chips.forEach((c, i) => {
      if (row.length && rowW + 5 + widths[i] > W - 32) { rows.push(row); row = []; rowW = 0; }
      row.push(i); rowW += (rowW ? 5 : 0) + widths[i];
    });
    if (row.length) rows.push(row);
    let cy = ty + 50 + 8;
    for (const r of rows) {
      const total = r.reduce((a, i) => a + widths[i], 0) + (r.length - 1) * 5;
      let x = (W - total) / 2;
      for (const i of r) x += paintChip(out, x, cy, chips[i].label, chips[i].count, chips[i].color, chips[i].masked) + 5;
      cy += 28;
    }
    return ty + 50 + 8 + rows.length * 23 + (rows.length - 1) * 5;
  }
  // Lists toolbar: add-list + search toggle at the right (measured
  // positions). At rest the .page-toolbar-right .btn override makes
  // both buttons ghost — transparent, no border, circular — so only
  // the icons paint (the surface2 fill is their hover state only).
  // Icon colours are the icons' own LUCIDE_COLORS (js/icons.js):
  // folder-plus is violet, search is the muted grey.
  const searchX = W - 16 - 34, addX = searchX - 2 - 34;
  out.push(iconSvg('folder-plus', 16, LC['folder-plus'], addX + 9, ty + 4 + 9));
  out.push(iconSvg('search', 16, LC['search'], searchX + 9, ty + 4 + 9));
  // Nav chips (renderListNavButtons: sort order, Shared first, centred row)
  const ny = ty + CHROME.toolbarH;
  // Nav chips cover the ROOT level only (sections and buckets, with
  // descendant counts), Shared first when it has items.
  const navRoots = roots.filter(n => n.row.name !== SHARED_LIST_NAME || n.items.length > 0)
    .sort((a, b) => (a.row.name === SHARED_LIST_NAME ? 0 : 1) - (b.row.name === SHARED_LIST_NAME ? 0 : 1));
  paintChipRow(out, navRoots.map(chipFor), 0, ny + 8, W);
  return ny + G.navRowH;
}

// ── Top-level render ─────────────────────────────────────────────────

function renderListsSvg(data, opts = {}) {
  const { mode, width, phone, height: viewH, scroll, scrollWindow } = viewOpts(opts);
  PHONE = phone;
  Object.assign(G, phone ? G_PHONE : G_DESKTOP);
  G.canvasW = width;
  const norm = normalizeData(data);
  const roots = buildTree(norm);
  const engine = loadLayoutEngine();
  const out = [];
  // The shell's banner + header are captured separately from the
  // toolbar: in the app only the header is sticky, the toolbar
  // scrolls with the page (it matters for the --scroll variant).
  const chromeLines = [], toolbarLines = [];
  const contentTop = paintChromeShell(chromeLines, 'lists', (o, ty) => paintListsToolbar(toolbarLines, ty, roots), { mode, width });
  const gridX = G.mainPad, gridW = G.canvasW - G.mainPad * 2;
  const gridY = contentTop + G.mainPadY;
  let gridH = 0;
  if (roots.length === 0) {
    const cy = gridY + 60;
    out.push(iconSvg('list', 48, T.muted, G.canvasW / 2 - 24, cy));
    out.push(textEl(G.canvasW / 2, cy + 48 + 30, S.emptyTitle, { size: 19.2, weight: 700, anchor: 'middle' }));
    out.push(textEl(G.canvasW / 2, cy + 48 + 56, S.emptyHint, { size: 14, fill: T.muted, anchor: 'middle' }));
    const bw = textWidth(S.emptyCta, 14, 600) + 16 + 16 + 28;
    const bx = (G.canvasW - bw) / 2;
    out.push(pathEl(roundRectPath(bx, cy + 48 + 70, bw, 34, 8, 8, 8, 8), T.accent));
    out.push(iconSvg('plus', 16, '#ffffff', bx + 12, cy + 48 + 70 + 9));
    out.push(textEl(bx + 12 + 16 + 6, baseline(cy + 48 + 70, 34, 14), S.emptyCta, { size: 14, weight: 600, fill: '#ffffff' }));
    gridH = 60 + 48 + 70 + 34 + 40;
  } else {
    const cap = Math.max(1, Math.floor((gridW + G.gridGap) / (G.gridMin + G.gridGap)));
    gridH = layoutLevelPx(roots, gridW, cap, engine, (node, cx, cy, cw, stretch) => {
      paintNode(out, node, cx, cy, cw, stretch, engine);
    }, gridX, gridY, true, true).height;
  }
  const contentBottom = gridY + gridH + G.mainPadY;
  const footerOpts = {
    mode, width, year: 2026,
    stats: [
      { icon: 'list', text: `Lists: ${data.lists.length}` },
      { icon: 'list-checks', text: `Items: ${data.items.length}` },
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
    `<title>DeLaClaw — Lists</title>`,
    `<desc>Vector replica of the DeLaClaw Lists tab, generated by scripts/generate-lists-svg.js from the demo dataset. Not a screenshot.</desc>`,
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
  let outPath = cli.out !== undefined ? path.resolve(cli.out) : path.join(ROOT, 'screenshots', 'lists.svg');
  if (scroll && cli.out === undefined) outPath = path.join(ROOT, 'screenshots', 'lists-scroll.svg');
  if (!['demo', 'gdrive', 'local'].includes(mode)) fail('unknown mode "' + mode + '"');
  if (!(width > 0) || !(height > 0)) fail('width and height must be positive');
  let data;
  if (dataset === 'generic') {
    data = extractDemoLists();
  } else if (dataset === 'showcase') {
    data = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'lists-svg-showcase.json'), 'utf8'));
  } else {
    fail('unknown dataset "' + dataset + '"');
  }
  const svg = renderListsSvg(data, { mode, width, height, scroll });
  fs.writeFileSync(outPath, svg);
  console.log(`generate-lists-svg: wrote ${path.relative(ROOT, outPath)} (${svg.length} bytes)`);
}

if (require.main === module) main(process.argv);

module.exports = { renderListsSvg, extractDemoLists, normalizeData, buildTree, loadLayoutEngine, GEOMETRY: G, STRINGS: S, THEME: T, FONT_SUBSET, FONT_WOFF2_B64 };
