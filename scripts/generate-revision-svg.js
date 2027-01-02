#!/usr/bin/env node
// generate-revision-svg.js — renders screenshots/revision.svg, an SVG
// replica of the DeLaClaw Memory revision mode: the flashcard
// practice session (js/flashcards.js showNextCard), shown on its
// first card, flipped — the answer face with the four FSRS rating
// buttons, the state one tap into every session (PLAN-tabs-svg.md §7).
//
// The demo session is derived from the demo seed under the frozen
// clock with the app's own selection rules (startPractice +
// selectSessionCards): the due pool across all decks, failed
// (relearning) cards first, then overdue stalest-first; new cards
// wait while anything is due. The app shuffles inside each group —
// the replica presents the first card of the first group in pool
// order, its deterministic stand-in.
//
// Usage:
//   node scripts/generate-revision-svg.js [--dataset showcase]
//                                          [--out screenshots/revision.svg]

'use strict';

const fs = require('fs');
const path = require('path');
const {
  THEME: T, escXml, r1, rect, pathEl, textEl, wrapText,
  textWidth, baseline, mixSrgb, compositeOver, stormLogoSvg,
  FONT_SUBSET, FONT_WOFF2_B64,
  evalModule, makeFrozenDate, loadI18n, i18nString, parseCli, fontFaceCss, phoneFrame,
} = require('./svg-kit.js');

const REPO = path.join(__dirname, '..');

// ── Pure-module evaluation: the kit's evalModule ───────────────────

const REFERENCE_DATE = new Date('2026-12-07T12:00:00.000Z');
const FrozenDate = makeFrozenDate(REFERENCE_DATE.getTime());
const VIEWER_TZ = 'Europe/London';

function loadDemoCards() {
  const CAL = evalModule(path.join(REPO, 'js', 'calendar-pure.js'), { Date: FrozenDate });
  const FREQ = evalModule(path.join(REPO, 'js', 'frequency-rule.js'), { parseLocalDate: CAL.parseLocalDate, Date: FrozenDate });
  const SCENE = evalModule(path.join(REPO, 'js', 'scene-parse.js'), { Date: FrozenDate });
  const demo = evalModule(path.join(REPO, 'js', 'demo-data.js'), {
    computeNextDue: FREQ.computeNextDue,
    parseSceneContent: SCENE.parseSceneContent,
    splitSceneIntoChunks: SCENE.splitSceneIntoChunks,
    localTimeZone: () => VIEWER_TZ,
    wallTimeToInstant: CAL.wallTimeToInstant,
    Date: FrozenDate,
  });
  return demo.getDemoData('en').flashcards || [];
}

// The i18n tables (js/i18n.js), for the session's labels.
const I18N = loadI18n();
function S(lang, key) { return i18nString(I18N, lang, key, 'generate-revision-svg'); }

// ── Session selection (startPractice/selectSessionCards, ported) ───

const SESSION_SIZE = 10;
function selectSession(pool, now) {
  const failed = pool.filter(c => c.last_review && c.stability > 0 && c.stability <= 2);
  const overdue = pool.filter(c => c.last_review && c.stability > 2)
    .sort((a, b) => new Date(a.next_review || 0) - new Date(b.next_review || 0));
  const dueCount = pool.filter(c => c.last_review).length;
  const fresh = dueCount > 0 ? [] : pool.filter(c => !c.last_review);
  const groups = { failed: [], overdue: [], fresh: [] };
  let total = 0;
  for (const [key, group] of [['failed', failed], ['overdue', overdue], ['fresh', fresh]]) {
    for (const card of group) {
      if (total >= SESSION_SIZE) break;
      groups[key].push(card);
      total++;
    }
    if (total >= SESSION_SIZE) break;
  }
  const queue = [...groups.failed, ...groups.overdue, ...groups.fresh];
  return { queue, total: queue.length, first: queue[0] || null };
}

function deckDisplayName(card) {
  const leaf = String(card.deck || '').split(' > ').pop().trim();
  return leaf || 'General';
}

// ── Data ────────────────────────────────────────────────────────────

function normalizeData(input) {
  if (!input || typeof input !== 'object') throw new Error('generate-revision-svg: input must be an object');
  for (const k of ['deck', 'front', 'back']) {
    if (typeof input[k] !== 'string' || input[k] === '') throw new Error(`generate-revision-svg: ${k} must be a non-empty string`);
  }
  const { done, total } = input;
  if (!Number.isInteger(total) || total < 1) throw new Error('generate-revision-svg: total must be a positive integer');
  if (!Number.isInteger(done) || done < 0 || done >= total) throw new Error('generate-revision-svg: done must satisfy 0 <= done < total');
  const language = input.language === undefined ? 'en' : input.language;
  if (!['en', 'fr', 'es'].includes(language)) throw new Error(`generate-revision-svg: unknown language ${JSON.stringify(language)}`);
  return {
    deck: input.deck, front: input.front, back: input.back,
    done, total, language,
    relearning: input.relearning === true,
    flipped: input.flipped !== false,
  };
}

