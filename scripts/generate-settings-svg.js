#!/usr/bin/env node
// generate-settings-svg.js — renders screenshots/settings.svg, an SVG
// replica of the DeLaClaw Settings modal as it opens in demo mode
// (PLAN-tabs-svg.md §7), generated from the app's own constants:
// ALL_TABS is sliced from js/state.js and the labels from the i18n
// tables in js/i18n.js, so the replica tracks the app instead of a
// hand-copied snapshot.
//
// Scope: the modal over the app — the demo banner (z-index 9999,
// above the overlay) stays bright; the page behind is the chrome
// shell under the overlay's 50% black dim (the backdrop blur is not
// reproduced). The General and Data panes are static markup and are
// painted in full; Stats (lazy usage data), Agents (gated) and
// Account (per-user data) render nav entries only.
//
// Usage:
//   node scripts/generate-settings-svg.js [--dataset showcase]
//                                           [--out screenshots/settings.svg]

'use strict';

const fs = require('fs');
const path = require('path');
const {
  THEME: T, escXml, r1, rect, pathEl, textEl, iconSvg, wrapText,
  textWidth, baseline, mixSrgb, paintChromeShell, loadLucideColors, backendLogoSvg,
  FONT_SUBSET, FONT_WOFF2_B64, viewOpts, chromeHeights,
  loadI18n, i18nString, parseCli, fontFaceCss, phoneFrame, PHONE_MAX_W,
} = require('./svg-kit.js');
const LC = loadLucideColors();
// The app's lucideIcon(name, size) with no explicit colour: the
// LUCIDE_COLORS entry when one exists, else currentColor — resolved
// here to the colour the element inherits at that spot.
const iconColor = (name, inherited) => LC[name] || inherited;

const REPO = path.join(__dirname, '..');

// ── App data, sliced from the sources ───────────────────────────────

// ALL_TABS (js/state.js): key, icon, colour and label key per tab.
const ALL_TABS = (() => {
  const src = fs.readFileSync(path.join(REPO, 'js', 'state.js'), 'utf-8');
  const m = src.match(/const ALL_TABS = (\[[\s\S]*?\]);/);
  if (!m) throw new Error('generate-settings-svg: ALL_TABS not found in js/state.js');
  return new Function(`return ${m[1]};`)();
})();

// The i18n tables (js/i18n.js): one nested object per language.
const I18N = loadI18n();

function S(lang, key) { return i18nString(I18N, lang, key, 'generate-settings-svg'); }

// ── Geometry (measured on the live demo page, DM Sans) ──────────────

// The canvas is the screen (default 1440×900, a 15-inch screen);
// the modal is fixed-size and centred, so the painters below keep
// their 1280×800 coordinates and the render translates the modal
// group by the centring delta. Set by renderSettingsSvg.
let W = 1440, H = 900;
const MODAL = { x: 230, y: 100, w: 820, h: 600, radius: 14 };
const SET = { bg: '#ffffff', sidebar: '#f7f7f9', control: '#f1f2f5' };
const G = {
  navBtnH: 40, navStride: 41, navTop: 161,
  contentX: 451, contentW: 568,
  h3Top: 127, h3H: 24,
  groupLabelH: 17.1, groupLabelMb: 8, hintLh: 20.42, hintMb: 10, groupMb: 20,
  tabItemH: 36, tabStride: 38,
  langBtnH: 38, toggleRowH: 42, dataBtnH: 42,
  labelSize: 13.12, hintSize: 14.08, rowLabel: 15.04, btnLabel: 14.72,
};

// ── Data ────────────────────────────────────────────────────────────

const PANES = ['general', 'data'];
const NAV_DEFS = [
  { pane: 'general', icon: 'settings', labelKey: 'menu.settings_general' },
  { pane: 'calendar', icon: 'calendar', labelKey: 'cal_sync.nav', calendar: true },
  { pane: 'data', icon: 'hard-drive', labelKey: 'menu.settings_data' },
  { pane: 'stats', icon: 'bar-chart-3', labelKey: 'menu.settings_stats' },
  { pane: 'agents', icon: 'bot', labelKey: 'agents.nav' },
  { pane: 'account', icon: 'user', labelKey: 'account.nav' },
];
const LANGS = [['en', 'English'], ['fr', 'Français'], ['es', 'Español']];

