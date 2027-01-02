#!/usr/bin/env node
// generate-revision-text-svg.js — renders screenshots/revision-text.svg,
// an SVG replica of the DeLaClaw text revision mode: the single-chunk
// revision session (js/flashcards.js showTextPracticeOverlay) as it
// opens — context card on top, the chunk's lines masked as bullets,
// the leading cues/directions auto-revealed, the first line of the
// revised role marked next (PLAN-tabs-svg.md §7).
//
// The demo session is derived from the demo seed under the frozen
// clock with the app's own picker (startTextPractice): due chunks
// only while any exist, lowest retrievability first, ties broken by
// chunk order — it picks The Rehearsal, chunk 0, a scene text, so
// the render exercises speaker groups, role colours and the
// auto-reveal. The scene machinery (parse, chunks, grouping, role
// colours, retrievability) is the app's own modules, evaluated or
// sliced like the other replicas slice theirs.
//
// Usage:
//   node scripts/generate-revision-text-svg.js [--dataset showcase]
//                                [--out screenshots/revision-text.svg]
//   --animate renders the session playing, with the app's reveal
//   dynamics: only the revised role's lines are tapped, each tap
//   auto-reveals the cues that follow it, two taps are marked
//   failed, and the loop ends on the summary screen (the
//   canonical animated files are screenshots/revision-text-anim.svg
//   and its iPhone counterpart). The static render is unchanged
//   by the flag. The animated canvas is a true screen (the
//   requested height: 900 desktop, 820 phone — the phone frame
//   presents it as the full 874 with its status bar): the
//   header stays pinned and the lines scroll to follow the
//   taps, as in the app, at any width.

'use strict';

const fs = require('fs');
const path = require('path');
const {
  THEME: T, escXml, r1, rect, pathEl, textEl, wrapText,
  textWidth, baseline, mixSrgb, compositeOver, oklchToHex, stormLogoSvg,
  iconSvg, loadLucideColors,
  FONT_SUBSET, FONT_WOFF2_B64,
  evalModule, makeFrozenDate, loadI18n, i18nString, parseCli, fontFaceCss, phoneFrame,
} = require('./svg-kit.js');
const LC = loadLucideColors();

const REPO = path.join(__dirname, '..');

// ── Pure-module evaluation: the kit's evalModule ───────────────────

const REFERENCE_DATE = new Date('2026-12-07T12:00:00.000Z');
const FrozenDate = makeFrozenDate(REFERENCE_DATE.getTime());
const VIEWER_TZ = 'Europe/London';
const SCENE = evalModule(path.join(REPO, 'js', 'scene-parse.js'), { Date: FrozenDate });

// retrievability, sliced from js/flashcards.js exactly as the MEMORY
// replica slices it (IEEE-exact pow rewrites — see that file).
const RETR = (() => {
  const src = fs.readFileSync(path.join(REPO, 'js', 'flashcards.js'), 'utf-8');
  const start = src.indexOf('const DECAY');
  const end = src.indexOf('// Interval ≈ stability');
  if (start < 0 || end < 0) throw new Error('generate-revision-text-svg: retrievability block not found in js/flashcards.js');
  const block = src.slice(start, end)
    .replace('Math.pow(0.9, 1 / -DECAY) - 1', '1 / (0.9 * 0.9) - 1')
    .replace('Math.pow(t / S * FACTOR + 1, -DECAY)', '1 / Math.sqrt(t / S * FACTOR + 1)');
  if (block.includes('Math.pow')) throw new Error('generate-revision-text-svg: retrievability block changed — pow rewrite no longer applies');
  return new Function(`${block}\nreturn { retrievability };`)();
})();

function loadDemoTexts() {
  const CAL = evalModule(path.join(REPO, 'js', 'calendar-pure.js'), { Date: FrozenDate });
  const FREQ = evalModule(path.join(REPO, 'js', 'frequency-rule.js'), { parseLocalDate: CAL.parseLocalDate, Date: FrozenDate });
  const demo = evalModule(path.join(REPO, 'js', 'demo-data.js'), {
    computeNextDue: FREQ.computeNextDue,
    parseSceneContent: SCENE.parseSceneContent,
    splitSceneIntoChunks: SCENE.splitSceneIntoChunks,
    localTimeZone: () => VIEWER_TZ,
    wallTimeToInstant: CAL.wallTimeToInstant,
    Date: FrozenDate,
  });
  const d = demo.getDemoData('en');
  return { texts: d.texts || [], text_line_progress: d.text_line_progress || [] };
}

// The i18n tables (js/i18n.js), for the session's labels.
const I18N = loadI18n();
function S(key) { return i18nString(I18N, 'en', key, 'generate-revision-text-svg'); }

// Role header colours (--role-c0..c5 in style.css).
const ROLE_COLORS = [
  oklchToHex(0.72, 0.15, 55), oklchToHex(0.72, 0.13, 195), oklchToHex(0.75, 0.14, 145),
  oklchToHex(0.72, 0.15, 350), oklchToHex(0.70, 0.15, 25), oklchToHex(0.78, 0.14, 95),
];

// ── Session derivation (startTextPractice + overlay, ported) ───────

function chunkHasRoleLines(tx, chunkIndex, allChunks) {
  if (!tx.focus_role) return true;
  const ch = allChunks[chunkIndex];
  return !!ch && ch.some(ln => SCENE.sceneSpeakersEqual(ln.speaker, tx.focus_role));
}

// buildChunkLines for one chunk: line objects { kind, speaker, plain,
// segments|null } — dir blocks merge consecutive direction lines.
function buildLines(tx, chunkIndex, allChunks, sceneMode) {
  const rawChunk = allChunks[chunkIndex] || [];
  const lines = [];
  if (sceneMode) {
    let openDir = null;
    for (const ln of rawChunk) {
      const kind = SCENE.sceneSpeakersEqual(ln.speaker, tx.focus_role) ? 'mine' : (ln.speaker ? 'cue' : 'dir');
      if (kind === 'dir') {
        if (openDir) {
          openDir.plain += '\n' + SCENE.sceneLineText(ln);
          openDir.parts.push(SCENE.sceneLineText(ln));
        } else {
          openDir = { kind, speaker: null, plain: SCENE.sceneLineText(ln), parts: [SCENE.sceneLineText(ln)], segments: null };
          lines.push(openDir);
        }
      } else {
        openDir = null;
        lines.push({ kind, speaker: ln.speaker, plain: SCENE.sceneLineText(ln), spoken: SCENE.sceneLineSpokenText(ln), parts: null, segments: ln.segments });
      }
    }
  } else {
    const rawLines = typeof rawChunk === 'string' ? rawChunk.split('\n') : rawChunk;
    for (const line of rawLines) lines.push({ kind: 'mine', speaker: null, plain: line, parts: null, segments: null });
  }
  return lines;
}

