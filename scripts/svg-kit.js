'use strict';
/**
 * svg-kit — shared helpers for the SVG replica generators
 * (scripts/generate-*.js). Pure CommonJS, no dependencies.
 *
 * - XML escaping for text and attribute values (AGENTS §3: user data is
 *   always escaped, here into XML instead of HTML).
 * - Colour helpers that mirror the app: onColorFor() ported from
 *   js/utils.js, the LIST_COLORS hash fallback ported from js/lists.js,
 *   CSS color-mix() in sRGB, rgba compositing over the page background,
 *   and OKLCH → sRGB for the theme tokens style.css states in oklch.
 * - Text measurement and wrapping from real DM Sans glyph advances
 *   (scripts/font-metrics.json, extracted from the Google Fonts variable
 *   font at opsz 14). SVG has no layout engine, so the generators must
 *   know a string's width before they can wrap or centre it.
 * - Lucide icons: path data parsed out of js/icons.js (single source —
 *   LUCIDE_PATHS), drawn with the same stroke settings as lucideIcon().
 * - Privacy masking: js/privacy-pure.js evaluated whole plus the
 *   placeholder sliced from js/privacy.js, so a hidden row masks in a
 *   replica under the app's own inheritance rules and its real text
 *   never reaches a published SVG.
 * - The storm logo: js/logo.js generateStorm() is procedural, so its
 *   output for the default parameters is embedded verbatim below; the
 *   test suite re-derives it from js/logo.js and fails if it drifts.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

// ── Escaping ─────────────────────────────────────────────────────────

function escXml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escAttr(s) {
  return escXml(s).replace(/"/g, '&quot;');
}

// Same allowlist as the app applies to user URLs (AGENTS §3) and as
// scripts/generate-privacy.js applies to policy links.
const SAFE_URL = /^(https:|http:|mailto:|#|\/(?!\/))/i;

function isSafeUrl(url) {
  return SAFE_URL.test(String(url || '').trim());
}

// ── Colour ───────────────────────────────────────────────────────────

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
}

function rgbToHex([r, g, b]) {
  const c = v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return '#' + c(r) + c(g) + c(b);
}

// CSS color-mix(in srgb, A p%, B): channel-wise mix of the sRGB values.
function mixSrgb(hexA, hexB, pctA) {
  const a = hexToRgb(hexA), b = hexToRgb(hexB);
  if (!a || !b) return hexA;
  const p = pctA / 100;
  return rgbToHex(a.map((v, i) => v * p + b[i] * (1 - p)));
}

// Composite an rgba() colour over an opaque background (the app's
// surfaces are translucent; the page background shows through).
function compositeOver([r, g, b, a], bgHex) {
  const bg = hexToRgb(bgHex);
  return rgbToHex([r, g, b].map((v, i) => v * a + bg[i] * (1 - a)));
}

// Ported verbatim from js/utils.js onColorFor(): white text on a colour
// unless white fails the WCAG 3:1 large-text floor, then near-black.
function onColorFor(color) {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(String(color || '').trim());
  if (!m) return '#fff';
  let h = m[1];
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const lin = [0, 2, 4].map(i => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  const lum = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  return 1.05 / (lum + 0.05) >= 3 ? '#fff' : '#111';
}

// Ported from js/lists.js: the palette and the id-hash fallback.
const LIST_COLORS = [
  '#14b8a6', '#ef4444', '#a855f7', '#3b82f6', '#f59e0b',
  '#10b981', '#ec4899', '#06b6d4', '#f97316', '#6366f1',
];

function listColorFor(list, idx) {
  if (list.color) return list.color;
  if (list.id) {
    let h = 0;
    for (let i = 0; i < list.id.length; i++) h = (h * 31 + list.id.charCodeAt(i)) | 0;
    return LIST_COLORS[Math.abs(h) % LIST_COLORS.length];
  }
  return LIST_COLORS[(idx >= 0 ? idx : 0) % LIST_COLORS.length];
}

// OKLCH → sRGB hex (style.css states --accent and the demo banner in
// oklch; SVG fills need hex). Standard OKLab matrix, gamut-clamped.
function oklchToHex(L, C, hueDeg) {
  const h = hueDeg * Math.PI / 180;
  const a = C * Math.cos(h), b = C * Math.sin(h);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3;
  const lin = [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
  const srgb = lin.map(v => {
    const g = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
    return Math.max(0, Math.min(1, g)) * 255;
  });
  return rgbToHex(srgb);
}

// ── Text measurement (DM Sans metrics) ───────────────────────────────

const METRICS = JSON.parse(fs.readFileSync(path.join(__dirname, 'font-metrics.json'), 'utf8'));

function weightKey(weight) {
  const w = Number(weight) || 400;
  const keys = Object.keys(METRICS.weights).map(Number).sort((a, b) => a - b);
  let best = keys[0];
  for (const k of keys) if (Math.abs(k - w) < Math.abs(best - w)) best = k;
  return String(best);
}

// Width of a string in px at a given font size and weight.
function textWidth(str, px, weight = 400) {
  const table = METRICS.weights[weightKey(weight)];
  let units = 0;
  for (const ch of String(str)) {
    const adv = table.adv[ch.codePointAt(0)];
    units += adv !== undefined ? adv : table.default;
  }
  return units / METRICS.unitsPerEm * px;
}

// Greedy word wrap on measured widths, mirroring CSS wrapping for the
// app's content: break at spaces; '\n' forces a break (notes render
// pre-line); a single word longer than the line is hard-broken by
// character so it can never overflow silently.
function wrapText(str, maxWidth, px, weight = 400) {
  const lines = [];
  for (const para of String(str).split('\n')) {
    if (para === '') { lines.push(''); continue; }
    let line = '';
    for (const word of para.split(' ')) {
      const candidate = line === '' ? word : line + ' ' + word;
      if (textWidth(candidate, px, weight) <= maxWidth || line === '') {
        if (line === '' && textWidth(word, px, weight) > maxWidth) {
          // Hard-break an over-long word.
          let rest = word;
          while (textWidth(rest, px, weight) > maxWidth) {
            let cut = rest.length - 1;
            while (cut > 1 && textWidth(rest.slice(0, cut), px, weight) > maxWidth) cut--;
            lines.push(rest.slice(0, cut));
            rest = rest.slice(cut);
          }
          line = rest;
        } else {
          line = candidate;
        }
      } else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines;
}

// ── Lucide icons (parsed from js/icons.js) ───────────────────────────

let _iconCache = null;
let _colorCache = null;

// Both LUCIDE_PATHS and LUCIDE_COLORS are flat 'name': 'value' maps.
function parseIconMap(src, marker) {
  const start = src.indexOf(marker);
  if (start < 0) throw new Error('svg-kit: ' + marker + ' not found in js/icons.js');
  const map = {};
  let i = src.indexOf('{', start) + 1;
  const n = src.length;
  while (i < n) {
    // Skip whitespace and commas between entries.
    while (i < n && /[\s,]/.test(src[i])) i++;
    if (src[i] === '}') break;
    // Key: 'name' or "name"
    const q = src[i];
    if (q !== "'" && q !== '"') throw new Error('svg-kit: unexpected icon key at ' + i);
    let j = i + 1, name = '';
    while (j < n && src[j] !== q) { if (src[j] === '\\') { name += src[j + 1]; j += 2; } else { name += src[j]; j++; } }
    i = j + 1;
    while (i < n && /[\s:]/.test(src[i])) i++;
    const vq = src[i];
    let k = i + 1, val = '';
    while (k < n && src[k] !== vq) { if (src[k] === '\\') { val += src[k + 1]; k += 2; } else { val += src[k]; k++; } }
    map[name] = val;
    i = k + 1;
  }
  return map;
}

function loadLucide() {
  if (_iconCache) return _iconCache;
  const src = fs.readFileSync(path.join(ROOT, 'js', 'icons.js'), 'utf8');
  _iconCache = parseIconMap(src, 'export const LUCIDE_PATHS = {');
  return _iconCache;
}

// The app's per-icon colours: lucideIcon(name) with no explicit colour
// paints LUCIDE_COLORS[name]. Call sites that pass a colour, and CSS
// overrides (card/section headers), win over this map — the renderer
// mirrors whichever rule the app applies at each site.
function loadLucideColors() {
  if (_colorCache) return _colorCache;
  const src = fs.readFileSync(path.join(ROOT, 'js', 'icons.js'), 'utf8');
  _colorCache = parseIconMap(src, 'export const LUCIDE_COLORS = {');
  return _colorCache;
}

// An icon as a nested <svg> at (x, y), with lucideIcon()'s stroke setup.
function iconSvg(name, size, color, x, y, opacity) {
  const icons = loadLucide();
  const paths = icons[name];
  if (!paths) throw new Error('svg-kit: unknown Lucide icon "' + name + '"');
  const op = opacity !== undefined ? ` opacity="${opacity}"` : '';
  return `<svg x="${r1(x)}" y="${r1(y)}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${escAttr(color)}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"${op}>${paths}</svg>`;
}

// Visible section/bucket header actions, right-aligned at `right`.
// Buttons are their icon plus 6px padding each side; management
// icons sit at 65% of the header on-colour. Returns the cluster width.
function paintHeaderActions(out, acts, right, centerY, color, gap = 4) {
  const widths = acts.map(([, size]) => size + 12);
  const total = widths.reduce((s, w) => s + w, 0) + gap * Math.max(0, acts.length - 1);
  let x = right - total;
  acts.forEach(([name, size], i) => {
    out.push(iconSvg(name, size, color, x + 6, centerY - size / 2, 0.65));
    x += widths[i] + gap;
  });
  return total;
}

// ── Storm logo (js/logo.js generateStorm, default parameters) ────────

// Verbatim output of generateStorm({}, 400) — the header logo. The
// suite re-derives it from js/logo.js and fails on drift.
const STORM_LOGO_INNER = '<circle cx="200" cy="200" r="180.00" fill="none" stroke="currentColor" stroke-opacity="1" stroke-width="10"/><line x1="380.00" y1="200.00" x2="159.95" y2="24.51" stroke="currentColor" stroke-opacity="1" stroke-width="10"/><line x1="312.23" y1="59.27" x2="37.83" y2="121.90" stroke="currentColor" stroke-opacity="0.9999999999999998" stroke-width="10"/><line x1="159.95" y1="24.51" x2="37.83" y2="278.10" stroke="currentColor" stroke-opacity="1" stroke-width="10"/><line x1="37.83" y1="121.90" x2="159.95" y2="375.49" stroke="currentColor" stroke-opacity="1" stroke-width="10"/><line x1="37.83" y1="278.10" x2="312.23" y2="340.73" stroke="currentColor" stroke-opacity="1" stroke-width="10"/><line x1="159.95" y1="375.49" x2="380.00" y2="200.00" stroke="currentColor" stroke-opacity="0.9999999999999998" stroke-width="10"/><line x1="312.23" y1="340.73" x2="312.23" y2="59.27" stroke="currentColor" stroke-opacity="0.9999999999999998" stroke-width="10"/>';

function stormLogoSvg(size, color, x, y) {
  return `<svg x="${r1(x)}" y="${r1(y)}" width="${size}" height="${size}" viewBox="0 0 400 400" color="${escAttr(color)}">${STORM_LOGO_INNER}</svg>`;
}

// ── Misc ─────────────────────────────────────────────────────────────

// Round to 0.1px for stable, diff-friendly output.
function r1(v) {
  return Math.round(v * 10) / 10;
}

// Ported from js/attachments.js formatFileSize (+ trimSize10).
function formatFileSize(bytes) {
  const trim = v => String(Math.round(v * 10) / 10);
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${trim(b / 1024)} KB`;
  if (b < 1024 * 1024 * 1024) return `${trim(b / (1024 * 1024))} MB`;
  return `${trim(b / (1024 * 1024 * 1024))} GB`;
}


// ── Theme, chrome shell and paint primitives (shared by all tab replicas) ──

// Light theme, from style.css [data-theme="light"]; translucent
// surfaces composited over the page background, as the browser renders.
const THEME = {
  bg: '#edeeed',
  surface: compositeOver([255, 255, 255, 0.88], '#edeeed'),
  surface2: compositeOver([238, 238, 240, 0.9], '#edeeed'),
  border: compositeOver([212, 212, 216, 0.7], '#edeeed'),
  text: '#18181b',
  muted: '#71717a',
  // .filter-btn inactive labels: color-mix(in srgb, var(--text) 78%,
  // transparent) composited over the page background (style.css).
  filterText: compositeOver([24, 24, 27, 0.78], '#edeeed'),
  accent: oklchToHex(0.55, 0.18, 264),       // --accent
  banner: oklchToHex(0.55, 0.15, 264),       // .demo-banner background
  logoColor: '#454dc6',                      // .header-logo color
  font: `'DM Sans', system-ui, -apple-system, 'Segoe UI', sans-serif`,
};

// Tab identity sliced from js/state.js ALL_TABS — the replicas are
// light theme, so nav text takes lightColor, exactly as the app does.
const TAB_DEFS = (() => {
  const src = fs.readFileSync(path.join(ROOT, 'js', 'state.js'), 'utf-8');
  const m = src.match(/const ALL_TABS = (\[[\s\S]*?\]);/);
  if (!m) throw new Error('svg-kit: ALL_TABS not found in js/state.js');
  const labels = { welcome: 'Today', todos: 'TODOs', habits: 'Habits', calendar: 'Calendar', flashcards: 'Memory', lists: 'Lists', groups: 'Group' };
  return new Function(`return ${m[1]};`)().map(tab => ({
    view: tab.key, label: labels[tab.key] || tab.key, icon: tab.icon,
    color: tab.lightColor || tab.color, bandColor: tab.color,
  }));
})();

// Chrome geometry, measured in demo mode. The default canvas is a
// 15-inch screen (1440 wide); generators pass their own width to
// render other screen sizes.
const CHROME = { canvasW: 1440, bannerH: 36, headerH: 48.1, toolbarH: 38 };

// ── Embedded font ────────────────────────────────────────────────────
// One variable DM Sans subset (scripts/data/dmsans-subset.woff2, built
// by scripts/build-dmsans-subset.py) rides in every replica as a
// data-URI @font-face; the font stack stays as fallback. The subset
// must cover every character of every canonical render — the suite
// checks all of them.
const FONT_SUBSET = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'dmsans-subset.json'), 'utf8'));
const FONT_WOFF2_B64 = fs.readFileSync(path.join(__dirname, 'data', 'dmsans-subset.woff2')).toString('base64');

function fontFaceCss() {
  return `@font-face{font-family:'DM Sans';src:url(data:font/woff2;base64,${FONT_WOFF2_B64}) format('woff2');font-weight:100 1000;font-style:normal}`;
}

// ── Paint primitives ─────────────────────────────────────────────────

function textEl(x, yBaseline, str, { size, weight = 400, fill = THEME.text, anchor = 'start', spacing = 0, opacity, decoration, italic } = {}) {
  const attrs = [
    `x="${r1(x)}"`, `y="${r1(yBaseline)}"`,
    `font-family="${escAttr(THEME.font)}"`, `font-size="${size}"`, `font-weight="${weight}"`,
    `fill="${escAttr(fill)}"`, `text-anchor="${anchor}"`,
  ];
  if (spacing) attrs.push(`letter-spacing="${r1(spacing)}"`);
  if (opacity !== undefined) attrs.push(`opacity="${opacity}"`);
  if (decoration) attrs.push(`text-decoration="${decoration}"`);
  if (italic) attrs.push(`font-style="italic"`);
  return `<text ${attrs.join(' ')}>${escXml(str)}</text>`;
}

// Baseline for a line of `size` whose content box is centred in (top, lh).
function baseline(top, lh, size) { return top + (lh - size) / 2 + size * 0.8; }

function roundRectPath(x, y, w, h, rtl, rtr, rbr, rbl) {
  return `M ${r1(x + rtl)} ${r1(y)} H ${r1(x + w - rtr)} ${rtr ? `Q ${r1(x + w)} ${r1(y)} ${r1(x + w)} ${r1(y + rtr)}` : ''} V ${r1(y + h - rbr)} ${rbr ? `Q ${r1(x + w)} ${r1(y + h)} ${r1(x + w - rbr)} ${r1(y + h)}` : ''} H ${r1(x + rbl)} ${rbl ? `Q ${r1(x)} ${r1(y + h)} ${r1(x)} ${r1(y + h - rbl)}` : ''} V ${r1(y + rtl)} ${rtl ? `Q ${r1(x)} ${r1(y)} ${r1(x + rtl)} ${r1(y)}` : ''} Z`;
}

function rect(x, y, w, h, fill, extra = '') {
  return `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}" fill="${escAttr(fill)}" ${extra}/>`;
}

function pathEl(d, fill, extra = '') {
  return `<path d="${d}" fill="${escAttr(fill)}" ${extra}/>`;
}

// ── Privacy masking (js/privacy.js + js/privacy-pure.js) ─────────────
//
// A replica is a screen, and a published one at that: a row the data
// marks hidden must never paint its real text into an SVG, in any
// generator. The inheritance rules are the app's own — privacy-pure.js
// evaluated whole, the way the generators already reuse the layout
// engine — so the nearest explicit setting wins here exactly as it
// does there, and an explicit 'visible' item still shows inside a
// hidden bucket. The placeholder string is sliced out of js/privacy.js
// for the same reason: one source, no drift. Reveals never exist in a
// replica; the resting screen is the masked one.

// PRIVACY_MASK from js/privacy.js (fixed width on purpose — the
// placeholder must not leak how long the hidden content is).
const PRIVACY_MASK = (() => {
  const src = fs.readFileSync(path.join(ROOT, 'js', 'privacy.js'), 'utf8');
  const m = /export const PRIVACY_MASK = '([^']*)'/.exec(src);
  if (!m) throw new Error('svg-kit: PRIVACY_MASK not found in js/privacy.js');
  return m[1];
})();

let _privacyPure = null;
function loadPrivacyPure() {
  if (!_privacyPure) _privacyPure = evalModule('js/privacy-pure.js', {});
  _privacyPure.clearPrivacyReveals(); // a replica holds no session
  return _privacyPure;
}

/**
 * A resolver over one bucket/section table. `rows` are the personal
 * rows (id + privacy, plus parent_id / parentId / a parent object —
 * whichever shape the generator's tree carries); the byId map matches
 * what privacy-pure expects from sections-pure's tree. Generators
 * whose categories are derived rather than stored pass their derived
 * rows, privacy flag included when the input carries one.
 *
 * Returns nodeMasked(id) for a bucket or section, itemMasked(table,
 * row, bucketId) for an item inside one, and rowMasked(table, row)
 * for the bucket-less rows (events, birthdays).
 */