function buildModel(input) {
  const data = normalizeData(input);
  const lang = data.language;
  const meta = `${data.done} / ${data.total} · ${data.deck}${data.relearning ? ` · ${S(lang, 'flashcards.relearning')}` : ''}`;
  const pct = Math.min(100, Math.round((data.done / data.total) * 100));
  const ratings = [1, 2, 3, 4].map(n => ({
    n,
    label: S(lang, ['flashcards.again', 'flashcards.hard', 'flashcards.good', 'flashcards.easy'][n - 1]),
    color: ['#ef4444', '#f97316', '#22c55e', '#3b82f6'][n - 1],
  }));
  return {
    data, meta, pct, ratings,
    faceLabel: S(lang, data.flipped ? 'flashcards.answer' : 'flashcards.question'),
    faceText: data.flipped ? data.back : data.front,
    hint: S(lang, 'flashcards.tap_to_reveal'),
  };
}

// ── Geometry (measured on the live demo page, DM Sans) ──────────────

// The session is a full-screen overlay: the canvas is the screen
// (default 1440×900, a 15-inch screen); the card centres on it and
// the header bar flexes with the width. Set by renderRevisionSvg.
let W = 1440, H = 900;
// The header is a floating glass island: a 42px capsule set
// 12px below the screen top — the shared island float, the
// same gap the audio island keeps at the bottom (its flow
// slot is the two together).
const ISLAND_TOP = 12;
const ISLAND_H = 42;
const HEADER_H = ISLAND_TOP + ISLAND_H;
let ZONE_H = H - HEADER_H - 20; // overlay zone under the header
const CARD = { w: 520, h: 280, x: (W - 520) / 2, radius: 16 };
let RATINGS_H = 44;
const HINT_H = 17;
let PHONE = false;

function roundRect(x, y, w, h, r) {
  return `M ${r1(x + r)} ${r1(y)} H ${r1(x + w - r)} A ${r} ${r} 0 0 1 ${r1(x + w)} ${r1(y + r)} V ${r1(y + h - r)} A ${r} ${r} 0 0 1 ${r1(x + w - r)} ${r1(y + h)} H ${r1(x + r)} A ${r} ${r} 0 0 1 ${r1(x)} ${r1(y + h - r)} V ${r1(y + r)} A ${r} ${r} 0 0 1 ${r1(x + r)} ${r1(y)} Z`;
}

// ── Painting ────────────────────────────────────────────────────────