function pickSession(texts, progress) {
  const now = REFERENCE_DATE;
  const nowStr = now.toISOString();
  const pool = [];
  for (const tx of texts) {
    const allChunks = SCENE.getTextChunks(tx);
    for (const ch of progress.filter(p => p.text_id === tx.id)) {
      if (!ch.last_review || !ch.next_review || new Date(ch.next_review) <= now) {
        if (!chunkHasRoleLines(tx, ch.chunk_index, allChunks)) continue;
        pool.push({ chunk: ch, text: tx, allChunks });
      }
    }
  }
  if (pool.length === 0) throw new Error('generate-revision-text-svg: no chunk is due at the frozen instant');
  const due = pool.filter(p => p.chunk.last_review);
  const candidates = due.length > 0 ? due : pool;
  const rOf = p => (p.chunk.last_review && p.chunk.stability)
    ? RETR.retrievability(p.chunk.stability, p.chunk.last_review, nowStr) : -1;
  const sorted = [...candidates].sort((a, b) => rOf(a) - rOf(b));
  const lowestR = rOf(sorted[0]);
  const tied = sorted.filter(p => Math.abs(rOf(p) - lowestR) < 0.01);
  tied.sort((a, b) => (a.chunk.chunk_index - b.chunk.chunk_index) ||
    (a.text.id < b.text.id ? -1 : a.text.id > b.text.id ? 1 : 0));
  return tied[0];
}

function buildModel(input) {
  if (!input || typeof input !== 'object') throw new Error('generate-revision-text-svg: input must be an object');
  if (!Array.isArray(input.texts) || input.texts.length === 0) throw new Error('generate-revision-text-svg: texts must be a non-empty array');
  if (!Array.isArray(input.text_line_progress)) throw new Error('generate-revision-text-svg: text_line_progress must be an array');
  for (const tx of input.texts) {
    if (!tx || typeof tx.id !== 'string' || typeof tx.title !== 'string' || typeof tx.content !== 'string') {
      throw new Error('generate-revision-text-svg: every text needs id, title and content strings');
    }
  }
  const picked = pickSession(input.texts, input.text_line_progress);
  const tx = picked.text;
  const allChunks = picked.allChunks;
  const sceneMode = !!tx.focus_role;
  const lines = buildLines(tx, picked.chunk.chunk_index, allChunks, sceneMode);
  const autoReveal = SCENE.leadingRevealCount(lines.map(l => l.kind));
  lines.forEach((l, i) => {
    l.state = i < autoReveal ? 'shown' : 'masked';
    l.next = i === autoReveal && autoReveal < lines.length;
    // Scene mode only: a block of the revised role whose spoken
    // text is non-empty carries the session's one Speak row
    // during its turn as the current target (the app's per-line
    // button exists only under the line to be revealed); plain
    // sessions keep the one bottom button. The opening frame
    // paints the row only under the initial target (l.next).
    l.speak = sceneMode && l.kind === 'mine' && (l.spoken != null ? l.spoken : l.plain).trim() !== '';
  });
  const revealed = lines.filter(l => l.state === 'shown').length;
  const pct = lines.length > 0 ? Math.round((revealed / lines.length) * 100) : 100;

  // Context: the marker for chunk 0, else the last context_blocks
  // lines before the chunk (scene lines keep their speaker).
  let context;
  if (picked.chunk.chunk_index === 0) {
    context = { beginning: true, lines: [] };
  } else {
    const preceding = [];
    for (const c of allChunks.slice(0, picked.chunk.chunk_index)) {
      if (sceneMode) preceding.push(...c);
      else for (const s of c.split('\n')) preceding.push(s);
    }
    const tail = preceding.slice(-(tx.context_blocks || 0));
    context = {
      beginning: false,
      lines: tail.map(l => sceneMode
        ? { speaker: l.speaker, text: SCENE.sceneLineText(l), dir: !l.speaker }
        : { speaker: null, text: l, dir: false }),
    };
  }

  const roleColorMap = sceneMode
    ? SCENE.buildRoleColorMap(SCENE.parseSceneContent(tx.content).speakers, tx.focus_role)
    : new Map();
  const groups = SCENE.groupLinesBySpeaker(lines).map(g => {
    let header = null;
    if (g.speaker) {
      const isMine = SCENE.sceneSpeakersEqual(g.speaker, tx.focus_role);
      const cls = isMine ? 'mine' : (roleColorMap.get(g.speaker.toLowerCase()) || '');
      const ci = cls.startsWith('tr-role-c') ? Number(cls.slice('tr-role-c'.length)) : -1;
      header = {
        text: g.speaker,
        color: isMine ? T.accent : (ci >= 0 ? ROLE_COLORS[ci % ROLE_COLORS.length] : T.muted),
        align: isMine ? 'left' : 'right',
      };
    } else if (g.lines[0] && g.lines[0].kind === 'dir') {
      header = { text: S('text_revision.stage_directions'), color: T.muted, align: 'center' };
    }
    return { header, lines: g.lines };
  });

  const authorStr = tx.author ? ` — ${tx.author}` : '';
  return {
    title: tx.title, authorStr, meta: `${tx.title}${authorStr}`,
    textId: tx.id,
    recentScores: Array.isArray(picked.chunk.recent_scores) ? picked.chunk.recent_scores : [],
    sceneMode, lines, groups, context, pct,
    chunkIndex: picked.chunk.chunk_index,
    hint: S('text_revision.tap_to_reveal'),
    speak: S('text_revision.speak_line'),
    speakOne: S('text_revision.speak_one_line'),
    audioRun: S('text_revision.audio_run_start'),
    audioEngineNative: S('text_revision.audio_engine_native'),
    audioEnginePocket: S('text_revision.audio_engine_pocket'),
    audioMyLinesSpeak: S('text_revision.audio_my_lines_speak'),
    audioMyLinesListen: S('text_revision.audio_my_lines_listen'),
    beginningLabel: S('text_revision.beginning'),
  };
}

// ── Geometry (measured on the live demo page, DM Sans) ──────────────

// The canvas is the screen width (default 1440, a 15-inch screen);
// the reading area is capped at 800 and centred, and the canvas
// height follows the content. Set by renderTextRevisionSvg.
let W = 1440;
// The header is a floating glass island: a 42px capsule set
// 12px below the screen top — the shared island float, the
// same gap the audio island keeps at the bottom (its flow
// slot is the two together).
const ISLAND_TOP = 12;
const ISLAND_H = 42;
const HEADER_H = ISLAND_TOP + ISLAND_H;
let AREA_X = (W - 800) / 2;
let AREA_W = 800;
let PHONE = false;
const MASKED_LH = 23.12;   // 13.6px × 1.7 (masked and shown line boxes)
const LINE_PAD = 6;
const SPEAK_ROW_EXTRA = 4 + 2 + 35 + 2; // group gap + the row's 2px margins + the 35px .btn