function makePrivacy(bucketTable, rows) {
  const P = loadPrivacyPure();
  const byId = new Map();
  for (const row of rows || []) {
    if (!row || row.id == null) continue;
    const parentId = row.parent_id ?? row.parentId ?? (row.parent && row.parent.id) ?? null;
    byId.set(row.id, { row, parentId });
  }
  return {
    byId,
    normalize: P.normalizePrivacy,
    nodeMasked: (id) => P.isMasked(P.privacyChainForNode(bucketTable, id, byId)),
    itemMasked: (table, row, bucketId) => P.isMasked(P.privacyChainForItem({
      table, row, bucketTable, bucketId, byId,
    })),
    rowMasked: (table, row) => P.isMasked(P.privacyChainForItem({ table, row })),
  };
}

// .privacy-mask (style.css): letter-spacing 2px, opacity 0.65, colour
// from the surface — a coloured header keeps its derived on-colour, a
// row keeps the row's text colour. The eye is .privacy-eye-btn: the
// site's own Lucide 'eye' at 15px (js/privacy.js privacyEyeBtn, paths
// parsed from js/icons.js like every other icon here), 5px padding
// each side, opacity 0.75. It's the one control masking adds to the
// resting screen, so replicas paint it even though hover actions
// stay absent.
const PRIVACY_MASK_SPACING = 2;
const PRIVACY_EYE_W = 25; // 15px icon + 5px padding each side

