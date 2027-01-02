import { lucideIcon } from './icons.js';
import { t, getLang } from './i18n.js';
import state, { GENERAL_CATEGORY_COLOR, SHARED_CATEGORY as SHARED_CAT_CONST } from './state.js';
import { esc, escQ, renderMd, showToast, showConfirmAction, applySectionGrid, fetchAll, isTouchDevice, backfillCategoryColors, nextPaletteColor, autoResizeTextarea, onColorFor, interactionInProgress } from './utils.js';
import { createRefreshGate } from './refresh-cooldown.js';
import { scrollToAndHighlight, inlineEditText, initItemHoverDelay, initItemDragDrop, reorderItems, bulkSortOrder, initNavBtnReorder, snapshotBuckets, animateBucketsFromSnapshot, captureInnerScrollPositions, restoreInnerScrollPositions, animateItemRemoval, overflowActionsHtml } from './item-utils.js';
import { generateStorm, LOGO_DEFAULTS } from './logo.js';
import { parseSceneContent, splitSceneIntoChunks, sceneLineText, sceneLineSpokenText, sceneBlockText, sceneSpeakersEqual, groupLinesBySpeaker, buildRoleColorMap, persistTextEdit, leadingRevealCount, trailingRevealCount, getTextChunks, chunkPreviewText, isChunkDue, chunkReviseMode, applyChunkEdit, textLanguage } from './scene-parse.js';
import { paoCodeOrDefault, parsePaoCode, paoCodeDuplicates, paoInitials, paoNumberLabel, parsePaoImport, planPaoImport, formatPaoExport, PAO_ROLES, paoReflexItems, paoReflexCounts, planPaoReflexQueue, paoSuggestedRating, paoAppendLatency, paoScenesPossible, paoSceneDigits, scorePaoScene, makePaoLong, paoPulledReflexes, paoGridStates, paoReflexState, paoRoleWording, paoStatsMatchWording, PAO_SCENE_DIGITS, paoCapDigits } from './pao-pure.js';
import { planAudioRun, audioRunStartPos, audioRunBeatMs, audioRunScrollBehavior, audioRunSpeaksMine, createAudioRunState, audioRunEvent, readAudioMyLinesMode, writeAudioMyLinesMode, readAudioBarCollapsed, writeAudioBarCollapsed } from './audio-run-pure.js';
import { holdWakeLock, releaseWakeLock } from './wake-lock.js';
import { mountBucketPicker, closeBucketPicker } from './bucket-picker.js';
import { isSectionRow, normalizeSectionFields, buildSectionTree, pathLabelOf, pathSegmentsOf, descendantBucketIds, bucketIdsInScope, descendantsOf, siblingNameTaken, planNodeMove, resolveSectionPath, parseSectionPath, flattenTree, runDeckToSectionMigration, flashcardDragAllowed, starBucketCarriedFields } from './sections-pure.js';

// ===================================================================
// FLASHCARDS — Spaced Repetition (Algo-style intervals)
// ===================================================================

// ── SM-2 / Algo-style Spaced Repetition Core ──
// Ratings: 1=Again, 2=Hard, 3=Good, 4=Easy
// Stability ≈ target interval in days. Next review = stability days from now.
//
// Lapses follow Anki: Again on a review card puts it into relearning
// (one 10-minute step), and it comes back in-session once the step is
// due — never early: a card whose step has not elapsed waits for the
// next session. Good graduates it to 1 day, Easy to 4 days, Hard to
// 12 hours, Again repeats the step. There is deliberately no leech
// mechanism: no lapse counter, no suspension.
const RELEARN_STEP_MS = 10 * 60 * 1000; // one relearning step: 10 minutes
const RELEARN_STABILITY = 0.007;        // ≈10 minutes, in days
const GRADUATING_INTERVAL = 1;          // days after Good on a relearning card
const HARD_RELEARN_INTERVAL = 0.5;      // days after Hard on a relearning card: 12 hours (Anki: the average of the step and the graduating interval)
const EASY_INTERVAL = 4;                // days after Easy on a relearning card

const DECAY = 0.5;
const FACTOR = Math.pow(0.9, 1 / -DECAY) - 1; // ≈ 0.2346 — power forgetting curve constant

function clamp(x, lo, hi) { return Math.max(lo, Math.min(x, hi)); }
function daysBetween(d1, d2) { return (new Date(d2) - new Date(d1)) / 86400000; }

// Power forgetting curve (FSRS v5 style): R(S,S)=0.9 by construction.
// The one retrievability: Welcome's average reads this too.
function retrievability(S, lastReview, now) {
  if (!lastReview || !S) return 0;
  const t = daysBetween(lastReview, now);
  return Math.pow(t / S * FACTOR + 1, -DECAY);
}

// Interval ≈ stability (for 90% target retention)
function nextInterval(S) { return Math.max(1, Math.round(S)); }

// New card: initial stabilities per rating
function initStability(rating) {
  return [0.007, 1, 1, 4][rating - 1] || 1; // Again≈10min, Hard=1d, Good=1d, Easy=4d
}

// New card: initial difficulty (Easy→low, Again→high)
function initDifficulty(rating) {
  return clamp(7 - 1.5 * (rating - 1), 1, 10); // Again=7, Hard=5.5, Good=4, Easy=2.5
}

// Successful review: multiply stability by rating-dependent factor
function stabilityAfterSuccess(S, D, R, rating) {
  const baseMult = { 2: 0.7, 3: 2.5, 4: 2.5 }[rating] || 2.5;
  const easyBonus = rating === 4 ? 1.3 : 1.0;
  const diffFactor = clamp(1 + (5 - D) * 0.05, 0.75, 1.25); // easy cards grow faster
  return S * baseMult * easyBonus * diffFactor;
}

// Difficulty drifts toward 5 (mean reversion), adjusted by rating
function updateDifficulty(D, rating) {
  const delta = -(rating - 3) * 0.5; // Easy→-0.5, Good→0, Hard→+0.5, Again→+1.0
  const Dnew = D + delta;
  return clamp(Dnew * 0.9 + 5 * 0.1, 1, 10); // 10% mean reversion toward 5
}

function fuzz(interval) {
  if (interval < 2) return interval;
  return interval * (1 + (Math.random() - 0.5) * 0.1);
}

function fsrsUpdate(card, rating, now) {
  const isNew = !card.last_review || card.stability === 0;
  let S, D, relearning = 0, nextReview;
  if (isNew) {
    D = initDifficulty(rating); S = initStability(rating);
    const interval = fuzz(nextInterval(S));
    nextReview = new Date(now.getTime() + interval * 86400000);
  } else if (rating === 1) {
    // Lapse (Again on a review card): into relearning, not a 30% cut
    // of a multi-year interval. Due again after one 10-minute step.
    S = RELEARN_STABILITY;
    D = updateDifficulty(card.difficulty, rating);
    relearning = 1;
    nextReview = new Date(now.getTime() + RELEARN_STEP_MS);
  } else if (card.relearning) {
    // In relearning: Good/Easy graduate, Hard graduates at 12 hours,
    // Again repeats the step.
    D = updateDifficulty(card.difficulty, rating);
    if (rating === 3) {
      S = GRADUATING_INTERVAL;
      nextReview = new Date(now.getTime() + GRADUATING_INTERVAL * 86400000);
    } else if (rating === 4) {
      S = EASY_INTERVAL;
      nextReview = new Date(now.getTime() + fuzz(EASY_INTERVAL) * 86400000);
    } else if (rating === 2) {
      S = HARD_RELEARN_INTERVAL;
      nextReview = new Date(now.getTime() + HARD_RELEARN_INTERVAL * 86400000);
    } else {
      S = RELEARN_STABILITY;
      relearning = 1;
      nextReview = new Date(now.getTime() + RELEARN_STEP_MS);
    }
  } else {
    const R = retrievability(card.stability, card.last_review, now.toISOString());
    S = stabilityAfterSuccess(card.stability, card.difficulty, R, rating);
    D = updateDifficulty(card.difficulty, rating);
    const interval = fuzz(nextInterval(S));
    nextReview = new Date(now.getTime() + interval * 86400000);
  }
  return {
    stability: Math.round(S * 100) / 100,
    difficulty: Math.round(D * 100) / 100,
    relearning,
    last_review: now.toISOString(),
    next_review: nextReview.toISOString(),
    review_count: (card.review_count || 0) + 1,
  };
}

// ── State ──
let allCards = [];
let allDrafts = [];
let allTexts = [];
let allChunkProgress = [];
let allPaoEntries = [];
let allPaoStats = [];
let sessionActive = false;
let sessionQueue = [];
let sessionRelearning = []; // lapsed cards waiting out their 10-min step
let sessionRatedIds = new Set(); // unique cards rated this session (summary count)
let sessionDone = 0;
let sessionCorrect = 0;
let sessionTotal = 0;
let sessionScope = null; // '__all', a section id, or a deck id
let trSessionActive = false;
let trSessionScope = null; // '__all', a section id, or a deck id
let trSessionTextId = null;
let trFreePractice = false;      // extra practice: revision without scheduling updates
let trFreePracticeLastChunk = null; // chunk_index just practiced (excluded from re-sampling)
let trAllChunks = false;         // this session covers every chunk of the text
let trAllChunksFrom = 0;       // first chunk index covered by this all-chunks session (0 = from the start)
let trSessionChunks = [];        // [{ chunk, mode }] in order, for an all-chunks session
let trSubmitting = false;        // a revision submit is in flight: further Submit/Stop taps are ignored until it lands or fails
let trPersistedChunkPos = new Set(); // all-chunks positions already saved in this session (a failed save retries after these, never re-scores them)
let trSessionResults = [];           // all-chunks result rows accumulated across submit attempts, for the summary

// ── Deck table state ──
// Decks live in the flashcard_decks DB table. Loaded into maps for fast lookup.
const SHARED_CATEGORY = SHARED_CAT_CONST;
let _deckMap = new Map();     // id → row
let _deckByName = new Map();  // name → row (backward compat)
let _defaultDeckId = null;    // protected default row
let _sharedDeckId = null;     // protected __shared__ row
let _draftNavIndex = 0;      // position of the Draft chip among the top-level nav roots (0 = first, the historical spot); persisted in settings as flash_draft_nav_index
let _deckTree = null;         // buildSectionTree over deck rows (sections + buckets)
const FLASH_SECTION_DEFAULT_COLOR = '#3b82f6';

// ── Pure draft-position helpers ──
// The Draft deck is not a flashcard_decks row, so its position among
// the top-level nav roots lives in settings (flash_draft_nav_index),
// not in sort_order. 0 = first, the historical spot.
function clampDraftNavIndex(index, rootCount) {
  const i = Number.isFinite(index) ? index : 0;
  return Math.min(Math.max(i, 0), rootCount);
}
function draftIndexInOrder(orderedIds) {
  return orderedIds.indexOf('__drafts');
}
// ── End pure draft-position helpers ──

// ── Pure chunk-score helpers ──
// A chunk keeps its last 20 revision scores (ratios 0..1, oldest
// first) in recent_scores, stored as a JSON string. Both scheduled
// reviews and free practice append; free practice leaves the FSRS
// schedule untouched, the score list is not.
const CHUNK_SCORE_HISTORY = 20;
function parseRecentScores(value) {
  if (Array.isArray(value)) return value.filter(n => Number.isFinite(n) && n >= 0 && n <= 1).slice(-CHUNK_SCORE_HISTORY);
  if (typeof value === 'string') {
    try { return parseRecentScores(JSON.parse(value)); } catch { return []; }
  }
  return [];
}
function appendRecentScore(scores, ratio) {
  if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) return parseRecentScores(scores);
  return [...parseRecentScores(scores), ratio].slice(-CHUNK_SCORE_HISTORY);
}
function latestChunkScore(scores) {
  const list = parseRecentScores(scores);
  return list.length ? list[list.length - 1] : null;
}
function scorePct(ratio) {
  return ratio === null || ratio === undefined ? null : Math.round(ratio * 100);
}
// Curve of the last scores for the end-of-revision summary: one point
// per session, oldest first. Returns [] when there is no curve to draw
// (fewer than two scores). The viewBox is fixed; the SVG scales. The
// y-axis carries a 0/50/100% scale with faint gridlines.
const SCORE_CURVE_WIDTH = 300, SCORE_CURVE_HEIGHT = 64;
const SCORE_CURVE_PLOT = { left: 34, right: 296, top: 8, bottom: 56 };
function scoreCurvePoints(scores) {
  const list = parseRecentScores(scores);
  if (list.length < 2) return [];
  const p = SCORE_CURVE_PLOT;
  return list.map((ratio, i) => ({
    x: p.left + (i * (p.right - p.left)) / (list.length - 1),
    y: p.bottom - ratio * (p.bottom - p.top),
    pct: scorePct(ratio),
  }));
}
function scoreCurveSvg(scores) {
  const pts = scoreCurvePoints(scores);
  if (pts.length < 2) return '';
  const p = SCORE_CURVE_PLOT;
  const ticks = [100, 50, 0].map(v => {
    const y = p.bottom - (v / 100) * (p.bottom - p.top);
    return `<line class="tr-score-curve-grid" x1="${p.left}" x2="${p.right}" y1="${y}" y2="${y}" /><text class="tr-score-curve-tick" x="${p.left - 5}" y="${y + 3}" text-anchor="end">${v}%</text>`;
  }).join('');
  const line = pts.map(q => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(' ');
  const dots = pts.map((q, i) =>
    `<circle class="tr-score-curve-dot${i === pts.length - 1 ? ' tr-score-curve-dot-last' : ''}" cx="${q.x.toFixed(1)}" cy="${q.y.toFixed(1)}" r="${i === pts.length - 1 ? 4.5 : 3}"><title>${q.pct}%</title></circle>`).join('');
  return `<svg class="tr-score-curve" viewBox="0 0 ${SCORE_CURVE_WIDTH} ${SCORE_CURVE_HEIGHT}" role="img" aria-label="Recent scores">${ticks}<polyline class="tr-score-curve-line" points="${line}" />${dots}</svg>`;
}
// ── End pure chunk-score helpers ──

// ── Pure chunk-progress repair helpers ──
// Delta repair for text_line_progress (v2.32.200): the 2026-11-28
// Intégrale wipe showed the old delete-all repair destroys FSRS state
// on a bare count mismatch — one missing row was enough to delete all
// 37 rows, 4 of them reviewed. Repair is now keyed by chunk_index:
// keep every existing row, insert blanks only for missing indexes,
// and delete only surplus rows that carry no review state. A surplus
// row that DOES carry state is preserved in storage (never deleted
// here) and only left out of the in-memory working set, so it renders
// nothing extra and resumes if the chunking grows back to cover it.
// The deliberate invalidation in persistTextEdit (scene-parse.js) is
// the only path that drops reviewed progress, and is unchanged.
function chunkHasReviewState(row) {
  if (!row) return false;
  if (row.last_review || row.next_review) return true;
  if ((row.review_count || 0) > 0) return true;
  if ((row.stability || 0) > 0) return true;
  // Free practice writes scores without touching scheduling, so a
  // score history alone is review state too. A chunk-edit reset
  // (stability 0, difficulty 5, review_count 0, no last/next/scores)
  // is deliberately NOT state: difficulty 5 is just the reset default.
  return parseRecentScores(row.recent_scores).length > 0;
}
function planChunkProgressRepair(existing, chunkCount) {
  const kept = [];
  const keptByIndex = new Map();
  const insertIndexes = [];
  const deleteRowIds = [];
  const preservedRows = [];
  const dropRow = (row) => {
    // A row without an id cannot be deleted by id; leaving it in
    // storage is the safe side — it is excluded from memory either way.
    if (chunkHasReviewState(row)) preservedRows.push(row);
    else if (row.id != null) deleteRowIds.push(row.id);
  };
  for (const row of existing || []) {
    const idx = row.chunk_index;
    const inRange = Number.isInteger(idx) && idx >= 0 && idx < chunkCount;
    if (!inRange) { dropRow(row); continue; }
    if (!keptByIndex.has(idx)) { keptByIndex.set(idx, row); kept.push(row); continue; }
    const current = keptByIndex.get(idx);
    if (!chunkHasReviewState(current) && chunkHasReviewState(row)) {
      // Duplicate index: prefer the reviewed copy; the blank first
      // copy is the one that may go.
      keptByIndex.set(idx, row);
      kept[kept.indexOf(current)] = row;
      dropRow(current);
    } else {
      dropRow(row);
    }
  }
  for (let idx = 0; idx < chunkCount; idx++) if (!keptByIndex.has(idx)) insertIndexes.push(idx);
  return { kept, insertIndexes, deleteRowIds, preservedRows };
}
// ── End pure chunk-progress repair helpers ──

// ── Pure all-chunks session helpers ──
// Line states in reveal order: { pos, kind, state } where pos is the
// chunk's position in the session, kind is 'mine' | 'cue' | 'dir', and
// state is 'known' | 'failed' | 'shown' | 'masked'.
function lastCompletedChunkPos(lineStates) {
  // Reveal is strictly in order, so the masked lines form a suffix: every
  // chunk before the first masked line is complete.
  for (const s of lineStates) {
    if (s.state === 'masked') return s.pos - 1;
  }
  return lineStates.length ? lineStates[lineStates.length - 1].pos : -1;
}
function chunkLineStats(lineStates, pos) {
  let known = 0, total = 0;
  for (const s of lineStates) {
    if (s.pos !== pos || s.kind !== 'mine') continue;
    total++;
    if (s.state === 'known') known++;
  }
  return { known, total };
}
// ── End pure all-chunks session helpers ──

// ── Pure text-practice line helpers ──
// Click cycle on a revealed line: an own line goes known -> failed ->
// roll back (hide it and every line after it, so the passage from that
// point can be revised again in place); cue and direction lines are
// never evaluated, so a click on one rolls back at once.
function revealedLineClickAction(kind, isKnown) {
  if (kind === 'mine') return isKnown ? 'mark-failed' : 'rollback';
  return 'rollback';
}
// The one exception to the cycle: an own line carrying the
// recogniser's own 'failed' verdict flips back to known on the
// first tap. Every other state in the cycle was put there by a
// tap, so a tap moving it forward is the user's own grading; the
// ASR verdict is a machine judgement the user may simply
// disagree with (a misheard homophone fails a line he said
// correctly), and the flip is its in-place correction — the
// line then stands as a plain known line and cycles like one.
function asrFailedFlipApplies(kind, isFailed, asrVerdict) {
  return kind === 'mine' && isFailed && asrVerdict === 'failed';
}
// Bullets placeholder for a masked line: one bullet per ~6 characters
// of each part, so the shape hints at the line's length without
// revealing any of its words.
function maskedLineBullets(plain) {
  return (plain || '').split('\n')
    .map(part => '• '.repeat(Math.max(1, Math.ceil(part.length / 6))))
    .join('<br>');
}
// ── End pure text-practice line helpers ──

async function loadFlashcardDecks() {
  const { data, error } = await state.db.from('flashcard_decks').select('*').order('sort_order', { ascending: true });
  if (error) { console.warn('loadFlashcardDecks error:', error); return; }
  _deckMap.clear();
  _deckByName.clear();
  _defaultDeckId = null;
  _sharedDeckId = null;
  for (const row of (data || [])) {
    normalizeSectionFields(row);
    _deckMap.set(row.id, row);
    // First wins: with sibling-scoped names, two decks in different
    // sections can share a name, and legacy name lookups (cards/texts
    // without deck_id, draft proposals) must resolve stably to the
    // oldest one instead of drifting to the newest duplicate.
    if (!_deckByName.has(row.name)) _deckByName.set(row.name, row);
    if (row.is_protected && row.name === SHARED_CATEGORY) _sharedDeckId = row.id;
    else if (row.is_protected && row.name !== SHARED_CATEGORY) _defaultDeckId = row.id;
  }
  _deckTree = buildSectionTree([..._deckMap.values()]);
  // Draft nav position (settings key; default 0 = first).
  try {
    const { data } = await state.db.from('settings').select('value').eq('key', 'flash_draft_nav_index');
    _draftNavIndex = clampDraftNavIndex(parseInt(data?.[0]?.value ?? '0', 10), _deckTree.roots.length);
  } catch { _draftNavIndex = 0; }
  await backfillCategoryColors('flashcard_decks', _deckMap);
}

function getDeckTree() {
  if (!_deckTree) _deckTree = buildSectionTree([..._deckMap.values()]);
  return _deckTree;
}

// Item count for one deck bucket (cards, texts, or filled PAO cells).
function deckItemCount(deckId) {
  const type = getDeckType(deckId);
  if (type === 'text') return allTexts.filter(tx => deckIdForText(tx) === deckId).length;
  if (type === 'pao') return paoEntriesOf(deckId).length;
  return allCards.filter(c => deckIdForCard(c) === deckId).length;
}

function paoEntriesOf(deckId) {
  return allPaoEntries.filter(r => r.deck_id === deckId);
}

// Item count for a section node: the sum over its descendant buckets.
function deckSectionItemCount(node) {
  return descendantBucketIds(node).reduce((sum, id) => sum + deckItemCount(id), 0);
}

function getFlashcardDecks() { return _deckMap; }

// ── Deck helpers ──
function getDeckColorById(deckId) { return _deckMap.get(deckId)?.color || FLASH_DEFAULT_COLOR; }
function getDeckShortname(deckId) { return _deckMap.get(deckId)?.shortname || ''; }
function getDeckName(deckId) { return _deckMap.get(deckId)?.name ?? ''; }
function getDeckDisplayName(deckId) {
  const deck = _deckMap.get(deckId);
  if (!deck) return t('common.category_default');
  if (deck.name === '') return t('common.category_default');
  if (deck.name === SHARED_CATEGORY) return t('sharing.shared');
  return deck.name;
}
function deckIdForCard(card) { return card.deck_id || _deckByName.get(card.deck ?? '')?.id || _defaultDeckId; }
function deckIdForText(text) { return text.deck_id || _deckByName.get(text.deck ?? '')?.id || _defaultDeckId; }

// Backward-compat: accepts name or ID
const FLASH_DEFAULT_COLOR = '#8b5cf6';
function getDeckColor(nameOrId) {
  if (_deckMap.has(nameOrId)) return _deckMap.get(nameOrId).color || FLASH_DEFAULT_COLOR;
  const byName = _deckByName.get(nameOrId);
  if (byName) return byName.color || FLASH_DEFAULT_COLOR;
  return FLASH_DEFAULT_COLOR;
}

function getFlashShortname(nameOrId) {
  if (_deckMap.has(nameOrId)) return _deckMap.get(nameOrId).shortname || '';
  const byName = _deckByName.get(nameOrId);
  if (byName) return byName.shortname || '';
  return '';
}

const DRAFT_COLOR = '#6b7280';

// ── Data Loading ──
// No cooldown — the gate is here for its hold and its serialising: an
// external reload waits out an edit, drag or typed draft/feedback box
// and replays after, and one landing behind a run queues one successor
// instead of painting over it out of order.
const refreshFlashcards = createRefreshGate(loadFlashcards, { cooldownMs: 0, held: interactionInProgress });

async function loadFlashcards() {
  if (!state.db.connected) return;
  await loadFlashcardDecks();
  allCards = await fetchAll(() => state.db.from('flashcards').select('*').order('created_at'));
  allDrafts = await fetchAll(() => state.db.from('flashcard_notes').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: false }));
  try {
    allTexts = await fetchAll(() => state.db.from('texts').select('*').order('created_at'));
  } catch (e) { allTexts = []; }
  try {
    allPaoEntries = await fetchAll(() => state.db.from('pao_entries').select('*').order('number'));
  } catch (e) { allPaoEntries = []; }
  try {
    allPaoStats = await fetchAll(() => state.db.from('pao_stats').select('*'));
  } catch (e) { allPaoStats = []; }
  // A failed progress read must never be mistaken for an empty progress
  // table: auto-repair only runs when the read actually succeeded, so a
  // transient backend error can't trigger blank inserts that would wipe
  // real FSRS state.
  let progressReadOk = false;
  try {
    allChunkProgress = await fetchAll(() => state.db.from('text_line_progress').select('*').order('chunk_index'));
    progressReadOk = true;
  } catch (e) { allChunkProgress = []; }
  // Delta auto-repair: progress rows must match the current chunking,
  // keyed by chunk_index. Keep every existing row, insert blanks only
  // for missing indexes, and delete only surplus rows that carry no
  // review state — a bare count mismatch must never wipe reviewed
  // chunks (Intégrale, 2026-11-28: 37 rows deleted over one missing
  // row). Surplus rows that do carry state stay in storage and are
  // only left out of the in-memory working set; the deliberate
  // invalidation in persistTextEdit is the path that drops them.
  // Backend mutations are error-checked: in-memory state is only
  // touched after successful writes, otherwise the next load retries.
  if (progressReadOk) for (const tx of allTexts) {
    if (!tx.content) continue;
    const existing = allChunkProgress.filter(ch => ch.text_id === tx.id);
    const chunkCount = getTextChunks(tx).length;
    const plan = planChunkProgressRepair(existing, chunkCount);
    if (plan.insertIndexes.length === 0 && plan.deleteRowIds.length === 0 && plan.preservedRows.length === 0) continue;
    if (plan.preservedRows.length > 0) {
      console.warn(`[DeLaClaw] chunk progress: preserving ${plan.preservedRows.length} state-carrying surplus row(s) for text ${tx.id} (chunking now ${chunkCount} chunks)`);
    }
    try {
      for (const rowId of plan.deleteRowIds) {
        const { error: delError } = await state.db.from('text_line_progress').delete().eq('id', rowId);
        if (delError) throw delError;
      }
      let inserted = [];
      if (plan.insertIndexes.length > 0 && state.db.connected) {
        const rows = plan.insertIndexes.map(idx => ({ text_id: tx.id, chunk_index: idx }));
        const { data, error: insError } = await state.db.from('text_line_progress').insert(rows).select('*');
        if (insError) throw insError;
        inserted = data || [];
      }
      // In-memory state only after successful writes: kept rows plus
      // the inserted blanks; preserved surplus rows stay in storage
      // but out of the working set, and deleted rows drop out.
      const keptSet = new Set(plan.kept);
      allChunkProgress = allChunkProgress.filter(ch => ch.text_id !== tx.id || keptSet.has(ch));
      if (inserted.length > 0) allChunkProgress.push(...inserted);
    } catch (_) { /* silent — will retry next load */ }
  }
  // Score history arrives as a JSON string (or is missing on rows
  // written before the column existed); keep one in-memory shape.
  for (const ch of allChunkProgress) ch.recent_scores = parseRecentScores(ch.recent_scores);
  // Decks already loaded via loadFlashcardDecks() above
  if (state.currentView === 'flashcards') renderFlashcards();
}

// ── Deck Nav Buttons ──
// ── Deck Type helpers ──
// A deck is 'flashcard', 'text' or 'pao', stored on the deck row at
// creation. Legacy rows without a stored type fall back to inferring
// from content; PAO rows always carry the type (the grid is empty at
// creation, so content could never say so), and the entry check only
// covers a row whose type was lost.
function getDeckType(deckId) {
  const row = _deckMap.get(deckId);
  if (['text', 'flashcard', 'pao'].includes(row?.deck_type)) return row.deck_type;
  const hasCards = allCards.some(c => deckIdForCard(c) === deckId);
  const hasTexts = allTexts.some(tx => deckIdForText(tx) === deckId);
  // If somehow several (shouldn't happen), prefer flashcard
  if (hasCards) return 'flashcard';
  if (hasTexts) return 'text';
  if (allPaoEntries.some(r => r.deck_id === deckId)) return 'pao';
  return 'flashcard'; // default
}

function deckTypeIcon(type, size, color) {
  return lucideIcon(type === 'text' ? 'book-open' : type === 'pao' ? 'layout-grid' : 'layers', size, color);
}

// ── Practice scopes ──
// One scope language for every revision button: '__all' is the root,
// a section id covers its whole subtree, and a deck id covers itself.
// The toolbar is therefore the root case, not a separate pool. Drafts
// are not a deck row, so they never enter a scope; the default and
// shared buckets do. Type filtering also keeps an invisible legacy
// card in a text deck (or the reverse) out of the session, and PAO
// decks out of both pools: a grid trains on its own (the entry points
// below only ever hand training a deck), so no flashcard or text
// session ever serves it.
function practiceDeckIds(scope, type) {
  return bucketIdsInScope(getDeckTree(), scope).filter(id => getDeckType(id) === type);
}
function cardsInPracticeScope(scope) {
  const ids = new Set(practiceDeckIds(scope, 'flashcard'));
  return allCards.filter(c => ids.has(deckIdForCard(c)));
}
function textsInPracticeScope(scope) {
  const ids = new Set(practiceDeckIds(scope, 'text'));
  return allTexts.filter(tx => ids.has(deckIdForText(tx)));
}
function isNewOrDue(item, now) {
  return !item.last_review || !item.next_review || new Date(item.next_review) <= now;
}
function practiceCounts(items, now) {
  return {
    newCount: items.filter(item => !item.last_review).length,
    dueCount: items.filter(item => item.last_review && (!item.next_review || new Date(item.next_review) <= now)).length,
  };
}

// Progress rows a revision picker can actually serve. A scene chunk
// with none of the focus role's lines stays on the chunk bar, but it
// must not inflate due/new counts or keep a Continue button alive.
function revisableChunkProgress(tx) {
  const progress = allChunkProgress.filter(ch => ch.text_id === tx.id);
  if (!tx.focus_role) return progress;
  const chunks = getTextChunks(tx);
  return progress.filter(ch => chunkHasRoleLines(tx, ch.chunk_index, chunks));
}
function textPracticePool(scope, now) {
  return textsInPracticeScope(scope).flatMap(tx => revisableChunkProgress(tx)
    .filter(ch => isNewOrDue(ch, now))
    .map(chunk => ({ chunk, text: tx })));
}

// Every PAO grid in a scope with the numbers its entry points show:
// filled cells and the reflex counts (due / new / total) the training
// menu itself reads, from the same pure helpers — a toolbar, section
// or Welcome count can never disagree with the menu it opens. Empty
// grids are listed too (filled 0): the toolbar button exists because
// a grid does, and says why there is nothing to train yet, while
// Welcome only ever shows grids with cells in them.
function paoTrainingDecks(scope = '__all', now = new Date()) {
  return practiceDeckIds(scope, 'pao').map(id => {
    const entries = paoEntriesOf(id);
    const counts = paoReflexCounts(paoReflexItems(entries, paoStatsOf(id)), now);
    return { id, name: getDeckDisplayName(id), color: getDeckColorById(id),
      filled: entries.length, ...counts };
  });
}
function getPaoTrainingDecks() { return paoTrainingDecks(); }

// The Memory toolbar's PAO button, beside Flashcards and Texts and
// labelled like them (no count — the toolbar never counted). It is
// in the static markup hidden, and only a PAO grid anywhere in the
// tree shows it; a page with no grid never mentions PAO.
function updatePaoToolbarButton() {
  const btn = document.getElementById('flashcardPaoPracticeBtn');
  if (!btn) return;
  btn.style.display = paoTrainingDecks().length ? '' : 'none';
  const lbl = btn.querySelector('.btn-label');
  if (lbl) lbl.textContent = t('pao.toolbar');
  btn.title = t('pao.train');
}

// A section carries one practice pill per deck type anywhere below
// it, even at zero: the pill is the section's revision entry point,
// and zero clicks through to the caught-up notice like the toolbar.
function sectionPracticeButtons(sectionId) {
  const now = new Date();
  const buttons = [];
  if (practiceDeckIds(sectionId, 'flashcard').length) {
    const counts = practiceCounts(cardsInPracticeScope(sectionId), now);
    buttons.push(`<button class="fc-practice-btn" data-action="start-practice" data-scope="${esc(sectionId)}" title="${t('flashcards.practice')}">${lucideIcon('play', 14, 'currentColor')} ${counts.newCount + counts.dueCount}</button>`);
  }
  if (practiceDeckIds(sectionId, 'text').length) {
    const chunks = textsInPracticeScope(sectionId).flatMap(tx => revisableChunkProgress(tx));
    const counts = practiceCounts(chunks, now);
    buttons.push(`<button class="fc-practice-btn tr-practice-btn" data-action="start-text-practice" data-scope="${esc(sectionId)}" title="${t('text_revision.practice')}">${lucideIcon('book-open', 14, 'currentColor')} ${counts.newCount + counts.dueCount}</button>`);
  }
  const paoDecks = paoTrainingDecks(sectionId, now);
  if (paoDecks.length) {
    const ready = paoDecks.reduce((a, d) => a + d.due + d.fresh, 0);
    buttons.push(`<button class="fc-practice-btn" data-action="open-pao-training-entry" data-scope="${esc(sectionId)}" title="${esc(t('pao.train'))}">${lucideIcon('layout-grid', 14, 'currentColor')} ${ready}</button>`);
  }
  return buttons.join('');
}

// One deck as a picker row (bucket-picker.js): its colour dot, the
// section path muted ahead of the name. Memory has no masking, so no
// dots and no eye here — the plain path is the truth.
function deckPickerOption(node, tree, value = node.id) {
  const segments = pathSegmentsOf(node, tree.byId);
  if (!segments[segments.length - 1]) segments[segments.length - 1] = getDeckDisplayName(node.id);
  return {
    value,
    name: segments[segments.length - 1] || '',
    path: segments.slice(0, -1).join(' > '),
    color: node.row.color || FLASH_DEFAULT_COLOR,
  };
}

// Deck options for the edit modals: only same-type buckets, never
// __shared__ and never sections (bucket-only pickers). A card in a
// text deck (or a text in a flashcard deck) would be invisible, since
// deck buckets render by deck type — so cross-type moves are excluded.
// Labels carry the section path, so two same-name decks in different
// sections are distinguishable (values are ids, so the choice is exact).
function deckOptionsForEdit(type, currentDeckId) {
  const tree = getDeckTree();
  // Tree display order (DFS), so decks inside a section sit under it
  // in the picker instead of interleaving by global sort_order.
  return flattenTree(tree.roots)
    .filter(n => n.kind === 'bucket')
    .map(n => n.row)
    .filter(d => d.id !== _sharedDeckId && getDeckType(d.id) === type)
    .map(d => deckPickerOption(tree.byId.get(d.id), tree));
}

// __shared__ deck is shown only when it has items
function hasSharedDeckItems() {
  return allCards.some(c => deckIdForCard(c) === _sharedDeckId) || allTexts.some(tx => deckIdForText(tx) === _sharedDeckId);
}

function renderDeckNavButtons() {
  const container = document.getElementById('flashcardNavButtons');
  if (!container) return;
  const tree = getDeckTree();
  const showShared = hasSharedDeckItems();
  // Top-level nav only: sections and top-level buckets, in tree order.
  // Section buttons navigate to the section block; their count is the
  // sum over descendant buckets. The shared deck stays in nav only
  // while it has items, like before.
  const roots = tree.roots.filter(n => n.kind !== 'bucket' || n.id !== _sharedDeckId || showShared);

  // Draft button sits at its stored position among the top-level roots
  // (0 = first, the historical spot). It is a top-level root itself and
  // can never move into a section (cross-drop refuses it: it is not a
  // tree node, so canDrop returns false).
  const draftBtn = `<button class="category-nav-btn" style="--cat-color:${DRAFT_COLOR}" data-action="navigate-to-flash-deck" data-deck="__drafts">${lucideIcon('file-edit', 14, DRAFT_COLOR)} ${t('flashcards.draft')} (${allDrafts.length})</button>`;

  const rootBtns = roots.map(node => {
    const row = node.row;
    const color = row.color || FLASH_DEFAULT_COLOR;
    if (node.kind === 'section') {
      const display = row.shortname || row.name || '';
      return `<button class="category-nav-btn" style="--cat-color:${color}" data-action="navigate-to-flash-section" data-deck="${esc(row.id)}" title="${esc(row.name || '')}">${lucideIcon('folder', 12, color)} ${esc(display)} (${deckSectionItemCount(node)})</button>`;
    }
    const deckId = row.id;
    const sn = getDeckShortname(deckId);
    const display = sn || getDeckDisplayName(deckId);
    const type = getDeckType(deckId);
    const icon = deckTypeIcon(type, 12, color);
    return `<button class="category-nav-btn" style="--cat-color:${color}" data-action="navigate-to-flash-deck" data-deck="${esc(deckId)}" title="${esc(getDeckDisplayName(deckId))}">${icon} ${esc(display)} (${deckItemCount(deckId)})</button>`;
  });
  rootBtns.splice(clampDraftNavIndex(_draftNavIndex, rootBtns.length), 0, draftBtn);
  const html = rootBtns.join('');

  container.innerHTML = html;
}

window.navigateToFlashDeck = function(deck) {
  const el = document.getElementById(deck === '__drafts' ? 'flashDraftsDeck' : `flashDeck-${deck}`);
  scrollToAndHighlight(el, null);
};

window.navigateToFlashSection = function(sectionId) {
  const el = document.getElementById(`flashSection-${sectionId}`);
  const color = _deckMap.get(sectionId)?.color || FLASH_SECTION_DEFAULT_COLOR;
  scrollToAndHighlight(el, color);
};

// Fire-and-forget upsert of the Draft nav position (mirrors main.js
// _persistSetting, which flashcards.js cannot import).
function _persistDraftNavIndex() {
  if (!state.db?.connected) return;
  state.db.from('settings').upsert({ key: 'flash_draft_nav_index', value: String(_draftNavIndex), updated_at: new Date().toISOString() }, { onConflict: 'key' }).then(({ error }) => {
    if (error) console.warn('Could not save draft nav position:', error.message);
  });
}

// Renumber exactly the ids passed (top-level roots from the nav, or one
// section's children from its chips row) — sort_order is per parent.
async function reorderDeckSiblings(orderedIds) {
  // The Draft deck has no flashcard_decks row: when the new order
  // includes it, its position among the top-level roots is stored in
  // settings instead of sort_order. A reorder from a section's chips
  // row never contains it, so the stored position is untouched there.
  const draftAt = draftIndexInOrder(orderedIds);
  if (draftAt !== -1) {
    _draftNavIndex = draftAt;
    _persistDraftNavIndex();
  }
  const reorderable = orderedIds.filter(id => id !== '__drafts' && id !== _sharedDeckId);
  const deckRows = reorderable.map(id => _deckMap.get(id)).filter(Boolean);
  const updates = [];
  deckRows.forEach((d, i) => {
    if (Number(d.sort_order ?? 0) !== i) updates.push({ id: d.id, sort_order: i });
    d.sort_order = i;
  });
  await bulkSortOrder('flashcard_decks', updates);
  await loadFlashcardDecks();
  const grid = document.getElementById('flashcardGrid');
  const snapshot = snapshotBuckets(grid);
  renderFlashcards();
  animateBucketsFromSnapshot(grid, snapshot, 600);
  showToast(t('toast.reordered'), 'success');
}

/** Cross-section chip drag — mirrors listNavCrossDrop in lists.js. */
function flashDeckCrossDrop() {
  return {
    rootEl: document.getElementById('flashcardsView'),
    rowOwner: (rowEl) => rowEl.id === 'flashcardNavButtons' ? null
      : rowEl.id.startsWith('flashSectionChips-') ? rowEl.id.slice('flashSectionChips-'.length) : undefined,
    canDrop: (dragId, parentId) => {
      const node = getDeckTree().byId.get(dragId);
      if (!node) return false;
      // Protected decks (default, shared) never move into a section.
      if (node.row.is_protected) return false;
      if ((node.parentId || null) === (parentId || null)) return false;
      return !planNodeMove([..._deckMap.values()], dragId, parentId, null).error;
    },
    onMove: (dragId, parentId, beforeId) => moveDeckNodeToParent(dragId, parentId, beforeId),
  };
}

async function moveDeckNodeToParent(dragId, parentId, beforeId) {
  const plan = planNodeMove([..._deckMap.values()], dragId, parentId, beforeId);
  if (plan.error || !plan.updates?.length) return;
  const grid = document.getElementById('flashcardGrid');
  const snapshot = snapshotBuckets(grid);
  for (const u of plan.updates) {
    await state.db.from('flashcard_decks').update({ parent_id: u.parent_id, sort_order: u.sort_order }).eq('id', u.id);
  }
  await refreshFlashcards();
  animateBucketsFromSnapshot(grid, snapshot, 600);
}

function initFlashDeckNavBtnReorder() {
  // Only the shared deck stays frozen; the Draft chip is draggable
  // among the top-level roots (it can never enter a section: cross-drop
  // refuses it, see flashDeckCrossDrop).
  const skipIds = new Set();
  if (_sharedDeckId) skipIds.add(_sharedDeckId);
  initNavBtnReorder('flashcardNavButtons', {
    idAttr: 'deck',
    skipIds,
    onReorder: reorderDeckSiblings,
    crossDrop: flashDeckCrossDrop(),
  });
}

function initFlashSectionNavBtnReorder(sectionId) {
  initNavBtnReorder('flashSectionChips-' + sectionId, {
    idAttr: 'deck',
    skipIds: new Set(),
    onReorder: reorderDeckSiblings,
    crossDrop: flashDeckCrossDrop(),
  });
}

// ── Search State ──
let searchQuery = '';
let flashcardFilter = 'all';

// ── Main Render ──
function setFlashcardFilter(filter) {
  flashcardFilter = filter;
  document.querySelectorAll('#flashcardFilters .filter-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.filter === filter);
  });
  renderFlashcards();
}

function renderFlashcards() {
  updatePaoToolbarButton();
  renderDeckNavButtons();
  initFlashDeckNavBtnReorder();
  renderAllBuckets();
}

// Render one tree level: sections become section blocks, buckets become
// deck buckets. Under a search query a section shows only when its own
// name matches or one of its descendant decks renders something.
function renderFlashLevel(nodes, q) {
  let html = '';
  for (const node of nodes) {
    if (node.kind === 'section') {
      const nameMatches = q && (node.row.name || '').toLowerCase().includes(q);
      const childrenHtml = renderFlashLevel(node.children, q);
      if (q && !nameMatches && !childrenHtml) continue;
      html += renderFlashSection(node, childrenHtml);
    } else {
      if (node.id === _sharedDeckId && !hasSharedDeckItems()) continue;
      html += renderDeckBucket(node.id, q);
    }
  }
  return html;
}

function renderFlashSection(node, childrenHtml) {
  const section = node.row;
  const color = section.color || FLASH_SECTION_DEFAULT_COLOR;
  const total = deckSectionItemCount(node);
  // Chips row: one nav button per child (sections navigate to their
  // block, buckets to their deck), draggable across sections via the
  // same crossDrop as the top nav.
  const chips = node.children.map(child => {
    const isSec = child.kind === 'section';
    const count = isSec ? deckSectionItemCount(child) : deckItemCount(child.id);
    const childColor = child.row.color || (isSec ? FLASH_SECTION_DEFAULT_COLOR : FLASH_DEFAULT_COLOR);
    const label = child.row.shortname || child.row.name || '';
    const title = child.row.name || '';
    const icon = isSec ? lucideIcon('folder', 12, childColor)
      : deckTypeIcon(getDeckType(child.id), 12, childColor);
    const action = isSec ? 'navigate-to-flash-section' : 'navigate-to-flash-deck';
    return `<button class="category-nav-btn" style="--cat-color:${childColor}" data-action="${action}" data-deck="${esc(child.id)}" title="${esc(title)}">${icon} ${esc(label)} (${count})</button>`;
  }).join('');
  const inner = childrenHtml || `<p class="empty-msg">${t('common.section_empty')}</p>`;
  return `<div class="section-block" id="flashSection-${esc(section.id)}" data-node-kind="section" data-node-id="${esc(section.id)}" style="--cat-color:${color};--cat-on-color:${onColorFor(color)}">
    <div class="section-header" data-action="toggle-section-chips">
      <div class="section-header-left">
        <h3 class="section-name">${lucideIcon('folder', 16)} ${esc(section.name || '')}</h3>
        <span class="section-stats">(${total})</span>
      </div>
      <div class="section-header-right">
        <div class="section-practice-actions">${sectionPracticeButtons(section.id)}</div>
        <div class="section-header-actions">
          ${overflowActionsHtml([
            `<button class="todo-cat-shortname-btn" data-action="open-add-flash-deck-in-section" data-deck="${esc(section.id)}" title="${esc(t('flashcards.new_deck'))}">${lucideIcon('folder-plus', 14)}</button>`,
            `<button class="todo-cat-shortname-btn" data-action="prompt-flash-shortname" data-deck="${esc(section.id)}" title="${esc(t('flashcards.edit_deck'))}">${lucideIcon('pencil', 14)}</button>`,
            `<button class="todo-cat-shortname-btn" data-action="copy-item-link" data-link-type="flashsection" data-id="${esc(section.id)}" title="${t('common.copy_link')}" aria-label="${t('common.copy_link')}">${lucideIcon('link', 14)}</button>`,
            `<button class="todo-cat-delete-btn" data-action="delete-flash-section" data-deck="${esc(section.id)}" title="${esc(t('common.delete'))}">${lucideIcon('trash-2', 14)}</button>`,
          ])}
        </div>
      </div>
    </div>
    <div class="category-nav-buttons section-chips${node.children.length > 1 ? '' : ' section-chips-collapsed'}" id="flashSectionChips-${esc(section.id)}">${chips}</div>
    <div class="section-level">${inner}</div>
  </div>`;
}

function renderAllBuckets() {
  const grid = document.getElementById('flashcardGrid');
  if (!grid) return;
  closeBucketPicker(); // a body-level picker must not outlive the repaint
  grid.className = 'project-grid';

  const q = searchQuery.toLowerCase().trim();

  // Draft bucket sits at the same stored position as its nav chip.
  const roots = getDeckTree().roots.filter(n => n.kind !== 'bucket' || n.id !== _sharedDeckId || hasSharedDeckItems());
  const draftAt = clampDraftNavIndex(_draftNavIndex, roots.length);
  let html = renderFlashLevel(roots.slice(0, draftAt), q);
  html += renderDraftsBucket(q);
  html += renderFlashLevel(roots.slice(draftAt), q);

  if (!html.trim()) {
    html = `<div class="fc-empty-state">
      <div class="fc-empty-icon">${lucideIcon('brain', 40, '#8b5cf6')}</div>
      <h3>${t('flashcards.no_flashcards')}</h3>
      <p>${t('flashcards.no_flashcards_hint')}</p>
    </div>`;
  }

  const scrollY = window.scrollY;
  const innerScrolls = captureInnerScrollPositions(grid);
  grid.innerHTML = html;
  // Draft proposals' deck pickers. A pick is the standing mutation
  // (updateProposedDeck), landed once: the popover closes before the
  // callback, and read-only never lets the trigger open it.
  grid.querySelectorAll('[data-proposal-deck]').forEach(field => {
    const draft = allDrafts.find(d => d.id === field.dataset.proposalDeck);
    if (!draft) return;
    mountBucketPicker(field, {
      options: () => proposalDeckOptions(draft.proposed_deck || ''),
      value: draft.proposed_deck || '', ariaLabel: t('flashcards.deck'),
      onPick: (value) => window.updateProposedDeck(draft.id, value),
    });
  });
  window.scrollTo(0, scrollY);
  restoreInnerScrollPositions(grid, innerScrolls);
  initFlashcardHoverDelay(grid);
  // Init draft reorder
  const draftDeck = document.getElementById('flashDraftsDeck');
  if (draftDeck) {
    const draftList = draftDeck.querySelector('.task-list');
    if (draftList) initDraftDragDrop(draftList);
  }
  // Init cross-deck item drag for every deck list (cards and texts),
  // like Lists/Habits do for their items.
  grid.querySelectorAll('.task-list[data-deck-id]').forEach((listEl) => {
    initFlashcardItemDragDrop(listEl, listEl.dataset.deckId);
  });
  // Section chips rows are re-created with the grid, so their drag
  // handlers are (re)bound here after every grid render, like Lists
  // does for its section chips.
  const deckTree = getDeckTree();
  const walkSections = (nodes) => {
    for (const n of nodes) {
      if (n.kind === 'section') { initFlashSectionNavBtnReorder(n.id); walkSections(n.children); }
    }
  };
  walkSections(deckTree.roots);
  // Bind expand toggles for text items
  grid.querySelectorAll('.tr-expand-toggle').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const textId = e.currentTarget.dataset.textId;
      const body = document.getElementById(`trBody-${textId}`);
      if (body) {
        const showing = body.style.display !== 'none';
        body.style.display = showing ? 'none' : 'block';
        e.currentTarget.querySelector('.lucide-icon').style.transform = showing ? '' : 'rotate(180deg)';
      }
    });
  });
  // Per-level section layout (like Lists): top-level buckets and
  // section blocks share one width, each section's own level is laid
  // out capped at the span it was given. Deck buckets carry
  // data-node-kind so the layout sees them.
  applySectionGrid(grid);
}

function initFlashcardHoverDelay(container) {
  initItemHoverDelay(container, {
    itemSelector: '.todo-item',
    actionsSelector: '.todo-actions',
    rowSelector: '.todo-row',
    textSelector: '.todo-text',
    onDblClick: (item) => {
      const draftId = item.dataset.draftId;
      const cardId = item.dataset.cardId;
      if (draftId) {
        window.startInlineEditDraftById(draftId);
      } else if (cardId) {
        window.editFlashcardInline(cardId);
      }
    },
  });
}

function initDraftDragDrop(listEl) {
  initItemDragDrop(listEl, {
    itemSelector: '.todo-item[data-draft-id]',
    excludeSelector: 'button, a, input, textarea, select, .todo-actions, .fc-proposal',
    idAttr: 'draftId',
    actionsSelector: '.todo-actions',
    onReorder: async (orderedIds) => {
      await reorderItems({
        orderedIds,
        allItems: allDrafts,
        tableName: 'flashcard_notes',
        reinitFn: () => initDraftDragDrop(listEl),
      });
    },
  });
}

// Cross-deck drag for cards and texts, like Lists/Habits cross-list
// drag: a long-press drag into another deck of the same type moves
// the item there (deck_id + the legacy deck name). A drop into a
// wrong-type deck or the shared deck is refused with a toast and the
// item snaps back, and a within-deck drag snaps back too — cards and
// texts have no stored order, so their order comes from the sort
// control, not manual order.
function initFlashcardItemDragDrop(listEl, deckId) {
  const type = getDeckType(deckId);
  // PAO cells are positions, not items: no drag source here. The list
  // still carries data-deck-id, so a card or text dragged over the grid
  // is refused by flashcardDragAllowed below instead of vanishing.
  if (type === 'pao') return;
  initItemDragDrop(listEl, {
    itemSelector: type === 'text' ? '.todo-item[data-text-id]' : '.todo-item[data-card-id]',
    idAttr: type === 'text' ? 'textId' : 'cardId',
    actionsSelector: '.todo-actions',
    crossContainerSelector: '#flashcardGrid .task-list[data-deck-id]',
    getContainerId: (el) => el.dataset.deckId,
    onReorder: async (orderedIds, { draggedId, sourceContainerId, targetContainerId } = {}) => {
      const crossMove = sourceContainerId && targetContainerId && sourceContainerId !== targetContainerId;
      if (!crossMove) {
        renderAllBuckets();
        return;
      }
      const targetRow = _deckMap.get(targetContainerId);
      const allowed = flashcardDragAllowed({
        itemType: type,
        targetKind: targetRow?.kind,
        targetType: getDeckType(targetContainerId),
        isSharedTarget: targetContainerId === _sharedDeckId,
      });
      if (!allowed) {
        const key = targetContainerId === _sharedDeckId
          ? 'flashcards.drag_shared'
          : getDeckType(targetContainerId) === 'pao' ? 'pao.drag_refused'
          : (type === 'text' ? 'flashcards.drag_text_to_flashcard' : 'flashcards.drag_card_to_text');
        showToast(t(key), 'error');
        renderAllBuckets();
        return;
      }
      const table = type === 'text' ? 'texts' : 'flashcards';
      const targetDeck = _deckMap.get(targetContainerId);
      const { error } = await state.db.from(table)
        .update({ deck: targetDeck?.name ?? '', deck_id: targetContainerId })
        .eq('id', draggedId);
      if (error) showToast(t('toast.update_failed'), 'error');
      refreshFlashcards();
    },
  });
}

// ── Draft Bucket ──
function renderDraftsBucket(q) {
  let drafts = allDrafts;
  if (q) drafts = drafts.filter(d => d.content.toLowerCase().includes(q));

  const pendingCount = drafts.filter(d => d.proposal_status === 'pending').length;
  const readyCount = drafts.filter(d => d.proposal_status === 'ready').length;

  const chips = [];
  if (pendingCount > 0) chips.push(`<span class="fc-chip fc-chip-due">${pendingCount} ${t('flashcards.generating')}</span>`);
  if (readyCount > 0) chips.push(`<span class="fc-chip fc-chip-new">${readyCount} ready</span>`);

  return `<div class="project-card" id="flashDraftsDeck" data-node-kind="bucket" data-node-id="__drafts" style="--cat-color:${DRAFT_COLOR};--cat-on-color:${onColorFor(DRAFT_COLOR)}">
    <div class="project-card-header">
      <div style="display:flex;align-items:flex-start;gap:6px;">
        <div class="project-info">
          <strong>${lucideIcon('file-edit', 16)} ${t('flashcards.draft')}</strong>
          <span class="tech">${drafts.length} items ${chips.join(' ')}</span>
        </div>
      </div>
      <div class="project-header-actions">
        <button class="todo-cat-shortname-btn" data-action="copy-item-link" data-link-type="flashdeck" data-id="__drafts" title="${t('common.copy_link')}" aria-label="${t('common.copy_link')}">${lucideIcon('link', 14)}</button>
      </div>
    </div>
    <div class="add-task">
      <textarea placeholder="${t('flashcards.draft_placeholder')}" id="draftQuickInput" data-action="handle-draft-input" rows="1" style="resize:none;overflow:hidden;"></textarea>
      <button data-action="quick-add-draft">${lucideIcon('plus', 16)}</button>
    </div>
    <div class="task-list">
      ${drafts.length === 0 ? '<p class="empty-msg">' + t('flashcards.draft_hint') + '</p>' : ''}
      ${drafts.map(d => renderDraftItem(d)).join('')}
    </div>
  </div>`;
}

function renderDraftItem(d) {
  const hasProposal = d.proposal_status === 'ready' && d.proposed_front && d.proposed_back;
  const isPending = d.proposal_status === 'pending';

  let proposalHtml = '';
  if (hasProposal) {
    proposalHtml = `<div class="fc-proposal">
      <div class="fc-proposal-label">${lucideIcon('sparkles', 14, '#22c55e')} Proposed card:</div>
      <div class="fc-proposal-qa"><strong>Q:</strong> ${renderMd(d.proposed_front)}</div>
      <div class="fc-proposal-qa"><strong>A:</strong> ${renderMd(d.proposed_back)}</div>
      <div class="fc-proposal-deck"><strong>${t('flashcards.deck')}:</strong> <span data-proposal-deck="${esc(d.id)}"></span></div>
      <div class="fc-proposal-actions">
        <button class="fc-proposal-accept" data-action="accept-proposal" data-id="${esc(d.id)}" title="${t('flashcards.accept')}">${lucideIcon('check', 14, '#fff')} <span class="btn-label">${t('flashcards.accept')}</span></button>
        <button class="fc-proposal-edit" data-action="edit-proposal" data-id="${esc(d.id)}" title="${t('common.edit')}">${lucideIcon('pencil', 14)} <span class="btn-label">${t('common.edit')}</span></button>
        <button class="fc-proposal-feedback-btn" data-action="toggle-feedback-input" data-id="${esc(d.id)}" title="${t('flashcards.feedback')}">${lucideIcon('message-square', 14)} <span class="btn-label">${t('flashcards.feedback')}</span></button>
        <button class="fc-proposal-reject" data-action="reject-proposal" data-id="${esc(d.id)}" title="${t('flashcards.reject')}">${lucideIcon('x', 14)} <span class="btn-label">${t('flashcards.reject')}</span></button>
      </div>
      <div class="fc-feedback-area" id="feedbackArea-${d.id}" style="display:none;">
        <textarea class="fc-feedback-input" id="feedbackInput-${d.id}" placeholder="${t('flashcards.feedback_placeholder')}" rows="2"></textarea>
        <button class="fc-feedback-submit" data-action="submit-feedback" data-id="${esc(d.id)}">${lucideIcon('send', 14, '#fff')} ${t('flashcards.feedback')}</button>
      </div>
    </div>`;
  }
  const draftCls = hasProposal ? ' draft-ready' : isPending ? ' draft-pending' : ' draft-empty';

  return `<div class="bucket-item todo-item${draftCls}" data-draft-id="${d.id}">
    <div class="todo-row">
      <span class="todo-text" style="cursor:text;">${renderMd(d.content.length > 120 ? d.content.slice(0, 120) + '…' : d.content)}</span>
      ${isPending ? `<span class="fc-status-badge fc-status-pending">${t('flashcards.generating')}</span>` : ''}
      <div class="todo-actions">
        <button data-action="copy-item-link" data-link-type="flashdraft" data-id="${esc(d.id)}" title="${t('common.copy_link')}" aria-label="${t('common.copy_link')}">${lucideIcon('link', 16)}</button>
        ${!hasProposal && !isPending ? `<button data-action="request-proposal" data-id="${esc(d.id)}" title="${t('flashcards.propose')}">${lucideIcon('sparkles', 16)}</button>` : ''}
        <button data-action="start-inline-edit-draft" data-id="${esc(d.id)}" title="${t('common.edit')}">${lucideIcon('pencil', 16)}</button>
        <button data-action="delete-draft" data-id="${esc(d.id)}" title="${t('common.delete')}">${lucideIcon('trash-2', 16)}</button>
      </div>
    </div>
    ${proposalHtml}
  </div>`;
}

// ── Deck Bucket ──
function renderDeckBucket(deckId, q) {
  const type = getDeckType(deckId);
  if (type === 'pao') return renderPaoDeck(deckId, q);
  return type === 'text' ? renderTextDeck(deckId, q) : renderFlashcardDeck(deckId, q);
}

// The three dots of a filled cell, person / action / object in that
// order, each dot split in two halves: left the forward reflex
// (number -> role), right the reverse (role -> number), each half its
// own state (js/pao-pure.js) in the chunk bar's own colours
// (--fc-new / --fc-due / --fc-ok / --fc-mastered, solid here where a
// segment tints, because a small dot cannot carry a 30% wash and stay
// readable). A 1px seam keeps the halves readable when they agree.
// A field not filled yet is a hollow dot, so the three positions
// never move; a reverse sitting out for shared wording is a hollow
// half inside the dot's outline — the direction that does not exist
// yet, never a colour.
const paoHalfHtml = (state) => `<span class="pao-half pao-half-${state}"></span>`;
const paoDotHtml = (role) => role
  ? `<span class="pao-dot${role.reverse === 'off' ? ' pao-dot-off' : ''}">${paoHalfHtml(role.forward)}${paoHalfHtml(role.reverse)}</span>`
  : '<span class="pao-dot pao-dot-empty"></span>';
// A colour swatch, not a cell: both halves the one state. The legend
// names the colours with these, and the cell modal's rows are one
// direction each, already labelled with which.
const paoStateDotHtml = (state) => paoDotHtml(state ? { forward: state, reverse: state } : null);
const paoStateLabel = (state) => t(`pao.state_${state || 'empty'}`);
// One role of a cell's tooltip, directions named in full so the
// halves never have to be guessed from their colours.
const paoRoleTitle = (role, state) => state
  ? `${t(`pao.direction_number_${role}`)}: ${paoStateLabel(state.forward)} · ${t(`pao.direction_${role}_number`)}: ${paoStateLabel(state.reverse)}`
  : `${t(`pao.${role}`)}: ${paoStateLabel(null)}`;
function paoDotsLegendHtml() {
  const items = ['new', 'due', 'ok', 'mastered', null].map(state =>
    `<span class="pao-legend-item">${paoStateDotHtml(state)}${esc(paoStateLabel(state))}</span>`).join('');
  return `<div class="pao-legend"><span>${esc(t('pao.dots_legend'))}</span>${items}</div>`;
}

// ── PAO deck ──
// The 00-99 grid, empty until the user fills it: choosing the people
// is the work, so nothing is ever pre-filled. Every cell shows its
// number and the initials the deck's letter code asks for; a filled
// cell adds the person, an empty one stays visibly empty. The card
// spans its whole row (style.css .pao-card) so the ten columns stay
// readable, and drops to five columns when the card itself is narrow
// — a phone, or a PAO deck inside a one-column section — so cells
// stay tappable instead of shrinking to number-only chips. The
// Due/New/Mastered filters filter items, and a grid's scheduling is
// per reflex rather than per cell, so a PAO deck sits those out and
// carries its own Train pill instead; search keeps the
// whole grid (a cell only means something at its position) and marks
// the matching cells.
function renderPaoDeck(deckId, q) {
  const entries = paoEntriesOf(deckId);
  const byNumber = new Map(entries.map(r => [Number(r.number), r]));
  const code = paoCodeOrDefault(_deckMap.get(deckId)?.pao_code);
  if (flashcardFilter !== 'all') return '';
  let matches = null;
  if (q) {
    matches = new Set(entries
      .filter(r => [r.person, r.action, r.object, paoNumberLabel(r.number), paoInitials(r.number, code)]
        .some(v => String(v ?? '').toLowerCase().includes(q)))
      .map(r => Number(r.number)));
    const nameMatches = getDeckDisplayName(deckId).toLowerCase().includes(q);
    if (!matches.size && !nameMatches) return '';
  }
  const color = getDeckColorById(deckId);
  const gridStates = entries.length ? paoGridStates(entries, paoStatsOf(deckId), new Date()) : new Map();
  let cells = '';
  for (let n = 0; n < 100; n++) {
    const row = byNumber.get(n);
    const label = paoNumberLabel(n);
    const initials = paoInitials(n, code);
    const roles = row ? gridStates.get(row.id) : null;
    const title = row
      ? `${label} ${initials} — ${row.person}${row.action ? ` · ${row.action}` : ''}${row.object ? ` · ${row.object}` : ''}`
        + `\n${PAO_ROLES.map(r => paoRoleTitle(r, roles?.[r])).join('\n')}`
      : `${label} ${initials} — ${t('pao.empty_cell')}`;
    cells += `<button type="button" class="pao-cell${row ? ' pao-cell-filled' : ''}${matches?.has(n) ? ' pao-cell-match' : ''}" data-action="open-pao-entry" data-deck="${esc(deckId)}" data-number="${n}" title="${esc(title)}" aria-label="${esc(t('pao.edit_entry', label))}">
      <span class="pao-cell-top"><span class="pao-cell-number">${label}</span><span class="pao-cell-initials">${esc(initials)}</span></span>
      ${row ? `<span class="pao-cell-person">${esc(row.person)}</span><span class="pao-cell-dots">${PAO_ROLES.map(r => paoDotHtml(roles?.[r])).join('')}</span>` : ''}
    </button>`;
  }
  return `<div class="project-card pao-card" id="flashDeck-${esc(deckId)}" data-node-kind="bucket" data-node-id="${esc(deckId)}" style="--cat-color:${color};--cat-on-color:${onColorFor(color)}">
    <div class="project-card-header">
      <div style="display:flex;align-items:flex-start;gap:6px;">
        <div class="project-info">
          <strong>${lucideIcon('layout-grid', 14)} ${esc(getDeckDisplayName(deckId))}</strong>
          <span class="tech">${t('pao.filled', entries.length)} · ${esc(code)}</span>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        ${entries.length ? `<button class="fc-practice-btn" data-action="open-pao-training" data-deck="${esc(deckId)}" title="${t('pao.train')}">${lucideIcon('brain', 14, 'currentColor')} ${t('pao.train')}</button>` : ''}
        <div class="project-header-actions">
          ${overflowActionsHtml([
            `<button class="archive-project-btn" data-action="open-pao-import" data-deck="${esc(deckId)}" title="${esc(t('pao.import'))}">${lucideIcon('upload', 16)}</button>`,
            `<button class="todo-cat-shortname-btn" data-action="prompt-flash-shortname" data-deck="${esc(deckId)}" title="${esc(t('flashcards.edit_deck'))}">${lucideIcon('pencil', 14)}</button>`,
            `<button class="todo-cat-shortname-btn" data-action="open-pao-export" data-deck="${esc(deckId)}" title="${esc(t('pao.export'))}">${lucideIcon('download', 14)}</button>`,
            `<button class="todo-cat-shortname-btn" data-action="copy-item-link" data-link-type="flashdeck" data-id="${esc(deckId)}" title="${t('common.copy_link')}" aria-label="${t('common.copy_link')}">${lucideIcon('link', 14)}</button>`,
            `<button class="todo-cat-delete-btn" data-action="delete-deck" data-deck="${esc(deckId)}" title="${t('common.delete')}">${lucideIcon('trash-2', 16)}</button>`,
          ])}
        </div>
      </div>
    </div>
    <div class="task-list pao-list" data-deck-id="${esc(deckId)}">
      ${entries.length ? paoDotsLegendHtml() : ''}
      <div class="pao-grid">${cells}</div>
    </div>
  </div>`;
}

function renderFlashcardDeck(deckId, q) {
  let cards = allCards.filter(c => deckIdForCard(c) === deckId);
  if (q) {
    cards = cards.filter(c => c.front.toLowerCase().includes(q) || c.back.toLowerCase().includes(q));
  }

  // Apply flashcard filter
  const now = new Date();
  if (flashcardFilter === 'due') {
    cards = cards.filter(c => c.last_review && (!c.next_review || new Date(c.next_review) <= now));
  } else if (flashcardFilter === 'new') {
    cards = cards.filter(c => !c.last_review);
  } else if (flashcardFilter === 'mastered') {
    cards = cards.filter(c => c.last_review && c.stability >= 21 && c.next_review && new Date(c.next_review) > now);
  }

  if (cards.length === 0 && (q || flashcardFilter !== 'all')) return '';

  // Apply sort to cards
  const sortBy = document.getElementById('flashcardSortBy')?.value || 'default';
  const nowStr = now.toISOString();
  if (sortBy === 'strength') {
    cards.sort((a, b) => {
      const rA = a.last_review && a.stability ? retrievability(a.stability, a.last_review, nowStr) : 2;
      const rB = b.last_review && b.stability ? retrievability(b.stability, b.last_review, nowStr) : 2;
      return rA - rB;
    });
  } else if (sortBy === 'last-reviewed') {
    cards.sort((a, b) => {
      const aDate = a.last_review ? new Date(a.last_review).getTime() : 0;
      const bDate = b.last_review ? new Date(b.last_review).getTime() : 0;
      return bDate - aDate;
    });
  } else {
    cards.sort((a, b) => {
      const rA = a.last_review && a.stability ? retrievability(a.stability, a.last_review, nowStr) : 2;
      const rB = b.last_review && b.stability ? retrievability(b.stability, b.last_review, nowStr) : 2;
      return rA - rB;
    });
  }

  const color = getDeckColorById(deckId);
  const allDeckCards = allCards.filter(c => deckIdForCard(c) === deckId);
  const { newCount, dueCount } = practiceCounts(allDeckCards, now);

  const chips = [];
  if (newCount > 0) chips.push(`<span class="fc-chip fc-chip-new">${newCount} ${t('flashcards.new_count')}</span>`);
  if (dueCount > 0) chips.push(`<span class="fc-chip fc-chip-due">${dueCount} ${t('flashcards.due_count')}</span>`);

  const practiceCount = dueCount + newCount;
  let practiceButton = '';
  if (practiceCount > 0) {
    practiceButton = `<button class="fc-practice-btn" data-action="start-practice" data-deck="${esc(deckId)}" title="${t('flashcards.practice')}">${lucideIcon('play', 14, 'currentColor')} ${practiceCount}</button>`;
  } else if (allDeckCards.length > 0) {
    practiceButton = `<span class="fc-all-done">${lucideIcon('circle-check', 14, '#22c55e')}</span>`;
  }

  return `<div class="project-card" id="flashDeck-${esc(deckId)}" data-node-kind="bucket" data-node-id="${esc(deckId)}" style="--cat-color:${color};--cat-on-color:${onColorFor(color)}">
    <div class="project-card-header">
      <div style="display:flex;align-items:flex-start;gap:6px;">
        <div class="project-info">
          <strong>${lucideIcon('layers', 14)} ${esc(getDeckDisplayName(deckId))}</strong>
          <span class="tech">${allDeckCards.length} ${t('flashcards.cards')} ${chips.join(' ')}</span>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        ${practiceButton}
        <div class="project-header-actions">
          ${overflowActionsHtml([
            `<button class="archive-project-btn" data-action="open-add-flashcard" data-deck="${esc(deckId)}" title="${t('flashcards.add_card')}">${lucideIcon('plus', 16)}</button>`,
            deckId !== _defaultDeckId ? `<button class="todo-cat-shortname-btn" data-action="prompt-flash-shortname" data-deck="${esc(deckId)}" title="${t('flashcards.edit_deck')}">${lucideIcon("pencil",14)}</button>` : '',
            `<button class="todo-cat-shortname-btn" data-action="copy-item-link" data-link-type="flashdeck" data-id="${esc(deckId)}" title="${t('common.copy_link')}" aria-label="${t('common.copy_link')}">${lucideIcon('link', 14)}</button>`,
            deckId !== _defaultDeckId ? `<button class="todo-cat-delete-btn" data-action="delete-deck" data-deck="${esc(deckId)}" title="${t('common.delete')}">${lucideIcon('trash-2', 16)}</button>` : '',
          ])}
        </div>
      </div>
    </div>
    <div class="task-list" data-deck-id="${esc(deckId)}">
      ${cards.length > 0 ? cards.map(c => renderFlashcardItem(c, color)).join('') : `<div class="page-empty-state" style="padding:24px 16px;"><p style="color:var(--muted);font-size:0.85rem;">${t('flashcards.empty_deck_hint')}</p><button class="empty-cta" data-action="open-add-flashcard" data-deck="${esc(deckId)}">${lucideIcon('plus', 16)} ${t('flashcards.add_card')}</button></div>`}
    </div>
  </div>`;
}

function renderTextDeck(deckId, q) {
  let texts = allTexts.filter(tx => deckIdForText(tx) === deckId);
  if (q) {
    texts = texts.filter(tx => tx.title.toLowerCase().includes(q) || (tx.author || '').toLowerCase().includes(q) || (tx.content || '').toLowerCase().includes(q));
  }

  // Apply filter
  const now = new Date();
  if (flashcardFilter === 'due') {
    texts = texts.filter(tx => {
      const chunks = revisableChunkProgress(tx);
      return chunks.some(ch => ch.last_review && (!ch.next_review || new Date(ch.next_review) <= now));
    });
  } else if (flashcardFilter === 'new') {
    texts = texts.filter(tx => {
      const chunks = revisableChunkProgress(tx);
      return chunks.some(ch => !ch.last_review);
    });
  } else if (flashcardFilter === 'mastered') {
    texts = texts.filter(tx => {
      const chunks = revisableChunkProgress(tx);
      return chunks.length > 0 && chunks.every(ch => ch.last_review && ch.stability >= 21 && ch.next_review && new Date(ch.next_review) > now);
    });
  }

  if (texts.length === 0 && (q || flashcardFilter !== 'all')) return '';

  const color = getDeckColorById(deckId);
  const allDeckTexts = allTexts.filter(tx => deckIdForText(tx) === deckId);

  // Text due/new counts
  const textChunks = allDeckTexts.flatMap(tx => revisableChunkProgress(tx));
  const { newCount: textNewCount, dueCount: textDueCount } = practiceCounts(textChunks, now);

  const chips = [];
  if (textNewCount > 0) chips.push(`<span class="fc-chip fc-chip-new">${textNewCount} ${t('flashcards.new_count')}</span>`);
  if (textDueCount > 0) chips.push(`<span class="fc-chip fc-chip-due">${textDueCount} ${t('flashcards.due_count')}</span>`);

  const trPracticeCount = textDueCount + textNewCount;
  let practiceButton = '';
  if (trPracticeCount > 0) {
    practiceButton = `<button class="fc-practice-btn tr-practice-btn" data-action="start-text-practice" data-deck="${esc(deckId)}" title="${t('text_revision.practice')}">${lucideIcon('book-open', 14, 'currentColor')} ${trPracticeCount}</button>`;
  } else if (allDeckTexts.length > 0) {
    practiceButton = `<span class="fc-all-done">${lucideIcon('circle-check', 14, '#22c55e')}</span>`;
  }

  return `<div class="project-card" id="flashDeck-${esc(deckId)}" data-node-kind="bucket" data-node-id="${esc(deckId)}" style="--cat-color:${color};--cat-on-color:${onColorFor(color)}">
    <div class="project-card-header">
      <div style="display:flex;align-items:flex-start;gap:6px;">
        <div class="project-info">
          <strong>${lucideIcon('book-open', 14)} ${esc(getDeckDisplayName(deckId))}</strong>
          <span class="tech">${allDeckTexts.length} ${t('text_revision.texts')} ${chips.join(' ')}</span>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        ${practiceButton}
        <div class="project-header-actions">
          ${overflowActionsHtml([
            `<button class="archive-project-btn" data-action="open-add-text" data-deck="${esc(deckId)}" title="${t('text_revision.add_text')}">${lucideIcon('plus', 16)}</button>`,
            deckId !== _defaultDeckId ? `<button class="todo-cat-shortname-btn" data-action="prompt-flash-shortname" data-deck="${esc(deckId)}" title="${t('flashcards.edit_deck')}">${lucideIcon("pencil",14)}</button>` : '',
            `<button class="todo-cat-shortname-btn" data-action="copy-item-link" data-link-type="flashdeck" data-id="${esc(deckId)}" title="${t('common.copy_link')}" aria-label="${t('common.copy_link')}">${lucideIcon('link', 14)}</button>`,
            deckId !== _defaultDeckId ? `<button class="todo-cat-delete-btn" data-action="delete-deck" data-deck="${esc(deckId)}" title="${t('common.delete')}">${lucideIcon('trash-2', 16)}</button>` : '',
          ])}
        </div>
      </div>
    </div>
    <div class="task-list" data-deck-id="${esc(deckId)}">
      ${texts.length > 0 ? texts.map(tx => renderTextItem(tx, color)).join('') : `<div class="page-empty-state" style="padding:24px 16px;"><p style="color:var(--muted);font-size:0.85rem;">${t('flashcards.empty_deck_hint')}</p><button class="empty-cta" data-action="open-add-text" data-deck="${esc(deckId)}">${lucideIcon('plus', 16)} ${t('text_revision.add_text')}</button></div>`}
    </div>
  </div>`;
}

function renderFlashcardItem(c, color) {
  const now = new Date();
  const isNew = !c.last_review;
  const isDue = !isNew && (!c.next_review || new Date(c.next_review) <= now);
  const R = c.last_review && c.stability ? retrievability(c.stability, c.last_review, now.toISOString()) : null;

  let badge = '';
  if (isNew) badge = `<span class="fc-status-badge fc-status-new">${t('flashcards.new_card')}</span>`;
  else if (isDue) badge = `<span class="fc-status-badge fc-status-due">${t('flashcards.due')}</span>`;
  else {
    const daysLeft = c.next_review ? Math.ceil((new Date(c.next_review) - now) / 86400000) : 0;
    badge = `<span class="fc-status-badge fc-status-ok">${t('flashcards.days_left', daysLeft)}</span>`;
  }

  // Left border color: smooth gradient from red (R=0) → amber (R=0.5) → green (R=1), grey for new
  let borderColor = 'var(--muted)';
  if (R !== null) {
    // Interpolate hue: 0 (red) → 38 (amber) → 142 (green) based on R
    const hue = R <= 0.5
      ? Math.round(R * 2 * 38)            // 0→38
      : Math.round(38 + (R - 0.5) * 2 * 104); // 38→142
    const sat = 70 + Math.round(R * 15);   // 70-85%
    const lum = 40 + Math.round(R * 10);   // 40-50%
    borderColor = `hsl(${hue}, ${sat}%, ${lum}%)`;
  }

  const frontTrunc = c.front.length > 90 ? c.front.slice(0, 90) + '…' : c.front;

  return `<div class="bucket-item todo-item${isDue ? ' todo-overdue' : ''}" data-card-id="${c.id}" style="border-left:3px solid ${borderColor};">
    <div class="todo-row">
      <span class="todo-text">${esc(frontTrunc)}</span>
      <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
        ${badge}
      </div>
      <div class="todo-actions">
        <button data-action="copy-item-link" data-link-type="flashcard" data-id="${esc(c.id)}" title="${t('common.copy_link')}" aria-label="${t('common.copy_link')}">${lucideIcon('link', 16)}</button>
        <button data-action="open-edit-flashcard" data-id="${esc(c.id)}" title="${t('common.edit')}">${lucideIcon('pencil', 16)}</button>
        <button data-action="delete-flashcard" data-id="${esc(c.id)}" title="${t('common.delete')}">${lucideIcon('trash-2', 16)}</button>
      </div>
    </div>
  </div>`;
}

window.filterFlashcards = function(e) {
  searchQuery = e.target.value;
  renderAllBuckets();
};

// ── Draft CRUD ──
window.openAddDraftModal = function() {
  closeAllFlashModals();
  const html = `<div class="modal-overlay" id="addDraftModal" style="display:flex;" data-action="close-add-draft" data-overlay-close="true">
    <div class="modal">
      <h2>${lucideIcon('file-edit', 18, DRAFT_COLOR)} ${t('flashcards.add_draft')}</h2>
      <label>${t('flashcards.what_to_learn')}</label>
      <textarea id="newDraftContent" rows="4" placeholder="${t('flashcards.learn_placeholder')}"></textarea>
      <div class="modal-actions">
        <button class="modal-cancel" data-action="close-add-draft">${t('common.cancel')}</button>
        <button class="modal-save" data-action="save-new-draft">${t('common.save')}</button>
      </div>
    </div>
  </div>`;
  document.body.insertAdjacentHTML('beforeend', html);
  document.getElementById('newDraftContent').focus();
};

window.closeAddDraftModal = function() {
  const m = document.getElementById('addDraftModal'); if (m) m.remove();
};

window.saveNewDraft = async function() {
  const content = document.getElementById('newDraftContent').value.trim();
  if (!content) { showToast(t('toast.content_required')); return; }
  if (state.db.connected) await state.db.from('flashcard_notes').insert({ content });
  closeAddDraftModal();
  await refreshFlashcards();
  showToast(t('flashcards.draft_added'));
};

window.handleDraftInput = function(e) {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); quickAddDraft(); }
  else { setTimeout(() => autoResizeTextarea(e.target), 0); }
};

document.addEventListener('input', e => {
  if (e.target.id === 'draftQuickInput') autoResizeTextarea(e.target);
});

window.quickAddDraft = async function() {
  const input = document.getElementById('draftQuickInput');
  if (!input) return;
  const content = input.value.trim();
  if (!content) return;
  if (state.db.connected) await state.db.from('flashcard_notes').insert({ content });
  input.value = '';
  input.style.height = '';
  await refreshFlashcards();
  showToast(t('flashcards.draft_added'));
};

// ── Inline Draft Editing (uses shared inlineEditText) ──
window.startInlineEditDraft = function(id, spanEl) {
  const draft = allDrafts.find(d => d.id === id);
  if (!draft) return;
  inlineEditText(spanEl, draft.content, {
    containerEl: spanEl.closest('.todo-item, .draft-item'),
    saveFn: async (content) => {
      if (state.db.connected) {
        await state.db.from('flashcard_notes').update({ content }).eq('id', id);
        draft.content = content;
        showToast(t('flashcards.draft_updated'));
      }
    },
    refreshFn: refreshFlashcards,
  });
};

window.startInlineEditDraftById = function(id) {
  const el = document.querySelector(`[data-draft-id="${id}"] .todo-text`);
  if (el) window.startInlineEditDraft(id, el);
};

window.editFlashcardInline = function(id) {
  const card = allCards.find(c => c.id === id);
  if (!card) return;
  const spanEl = document.querySelector(`[data-card-id="${id}"] .todo-text`);
  if (!spanEl) return;

  // Build answer row as extraEl
  const answerRow = document.createElement('div');
  answerRow.className = 'fc-inline-answer-row';
  const answerLabel = document.createElement('label');
  answerLabel.className = 'fc-inline-answer-label';
  answerLabel.textContent = t('flashcards.answer');
  const answerInput = document.createElement('textarea');
  answerInput.className = 'task-edit-input fc-inline-answer';
  answerInput.value = card.back;
  answerInput.rows = Math.max(1, card.back.split('\n').length);
  answerInput.style.resize = 'none';
  answerInput.style.overflow = 'hidden';
  answerInput.style.flex = 'none';
  answerRow.appendChild(answerLabel);
  answerRow.appendChild(answerInput);

  // Auto-size the answer textarea
  function autoSizeAnswer() {
    answerInput.style.height = '0';
    answerInput.style.height = answerInput.scrollHeight + 'px';
  }
  answerInput.addEventListener('input', autoSizeAnswer);

  inlineEditText(spanEl, card.front, {
    multiline: true,
    extraEl: answerRow,
    containerEl: spanEl.closest('.flashcard-item, .todo-item'),
    collectExtra: () => ({ back: answerInput.value.trim() }),
    saveFn: async (newFront, extra) => {
      const updates = {};
      if (newFront !== card.front) updates.front = newFront;
      if (extra && extra.back && extra.back !== card.back) updates.back = extra.back;
      if (Object.keys(updates).length > 0 && state.db.connected) {
        await state.db.from('flashcards').update(updates).eq('id', id);
        Object.assign(card, updates);
        showToast(t('flashcards.card_updated'));
      }
    },
    refreshFn: refreshFlashcards,
  });
};

window.deleteDraft = function(id) {
  const draft = allDrafts.find(d => d.id === id);
  if (!draft) return;
  showConfirmAction('Delete Draft', 'Are you sure?', async () => {
    if (state.db.connected) await state.db.from('flashcard_notes').delete().eq('id', id);

    const el = document.querySelector(`[data-draft-id="${CSS.escape(id)}"]`);
    await animateItemRemoval(el);

    await refreshFlashcards();
    showToast(t('flashcards.draft_deleted'));
  });
};

// ── Proposal Workflow ──
const _pendingProposal = new Set();

function _setProposalBtns(id, pending) {
  const card = document.querySelector(`.draft-card[data-draft-id="${CSS?.escape ? CSS.escape(id) : id}"]`)
             || document.getElementById(`draft-${id}`);
  if (!card) return;
  card.querySelectorAll('button[data-action="accept-proposal"], button[data-action="reject-proposal"], button[data-action="request-proposal"]')
    .forEach(b => { b.disabled = pending; b.classList.toggle('is-pending', pending); });
}

window.requestProposal = async function(id) {
  if (!state.db.connected || _pendingProposal.has(id)) return;
  _pendingProposal.add(id);
  _setProposalBtns(id, true);
  try {
    await state.db.from('flashcard_notes').update({ proposal_status: 'pending' }).eq('id', id);
    const draft = allDrafts.find(d => d.id === id);
    if (draft) draft.proposal_status = 'pending';
    renderAllBuckets();
    showToast(t('flashcards.generating_proposal'));
  } finally { _pendingProposal.delete(id); }
};

window.acceptProposal = async function(id) {
  if (_pendingProposal.has(id)) return;
  const draft = allDrafts.find(d => d.id === id);
  if (!draft || !draft.proposed_front || !draft.proposed_back) return;
  _pendingProposal.add(id);
  _setProposalBtns(id, true);
  try {
    // Normalize the proposed deck through the deck row — the heartbeat's
    // proposed_deck is TEXT and only needs to match loosely; the write path
    // derives the canonical name + FK from the row. A section row can
    // never receive a card (deck buckets render by bucket only), so a
    // proposal resolving to a section falls back to the default deck.
    const proposedName = draft.proposed_deck || '';
    let deckRow = null;
    const resolvedId = resolveDraftDeckId(proposedName);
    if (resolvedId) deckRow = _deckMap.get(resolvedId);
    // A PAO grid never receives a card either — it would be invisible
    // there, since the bucket renders cells, not items.
    if (!deckRow || isSectionRow(deckRow) || getDeckType(deckRow.id) === 'pao') deckRow = _deckMap.get(_defaultDeckId);
    const deckName = deckRow?.name ?? '';
    const deckId = deckRow?.id || _defaultDeckId;
    if (state.db.connected) {
      await state.db.from('flashcards').insert({ deck: deckName, front: draft.proposed_front, back: draft.proposed_back, deck_id: deckId });
      await state.db.from('flashcard_notes').delete().eq('id', id);
    }
    await refreshFlashcards();
    showToast(t('flashcards.card_added_to', deckName || t('common.category_default')));
  } finally { _pendingProposal.delete(id); }
};

window.rejectProposal = async function(id) {
  if (!state.db.connected || _pendingProposal.has(id)) return;
  _pendingProposal.add(id);
  _setProposalBtns(id, true);
  try {
    await state.db.from('flashcard_notes').update({
      proposal_status: null, proposed_front: null, proposed_back: null
    }).eq('id', id);
    const draft = allDrafts.find(d => d.id === id);
    if (draft) { draft.proposal_status = null; draft.proposed_front = null; draft.proposed_back = null; }
    renderAllBuckets();
    showToast(t('flashcards.proposal_rejected'));
  } finally { _pendingProposal.delete(id); }
};

window.toggleFeedbackInput = function(id) {
  const area = document.getElementById(`feedbackArea-${id}`);
  if (!area) return;
  const isHidden = area.style.display === 'none';
  area.style.display = isHidden ? 'flex' : 'none';
  if (isHidden) {
    const input = document.getElementById(`feedbackInput-${id}`);
    if (input) input.focus();
  }
};

window.submitFeedback = async function(id) {
  const input = document.getElementById(`feedbackInput-${id}`);
  if (!input) return;
  const feedback = input.value.trim();
  if (!feedback) { showToast(t('toast.content_required')); return; }
  if (!state.db.connected) return;
  const draft = allDrafts.find(d => d.id === id);
  if (!draft) return;
  // Strip any prior feedback from content, then append new feedback
  const baseContent = draft.content.split('\n===FEEDBACK===\n')[0].trim();
  const prevProposal = (draft.proposed_front && draft.proposed_back)
    ? `\nPrevious Q: ${draft.proposed_front}\nPrevious A: ${draft.proposed_back}`
    : '';
  const newContent = `${baseContent}\n===FEEDBACK===\n${feedback}${prevProposal}`;
  await state.db.from('flashcard_notes').update({
    content: newContent,
    proposal_status: 'pending',
  }).eq('id', id);
  draft.content = newContent;
  draft.proposal_status = 'pending';
  renderAllBuckets();
  showToast(t('flashcards.feedback_sent'));
};

window.editProposal = function(id) {
  const draft = allDrafts.find(d => d.id === id);
  if (!draft) return;
  closeAllFlashModals();
  const currentDeck = draft.proposed_deck || '';
  const html = `<div class="modal-overlay" id="editProposalModal" style="display:flex;" data-action="close-edit-proposal" data-overlay-close="true">
    <div class="modal">
      <h2>${lucideIcon('pencil', 18, '#8b5cf6')} ${t('flashcards.edit_proposal')}</h2>
      <label>${t('flashcards.question')}</label>
      <textarea id="editProposalFront" rows="3">${esc(draft.proposed_front || '')}</textarea>
      <label>${t('flashcards.answer')}</label>
      <textarea id="editProposalBack" rows="4">${esc(draft.proposed_back || '')}</textarea>
      <label>${t('flashcards.deck')}</label>
      <span id="editProposalDeckField"></span>
      <div class="modal-actions">
        <button class="modal-cancel" data-action="close-edit-proposal">${t('common.cancel')}</button>
        <button class="modal-save" data-action="save-edited-proposal" data-id="${esc(draft.id)}">${t('common.save')}</button>
      </div>
    </div>
  </div>`;
  document.body.insertAdjacentHTML('beforeend', html);
  mountBucketPicker(document.getElementById('editProposalDeckField'), {
    id: 'editProposalDeck', options: () => proposalDeckOptions(currentDeck),
    value: currentDeck, ariaLabel: t('flashcards.deck'),
  });
};

window.closeEditProposalModal = function() {
  document.getElementById('editProposalModal')?.remove();
};

window.saveEditedProposal = async function(id) {
  const front = document.getElementById('editProposalFront').value.trim();
  const back = document.getElementById('editProposalBack').value.trim();
  const deck = document.getElementById('editProposalDeck').value;
  if (!front || !back) { showToast(t('toast.both_fields_required')); return; }
  if (state.db.connected) {
    await state.db.from('flashcard_notes').update({ proposed_front: front, proposed_back: back, proposed_deck: deck }).eq('id', id);
  }
  const draft = allDrafts.find(d => d.id === id);
  if (draft) { draft.proposed_front = front; draft.proposed_back = back; draft.proposed_deck = deck; }
  closeEditProposalModal();
  renderAllBuckets();
  showToast(t('flashcards.proposal_updated'));
};

window.updateProposedDeck = async function(id, deck) {
  if (state.db.connected) {
    await state.db.from('flashcard_notes').update({ proposed_deck: deck }).eq('id', id);
  }
  const draft = allDrafts.find(d => d.id === id);
  if (draft) draft.proposed_deck = deck;
};

// ── Flashcard CRUD ──
window.openAddFlashcardModal = function(deck) {
  closeAllFlashModals();
  const html = `<div class="modal-overlay" id="addFlashcardModal" style="display:flex;" data-action="close-add-flashcard" data-overlay-close="true">
    <div class="modal">
      <h2>${lucideIcon('plus', 18, '#8b5cf6')} ${t('flashcards.add_card')}</h2>
      <input type="hidden" id="newFlashDeck" value="${esc(deck ?? '')}">
      <label>${t('flashcards.question')}</label>
      <textarea id="newFlashFront" rows="3" placeholder="${t('flashcards.question_placeholder')}"></textarea>
      <label>${t('flashcards.answer')}</label>
      <textarea id="newFlashBack" rows="3" placeholder="${t('flashcards.answer_placeholder')}"></textarea>
      <div class="modal-actions">
        <button class="modal-cancel" data-action="close-add-flashcard">${t('common.cancel')}</button>
        <button class="modal-save" data-action="save-new-flashcard">${t('common.save')}</button>
      </div>
    </div>
  </div>`;
  document.body.insertAdjacentHTML('beforeend', html);
  document.getElementById('newFlashFront').focus();
};

window.closeAddFlashcardModal = function() {
  const m = document.getElementById('addFlashcardModal'); if (m) m.remove();
};

window.saveNewFlashcard = async function() {
  const deckId = document.getElementById('newFlashDeck').value.trim();
  const front = document.getElementById('newFlashFront').value.trim();
  const back = document.getElementById('newFlashBack').value.trim();
  if (!front || !back) { showToast(t('toast.both_fields_required')); return; }
  const deckRow = _deckMap.get(deckId);
  const deck = deckRow?.name ?? '';
  if (state.db.connected) await state.db.from('flashcards').insert({ deck, front, back, deck_id: deckId || null });
  closeAddFlashcardModal();
  await refreshFlashcards();
  showToast(t('flashcards.card_added'));
};

window.openEditFlashcardModal = function(id) {
  const card = allCards.find(c => c.id === id);
  if (!card) return;
  closeAllFlashModals();
  const currentDeckId = deckIdForCard(card);
  const deckOptions = () => deckOptionsForEdit('flashcard', currentDeckId);
  const html = `<div class="modal-overlay" id="editFlashcardModal" style="display:flex;" data-action="close-edit-flashcard" data-overlay-close="true">
    <div class="modal">
      <h2>${lucideIcon('pencil', 18, '#f59e0b')} ${t('flashcards.edit_card')}</h2>
      <input type="hidden" id="editFlashId" value="${id}">
      <label>${t('flashcards.deck')}</label>
      <span id="editFlashDeckField"></span>
      <label>${t('flashcards.question')}</label>
      <textarea id="editFlashFront" rows="3">${esc(card.front)}</textarea>
      <label>${t('flashcards.answer')}</label>
      <textarea id="editFlashBack" rows="3">${esc(card.back)}</textarea>
      <div class="modal-actions">
        <button class="modal-cancel" data-action="close-edit-flashcard">${t('common.cancel')}</button>
        <button class="modal-save" data-action="save-edit-flashcard">${t('common.save')}</button>
      </div>
    </div>
  </div>`;
  document.body.insertAdjacentHTML('beforeend', html);
  mountBucketPicker(document.getElementById('editFlashDeckField'), {
    id: 'editFlashDeck', options: deckOptions,
    value: currentDeckId, ariaLabel: t('flashcards.deck'),
  });
};

window.closeEditFlashcardModal = function() {
  const m = document.getElementById('editFlashcardModal'); if (m) m.remove();
};

window.saveEditFlashcard = async function() {
  const id = document.getElementById('editFlashId').value;
  const deckId = document.getElementById('editFlashDeck').value.trim();
  const deckRow = _deckMap.get(deckId);
  const deck = deckRow?.name ?? deckId;
  const front = document.getElementById('editFlashFront').value.trim();
  const back = document.getElementById('editFlashBack').value.trim();
  if (!front || !back) { showToast(t('toast.both_fields_required')); return; }
  if (state.db.connected) await state.db.from('flashcards').update({ deck, front, back, deck_id: deckId }).eq('id', id);
  closeEditFlashcardModal();
  await refreshFlashcards();
  showToast(t('flashcards.card_updated'));
};

window.deleteFlashcard = function(id) {
  const card = allCards.find(c => c.id === id);
  if (!card) return;
  showConfirmAction('Delete Flashcard', 'Are you sure?', async () => {
    if (state.db.connected) await state.db.from('flashcards').delete().eq('id', id);

    const el = document.querySelector(`[data-card-id="${CSS.escape(id)}"]`);
    await animateItemRemoval(el);

    await refreshFlashcards();
    showToast(t('flashcards.card_deleted'));
  });
};

// ── PAO entry modal ──
// One cell at a time: person, action, object, with the initials the
// deck's letter code asks for kept in the title. A person is required
// to fill a cell (action and object may come later); emptying a cell
// is its own confirmed action, never a save with blank fields, so a
// stray clear of the inputs cannot wipe an entry.
// The cell modal's reflex detail: all six directions, role by role,
// so a dot can always be opened into what made it — state, the last
// recall time, the next review. A direction that cannot be trained
// says why instead (field not filled, or a reverse whose wording
// another cell shares), never a state the queue would not serve.
function paoReflexDetailHtml(deckId, row) {
  if (!row) return '';
  const now = new Date();
  const items = new Map(paoReflexItems(paoEntriesOf(deckId), paoStatsOf(deckId))
    .filter(i => i.entry.id === row.id).map(i => [i.direction, i]));
  const rows = PAO_ROLES.flatMap(role => [`number_${role}`, `${role}_number`].map(direction => {
    const label = esc(t(`pao.direction_${direction}`));
    const item = items.get(direction);
    if (!item) {
      const why = String(row[role] ?? '').trim() ? t('pao.reflex_sits_out') : t('pao.reflex_empty');
      return `<div class="pao-reflex-row pao-reflex-row-off"><span class="pao-reflex-dir">${label}</span><span class="pao-reflex-why">${esc(why)}</span></div>`;
    }
    const state = paoReflexState(item.stats, now);
    const meta = [
      Number.isFinite(item.stats?.last_latency_ms) ? paoSeconds(item.stats.last_latency_ms) : null,
      item.stats?.next_review ? chunkFmtDate(item.stats.next_review) : null,
    ].filter(Boolean).join(' · ') || '—';
    return `<div class="pao-reflex-row"><span class="pao-reflex-dir">${label}</span>`
      + `<span class="pao-legend-item">${paoStateDotHtml(state)}${esc(paoStateLabel(state))}</span>`
      + `<span class="pao-reflex-meta">${esc(meta)}</span></div>`;
  })).join('');
  return `<div class="pao-reflex-detail">
      <div class="pao-reflex-detail-head"><strong>${esc(t('pao.reflexes'))}</strong><span>${esc(t('pao.last_time'))} · ${esc(t('pao.next_review'))}</span></div>
      ${rows}
    </div>`;
}

window.openPaoEntryModal = function(deckId, number) {
  const deckRow = _deckMap.get(deckId);
  if (!deckRow || getDeckType(deckId) !== 'pao') return;
  closeAllFlashModals();
  const n = Number(number);
  const row = paoEntriesOf(deckId).find(r => Number(r.number) === n) || null;
  const code = paoCodeOrDefault(deckRow.pao_code);
  const label = paoNumberLabel(n);
  const html = `<div class="modal-overlay" id="paoEntryModal" style="display:flex;" data-action="close-pao-entry" data-overlay-close="true">
    <div class="modal">
      <h2>${lucideIcon('layout-grid', 18, getDeckColorById(deckId))} ${t('pao.number', label)} · ${t('pao.initials', esc(paoInitials(n, code)))}</h2>
      <input type="hidden" id="paoEntryDeck" value="${esc(deckId)}">
      <input type="hidden" id="paoEntryNumber" value="${n}">
      <label>${t('pao.person')}</label>
      <input type="text" id="paoEntryPerson" value="${esc(row?.person || '')}">
      <label>${t('pao.action')}</label>
      <input type="text" id="paoEntryAction" value="${esc(row?.action || '')}">
      <label>${t('pao.object')}</label>
      <input type="text" id="paoEntryObject" value="${esc(row?.object || '')}">
      ${paoReflexDetailHtml(deckId, row)}
      <div class="modal-actions">
        ${row ? `<button class="modal-delete" data-action="clear-pao-entry">${lucideIcon('trash-2', 14)} ${t('pao.clear_entry')}</button>` : ''}
        <button class="modal-cancel" data-action="close-pao-entry">${t('common.cancel')}</button>
        <button class="modal-save" data-action="save-pao-entry">${t('common.save')}</button>
      </div>
    </div>
  </div>`;
  document.body.insertAdjacentHTML('beforeend', html);
  document.getElementById('paoEntryPerson').focus();
};

window.closePaoEntryModal = function() {
  const m = document.getElementById('paoEntryModal'); if (m) m.remove();
};

// Guarded in main.js (one click, disabled until the write settles), and
// the write itself is checked: a failed insert or update keeps the
// modal open with what was typed instead of toasting success.
window.savePaoEntry = async function() {
  const deckId = document.getElementById('paoEntryDeck')?.value;
  const n = Number(document.getElementById('paoEntryNumber')?.value);
  if (!deckId || !Number.isInteger(n)) return;
  const person = document.getElementById('paoEntryPerson').value.trim();
  const action = document.getElementById('paoEntryAction').value.trim();
  const object = document.getElementById('paoEntryObject').value.trim();
  if (!person) { showToast(t('pao.person_required'), 'error'); return; }
  const row = paoEntriesOf(deckId).find(r => Number(r.number) === n) || null;
  if (state.db.connected) {
    // The wording alone is written: a reworded role's stats row stops
    // matching its fingerprint (js/pao-pure.js) and reads as never
    // trained, with no delete to refuse and nothing to retry — and
    // rewording back before retraining revives it as it was.
    const { error } = row
      ? await state.db.from('pao_entries').update({ person, action, object, updated_at: new Date().toISOString() }).eq('id', row.id)
      : await state.db.from('pao_entries').insert({ deck_id: deckId, number: n, person, action, object });
    if (error) { showToast(t('toast.update_failed') + ': ' + error.message, 'error'); return; }
  }
  window.closePaoEntryModal();
  await refreshFlashcards();
  showToast(t('pao.entry_saved'), 'success');
};

window.clearPaoEntry = function() {
  const deckId = document.getElementById('paoEntryDeck')?.value;
  const n = Number(document.getElementById('paoEntryNumber')?.value);
  const row = paoEntriesOf(deckId).find(r => Number(r.number) === n) || null;
  if (!row) return;
  showConfirmAction(t('pao.clear_entry'), t('pao.clear_confirm', paoNumberLabel(n), row.person), async () => {
    // A failed stats delete stops the clear: removing the entry anyway
    // would orphan the stats that stayed (the FK cascade is Local only).
    const { error: statsError } = await deletePaoStatsFor([row.id]);
    if (statsError) {
      await refreshFlashcards();
      showToast(t('pao.stats_delete_failed', statsError.message || statsError), 'error');
      return;
    }
    const { error } = await state.db.from('pao_entries').delete().eq('id', row.id);
    if (error) { showToast(t('toast.update_failed') + ': ' + error.message, 'error'); return; }
    window.closePaoEntryModal();
    await refreshFlashcards();
    showToast(t('pao.entry_cleared'), 'info');
  });
};

// ── PAO import / export ──
// Paste (or pick a file), preview, then confirm — the preview is the
// contract: valid count, what is new, which filled cells would be
// overwritten, repeated numbers (last line wins), every line that
// cannot be imported, and the letter code when the text carries one.
// Editing the text after a preview drops the preview, so what is
// confirmed is always what was shown. Parsing and planning are pure
// (js/pao-pure.js); this only renders and writes.
let _paoImport = null; // { deckId, parsed, plan } from the last preview
const PAO_IMPORT_ERROR_KEYS = {
  'bad-number': 'pao.error_bad_number',
  'missing-fields': 'pao.error_missing_fields',
  'too-many-fields': 'pao.error_too_many_fields',
  'bad-code': 'pao.error_bad_code',
  'duplicate-code': 'pao.error_duplicate_code',
};

window.openPaoImportModal = function(deckId) {
  if (!_deckMap.get(deckId) || getDeckType(deckId) !== 'pao') return;
  closeAllFlashModals();
  _paoImport = null;
  const html = `<div class="modal-overlay" id="paoImportModal" style="display:flex;" data-action="close-pao-import" data-overlay-close="true">
    <div class="modal pao-import-modal">
      <h2>${lucideIcon('upload', 18, getDeckColorById(deckId))} ${t('pao.import')}</h2>
      <input type="hidden" id="paoImportDeck" value="${esc(deckId)}">
      <p class="pao-modal-hint">${t('pao.import_hint')}</p>
      <textarea id="paoImportText" rows="10" spellcheck="false" data-action="pao-import-text" placeholder="${esc(t('pao.import_placeholder'))}"></textarea>
      <div class="pao-import-file">
        <label class="btn pao-file-btn">${lucideIcon('file-text', 14)} ${t('pao.choose_file')}
          <input type="file" id="paoImportFile" accept=".txt,.csv,.tsv,.md,text/plain" data-action="pao-import-file" hidden>
        </label>
      </div>
      <div id="paoImportPreview"></div>
      <div class="modal-actions">
        <button class="modal-cancel" data-action="close-pao-import">${t('common.cancel')}</button>
        <button class="btn" data-action="preview-pao-import">${t('pao.preview')}</button>
        <button class="modal-save" id="paoImportApply" data-action="apply-pao-import" disabled>${t('pao.apply')}</button>
      </div>
    </div>
  </div>`;
  document.body.insertAdjacentHTML('beforeend', html);
  document.getElementById('paoImportText').focus();
};

window.closePaoImportModal = function() {
  _paoImport = null;
  const m = document.getElementById('paoImportModal'); if (m) m.remove();
};

// Any edit invalidates the preview: the confirm button only ever
// applies the exact text that was previewed.
window.paoImportTextChanged = function() {
  if (!_paoImport) return;
  _paoImport = null;
  const preview = document.getElementById('paoImportPreview');
  if (preview) preview.innerHTML = '';
  const apply = document.getElementById('paoImportApply');
  if (apply) apply.disabled = true;
};

window.paoImportFileChosen = async function(input) {
  const file = input?.files?.[0];
  if (!file) return;
  const area = document.getElementById('paoImportText');
  if (area) area.value = await file.text();
  window.paoImportTextChanged();
  window.previewPaoImport();
};

window.previewPaoImport = function() {
  const deckId = document.getElementById('paoImportDeck')?.value;
  const area = document.getElementById('paoImportText');
  const preview = document.getElementById('paoImportPreview');
  if (!deckId || !area || !preview) return;
  const parsed = parsePaoImport(area.value);
  const plan = planPaoImport(parsed.entries, paoEntriesOf(deckId));
  _paoImport = { deckId, parsed, plan };
  const currentCode = paoCodeOrDefault(_deckMap.get(deckId)?.pao_code);
  const parts = [];
  parts.push(`<p class="pao-preview-summary"><strong>${t('pao.valid_count', parsed.entries.length)}</strong>
    · ${t('pao.creates', plan.creates.length)} · ${t('pao.overwrites', plan.overwrites.length)} · ${t('pao.unchanged', plan.unchanged.length)}</p>`);
  if (plan.overwrites.length) {
    parts.push(`<p class="pao-preview-line">${esc(t('pao.overwrite_list',
      plan.overwrites.map(o => `${paoNumberLabel(o.entry.number)} (${o.row.person} → ${o.entry.person})`).join(', ')))}</p>`);
  }
  if (parsed.duplicates.length) {
    parts.push(`<p class="pao-preview-line">${esc(t('pao.duplicates',
      parsed.duplicates.map(d => `${paoNumberLabel(d.number)} (${d.lines.join(', ')})`).join(' · ')))}</p>`);
  }
  if (parsed.code && parsed.code !== currentCode) {
    parts.push(`<label class="pao-preview-code"><input type="checkbox" id="paoImportUseCode" checked> ${esc(t('pao.apply_code', parsed.code))}</label>`);
  }
  if (parsed.errors.length) {
    const rows = parsed.errors.map(e =>
      `<li>${esc(t('pao.line_error', e.line, t(PAO_IMPORT_ERROR_KEYS[e.kind] || 'pao.error_missing_fields')))} — <code>${esc(e.raw)}</code></li>`).join('');
    parts.push(`<div class="pao-preview-errors"><strong>${t('pao.errors_title', parsed.errors.length)}</strong><ul>${rows}</ul></div>`);
  }
  preview.innerHTML = parts.join('');
  const apply = document.getElementById('paoImportApply');
  if (apply) apply.disabled = parsed.entries.length === 0;
  if (!parsed.entries.length) showToast(t('pao.nothing_to_import'), 'error');
};

// Guarded in main.js against a double confirm. Every write is checked;
// the first failure stops the import, says so, and drops the preview
// (the grid may be partly applied, so a fresh preview must recount
// before anything else is confirmed). Unchanged cells are not
// rewritten. The letter code goes last, only when its preview
// checkbox stayed ticked.
window.applyPaoImport = async function() {
  if (!_paoImport) return;
  const { deckId, parsed, plan } = _paoImport;
  const useCode = document.getElementById('paoImportUseCode')?.checked;
  const fail = async (error, message = null) => {
    _paoImport = null;
    const preview = document.getElementById('paoImportPreview');
    if (preview) preview.innerHTML = '';
    const apply = document.getElementById('paoImportApply');
    if (apply) apply.disabled = true;
    await refreshFlashcards();
    showToast(message || t('toast.update_failed') + ': ' + (error?.message || error), 'error');
  };
  if (plan.creates.length) {
    const { error } = await state.db.from('pao_entries').insert(plan.creates.map(e => ({
      deck_id: deckId, number: e.number, person: e.person, action: e.action, object: e.object,
    })));
    if (error) { await fail(error); return; }
  }
  for (const { entry, row } of plan.overwrites) {
    const { error } = await state.db.from('pao_entries')
      .update({ person: entry.person, action: entry.action, object: entry.object, updated_at: new Date().toISOString() })
      .eq('id', row.id);
    if (error) { await fail(error); return; }
    // No stats write follows an overwrite: a reworded role's row stops
    // matching its wording fingerprint and is ignored everywhere
    // (js/pao-pure.js), an unchanged role keeps its reflexes, and
    // re-importing the old wording before retraining revives them.
  }
  if (useCode && parsed.code) {
    const { error } = await state.db.from('flashcard_decks').update({ pao_code: parsed.code }).eq('id', deckId);
    if (error) { await fail(error); return; }
  }
  window.closePaoImportModal();
  await refreshFlashcards();
  showToast(t('pao.imported', plan.creates.length + plan.overwrites.length), 'success');
};

window.openPaoExportModal = function(deckId) {
  const deckRow = _deckMap.get(deckId);
  if (!deckRow || getDeckType(deckId) !== 'pao') return;
  closeAllFlashModals();
  const text = formatPaoExport(paoEntriesOf(deckId), deckRow.pao_code);
  const html = `<div class="modal-overlay" id="paoExportModal" style="display:flex;" data-action="close-pao-export" data-overlay-close="true">
    <div class="modal pao-import-modal">
      <h2>${lucideIcon('download', 18, getDeckColorById(deckId))} ${t('pao.export')}</h2>
      <input type="hidden" id="paoExportDeck" value="${esc(deckId)}">
      <p class="pao-modal-hint">${t('pao.export_hint')}</p>
      <textarea id="paoExportText" rows="12" spellcheck="false" readonly>${esc(text)}</textarea>
      <div class="modal-actions">
        <button class="modal-cancel" data-action="close-pao-export">${t('common.cancel')}</button>
        <button class="btn" data-action="download-pao-export">${lucideIcon('download', 14)} ${t('pao.download')}</button>
        <button class="modal-save" data-action="copy-pao-export">${lucideIcon('copy', 14)} ${t('pao.copy')}</button>
      </div>
    </div>
  </div>`;
  document.body.insertAdjacentHTML('beforeend', html);
};

window.closePaoExportModal = function() {
  const m = document.getElementById('paoExportModal'); if (m) m.remove();
};

window.copyPaoExport = async function() {
  const area = document.getElementById('paoExportText');
  if (!area) return;
  try {
    await navigator.clipboard.writeText(area.value);
    showToast(t('common.copied'), 'success');
  } catch { area.select(); }
};

window.downloadPaoExport = function() {
  const area = document.getElementById('paoExportText');
  const deckId = document.getElementById('paoExportDeck')?.value;
  if (!area) return;
  const name = (getDeckDisplayName(deckId) || 'pao').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'pao';
  const url = URL.createObjectURL(new Blob([area.value], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name}-pao.txt`;
  a.click();
  URL.revokeObjectURL(url);
};


// ── PAO training ──
// Three layers over one deck's filled cells, all in the practice
// overlay the other sessions use: reflexes (one entry, one of its six
// directions, timed and self-graded through the shared fsrsUpdate —
// the latency only outlines a suggested grade, any button overrides
// it), scenes (five six-digit scenes encoded in the head and recalled
// at the end of the set, or decoded from words into digits), and long
// numbers (12/30/60 digits as scenes of six, timed encoding, full
// recall, per-scene scoring). A long number's missed cells pull both
// directions of the missed role due in Reflexes: the digits failed in
// the wild, whatever the schedule thought. Scenes store nothing —
// they are the drill between the reflexes and the long number, and
// only the long number is consequential enough to move a schedule.
// Digits only, filled cells only; a partial grid trains what it has
// and the menu says what it cannot do yet. Read-only sessions run
// without recording, like rateCard. Pure planning/scoring lives in
// js/pao-pure.js; this owns the overlay, the clock and the writes.
const PAO_REFLEX_SESSION = 20; // quick items; the flashcard 10 would end a reflex warm-up as it starts
const PAO_SCENE_SET = 5;
let _paoTrain = null;        // the live session, whatever its mode
let _paoTrainPending = false; // a rating or a recall write is in flight
let _paoTrainTimer = null;    // the long number's encoding clock

function paoStatsOf(deckId) {
  const ids = new Set(paoEntriesOf(deckId).map(r => r.id));
  return allPaoStats.filter(s => ids.has(s.entry_id));
}

// Stats go explicitly wherever entries actually go — a cleared cell,
// a deleted deck or subtree; the FK cascade is Local only. A rewording
// deletes nothing: the wording fingerprint (js/pao-pure.js) makes the
// old row stop matching, so there is no reset a refused delete could
// leave half done. Every delete here is checked and every target is
// attempted: a row whose delete failed stays in allPaoStats, so the
// grid never shows a reflex as gone while storage still holds it, and
// the caller gets the first error with the counts so it can stop
// before anything else is removed. (Drive writes are in-memory behind
// a debounced flush, so a synchronous error there is mostly read-only
// mode; Local REST reports the request's own failure.)
async function deletePaoStatsFor(entryIds) {
  const deletedIds = new Set();
  let error = null, failed = 0;
  for (const row of allPaoStats.filter(s => entryIds.includes(s.entry_id))) {
    const { error: rowError } = await state.db.from('pao_stats').delete().eq('id', row.id);
    if (rowError) { error = error || rowError; failed++; continue; }
    deletedIds.add(row.id);
  }
  if (deletedIds.size) allPaoStats = allPaoStats.filter(s => !deletedIds.has(s.id));
  return { error, failed, deleted: deletedIds.size };
}

const paoSeconds = (ms) => t('pao.latency',
  new Intl.NumberFormat(getLang(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(ms / 1000));
const paoGrouped = (digits) => String(digits).replace(/(\d{2})(?=\d)/g, '$1 ');
const paoSceneTextHtml = (scene) => `<div class="pao-scene-text">${PAO_ROLES.map(role =>
  `<div class="pao-scene-role"><span>${t(`pao.${role}`)}</span><strong>${esc(scene[role][role])}</strong></div>`).join('')}</div>`;

function paoTrainStopTimer() {
  if (_paoTrainTimer) { clearInterval(_paoTrainTimer); _paoTrainTimer = null; }
}

function paoTrainRender(meta, pct, body) {
  paoTrainStopTimer();
  const overlay = document.getElementById('practiceOverlay');
  if (!overlay) return null;
  overlay.innerHTML = `
    <div class="practice-header">
      ${practiceHeaderLogo()}
      <div class="practice-progress-bar"><div class="practice-progress-fill" style="width:${pct}%;"></div></div>
      <div class="practice-meta"><span class="practice-meta-text">${esc(meta)}</span></div>
      <button class="practice-close" data-action="close-pao-training" aria-label="${esc(t('common.close'))}">${lucideIcon('x', 20, 'currentColor')}</button>
    </div>
    <div class="pao-train">${body}</div>`;
  overlay.scrollTop = 0;
  return overlay;
}

const paoTrainMeta = (extra) =>
  `${getDeckDisplayName(_paoTrain.deckId)}${extra ? ` · ${extra}` : ''}`;

window.openPaoTraining = function(deckId) {
  if (!_deckMap.get(deckId) || getDeckType(deckId) !== 'pao' || !paoEntriesOf(deckId).length) return;
  _paoTrain = { deckId, mode: 'menu' };
  _paoTrainPending = false;
  showPracticeOverlay();
  renderPaoTrainMenu();
};

// The shared entry behind the toolbar button, a section pill and
// Welcome: training stays per deck, so one filled grid opens its menu
// straight away and several ask which grid first — never a merged
// session, whose scenes would mix two letter codes. A scope whose
// grids are all empty gets the anchored notice a zero practice pill
// gets, saying cells come first.
window.openPaoTrainingEntry = function(scope, anchorEl) {
  const decks = paoTrainingDecks(scope || '__all').filter(d => d.filled > 0);
  if (!decks.length) { showAllCaughtUp('pao-empty', anchorEl); return; }
  if (decks.length === 1) { window.openPaoTraining(decks[0].id); return; }
  _paoTrain = null;
  showPracticeOverlay();
  paoTrainRender(t('pao.train'), 0, `
    <h2 class="pao-train-title">${lucideIcon('layout-grid', 20)} ${t('pao.choose_deck')}</h2>
    <div class="pao-train-modes">
      ${decks.map(d => `
      <div class="pao-train-mode">
        <div class="pao-train-mode-head">${lucideIcon('layout-grid', 18, esc(d.color))}<strong>${esc(d.name)}</strong></div>
        <p class="pao-train-count">${t('pao.filled', d.filled)} · ${d.due + d.fresh > 0 ? t('pao.reflex_counts', d.due, d.fresh) : t('pao.reflexes_up_to_date')}</p>
        <button class="btn pao-train-start" data-action="open-pao-training" data-deck="${esc(d.id)}">${lucideIcon('play', 14)} ${t('pao.train')}</button>
      </div>`).join('')}
    </div>`);
};

window.closePaoTraining = function() {
  paoTrainStopTimer();
  _paoTrain = null;
  hidePracticeOverlay();
  renderFlashcards();
};

window.paoTrainMenu = function() {
  if (!_paoTrain) return;
  _paoTrain = { deckId: _paoTrain.deckId, mode: 'menu' };
  renderPaoTrainMenu();
};

function renderPaoTrainMenu() {
  const { deckId } = _paoTrain;
  const entries = paoEntriesOf(deckId);
  const counts = paoReflexCounts(paoReflexItems(entries, paoStatsOf(deckId)), new Date());
  const scenes = paoScenesPossible(entries);
  const reflexReady = counts.due + counts.fresh > 0;
  const mode = (action, icon, title, hint, extra = '', disabled = false) => `
    <div class="pao-train-mode${disabled ? ' pao-train-mode-off' : ''}">
      <div class="pao-train-mode-head">${lucideIcon(icon, 18)}<strong>${title}</strong></div>
      <p>${hint}</p>${extra}
      ${action ? `<button class="btn pao-train-start" data-action="pao-train-mode" data-mode="${action}" ${disabled ? 'disabled' : ''}>${lucideIcon('play', 14)} ${t('pao.train')}</button>` : ''}
    </div>`;
  paoTrainRender(paoTrainMeta(t('pao.train')), 0, `
    <h2 class="pao-train-title">${lucideIcon('brain', 20)} ${t('pao.train')}</h2>
    ${state.readOnlyMode ? `<p class="pao-train-note">${t('pao.read_only_note')}</p>` : ''}
    <div class="pao-train-modes">
      ${mode('reflexes', 'zap', t('pao.reflexes'), t('pao.reflexes_hint'),
        `<p class="pao-train-count">${reflexReady ? t('pao.reflex_counts', counts.due, counts.fresh) : t('pao.reflexes_caught_up')}</p>`, !reflexReady)}
      ${mode('encode', 'eye', t('pao.scenes_encode'), t('pao.scenes_encode_hint'), '', !scenes)}
      ${mode('decode', 'pencil', t('pao.scenes_decode'), t('pao.scenes_decode_hint'), '', !scenes)}
      ${mode('', 'layers', t('pao.long_number'), t('pao.long_hint'), `
        <div class="pao-train-lengths">${[12, 30, 60].map(n =>
          `<button class="btn" data-action="pao-train-mode" data-mode="long" data-digits="${n}" ${scenes ? '' : 'disabled'}>${t('pao.digits_count', n)}</button>`).join('')}</div>`, !scenes)}
    </div>
    ${scenes ? '' : `<p class="pao-train-note">${t('pao.scenes_unavailable')}</p>`}`);
}

window.paoTrainMode = function(modeName, digits) {
  if (!_paoTrain || _paoTrainPending) return;
  const { deckId } = _paoTrain;
  const entries = paoEntriesOf(deckId);
  if (modeName === 'reflexes') {
    const queue = planPaoReflexQueue(paoReflexItems(entries, paoStatsOf(deckId)), new Date(), PAO_REFLEX_SESSION);
    if (!queue.length) { renderPaoTrainMenu(); return; }
    _paoTrain = { deckId, mode: 'reflexes', queue, total: queue.length, done: 0, correct: 0, latencies: [] };
    showPaoReflex();
  } else if (modeName === 'encode' || modeName === 'decode') {
    const scenes = makePaoLong(entries, PAO_SCENE_SET * 6);
    if (!scenes) { renderPaoTrainMenu(); return; }
    _paoTrain = { deckId, mode: modeName, scenes, index: 0, times: [], scores: [], shownAt: performance.now() };
    if (modeName === 'encode') showPaoEncodeScene(); else showPaoDecodeScene();
  } else if (modeName === 'long') {
    const scenes = makePaoLong(entries, Number(digits) || 12);
    if (!scenes) { renderPaoTrainMenu(); return; }
    _paoTrain = { deckId, mode: 'long', scenes, digits: scenes.length * 6, shownAt: performance.now() };
    showPaoLongEncode();
  }
};

// ── Reflexes ──
function showPaoReflex() {
  const s = _paoTrain;
  const item = s.queue[0];
  if (!item) { showPaoReflexSummary(); return; }
  s.shownAt = performance.now();
  s.latency = null;
  const code = paoCodeOrDefault(_deckMap.get(s.deckId)?.pao_code);
  const prompt = item.forward
    ? `<div class="pao-train-digits">${paoNumberLabel(item.entry.number)}</div>
       ${item.role === 'person' ? `<div class="pao-train-initials">${esc(paoInitials(item.entry.number, code))}</div>` : ''}`
    : `<div class="pao-train-word">${esc(item.entry[item.role])}</div>`;
  paoTrainRender(paoTrainMeta(`${s.done} / ${s.total}`), Math.round(s.done / s.total * 100), `
    <button type="button" class="pao-reflex-card" data-action="pao-reflex-reveal" aria-label="${esc(t('flashcards.tap_to_reveal'))}">
      <span class="practice-card-label">${t(`pao.direction_${item.direction}`)}</span>
      ${prompt}
      <span class="practice-hint">${t('flashcards.tap_to_reveal')}</span>
    </button>`);
}

window.paoReflexReveal = function() {
  const s = _paoTrain;
  if (!s || s.mode !== 'reflexes' || s.latency !== null || _paoTrainPending) return;
  const item = s.queue[0];
  if (!item) return;
  s.latency = performance.now() - s.shownAt;
  const suggested = paoSuggestedRating(s.latency);
  const answer = item.forward ? esc(item.entry[item.role]) : paoNumberLabel(item.entry.number);
  const context = PAO_ROLES.map(r => item.entry[r]).filter(Boolean).join(' · ');
  const ratings = [[1, 'again'], [2, 'hard'], [3, 'good'], [4, 'easy']];
  paoTrainRender(paoTrainMeta(`${s.done} / ${s.total}`), Math.round(s.done / s.total * 100), `
    <div class="pao-reflex-card pao-reflex-revealed">
      <span class="practice-card-label">${t(`pao.direction_${item.direction}`)} · ${paoNumberLabel(item.entry.number)}</span>
      <div class="pao-train-word">${answer}</div>
      <div class="pao-train-context">${esc(context)}</div>
      <div class="pao-train-time">${lucideIcon('clock', 14)} ${paoSeconds(s.latency)}</div>
    </div>
    <p class="pao-train-note">${t('pao.suggested_grade')}</p>
    <div class="practice-buttons" id="paoRatingButtons">
      ${ratings.map(([n, key]) => `<button class="rating-btn rating-${key}${n === suggested ? ' pao-rating-suggested' : ''}" data-action="pao-reflex-rate" data-rating="${n}">${t(`flashcards.${key}`)}</button>`).join('')}
    </div>`);
};

async function persistPaoReflex(item, rating, latency) {
  const now = new Date();
  // The schedule starts from the matching stats alone — a reworded
  // role is new material, its latency history included — but the
  // write lands on the stored row when one exists, stale or not:
  // entry+direction allows exactly one, and every field below is
  // written, so the old wording's state is overwritten whole and the
  // fingerprint restamped (a legacy null row is stamped here too).
  const base = item.stats || { stability: 0, difficulty: 5, review_count: 0, relearning: 0, last_review: null };
  const fields = {
    ...fsrsUpdate(base, rating, now),
    wording: paoRoleWording(item.entry, item.role),
    last_latency_ms: Math.round(latency),
    recent_latencies: JSON.stringify(paoAppendLatency(item.stats?.recent_latencies, latency)),
    updated_at: now.toISOString(),
  };
  if (item.statsRow?.id) {
    const { error } = await state.db.from('pao_stats').update(fields).eq('id', item.statsRow.id);
    if (error) throw error;
    Object.assign(item.statsRow, fields);
    item.stats = item.statsRow;
  } else {
    const { data, error } = await state.db.from('pao_stats')
      .insert({ entry_id: item.entry.id, direction: item.direction, ...fields }).select('*');
    if (error) throw error;
    item.stats = (data && data[0]) || { entry_id: item.entry.id, direction: item.direction, ...fields };
    allPaoStats.push(item.stats);
  }
}

window.paoReflexRate = async function(rating) {
  const s = _paoTrain;
  rating = Number(rating);
  if (!s || s.mode !== 'reflexes' || s.latency === null || _paoTrainPending || !s.queue.length) return;
  _paoTrainPending = true;
  document.querySelectorAll('#paoRatingButtons .rating-btn').forEach(b => b.disabled = true);
  try {
    const item = s.queue[0];
    // Read-only: the session advances, the schedule never hears of it.
    if (!state.readOnlyMode) await persistPaoReflex(item, rating, s.latency);
    s.queue.shift();
    s.done++;
    if (rating >= 3) s.correct++;
    s.latencies.push(s.latency);
    showPaoReflex();
  } catch (e) {
    showToast(t('toast.update_failed') + ': ' + (e?.message || e), 'error');
    document.querySelectorAll('#paoRatingButtons .rating-btn').forEach(b => b.disabled = false);
  } finally {
    _paoTrainPending = false;
  }
};

function paoSummaryActions(againMode, digits = null) {
  return `<div class="practice-summary-actions">
    ${againMode ? `<button class="btn practice-continue-btn" data-action="pao-train-mode" data-mode="${againMode}"${digits ? ` data-digits="${digits}"` : ''}>${t('pao.again_session')}</button>` : ''}
    <button class="btn" data-action="pao-train-menu">${t('pao.back_to_training')}</button>
    <button class="btn practice-done-btn" data-action="close-pao-training">${t('common.close')}</button>
  </div>`;
}

const paoStatHtml = (value, label) =>
  `<div class="practice-summary-stat"><span class="practice-stat-val">${value}</span><span class="practice-stat-lbl">${label}</span></div>`;

function showPaoReflexSummary() {
  const s = _paoTrain;
  const accuracy = s.done ? Math.round(s.correct / s.done * 100) : 0;
  const mean = s.latencies.length ? s.latencies.reduce((a, b) => a + b, 0) / s.latencies.length : 0;
  const more = planPaoReflexQueue(paoReflexItems(paoEntriesOf(s.deckId), paoStatsOf(s.deckId)), new Date(), 1).length > 0;
  paoTrainRender(paoTrainMeta(t('pao.reflexes')), 100, `
    <div class="practice-summary">
      ${practiceSummaryLogo()}
      <h2>${t('flashcards.session_complete')}</h2>
      <div class="practice-summary-stats">
        ${paoStatHtml(s.done, t('pao.reflexes_reviewed'))}
        ${paoStatHtml(s.correct, t('flashcards.good_plus'))}
        ${paoStatHtml(`${accuracy}%`, t('flashcards.accuracy'))}
        ${paoStatHtml(paoSeconds(mean), t('pao.mean_time'))}
      </div>
      ${paoSummaryActions(more ? 'reflexes' : '')}
    </div>`);
}

// Every typed PAO field is one scene: digits only, six at most
// (paoCapDigits), enforced on the input event so typing, paste, drop
// and autofill all meet the same cap. No maxlength attribute — the
// browser would truncate a pasted "12 34 56 78" by characters before
// the separators could be stripped, losing digits that fit. The
// previous value is remembered per field only to tell reaching six
// digits from already having them: filling a recall scene by typing
// or pasting at its end moves to the next scene, while editing a
// full field, deleting, or inserting mid-field never steals focus.
// Decode has no next field; Enter still checks it.
const _paoDigitFields = new WeakMap();
window.paoDigitsChanged = function(el, e) {
  if (!el) return;
  const cap = Number(el.dataset.paoDigits) || PAO_SCENE_DIGITS;
  const before = _paoDigitFields.get(el) ?? '';
  const { digits, caret } = paoCapDigits(el.value, cap, el.selectionStart);
  if (el.value !== digits) el.value = digits;
  _paoDigitFields.set(el, digits);
  try { el.setSelectionRange(caret, caret); } catch { /* no selection to restore */ }
  const inserted = !e?.inputType || e.inputType.startsWith('insert');
  if (!inserted || digits.length < cap || before.length >= cap || caret < digits.length) return;
  if (!el.classList.contains('pao-recall-input')) return;
  const fields = [...document.querySelectorAll('.pao-recall-input')];
  const next = fields[fields.indexOf(el) + 1];
  if (!next) return;
  next.focus();
  try { next.setSelectionRange(next.value.length, next.value.length); } catch { /* focus alone is enough */ }
};

// Backspace with nothing before the caret steps back a scene instead
// of doing nothing — focus only, so the same keystroke never also
// eats the previous scene's last digit.
window.paoDigitsBackspace = function(el, e) {
  if (!el || el.selectionStart !== 0 || el.selectionEnd !== 0) return;
  if (!el.classList.contains('pao-recall-input')) return;
  const fields = [...document.querySelectorAll('.pao-recall-input')];
  const prev = fields[fields.indexOf(el) - 1];
  if (!prev) return;
  e.preventDefault();
  prev.focus();
  try { prev.setSelectionRange(prev.value.length, prev.value.length); } catch { /* focus alone is enough */ }
};

// ── Scenes ──
function showPaoEncodeScene() {
  const s = _paoTrain;
  const scene = s.scenes[s.index];
  s.shownAt = performance.now();
  paoTrainRender(paoTrainMeta(t('pao.scene_of', s.index + 1, s.scenes.length)),
    Math.round(s.index / s.scenes.length * 100), `
    <div class="pao-reflex-card">
      <span class="practice-card-label">${t('pao.scene_label', s.index + 1)}</span>
      <div class="pao-train-digits">${paoGrouped(paoSceneDigits(scene))}</div>
      <p class="pao-train-note">${t('pao.encode_prompt')}</p>
    </div>
    <div class="practice-summary-actions">
      <button class="btn practice-done-btn" data-action="pao-encode-done">${t('common.done')}</button>
    </div>`);
}

window.paoEncodeDone = function() {
  const s = _paoTrain;
  if (!s || s.mode !== 'encode') return;
  s.times.push(performance.now() - s.shownAt);
  s.index++;
  if (s.index < s.scenes.length) showPaoEncodeScene();
  else { s.encodingMs = s.times.reduce((a, b) => a + b, 0); showPaoRecall(); }
};

function showPaoDecodeScene() {
  const s = _paoTrain;
  const scene = s.scenes[s.index];
  s.shownAt = performance.now();
  paoTrainRender(paoTrainMeta(t('pao.scene_of', s.index + 1, s.scenes.length)),
    Math.round(s.index / s.scenes.length * 100), `
    <div class="pao-reflex-card">
      <span class="practice-card-label">${t('pao.decode_prompt')}</span>
      ${paoSceneTextHtml(scene)}
    </div>
    <div class="pao-train-answer">
      <input type="text" id="paoDecodeInput" class="pao-digits-input" data-action="pao-decode-input" data-pao-digits="${PAO_SCENE_DIGITS}"
        inputmode="numeric" autocomplete="off" placeholder="${esc(t('pao.type_six'))}"
        aria-label="${esc(t('pao.type_six'))}">
      <button class="btn practice-done-btn" data-action="pao-decode-check">${t('pao.check')}</button>
    </div>`);
  document.getElementById('paoDecodeInput')?.focus();
}

window.paoDecodeCheck = function() {
  const s = _paoTrain;
  if (!s || s.mode !== 'decode' || s.scores.length > s.index) return;
  const typed = document.getElementById('paoDecodeInput')?.value || '';
  const score = scorePaoScene(s.scenes[s.index], typed);
  s.scores.push(score);
  s.times.push(performance.now() - s.shownAt);
  const last = s.index + 1 >= s.scenes.length;
  paoTrainRender(paoTrainMeta(t('pao.scene_of', s.index + 1, s.scenes.length)),
    Math.round((s.index + 1) / s.scenes.length * 100), `
    <div class="pao-reflex-card ${score.exact ? 'pao-scene-ok' : 'pao-scene-missed'}">
      <span class="practice-card-label">${t('pao.scene_label', s.index + 1)}</span>
      ${paoSceneTextHtml(s.scenes[s.index])}
      <div class="pao-train-verdict">${lucideIcon(score.exact ? 'check' : 'x', 18)}
        ${score.exact ? t('pao.scene_correct') : esc(t('pao.scene_wrong', paoGrouped(score.truth)))}</div>
      ${score.typed && !score.exact ? `<div class="pao-train-context">${esc(paoGrouped(score.typed))}</div>` : ''}
    </div>
    <div class="practice-summary-actions">
      <button class="btn practice-done-btn" data-action="pao-decode-next">${last ? t('common.done') : t('pao.next')}</button>
    </div>`);
};

window.paoDecodeNext = function() {
  const s = _paoTrain;
  if (!s || s.mode !== 'decode') return;
  s.index++;
  if (s.index < s.scenes.length) showPaoDecodeScene();
  else showPaoSceneResults(s.scores, s.times.reduce((a, b) => a + b, 0), null, 'pao.total_time');
};

// ── Long numbers, and the recall both long and encode share ──
function showPaoLongEncode() {
  const s = _paoTrain;
  paoTrainRender(paoTrainMeta(t('pao.digits_count', s.digits)), 0, `
    <p class="pao-train-note">${t('pao.long_encode_hint')}</p>
    <div class="pao-long-clock" id="paoTrainClock">${paoSeconds(0)}</div>
    <div class="pao-long-grid">${s.scenes.map((scene, i) => `
      <div class="pao-long-chunk"><span>${i + 1}</span><strong>${paoGrouped(paoSceneDigits(scene))}</strong></div>`).join('')}
    </div>
    <div class="practice-summary-actions">
      <button class="btn practice-done-btn" data-action="pao-long-done">${t('common.done')}</button>
    </div>`);
  _paoTrainTimer = setInterval(() => {
    const el = document.getElementById('paoTrainClock');
    if (!el || !_paoTrain) { paoTrainStopTimer(); return; }
    el.textContent = paoSeconds(performance.now() - _paoTrain.shownAt);
  }, 100);
}

window.paoLongDone = function() {
  const s = _paoTrain;
  if (!s || s.mode !== 'long' || s.encodingMs !== undefined) return;
  s.encodingMs = performance.now() - s.shownAt;
  showPaoRecall();
};

function showPaoRecall() {
  const s = _paoTrain;
  paoTrainRender(paoTrainMeta(t('pao.recall_title')), 50, `
    <h2 class="pao-train-title">${t('pao.recall_title')}</h2>
    <p class="pao-train-note">${t('pao.recall_hint')}</p>
    <div class="pao-recall-list">${s.scenes.map((_, i) => `
      <label class="pao-recall-row"><span>${t('pao.scene_label', i + 1)}</span>
        <input type="text" class="pao-digits-input pao-recall-input" data-action="pao-recall-input" data-pao-digits="${PAO_SCENE_DIGITS}" data-scene="${i}"
          inputmode="numeric" autocomplete="off" placeholder="${esc(t('pao.type_six'))}">
      </label>`).join('')}
    </div>
    <div class="practice-summary-actions">
      <button class="btn practice-done-btn" id="paoRecallSubmit" data-action="pao-recall-submit">${t('pao.submit_recall')}</button>
    </div>`);
  document.querySelector('.pao-recall-input')?.focus();
}

// Pull a long number's missed reflexes due now. One already due stays
// as it is (pulling must never postpone), a future one moves to now
// with its FSRS state intact, and a never-reviewed one gets a row
// whose next_review alone says it failed before it was ever scheduled.
// The fingerprint decides which of those a stored row is: a row the
// cell was reworded away from is never-reviewed material however due
// or mastered the old wording was, so it is overwritten fresh —
// latency cleared, wording restamped — never revived by a pull and
// never skipped as already due. A matching row is stamped too, which
// is where a legacy null row gains its wording without a review.
async function pullPaoReflexes(scores) {
  const now = new Date();
  let pulled = 0;
  for (const { entry, direction, role } of paoPulledReflexes(scores)) {
    const row = allPaoStats.find(x => x.entry_id === entry.id && x.direction === direction);
    const current = paoStatsMatchWording(row, entry, role) ? row : null;
    if (current?.next_review && new Date(current.next_review) <= now) continue;
    const wording = paoRoleWording(entry, role);
    if (current) {
      const fields = { next_review: now.toISOString(), wording, updated_at: now.toISOString() };
      const { error } = await state.db.from('pao_stats').update(fields).eq('id', row.id);
      if (error) throw error;
      Object.assign(row, fields);
    } else {
      const fresh = { stability: 0, difficulty: 5, wording,
        last_review: null, next_review: now.toISOString(), review_count: 0, relearning: 0,
        last_latency_ms: null, recent_latencies: null, updated_at: now.toISOString() };
      if (row) {
        const { error } = await state.db.from('pao_stats').update(fresh).eq('id', row.id);
        if (error) throw error;
        Object.assign(row, fresh);
      } else {
        const insert = { entry_id: entry.id, direction, ...fresh };
        const { data, error } = await state.db.from('pao_stats').insert(insert).select('*');
        if (error) throw error;
        allPaoStats.push((data && data[0]) || insert);
      }
    }
    pulled++;
  }
  return pulled;
}

window.paoRecallSubmit = async function() {
  const s = _paoTrain;
  if (!s || (s.mode !== 'encode' && s.mode !== 'long') || _paoTrainPending || s.scores?.length) return;
  _paoTrainPending = true;
  const btn = document.getElementById('paoRecallSubmit');
  if (btn) btn.disabled = true;
  try {
    const inputs = [...document.querySelectorAll('.pao-recall-input')];
    const scores = s.scenes.map((scene, i) =>
      scorePaoScene(scene, inputs.find(el => Number(el.dataset.scene) === i)?.value || ''));
    s.scores = scores;
    // Only the long number moves a schedule, and never in read-only.
    const pulled = s.mode === 'long' && !state.readOnlyMode ? await pullPaoReflexes(scores) : null;
    showPaoSceneResults(scores, s.encodingMs, pulled);
  } catch (e) {
    s.scores = [];
    if (btn) btn.disabled = false;
    showToast(t('toast.update_failed') + ': ' + (e?.message || e), 'error');
  } finally {
    _paoTrainPending = false;
  }
};

function showPaoSceneResults(scores, timeMs, pulled, timeKey = 'pao.encoding_time') {
  const s = _paoTrain;
  const exact = scores.filter(x => x.exact).length;
  const digitsOk = scores.reduce((a, x) => a + x.digitsOk, 0);
  const totalDigits = scores.length * 6;
  paoTrainRender(paoTrainMeta(t('flashcards.session_complete')), 100, `
    <div class="practice-summary pao-train-results">
      ${practiceSummaryLogo()}
      <h2>${t('flashcards.session_complete')}</h2>
      <div class="practice-summary-stats">
        ${paoStatHtml(`${exact} / ${scores.length}`, t('pao.scenes_exact'))}
        ${paoStatHtml(`${digitsOk} / ${totalDigits}`, t('pao.digits_right'))}
        ${paoStatHtml(paoSeconds(timeMs || 0), t(timeKey))}
      </div>
      ${pulled === null ? '' : `<p class="pao-train-note">${pulled ? t('pao.pulled_reflexes', pulled) : t('pao.nothing_pulled')}</p>`}
      <div class="pao-result-list">${scores.map((score, i) => `
        <div class="pao-result-row ${score.exact ? 'pao-scene-ok' : 'pao-scene-missed'}">
          <div class="pao-result-head">
            <span>${lucideIcon(score.exact ? 'check' : 'x', 15)} ${t('pao.scene_label', i + 1)}</span>
            <strong>${paoGrouped(score.truth)}</strong>
            ${score.exact ? '' : `<span class="pao-result-typed">${esc(score.typed ? paoGrouped(score.typed) : '—')}</span>`}
          </div>
          <div class="pao-train-context">${esc(PAO_ROLES.map(r => s.scenes[i][r][r]).join(' · '))}</div>
        </div>`).join('')}
      </div>
      ${paoSummaryActions(s.mode, s.mode === 'long' ? s.digits : null)}
    </div>`);
}


// ── New Deck ──
// Section helpers — mirrors the Lists page's chain/convert logic.
// nextFlashSortOrder: next sort_order within one parent (0 when empty).
function nextFlashSortOrder(parentId) {
  // Rows are normalized at load (kind/parent_id defaults), so parent_id
  // is either a section id or null here.
  const siblings = [..._deckMap.values()].filter(d => (d.parent_id ?? null) === (parentId ?? null));
  return siblings.reduce((m, d) => Math.max(m, Number(d.sort_order) || 0), -1) + 1;
}

function flashChildRow(parentId, name) {
  return [..._deckMap.values()].find(d => (d.parent_id ?? null) === (parentId ?? null) && (d.name || '').toLowerCase() === name.toLowerCase()) || null;
}

// Convert a bucket deck into a section: its cards, texts and PAO entries move into a
// fresh '*' bucket inside it first (like Lists/TODOs/Habits), then the
// row flips to kind='section'. The sequence runs through
// runDeckToSectionMigration (checked writes, flip last, id-precise
// rollback), so a failed move can never strand items inside a section
// row, where deck buckets never render them. The '*' bucket carries
// the converted deck's type and PAO letter code, so an empty text
// deck's star bucket still renders as a text deck and a converted
// grid keeps the letters its cells were chosen under — the code
// describes the entries, not the section the original row becomes.
async function convertDeckToSection(row) {
  // Reload first: a failed attempt never reaches the reload at the end
  // of this function, so the map may not know about a leftover '*' bucket
  // yet — and the retry must reuse it, not insert a second one.
  await loadFlashcardDecks();
  row = _deckMap.get(row.id) ?? row;
  // Reuse a leftover '*' bucket from a failed attempt instead of
  // inserting a second one — a retry after a swallowed delete failure
  // or a kept star (failed rollback) must not create a duplicate.
  // Reuse is safe even when the leftover holds items: the retry's bulk
  // moves add the deck's remaining items into the same bucket.
  const existingStar = flashChildRow(row.id, '*');
  let starId = existingStar?.id || null;
  const carried = starBucketCarriedFields(row, ['deck_type', 'pao_code']);
  if (starId) {
    // A leftover may predate an edit to the deck (or this fix): sync
    // the carried fields before anything moves, checked, so the
    // retry cannot land the entries in a bucket with stale letters.
    const { error } = await state.db.from('flashcard_decks').update(carried).eq('id', starId);
    if (error) throw error;
  } else {
    const starRow = {
      name: '*', shortname: null, color: row.color || FLASH_SECTION_DEFAULT_COLOR,
      sort_order: 0, kind: 'bucket', parent_id: row.id, ...carried,
    };
    const { data, error } = await state.db.from('flashcard_decks').insert(starRow).select();
    if (error) throw error;
    starId = data?.[0]?.id;
    // Abort without flipping kind if the '*' bucket is missing — see
    // convertListBucketToSection.
    if (!starId) throw new Error('section-convert-star-missing');
  }
  await runDeckToSectionMigration(state.db, {
    deckId: row.id, deckName: row.name ?? '', starId,
  });
  await loadFlashcardDecks();
}

// Create the section chain for path segments (like ensureListSectionChain).
// A segment colliding with an existing bucket converts that bucket.
// guardId (the row being renamed) must never land inside itself or one
// of its own descendants — a typed path resolving there throws.
async function ensureFlashSectionChain(segments, startParentId = null, guardId = null) {
  let parentId = startParentId || null;
  for (const seg of (segments || [])) {
    let row = flashChildRow(parentId, seg);
    if (row && guardId && (row.id === guardId || descendantsOf(getDeckTree().byId.get(guardId) || { children: [] }).some(n => n.id === row.id))) {
      throw new Error('section-cycle');
    }
    if (!row) {
      const { data, error } = await state.db.from('flashcard_decks').insert({
        name: seg, shortname: null, color: FLASH_SECTION_DEFAULT_COLOR,
        sort_order: nextFlashSortOrder(parentId), kind: 'section', parent_id: parentId,
      }).select();
      if (error) throw error;
      row = data?.[0] || null;
      if (!row) throw new Error('section-create-failed');
      await loadFlashcardDecks();
    } else if (!isSectionRow(row)) {
      await convertDeckToSection(row);
      row = _deckMap.get(row.id);
    }
    parentId = row.id;
  }
  return parentId;
}

window.openAddFlashDeckModal = function(sectionId) {
  closeAllFlashModals();
  const defaultColor = nextPaletteColor(_deckMap);
  const html = `<div class="modal-overlay" id="addFlashDeckModal" style="display:flex;" data-action="close-add-flash-deck" data-overlay-close="true">
    <div class="modal">
      <h2>${lucideIcon('brain', 18, '#06b6d4')} ${t('flashcards.new_deck')}</h2>
      <label>${t('flashcards.deck_name')}</label>
      <input type="text" id="newDeckName" placeholder="${t('flashcards.deck_placeholder')}">
      <div class="modal-row">
        <div class="modal-field">
          <label>${t('common.shortname')}</label>
          <input type="text" id="newDeckShortname" placeholder="${t('flashcards.shortname_placeholder')}" maxlength="20">
        </div>
        <div class="modal-field">
          <label>${t('common.color')}</label>
          <input type="color" id="newDeckColor" value="${defaultColor}">
        </div>
      </div>
      <label>${t('flashcards.deck_type')}</label>
      <div class="deck-type-selector">
        <button class="deck-type-btn active" id="deckTypeFlashcard" data-action="select-deck-type" data-type="flashcard">${lucideIcon('layers', 14)} ${t('flashcards.type_flashcard')}</button>
        <button class="deck-type-btn" id="deckTypeText" data-action="select-deck-type" data-type="text">${lucideIcon('book-open', 14)} ${t('flashcards.type_text')}</button>
        <button class="deck-type-btn" id="deckTypePao" data-action="select-deck-type" data-type="pao">${lucideIcon('layout-grid', 14)} ${t('pao.type')}</button>
      </div>
      <input type="hidden" id="newDeckType" value="flashcard">
      <div class="modal-actions">
        <button class="modal-cancel" data-action="close-add-flash-deck">${t('common.cancel')}</button>
        <button class="modal-save" data-action="save-new-flash-deck">${t('common.save')}</button>
      </div>
    </div>
  </div>`;
  document.body.insertAdjacentHTML('beforeend', html);
  // Parent section when opened from a section header's add button
  // (open-add-flash-deck-in-section); empty for a top-level deck.
  document.getElementById('addFlashDeckModal').dataset.parentId = sectionId || '';
  document.getElementById('newDeckName').focus();
};

window.selectDeckType = function(type) {
  document.getElementById('newDeckType').value = type;
  document.getElementById('deckTypeFlashcard').classList.toggle('active', type === 'flashcard');
  document.getElementById('deckTypeText').classList.toggle('active', type === 'text');
  document.getElementById('deckTypePao').classList.toggle('active', type === 'pao');
};

window.closeAddFlashDeckModal = function() {
  const m = document.getElementById('addFlashDeckModal'); if (m) m.remove();
};

window.saveNewFlashDeck = async function() {
  const rawName = document.getElementById('newDeckName').value.trim();
  const segments = parseSectionPath(rawName);
  if (!segments.length) { showToast(t('toast.name_required')); return; }
  // Path syntax ('Geography > World Capitals') creates the section
  // chain, like Lists; a section header's add button fixes the parent.
  const modal = document.getElementById('addFlashDeckModal');
  const startParentId = modal?.dataset.parentId || null;
  const name = segments[segments.length - 1];

  const type = ['text', 'pao'].includes(document.getElementById('newDeckType').value) ? document.getElementById('newDeckType').value : 'flashcard';
  if (state.db.connected) {
    const shortname = document.getElementById('newDeckShortname').value.trim() || null;
    const color = document.getElementById('newDeckColor').value;
    let parentId;
    try {
      parentId = await ensureFlashSectionChain(segments.slice(0, -1), startParentId);
    } catch (e) {
      // A cycle is a validation error (same toast as before); anything
      // else is a failed conversion write and must say so.
      if (e?.message === 'section-cycle') showToast(t('toast.name_required'), 'error');
      else showToast(t('toast.update_failed') + ': ' + (e?.message || e), 'error');
      return;
    }
    // Names are unique among siblings only, like the other pages —
    // the same name may exist in another section.
    if (siblingNameTaken([..._deckMap.values()], parentId, name, null)) {
      showToast(t('flashcards.deck_exists_at_level', name), 'error');
      return;
    }
    const sortOrder = nextFlashSortOrder(parentId);
    await state.db.from('flashcard_decks').insert({ name, shortname, color, sort_order: sortOrder, deck_type: type, kind: 'bucket', parent_id: parentId });
    await loadFlashcardDecks();
  }

  closeAddFlashDeckModal();
  showToast(t('toast.added'), 'success');
  await refreshFlashcards();
};

function closeAllFlashModals() {
  ['addFlashcardModal', 'editFlashcardModal', 'addDraftModal', 'addFlashDeckModal', 'addTextModal', 'editTextModal', 'editDeckModal', 'importFlashModal', 'editChunkModal', 'paoEntryModal', 'paoImportModal', 'paoExportModal'].forEach(id => {
    const m = document.getElementById(id); if (m) m.remove();
  });
  if (window.closeChunkPanel) window.closeChunkPanel();
}

// ── Pure session helpers ──
// Extracted from startPractice/showNextCard so the session mechanics can
// be tested as state transitions (see tests/tests.js 'relearning: ...').
// They take plain data and return new state; they never touch the DOM,
// the session globals, or the DB.

// Pick the next card to present, honouring relearning steps:
// - a relearning card whose step is due jumps ahead of the queue;
// - a card whose step has not elapsed never comes back early: when
//   the queue empties, the session ends and the card waits for the
//   next session (it stays in `relearning`, due after its step);
// - a card is never queued twice for one scheduled step.
// Returns { next, queue, relearning } with fresh arrays; inputs untouched.
function pickNextCard(queue, relearning, now) {
  const q = [...queue];
  const rl = [...relearning].sort((a, b) => a.dueAt - b.dueAt);
  const due = [];
  while (rl.length > 0 && rl[0].dueAt <= now) due.push(rl.shift().card);
  const fresh = due.filter(c => !q.find(s => s.id === c.id));
  if (fresh.length > 0) q.unshift(...fresh);
  return { next: q[0] || null, queue: q, relearning: rl };
}

// Choose the session's cards from the due pool, grouped by priority:
// relearning/short-interval first (stability ≤ 2 — including a
// card whose 10-minute step elapsed after a session restart), then
// overdue (stalest first), then new cards. New cards wait while
// anything reviewed is due. The cap is applied in priority order.
// Returns { failed, overdue, fresh }; see orderSessionQueue for how
// the groups are presented.
function selectSessionCards(pool, sessionSize) {
  const failed = pool.filter(c => c.last_review && c.stability > 0 && c.stability <= 2);
  const overdue = pool.filter(c => c.last_review && c.stability > 2)
    .sort((a, b) => new Date(a.next_review || 0) - new Date(b.next_review || 0));
  // New cards wait until nothing is due: no new material while
  // unmastered cards are pending.
  const dueCount = pool.filter(c => c.last_review).length;
  const fresh = dueCount > 0 ? [] : pool.filter(c => !c.last_review).sort(() => Math.random() - 0.5);
  const groups = { failed: [], overdue: [], fresh: [] };
  let total = 0;
  for (const [key, group] of [['failed', failed], ['overdue', overdue], ['fresh', fresh]]) {
    for (const card of group) {
      if (total >= sessionSize) break;
      groups[key].push(card);
      total++;
    }
    if (total >= sessionSize) break;
  }
  return groups;
}

// Present the selected groups in priority order, shuffled within each
// group: a lapsed card is always presented before any overdue card,
// and overdue cards before any new card — the order inside a group
// stays random.
function orderSessionQueue(groups) {
  const shuffle = arr => [...arr].sort(() => Math.random() - 0.5);
  return [...shuffle(groups.failed), ...shuffle(groups.overdue), ...shuffle(groups.fresh)];
}

// ── Practice Session ──
function startPractice(deckFilter, anchorEl) {
  const now = new Date();
  const pool = cardsInPracticeScope(deckFilter || '__all')
    .filter(c => !c.last_review || !c.next_review || new Date(c.next_review) <= now);
  if (pool.length === 0) { showAllCaughtUp('cards', anchorEl); return; }

  sessionScope = deckFilter || null;

  const SESSION_SIZE = 10;
  sessionQueue = orderSessionQueue(selectSessionCards(pool, SESSION_SIZE));
  sessionRelearning = [];
  sessionRatedIds = new Set();
  sessionDone = 0;
  sessionCorrect = 0;
  sessionActive = true;
  sessionTotal = sessionQueue.length;
  showPracticeOverlay();
  showNextCard();
}
window.startPractice = startPractice;


// Generate storm logo watermark SVG for practice overlays
function practiceHeaderLogo() {
  return `<svg class="practice-header-logo" viewBox="0 0 400 400" xmlns="http://www.w3.org/2000/svg">${generateStorm(LOGO_DEFAULTS, 400)}</svg>`;
}
function practiceSummaryLogo() {
  return `<svg class="practice-summary-logo" viewBox="0 0 400 400" xmlns="http://www.w3.org/2000/svg">${generateStorm(LOGO_DEFAULTS, 400)}</svg>`;
}

function showPracticeOverlay() {
  let overlay = document.getElementById('practiceOverlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'practiceOverlay';
    overlay.className = 'practice-overlay';
    document.body.appendChild(overlay);
  }
  overlay.style.display = 'flex';
  document.body.style.overflow = 'hidden';
}

function hidePracticeOverlay() {
  const overlay = document.getElementById('practiceOverlay');
  if (overlay) overlay.style.display = 'none';
  document.body.style.overflow = '';
  sessionActive = false;
}

function showNextCard() {
  const overlay = document.getElementById('practiceOverlay');
  if (!overlay) return;
  // Relearning cards whose step is due jump the queue; a card whose
  // step has not elapsed never comes back early — when the queue
  // empties, the session ends and the card waits for the next session.
  const picked = pickNextCard(sessionQueue, sessionRelearning, new Date());
  sessionQueue = picked.queue;
  sessionRelearning = picked.relearning;
  if (!picked.next) { showSessionSummary(); return; }

  const card = picked.next;
  const pct = sessionTotal > 0 ? Math.min(100, Math.round((sessionDone / sessionTotal) * 100)) : 0;

  overlay.innerHTML = `
    <div class="practice-header">
      ${practiceHeaderLogo()}
      <div class="practice-progress-bar"><div class="practice-progress-fill" style="width:${pct}%;"></div></div>
      <div class="practice-meta"><span class="practice-meta-text">${sessionDone} / ${sessionTotal} · ${esc(getDeckDisplayName(deckIdForCard(card)))}${card.relearning ? ` · ${t('flashcards.relearning')}` : ''}</span></div>
      <button class="practice-close" data-action="end-practice" aria-label="${esc(t('common.close'))}">${lucideIcon('x', 20, 'currentColor')}</button>
    </div>
    <div class="practice-card-area" data-action="toggle-card" tabindex="0" role="button" aria-label="${t('flashcards.toggle_card')}" aria-pressed="false">
      <div class="practice-card" id="practiceCard">
        <div class="practice-card-front">
          <div class="practice-card-label">${t('flashcards.question')}</div>
          <div class="practice-card-text">${esc(card.front)}</div>
        </div>
        <div class="practice-card-back">
          <div class="practice-card-label">${t('flashcards.answer')}</div>
          <div class="practice-card-text">${esc(card.back)}</div>
        </div>
      </div>
    </div>
    <div class="practice-hint" id="practiceHint">${t('flashcards.tap_to_reveal')}</div>
    <div class="practice-buttons" id="practiceButtons" style="display:none;">
      <button class="rating-btn rating-again" data-action="rate-card" data-rating="1">${t('flashcards.again')}</button>
      <button class="rating-btn rating-hard" data-action="rate-card" data-rating="2">${t('flashcards.hard')}</button>
      <button class="rating-btn rating-good" data-action="rate-card" data-rating="3">${t('flashcards.good')}</button>
      <button class="rating-btn rating-easy" data-action="rate-card" data-rating="4">${t('flashcards.easy')}</button>
    </div>`;
}

window.toggleCard = function() {
  const card = document.getElementById('practiceCard');
  // Ignore taps while a rating is in flight: flipping mid-write would
  // hide the buttons under the rating being recorded.
  if (!card || _ratingInProgress) return;
  const area = card.closest('.practice-card-area');
  const hint = document.getElementById('practiceHint');
  const buttons = document.getElementById('practiceButtons');
  if (card.classList.contains('flipped')) {
    // Back to the front: a tap too early is recoverable — think again.
    card.classList.remove('flipped');
    if (hint) hint.style.display = '';
    if (buttons) buttons.style.display = 'none';
  } else {
    card.classList.add('flipped');
    if (hint) hint.style.display = 'none';
    if (buttons) buttons.style.display = 'flex';
  }
  if (area) area.setAttribute('aria-pressed', String(card.classList.contains('flipped')));
};

let _ratingInProgress = false;
window.rateCard = async function(rating) {
  // Delegation passes el.dataset.rating — a string. The FSRS core
  // compares ratings strictly (rating === 1), so coerce here: without
  // it, clicking Again was silently treated as a success.
  rating = Number(rating);
  if (_ratingInProgress) return;
  if (sessionQueue.length === 0) return;
  _ratingInProgress = true;
  // Disable buttons visually while processing
  document.querySelectorAll('#practiceButtons .rating-btn').forEach(b => b.disabled = true);
  const headerLogo = document.querySelector('.practice-header-logo');
  if (headerLogo) headerLogo.classList.add('spinning');
  try {
    const card = sessionQueue.shift();
    sessionDone++;
    sessionRatedIds.add(card.id);
    if (rating >= 3) sessionCorrect++;
    // Read-only mode: the session still advances, but the rating is not
    // recorded — no FSRS update in memory or in the DB, so the card
    // stays due exactly as the last online version left it.
    if (!state.readOnlyMode) {
      const now = new Date();
      const updates = fsrsUpdate(card, rating, now);
      Object.assign(card, updates);
      const idx = allCards.findIndex(c => c.id === card.id);
      if (idx >= 0) Object.assign(allCards[idx], updates);
      if (state.db.connected) await state.db.from('flashcards').update(updates).eq('id', card.id);
      // Lapsed (or still relearning) card: queued for re-presentation
      // once its 10-minute step is due — in a later session, since a card
      // whose step has not elapsed never returns early. The session total
      // stays fixed at the starting size: counting the re-presentation
      // here would read 3/6 for a 3-card session.
      if (updates.relearning === 1) {
        sessionRelearning.push({ card, dueAt: new Date(updates.next_review) });
      }
    }
    showNextCard();
  } finally {
    _ratingInProgress = false;
  }
};

window.endPractice = function() {
  hidePracticeOverlay();
  renderFlashcards();
};

function showSessionSummary() {
  const overlay = document.getElementById('practiceOverlay');
  if (!overlay) return;
  const accuracy = sessionDone > 0 ? Math.round((sessionCorrect / sessionDone) * 100) : 0;

  // Check if there are more cards due for continue option
  const now = new Date();
  const remainingPool = cardsInPracticeScope(sessionScope || '__all')
    .filter(c => !c.next_review || new Date(c.next_review) <= now);
  const hasMore = remainingPool.length > 0;

  const continueBtn = hasMore
    ? `<button class="btn practice-continue-btn" data-action="start-practice" data-scope="${esc(sessionScope || '')}">${t('flashcards.continue_session')}</button>`
    : '';

  overlay.innerHTML = `
    <div class="practice-summary">
      ${practiceSummaryLogo()}
      <div class="practice-summary-emoji">${accuracy >= 80 ? lucideIcon('trophy', 32) : accuracy >= 50 ? lucideIcon('flame', 32) : lucideIcon('book-open', 32)}</div>
      <h2>${t('flashcards.session_complete')}</h2>
      <div class="practice-summary-stats">
        <div class="practice-summary-stat"><span class="practice-stat-val">${sessionRatedIds.size}</span><span class="practice-stat-lbl">${t('flashcards.cards_reviewed')}</span></div>
        <div class="practice-summary-stat"><span class="practice-stat-val">${sessionCorrect}</span><span class="practice-stat-lbl">${t('flashcards.good_plus')}</span></div>
        <div class="practice-summary-stat"><span class="practice-stat-val">${accuracy}%</span><span class="practice-stat-lbl">${t('flashcards.accuracy')}</span></div>
      </div>
      <div class="practice-summary-actions">
        ${continueBtn}
        <button class="btn practice-done-btn" data-action="end-practice">${t('common.close')}</button>
      </div>
    </div>`;
}

// Show "all caught up" overlay when no cards/texts are due
function showAllCaughtUp(kind, anchorEl) {
  const subtitle = kind === 'texts'
    ? t('text_revision.all_caught_up_texts')
    : t('flashcards.all_caught_up_cards');
  // An empty PAO grid is not caught up, it is not started: its notice
  // is the hint alone, in the same anchored tooltip.
  const msg = kind === 'pao-empty' ? t('pao.empty_grid_hint')
    : `${t('flashcards.all_caught_up')} ${subtitle}`;

  // Show as an anchored tooltip near the clicked button
  if (anchorEl) {
    // Remove any existing tooltip
    document.querySelectorAll('.caught-up-tooltip').forEach(el => el.remove());
    const tip = document.createElement('div');
    tip.className = 'caught-up-tooltip';
    tip.textContent = msg;
    document.body.appendChild(tip);
    const rect = anchorEl.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    tip.style.top = `${rect.bottom + 8}px`;
    // Position centered on button, then clamp to 12px from each edge
    requestAnimationFrame(() => {
      const tipW = tip.offsetWidth;
      const center = rect.left + rect.width / 2;
      let left = center - tipW / 2;
      left = Math.max(12, Math.min(left, vw - tipW - 12));
      tip.style.left = `${left}px`;
    });
    setTimeout(() => tip.classList.add('caught-up-tooltip-visible'), 10);
    setTimeout(() => {
      tip.classList.remove('caught-up-tooltip-visible');
      setTimeout(() => tip.remove(), 200);
    }, 2500);
  } else {
    showToast(msg, 'success');
  }
}

// ===================================================================
// TEXT REVISION — Spaced Repetition for Poems / Texts
// ===================================================================

// ── Text Item Rendering ──
// Segments shown on the chunk bar before Show more; the rest stay in the
// DOM (hidden by CSS) so expanding needs no re-render.
const TR_BAR_COLLAPSED_COUNT = 16;
// Touch: segments are 28px targets, and the bar is 332px wide on a
// 390px phone — 10 x 28px + 3px gaps fits (11 would clip), so the
// collapsed bar shows 10 there, not 16.
const TR_BAR_COLLAPSED_COUNT_TOUCH = 10;
function renderTextItem(tx, color) {
  const chunks = allChunkProgress.filter(ch => ch.text_id === tx.id)
    .sort((a, b) => a.chunk_index - b.chunk_index);
  const now = new Date();
  const totalChunks = chunks.length;
  // Every progress number counts revisable chunks only: a scene chunk
  // with none of the role's lines is hatched fine on the bar, so it must
  // not hold the label below full either — nor count as mastered on a
  // legacy row. The bar itself still shows every chunk, and chunk
  // positions ("Chunk K of N") stay positions in the whole text.
  const sceneChunks = tx.focus_role ? getTextChunks(tx) : null;
  const revisableChunks = chunks.filter(ch => chunkHasRoleLines(tx, ch.chunk_index, sceneChunks));
  const masteredChunks = revisableChunks.filter(ch => ch.last_review && ch.stability >= 21 && ch.next_review && new Date(ch.next_review) > now).length;
  const dueChunks = revisableChunks.filter(ch => isNewOrDue(ch, now)).length;
  const chunksLabel = totalChunks > 0 && revisableChunks.length === 0
    ? t('text_revision.chunks_none_for_role')
    : `${masteredChunks}/${revisableChunks.length} chunks`;
  const lines = tx.content.split('\n');
  const lineCount = lines.length;

  const titleTrunc = tx.title.length > 70 ? tx.title.slice(0, 70) + '...' : tx.title;
  const authorStr = tx.author ? ` — ${esc(tx.author)}` : '';

  // Chunk-level progress bar, full item width so segments keep a usable
  // size on phone. Each segment is a button: tap (or long hover, via its
  // title) opens that chunk's stats / revise / edit menu.
  let progressBar = '';
  let borderColor = color;
  if (totalChunks > 0) {
    let newCount = 0, dueCount = 0, okCount = 0, mastCount = 0;
    // Scene chunks holding none of the focus role's lines are fine as
    // they are — green hatched, never new or due, and out of the
    // majority border below. The predicate is the pickers' own
    // (chunkHasRoleLines), so bar and revision can never disagree.
    const segments = chunks.map(ch => {
      const noRole = !chunkHasRoleLines(tx, ch.chunk_index, sceneChunks);
      const isNew = !ch.last_review;
      const isDue = !isNew && (!ch.next_review || new Date(ch.next_review) <= now);
      let cls = 'tr-seg-ok';
      if (noRole) { cls = 'tr-seg-no-role'; }
      else if (isNew) { cls = 'tr-seg-new'; newCount++; }
      else if (isDue) { cls = 'tr-seg-due'; dueCount++; }
      else if (ch.stability >= 21) { cls = 'tr-seg-mastered'; mastCount++; }
      else { okCount++; }
      // In-segment fill: the colour carries the scheduling state, the
      // fill height carries the latest revision score (0..1). No scores
      // yet → no fill. A latest score of 0 would be invisible as a fill,
      // so it gets a red bottom border instead — a revised-and-failed
      // chunk must never look like an unrevised one. The exact value
      // lives in the tooltip and panel.
      // A role-less chunk carries no score fill either: the hatching
      // is the whole story, whatever a legacy progress row holds.
      const latest = noRole ? null : latestChunkScore(ch.recent_scores);
      const chunkLabel = t('text_revision.chunk_title', ch.chunk_index + 1, totalChunks);
      const statusWord = isNew ? t('flashcards.new_card')
        : isDue ? t('flashcards.due')
        : (ch.stability >= 21 ? t('flashcards.filter_mastered') : t('text_revision.chunk_status_ok'));
      const scoreWord = latest === null ? t('text_revision.chunk_never') : `${scorePct(latest)}%`;
      const title = noRole
        ? `${chunkLabel} — ${t('text_revision.chunk_no_role_short')}`
        : `${chunkLabel} — ${statusWord} · ${t('text_revision.chunk_last_score')}: ${scoreWord}`;
      return `<button type="button" class="tr-seg ${cls}${latest === 0 ? ' tr-seg-zero' : ''}" data-action="open-chunk-panel" data-text-id="${esc(tx.id)}" data-chunk-index="${ch.chunk_index}" aria-label="${esc(chunkLabel)}" title="${esc(title)}">${latest === null ? '' : `<span class="tr-seg-fill" style="width:${scorePct(latest)}%"></span>`}</button>`;
    }).join('');
    const collapsedCount = isTouchDevice() ? TR_BAR_COLLAPSED_COUNT_TOUCH : TR_BAR_COLLAPSED_COUNT;
    const hiddenCount = totalChunks - collapsedCount;
    progressBar = `<div class="tr-progress-wrap"><div class="tr-progress-bar">${segments}</div>${hiddenCount > 0 ? `<button type="button" class="tr-bar-toggle" data-action="toggle-chunk-bar" data-text-id="${esc(tx.id)}" data-hidden="${hiddenCount}"><span class="tr-bar-toggle-label">${t('text_revision.chunk_show_more', hiddenCount)}</span> ${lucideIcon('chevron-down', 14)}</button>` : ''}</div>`;
    // Border = majority chunk status color
    const counts = [
      { n: mastCount, c: 'var(--fc-mastered)' },
      { n: okCount, c: 'var(--fc-ok)' },
      { n: dueCount, c: 'var(--fc-due)' },
      { n: newCount, c: 'var(--fc-new)' },
    ];
    borderColor = counts.reduce((a, b) => b.n > a.n ? b : a).c;
  }

  const previewLines = lines.slice(0, 3).map(l => esc(l || '\u00A0')).join('<br>');

  return `<div class="bucket-item todo-item tr-text-item" data-text-id="${tx.id}" style="border-left:3px solid ${borderColor};">
    <div class="todo-row">
      <div class="tr-text-info">
        <span class="todo-text"><strong>${esc(titleTrunc)}</strong><span class="tr-author">${authorStr}</span></span>
        <span class="tr-meta">${lineCount} lines ${lucideIcon('layers', 12)} ${chunksLabel}${dueChunks > 0 ? ` <span class="tr-due-badge">${dueChunks} due</span>` : ''}${tx.focus_role ? ` <span class="tr-role-badge">${t('text_revision.role_badge_prefix')}${esc(tx.focus_role)}</span>` : ''}</span>
      </div>
      <div class="todo-actions">
        <button data-action="copy-item-link" data-link-type="flashtext" data-id="${esc(tx.id)}" title="${t('common.copy_link')}" aria-label="${t('common.copy_link')}">${lucideIcon('link', 16)}</button>
        <button data-action="start-text-practice-for-text" data-id="${esc(tx.id)}" title="${t('text_revision.revise_this')}">${lucideIcon('book-open', 16)}</button>
        <button data-action="start-text-practice-all-chunks" data-id="${esc(tx.id)}" title="${t('text_revision.revise_all_chunks')}">${lucideIcon('layers', 16)}</button>
        <button class="tr-expand-toggle" data-text-id="${tx.id}" title="Expand">${lucideIcon('chevron-down', 16)}</button>
        <button data-action="open-edit-text" data-id="${esc(tx.id)}" title="${t('common.edit')}">${lucideIcon('pencil', 16)}</button>
        <button data-action="delete-text" data-id="${esc(tx.id)}" title="${t('common.delete')}">${lucideIcon('trash-2', 16)}</button>
      </div>
    </div>
    ${progressBar}
    <div class="tr-text-body" id="trBody-${tx.id}" style="display:none;">
      <div class="tr-text-preview">${previewLines}${lineCount > 3 ? '<br><span class="tr-more">...</span>' : ''}</div>
    </div>
  </div>`;
}

// ── Chunk Menu (stats / revise / edit for one chunk) ──
function findChunk(textId, chunkIndex) {
  const tx = allTexts.find(t => t.id === textId);
  if (!tx) return null;
  const chunk = allChunkProgress.find(ch => ch.text_id === textId && ch.chunk_index === chunkIndex);
  if (!chunk) return null;
  return { tx, chunk };
}

function chunkFmtDate(s) {
  try {
    return new Date(s).toLocaleDateString(getLang(), { month: 'short', day: 'numeric', year: 'numeric' });
  } catch { return s || ''; }
}

// ── Chunk panel: a small popover by the segment, not a modal ──
// Click opens it at once; desktop hover waits 2s (same delay as the
// item row actions). It offers three actions: Show stats renders the
// stats inside the same panel — stats only, no text, with a recall
// ring, a recall-decay curve and stability/difficulty bars — Revise
// starts the revision overlay directly, and only Edit opens a modal.
// Opening: panel follows the segment; closing: the close button,
// tapping/clicking elsewhere, Escape, or moving away from both segment
// and panel. Scrolling moves the panel with its segment (it only closes
// once the segment leaves the viewport). While open, the owning text item
// carries .chunk-panel-open, which freezes its row actions in whatever
// state they had (see item-utils: the hover timer skips panel-open
// items and mouseleave never hides them, and segment hover never shows
// them) so the bar never shifts under the panel. An open panel never
// shortens the hover delay for another segment: crossing chunks on the
// way to the panel must not change which chunk it belongs to.
let _chunkPanelEl = null, _chunkPanelSeg = null, _chunkPanelItem = null;
let _chunkPanelTextId = null, _chunkPanelIndex = null, _chunkPanelView = 'options';
// Side the panel opened on ('above' | 'below'), frozen for its
// lifetime — see chunkPanelPosition.
let _chunkPanelSide = null;
let _chunkPanelHideTimer = null, _chunkPanelHoverBound = false;
let _chunkPanelHoverTimer = null, _chunkPanelHoverSeg = null;
// Same 2s delay as the item row actions: hovering a segment must not
// pop the panel open on a mere pass-over; a click opens it at once.
const CHUNK_PANEL_HOVER_DELAY_MS = 2000;

function _chunkPanelCancelHoverTimer() {
  if (_chunkPanelHoverTimer) { clearTimeout(_chunkPanelHoverTimer); _chunkPanelHoverTimer = null; }
  _chunkPanelHoverSeg = null;
}

// Recall-decay curve for the stats view: the same FSRS curve the app
// schedules from, sampled from the last review to the next one (or past
// today when there is no next review), with today marked on it.
function chunkRecallCurveSvg(S, lastReview, horizon, now) {
  const W = 256, H = 84, padX = 4, padTop = 12, padBottom = 6;
  const start = new Date(lastReview).getTime(), end = horizon.getTime();
  const span = Math.max(1, end - start);
  const xFor = (ms) => padX + (W - 2 * padX) * clamp((ms - start) / span, 0, 1);
  const yFor = (r) => padTop + (H - padTop - padBottom) * (1 - clamp(r, 0, 1));
  const pts = [];
  for (let i = 0; i <= 48; i++) {
    const ms = start + span * i / 48;
    pts.push([xFor(ms), yFor(retrievability(S, lastReview, new Date(ms).toISOString()))]);
  }
  const line = pts.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  const area = `M ${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)} L ${line.split(' ').slice(1).join(' L ')} L ${pts[pts.length - 1][0].toFixed(1)},${(H - padBottom).toFixed(1)} L ${pts[0][0].toFixed(1)},${(H - padBottom).toFixed(1)} Z`;
  const nowMs = now.getTime();
  const nowX = xFor(nowMs), nowY = yFor(retrievability(S, lastReview, now.toISOString()));
  const todayX = Math.max(22, Math.min(W - 22, nowX));
  return `<svg class="tr-chunk-curve" viewBox="0 0 ${W} ${H}" role="img" aria-label="${t('text_revision.chunk_retrievability')}">
    <path d="${area}" fill="var(--accent-dim)" stroke="none"/>
    <polyline points="${line}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    <line x1="${nowX.toFixed(1)}" y1="${padTop}" x2="${nowX.toFixed(1)}" y2="${(H - padBottom).toFixed(1)}" stroke="var(--muted)" stroke-width="1" stroke-dasharray="3 3"/>
    <circle cx="${nowX.toFixed(1)}" cy="${nowY.toFixed(1)}" r="3.5" fill="var(--accent)"/>
    <text x="${todayX.toFixed(1)}" y="10" text-anchor="middle" class="tr-chunk-curve-label">${t('common.today')}</text>
  </svg>`;
}

function chunkPanelStatsHtml(tx, chunk, chunkIndex, chunks) {
  // A role-less chunk has no schedule to describe: the note is the
  // whole stats view, whatever a legacy progress row holds — never
  // "New, revise it to start scheduling" above a cannot-be-revised note.
  if (!chunkHasRoleLines(tx, chunkIndex, chunks)) {
    return `<p class="tr-chunk-note">${t('text_revision.chunk_no_role_lines')}</p>`;
  }
  const now = new Date();
  const isNew = !chunk.last_review;
  const isDue = isChunkDue(chunk, now);
  const statusKey = isNew ? 'new' : isDue ? 'due' : (chunk.stability >= 21 ? 'mastered' : 'ok');
  const statusLabel = isNew ? t('flashcards.new_card')
    : isDue ? t('flashcards.due')
    : (chunk.stability >= 21 ? t('flashcards.filter_mastered') : t('text_revision.chunk_status_ok'));
  const statusColor = { new: 'var(--fc-new)', due: 'var(--fc-due)', ok: 'var(--fc-mastered)', mastered: 'var(--fc-mastered)' }[statusKey];
  const r = (!isNew && chunk.stability)
    ? retrievability(chunk.stability, chunk.last_review, now.toISOString()) : null;
  const mode = chunkReviseMode(chunk, now);
  // Recall ring: circumference for r=30 is 188.5.
  const ring = r === null
    ? `<div class="tr-chunk-ring"><svg viewBox="0 0 76 76" class="tr-chunk-ring-svg"><circle cx="38" cy="38" r="30" fill="none" stroke="var(--border)" stroke-width="7" stroke-dasharray="3 5"/></svg><span class="tr-chunk-ring-center">—</span></div>`
    : `<div class="tr-chunk-ring"><svg viewBox="0 0 76 76" class="tr-chunk-ring-svg"><circle cx="38" cy="38" r="30" fill="none" stroke="var(--border)" stroke-width="7"/><circle cx="38" cy="38" r="30" fill="none" stroke="var(--accent)" stroke-width="7" stroke-linecap="round" stroke-dasharray="${(188.5 * r).toFixed(1)} 188.5" transform="rotate(-90 38 38)"/></svg><span class="tr-chunk-ring-center">${Math.round(r * 100)}%</span></div>`;
  // Decay curve horizon: the next review when there is one (never
  // before today, so today stays on the chart), otherwise far enough
  // past the last review to show the decay, and never before today.
  let curve = '';
  if (!isNew) {
    const lastMs = new Date(chunk.last_review).getTime();
    const nextMs = chunk.next_review ? new Date(chunk.next_review).getTime() : null;
    const horizonMs = nextMs ? Math.max(nextMs, now.getTime())
      : Math.max(lastMs + Math.max(2 * (chunk.stability || 1), 7) * 86400000, now.getTime());
    const horizon = new Date(horizonMs);
    curve = `<div class="tr-chunk-curve-wrap">${chunkRecallCurveSvg(chunk.stability, chunk.last_review, horizon, now)}
      <div class="tr-chunk-curve-axis"><span>${chunkFmtDate(chunk.last_review)}</span><span>${chunkFmtDate(horizon.toISOString())}</span></div></div>`;
  } else {
    curve = `<p class="tr-chunk-panel-note">${t('text_revision.chunk_no_reviews')}</p>`;
  }
  const stabilityBar = isNew ? '' : `<div class="tr-chunk-bar"><span style="width:${Math.min(100, Math.round(chunk.stability / 21 * 100))}%"></span></div>`;
  const difficultyDots = isNew ? '' : `<div class="tr-chunk-dots">${Array.from({ length: 10 }, (_, i) =>
    `<span class="${i < Math.round(Number(chunk.difficulty) || 0) ? 'filled' : ''}"></span>`).join('')}</div>`;
  return `<div class="tr-chunk-viz">
      <div class="tr-chunk-viz-recall">${ring}<span class="tr-chunk-viz-label">${t('text_revision.chunk_retrievability')}</span></div>
      <div class="tr-chunk-viz-status"><span class="tr-chunk-status-badge" style="--status-color:${statusColor}">${esc(statusLabel)}</span></div>
    </div>
    ${curve}
    <div class="tr-chunk-panel-stats">
      <div class="tr-chunk-stat-row"><span class="tr-chunk-stat-label">${t('text_revision.chunk_stability')}</span><strong>${isNew ? '—' : String(chunk.stability)}</strong></div>
      ${stabilityBar}
      <div class="tr-chunk-stat-row"><span class="tr-chunk-stat-label">${t('text_revision.chunk_difficulty')}</span><strong>${isNew ? '—' : (Number(chunk.difficulty) || 0).toFixed(1)}</strong></div>
      ${difficultyDots}
      <div class="tr-chunk-stat-row"><span class="tr-chunk-stat-label">${t('text_revision.chunk_reviews')}</span><strong>${String(chunk.review_count || 0)}</strong></div>
      ${(() => {
        const scores = parseRecentScores(chunk.recent_scores);
        if (!scores.length) return '';
        const latestPct = scorePct(scores[scores.length - 1]);
        return `<div class="tr-chunk-stat-row"><span class="tr-chunk-stat-label">${t('text_revision.chunk_recent_scores')}</span><strong>${latestPct}%</strong></div>
      <div class="tr-chunk-score-bars" title="${esc(scores.map(s => `${scorePct(s)}%`).join(' · '))}">${scores.map(s => `<span style="height:${Math.max(4, scorePct(s))}%"></span>`).join('')}</div>`;
      })()}
      <div class="tr-chunk-stat-row"><span class="tr-chunk-stat-label">${t('text_revision.chunk_last_review')}</span><strong>${isNew ? t('text_revision.chunk_never') : chunkFmtDate(chunk.last_review)}</strong></div>
      <div class="tr-chunk-stat-row"><span class="tr-chunk-stat-label">${t('text_revision.chunk_next_review')}</span><strong>${(isNew || !chunk.next_review) ? t('text_revision.chunk_never') : chunkFmtDate(chunk.next_review)}</strong></div>
    </div>
    ${mode === 'practice' ? `<p class="tr-chunk-note">${t('text_revision.chunk_practice_note')}</p>` : ''}`;
}

function chunkPanelOptionsHtml(tx, chunkIndex, chunks) {
  const canRevise = chunkHasRoleLines(tx, chunkIndex);
  return `<div class="tr-chunk-panel-actions">
      <button type="button" class="tr-chunk-panel-btn" data-action="show-chunk-stats" data-text-id="${esc(tx.id)}" data-chunk-index="${chunkIndex}">${lucideIcon('bar-chart-3', 16)} ${t('text_revision.chunk_show_stats')}</button>
      <button type="button" class="tr-chunk-panel-btn" data-action="open-edit-chunk" data-text-id="${esc(tx.id)}" data-chunk-index="${chunkIndex}">${lucideIcon('pencil', 16)} ${t('text_revision.chunk_edit')}</button>
      <button type="button" class="tr-chunk-panel-btn" data-action="revise-chunk" data-text-id="${esc(tx.id)}" data-chunk-index="${chunkIndex}" ${canRevise ? '' : 'disabled'}>${lucideIcon('book-open', 16)} ${t('text_revision.chunk_revise')}</button>
      <button type="button" class="tr-chunk-panel-btn" data-action="revise-from-chunk" data-text-id="${esc(tx.id)}" data-chunk-index="${chunkIndex}">${lucideIcon('layers', 16)} ${t('text_revision.chunk_revise_from')}</button>
    </div>
    ${canRevise ? '' : `<p class="tr-chunk-panel-note">${t('text_revision.chunk_no_role_lines')}</p>`}`;
}

function chunkPanelHeaderHtml(title, withBack, preview) {
  return `<div class="tr-chunk-panel-header">
    ${withBack ? `<button type="button" class="tr-chunk-panel-nav" data-action="back-to-chunk-panel" data-text-id="${esc(_chunkPanelTextId)}" data-chunk-index="${_chunkPanelIndex}">${lucideIcon('chevron-left', 14)} ${t('text_revision.chunk_back')}</button>` : ''}
    <span class="tr-chunk-panel-title">${esc(title)}</span>
    <button type="button" class="tr-chunk-panel-close" data-action="close-chunk-panel" aria-label="${t('common.close')}">${lucideIcon('x', 14)}</button>
  </div>${preview ? `<p class="tr-chunk-panel-preview">${esc(preview)}</p>` : ''}`;
}

function chunkPanelRender() {
  if (!_chunkPanelEl) return;
  const found = findChunk(_chunkPanelTextId, _chunkPanelIndex);
  if (!found) { window.closeChunkPanel(); return; }
  const { tx, chunk } = found;
  const chunks = getTextChunks(tx);
  const title = `${tx.title} — ${t('text_revision.chunk_title', _chunkPanelIndex + 1, chunks.length)}`;
  const preview = chunkPreviewText(chunks[_chunkPanelIndex]);
  _chunkPanelEl.innerHTML = _chunkPanelView === 'stats'
    ? chunkPanelHeaderHtml(title, true, preview) + chunkPanelStatsHtml(tx, chunk, _chunkPanelIndex, chunks)
    : chunkPanelHeaderHtml(title, false, preview) + chunkPanelOptionsHtml(tx, _chunkPanelIndex, chunks);
  chunkPanelPosition();
}

function chunkPanelPosition() {
  if (!_chunkPanelEl || !_chunkPanelSeg) return;
  const rect = _chunkPanelSeg.getBoundingClientRect();
  const panel = _chunkPanelEl;
  panel.style.visibility = 'hidden';
  panel.style.display = 'block';
  const w = panel.offsetWidth, h = panel.offsetHeight;
  const vw = window.innerWidth, vh = window.innerHeight;
  const gap = 6;
  const below = vh - rect.bottom - gap;
  // The side is decided once, from the opening (options) view, and
  // frozen for the panel's lifetime. The stats view is much taller
  // than the options view, so re-deciding the flip on every render
  // would jump the panel to the other side of the segment when the
  // user clicks Show stats near the bottom of the page — leaving the
  // cursor hovering neither panel nor segment, and the mouseout timer
  // then closes the stats panel before it can be read. With the side
  // frozen, the taller view only grows within its side (clamped to
  // the viewport, scrollable via CSS max-height), so it always still
  // covers the spot the cursor is on.
  if (!_chunkPanelSide) {
    _chunkPanelSide = (below < h && rect.top - gap > below) ? 'above' : 'below';
  }
  const top = _chunkPanelSide === 'above'
    ? Math.max(8, rect.top - h - gap)
    : Math.min(rect.bottom + gap, Math.max(8, vh - h - 8));
  const left = Math.max(8, Math.min(rect.left + rect.width / 2 - w / 2, vw - w - 8));
  panel.style.top = `${top}px`;
  panel.style.left = `${left}px`;
  panel.style.visibility = 'visible';
}

function _chunkPanelDetachListeners() {
  if (_chunkPanelEl?._outsideClick) document.removeEventListener('click', _chunkPanelEl._outsideClick, true);
  if (_chunkPanelEl?._keyDown) document.removeEventListener('keydown', _chunkPanelEl._keyDown);
  if (_chunkPanelEl?._scrollReposition) { window.removeEventListener('scroll', _chunkPanelEl._scrollReposition, true); window.removeEventListener('resize', _chunkPanelEl._scrollReposition); }
}

// Scrolling must not close the panel: the scroll that brings a segment
// into view fires asynchronously, after the panel already opened, so a
// scroll-to-close would dismiss the panel on the very tap that opened
// it. Instead the panel follows its segment while scrolling, and only
// closes once the segment itself leaves the viewport.
function _chunkPanelOnScroll() {
  if (!_chunkPanelEl || !_chunkPanelSeg) return;
  const rect = _chunkPanelSeg.getBoundingClientRect();
  if (rect.bottom < 0 || rect.top > window.innerHeight) { window.closeChunkPanel(); return; }
  chunkPanelPosition();
}

window.closeChunkPanel = function() {
  _chunkPanelCancelHoverTimer();
  if (_chunkPanelHideTimer) { clearTimeout(_chunkPanelHideTimer); _chunkPanelHideTimer = null; }
  if (_chunkPanelEl) _chunkPanelDetachListeners();
  if (_chunkPanelEl) _chunkPanelEl.remove();
  if (_chunkPanelItem) {
    _chunkPanelItem.classList.remove('chunk-panel-open');
    // While the panel was open the row actions were frozen (neither
    // shown nor hidden, so the bar could not shift under the panel).
    // Only unfreeze them if the pointer has really left the item;
    // otherwise they keep whatever state they had.
    if (!_chunkPanelItem.matches(':hover')) {
      const actions = _chunkPanelItem.querySelector('.todo-actions');
      if (actions) actions.classList.remove('visible');
    }
  }
  _chunkPanelEl = null; _chunkPanelSeg = null; _chunkPanelItem = null;
  _chunkPanelTextId = null; _chunkPanelIndex = null; _chunkPanelView = 'options';
  _chunkPanelSide = null;
};

window.openChunkPanel = function(textId, chunkIndex, segEl) {
  _chunkPanelCancelHoverTimer();
  const found = findChunk(textId, chunkIndex);
  if (!found) { showToast(t('common.item_not_found'), 'error'); return; }
  const seg = segEl && segEl.classList && segEl.classList.contains('tr-seg') && segEl.isConnected ? segEl
    : Array.from(document.querySelectorAll('.tr-seg')).find(s => s.dataset.textId === textId && parseInt(s.dataset.chunkIndex || '0', 10) === chunkIndex);
  if (!seg) return;
  // Re-opening the same segment keeps the current view (options or stats);
  // it must not reset stats back to options or close the panel, or a
  // hover-then-click would dismiss what the user just opened.
  if (_chunkPanelEl && _chunkPanelTextId === textId && _chunkPanelIndex === chunkIndex) {
    _chunkPanelSeg = seg;
    if (_chunkPanelHideTimer) { clearTimeout(_chunkPanelHideTimer); _chunkPanelHideTimer = null; }
    chunkPanelPosition();
    return;
  }
  window.closeChunkPanel();
  const panel = document.createElement('div');
  panel.id = 'chunkPanel';
  panel.className = 'tr-chunk-panel';
  panel.setAttribute('role', 'dialog');
  document.body.appendChild(panel);
  _chunkPanelEl = panel; _chunkPanelSeg = seg;
  _chunkPanelItem = seg.closest('.tr-text-item');
  _chunkPanelTextId = textId; _chunkPanelIndex = chunkIndex; _chunkPanelView = 'options';
  if (_chunkPanelItem) {
    // Marker only: it tells the row-action hover timer to stay out
    // (see item-utils.js). It must NOT hide already-visible actions —
    // while the panel is open the actions are frozen in whatever state
    // they had, so the bar cannot shift under the panel.
    _chunkPanelItem.classList.add('chunk-panel-open');
  }
  chunkPanelRender();
  panel._outsideClick = (e) => {
    if (!_chunkPanelEl) return;
    if (e.target.closest('#chunkPanel') || e.target.closest('.tr-seg')) return;
    window.closeChunkPanel();
  };
  panel._keyDown = (e) => { if (e.key === 'Escape') window.closeChunkPanel(); };
  panel._scrollReposition = _chunkPanelOnScroll;
  document.addEventListener('click', panel._outsideClick, true);
  document.addEventListener('keydown', panel._keyDown);
  window.addEventListener('scroll', panel._scrollReposition, true);
  window.addEventListener('resize', panel._scrollReposition);
};

window.showChunkStats = function(textId, chunkIndex) {
  if (!_chunkPanelEl || _chunkPanelTextId !== textId || _chunkPanelIndex !== chunkIndex) {
    window.openChunkPanel(textId, chunkIndex);
    if (!_chunkPanelEl) return;
  }
  _chunkPanelView = 'stats';
  chunkPanelRender();
  const back = _chunkPanelEl.querySelector('[data-action="back-to-chunk-panel"]');
  if (back) back.focus();
};

window.backToChunkPanel = function(textId, chunkIndex) {
  if (!_chunkPanelEl) return;
  _chunkPanelView = 'options';
  chunkPanelRender();
  const stats = _chunkPanelEl.querySelector('[data-action="show-chunk-stats"]');
  if (stats) stats.focus();
};

// Hover / focus handling for segments (delegation covers clicks only).
// Click opens the panel at once; mouse hover waits 2s (same delay as
// the item row actions) so passing over a segment does not pop it open.
// The full delay applies to a different segment even while a panel is
// already open, so crossing chunks to reach that panel cannot retarget
// it; entering the panel cancels the pending switch. Moving to another
// segment restarts the timer for that segment, and leaving segment and
// panel cancels it. Focus opens at once for
// keyboard users (tabbing through segments must not wait 2s per stop).
// The 150ms grace lets the pointer travel from a segment to the panel
// without it flickering shut.
if (!_chunkPanelHoverBound) {
  _chunkPanelHoverBound = true;
  const _chunkPanelInPanelOrSeg = (el) => !!el && !!el.closest && !!(el.closest('#chunkPanel') || el.closest('.tr-seg'));
  const _chunkPanelScheduleClose = () => {
    if (_chunkPanelHideTimer) clearTimeout(_chunkPanelHideTimer);
    _chunkPanelHideTimer = setTimeout(() => { if (_chunkPanelEl) window.closeChunkPanel(); }, 150);
  };
  document.addEventListener('mouseover', (e) => {
    const seg = e.target.closest ? e.target.closest('.tr-seg') : null;
    if (seg) {
      if (_chunkPanelHideTimer) { clearTimeout(_chunkPanelHideTimer); _chunkPanelHideTimer = null; }
      if (_chunkPanelEl && _chunkPanelTextId === seg.dataset.textId
        && _chunkPanelIndex === parseInt(seg.dataset.chunkIndex || '0', 10)) {
        _chunkPanelCancelHoverTimer();
        return;
      }
      if (_chunkPanelHoverSeg !== seg) {
        _chunkPanelCancelHoverTimer();
        _chunkPanelHoverSeg = seg;
        _chunkPanelHoverTimer = setTimeout(() => {
          _chunkPanelHoverTimer = null;
          if (!_chunkPanelHoverSeg || !_chunkPanelHoverSeg.isConnected) { _chunkPanelHoverSeg = null; return; }
          const s = _chunkPanelHoverSeg; _chunkPanelHoverSeg = null;
          window.openChunkPanel(s.dataset.textId, parseInt(s.dataset.chunkIndex || '0', 10), s);
        }, CHUNK_PANEL_HOVER_DELAY_MS);
      }
    } else if (e.target.closest && e.target.closest('#chunkPanel')) {
      if (_chunkPanelHideTimer) { clearTimeout(_chunkPanelHideTimer); _chunkPanelHideTimer = null; }
      _chunkPanelCancelHoverTimer();
    }
  });
  document.addEventListener('mouseout', (e) => {
    // Touch devices have no hovering pointer: the mouseout fired after
    // a tap is a synthetic artefact (the mouse jumps back to wherever it
    // was before the touch), and scheduling a close from it would shut
    // the panel ~150ms after every tap. Touch closes via outside tap,
    // Escape, or scrolling the segment off-screen instead.
    if (isTouchDevice()) return;
    if (_chunkPanelInPanelOrSeg(e.target) && !_chunkPanelInPanelOrSeg(e.relatedTarget)) {
      _chunkPanelCancelHoverTimer();
      if (_chunkPanelEl) _chunkPanelScheduleClose();
    }
  });
  document.addEventListener('focusin', (e) => {
    const seg = e.target.closest ? e.target.closest('.tr-seg') : null;
    if (seg) {
      _chunkPanelCancelHoverTimer();
      if (_chunkPanelHideTimer) { clearTimeout(_chunkPanelHideTimer); _chunkPanelHideTimer = null; }
      window.openChunkPanel(seg.dataset.textId, parseInt(seg.dataset.chunkIndex || '0', 10), seg);
    } else if (e.target.closest && e.target.closest('#chunkPanel')) {
      if (_chunkPanelHideTimer) { clearTimeout(_chunkPanelHideTimer); _chunkPanelHideTimer = null; }
    }
  });
  document.addEventListener('focusout', (e) => {
    if (!_chunkPanelEl) return;
    // A null relatedTarget means focus went nowhere (e.g. the focused
    // panel button was replaced when switching views) — not a genuine
    // move out of the panel, and outside clicks close it separately.
    if (_chunkPanelInPanelOrSeg(e.target) && e.relatedTarget && !_chunkPanelInPanelOrSeg(e.relatedTarget)) _chunkPanelScheduleClose();
  });
}

window.toggleChunkBar = function(textId, el) {
  const item = el ? el.closest('.tr-text-item') : null;
  const bar = item ? item.querySelector('.tr-progress-bar') : null;
  if (!bar || !el) return;
  const expanded = bar.classList.toggle('tr-bar-expanded');
  const hidden = parseInt(el.dataset.hidden || '0', 10);
  el.innerHTML = `<span class="tr-bar-toggle-label">${expanded ? t('text_revision.chunk_show_less') : t('text_revision.chunk_show_more', hidden)}</span> ${lucideIcon(expanded ? 'chevron-up' : 'chevron-down', 14)}`;
  el.setAttribute('aria-expanded', expanded ? 'true' : 'false');
};

window.reviseChunk = function(textId, chunkIndex) {
  const found = findChunk(textId, chunkIndex);
  if (!found) return;
  const { tx, chunk } = found;
  if (!chunkHasRoleLines(tx, chunkIndex)) return;
  window.closeChunkPanel();
  trSessionActive = true;
  trSessionScope = deckIdForText(tx);
  trSessionTextId = tx.id;
  const mode = chunkReviseMode(chunk, new Date());
  if (mode === 'practice') trFreePracticeLastChunk = chunkIndex;
  showTextPracticeOverlay(tx, chunk, { freePractice: mode === 'practice' });
};

// Background scroll lock for the chunk edit modal, same pattern as the
// calendar day modal: the body is fixed at the current scroll offset, so
// the page behind the modal cannot scroll. Owned by a flag, so closing
// never steals another modal's lock (day modal, Settings).
function lockFlashModalScroll() {
  // Already locked by this modal, or by the day modal (which owns the
  // body position) — either way there is nothing more to lock.
  if (document.body.dataset.flashModalScroll || document.body.dataset.dayModalScroll) return;
  const scrollY = window.scrollY;
  document.body.classList.add('no-scroll');
  document.body.style.top = `-${scrollY}px`;
  document.body.dataset.flashModalScrollY = scrollY;
  document.body.dataset.flashModalScroll = '1';
}

function unlockFlashModalScroll() {
  if (!document.body.dataset.flashModalScroll) return;
  const scrollY = parseInt(document.body.dataset.flashModalScrollY || '0', 10);
  delete document.body.dataset.flashModalScroll;
  delete document.body.dataset.flashModalScrollY;
  if (document.body.dataset.dayModalScroll) return;
  document.body.classList.remove('no-scroll');
  document.body.style.top = '';
  window.scrollTo(0, scrollY);
}

window.closeEditChunkModal = function() {
  const m = document.getElementById('editChunkModal'); if (m) m.remove();
  unlockFlashModalScroll();
};

window.openEditChunkModal = function(textId, chunkIndex) {
  const found = findChunk(textId, chunkIndex);
  if (!found) return;
  const { tx } = found;
  const chunks = getTextChunks(tx);
  const content = chunks[chunkIndex];
  if (content === undefined) return;
  window.closeChunkPanel();
  closeAllFlashModals();
  closeEditChunkModal();
  let fields = '';
  if (!tx.focus_role) {
    const text = typeof content === 'string' ? content : String(content);
    const rows = Math.min(12, Math.max(4, text.split('\n').length + 1));
    fields = `<label>${t('text_revision.content_label')}</label>
      <textarea id="editChunkContent" rows="${rows}">${esc(text)}</textarea>`;
  } else {
    fields = content.map((ln, i) => {
      const label = ln.speaker || t('text_revision.stage_directions');
      const text = sceneBlockText(ln);
      const rows = Math.min(6, Math.max(2, text.split('\n').length + 1));
      return `<label>${esc(label)}</label>
      <textarea data-chunk-block="${i}" rows="${rows}">${esc(text)}</textarea>`;
    }).join('');
  }
  const html = `<div class="modal-overlay" id="editChunkModal" style="display:flex;" data-action="close-edit-chunk" data-overlay-close="true">
    <div class="modal">
      <h2>${t('text_revision.chunk_edit_title', chunkIndex + 1, chunks.length)}</h2>
      <p class="tr-chunk-note">${tx.focus_role ? t('text_revision.chunk_edit_hint_scene') : t('text_revision.chunk_edit_hint_plain')}</p>
      ${fields}
      <div class="modal-actions">
        <button class="modal-cancel" data-action="close-edit-chunk">${t('common.cancel')}</button>
        <button class="modal-save" data-action="save-edit-chunk" data-text-id="${esc(tx.id)}" data-chunk-index="${chunkIndex}">${t('common.save')}</button>
      </div>
    </div>
  </div>`;
  document.body.insertAdjacentHTML('beforeend', html);
  lockFlashModalScroll();
};

window.saveEditChunk = async function(textId, chunkIndex) {
  const found = findChunk(textId, chunkIndex);
  if (!found) return;
  const { tx, chunk } = found;
  let edited;
  if (!tx.focus_role) {
    const el = document.getElementById('editChunkContent');
    if (!el) return;
    edited = el.value;
  } else {
    edited = Array.from(document.querySelectorAll('#editChunkModal [data-chunk-block]'))
      .sort((a, b) => parseInt(a.dataset.chunkBlock, 10) - parseInt(b.dataset.chunkBlock, 10))
      .map(el => el.value);
  }
  const result = applyChunkEdit(tx, chunkIndex, edited);
  if (!result.ok) { showToast(t('text_revision.chunk_edit_boundary'), 'error'); return; }
  if (!result.changed) { closeEditChunkModal(); return; }
  const oldContent = tx.content;
  const reset = { stability: 0, difficulty: 5, last_review: null, next_review: null, review_count: 0, recent_scores: null };
  if (state.db.connected) {
    const { error: updateError } = await state.db.from('texts').update({ content: result.content }).eq('id', textId);
    if (updateError) { showToast(t('toast.failed_to_save'), 'error'); return; }
    const { error: resetError } = await state.db.from('text_line_progress').update(reset).eq('id', chunk.id);
    if (resetError) {
      // Roll the text back so the old progress never attaches to new text.
      await state.db.from('texts').update({ content: oldContent }).eq('id', textId);
      showToast(t('toast.failed_to_save'), 'error');
      return;
    }
  }
  tx.content = result.content;
  Object.assign(chunk, reset);
  closeEditChunkModal();
  await refreshFlashcards();
  if (!state.db.connected && state.currentView === 'flashcards') renderFlashcards();
  showToast(t('text_revision.chunk_updated'));
};

// Chunking lives in scene-parse.js (single source of truth for both modes);
// getTextChunks is imported from there.
// In scene mode, chunks holding none of the role's lines carry nothing to
// learn and are skipped by the revision pickers.
function chunkHasRoleLines(tx, chunkIndex, chunks = null) {
  if (!tx.focus_role) return true;
  chunks = chunks || getTextChunks(tx);
  const ch = chunks[chunkIndex];
  return !!ch && ch.some(ln => sceneSpeakersEqual(ln.speaker, tx.focus_role));
}

// Rendered HTML for a parsed scene line: direction spans dimmed italic.
// A block may span lines: inner newlines render as breaks inside the bubble.
function renderSceneLineHtml(line) {
  const br = t => esc(t).replace(/\n/g, '<br>');
  return line.segments.map(sg =>
    sg.kind === 'dir'
      ? `<span class='tr-inline-dir'>${br(sg.text)}</span>`
      : br(sg.text)
  ).join('');
}

// ── Add Text Modal ──
window.openAddTextModal = function(deck) {
  closeAllFlashModals();
  const html = `<div class="modal-overlay" id="addTextModal" style="display:flex;" data-action="close-add-text" data-overlay-close="true">
    <div class="modal modal-wide">
      <h2>${lucideIcon('file-text', 18, '#6366f1')} ${t('text_revision.add_text')}</h2>
      <input type="hidden" id="newTextDeck" value="${esc(deck ?? '')}">
      <label>${t('text_revision.title_label')}</label>
      <input type="text" id="newTextTitle" placeholder="${t('text_revision.title_placeholder')}">
      <label>${t('text_revision.author_label')}</label>
      <input type="text" id="newTextAuthor" placeholder="${t('text_revision.author_placeholder')}">
      <label>${t('text_revision.content_label')}</label>
      <textarea id="newTextContent" rows="10" placeholder="${t('text_revision.content_placeholder')}" data-action="update-scene-preview"></textarea>
      <div class="tr-modal-row">
        <div class="tr-modal-field">
          <label>${t('text_revision.my_role_label')}</label>
          <input type="text" id="newTextRole" list="newTextRoleList" placeholder="${t('text_revision.my_role_placeholder')}" data-action="update-scene-preview" autocomplete="off">
          <datalist id="newTextRoleList"></datalist>
        </div>
        <div class="tr-modal-field">
          <label>${t('text_revision.language_label')}</label>
          <select id="newTextLanguage">
            <option value="fr" selected>${t('text_revision.asr_lang_fr')}</option>
            <option value="en">${t('text_revision.asr_lang_en')}</option>
            <option value="es">${t('text_revision.asr_lang_es')}</option>
          </select>
        </div>
      </div>
      <div class="tr-format-hint">${t('text_revision.scene_format_hint')}</div>
      <div class="tr-scene-preview" id="newTextScenePreview"></div>
      <div class="tr-modal-row">
        <div class="tr-modal-field">
          <label>${t('text_revision.blocks_per_chunk')}</label>
          <input type="number" id="newTextBlocksPerChunk" value="4" min="1" max="20">
        </div>
        <div class="tr-modal-field">
          <label>${t('text_revision.context_blocks')}</label>
          <input type="number" id="newTextContextBlocks" value="3" min="0" max="10">
        </div>
      </div>
      <div class="modal-actions">
        <button class="modal-cancel" data-action="close-add-text">${t('common.cancel')}</button>
        <button class="modal-save" data-action="save-new-text">${t('common.save')}</button>
      </div>
    </div>
  </div>`;
  document.body.insertAdjacentHTML('beforeend', html);
  document.getElementById('newTextTitle').focus();
};

window.closeAddTextModal = function() {
  const m = document.getElementById('addTextModal'); if (m) m.remove();
};

window.saveNewText = async function() {
  const deckId = document.getElementById('newTextDeck').value.trim();
  const title = document.getElementById('newTextTitle').value.trim();
  const author = document.getElementById('newTextAuthor').value.trim() || null;
  const content = document.getElementById('newTextContent').value;
  const blocksPerChunk = parseInt(document.getElementById('newTextBlocksPerChunk').value) || 4;
  const contextBlocks = parseInt(document.getElementById('newTextContextBlocks').value) || 3;
  const role = document.getElementById('newTextRole').value.trim() || null;
  const language = document.getElementById('newTextLanguage').value;

  if (!title) { showToast(t('toast.name_required')); return; }
  if (!content.trim()) { showToast(t('toast.content_required')); return; }

  if (!state.db.connected) return;

  const deckRow = _deckMap.get(deckId);
  const deck = deckRow?.name ?? '';

  // Insert text
  const { data: inserted } = await state.db.from('texts').insert({
    deck, title, author, content, blocks_per_chunk: blocksPerChunk, context_blocks: contextBlocks, deck_id: deckId || null,
    focus_role: role, language
  }).select('*');

  if (!inserted || inserted.length === 0) { showToast(t('toast.failed_to_add')); return; }
  const textRow = inserted[0];

  // Generate chunk progress rows
  const chunks = getTextChunks({ content, blocks_per_chunk: blocksPerChunk, focus_role: role });
  const chunkRows = chunks.map((_, idx) => ({ text_id: textRow.id, chunk_index: idx }));
  if (chunkRows.length > 0) {
    await state.db.from('text_line_progress').insert(chunkRows);
  }

  closeAddTextModal();
  await refreshFlashcards();
  showToast(t('text_revision.text_added'));
};

// ── Delete Text ──
window.deleteText = function(id) {
  const tx = allTexts.find(t => t.id === id);
  if (!tx) return;
  showConfirmAction(t('text_revision.delete_text'), t('text_revision.delete_confirm'), async () => {
    if (state.db.connected) await state.db.from('texts').delete().eq('id', id);

    const el = document.querySelector(`[data-text-id="${CSS.escape(id)}"]`);
    await animateItemRemoval(el);

    await refreshFlashcards();
    showToast(t('text_revision.text_deleted'));
  });
};

// Live parse preview for the scene role field (add/edit text modals).
window.updateScenePreview = function(el) {
  if (!el) return;
  const overlay = el.closest('.modal-overlay');
  const isAdd = overlay && overlay.id === 'addTextModal';
  const pfx = isAdd ? 'newText' : 'editText';
  const contentEl = document.getElementById(pfx + 'Content');
  const roleEl = document.getElementById(pfx + 'Role');
  const listEl = document.getElementById(pfx + 'RoleList');
  const prevEl = document.getElementById(pfx + 'ScenePreview');
  if (!contentEl || !prevEl) return;
  const content = contentEl.value;
  const role = (roleEl ? roleEl.value : '').trim();
  const hasBlocks = content.includes('<') && content.includes('>');
  if (!role && !hasBlocks) {
    prevEl.innerHTML = '';
    if (listEl) listEl.innerHTML = '';
    return;
  }
  const { lines, speakers, unparsedBlocks } = parseSceneContent(content);
  if (listEl) listEl.innerHTML = speakers.map(sp => `<option value="${esc(sp)}"></option>`).join('');
  const warnings = [];
  if (unparsedBlocks > 0) warnings.push(t('text_revision.scene_warn_unparsed'));
  if (role && !speakers.includes(role)) warnings.push(t('text_revision.scene_warn_role_missing'));
  if (role && lines.length === 0) warnings.push(t('text_revision.scene_warn_no_blocks'));
  const shown = lines.slice(0, 30);
  const body = shown.map(ln => {
    const text = esc(sceneLineText(ln) || '\u00A0').replace(/\n/g, '<br>');
    if (ln.unparsed) return `<div class="tr-sprev-line tr-sprev-warn">${text}</div>`;
    if (!ln.speaker) return `<div class="tr-sprev-line tr-sprev-dir">${text}</div>`;
    const mine = role && ln.speaker === role;
    return `<div class="tr-sprev-line${mine ? ' tr-sprev-mine' : ''}"><span class="tr-sprev-speaker">${esc(ln.speaker)}:</span> ${text}</div>`;
  }).join('');
  const more = lines.length > shown.length ? `<div class="tr-sprev-more">+${lines.length - shown.length}</div>` : '';
  const warnHtml = warnings.map(w => `<div class="tr-sprev-warn">${esc(w)}</div>`).join('');
  prevEl.innerHTML = warnHtml + body + more;
};

window.openEditTextModal = function(id) {
  const tx = allTexts.find(t => t.id === id);
  if (!tx) return;
  closeAllFlashModals();
  const currentDeckId = deckIdForText(tx);
  const deckOptions = () => deckOptionsForEdit('text', currentDeckId);
  const html = `<div class="modal-overlay" id="editTextModal" style="display:flex;" data-action="close-edit-text" data-overlay-close="true">
    <div class="modal modal-wide">
      <h2>${lucideIcon('pencil', 18, '#f59e0b')} ${t('text_revision.edit_text')}</h2>
      <input type="hidden" id="editTextId" value="${id}">
      <label>${t('flashcards.deck')}</label>
      <span id="editTextDeckField"></span>
      <label>${t('text_revision.title_label')}</label>
      <input type="text" id="editTextTitle" value="${esc(tx.title)}">
      <label>${t('text_revision.author_label')}</label>
      <input type="text" id="editTextAuthor" value="${esc(tx.author || '')}">
      <label>${t('text_revision.content_label')}</label>
      <textarea id="editTextContent" rows="10" style="font-family:monospace;font-size:0.85rem;" data-action="update-scene-preview">${esc(tx.content)}</textarea>
      <div class="tr-modal-row">
        <div class="tr-modal-field">
          <label>${t('text_revision.my_role_label')}</label>
          <input type="text" id="editTextRole" list="editTextRoleList" placeholder="${t('text_revision.my_role_placeholder')}" value="${esc(tx.focus_role || '')}" data-action="update-scene-preview" autocomplete="off">
          <datalist id="editTextRoleList"></datalist>
        </div>
        <div class="tr-modal-field">
          <label>${t('text_revision.language_label')}</label>
          <select id="editTextLanguage">
            <option value="fr"${textLanguage(tx) === 'fr' ? ' selected' : ''}>${t('text_revision.asr_lang_fr')}</option>
            <option value="en"${textLanguage(tx) === 'en' ? ' selected' : ''}>${t('text_revision.asr_lang_en')}</option>
            <option value="es"${textLanguage(tx) === 'es' ? ' selected' : ''}>${t('text_revision.asr_lang_es')}</option>
          </select>
        </div>
      </div>
      <div class="tr-format-hint">${t('text_revision.scene_format_hint')}</div>
      <div class="tr-scene-preview" id="editTextScenePreview"></div>
      <div class="tr-modal-row">
        <div class="tr-modal-field">
          <label>${t('text_revision.blocks_per_chunk')}</label>
          <input type="number" id="editTextBlocksPerChunk" value="${tx.blocks_per_chunk ?? 4}" min="1" max="20">
        </div>
        <div class="tr-modal-field">
          <label>${t('text_revision.context_blocks')}</label>
          <input type="number" id="editTextContextBlocks" value="${tx.context_blocks ?? 3}" min="0" max="10">
        </div>
      </div>
      <div class="modal-actions">
        <button class="modal-cancel" data-action="close-edit-text">${t('common.cancel')}</button>
        <button class="modal-save" data-action="save-edit-text">${t('common.save')}</button>
      </div>
    </div>
  </div>`;
  document.body.insertAdjacentHTML('beforeend', html);
  mountBucketPicker(document.getElementById('editTextDeckField'), {
    id: 'editTextDeck', options: deckOptions,
    value: currentDeckId, ariaLabel: t('flashcards.deck'),
  });
  updateScenePreview(document.getElementById('editTextContent'));
};

window.closeEditTextModal = function() {
  const m = document.getElementById('editTextModal'); if (m) m.remove();
};

window.saveEditText = async function() {
  const id = document.getElementById('editTextId').value;
  const tx = allTexts.find(t => t.id === id);
  const deckId = document.getElementById('editTextDeck').value.trim();
  const deckRow = _deckMap.get(deckId);
  const deck = deckRow?.name ?? deckId;
  const title = document.getElementById('editTextTitle').value.trim();
  const author = document.getElementById('editTextAuthor').value.trim();
  const content = document.getElementById('editTextContent').value;
  if (!title || !content.trim()) { showToast('Title and content are required'); return; }
  const role = document.getElementById('editTextRole').value.trim() || null;
  const language = document.getElementById('editTextLanguage').value;
  const blocksPerChunk = Math.max(1, parseInt(document.getElementById('editTextBlocksPerChunk').value, 10) || 4);
  const contextBlocks = Math.max(0, parseInt(document.getElementById('editTextContextBlocks').value, 10) || 0);
  // Language is not a chunking input: it rides in updates only, so
  // changing it never drops chunk progress — it just re-aims the
  // dictation pack at the next Speak tap.
  const updates = { deck, title, author: author || null, content, deck_id: deckId, focus_role: role,
    blocks_per_chunk: blocksPerChunk, context_blocks: contextBlocks, language };
  if (state.db.connected) {
    // A changed blocks-per-chunk invalidates chunk progress via
    // isTextChunkingStale, so auto-repair regenerates it.
    const { ok } = await persistTextEdit(state.db, id, tx, updates,
      { content, blocks_per_chunk: blocksPerChunk, focus_role: role });
    if (!ok) { showToast(t('toast.failed_to_save'), 'error'); return; }
  }
  closeEditTextModal();
  await refreshFlashcards();
  showToast(t('text_revision.text_updated'));
};

// ── Text Practice Session ──
function startTextPractice(deckFilter, anchorEl) {
  const now = new Date();
  // Due/new chunks with role lines, from texts in this scope.
  const pool = textPracticePool(deckFilter || '__all', now);

  if (pool.length === 0) { showAllCaughtUp('texts', anchorEl); return; }
  // New chunks wait until nothing is due: no new material while
  // unmastered chunks are pending.
  const due = pool.filter(p => p.chunk.last_review);
  const candidates = due.length > 0 ? due : pool;

  // Pick the single most due chunk (one revision per session).
  // Ties break by chunk order so a text is learned following its flow.
  const nowStr = now.toISOString();
  candidates.sort((a, b) => {
    const rA = a.chunk.last_review && a.chunk.stability ? retrievability(a.chunk.stability, a.chunk.last_review, nowStr) : -1;
    const rB = b.chunk.last_review && b.chunk.stability ? retrievability(b.chunk.stability, b.chunk.last_review, nowStr) : -1;
    return rA - rB;
  });

  const lowestR = candidates[0].chunk.last_review && candidates[0].chunk.stability
    ? retrievability(candidates[0].chunk.stability, candidates[0].chunk.last_review, nowStr) : -1;
  const tied = candidates.filter(p => {
    const r = p.chunk.last_review && p.chunk.stability
      ? retrievability(p.chunk.stability, p.chunk.last_review, nowStr) : -1;
    return Math.abs(r - lowestR) < 0.01;
  });
  tied.sort((a, b) => (a.chunk.chunk_index - b.chunk.chunk_index) ||
    (a.text.id < b.text.id ? -1 : a.text.id > b.text.id ? 1 : 0));

  const picked = tied[0];
  trSessionActive = true;
  trSessionScope = deckFilter || null;
  trSessionTextId = picked.text.id;
  showTextPracticeOverlay(picked.text, picked.chunk);
}
window.startTextPractice = startTextPractice;

function startTextPracticeForText(textId) {
  const now = new Date();
  const tx = allTexts.find(t => t.id === textId);
  if (!tx) return;

  const chunks = allChunkProgress.filter(ch => ch.text_id === textId);
  const pool = [];
  for (const ch of chunks) {
    if (!ch.last_review || !ch.next_review || new Date(ch.next_review) <= now) {
      if (!chunkHasRoleLines(tx, ch.chunk_index)) continue;
      pool.push({ chunk: ch, text: tx });
    }
  }

  if (pool.length === 0) { startFreePractice(textId); return; }
  // New chunks wait until nothing is due: no new material while
  // unmastered chunks are pending.
  const due = pool.filter(p => p.chunk.last_review);
  const candidates = due.length > 0 ? due : pool;

  // Pick the single most due chunk (one revision per session).
  // Ties break by chunk order so a text is learned following its flow.
  const nowStr = now.toISOString();
  candidates.sort((a, b) => {
    const rA = a.chunk.last_review && a.chunk.stability ? retrievability(a.chunk.stability, a.chunk.last_review, nowStr) : -1;
    const rB = b.chunk.last_review && b.chunk.stability ? retrievability(b.chunk.stability, b.chunk.last_review, nowStr) : -1;
    return rA - rB;
  });

  const lowestR = candidates[0].chunk.last_review && candidates[0].chunk.stability
    ? retrievability(candidates[0].chunk.stability, candidates[0].chunk.last_review, nowStr) : -1;
  const tied = candidates.filter(p => {
    const r = p.chunk.last_review && p.chunk.stability
      ? retrievability(p.chunk.stability, p.chunk.last_review, nowStr) : -1;
    return Math.abs(r - lowestR) < 0.01;
  });
  tied.sort((a, b) => (a.chunk.chunk_index - b.chunk.chunk_index) ||
    (a.text.id < b.text.id ? -1 : a.text.id > b.text.id ? 1 : 0));

  const picked = tied[0];
  trSessionActive = true;
  trSessionScope = deckIdForText(tx);
  trSessionTextId = picked.text.id;
  showTextPracticeOverlay(picked.text, picked.chunk);
}
window.startTextPracticeForText = startTextPracticeForText;

// Revise every chunk of the text in one session, in chunk order, as if
// each chunk had its own revision session: a chunk that is due or new
// gets its FSRS update, the rest record the score only. The "no new
// material while chunks are due" rule of the single-chunk picker does
// not apply here — the session covers all chunks regardless.
function startTextPracticeAllChunks(textId, fromChunkIndex = 0) {
  const tx = allTexts.find(t => t.id === textId);
  if (!tx) return;
  const now = new Date();
  const chunks = allChunkProgress
    .filter(ch => ch.text_id === textId && ch.chunk_index >= fromChunkIndex && chunkHasRoleLines(tx, ch.chunk_index))
    .sort((a, b) => a.chunk_index - b.chunk_index);
  if (chunks.length === 0) { showToast(t('text_revision.no_chunks_due')); return; }
  trSessionActive = true;
  trSessionScope = deckIdForText(tx);
  trSessionTextId = tx.id;
  showTextPracticeOverlay(tx, chunks[0], {
    allChunks: true,
    fromChunkIndex,
    chunks: chunks.map(ch => ({ chunk: ch, mode: chunkReviseMode(ch, now) })),
  });
}
window.startTextPracticeAllChunks = startTextPracticeAllChunks;

// From a chunk's panel: revise that chunk and every chunk after it.
window.reviseFromChunk = function(textId, chunkIndex) {
  window.closeChunkPanel();
  startTextPracticeAllChunks(textId, chunkIndex);
};

let trOverlayLines = []; // parsed line objects for the open revision overlay

// Free practice: nothing is due, so sample a random chunk and let the
// user revise without touching scheduling (no FSRS update, no DB write).
function startFreePractice(textId, excludeChunkIndex = null) {
  const tx = allTexts.find(t => t.id === textId);
  if (!tx) return;
  const eligible = ch => ch.text_id === textId && chunkHasRoleLines(tx, ch.chunk_index);
  let candidates = allChunkProgress.filter(ch => eligible(ch) && ch.chunk_index !== excludeChunkIndex);
  if (candidates.length === 0) {
    // Single-chunk text (or everything excluded): allow repeating the chunk.
    candidates = allChunkProgress.filter(eligible);
  }
  if (candidates.length === 0) { showToast(t('text_revision.no_chunks_due')); return; }
  // Random sample (never the just-practiced chunk): repeated clicks revise
  // different chunks instead of always returning the stalest one.
  const picked = candidates[Math.floor(Math.random() * candidates.length)];
  trSessionActive = true;
  trSessionScope = deckIdForText(tx);
  trSessionTextId = tx.id;
  trFreePracticeLastChunk = picked.chunk_index;
  showTextPracticeOverlay(tx, picked, { freePractice: true });
}
window.startFreePractice = startFreePractice;

window.continueFreePractice = function() {
  if (!trSessionTextId) { endTextPractice(); return; }
  startFreePractice(trSessionTextId, trFreePracticeLastChunk);
};

// Build one chunk's line objects via pushLine (which stamps the global
// index and the chunk's session position). Shared by single-chunk and
// all-chunks sessions; direction blocks never span a chunk boundary.
function buildChunkLines(text, chunkIndex, allChunks, pushLine, sceneMode) {
  const rawChunk = allChunks[chunkIndex] || [];
  if (sceneMode) {
    let openDir = null;
    let openDirParts = [];
    for (const ln of rawChunk) {
      const kind = sceneSpeakersEqual(ln.speaker, text.focus_role) ? 'mine' : (ln.speaker ? 'cue' : 'dir');
      const content = renderSceneLineHtml(ln) || '\u00A0';
      if (kind === 'dir') {
        if (openDir) {
          openDir.plain += '\n' + sceneLineText(ln);
          openDirParts.push(content);
          openDir.html = `<div class='tr-reveal-dir'>${openDirParts.join('<br>')}</div>`;
        } else {
          openDirParts = [content];
          // The speaker's name is shown once per group, outside the line boxes
          // (see the lines container below); directions stay centered.
          openDir = pushLine({ kind, speaker: null, plain: sceneLineText(ln),
            html: `<div class='tr-reveal-dir'>${content}</div>` });
        }
      } else {
        openDir = null;
        pushLine({ kind, speaker: ln.speaker, plain: sceneLineText(ln), spoken: sceneLineSpokenText(ln), html: content });
      }
    }
  } else {
    // Plain-text chunks are joined strings; split back into lines
    // (iterating the string would yield one "line" per character).
    const rawLines = typeof rawChunk === 'string' ? rawChunk.split('\n') : rawChunk;
    for (const line of rawLines) pushLine({ kind: 'mine', speaker: null, plain: line, html: esc(line || '\u00A0') });
  }
}

// Inner HTML of the practice lines container: speaker groups, with a
// dashed separator before each chunk after the first in an all-chunks
// session. Each line carries its chunk's session position so the stop
// button and the per-chunk scoring know where it belongs.
function practiceLinesHtml(lines, roleColorMap, text, multi, totalChunks) {
  const sceneMode = !!text.focus_role;
  const groupsHtml = (chunkLines) => groupLinesBySpeaker(chunkLines).map(group => {
    let header = '';
    if (group.speaker) {
      const isMine = sceneSpeakersEqual(group.speaker, text.focus_role);
      const colorCls = isMine ? 'tr-role-mine' : (roleColorMap.get(group.speaker.toLowerCase()) || '');
      header = `<div class="tr-group-speaker ${colorCls} ${isMine ? 'tr-spk-left' : 'tr-spk-right'}">${esc(group.speaker)}</div>`;
    } else if (group.lines[0] && group.lines[0].kind === 'dir') {
      // Didascalies get a header like the roles: centered, muted, localized.
      // (Plain-text lines have no speaker but kind 'mine', so no header.)
      header = `<div class="tr-group-speaker tr-role-dir tr-spk-center">${t('text_revision.stage_directions')}</div>`;
    }
    return `
          <div class="tr-line-group"${group.speaker ? ` data-speaker="${esc(group.speaker)}"` : ''}>
            ${header}
            ${group.lines.map(line => {
              const bullets = maskedLineBullets(line.plain);
              // Scene mode: each of the revised role's blocks carries
              // its own Speak row — the lines are interleaved with the
              // other roles' cues, so they are rehearsed (and checked)
              // one block at a time, never as one continuous take.
              const speakRow = sceneMode && line.kind === 'mine' && (line.spoken != null ? line.spoken : line.plain).trim() !== ''
                ? `<div class="tr-asr-linerow"><div class="tr-asr-controls" id="trAsrControls-${line.idx}" data-asr-target="${line.idx}"></div><div class="tr-asr-status" id="trAsrStatus-${line.idx}" style="display:none;"></div><div class="tr-asr-result" id="trAsrResult-${line.idx}" style="display:none;"></div></div>`
                : '';
              return `<div class="tr-line tr-line-masked${line.idx === 0 ? ' tr-line-next' : ''}" data-line-idx="${line.idx}" data-chunk-pos="${line.chunkPos ?? 0}" data-kind="${line.kind}" data-action="handle-line-click">${bullets}</div>${speakRow}`;
            }).join('')}
          </div>`;
  }).join('');
  if (!multi) return groupsHtml(lines);
  const byPos = new Map();
  for (const line of lines) {
    if (!byPos.has(line.chunkPos)) byPos.set(line.chunkPos, []);
    byPos.get(line.chunkPos).push(line);
  }
  return [...byPos.entries()].map(([pos, chunkLines]) => {
    const chunkIndex = trSessionChunks[pos]?.chunk.chunk_index ?? pos;
    return `${pos > 0 ? `<div class="tr-chunk-separator" data-chunk-pos="${pos}"><span>${esc(t('text_revision.chunk_title', chunkIndex + 1, totalChunks))}</span></div>` : ''}${groupsHtml(chunkLines)}`;
  }).join('');
}

function showTextPracticeOverlay(text, chunk, opts = {}) {
  stopSpeakIfActive();
  stopAudioRun();
  trAllChunks = !!opts.allChunks;
  trAllChunksFrom = trAllChunks ? (opts.fromChunkIndex || 0) : 0;
  trSessionChunks = trAllChunks ? (opts.chunks || []) : [];
  trSubmitting = false; // a new session starts unsubmitted, even via Continue
  trPersistedChunkPos = new Set();
  trSessionResults = [];
  trFreePractice = trAllChunks ? false : !!opts.freePractice;
  let overlay = document.getElementById('practiceOverlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'practiceOverlay';
    overlay.className = 'practice-overlay';
    document.body.appendChild(overlay);
  }
  overlay.style.display = 'flex';
  document.body.style.overflow = 'hidden';

  const sceneMode = !!text.focus_role;
  const allChunks = getTextChunks(text);
  // Normalize to line objects: scene lines carry speaker/segments, plain
  // lines behave as the user's own (today's behavior, unchanged).
  // Didascalies are a single reveal unit: consecutive direction lines merge
  // into one block, even when spanning several lines.
  const chunkLines = [];
  let lineChunkPos = 0;
  const pushLine = (entry) => { entry.idx = chunkLines.length; entry.chunkPos = lineChunkPos; chunkLines.push(entry); return entry; };
  const sessionChunks = trAllChunks ? trSessionChunks : [{ chunk, mode: trFreePractice ? 'practice' : 'fsrs' }];
  sessionChunks.forEach((entry, pos) => {
    lineChunkPos = pos;
    buildChunkLines(text, entry.chunk.chunk_index, allChunks, pushLine, sceneMode);
  });
  trOverlayLines = chunkLines;
  const roleColorMap = sceneMode
    ? buildRoleColorMap(parseSceneContent(text.content).speakers, text.focus_role)
    : new Map();
  const myLineCount = chunkLines.filter(l => l.kind === 'mine').length;

  // Compute context: preceding lines
  let contextBlocks = [];
  if (chunk.chunk_index === 0) {
    contextBlocks = null; // beginning of text
  } else {
    const preceding = [];
    for (const c of allChunks.slice(0, chunk.chunk_index)) {
      if (sceneMode) { for (const ln of c) preceding.push(ln); }
      else { for (const s of c.split('\n')) preceding.push(s); }
    }
    contextBlocks = preceding.slice(-text.context_blocks);
  }

  const authorStr = text.author ? ` — ${esc(text.author)}` : '';
  const contextHtml = contextBlocks === null
    ? `<div class="tr-context-marker">${t('text_revision.beginning')}</div>`
    : contextBlocks.map(l => {
        if (!sceneMode) return `<div class="tr-context-line">${esc(l || '\u00A0')}</div>`;
        const sp = l.speaker ? `<span class='tr-speaker'>${esc(l.speaker)}:</span> ` : '';
        const cls = l.speaker ? 'tr-context-line' : 'tr-context-line tr-context-dir';
        return `<div class="${cls}">${sp}${esc(sceneLineText(l) || '\u00A0').replace(/\n/g, '<br>')}</div>`;
      }).join('');

  overlay.innerHTML = `
    <div class="practice-header">
      ${practiceHeaderLogo()}
      <div class="practice-progress-bar"><div class="practice-progress-fill" style="width:0%;"></div></div>
      <div class="practice-meta"><span class="practice-meta-text">${esc(text.title)}${authorStr}</span>${trFreePractice ? ` <span class="tr-practice-badge">${t('text_revision.free_practice')}</span>` : ''}${trAllChunks ? ` <span class="tr-practice-badge">${trAllChunksFrom > 0 ? t('text_revision.from_chunk', trAllChunksFrom + 1, allChunks.length) : t('text_revision.all_chunks')}</span>` : ''}</div>
      <button class="practice-close" data-action="end-text-practice" aria-label="${esc(t('common.close'))}">${lucideIcon('x', 20, 'currentColor')}</button>
    </div>
    <div class="tr-practice-area">
      <div class="tr-context-section">
        <div class="tr-context-label">${esc(text.title)}${authorStr}</div>
        ${contextHtml}
      </div>
      <div class="tr-lines-container${sceneMode ? ' tr-scene' : ''}" id="trLinesContainer">
        ${practiceLinesHtml(chunkLines, roleColorMap, text, trAllChunks, allChunks.length)}
      </div>
      <div class="tr-hint" id="trHint">${t('text_revision.tap_to_reveal')}</div>
      ${sceneMode ? `<div class="tr-audio-section" id="trAudioSection">
        <div class="tr-audio-controls" id="trAudioControls"></div>
        <div class="tr-audio-status" id="trAudioStatus" style="display:none;"></div>
      </div>` : `<div class="tr-asr-section" id="trAsrSection">
        <div class="tr-asr-controls" id="trAsrControls"></div>
        <div class="tr-asr-status" id="trAsrStatus" style="display:none;"></div>
        <div class="tr-asr-result" id="trAsrResult" style="display:none;"></div>
      </div>`}
      <div class="tr-submit-section" id="trSubmitSection" style="display:none;">
        ${trAllChunks
          ? `<button class="btn practice-done-btn" data-action="submit-all-chunks-review">${t('text_revision.submit')}</button>`
          : `<button class="btn practice-done-btn" data-action="submit-text-review" data-id="${esc(chunk.id)}" data-lines="${myLineCount}">${t('text_revision.submit')}</button>`}
      </div>
      ${trAllChunks ? `<div class="tr-stop-section" id="trStopSection" style="display:none;"><button class="btn practice-done-btn" data-action="stop-all-chunks-review">${t('text_revision.stop_here_save')}</button></div>` : ''}
    </div>`;
  renderAsrControls();
  renderAudioControls();
  syncAsrLineRows();

  // Auto-reveal leading cues/directions up to the first line of the
  // revised role (no-op when the chunk opens with the role's line).
  const autoReveal = leadingRevealCount(chunkLines.map(l => l.kind));
  if (autoReveal > 0) {
    const container = document.getElementById('trLinesContainer');
    const lines = container.querySelectorAll('.tr-line');
    for (let i = 0; i < autoReveal; i++) {
      const el = lines[i];
      el.classList.remove('tr-line-masked', 'tr-line-next');
      el.classList.add('tr-line-shown');
      const lineObj = trOverlayLines[parseInt(el.dataset.lineIdx, 10)];
      el.innerHTML = lineObj ? lineObj.html : '';
    }
    lines[autoReveal].classList.add('tr-line-next');
    updateStopButton();
    // The auto-reveal moved the target marker past the line the
    // initial sync saw: re-sync so the Speak row sits on the
    // line that is actually first to reveal.
    syncAsrLineRows();
  }
  updateTextPracticeProgress();
}

// States of the open session's lines, in reveal order, for the stop
// button and the per-chunk scoring.
function practiceLineStates() {
  const els = document.querySelectorAll('#trLinesContainer .tr-line');
  return [...els].map(el => ({
    pos: parseInt(el.dataset.chunkPos || '0', 10),
    kind: el.dataset.kind || 'mine',
    state: el.classList.contains('tr-line-masked') ? 'masked'
      : el.classList.contains('tr-line-known') ? 'known'
      : el.classList.contains('tr-line-failed') ? 'failed' : 'shown',
  }));
}
// The stop button sits just under the dashed separator that ends the
// last fully revealed chunk; it hides when nothing is complete yet or
// when every line is revealed (the Submit button covers that case).
function updateStopButton() {
  const stop = document.getElementById('trStopSection');
  if (!stop || !trAllChunks) return;
  const last = lastCompletedChunkPos(practiceLineStates());
  const submitShown = document.getElementById('trSubmitSection')?.style.display === 'block';
  if (last < 0 || submitShown) { stop.style.display = 'none'; return; }
  const sep = document.querySelector(`.tr-chunk-separator[data-chunk-pos="${last + 1}"]`);
  if (!sep) { stop.style.display = 'none'; return; }
  stop.style.display = 'block';
  sep.after(stop);
}

// ── Speak your line (tinyasr, on-device ASR) ──
// An optional recall check inside the revision overlay: the user says
// lines aloud, the on-device recognizer transcribes them, and the
// diff against the expected lines is rendered with a suggested
// rating. It never touches the score history or the FSRS path, and
// Submit remains the only path that records a review: the session
// check only fills its result panel, and a per-line check only
// reveals its line with the state a tap would have set (known, or
// failed past the WER threshold) — the user can still flip or roll
// it back exactly like a manual reveal. The engine module
// (js/asr.js) loads lazily on the first tap; any failure leaves the
// session fully usable.
//
// Two shapes, one engine: plain texts get a single button that
// checks the whole session in one take (continuous recitation is
// the natural mode there); scene texts get one button per block of
// the revised role, because those blocks are interleaved with the
// other roles' cues and are rehearsed one at a time. _asrTarget
// says which shape is live: null for the session button, a line
// idx for a per-line button. While a target records, its button is
// replaced by the Pause/Stop/Cancel/Restart cluster. The dictation
// language is the session text's own language (its `language`
// field, French by default): it picks the model pack and the
// transcription language, captured into _asrLang at the Speak tap.
// While a target records, a streaming session transcribes live in
// the status line, and when the decoded words cover the target's
// line and then hold still for a short silence, the recording
// stops by itself through the Stop path below (see Auto-stop).
let _asrModule = null;
let _asrState = 'idle'; // idle | loading | recording | processing
let _asrTarget = null; // null = whole session; otherwise a line idx
let _asrPaused = false;
let _asrLang = 'fr'; // the session text's language, captured at Speak tap

// ── Auto-stop ──
// While a recording runs, the engine's streaming session reports
// the live transcript as it is decoded. When the decoded words have
// covered the target's expected line (asrAutoStopCheck) and then
// stay unchanged for a short silence window, the recording stops by
// itself, through the exact path a Stop tap takes. The window
// restarts whenever the decoded token stream moves — new speech,
// or a re-decode that changes the words — and a pause suspends the
// detector outright. It fires at most once per recording; speech
// that never covers the line simply never fires, and the four
// manual controls behave exactly as before.
const ASR_AUTO_STOP_SILENCE_MS = 600;
let _asrAutoTimer = null; // pending silence-confirmation timer
let _asrAutoPassKey = ''; // canonical decoded-token signature the pending confirmation is for
let _asrAutoHeard = []; // latest decoded tokens, for the fire-time re-check
let _asrAutoFired = false; // auto-stop fires at most once per recording
let _asrExpectedTokens = []; // the active target's expected tokens, captured at record start

function clearAsrAutoPending() {
  if (_asrAutoTimer) { clearTimeout(_asrAutoTimer); _asrAutoTimer = null; }
  _asrAutoPassKey = '';
}

function resetAsrAuto() {
  clearAsrAutoPending();
  _asrAutoHeard = [];
  _asrAutoFired = false;
  _asrExpectedTokens = [];
}

// Run the end-of-line check against the latest decoded tokens and
// (re)arm the silence confirmation. Called on every live partial
// and on resume, with the tokens that partial carried.
function evaluateAsrAuto(heardTokens) {
  if (_asrState !== 'recording' || _asrPaused || _asrAutoFired || !_asrModule) return;
  if (!_asrExpectedTokens.length) return;
  _asrAutoHeard = heardTokens;
  const key = _asrModule.mergeAsrNumbers(heardTokens).map(tok => tok.n).join(' ');
  if (key !== _asrAutoPassKey) {
    // The decoded stream moved: any pending confirmation restarts.
    clearAsrAutoPending();
    _asrAutoPassKey = key;
  }
  if (_asrAutoTimer) return; // a confirmation for this exact stream is already counting
  if (!_asrModule.asrAutoStopCheck(_asrExpectedTokens, heardTokens)) return;
  const passKey = key;
  _asrAutoTimer = setTimeout(() => {
    _asrAutoTimer = null;
    if (_asrState !== 'recording' || _asrPaused || _asrAutoFired) return;
    if (_asrAutoPassKey !== passKey) return; // the stream moved during the window
    if (!_asrModule.asrAutoStopCheck(_asrExpectedTokens, _asrAutoHeard)) return;
    _asrAutoFired = true;
    stopSpeakAndScore();
  }, ASR_AUTO_STOP_SILENCE_MS);
}

// A live partial transcript from the streaming session: it fills
// the status line as the user speaks, and feeds the auto-stop
// detector. Raw recognizer text — setAsrStatus writes it with
// textContent, never as HTML.
function onAsrPartial(text) {
  if (_asrState !== 'recording' || _asrPaused || !_asrModule) return;
  if (text) setAsrStatus(text);
  evaluateAsrAuto(_asrModule.asrWordTokens(text));
}

// The streaming session died mid-take: the recording continues on
// the buffered file path, only the detector disarms.
function onAsrStreamError() {
  clearAsrAutoPending();
}

async function loadAsrModule() {
  if (!_asrModule) _asrModule = await import('./asr.js');
  return _asrModule;
}

// The dictation language of the open session: the session text's own
// language (chosen in its edit form), French when it carries none.
function asrSessionLang() {
  const tx = allTexts.find(t => t.id === trSessionTextId);
  return textLanguage(tx || null);
}

function asrExpectedText() {
  // Spoken text only: inline didascalies are never pronounced, so
  // they are not part of what the recognizer is checked against.
  return trOverlayLines.filter(l => l.kind === 'mine').map(l => (l.spoken != null ? l.spoken : l.plain)).join('\n');
}

// The expected text for the active target: the whole session for
// the session button, the single block for a per-line button.
function asrTargetText() {
  if (_asrTarget == null) return asrExpectedText();
  const line = trOverlayLines[_asrTarget];
  return line ? (line.spoken != null ? line.spoken : line.plain) : '';
}

// ---- Download progress in a status element ----
// The two big one-time downloads (the Pocket voice model,
// the ASR speech pack) report into a status element as a
// label plus a real progress bar — the shared .drive-progress
// styling — instead of a bare text line: 150 MB on a phone
// connection is minutes of waiting, and "47 / 150 MB · 31%"
// with a filling bar is what makes the wait legible. The bar
// is indeterminate until the first byte tick (no fake 0%
// stall), determinate after. The byte callbacks fire per
// network chunk, so paints are throttled: the first tick and
// the 100% tick always land, the rest at most ~4×/s. The
// caller's normal status setters clear the bar afterwards —
// their textContent reset wipes this markup, exactly as the
// text-only statuses behaved.
function makeStatusProgress(getEl, afterRender) {
  let shownPct = -1; // -1: no determinate paint yet
  let shownLabel = '';
  let lastPaint = 0;
  function paint(label, pct) {
    const el = getEl();
    if (!el) return;
    let bar = el.querySelector('.tr-dl-bar');
    if (!bar) {
      el.innerHTML = '<span class="tr-dl-label"></span><div class="drive-progress-bar tr-dl-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"><div class="drive-progress-fill"></div></div>';
      bar = el.querySelector('.tr-dl-bar');
      el.style.display = 'block';
    }
    el.querySelector('.tr-dl-label').textContent = label;
    const fill = bar.firstElementChild;
    if (pct == null) {
      bar.classList.add('tr-dl-indeterminate');
      bar.removeAttribute('aria-valuenow');
      fill.style.width = '';
    } else {
      bar.classList.remove('tr-dl-indeterminate');
      bar.setAttribute('aria-valuenow', String(pct));
      fill.style.width = pct + '%';
    }
    shownLabel = label;
    if (afterRender) afterRender();
  }
  return {
    // Connecting phase: the label, the bar sweeping.
    begin(label) { shownPct = -1; shownLabel = ''; lastPaint = 0; paint(label, null); },
    // One byte tick (done/total are cumulative bytes); the
    // label carries the caller's formatted counts + percent.
    update(label, done, total) {
      if (!(total > 0) || done < 0) return;
      const pct = Math.min(100, Math.round((done / total) * 100));
      const now = performance.now();
      const first = shownPct < 0;
      if (!first && pct !== 100 && now - lastPaint < 250) return;
      if (!first && pct === shownPct && label === shownLabel) return;
      shownPct = pct; lastPaint = now;
      paint(label, pct);
    },
  };
}

const _asrProgress = makeStatusProgress(
  () => document.getElementById(_asrTarget == null ? 'trAsrStatus' : `trAsrStatus-${_asrTarget}`),
  null);
const _audioProgress = makeStatusProgress(
  () => document.getElementById('trAudioStatus'),
  () => syncAudioBar());

function setAsrStatus(text) {
  const el = document.getElementById(_asrTarget == null ? 'trAsrStatus' : `trAsrStatus-${_asrTarget}`);
  if (!el) return;
  el.textContent = text || '';
  el.style.display = text ? 'block' : 'none';
}

// The idle Speak button of one target (session or per-line).
function asrSpeakButtonHtml(target) {
  return target == null
    ? `<button class="btn tr-asr-btn" data-action="tr-speak-line" id="trAsrBtn">${lucideIcon('mic', 16)} ${t('text_revision.speak_line')}</button>`
    : `<button class="btn tr-asr-btn tr-asr-btn-line" data-action="tr-speak-line-at" data-line-idx="${target}">${lucideIcon('mic', 16)} ${t('text_revision.speak_one_line')}</button>`;
}

// The recording cluster that replaces the active target's Speak
// button while it records: Pause/Resume, Stop, Cancel, Restart.
function asrClusterHtml(disabled) {
  const dis = disabled ? ' disabled' : '';
  const pauseBtn = _asrPaused
    ? `<button class="btn tr-asr-btn tr-asr-ctl" data-action="tr-asr-pause"${dis}>${lucideIcon('play', 16)} ${t('text_revision.asr_resume')}</button>`
    : `<button class="btn tr-asr-btn tr-asr-ctl" data-action="tr-asr-pause"${dis}>${lucideIcon('pause', 16)} ${t('text_revision.asr_pause')}</button>`;
  return `<span class="tr-asr-cluster">${pauseBtn}<button class="btn tr-asr-btn tr-asr-ctl tr-asr-recording" data-action="tr-asr-stop"${dis}>${lucideIcon('square', 16)} ${t('text_revision.speak_stop')}</button><button class="btn tr-asr-btn tr-asr-ctl" data-action="tr-asr-cancel"${dis}>${lucideIcon('x', 16)} ${t('common.cancel')}</button><button class="btn tr-asr-btn tr-asr-ctl" data-action="tr-asr-restart"${dis}>${lucideIcon('rotate-ccw', 16)} ${t('text_revision.asr_restart')}</button></span>`;
}

// Re-render every target's controls from the shared engine state:
// the active target shows its cluster while recording (disabled
// while transcribing) or a disabled Speak button while loading;
// every other target shows a Speak button, disabled while any
// session is busy; at idle all Speak buttons are live.
function renderAsrControls() {
  const render = (el, target) => {
    if (!el) return;
    const active = _asrState !== 'idle' && _asrTarget === target;
    if (active && _asrState === 'recording') { el.innerHTML = asrClusterHtml(false); return; }
    if (active && _asrState === 'processing') { el.innerHTML = asrClusterHtml(true); return; }
    el.innerHTML = asrSpeakButtonHtml(target);
    const btn = el.querySelector('button');
    if (btn && _asrState !== 'idle') btn.disabled = true;
  };
  render(document.getElementById('trAsrControls'), null);
  document.querySelectorAll('[data-asr-target]').forEach(el =>
    render(el, parseInt(el.dataset.asrTarget, 10)));
}

// The heard words the summary lists as extras, one entry per
// inserted written word: an inserted hyphenated compound arrives
// as several ins ops (one per normalized sub-word), so fragments
// that do not open a written word glue onto the previous entry
// instead of listing the compound once per sub-word.
function asrExtraWords(score) {
  const extra = [];
  for (const o of score.ops) {
    if (o.t !== 'ins') continue;
    const f = o.b.d !== undefined ? o.b.d : o.b.raw;
    if (o.b.head === false && extra.length) extra[extra.length - 1] += f;
    else extra.push(f);
  }
  return extra;
}

// The score as one compact diff, presented per diverging segment:
// the alignment is split into maximal runs of matching words and
// diverging runs (consecutive substitutions / misses / extras).
// Matching words render once, plain. A diverging run renders
// GROUPED, never interleaved word by word: the run's expected
// words first, as one contiguous chunk (green, never struck —
// they are what belongs there), then the run's heard words as
// one contiguous chunk (red, struck through — they are what was
// wrongly said). The colours follow the meaning, not git: the
// target is the truth being learned, the transcript is the
// deviation, so green marks the target and the strike falls on
// the heard side. Interleaving the two streams made a total
// mismatch read as gibberish ("Bonne / Beau? / nuit." for a said
// "Bonne nuit" against an expected "Beau ?"); grouped, it reads
// as one replacement. A SHORT run (at most 2 words on its longer
// side) renders inline at its position; a LONG run breaks the
// flow and shows just that segment side by side — expected in
// green with a + prefix, heard in red and struck with a − prefix
// (an empty side, for a pure skip or a pure extra passage, shows
// a muted dash) — because a long chain of strikethroughs is
// unreadable. Nothing correct is ever
// duplicated. Display is built from the tokens' fragments (`d`,
// glued inside a written word, spaced between written words via
// `head`), never from the whole-word `raw`: a hyphenated compound
// is several alignment tokens, and printing `raw` per token would
// show the compound once per sub-word. Shared by the result panel
// and the revealed line box of the per-line flow.
function buildAsrDiffHtml(score) {
  const fragOf = tok => (tok.d !== undefined ? tok.d : tok.raw);
  const headOf = tok => tok.head !== false;
  // Join rendered pieces: a piece that does not open a written
  // word glues to the previous one, the others take one space.
  const joinPieces = pieces => pieces
    .map((p, i) => (i && p.head ? ' ' : '') + p.html).join('');
  const chunks = [];
  let run = [];
  const flushRun = () => {
    if (!run.length) return;
    const expWords = run.filter(o => o.t !== 'ins');
    const heardWords = run.filter(o => o.t !== 'del');
    if (Math.max(expWords.length, heardWords.length) <= 2) {
      if (expWords.length) chunks.push({
        head: headOf(expWords[0].a),
        html: joinPieces(expWords.map(o => ({
          head: headOf(o.a),
          html: `<span class="${o.t === 'sub' ? 'tr-asr-w-sub' : 'tr-asr-w-del'}">${esc(fragOf(o.a))}</span>`,
        }))),
      });
      if (heardWords.length) chunks.push({
        head: expWords.length ? true : headOf(heardWords[0].b),
        html: joinPieces(heardWords.map(o => ({
          head: headOf(o.b),
          html: `<span class="tr-asr-w-add">${esc(fragOf(o.b))}</span>`,
        }))),
      });
    } else {
      const exp = expWords.length ? `<span class="tr-asr-side-text">${joinPieces(expWords.map(o => ({ head: headOf(o.a), html: esc(fragOf(o.a)) })))}</span>` : '<span class="tr-asr-none">—</span>';
      const heard = heardWords.length ? `<span class="tr-asr-side-text">${joinPieces(heardWords.map(o => ({ head: headOf(o.b), html: esc(fragOf(o.b)) })))}</span>` : '<span class="tr-asr-none">—</span>';
      chunks.push({
        head: expWords.length ? headOf(expWords[0].a) : headOf(heardWords[0].b),
        html: `<span class="tr-asr-side"><span class="tr-asr-side-exp"><span class="tr-asr-sign">+</span>${exp}</span><span class="tr-asr-side-heard"><span class="tr-asr-sign">−</span>${heard}</span></span>`,
      });
    }
    run = [];
  };
  for (const o of score.ops) {
    if (o.t === 'ok') { flushRun(); chunks.push({ head: headOf(o.a), html: esc(fragOf(o.a)) }); }
    else run.push(o);
  }
  flushRun();
  return joinPieces(chunks);
}

function renderAsrResult(score) {
  const el = document.getElementById(_asrTarget == null ? 'trAsrResult' : `trAsrResult-${_asrTarget}`);
  if (!el) return;
  const ratingLabels = { 1: t('flashcards.again'), 2: t('flashcards.hard'), 3: t('flashcards.good') };
  const extra = asrExtraWords(score);
  el.innerHTML = `
    <div class="tr-asr-diff">${buildAsrDiffHtml(score)}</div>
    <div class="tr-asr-summary">${esc(t('text_revision.asr_score', score.ok, score.total, score.wer))}${extra.length ? ` · ${esc(t('text_revision.asr_extra', extra.join(', ')))}` : ''}</div>
    <div class="tr-asr-grade">${esc(t('text_revision.asr_suggested', ratingLabels[score.grade]))}</div>`;
  el.style.display = 'block';
}

// The per-line Speak row belongs to the session's current target
// only: the one masked line carrying the tr-line-next marker —
// the next line to reveal, the same definition the tap flow
// enforces. A later masked line has nothing to dictate yet (the
// session is sequential, one line at a time) and a revealed line
// has nothing left to dictate. Synced after every reveal path —
// a manual tap, the cascade, a rollback, an ASR reveal — so the
// button advances to the next target as lines reveal and moves
// back when a rollback restores an earlier target. The
// chunk-level Speak button is not per-line and is never touched
// here.
function syncAsrLineRows() {
  document.querySelectorAll('#trLinesContainer .tr-line').forEach(el => {
    const controls = document.getElementById(`trAsrControls-${el.dataset.lineIdx}`);
    const row = controls && controls.closest('.tr-asr-linerow');
    if (row) row.style.display = el.classList.contains('tr-line-masked') && el.classList.contains('tr-line-next') ? '' : 'none';
  });
  // Every reveal path funnels through here, so the run-through
  // start control's visibility (masked lines left to drive)
  // stays in step with the session for free.
  syncAudioStartVisibility();
}

// Reveal a dictated line with its score, mirroring a tap reveal:
// the box shows the compact inline word diff instead of the plain
// line, in the state the WER preselects (known at 20% or under,
// failed above; a tap on a failed verdict flips the line to
// known — the one machine judgement a tap corrects in place —
// and from there the line cycles like any other), and the
// cues/directions that follow cascade open like they do after a
// manual reveal of an own line.
function applyAsrLineReveal(idx, score, asr) {
  const container = document.getElementById('trLinesContainer');
  if (!container) return;
  const el = container.querySelector(`.tr-line[data-line-idx="${idx}"]`);
  if (!el) return;
  const wasMasked = el.classList.contains('tr-line-masked');
  const stateCls = asr.asrLineStateForWer(score.wer) === 'known' ? 'tr-line-known' : 'tr-line-failed';
  // The verdict is stamped on the box: the 'failed' stamp is
  // what lets a later tap flip the line to known instead of
  // rolling back (see handleLineClick). A fresh take re-stamps
  // it, a rollback clears it.
  el.dataset.asrVerdict = stateCls === 'tr-line-failed' ? 'failed' : 'known';
  el.classList.remove('tr-line-masked', 'tr-line-next', 'tr-line-known', 'tr-line-failed', 'tr-line-shown');
  el.classList.add(stateCls);
  // The box now holds a diff, not the plain line: the marker
  // drops the failed state's box-wide strikethrough (see
  // .tr-line-diff in style.css) so the box strike cannot hit
  // the words the diff leaves unstruck — the expected and the
  // matching ones; the heard words carry their own strike
  // from the diff's rules.
  el.classList.add('tr-line-diff');
  el.innerHTML = buildAsrDiffHtml(score);
  if (!wasMasked) return;
  const lines = container.querySelectorAll('.tr-line');
  const follow = trailingRevealCount(trOverlayLines.map(l => l.kind), idx);
  for (let j = idx + 1; j <= idx + follow; j++) {
    const fel = lines[j];
    if (!fel || !fel.classList.contains('tr-line-masked')) break;
    fel.classList.remove('tr-line-masked', 'tr-line-next');
    fel.classList.add('tr-line-shown');
    const fObj = trOverlayLines[parseInt(fel.dataset.lineIdx, 10)];
    fel.innerHTML = fObj ? fObj.html : '';
  }
  // Mark next masked line as the active target
  const nextMasked = container.querySelector('.tr-line-masked');
  if (nextMasked) nextMasked.classList.add('tr-line-next');
  // Check if all lines revealed — show submit
  if (container.querySelectorAll('.tr-line-masked').length === 0) {
    const hint = document.getElementById('trHint');
    if (hint) hint.style.display = 'none';
    const submit = document.getElementById('trSubmitSection');
    if (submit) submit.style.display = 'block';
  }
  // Synced last: the Speak row follows the target marker that
  // was just moved (and leaves the line that was just revealed).
  syncAsrLineRows();
  updateStopButton();
  updateTextPracticeProgress();
}

async function loadAsrEngineAndRecord(asr) {
  _asrState = 'loading';
  _asrPaused = false;
  renderAsrControls();
  _asrProgress.begin(t('text_revision.speak_loading'));
  try {
    await asr.ensureAsrEngine(_asrLang, (got, total) => {
      if (total > 0) _asrProgress.update(t('text_revision.speak_downloading', (got / 1e6).toFixed(1), (total / 1e6).toFixed(1), Math.round((got / total) * 100)), got, total);
    });
    setAsrStatus(t('text_revision.speak_starting'));
    resetAsrAuto();
    _asrExpectedTokens = asr.asrWordTokens(asrTargetText());
    // The streaming session opens before the mic so no first words
    // are lost to it; if it cannot open, the recording runs on the
    // buffered file path alone, exactly as before streaming existed.
    await asr.beginAsrStreaming(_asrLang, onAsrPartial, onAsrStreamError);
    await asr.startAsrRecording();
    _asrState = 'recording';
    renderAsrControls();
    setAsrStatus(t(_asrTarget == null ? 'text_revision.speak_listening' : 'text_revision.speak_listening_one'));
  } catch (e) {
    asr.cancelAsrRecording(); // also ends a streaming session opened above
    resetAsrAuto();
    releaseWakeLock('dictation');
    _asrState = 'idle';
    renderAsrControls();
    setAsrStatus(t('text_revision.asr_error'));
    notifyAsrRunHook('error', _asrTarget);
  }
}

// Open a run's take on the capture the run armed ahead of it:
// the mic and the engine are already live, so the take is just
// a fresh streaming session (the detector hears this take only)
// and a window stamped over the continuous buffer — nothing is
// left to start after the cue, and the boundary cannot clip the
// user's first words. Mirrors loadAsrEngineAndRecord's state
// handling; the score lands through the same stopSpeakAndScore.
async function loadRunTakeAndRecord(asr) {
  _asrState = 'loading';
  _asrPaused = false;
  renderAsrControls();
  setAsrStatus(t('text_revision.speak_starting'));
  try {
    await asr.ensureAsrEngine(_asrLang); // warm from the arming; a shared promise
    resetAsrAuto();
    _asrExpectedTokens = asr.asrWordTokens(asrTargetText());
    await asr.beginAsrStreaming(_asrLang, onAsrPartial, onAsrStreamError);
    asr.openRunTake();
    _asrState = 'recording';
    renderAsrControls();
    setAsrStatus(t('text_revision.speak_listening_one'));
  } catch (e) {
    asr.cancelRunTake();
    resetAsrAuto();
    _asrState = 'idle';
    renderAsrControls();
    setAsrStatus(t('text_revision.asr_error'));
    notifyAsrRunHook('error', _asrTarget);
  }
}

async function startSpeakLine(target, fromRun) {
  _asrTarget = target;
  _asrLang = asrSessionLang();
  // A run waiting on this line's take carries the eye to it
  // as the turn opens; a manual Speak (no run hook, or one
  // from a dead run) never scrolls.
  if (target != null && _asrRunHook && _asrRunHook.idx === target
    && _audioRunState && _audioRunState.gen === _asrRunHook.gen) {
    scrollRunLineIntoView(target);
  }
  let asr;
  try {
    asr = await loadAsrModule();
    if (fromRun) {
      // The run's take rides the capture armed ahead of it. The
      // arming may still be landing (the run began on this very
      // step): it shares the engine promise the fallback below
      // would await anyway, so waiting for it costs nothing the
      // old path did not already pay.
      if (!asr.asrRunCaptureActive() && _runCapturePromise && _audioRunState
        && _runCaptureGen === _audioRunState.gen) {
        await _runCapturePromise;
      }
      if (asr.asrRunCaptureActive()) { await loadRunTakeAndRecord(asr); return; }
      // No capture (arming stood down or failed): the ordinary
      // path below, whose cache check and confirm are unchanged.
    }
    if (!(await asr.asrAssetsCached(_asrLang))) {
      // First use of this language: its one-time pack download gets
      // its own confirm, naming the language and its size. The
      // confirm's execute path is guard()-wrapped in main.js, so a
      // double tap cannot start two downloads.
      // The wake-lock holder is (re)asserted here: a manual Speak
      // tap already holds it, but a run that handed its line over
      // to this flow (its own stop dropped the 'run' holder)
      // reaches the confirm with no holder standing — the dictation
      // that follows the download is a manual take like any other.
      // Cancelling the confirm drops it again.
      holdWakeLock('dictation');
      showConfirmAction(
        t('text_revision.speak_download_title'),
        t('text_revision.speak_download_msg', t('text_revision.asr_lang_' + _asrLang), asr.asrPackMb(_asrLang)),
        async () => { await loadAsrEngineAndRecord(asr); },
        null,
        { variant: 'neutral', btnText: t('text_revision.speak_download_btn'), iconSvg: lucideIcon('mic', 28), btnIconSvg: lucideIcon('mic', 15, 'currentColor'), cancelLabel: t('common.cancel'), onCancel: () => releaseWakeLock('dictation') });
      return;
    }
  } catch (e) {
    releaseWakeLock('dictation');
    setAsrStatus(t('text_revision.asr_error'));
    notifyAsrRunHook('error', target);
    return;
  }
  await loadAsrEngineAndRecord(asr);
}

// Stop the running recording and score it against the active target.
// A per-line score also reveals its line with the diff and the
// preselected state; the session check only fills its result panel.
// Manual Stop and the auto-stop both land here; the state flips to
// processing synchronously, before any await, so a double fire (a
// tap racing the silence timer) can never stop the same take twice.
async function stopSpeakAndScore() {
  if (_asrState !== 'recording') return;
  _asrState = 'processing';
  _asrPaused = false;
  clearAsrAutoPending();
  const asr = await loadAsrModule();
  const target = _asrTarget;
  renderAsrControls();
  setAsrStatus(t('text_revision.speak_transcribing'));
  try {
    // A run take stops at its window (the capture stays open for
    // the run's next take); a manual take stops the recording.
    const heard = asr.asrRunTakeOpen()
      ? await asr.endRunTake(_asrLang)
      : await asr.stopAsrRecording(_asrLang);
    _asrState = 'idle';
    releaseWakeLock('dictation'); // the take is scored: the lock's work is done
    renderAsrControls();
    if (!heard) { setAsrStatus(t('text_revision.asr_no_speech')); notifyAsrRunHook('empty', target); return; }
    setAsrStatus('');
    const score = asr.scoreAsrTranscript(asrTargetText(), heard);
    renderAsrResult(score);
    if (target != null) applyAsrLineReveal(target, score, asr);
    notifyAsrRunHook('scored', target);
  } catch (e) {
    _asrState = 'idle';
    releaseWakeLock('dictation');
    renderAsrControls();
    setAsrStatus(t('text_revision.asr_error'));
    notifyAsrRunHook('error', target);
  }
}

window.toggleSpeakLine = function() {
  if (_asrState === 'loading' || _asrState === 'processing') return;
  if (_asrState === 'recording') {
    if (_asrTarget !== null) return; // a per-line recording is running
    stopSpeakAndScore();
    return;
  }
  if (_audioRunState) return; // a run-through owns dictation while it runs
  // Keep the screen awake from this tap until the take is
  // scored, cancelled or the session ends: an auto-lock
  // mid-line suspends the page and the take dies with it.
  // The 'dictation' holder drops at those same points.
  holdWakeLock('dictation');
  startSpeakLine(null);
};

window.toggleSpeakLineAt = function(el) {
  const idx = parseInt(el.dataset.lineIdx, 10);
  if (_asrState === 'loading' || _asrState === 'processing') return;
  if (_asrState === 'recording') {
    if (_asrTarget !== idx) return; // busy with another target
    stopSpeakAndScore();
    return;
  }
  if (_audioRunState) return; // a run-through owns dictation while it runs
  holdWakeLock('dictation'); // as in toggleSpeakLine above
  startSpeakLine(idx);
};

// ── Recording cluster handlers ──
// Each no-ops unless a recording is actually running: the cluster is
// only rendered then, but a queued double-fire must never act on a
// session that has already ended.

window.asrPauseToggle = function() {
  if (_asrState !== 'recording' || !_asrModule) return;
  if (_asrPaused) {
    if (!_asrModule.resumeAsrRecording()) return;
    _asrPaused = false;
    setAsrStatus(t(_asrTarget == null ? 'text_revision.speak_listening' : 'text_revision.speak_listening_one'));
    // The detector resumes with the take: re-run the check on the
    // words heard so far, so a line that was already complete when
    // the pause began can still confirm and stop.
    evaluateAsrAuto(_asrAutoHeard);
  } else {
    if (!_asrModule.pauseAsrRecording()) return;
    _asrPaused = true;
    clearAsrAutoPending(); // a pause suspends the detector outright
    setAsrStatus(t('text_revision.asr_paused'));
  }
  renderAsrControls();
};

window.asrStop = function() {
  if (_asrState !== 'recording') return;
  stopSpeakAndScore();
};

window.asrCancel = function() {
  if (_asrState !== 'recording') return;
  const target = _asrTarget;
  // A run take cancels at its window only — the run's capture
  // stays open for whatever the run does next.
  if (_asrModule) {
    if (_asrModule.asrRunTakeOpen()) _asrModule.cancelRunTake();
    else _asrModule.cancelAsrRecording();
  }
  resetAsrAuto();
  _asrState = 'idle';
  releaseWakeLock('dictation'); // a run take's cancel leaves the 'run' holder standing
  _asrPaused = false;
  setAsrStatus('');
  _asrTarget = null;
  renderAsrControls();
  notifyAsrRunHook('cancelled', target);
};

window.asrRestart = async function() {
  if (_asrState !== 'recording' || !_asrModule) return;
  const asr = _asrModule;
  // A run take restarts at its window (the capture stays open);
  // a manual take restarts its recording outright.
  const runTake = asr.asrRunTakeOpen();
  if (runTake) asr.cancelRunTake();
  else asr.cancelAsrRecording();
  _asrPaused = false;
  resetAsrAuto();
  _asrExpectedTokens = asr.asrWordTokens(asrTargetText());
  try {
    // A fresh take gets a fresh streaming session and detector;
    // beginAsrStreaming first waits out the cancelled session's
    // teardown, so its final events cannot leak into the new take.
    await asr.beginAsrStreaming(_asrLang, onAsrPartial, onAsrStreamError);
    if (runTake) asr.openRunTake();
    else await asr.startAsrRecording();
    setAsrStatus(t(_asrTarget == null ? 'text_revision.speak_listening' : 'text_revision.speak_listening_one'));
  } catch (e) {
    resetAsrAuto();
    _asrState = 'idle';
    releaseWakeLock('dictation');
    setAsrStatus(t('text_revision.asr_error'));
    _asrTarget = null;
  }
  renderAsrControls();
};

// Leaving or replacing a session must never leave the microphone open.
function stopSpeakIfActive() {
  disarmRunCapture();
  if (_asrModule && _asrModule.asrIsRecording()) _asrModule.cancelAsrRecording();
  resetAsrAuto();
  releaseWakeLock('dictation');
  _asrState = 'idle';
  _asrTarget = null;
  _asrPaused = false;
}

// ── Full-audio run-through (scene sessions) ──
// A run walks the session's blocks in order: the other roles'
// lines are spoken by the device's own speech synthesis (the
// engine lives behind js/tts.js — the machine here only ever
// asks it to speak a line or stop), directions pass as a short
// beat, and each of the revised role's lines starts the ordinary
// per-line Speak take, whose auto-stop and scoring drive the
// reveal and preselection exactly as a manual take does. The
// plan and the advance rules are the pure machine in
// js/audio-run-pure.js; this layer executes its effects and
// guards every asynchronous continuation with the run's
// generation, so a skip, pause or stop can never be overtaken
// by a late utterance end, timer or score. The run writes
// nothing: it only reveals and preselects, like every other
// practice interaction, and Submit stays the only recording
// path.
let _ttsModule = null;
let _audioRunState = null; // the reducer state while a run is live
let _audioBeatTimer = null;
let _audioSpeakSeq = 0; // bumped whenever an utterance is superseded or cancelled
let _asrRunHook = null; // { gen, idx } while a run waits on its line's take

// ── Run capture arming ──
// A run's takes used to open the microphone only when their
// listen step began: engine load (on the first take), a fresh
// getUserMedia, AudioContext and streaming session on every
// take — all of it after the preceding cue had ended, so speech
// at the boundary could be missed. The run now arms ONE capture
// ahead of the take (see beginRunCapture in asr.js): the engine
// loads and the mic opens while the preceding cue is still
// playing, and each take is a window over that capture. Arming
// is best-effort and generation-stamped: a stale arm (the run
// was stopped or replaced while it loaded) undoes itself, and
// any failure leaves the per-take path in charge, unchanged.
// Arming never downloads: without the pack in cache it stands
// down and the listen step's own hand-off shows the confirm.
let _runCapturePromise = null; // the in-flight (or settled) arming attempt
let _runCaptureGen = null; // the run generation it belongs to
let _runCaptureEpoch = 0; // bumped on disarm: in-flight arms go stale

function armRunCapture(gen) {
  if (_runCapturePromise && _runCaptureGen === gen) return _runCapturePromise;
  _runCaptureGen = gen;
  const epoch = _runCaptureEpoch;
  const stale = () => epoch !== _runCaptureEpoch || !_audioRunState || _audioRunState.gen !== gen;
  _runCapturePromise = (async () => {
    try {
      const asr = await loadAsrModule();
      if (stale()) return;
      const lang = asrSessionLang();
      let cached = false;
      try { cached = await asr.asrAssetsCached(lang); } catch { cached = false; }
      if (!cached || stale()) return; // no pack: the listen step's hand-off owns the confirm
      await asr.ensureAsrEngine(lang);
      if (stale() || _asrState !== 'idle') return; // a take is live: leave its stack alone
      const ok = await asr.beginRunCapture(lang, onAsrPartial, onAsrStreamError);
      if (ok && stale()) asr.endRunCapture(); // the run ended while the mic opened
    } catch { /* best-effort: the per-take path remains */ }
  })();
  return _runCapturePromise;
}

// Arm when the take after next is a listen step: called at run
// start and as each speak/beat effect executes, so the capture
// is open well before the cue that precedes the take.
function maybeArmRunCapture() {
  if (!_audioRunState) return;
  const st = _audioRunState;
  const cur = st.steps[st.pos];
  const next = st.steps[st.pos + 1];
  if ((cur && cur.action === 'listen') || (next && next.action === 'listen')) armRunCapture(st.gen);
}

function disarmRunCapture() {
  _runCaptureEpoch++;
  _runCapturePromise = null;
  _runCaptureGen = null;
  if (_asrModule && _asrModule.asrRunCaptureActive()) _asrModule.endRunCapture();
}

async function loadTtsModule() {
  if (!_ttsModule) _ttsModule = await import('./tts.js');
  return _ttsModule;
}

function setAudioStatus(text) {
  const el = document.getElementById('trAudioStatus');
  if (!el) return;
  el.textContent = text || '';
  el.style.display = text ? 'block' : 'none';
  syncAudioBar(); // the status lives in the bar: its height just changed
}

// The voice picker, shown with the Start button in the idle
// bar only: one button — a voice icon and the current
// engine's name — opening a small menu with the two engines,
// each named and described in one line, the current one
// checked. (The segmented Native/Pocket pair it replaces
// named two products and explained neither.) The choice is
// made before the run starts — a run in progress offers no
// mid-run switching (each speak reads the engine at call
// time, so the idle choice carries the run) — and it is the
// same choice as ever: persisted under delaclaw-tts-engine,
// applied by audioRunSetEngine, which owns Pocket's
// first-use download confirm.
let _voiceMenuOpen = false;
let _voiceMenuPocketDesc = null; // the Pocket row's line, with the size once known

function audioVoicePickerHtml() {
  const engine = _ttsModule ? _ttsModule.getTtsEngine() : 'native';
  const name = engine === 'pocket' ? t('text_revision.audio_engine_pocket') : t('text_revision.audio_engine_native');
  return `<button class="btn tr-asr-btn tr-audio-voice-btn" data-action="tr-audio-voice-menu" aria-haspopup="menu" aria-expanded="${_voiceMenuOpen ? 'true' : 'false'}" aria-label="${esc(t('text_revision.audio_voice_choose'))}">${lucideIcon('audio-lines', 16, 'currentColor')} ${esc(name)}</button>${_voiceMenuOpen ? audioVoiceMenuHtml(engine) : ''}`;
}

function audioVoiceMenuHtml(engine) {
  const row = (id, name, desc) => `<button class="tr-audio-voice-row" role="menuitemradio" aria-checked="${engine === id ? 'true' : 'false'}" data-action="tr-audio-engine" data-engine="${id}"><span class="tr-audio-voice-row-main"><span class="tr-audio-voice-row-name">${esc(name)}</span><span class="tr-audio-voice-row-desc">${esc(desc)}</span></span>${engine === id ? `<span class="tr-audio-voice-check">${lucideIcon('check', 16, 'currentColor')}</span>` : ''}</button>`;
  return `<div class="tr-audio-voice-menu" id="trAudioVoiceMenu" role="menu" aria-label="${esc(t('text_revision.audio_voice_choose'))}">${row('native', t('text_revision.audio_engine_native'), t('text_revision.audio_engine_native_desc'))}${row('pocket', t('text_revision.audio_engine_pocket'), _voiceMenuPocketDesc || t('text_revision.audio_engine_pocket_desc'))}</div>`;
}

// The picker toggle is not guard()-wrapped (see the
// guardedNames note in main.js): it reads no element, and a
// double fire is a plain open-then-close. Opening arms
// one-time dismiss handlers — an outside pointerdown, or
// Escape — that disarm on close; the menu is a transient
// overlay, the case the delegation rule leaves to direct
// handlers.
window.audioVoiceMenuToggle = function() {
  if (_voiceMenuOpen) { closeVoiceMenu(); return; }
  _voiceMenuOpen = true;
  _voiceMenuPocketDesc = null;
  renderAudioControls();
  armVoiceMenuDismiss();
  refreshVoiceMenuPocketDesc();
};

function closeVoiceMenu() {
  if (!_voiceMenuOpen) return;
  _voiceMenuOpen = false;
  disarmVoiceMenuDismiss();
  renderAudioControls();
}

let _voiceMenuDismiss = null;
function armVoiceMenuDismiss() {
  disarmVoiceMenuDismiss();
  const onDown = (e) => {
    if (e.target.closest('#trAudioVoiceMenu') || e.target.closest('[data-action="tr-audio-voice-menu"]')) return;
    closeVoiceMenu();
  };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeVoiceMenu(); } };
  _voiceMenuDismiss = { onDown, onKey };
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('keydown', onKey, true);
}

function disarmVoiceMenuDismiss() {
  if (!_voiceMenuDismiss) return;
  document.removeEventListener('pointerdown', _voiceMenuDismiss.onDown, true);
  document.removeEventListener('keydown', _voiceMenuDismiss.onKey, true);
  _voiceMenuDismiss = null;
}

// The Pocket row's line names the one-time download size
// while the model is not on the device yet — the same number
// the first-use confirm names — and drops it once cached.
async function refreshVoiceMenuPocketDesc() {
  try {
    const tts = await loadTtsModule();
    const pocket = await tts.loadPocketModule();
    const lang = asrSessionLang();
    let cached = false;
    try { cached = await pocket.pocketAssetsCached(lang); } catch { cached = false; }
    if (!_voiceMenuOpen) return;
    let desc;
    if (cached) {
      desc = t('text_revision.audio_engine_pocket_desc');
    } else {
      let runtimeCached = false;
      try { runtimeCached = await pocket.pocketRuntimeCached(); } catch { runtimeCached = false; }
      desc = t('text_revision.audio_engine_pocket_desc_download', pocket.pocketDownloadMb(lang, runtimeCached));
    }
    if (desc !== _voiceMenuPocketDesc) { _voiceMenuPocketDesc = desc; renderAudioControls(); }
  } catch { /* the plain line stays */ }
}

// The My-lines switch: whether the run waits for the user to
// dictate their own lines ('speak', the default) or speaks
// them too ('listen' — listen-only, a read-through for a
// scene not yet learned). Shown with the Start button in the
// idle bar only, next to the engine switch; the choice
// persists across sessions and is orthogonal to the engine
// and the rate. The plan is built at run start from the
// persisted mode, so the switch is a setup choice, not a
// mid-run control.
function audioMyLinesMode() {
  return readAudioMyLinesMode(localStorage);
}

function audioMyLinesControlHtml() {
  const mode = audioMyLinesMode();
  const btn = (id, label) => `<button class="tr-audio-rate${mode === id ? ' active' : ''}" data-action="tr-audio-my-lines" data-mode="${id}">${label}</button>`;
  return `<span class="tr-audio-rates">${btn('speak', t('text_revision.audio_my_lines_speak'))}${btn('listen', t('text_revision.audio_my_lines_listen'))}</span>`;
}

function audioRunStartHtml() {
  return `<button class="btn tr-asr-btn" data-action="tr-audio-start" id="trAudioStartBtn">${lucideIcon('play', 16)} ${t('text_revision.audio_run_start')}</button>${audioVoicePickerHtml()}${audioMyLinesControlHtml()}`;
}

// The idle bar's two faces. Expanded (the default) is the
// start row above plus this collapse affordance; collapsed
// is a compact pill — speaker and microphone icons and the
// run's own label — for users who don't use the full-audio
// run but should still reach it in one tap. The preference
// persists (readAudioBarCollapsed in audio-run-pure.js);
// a live run always shows the running cluster instead, and
// the bar falls back to the persisted face when the run ends.
function audioBarCollapsed() {
  return readAudioBarCollapsed(localStorage);
}

function audioBarCollapseHtml() {
  return `<button class="btn tr-asr-btn tr-audio-toggle" data-action="tr-audio-bar-collapse" aria-label="${esc(t('text_revision.audio_bar_collapse'))}">${lucideIcon('chevron-down', 16)}</button>`;
}

function audioBarPillHtml() {
  return `<button class="tr-audio-pill" data-action="tr-audio-bar-expand" aria-label="${esc(t('text_revision.audio_bar_expand'))}">${lucideIcon('volume-2', 16)}${lucideIcon('mic', 16)}<span>${t('text_revision.audio_run_start')}</span></button>`;
}

// Idempotent sets, not toggles: a double tap lands on the
// same state twice instead of flipping back. Neither handler
// reads its element, so neither needs guard() — and neither
// is wrapped (see the guardedNames note in main.js).
window.audioBarExpand = function() { setAudioBarCollapsed(false); };
window.audioBarCollapse = function() { setAudioBarCollapsed(true); };

function setAudioBarCollapsed(collapsed) {
  writeAudioBarCollapsed(localStorage, collapsed);
  if (!_audioRunState) renderAudioControls();
}

// The run's two speed ladders: the user's own lines and the
// other roles' lines keep separate rates (each plan step
// carries its class — see planAudioRun), so a learner can
// hear the others at full speed while their own lines, in
// listen-only mode, come slower — or the reverse. Both
// ladders offer the same settled set; a change takes effect
// from the next cue.
function audioRateControlsHtml() {
  const rates = _ttsModule ? _ttsModule.TTS_RATES : [1];
  const others = _ttsModule ? _ttsModule.getTtsRate() : 1;
  const mine = _ttsModule ? _ttsModule.getTtsMineRate() : others;
  const group = (scope, label, current) => {
    const btns = rates.map(r =>
      `<button class="tr-audio-rate${r === current ? ' active' : ''}" data-action="tr-audio-rate" data-scope="${scope}" data-rate="${r}">${r}×</button>`).join('');
    return `<span class="tr-audio-rate-group"><span class="tr-audio-rate-label">${label}</span><span class="tr-audio-rates">${btns}</span></span>`;
  };
  const othersGroup = group('others', t('text_revision.audio_rate_others'), others);
  // The My-lines ladder renders only when the run actually
  // speaks the user's lines (listen-only): in dictation the
  // user speaks them himself, so a playback rate for them
  // would control nothing on screen. Keyed on the RUN's plan
  // (its mode is fixed at start — the switch is idle-only),
  // never on the persisted idle setting. Display only: the
  // stored mine rate, and the post-score beat's use of it,
  // stay exactly as they are.
  if (!_audioRunState || !audioRunSpeaksMine(_audioRunState.steps)) return othersGroup;
  return group('mine', t('text_revision.audio_rate_mine'), mine) + othersGroup;
}

// The rate a plan step runs at: its class's ladder value,
// resolved when the step's effect executes, so a mid-run
// change lands on the next cue (or beat) and never mid-line.
function audioRunRateForStep(tts, step) {
  return step && step.rateClass === 'mine' ? tts.getTtsMineRate() : tts.getTtsRate();
}

// The running bar is deliberately slim: compact transport
// (Pause / Skip / Stop) plus the two speed ladders — the
// controls a run is actually driven with. The setup switches
// (engine, My-lines) live in the idle bar only; a run in
// progress offers no mid-run switching, and the next run
// picks up whatever the idle bar says.
function audioRunClusterHtml() {
  const paused = _audioRunState && _audioRunState.phase === 'paused';
  const pauseBtn = paused
    ? `<button class="btn tr-asr-btn tr-audio-ctl" data-action="tr-audio-pause">${lucideIcon('play', 16)} ${t('text_revision.asr_resume')}</button>`
    : `<button class="btn tr-asr-btn tr-audio-ctl" data-action="tr-audio-pause">${lucideIcon('pause', 16)} ${t('text_revision.asr_pause')}</button>`;
  return `<span class="tr-asr-cluster">${pauseBtn}<button class="btn tr-asr-btn tr-audio-ctl" data-action="tr-audio-skip">${lucideIcon('fast-forward', 16)} ${t('text_revision.audio_run_skip')}</button><button class="btn tr-asr-btn tr-audio-ctl" data-action="tr-audio-stop">${lucideIcon('square', 16)} ${t('text_revision.speak_stop')}</button></span>${audioRateControlsHtml()}`;
}

function renderAudioControls() {
  const wrap = document.getElementById('trAudioControls');
  if (!wrap) return;
  // The voice menu belongs to the expanded idle face only:
  // a live run or the collapsed pill closes it (and disarms
  // its dismiss handlers) before the new face paints.
  if ((_audioRunState || audioBarCollapsed()) && _voiceMenuOpen) {
    _voiceMenuOpen = false;
    disarmVoiceMenuDismiss();
  }
  // Warm the TTS module up while the session is being set up,
  // so it is already loaded when the Start tap lands and the
  // tap can prime synthesis synchronously (see startAudioRun).
  // The first render lands before the module: re-render once
  // when it arrives so the engine control shows the stored
  // choice, and warm the Pocket module when it is selected.
  const wasLoaded = !!_ttsModule;
  loadTtsModule().catch(() => { /* the start tap retries the load */ }).then(() => {
    if (!wasLoaded && _ttsModule) {
      _ttsModule.preloadPocket();
      renderAudioControls();
    }
  });
  wrap.innerHTML = _audioRunState ? audioRunClusterHtml()
    : audioBarCollapsed() ? audioBarPillHtml()
    : audioRunStartHtml() + audioBarCollapseHtml();
  syncAudioStartVisibility();
  syncAudioBar();
}

// The audio section is a floating island pinned to the bottom
// of the overlay's scroll area (see .tr-audio-bar in style.css)
// in EVERY state — running (Pause / Skip / Stop / speed) and
// idle alike (the Start row, or the collapsed pill) — so the
// full-audio run is discoverable and reachable at any scroll
// position, in a revise-from-chunk session as much as a
// single-chunk one, without scrolling to the end of the
// scene. While the island floats, the practice area gains
// bottom padding: the island's measured height plus the
// clearance below — its float above the screen's bottom edge
// and a gap — so the content's end (the last lines, the
// Submit section) can scroll fully above the island's top
// edge and stay tappable instead of sitting trapped
// underneath it. The padding re-syncs on every render and
// status change, so it tracks the island through its
// expanded, collapsed and running heights with no dead gap
// in any of them.
const AUDIO_ISLAND_FLOAT = 12; // the islands' shared float above the screen edge (style.css --island-float)
const AUDIO_ISLAND_GAP = 8; // clear space kept above the island's top edge
let _safeAreaBottomInset = null;
// env(safe-area-inset-bottom) resolves only in layout, so it
// is probed once on a throwaway fixed element.
function safeAreaBottomInset() {
  if (_safeAreaBottomInset !== null) return _safeAreaBottomInset;
  _safeAreaBottomInset = 0;
  try {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;left:0;bottom:0;width:0;height:env(safe-area-inset-bottom, 0px);visibility:hidden;pointer-events:none;';
    document.body.appendChild(probe);
    _safeAreaBottomInset = probe.offsetHeight || 0;
    probe.remove();
  } catch { _safeAreaBottomInset = 0; }
  return _safeAreaBottomInset;
}
function audioIslandClearance() {
  return AUDIO_ISLAND_FLOAT + AUDIO_ISLAND_GAP + safeAreaBottomInset();
}
function syncAudioBar() {
  const section = document.getElementById('trAudioSection');
  if (!section) return;
  section.classList.toggle('tr-audio-bar', true);
  // A visible status (a download's progress, a message) keeps
  // the island at full width even when the collapsed pill is
  // the persisted face: the pill island shrink-wraps its
  // content, and a progress bar has no pill-sized shape.
  const status = document.getElementById('trAudioStatus');
  const statusShown = !!status && status.style.display !== 'none';
  section.classList.toggle('tr-audio-collapsed', !_audioRunState && audioBarCollapsed() && !statusShown);
  const area = section.closest('.tr-practice-area');
  if (!area) return;
  area.style.paddingBottom = `${section.offsetHeight + audioIslandClearance()}px`;
}

// The start control only makes sense while something is still
// masked for the run to drive; once the session is fully
// revealed it steps aside (Submit is on screen instead) — in
// dictation mode. Listen-only is a read-through, so its start
// stays: a fully revealed scene can be listened to again.
// Synced from syncAsrLineRows, which every reveal path already
// calls.
function syncAudioStartVisibility() {
  if (_audioRunState) return;
  const btn = document.getElementById('trAudioStartBtn');
  if (!btn) return;
  if (audioMyLinesMode() === 'listen') { btn.style.display = ''; return; }
  const anyMasked = !!document.querySelector('#trLinesContainer .tr-line-masked');
  btn.style.display = anyMasked ? '' : 'none';
}

// The ASR layer reports how a run's take ended: scored (the
// reveal and preselection are already applied), or empty /
// error / cancelled — in which case the run ends where it
// stands, the line still masked and the ASR status on screen.
function notifyAsrRunHook(outcome, idx) {
  const hook = _asrRunHook;
  if (!hook || idx == null || hook.idx !== idx) return;
  _asrRunHook = null;
  if (!_audioRunState || _audioRunState.gen !== hook.gen) return;
  if (outcome === 'scored') {
    runAudioEffects(audioRunEvent(_audioRunState, 'scored', hook.gen));
  } else {
    runAudioEffects(audioRunEvent(_audioRunState, 'stop', hook.gen));
  }
}

// Show a cue or direction line the run has reached, as the
// standard flow shows it (neutral, its plain content). The tap
// path serves when the line is the next masked one; an earlier
// 'pass' line still masked ahead of it (an own line with no
// spoken text, walked over by the plan) would make the tap
// flow's in-order rule refuse, so the reveal is then applied
// directly, with the same end state.
function revealRunLine(idx) {
  const container = document.getElementById('trLinesContainer');
  if (!container) return;
  const el = container.querySelector(`.tr-line[data-line-idx="${idx}"]`);
  if (!el || !el.classList.contains('tr-line-masked')) return;
  if (container.querySelector('.tr-line-masked') === el) { window.handleLineClick(el); return; }
  el.classList.remove('tr-line-masked', 'tr-line-next');
  el.classList.add('tr-line-shown');
  const lineObj = trOverlayLines[idx];
  el.innerHTML = lineObj ? lineObj.html : '';
  if (!container.querySelector('.tr-line-next')) {
    const nextMasked = container.querySelector('.tr-line-masked');
    if (nextMasked) nextMasked.classList.add('tr-line-next');
  }
  if (container.querySelectorAll('.tr-line-masked').length === 0) {
    const hint = document.getElementById('trHint');
    if (hint) hint.style.display = 'none';
    const submit = document.getElementById('trSubmitSection');
    if (submit) submit.style.display = 'block';
  }
  syncAsrLineRows();
  updateStopButton();
  updateTextPracticeProgress();
}

// Reveal an own line as failed without a take — the end state
// of tapping it through (known, then failed): the plain line in
// the failed state, the following cues and directions cascaded
// open, the target marker moved on.
function revealRunLineAsFailed(idx) {
  const container = document.getElementById('trLinesContainer');
  if (!container) return;
  const el = container.querySelector(`.tr-line[data-line-idx="${idx}"]`);
  if (!el || !el.classList.contains('tr-line-masked')) return;
  const lineObj = trOverlayLines[idx];
  el.classList.remove('tr-line-masked', 'tr-line-next');
  el.classList.add('tr-line-failed');
  el.innerHTML = lineObj ? lineObj.html : '';
  const lines = container.querySelectorAll('.tr-line');
  const follow = trailingRevealCount(trOverlayLines.map(l => l.kind), idx);
  for (let j = idx + 1; j <= idx + follow; j++) {
    const fel = lines[j];
    if (!fel || !fel.classList.contains('tr-line-masked')) break;
    fel.classList.remove('tr-line-masked', 'tr-line-next');
    fel.classList.add('tr-line-shown');
    const fObj = trOverlayLines[parseInt(fel.dataset.lineIdx, 10)];
    fel.innerHTML = fObj ? fObj.html : '';
  }
  const nextMasked = container.querySelector('.tr-line-masked');
  if (nextMasked) nextMasked.classList.add('tr-line-next');
  if (container.querySelectorAll('.tr-line-masked').length === 0) {
    const hint = document.getElementById('trHint');
    if (hint) hint.style.display = 'none';
    const submit = document.getElementById('trSubmitSection');
    if (submit) submit.style.display = 'block';
  }
  syncAsrLineRows();
  updateStopButton();
  updateTextPracticeProgress();
}

function clearAudioBeat() {
  if (_audioBeatTimer) { clearTimeout(_audioBeatTimer); _audioBeatTimer = null; }
}

// Carry the eye to the line a run step has just begun: the
// run is hands-free, so as each cue is spoken, each direction
// beats and each of the user's turns opens, the step's line
// scrolls to the top of the overlay's visible area. Called
// only from run effects and the run's listen hand-off — the
// _audioRunState gate keeps manual practice (tap reveals,
// per-line Speak) from ever scrolling. The visible top edge
// sits below the header island's bottom edge — measured off
// the island itself, float and all — plus a small gap so the
// line is not flush against it; a group's first line scrolls
// its group, so the speaker header lands at the top with the
// line under it. The floating run island needs no offset
// here: the line goes to the top, and syncAudioBar's bottom
// padding keeps even the last lines reachable above it.
function scrollRunLineIntoView(idx) {
  if (!_audioRunState) return;
  const scroller = document.getElementById('practiceOverlay');
  const container = document.getElementById('trLinesContainer');
  if (!scroller || !container) return;
  const el = container.querySelector(`.tr-line[data-line-idx="${idx}"]`);
  if (!el) return;
  const group = el.closest('.tr-line-group');
  const anchor = (group && group.querySelector('.tr-line') === el) ? group : el;
  const header = scroller.querySelector('.practice-header');
  const topEdge = (header ? header.getBoundingClientRect().bottom : scroller.getBoundingClientRect().top) + 8;
  const delta = anchor.getBoundingClientRect().top - topEdge;
  const reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const behavior = audioRunScrollBehavior(delta, scroller.clientHeight, reduced);
  if (!behavior) return;
  scroller.scrollTo({ top: scroller.scrollTop + delta, behavior });
}

function runAudioEffects(effects) {
  for (const fx of effects || []) executeAudioEffect(fx);
}

function executeAudioEffect(fx) {
  const state = _audioRunState;
  if (!state && fx.type !== 'teardown' && fx.type !== 'finish') return;
  const gen = state ? state.gen : null;
  switch (fx.type) {
    case 'speak': {
      revealRunLine(fx.step.lineIdx);
      scrollRunLineIntoView(fx.step.lineIdx);
      const step = fx.step;
      const seq = ++_audioSpeakSeq;
      const speakWith = (tts) => {
        if (!_audioRunState || _audioRunState.gen !== gen || seq !== _audioSpeakSeq) return;
        tts.speakTtsLine(step.text, {
          lang: asrSessionLang(), roleKey: step.roleKey, rate: audioRunRateForStep(tts, step),
          // A synthesis failure names itself in the run's
          // status line: silence teaches nothing, the error
          // name is the diagnostic the next test reports.
          onError: (name) => {
            if (!_audioRunState || _audioRunState.gen !== gen || seq !== _audioSpeakSeq) return;
            setAudioStatus(t('text_revision.audio_tts_error', name));
          },
        }).then(() => {
          if (!_audioRunState || _audioRunState.gen !== gen || seq !== _audioSpeakSeq) return;
          runAudioEffects(audioRunEvent(_audioRunState, 'cue-ended', gen));
        });
      };
      // The module is preloaded while the session renders, so
      // the run's first cue speaks through it synchronously —
      // no promise hop between the Start tap and speak()
      // (the iOS gesture window, see startAudioRun). The
      // dynamic import remains the fallback when the preload
      // has not landed yet.
      if (_ttsModule) speakWith(_ttsModule);
      else loadTtsModule().then(speakWith);
      // A take follows this cue: arm its capture now, while the
      // cue is still playing, so the mic is open before it ends.
      maybeArmRunCapture();
      break;
    }
    case 'listen': {
      const step = fx.step;
      _asrRunHook = { gen, idx: step.lineIdx };
      (async () => {
        const asr = await loadAsrModule();
        if (!_audioRunState || _audioRunState.gen !== gen) return;
        let cached = false;
        try { cached = await asr.asrAssetsCached(asrSessionLang()); } catch { cached = false; }
        if (!_audioRunState || _audioRunState.gen !== gen) return;
        if (!cached) {
          // First use of this language: its one-time download
          // confirm belongs to the ordinary per-line flow, not
          // to a running session — end the run and hand the
          // line over to that flow, which shows the confirm.
          _asrRunHook = null;
          runAudioEffects(audioRunEvent(_audioRunState, 'stop', gen));
          startSpeakLine(step.lineIdx);
          return;
        }
        startSpeakLine(step.lineIdx, true);
      })();
      break;
    }
    case 'beat': {
      if (fx.step) { revealRunLine(fx.step.lineIdx); scrollRunLineIntoView(fx.step.lineIdx); }
      clearAudioBeat();
      // The beat breathes at its step's class rate: the pause
      // after my scored line follows my speed, a direction's
      // pause follows the others'.
      const ms = audioRunBeatMs(_ttsModule ? audioRunRateForStep(_ttsModule, fx.step) : 1);
      _audioBeatTimer = setTimeout(() => {
        _audioBeatTimer = null;
        if (!_audioRunState || _audioRunState.gen !== gen) return;
        runAudioEffects(audioRunEvent(_audioRunState, 'beat-ended', gen));
      }, ms);
      // A take follows this beat: arm its capture during the pause.
      maybeArmRunCapture();
      break;
    }
    case 'cancel-tts':
      _audioSpeakSeq++;
      if (_ttsModule) _ttsModule.cancelTts();
      break;
    case 'cancel-beat':
      clearAudioBeat();
      break;
    case 'cancel-record':
      // The hook is nulled first: this cancel is the skip
      // itself, not the take ending.
      _asrRunHook = null;
      if (_asrState === 'recording') window.asrCancel();
      break;
    case 'fail-line':
      revealRunLineAsFailed(fx.step.lineIdx);
      break;
    case 'pause-asr':
      if (_asrState === 'recording' && !_asrPaused) window.asrPauseToggle();
      break;
    case 'resume-asr':
      if (_asrState === 'recording' && _asrPaused) window.asrPauseToggle();
      break;
    case 'finish':
      _audioRunState = null;
      _asrRunHook = null;
      disarmRunCapture(); // the run is over: its mic closes with it
      releaseWakeLock('run');
      if (_ttsModule) _ttsModule.resetAudioSession();
      setAudioStatus(t('text_revision.audio_run_complete'));
      renderAudioControls();
      break;
    case 'teardown':
      teardownAudioRun();
      break;
  }
}

// Stop a run outright: speech and microphone off, timers
// cleared, the overlay back to ordinary practice — the reveals
// and preselections already applied stay, as ordinary practice
// state. Nothing is written or submitted.
function teardownAudioRun() {
  _audioRunState = null;
  _asrRunHook = null;
  _audioSpeakSeq++;
  clearAudioBeat();
  disarmRunCapture();
  releaseWakeLock('run');
  if (_ttsModule) _ttsModule.resetAudioSession();
  if (_ttsModule) _ttsModule.cancelTts();
  if (_asrState === 'recording') window.asrCancel();
  setAudioStatus('');
  renderAudioControls();
}

// Leaving or replacing a session ends any run with it.
function stopAudioRun() {
  if (!_audioRunState && !_asrRunHook) { clearAudioBeat(); return; }
  teardownAudioRun();
}

window.startAudioRun = async function() {
  if (_audioRunState) return; // one run at a time (guard() also covers the tap)
  if (_asrState !== 'idle') return; // a manual take is in progress
  // Listen-only plans carry no 'listen' steps, so the run
  // never touches the ASR layer at all: no cached-pack gate,
  // no download confirm, no microphone — it is a read-through
  // from the top of the scene, masked lines or none. The mode
  // is read before the prime below: the run's audio-session
  // assertion depends on it.
  const listenOnly = audioMyLinesMode() === 'listen';
  // iOS unlock, synchronously in the tap, before any await:
  // the run's first speak() is several awaits away (module
  // load, voice wait) and WebKit swallows a first speak issued
  // outside the gesture — no sound, no end event. Priming
  // here keeps synthesis unlocked for the whole run. For
  // Pocket the prime no longer depends on the Pocket module
  // having landed: js/tts.js owns the playback context and
  // unlocks it in this tap itself (v2.99.1).
  if (_ttsModule) _ttsModule.primeTts();
  // The run's audio session, settled in the same tap, before
  // any step is built or run (see setRunAudioSession in
  // js/tts.js): only a listen-only run types it ('playback'
  // — it never captures, so the type can block nothing); a
  // dictation run leaves the browser's auto session
  // untouched, the configuration heard working on device
  // (v2.99.4). Teardown, natural finish and the no-run
  // bails reset it.
  if (_ttsModule) _ttsModule.setRunAudioSession(listenOnly);
  const container = document.getElementById('trLinesContainer');
  if (!container) return;
  // Keep the screen awake for the run's whole life, requested
  // synchronously in this tap like the TTS prime above: an
  // auto-lock mid-run suspends the page and kills whatever
  // cue or take is live. The 'run' holder is dropped by the
  // run's teardown and its natural finish, and by the two
  // no-run bails below (a second start's race returns keep it:
  // the run that landed owns the holder).
  holdWakeLock('run');
  const steps = planAudioRun(trOverlayLines, { speakMine: listenOnly });
  const masked = new Set();
  container.querySelectorAll('.tr-line-masked').forEach(el => masked.add(parseInt(el.dataset.lineIdx, 10)));
  const startPos = audioRunStartPos(steps, masked, { fromTop: listenOnly });
  if (startPos < 0) { releaseWakeLock('run'); if (_ttsModule) _ttsModule.resetAudioSession(); return; } // nothing masked left to drive (dictation mode)
  if (!_ttsModule) {
    await loadTtsModule();
    if (_audioRunState) return; // a second start landed while the module loaded
  }
  const tts = _ttsModule;
  // Pocket selected but its model not on the device yet:
  // the run does not start over a missing engine — the
  // first-use download confirm runs instead and the user
  // starts the run again once it lands (the same hand-off
  // the ASR 'listen' step makes to its own confirm flow).
  if (tts.getTtsEngine() === 'pocket') {
    const pocket = await tts.loadPocketModule();
    if (_audioRunState) return; // a second start landed while the module loaded
    let ready = false;
    try { ready = await pocket.pocketAssetsCached(asrSessionLang()); } catch { ready = false; }
    if (!ready) { releaseWakeLock('run'); tts.resetAudioSession(); promptPocketDownload(pocket, asrSessionLang(), null); return; }
  }
  // The text's roles, in scene order, for the voice assignment.
  const roles = [];
  for (const s of steps) {
    if (s.action === 'speak' && s.roleKey && !roles.includes(s.roleKey)) roles.push(s.roleKey);
  }
  tts.assignTtsRoles(roles, asrSessionLang());
  setAudioStatus('');
  _audioRunState = createAudioRunState(steps, startPos);
  renderAudioControls();
  // Arm the run's capture before the first step executes: when
  // the run opens on (or one step before) a take, its engine
  // load and mic opening overlap the opening cue or beat instead
  // of stacking up after it.
  maybeArmRunCapture();
  runAudioEffects(audioRunEvent(_audioRunState, 'start'));
};

window.audioRunPauseToggle = function() {
  if (!_audioRunState) return;
  const type = _audioRunState.phase === 'paused' ? 'resume' : 'pause';
  runAudioEffects(audioRunEvent(_audioRunState, type, _audioRunState.gen));
  renderAudioControls();
};

window.audioRunSkip = function() {
  if (!_audioRunState) return;
  if (_asrState === 'processing') return; // a score is landing; it advances the run itself
  runAudioEffects(audioRunEvent(_audioRunState, 'skip', _audioRunState.gen));
  renderAudioControls();
};

window.audioRunStop = function() {
  if (!_audioRunState) return;
  runAudioEffects(audioRunEvent(_audioRunState, 'stop', _audioRunState.gen));
};

window.audioRunSetRate = async function(el) {
  const rate = parseFloat(el.dataset.rate);
  const tts = await loadTtsModule();
  // The button's scope says which ladder it belongs to: my
  // lines or the other roles'. Subsequent cues (and beats) of
  // that class pick the new rate up.
  if (el.dataset.scope === 'mine') tts.setTtsMineRate(rate);
  else tts.setTtsRate(rate);
  renderAudioControls();
};

// First use of the Pocket engine for a language: its
// one-time download gets its own confirm, naming the
// language and its size — the ASR download pattern. The
// confirm's execute path is guard()-wrapped in main.js, so
// a double tap cannot start two downloads. onDone runs only
// after the model is on the device.
function promptPocketDownload(pocket, lang, onDone) {
  (async () => {
    let mb;
    try { mb = pocket.pocketDownloadMb(lang, await pocket.pocketRuntimeCached()); }
    catch { mb = pocket.pocketDownloadMb(lang, false); }
    showConfirmAction(
      t('text_revision.pocket_download_title'),
      t('text_revision.pocket_download_msg', t('text_revision.asr_lang_' + lang), mb),
      async () => {
        _audioProgress.begin(t('text_revision.pocket_downloading'));
        try {
          await pocket.downloadPocketAssets(lang, (done, total) => {
            _audioProgress.update(t('text_revision.pocket_downloading_progress', Math.round(done / 1048576), Math.round(total / 1048576), Math.round((done / total) * 100)), done, total);
          });
          setAudioStatus('');
          if (onDone) onDone();
        } catch {
          setAudioStatus(t('text_revision.pocket_download_failed'));
        }
        renderAudioControls();
      },
      null,
      { variant: 'neutral', btnText: t('text_revision.speak_download_btn'), iconSvg: lucideIcon('download', 28), btnIconSvg: lucideIcon('download', 15, 'currentColor'), cancelLabel: t('common.cancel') });
  })();
}

// Engine choices are not guard()-wrapped (the wrapper would
// strip the button element this reads data-engine from — see
// main.js), so concurrent taps are sequenced here instead: a
// choice that resumes after a newer one has started drops
// itself, and a stale download confirm never flips the engine
// back after the user has since chosen the other one.
let _engineSwitchSeq = 0;

window.audioRunSetEngine = async function(el) {
  const engine = el && el.dataset ? el.dataset.engine : null;
  // Selecting Pocket is a user gesture in its own right:
  // unlock Pocket's audio (shared context + the safe-default
  // audio session) synchronously inside this tap, before the
  // first await below lets the gesture window close — the
  // same in-gesture prime startAudioRun performs, so the
  // context is already unlocked whatever the confirm below
  // decides, and a run started later inherits it (its Start
  // re-asserts the session type its own shape needs).
  if (engine === 'pocket') {
    if (_ttsModule) _ttsModule.primePocketUnlock();
    else loadTtsModule().then(tts => tts.primePocketUnlock()).catch(() => { /* the start tap primes again */ });
  }
  // A selection closes the voice menu — its rows are the only
  // callers — and every path below re-renders the bar, which
  // paints the closed state.
  if (_voiceMenuOpen) { _voiceMenuOpen = false; disarmVoiceMenuDismiss(); }
  const seq = ++_engineSwitchSeq;
  const tts = await loadTtsModule();
  if (seq !== _engineSwitchSeq) return; // superseded while loading
  if (!tts.TTS_ENGINES.includes(engine) || tts.getTtsEngine() === engine) { renderAudioControls(); return; }
  if (engine === 'native') { tts.setTtsEngine('native'); renderAudioControls(); return; }
  // Pocket takes effect only once its model is on the
  // device for this session's language: cached already →
  // switch now; otherwise the first-use confirm decides,
  // and cancelling it keeps the native engine.
  const pocket = await tts.loadPocketModule();
  if (seq !== _engineSwitchSeq) return; // superseded while loading
  const lang = asrSessionLang();
  let ready = false;
  try { ready = await pocket.pocketAssetsCached(lang); } catch { ready = false; }
  if (seq !== _engineSwitchSeq) return; // superseded while checking
  if (ready) { tts.setTtsEngine('pocket'); tts.preloadPocket(); renderAudioControls(); return; }
  renderAudioControls(); // the menu is closed before the confirm opens over the bar
  promptPocketDownload(pocket, lang, () => {
    if (seq !== _engineSwitchSeq) { renderAudioControls(); return; }
    tts.setTtsEngine('pocket'); tts.preloadPocket(); renderAudioControls();
  });
};

// The My-lines switch, like the engine switch, is not
// guard()-wrapped (the wrapper would strip the button element
// this reads data-mode from — see main.js). It only persists a
// preference and re-renders, so a double fire is a no-op: the
// second tap writes the same value and paints the same row.
// A live run keeps the plan it started with; the new mode
// applies from the next run.
window.audioRunSetMyLines = function(el) {
  const mode = el && el.dataset ? el.dataset.mode : null;
  if (mode !== 'speak' && mode !== 'listen') { renderAudioControls(); return; }
  if (audioMyLinesMode() === mode) { renderAudioControls(); return; }
  writeAudioMyLinesMode(localStorage, mode);
  renderAudioControls(); // re-renders the row and re-syncs the start button's visibility for the new mode
};

// Progress bar for text revision: fills as blocks are revealed.
function updateTextPracticeProgress() {
  const container = document.getElementById('trLinesContainer');
  const fill = document.querySelector('#practiceOverlay .practice-header .practice-progress-fill');
  if (!container || !fill) return;
  const total = container.querySelectorAll('.tr-line').length;
  const masked = container.querySelectorAll('.tr-line-masked').length;
  fill.style.width = (total > 0 ? Math.round(((total - masked) / total) * 100) : 100) + '%';
}

window.handleLineClick = function(el) {
  const idx = parseInt(el.dataset.lineIdx, 10);
  const container = document.getElementById('trLinesContainer');
  const lines = container.querySelectorAll('.tr-line');
  const kind = el.dataset.kind || 'mine';

  if (el.classList.contains('tr-line-masked')) {
    // Only allow revealing the next unmasked line in order
    let nextMaskedIdx = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].classList.contains('tr-line-masked')) { nextMaskedIdx = i; break; }
    }
    if (idx !== nextMaskedIdx) return; // can only reveal in order

    const lineObj = trOverlayLines[idx];
    el.classList.remove('tr-line-masked', 'tr-line-next');
    if (kind === 'mine') {
      // Own line: reveal as known (toggleable to failed below)
      el.classList.add('tr-line-known');
    } else {
      // Cue / direction: revealed neutrally, never evaluated
      el.classList.add('tr-line-shown');
    }
    el.innerHTML = lineObj ? lineObj.html : '';

    if (kind === 'mine') {
      // Revealing an own line also reveals everything that follows it up
      // to the next own line: cues and directions are not practised, so
      // there is nothing to recall in them — tapping through them one by
      // one (several blocks of the same other role included) only slows
      // the rehearsal down. They reveal neutrally, like a manual tap.
      const follow = trailingRevealCount(trOverlayLines.map(l => l.kind), idx);
      for (let j = idx + 1; j <= idx + follow; j++) {
        const fel = lines[j];
        if (!fel || !fel.classList.contains('tr-line-masked')) break;
        fel.classList.remove('tr-line-masked', 'tr-line-next');
        fel.classList.add('tr-line-shown');
        const fObj = trOverlayLines[parseInt(fel.dataset.lineIdx, 10)];
        fel.innerHTML = fObj ? fObj.html : '';
      }
    }

    // Mark next masked line as the active target
    const nextMasked = container.querySelector('.tr-line-masked');
    if (nextMasked) {
      nextMasked.classList.add('tr-line-next');
    }

    // Check if all lines revealed — show submit
    const remaining = container.querySelectorAll('.tr-line-masked');
    if (remaining.length === 0) {
      document.getElementById('trHint').style.display = 'none';
      document.getElementById('trSubmitSection').style.display = 'block';
    }
    updateStopButton();
    updateTextPracticeProgress();
    syncAsrLineRows();
  } else {
    // A failed ASR verdict flips to known on the first tap: the
    // recogniser's judgement is corrected in place — the diff and
    // its score are cleared and the line stands as a plain known
    // reveal — instead of the tap rolling the review back from
    // here and wiping every line after it. The stamp is deleted
    // with the verdict: from here the line is simply known, and
    // cycles (failed, then rollback) like a manual reveal.
    if (asrFailedFlipApplies(kind, el.classList.contains('tr-line-failed'), el.dataset.asrVerdict)) {
      el.classList.remove('tr-line-failed', 'tr-line-diff');
      el.classList.add('tr-line-known');
      delete el.dataset.asrVerdict;
      const lineObj = trOverlayLines[idx];
      el.innerHTML = lineObj ? lineObj.html : '';
      const asrResult = document.getElementById(`trAsrResult-${idx}`);
      if (asrResult) { asrResult.innerHTML = ''; asrResult.style.display = 'none'; }
      const asrStatus = document.getElementById(`trAsrStatus-${idx}`);
      if (asrStatus) { asrStatus.textContent = ''; asrStatus.style.display = 'none'; }
      return;
    }
    // Already revealed: the click cycles the line forward — an own line
    // goes known -> failed, and a further click rolls back; a cue or
    // direction line rolls back at once (it is never evaluated).
    const action = revealedLineClickAction(kind, el.classList.contains('tr-line-known'));
    if (action === 'mark-failed') {
      el.classList.remove('tr-line-known');
      el.classList.add('tr-line-failed');
      return;
    }
    rollbackTextPracticeFrom(idx);
  }
};

// Roll back a revision to the line at fromIdx: hide that line and every
// line after it — cues and directions of other characters included — so
// the passage from that point can be revised again without leaving the
// chunk. Earlier lines keep whatever state they had.
function rollbackTextPracticeFrom(fromIdx) {
  const container = document.getElementById('trLinesContainer');
  if (!container) return;
  const lines = container.querySelectorAll('.tr-line');
  lines.forEach(lineEl => {
    if (parseInt(lineEl.dataset.lineIdx, 10) < fromIdx) return;
    lineEl.classList.remove('tr-line-known', 'tr-line-failed', 'tr-line-shown', 'tr-line-next', 'tr-line-diff');
    lineEl.classList.add('tr-line-masked');
    delete lineEl.dataset.asrVerdict;
    const lineObj = trOverlayLines[parseInt(lineEl.dataset.lineIdx, 10)];
    lineEl.innerHTML = lineObj ? maskedLineBullets(lineObj.plain) : '';
    // A re-masked line loses its dictation verdict too: a stale diff
    // or status must never sit under a line that is hidden again.
    const asrResult = document.getElementById(`trAsrResult-${lineEl.dataset.lineIdx}`);
    if (asrResult) { asrResult.innerHTML = ''; asrResult.style.display = 'none'; }
    const asrStatus = document.getElementById(`trAsrStatus-${lineEl.dataset.lineIdx}`);
    if (asrStatus) { asrStatus.textContent = ''; asrStatus.style.display = 'none'; }
  });
  lines.forEach(lineEl => lineEl.classList.remove('tr-line-next'));
  const nextMasked = container.querySelector('.tr-line-masked');
  if (nextMasked) nextMasked.classList.add('tr-line-next');
  // The review is no longer complete: the submit button goes away and
  // the hint comes back.
  const hint = document.getElementById('trHint');
  if (hint) hint.style.display = '';
  const submit = document.getElementById('trSubmitSection');
  if (submit) submit.style.display = 'none';
  updateStopButton();
  updateTextPracticeProgress();
  // Re-masked lines get their Speak rows back.
  syncAsrLineRows();
}

// Shared per-chunk scoring for single and all-chunks sessions: append the
// ratio to the chunk's score history, then either apply the FSRS update
// (scheduled chunks) or leave scheduling untouched (free practice). In
// read-only mode nothing is written, in-memory only — the summary still
// shows the score and the rating it would have earned. Returns the ratio,
// the rating (null for free practice) and the new score list.
// A chunk review is transactional at the application level: the next state
// is computed first, persisted, and only then written into the in-memory
// chunk. A failed save therefore leaves the chunk untouched, so a retry
// recomputes from the true state instead of scoring twice — and a failed
// database update surfaces as an exception instead of a silent success.
async function applyChunkReview(chunk, knownCount, totalLines, scheduled) {
  const ratio = totalLines > 0 ? knownCount / totalLines : 0;
  const nextScores = appendRecentScore(chunk.recent_scores, ratio);
  const rating = ratio >= 1 ? 3 : ratio >= 0.5 ? 2 : 1; // Good / Hard / Again
  if (!scheduled) {
    // Extra practice only: report the score, leave scheduling untouched.
    if (!state.readOnlyMode && state.db.connected) {
      const { error } = await state.db.from('text_line_progress').update({ recent_scores: JSON.stringify(nextScores) }).eq('id', chunk.id);
      if (error) throw error;
    }
    chunk.recent_scores = nextScores;
    return { ratio, rating: null, nextScores };
  }
  if (!state.readOnlyMode) {
    const now = new Date();
    const updates = fsrsUpdate(chunk, rating, now);
    updates.recent_scores = JSON.stringify(nextScores);
    if (state.db.connected) {
      const { error } = await state.db.from('text_line_progress').update(updates).eq('id', chunk.id);
      if (error) throw error;
    }
    Object.assign(chunk, updates);
    chunk.recent_scores = nextScores; // in-memory shape stays an array
  } else {
    // Read-only: the score history updates in memory only, like the rest
    // of the session-local review; scheduling stays untouched.
    chunk.recent_scores = nextScores;
  }
  return { ratio, rating, nextScores };
}

// While a revision submit is saving, its buttons stay visible but inert,
// so a second tap cannot launch a second submission of the same session.
function setPracticeSubmitDisabled(disabled) {
  document.querySelectorAll('#trSubmitSection [data-action="submit-text-review"], #trSubmitSection [data-action="submit-all-chunks-review"], #trStopSection [data-action="stop-all-chunks-review"]').forEach(b => { b.disabled = disabled; });
}

window.submitTextReview = async function(chunkId, totalLines) {
  if (trSubmitting) return;
  // Submit leaves the session context for its summary: end any
  // audio run first, through the same teardown as leaving the
  // overlay, so no utterance, capture or run state outlives it.
  stopAudioRun();
  const lineEls = document.querySelectorAll('#trLinesContainer .tr-line');
  let knownCount = 0;
  lineEls.forEach(el => { if (el.classList.contains('tr-line-known')) knownCount++; });

  // The score history records every review — scheduled and free
  // practice alike. Free practice leaves the FSRS schedule untouched,
  // but the score is still history. In read-only mode the list updates
  // in memory only, like the rest of the session-local review.
  const chunk = allChunkProgress.find(ch => ch.id === chunkId);
  if (!chunk) {
    if (trFreePractice) showFreePracticeSummary(knownCount, totalLines, null);
    else endTextPractice();
    return;
  }
  trSubmitting = true;
  setPracticeSubmitDisabled(true);
  try {
    const res = await applyChunkReview(chunk, knownCount, totalLines, !trFreePractice);
    if (trFreePractice) {
      showFreePracticeSummary(knownCount, totalLines, res.nextScores);
      return;
    }
    showTextPracticeSummary(knownCount, totalLines, res.rating, res.nextScores);
  } catch (e) {
    // The save failed without completing: release the guard so the user
    // can retry — the chunk is untouched, so the retry recomputes from the
    // true state. On success the session ends at the summary, so the flag
    // never needs clearing here — the next overlay open resets it. The
    // failure is shown, not rethrown: the retry is the recovery, and an
    // unhandled rejection would tell the user nothing.
    trSubmitting = false;
    setPracticeSubmitDisabled(false);
    showToast(t('toast.update_failed'), 'error');
  }
};

// All-chunks submit: score each completed chunk exactly as its own
// session would (FSRS when scheduled, score only otherwise), then show
// the aggregate summary. A half-revealed chunk scores nothing.
window.submitAllChunksReview = async function(uptoPos = trSessionChunks.length - 1) {
  if (trSubmitting) return;
  // The all-chunks Stop delegates here too: submitting ends any
  // audio run before the first chunk is scored (see submitTextReview).
  stopAudioRun();
  trSubmitting = true;
  setPracticeSubmitDisabled(true);
  try {
    const states = practiceLineStates();
    for (let pos = 0; pos <= uptoPos && pos < trSessionChunks.length; pos++) {
      // A retry resumes after the chunks an earlier attempt already saved:
      // re-scoring them would append a second score and re-apply FSRS.
      if (trPersistedChunkPos.has(pos)) continue;
      const entry = trSessionChunks[pos];
      const { known, total } = chunkLineStats(states, pos);
      const res = await applyChunkReview(entry.chunk, known, total, entry.mode === 'fsrs');
      trPersistedChunkPos.add(pos);
      trSessionResults.push({ chunkIndex: entry.chunk.chunk_index, known, total, pct: Math.round(res.ratio * 100), rating: res.rating, chunk: entry.chunk, scores: res.nextScores });
    }
    const tx = allTexts.find(t => t.id === trSessionTextId);
    const textTotal = tx ? getTextChunks(tx).length : trSessionChunks.length;
    showMultiChunkPracticeSummary(trSessionResults, trSessionChunks.length, textTotal);
  } catch (e) {
    // The save failed part-way: the chunks already saved stay saved and
    // the rest stay untouched, so the retry resumes instead of restarting.
    // Tell the user — the guard release alone is no signal to retry.
    trSubmitting = false;
    setPracticeSubmitDisabled(false);
    showToast(t('toast.update_failed'), 'error');
  }
};

window.stopAllChunksReview = function() {
  const last = lastCompletedChunkPos(practiceLineStates());
  if (last < 0) return;
  window.submitAllChunksReview(last);
};

// A multi-chunk summary row expands in place to show that chunk's stats
// (status, next review, score history) — no redirect to the panel.
window.toggleChunkSummaryStats = function(el) {
  const item = el.closest('.tr-multi-chunk-item');
  const detail = item?.querySelector('.tr-multi-chunk-detail');
  if (!detail) return;
  const open = detail.style.display === 'none';
  detail.style.display = open ? 'block' : 'none';
  el.classList.toggle('open', open);
};

function showFreePracticeSummary(known, total, scores = null) {
  const overlay = document.getElementById('practiceOverlay');
  if (!overlay) return;
  const pct = total > 0 ? Math.round((known / total) * 100) : 0;
  const curve = scoreCurveSvg(scores);
  overlay.innerHTML = `
    <div class="practice-summary">
      ${practiceSummaryLogo()}
      <div class="practice-summary-emoji">${pct >= 80 ? lucideIcon('trophy', 32) : pct >= 50 ? lucideIcon('flame', 32) : lucideIcon('book-open', 32)}</div>
      <h2>${t('text_revision.free_practice_done')}</h2>
      <div class="practice-summary-stats">
        <div class="practice-summary-stat"><span class="practice-stat-val">${known}/${total}</span><span class="practice-stat-lbl">${t('text_revision.lines_known')}</span></div>
        <div class="practice-summary-stat"><span class="practice-stat-val">${pct}%</span><span class="practice-stat-lbl">${t('flashcards.accuracy')}</span></div>
      </div>
      ${curve ? `<div class="tr-score-curve-wrap"><div class="tr-score-curve-label">${t('text_revision.chunk_recent_scores')}</div>${curve}</div>` : ''}
      <div class="tr-free-note">${t('text_revision.free_practice_note')}</div>
      <div class="practice-summary-actions">
        <button class="btn practice-continue-btn" data-action="continue-free-practice">${t('text_revision.free_practice_another')}</button>
        <button class="btn practice-done-btn" data-action="end-text-practice">${t('common.close')}</button>
      </div>
    </div>`;
}

function showTextPracticeSummary(known, total, rating, scores = null) {
  const overlay = document.getElementById('practiceOverlay');
  if (!overlay) return;
  const pct = total > 0 ? Math.round((known / total) * 100) : 0;
  const ratingLabels = { 1: t('flashcards.again'), 2: t('flashcards.hard'), 3: t('flashcards.good'), 4: t('flashcards.easy') };
  const curve = scoreCurveSvg(scores);
  const actionButtons = practiceSummaryContinueButtons();
  overlay.innerHTML = `
    <div class="practice-summary">
      ${practiceSummaryLogo()}
      <div class="practice-summary-emoji">${pct >= 80 ? lucideIcon('trophy', 32) : pct >= 50 ? lucideIcon('flame', 32) : lucideIcon('book-open', 32)}</div>
      <h2>${t('text_revision.session_complete')}</h2>
      <div class="practice-summary-stats">
        <div class="practice-summary-stat"><span class="practice-stat-val">${known}/${total}</span><span class="practice-stat-lbl">${t('text_revision.lines_known')}</span></div>
        <div class="practice-summary-stat"><span class="practice-stat-val">${pct}%</span><span class="practice-stat-lbl">${t('flashcards.accuracy')}</span></div>
        <div class="practice-summary-stat"><span class="practice-stat-val">${ratingLabels[rating] || rating}</span><span class="practice-stat-lbl">${t('text_revision.rating')}</span></div>
      </div>
      ${curve ? `<div class="tr-score-curve-wrap"><div class="tr-score-curve-label">${t('text_revision.chunk_recent_scores')}</div>${curve}</div>` : ''}
      <div class="practice-summary-actions">
        ${actionButtons}
        <button class="btn practice-done-btn" data-action="end-text-practice">${t('common.close')}</button>
      </div>
    </div>`;
}

// Continue buttons shared by the single and multi-chunk summaries:
// another due chunk from the same text, then any due chunk in the deck.
function practiceSummaryContinueButtons() {
  const now = new Date();
  let sameTextMore = false;
  let anyMore = false;

  if (trSessionTextId) {
    const sameText = allTexts.find(tx => tx.id === trSessionTextId);
    const sameTextChunks = sameText ? revisableChunkProgress(sameText).filter(ch => isNewOrDue(ch, now)) : [];
    sameTextMore = sameTextChunks.length > 0;
  }

  const deckTexts = textsInPracticeScope(trSessionScope || '__all');
  for (const tx of deckTexts) {
    const chunks = revisableChunkProgress(tx);
    for (const ch of chunks) {
      if (!ch.last_review || !ch.next_review || new Date(ch.next_review) <= now) {
        anyMore = true;
        break;
      }
    }
    if (anyMore) break;
  }

  let html = '';
  if (sameTextMore) {
    html += `<button class="btn practice-continue-btn" data-action="continue-text-same-text">${t('text_revision.continue_same_text')}</button>`;
  }
  if (anyMore) {
    html += `<button class="btn practice-continue-btn practice-continue-alt" data-action="start-text-practice" data-scope="${esc(trSessionScope || '')}">${t('text_revision.continue_another')}</button>`;
  }
  return html;
}

// Multi-chunk summary: the aggregate across the completed chunks, then
// one row per chunk — tapping a row expands its stats in place (status,
// next review, score history with its curve). There is no aggregate
// score curve — a curve is per-chunk, so each chunk's curve lives in
// its own row.
function showMultiChunkPracticeSummary(results, sessionTotal, textTotal) {
  const overlay = document.getElementById('practiceOverlay');
  if (!overlay) return;
  const totalKnown = results.reduce((a, r) => a + r.known, 0);
  const totalLines = results.reduce((a, r) => a + r.total, 0);
  const pct = totalLines > 0 ? Math.round((totalKnown / totalLines) * 100) : 0;
  const ratingLabels = { 1: t('flashcards.again'), 2: t('flashcards.hard'), 3: t('flashcards.good'), 4: t('flashcards.easy') };
  overlay.innerHTML = `
    <div class="practice-summary">
      ${practiceSummaryLogo()}
      <div class="practice-summary-emoji">${pct >= 80 ? lucideIcon('trophy', 32) : pct >= 50 ? lucideIcon('flame', 32) : lucideIcon('book-open', 32)}</div>
      <h2>${t('text_revision.session_complete')}</h2>
      <div class="practice-summary-stats">
        <div class="practice-summary-stat"><span class="practice-stat-val">${totalKnown}/${totalLines}</span><span class="practice-stat-lbl">${t('text_revision.lines_known')}</span></div>
        <div class="practice-summary-stat"><span class="practice-stat-val">${pct}%</span><span class="practice-stat-lbl">${t('flashcards.accuracy')}</span></div>
        <div class="practice-summary-stat"><span class="practice-stat-val">${results.length}/${sessionTotal}</span><span class="practice-stat-lbl">${t('text_revision.chunks_completed')}</span></div>
      </div>
      <div class="tr-multi-chunk-rows">
        ${results.map(r => {
          const scores = parseRecentScores(r.scores);
          const curve = scoreCurveSvg(r.scores);
          const latestPct = scores.length ? scorePct(scores[scores.length - 1]) : null;
          const isNew = !r.chunk.last_review;
          const isDue = isChunkDue(r.chunk, new Date());
          const statusLabel = isNew ? t('flashcards.new_card')
            : isDue ? t('flashcards.due')
            : (r.chunk.stability >= 21 ? t('flashcards.filter_mastered') : t('text_revision.chunk_status_ok'));
          const nextReview = (isNew || !r.chunk.next_review) ? t('text_revision.chunk_never') : chunkFmtDate(r.chunk.next_review);
          return `<div class="tr-multi-chunk-item">
        <button class="tr-multi-chunk-row" data-action="toggle-chunk-summary-stats" data-chunk-index="${r.chunkIndex}">
          <span class="tr-multi-chunk-name">${esc(t('text_revision.chunk_title', r.chunkIndex + 1, textTotal))}</span>
          <span class="tr-multi-chunk-right"><span class="tr-multi-chunk-score">${r.known}/${r.total} · ${r.pct}%${r.rating ? ` · ${ratingLabels[r.rating]}` : ''}</span><span class="tr-multi-chunk-chevron">${lucideIcon('chevron-down', 16)}</span></span>
        </button>
        <div class="tr-multi-chunk-detail" data-chunk-index="${r.chunkIndex}" style="display:none;">
          <div class="tr-chunk-stat-row"><span class="tr-chunk-stat-label">${t('text_revision.chunk_status')}</span><strong>${esc(statusLabel)}</strong></div>
          <div class="tr-chunk-stat-row"><span class="tr-chunk-stat-label">${t('text_revision.chunk_next_review')}</span><strong>${esc(nextReview)}</strong></div>
          ${scores.length ? `<div class="tr-chunk-stat-row"><span class="tr-chunk-stat-label">${t('text_revision.chunk_recent_scores')}</span><strong>${latestPct}%</strong></div>
          <div class="tr-chunk-score-bars" title="${esc(scores.map(s => `${scorePct(s)}%`).join(' · '))}">${scores.map(s => `<span style="height:${Math.max(4, scorePct(s))}%"></span>`).join('')}</div>` : ''}
          ${curve ? `<div class="tr-score-curve-wrap"><div class="tr-score-curve-label">${t('text_revision.chunk_recent_scores')}</div>${curve}</div>` : ''}
        </div>
      </div>`; }).join('')}
      </div>
      <div class="practice-summary-actions">
        ${practiceSummaryContinueButtons()}
        <button class="btn practice-done-btn" data-action="end-text-practice">${t('common.close')}</button>
      </div>
    </div>`;
}

window.continueTextSameText = function() {
  // Start another chunk from the same text
  const now = new Date();
  const text = allTexts.find(tx => tx.id === trSessionTextId);
  if (!text) { showToast(t('text_revision.no_chunks_due')); endTextPractice(); return; }

  const chunks = allChunkProgress.filter(ch =>
    ch.text_id === trSessionTextId &&
    (!ch.last_review || !ch.next_review || new Date(ch.next_review) <= now) &&
    chunkHasRoleLines(text, ch.chunk_index)
  );
  if (chunks.length === 0) { showToast(t('text_revision.no_chunks_due')); endTextPractice(); return; }
  // New chunks wait until nothing is due: no new material while
  // unmastered chunks are pending.
  const due = chunks.filter(ch => ch.last_review);
  const candidates = due.length > 0 ? due : chunks;

  // Pick the single most due chunk.
  // Ties break by chunk order so a text is learned following its flow.
  const nowStr = now.toISOString();
  candidates.sort((a, b) => {
    const rA = a.last_review && a.stability ? retrievability(a.stability, a.last_review, nowStr) : -1;
    const rB = b.last_review && b.stability ? retrievability(b.stability, b.last_review, nowStr) : -1;
    return rA - rB;
  });

  const lowestR = candidates[0].last_review && candidates[0].stability
    ? retrievability(candidates[0].stability, candidates[0].last_review, nowStr) : -1;
  const tied = candidates.filter(ch => {
    const r = ch.last_review && ch.stability
      ? retrievability(ch.stability, ch.last_review, nowStr) : -1;
    return Math.abs(r - lowestR) < 0.01;
  });
  tied.sort((a, b) => a.chunk_index - b.chunk_index);

  const picked = tied[0];
  showTextPracticeOverlay(text, picked);
};

window.endTextPractice = function() {
  stopSpeakIfActive();
  stopAudioRun();
  trFreePractice = false;
  trFreePracticeLastChunk = null;
  trAllChunks = false;
  trAllChunksFrom = 0;
  trSessionChunks = [];
  trSubmitting = false;
  trPersistedChunkPos = new Set();
  trSessionResults = [];
  const overlay = document.getElementById('practiceOverlay');
  if (overlay) overlay.style.display = 'none';
  document.body.style.overflow = '';
  trSessionActive = false;
  renderFlashcards();
};

// ── Keyboard shortcuts in practice ──
document.addEventListener('keydown', (e) => {
  if (trSessionActive) {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      const revealBtn = document.getElementById('trRevealBtn');
      if (revealBtn && document.getElementById('trChallengeSection')?.style.display !== 'none') {
        window.revealTextChunk();
      }
    }
    if (e.key === 'Escape') window.endTextPractice();
    return;
  }
  if (!sessionActive) return;
  const card = document.getElementById('practiceCard');
  if (!card) return;
  if (e.key === ' ' || e.key === 'Enter') {
    // A focused control keeps its own keyboard behaviour: Space/Enter on
    // a rating or close button must activate it, not flip the card.
    if (e.target.closest?.('button, input, textarea, select, a[href]')) return;
    e.preventDefault();
    window.toggleCard();
  } else if (card.classList.contains('flipped')) {
    if (e.key === '1') window.rateCard(1);
    else if (e.key === '2') window.rateCard(2);
    else if (e.key === '3') window.rateCard(3);
    else if (e.key === '4') window.rateCard(4);
  }
  if (e.key === 'Escape') window.endPractice();
});

// ===================================================================
// EXPORTS
// ===================================================================
function initFlashcardModals() {}

// ── Bulk Import ──

function buildImportPrompt(mode, deckId, deckLabel, deckType) {
  const lang = getLang();
  const LANG_NAMES = { en: 'English', fr: 'French', es: 'Spanish' };
  const langName = LANG_NAMES[lang] || 'English';
  const langInstruction = lang !== 'en'
    ? `\n\nIMPORTANT: Generate ALL content (titles, questions, answers, text) in ${langName}.`
    : '';

  if (deckType === 'text') {
    if (mode === 'convert') {
      return `I want to convert existing texts into a structured JSON format for import into a flashcard/text-revision app.

Output a JSON array. Each element must have:
- "title": string (the text's title)
- "author": string or null
- "content": string (the full text, with line breaks as \\n)
- "language": "fr", "en" or "es" — the language the text is written in (it drives speech recognition); omit it and the text counts as French

Example:
[
  {
    "title": "Le Lac",
    "author": "Alphonse de Lamartine",
    "content": "Ainsi, toujours poussés vers de nouveaux rivages,\\nDans la nuit éternelle emportés sans retour,\\nNe pourrons-nous jamais sur l'océan des âges\\nJeter l'ancre un seul jour ?",
    "language": "fr"
  }
]

Output ONLY valid JSON, no markdown fences, no commentary.${langInstruction}
Paste your texts below and I will convert them:`;
    }
    // generate
    const existing = deckId && deckId !== '__new' ? allTexts.filter(tx => deckIdForText(tx) === deckId) : [];
    let ctx = '';
    if (existing.length > 0) {
      const samples = existing.slice(0, 3).map(tx =>
        `  - "${tx.title}"${tx.author ? ` by ${tx.author}` : ''}`
      ).join('\n');
      ctx = `\n\nExisting texts in "${deckLabel}" deck:\n${samples}\n\nGenerate texts that complement this collection.`;
    }
    return `Generate texts for a text-revision/memorisation app, for the "${deckLabel}" deck.${ctx}

Output a JSON array. Each element must have:
- "title": string
- "author": string or null
- "content": string (the full text, line breaks as \\n)
- "language": "fr", "en" or "es" — the language the text is written in (it drives speech recognition); omit it and the text counts as French

Example:
[
  {
    "title": "Le Lac",
    "author": "Alphonse de Lamartine",
    "content": "Ainsi, toujours poussés vers de nouveaux rivages,\\nDans la nuit éternelle emportés sans retour,\\nNe pourrons-nous jamais sur l'océan des âges\\nJeter l'ancre un seul jour ?",
    "language": "fr"
  }
]

Output ONLY valid JSON, no markdown fences, no commentary.${langInstruction}`;
  }

  // Flashcard mode
  if (mode === 'convert') {
    return `I want to convert existing flashcards into a structured JSON format for import.

Output a JSON array of objects, each with:
- "front": string (the question)
- "back": string (the answer)

Example:
[
  { "front": "What is the capital of France?", "back": "Paris" },
  { "front": "H₂O is the formula for?", "back": "Water" }
]

Output ONLY valid JSON, no markdown fences, no commentary.${langInstruction}
Paste your flashcards below and I will convert them:`;
  }

  // generate
  const existing = deckId && deckId !== '__new' ? allCards.filter(c => deckIdForCard(c) === deckId) : [];
  let ctx = '';
  if (existing.length > 0) {
    const samples = existing.slice(0, 8).map(c =>
      `  - Q: "${c.front}" → A: "${c.back}"`
    ).join('\n');
    ctx = `\n\nExisting cards in "${deckLabel}" deck (${existing.length} total):\n${samples}${existing.length > 8 ? `\n  ... and ${existing.length - 8} more` : ''}\n\nGenerate cards that complement this collection — avoid duplicates, match the style and depth.`;
  }
  return `Generate flashcards for a spaced-repetition app, for the "${deckLabel}" deck.${ctx}

Output a JSON array of objects, each with:
- "front": string (the question)
- "back": string (the answer)

Example:
[
  { "front": "What is the capital of France?", "back": "Paris" },
  { "front": "H₂O is the formula for?", "back": "Water" }
]

Output ONLY valid JSON, no markdown fences, no commentary.${langInstruction}`;
}

function parseImportJSON(raw, deckType) {
  let text = raw.trim();
  // Strip markdown fences if present
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '');
  let arr;
  try { arr = JSON.parse(text); } catch (e) { throw new Error('Invalid JSON: ' + e.message); }
  if (!Array.isArray(arr)) throw new Error('Expected a JSON array');
  if (arr.length === 0) throw new Error('Array is empty');
  for (let i = 0; i < arr.length; i++) {
    const item = arr[i];
    if (deckType === 'text') {
      if (!item.title || typeof item.title !== 'string') throw new Error(`Item ${i + 1}: missing "title"`);
      if (!item.content || typeof item.content !== 'string') throw new Error(`Item ${i + 1}: missing "content"`);
    } else {
      if (!item.front || typeof item.front !== 'string') throw new Error(`Item ${i + 1}: missing "front"`);
      if (!item.back || typeof item.back !== 'string') throw new Error(`Item ${i + 1}: missing "back"`);
    }
  }
  return arr;
}

window.openImportModal = async function() {
  closeAllFlashModals();
  const { escHtml } = await import('./demo-chooser.js');
  const { llmServiceButtons } = await import('./llm-services.js');

  // Bucket-only, tree order, path labels — like deckOptionsForEdit.
  // (Import targets a deck, never a section.)
  // PAO decks are not targets: this modal imports cards or texts, and
  // either would be invisible in a grid. The grid has its own import.
  const deckOptions = () => {
    const importTree = getDeckTree();
    return [...flattenTree(importTree.roots)
      .filter(n => n.kind === 'bucket' && n.id !== _sharedDeckId && getDeckType(n.id) !== 'pao')
      .map(n => deckPickerOption(n, importTree)),
    // No deck yet, so no dot: a plus, below the divider's other side.
    { value: '__new', name: t('flashcards.new_deck'), icon: 'plus' }];
  };

  const serviceButtons = llmServiceButtons();

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay visible';
  overlay.id = 'importFlashModal';

  overlay.innerHTML = `
    <div class="dc-container">
      <div class="dc-header">
        <h2>${lucideIcon('upload', 20, 'var(--accent)')} ${t('flashcards.import_title')}</h2>
        <p class="dc-subtitle">${t('flashcards.import_subtitle')}</p>
      </div>

      <div id="importOptions" class="dc-options">
        <button class="dc-card" id="importConvertCard">
          <div class="dc-card-icon">${lucideIcon('file-text', 28)}</div>
          <div class="dc-card-title">${t('flashcards.import_convert_title')}</div>
          <div class="dc-card-desc">${t('flashcards.import_convert_desc')}</div>
        </button>
        <button class="dc-card" id="importGenerateCard">
          <div class="dc-card-icon">${lucideIcon('sparkles', 28)}</div>
          <div class="dc-card-title">${t('flashcards.import_generate_title')}</div>
          <div class="dc-card-desc">${t('flashcards.import_generate_desc')}</div>
        </button>
      </div>

      <div class="dc-custom-flow" id="importFlow" style="display:none">
        <div class="import-config">
          <!-- a div, not a label: a label would re-fire the picker trigger it wraps, opening and closing it in one tap -->
          <div class="import-config-label">${t('flashcards.import_deck')}
            <span id="importDeckField"></span>
          </div>
          <div id="importNewDeckWrap" class="import-new-deck-wrap" style="display:none">
            <input type="text" id="importNewDeckName" class="import-new-deck-input" placeholder="${t('flashcards.import_new_deck_prompt')}">
          </div>
          <label class="import-config-label">${t('flashcards.import_type')}
            <select id="importTypeSelect" class="page-sort">
              <option value="flashcard">${t('flashcards.import_flashcards')}</option>
              <option value="text">${t('flashcards.import_texts')}</option>
            </select>
          </label>
        </div>

        <div class="dc-step">
          <div class="dc-step-header">
            <span class="dc-step-num">1</span>
            <span>${t('flashcards.import_step1')}</span>
          </div>
          <div class="dc-prompt-box">
            <textarea class="dc-prompt-text" id="importPromptText" rows="6" spellcheck="false"></textarea>
            <button class="dc-copy-btn" id="importCopyBtn">
              <span class="import-copy-icon">${lucideIcon('copy', 15)}</span>
              <span id="importCopyLabel">${t('flashcards.import_copy')}</span>
            </button>
          </div>
        </div>

        <div class="dc-step">
          <div class="dc-step-header">
            <span class="dc-step-num">2</span>
            <span>${t('flashcards.import_step2')}</span>
          </div>
          <div class="dc-llm-links">${serviceButtons}</div>
        </div>

        <div class="dc-step">
          <div class="dc-step-header">
            <span class="dc-step-num">3</span>
            <span>${t('flashcards.import_step3')}</span>
          </div>
          <textarea class="dc-paste-area" id="importPasteArea" rows="8" placeholder="${t('flashcards.import_paste_placeholder')}"></textarea>
          <div id="importPreview" class="import-preview" style="display:none"></div>
          <div class="dc-error" id="importError" style="display:none"></div>
          <div class="dc-flow-actions" id="importPasteActions">
            <button class="dc-btn-secondary" id="importBackBtn">${t('flashcards.import_back')}</button>
            <button class="dc-btn-primary" id="importReviewBtn" disabled>
              ${lucideIcon('eye', 15)}
              ${t('flashcards.import_review')}
            </button>
          </div>
        </div>
      </div>

      <div id="importReviewStep" style="display:none">
        <div id="importReviewContainer" class="import-review"></div>
        <div class="dc-error" id="importReviewError" style="display:none"></div>
        <div class="dc-flow-actions">
          <button class="dc-btn-secondary" id="importReviewBackBtn">${t('flashcards.import_back_to_paste')}</button>
          <button class="dc-btn-primary" id="importConfirmBtn" disabled>
            ${lucideIcon('check', 15)}
            ${t('flashcards.import_btn')}
          </button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  // DOM refs
  const optionsDiv = overlay.querySelector('#importOptions');
  const flowDiv = overlay.querySelector('#importFlow');
  const deckSelect = mountBucketPicker(overlay.querySelector('#importDeckField'), {
    id: 'importDeckSelect', options: deckOptions, ariaLabel: t('flashcards.import_deck'),
    onPick: () => onDeckChosen(),
  }).input;
  const newDeckWrap = overlay.querySelector('#importNewDeckWrap');
  const newDeckInput = overlay.querySelector('#importNewDeckName');
  const typeSelect = overlay.querySelector('#importTypeSelect');
  const promptPre = overlay.querySelector('#importPromptText');
  const copyBtn = overlay.querySelector('#importCopyBtn');
  const copyLabel = overlay.querySelector('#importCopyLabel');
  const copyIcon = overlay.querySelector('.import-copy-icon');
  const pasteArea = overlay.querySelector('#importPasteArea');
  const reviewBtn = overlay.querySelector('#importReviewBtn');
  const backBtn = overlay.querySelector('#importBackBtn');
  const errorDiv = overlay.querySelector('#importError');
  const previewDiv = overlay.querySelector('#importPreview');
  const pasteActions = overlay.querySelector('#importPasteActions');
  const reviewStep = overlay.querySelector('#importReviewStep');
  const reviewContainer = overlay.querySelector('#importReviewContainer');
  const reviewError = overlay.querySelector('#importReviewError');
  const reviewBackBtn = overlay.querySelector('#importReviewBackBtn');
  const confirmBtn = overlay.querySelector('#importConfirmBtn');

  let importMode = null; // 'convert' | 'generate'
  let parsedItems = []; // items currently in review
  let itemStates = []; // {included: bool} per item

  function selectedDeckId() { return deckSelect.value || null; } // deck row ID or '__new'
  function selectedDeckLabel() {
    const sel = selectedDeckId();
    if (sel === '__new') return newDeckInput.value.trim() || t('flashcards.new_deck');
    return sel ? getDeckDisplayName(sel) : t('common.category_default');
  }
  function selectedType() { return typeSelect.value; }

  function updatePrompt() {
    const type = selectedType();
    promptPre.value = buildImportPrompt(importMode, selectedDeckId(), selectedDeckLabel(), type);
  }

  // Auto-detect type from selected deck
  function autoDetectType() {
    const deckId = selectedDeckId();
    if (!deckId || deckId === '__new') return;
    const hasCards = allCards.some(c => deckIdForCard(c) === deckId);
    const hasTexts = allTexts.some(tx => deckIdForText(tx) === deckId);
    if (hasTexts && !hasCards) typeSelect.value = 'text';
    else typeSelect.value = 'flashcard';
  }

  function showFlow(mode) {
    importMode = mode;
    optionsDiv.style.display = 'none';
    flowDiv.style.display = '';
    overlay.querySelector('.dc-subtitle').style.display = 'none';
    // If no existing decks, __new is auto-selected — show the input immediately
    if (deckSelect.value === '__new') {
      newDeckWrap.style.display = '';
      newDeckInput.focus();
    }
    autoDetectType();
    updatePrompt();
  }

  // Card clicks
  overlay.querySelector('#importConvertCard').addEventListener('click', () => showFlow('convert'));
  overlay.querySelector('#importGenerateCard').addEventListener('click', () => showFlow('generate'));

  // Deck/type change → regenerate prompt
  function onDeckChosen() {
    if (deckSelect.value === '__new') {
      newDeckWrap.style.display = '';
      newDeckInput.value = '';
      newDeckInput.focus();
    } else {
      newDeckWrap.style.display = 'none';
    }
    autoDetectType();
    updatePrompt();
  }
  typeSelect.addEventListener('change', updatePrompt);
  newDeckInput.addEventListener('input', updatePrompt);

  // Copy prompt
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(promptPre.value);
      copyLabel.textContent = t('flashcards.import_copied');
      copyIcon.innerHTML = lucideIcon('clipboard-check', 15);
      setTimeout(() => {
        copyLabel.textContent = t('flashcards.import_copy');
        copyIcon.innerHTML = lucideIcon('copy', 15);
      }, 2000);
    } catch {
      promptPre.select();
    }
  });

  // Validate paste
  pasteArea.addEventListener('input', () => {
    const raw = pasteArea.value.trim();
    errorDiv.style.display = 'none';
    previewDiv.style.display = 'none';
    if (!raw) { reviewBtn.disabled = true; return; }
    try {
      const items = parseImportJSON(raw, selectedType());
      reviewBtn.disabled = false;
      // Show preview
      const type = selectedType();
      const count = items.length;
      const sample = items.slice(0, 3).map(item => {
        if (type === 'text') return `<div class="import-preview-item">${lucideIcon('book-open', 14, 'var(--muted)')} ${esc(item.title)}${item.author ? ` — ${esc(item.author)}` : ''}</div>`;
        return `<div class="import-preview-item">${lucideIcon('brain', 14, 'var(--muted)')} <strong>${esc(item.front)}</strong> → ${esc(item.back)}</div>`;
      }).join('');
      previewDiv.innerHTML = `<div class="import-preview-header">${t('flashcards.import_cards_ready', count, type === 'text' ? (count !== 1 ? t('flashcards.import_text_plural') : t('flashcards.import_text_singular')) : (count !== 1 ? t('flashcards.import_card_plural') : t('flashcards.import_card_singular')))}</div>${sample}${count > 3 ? `<div class="import-preview-more">${t('flashcards.import_and_more', count - 3)}</div>` : ''}`;
      previewDiv.style.display = '';
    } catch (e) {
      reviewBtn.disabled = true;
      errorDiv.textContent = e.message;
      errorDiv.style.display = '';
    }
  });

  // Back from paste to options
  backBtn.addEventListener('click', () => {
    flowDiv.style.display = 'none';
    optionsDiv.style.display = '';
    overlay.querySelector('.dc-subtitle').style.display = '';
    errorDiv.style.display = 'none';
    previewDiv.style.display = 'none';
    pasteArea.value = '';
    reviewBtn.disabled = true;
    importMode = null;
  });

  // --- Review Step ---
  function updateConfirmBtn() {
    const selectedCount = itemStates.filter(s => s.included).length;
    const type = selectedType();
    const label = type === 'text'
      ? (selectedCount !== 1 ? t('flashcards.import_text_plural') : t('flashcards.import_text_singular'))
      : (selectedCount !== 1 ? t('flashcards.import_card_plural') : t('flashcards.import_card_singular'));
    confirmBtn.innerHTML = `${lucideIcon('check', 15)} ${t('flashcards.import_confirm', selectedCount, label)}`;
    confirmBtn.disabled = selectedCount === 0;
  }

  function updateReviewCount() {
    const countEl = reviewContainer.querySelector('.import-review-count');
    if (!countEl) return;
    const selectedCount = itemStates.filter(s => s.included).length;
    countEl.textContent = t('flashcards.import_selected_count', selectedCount, parsedItems.length);
  }

  function renderReview() {
    const type = selectedType();
    const total = parsedItems.length;
    const label = type === 'text'
      ? (total !== 1 ? t('flashcards.import_text_plural') : t('flashcards.import_text_singular'))
      : (total !== 1 ? t('flashcards.import_card_plural') : t('flashcards.import_card_singular'));

    let html = `<div class="import-review-toolbar">
      <div class="import-review-toolbar-left">
        <strong>${t('flashcards.import_review_header', total, label)}</strong>
        <button class="import-review-toggle" id="importToggleAll">${t('flashcards.import_deselect_all')}</button>
      </div>
      <span class="import-review-count">${t('flashcards.import_selected_count', total, total)}</span>
    </div><div class="import-review-list">`;

    parsedItems.forEach((item, i) => {
      const checked = itemStates[i].included ? 'checked' : '';
      const excluded = itemStates[i].included ? '' : ' excluded';
      if (type === 'text') {
        html += `<div class="import-review-card${excluded}" data-idx="${i}">
          <span class="import-review-num">${i + 1}</span>
          <input type="checkbox" class="import-review-check" data-idx="${i}" ${checked}>
          <div class="import-review-fields">
            <div class="import-review-field">
              <span class="import-review-field-label">${t('flashcards.import_edit_title')}</span>
              <input class="import-review-field-input" data-idx="${i}" data-field="title" value="${esc(item.title)}">
            </div>
            <div class="import-review-field">
              <span class="import-review-field-label">${t('flashcards.import_edit_author')}</span>
              <input class="import-review-field-input" data-idx="${i}" data-field="author" value="${esc(item.author || '')}">
            </div>
          </div>
        </div>`;
      } else {
        html += `<div class="import-review-card${excluded}" data-idx="${i}">
          <span class="import-review-num">${i + 1}</span>
          <input type="checkbox" class="import-review-check" data-idx="${i}" ${checked}>
          <div class="import-review-fields">
            <div class="import-review-field">
              <span class="import-review-field-label">${t('flashcards.import_edit_front')}</span>
              <input class="import-review-field-input" data-idx="${i}" data-field="front" value="${esc(item.front)}">
            </div>
            <div class="import-review-field">
              <span class="import-review-field-label">${t('flashcards.import_edit_back')}</span>
              <input class="import-review-field-input" data-idx="${i}" data-field="back" value="${esc(item.back)}">
            </div>
          </div>
        </div>`;
      }
    });

    html += '</div>';
    reviewContainer.innerHTML = html;
    updateConfirmBtn();

    // Toggle all
    const toggleBtn = reviewContainer.querySelector('#importToggleAll');
    toggleBtn.addEventListener('click', () => {
      const allIncluded = itemStates.every(s => s.included);
      const newState = !allIncluded;
      itemStates.forEach(s => s.included = newState);
      reviewContainer.querySelectorAll('.import-review-check').forEach(cb => cb.checked = newState);
      reviewContainer.querySelectorAll('.import-review-card').forEach(card => {
        card.classList.toggle('excluded', !newState);
      });
      toggleBtn.textContent = newState ? t('flashcards.import_deselect_all') : t('flashcards.import_select_all');
      updateConfirmBtn();
      updateReviewCount();
    });

    // Individual checkboxes
    reviewContainer.querySelectorAll('.import-review-check').forEach(cb => {
      cb.addEventListener('change', () => {
        const idx = parseInt(cb.dataset.idx);
        itemStates[idx].included = cb.checked;
        const card = reviewContainer.querySelector(`.import-review-card[data-idx="${idx}"]`);
        card.classList.toggle('excluded', !cb.checked);
        // Update toggle button text
        const allIncluded = itemStates.every(s => s.included);
        const noneIncluded = itemStates.every(s => !s.included);
        toggleBtn.textContent = allIncluded ? t('flashcards.import_deselect_all') : t('flashcards.import_select_all');
        updateConfirmBtn();
        updateReviewCount();
      });
    });

    // Inline edit fields
    reviewContainer.querySelectorAll('.import-review-field-input').forEach(input => {
      input.addEventListener('input', () => {
        const idx = parseInt(input.dataset.idx);
        const field = input.dataset.field;
        parsedItems[idx][field] = input.value;
      });
    });
  }

  // Review button → show review step
  reviewBtn.addEventListener('click', () => {
    const type = selectedType();
    try {
      parsedItems = parseImportJSON(pasteArea.value, type);
    } catch (e) {
      errorDiv.textContent = e.message;
      errorDiv.style.display = '';
      return;
    }
    itemStates = parsedItems.map(() => ({ included: true }));

    // Hide paste step, show review step
    flowDiv.style.display = 'none';
    reviewStep.style.display = '';
    renderReview();
  });

  // Back from review to paste
  reviewBackBtn.addEventListener('click', () => {
    reviewStep.style.display = 'none';
    flowDiv.style.display = '';
    reviewError.style.display = 'none';
  });

  // Confirm import
  confirmBtn.addEventListener('click', async () => {
    const type = selectedType();
    const selectedItems = parsedItems.filter((_, i) => itemStates[i].included);
    if (selectedItems.length === 0) return;

    let deckId = null;
    let deckName = '';
    const sel = selectedDeckId();
    if (!state.db.connected) { showToast('Not connected'); return; }

    confirmBtn.disabled = true;
    confirmBtn.textContent = t('flashcards.import_importing');

    // If deck doesn't exist yet, create the deck row (same as manual creation)
    if (sel === '__new') {
      deckName = newDeckInput.value.trim();
      if (!deckName) {
        showToast(t('flashcards.import_no_deck'));
        confirmBtn.disabled = false;
        return;
      }
      const color = nextPaletteColor(_deckMap);
      const sortOrder = nextFlashSortOrder(null);
      // Take the id from the insert itself: with sibling-scoped names
      // the name map is first-wins, so a name lookup could return an
      // older same-name deck instead of the row just created.
      const { data: newDeck } = await state.db.from('flashcard_decks').insert({ name: deckName, color, sort_order: sortOrder, kind: 'bucket', parent_id: null }).select();
      await loadFlashcardDecks();
      deckId = newDeck?.[0]?.id || _deckByName.get(deckName)?.id || null;
    } else if (sel) {
      deckId = sel;
      deckName = _deckMap.get(deckId)?.name ?? '';
    } else {
      showToast(t('flashcards.import_no_deck'));
      confirmBtn.disabled = false;
      return;
    }

    try {
      if (type === 'text') {
        for (const item of selectedItems) {
          const blocksPerChunk = 4;
          const { data: inserted } = await state.db.from('texts').insert({
            deck: deckName, title: item.title, author: item.author || null,
            content: item.content, blocks_per_chunk: blocksPerChunk, context_blocks: 3, deck_id: deckId,
            language: textLanguage(item)
          }).select('*');
          if (inserted && inserted.length > 0) {
            const textRow = inserted[0];
            const chunks = getTextChunks({ content: item.content, blocks_per_chunk: blocksPerChunk });
            const chunkRows = chunks.map((_, idx) => ({ text_id: textRow.id, chunk_index: idx }));
            if (chunkRows.length > 0) await state.db.from('text_line_progress').insert(chunkRows);
          }
        }
      } else {
        const rows = selectedItems.map(item => ({ deck: deckName, front: item.front, back: item.back, deck_id: deckId }));
        await state.db.from('flashcards').insert(rows);
      }
      overlay.remove();
      await refreshFlashcards();
      showToast(t('flashcards.import_success', selectedItems.length, type === 'text' ? (selectedItems.length !== 1 ? t('flashcards.import_text_plural') : t('flashcards.import_text_singular')) : (selectedItems.length !== 1 ? t('flashcards.import_card_plural') : t('flashcards.import_card_singular'))));
    } catch (e) {
      reviewError.textContent = t('flashcards.import_failed') + e.message;
      reviewError.style.display = '';
      confirmBtn.disabled = false;
      confirmBtn.innerHTML = `${lucideIcon('check', 15)} ${t('flashcards.import_btn')}`;
    }
  });

  // Dismiss by clicking overlay
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });
};

// Every number outside this module reads the root practice scope, the
// pickers' own test: the item's resolved deck is a bucket that exists
// and carries its type. Deck deletes before v2.32.340 orphaned cards
// and texts on Drive and Demo (no cascade there); those rows stay in
// storage and backups, deleted by nothing, but no count, average or
// footer includes an item Memory cannot show or serve. Legitimate
// default-deck items are not orphans: deckIdForCard/Text resolves a
// missing deck_id by legacy name and then to the protected default
// row, so only a deck_id naming a deck that is gone (or a section, or
// a wrong-type deck) falls out. Drafts are unscoped on purpose: a
// draft lives in the Drafts bucket whatever deck it proposed.
function getFlashcardCounts() {
  return { cards: getFlashcards().length, drafts: allDrafts.length, texts: getTexts().length };
}

/** Return in-memory arrays (no DB fetch), root practice scope only. */
function getFlashcards() { return cardsInPracticeScope('__all'); }
function getTexts() { return textsInPracticeScope('__all'); }
function getTextProgress() {
  const ids = new Set(getTexts().map(tx => tx.id));
  return allChunkProgress.filter(ch => ids.has(ch.text_id));
}
function getRevisableTextProgress() { return getTexts().flatMap(tx => revisableChunkProgress(tx)); }

export { refreshFlashcards, renderFlashcards, initFlashcardModals, getFlashcardCounts, getFlashcards, getTexts, getTextProgress, getRevisableTextProgress, getPaoTrainingDecks, loadFlashcardDecks, getFlashcardDecks, getDeckColor, retrievability };
window.renderFlashcards = renderFlashcards;
window.setFlashcardFilter = setFlashcardFilter;
window.refreshFlashcards = refreshFlashcards;


// Resolve a draft's proposed deck to a bucket id. Proposed values are
// section paths ('Geography > World Capitals') since sections landed;
// legacy plain names fall back to the first-wins name map.
function resolveDraftDeckId(proposed) {
  if (!proposed) return null;
  const node = resolveSectionPath(getDeckTree().roots, parseSectionPath(proposed));
  if (node) return node.id;
  return _deckByName.get(proposed)?.id || null;
}

// Proposal deck pickers: bucket-only options whose values are section
// paths, so two same-name decks in different sections stay distinct.
// A legacy value not matching any current path is kept as an option so
// the select never drops the draft's current choice.
function proposalDeckOptions(current) {
  const tree = getDeckTree();
  const byPath = new Map();
  for (const n of flattenTree(tree.roots)
    .filter(n => n.kind === 'bucket' && n.id !== _sharedDeckId && getDeckType(n.id) !== 'pao')) {
    const path = pathLabelOf(n, tree.byId);
    if (!byPath.has(path)) byPath.set(path, deckPickerOption(n, tree, path));
  }
  const options = [...byPath.values()];
  // A legacy value no current deck answers to keeps its place, icon
  // for a dot it has no colour for, so the choice is never dropped.
  if (!byPath.has(current || '')) {
    options.push({ value: current || '', name: current || t('common.category_default'), icon: 'folder' });
  }
  return options;
}

// Delete one bucket's contents explicitly: cards, texts with their
// progress, drafts targeting it, PAO entries. The FK cascade is Local
// SQLite only — Drive and Demo emulate none, so relying on the deck-row
// delete orphaned cards and texts pointing at a deck that no longer
// existed. PAO stats are the caller's checked first step (a failed stats
// delete must stop the removal before anything else is touched).
async function deleteDeckContents(deckId) {
  for (const c of allCards.filter(x => deckIdForCard(x) === deckId)) await state.db.from('flashcards').delete().eq('id', c.id);
  for (const tx of allTexts.filter(x => deckIdForText(x) === deckId)) {
    await state.db.from('text_line_progress').delete().eq('text_id', tx.id);
    await state.db.from('texts').delete().eq('id', tx.id);
  }
  for (const d of allDrafts.filter(x => resolveDraftDeckId(x.proposed_deck) === deckId)) {
    await state.db.from('flashcard_notes').delete().eq('id', d.id);
  }
  await state.db.from('pao_entries').delete().eq('deck_id', deckId);
}

async function deleteDeck(deckId) {
  const deckRow = _deckMap.get(deckId);
  const deckName = deckRow ? (deckRow.name || t('common.category_default')) : deckId;
  const cards = allCards.filter(c => deckIdForCard(c) === deckId);
  const texts = allTexts.filter(tx => deckIdForText(tx) === deckId);
  const paoEntries = paoEntriesOf(deckId);
  const total = cards.length + texts.length + paoEntries.length;
  const msg = total > 0
    ? `Delete "${deckName}" and its ${total} item(s)? This cannot be undone.`
    : `Delete empty deck "${deckName}"?`;

  showConfirmAction(t('common.delete'), msg, async () => {
    // PAO stats go first, checked: if a delete fails the whole removal
    // stops with the deck still there, rather than orphaning the stats
    // that stayed. Entries then go explicitly, before the deck row:
    // the FK cascade is Local SQLite only, and on Drive orphaned cells
    // would outlive the grid they belonged to.
    if (paoEntries.length) {
      const { error: statsError } = await deletePaoStatsFor(paoEntries.map(r => r.id));
      if (statsError) {
        await refreshFlashcards();
        showToast(t('pao.stats_delete_failed', statsError.message || statsError), 'error');
        return;
      }
    }
    // Contents explicitly, on every backend (see deleteDeckContents);
    // then the deck row itself, when there is one.
    await deleteDeckContents(deckId);
    if (deckRow) await state.db.from('flashcard_decks').delete().eq('id', deckRow.id);
    showToast(t('toast.deleted'), 'info');
    await refreshFlashcards();
  });
}
window.deleteDeck = deleteDeck;

// ── Delete Section ──
// Mirrors deleteListSection: empty sections delete directly, non-empty
// ones ask whether to move the children up one level or delete the
// whole subtree (decks, their cards/texts/PAO entries, and targeting drafts).
let _pendingFlashSectionDelete = null;

function deleteFlashSection(sectionId) {
  const node = getDeckTree().byId.get(sectionId);
  const row = _deckMap.get(sectionId);
  if (!node || !row || !isSectionRow(row)) return;
  if (!node.children.length) {
    showConfirmAction(t('common.delete'), t('common.section_delete_empty', row.name), async () => {
      await state.db.from('flashcard_decks').delete().eq('id', sectionId);
      showToast(t('toast.deleted'), 'info');
      await refreshFlashcards();
    });
    return;
  }
  _pendingFlashSectionDelete = sectionId;
  closeAllFlashModals();
  const html = `<div class="modal-overlay" id="deleteFlashSectionModal" style="display:flex;" data-action="close-delete-flash-section-modal" data-overlay-close="true">
    <div class="modal">
      <h2>${lucideIcon('folder', 20)} ${t('common.section_delete_title')}</h2>
      <p>${t('common.section_delete_msg')} <strong>${esc(row.name || '')}</strong></p>
      <div class="modal-actions">
        <button class="modal-cancel" data-action="close-delete-flash-section-modal">${t('common.cancel')}</button>
        <button class="btn" data-action="delete-flash-section-move-up">${t('common.section_delete_move_up')}</button>
        <button class="modal-save" data-action="delete-flash-section-subtree">${t('common.section_delete_subtree')}</button>
      </div>
    </div>
  </div>`;
  document.body.insertAdjacentHTML('beforeend', html);
}
window.deleteFlashSection = deleteFlashSection;

window.closeDeleteFlashSectionModal = function() {
  _pendingFlashSectionDelete = null;
  const m = document.getElementById('deleteFlashSectionModal'); if (m) m.remove();
};

window.deleteFlashSectionMoveUp = async function() {
  const sectionId = _pendingFlashSectionDelete;
  if (!sectionId) return;
  window.closeDeleteFlashSectionModal();
  const node = getDeckTree().byId.get(sectionId);
  if (!node) return;
  const parentId = node.parentId || null;
  const parentChildren = [...getDeckTree().byId.values()]
    .filter(n => (n.parentId || null) === parentId)
    .sort((a, b) => (Number(a.row.sort_order) || 0) - (Number(b.row.sort_order) || 0));
  const moving = [...node.children];
  const movingIds = new Set(moving.map(n => n.id));
  const rest = parentChildren.filter(n => n.id !== sectionId);
  const at = Math.max(0, parentChildren.findIndex(n => n.id === sectionId));
  const finalOrder = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
  for (let i = 0; i < finalOrder.length; i++) {
    const n = finalOrder[i];
    const updates = { sort_order: i };
    if (movingIds.has(n.id)) updates.parent_id = parentId;
    if (Number(n.row.sort_order) !== i || updates.parent_id !== undefined) {
      await state.db.from('flashcard_decks').update(updates).eq('id', n.id);
    }
  }
  await state.db.from('flashcard_decks').delete().eq('id', sectionId);
  showToast(t('toast.deleted'), 'info');
  await refreshFlashcards();
};

window.deleteFlashSectionSubtree = async function() {
  const sectionId = _pendingFlashSectionDelete;
  if (!sectionId) return;
  window.closeDeleteFlashSectionModal();
  const node = getDeckTree().byId.get(sectionId);
  if (!node) return;
  const subtree = [node, ...descendantsOf(node)];
  const bucketIds = subtree.filter(n => n.kind === 'bucket').map(n => n.id);
  // PAO stats for the whole subtree go first, checked: a failed delete
  // stops the removal before anything else is touched, rather than
  // half-deleting the subtree around the stats that stayed.
  const paoEntryIds = bucketIds.flatMap(bid => paoEntriesOf(bid).map(r => r.id));
  if (paoEntryIds.length) {
    const { error: statsError } = await deletePaoStatsFor(paoEntryIds);
    if (statsError) {
      await refreshFlashcards();
      showToast(t('pao.stats_delete_failed', statsError.message || statsError), 'error');
      return;
    }
  }
  for (const bid of bucketIds) await deleteDeckContents(bid);
  for (const n of subtree.filter(n => n.kind === 'section').reverse()) {
    await state.db.from('flashcard_decks').delete().eq('id', n.id);
  }
  for (const bid of bucketIds) {
    await state.db.from('flashcard_decks').delete().eq('id', bid);
  }
  showToast(t('toast.deleted'), 'info');
  await refreshFlashcards();
};

// ── Edit Deck Modal ──
function openEditDeckModal(deckId) {
  const deckRow = _deckMap.get(deckId);
  if (!deckRow) return;
  closeAllFlashModals();
  // A PAO deck's letter code is edited here, one field per digit —
  // the deck's own settings, not a global one: two grids may run two
  // codes. Null in storage reads as the default (js/pao-pure.js).
  const isPao = getDeckType(deckId) === 'pao';
  const code = paoCodeOrDefault(deckRow.pao_code);
  const codeHtml = isPao ? `
      <label>${t('pao.code_label')}</label>
      <div class="pao-code-fields">
        ${[...code].map((ch, d) => `<label class="pao-code-field"><span>${d}</span><input type="text" id="paoCodeDigit${d}" value="${esc(ch)}" maxlength="2" autocomplete="off" spellcheck="false" data-action="pao-code-field" data-digit="${d}" aria-label="${esc(t('pao.code_label'))} ${d}"></label>`).join('')}
      </div>
      <p class="pao-modal-hint">${t('pao.code_hint')}</p>
      <p class="pao-code-warning" id="paoCodeWarning" hidden></p>` : '';
  const html = `<div class="modal-overlay" id="editDeckModal" style="display:flex;" data-action="close-edit-deck" data-overlay-close="true">
    <div class="modal">
      <h2>${lucideIcon('pencil', 18, '#f59e0b')} ${t('flashcards.edit_deck')}</h2>
      <input type="hidden" id="editDeckId" value="${esc(deckRow.id)}">
      <label>${t('flashcards.deck_name')}</label>
      <input type="text" id="editDeckName" value="${esc(deckRow.name)}"${deckRow.is_protected ? ' disabled' : ''}>
      <div class="modal-row">
        <div class="modal-field">
          <label>${t('common.shortname')}</label>
          <input type="text" id="editDeckShortname" value="${esc(deckRow.shortname || '')}" placeholder="${t('flashcards.shortname_placeholder')}">
        </div>
        <div class="modal-field">
          <label>${t('common.color')}</label>
          <input type="color" id="editDeckColor" value="${esc(deckRow.color || FLASH_DEFAULT_COLOR)}">
        </div>
      </div>
      ${codeHtml}
      <div class="modal-actions">
        <button class="modal-cancel" data-action="close-edit-deck">${t('common.cancel')}</button>
        <button class="modal-save" data-action="save-edit-deck">${t('common.save')}</button>
      </div>
    </div>
  </div>`;
  document.body.insertAdjacentHTML('beforeend', html);
  if (isPao) window.paoCodeFieldChanged();
  document.getElementById(deckRow.is_protected ? 'editDeckShortname' : 'editDeckName').focus();
}

// Live duplicate warning for the letter-code fields: duplicates are
// said out loud, never blocked — the code is a personal mnemonic.
window.paoCodeFieldChanged = function(el) {
  if (el) el.value = el.value.toUpperCase().slice(-1);
  const warning = document.getElementById('paoCodeWarning');
  if (!warning) return;
  const letters = Array.from({ length: 10 }, (_, d) => document.getElementById(`paoCodeDigit${d}`)?.value || '');
  const code = parsePaoCode(letters.join(''));
  const dups = code ? paoCodeDuplicates(code) : [];
  warning.hidden = !dups.length;
  warning.textContent = dups.length ? t('pao.code_duplicate', dups.join(', ')) : '';
};

window.openEditDeckModal = openEditDeckModal;

window.closeEditDeckModal = function() {
  const m = document.getElementById('editDeckModal'); if (m) m.remove();
};

// Restore a deck row to its pre-edit values after a failed item update
// during rename: the rename is one logical operation, so a half-synced
// name cache must not outlive a rolled-back rename. deckRow is still
// pre-edit here (Object.assign runs only after every write succeeds).
// Returns the rollback's own error (null on success) so the caller can
// report a failed rollback instead of the item error it was covering.
async function rollbackDeckRow(deckId, deckRow) {
  const { error } = await state.db.from('flashcard_decks').update({
    name: deckRow.name, shortname: deckRow.shortname, color: deckRow.color,
    parent_id: deckRow.parent_id ?? null, sort_order: deckRow.sort_order,
    pao_code: deckRow.pao_code ?? null,
  }).eq('id', deckId);
  return error;
}

window.saveEditDeck = async function() {
  const deckId = document.getElementById('editDeckId').value;
  const deckRow = _deckMap.get(deckId);
  if (!deckRow) return;
  const rawName = document.getElementById('editDeckName').value.trim();
  const shortname = document.getElementById('editDeckShortname').value.trim();
  const color = document.getElementById('editDeckColor').value;
  if (!rawName && !deckRow.is_protected) { showToast(t('toast.name_required'), 'error'); return; }
  // A typed path ('A > B') nests the deck under the section chain, like
  // creation and like Lists/TODOs/Habits renames — the last segment is
  // the deck's own name. A plain name keeps the current parent.
  let targetName = rawName;
  let targetParentId = deckRow.parent_id ?? null;
  if (!deckRow.is_protected && rawName.includes('>')) {
    const segments = parseSectionPath(rawName);
    if (!segments.length) { showToast(t('toast.name_required'), 'error'); return; }
    targetName = segments[segments.length - 1];
    try {
      targetParentId = await ensureFlashSectionChain(segments.slice(0, -1), null, deckId);
    } catch (e) {
      // A cycle is a validation error (same toast as before); anything
      // else is a failed conversion write and must say so.
      if (e?.message === 'section-cycle') showToast(t('toast.name_required'), 'error');
      else showToast(t('toast.update_failed') + ': ' + (e?.message || e), 'error');
      return;
    }
  }
  if (deckRow.is_protected) targetParentId = null;
  // Rename keeps sibling-scoped uniqueness (creation already enforces
  // it); previously a rename could silently duplicate any deck name.
  if (!deckRow.is_protected && (targetName !== deckRow.name || targetParentId !== (deckRow.parent_id ?? null))
    && siblingNameTaken([..._deckMap.values()], targetParentId, targetName, deckId)) {
    showToast(t('flashcards.deck_exists_at_level', targetName), 'error');
    return;
  }

  const updates = { shortname: shortname || null, color, parent_id: targetParentId };
  if (getDeckType(deckId) === 'pao' && document.getElementById('paoCodeDigit0')) {
    const letters = Array.from({ length: 10 }, (_, d) => document.getElementById(`paoCodeDigit${d}`)?.value || '');
    const code = parsePaoCode(letters.join(''));
    if (!code) { showToast(t('pao.code_invalid'), 'error'); return; }
    updates.pao_code = code;
  }
  if (!deckRow.is_protected) updates.name = targetName;
  if (targetParentId !== (deckRow.parent_id ?? null)) updates.sort_order = nextFlashSortOrder(targetParentId);
  // Checked writes: the rename is one logical operation. A failed deck
  // update reports failure (modal stays open, nothing mutates), and a
  // failed item update rolls the deck row back to its pre-edit values —
  // no success toast and no local mutation until every write succeeds.
  const { error: deckError } = await state.db.from('flashcard_decks').update(updates).eq('id', deckId);
  if (deckError) { showToast(t('toast.update_failed') + ': ' + deckError.message, 'error'); return; }

  // Update items' deck name string if name changed (grouping is by deck_id;
  // this just keeps the display cache accurate for every card in the deck)
  if (!deckRow.is_protected && targetName !== deckRow.name) {
    const { error: cardsError } = await state.db.from('flashcards').update({ deck: targetName }).eq('deck_id', deckId);
    if (cardsError) {
      const rbError = await rollbackDeckRow(deckId, deckRow);
      showToast(t('toast.update_failed') + ': ' + (rbError?.message || cardsError.message), 'error');
      return;
    }
    const { error: textsError } = await state.db.from('texts').update({ deck: targetName }).eq('deck_id', deckId);
    if (textsError) {
      const rbError = await rollbackDeckRow(deckId, deckRow);
      showToast(t('toast.update_failed') + ': ' + (rbError?.message || textsError.message), 'error');
      return;
    }
  }

  Object.assign(deckRow, updates);
  if (updates.name) deckRow.name = updates.name;
  // First wins, like loadFlashcardDecks — see its comment.
  _deckByName.clear();
  for (const row of _deckMap.values()) if (!_deckByName.has(row.name)) _deckByName.set(row.name, row);

  closeEditDeckModal();
  await refreshFlashcards();
  showToast(t('toast.updated'), 'success');
};