function roundRect(x, y, w, h, r) {
  return `M ${r1(x + r)} ${r1(y)} H ${r1(x + w - r)} A ${r} ${r} 0 0 1 ${r1(x + w)} ${r1(y + r)} V ${r1(y + h - r)} A ${r} ${r} 0 0 1 ${r1(x + w - r)} ${r1(y + h)} H ${r1(x + r)} A ${r} ${r} 0 0 1 ${r1(x)} ${r1(y + h - r)} V ${r1(y + r)} A ${r} ${r} 0 0 1 ${r1(x + r)} ${r1(y)} Z`;
}
function bulletsFor(plain) {
  return plain.split('\n').map(part => '• '.repeat(Math.max(1, Math.ceil(part.length / 6))).trimEnd());
}
// Box heights, from the measured live boxes.
function maskedH(l) { return 12 + l.plain.split('\n').length * MASKED_LH + 2; } // padding 6+6, border 2
function shownH(l) {
  const rows = shownRows(l).length;
  if (l.kind === 'dir') return 12 + 8 + rows * MASKED_LH + 2;
  return 12 + rows * MASKED_LH + 2;
}

// The shown box: fit-content up to the scene cap (85% of the
// reading area; plain texts take the full area), aligned by
// kind. The text wraps inside it, as in the app — on the
// desktop area every canonical line fits on one row, so the
// wrap only engages at phone widths.
function contentW(l) {
  if (l.kind === 'dir') return Math.max(...(l.parts || [l.plain]).map(p => textWidth(p, 16, 400)));
  if (l.segments) return l.segments.reduce((s, sg, si) => s + textWidth(sg.text.trim(), 16, 400)
    + (si > 0 && (/\s$/.test(l.segments[si - 1].text) || /^\s/.test(sg.text)) ? textWidth(' ', 16, 400) : 0), 0);
  return textWidth(l.plain, 16, 400);
}
let AREA_IS_SCENE = false; // set per render from the model
function shownBox(l) {
  let bw = contentW(l) + 26, bx = AREA_X;
  if (AREA_IS_SCENE) {
    bw = Math.min(contentW(l) + 26, AREA_W * 0.85);
    bx = l.kind === 'cue' ? AREA_X + AREA_W - bw : l.kind === 'dir' ? AREA_X + (AREA_W - bw) / 2 : AREA_X;
  } else {
    bw = AREA_W;
  }
  return { bw, bx };
}
// The wrapped rows of a shown line: an array of rows, each a
// list of runs { text, seg|null } (seg null = the line's plain
// style). Segment lines wrap as one flow across their segments,
// words joined by the same single-space advance the segments
// paint with.
function shownRows(l) {
  const innerW = shownBox(l).bw - 24;
  if (l.kind === 'dir') {
    return (l.parts || [l.plain]).flatMap(p => wrapText(p, innerW, 16, 400).map(t => [{ text: t, seg: null, spaceBefore: false }]));
  }
  if (l.segments) {
    const spaceW = textWidth(' ', 16, 400);
    const words = [];
    l.segments.forEach((sg, si) => {
      sg.text.trim().split(/\s+/).filter(Boolean).forEach((w, wi) => {
        const boundary = wi === 0 && si > 0 &&
          (/\s$/.test(l.segments[si - 1].text) || /^\s/.test(sg.text));
        words.push({ text: w, seg: sg, spaceBefore: wi > 0 || boundary });
      });
    });
    const rows = [];
    let row = [], rowW = 0;
    for (const w of words) {
      const ww = textWidth(w.text, 16, 400);
      const add = (row.length && w.spaceBefore ? spaceW : 0) + ww;
      if (row.length && rowW + add > innerW) { rows.push(row); row = [w]; rowW = ww; }
      else { row.push(w); rowW += add; }
    }
    if (row.length) rows.push(row);
    // Merge each row's consecutive same-segment words back into
    // one run, so an unwrapped line paints exactly as before.
    return (rows.length ? rows : [[{ text: '', seg: null, spaceBefore: false }]])
      .map(r => r.reduce((runs, w) => {
        const last = runs[runs.length - 1];
        if (last && last.seg === w.seg) last.text += (w.spaceBefore ? ' ' : '') + w.text;
        else runs.push({ text: w.text, seg: w.seg, spaceBefore: w.spaceBefore });
        return runs;
      }, []));
  }
  return wrapText(l.plain, innerW, 16, 400).map(t => [{ text: t, seg: null, spaceBefore: false }]);
}
function lineBoxH(l) { return l.state === 'masked' ? maskedH(l) : shownH(l); }

// ── Painting ────────────────────────────────────────────────────────