function privacyMaskWidth(size, weight = 400) {
  // letter-spacing follows every character, the last one included.
  return textWidth(PRIVACY_MASK, size, weight) + PRIVACY_MASK_SPACING * [...PRIVACY_MASK].length;
}

function paintPrivacyMask(out, x, yBaseline, { size, weight = 400, fill = THEME.text } = {}) {
  out.push(textEl(x, yBaseline, PRIVACY_MASK,
    { size, weight, fill, spacing: PRIVACY_MASK_SPACING, opacity: 0.65 }));
  return privacyMaskWidth(size, weight);
}

function paintPrivacyEye(out, x, centerY, color = THEME.text) {
  out.push(iconSvg('eye', 15, color, x + 5, centerY - 7.5, 0.75));
  return PRIVACY_EYE_W;
}

/**
 * The masked form of a name or an item's text: placeholder, then the
 * eye, both centred in the (top, lh) line box the real text would
 * have used. Returns the width painted, so a caller can place a count
 * or a badge after it exactly as it would after a name. `eye: false`
 * is for the places the app masks without offering a reveal of their
 * own (navigation chips, calendar chips) — the row or header nearby
 * carries the eye.
 */
function paintMaskedLabel(out, x, top, lh, { size, weight = 400, fill = THEME.text, eye = true } = {}) {
  const w = paintPrivacyMask(out, x, baseline(top, lh, size), { size, weight, fill });
  return w + (eye ? paintPrivacyEye(out, x + w, top + lh / 2, fill) : 0);
}

function maskedLabelWidth(size, weight = 400, eye = true) {
  return privacyMaskWidth(size, weight) + (eye ? PRIVACY_EYE_W : 0);
}

// ── Calendar chip continuation arrows (js/calendar.js chipHTML) ──
// A multi-day event's chip carries symmetric arrows and, on its
// first and last days, the time that belongs to that day
// (eventChipParts in js/calendar-pure.js, which both chip painters
// call). In the app the arrow is typography and the browser falls
// back for it; here it can't be, because U+2192 isn't in DM Sans at
// all, let alone in the embedded subset, and a missing-glyph box in
// a published replica would be worse than the bare chip it replaces.
// So the arrow is stroked, exactly as the Drive badge's diagonal one
// already is. The layout mirrors .cal-chip-body: a 4px gap between
// the leading marks, the title and the trailing arrow, with the
// marks holding their width and only the title giving up room.
const CAL_CHIP_ARROW_W = 11;
const CAL_CHIP_GAP = 4;

function calChipLeadWidth(parts, size, weight = 400) {
  if (!parts || (!parts.leadingArrow && !parts.time)) return 0;
  return (parts.leadingArrow ? CAL_CHIP_ARROW_W : 0)
    + (parts.leadingArrow && parts.time ? CAL_CHIP_GAP : 0)
    + (parts.time ? textWidth(parts.time, size, weight) : 0);
}

// Room the marks take, gaps included. The leading marks are inline
// on the title's first line in the app, so they narrow that line
// alone and the second line keeps the cell's full width; the
// trailing arrow is a flex item of its own and narrows both.
function calChipLeadReservedWidth(parts, size, weight = 400) {
  const lead = calChipLeadWidth(parts, size, weight);
  return lead ? lead + CAL_CHIP_GAP : 0;
}
function calChipTrailingReservedWidth(parts) {
  return parts && parts.trailingArrow ? CAL_CHIP_GAP + CAL_CHIP_ARROW_W : 0;
}

function paintCalChipArrow(out, x, yBaseline, { size, fill = THEME.text } = {}) {
  const cy = yBaseline - size * 0.32;
  const head = 3.6;
  out.push(`<path d="M ${r1(x)} ${r1(cy)} H ${r1(x + CAL_CHIP_ARROW_W)} M ${r1(x + CAL_CHIP_ARROW_W - head)} ${r1(cy - head)} L ${r1(x + CAL_CHIP_ARROW_W)} ${r1(cy)} L ${r1(x + CAL_CHIP_ARROW_W - head)} ${r1(cy + head)}" stroke="${escAttr(fill)}" stroke-width="1.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`);
  return CAL_CHIP_ARROW_W;
}

// Paint the leading arrow and/or time; returns the width painted, so
// the caller can place the title after it (plus CAL_CHIP_GAP).
function paintCalChipLead(out, parts, x, yBaseline, { size, weight = 400, fill = THEME.text } = {}) {
  let cx = x;
  if (parts.leadingArrow) cx += paintCalChipArrow(out, cx, yBaseline, { size, fill }) + (parts.time ? CAL_CHIP_GAP : 0);
  if (parts.time) {
    out.push(textEl(cx, yBaseline, parts.time, { size, weight, fill }));
    cx += textWidth(parts.time, size, weight);
  }
  return cx - x;
}

// The title's flex box grows into every pixel it was offered
// (.cal-chip-title is flex:1), so a trailing arrow always sits at
// the chip's right edge — the event visibly leaves the cell, however
// short its name is. Lines are accepted and ignored so callers read
// the same either way.
function calChipTitleBoxWidth(lines, titleW) {
  return titleW;
}

// ── Page background (the light theme's layered radial gradients, approximated) ──