function normalizeData(input) {
  if (!input || typeof input !== 'object') throw new Error('generate-settings-svg: input must be an object');
  const pane = input.pane === undefined ? 'general' : input.pane;
  if (!PANES.includes(pane)) throw new Error(`generate-settings-svg: unsupported pane ${JSON.stringify(pane)} (painted panes: ${PANES.join(', ')})`);
  const language = input.language === undefined ? 'en' : input.language;
  if (!LANGS.some(([c]) => c === language)) throw new Error(`generate-settings-svg: unknown language ${JSON.stringify(language)}`);
  const tabsIn = input.tabs === undefined
    ? ALL_TABS.map(t => ({ key: t.key, visible: true }))
    : input.tabs;
  if (!Array.isArray(tabsIn)) throw new Error('generate-settings-svg: tabs must be an array');
  const seen = new Set();
  const tabs = tabsIn.map(t => {
    if (!t || typeof t.key !== 'string') throw new Error('generate-settings-svg: every tab needs a key');
    if (!ALL_TABS.some(a => a.key === t.key)) throw new Error(`generate-settings-svg: unknown tab key ${JSON.stringify(t.key)}`);
    if (seen.has(t.key)) throw new Error(`generate-settings-svg: duplicate tab key ${JSON.stringify(t.key)}`);
    seen.add(t.key);
    return { key: t.key, visible: t.visible !== false };
  });
  return {
    pane, language,
    dark: input.dark === true,
    calendarNav: input.calendarNav !== false,
    driveExport: input.driveExport !== false,
    tabs,
  };
}

function buildModel(input) {
  const data = normalizeData(input);
  const lang = data.language;
  const nav = NAV_DEFS
    .filter(n => !n.calendar || data.calendarNav)
    .map(n => ({ ...n, label: S(lang, n.labelKey), active: n.pane === data.pane }));
  const tabRows = data.tabs.map(t => {
    const def = ALL_TABS.find(a => a.key === t.key);
    return { ...def, visible: t.key === 'welcome' ? true : t.visible, locked: t.key === 'welcome', label: S(lang, def.labelKey) };
  });
  return { data, nav, tabRows };
}

// ── Painting ────────────────────────────────────────────────────────

function paintToggle(out, x, y, checked) {
  out.push(pathEl(roundRect(x, y, 36, 20, 10), checked ? T.accent : T.border));
  out.push(`<circle cx="${r1(x + (checked ? 26 : 10))}" cy="${r1(y + 10)}" r="8" fill="#ffffff"/>`);
}
function roundRect(x, y, w, h, r) {
  return `M ${r1(x + r)} ${r1(y)} H ${r1(x + w - r)} A ${r} ${r} 0 0 1 ${r1(x + w)} ${r1(y + r)} V ${r1(y + h - r)} A ${r} ${r} 0 0 1 ${r1(x + w - r)} ${r1(y + h)} H ${r1(x + r)} A ${r} ${r} 0 0 1 ${r1(x)} ${r1(y + h - r)} V ${r1(y + r)} A ${r} ${r} 0 0 1 ${r1(x + r)} ${r1(y)} Z`;
}

function paintSidebar(out, model) {
  const { data, nav } = model;
  const x = MODAL.x, y = MODAL.y;
  out.push(`<clipPath id="settings-clip"><path d="${roundRect(x, y, MODAL.w, MODAL.h, MODAL.radius)}"/></clipPath>`);
  out.push(`<g clip-path="url(#settings-clip)">`);
  out.push(rect(x, y, 190, MODAL.h, SET.sidebar));
  out.push(rect(x + 190, y, MODAL.w - 190, MODAL.h, SET.bg));
  out.push(`</g>`);
  out.push(pathEl(roundRect(x, y, MODAL.w, MODAL.h, MODAL.radius), 'none', `stroke="${T.border}"`));
  // Sidebar right border.
  out.push(rect(x + 190, y + 1, 1, MODAL.h - 2, T.border));
  out.push(textEl(x + 18, baseline(y + 21, 24, 17.92), S(data.language, 'menu.settings_title'), { size: 17.92, weight: 650, fill: T.text }));
  nav.forEach((n, i) => {
    const by = G.navTop + i * G.navStride;
    if (n.active) {
      out.push(rect(x + 1, by, 189, G.navBtnH, mixSrgb(T.accent, SET.sidebar, 12)));
      out.push(rect(x, by, 3, G.navBtnH, T.accent));
    }
    out.push(iconSvg(n.icon, 16, iconColor(n.icon, n.active ? T.accent : T.muted), x + 21, by + 12));
    out.push(textEl(x + 46, baseline(by, G.navBtnH, G.rowLabel), n.label,
      { size: G.rowLabel, weight: n.active ? 650 : 500, fill: n.active ? T.accent : T.muted }));
  });
  // Close button (x icon, muted).
  out.push(iconSvg('x', 18, T.muted, x + MODAL.w - 39, y + 19));
}

