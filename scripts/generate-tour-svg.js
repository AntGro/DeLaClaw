#!/usr/bin/env node
// Guided-tour SVG generator — composes the page replicas into one
// animated SVG driven by a scripted action list (JSON):
//
//   { "mode": "gdrive", "width": 1440, "height": 900,
//     "actions": [
//       { "action": "navigate", "view": "today", "wait": 4 },
//       { "action": "scroll" },
//       { "action": "navigate", "view": "lists", "wait": 4 } ] }
//
// Actions:
//   navigate — switch to `view` (one of the six pages) and hold it
//              for `wait` seconds (default 4).
//   scroll   — scroll the current view (or `view` when given) from
//              the top to the footer and back; `wait` defaults to
//              one full scroll cycle for that page. A page no
//              taller than the viewport just holds for `wait`
//              (default 4).
//
// Everything runs on one master SMIL timeline whose length is the
// sum of the waits: each step's page is a group with a discrete
// visibility animation, and a scroll step's motion is re-timed
// into its own window via the kit's scrollWindow option, so the
// scroll starts at the top when the step appears. Element ids are
// namespaced per step and the embedded font is kept once. SMIL
// only — no script, so the tour animates wherever the SVG is
// shown as an image.
//
// Usage:
//   node scripts/generate-tour-svg.js
//   node scripts/generate-tour-svg.js --script scripts/data/tour-svg.json --out /tmp/x.svg
'use strict';

const fs = require('fs');
const path = require('path');
const { scrollCycleDuration, parseCli, phoneFrame, PHONE_MAX_W } = require('./svg-kit.js');

const ROOT = path.join(__dirname, '..');

const VIEWS = {
  lists:    { gen: () => require('./generate-lists-svg.js'),    render: (g, d, o) => g.renderListsSvg(d, o),    extract: g => g.extractDemoLists() },
  todos:    { gen: () => require('./generate-todos-svg.js'),    render: (g, d, o) => g.renderTodosSvg(d, o),    extract: g => g.extractDemoTodos() },
  habits:   { gen: () => require('./generate-habits-svg.js'),   render: (g, d, o) => g.renderHabitsSvg(d, o),   extract: g => g.extractDemoHabits() },
  today:    { gen: () => require('./generate-today-svg.js'),    render: (g, d, o) => g.renderTodaySvg(d, o),    extract: g => g.extractDemoToday() },
  calendar: { gen: () => require('./generate-calendar-svg.js'), render: (g, d, o) => g.renderCalendarSvg(d, o), extract: g => g.extractDemoCalendar() },
  memory:   { gen: () => require('./generate-memory-svg.js'),   render: (g, d, o) => g.renderMemorySvg(d, o),   extract: g => g.extractDemoMemory() },
};

const fmt = v => String(Math.round(v * 10000) / 10000);
const r1 = v => Math.round(v * 10) / 10;

function fail(msg) { throw new Error('generate-tour-svg: ' + msg); }

// The demo dataset is the tour's data source (the canonical
// renders use it too); each view is extracted and rendered once.
function pageRenderer(view) {
  const v = VIEWS[view];
  const gen = v.gen();
  const data = v.extract(gen);
  return opts => v.render(gen, data, opts);
}