function paintBackground(out, W, H) {
  out.push(rect(0, 0, W, H, THEME.bg));
  const layers = [
    // [cx%, cy%, rx%, ry%, rgba, stop%] from [data-theme="light"] body background
    [20, 17, 88, 71, 'rgba(57,167,68,0.054)', 53],
    [24, 36, 52, 60, 'rgba(76,228,73,0.073)', 64],
    [65, 80, 62, 67, 'rgba(27,21,193,0.097)', 37],
    [8, 52, 50, 50, 'rgba(84,105,227,0.096)', 75],
    [45, 47, 70, 70, 'rgba(219,225,222,0.35)', 100],
  ];
  layers.forEach(([cxp, cyp, rxp, ryp, rgba, stop], i) => {
    const id = `bg${i}`;
    const m = rgba.match(/rgba\((\d+),(\d+),(\d+),([\d.]+)\)/);
    const rgb = `rgb(${m[1]},${m[2]},${m[3]})`;
    out.push(`<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${r1(W * cxp / 100)}" cy="${r1(H * cyp / 100)}" r="${r1(W * rxp / 100 * (100 / stop))}"><stop offset="0" stop-color="${rgb}" stop-opacity="${m[4]}"/><stop offset="${stop / 100}" stop-color="${rgb}" stop-opacity="0"/></radialGradient>`);
    out.push(`<ellipse cx="${r1(W * cxp / 100)}" cy="${r1(H * cyp / 100)}" rx="${r1(W * rxp / 100)}" ry="${r1(H * ryp / 100)}" fill="url(#${id})"/>`);
  });
}

// ── Chrome shell: demo banner, app header, nav tabs ──────────────────
// The toolbar row differs per tab: toolbarPainter(out, ty) paints it
// and returns the y where the tab's content starts.

const BANNER_S = {
  banner: 'Demo — changes are not saved',
  showEmpty: 'Show empty',
  startOwn: 'Start my own',
  exitDemo: 'Exit demo',
};

// The backend mode ('demo' | 'gdrive' | 'local') drives three chrome
// elements: the demo banner (demo only), the footer's backend badge
// and storage stat, and the LOCAL env chip (local only — the app shows
// it on localhost, which is where the Local backend runs).
// Render options shared by the shell and the footer: a mode string, or
// { mode, width }. Defaults: gdrive mode on the 1440 canvas. At phone
// widths (<= 480, the app's phone media query) the shell and footer
// switch to the narrow layout the app itself renders there: wrapped
// banner, fixed icon-only tab bar, stacked footer rows.
const PHONE_MAX_W = 480;
function viewOpts(opts) {
  if (typeof opts === 'string') return { mode: opts, width: CHROME.canvasW, height: 900, scroll: false, scrollWindow: null, phone: false };
  const o = opts || {};
  const width = o.width || CHROME.canvasW;
  return { mode: o.mode || 'gdrive', width, height: o.height || 900, scroll: !!o.scroll, scrollWindow: o.scrollWindow || null, phone: width <= PHONE_MAX_W };
}

// ── Scrolling variant ───────────────────────────────────────────────
// A page render can be wrapped in a fixed-height viewport that
// scrolls through the full page and back, SMIL-only (no script, so
// it animates wherever the SVG is shown as an image). The page body
// (background, content, footer) goes inside the clipped, animated
// group; the chrome shell is painted afterwards, untransformed, so
// the header stays pinned — the app's header is sticky (fixed on
// phone). The loop holds at the top, eases down to the footer,
// holds, and eases back, at ~150px/s of travel.
function scrollClipDef(width, height) {
  return `<clipPath id="scrollClip"><rect x="0" y="0" width="${r1(width)}" height="${r1(height)}"/></clipPath>`;
}

// The standalone scroll loop's total duration (seconds) for a page
// that travels `travel` px: hold, slide, hold, slide back.
function scrollCycleDuration(travel) {
  const hold = 1.8;
  const slide = Math.min(6, Math.max(2, travel / 220)) * 1.5;
  return 2 * (hold + slide);
}

// With `window` ({ durS, startFrac, endFrac }) the same motion is
// re-timed into a slice of a longer master timeline (the guided
// tour): the animation lasts durS and moves only inside
// [startFrac, endFrac], sitting at the top outside it, so the
// scroll starts when its step appears and ends with it.
function scrollAnimEl(travel, window) {
  const hold = 1.8;
  const slide = Math.min(6, Math.max(2, travel / 220)) * 1.5;
  const total = 2 * (hold + slide);
  const t = r1(travel);
  const localF = [0, hold / total, (hold + slide) / total, (2 * hold + slide) / total, 1];
  const localV = [0, 0, -t, -t, 0];
  let pts, dur;
  if (window) {
    const w = window.endFrac - window.startFrac;
    pts = [[0, 0], ...localF.map((f, i) => [window.startFrac + f * w, localV[i]]), [1, 0]]
      .filter((p, j, arr) => j === 0 || Math.abs(p[0] - arr[j - 1][0]) > 1e-9);
    dur = String(Math.round(window.durS * 100) / 100);
  } else {
    pts = localF.map((f, i) => [f, localV[i]]);
    dur = String(Math.round(total * 100) / 100);
  }
  const kt = pts.map(p => String(Math.round(p[0] * 10000) / 10000)).join('; ');
  const vals = pts.map(p => `0 ${p[1]}`).join('; ');
  const splines = pts.slice(1).map(() => '0.42 0 0.58 1').join('; ');
  return `<animateTransform attributeName="transform" type="translate" calcMode="spline" keySplines="${splines}" keyTimes="${kt}" values="${vals}" dur="${dur}s" repeatCount="indefinite"/>`;
}

// Chrome heights for the current render: the phone header is the
// fixed 43.6px bar; the demo banner wraps to two rows (61px).
function chromeHeights(opts) {
  const { mode, phone } = viewOpts(opts);
  if (phone) return { bannerH: mode === 'demo' ? 61 : 0, headerH: 43.6 };
  return { bannerH: mode === 'demo' ? CHROME.bannerH : 0, headerH: CHROME.headerH };
}

// The phone shell (<= 480px, measured live at 402 wide): the demo
// banner wraps — message on its own row, the three buttons on a
// second row, left-aligned (61px total). The header is the fixed
// 43.6px bar: 28px logo at the left (title text hidden), the view
// tabs icon-only (43.4px wide, 45.4 stride, the app's JS collapses
// them whenever a labelled tab would fall under 85px), and the
// 32px header-actions button at the right.
function paintPhoneChromeShell(out, activeView, toolbarPainter, opts) {
  const T = THEME;
  const { mode, width: W } = viewOpts(opts);
  const { bannerH, headerH } = chromeHeights(opts);
  if (mode === 'demo') {
    out.push(rect(0, 0, W, bannerH, T.banner));
    out.push(textEl(16, baseline(6, 19, 13.12), BANNER_S.banner, { size: 13.12, weight: 500, fill: '#ffffff' }));
    let bx = 16;
    const bannerBtn = (label, filled) => {
      const w = textWidth(label, 13.12, filled ? 600 : 500) + 20;
      if (filled) out.push(pathEl(roundRectPath(bx, 31, w, 23, 6, 6, 6, 6), '#ffffff'));
      else out.push(pathEl(roundRectPath(bx, 31, w, 23, 6, 6, 6, 6), 'none', 'stroke="rgba(255,255,255,0.45)"'));
      out.push(textEl(bx + 10, baseline(31, 23, 13.12), label, { size: 13.12, weight: filled ? 600 : 500, fill: filled ? T.banner : '#ffffff' }));
      bx += w + 8;
    };
    bannerBtn(BANNER_S.showEmpty, false);
    bannerBtn(BANNER_S.startOwn, true);
    bannerBtn(BANNER_S.exitDemo, false);
  }
  const hy = bannerH;
  out.push(rect(0, hy, W, headerH, T.surface));
  out.push(rect(0, hy + headerH - 1, W, 1, T.border));
  out.push(stormLogoSvg(28, T.logoColor, 6, hy + 7.8));
  if (mode === 'local') {
    out.push(pathEl(roundRectPath(14, hy + 40, 51.5, 16, 3, 3, 3, 3), T.banner));
    out.push(textEl(14 + 51.5 / 2, baseline(hy + 40, 16, 8.5), 'LOCAL', { size: 8.5, weight: 700, fill: '#ffffff', anchor: 'middle', spacing: 0.7 }));
  }
  let tx = 44;
  TAB_DEFS.forEach(tab => {
    const active = tab.view === activeView;
    if (active) out.push(pathEl(roundRectPath(tx, hy + 4, 43.4, 35.6, 8, 8, 0, 0), mixSrgb(tab.color, T.surface, 8)));
    out.push(iconSvg(tab.icon, 18, tab.color, tx + (43.4 - 18) / 2, hy + 4 + (35.6 - 18) / 2));
    if (active) out.push(pathEl(roundRectPath(tx + 43.4 * 0.2, hy + headerH - 2.5, 43.4 * 0.6, 2.5, 2, 2, 0, 0), tab.color));
    tx += 45.4;
  });
  out.push(iconSvg('more-vertical', 16, loadLucideColors()['more-vertical'], W - 38 + 8, hy + 5.8 + 8));
  return toolbarPainter(out, hy + headerH);
}