// Phone modal (<= 540px): the sidebar becomes a 92px top block —
// title row, then a horizontal nav row whose active button carries
// a 3px accent underline; the row scrolls in the app, the replica
// shows its start, clipped to the container.
function paintPhoneSidebar(out, model) {
  const { data, nav } = model;
  const x = MODAL.x, y = MODAL.y;
  out.push(`<clipPath id="settings-clip"><path d="${roundRect(x, y, MODAL.w, MODAL.h, MODAL.radius)}"/></clipPath>`);
  out.push(`<g clip-path="url(#settings-clip)">`);
  out.push(rect(x, y, MODAL.w, 92, SET.sidebar));
  out.push(rect(x, y + 92, MODAL.w, MODAL.h - 92, SET.bg));
  out.push(`</g>`);
  out.push(pathEl(roundRect(x, y, MODAL.w, MODAL.h, MODAL.radius), 'none', `stroke="${T.border}"`));
  out.push(rect(x, y + 92, MODAL.w, 1, T.border));
  out.push(textEl(x + 18, baseline(y + 21, 24, 17.92), S(data.language, 'menu.settings_title'), { size: 17.92, weight: 650, fill: T.text }));
  out.push(iconSvg('x', 18, T.muted, x + MODAL.w - 39, y + 19));
  let bx = x + 12;
  const by = y + 53;
  for (const n of nav) {
    const w = 46 + textWidth(n.label, G.rowLabel, n.active ? 650 : 500);
    if (n.active) out.push(rect(bx, by, w, 39, mixSrgb(T.accent, SET.sidebar, 12)));
    out.push(iconSvg(n.icon, 16, iconColor(n.icon, n.active ? T.accent : T.muted), bx + 12, by + 11.5));
    out.push(textEl(bx + 34, baseline(by, 39, G.rowLabel), n.label,
      { size: G.rowLabel, weight: n.active ? 650 : 500, fill: n.active ? T.accent : T.muted }));
    if (n.active) out.push(rect(bx, by + 36, w, 3, T.accent));
    bx += w + 4;
  }
}

function groupLabel(out, x, y, text) {
  out.push(textEl(x, baseline(y, G.groupLabelH, G.labelSize), text.toUpperCase(),
    { size: G.labelSize, weight: 650, fill: T.muted, spacing: 0.72 }));
  return y + G.groupLabelH + G.groupLabelMb;
}
function hintBlock(out, x, y, text) {
  const lines = wrapText(text, G.contentW, G.hintSize, 400);
  lines.forEach((ln, i) => out.push(textEl(x, baseline(y + i * G.hintLh, G.hintLh, G.hintSize), ln, { size: G.hintSize, fill: T.muted })));
  return y + lines.length * G.hintLh + G.hintMb;
}