function renderRevisionSvg(input, opts = {}) {
  W = opts.width || 1440;
  H = opts.height || 900;
  PHONE = W <= 480;
  // Phone: the card takes the overlay width minus its 20px
  // padding, and the rating row grows to 64px equal-width buttons.
  CARD.w = PHONE ? Math.min(520, W - 40) : 520;
  RATINGS_H = PHONE ? 64 : 44;
  ZONE_H = H - HEADER_H - 20;
  CARD.x = (W - CARD.w) / 2;
  const model = buildModel(input);
  const { data } = model;
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" font-family="${escXml(T.font)}">`);
  out.push(`<style>${fontFaceCss()}</style>`);
  out.push(rect(0, 0, W, H, T.bg));

  // Header: a floating glass island — a rounded capsule inset
  // 12px from the screen edges and 12px from the top, the
  // surface at 55% with the text colour at 18% as its hairline
  // edge (an SVG cannot blur, so the island paints the glass
  // colours at their opacities). Inside it: storm watermark,
  // progress bar, meta, and the close as a 32px glass circle
  // centred in its 40px hit box.
  // The meta and the close take the full text colour, and the
  // progress track is the muted colour at 45% over the
  // background.
  out.push(pathEl(roundRect(12, ISLAND_TOP, W - 24, ISLAND_H, 24), T.surface, `fill-opacity="0.55" stroke="${T.text}" stroke-opacity="0.18"`));
  out.push(`<g opacity="0.5">${stormLogoSvg(24, T.muted, 28, ISLAND_TOP + 9)}</g>`);
  const metaW = textWidth(model.meta, 12.8, 400);
  const barX = 64, barW = W - 156 - metaW;
  const trackFill = compositeOver([113, 113, 122, 0.45], T.bg);
  out.push(pathEl(roundRect(barX, ISLAND_TOP + 18, barW, 6, 3), trackFill));
  if (model.pct > 0) out.push(pathEl(roundRect(barX, ISLAND_TOP + 18, barW * model.pct / 100, 6, 3), T.accent));
  out.push(textEl(barX + barW + 12, baseline(22.5, 17, 12.8), model.meta, { size: 12.8, fill: T.text }));
  const closeCx = W - 48, closeCy = ISLAND_TOP + ISLAND_H / 2;
  out.push(pathEl(roundRect(closeCx - 16, ISLAND_TOP + 5, 32, 32, 16), T.surface, `fill-opacity="0.6" stroke="${T.text}" stroke-opacity="0.16"`));
  out.push(`<path d="M ${r1(closeCx - 6.5)} ${r1(closeCy - 6.5)} L ${r1(closeCx + 6.5)} ${r1(closeCy + 6.5)} M ${r1(closeCx + 6.5)} ${r1(closeCy - 6.5)} L ${r1(closeCx - 6.5)} ${r1(closeCy + 6.5)}" stroke="${T.text}" stroke-width="2" stroke-linecap="round" fill="none"/>`);

  // Vertical layout: the card and the hint/buttons share the zone's
  // free space through four equal auto margins.
  const secondH = data.flipped ? RATINGS_H : HINT_H;
  const share = (ZONE_H - CARD.h - secondH) / 4;
  const cardY = HEADER_H + share;
  const secondY = cardY + CARD.h + 2 * share;

  // Card face (the back face when flipped: accent-tinted surface).
  const faceBg = data.flipped ? mixSrgb(T.accent, T.surface, 8) : T.surface;
  const faceBorder = data.flipped ? mixSrgb(T.accent, T.border, 20) : T.border;
  out.push(pathEl(roundRect(CARD.x, cardY, CARD.w, CARD.h, CARD.radius), faceBg, `stroke="${faceBorder}"`));
  const lines = wrapText(model.faceText, CARD.w - 56, 18.4, 400);
  const blockH = 14 + 12 + lines.length * 29.44;
  const blockY = cardY + (CARD.h - blockH) / 2;
  out.push(textEl(W / 2, baseline(blockY, 14, 11.2), model.faceLabel.toUpperCase(),
    { size: 11.2, fill: T.muted, anchor: 'middle', spacing: 1.12 }));
  lines.forEach((ln, i) => {
    out.push(textEl(W / 2, baseline(blockY + 26 + i * 29.44, 29.44, 18.4), ln, { size: 18.4, fill: T.text, anchor: 'middle' }));
  });

  if (!data.flipped) {
    out.push(textEl(W / 2, baseline(secondY, HINT_H, 13.6), model.hint, { size: 13.6, fill: T.muted, anchor: 'middle' }));
  } else if (PHONE) {
    // Phone ratings: four equal buttons (gap 6) in a row as wide
    // as the card minus 19.2px, each label centred.
    const rowW = CARD.w - 19.2;
    const bw = (rowW - 18) / 4;
    let bx = (W - rowW) / 2;
    model.ratings.forEach((rt) => {
      out.push(pathEl(roundRect(bx, secondY, bw, RATINGS_H, 10), rt.color));
      out.push(textEl(bx + bw / 2, baseline(secondY, RATINGS_H, 15.2), rt.label, { size: 15.2, weight: 600, fill: '#ffffff', anchor: 'middle' }));
      bx += bw + 6;
    });
  } else {
    const widths = model.ratings.map(rt => Math.max(80, 40 + textWidth(rt.label, 15.2, 600)));
    const totalW = widths.reduce((a, b) => a + b, 0) + 30;
    let bx = (W - totalW) / 2;
    model.ratings.forEach((rt, i) => {
      const bw = widths[i];
      out.push(pathEl(roundRect(bx, secondY, bw, RATINGS_H, 10), rt.color));
      out.push(textEl(bx + bw / 2, baseline(secondY, RATINGS_H, 15.2), rt.label, { size: 15.2, weight: 600, fill: '#ffffff', anchor: 'middle' }));
      bx += bw + 10;
    });
  }
  out.push('</svg>');
  const svg = out.join('\n');
  return PHONE ? phoneFrame(svg, T.bg) : svg;
}

// The canonical render: the all-decks demo session at the frozen
// instant, first card flipped.
function extractDemoRevision() {
  const cards = loadDemoCards();
  const now = REFERENCE_DATE;
  const pool = cards.filter(c => !c.last_review || !c.next_review || new Date(c.next_review) <= now);
  const { first, total } = selectSession(pool, now);
  if (!first) throw new Error('generate-revision-svg: the demo pool is empty at the frozen instant');
  return {
    deck: deckDisplayName(first),
    front: first.front, back: first.back,
    done: 0, total,
    relearning: first.relearning === 1 || first.relearning === true,
    flipped: true,
    language: 'en',
  };
}

module.exports = { renderRevisionSvg, extractDemoRevision, normalizeData, buildModel, selectSession, FONT_SUBSET, FONT_WOFF2_B64 };

if (require.main === module) {
  const cli = parseCli(process.argv.slice(2), ['dataset', 'out', 'width', 'height'], [],
    m => { console.error(m); process.exit(1); });
  const dataset = cli.dataset ?? 'generic';
  const outPath = cli.out ?? path.join(__dirname, '..', 'screenshots', 'revision.svg');
  const width = cli.width !== undefined ? Number(cli.width) : 1440;
  const height = cli.height !== undefined ? Number(cli.height) : 900;
  if (!(width > 0) || !(height > 0)) { console.error('width and height must be positive'); process.exit(1); }
  const data = dataset === 'showcase'
    ? JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'revision-svg-showcase.json'), 'utf-8'))
    : extractDemoRevision();
  fs.writeFileSync(outPath, renderRevisionSvg(data, { width, height }));
  console.log(`generate-revision-svg: wrote ${outPath} (${fs.statSync(outPath).size} bytes)`);
}