function paintChromeShell(out, activeView, toolbarPainter, opts) {
  const T = THEME;
  const { mode, width: W, phone } = viewOpts(opts);
  if (phone) return paintPhoneChromeShell(out, activeView, toolbarPainter, opts);
  const bannerH = mode === 'demo' ? CHROME.bannerH : 0;
  if (mode === 'demo') {
    // Demo banner
    out.push(rect(0, 0, W, CHROME.bannerH, T.banner));
    out.push(textEl(16, baseline(0, CHROME.bannerH, 13.12), BANNER_S.banner, { size: 13.12, weight: 500, fill: '#ffffff' }));
    let bx = W - 16;
    const bannerBtn = (label, filled) => {
      const w = textWidth(label, 13.12, filled ? 600 : 500) + 20;
      bx -= w;
      if (filled) out.push(pathEl(roundRectPath(bx, (CHROME.bannerH - 23) / 2, w, 23, 6, 6, 6, 6), '#ffffff'));
      else out.push(pathEl(roundRectPath(bx, (CHROME.bannerH - 23) / 2, w, 23, 6, 6, 6, 6), 'none', `stroke="rgba(255,255,255,0.45)"`));
      out.push(textEl(bx + 10, baseline(0, CHROME.bannerH, 13.12), label, { size: 13.12, weight: filled ? 600 : 500, fill: filled ? T.banner : '#ffffff' }));
      bx -= 6;
    };
    bannerBtn(BANNER_S.exitDemo, false);
    bannerBtn(BANNER_S.startOwn, true);
    bannerBtn(BANNER_S.showEmpty, false);
  }
  // App header
  const hy = bannerH;
  out.push(rect(0, hy, W, CHROME.headerH, T.surface));
  out.push(rect(0, hy + CHROME.headerH - 1, W, 1, T.border));
  out.push(stormLogoSvg(28, T.logoColor, 14, hy + (CHROME.headerH - 28) / 2));
  const titleX = 14 + 28 + 5;
  out.push(textEl(titleX, baseline(hy, CHROME.headerH, 19.2), 'DeLaClaw', { size: 19.2, weight: 700, fill: T.text, spacing: -0.4 }));
  const titleW = textWidth('DeLaClaw', 19.2, 700) - 0.4 * 7;
  const dividerX = titleX + titleW + 8;
  out.push(rect(dividerX, hy + (CHROME.headerH - 22) / 2, 1, 22, T.border));
  // LOCAL env chip (local mode only): fixed at top:44px in the app,
  // over the header's lower-left.
  if (mode === 'local') {
    out.push(pathEl(roundRectPath(14, 44, 51.5, 16, 3, 3, 3, 3), T.banner));
    out.push(textEl(14 + 51.5 / 2, baseline(44, 16, 8.5), 'LOCAL', { size: 8.5, weight: 700, fill: '#ffffff', anchor: 'middle', spacing: 0.7 }));
  }
  // View tabs: flex 1 1 auto — basis from content, free space shared equally.
  const tabsX0 = 174.3, tabsX1 = W - 14 - 34 - 8;
  const bases = TAB_DEFS.map(tab => {
    const active = tab.view === activeView;
    const label = tab.label.toUpperCase();
    const lw = textWidth(label, 13.6, active ? 700 : 600) + label.length * 1.904;
    return 28 + 18 + 4 + lw;
  });
  const share = ((tabsX1 - tabsX0) - bases.reduce((a, b) => a + b, 0)) / TAB_DEFS.length;
  let tx = tabsX0;
  TAB_DEFS.forEach((tab, i) => {
    const tabW = bases[i] + share;
    const active = tab.view === activeView;
    if (active) out.push(pathEl(roundRectPath(tx, hy + 6, tabW, 35.5, 8, 8, 0, 0), mixSrgb(tab.color, T.surface, 8)));
    const label = tab.label.toUpperCase();
    const lw = textWidth(label, 13.6, active ? 700 : 600) + label.length * 1.904;
    const groupW = 18 + 4 + lw;
    const gx = tx + (tabW - groupW) / 2;
    out.push(iconSvg(tab.icon, 18, tab.color, gx, hy + 6 + (35.5 - 18) / 2));
    out.push(textEl(gx + 18 + 4, baseline(hy + 6, 35.5, 13.6), label, { size: 13.6, weight: active ? 700 : 600, fill: tab.color, spacing: 1.904 }));
    if (active) out.push(pathEl(roundRectPath(tx + tabW * 0.2, hy + CHROME.headerH - 2.5, tabW * 0.6, 2.5, 2, 2, 0, 0), tab.color));
    tx += tabW;
  });
  out.push(iconSvg('more-vertical', 16, loadLucideColors()['more-vertical'], W - 14 - 34 + 9, hy + (CHROME.headerH - 16) / 2));
  const ty = hy + CHROME.headerH;
  return toolbarPainter(out, ty);
}

// ── Site footer ──────────────────────────────────────────────────────
// .site-footer (style.css): surface bar, two flex rows. Row 1 (tech):
// the view's own counts, the storage stat, the sharing-groups count
// and the version stat on the left; "Updated just now" and the backend
// badge (js/backend-logos.js LOGOS/LABELS at 14px) spread by
// space-between. Row 2 (identity): Docs · GitHub · License · Privacy
// links left, © year right. Total height 62 (1 border + 33 + 28),
// measured live in demo mode.
const FOOTER_H = 62;

// The version painted into the replicas' footer is PINNED
// (scripts/data/replica-version.txt), not read from VERSION:
// the replicas are screenshots, regenerated when their content
// changes or at a release, and a routine version bump must not
// churn twenty files. The regen script refreshes the pin to the
// current VERSION before rendering.
function appVersion() {
  return fs.readFileSync(path.join(__dirname, 'data', 'replica-version.txt'), 'utf8').trim();
}

// The footer's DB version: demo never loads a schema_version (the
// state default '0.000' is what the live demo footer shows); Drive and
// Local report the latest migration.
function schemaVersionFor(mode) {
  if (mode === 'demo') return '0.000';
  try {
    const src = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'drive-migrations.js'), 'utf8');
    const keys = [...src.matchAll(/'(\d+)\.(\d+)\.(\d+)':/g)].map(m => [+m[1], +m[2], +m[3]]);
    if (keys.length) {
      keys.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
      return keys[keys.length - 1].join('.');
    }
  } catch { /* fall through */ }
  return '0.000';
}