function paintGeneral(out, model) {
  const { data, tabRows } = model;
  const lang = data.language;
  const x = G.contentX;
  let y = G.h3Top + G.h3H + 20;
  out.push(textEl(x, baseline(G.h3Top, G.h3H, 17.92), S(lang, 'menu.settings_general'), { size: 17.92, weight: 650, fill: T.text }));
  // Tabs group.
  y = groupLabel(out, x, y, S(lang, 'menu.settings_tabs'));
  y = hintBlock(out, x, y, S(lang, 'menu.settings_tabs_hint'));
  tabRows.forEach((t, i) => {
    const iy = y + i * G.tabStride;
    const inner = [];
    if (!t.locked) inner.push(iconSvg('grip-vertical', 14, T.muted, x + 10, iy + 11));
    inner.push(iconSvg(t.icon, 18, t.color, x + 35, iy + 9));
    inner.push(textEl(x + 64, baseline(iy + 8, 20, G.rowLabel), t.label, { size: G.rowLabel, weight: 550, fill: T.text }));
    paintToggle(inner, x + G.contentW - 46, iy + 8, t.visible);
    out.push(t.locked ? `<g opacity="0.55">${inner.join('')}</g>` : inner.join(''));
  });
  y += tabRows.length * G.tabStride - 2 + G.groupMb;
  // Language group.
  y = groupLabel(out, x, y, S(lang, 'menu.settings_language'));
  let bx = x;
  for (const [code, label] of LANGS) {
    const active = code === lang;
    const w = NARROW ? (G.contentW - 12) / 3 : textWidth(label, G.btnLabel, active ? 650 : 550) + 36;
    out.push(pathEl(roundRect(bx, y, w, G.langBtnH, 8),
      active ? mixSrgb(T.accent, SET.control, 14) : SET.control,
      `stroke="${active ? T.accent : T.border}"`));
    if (NARROW) out.push(textEl(bx + w / 2, baseline(y, G.langBtnH, G.btnLabel), label,
      { size: G.btnLabel, weight: active ? 650 : 550, fill: active ? T.accent : T.text, anchor: 'middle' }));
    else out.push(textEl(bx + 18, baseline(y, G.langBtnH, G.btnLabel), label,
      { size: G.btnLabel, weight: active ? 650 : 550, fill: active ? T.accent : T.text }));
    bx += w + 6;
  }
  y += G.langBtnH + G.groupMb;
  // Display group.
  y = groupLabel(out, x, y, S(lang, 'menu.settings_display'));
  out.push(iconSvg('moon', 16, iconColor('moon', T.muted), x + 14, y + 13));
  out.push(textEl(x + 42, baseline(y, G.toggleRowH, G.rowLabel), S(lang, 'menu.toggle_theme'), { size: G.rowLabel, weight: 550, fill: T.text }));
  paintToggle(out, x + G.contentW - 48, y + 11, data.dark);
  y += G.toggleRowH + G.groupMb;
  // Biometric gate group (off, as shipped; the pane scrolls, so the
  // modal clip shows its top exactly as the app does).
  y = groupLabel(out, x, y, S(lang, 'privacy.gate_title'));
  y = hintBlock(out, x, y, S(lang, 'privacy.gate_hint'));
  dataButtonRow(out, x, y, [{ icon: 'lock', label: S(lang, 'privacy.gate_enable') }]);
}

function driveGlyph(out, x, y) {
  // The site's own Drive artwork, lifted by the kit from
  // icons/brand/googledrive.svg — the same file the app loads.
  out.push(backendLogoSvg('gdrive', x, y, 16));
}

function dataButtonRow(out, x, y, buttons) {
  let bx = x;
  let rowY = y;
  for (const b of buttons) {
    const w = 62 + textWidth(b.label, G.btnLabel, 550);
    if (bx > x && bx + w > x + G.contentW) { bx = x; rowY += G.dataBtnH; }
    out.push(pathEl(roundRect(bx, rowY, w, G.dataBtnH, 9), SET.control, `stroke="${T.border}"`));
    if (b.drive) driveGlyph(out, bx + 18, rowY + 13);
    else out.push(iconSvg(b.icon, 16, iconColor(b.icon, T.text), bx + 18, rowY + 13));
    out.push(textEl(bx + 42, baseline(rowY, G.dataBtnH, G.btnLabel), b.label, { size: G.btnLabel, weight: 550, fill: T.text }));
    bx += w + 4.2;
  }
  return rowY + G.dataBtnH;
}

function paintData(out, model) {
  const { data } = model;
  const lang = data.language;
  const x = G.contentX;
  let y = G.h3Top + G.h3H + 20;
  out.push(textEl(x, baseline(G.h3Top, G.h3H, 17.92), S(lang, 'menu.settings_data'), { size: 17.92, weight: 650, fill: T.text }));
  y = groupLabel(out, x, y, S(lang, 'menu.settings_backup'));
  y = hintBlock(out, x, y, S(lang, 'menu.settings_backup_hint'));
  const backupBtns = [
    { icon: 'download', label: S(lang, 'menu.settings_export_btn') },
    ...(data.driveExport ? [{ drive: true, label: S(lang, 'menu.settings_drive_export_btn') }] : []),
    { icon: 'copy', label: S(lang, 'menu.settings_copy_backup_btn') },
  ];
  y = dataButtonRow(out, x, y, backupBtns) + G.groupMb;
  y = groupLabel(out, x, y, S(lang, 'menu.settings_restore'));
  y = hintBlock(out, x, y, S(lang, 'menu.settings_restore_hint'));
  dataButtonRow(out, x, y, [
    { icon: 'upload', label: S(lang, 'menu.settings_import_btn') },
    { icon: 'clipboard-list', label: S(lang, 'menu.settings_paste_backup_btn') },
  ]);
}