function buildTourSvg(script) {
  if (!script || !Array.isArray(script.actions) || script.actions.length === 0) {
    fail('the script needs a non-empty "actions" list');
  }
  const mode = script.mode || 'gdrive';
  if (!['demo', 'gdrive', 'local'].includes(mode)) fail('unknown mode ' + mode);
  const width = script.width || 1440;
  const height = script.height || 900;
  if (!(width > 0) || !(height > 0)) fail('width and height must be positive');
  // The pages are composed into the tour's own canvas, so they
  // render without their standalone phone frame; the tour takes
  // the frame itself at phone widths.
  const baseOpts = { mode, width, height, frame: false };

  const renderers = {};
  const pageTravel = view => {
    if (!renderers[view]) renderers[view] = pageRenderer(view);
    const svg = renderers[view](baseOpts);
    const h = Number(svg.match(/viewBox="0 0 [\d.]+ ([\d.]+)"/)[1]);
    return { svg, travel: r1(h - height) };
  };

  // Pass 1: resolve the steps and their durations.
  const steps = [];
  let current = null;
  for (const a of script.actions) {
    if (!a || typeof a !== 'object') fail('each action must be an object');
    if (a.wait !== undefined && !(Number(a.wait) > 0)) fail('wait must be a positive number of seconds');
    if (a.action === 'navigate') {
      if (!VIEWS[a.view]) fail('navigate: unknown view ' + JSON.stringify(a.view));
      current = a.view;
      steps.push({ view: a.view, scroll: false, dur: a.wait ?? 4 });
    } else if (a.action === 'scroll') {
      const view = a.view || current;
      if (!view) fail('scroll: no current view — navigate first or name a view');
      if (!VIEWS[view]) fail('scroll: unknown view ' + JSON.stringify(view));
      current = view;
      const { travel } = pageTravel(view);
      const dur = a.wait ?? (travel > 0 ? r1(scrollCycleDuration(travel)) : 4);
      steps.push({ view, scroll: travel > 0, dur });
    } else {
      fail('unknown action ' + JSON.stringify(a.action));
    }
  }
  const total = r1(steps.reduce((s, x) => s + x.dur, 0));

  // Pass 2: render each step on the master timeline and assemble.
  let t = 0;
  const groups = steps.map((s, i) => {
    const startFrac = t / total, endFrac = (t + s.dur) / total;
    t += s.dur;
    const render = renderers[s.view] || (renderers[s.view] = pageRenderer(s.view));
    let svg = s.scroll
      ? render({ ...baseOpts, scroll: true, scrollWindow: { durS: total, startFrac, endFrac } })
      : pageTravel(s.view).svg;
    let inner = svg.slice(svg.indexOf('>') + 1, svg.lastIndexOf('</svg>'));
    inner = inner.replace(/<title>[\s\S]*?<\/title>/, '').replace(/<desc>[\s\S]*?<\/desc>/, '');
    if (i > 0) inner = inner.replace(/<style>[\s\S]*?<\/style>/, '');
    inner = inner
      .replace(/id="([^"]+)"/g, `id="seg${i}-$1"`)
      .replace(/url\(#([^)]+)\)/g, `url(#seg${i}-$1)`)
      .replace(/href="#([^"]+)"/g, `href="#seg${i}-$1"`);
    const vp = startFrac === 0 ? [[0, 'visible'], [endFrac, 'hidden']]
      : endFrac === 1 ? [[0, 'hidden'], [startFrac, 'visible']]
      : [[0, 'hidden'], [startFrac, 'visible'], [endFrac, 'hidden']];
    const vis = `<animate attributeName="visibility" calcMode="discrete" values="${vp.map(p => p[1]).join('; ')}" keyTimes="${vp.map(p => fmt(p[0])).join('; ')}" dur="${fmt(total)}s" repeatCount="indefinite"/>`;
    return `<g>${vis}${inner}</g>`;
  });

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="'DM Sans',sans-serif">`,
    `<title>DeLaClaw — guided tour</title>`,
    `<defs><clipPath id="tourClip"><rect x="0" y="0" width="${width}" height="${height}"/></clipPath></defs>`,
    `<g clip-path="url(#tourClip)">`,
    ...groups,
    `</g>`,
    `</svg>`,
    '',
  ].join('\n');
  return width <= PHONE_MAX_W ? phoneFrame(svg) : svg;
}

function main() {
  const cli = parseCli(process.argv.slice(2), ['script', 'out'], [],
    m => { console.error(m); process.exit(1); });
  const scriptPath = cli.script ?? path.join(__dirname, 'data', 'tour-svg.json');
  const outPath = cli.out ?? path.join(ROOT, 'screenshots', 'tour.svg');
  const script = JSON.parse(fs.readFileSync(scriptPath, 'utf-8'));
  fs.writeFileSync(outPath, buildTourSvg(script));
  console.log(`generate-tour-svg: wrote ${outPath} (${fs.statSync(outPath).size} bytes)`);
}

if (require.main === module) main();

module.exports = { buildTourSvg };