function renderTextRevisionSvg(input, opts = {}) {
  W = opts.width || 1440;
  PHONE = W <= 480;
  // The reading area is capped at 800px; on phone it takes the
  // screen width minus the overlay's 14px side insets.
  AREA_W = Math.min(800, W - 28);
  AREA_X = (W - AREA_W) / 2;
  const model = buildModel(input);
  AREA_IS_SCENE = model.sceneMode;
  const out = [];

  // The reveal timeline (animate mode) follows the app's dynamics
  // (handleLineClick in js/flashcards.js): the user taps only
  // their own lines — a tap marks the line known and auto-reveals
  // every following cue/direction up to the next own line
  // (trailingRevealCount) — so the masked lines fall into tap
  // batches. A hold on the opening state, one tap every TAP_STEP,
  // a hold on the completed chunk, then the loop restarts.
  const animate = !!opts.animate;
  const maskedLines = model.lines.filter(l => l.state === 'masked');
  const kinds = model.lines.map(l => l.kind);
  const batches = [];
  model.lines.forEach((l, idx) => {
    if (l.state !== 'masked' || l.kind !== 'mine') return;
    const follow = SCENE.trailingRevealCount(kinds, idx);
    batches.push({ mine: l, followers: model.lines.slice(idx + 1, idx + 1 + follow) });
  });
  const lineBatch = new Map();
  batches.forEach((bt, b) => { lineBatch.set(bt.mine, b); bt.followers.forEach(l => lineBatch.set(l, b)); });
  const animActive = animate && batches.length > 0 && maskedLines.every(l => lineBatch.has(l));
  // Animate renders a true screen at any width: the canvas is
  // the requested height and the content scrolls under the
  // pinned header (below).
  const VIEWPORT = animActive;
  const VH = VIEWPORT ? (opts.height || 900) : 0;
  // The performance: two of the taps are marked failed afterwards
  // (the 3rd and 6th own lines — clicking a known line again, in
  // the app), the session submits 1.6s after the last tap, and
  // the summary screen holds to the end of the loop.
  const FAIL_BATCHES = new Set([2, 5]);
  const failedLines = new Set();
  batches.forEach((bt, b) => { if (FAIL_BATCHES.has(b)) failedLines.add(bt.mine); });
  const myTotal = batches.length;
  const knownCount = myTotal - failedLines.size;
  const ratio = myTotal > 0 ? knownCount / myTotal : 0;
  const pctScore = Math.round(ratio * 100);
  const ratingLabel = S(ratio >= 1 ? 'flashcards.good' : ratio >= 0.5 ? 'flashcards.hard' : 'flashcards.again');
  const dueRow = p => !p.last_review || !p.next_review || new Date(p.next_review).getTime() <= REFERENCE_DATE.getTime();
  // Continue follows the app's revisable pool: a scene chunk with
  // none of the focus role's lines cannot keep either button alive.
  // The completed chunk is out; the root button covers every text.
  const remainingDue = animActive ? input.texts.flatMap(tx => {
    const allChunks = SCENE.getTextChunks(tx);
    return input.text_line_progress.filter(p => p.text_id === tx.id && dueRow(p)
      && chunkHasRoleLines(tx, p.chunk_index, allChunks)
      && !(p.text_id === model.textId && p.chunk_index === model.chunkIndex));
  }) : [];
  const sameTextMore = remainingDue.some(p => p.text_id === model.textId);
  const anotherMore = remainingDue.length > 0;
  const HOLD0 = 1.4, TAP_STEP = 1.8, FAIL_DELAY = 0.7;
  const lastTapS = HOLD0 + Math.max(0, batches.length - 1) * TAP_STEP;
  const SUMMARY_S = lastTapS + 1.6;
  const totalS = SUMMARY_S + 4.6;
  const durStr = String(parseFloat(totalS.toFixed(2)));
  const batchFrac = b => (HOLD0 + b * TAP_STEP) / totalS;
  const failFrac = b => (HOLD0 + b * TAP_STEP + FAIL_DELAY) / totalS;
  const frac = f => String(parseFloat(f.toFixed(4)));
  const visAnim = (values, keyTimes) =>
    `<animate attributeName="visibility" calcMode="discrete" values="${values}" keyTimes="${keyTimes}" dur="${durStr}s" repeatCount="indefinite"/>`;

  // Layout first (the canvas height follows the content).
  const ctxLinesH = model.context.beginning ? 16 : model.context.lines.length * 25.84;
  const ctxH = 2 + 32 + 13 + 8 + ctxLinesH;
  let linesH = 0;
  model.groups.forEach((g, gi) => {
    if (gi > 0) linesH += 4;
    if (g.header) linesH += 14 + 4;
    g.lines.forEach((l, li) => { if (li > 0) linesH += 4; linesH += lineBoxH(l) + (l.speak && l.next ? SPEAK_ROW_EXTRA : 0); });
  });
  // The hint wraps inside the reading area (at phone widths it
  // takes two rows); the Submit button centres on its block.
  const hintRows = wrapText(model.hint, AREA_W, 12.8, 400);
  // A .btn (7px/14px padding, 0.82rem label) is 35 tall. A plain
  // session's single Speak button sits under the hint (its
  // section's 14px margin-top in the app). A scene session's
  // audio section is a glass island pinned to the overlay's
  // bottom in every state: its slot under the hint is the
  // island itself (12px padding around a 40px row — the
  // collapse circle drives the row, the 35px buttons centre in
  // it — plus the island's 1px edges) and the practice area
  // carries the island's height once more as bottom padding,
  // plus its 12px float and an 8px gap, so the content's end
  // can scroll clear of the island. A scene session ALSO has
  // its one Speak row inside linesH, under the current
  // target's block (the group's 4px gap, the row's 2px margins
  // and the 35px button).
  const speakBtnH = 35;
  const audioBarH = 12 + 40 + 12 + 2;
  const areaH = ctxH + 32 + linesH + 32 + hintRows.length * 15 + 14 + speakBtnH
    + (model.sceneMode ? (audioBarH - (14 + speakBtnH)) + audioBarH + 20 : 0);
  const contentH = HEADER_H + areaH + 20;
  const H = VIEWPORT ? VH : contentH;

  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${r1(H)}" font-family="${escXml(T.font)}">`);
  out.push(`<style>${fontFaceCss()}</style>`);
  if (VIEWPORT) out.push(`<clipPath id="trScrollClip"><rect x="0" y="${HEADER_H}" width="${W}" height="${r1(VH - HEADER_H)}"/></clipPath>`);
  out.push(rect(0, 0, W, H, T.bg));
  const sessionStart = out.length; // animate mode wraps the session for the summary swap

  // Header: a floating glass island — a rounded capsule inset
  // 12px from the screen edges and 12px from the top, the
  // surface at 55% with the text colour at 18% as its hairline
  // edge (an SVG cannot blur, so the island paints the glass
  // colours at their opacities). Inside it one slim row: storm
  // watermark, progress bar, meta, and the close as a 32px
  // glass circle centred in its 40px hit box (the letter X
  // centred in it). The title and
  // the close take the full text colour, and the progress
  // track is the muted colour at 45% over the background.
  out.push(pathEl(roundRect(12, ISLAND_TOP, W - 24, ISLAND_H, 24), T.surface, `fill-opacity="0.55" stroke="${T.text}" stroke-opacity="0.18"`));
  out.push(`<g opacity="0.5">${stormLogoSvg(24, T.muted, 28, ISLAND_TOP + 9)}</g>`);
  const metaW = textWidth(model.meta, 12.8, 400);
  const barX = 64, barW = W - 156 - metaW;
  const trackFill = compositeOver([113, 113, 122, 0.45], T.bg);
  out.push(pathEl(roundRect(barX, ISLAND_TOP + 18, barW, 6, 3), trackFill));
  if (animActive) {
    // The fill follows the app's progress rule
    // (updateTextPracticeProgress: revealed / total lines),
    // stepping at each tap as its batch lands.
    const total = model.lines.length;
    let revealed = total - maskedLines.length;
    const widths = [r1(barW * model.pct / 100)], times = ['0'];
    batches.forEach((bt, b) => {
      revealed += 1 + bt.followers.length;
      widths.push(r1(barW * Math.round(revealed / total * 100) / 100));
      times.push(frac(batchFrac(b)));
    });
    out.push(`<rect x="${r1(barX)}" y="${ISLAND_TOP + 18}" width="${widths[0]}" height="6" rx="3" fill="${T.accent}"><animate attributeName="width" calcMode="discrete" values="${widths.join(';')}" keyTimes="${times.join(';')}" dur="${durStr}s" repeatCount="indefinite"/></rect>`);
  } else if (model.pct > 0) {
    out.push(pathEl(roundRect(barX, ISLAND_TOP + 18, barW * model.pct / 100, 6, 3), T.accent));
  }
  out.push(textEl(barX + barW + 12, baseline(22.5, 17, 12.8), model.meta, { size: 12.8, fill: T.text }));
  out.push(pathEl(roundRect(W - 64, ISLAND_TOP + 5, 32, 32, 16), T.surface, `fill-opacity="0.6" stroke="${T.text}" stroke-opacity="0.16"`));
  out.push(textEl(W - 48, baseline(ISLAND_TOP + 5, 32, 22.4), 'X', { size: 22.4, fill: T.text, anchor: 'middle' }));

  // Context section. In viewport mode everything from here down
  // is the scrolling content; it is wrapped in the clip + scroll
  // group at assembly time (contentStart marks where it begins).
  const contentStart = out.length;
  let y = HEADER_H;
  out.push(pathEl(roundRect(AREA_X, y, AREA_W, ctxH, 10), T.surface, `stroke="${T.border}"`));
  out.push(textEl(AREA_X + 21, baseline(y + 17, 13, 11.2), model.meta.toUpperCase(),
    { size: 11.2, fill: T.muted, spacing: 1.12 }));
  const ctxTop = y + 17 + 13 + 8;
  if (model.context.beginning) {
    out.push(textEl(AREA_X + 21, baseline(ctxTop, 16, 13.6), model.beginningLabel, { size: 13.6, fill: T.muted, italic: true }));
  } else {
    model.context.lines.forEach((cl, i) => {
      const ly = ctxTop + i * 25.84;
      const op = cl.dir ? 0.55 : 0.7;
      if (cl.speaker) {
        const sp = `${cl.speaker.toUpperCase()}: `;
        const spW = textWidth(sp, 11.52, 700) + 0.08 * 11.52 * sp.length;
        out.push(textEl(AREA_X + 21, baseline(ly, 25.84, 15.2), sp, { size: 11.52, weight: 700, fill: T.text, italic: true, opacity: op, spacing: 0.92 }));
        out.push(textEl(AREA_X + 21 + spW, baseline(ly, 25.84, 15.2), cl.text, { size: 15.2, fill: T.text, italic: true, opacity: op }));
      } else {
        out.push(textEl(AREA_X + 21, baseline(ly, 25.84, 15.2), cl.text === '' ? ' ' : cl.text, { size: 15.2, fill: T.text, italic: true, opacity: op }));
      }
    });
  }
  y += ctxH + 32;

  // Lines. Every header and line is painted as a block so animate
  // mode can reassemble the same paints on the reveal timeline: a
  // masked line's block carries its plain-masked, next-masked and
  // shown states, and a block below a line whose shown box is
  // taller than its masked box (a revealed stage direction grows
  // by 8px) steps down when that line reveals, as the page does.
  const nextBg = compositeOver([100, 108, 255, 0.06], T.bg);
  const KNOWN_BG = compositeOver([34, 197, 94, 0.1], T.bg);
  const KNOWN_BORDER = compositeOver([34, 197, 94, 0.25], T.bg);
  const FAILED_BG = compositeOver([239, 68, 68, 0.1], T.bg);
  const FAILED_BORDER = compositeOver([239, 68, 68, 0.3], T.bg);
  function paintLine(target, l, yy, mode, isNext) {
    const h = mode === 'masked' ? maskedH(l) : shownH(l);
    if (mode === 'masked') {
      let bx = AREA_X, bw = AREA_W;
      if (model.sceneMode) {
        bw = AREA_W * 0.85;
        bx = l.kind === 'cue' ? AREA_X + AREA_W - bw : l.kind === 'dir' ? AREA_X + (AREA_W - bw) / 2 : AREA_X;
      }
      target.push(pathEl(roundRect(bx, yy, bw, h, 6), isNext ? nextBg : T.surface2, `stroke="${isNext ? T.accent : T.border}"`));
      bulletsFor(l.plain).forEach((b, bi) => {
        target.push(textEl(bx + 12, baseline(yy + LINE_PAD + bi * MASKED_LH, MASKED_LH, 13.6), b, { size: 13.6, fill: T.muted, spacing: 1.36 }));
      });
    } else {
      // Shown line: surface box at 85% opacity; scene lines are
      // fit-content (max 85%), aligned by kind. A known line (the
      // user's own, landed by their tap) takes the app's green
      // tint instead, at full opacity; a failed one (a known line
      // tapped again) takes the red tint, struck through, at 0.7.
      const known = mode === 'known';
      const failed = mode === 'failed';
      const dec = failed ? 'line-through' : undefined;
      const { bw, bx } = shownBox(l);
      if (!known) target.push(`<g opacity="${failed ? 0.7 : 0.85}">`);
      target.push(pathEl(roundRect(bx, yy, bw, h, 6), known ? KNOWN_BG : failed ? FAILED_BG : T.surface, `stroke="${known ? KNOWN_BORDER : failed ? FAILED_BORDER : T.border}"`));
      // The line's text, wrapped into rows inside the box. The
      // parser keeps the separating space inside the segment
      // texts (' Who is it?'); HTML renders it between the spans,
      // but an SVG text element collapses its own leading/trailing
      // whitespace — so the rows are built from trimmed words and
      // the spaces are explicit advances between them.
      const spaceW = textWidth(' ', 16, 400);
      shownRows(l).forEach((row, ri) => {
        const rowY = yy + LINE_PAD + (l.kind === 'dir' ? 4 : 0) + ri * MASKED_LH;
        let sx = bx + 12;
        row.forEach((run, wi) => {
          if (wi > 0 && run.spaceBefore) sx += spaceW;
          const isDir = l.kind === 'dir' || (run.seg && run.seg.kind === 'dir');
          target.push(textEl(sx, baseline(rowY, MASKED_LH, 16), run.text,
            { size: 16, fill: l.kind === 'dir' ? T.muted : T.text, italic: isDir || undefined, opacity: run.seg && isDir ? 0.65 : undefined, decoration: dec }));
          sx += textWidth(run.text, 16, 400);
        });
      });
      if (!known) target.push('</g>');
    }
  }

  // A per-line Speak row (scene sessions): the same plain .btn as
  // the bottom button — mic icon + label — left-aligned under its
  // line box (the gap and the row's top margin put it at box + 6).
  function paintSpeakRow(topY) {
    const label = model.speakOne;
    const btnW = 28 + 16 + 8 + textWidth(label, 13.12, 500) + 2, btnH = speakBtnH;
    const btnX = AREA_X, iconX = btnX + 14, textX = iconX + 16 + 8;
    return `${pathEl(roundRect(btnX, topY, btnW, btnH, 8), T.surface2 || T.surface, `stroke="${T.border}"`)}\n${iconSvg('mic', 16, T.text, iconX, topY + (btnH - 16) / 2)}\n${textEl(textX, baseline(topY, btnH, 13.12), label, { size: 13.12, weight: 500, fill: T.text })}`;
  }

  const blocks = [];
  const batchTop = []; // unfolded y of each tap batch's own line (viewport scroll targets)
  const diffs = []; // { f, dh }: reveal steps that shift later blocks (down for box growth, up when a Speak row vanishes)
  for (const g of model.groups) {
    if (g.header) {
      const anchor = g.header.align === 'left' ? 'start' : g.header.align === 'right' ? 'end' : 'middle';
      const hx = g.header.align === 'left' ? AREA_X : g.header.align === 'right' ? AREA_X + AREA_W : AREA_X + AREA_W / 2;
      blocks.push({
        html: textEl(hx, baseline(y, 14, 11.52), g.header.text.toUpperCase(),
          { size: 11.52, weight: 700, fill: g.header.color, anchor, spacing: 1.61 }),
        diffsBefore: diffs.length,
      });
      y += 14 + 4;
    }
    for (const l of g.lines) {
      if (animActive && l.state === 'masked' && l.kind === 'mine' && lineBatch.has(l)) batchTop[lineBatch.get(l)] = y;
      const h = lineBoxH(l);
      let html;
      if (animActive && l.state === 'masked') {
        const b = lineBatch.get(l);
        const at = frac(batchFrac(b));
        if (l.kind === 'mine') {
          const plain = []; paintLine(plain, l, y, 'masked', false);
          const next = []; paintLine(next, l, y, 'masked', true);
          const known = []; paintLine(known, l, y, 'known', false);
          if (l.speak) {
            // The Speak row sits under the box only while the line
            // is the session's current target — the next-masked
            // state: exactly one row exists at a time, under the
            // line to be revealed. It is absent from the plain
            // masked state (an earlier line is still the target)
            // and from the known/failed states (a revealed line
            // has nothing left to dictate); the reveal's diffs
            // below hand its height on to the next target, like
            // the app.
            next.push(paintSpeakRow(y + maskedH(l) + 6));
          }
          const from = b === 0 ? null : frac(batchFrac(b - 1));
          const parts = [];
          if (from) parts.push(`<g>${visAnim('visible;hidden', `0;${from}`)}${plain.join('\n')}</g>`);
          parts.push(`<g>${visAnim(from ? 'hidden;visible;hidden' : 'visible;hidden', from ? `0;${from};${at}` : `0;${at}`)}${next.join('\n')}</g>`);
          if (failedLines.has(l)) {
            const failed = []; paintLine(failed, l, y, 'failed', false);
            const fAt = frac(failFrac(b));
            parts.push(`<g>${visAnim('hidden;visible;hidden', `0;${at};${fAt}`)}${known.join('\n')}</g>`);
            parts.push(`<g>${visAnim('hidden;visible', `0;${fAt}`)}${failed.join('\n')}</g>`);
          } else {
            parts.push(`<g>${visAnim('hidden;visible', `0;${at}`)}${known.join('\n')}</g>`);
          }
          html = parts.join('\n');
        } else {
          // A cue/direction is never tapped in this flow: it sits
          // plain-masked until its batch's tap reveals it.
          const plain = []; paintLine(plain, l, y, 'masked', false);
          const shown = []; paintLine(shown, l, y, 'shown', false);
          html = `<g>${visAnim('visible;hidden', `0;${at}`)}${plain.join('\n')}</g>\n<g>${visAnim('hidden;visible', `0;${at}`)}${shown.join('\n')}</g>`;
        }
      } else {
        const single = [];
        paintLine(single, l, y, l.state, l.next);
        if (l.speak && l.next) single.push(paintSpeakRow(y + lineBoxH(l) + 6));
        html = single.join('\n');
      }
      blocks.push({ html, diffsBefore: diffs.length });
      if (l.state === 'masked' && lineBatch.has(l)) {
        // The reveal moves later blocks by the box growth. A
        // Speak line hands the session's one row on as it
        // reveals: unless it was the opening target, a row
        // appears under it at the previous tap (+SPEAK_ROW_EXTRA,
        // timed at that tap), and its own reveal removes the row
        // again (-SPEAK_ROW_EXTRA inside the step below) — so
        // exactly one row is ever in the flow, and only the last
        // target's vanishing changes the total height.
        const b = lineBatch.get(l);
        if (l.speak && b > 0) diffs.push({ f: batchFrac(b - 1), dh: SPEAK_ROW_EXTRA, b });
        const dh = shownH(l) - maskedH(l) - (l.speak ? SPEAK_ROW_EXTRA : 0);
        if (dh !== 0) diffs.push({ f: batchFrac(b), dh, b });
      }
      y += h + 4 + (l.speak && l.next ? SPEAK_ROW_EXTRA : 0);
    }
    y -= 4; // the container gap replaces the trailing line gap
    y += 4;
  }

  // Hint — and, in animate mode, the Submit button the app swaps
  // in when the last line lands (the hint hides at the same tap).
  y += 28;
  const hintHtml = hintRows.map((t, ri) => textEl(W / 2, baseline(y + ri * 15, 15, 12.8), t, { size: 12.8, fill: T.muted, anchor: 'middle', italic: true })).join('\n');
  let endHtml = hintHtml;
  if (animActive) {
    const fLast = frac(batchFrac(batches.length - 1));
    const label = S('text_revision.submit');
    const btnW = 64 + textWidth(label, 16, 500), btnH = 41;
    const btnX = (W - btnW) / 2, btnY = y + hintRows.length * 15 / 2 - btnH / 2;
    const btn = `${pathEl(roundRect(btnX, btnY, btnW, btnH, 10), T.accent)}\n${textEl(W / 2, baseline(btnY, btnH, 16), label, { size: 16, weight: 500, fill: '#ffffff', anchor: 'middle' })}`;
    endHtml = `<g>${visAnim('visible;hidden', `0;${fLast}`)}${hintHtml}</g>\n<g>${visAnim('hidden;visible', `0;${fLast}`)}${btn}</g>`;
  }
  // The bottom button under the hint: a plain .btn (surface2,
  // border, radius 8, 7px/14px padding, 0.82rem label) — Speak
  // your lines (mic icon) for a plain session, the full-audio
  // run (play icon) for a scene session. A scene session's
  // per-line Speak rows sit under the role's own blocks
  // (painted with the lines). A scene session also carries,
  // flush right of the run button, the voice picker — a button
  // like the run button (audio-lines icon + the current
  // engine's name, the device voice by default; its menu is a
  // transient state and is not painted) — then the My-lines
  // segmented switch (I speak them active by default) — and
  // flush right of those, the island's collapse affordance
  // (a chevron-down), painted in the default expanded state
  // like the other persisted controls (the collapsed pill is
  // a non-default state and is not painted, the generator's
  // standing convention). The section centres the whole row
  // as one group.
  // The scene row lives in the floating glass island (a
  // rounded capsule inset 8px past the reading area on each
  // side, the surface at 55% over whatever scrolls beneath
  // with the text colour at 18% as its hairline edge — an SVG
  // cannot blur, so the island paints the two colours at
  // those opacities). Inside it the buttons are glass capsules
  // (full pill radius, the surface at 60% with the hairline
  // edge at 16%; the Start capsule is accent-tinted), the
  // My-lines switch rides on a glass track (surface at 45%,
  // edge at 14%) with the active segment a soft pill of the
  // text colour at 12%, and the collapse affordance is a 40px
  // glass circle — the row is 40 tall, the 35px capsules
  // centred in it. A static render paints the island in flow
  // at its slot under the hint; a viewport render scrolls the
  // content under the pinned header island, so the audio
  // island leaves the flow and is painted fixed, floating
  // 12px above the screen's bottom edge (fixedBarHtml,
  // assembled after the scroll group).
  let fixedBarHtml = '';
  {
    const label = model.sceneMode ? model.audioRun : model.speak;
    const btnW = 28 + 16 + 8 + textWidth(label, 13.12, 500) + 2, btnH = speakBtnH;
    let pickW = 0, mlW = 0, ml1W = 0, ml2W = 0;
    const togW = model.sceneMode ? 40 : 0;
    if (model.sceneMode) {
      pickW = 28 + 16 + 8 + textWidth(model.audioEngineNative, 13.12, 500) + 2;
      ml1W = textWidth(model.audioMyLinesSpeak, 13.12, 700) + 22;
      ml2W = textWidth(model.audioMyLinesListen, 13.12, 400) + 22;
      mlW = ml1W + ml2W + 6;
    }
    const btnX = (W - btnW - pickW - mlW - togW) / 2;
    const glassBtn = (x, y, w, h) => pathEl(roundRect(x, y, w, h, h / 2), T.surface, `fill-opacity="0.6" stroke="${T.text}" stroke-opacity="0.16"`);
    const rowHtml = (rowTop, island) => {
      const btnY = island ? rowTop + 2.5 : rowTop;
      const iconX = btnX + 14, textX = iconX + 16 + 8;
      const startBtn = island
        ? pathEl(roundRect(btnX, btnY, btnW, btnH, btnH / 2), T.accent, `fill-opacity="0.18" stroke="${T.accent}" stroke-opacity="0.38"`)
        : pathEl(roundRect(btnX, btnY, btnW, btnH, 8), T.surface2 || T.surface, `stroke="${T.border}"`);
      let html = `${startBtn}\n${iconSvg(model.sceneMode ? 'play' : 'mic', 16, T.text, iconX, btnY + (btnH - 16) / 2)}\n${textEl(textX, baseline(btnY, btnH, 13.12), label, { size: 13.12, weight: 500, fill: T.text })}`;
      if (model.sceneMode) {
        const pickX = btnX + btnW;
        html += `\n${glassBtn(pickX, btnY, pickW, btnH)}`
          + `\n${iconSvg('audio-lines', 16, T.text, pickX + 14, btnY + (btnH - 16) / 2)}`
          + `\n${textEl(pickX + 14 + 16 + 8, baseline(btnY, btnH, 13.12), model.audioEngineNative, { size: 13.12, weight: 500, fill: T.text })}`;
        const mlX = pickX + pickW;
        html += `\n${pathEl(roundRect(mlX, btnY, mlW, btnH, btnH / 2), T.surface, `fill-opacity="0.45" stroke="${T.text}" stroke-opacity="0.14"`)}`
          + `\n${pathEl(roundRect(mlX + 2, btnY + 2, ml1W - 2, btnH - 4, (btnH - 4) / 2), T.text, 'fill-opacity="0.12"')}`
          + `\n${textEl(mlX + 2 + ml1W / 2, baseline(btnY, btnH, 13.12), model.audioMyLinesSpeak, { size: 13.12, weight: 700, fill: T.text, anchor: 'middle' })}`
          + `\n${textEl(mlX + 4 + ml1W + ml2W / 2, baseline(btnY, btnH, 13.12), model.audioMyLinesListen, { size: 13.12, weight: 400, fill: T.text, anchor: 'middle' })}`;
        const togX = mlX + mlW;
        html += `\n${pathEl(roundRect(togX, rowTop, togW, togW, togW / 2), T.surface, `fill-opacity="0.6" stroke="${T.text}" stroke-opacity="0.16"`)}`
          + `\n${iconSvg('chevron-down', 16, T.text, togX + (togW - 16) / 2, rowTop + (togW - 16) / 2)}`;
      }
      return html;
    };
    const bandHtml = (bandTop) => pathEl(roundRect(AREA_X - 8, bandTop, AREA_W + 16, audioBarH, 24), T.surface, `fill-opacity="0.55" stroke="${T.text}" stroke-opacity="0.18"`);
    const btnY = y + hintRows.length * 15 + 14;
    if (!model.sceneMode) {
      endHtml += `\n${rowHtml(btnY, false)}`;
    } else if (VIEWPORT) {
      fixedBarHtml = `${bandHtml(VH - 12 - audioBarH)}\n${rowHtml(VH - audioBarH, true)}`;
    } else {
      endHtml += `\n${bandHtml(btnY - 12)}\n${rowHtml(btnY, true)}`;
    }
  }
  blocks.push({ html: endHtml, diffsBefore: diffs.length });

  const blockParts = [];
  for (const b of blocks) {
    if (animActive && b.diffsBefore > 0) {
      const times = ['0'], values = ['0 0'];
      let cum = 0;
      for (let k = 0; k < b.diffsBefore; k++) {
        cum += diffs[k].dh;
        times.push(frac(diffs[k].f));
        values.push(`0 ${r1(cum)}`);
      }
      blockParts.push(`<g><animateTransform attributeName="transform" type="translate" calcMode="discrete" values="${values.join(';')}" keyTimes="${times.join(';')}" dur="${durStr}s" repeatCount="indefinite"/>${b.html}</g>`);
    } else {
      blockParts.push(b.html);
    }
  }

  if (VIEWPORT) {
    // Scroll choreography: each batch's own line is brought to
    // ~30% of the visible height, the move finishing just before
    // its tap lands; after the last tap the view settles at the
    // bottom, where the Submit button has replaced the hint.
    // Scroll geometry is in grown coordinates: revealing a line
    // whose shown box is taller than its masked box pushes the
    // blocks below it down (the diffs steps), so a batch's line
    // sits lower at its tap than in the opening layout, and the
    // content's final bottom is contentH + the total growth.
    const totalGrowth = diffs.reduce((s, d) => s + d.dh, 0);
    const maxTravel = Math.max(0, contentH + totalGrowth - VH);
    const targets = batches.map((bt, b) => {
      const grownTop = (batchTop[b] != null ? batchTop[b] : contentH)
        + diffs.filter(d => d.b < b).reduce((s, d) => s + d.dh, 0);
      const t = grownTop - (HEADER_H + 0.30 * (VH - HEADER_H));
      return Math.min(Math.max(t, 0), maxTravel);
    });
    for (let i = 1; i < targets.length; i++) targets[i] = Math.max(targets[i], targets[i - 1]);
    const pts = [[0, 0]];
    batches.forEach((bt, b) => {
      const tapS = HOLD0 + b * TAP_STEP;
      pts.push([(tapS - 0.75) / totalS, b === 0 ? 0 : targets[b - 1]]);
      pts.push([(tapS - 0.05) / totalS, targets[b]]);
    });
    pts.push([(lastTapS + 0.2) / totalS, targets.length ? targets[targets.length - 1] : 0]);
    pts.push([(lastTapS + 0.95) / totalS, maxTravel]);
    pts.push([1, maxTravel]);
    const sTimes = pts.map(p => frac(p[0])).join(';');
    const sValues = pts.map(p => `0 ${r1(-p[1])}`).join(';');
    const content = out.splice(contentStart);
    content.push(...blockParts);
    out.push(`<g clip-path="url(#trScrollClip)"><g><animateTransform attributeName="transform" type="translate" calcMode="linear" values="${sValues}" keyTimes="${sTimes}" dur="${durStr}s" repeatCount="indefinite"/>${content.join('\n')}</g></g>`);
    // The pinned audio bar does not scroll with the content:
    // it sits at the screen's bottom edge, inside the session
    // group so it fades out with the session at the summary.
    if (fixedBarHtml) out.push(fixedBarHtml);
  } else {
    out.push(...blockParts);
  }

  // The summary screen (showTextPracticeSummary), painted from a
  // live driven session: a 300px column centred on the canvas —
  // logo, rating icon, title, the three stats, the chunk's recent-
  // scores curve (the new ratio appended, history capped at 20)
  // and the action buttons the frozen state offers.
  function paintSummary() {
    const parts = [];
    const cx = W / 2;
    const top = (H - 423) / 2;
    parts.push(`<g opacity="0.35">${stormLogoSvg(40, T.muted, cx - 20, top)}</g>`);
    const iconName = pctScore >= 80 ? 'trophy' : pctScore >= 50 ? 'flame' : 'book-open';
    parts.push(iconSvg(iconName, 32, LC[iconName], cx - 16, top + 63.5));
    parts.push(textEl(cx, baseline(top + 123, 33, 25.6), S('text_revision.session_complete'),
      { size: 25.6, weight: 700, fill: T.text, anchor: 'middle' }));
    const stats = [
      { val: `${knownCount}/${myTotal}`, lbl: S('text_revision.lines_known') },
      { val: `${pctScore}%`, lbl: S('flashcards.accuracy') },
      { val: ratingLabel, lbl: S('text_revision.rating') },
    ];
    const statW = stats.map(s => Math.max(textWidth(s.val, 32, 700), textWidth(s.lbl, 14, 400)));
    let sx = cx - (statW.reduce((a, b) => a + b, 0) + 32 * (stats.length - 1)) / 2;
    stats.forEach((s, i) => {
      const scx = sx + statW[i] / 2;
      parts.push(textEl(scx, baseline(top + 176, 41.7, 32), s.val, { size: 32, weight: 700, fill: T.accent, anchor: 'middle' }));
      parts.push(textEl(scx, baseline(top + 176 + 45.7, 18.2, 14), s.lbl, { size: 14, fill: T.text, anchor: 'middle' }));
      sx += statW[i] + 32;
    });
    const scores = [...model.recentScores, ratio].slice(-20);
    if (scores.length > 0) {
      parts.push(textEl(cx, baseline(top + 268, 18.75, 14.4), S('text_revision.chunk_recent_scores'),
        { size: 14.4, fill: T.text, anchor: 'middle' }));
      const gx = cx - 150, gy = top + 292;
      for (const [yy, tick] of [[8, '100%'], [32, '50%'], [56, '0%']]) {
        parts.push(`<line x1="${r1(gx + 34)}" y1="${r1(gy + yy)}" x2="${r1(gx + 296)}" y2="${r1(gy + yy)}" stroke="${T.border}" stroke-width="1"/>`);
        parts.push(textEl(gx + 29, gy + yy + 3, tick, { size: 10, fill: T.text, anchor: 'end' }));
      }
      const px = i => gx + 34 + (scores.length > 1 ? i * 262 / (scores.length - 1) : 0);
      const py = s => gy + 56 - s * 48;
      parts.push(`<polyline points="${scores.map((s, i) => `${r1(px(i))},${r1(py(s))}`).join(' ')}" fill="none" stroke="${T.accent}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`);
      scores.forEach((s, i) => {
        const last = i === scores.length - 1;
        parts.push(`<circle cx="${r1(px(i))}" cy="${r1(py(s))}" r="${last ? 4.5 : 3}" fill="${last ? T.accent : T.surface}" stroke="${T.accent}" stroke-width="2"/>`);
      });
    }
    const btnDefs = [];
    if (sameTextMore) btnDefs.push({ label: S('text_revision.continue_same_text'), style: 'accent' });
    if (anotherMore) btnDefs.push({ label: S('text_revision.continue_another'), style: 'outline' });
    btnDefs.push({ label: S('common.close'), style: 'outline' });
    for (const b of btnDefs) b.w = 64 + textWidth(b.label, 16, 500) + (b.style === 'accent' ? 0 : 2);
    let bx = cx - (btnDefs.reduce((a, b) => a + b.w, 0) + 12 * (btnDefs.length - 1)) / 2;
    const btnY = top + 380;
    for (const b of btnDefs) {
      if (b.style === 'accent') {
        parts.push(pathEl(roundRect(bx, btnY, b.w, 43, 10), T.accent));
        parts.push(textEl(bx + b.w / 2, baseline(btnY, 43, 16), b.label, { size: 16, weight: 500, fill: '#ffffff', anchor: 'middle' }));
      } else {
        parts.push(pathEl(roundRect(bx, btnY, b.w, 43, 10), 'none', `stroke="${T.border}"`));
        parts.push(textEl(bx + b.w / 2, baseline(btnY, 43, 16), b.label, { size: 16, weight: 500, fill: T.text, anchor: 'middle' }));
      }
      bx += b.w + 12;
    }
    return `<g>${visAnim('hidden;visible', `0;${frac(SUMMARY_S / totalS)}`)}${parts.join('\n')}</g>`;
  }

  if (animActive) {
    // The session fades via opacity, not visibility: the lines
    // animate their own visibility, and an animated visible on a
    // child overrides a hidden inherited from the group.
    const session = out.splice(sessionStart);
    out.push(`<g><animate attributeName="opacity" calcMode="discrete" values="1;0" keyTimes="0;${frac(SUMMARY_S / totalS)}" dur="${durStr}s" repeatCount="indefinite"/>${session.join('\n')}</g>`);
    out.push(paintSummary());
  }
  out.push('</svg>');
  const svg = out.join('\n');
  return PHONE ? phoneFrame(svg, T.bg) : svg;
}

// The canonical render: the demo texts at the frozen instant.
function extractDemoTextRevision() {
  return loadDemoTexts();
}

module.exports = { renderTextRevisionSvg, extractDemoTextRevision, buildModel, FONT_SUBSET, FONT_WOFF2_B64 };

if (require.main === module) {
  const cli = parseCli(process.argv.slice(2), ['dataset', 'out', 'width', 'height'], ['animate'],
    m => { console.error(m); process.exit(1); });
  const dataset = cli.dataset ?? 'generic';
  const outPath = cli.out ?? path.join(__dirname, '..', 'screenshots', 'revision-text.svg');
  const width = cli.width !== undefined ? Number(cli.width) : 1440;
  const height = cli.height !== undefined ? Number(cli.height) : 900;
  const animate = cli.animate === true;
  if (!(width > 0) || !(height > 0)) { console.error('width and height must be positive'); process.exit(1); }
  const data = dataset === 'showcase'
    ? JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'revision-text-svg-showcase.json'), 'utf-8'))
    : extractDemoTextRevision();
  fs.writeFileSync(outPath, renderTextRevisionSvg(data, { width, height, animate }));
  console.log(`generate-revision-text-svg: wrote ${outPath} (${fs.statSync(outPath).size} bytes)`);
}