// The backend marks are the app's own artwork, lifted at generation
// time from the site's sources — js/backend-logos.js for the local
// and demo inline SVGs, icons/brand/googledrive.svg for the Drive
// mark — never redrawn, so a replica cannot drift from the site.
// The Drive file's internal ids are prefixed so several copies can
// share one document (the tour namespaces them again per segment).
let _backendLogoCache = null;
function loadBackendLogos() {
  if (_backendLogoCache) return _backendLogoCache;
  const out = {};
  const src = fs.readFileSync(path.join(ROOT, 'js', 'backend-logos.js'), 'utf8');
  for (const mode of ['local', 'demo']) {
    const svgAt = src.indexOf('<svg', src.indexOf(`${mode}: (size`));
    const open = src.indexOf('>', svgAt);
    const vb = /viewBox="0 0 (\d+) (\d+)"/.exec(src.slice(svgAt, open));
    out[mode] = { inner: src.slice(open + 1, src.indexOf('</svg>', svgAt)), w: +vb[1] };
  }
  const drive = fs.readFileSync(path.join(ROOT, 'icons', 'brand', 'googledrive.svg'), 'utf8');
  const dOpen = drive.indexOf('>', drive.indexOf('<svg'));
  const dVb = /viewBox="0 0 (\d+) (\d+)"/.exec(drive.slice(0, dOpen));
  const inner = drive.slice(dOpen + 1, drive.indexOf('</svg>'))
    .replace(/id="([a-d])"/g, 'id="dlcDrv-$1"')
    .replace(/url\(#([a-d])\)/g, 'url(#dlcDrv-$1)');
  out.gdrive = { inner, w: +dVb[1] };
  _backendLogoCache = out;
  return out;
}

// The mode's backend logo as a self-contained group at (x, y),
// `size` px wide; with `dim`, the artwork sits at 0.7 opacity.
function backendLogoSvg(mode, x, y, size, dim) {
  const logo = loadBackendLogos()[mode];
  const inner = dim ? `<g opacity="0.7">${logo.inner}</g>` : logo.inner;
  return `<g transform="translate(${r1(x)} ${r1(y)}) scale(${+(size / logo.w).toFixed(4)})">${inner}</g>`;
}

function paintBackendLogo(out, mode, x, y) {
  out.push(backendLogoSvg(mode, x, y, 14, mode !== 'gdrive'));
}

// The Drive badge's ↗ is not in DM Sans, so it is painted as a small
// stroked arrow after the label text rather than as a glyph.
const FOOTER_LABELS = { gdrive: 'Google Drive', local: 'Local', demo: 'Demo' };
const FOOTER_STORAGE = {
  demo: 'Demo',
  gdrive: 'Google Drive · —',
  local: 'DB: — / 500 MB',
};
const FOOTER_LINKS = [
  { icon: 'book-open', label: 'Docs' },
  { icon: 'github', label: 'GitHub' },
  { icon: 'scale', label: 'License' },
  { icon: 'shield', label: 'Privacy' },
];

// The footer's total height for a render: FOOTER_H on desktop; on
// phone the rows stack (flex-direction: column) and the stats wrap,
// so the height depends on how many lines the stats need.
function footerHeight(opts = {}) {
  const { stats = [], groups = 0 } = opts;
  const { mode, width: W, phone } = viewOpts(opts);
  if (!phone) return FOOTER_H;
  const allStats = [
    ...stats,
    { icon: 'hard-drive', text: FOOTER_STORAGE[mode] },
    { icon: 'users', text: `${groups} group${groups !== 1 ? 's' : ''}` },
    { icon: 'git-branch', text: `v${appVersion()} · DB v${schemaVersionFor(mode)}` },
  ];
  const statW = s => (s.icon ? 21.3 : 0) + textWidth(s.text, 12, 400);
  let lines = 1, lineW = 0;
  for (const s of allStats) {
    const w = statW(s);
    if (lineW > 0 && lineW + 10 + w > W - 20) { lines++; lineW = w; }
    else lineW = lineW > 0 ? lineW + 10 + w : w;
  }
  const techH = 8 + lines * 16 + (lines - 1) * 10 + 6 + 16 + 6 + 16 + 5;
  return 1 + techH + 50;
}

// stats: the view's own counts, [{ icon: <lucide name|null>, text }].
// Returns the footer height. `year` is the render's frozen year (the
// app uses the current year for the © line).
function paintFooter(out, y, opts = {}) {
  const { stats = [], groups = 0, year } = opts;
  const T = THEME;
  const { mode, width: W, phone } = viewOpts(opts);
  if (phone) return paintPhoneFooter(out, y, opts);
  const LC = loadLucideColors();
  const yr = year ?? new Date().getFullYear();
  out.push(rect(0, y, W, FOOTER_H, T.surface));
  out.push(rect(0, y, W, 1, T.border));
  // Row 1 — tech.
  const rowY = y + 1;
  out.push(rect(0, rowY + 32, W, 1, compositeOver([212, 212, 216, 0.35], T.surface)));
  const statY = rowY + 8;
  const allStats = [
    ...stats,
    { icon: 'hard-drive', text: FOOTER_STORAGE[mode] },
    { icon: 'users', text: `${groups} group${groups !== 1 ? 's' : ''}` },
    { icon: 'git-branch', text: `v${appVersion()} · DB v${schemaVersionFor(mode)}` },
  ];
  // A stat with an icon measures icon 14 + flex gap 4 + the template's
  // literal space before the label (kept between flex items; a leading
  // space on an icon-less first stat is trimmed by the container).
  const statW = s => (s.icon ? 21.3 : 0) + textWidth(s.text, 12, 400);
  const statsW = allStats.reduce((a, s) => a + statW(s), 0) + 16 * (allStats.length - 1);
  let sx = 14;
  for (const s of allStats) {
    if (s.icon) { out.push(iconSvg(s.icon, 14, LC[s.icon], sx, statY + 1)); sx += 21.3; }
    out.push(textEl(sx, baseline(statY, 16, 12), s.text, { size: 12, fill: T.muted }));
    sx += textWidth(s.text, 12, 400) + 16;
  }
  // Backend badge (right) and the updated label, spread space-between.
  const badgeLabel = FOOTER_LABELS[mode];
  const labelW = textWidth(badgeLabel, 11.2, 400) + badgeLabel.length * 0.224;
  const badgeW = 14 + 5 + labelW + (mode === 'gdrive' ? 9.5 : 0);
  const badgeX = W - 14 - badgeW;
  const updText = 'Updated just now';
  const updW = textWidth(updText, 12, 400);
  const gapEach = (W - 28 - (statsW + updW + badgeW)) / 2;
  out.push(textEl(14 + statsW + gapEach, baseline(statY, 16, 12), updText, { size: 12, fill: T.muted }));
  paintBackendLogo(out, mode, badgeX, rowY + 9);
  out.push(textEl(badgeX + 19, baseline(rowY + 8, 16, 11.2), badgeLabel, { size: 11.2, fill: T.muted, spacing: 0.224 }));
  if (mode === 'gdrive') {
    const ax = badgeX + 19 + labelW + 2.5, ay = rowY + 12.5;
    out.push(`<path d="M ${r1(ax)} ${r1(ay + 6)} L ${r1(ax + 6)} ${r1(ay)} M ${r1(ax + 1.8)} ${r1(ay)} H ${r1(ax + 6)} V ${r1(ay + 4.2)}" stroke="${T.muted}" stroke-width="1.1" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`);
  }
  // Row 2 — identity.
  const idY = y + 34;
  const linkY = idY + 6;
  let lx = 14;
  FOOTER_LINKS.forEach((l, i) => {
    if (i > 0) {
      lx += 8;
      out.push(textEl(lx, baseline(linkY, 16, 11.2), '·', { size: 11.2, fill: T.muted, opacity: 0.4 }));
      lx += textWidth('·', 11.2, 400) + 8;
    }
    out.push(iconSvg(l.icon, 13, T.muted, lx, linkY + 1.5));
    const labelX = lx + 13 + textWidth(' ', 12, 400);
    out.push(textEl(labelX, baseline(linkY, 16, 12), l.label, { size: 12, fill: T.muted }));
    lx = labelX + textWidth(l.label, 12, 400);
  });
  const copy = `© ${yr} DeLaClaw`;
  out.push(textEl(W - 14, baseline(linkY, 16, 12), copy, { size: 12, fill: T.muted, anchor: 'end' }));
  return FOOTER_H;
}

// The phone footer (<= 480px): both rows turn into left-aligned
// columns. Tech row (padding 8px 10px, 6px gaps): the stats wrap
// (10px gaps, 16px lines), then "Updated just now", then the backend
// badge, each on its own line. Identity row (padding 4px 10px 8px):
// the links line, then the © line under it, also left-aligned.
function paintPhoneFooter(out, y, opts = {}) {
  const { stats = [], groups = 0, year } = opts;
  const T = THEME;
  const { mode, width: W } = viewOpts(opts);
  const LC = loadLucideColors();
  const yr = year ?? new Date().getFullYear();
  const totalH = footerHeight(opts);
  out.push(rect(0, y, W, totalH, T.surface));
  out.push(rect(0, y, W, 1, T.border));
  const allStats = [
    ...stats,
    { icon: 'hard-drive', text: FOOTER_STORAGE[mode] },
    { icon: 'users', text: `${groups} group${groups !== 1 ? 's' : ''}` },
    { icon: 'git-branch', text: `v${appVersion()} · DB v${schemaVersionFor(mode)}` },
  ];
  const statW = s => (s.icon ? 21.3 : 0) + textWidth(s.text, 12, 400);
  let sx = 10, sy = y + 1 + 8;
  for (const s of allStats) {
    const w = statW(s);
    if (sx > 10 && sx + w > W - 10) { sx = 10; sy += 26; }
    if (s.icon) { out.push(iconSvg(s.icon, 14, LC[s.icon], sx, sy + 1)); }
    out.push(textEl(sx + (s.icon ? 21.3 : 0), baseline(sy, 16, 12), s.text, { size: 12, fill: T.muted }));
    sx += w + 10;
  }
  sy += 16 + 6;
  out.push(textEl(10, baseline(sy, 16, 12), 'Updated just now', { size: 12, fill: T.muted }));
  sy += 16 + 6;
  const badgeLabel = FOOTER_LABELS[mode];
  const labelW = textWidth(badgeLabel, 11.2, 400) + badgeLabel.length * 0.224;
  paintBackendLogo(out, mode, 10, sy + 1);
  out.push(textEl(29, baseline(sy, 16, 11.2), badgeLabel, { size: 11.2, fill: T.muted, spacing: 0.224 }));
  if (mode === 'gdrive') {
    const ax = 29 + labelW + 2.5, ay = sy + 3.5;
    out.push(`<path d="M ${r1(ax)} ${r1(ay + 6)} L ${r1(ax + 6)} ${r1(ay)} M ${r1(ax + 1.8)} ${r1(ay)} H ${r1(ax + 6)} V ${r1(ay + 4.2)}" stroke="${T.muted}" stroke-width="1.1" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`);
  }
  const idY = y + totalH - 50;
  out.push(rect(0, idY, W, 1, compositeOver([212, 212, 216, 0.35], T.surface)));
  let lx = 10;
  const linkY = idY + 4;
  FOOTER_LINKS.forEach((l, i) => {
    if (i > 0) {
      lx += 6;
      out.push(textEl(lx, baseline(linkY, 16, 11.2), '·', { size: 11.2, fill: T.muted, opacity: 0.4 }));
      lx += textWidth('·', 11.2, 400) + 6;
    }
    out.push(iconSvg(l.icon, 13, T.muted, lx, linkY + 1.5));
    const labelX = lx + 13 + textWidth(' ', 12, 400);
    out.push(textEl(labelX, baseline(linkY, 16, 12), l.label, { size: 12, fill: T.muted }));
    lx = labelX + textWidth(l.label, 12, 400);
  });
  out.push(textEl(10, baseline(linkY + 22, 16, 12), `© ${yr} DeLaClaw`, { size: 12, fill: T.muted }));
  return totalH;
}

// ── Phone presentation ───────────────────────────────────────
// A standalone phone render is presented as a phone screen: the
// root's width/height drop to 90% (the viewBox — the drawing
// itself — is untouched) and the whole canvas is clipped to the
// iPhone corner profile, so it reads as a phone's on the page.
// A thin black bezel — the same corner profile inset by half
// its 3-unit stroke, so the full line lands inside the canvas —
// rings the screen on top of the clipped content, the device
// outline the clip alone doesn't draw.
// Composed renders (the tour's pages) opt out with frame:false.
const PHONE_FRAME_RADIUS = 60;
// The iPhone corner is not a circular arc: its curvature is
// continuous, ramping up through the corner's shoulders. The
// profile is Figma's corner smoothing at 0.6 — the model of
// iOS's continuous corner: each corner is a cubic Bézier
// shoulder, a reduced circular arc, and a second shoulder,
// parameterised by (a, b, c, d) derived from the radius.
// (figma-squircle's corner maths, worked out on the Figma blog.)
function phoneFramePath(W, H) {
  const r = PHONE_FRAME_RADIUS, s = 0.6;
  const maxP = Math.min(W, H) / 2;
  const sm = (1 + s) * r > maxP ? Math.max(0, Math.min(s, maxP / r - 1)) : s;
  const rr = Math.min(r, maxP);
  const p = Math.min((1 + sm) * rr, maxP);
  const arcMeasure = 90 * (1 - sm);
  const L = Math.sin(arcMeasure / 2 * Math.PI / 180) * rr * Math.SQRT2;
  const alpha = (90 - arcMeasure) / 2;
  const p3p4 = rr * Math.tan(alpha / 2 * Math.PI / 180);
  const beta = 45 * sm * Math.PI / 180;
  const c = p3p4 * Math.cos(beta);
  const d = c * Math.tan(beta);
  const b = Math.max(0, (p - L - c - d) / 3);
  const a = 2 * b;
  const f = v => Math.round(v * 100) / 100;
  // The four corners are the same (a..d) segments under the
  // rotations of a clockwise traversal: top-right enters along
  // +x and leaves along +y, and so on.
  const tr = [
    `c ${f(a)} 0 ${f(a + b)} 0 ${f(a + b + c)} ${f(d)}`,
    `a ${f(rr)} ${f(rr)} 0 0 1 ${f(L)} ${f(L)}`,
    `c ${f(d)} ${f(c)} ${f(d)} ${f(b + c)} ${f(d)} ${f(a + b + c)}`,
  ].join(' ');
  const br = [
    `c 0 ${f(a)} 0 ${f(a + b)} ${f(-d)} ${f(a + b + c)}`,
    `a ${f(rr)} ${f(rr)} 0 0 1 ${f(-L)} ${f(L)}`,
    `c ${f(-c)} ${f(d)} ${f(-(b + c))} ${f(d)} ${f(-(a + b + c))} ${f(d)}`,
  ].join(' ');
  const bl = [
    `c ${f(-a)} 0 ${f(-(a + b))} 0 ${f(-(a + b + c))} ${f(-d)}`,
    `a ${f(rr)} ${f(rr)} 0 0 1 ${f(-L)} ${f(-L)}`,
    `c ${f(-d)} ${f(-c)} ${f(-d)} ${f(-(b + c))} ${f(-d)} ${f(-(a + b + c))}`,
  ].join(' ');
  const tl = [
    `c 0 ${f(-a)} 0 ${f(-(a + b))} ${f(d)} ${f(-(a + b + c))}`,
    `a ${f(rr)} ${f(rr)} 0 0 1 ${f(L)} ${f(-L)}`,
    `c ${f(c)} ${f(-d)} ${f(b + c)} ${f(-d)} ${f(a + b + c)} ${f(-d)}`,
  ].join(' ');
  return `M ${f(p)} 0 L ${f(W - p)} 0 ${tr} L ${f(W)} ${f(H - p)} ${br} L ${f(p)} ${f(H)} ${bl} L 0 ${f(p)} ${tl} Z`;
}

// The status bar is 54 tall on the current Pro iPhones (the
// box the clock and glyphs live in; the safe area below it is
// the app's own lookout). The frame reserves those 54 units at the
// top: app content is translated below the bar, so the frame's
// corners crop the bar, never the app's top bar — and the
// framed total (app height + 54) is the screen height the
// ratio belongs to, so phone renders are generated 54 shorter
// than the screen they present as.
const STATUS_BAR_H = 54;
function statusBarSvg(W, topColor) {
  const T = THEME;
  // The strip takes the colour at the top of the app screen it
  // frames (the caller's topColor): the header surface on the
  // tab pages, the page background on the session screens,
  // whose top is the background itself.
  const parts = [rect(0, 0, W, STATUS_BAR_H, topColor)];
  // The iPhone 18 Pro front: no Dynamic Island — a single
  // punch-hole camera in the top-left corner, the clock beside
  // it, the glyphs on the right as before.
  parts.push(`<circle cx="34" cy="27" r="9" fill="#000000"/>`);
  parts.push(`<circle cx="34" cy="27" r="3.6" fill="#1c2733"/>`);
  // The 9:41 clock, beside the camera.
  parts.push(textEl(84, baseline(0, STATUS_BAR_H, 16.5), '9:41', { size: 16.5, weight: 600, fill: T.text, anchor: 'middle' }));
  // Signal bars (bottom-aligned), the wifi fan, the battery.
  [4.5, 6.5, 8.5, 10.5].forEach((bh, i) => {
    parts.push(rect(r1(303 + i * 4.6), r1(33 - bh), 3, bh, T.text, 'rx="1"'));
  });
  const wx = 336, wy = 32.5;
  for (const r of [10.5, 7, 3.8]) {
    const o = r * Math.SQRT1_2;
    parts.push(`<path d="M ${r1(wx - o)} ${r1(wy - o)} A ${r} ${r} 0 0 1 ${r1(wx + o)} ${r1(wy - o)}" fill="none" stroke="${T.text}" stroke-width="1.9" stroke-linecap="round"/>`);
  }
  parts.push(`<circle cx="${wx}" cy="${wy}" r="1.8" fill="${T.text}"/>`);
  parts.push(`<rect x="351" y="22" width="25" height="12" rx="3.5" fill="none" stroke="${T.text}" opacity="0.4"/>`);
  parts.push(`<rect x="352.5" y="23.5" width="19" height="9" rx="2" fill="${T.text}"/>`);
  parts.push(`<rect x="377.5" y="25" width="1.8" height="6" rx="0.9" fill="${T.text}" opacity="0.4"/>`);
  return parts.join('');
}

function phoneFrame(svg, topColor = THEME.surface) {
  const m = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
  if (!m) return svg;
  const W = Number(m[1]);
  const totalH = r1(Number(m[2]) + STATUS_BAR_H);
  const w = r1(W * 0.9), h = r1(totalH * 0.9);
  // The size change applies to the root tag only — the body's
  // own width/height attributes (clip rects, shapes) are the
  // drawing's, in viewBox units, and stay as they are.
  const openEnd = svg.indexOf('>') + 1;
  let root = svg.slice(0, openEnd);
  root = root.replace(/viewBox="0 0 [\d.]+ [\d.]+"/, `viewBox="0 0 ${m[1]} ${totalH}"`);
  if (/width="[\d.]+" height="[\d.]+"/.test(root)) root = root.replace(/width="[\d.]+" height="[\d.]+"/, `width="${w}" height="${h}"`);
  else root = root.replace(/(viewBox="[^"]*")/, `$1 width="${w}" height="${h}"`);
  const clip = `<defs><clipPath id="phoneFrameClip"><path d="${phoneFramePath(W, totalH)}"/></clipPath></defs><g clip-path="url(#phoneFrameClip)">`;
  const bezel = `<path d="${phoneFramePath(W - 3, totalH - 3)}" transform="translate(1.5 1.5)" fill="none" stroke="#000000" stroke-width="3"/>`;
  const close = svg.lastIndexOf('</svg>');
  return root + clip + `<g transform="translate(0 ${STATUS_BAR_H})">` + svg.slice(openEnd, close) + '</g>' + statusBarSvg(W, topColor) + '</g>' + bezel + svg.slice(close);
}

// ── Generator harness ────────────────────────────────────────
// The non-painting machinery every generator needs: evaluating
// the app's own pure modules under a frozen clock, the i18n
// tables, CLI parsing, and the app-code slices some replicas
// reuse. One copy here — the generators used to each carry
// their own, in two divergent variants for evalModule.

// Evaluate an app ES module with its imports stubbed by the
// given values: import lines are dropped, export prefixes are
// stripped, and every top-level declaration is returned.
// `file` is absolute or relative to the repo root.
function evalModule(file, imports) {
  const abs = path.isAbsolute(file) ? file : path.join(ROOT, file);
  let src = fs.readFileSync(abs, 'utf-8');
  src = src.replace(/^import[\s\S]*?;$/gm, '');
  src = src.replace(/^export\s+(?=(?:async\s+)?function|const|let|class)/gm, '');
  src = src.replace(/^export\s*\{[^}]*\};?\s*$/gm, '');
  const names = [...src.matchAll(/^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|^const\s+([A-Za-z_$][\w$]*)|^let\s+([A-Za-z_$][\w$]*)|^class\s+([A-Za-z_$][\w$]*)/gm)]
    .map(m => m[1] || m[2] || m[3] || m[4]);
  const keys = Object.keys(imports);
  const fn = new Function(...keys, `'use strict';\n${src}\nreturn { ${[...new Set(names)].join(', ')} };`);
  return fn(...keys.map(k => imports[k]));
}

// A Date subclass pinned at refMs: the frozen clock the app
// modules are evaluated under, so every replica renders the
// same frozen instant.
function makeFrozenDate(refMs) {
  return class FrozenDate extends Date {
    constructor(...args) { super(...(args.length ? args : [refMs])); }
    static now() { return refMs; }
  };
}

// The i18n tables (js/i18n.js): one nested object per language.
// The module touches localStorage/document at import time, so
// it is evaluated with stubs, like the app modules above.
function loadI18n() {
  let src = fs.readFileSync(path.join(ROOT, 'js', 'i18n.js'), 'utf-8');
  src = src.replace(/^import[^;]+;/gm, '');
  src = src.replace(/^export\s+(?=(?:async\s+)?function|const|let|class)/gm, '');
  src = src.replace(/^export\s*\{[^}]*\};?\s*$/gm, '');
  const names = [...src.matchAll(/^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|^const\s+([A-Za-z_$][\w$]*)|^let\s+([A-Za-z_$][\w$]*)/gm)]
    .map(mm => mm[1] || mm[2] || mm[3]);
  const fn = new Function('localStorage', 'document',
    `${src}\nreturn { ${[...new Set(names)].join(', ')} };`);
  return fn({ getItem: () => null, setItem: () => {}, removeItem: () => {} },
    { documentElement: {} }).T;
}

// Dotted-key lookup with English fallback; `who` names the
// caller in the missing-key error.
function i18nString(I18N, lang, key, who) {
  const dig = (obj) => key.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
  const v = dig(I18N[lang]);
  if (typeof v === 'string') return v;
  const en = dig(I18N.en);
  if (typeof en === 'string') return en;
  throw new Error(`${who}: i18n key ${key} missing`);
}

// The generators' CLI shape: --name value for valueFlags, bare
// --name for boolFlags; anything else fails. Returns a plain
// object keyed by flag name.
function parseCli(args, valueFlags, boolFlags, fail) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const name = a.startsWith('--') ? a.slice(2) : '';
    if (boolFlags.includes(name)) out[name] = true;
    else if (valueFlags.includes(name)) out[name] = args[++i];
    else fail('unknown argument ' + a);
  }
  return out;
}