let NARROW = false;
function renderSettingsSvg(input, opts = {}) {
  const { mode, width } = viewOpts(opts);
  W = width;
  H = opts.height || 900;
  NARROW = width <= 540;
  const model = buildModel(input);
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" font-family="${escXml(T.font)}">`);
  out.push(`<style>${fontFaceCss()}</style>`);
  // Backdrop: the app chrome under the overlay's dim (the demo
  // banner sits above the overlay and stays bright).
  paintChromeShell(out, 'welcome', () => {}, { mode, width });
  const dimY = chromeHeights({ mode, width }).bannerH;
  out.push(rect(0, dimY, W, H - dimY, '#000000', 'opacity="0.5"'));
  if (NARROW) {
    // Phone modal: 92vw wide, centred; content inset 16px under
    // the 92px top block, clipped at the modal's rounded rect (the
    // pane scrolls in the app; the replica shows its top).
    MODAL.w = r1(W * 0.92);
    MODAL.x = r1((W - MODAL.w) / 2);
    MODAL.y = r1((H - 600) / 2);
    MODAL.h = 600;
    G.contentX = MODAL.x + 16;
    G.contentW = MODAL.w - 32;
    G.h3Top = MODAL.y + 92 + 18;
    paintPhoneSidebar(out, model);
    out.push(`<g clip-path="url(#settings-clip)">`);
    if (model.data.pane === 'general') paintGeneral(out, model);
    else paintData(out, model);
    out.push('</g>');
    out.push('</svg>');
    const svg = out.join('\n');
    return width <= PHONE_MAX_W ? phoneFrame(svg) : svg;
  }
  // Restore the 1280x800 base geometry (a narrow render in the
  // same process may have overwritten it).
  MODAL.x = 230; MODAL.y = 100; MODAL.w = 820; MODAL.h = 600;
  G.contentX = 451; G.contentW = 568; G.h3Top = 127;
  const dx = (W - 1280) / 2, dy = (H - 800) / 2;
  if (dx || dy) out.push(`<g transform="translate(${r1(dx)} ${r1(dy)})">`);
  paintSidebar(out, model);
  if (model.data.pane === 'general') paintGeneral(out, model);
  else paintData(out, model);
  if (dx || dy) out.push('</g>');
  out.push('</svg>');
  const svg = out.join('\n');
  return width <= PHONE_MAX_W ? phoneFrame(svg) : svg;
}

// The canonical render: the modal as it opens in gdrive mode (the
// default) — General pane, English, light theme, every tab visible,
// Calendar nav shown (Drive/Demo backends), Drive export offered.
function extractDemoSettings() {
  return { pane: 'general', language: 'en', dark: false, calendarNav: true, driveExport: true, tabs: ALL_TABS.map(t => ({ key: t.key, visible: true })) };
}

module.exports = { renderSettingsSvg, extractDemoSettings, normalizeData, buildModel, ALL_TABS, FONT_SUBSET, FONT_WOFF2_B64 };

if (require.main === module) {
  const cli = parseCli(process.argv.slice(2), ['dataset', 'out', 'mode', 'width', 'height'], [],
    m => { console.error(m); process.exit(1); });
  const dataset = cli.dataset ?? 'generic';
  const outPath = cli.out ?? path.join(__dirname, '..', 'screenshots', 'settings.svg');
  const mode = cli.mode ?? 'gdrive';
  const width = cli.width !== undefined ? Number(cli.width) : 1440;
  const height = cli.height !== undefined ? Number(cli.height) : 900;
  if (!['demo', 'gdrive', 'local'].includes(mode)) { console.error('unknown mode ' + mode); process.exit(1); }
  if (!(width > 0) || !(height > 0)) { console.error('width and height must be positive'); process.exit(1); }
  const data = dataset === 'showcase'
    ? JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'settings-svg-showcase.json'), 'utf-8'))
    : extractDemoSettings();
  // Mode-driven chrome differences in the app: the Calendar settings
  // nav exists on Drive/Demo backends only, and the Drive export
  // button is offered in Drive mode only.
  if (dataset !== 'showcase' && mode === 'local') { data.calendarNav = false; data.driveExport = false; }
  if (dataset !== 'showcase' && mode === 'demo') { data.driveExport = false; }
  fs.writeFileSync(outPath, renderSettingsSvg(data, { mode, width, height }));
  console.log(`generate-settings-svg: wrote ${outPath} (${fs.statSync(outPath).size} bytes)`);
}