// The app's own level-layout engine, sliced from
// js/sections-pure.js (the suite's pattern for pure blocks), so
// the replicas' spans are identical to the app's by construction.
function loadLayoutEngine(fail) {
  const src = fs.readFileSync(path.join(ROOT, 'js', 'sections-pure.js'), 'utf8');
  const start = src.indexOf('function createLayoutEngine()');
  if (start < 0) fail('createLayoutEngine not found in js/sections-pure.js');
  const fpAt = src.indexOf('export function footprintCols', start);
  if (fpAt < 0) fail('footprintCols export not found in js/sections-pure.js');
  // Brace-match from the footprintCols function to its end.
  let i = src.indexOf('{', fpAt), depth = 0, end = -1;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  if (end < 0) fail('unterminated footprintCols in js/sections-pure.js');
  const body = src.slice(start, end)
    .replace('export function layoutLevel', 'function layoutLevel')
    .replace('export function footprintCols', 'function footprintCols');
  return new Function(`'use strict';\n${body}\nreturn { layoutLevel, footprintCols };`)();
}

// Slice a `const NAME = [ ... ];` array literal out of source
// text, bracket-matching with string awareness.
function sliceArrayLiteral(src, marker, fromIdx, fail) {
  const at = src.indexOf(marker, fromIdx);
  if (at < 0) fail('marker not found: ' + marker);
  let i = src.indexOf('[', at);
  const start = i;
  let depth = 0, quote = null;
  for (; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
    } else if (c === "'" || c === '"' || c === '`') quote = c;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  fail('unterminated array literal at ' + marker);
}

// DEFAULT_CATEGORY_PALETTE + GENERAL_CATEGORY_COLOR, sliced
// from js/state.js (single source; the demo derivation assigns
// them).
function loadCategoryPalette(fail) {
  const src = fs.readFileSync(path.join(ROOT, 'js', 'state.js'), 'utf8');
  const at = src.indexOf('export const DEFAULT_CATEGORY_PALETTE = ');
  if (at < 0) fail('DEFAULT_CATEGORY_PALETTE not found in js/state.js');
  const lit = src.slice(src.indexOf('[', at), src.indexOf('];', at) + 1);
  const palette = new Function(`'use strict'; return (${lit});`)();
  const gAt = src.indexOf('export const GENERAL_CATEGORY_COLOR = ');
  if (gAt < 0) fail('GENERAL_CATEGORY_COLOR not found in js/state.js');
  const general = src.slice(src.indexOf("'", gAt) + 1, src.indexOf("'", src.indexOf("'", gAt) + 1));
  return { palette, general };
}

module.exports = {
  phoneFrame,
  evalModule, makeFrozenDate, loadI18n, i18nString, parseCli, loadLayoutEngine, loadCategoryPalette, sliceArrayLiteral,
  escXml, escAttr, isSafeUrl,
  hexToRgb, rgbToHex, mixSrgb, compositeOver, onColorFor,
  LIST_COLORS, listColorFor, oklchToHex,
  textWidth, wrapText,
  loadLucide, loadLucideColors, iconSvg, paintHeaderActions, stormLogoSvg, STORM_LOGO_INNER,
  r1, formatFileSize,
  THEME, TAB_DEFS, CHROME, FONT_SUBSET, FONT_WOFF2_B64, fontFaceCss,
  textEl, baseline, roundRectPath, rect, pathEl,
  PRIVACY_MASK, PRIVACY_EYE_W, loadPrivacyPure, makePrivacy,
  privacyMaskWidth, paintPrivacyMask, paintPrivacyEye, paintMaskedLabel, maskedLabelWidth,
  CAL_CHIP_ARROW_W, CAL_CHIP_GAP, calChipLeadWidth, calChipLeadReservedWidth, calChipTrailingReservedWidth, paintCalChipArrow, paintCalChipLead, calChipTitleBoxWidth,
  paintBackground, paintChromeShell, paintFooter, FOOTER_H, viewOpts, backendLogoSvg,
  PHONE_MAX_W, chromeHeights, footerHeight,
  scrollClipDef, scrollAnimEl, scrollCycleDuration,
};
