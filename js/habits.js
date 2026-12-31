import { lucideIcon } from './icons.js';
import state, { GENERAL_CATEGORY_COLOR, SHARED_CATEGORY as SHARED_CAT_CONST, SHARED_CATEGORY_COLOR } from './state.js';
import { esc, escQ, renderMd, showToast, showConfirmAction, balanceGrid, applySectionGrid, fetchAll, backfillCategoryColors, nextPaletteColor, onColorFor, autoResizeTextarea, snapshotTextInputs, restoreTextInputs, interactionInProgress, itemCopyText } from './utils.js';
import { isSectionRow, normalizeSectionFields, parseSectionPath, buildSectionTree, pathLabelOf, descendantsOf, descendantBucketIds, siblingNameTaken, planNodeMove, runBucketToSectionMigration, orderKeyOf, compareOrderKeys } from './sections-pure.js';
import { initItemHoverDelay, initItemDragDrop, scrollToAndHighlight, inlineEditText, initNavBtnReorder, bulkSortOrder, snapshotBuckets, animateBucketsFromSnapshot, snapshotRows, animateRowsFromSnapshot, captureInnerScrollPositions, restoreInnerScrollPositions, animateItemRemoval, overflowActionsHtml } from './item-utils.js';
import { t, getLang } from './i18n.js';
import { pendingSharedNextDue as _pendingSharedNextDue } from './pending-next-due.js';
import { sharedBadge, openSharePopover, renderShareGroupSelectRow } from './sharing-ui.js';
import { deferredOwnShareKeys, repairDuplicateSharedPointers, sharedPointerKey } from './shared-pointers.js';
import { createRoutingResolver, originStamp } from './shared-routing.js';
import { normalizeAttachments, serializeAttachments, ownAttachmentFiles, myAttachmentUploaderId, trashOwnItemAttachments, trashBatchItemAttachments, shareAttachmentsWithGroup, rollbackAttachmentGrants, attachmentsHtml, createAttachmentQueue } from './attachments.js';
import { mountBucketPicker, bucketNodeOption, bucketRootOption, closeBucketPicker } from './bucket-picker.js';
import { privacyChainForItem, privacyChainForNode, isMasked, privacyMaskHtml, privacyEyeBtn, privacyActionBtn, privacyPathLabel, revealPrivacy, privacyKey, PRIVACY_MASK, normalizePrivacy, bucketDisplayName, copyContentGated } from './privacy.js';
import { createRefreshGate } from './refresh-cooldown.js';

// ===================================================================
// HABITS — DATA, CRUD & RENDERING
// ===================================================================
// (state managed in state.js)
// (state managed in state.js)
let habitFilter = 'all';
let habitSearchQuery = '';
// ── Shortnames (synced via settings table) ──
const SHARED_CATEGORY = SHARED_CAT_CONST;

// ── Category table state ──
// Categories live in the habit_categories DB table. Loaded into maps for fast lookup.
let _habitCatMap = new Map();    // id → row
let _habitCatByName = new Map(); // name → row (backward compat)
let _defaultHabitCatId = null;   // protected General row
let _sharedHabitCatId = null;    // protected __shared__ row
const _myCreatedSharedHabitIds = new Set(); // shared_ids where current user is creator
// Whether the current user created the given shared habit (drives the
// unshare vs copy-to-personal choice on habit cards, Habits page + Welcome).
function isMyCreatedSharedHabit(sharedId) { return _myCreatedSharedHabitIds.has(sharedId); }

let _habitCatByPath = new Map(); // lowercase full path → row
let _habitTree = { roots: [], byId: new Map() };

async function loadHabitCategories() {
  const { data, error } = await state.db.from('habit_categories').select('*').order('sort_order', { ascending: true });
  if (error) { console.warn('loadHabitCategories error:', error); return; }
  _habitCatMap.clear();
  _habitCatByName.clear();
  _defaultHabitCatId = null;
  _sharedHabitCatId = null;
  for (const row of (data || [])) {
    normalizeSectionFields(row);
    _habitCatMap.set(row.id, row);
    _habitCatByName.set(row.name, row);
    if (row.is_protected && row.name === SHARED_CATEGORY) _sharedHabitCatId = row.id;
    else if (row.is_protected && row.name !== SHARED_CATEGORY) _defaultHabitCatId = row.id;
  }
  _habitTree = buildSectionTree([..._habitCatMap.values()]);
  _habitCatByPath.clear();
  for (const node of _habitTree.byId.values()) {
    _habitCatByPath.set(pathLabelOf(node, _habitTree.byId).toLowerCase(), node.row);
  }
  await backfillCategoryColors('habit_categories', _habitCatMap);
}

/** Full display path of a category; top-level rows keep their plain
 *  name. Each masked segment is replaced (privacyPathLabel), so
 *  pickers here and Welcome/Calendar all get the masked form without
 *  asking again. The raw path (pathLabelOf) stays reserved for
 *  functional keys: the by-path map and import matching. */
function getHabitCatPath(catId) {
  const node = _habitTree.byId.get(catId);
  if (!node) return getHabitCatDisplayName(catId);
  if (!node.parentId) return isMasked(habitNodePrivacyChain(catId)) ? PRIVACY_MASK : getHabitCatDisplayName(catId);
  return privacyPathLabel('habit_categories', node, _habitTree.byId);
}

/** Tree ordering key for a category (see sections-pure.orderKeyOf). */
function getHabitCatOrderKey(catId) {
  const node = _habitTree.byId.get(catId);
  return node ? orderKeyOf(node, _habitTree.byId) : [0];
}

// ── Nested sections (shared mechanism with TODOs/Lists) ────────────
const SECTION_DEFAULT_COLOR = '#3b82f6';

function habitChildRow(parentId, name) {
  const target = (name || '').trim().toLowerCase();
  for (const node of _habitTree.byId.values()) {
    if ((node.parentId || null) === (parentId || null) && (node.row.name || '').trim().toLowerCase() === target) return node.row;
  }
  return null;
}

function nextHabitSortOrder(parentId) {
  let max = -1;
  for (const node of _habitTree.byId.values()) {
    if ((node.parentId || null) === (parentId || null)) max = Math.max(max, Number(node.row.sort_order) || 0);
  }
  return max + 1;
}

/** Convert a bucket into a section: its habits move to a '*' bucket. */
async function convertHabitBucketToSection(cat) {
  const { error } = await state.db.from('habit_categories').insert({
    name: '*', shortname: null, color: cat.color || SECTION_DEFAULT_COLOR,
    sort_order: 0, kind: 'bucket', parent_id: cat.id,
  });
  if (error) throw error;
  await loadHabitCategories();
  const star = habitChildRow(cat.id, '*');
  // Abort without flipping kind if the '*' bucket is missing — see
  // convertTodoBucketToSection.
  if (!star) throw new Error('section-convert-star-missing');
  await runBucketToSectionMigration(state.db, {
    categoryTable: 'habit_categories', itemTable: 'habits', itemFk: 'category_id',
    categoryId: cat.id, starId: star.id,
    itemPatch: { category_id: star.id, category: '*' },
    itemRollbackPatch: { category_id: cat.id, category: cat.name },
    flipPatch: { kind: 'section' },
  });
  await loadHabitCategories();
}

async function ensureHabitSectionChain(segments, startParentId = null, guardId = null) {
  let parentId = startParentId || null;
  for (const seg of (segments || [])) {
    let row = habitChildRow(parentId, seg);
    if (row && guardId && (row.id === guardId || descendantsOf(_habitTree.byId.get(guardId) || { children: [] }).some(n => n.id === row.id))) {
      throw new Error('section-cycle');
    }
    if (!row) {
      const { error } = await state.db.from('habit_categories').insert({
        name: seg, shortname: null, color: SECTION_DEFAULT_COLOR,
        sort_order: nextHabitSortOrder(parentId), kind: 'section', parent_id: parentId,
      });
      if (error) throw error;
      await loadHabitCategories();
      row = habitChildRow(parentId, seg);
      if (!row) throw new Error('section-create-failed');
    } else if (!isSectionRow(row)) {
      await convertHabitBucketToSection(row);
      row = _habitCatMap.get(row.id);
    }
    parentId = row.id;
  }
  return parentId;
}

function getHabitCategories() { return _habitCatMap; }

// ── Category helpers ──
function getHabitCatColor(catId) { return _habitCatMap.get(catId)?.color || GENERAL_CATEGORY_COLOR; }
function getHabitCatShortname(catId) { return _habitCatMap.get(catId)?.shortname || ''; }
function getHabitCatName(catId) { return _habitCatMap.get(catId)?.name ?? ''; }
function getHabitCatDisplayName(catId) { return bucketDisplayName(_habitCatMap.get(catId)); }
function catIdForHabit(habit) { return habit.category_id || _habitCatByName.get(habit.category ?? '')?.id || _defaultHabitCatId; }

// ── Privacy masking ──
// The flag lives on the personal row — for a shared habit that's the
// pointer, and refreshHabits mirrors shared fields onto it one by one
// (name, frequency, end/snooze/auto, attachments, next_due), so
// row.privacy survives enrichment untouched. These two chains are
// the export other surfaces (Welcome, Calendar) ask with isMasked().
function habitNodePrivacyChain(catId) {
  return privacyChainForNode('habit_categories', catId, _habitTree.byId);
}
function habitPrivacyChain(habit) {
  return privacyChainForItem({ table: 'habits', row: habit, bucketTable: 'habit_categories', bucketId: catIdForHabit(habit), byId: _habitTree.byId });
}
/** A masked node never answers a search by name (shortnames aren't
 *  searched at all here, masked or not). */
function habitNodeNameMatches(node, q) {
  if (!q || isMasked(habitNodePrivacyChain(node.id))) return false;
  return (node.row.name || '').toLowerCase().includes(q);
}
/** True when any segment of the node's path is masked — the batch
 *  import identifies categories by raw path in the DOM and in the
 *  copied prompt, so such a bucket isn't offered at all. */
function habitPathHasMaskedSegment(node) {
  let cur = node;
  const seen = new Set();
  while (cur && !seen.has(cur.id)) {
    if (isMasked(habitNodePrivacyChain(cur.id))) return true;
    seen.add(cur.id);
    cur = cur.parentId ? _habitTree.byId.get(cur.parentId) : null;
  }
  return false;
}
/** The frequency a masked habit may still show: a structured rule is
 *  schedule, not content, but a free-text rule is the user's own
 *  words ("after therapy"), so it masks with the name. */
function habitFrequencyHtml(habit, masked) {
  if (masked && habit.frequency_rule && !isStructuredRule(habit.frequency_rule)) return privacyMaskHtml();
  return esc(formatFrequency(habit.frequency_rule));
}

// Backward-compat: accepts name or ID. Used by welcome.js for habit category colors.
function getHabitCategoryColor(nameOrId) {
  if (_habitCatMap.has(nameOrId)) return _habitCatMap.get(nameOrId).color || GENERAL_CATEGORY_COLOR;
  const byName = _habitCatByName.get(nameOrId);
  if (byName) return byName.color || GENERAL_CATEGORY_COLOR;
  return GENERAL_CATEGORY_COLOR;
}
async function openEditHabitCategoryModal(catId) {
  const cat = _habitCatMap.get(catId);
  if (!cat) return;
  // Editing is explicit intent: the modal shows the real name, and
  // the reveal keeps the card behind it honest. No re-render — the
  // modal is about to cover the view.
  if (!await revealPrivacy(privacyKey('habit_categories', catId), { rerender: false, masked: isMasked(habitNodePrivacyChain(catId)) })) return;
  const modal = document.getElementById('editHabitCategoryModal');
  modal.innerHTML = editHabitCategoryModalHTML();
  document.getElementById('editHabitCatOldName').value = catId; // store ID, not name
  document.getElementById('editHabitCatName').value = cat.name;
  document.getElementById('editHabitCatShortname').value = cat.shortname || '';
  document.getElementById('editHabitCatColor').value = cat.color || GENERAL_CATEGORY_COLOR;
  populateHabitParentSelect(cat);
  modal.classList.add('visible');
  setTimeout(() => document.getElementById('editHabitCatName').focus(), 50);
}

function closeEditHabitCategoryModal() {
  { const m = document.getElementById('editHabitCategoryModal'); m.classList.remove('visible'); m.innerHTML = ''; } // no revealed name left in hidden DOM; the opener rebuilds it
}

async function saveEditHabitCategory() {
  const catId = document.getElementById('editHabitCatOldName').value;
  const cat = _habitCatMap.get(catId);
  if (!cat) return;
  const rawName = document.getElementById('editHabitCatName').value.trim();
  const shortname = document.getElementById('editHabitCatShortname').value.trim();
  const color = document.getElementById('editHabitCatColor').value;

  // Parent picker chooses the parent; a typed path overrides it.
  let targetName = rawName;
  let targetParentId = document.getElementById('editHabitCatParent')?.value || null;
  if (!cat.is_protected && rawName.includes('>')) {
    const segments = parseSectionPath(rawName);
    if (!segments.length) { showToast(t('toast.name_required'), 'error'); return; }
    targetName = segments[segments.length - 1];
    try {
      targetParentId = await ensureHabitSectionChain(segments.slice(0, -1), null, catId);
    } catch (e) {
      // A cycle is a validation error (same toast as before); anything
      // else is a failed conversion write and must say so.
      if (e?.message === 'section-cycle') showToast(t('toast.name_required'), 'error');
      else showToast(t('toast.update_failed') + ': ' + (e?.message || e), 'error');
      return;
    }
  }
  if (!targetName && !cat.is_protected) { showToast(t('toast.name_required'), 'error'); return; }
  if (cat.is_protected) targetParentId = null;
  if (!cat.is_protected && siblingNameTaken([..._habitCatMap.values()], targetParentId, targetName, catId)) {
    showToast(t('toast.category_exists_at_level', targetName), 'error');
    return;
  }

  const oldShortname = cat.shortname;
  const oldName = cat.name;
  const isSection = isSectionRow(cat);
  const updates = { shortname: shortname || null, color, parent_id: targetParentId };
  if (!cat.is_protected) updates.name = targetName;
  if (targetParentId !== (cat.parent_id || null)) updates.sort_order = nextHabitSortOrder(targetParentId);
  // Checked write (like saveEditList): a failed rename must report
  // failure — modal stays open, no reload, no calendar resync, no
  // success toast — instead of silently keeping the old row.
  const { error } = await state.db.from('habit_categories').update(updates).eq('id', catId);
  if (error) { showToast(t('toast.update_failed') + ': ' + error.message, 'error'); return; }
  await loadHabitCategories();

  // Calendar: bucket labels appear in event summaries; sections never
  // do — a section rename/move must not resync the calendar.
  if (!isSection && (updates.shortname !== oldShortname || updates.name !== oldName)) {
    window.markCategoryRenamed?.('habit_categories');
  }

  closeEditHabitCategoryModal();
  renderHabits();
  showToast(t('toast.updated'), 'success');
}


// ===================================================================
// NEXT_DUE — structured rules computed client-side, custom rules by heartbeat
// ===================================================================
// Structured frequency_rule formats live in js/frequency-rule.js (single
// source of truth, re-exported below); local helpers follow.

import { STRUCTURED_PREFIXES, DOW_KEYS, DOW_JS, isStructuredRule, normalizeFrequencyRule, computeNextDue, localDateStr } from './frequency-rule.js';
import { parseLocalDate, isHabitSnoozed, toDateStr, planAutoRoll, nextSaturdayStr, habitDueStatus as habitDueStatusFor } from './calendar-pure.js';
// (re-exported in the export list at the bottom of this file)

function formatFrequency(rule) {
  if (!rule) return '';
  if (!isStructuredRule(rule)) return rule; // legacy free-text: show as-is

  if (rule.startsWith('every_N_days:')) {
    const n = parseInt(rule.split(':')[1], 10);
    if (n === 1) return t('habits.freq_display_daily');
    return t('habits.freq_display_every_n_days', n);
  }

  if (rule.startsWith('every_N_weeks:')) {
    const parts = rule.split(':');
    const n = parseInt(parts[1], 10);
    const daysStr = parts[2] || '';
    if (!daysStr) {
      if (n === 1) return t('habits.freq_display_every_week');
      return t('habits.freq_display_every_n_weeks_no_days', n);
    }
    const days = daysStr.split(',');
    const dayLabels = days.map(d => t('habits.day_' + d.toLowerCase()));
    if (n === 1) return t('habits.freq_display_weekly', dayLabels.join(', '));
    return t('habits.freq_display_every_n_weeks', n, dayLabels.join(', '));
  }

  if (rule.startsWith('every_N_months:')) {
    const parts = rule.split(':');
    const n = parseInt(parts[1], 10);
    // Day-of-month mode
    if (!isNaN(parseInt(parts[2], 10))) {
      const dom = parseInt(parts[2], 10);
      if (n === 1) return t('habits.freq_display_monthly', ordinalSuffix(dom));
      return t('habits.freq_display_every_n_months', n, ordinalSuffix(dom));
    }
    // Weekday mode
    if (parts[2] === 'first' || parts[2] === 'last') {
      const pos = t('habits.freq_' + parts[2]);
      const days = (parts[3] || '').split(',');
      const dayLabels = days.map(d => t('habits.day_' + d.toLowerCase()));
      if (n === 1) return t('habits.freq_display_monthly_weekday', pos, dayLabels.join(', '));
      return t('habits.freq_display_every_n_months_weekday', n, pos, dayLabels.join(', '));
    }
    return rule;
  }

  if (rule.startsWith('yearly:')) {
    const mmdd = rule.split(':')[1];
    const [mm, dd] = mmdd.split('-').map(Number);
    const d = new Date(2000, mm - 1, dd);
    return t('habits.freq_display_yearly', d.toLocaleDateString(getLang(), { month: 'long', day: 'numeric' }));
  }

  return rule;
}

function ordinalSuffix(n) {
  if (!n) return '';
  const lang = getLang();
  if (lang === 'fr') return n === 1 ? '1er' : String(n);
  if (lang === 'es') return n === 1 ? '1.º' : String(n) + '.º';
  const s = ['th','st','nd','rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function normalizeHabitNextDue(value) {
  return value ? String(value).slice(0, 10) : null;
}

// A habit finishes when its recomputed next due date falls strictly past
// its end date (an occurrence exactly ON the end date is still due).
// Pure date-string comparison — both values are local YYYY-MM-DD.
function habitFinishedFor(computedNextDue, endDate) {
  return !!(computedNextDue && endDate && computedNextDue > endDate);
}

async function updateHabitNextDue(habitId, frequencyRule, lastDoneDate, { earlyGuard = true, endDate, out } = {}) {
  const structured = isStructuredRule(frequencyRule);
  let nextDue = structured
    ? normalizeHabitNextDue(computeNextDue(frequencyRule, lastDoneDate))
    : null;
  const habit = state.allHabits.find(h => String(h.id) === String(habitId));
  const currentNextDue = normalizeHabitNextDue(habit?.next_due);

  // Manual edits (earlyGuard: false) recompute honestly from the asserted
  // last-done date — no min(), no skip. next_due is always f(rule,
  // last_done): a backdate can move it earlier (even overdue), and asserting
  // a recent completion moves it forward. There is no double-advance: edits
  // rewrite the latest completion, they never append one.
  if (earlyGuard) {
    if (nextDue && currentNextDue && nextDue <= currentNextDue) {
      nextDue = normalizeHabitNextDue(computeNextDue(frequencyRule, currentNextDue));
    }
  }

  // End date: a structured habit whose recomputed next due falls strictly
  // past its end date is finished — next_due is cleared and is_finished set,
  // here at the single recompute choke point so completion, creation and
  // every edit path agree. Extending or clearing the end date revives the
  // habit (the recompute then lands on or before it). Free-text rules keep
  // their previous finished state: their next due is resolved externally,
  // so the app cannot decide they are finished. `endDate` overrides the
  // stored value when the caller is changing it in the same save; `out`,
  // when given, receives the outcome so shared chains can publish it from
  // this recompute, never from a captured habit object.
  const effEndDate = normalizeHabitNextDue(endDate !== undefined ? endDate : habit?.end_date);
  const isFinished = structured ? habitFinishedFor(nextDue, effEndDate) : !!habit?.is_finished;
  if (isFinished) nextDue = null;
  if (out) out.isFinished = isFinished;

  if (habit && currentNextDue === nextDue && !!habit.is_finished === isFinished) return nextDue;

  const { error } = await state.db.from('habits').update({ next_due: nextDue, is_finished: isFinished ? 1 : 0 }).eq('id', habitId);
  if (error) {
    console.warn(nextDue ? 'Failed to update next_due:' : 'Failed to clear next_due:', error.message);
    return nextDue;
  }
  if (habit) habit.next_due = nextDue;
  if (habit) habit.is_finished = isFinished ? 1 : 0;
  return nextDue;
}

async function clearHabitNextDue(habitId) {
  await updateHabitNextDue(habitId, '', null);
}

// ===================================================================
// FREQUENCY PICKER — shared UI builder for add/edit/inline
// ===================================================================
const FREQ_TYPES = [
  'every_N_days', 'every_N_weeks', 'every_N_months', 'yearly', 'custom'
];

function buildFrequencyPicker(container, currentRule) {
  container.innerHTML = '';
  container.className = (container.className.replace(/\bfreq-picker\b/, '') + ' freq-picker').trim();

  // Normalize legacy rules before parsing
  const rule = normalizeFrequencyRule(currentRule);

  // Detect current type from rule (default to 'every_N_weeks' for new habits)
  let currentType = rule ? 'custom' : 'every_N_weeks';
  let parsed = {};
  if (rule) {
    if (rule.startsWith('every_N_days:')) { currentType = 'every_N_days'; parsed.n = rule.split(':')[1]; }
    else if (rule.startsWith('every_N_weeks:')) { currentType = 'every_N_weeks'; const p = rule.split(':'); parsed.n = p[1]; parsed.days = p[2] ? p[2].split(',') : []; }
    else if (rule.startsWith('every_N_months:')) {
      currentType = 'every_N_months';
      const p = rule.split(':');
      parsed.n = p[1];
      if (p[2] === 'first' || p[2] === 'last') {
        parsed.monthMode = 'weekday'; parsed.position = p[2]; parsed.days = p[3] ? p[3].split(',') : [];
      } else {
        parsed.monthMode = 'dom'; parsed.dom = p[2] || '1';
      }
    }
    else if (rule.startsWith('yearly:')) { currentType = 'yearly'; parsed.mmdd = rule.split(':')[1]; }
    else { currentType = 'custom'; parsed.text = rule; }
  }

  // Type selector
  const sel = document.createElement('select');
  sel.className = 'inline-edit-input freq-type-select';
  FREQ_TYPES.forEach(ft => {
    // Hide 'custom' (free-text) for new habits; only show it for existing habits that already use it
    if (ft === 'custom' && currentType !== 'custom') return;
    const opt = document.createElement('option');
    opt.value = ft;
    opt.textContent = t('habits.freq_' + ft.toLowerCase());
    if (ft === currentType) opt.selected = true;
    sel.appendChild(opt);
  });
  container.appendChild(sel);

  // Options container
  const opts = document.createElement('div');
  opts.className = 'freq-options';
  container.appendChild(opts);

  function renderOptions() {
    opts.innerHTML = '';
    const type = sel.value;

    if (type === 'every_N_days') {
      const row = document.createElement('div'); row.className = 'freq-n-row';
      const label = document.createElement('span'); label.className = 'freq-option-label'; label.textContent = t('habits.freq_every');
      const inp = document.createElement('input');
      inp.type = 'number'; inp.min = '1'; inp.max = '365'; inp.className = 'inline-edit-input freq-n-input';
      inp.value = parsed.n || '1';
      inp.dataset.freqField = 'n';
      const unit = document.createElement('span'); unit.className = 'freq-option-label'; unit.textContent = t('habits.freq_n_days_label');
      row.appendChild(label); row.appendChild(inp); row.appendChild(unit);
      opts.appendChild(row);
    }

    if (type === 'every_N_weeks') {
      const row = document.createElement('div'); row.className = 'freq-n-row';
      const label = document.createElement('span'); label.className = 'freq-option-label'; label.textContent = t('habits.freq_every');
      const inp = document.createElement('input');
      inp.type = 'number'; inp.min = '1'; inp.max = '52'; inp.className = 'inline-edit-input freq-n-input';
      inp.value = parsed.n || '1';
      inp.dataset.freqField = 'n';
      const unit = document.createElement('span'); unit.className = 'freq-option-label'; unit.textContent = t('habits.freq_n_weeks_label');
      row.appendChild(label); row.appendChild(inp); row.appendChild(unit);
      opts.appendChild(row);
      // Optional weekday bar
      const dayBar = document.createElement('div'); dayBar.className = 'freq-day-bar';
      DOW_KEYS.forEach(d => {
        const btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'freq-day-btn';
        btn.textContent = t('habits.day_' + d.toLowerCase());
        btn.dataset.day = d;
        if (parsed.days && parsed.days.includes(d)) btn.classList.add('active');
        btn.addEventListener('click', () => btn.classList.toggle('active'));
        dayBar.appendChild(btn);
      });
      opts.appendChild(dayBar);
    }

    if (type === 'every_N_months') {
      const row = document.createElement('div'); row.className = 'freq-n-row';
      const label = document.createElement('span'); label.className = 'freq-option-label'; label.textContent = t('habits.freq_every');
      const inp = document.createElement('input');
      inp.type = 'number'; inp.min = '1'; inp.max = '12'; inp.className = 'inline-edit-input freq-n-input';
      inp.value = parsed.n || '1';
      inp.dataset.freqField = 'n';
      const unit = document.createElement('span'); unit.className = 'freq-option-label'; unit.textContent = t('habits.freq_n_months_label');
      row.appendChild(label); row.appendChild(inp); row.appendChild(unit);
      opts.appendChild(row);

      // Mode toggle row: day-of-month vs weekday
      const modeRow = document.createElement('div'); modeRow.className = 'freq-n-row';
      const onLabel = document.createElement('span'); onLabel.className = 'freq-option-label'; onLabel.textContent = t('habits.freq_on');
      const modeSel = document.createElement('select'); modeSel.className = 'inline-edit-input freq-mode-select';
      modeSel.dataset.freqField = 'monthMode';
      [{ v: 'dom', l: t('habits.freq_mode_dom') }, { v: 'weekday', l: t('habits.freq_mode_weekday') }].forEach(m => {
        const opt = document.createElement('option'); opt.value = m.v; opt.textContent = m.l;
        if (m.v === (parsed.monthMode || 'dom')) opt.selected = true;
        modeSel.appendChild(opt);
      });
      modeRow.appendChild(onLabel); modeRow.appendChild(modeSel);
      opts.appendChild(modeRow);

      const subOpts = document.createElement('div'); subOpts.className = 'freq-month-sub-options';
      opts.appendChild(subOpts);

      function renderMonthSub() {
        subOpts.innerHTML = '';
        const mode = modeSel.value;
        if (mode === 'dom') {
          const domRow = document.createElement('div'); domRow.className = 'freq-n-row';
          const domSel = document.createElement('select'); domSel.className = 'inline-edit-input freq-dom-select';
          domSel.dataset.freqField = 'dom';
          for (let i = 1; i <= 31; i++) {
            const opt = document.createElement('option'); opt.value = i; opt.textContent = ordinalSuffix(i);
            if (String(i) === String(parsed.dom || '1')) opt.selected = true;
            domSel.appendChild(opt);
          }
          domRow.appendChild(domSel);
          subOpts.appendChild(domRow);
        } else {
          // Weekday mode: position + multi-day bar
          const posRow = document.createElement('div'); posRow.className = 'freq-n-row';
          const posSel = document.createElement('select'); posSel.className = 'inline-edit-input freq-pos-select';
          posSel.dataset.freqField = 'position';
          ['first', 'last'].forEach(p => {
            const opt = document.createElement('option'); opt.value = p; opt.textContent = t('habits.freq_' + p);
            if (p === (parsed.position || 'first')) opt.selected = true;
            posSel.appendChild(opt);
          });
          posRow.appendChild(posSel);
          subOpts.appendChild(posRow);
          const dayBar = document.createElement('div'); dayBar.className = 'freq-day-bar';
          DOW_KEYS.forEach(d => {
            const btn = document.createElement('button');
            btn.type = 'button'; btn.className = 'freq-day-btn';
            btn.textContent = t('habits.day_' + d.toLowerCase());
            btn.dataset.day = d;
            if (parsed.days && parsed.days.includes(d)) btn.classList.add('active');
            btn.addEventListener('click', () => btn.classList.toggle('active'));
            dayBar.appendChild(btn);
          });
          subOpts.appendChild(dayBar);
        }
      }
      modeSel.addEventListener('change', () => { parsed.monthMode = modeSel.value; renderMonthSub(); });
      renderMonthSub();
    }

    if (type === 'yearly') {
      const row = document.createElement('div'); row.className = 'freq-n-row';
      const mSel = document.createElement('select'); mSel.className = 'inline-edit-input freq-month-select';
      mSel.dataset.freqField = 'month';
      for (let i = 1; i <= 12; i++) {
        const opt = document.createElement('option'); opt.value = String(i).padStart(2, '0');
        opt.textContent = new Date(2000, i - 1, 1).toLocaleString(getLang(), { month: 'long' });
        const curM = parsed.mmdd ? parsed.mmdd.split('-')[0] : '01';
        if (String(i).padStart(2, '0') === curM) opt.selected = true;
        mSel.appendChild(opt);
      }
      row.appendChild(mSel);

      const dSel = document.createElement('select'); dSel.className = 'inline-edit-input freq-dom-select';
      dSel.dataset.freqField = 'yearday';
      for (let i = 1; i <= 31; i++) {
        const opt = document.createElement('option'); opt.value = String(i).padStart(2, '0'); opt.textContent = String(i);
        const curD = parsed.mmdd ? parsed.mmdd.split('-')[1] : '01';
        if (String(i).padStart(2, '0') === curD) opt.selected = true;
        dSel.appendChild(opt);
      }
      row.appendChild(dSel);
      opts.appendChild(row);
    }

    if (type === 'custom') {
      const inp = document.createElement('input');
      inp.type = 'text'; inp.className = 'inline-edit-input freq-custom-input';
      inp.value = parsed.text || '';
      inp.dataset.freqField = 'text';
      inp.placeholder = 'e.g. "every other weekend"';
      inp.maxLength = 300;
      opts.appendChild(inp);
    }
  }

  sel.addEventListener('change', () => { parsed = {}; renderOptions(); });
  renderOptions();
  return container;
}

function getFrequencyFromPicker(container) {
  const sel = container.querySelector('.freq-type-select');
  if (!sel) return container.querySelector('input')?.value?.trim() || '';
  const type = sel.value;
  const opts = container.querySelector('.freq-options');

  if (type === 'every_N_days') {
    const n = opts.querySelector('[data-freq-field="n"]')?.value || '1';
    return 'every_N_days:' + n;
  }

  if (type === 'every_N_weeks') {
    const n = opts.querySelector('[data-freq-field="n"]')?.value || '1';
    const days = Array.from(opts.querySelectorAll('.freq-day-btn.active')).map(b => b.dataset.day);
    return days.length ? 'every_N_weeks:' + n + ':' + days.join(',') : 'every_N_weeks:' + n;
  }

  if (type === 'every_N_months') {
    const n = opts.querySelector('[data-freq-field="n"]')?.value || '1';
    const mode = opts.querySelector('[data-freq-field="monthMode"]')?.value || 'dom';
    if (mode === 'dom') {
      const dom = opts.querySelector('[data-freq-field="dom"]')?.value || '1';
      return 'every_N_months:' + n + ':' + dom;
    }
    // weekday mode
    const pos = opts.querySelector('[data-freq-field="position"]')?.value || 'first';
    const days = Array.from(opts.querySelectorAll('.freq-month-sub-options .freq-day-btn.active')).map(b => b.dataset.day);
    return days.length ? 'every_N_months:' + n + ':' + pos + ':' + days.join(',') : '';
  }

  if (type === 'yearly') {
    const m = opts.querySelector('[data-freq-field="month"]')?.value || '01';
    const d = opts.querySelector('[data-freq-field="yearday"]')?.value || '01';
    return 'yearly:' + m + '-' + d;
  }

  if (type === 'custom') {
    return opts.querySelector('[data-freq-field="text"]')?.value?.trim() || '';
  }

  return '';
}

// getHabitCategories / saveHabitCategories / syncHabitCategoriesFromData — removed (now DB table-based via loadHabitCategories)

// Rate-limited through the one refresh gate (js/refresh-cooldown.js):
// a request inside the cooldown, or behind a run in flight, is
// delayed into a single trailing refresh, never skipped, and a
// forced one (a row just written) reads now. loadHabits returns false
// when it read nothing, so no cooldown starts over a failed load.
const refreshHabits = createRefreshGate(loadHabits, { held: interactionInProgress });

async function loadHabits() {
  if (!state.db.connected) return false;
  await loadHabitCategories();
  let habits;
  try {
    habits = await fetchAll(() => state.db.from('habits').select('*').order('created_at', { ascending: true }));
  } catch (chErr) {
    if (chErr.code === '42P01' || chErr.message?.includes('does not exist')) return false;
    showToast(t('toast.failed_to_load'), 'error');
    return false;
  }
  state.allHabits = habits || [];
  // Normalize any legacy frequency_rule formats
  for (const h of state.allHabits) {
    if (h.frequency_rule) h.frequency_rule = normalizeFrequencyRule(h.frequency_rule);
    h.attachments = normalizeAttachments(h.attachments);
  }

  try {
    state.allHabitCompletions = await fetchAll(() => state.db.from('habit_completions').select('*').order('completed_at', { ascending: false }));
  } catch (compErr) { /* leave existing completions as-is */ }

  // Enrich shared habit pointers with live data from Drive
  if (state.sharing) {
    const sharedHabits = state.sharing.getAllSharedHabits();
    const sharedById = new Map(sharedHabits.map(h => [h.id, h]));

    for (const habit of state.allHabits) {
      if (!habit.shared_id) continue;
      const sh = sharedById.get(habit.shared_id);
      if (sh) {
        // Enrich pointer with Drive data (keep local category for deck placement)
        habit.name = sh.name;
        habit.frequency_rule = sh.frequency_rule || '';
        habit.is_draft = 0;
        // The pointer row's stored end fields, captured before the mirror
        // below overwrites them — the row sync further down compares the
        // shared values against these, not against the mirrored ones.
        habit._rowEndDate = habit.end_date || null;
        habit._rowFinished = habit.is_finished ? 1 : 0;
        habit._rowSnoozedUntil = habit.snoozed_until || null;
        habit._rowAuto = habit.is_auto ? 1 : 0;
        habit.end_date = sh.end_date || null;
        habit.is_finished = sh.is_finished ? 1 : 0;
        habit.snoozed_until = sh.snoozed_until || null;
        habit.is_auto = sh.is_auto ? 1 : 0;
        habit.attachments = normalizeAttachments(sh.attachments);
        habit._shared = sh; // keep reference for completions/metadata
        // Inject shared completions into allHabitCompletions
        if (sh.completions?.length) {
          for (const c of sh.completions) {
            // Avoid duplicates (use shared habit id + completed_at as key)
            const exists = state.allHabitCompletions.some(
              lc => lc.habit_id === habit.id && (lc.id === c.id || lc.completed_at === c.completed_at)
            );
            if (!exists) {
              state.allHabitCompletions.push({
                id: c.id,
                habit_id: habit.id,
                completed_at: c.completed_at,
                completed_by: c.completed_by || '',
                note: null,
                is_auto: c.auto ? 1 : 0,
                _shared: true,
              });
            }
          }
          // Re-sort after injection
          state.allHabitCompletions.sort((a, b) => b.completed_at.localeCompare(a.completed_at));
        }
        // Read next_due from shared storage — no local recomputation — unless
        // we have a next_due publish in flight for this habit: shared storage
        // is then stale by construction and the local row (just recomputed)
        // is newer. end_date / is_finished mirror from shared storage in the
        // same write (they only change alongside a next_due publish).
        const sharedNextDue = sh.next_due != null ? normalizeHabitNextDue(sh.next_due) : null;
        const sharedFinished = sh.is_finished ? 1 : 0;
        const sharedEndDate = sh.end_date || null;
        const sharedSnoozedUntil = sh.snoozed_until || null;
        // One-directional heal (see healedSharedNextDue): a provably stale
        // stored next_due is republished at the naive recompute and rendered
        // immediately. A publish already in flight wins as-is, and the
        // republish fires only while the local row doesn't already hold the
        // healed value, so a no-op adapter can't make it loop.
        let effectiveNextDue = sharedNextDue;
        if (!_pendingSharedNextDue.has(habit.shared_id)) {
          const healed = healedSharedNextDue(sh);
          if (healed) {
            effectiveNextDue = healed;
            if (normalizeHabitNextDue(habit.next_due) !== healed) {
              Promise.resolve()
                .then(() => state.sharing.updateSharedHabit(habit.shared_group_id, habit.shared_id, { next_due: healed }))
                .catch(e => console.warn('Failed to heal shared habit next_due:', e));
            }
          }
        }
        if ((effectiveNextDue !== normalizeHabitNextDue(habit.next_due)
             || sharedFinished !== habit._rowFinished
             || sharedEndDate !== habit._rowEndDate)
            && !_pendingSharedNextDue.has(habit.shared_id)) {
          const { error } = await state.db.from('habits').update({ next_due: effectiveNextDue, is_finished: sharedFinished, end_date: sharedEndDate }).eq('id', habit.id);
          if (!error) { habit.next_due = effectiveNextDue; habit.is_finished = sharedFinished; habit.end_date = sharedEndDate; }
        }
        // Snooze is group-wide but changes independently of next_due
        // publishes, so it syncs to the pointer row on its own comparison.
        if (sharedSnoozedUntil !== habit._rowSnoozedUntil) {
          const { error } = await state.db.from('habits').update({ snoozed_until: sharedSnoozedUntil }).eq('id', habit.id);
          if (!error) habit.snoozed_until = sharedSnoozedUntil;
        }
        // Same for is_auto: it changes via the edit modal, independently
        // of next_due publishes.
        const sharedAuto = sh.is_auto ? 1 : 0;
        if (sharedAuto !== habit._rowAuto) {
          const { error } = await state.db.from('habits').update({ is_auto: sharedAuto }).eq('id', habit.id);
          if (!error) habit.is_auto = sharedAuto;
        }
      }
    }

    // Precompute which shared habits the current user created
    _myCreatedSharedHabitIds.clear();
    if (typeof state.sharing.getCurrentMember === 'function') {
      const groupIds = new Set(state.allHabits.filter(h => h.shared_group_id).map(h => h.shared_group_id));
      const memberIdPerGroup = new Map();
      const gidArr = [...groupIds];
      const members = await Promise.all(gidArr.map(gid => Promise.resolve(state.sharing.getCurrentMember(gid))));
      gidArr.forEach((gid, i) => { if (members[i]?.member_id) memberIdPerGroup.set(gid, members[i].member_id); });
      for (const habit of state.allHabits) {
        if (!habit._shared || !habit.shared_group_id) continue;
        const myId = memberIdPerGroup.get(habit.shared_group_id);
        if (myId && habit._shared.created_by === myId) _myCreatedSharedHabitIds.add(habit.shared_id);
      }
    }

    // Drop shared pointers whose remote data couldn't be resolved
    state.allHabits = state.allHabits.filter(h => !h.shared_id || h._shared);
  }

  // Automatic habits validate themselves: record any missed occurrences
  // and step next_due forward before anything renders.
  await rollAutoHabits();

  // Categories already loaded via loadHabitCategories() above
  if (state.currentView === 'habits') {
    renderHabits();
  }
  document.dispatchEvent(new CustomEvent('habits-changed'));
}

// ── Automatic habits: validate missed occurrences ──
// For each automatic habit whose stored next_due has fallen behind today,
// record one automatic completion per missed occurrence and step next_due
// to the first occurrence on/after today (planAutoRoll also applies the
// end-date finish rule, so an automatic habit with an end date finishes
// itself after its final occurrence). Today's occurrence is NOT
// pre-validated. Actively snoozed habits are left alone; on wake the roll
// catches up. Re-entrancy: a shared roll stages adapter mutations whose
// events can trigger a nested refresh — the guard set keeps the nested
// roll out, and the outer roll's writes are the final word.
const _rollingAutoHabits = new Set();
async function rollAutoHabits() {
  const todayStr = habitTodayStr();
  for (const habit of state.allHabits) {
    if (!isAutoHabit(habit) || habit.is_finished) continue;
    if (isHabitSnoozed(habit, todayStr)) continue;
    if (_rollingAutoHabits.has(habit.id)) continue;
    const plan = planAutoRoll(habit, todayStr, (r, lastDone) => computeNextDue(r, lastDone));
    if (!plan) continue;
    _rollingAutoHabits.add(habit.id);
    try {
      const autoComps = plan.missed.map(dstr => ({
        id: crypto.randomUUID(),
        completed_at: habitDateInputToIso(dstr),
        completed_by: '',
        auto: 1,
      }));
      if (habit.shared_id && habit.shared_group_id && state.sharing) {
        for (let i = 0; i < autoComps.length; i++) {
          const isLast = i === autoComps.length - 1;
          await state.sharing.addSharedHabitCompletion(
            habit.shared_group_id, habit.shared_id, autoComps[i],
            isLast ? { next_due: plan.nextDue, is_finished: plan.finished ? 1 : 0 } : {});
        }
        if (autoComps.length === 0) {
          // Finish-only roll: the stored next_due is already past the end
          // date, with no occurrence left to validate.
          await state.sharing.updateSharedHabit(habit.shared_group_id, habit.shared_id,
            { next_due: plan.nextDue, is_finished: plan.finished ? 1 : 0 });
        }
        const { error } = await state.db.from('habits')
          .update({ next_due: plan.nextDue, is_finished: plan.finished ? 1 : 0 }).eq('id', habit.id);
        if (error) throw error;
        for (const c of autoComps) {
          state.allHabitCompletions.push({ id: c.id, habit_id: habit.id, completed_at: c.completed_at, completed_by: '', note: null, is_auto: 1, _shared: true });
        }
      } else {
        if (autoComps.length > 0) {
          const rows = autoComps.map(c => ({ id: c.id, habit_id: habit.id, completed_at: c.completed_at, is_auto: 1 }));
          const { error } = await state.db.from('habit_completions').insert(rows);
          if (error) throw error;
          for (const r of rows) state.allHabitCompletions.push({ ...r, completed_by: '' });
        }
        const { error } = await state.db.from('habits')
          .update({ next_due: plan.nextDue, is_finished: plan.finished ? 1 : 0 }).eq('id', habit.id);
        if (error) throw error;
      }
      if (autoComps.length > 0) {
        state.allHabitCompletions.sort((a, b) => String(b.completed_at).localeCompare(String(a.completed_at)));
      }
      habit.next_due = plan.nextDue;
      habit.is_finished = plan.finished ? 1 : 0;
    } catch (e) {
      console.warn('Auto-validation roll failed for habit', habit.id, e);
    } finally {
      _rollingAutoHabits.delete(habit.id);
    }
  }
}

function getHabitLastDone(habitId) {
  const comp = state.allHabitCompletions.find(c => c.habit_id === habitId);
  return comp ? new Date(comp.completed_at) : null;
}

function getHabitCompletionCount(habitId) {
  return state.allHabitCompletions.filter(c => c.habit_id === habitId).length;
}

function getHabitCompletions(habitId) {
  return state.allHabitCompletions.filter(c => c.habit_id === habitId);
}

function habitDateInputToIso(value) {
  return new Date(value + 'T12:00:00').toISOString();
}

function sortHabitCompletionList(completions) {
  return [...(completions || [])].sort((a, b) =>
    String(a.completed_at || '').localeCompare(String(b.completed_at || ''))
  );
}

function latestHabitCompletion(completions) {
  const sorted = sortHabitCompletionList(completions);
  return sorted[sorted.length - 1] || null;
}

// One-directional heal for a shared habit's stored next_due. Every publish
// path sets at least computeNextDue(rule, latest completion) — the Done
// path's early-completion guard only ever steps FURTHER forward — so a
// stored value behind that recompute is provably stale (e.g. stamped from
// the wrong completion by an older build) and the recompute is the value
// to republish. A stored value at or ahead of the recompute is plausible
// and returned as null (leave it). Finished habits, free-text rules, a
// missing stored date and recomputes that would finish the habit are all
// left alone — the heal only ever moves a date forward to the naive value.
function healedSharedNextDue(sh) {
  if (!sh || sh.is_finished) return null;
  if (!isStructuredRule(sh.frequency_rule)) return null;
  const stored = normalizeHabitNextDue(sh.next_due);
  if (!stored) return null;
  const latest = latestHabitCompletion(sh.completions);
  if (!latest) return null;
  const naive = normalizeHabitNextDue(computeNextDue(sh.frequency_rule, latest.completed_at));
  if (!naive || naive <= stored) return null;
  if (habitFinishedFor(naive, sh.end_date || null)) return null;
  return naive;
}

function getLatestLocalHabitCompletion(habitId) {
  return latestHabitCompletion(getHabitCompletions(habitId));
}

function getSharedHabitForLocalHabit(habit) {
  if (!habit?.shared_id || !state.sharing) return null;
  return state.sharing.getAllSharedHabits().find(h => h.id === habit.shared_id) || null;
}

async function getSharedHabitCompletionActor(groupId) {
  if (typeof state.sharing?.getCurrentMemberId === 'function') {
    const memberId = await state.sharing.getCurrentMemberId(groupId);
    if (memberId) return memberId;
  }
  if (typeof state.sharing?.getCurrentMember === 'function') {
    const member = await state.sharing.getCurrentMember(groupId);
    if (member?.member_id) return member.member_id;
  }
  return '';
}

// Pure decision logic for editing last-done: returns which completions to
// keep, which to delete, and whether an insert or update is needed.
function planLastDoneEdit(completions, newIso) {
  const sorted = sortHabitCompletionList(completions.map(c => ({ ...c })));
  if (!newIso) {
    // null → clear the latest
    const latest = sorted[sorted.length - 1] || null;
    return { kept: latest ? sorted.slice(0, -1) : [...sorted], toDelete: latest ? [latest] : [], updateId: null, needsInsert: false };
  }
  const newDateStr = localDateStr(new Date(newIso));
  const kept = [];
  const toDelete = [];
  for (const c of sorted) {
    if (localDateStr(new Date(c.completed_at)) > newDateStr) toDelete.push(c);
    else kept.push(c);
  }
  const hasExact = kept.some(c => localDateStr(new Date(c.completed_at)) === newDateStr);
  if (hasExact) return { kept, toDelete, updateId: null, needsInsert: false };
  // No completion on the target date — reuse the latest kept, or insert
  const latestKept = kept[kept.length - 1] || null;
  return { kept, toDelete, updateId: latestKept?.id || null, needsInsert: !latestKept };
}

// Preview the latest completion ISO a last-done edit would produce, without
// staging anything. Mirrors setSharedHabitLastDone's apply logic so a local
// next_due recompute can run BEFORE the shared uploads (immediate UI).
function previewLastDoneLatest(completions, newIso) {
  const plan = planLastDoneEdit(completions, newIso);
  const result = [...plan.kept];
  if (newIso) {
    if (plan.updateId) {
      const c = result.find(c => c.id === plan.updateId);
      if (c) c.completed_at = newIso;
    } else if (plan.needsInsert) {
      result.push({ completed_at: newIso });
    }
  }
  return latestHabitCompletion(result)?.completed_at || null;
}

async function computeSharedLastDoneCompletions(habit, newIso) {
  const sh = getSharedHabitForLocalHabit(habit);
  if (!sh) throw new Error('Shared habit not found');

  const completions = sortHabitCompletionList(sh.completions).map(c => ({ ...c }));
  const plan = planLastDoneEdit(completions, newIso);

  // Apply: remove deleted, update or insert as needed
  const result = [...plan.kept];
  if (newIso) {
    if (plan.updateId) {
      const c = result.find(c => c.id === plan.updateId);
      if (c) c.completed_at = newIso;
    } else if (plan.needsInsert) {
      result.push({
        id: crypto.randomUUID(),
        completed_at: newIso,
        completed_by: await getSharedHabitCompletionActor(habit.shared_group_id),
      });
    }
  }

  return sortHabitCompletionList(result);
}

async function setSharedHabitLastDone(habit, newIso, opts = {}) {
  const nextCompletions = await computeSharedLastDoneCompletions(habit, newIso);
  // Fold an optional next_due into the same staged mutation (one upload).
  const changes = { completions: nextCompletions };
  if (opts.next_due !== undefined) changes.next_due = opts.next_due;
  if (opts.is_finished !== undefined) changes.is_finished = opts.is_finished;
  await state.sharing.updateSharedHabit(habit.shared_group_id, habit.shared_id, changes, opts);
  return latestHabitCompletion(nextCompletions)?.completed_at || null;
}

async function setLocalHabitLastDone(habitId, newIso) {
  const allComps = getHabitCompletions(habitId).map(c => ({ ...c }));
  const plan = planLastDoneEdit(allComps, newIso);

  // Delete removed completions from DB
  for (const c of plan.toDelete) {
    const { error } = await state.db.from('habit_completions').delete().eq('id', c.id);
    if (error) throw new Error(error.message || 'Failed to delete completion');
  }

  if (newIso) {
    if (plan.updateId) {
      const { error } = await state.db.from('habit_completions').update({ completed_at: newIso }).eq('id', plan.updateId);
      if (error) throw new Error(error.message || 'Failed to update completion');
      const c = plan.kept.find(c => c.id === plan.updateId);
      if (c) c.completed_at = newIso;
    } else if (plan.needsInsert) {
      const { error } = await state.db.from('habit_completions').insert({ habit_id: habitId, completed_at: newIso });
      if (error) throw new Error(error.message || 'Failed to add completion');
      plan.kept.push({ id: crypto.randomUUID(), habit_id: habitId, completed_at: newIso });
    }
  }

  return latestHabitCompletion(plan.kept)?.completed_at || null;
}

// Local today as YYYY-MM-DD (date-only convention; never toISOString,
// which is UTC and shifts the day west of UTC).
export function habitTodayStr() {
  const n = new Date();
  return toDateStr(n.getFullYear(), n.getMonth(), n.getDate());
}

// An automatic habit validates itself on schedule: no Done, no snooze.
// Only structured rules can be stepped occurrence by occurrence, so a
// free-text rule is never automatic in effect, whatever the flag says.
export function isAutoHabit(habit) {
  return !!(habit && habit.is_auto && !habit.is_draft && isStructuredRule(habit.frequency_rule || ''));
}

// The thresholds live in calendar-pure.js, shared with the calendar
// day panel and the Group index; this binds them to the local today.
function habitDueStatus(habit) {
  return habitDueStatusFor(habit, habitTodayStr());
}

function formatHabitDue(habit) {
  if (isHabitSnoozed(habit, habitTodayStr())) {
    return `<span class="habit-due snoozed">${lucideIcon("moon",16)} ${t('habits.snoozed_until', parseLocalDate(habit.snoozed_until).toLocaleDateString(getLang(), { month: 'short', day: 'numeric', year: 'numeric' }))}</span>`;
  }
  if (!habit.next_due) return `<span class="habit-due no-date">${t('habits.awaiting_schedule')}</span>`;
  const due = parseLocalDate(habit.next_due);
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dueDay = new Date(due.getFullYear(), due.getMonth(), due.getDate());
  const diffDays = Math.round((dueDay - todayStart) / (1000 * 60 * 60 * 24));
  const status = habitDueStatus(habit);

  const dateStr = due.toLocaleDateString(getLang(), { month: 'short', day: 'numeric' });
  if (status === 'overdue') return `<span class="habit-due overdue">${lucideIcon('alert-triangle', 14)} ${t('habits.overdue')} (${dateStr}, ${t('habits.days_ago', Math.abs(diffDays))})</span>`;
  if (status === 'due-today') return `<span class="habit-due due-today">${lucideIcon("bell",16)} ${t('habits.due_today')}</span>`;
  if (status === 'due-tomorrow') return `<span class="habit-due due-today">${lucideIcon("calendar",16)} ${t('habits.tomorrow')} (${dateStr})</span>`;
  if (status === 'due-soon') return `<span class="habit-due due-soon">${lucideIcon("calendar",16)} ${dateStr} (${t('habits.in_days', diffDays)})</span>`;
  return `<span class="habit-due on-track">${lucideIcon("circle-check",16)} ${dateStr} (${t('habits.in_days', diffDays)})</span>`;
}

function getFilteredHabitsForCategory(catId) {
  let filtered = state.allHabits.filter(c => catIdForHabit(c) === catId);

  // Apply search filter. A masked habit answers nothing about
  // itself (name, attachment names; completion notes were never
  // searched), and a masked bucket's name matches nothing either; a
  // visible bucket name still brings its masked habits along as
  // placeholders, and a visible override inside a hidden bucket
  // stays findable by its own name.
  if (habitSearchQuery) {
    const q = habitSearchQuery.toLowerCase();
    const bucketNameMatches = !isMasked(habitNodePrivacyChain(catId))
      && getHabitCatDisplayName(catId).toLowerCase().includes(q);
    filtered = filtered.filter(c => bucketNameMatches || (!isMasked(habitPrivacyChain(c)) && (
      (c.name && c.name.toLowerCase().includes(q)) ||
      normalizeAttachments(c.attachments).some(a => (a.name || '').toLowerCase().includes(q))
    )));
  }

  if (habitFilter === 'overdue') filtered = filtered.filter(c => habitDueStatus(c) === 'overdue');
  else if (habitFilter === 'today') filtered = filtered.filter(c => ['overdue', 'due-today'].includes(habitDueStatus(c)));
  else if (habitFilter === 'tomorrow') filtered = filtered.filter(c => habitDueStatus(c) === 'due-tomorrow');

  const sortBy = document.getElementById('habitSortBy')?.value || 'due';
  if (sortBy === 'due') {
    filtered.sort((a, b) => {
      if (!a.next_due && !b.next_due) return 0;
      if (!a.next_due) return 1;
      if (!b.next_due) return -1;
      // Date-only strings sort chronologically as plain strings.
      return String(a.next_due).slice(0, 10).localeCompare(String(b.next_due).slice(0, 10));
    });
  } else if (sortBy === 'name') {
    // A masked habit sorts by the placeholder, not by its name —
    // alphabetical position would otherwise leak where the name sits.
    const sortKey = (h) => isMasked(habitPrivacyChain(h)) ? PRIVACY_MASK : (h.name || '');
    filtered.sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  } else if (sortBy === 'last-done') {
    filtered.sort((a, b) => {
      const la = getHabitLastDone(a.id);
      const lb = getHabitLastDone(b.id);
      if (!la && !lb) return 0;
      if (!la) return 1;
      if (!lb) return -1;
      return lb - la;
    });
  }
  return filtered;
}

function setHabitFilter(filter) {
  habitFilter = filter;
  document.querySelectorAll('#habitFilters .filter-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.filter === filter);
  });
  renderHabits();
}

function renderHabits() {
  const grid = document.getElementById('habitCategoryGrid');
  if (!grid) return;
  closeBucketPicker(); // a body-level picker must not outlive the repaint

  // A background sharing sync can re-render while the user is typing in a
  // quick-add box — keep the in-progress text (and focus) across the render.
  const pendingInputs = snapshotTextInputs(grid, '.todo-cat-input', 'data-category');

  // If in calendar mode, render calendar instead

  // Show page-level empty state when user has zero habits AND no custom categories
  const customCatCount = Array.from(_habitCatMap.values()).filter(c => !c.is_protected).length;
  if (state.allHabits.length === 0 && customCatCount === 0) {
    grid.innerHTML = `<div class="page-empty-state">
      <div class="empty-icon">${lucideIcon('calendar-check', 48, 'var(--muted)')}</div>
      <h3>${t('habits.empty_title')}</h3>
      <p>${t('habits.empty_hint')}</p>
      <button class="empty-cta" data-action="open-add-habit-modal">${lucideIcon('plus', 16)} ${t('habits.empty_cta')}</button>
    </div>`;
    renderHabitNavButtons([]);
    return;
  }

  // Root-level nodes (buckets + sections) in tree order; the Shared deck
  // is a synthetic root bucket, always first, never inside a section.
  const rootNodes = _habitTree.roots.filter(n => n.id !== _sharedHabitCatId);
  const rootIds = rootNodes.map(n => n.id);
  const hasSharedItems = state.allHabits.some(c => catIdForHabit(c) === _sharedHabitCatId);
  const toolbarIds = hasSharedItems && _sharedHabitCatId ? [_sharedHabitCatId, ...rootIds] : rootIds;

  let html = '';
  if (hasSharedItems && _sharedHabitCatId) html += renderHabitCategoryCard(_sharedHabitCatId);
  html += renderHabitLevel(rootNodes, false);
  const scrollY = window.scrollY;
  const innerScrolls = captureInnerScrollPositions(grid);
  grid.innerHTML = html;
  window.scrollTo(0, scrollY);
  restoreInnerScrollPositions(grid, innerScrolls);
  restoreTextInputs(grid, '.todo-cat-input', 'data-category', pendingInputs);
  initHabitHoverDelay(grid);
  // Init cross-category drag (no within-category reorder) for every bucket
  const bucketIds = [];
  if (hasSharedItems && _sharedHabitCatId) bucketIds.push(_sharedHabitCatId);
  for (const node of _habitTree.byId.values()) if (node.kind === 'bucket' && node.id !== _sharedHabitCatId) bucketIds.push(node.id);
  for (const catId of bucketIds) {
    const card = grid.querySelector(`.project-card[data-category="${CSS.escape(catId)}"]`);
    if (card) {
      const listEl = card.querySelector('.habit-list');
      if (listEl) initHabitCrossDrag(catId, listEl);
    }
  }
  renderHabitNavButtons(toolbarIds);
  initHabitNavBtnReorder();
  for (const node of _habitTree.byId.values()) {
    if (node.kind === 'section') initHabitSectionNavBtnReorder(node.id);
  }
  applySectionGrid(grid);
}

/** Is a tree node visible under the current search query? */
function habitNodeSearchVisible(node, ancestorMatched) {
  if (!habitSearchQuery) return true;
  const q = habitSearchQuery.toLowerCase();
  if (ancestorMatched || habitNodeNameMatches(node, q)) return true;
  if (node.kind === 'bucket') return getFilteredHabitsForCategory(node.id).length > 0;
  return node.children.some(c => habitNodeSearchVisible(c, false));
}

function renderHabitLevel(nodes, ancestorMatched) {
  let html = '';
  for (const node of nodes) {
    if (!habitNodeSearchVisible(node, ancestorMatched)) continue;
    const matched = ancestorMatched || habitNodeNameMatches(node, habitSearchQuery.toLowerCase());
    html += node.kind === 'section' ? renderHabitSection(node, matched) : renderHabitCategoryCard(node.id);
  }
  return html;
}

function renderHabitSection(node, ancestorMatched = false) {
  const cat = node.row;
  const bucketIds = descendantBucketIds(node);
  const total = state.allHabits.filter(h => bucketIds.includes(catIdForHabit(h))).length;
  const chips = node.children.map(child => {
    const isSec = child.kind === 'section';
    const count = isSec
      ? state.allHabits.filter(h => descendantBucketIds(child).includes(catIdForHabit(h))).length
      : state.allHabits.filter(h => catIdForHabit(h) === child.id).length;
    const label = isSec ? (child.row.shortname || child.row.name || '') : (child.row.shortname || getHabitCatDisplayName(child.id));
    const title = isSec ? (child.row.name || '') : getHabitCatDisplayName(child.id);
    const childMasked = isMasked(habitNodePrivacyChain(child.id));
    const color = child.row.color || GENERAL_CATEGORY_COLOR;
    const action = isSec ? 'navigate-to-habit-section' : 'navigate-to-habit-category';
    return `<button class="category-nav-btn" style="--cat-color:${color}" data-action="${action}" data-category="${esc(child.id)}" title="${esc(childMasked ? t('privacy.hidden_content') : title)}">${childMasked ? privacyMaskHtml() : esc(label)} (${count})</button>`;
  }).join('');
  const childrenHtml = renderHabitLevel(node.children, ancestorMatched)
    || `<p class="empty-msg">${t('common.section_empty')}</p>`;
  const sectionMasked = isMasked(habitNodePrivacyChain(cat.id));
  return `<div class="section-block" id="habit-section-${esc(cat.id)}" data-node-kind="section" data-node-id="${esc(cat.id)}" style="--cat-color:${cat.color || SECTION_DEFAULT_COLOR};--cat-on-color:${onColorFor(cat.color || SECTION_DEFAULT_COLOR)}">
    <div class="section-header" data-action="toggle-section-chips">
      <div class="section-header-left">
        <h3 class="section-name">${lucideIcon('folder', 16)} ${sectionMasked ? privacyMaskHtml() + privacyEyeBtn(privacyKey('habit_categories', cat.id)) : esc(cat.name || '')}</h3>
        <span class="section-stats">${total} habit${total !== 1 ? 's' : ''}</span>
      </div>
      <div class="section-header-actions">
        ${overflowActionsHtml([
          `<button class="todo-cat-shortname-btn" data-action="open-add-habit-category-in-section" data-category="${esc(cat.id)}" title="${esc(t('habits.add_category'))}">${lucideIcon('folder-plus', 14)}</button>`,
          `<button class="todo-cat-shortname-btn" data-action="open-edit-habit-category-modal" data-category="${esc(cat.id)}" title="${t('common.edit')}">${lucideIcon('pencil', 14)}</button>`,
          `<button class="todo-cat-shortname-btn" data-action="copy-item-link" data-link-type="habitcat" data-id="${esc(cat.id)}" title="${t('common.copy_link')}" aria-label="${t('common.copy_link')}">${lucideIcon('link', 14)}</button>`,
          privacyActionBtn('habit_categories', cat, 'todo-cat-shortname-btn'),
          `<button class="todo-cat-delete-btn" data-action="delete-habit-section" data-category="${esc(cat.id)}" title="${t('common.delete')}">${lucideIcon('trash-2', 14)}</button>`,
        ])}
      </div>
    </div>
    <div class="category-nav-buttons section-chips${node.children.length > 1 ? '' : ' section-chips-collapsed'}" id="habitSectionChips-${esc(cat.id)}">${chips}</div>
    <div class="section-level">${childrenHtml}</div>
  </div>`;
}

function navigateToHabitSection(sectionId) {
  const el = document.getElementById('habit-section-' + sectionId);
  if (!el) return;
  const cat = _habitCatMap.get(sectionId);
  scrollToAndHighlight(el, cat?.color || SECTION_DEFAULT_COLOR);
}

function initHabitHoverDelay(container) {
  initItemHoverDelay(container, {
    itemSelector: '.habit-item',
    actionsSelector: '.habit-actions',
    rowSelector: '.habit-row',
    textSelector: '.habit-name',
    onDblClick: (item) => {
      const id = item.dataset.habitId;
      if (id) editHabitInline(id, item);
    },
  });
}

/** Cross-category drag only (no within-category reorder) */
function initHabitCrossDrag(catId, listEl) {
  initItemDragDrop(listEl, {
    itemSelector: '.habit-item',
    excludeSelector: 'button, a, input, textarea, select, .habit-actions',
    idAttr: 'habitId',
    actionsSelector: '.habit-actions',
    crossContainerSelector: '.habit-list',
    getContainerId: (el) => el.dataset.category,
    crossOnly: true,
    onReorder: async (orderedIds, { draggedId, sourceContainerId, targetContainerId } = {}) => {
      const crossMove = sourceContainerId && targetContainerId && sourceContainerId !== targetContainerId;
      if (!crossMove) return;
      const movedItem = state.allHabits.find(x => String(x.id) === String(draggedId));
      if (!movedItem) return;
      movedItem.category_id = targetContainerId;
      const targetCatName = _habitCatMap.get(targetContainerId)?.name ?? '';
      movedItem.category = targetCatName;
      await state.db.from('habits').update({ category_id: targetContainerId, category: targetCatName }).eq('id', draggedId);
      await refreshHabits();
      showToast(t('toast.moved'), 'success');
    },
  });
}

function renderHabitNavButtons(categoryIdList) {
  const container = document.getElementById('habitNavButtons');
  if (!container) return;
  container.innerHTML = categoryIdList.map(catId => {
    const cat = _habitCatMap.get(catId);
    const isShared = cat?.name === SHARED_CATEGORY;
    const isSection = isSectionRow(cat);
    const color = isShared ? SHARED_CATEGORY_COLOR : (cat?.color || GENERAL_CATEGORY_COLOR);
    const shortname = cat?.shortname || '';
    const displayName = isShared ? t('sharing.shared') : (shortname || cat?.name || t('common.category_default'));
    const count = isSection
      ? state.allHabits.filter(c => descendantBucketIds(_habitTree.byId.get(catId) || { kind: 'section', children: [] }).includes(catIdForHabit(c))).length
      : state.allHabits.filter(c => catIdForHabit(c) === catId).length;
    const action = isSection ? 'navigate-to-habit-section' : 'navigate-to-habit-category';
    const masked = isMasked(habitNodePrivacyChain(catId));
    return `<button class="category-nav-btn" style="--cat-color:${color}" data-action="${action}" data-category="${esc(catId)}" title="${esc(masked ? t('privacy.hidden_content') : (isShared ? t('sharing.shared') : (cat?.name || t('common.category_default'))))}">${masked ? privacyMaskHtml() : esc(displayName)} (${count})</button>`;
  }).join('');
}

function navigateToHabitCategory(catId) {
  const card = document.querySelector(`.project-card[data-category="${CSS.escape(catId)}"]`);
  if (!card) return;
  const color = getHabitCatColor(catId);
  scrollToAndHighlight(card, color);
}

async function reorderHabitSiblings(orderedIds) {
  const reorderable = orderedIds.filter(id => id !== _sharedHabitCatId);
  const updates = [];
  reorderable.forEach((id, i) => {
    const cat = _habitCatMap.get(id);
    if (cat && Number(cat.sort_order ?? 0) !== i) updates.push({ id, sort_order: i });
    if (cat) cat.sort_order = i;
  });
  await bulkSortOrder('habit_categories', updates);
  await loadHabitCategories();
  const grid = document.getElementById('habitCategoryGrid');
  const snapshot = snapshotBuckets(grid);
  renderHabits();
  animateBucketsFromSnapshot(grid, snapshot, 600);
  showToast(t('toast.reordered'), 'success');
}

/** Cross-section chip drag — see todoNavCrossDrop in todos.js. */
function habitNavCrossDrop() {
  return {
    rootEl: document.getElementById('habitsView'),
    rowOwner: (rowEl) => rowEl.id === 'habitNavButtons' ? null
      : rowEl.id.startsWith('habitSectionChips-') ? rowEl.id.slice('habitSectionChips-'.length) : undefined,
    canDrop: (dragId, parentId) => {
      const node = _habitTree.byId.get(dragId);
      if (!node || (node.parentId || null) === (parentId || null)) return false;
      return !planNodeMove([..._habitCatMap.values()], dragId, parentId, null).error;
    },
    onMove: (dragId, parentId, beforeId) => moveHabitNodeToParent(dragId, parentId, beforeId),
  };
}

async function moveHabitNodeToParent(dragId, parentId, beforeId) {
  const plan = planNodeMove([..._habitCatMap.values()], dragId, parentId, beforeId);
  if (plan.error || !plan.updates?.length) return;
  // FLIP glide around the re-render — see moveTodoNodeToParent.
  const grid = document.getElementById('habitCategoryGrid');
  const snapshot = snapshotBuckets(grid);
  for (const u of plan.updates) {
    await state.db.from('habit_categories').update({ parent_id: u.parent_id, sort_order: u.sort_order }).eq('id', u.id);
  }
  await refreshHabits();
  animateBucketsFromSnapshot(grid, snapshot, 600);
}

function initHabitNavBtnReorder() {
  const skipIds = new Set();
  if (_sharedHabitCatId) skipIds.add(_sharedHabitCatId);
  initNavBtnReorder('habitNavButtons', {
    idAttr: 'category',
    skipIds,
    onReorder: reorderHabitSiblings,
    crossDrop: habitNavCrossDrop(),
  });
}

function initHabitSectionNavBtnReorder(sectionId) {
  initNavBtnReorder('habitSectionChips-' + sectionId, {
    idAttr: 'category',
    skipIds: new Set(),
    onReorder: reorderHabitSiblings,
    crossDrop: habitNavCrossDrop(),
  });
}

function renderHabitCategoryCard(catId) {
  const cat = _habitCatMap.get(catId);
  const isSharedDeck = cat?.name === SHARED_CATEGORY;
  const catName = isSharedDeck ? t('sharing.shared') : (cat?.name || t('common.category_default'));
  const isGeneral = !isSharedDeck && cat?.is_protected;
  const habitsInCat = getFilteredHabitsForCategory(catId);
  const totalInCat = state.allHabits.filter(c => catIdForHabit(c) === catId).length;
  const overdueCount = state.allHabits.filter(c => catIdForHabit(c) === catId && habitDueStatus(c) === 'overdue').length;

  const catColor = isSharedDeck ? SHARED_CATEGORY_COLOR : (cat?.color || GENERAL_CATEGORY_COLOR);
  const statsText = `${totalInCat} habit${totalInCat !== 1 ? 's' : ''}` + (overdueCount > 0 ? ` · <span style="color:var(--red)">${overdueCount} ${t('habits.overdue').toLowerCase()}</span>` : '');

  const shareableHabits = state.allHabits.filter(h => catIdForHabit(h) === catId && !h.shared_id);
  const shareAllBtn = (!isSharedDeck && state.sharing && shareableHabits.length > 0)
    ? `<button class="todo-cat-shortname-btn" data-action="bulk-share-habit-category" data-category="${esc(catId)}" title="${esc(t('sharing.share_all'))}">${lucideIcon("share",14)}</button>`
    : '';

  const deleteBtn = (!isGeneral && !isSharedDeck)
    ? `<button class="todo-cat-delete-btn" data-action="delete-habit-category" data-category="${esc(catId)}" title="${t('common.delete')}">${lucideIcon("trash-2",16)}</button>`
    : '';

  const items = habitsInCat.length === 0
    ? '<p class="empty-msg">No habits here</p>'
    : habitsInCat.map(c => renderHabitItem(c)).join('');

  const headerIcon = isSharedDeck ? `${lucideIcon('users', 16)} ` : '';

  const editBtn = (!isSharedDeck && !isGeneral)
    ? `<button class="todo-cat-shortname-btn" data-action="open-edit-habit-category-modal" data-category="${esc(catId)}" title="${t('common.edit')}">${lucideIcon("pencil",14)}</button>`
    : '';

  // Copy-link for the bucket itself: the habitcat deep link already
  // resolves buckets via #habitsView [data-node-id] (the section header
  // has the same button for sections); shown unconditionally.
  const copyLinkBtn = `<button class="todo-cat-shortname-btn" data-action="copy-item-link" data-link-type="habitcat" data-id="${esc(catId)}" title="${t('common.copy_link')}" aria-label="${t('common.copy_link')}">${lucideIcon('link', 14)}</button>`;

  // Protected rows (General, __shared__) get no privacy setting: the
  // Local triggers abort updates to them and backup restore skips
  // them, so the flag could never stick.
  const bucketMasked = isMasked(habitNodePrivacyChain(catId));
  const privacyBtn = (!cat || cat.is_protected) ? '' : privacyActionBtn('habit_categories', cat, 'todo-cat-shortname-btn');

  const addRow = isSharedDeck ? '' : `<div class="todo-cat-add">
      <textarea placeholder="${t('habits.quick_add_placeholder')}" maxlength="1000" class="todo-cat-input habit-add-input" data-category="${esc(catId)}" data-action="add-habit-from-input" rows="1" style="resize:none;overflow:hidden;"></textarea>
      <button data-action="add-habit-from-input">${lucideIcon('plus', 16)}</button>
      ${state.sharing ? `<button class="sharing-share-btn" data-action="share-habit-from-add" title="${esc(t('sharing.share'))}">${lucideIcon('share', 16)}</button>` : ''}
    </div>`;

  return `<div class="project-card" data-category="${esc(catId)}" data-node-kind="bucket" data-node-id="${esc(catId)}" style="--cat-color:${catColor};--cat-on-color:${onColorFor(catColor)}">
    <div class="todo-cat-header">
      <div class="todo-cat-header-left">
        <div class="todo-cat-info">
          <h3 class="todo-cat-name">${headerIcon}${bucketMasked ? privacyMaskHtml() + privacyEyeBtn(privacyKey('habit_categories', catId)) : esc(catName)}</h3>
          <span class="todo-cat-stats">${statsText}</span>
        </div>
      </div>
      <div class="todo-cat-header-actions">
        ${overflowActionsHtml([shareAllBtn, editBtn, copyLinkBtn, privacyBtn, deleteBtn])}
      </div>
    </div>
    ${addRow}
    <div class="task-list habit-list todo-cat-list" data-category="${esc(catId)}">
      ${items}
    </div>
  </div>`;
}

// The habit actions cluster's buttons, one builder for the tab and
// the calendar day rows, so state decides the set in exactly one
// place: a draft promotes, an automatic or snoozed habit has no Done
// or snooze (a snoozed one unsnoozes), history always, a shared
// pointer unshares or copies by who created it, the paperclip needs
// the Drive adapter. A caller may hand in its own Done or Edit button
// (the calendar disables Done on an occurrence that is not the next
// due, and its edit anchors on the day row) — everything else is the
// tab's own handler by data-action, habit-level like delete: snoozing
// from a future occurrence snoozes the habit, as it does on the tab.
function habitActionsHtml(habit, opts = {}) {
  const canAttach = typeof state.driveAdapter?.uploadAttachment === 'function';
  const isDraft = habit.is_draft;
  const isFinished = !isDraft && !!habit.is_finished;
  const isSnoozed = !isDraft && !isFinished && isHabitSnoozed(habit, habitTodayStr());
  const isAuto = isAutoHabit(habit);
  const isShared = habit.shared_id && habit.shared_group_id;
  const completionCount = getHabitCompletionCount(habit.id);
  const promoteBtn = isDraft ? `<button data-action="promote-habit" data-id="${esc(habit.id)}" title="${t('habits.promote')}" class="habit-promote-btn">▶ ${t('habits.promote')}</button>` : '';
  const doneBtn = 'doneBtn' in opts ? opts.doneBtn : !isDraft && !isFinished && !isSnoozed && !isAuto ? `<button data-habit-id="${esc(habit.id)}" data-action="mark-habit-done" data-id="${esc(habit.id)}" title="${t('habits.mark_done')}" class="habit-done-btn">${lucideIcon("circle-check",16)}</button>` : '';
  const editBtn = 'editBtn' in opts ? opts.editBtn : `<button data-action="open-edit-habit-modal" data-id="${esc(habit.id)}" title="${t('common.edit')}">${lucideIcon("pencil",16)}</button>`;
  return `
    ${promoteBtn}
    ${doneBtn}
    ${!isDraft && !isFinished && !isSnoozed && !isAuto ? `<button data-action="open-habit-snooze-modal" data-id="${esc(habit.id)}" title="${t('habits.snooze')}">${lucideIcon("moon",16)}</button>` : ''}
    ${isSnoozed ? `<button data-action="unsnooze-habit" data-id="${esc(habit.id)}" title="${t('habits.unsnooze')}">${lucideIcon("moon-off",16)}</button>` : ''}
    <button data-action="open-habit-history" data-id="${esc(habit.id)}" title="${t('habits.habit_history')} (${completionCount})" class="habit-history-btn">${lucideIcon("clipboard-list",16)} ${completionCount}</button>
    ${!isShared && !isDraft && state.sharing ? `<button data-action="share-existing-habit" data-id="${esc(habit.id)}" title="${t('sharing.share')}">${lucideIcon("share",16)}</button>` : ''}
    ${isShared && !isDraft && _myCreatedSharedHabitIds.has(habit.shared_id) ? `<button data-action="unshare-habit" data-id="${esc(habit.id)}" title="${t('sharing.unshare')}">${lucideIcon("share-off",16)}</button>` : ''}
    ${isShared && !isDraft && !_myCreatedSharedHabitIds.has(habit.shared_id) ? `<button data-action="copy-habit-to-personal" data-id="${esc(habit.id)}" title="${t('sharing.copy_to_personal')}">${lucideIcon("copy",16)}</button>` : ''}
    ${canAttach ? `<button data-action="attach-to-habit" data-id="${esc(habit.id)}" title="${t('habits.attach_file')}" aria-label="${t('habits.attach_file')}">${lucideIcon("paperclip",16)}</button>` : ''}
    <button data-action="copy-item-link" data-link-type="habit" data-id="${esc(habit.id)}" title="${t('common.copy_link')}" aria-label="${t('common.copy_link')}">${lucideIcon("link",16)}</button>
    <button data-action="copy-item-content" data-content-type="habit" data-id="${esc(habit.id)}" title="${t('common.copy_content')}" aria-label="${t('common.copy_content')}">${lucideIcon("clipboard-copy",16)}</button>
    ${privacyActionBtn('habits', habit)}
    ${editBtn}
    <button data-action="delete-habit" data-id="${esc(habit.id)}" title="${t('common.delete')}">${lucideIcon("trash-2",16)}</button>
  `;
}

function renderHabitItem(habit) {
  // Masked means absent: no name, no attachment chips (filenames
  // leak), no group name, no free-text frequency. The structure
  // stays — structured frequency, due/last-done dates, draft,
  // finished and snoozed badges, Done, drag, every action — and the
  // eye reveals for now.
  const masked = isMasked(habitPrivacyChain(habit));
  const attachmentsChipsHtml = masked ? '' : attachmentsHtml(habit, { pending: habitAttachments.pendingFor(habit.id), actions: { remove: 'remove-habit-attachment', cancel: 'cancel-habit-attachment', retry: 'retry-habit-attachment' }, i18nPrefix: 'habits' });
  const lastDone = getHabitLastDone(habit.id);
  const isDraft = habit.is_draft;
  const isFinished = !isDraft && !!habit.is_finished;
  const isSnoozed = !isDraft && !isFinished && isHabitSnoozed(habit, habitTodayStr());
  const isAuto = isAutoHabit(habit);
  const status = isFinished ? 'finished' : isDraft ? 'draft' : habitDueStatus(habit);
  const dueHtml = isFinished ? `<span class="habit-due finished">${lucideIcon("flag",16)} ${t('habits.finished')}</span>` : isDraft ? `<span class="habit-due draft">${lucideIcon("file-text",16)} ${t('habits.draft')}</span>` : formatHabitDue(habit);
  const endsHtml = !isFinished && !isDraft && habit.end_date
    ? `<span class="habit-ends">${t('habits.ends_on', parseLocalDate(habit.end_date).toLocaleDateString(getLang(), { month: 'short', day: 'numeric', year: 'numeric' }))}</span>`
    : '';

  const lastDoneStr = lastDone
    ? `${t('habits.last_done')}: ${lastDone.toLocaleDateString(getLang(), { month: 'short', day: 'numeric' })} (${formatHabitRelative(lastDone)})`
    : t('habits.never_done');


  // Shared habit badge
  const isShared = habit.shared_id && habit.shared_group_id;
  let sharedHtml = '';
  if (isShared && state.sharing) {
    const group = state.sharing.getAllGroups().find(g => g.id === habit.shared_group_id);
    sharedHtml = sharedBadge(masked ? '' : (group?.name || ''), masked ? null : habit.shared_group_id); // no group id either: the badge tooltip would list the members
  }

  return `<div class="bucket-item habit-item habit-status-${status}" data-habit-id="${habit.id}">
    ${sharedHtml}
    <div class="habit-row">
      <div class="habit-info">
        <span class="habit-name">${masked ? privacyMaskHtml() + privacyEyeBtn(privacyKey('habits', habit.id)) : renderMd(habit.name)}</span>
        <span class="habit-frequency">${habitFrequencyHtml(habit, masked)}</span>
      </div>
      <div class="habit-actions">${habitActionsHtml(habit)}</div>
    </div>
    ${attachmentsChipsHtml}
    <div class="habit-meta">
      ${dueHtml}
      ${isAuto && !isFinished ? `<span class="habit-auto-badge">${lucideIcon("zap",12)} ${t('habits.auto_badge')}</span>` : ''}
      ${endsHtml}
      ${!isDraft ? `<span class="habit-last-done habit-last-done-editable" data-action="edit-habit-last-done" data-id="${esc(habit.id)}" title="${t('habits.click_to_edit_last_done')}">${lastDoneStr}</span>` : ''}
    </div>
  </div>`;
}

function formatHabitRelative(d, now = new Date()) {
  // Calendar days in the device timezone, never elapsed 24-hour periods:
  // a completion yesterday evening is "yesterday" shortly after midnight.
  // Rounding local midnights keeps 23h/25h daylight-saving days exact.
  // Future stamps (a date picked for today is stamped at local noon) clamp
  // to today, never a negative age.
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diffDays = Math.max(0, Math.round((today - day) / (1000 * 60 * 60 * 24)));
  if (diffDays === 0) return t('habits.today');
  if (diffDays === 1) return t('habits.yesterday');
  if (diffDays < 7) return t('habits.days_ago', diffDays);
  if (diffDays < 30) return t('habits.weeks_ago', Math.floor(diffDays / 7));
  return t('habits.months_ago', Math.floor(diffDays / 30));
}

// ===================================================================
// HABIT CRUD
// ===================================================================
function addHabitModalHTML() {
  return `<div class="modal"><h2>` + lucideIcon("repeat",20) + ` ${t('habits.add_habit')}</h2><label>${t('common.name')}</label><textarea id="newHabitName" placeholder="${t('habits.habit_placeholder')}" maxlength="1000" data-action="save-new-habit-on-enter" rows="1" style="resize:none;overflow:hidden;"></textarea><label>${t('habits.frequency_rule_label')}</label><div id="newHabitFreqPicker"></div><label>${t('common.category')}</label><span id="newHabitCategoryField"></span><div id="newHabitGroupRow" style="display:none"></div><label>${t('habits.last_done_optional')}</label><input type="date" id="newHabitLastDone"><label>${t('habits.end_date_optional')}</label><input type="date" id="newHabitEndDate"><label class="habit-draft-toggle"><input type="checkbox" id="newHabitDraft"><span>${t("habits.save_as_draft")} (${t("habits.draft_no_due")})</span></label><label class="habit-draft-toggle"><input type="checkbox" id="newHabitAuto"><span>${t("habits.auto_toggle")}</span></label><div class="modal-actions"><button class="modal-cancel" data-action="close-add-habit-modal">${t('common.cancel')}</button><button class="modal-save" data-action="save-new-habit">${t("common.create")}</button></div></div>`;
}

function editHabitModalHTML() {
  return `<div class="modal"><h2 id="editHabitTitle">` + lucideIcon("pencil",20) + ` ${t('habits.edit_habit')}</h2><input type="hidden" id="editHabitId"><label id="editHabitNameLabel">${t('common.name')}</label><textarea id="editHabitName" maxlength="1000" rows="1" style="resize:none;overflow:hidden;"></textarea><label id="editHabitFreqLabel">${t('habits.frequency_rule')}</label><div id="editHabitFreqPicker"></div><label id="editHabitCategoryLabel">${t('common.category')}</label><span id="editHabitCategoryField"></span><label id="editHabitLastDoneLabel">${t('habits.last_done_optional')}</label><input type="date" id="editHabitLastDone"><label id="editHabitEndDateLabel">${t('habits.end_date_optional')}</label><input type="date" id="editHabitEndDate"><label class="habit-draft-toggle"><input type="checkbox" id="editHabitAuto"><span>${t("habits.auto_toggle")}</span></label><div class="modal-actions"><button class="modal-cancel" data-action="close-edit-habit-modal" id="editHabitCancelBtn">${t('common.cancel')}</button><button class="modal-save" data-action="save-edit-habit" id="editHabitSaveBtn">${t('common.save')}</button></div></div>`;
}

function habitSnoozeModalHTML() {
  return `<div class="modal snooze-modal"><h2>${lucideIcon("moon",20)} ${t('habits.snooze')}</h2><p style="font-size:0.82rem;color:var(--muted);margin-bottom:12px;">${t('habits.snooze_hint')}</p><div class="snooze-options"><button data-action="habit-snooze-for" data-amount="1" data-unit="d">${t('habits.snooze_tomorrow')}</button><button data-action="habit-snooze-for" data-unit="weekend">${t('habits.snooze_weekend')}</button><button data-action="habit-snooze-for" data-amount="1" data-unit="w">${t('habits.snooze_1w')}</button><button data-action="habit-snooze-for" data-amount="2" data-unit="w">${t('habits.snooze_2w')}</button><button data-action="habit-snooze-for" data-amount="1" data-unit="M">${t('habits.snooze_1m')}</button></div><label style="margin-top:12px;">${t('habits.snooze_custom')}</label><input type="date" id="habitSnoozeCustomDate" class="snooze-date-input"><input type="hidden" id="habitSnoozeId"><div class="modal-actions"><button class="modal-cancel" data-action="close-habit-snooze-modal">${t('common.cancel')}</button><button class="modal-save" data-action="submit-habit-snooze">${t('habits.snooze')}</button></div></div>`;
}

function habitHistoryModalHTML() {
  return `<div class="modal habit-history-modal"><h2>` + lucideIcon("clipboard-list",20) + ` ${t('habits.habit_history')}</h2><p id="habitHistoryName" style="font-size:0.88rem;color:var(--muted);margin-bottom:12px;"></p><div id="habitHistoryList"></div><div class="modal-actions"><button class="modal-cancel" data-action="close-habit-history-modal">${t('common.close')}</button></div></div>`;
}

function addHabitCategoryModalHTML() {
  return `<div class="modal"><h2>` + lucideIcon("folder-plus",20) + ` ${t('habits.add_category')}</h2><label>${t('habits.category_name')}</label><input type="text" id="newHabitCategoryName" placeholder="${t('habits.category_placeholder')}" maxlength="80" data-action="save-new-habit-category-on-enter"><div class="modal-row"><div class="modal-field"><label>${t('common.shortname')}</label><input type="text" id="newHabitCategoryShortname" placeholder="${t('common.shortname_placeholder')}" maxlength="20" data-action="save-new-habit-category-on-enter"></div><div class="modal-field"><label>${t('common.color')}</label><input type="color" id="newHabitCategoryColor"></div></div><div class="modal-actions"><button class="modal-cancel" data-action="close-add-habit-category-modal">${t('common.cancel')}</button><button class="modal-save" data-action="save-new-habit-category">${t("common.create")}</button></div></div>`;
}

function editHabitCategoryModalHTML() {
  return `<div class="modal"><h2>` + lucideIcon("pencil",20) + ` ${t('habits.edit_category')}</h2><input type="hidden" id="editHabitCatOldName"><label>${t('habits.category_name')}</label><input type="text" id="editHabitCatName" maxlength="80" data-action="save-edit-habit-category-on-enter"><label>${t('common.section_parent')}</label><span id="editHabitCatParentField"></span><div class="modal-row"><div class="modal-field"><label>${t('common.shortname')}</label><input type="text" id="editHabitCatShortname" maxlength="20" placeholder="${t('common.shortname_placeholder')}" data-action="save-edit-habit-category-on-enter"></div><div class="modal-field"><label>${t('common.color')}</label><input type="color" id="editHabitCatColor"></div></div><div class="modal-actions"><button class="modal-cancel" data-action="close-edit-habit-category-modal">${t('common.cancel')}</button><button class="modal-save" data-action="save-edit-habit-category">${t('common.save')}</button></div></div>`;
}

/** Fill the edit modal's parent picker: Root + sections, excluding the
 *  row being edited and its descendants. */
function populateHabitParentSelect(currentRow) {
  const field = document.getElementById('editHabitCatParentField');
  if (!field) return;
  mountBucketPicker(field, {
    id: 'editHabitCatParent',
    value: currentRow?.parent_id || '',
    ariaLabel: t('common.section_parent'),
    options: () => {
      const excluded = new Set();
      if (currentRow) {
        excluded.add(currentRow.id);
        const node = _habitTree.byId.get(currentRow.id);
        if (node) for (const d of descendantsOf(node)) excluded.add(d.id);
      }
      return [bucketRootOption(), ...[..._habitTree.byId.values()]
        .filter(n => n.kind === 'section' && !excluded.has(n.id) && !n.row.is_protected)
        .map(n => bucketNodeOption('habit_categories', n, _habitTree.byId,
          { color: n.row.color || SECTION_DEFAULT_COLOR }))];
    },
  });
}

function initHabitModals() {
  const app = document.getElementById('app');

  // Add Habit Modal
  const m1 = document.createElement('div');
  m1.className = 'modal-overlay'; m1.id = 'addHabitModal';
  m1.innerHTML = addHabitModalHTML();
  app.appendChild(m1);

  // Edit Habit Modal
  const m2 = document.createElement('div');
  m2.className = 'modal-overlay'; m2.id = 'editHabitModal';
  m2.innerHTML = editHabitModalHTML();
  app.appendChild(m2);

  // Habit History Modal
  const m3 = document.createElement('div');
  m3.className = 'modal-overlay'; m3.id = 'habitHistoryModal';
  m3.innerHTML = habitHistoryModalHTML();
  app.appendChild(m3);

  // Habit Snooze Modal
  const mSnooze = document.createElement('div');
  mSnooze.className = 'modal-overlay'; mSnooze.id = 'habitSnoozeModal';
  mSnooze.innerHTML = habitSnoozeModalHTML();
  app.appendChild(mSnooze);

  // Add Habit Category Modal
  const m5 = document.createElement('div');
  m5.className = 'modal-overlay'; m5.id = 'addHabitCategoryModal';
  m5.innerHTML = addHabitCategoryModalHTML();
  app.appendChild(m5);

  // Edit Habit Category Modal
  const m6 = document.createElement('div');
  m6.className = 'modal-overlay'; m6.id = 'editHabitCategoryModal';
  m6.dataset.action = 'close-edit-habit-category-modal';
  m6.dataset.overlayClose = 'true';
  m6.innerHTML = editHabitCategoryModalHTML();
  app.appendChild(m6);

  // Section Delete Choice Modal
  const m7 = document.createElement('div');
  m7.className = 'modal-overlay'; m7.id = 'deleteHabitSectionModal';
  m7.dataset.action = 'close-delete-habit-section-modal';
  m7.dataset.overlayClose = 'true';
  m7.innerHTML = deleteHabitSectionModalHTML();
  app.appendChild(m7);
}

function openAddHabitModal(opts = {}) {
  const { name = '', categoryId, groupId } = typeof opts === 'string' ? { groupId: opts } : opts;
  const catId = categoryId || _defaultHabitCatId;
  const modal = document.getElementById('addHabitModal');
  modal.innerHTML = addHabitModalHTML();
  const nameEl = document.getElementById('newHabitName');
  nameEl.value = name;
  if (name) setTimeout(() => autoResizeTextarea(nameEl), 0);
  document.getElementById('newHabitLastDone').value = '';
  document.getElementById('newHabitDraft').checked = false;
  const newAutoEl = document.getElementById('newHabitAuto'); if (newAutoEl) newAutoEl.checked = false;
  buildFrequencyPicker(document.getElementById('newHabitFreqPicker'), '');
  populateHabitCategorySelect('newHabitCategory', null, catId);
  // Group select, the shared modal component (events use it too);
  // hidden entirely until sharing is ready and a group exists.
  renderShareGroupSelectRow(document.getElementById('newHabitGroupRow'),
    (state.sharing?.isReady?.() === true) ? state.sharing.getAllGroups() : [],
    { id: 'newHabitGroup', selectedId: groupId || '' });
  const catColor = getHabitCatColor(catId);
  modal.style.setProperty('--cat-color', catColor);
  modal.style.setProperty('--cat-on-color', onColorFor(catColor));
  modal.classList.add('visible');
  // Focus frequency picker when name is pre-filled, name field otherwise
  if (name) {
    setTimeout(() => document.getElementById('newHabitFreqPicker').querySelector('select')?.focus(), 100);
  } else {
    setTimeout(() => nameEl.focus(), 100);
  }
}

function closeAddHabitModal() {
  { const m = document.getElementById('addHabitModal'); m.classList.remove('visible'); m.innerHTML = ''; } // no revealed name left in hidden DOM; the opener rebuilds it
}

function shareHabitFromAdd(btn) {
  if (!state.sharing) return;
  const inputEl = btn.closest('.todo-cat-add, .welcome-quick-add')?.querySelector('.habit-add-input, .todo-cat-input');
  const name = inputEl?.value?.trim() || '';
  const catId = inputEl?.dataset?.category || _defaultHabitCatId;
  openSharePopover(btn, (groupId) => {
    openAddHabitModal({ name, categoryId: catId, groupId });
    if (inputEl) { inputEl.value = ''; if (inputEl.tagName === 'TEXTAREA') inputEl.style.height = ''; }
  }, { showAssignees: false });
}

/** The bucket choices as picker rows (bucket-picker.js): buckets
 *  only (items can never sit in a section), tree order, segment-masked
 *  with their eyes. Shared joins last, in its violet, only for a habit
 *  already sitting in it. Welcome's quick-add and the add/edit modals
 *  ask here, so they cannot drift. */
function habitBucketPickerOptions(currentCatId) {
  const options = [..._habitTree.byId.values()]
    .filter(n => n.kind === 'bucket' && n.id !== _sharedHabitCatId)
    .sort((a, b) => compareOrderKeys(orderKeyOf(a, _habitTree.byId), orderKeyOf(b, _habitTree.byId)))
    .map(n => bucketNodeOption('habit_categories', n, _habitTree.byId,
      { color: n.row.color || GENERAL_CATEGORY_COLOR }));
  const shared = currentCatId === _sharedHabitCatId ? _habitTree.byId.get(_sharedHabitCatId) : null;
  if (shared) options.push(bucketNodeOption('habit_categories', shared, _habitTree.byId,
    { color: SHARED_CATEGORY_COLOR }));
  return options;
}

function populateHabitCategorySelect(selectId, currentCatId, value) {
  mountBucketPicker(document.getElementById(selectId + 'Field'), {
    id: selectId,
    options: () => habitBucketPickerOptions(currentCatId),
    value: value ?? currentCatId ?? '',
    ariaLabel: t('common.category'),
  });
}

async function addHabitFromInput(inputEl) {
  if (!inputEl || typeof inputEl.value !== 'string') return;
  const name = inputEl.value.trim();
  if (!name) return;
  const catId = inputEl.dataset.category || _defaultHabitCatId;
  openAddHabitModal({ name, categoryId: catId });
  inputEl.value = '';
  if (inputEl.tagName === 'TEXTAREA') { inputEl.style.height = ''; }
}

async function saveNewHabit() {
  const name = document.getElementById('newHabitName').value.trim();
  const freq = getFrequencyFromPicker(document.getElementById('newHabitFreqPicker'));
  const catId = document.getElementById('newHabitCategory').value || _defaultHabitCatId;
  const catRow = _habitCatMap.get(catId);
  const catName = catRow?.name ?? '';
  const lastDoneVal = document.getElementById('newHabitLastDone').value;
  const endDateVal = document.getElementById('newHabitEndDate')?.value || '';
  const isDraft = document.getElementById('newHabitDraft').checked;
  const isAuto = document.getElementById('newHabitAuto')?.checked ? 1 : 0;
  const groupId = document.getElementById('newHabitGroup')?.value || '';

  if (!name) { showToast(t('habits.enter_habit_name'), 'error'); return; }
  if (!freq) { showToast(t('habits.enter_frequency'), 'error'); return; }
  // The success toast quotes the name; a habit created into a hidden
  // bucket inherits the masking, so the toast must not undo it.
  const shownName = isMasked(habitNodePrivacyChain(catId)) ? t('privacy.hidden_item') : name;

  if (groupId && state.sharing) {
    // ─── Shared habit: canonical shared data + local pointer (optimistic) ───
    const sharedId = crypto.randomUUID();
    // Compute next_due purely — a new habit has no existing next_due to guard.
    let nextDue = isStructuredRule(freq)
      ? normalizeHabitNextDue(computeNextDue(freq, lastDoneVal || null))
      : null;
    // End date: a first due strictly past it means the habit starts finished.
    const startsFinished = habitFinishedFor(nextDue, endDateVal || null);
    if (startsFinished) nextDue = null;
    const actor = await getSharedHabitCompletionActor(groupId);
    const sharedItem = {
      id: sharedId,
      item_type: 'habit',
      name,
      frequency_rule: freq,
      creator_category: catName,
      origin: originStamp(catRow?.id || catId, catName),
      created_by: actor,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      completions: [],
    };
    if (endDateVal) sharedItem.end_date = endDateVal;
    if (startsFinished) sharedItem.is_finished = 1;
    if (isAuto) sharedItem.is_auto = 1;
    if (nextDue != null) sharedItem.next_due = nextDue;
    if (lastDoneVal) {
      sharedItem.completions.push({
        id: crypto.randomUUID(),
        completed_at: habitDateInputToIso(lastDoneVal),
        completed_by: actor,
      });
    }

    // Stage the shared item in memory first: this marks the created intent
    // and the dirty type, so the poll skips it and the orphan-pointer
    // cleanup can't see a pointer whose item isn't staged yet.
    let onStaged;
    let wasStaged = false;
    const staged = new Promise(resolve => { onStaged = () => { wasStaged = true; resolve(); }; });
    let localStaged = false;
    let pointerId = null;
    // The shared upload runs in the background: unblock the UI on staging.
    // A failure drops the pointer row again — but only when the local
    // staging below actually happened.
    const upload = state.sharing.addSharedHabit(groupId, sharedItem, { onStaged });
    upload.then(
      () => showToast(t('habits.habit_added', shownName), 'success'),
      async (e) => {
        console.warn('Failed to write shared habit:', e);
        if (localStaged && pointerId) {
          await state.db.from('habits').delete().eq('id', pointerId);
          await refreshHabits();
        }
        showToast(t('toast.failed_to_add') + ' (shared)', 'error');
      }
    );
    await Promise.race([staged, upload.then(() => {}, () => {})]);
    if (wasStaged) {
      const { data, error } = await state.db.from('habits').insert({
        name: '', frequency_rule: '', category: catName, category_id: catId, is_draft: 0,
        shared_id: sharedId, shared_group_id: groupId, next_due: nextDue,
        end_date: endDateVal || null, is_finished: startsFinished ? 1 : 0, is_auto: isAuto,
      }).select().single();
      if (error) {
        // Back out the staged shared item — it hasn't uploaded yet.
        state.sharing.deleteSharedHabit(groupId, sharedId).catch(() => {});
        console.warn('Failed to create local pointer:', error);
        showToast(t('toast.failed_to_add') + ': ' + error.message, 'error');
        return;
      }
      pointerId = data?.id;
      localStaged = true;
    }
    closeAddHabitModal();
    await refreshHabits();
    return;
  }
    // ─── Normal (non-shared) habit ───
    const { data, error } = await state.db.from('habits').insert({
      name, frequency_rule: freq, category: catName, category_id: catId, is_draft: isDraft,
      end_date: endDateVal || null, is_auto: isAuto,
    }).select().single();
    if (error) { showToast(t('toast.failed_to_add') + ': ' + error.message, 'error'); return; }

    if (lastDoneVal && data?.id) {
      await state.db.from('habit_completions').insert({ habit_id: data.id, completed_at: habitDateInputToIso(lastDoneVal) });
    }
    if (data?.id) {
      await updateHabitNextDue(data.id, freq, lastDoneVal || null, { endDate: endDateVal || null });
    }

  closeAddHabitModal();
  showToast(t('habits.habit_added', shownName), 'success');
  await refreshHabits();
}

async function editHabitInline(habitId, itemEl, opts = {}) {
  const habit = state.allHabits.find(c => c.id === habitId);
  if (!habit) return;
  // Editing — double-click here, the modal below — is explicit
  // intent, so the habit reveals first. No re-render: the editor is
  // about to replace this row's name in place.
  if (!await revealPrivacy(privacyKey('habits', habitId), { rerender: false, masked: isMasked(habitPrivacyChain(habit)) })) return;
  const nameEl = opts.nameEl || (itemEl
    ? itemEl.querySelector('.habit-name')
    : document.querySelector(`.habit-item[data-habit-id="${habitId}"] .habit-name`));
  if (!nameEl) return;

  // Hide actions while editing
  const actionsEl = nameEl.closest('.habit-item')?.querySelector('.habit-actions');
  if (actionsEl) actionsEl.classList.remove('visible');

  // Build extra fields
  const extras = document.createElement('div');
  extras.className = 'inline-edit-extras';

  // Frequency picker row
  const freqRow = document.createElement('div');
  freqRow.className = 'inline-edit-row inline-edit-row-freq';
  const freqLabel = document.createElement('label');
  freqLabel.className = 'inline-edit-label';
  freqLabel.textContent = t('habits.frequency_rule');
  const freqContainer = document.createElement('div');
  freqContainer.className = 'freq-picker-inline';
  buildFrequencyPicker(freqContainer, habit.frequency_rule || '');
  freqRow.appendChild(freqLabel);
  freqRow.appendChild(freqContainer);

  // Category row
  const catRow = document.createElement('div');
  catRow.className = 'inline-edit-row';
  const catLabel = document.createElement('label');
  catLabel.className = 'inline-edit-label';
  catLabel.textContent = t('common.category');
  // The shared coloured picker over exactly the rows the select
  // offered, in its order — every non-Shared row by sort_order,
  // sections included, which is this editor's standing offer and not
  // this sweep's to narrow. Paths now read segment-masked with eyes
  // where the select could only dot the whole name.
  const catField = document.createElement('span');
  const catSelect = mountBucketPicker(catField, {
    value: catIdForHabit(habit), ariaLabel: t('common.category'),
    options: () => Array.from(_habitCatMap.values())
      .filter(c => c.name !== SHARED_CATEGORY)
      .sort((a, b) => a.sort_order - b.sort_order)
      .map(c => _habitTree.byId.get(c.id)).filter(Boolean)
      .map(n => bucketNodeOption('habit_categories', n, _habitTree.byId,
        { color: n.row.color || GENERAL_CATEGORY_COLOR })),
  });
  catRow.appendChild(catLabel);
  catRow.appendChild(catField);

  // End date row — empty means no end date (clearing the input removes it)
  const endRow = document.createElement('div');
  endRow.className = 'inline-edit-row';
  const endLabel = document.createElement('label');
  endLabel.className = 'inline-edit-label';
  endLabel.textContent = t('habits.end_date_optional');
  const endInput = document.createElement('input');
  endInput.type = 'date';
  endInput.className = 'inline-edit-input';
  endInput.value = habit.end_date || '';
  endRow.appendChild(endLabel);
  endRow.appendChild(endInput);

  extras.appendChild(freqRow);
  extras.appendChild(catRow);
  extras.appendChild(endRow);

  // Calendar day-panel edits (opts.attachments) manage attachments from
  // the form: the day row's chips are read-only and there is no Attach
  // button there, unlike the habit's own card. The box re-renders live
  // via the queue's render hook while the edit is open.
  let attachBox = null;
  if (opts.attachments) {
    attachBox = document.createElement('div');
    attachBox.className = 'inline-edit-attachments';
    const renderAttachBox = () => {
      const canAttach = typeof state.driveAdapter?.uploadAttachment === 'function';
      attachBox.innerHTML = `${canAttach ? `<button class="btn" data-action="attach-to-habit" data-id="${esc(habit.id)}" title="${t('habits.attach_file')}" aria-label="${t('habits.attach_file')}">${lucideIcon('paperclip', 15)}<span>${t('habits.attach_file')}</span></button>` : ''}${attachmentsHtml(habit, { pending: habitAttachments.pendingFor(habit.id), actions: { remove: 'remove-habit-attachment', cancel: 'cancel-habit-attachment', retry: 'retry-habit-attachment' }, i18nPrefix: 'habits' })}`;
    };
    renderAttachBox();
    _habitInlineAttachRerender = renderAttachBox;
    extras.appendChild(attachBox);
  }

  inlineEditText(nameEl, habit.name, {
    maxLength: 1000,
    extraEl: extras,
    containerEl: opts.containerEl || nameEl.closest('.habit-item'),
    collectExtra: () => ({
      frequency_rule: getFrequencyFromPicker(freqContainer),
      category_id: catSelect.value || _defaultHabitCatId,
      end_date: endInput.value || null,
    }),
    saveFn: async (newName, extra) => {
      const updates = {};
      if (newName !== habit.name) updates.name = newName;
      if (extra) {
        if (extra.frequency_rule && extra.frequency_rule !== habit.frequency_rule) updates.frequency_rule = extra.frequency_rule;
        const currentCatId = catIdForHabit(habit);
        if (extra.category_id !== currentCatId) {
          const newCatRow = _habitCatMap.get(extra.category_id);
          updates.category_id = extra.category_id;
          updates.category = newCatRow?.name ?? '';
        }
        // End date: the input always reports a value (null when cleared),
        // so a difference against the stored one is a real change.
        if ((extra.end_date || null) !== (habit.end_date || null)) updates.end_date = extra.end_date || null;
      }
      if (Object.keys(updates).length > 0) {
        // Background upload promise for shared flows (null for personal).
        let sharedUpload = null;
        const sharedUpdates = {};
        if (habit.shared_id && habit.shared_group_id && state.sharing) {
          const localUpdates = {};
          if (updates.category_id !== undefined) { localUpdates.category = updates.category; localUpdates.category_id = updates.category_id; }
          if (updates.end_date !== undefined) localUpdates.end_date = updates.end_date;
          if (Object.keys(localUpdates).length > 0) {
            const { error } = await state.db.from('habits').update(localUpdates).eq('id', habitId);
            if (error) { showToast(t('toast.update_failed') + ': ' + error.message, 'error'); return; }
          }
          if (updates.name !== undefined) sharedUpdates.name = updates.name;
          if (updates.frequency_rule !== undefined) sharedUpdates.frequency_rule = updates.frequency_rule;
          if (updates.end_date !== undefined) sharedUpdates.end_date = updates.end_date;
        } else {
          const { error } = await state.db.from('habits').update(updates).eq('id', habitId);
          if (error) { showToast(t('toast.update_failed') + ': ' + error.message, 'error'); return; }
        }
        Object.assign(habit, updates);
        // A frequency or end-date change moves the schedule: recompute
        // honestly (earlyGuard: false) — for personal habits too (the
        // v2.10.49–66 shared-immediacy refactor narrowed this to shared
        // only, which silently dropped the personal recompute).
        const needsRecompute = updates.frequency_rule !== undefined || updates.end_date !== undefined;
        let newNextDue = null;
        if (needsRecompute && habit.shared_id) {
          const lastDone = getHabitLastDone(habitId);
          // Register before the recompute: a refresh racing the awaits below
          // must not overwrite the fresh local value with stale shared
          // storage. Removed on settlement below — and here if the recompute
          // itself throws, so the id is never stranded.
          const fin = {};
          _pendingSharedNextDue.add(habit.shared_id);
          try {
            newNextDue = await updateHabitNextDue(habitId, updates.frequency_rule || habit.frequency_rule, lastDone, { earlyGuard: false, endDate: updates.end_date, out: fin });
          } catch (e) {
            _pendingSharedNextDue.release(habit.shared_id);
            throw e;
          }
          // Fold the recomputed next_due into the same staged mutation so the
          // whole edit lands in one debounced upload, not two.
          sharedUpdates.next_due = newNextDue;
          sharedUpdates.is_finished = fin.isFinished ? 1 : 0;
        } else if (needsRecompute) {
          const lastDone = getHabitLastDone(habitId);
          await updateHabitNextDue(habitId, updates.frequency_rule || habit.frequency_rule, lastDone, { earlyGuard: false, endDate: updates.end_date });
        }
        if (habit.shared_id) {
          // Optimistic: upload in the background. A failure rolls the in-memory
          // shared item back (adapter) and refreshes the view.
          sharedUpload = Object.keys(sharedUpdates).length > 0
            ? state.sharing.updateSharedHabit(habit.shared_group_id, habit.shared_id, sharedUpdates)
            : Promise.resolve();
        }
        if (sharedUpload) {
          // Publish the recompute's return value, not habit.next_due: the
          // closure's habit object can go stale if a refresh replaces
          // state.allHabits before this callback runs.
          sharedUpload.then(
            () => {
              // Release the pending id. No re-render: the optimistic refresh
              // already shows the published values — a second full render
              // here would tear down in-flight edits and drags.
              _pendingSharedNextDue.release(habit.shared_id);
            },
            e => {
              _pendingSharedNextDue.release(habit.shared_id);
              console.warn('Failed to update shared habit:', e);
              refreshHabits();
              showToast(t('toast.update_failed'), 'error');
            }
          );
        } else {
          // No shared upload to settle the pending id — release it here.
          _pendingSharedNextDue.release(habit.shared_id);
        }
        showToast(t('habits.habit_updated'), 'success');
      }
    },
    refreshFn: opts.refreshFn || refreshHabits,
    onFinish: () => { if (attachBox) _habitInlineAttachRerender = null; },
  });
}

async function openEditHabitModal(habitId) {
  const habit = state.allHabits.find(c => c.id === habitId);
  if (!habit) return;
  if (!await revealPrivacy(privacyKey('habits', habitId), { rerender: false, masked: isMasked(habitPrivacyChain(habit)) })) return;
  const modal = document.getElementById('editHabitModal');
  modal.innerHTML = editHabitModalHTML();

  document.getElementById('editHabitId').value = habitId;
  const editNameEl = document.getElementById('editHabitName');
  editNameEl.value = habit.name;
  setTimeout(() => autoResizeTextarea(editNameEl), 0);
  buildFrequencyPicker(document.getElementById('editHabitFreqPicker'), habit.frequency_rule);
  populateHabitCategorySelect('editHabitCategory', catIdForHabit(habit));
  // Populate last done date
  const lastDone = getHabitLastDone(habitId);
  const lastDoneInput = document.getElementById('editHabitLastDone');
  if (lastDoneInput) {
    lastDoneInput.value = lastDone ? localDateStr(lastDone) : '';
    lastDoneInput.max = localDateStr(new Date());
  }
  const endDateInput = document.getElementById('editHabitEndDate');
  if (endDateInput) endDateInput.value = habit.end_date || '';
  const autoInput = document.getElementById('editHabitAuto');
  if (autoInput) autoInput.checked = !!habit.is_auto;
  const catColor = getHabitCatColor(catIdForHabit(habit));
  modal.style.setProperty('--cat-color', catColor);
  modal.style.setProperty('--cat-on-color', onColorFor(catColor));
  modal.classList.add('visible');
  setTimeout(() => document.getElementById('editHabitName').focus(), 100);
}

function closeEditHabitModal() {
  { const m = document.getElementById('editHabitModal'); m.classList.remove('visible'); m.innerHTML = ''; } // no revealed name left in hidden DOM; the opener rebuilds it
}

async function saveEditHabit() {
  const id = document.getElementById('editHabitId').value;
  const name = document.getElementById('editHabitName').value.trim();
  const freq = getFrequencyFromPicker(document.getElementById('editHabitFreqPicker'));
  const catId = document.getElementById('editHabitCategory').value || _defaultHabitCatId;
  const catRow = _habitCatMap.get(catId);
  const catName = catRow?.name ?? '';
  const lastDoneVal = document.getElementById('editHabitLastDone').value;
  const endDateVal = document.getElementById('editHabitEndDate')?.value || null;
  const autoVal = document.getElementById('editHabitAuto')?.checked ? 1 : 0;
  const habit = state.allHabits.find(c => c.id === id);

  if (!name) { showToast(t('habits.enter_habit_name'), 'error'); return; }
  if (!freq) { showToast(t('habits.enter_frequency'), 'error'); return; }

  const prevLastDone = getHabitLastDone(id);
  const prevDateStr = prevLastDone ? localDateStr(prevLastDone) : '';
  let latestForNextDue = lastDoneVal ? habitDateInputToIso(lastDoneVal) : (prevLastDone?.toISOString() || null);

  if (habit?.shared_id && habit?.shared_group_id && state.sharing) {
    await state.db.from('habits').update({ category: catName, category_id: catId, end_date: endDateVal, is_auto: autoVal }).eq('id', id);
    // Recompute next_due locally NOW so the list behind the modal shows the
    // new date immediately (see _pendingSharedNextDue) — not only once the
    // debounced uploads land. previewLastDoneLatest mirrors the staging
    // logic exactly, including the clear-date case. Never strand the id.
    const sh = getSharedHabitForLocalHabit(habit);
    const effLatest = previewLastDoneLatest(sh?.completions || [], lastDoneVal ? habitDateInputToIso(lastDoneVal) : null);
    _pendingSharedNextDue.add(habit.shared_id);
    let newNextDue;
    const fin = {};
    try {
      newNextDue = await updateHabitNextDue(id, freq, effLatest, { earlyGuard: false, endDate: endDateVal, out: fin });
    } catch (e) {
      _pendingSharedNextDue.release(habit.shared_id);
      throw e;
    }
    // Optimistic: close the modal on local staging; the shared uploads run in
    // the background. A failure rolls the in-memory shared state back (adapter)
    // and refreshes the view.
    const upload = (async () => {
      // Single staged mutation: name, frequency, completions (if last-done
      // changed) and the recomputed next_due land in one debounced upload.
      // end_date / is_finished ride the same mutation — the finished state is
      // the recompute's outcome (fin), never the captured habit object.
      const changes = { name, frequency_rule: freq, next_due: newNextDue, end_date: endDateVal, is_finished: fin.isFinished ? 1 : 0, is_auto: autoVal };
      if (lastDoneVal !== prevDateStr) {
        changes.completions = await computeSharedLastDoneCompletions(habit, lastDoneVal ? habitDateInputToIso(lastDoneVal) : null);
      }
      await state.sharing.updateSharedHabit(habit.shared_group_id, habit.shared_id, changes);
    })();
    upload.then(
      () => {
        // Release the pending id. No re-render: the optimistic refresh
        // already shows the published values — a second full render
        // here would tear down in-flight edits and drags.
        _pendingSharedNextDue.release(habit.shared_id);
      },
      e => {
        _pendingSharedNextDue.release(habit.shared_id);
        console.warn('Failed to update shared habit:', e);
        refreshHabits();
        showToast(t('toast.update_failed'), 'error');
      }
    );
  } else {
    const { error } = await state.db.from('habits').update({ name, frequency_rule: freq, category: catName, category_id: catId, end_date: endDateVal, is_auto: autoVal }).eq('id', id);
    if (error) { showToast(t('toast.update_failed') + ': ' + error.message, 'error'); return; }
    if (habit) { habit.end_date = endDateVal; habit.is_auto = autoVal; }

    if (lastDoneVal !== prevDateStr) {
      try {
        latestForNextDue = await setLocalHabitLastDone(id, lastDoneVal ? habitDateInputToIso(lastDoneVal) : null);
      } catch (e) {
        console.warn('Failed to update habit completion:', e);
        showToast(t('toast.update_failed'), 'error');
        return;
      }
    }
    await updateHabitNextDue(id, freq, latestForNextDue, { earlyGuard: false, endDate: endDateVal });
  }

  closeEditHabitModal();
  showToast(t('habits.habit_updated'), 'success');
  await refreshHabits();
}

async function deleteHabit(habitId) {
  const habit = state.allHabits.find(c => c.id === habitId);
  if (!habit) return;
  showConfirmAction(
    t('common.delete'),
    isMasked(habitPrivacyChain(habit))
      ? `Delete ${esc(t('privacy.hidden_item'))}? All completion history will be lost.`
      : `Delete "${renderMd(habit.name)}"? All completion history will be lost.`,
    async () => {
      const pointerRow = habit.shared_id ? { ...habit } : null;
      const { error } = await state.db.from('habits').delete().eq('id', habitId);
      if (error) { showToast(t('toast.delete_failed'), 'error'); return; }

      // If shared, also delete from Drive (removes for all group members).
      // The upload runs in the background; a failure restores the pointer row.
      if (habit.shared_id && habit.shared_group_id && state.sharing) {
        let onStaged;
        const staged = new Promise(resolve => { onStaged = resolve; });
        const upload = state.sharing.deleteSharedHabit(habit.shared_group_id, habit.shared_id, { onStaged });
        upload.then(
          () => {},
          async (e) => {
            console.warn('Failed to delete shared habit from Drive:', e);
            if (pointerRow) await state.db.from('habits').insert(pointerRow);
            await refreshHabits();
            showToast(t('toast.delete_failed'), 'error');
          }
        );
        await Promise.race([staged, upload.then(() => {}, () => {})]);
      }

      // Animate item out before re-rendering
      const el = document.querySelector(`.habit-item[data-habit-id="${CSS.escape(habitId)}"], .cal-row[data-cal-type="habit"][data-cal-id="${CSS.escape(habitId)}"]`);
      await animateItemRemoval(el);

      // Best-effort: trash MY Drive attachments so they don't linger
      // orphaned in the attachments folder. Never another member's files,
      // and never a file another item still references (v2.32.138).
      // Completions are untouched — attachments live on the habit row.
      if (habit) await trashOwnItemAttachments(habit, state.allHabits);

      showToast(t('habits.habit_deleted'), 'info');
      await refreshHabits();
    },
    null,
    { messageHtml: true }
  );
}

async function promoteHabit(habitId) {
  const { error } = await state.db.from('habits').update({ is_draft: false }).eq('id', habitId);
  if (error) { showToast(t('habits.failed_promote'), 'error'); return; }
  showToast(t('habits.habit_activated'), 'success');
  await refreshHabits();
}


// ===================================================================
// HABIT DONE FLOW — per-id guard: disable button until fulfilled (core principle)
// ===================================================================
const _pendingHabitDones = new Set();
// In-flight next_due publishes, tracked per shared habit id (see
// pending-next-due.js). While an id is present, refreshHabits trusts the
// locally recomputed next_due over shared storage (stale until the publish
// lands), so the new due date renders immediately instead of trailing the
// background upload by seconds. Reference-counted: overlapping mutations on
// the same habit must not release each other's marker.

async function markHabitDone(habitId, btnEl) {
  if (!habitId) return;
  if (_pendingHabitDones.has(habitId)) return;
  // Early validation: the habit is not due yet (its due date is in the
  // future). Completing it now advances the schedule — for anchored rules
  // the imminent occurrence is skipped — so confirm first: a misclick must
  // not silently move the schedule. Due today or overdue completes in one
  // click, as before. Every Done entry point (Habits page, Welcome,
  // Calendar) funnels through here, so the guard covers them all.
  const habit = state.allHabits.find(c => c.id === habitId);
  const dueStr = (habit?.next_due || '').slice(0, 10);
  if (habit && dueStr && dueStr > habitTodayStr()) {
    const dueDate = parseLocalDate(dueStr).toLocaleDateString(getLang(), { weekday: 'short', month: 'short', day: 'numeric' });
    showConfirmAction(
      t('habits.early_done_title'),
      t('habits.early_done_msg', dueDate),
      () => markHabitDoneNow(habitId, btnEl),
      null,
      { btnText: t('habits.mark_done'), variant: 'neutral', iconSvg: lucideIcon('circle-check', 28), btnIconSvg: lucideIcon('circle-check', 15) }
    );
    return;
  }
  return markHabitDoneNow(habitId, btnEl);
}

async function markHabitDoneNow(habitId, btnEl) {
  if (!habitId) return;
  if (_pendingHabitDones.has(habitId)) return;
  _pendingHabitDones.add(habitId);

  // FLIP: snapshot row positions before the save — the refresh rebuilds
  // the grid, so the rank change glides from these positions.
  const habitGrid = document.getElementById('habitCategoryGrid');
  const rowSnapshot = snapshotRows(habitGrid, '.habit-item', 'data-habit-id');

  // Disable all matching buttons (safety across views)
  const sel = `button.habit-done-btn[data-habit-id="${CSS && CSS.escape ? CSS.escape(habitId) : habitId.replace(/"/g, '\\"')}"]`;
  const allBtns = document.querySelectorAll(sel);
  const targetBtn = btnEl instanceof HTMLElement ? btnEl : (allBtns[0] || null);
  const toToggle = new Set([...allBtns, ...(targetBtn ? [targetBtn] : [])]);
  toToggle.forEach(b => { b.disabled = true; b.classList.add('saving', 'is-pending'); b.setAttribute('aria-busy', 'true'); });

  try {
    const habit = state.allHabits.find(c => c.id === habitId);
    const now = new Date().toISOString();

    if (habit?.shared_id && habit?.shared_group_id && state.sharing) {
      // Recompute next_due locally BEFORE staging: the optimistic refresh
      // below must render the new due date immediately (see
      // _pendingSharedNextDue) — not only once the debounced uploads land.
      // The whole pre-upload section is under the cleanup guarantee: a
      // throwing recompute OR actor lookup releases the marker, so it is
      // never stranded with no upload to settle it.
      const fin = {};
      _pendingSharedNextDue.add(habit.shared_id);
      let newNextDue;
      let completion;
      try {
        newNextDue = await updateHabitNextDue(habitId, habit.frequency_rule, now, { out: fin });
        // Optimistic: refresh on staging; the uploads run in the background.
        // A failure rolls the in-memory completion back (adapter) and refreshes.
        completion = {
          id: crypto.randomUUID(),
          completed_at: now,
          completed_by: await getSharedHabitCompletionActor(habit.shared_group_id),
        };
      } catch (e) {
        _pendingSharedNextDue.release(habit.shared_id);
        throw e;
      }
      let onStaged;
      const staged = new Promise(resolve => { onStaged = resolve; });
      const upload = (async () => {
        // Publish the locally recomputed next_due in the same staged mutation
        // so other members read it directly — one debounced upload, not two.
        await state.sharing.addSharedHabitCompletion(habit.shared_group_id, habit.shared_id, completion, { onStaged, next_due: newNextDue, is_finished: fin.isFinished ? 1 : 0 });
      })();
      upload.then(
        () => {
          // Release the pending id. No re-render: the optimistic refresh
          // already shows the published values — a second full render
          // here would tear down in-flight edits and drags.
          _pendingSharedNextDue.release(habit.shared_id);
        },
        async (e) => {
          _pendingSharedNextDue.release(habit.shared_id);
          console.warn('Failed to push shared habit completion:', e);
          await refreshHabits();
          showToast(t('habits.failed_record'), 'error');
        }
      );
      await Promise.race([staged, upload.then(() => {}, () => {})]);
    } else {
      const { error } = await state.db.from('habit_completions').insert({ habit_id: habitId, completed_at: now });
      if (error) { showToast(t('habits.failed_record'), 'error'); return; }

      if (habit) {
        await updateHabitNextDue(habitId, habit.frequency_rule, now);
      } else {
        await clearHabitNextDue(habitId);
      }
    }

    showToast(t('habits.habit_done'), 'success');
    await refreshHabits();
  } finally {
    _pendingHabitDones.delete(habitId);
    // The refresh above rebuilt the grid; glide moved rows to their new ranks.
    animateRowsFromSnapshot(habitGrid, '.habit-item', 'data-habit-id', rowSnapshot);
    // Re-enable in case refresh didn't recreate buttons (e.g. on error)
    toToggle.forEach(b => { b.disabled = false; b.classList.remove('saving', 'is-pending'); b.removeAttribute('aria-busy'); });
  }
}


// ===================================================================
// EDIT LAST DONE DATE — INLINE
// ===================================================================
function editHabitLastDone(habitId, event, triggerEl) {
  event.stopPropagation();
  const span = triggerEl || (event.currentTarget instanceof HTMLElement && event.currentTarget !== document ? event.currentTarget : event.target?.closest('[data-action="edit-habit-last-done"]')) || event.target;
  const lastDone = getHabitLastDone(habitId);
  const currentDateStr = lastDone ? localDateStr(lastDone) : '';

  // Replace span with a date input
  const input = document.createElement('input');
  input.type = 'date';
  input.className = 'habit-last-done-input';
  input.value = currentDateStr;
  // Max = today
  input.max = localDateStr(new Date());

  span.replaceWith(input);
  input.focus();

  let didSave = false;
  async function save() {
    if (didSave) return;
    didSave = true;
    const newVal = input.value;
    const newIso = newVal ? habitDateInputToIso(newVal) : null;
    const habit = state.allHabits.find(c => c.id === habitId);

    try {
      let latestForNextDue = newIso;
      if (habit?.shared_id && habit?.shared_group_id && state.sharing) {
        // Recompute next_due locally BEFORE staging so the optimistic
        // refresh renders the new date immediately (see
        // _pendingSharedNextDue) — not only once the debounced uploads land.
        // previewLastDoneLatest mirrors the staging logic exactly (clear,
        // rewrite and future-completion pruning). Never strand the id.
        const sh = getSharedHabitForLocalHabit(habit);
        const effLatest = previewLastDoneLatest(sh?.completions || [], newIso);
        _pendingSharedNextDue.add(habit.shared_id);
        let newNextDue;
        const fin = {};
        try {
          newNextDue = await updateHabitNextDue(habitId, habit.frequency_rule, effLatest, { earlyGuard: false, out: fin });
        } catch (e) {
          _pendingSharedNextDue.release(habit.shared_id);
          throw e;
        }
        // Optimistic: refresh on staging; the shared uploads run in the
        // background. A failure rolls the in-memory state back (adapter)
        // and refreshes the view.
        let onStaged;
        const staged = new Promise(resolve => { onStaged = resolve; });
        const upload = (async () => {
          latestForNextDue = await setSharedHabitLastDone(habit, newIso, { onStaged, next_due: newNextDue, is_finished: fin.isFinished ? 1 : 0 });
        })();
        upload.then(
          () => {
            // Release the pending id. No re-render: the optimistic refresh
            // already shows the published values — a second full render
            // here would tear down in-flight edits and drags.
            _pendingSharedNextDue.release(habit.shared_id);
          },
          (e) => {
            _pendingSharedNextDue.release(habit.shared_id);
            console.warn('Failed to update habit completion:', e);
            refreshHabits();
            showToast(t('toast.failed_to_update'), 'error');
          }
        );
        await Promise.race([staged, upload.then(() => {}, () => {})]);
      } else {
        latestForNextDue = await setLocalHabitLastDone(habitId, newIso);
        if (habit) {
          await updateHabitNextDue(habitId, habit.frequency_rule, latestForNextDue, { earlyGuard: false });
        }
      }

      showToast(t('habits.last_done_updated'), 'success');
    } catch (e) {
      console.warn('Failed to update habit completion:', e);
      showToast(t('toast.failed_to_update'), 'error');
    }
    await refreshHabits();
  }

  input.addEventListener('change', save);
  input.addEventListener('blur', () => {
    // The native date-picker popup may fire blur while staying open.
    // Wait long enough for the popup interaction to finish, then clean up
    // only if the input truly lost focus and no save happened.
    setTimeout(() => {
      if (!didSave && document.contains(input) && document.activeElement !== input) {
        const restored = span.cloneNode(true);
        input.replaceWith(restored);
      }
    }, 300);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { didSave = true; refreshHabits(); }
    if (e.key === 'Enter') { save(); }
  });
}

// ===================================================================
// HABIT HISTORY
// ===================================================================
function openHabitHistory(habitId) {
  const habit = state.allHabits.find(c => c.id === habitId);
  if (!habit) return;
  state._historyHabitId = habitId;
  const histModal = document.getElementById('habitHistoryModal');
  histModal.innerHTML = habitHistoryModalHTML();
  renderHabitHistoryList(habitId, habit);
  const catColor = getHabitCatColor(catIdForHabit(habit));
  histModal.style.setProperty('--cat-color', catColor);
  histModal.style.setProperty('--cat-on-color', onColorFor(catColor));
  histModal.classList.add('visible');
  // Opened from a day row, the day modal stays open behind this one.
  window.setCalendarDayBehind?.(true);
}

function renderHabitHistoryList(habitId, habit) {
  if (!habit) habit = state.allHabits.find(c => c.id === habitId);
  if (!habit) return;
  const completions = getHabitCompletions(habitId);
  // History doesn't reveal by itself: dates and counts are structure,
  // but the title, a free-text frequency and the completion notes
  // are content. Editing a completion is the explicit intent that
  // reveals (the eye on the row is the other way in) — there's no eye
  // in the modal, because a reveal repaints the view, not the modal,
  // and a button that looks dead is worse than none.
  const masked = isMasked(habitPrivacyChain(habit));
  document.getElementById('habitHistoryName').innerHTML = `${lucideIcon("repeat",16)} ${masked ? privacyMaskHtml() : esc(habit.name)} — ${habitFrequencyHtml(habit, masked)}`;

  if (completions.length === 0) {
    document.getElementById('habitHistoryList').innerHTML = '<p class="empty-msg">No completions recorded yet</p>';
  } else {
    const items = completions.map(comp => {
      const d = new Date(comp.completed_at);
      const dateStr = d.toLocaleDateString(getLang(), { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
      const noteStr = comp.note ? (masked ? ` — ${privacyMaskHtml()}` : ` — <em>${esc(comp.note)}</em>`) : '';
      // Automatic validations are read-only: editing or deleting one would
      // fight the roll, which re-validates from the schedule.
      const autoStr = comp.is_auto ? ` <span class="habit-auto-badge">${lucideIcon("zap",12)} ${t('habits.auto_badge')}</span>` : '';
      const actionsStr = comp.is_auto ? '' : `
        <span class="habit-history-actions">
          <button data-action="edit-habit-completion" data-id="${esc(comp.id)}" title="${t('common.edit')}" class="habit-hist-btn">${lucideIcon("pencil",14,"#f59e0b")}</button>
          <button data-action="delete-habit-completion" data-id="${esc(comp.id)}" title="${t('common.delete')}" class="habit-hist-btn">${lucideIcon("trash-2",14,"#ef4444")}</button>
        </span>`;
      return `<div class="habit-history-item" data-comp-id="${comp.id}">
        <span class="habit-history-date">${lucideIcon("circle-check",16)} ${dateStr}</span>${autoStr}
        ${noteStr}${actionsStr}
      </div>`;
    }).join('');
    document.getElementById('habitHistoryList').innerHTML = items;
  }
}

async function deleteHabitCompletion(compId) {
  const comp = state.allHabitCompletions.find(c => c.id === compId);
  if (!comp) return;
  const habit = state.allHabits.find(h => h.id === comp.habit_id);
  const dateStr = new Date(comp.completed_at).toLocaleDateString(getLang(), { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  showConfirmAction(
    t('common.delete'),
    'Are you sure you want to delete this completion record?',
    async () => {
      if (habit?.shared_id && habit?.shared_group_id && state.sharing) {
        // ─── Shared: remove from shared completions (optimistic) ───
        const sharedHabits = state.sharing.getAllSharedHabits();
        const sh = sharedHabits.find(h => h.id === habit.shared_id);
        if (sh?.completions) {
          const idx = sh.completions.findIndex(c => c.id === comp.id || c.completed_at === comp.completed_at);
          // Fresh array (no in-place splice) so the adapter rollback can restore it.
          const nextCompletions = idx >= 0
            ? [...sh.completions.slice(0, idx), ...sh.completions.slice(idx + 1)]
            : [...sh.completions];
          // Recompute next_due from new latest completion (or null if none left)
          const latest = nextCompletions.length ? nextCompletions[nextCompletions.length - 1].completed_at : null;
          // Register before the recompute (see _pendingSharedNextDue): a
          // refresh racing the awaits must not clobber the fresh local
          // value. Never strand the id if the recompute throws.
          _pendingSharedNextDue.add(habit.shared_id);
          let newNextDue;
          const fin = {};
          try {
            newNextDue = await updateHabitNextDue(habit.id, habit.frequency_rule, latest, { earlyGuard: false, out: fin });
          } catch (e) {
            _pendingSharedNextDue.release(habit.shared_id);
            throw e;
          }
          // The uploads run in the background: a failure rolls the in-memory
          // shared item back (adapter) and refreshes the view.
          const upload = (async () => {
            // Publish the recompute's return value, not habit.next_due: the
            // closure's habit object can go stale if a refresh replaces
            // state.allHabits before this runs.
            await state.sharing.updateSharedHabit(habit.shared_group_id, habit.shared_id, { completions: nextCompletions, next_due: newNextDue, is_finished: fin.isFinished ? 1 : 0 });
          })();
          upload.then(
            // No success re-render (see below): the failure branch still
            // refreshes to roll the optimistic staging back.
            () => {
              // Release the pending id. No re-render: the optimistic refresh
              // already shows the published values — a second full render
              // here would tear down in-flight edits and drags.
              _pendingSharedNextDue.release(habit.shared_id);
            },
            e => {
              _pendingSharedNextDue.release(habit.shared_id);
              console.warn('Failed to delete shared habit completion:', e);
              refreshHabits();
              showToast(t('toast.failed_to_delete'), 'error');
            }
          );
        }
      } else {
        // ─── Normal: delete from local DB ───
        const { error } = await state.db.from('habit_completions').delete().eq('id', compId);
        if (error) { showToast(t('toast.failed_to_delete'), 'error'); return; }
      }

      showToast(t('habits.completion_deleted'), 'success');
      await refreshHabits();
      if (state._historyHabitId) {
        const h = state.allHabits.find(x => String(x.id) === String(state._historyHabitId));
        const comps = state.allHabitCompletions
          .filter(c => String(c.habit_id) === String(state._historyHabitId))
          .sort((a, b) => new Date(a.completed_at) - new Date(b.completed_at));
        const latest = comps.length ? comps[comps.length - 1].completed_at : null;
        if (h) await updateHabitNextDue(h.id, h.frequency_rule, latest, { earlyGuard: false });
        renderHabitHistoryList(state._historyHabitId);
      }
    },
    dateStr + (comp.note && !(habit && isMasked(habitPrivacyChain(habit))) ? ` — ${comp.note}` : '')
  );
}

async function editHabitCompletion(compId) {
  const comp = state.allHabitCompletions.find(c => c.id === compId);
  if (!comp) return;
  // The edit form carries the real note, so the habit reveals first
  // and the history list repaints under it — title and notes stop
  // pretending to be hidden the moment one of them is on screen.
  const habit = state.allHabits.find(h => h.id === comp.habit_id);
  if (habit && isMasked(habitPrivacyChain(habit))) {
    if (!await revealPrivacy(privacyKey('habits', habit.id), { rerender: false })) return;
    renderHabitHistoryList(habit.id, habit);
  }
  const d = new Date(comp.completed_at);
  const dateVal = localDateStr(d);
  const noteVal = comp.note || '';

  const item = document.querySelector(`.habit-history-item[data-comp-id="${compId}"]`);
  if (!item) return;
  item.innerHTML = `
    <div class="habit-history-edit">
      <label>${t('habits.edit_date')}</label>
      <input type="date" id="editCompDate_${compId}" value="${dateVal}">
      <label>${t('habits.edit_note')}</label>
      <input type="text" id="editCompNote_${compId}" value="${esc(noteVal)}" placeholder="${t('habits.note_optional')}" maxlength="500">
      <div class="habit-history-edit-actions modal-actions">
        <button data-action="save-habit-completion" data-id="${esc(compId)}" class="modal-save">${t('common.save')}</button>
        <button data-action="cancel-edit-completion" class="modal-cancel">${t('common.cancel')}</button>
      </div>
    </div>`;
}

async function saveHabitCompletion(compId) {
  const dateEl = document.getElementById(`editCompDate_${compId}`);
  const noteEl = document.getElementById(`editCompNote_${compId}`);
  if (!dateEl) return;
  const comp = state.allHabitCompletions.find(c => c.id === compId);
  if (!comp) return;
  const habit = state.allHabits.find(h => h.id === comp.habit_id);
  const oldCompletedAt = comp.completed_at;
  const newDate = new Date(dateEl.value + 'T12:00:00Z').toISOString();
  const newNote = noteEl ? noteEl.value.trim() : null;

  if (habit?.shared_id && habit?.shared_group_id && state.sharing) {
    // ─── Shared: update in shared completions (optimistic) ───
    const sharedHabits = state.sharing.getAllSharedHabits();
    const sh = sharedHabits.find(h => h.id === habit.shared_id);
    const sharedComp = sh?.completions?.find(c => c.id === comp.id || c.completed_at === oldCompletedAt);
    if (sharedComp) {
      // Fresh array (no in-place mutation) so the adapter rollback can restore it.
      const nextCompletions = sh.completions.map(c =>
        c === sharedComp ? { ...c, completed_at: newDate } : c);
      // Recompute next_due from latest completion
      const latest = nextCompletions[nextCompletions.length - 1]?.completed_at || null;
      // Register before the recompute (see _pendingSharedNextDue); never
      // strand the id if the recompute throws.
      _pendingSharedNextDue.add(habit.shared_id);
      let newNextDue;
      const fin = {};
      try {
        newNextDue = await updateHabitNextDue(habit.id, habit.frequency_rule, latest, { earlyGuard: false, out: fin });
      } catch (e) {
        _pendingSharedNextDue.release(habit.shared_id);
        throw e;
      }
      // The uploads run in the background: a failure rolls the in-memory
      // shared item back (adapter) and refreshes the view.
      const upload = (async () => {
        // Publish the recompute's return value, not habit.next_due (stale
        // closure — see markHabitDone).
        await state.sharing.updateSharedHabit(habit.shared_group_id, habit.shared_id, { completions: nextCompletions, next_due: newNextDue, is_finished: fin.isFinished ? 1 : 0 });
      })();
      upload.then(
        // No success re-render (see below): the failure branch still
        // refreshes to roll the optimistic staging back.
        () => {
          // Release the pending id. No re-render: the optimistic refresh
          // already shows the published values — a second full render
          // here would tear down in-flight edits and drags.
          _pendingSharedNextDue.release(habit.shared_id);
        },
        e => {
          _pendingSharedNextDue.release(habit.shared_id);
          console.warn('Failed to update shared habit completion:', e);
          refreshHabits();
          showToast(t('toast.failed_to_update'), 'error');
        }
      );
    }
  } else {
    // ─── Normal: update in local DB ───
    const updates = { completed_at: newDate };
    if (newNote !== null) updates.note = newNote || null;
    const { error } = await state.db.from('habit_completions').update(updates).eq('id', compId);
    if (error) { showToast(t('toast.failed_to_update'), 'error'); return; }
  }

  showToast(t('habits.completion_updated'), 'success');
  await refreshHabits();
  if (state._historyHabitId) {
    const h = state.allHabits.find(x => String(x.id) === String(state._historyHabitId));
    const comps = state.allHabitCompletions
      .filter(c => String(c.habit_id) === String(state._historyHabitId))
      .sort((a, b) => new Date(a.completed_at) - new Date(b.completed_at));
    const latest = comps.length ? comps[comps.length - 1].completed_at : null;
    if (h) await updateHabitNextDue(h.id, h.frequency_rule, latest, { earlyGuard: false });
    renderHabitHistoryList(state._historyHabitId);
  }
}

function cancelEditCompletion() {
  if (state._historyHabitId) renderHabitHistoryList(state._historyHabitId);
}

function closeHabitHistoryModal() {
  { const m = document.getElementById('habitHistoryModal'); m.classList.remove('visible'); m.innerHTML = ''; } // no revealed name left in hidden DOM; the opener rebuilds it
  window.setCalendarDayBehind?.(false);
}

// ===================================================================
// HABIT CATEGORY MANAGEMENT
// ===================================================================
function openAddHabitCategoryModal(parentId = null) {
  const modal = document.getElementById('addHabitCategoryModal');
  modal.innerHTML = addHabitCategoryModalHTML();
  modal.dataset.parentId = parentId || '';
  document.getElementById('newHabitCategoryName').value = '';
  document.getElementById('newHabitCategoryShortname').value = '';
  document.getElementById('newHabitCategoryColor').value = nextPaletteColor(_habitCatMap);
  modal.classList.add('visible');
  setTimeout(() => document.getElementById('newHabitCategoryName').focus(), 100);
}

function openAddHabitCategoryInSection(sectionId) {
  openAddHabitCategoryModal(sectionId);
}

function closeAddHabitCategoryModal() {
  { const m = document.getElementById('addHabitCategoryModal'); m.classList.remove('visible'); m.innerHTML = ''; } // no revealed name left in hidden DOM; the opener rebuilds it
}

async function saveNewHabitCategory() {
  const segments = parseSectionPath(document.getElementById('newHabitCategoryName').value.trim());
  if (!segments.length) { showToast(t('habits.enter_habit_name'), 'error'); return; }
  const modal = document.getElementById('addHabitCategoryModal');
  const startParentId = modal?.dataset.parentId || null;
  const shortname = document.getElementById('newHabitCategoryShortname').value.trim() || null;
  const color = document.getElementById('newHabitCategoryColor').value;
  let name = segments[segments.length - 1];
  let parentMasked = false;
  try {
    const parentId = await ensureHabitSectionChain(segments.slice(0, -1), startParentId);
    parentMasked = !!(parentId && isMasked(habitNodePrivacyChain(parentId)));
    if (siblingNameTaken([..._habitCatMap.values()], parentId, name, null)) {
      showToast(t('toast.category_exists_at_level', name), 'error'); return;
    }
    const { error } = await state.db.from('habit_categories').insert({
      name, shortname, color, sort_order: nextHabitSortOrder(parentId),
      kind: 'bucket', parent_id: parentId,
    });
    if (error) { showToast(t('toast.failed_to_add') + ': ' + error.message, 'error'); return; }
  } catch (e) {
    showToast(t('toast.failed_to_add') + ': ' + e.message, 'error'); return;
  }
  await loadHabitCategories();
  closeAddHabitCategoryModal();
  showToast(t('habits.category_created', parentMasked ? t('privacy.hidden_bucket') : name), 'success');
  renderHabits();
}

async function deleteHabitCategory(catId) {
  const cat = _habitCatMap.get(catId);
  if (!cat) return;
  const habitsInCat = state.allHabits.filter(c => catIdForHabit(c) === catId);
  const shownName = isMasked(habitNodePrivacyChain(catId)) ? t('privacy.hidden_bucket') : cat.name;
  const msg = habitsInCat.length > 0
    ? `Delete "${shownName}" and its ${habitsInCat.length} habit(s)? This cannot be undone.`
    : `Delete empty category "${shownName}"?`;

  showConfirmAction(t('common.delete'), msg, async () => {
    // Snapshots for rollback.
    const catRow = { ...cat };
    const habitRows = habitsInCat.map(h => ({ ...h }));
    // Delete locally first to unblock the UI. Explicitly delete items so
    // calendar sync (markDirty) fires for each. SQL CASCADE would handle this
    // on SQLite, but Drive/Demo have no FK enforcement.
    for (const habit of habitsInCat) {
      await state.db.from('habits').delete().eq('id', habit.id);
    }
    const { error } = await state.db.from('habit_categories').delete().eq('id', catId);
    if (error) { showToast(t('toast.delete_failed') + ': ' + error.message, 'error'); return; }
    showToast(t('habits.category_deleted', shownName), 'info');
    await refreshHabits();
    // Attachment cleanup runs unawaited after the refresh (v2.32.198) —
    // see the TODOs clear-done: reference set once per batch.
    trashBatchItemAttachments(habitsInCat, state.allHabits).catch(e => console.warn('Failed to trash batch attachments:', e));
    // Propagate deletion of shared habits to the sharing layer in the
    // background (sequential, etag order). A failure restores the category
    // and its habits locally.
    if (state.sharing) {
      const sharedHabits = habitsInCat.filter(h => h.shared_id && h.shared_group_id);
      if (sharedHabits.length) {
        const upload = (async () => {
          for (const habit of sharedHabits) {
            await state.sharing.deleteItem(habit.shared_group_id, habit.shared_id);
          }
        })();
        upload.catch(async (e) => {
          console.warn('Failed to delete shared habits from Drive:', e);
          await state.db.from('habit_categories').insert(catRow);
          for (const r of habitRows) await state.db.from('habits').insert(r);
          await refreshHabits();
          showToast(t('toast.delete_failed'), 'error');
        });
      }
    }
  });
}


// ── Section delete (Habits) ──────────────────────────────────────
// Empty sections delete directly; non-empty sections ask: delete the
// subtree, or move its children up one level.
let _pendingHabitSectionDelete = null;

function deleteHabitSection(sectionId) {
  const node = _habitTree.byId.get(sectionId);
  const cat = _habitCatMap.get(sectionId);
  if (!node || !cat || !isSectionRow(cat) || cat.is_protected) return;
  if (!node.children.length) {
    showConfirmAction(t('common.delete'), t('common.section_delete_empty', isMasked(habitNodePrivacyChain(sectionId)) ? t('privacy.hidden_bucket') : cat.name), async () => {
      await state.db.from('habit_categories').delete().eq('id', sectionId);
      showToast(t('toast.deleted'), 'info');
      await refreshHabits();
    });
    return;
  }
  _pendingHabitSectionDelete = sectionId;
  const modal = document.getElementById('deleteHabitSectionModal');
  if (!modal) return;
  modal.innerHTML = deleteHabitSectionModalHTML();
  document.getElementById('deleteHabitSectionName').textContent = isMasked(habitNodePrivacyChain(sectionId)) ? t('privacy.hidden_bucket') : cat.name;
  modal.classList.add('visible');
}

function deleteHabitSectionModalHTML() {
  return `<div class="modal">
    <h2>${lucideIcon('folder', 20)} ${t('common.section_delete_title')}</h2>
    <p>${t('common.section_delete_msg')} <strong id="deleteHabitSectionName"></strong></p>
    <div class="modal-actions">
      <button class="modal-cancel" data-action="close-delete-habit-section-modal">${t('common.cancel')}</button>
      <button class="btn" data-action="delete-habit-section-move-up">${t('common.section_delete_move_up')}</button>
      <button class="modal-save" data-action="delete-habit-section-subtree">${t('common.section_delete_subtree')}</button>
    </div>
  </div>`;
}

function closeDeleteHabitSectionModal() {
  _pendingHabitSectionDelete = null;
  { const m = document.getElementById('deleteHabitSectionModal'); m?.classList.remove('visible'); if (m) m.innerHTML = ''; } // no revealed name left in hidden DOM
}

async function deleteHabitSectionMoveUp() {
  const sectionId = _pendingHabitSectionDelete;
  if (!sectionId) return;
  _pendingHabitSectionDelete = null;
  { const m = document.getElementById('deleteHabitSectionModal'); m?.classList.remove('visible'); if (m) m.innerHTML = ''; } // no revealed name left in hidden DOM
  const node = _habitTree.byId.get(sectionId);
  if (!node) return;
  const parentId = node.parentId || null;
  const parentChildren = [..._habitTree.byId.values()]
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
      await state.db.from('habit_categories').update(updates).eq('id', n.id);
    }
  }
  await state.db.from('habit_categories').delete().eq('id', sectionId);
  showToast(t('toast.deleted'), 'info');
  await refreshHabits();
}

async function deleteHabitSectionSubtree() {
  const sectionId = _pendingHabitSectionDelete;
  if (!sectionId) return;
  _pendingHabitSectionDelete = null;
  { const m = document.getElementById('deleteHabitSectionModal'); m?.classList.remove('visible'); if (m) m.innerHTML = ''; } // no revealed name left in hidden DOM
  const node = _habitTree.byId.get(sectionId);
  if (!node) return;
  const subtree = [node, ...descendantsOf(node)];
  const bucketIds = subtree.filter(n => n.kind === 'bucket').map(n => n.id);
  const sectionIds = subtree.filter(n => n.kind === 'section').map(n => n.id).reverse();
  const catRows = subtree.map(n => ({ ...n.row }));
  const itemRows = [];
  for (const bid of bucketIds) {
    const { data } = await state.db.from('habits').select('*').eq('category_id', bid);
    for (const r of (data || [])) itemRows.push(r);
  }
  // Explicit per-item deletion so calendar dirty tracking fires.
  for (const item of itemRows) await state.db.from('habits').delete().eq('id', item.id);
  for (const bid of bucketIds) await state.db.from('habit_categories').delete().eq('id', bid);
  for (const sid of sectionIds) await state.db.from('habit_categories').delete().eq('id', sid);
  showToast(t('toast.deleted'), 'info');
  await refreshHabits();
  // Attachment cleanup runs unawaited after the refresh (v2.32.198) —
  // see the TODOs clear-done: reference set once per batch.
  trashBatchItemAttachments(itemRows, state.allHabits).catch(e => console.warn('Failed to trash batch attachments:', e));
  if (state.sharing) {
    const sharedItems = itemRows.filter(h => h.shared_id && h.shared_group_id);
    if (sharedItems.length) {
      (async () => {
        for (const item of sharedItems) await state.sharing.deleteItem(item.shared_group_id, item.shared_id);
      })().catch(async (e) => {
        console.warn('Failed to delete shared habits from Drive:', e);
        for (const r of catRows) await state.db.from('habit_categories').insert(r);
        for (const r of itemRows) await state.db.from('habits').insert(r);
        await refreshHabits();
        showToast(t('toast.delete_failed'), 'error');
      });
    }
  }
}

// ── Attachments ──
// Mirrors saveListItemAttachments: shared habits publish the attachments
// array top-level on the shared item (updateSharedHabit takes a changes
// object and throws on failure); personal habits update the habits row.
// Throws on failure — the queue turns it into an error chip. Attachments
// live on the habit itself, never on its completions.
async function saveHabitAttachments(habit, next) {
  if (!habit) return;
  const payload = normalizeAttachments(next);
  if (habit.shared_id && habit.shared_group_id && state.sharing) {
    await state.sharing.updateSharedHabit(habit.shared_group_id, habit.shared_id, { attachments: payload });
    return;
  }
  const { error } = await state.db.from('habits').update({ attachments: serializeAttachments(payload) }).eq('id', habit.id);
  if (error) throw error;
}

// Set by editHabitInline while a calendar day-panel edit is open, so
// attachment changes re-render the form's attachments box in place
// (the queue's render otherwise only re-renders the Habits view).
let _habitInlineAttachRerender = null;

const habitAttachments = createAttachmentQueue({
  getItem: (id) => (state.allHabits || []).find(h => h.id === id),
  getLocalItems: () => state.allHabits || [],
  saveAttachments: saveHabitAttachments,
  render: () => {
    renderHabits();
    // An open inline edit owns the day row: repaint its box only.
    // Otherwise the calendar (grid, open panel) follows the chips.
    if (_habitInlineAttachRerender) _habitInlineAttachRerender();
    else window.refreshCalendarSurfaces?.();
  },
  actions: { remove: 'remove-habit-attachment', cancel: 'cancel-habit-attachment', retry: 'retry-habit-attachment' },
  i18nPrefix: 'habits',
});

// Attaching is explicit intent too, and the pending chips would
// otherwise be masked out of existence while the upload runs.
function habitAttachmentPending(id) { return habitAttachments.pendingFor(id); }
window.attachToHabit = async (id, el) => { const habit = state.allHabits.find(h => h.id === id); if (!await revealPrivacy(privacyKey('habits', id), { rerender: false, masked: habit ? isMasked(habitPrivacyChain(habit)) : true })) return; return habitAttachments.attach(id, el); };
// Copying content is gated exactly like attaching: a masked habit
// must unlock before its real name can leave the app. A habit's
// content is its name — habits carry no note field.
window.copyHabitContent = async (id, el) => { const habit = state.allHabits.find(h => h.id === id); if (!habit) return; return copyContentGated({ key: privacyKey('habits', id), masked: isMasked(habitPrivacyChain(habit)), text: itemCopyText(habit.name, null) }); };
window.removeHabitAttachment = (id, fileId, el) => habitAttachments.remove(id, fileId, el);
window.cancelHabitAttachment = (id, fileId, el) => habitAttachments.cancel(id, fileId, el);
window.retryHabitAttachment = (id, fileId, el) => habitAttachments.retry(id, fileId, el);

// ── Shared Habits ───────────────────────────────────────────────

// ===================================================================
// SHARED HABIT SYNC — import / update / delete / completions
// ===================================================================

/**
 * Sync shared habits from Drive to local DB.
 * Called on 'sharing-changed' event (poll detected changes).
 *
 * For each group:
 * - New shared habit not in local DB → create local habit in "General"
 * - Shared habit name/frequency changed → update local habit
 * - Shared habit deleted from Drive → delete local habit + completions
 * - New completions → insert into local habit_completions
 */
/**
 * Sync shared habits: manage local pointers only.
 * - New shared habit with no local pointer → create pointer in "General"
 * - Shared habit deleted from shared storage → delete local pointer
 * - Data (name, frequency, completions) is read live from shared storage in refreshHabits()
 */
let _syncingHabits = false;

// Calendar sync: fingerprint of the shared-payload fields that feed calendar
// events. Remote changes (another member completes the habit) touch only the
// shared payload, never the local pointer row, so the adapter's dirty
// tracking can't see them — diff here and mark the pointer dirty instead.
const _sharedHabitCalFp = new Map();
// Last-seen updated_at per shared habit: detects remote content edits, which
// change the in-memory item (and therefore the rendered view) without
// touching any local pointer row.
const _sharedHabitSeenAt = new Map();
function sharedHabitCalFingerprint(sh) {
  return JSON.stringify([
    sh.next_due || null,
    sh.name || '',
    sh.frequency_rule || '',
    sh.creator_category || '',
    sh.group_name || '',
  ]);
}
let _bulkShareInProgress = new Set();
const _pendingShare = new Set();
// Consecutive syncs in which a shared habit was missing from shared storage.
// The pointer cleanup only deletes after two consecutive misses: a single
// empty read is treated as transient (in-flight flush, momentary read skew)
// and must never wipe local pointers.
const _syncMissStrikes = new Map();

async function syncSharedHabits() {
  if (_syncingHabits) return false;
  _syncingHabits = true;
  try {
    return await _doSyncSharedHabits();
  } finally {
    _syncingHabits = false;
  }
}
async function repairSharedHabitPointers(rows) {
  if (!state.db?.connected) return { rows: rows || [], changed: false };
  if (!rows) {
    const all = await fetchAll(() => state.db.from('habits').select('id,shared_id,shared_group_id,category,category_id,updated_at,privacy')).catch(() => []);
    rows = (all || []).filter(h => h.shared_id);
  }
  return repairDuplicateSharedPointers(state.db, 'habits', rows, row =>
    _sharedHabitCatId ? catIdForHabit(row) === _sharedHabitCatId : row.category === SHARED_CATEGORY);
}

async function _doSyncSharedHabits() {
  if (!state.sharing || !state.db?.connected) return;

  const sharedHabits = state.sharing.getAllSharedHabits();
  // Read local pointers from DB so startup sync works before refreshHabits()
  // has populated state.allHabits.
  let localShared = [];
  try {
    const rows = await fetchAll(() => state.db.from('habits').select('id,shared_id,shared_group_id,category,category_id,updated_at,privacy'));
    localShared = (rows || []).filter(h => h.shared_id);
  } catch (e) {
    console.warn('syncSharedHabits: failed to load local pointers', e);
    localShared = (state.allHabits || []).filter(h => h.shared_id);
  }
  const repaired = await repairSharedHabitPointers(localShared);
  localShared = repaired.rows;
  const localBySharedId = new Map(localShared.map(h => [h.shared_id, h]));
  const driveSharedIds = new Set(sharedHabits.map(h => h.id));

  let needsRefresh = repaired.changed;
  const deferred = await deferredOwnShareKeys(
    sharedHabits.filter(sh => !localBySharedId.has(sh.id)), state.sharing, 'habits',
    async () => { if (await syncSharedHabits()) await refreshHabits(); });

  const routing = sharedHabits.some(sh => !localBySharedId.has(sh.id))
    ? await createRoutingResolver({ db: state.db, sharing: state.sharing, type: 'habit', items: sharedHabits })
    : null;

  // Create or repair pointers for shared habits
  for (const sh of sharedHabits) {
    const currentPointer = localBySharedId.get(sh.id);

    // Repair old pointers created before the shared record id was canonical.
    // Prefer the legacy pointer because it preserves the creator's local deck.
    const legacySharedId = sh._payload_id && sh._payload_id !== sh.id ? sh._payload_id : null;
    const legacyPointer = legacySharedId ? localBySharedId.get(legacySharedId) : null;
    if (legacyPointer) {
      if (currentPointer && currentPointer.id !== legacyPointer.id) {
        await state.db.from('habits').delete().eq('id', currentPointer.id);
      }
      const { error } = await state.db.from('habits')
        .update({ shared_id: sh.id, shared_group_id: sh.group_id })
        .eq('id', legacyPointer.id);
      if (error) { console.warn('syncSharedHabits: failed to repair pointer', sh.id, error); continue; }
      legacyPointer.shared_id = sh.id;
      legacyPointer.shared_group_id = sh.group_id;
      localBySharedId.delete(legacySharedId);
      localBySharedId.set(sh.id, legacyPointer);
      needsRefresh = true;
      continue;
    }

    if (currentPointer) continue;

    // Skip items this tab staged but hasn't planted a pointer for yet —
    // the share flow inserts the real pointer right after staging. Without
    // this the sync would plant a __shared__-category duplicate.
    if (state.sharing.hasPendingCreate(sh.group_id, sh.id)) continue;
    if (deferred.has(sharedPointerKey(sh.group_id, sh.id))) continue;
    // Double-check DB to avoid races with local pointer creation.
    const { data: existing } = await state.db.from('habits').select('id').eq('shared_id', sh.id).limit(1);
    if (existing?.length) continue;
    // A rule writes category and category_id together, as TODOs do.
    const routed = routing?.targetFor(sh);
    const { error } = await state.db.from('habits').insert({
      name: '', frequency_rule: '', is_draft: 0,
      ...(routed
        ? { category: routed.row.name ?? '', category_id: routed.row.id, sort_order: routed.sort_order }
        : { category: SHARED_CATEGORY, category_id: _sharedHabitCatId }),
      shared_id: sh.id, shared_group_id: sh.group_id,
    });
    if (error) { console.warn('syncSharedHabits: failed to create pointer', sh.id, error); continue; }
    needsRefresh = true;
  }

  // ─── Calendar: mark pointers dirty when a remote change touched event fields ───
  // (first sight only initializes the fingerprint — pointer creation already dirties)
  // A rename or remote edit writes no local row, so no Drive flush would consume
  // the dirty marks — drive the calendar sync directly when anything was marked.
  let calDirtyMarked = false;
  for (const sh of sharedHabits) {
    const fp = sharedHabitCalFingerprint(sh);
    const prev = _sharedHabitCalFp.get(sh.id);
    _sharedHabitCalFp.set(sh.id, fp);
    if (prev !== undefined && prev !== fp) {
      const pointer = localBySharedId.get(sh.id);
      if (pointer) { state.markCalDirty?.('habits', pointer.id); calDirtyMarked = true; }
    }
    // Remote content edits bump updated_at on every mutation — a change here
    // means the rendered habit changed even though no pointer row moved.
    const prevSeen = _sharedHabitSeenAt.get(sh.id);
    _sharedHabitSeenAt.set(sh.id, sh.updated_at);
    if (prevSeen !== undefined && prevSeen !== sh.updated_at) needsRefresh = true;
  }
  if (calDirtyMarked) await state.syncCalendarTable?.('habits');

  // Clean up pointers for removed shared habits
  for (const local of localShared) {
    const strikeKey = local.shared_group_id + ':' + local.shared_id;
    if (!driveSharedIds.has(local.shared_id)) {
      const group = state.sharing.getAllGroups().find(g => g.id === local.shared_group_id);
      if (group) {
        // Require two consecutive misses before deleting: a single empty
        // read (transient skew around a flush) must never wipe pointers.
        const strikes = (_syncMissStrikes.get(strikeKey) || 0) + 1;
        if (strikes < 2) {
          _syncMissStrikes.set(strikeKey, strikes);
          continue;
        }
        _syncMissStrikes.delete(strikeKey);
        // Group exists but item gone from remote → delete local pointer
        await state.db.from('habits').delete().eq('id', local.id);
        _sharedHabitSeenAt.delete(local.shared_id);
        needsRefresh = true;
      } else {
        // Group not loaded — transient skip, or the group was dropped and its
        // pointers were already purged. Leave the pointer; the next sync
        // re-evaluates it.
      }
    } else {
      // Seen — clear any pending strike.
      _syncMissStrikes.delete(strikeKey);
    }
  }

  return needsRefresh;
}

window.syncSharedHabits = syncSharedHabits;

document.addEventListener('input', e => {
  if (e.target.tagName === 'TEXTAREA' && (e.target.classList.contains('habit-add-input') || e.target.id === 'newHabitName' || e.target.id === 'editHabitName')) {
    autoResizeTextarea(e.target);
  }
});

export { refreshHabits, renderHabits, initHabitModals, editHabitInline, habitActionsHtml, habitAttachmentPending, formatFrequency, formatHabitDue, habitDueStatus, getHabitLastDone, formatHabitRelative, getHabitCompletionCount, updateHabitNextDue, habitFinishedFor, initHabitHoverDelay, isStructuredRule, normalizeFrequencyRule, STRUCTURED_PREFIXES, syncSharedHabits, repairSharedHabitPointers, loadHabitCategories, getHabitCategories, getHabitCategoryColor, getHabitCatColor, catIdForHabit, getHabitCatDisplayName, getHabitCatPath, getHabitCatOrderKey, computeNextDue, isMyCreatedSharedHabit, habitPrivacyChain, habitNodePrivacyChain, habitFrequencyHtml, habitBucketPickerOptions };

window.setHabitFilter = setHabitFilter;
window.openAddHabitModal = openAddHabitModal;
window.shareHabitFromAdd = shareHabitFromAdd;

async function shareExistingHabit(id, el) {
  if (!state.sharing) return;
  if (_pendingShare.has(id)) return;
  const habit = state.allHabits.find(h => h.id === id);
  if (!habit || habit.shared_id) return;
  const btn = el instanceof HTMLElement ? el : document.querySelector(`[data-action="share-existing-habit"][data-id="${CSS.escape(id)}"]`);
  if (!btn) return;
  openSharePopover(btn, async (groupId) => {
    if (_pendingShare.has(id)) return;
    _pendingShare.add(id);
    if (btn) { btn.disabled = true; btn.classList.add('is-pending'); btn.setAttribute('aria-busy', 'true'); }
    try {
      const sharedId = crypto.randomUUID();
      const actor = await getSharedHabitCompletionActor(groupId);
      const catRow = _habitCatMap.get(catIdForHabit(habit));
      // Build completions list from local records
      const localCompletions = (state.allHabitCompletions || [])
        .filter(c => c.habit_id === habit.id)
        .map(c => ({
          id: crypto.randomUUID(),
          completed_at: c.completed_at,
          completed_by: actor,
        }));
      // state.allHabitCompletions is newest-first, so the shared list is
      // re-sorted oldest-first (the order every shared path stores) and the
      // LATEST completion anchors the recompute — taking the last element
      // of the local list would pick the habit's oldest completion.
      const sharedCompletions = sortHabitCompletionList(localCompletions);
      const lastDone = latestHabitCompletion(sharedCompletions)?.completed_at || null;
      let nextDue = isStructuredRule(habit.frequency_rule)
        ? normalizeHabitNextDue(computeNextDue(habit.frequency_rule, lastDone))
        : null;
      // The end date travels with the habit; a recomputed due past it means
      // the shared copy starts finished, like the personal one was.
      const sharedFinished = habitFinishedFor(nextDue, habit.end_date || null);
      if (sharedFinished) nextDue = null;
      const sharedItem = {
        id: sharedId,
        item_type: 'habit',
        name: habit.name,
        frequency_rule: habit.frequency_rule,
        creator_category: catRow?.name ?? habit.category ?? '',
        origin: originStamp(catRow?.id, catRow?.name ?? habit.category ?? ''),
        created_by: actor,
        created_at: habit.created_at || new Date().toISOString(),
        updated_at: new Date().toISOString(),
        completions: sharedCompletions,
      };
      if (habit.end_date) sharedItem.end_date = habit.end_date;
      if (habit.snoozed_until) sharedItem.snoozed_until = habit.snoozed_until;
      if (habit.is_auto) sharedItem.is_auto = 1;
      if (sharedFinished) sharedItem.is_finished = 1;
      if (nextDue != null) sharedItem.next_due = nextDue;
      // Grants first: the shared item carries the attachment records
      // top-level, so the files must be readable by the group before the
      // item is staged (a grant failure aborts the share; rollback on any
      // later failure).
      const habitAttachmentsShare = normalizeAttachments(habit.attachments);
      if (habitAttachmentsShare.length) sharedItem.attachments = habitAttachmentsShare;
      let granted = [];
      if (habitAttachmentsShare.length) {
        const grant = await shareAttachmentsWithGroup(groupId, habitAttachmentsShare);
        if (!grant.ok) { showToast(t('habits.share_attachments_failed'), 'error'); return; }
        granted = grant.granted;
      }
      const rollBackGrantsOnce = (() => {
        let done = false;
        return async () => { if (!done) { done = true; await rollbackAttachmentGrants(groupId, granted); } };
      })();
      // 1. Stage the shared item in memory first: this marks the created
      // intent and the dirty type, so the poll skips it and the
      // orphan-pointer cleanup can't see a pointer whose item isn't staged.
      // Snapshots allow a full rollback if the Drive upload fails.
      const personalHabit = { ...habit };
      const personalCompletions = (state.allHabitCompletions || [])
        .filter(c => c.habit_id === habit.id)
        .map(c => ({ ...c }));
      let onStaged;
      let wasStaged = false;
      const staged = new Promise(resolve => { onStaged = () => { wasStaged = true; resolve(); }; });
      let localStaged = false;
      let pointerId = null;
      // 2. The shared upload runs in the background: success toasts, failure
      // restores the personal habit and its completions and drops the
      // pointer — but only when the local staging below actually happened.
      const upload = state.sharing.addSharedHabit(groupId, sharedItem, { onStaged });
      upload.then(
        () => showToast(t('sharing.shared') + '!', 'success'),
        async (e) => {
          console.error('[DeLaClaw] share existing habit failed:', e);
          await rollBackGrantsOnce();
          if (localStaged) {
            if (pointerId) await state.db.from('habits').delete().eq('id', pointerId);
            await state.db.from('habits').insert(personalHabit);
            for (const c of personalCompletions) await state.db.from('habit_completions').insert(c);
            await refreshHabits();
          }
          showToast(e.message, 'error');
        }
      );
      await Promise.race([staged, upload.then(() => {}, () => {})]);
      if (!wasStaged) { await rollBackGrantsOnce(); return; }
      // 3. Stage locally: pointer in, personal habit + completions out.
      const { data: pointer, error: ptrErr } = await state.db.from('habits').insert({
        name: '', frequency_rule: '', category: catRow?.name ?? habit.category ?? '',
        category_id: catRow?.id || catIdForHabit(habit), is_draft: 0,
        shared_id: sharedId, shared_group_id: groupId, next_due: nextDue,
        end_date: habit.end_date || null, is_finished: sharedFinished ? 1 : 0,
        snoozed_until: habit.snoozed_until || null,
        is_auto: habit.is_auto ? 1 : 0,
        // The explicit setting moves to the pointer; the shared item
        // above never carries it, so the group can't tell it exists.
        privacy: normalizePrivacy(habit.privacy),
      }).select().single();
      if (ptrErr) {
        // Back out the staged shared item — it hasn't uploaded yet.
        state.sharing.deleteSharedHabit(groupId, sharedId).catch(() => {});
        await rollBackGrantsOnce();
        showToast(ptrErr.message, 'error');
        return;
      }
      await state.db.from('habit_completions').delete().eq('habit_id', habit.id);
      await state.db.from('habits').delete().eq('id', habit.id);
      pointerId = pointer?.id;
      localStaged = true;
      await refreshHabits();
    } catch (e) {
      showToast(e.message, 'error');
    } finally {
      _pendingShare.delete(id);
      if (btn) { btn.disabled = false; btn.classList.remove('is-pending'); btn.removeAttribute('aria-busy'); }
    }
  }, { showAssignees: false });
}
window.shareExistingHabit = shareExistingHabit;

// ── Bulk share all personal habits in a category ──
async function bulkShareHabitCategory(catId, el) {
  if (!state.sharing) return;
  if (_bulkShareInProgress.has(catId)) return;
  const items = state.allHabits.filter(h => catIdForHabit(h) === catId && !h.shared_id);
  if (!items.length) { showToast(t('sharing.share_all_nothing'), 'info'); return; }
  const btn = el instanceof HTMLElement ? el : document.querySelector(`[data-action="bulk-share-habit-category"][data-category="${CSS.escape(catId)}"]`);
  if (!btn) return;
  openSharePopover(btn, async (groupId) => {
    const msg = t('sharing.share_all_confirm', items.length);
    showConfirmAction(
      t('sharing.share_all'),
      msg,
      async () => {
        if (_bulkShareInProgress.has(catId)) return;
        _bulkShareInProgress.add(catId);
        if (btn) { btn.disabled = true; btn.classList.add('is-pending'); btn.setAttribute('aria-busy', 'true'); }
        try {
          const actor = await getSharedHabitCompletionActor(groupId);
          // Stage each item in the shared memory first, then plant the local
          // pointer: the created intent and dirty type keep the poll and the
          // orphan-pointer cleanup from misreading the in-between state. The
          // debounced flush uploads everything in one go.
          const staged = [];
          for (const habit of items) {
            const sharedId = crypto.randomUUID();
            const catRow = _habitCatMap.get(catIdForHabit(habit));
            const localCompletions = (state.allHabitCompletions || [])
              .filter(c => c.habit_id === habit.id)
              .map(c => ({ id: crypto.randomUUID(), completed_at: c.completed_at, completed_by: actor }));
            // Same ordering rule as shareExistingHabit: store oldest-first,
            // anchor the recompute on the LATEST completion.
            const sharedCompletions = sortHabitCompletionList(localCompletions);
            const lastDone = latestHabitCompletion(sharedCompletions)?.completed_at || null;
            let nextDue = isStructuredRule(habit.frequency_rule)
              ? normalizeHabitNextDue(computeNextDue(habit.frequency_rule, lastDone))
              : null;
            const sharedFinished = habitFinishedFor(nextDue, habit.end_date || null);
            if (sharedFinished) nextDue = null;
            const sharedItem = {
              id: sharedId, item_type: 'habit',
              name: habit.name, frequency_rule: habit.frequency_rule,
              creator_category: catRow?.name ?? habit.category ?? '',
              origin: originStamp(catRow?.id, catRow?.name ?? habit.category ?? ''),
              created_by: actor,
              created_at: habit.created_at || new Date().toISOString(),
              updated_at: new Date().toISOString(),
              completions: sharedCompletions,
            };
            if (habit.end_date) sharedItem.end_date = habit.end_date;
            if (habit.snoozed_until) sharedItem.snoozed_until = habit.snoozed_until;
            if (habit.is_auto) sharedItem.is_auto = 1;
            if (sharedFinished) sharedItem.is_finished = 1;
            if (nextDue != null) sharedItem.next_due = nextDue;
            const habitAttachmentsBulk = normalizeAttachments(habit.attachments);
            if (habitAttachmentsBulk.length) sharedItem.attachments = habitAttachmentsBulk;
            let granted = [];
            if (habitAttachmentsBulk.length) {
              const grant = await shareAttachmentsWithGroup(groupId, habitAttachmentsBulk);
              if (!grant.ok) continue; // same skip as a failed staging below
              granted = grant.granted;
            }
            // Snapshots for rollback — taken before the local deletes below.
            const personalHabit = { ...habit };
            const personalCompletions = (state.allHabitCompletions || [])
              .filter(c => c.habit_id === habit.id).map(c => ({ ...c }));
            let onStaged;
            let wasStaged = false;
            const stagedP = new Promise(resolve => { onStaged = () => { wasStaged = true; resolve(); }; });
            const upload = state.sharing.addSharedHabit(groupId, sharedItem, { onStaged });
            await Promise.race([stagedP, upload.then(() => {}, () => {})]);
            if (!wasStaged) {
              console.error('[DeLaClaw] bulk share habit staging failed:', sharedId);
              await rollbackAttachmentGrants(groupId, granted);
              continue;
            }
            const { data: pointer, error: ptrErr } = await state.db.from('habits').insert({
              name: '', frequency_rule: '', category: catRow?.name ?? habit.category ?? '',
              category_id: catRow?.id || catIdForHabit(habit), is_draft: 0,
              created_at: habit.created_at || new Date().toISOString(),
              shared_id: sharedId, shared_group_id: groupId, next_due: nextDue,
              end_date: habit.end_date || null, is_finished: sharedFinished ? 1 : 0,
              snoozed_until: habit.snoozed_until || null,
              is_auto: habit.is_auto ? 1 : 0,
              privacy: normalizePrivacy(habit.privacy),
            }).select().single();
            if (ptrErr) {
              // Back out the staged shared item — it hasn't uploaded yet.
              state.sharing.deleteSharedHabit(groupId, sharedId).catch(() => {});
              await rollbackAttachmentGrants(groupId, granted);
              continue;
            }
            await state.db.from('habit_completions').delete().eq('habit_id', habit.id);
            await state.db.from('habits').delete().eq('id', habit.id);
            staged.push({
              sharedId,
              upload,
              personalHabit,
              personalCompletions,
              pointerId: pointer?.id,
              granted,
            });
          }
          // Unblock the UI on staging.
          await refreshHabits();
          _bulkShareInProgress.delete(catId);
          if (btn) { btn.disabled = false; btn.classList.remove('is-pending'); btn.removeAttribute('aria-busy'); }
          let ok = 0;
          for (const s of staged) {
            try {
              await s.upload;
              ok++;
            } catch (e) {
              console.error('[DeLaClaw] bulk share habit failed:', e);
              if (s.pointerId) await state.db.from('habits').delete().eq('id', s.pointerId);
              await state.db.from('habits').insert(s.personalHabit);
              for (const c of s.personalCompletions) await state.db.from('habit_completions').insert(c);
              await rollbackAttachmentGrants(groupId, s.granted || []);
            }
          }
          await refreshHabits();
          // The total is every item attempted, not just the staged ones:
          // items skipped at grant, staging or pointer time still count,
          // so a partial run never reports "N of N" while items silently
          // stayed personal — and an all-skipped run still gets a toast.
          if (ok === items.length && ok > 0) showToast(t('sharing.share_all_done', ok), 'success');
          else if (ok > 0) showToast(t('sharing.share_all_partial', ok, items.length), 'error');
          else if (staged.length > 0) showToast(t('toast.failed_to_add'), 'error');
          else showToast(t('sharing.share_all_partial', 0, items.length), 'error');
        } finally {
          _bulkShareInProgress.delete(catId);
          if (btn) { btn.disabled = false; btn.classList.remove('is-pending'); btn.removeAttribute('aria-busy'); }
        }
      },
      null,
      { variant: 'neutral', btnText: t('sharing.share_all'), iconSvg: lucideIcon('share', 28), btnIconSvg: lucideIcon('share', 15, 'currentColor') }
    );
  }, { showAssignees: false });
}
window.bulkShareHabitCategory = bulkShareHabitCategory;

// ── Unshare habit (creator only): move shared habit back to personal ──
async function unshareHabit(id, el) {
  if (!state.sharing) return;
  const habit = state.allHabits.find(h => h.id === id);
  if (!habit || !habit.shared_id || !habit.shared_group_id) return;

  showConfirmAction(
    t('sharing.unshare'),
    t('sharing.unshare_confirm'),
    async () => {
      const btn = el instanceof HTMLElement ? el : document.querySelector(`[data-action="unshare-habit"][data-id="${CSS.escape(id)}"]`);
      if (btn) { btn.disabled = true; btn.classList.add('is-pending'); }
      try {
        const catRow = _habitCatMap.get(catIdForHabit(habit));
        // Snapshots for rollback: pointer row + its completions.
        const pointerRow = { ...habit };
        const pointerCompletions = (state.allHabitCompletions || [])
          .filter(c => c.habit_id === habit.id).map(c => ({ ...c }));
        // 1. Create personal habit
        const { data: newHabit, error: insErr } = await state.db.from('habits').insert({
          name: habit.name || '',
          frequency_rule: habit.frequency_rule || '',
          category: catRow?.name ?? habit.category ?? '',
          category_id: catRow?.id || catIdForHabit(habit),
          is_draft: 0,
          next_due: habit.next_due || null,
          end_date: habit.end_date || null,
          snoozed_until: habit.snoozed_until || null,
          is_auto: habit.is_auto ? 1 : 0,
          is_finished: habit.is_finished ? 1 : 0,
          attachments: serializeAttachments(habit.attachments),
          privacy: normalizePrivacy(habit.privacy),
        }).select().single();
        if (insErr) { showToast(insErr.message, 'error'); return; }
        // 2. Recreate completions locally
        const sharedCompletions = habit._shared?.completions || [];
        for (const c of sharedCompletions) {
          await state.db.from('habit_completions').insert({
            habit_id: newHabit.id,
            completed_at: c.completed_at,
            note: null,
          });
        }
        // 3. Delete local pointer + its completions
        await state.db.from('habit_completions').delete().eq('habit_id', habit.id);
        await state.db.from('habits').delete().eq('id', habit.id);
        // 4. Unblock the UI on local staging; the shared delete runs in the
        // background. A failure drops the personal copy and restores the pointer.
        await refreshHabits();
        if (btn) { btn.disabled = false; btn.classList.remove('is-pending'); }
        let onStaged;
        const staged = new Promise(resolve => { onStaged = resolve; });
        const upload = state.sharing.deleteSharedHabit(habit.shared_group_id, habit.shared_id, { onStaged });
        upload.then(
          async () => {
            // The group loses access to the unsharer's own files only — other
            // members' files keep their grants (v2.32.135). The personal
            // copy keeps the records, so the files stay readable for the owner.
            for (const file of ownAttachmentFiles(habit.attachments, await myAttachmentUploaderId(habit))) {
              try { await state.sharing.revokeFileWithGroup(habit.shared_group_id, file.drive_file_id); } catch {}
            }
            showToast(t('sharing.unshared'), 'success');
          },
          async (e) => {
            console.warn('Failed to delete shared habit from Drive:', e);
            await state.db.from('habit_completions').delete().eq('habit_id', newHabit.id);
            await state.db.from('habits').delete().eq('id', newHabit.id);
            await state.db.from('habits').insert(pointerRow);
            for (const c of pointerCompletions) await state.db.from('habit_completions').insert(c);
            await refreshHabits();
            showToast(e.message, 'error');
          }
        );
        await Promise.race([staged, upload.then(() => {}, () => {})]);
      } catch (e) {
        showToast(e.message, 'error');
      } finally {
        if (btn) { btn.disabled = false; btn.classList.remove('is-pending'); }
      }
    },
    null,
    { variant: 'neutral', btnText: t('sharing.unshare'), iconSvg: lucideIcon('share', 28), btnIconSvg: lucideIcon('share', 15, 'currentColor') }
  );
}
window.unshareHabit = unshareHabit;

// ── Copy habit to personal (non-creator) ──
async function copyHabitToPersonal(id, el) {
  if (!state.sharing) return;
  const habit = state.allHabits.find(h => h.id === id);
  if (!habit || !habit.shared_id || !habit.shared_group_id) return;

  const btn = el instanceof HTMLElement ? el : document.querySelector(`[data-action="copy-habit-to-personal"][data-id="${CSS.escape(id)}"]`);
  if (btn) { btn.disabled = true; btn.classList.add('is-pending'); }
  try {
    // Keep current category unless it's __shared__, then fall back to General
    const itemCatId = habit.category_id || _defaultHabitCatId;
    const targetCatId = (itemCatId === _sharedHabitCatId) ? _defaultHabitCatId : itemCatId;
    const targetCatName = _habitCatMap.get(targetCatId)?.name ?? '';
    const { data: newHabit, error: insErr } = await state.db.from('habits').insert({
      name: habit.name || '',
      frequency_rule: habit.frequency_rule || '',
      category: targetCatName,
      category_id: targetCatId,
      is_draft: 0,
      next_due: habit.next_due || null,
      end_date: habit.end_date || null,
      snoozed_until: habit.snoozed_until || null,
      is_auto: habit.is_auto ? 1 : 0,
      is_finished: habit.is_finished ? 1 : 0,
      attachments: serializeAttachments(habit.attachments),
      privacy: normalizePrivacy(habit.privacy),
    }).select().single();
    if (insErr) { showToast(insErr.message, 'error'); return; }
    // Copy completions
    const sharedCompletions = habit._shared?.completions || [];
    for (const c of sharedCompletions) {
      await state.db.from('habit_completions').insert({
        habit_id: newHabit.id,
        completed_at: c.completed_at,
        note: null,
      });
    }
    showToast(t('sharing.copied_to_personal'), 'success');
    await refreshHabits();
  } catch (e) {
    showToast(e.message, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.classList.remove('is-pending'); }
  }
}
// ── Habit snooze ──
// Snoozing hides the habit from every due surface until the chosen date
// (it wakes ON that date) without touching its frequency, last done, or
// next_due: a due date that passes during the window is simply overdue on
// return (defer, not skip — by design, so the snooze can never interact
// with the end-date finish rule). Group-wide for shared habits, like TODO
// snooze: the value lives on the shared item and every member's pointer
// mirrors it.
function openHabitSnoozeModal(habitId) {
  const modal = document.getElementById('habitSnoozeModal');
  if (!modal) return;
  modal.innerHTML = habitSnoozeModalHTML();
  document.getElementById('habitSnoozeId').value = habitId;
  // Prefill the custom date (+1 week) so the field shows an actual date —
  // an empty date input renders as a blank box on iOS — and don't allow
  // picking today or the past (a snooze must wake in the future).
  const custom = document.getElementById('habitSnoozeCustomDate');
  const in7 = new Date(); in7.setDate(in7.getDate() + 7);
  custom.value = toDateStr(in7.getFullYear(), in7.getMonth(), in7.getDate());
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
  custom.min = toDateStr(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate());
  modal.classList.add('visible');
  window.setCalendarDayBehind?.(true); // a day row may sit behind this
}

function closeHabitSnoozeModal() {
  { const m = document.getElementById('habitSnoozeModal'); m?.classList.remove('visible'); if (m) m.innerHTML = ''; } // the opener rebuilds it
  window.setCalendarDayBehind?.(false);
}

async function applyHabitSnooze(habitId, snoozedUntil) {
  const habit = state.allHabits.find(h => h.id === habitId);
  if (!habit) return;
  // Disable the modal's buttons while the write is in flight.
  const btns = document.querySelectorAll('#habitSnoozeModal button');
  btns.forEach(b => { b.disabled = true; });
  try {
    if (habit.shared_id && habit.shared_group_id && state.sharing) {
      // Group-wide: publish first (the adapter applies it to the shared
      // item in memory immediately), then persist the pointer row.
      habit.snoozed_until = snoozedUntil;
      const upload = state.sharing.updateSharedHabit(habit.shared_group_id, habit.shared_id, { snoozed_until: snoozedUntil });
      const { error } = await state.db.from('habits').update({ snoozed_until: snoozedUntil }).eq('id', habitId);
      if (error) throw error;
      await upload;
    } else {
      const { error } = await state.db.from('habits').update({ snoozed_until: snoozedUntil }).eq('id', habitId);
      if (error) { showToast(t('toast.update_failed') + ': ' + error.message, 'error'); return; }
      habit.snoozed_until = snoozedUntil;
    }
  } catch (e) {
    console.warn('Failed to snooze habit:', e);
    showToast(t('toast.update_failed'), 'error');
    refreshHabits();
    return;
  } finally {
    btns.forEach(b => { b.disabled = false; });
  }
  closeHabitSnoozeModal();
  refreshHabits();
  if (snoozedUntil) {
    showToast(t('habits.snoozed_until', parseLocalDate(snoozedUntil).toLocaleDateString(getLang(), { month: 'short', day: 'numeric', year: 'numeric' })), 'success');
  } else {
    showToast(t('habits.unsnoozed'), 'success');
  }
}

function habitSnoozeFor(amount, unit) {
  const habitId = document.getElementById('habitSnoozeId')?.value;
  if (!habitId) return;
  // The coming Saturday (a date, so the habit wakes ON it like every
  // other habit snooze).
  if (unit === 'weekend') { applyHabitSnooze(habitId, nextSaturdayStr(habitTodayStr())); return; }
  const target = new Date();
  if (unit === 'd') target.setDate(target.getDate() + amount);
  else if (unit === 'w') target.setDate(target.getDate() + amount * 7);
  else if (unit === 'M') target.setMonth(target.getMonth() + amount);
  applyHabitSnooze(habitId, toDateStr(target.getFullYear(), target.getMonth(), target.getDate()));
}

function submitHabitSnooze() {
  const habitId = document.getElementById('habitSnoozeId')?.value;
  const val = document.getElementById('habitSnoozeCustomDate')?.value;
  if (!habitId || !val) return;
  if (val <= habitTodayStr()) { showToast(t('habits.snooze_future_date'), 'error'); return; }
  applyHabitSnooze(habitId, val);
}

async function unsnoozeHabit(habitId, el) {
  const btn = el instanceof HTMLElement ? el : null;
  if (btn) { btn.disabled = true; btn.classList.add('is-pending'); }
  try {
    await applyHabitSnooze(habitId, null);
  } finally {
    if (btn) { btn.disabled = false; btn.classList.remove('is-pending'); }
  }
}
window.openHabitSnoozeModal = openHabitSnoozeModal;
window.closeHabitSnoozeModal = closeHabitSnoozeModal;
window.habitSnoozeFor = habitSnoozeFor;
window.submitHabitSnooze = submitHabitSnooze;
window.unsnoozeHabit = unsnoozeHabit;
window.copyHabitToPersonal = copyHabitToPersonal;
window.closeAddHabitModal = closeAddHabitModal;
window.saveNewHabit = saveNewHabit;
window.openEditHabitModal = openEditHabitModal;
window.closeEditHabitModal = closeEditHabitModal;
window.saveEditHabit = saveEditHabit;
window.deleteHabit = deleteHabit;
window.promoteHabit = promoteHabit;
window.markHabitDone = markHabitDone;
window.openHabitHistory = openHabitHistory;
window.closeHabitHistoryModal = closeHabitHistoryModal;
window.editHabitCompletion = editHabitCompletion;
window.saveHabitCompletion = saveHabitCompletion;
window.deleteHabitCompletion = deleteHabitCompletion;
window.cancelEditCompletion = cancelEditCompletion;
window.editHabitLastDone = editHabitLastDone;
window.openAddHabitCategoryModal = openAddHabitCategoryModal;
window.openAddHabitCategoryInSection = openAddHabitCategoryInSection;
window.closeAddHabitCategoryModal = closeAddHabitCategoryModal;
window.saveNewHabitCategory = saveNewHabitCategory;
window.deleteHabitCategory = deleteHabitCategory;
window.deleteHabitSection = deleteHabitSection;
window.closeDeleteHabitSectionModal = closeDeleteHabitSectionModal;
window.deleteHabitSectionMoveUp = deleteHabitSectionMoveUp;
window.deleteHabitSectionSubtree = deleteHabitSectionSubtree;
window.addHabitFromInput = addHabitFromInput;
window.renderHabits = renderHabits;
window.navigateToHabitCategory = navigateToHabitCategory;
window.navigateToHabitSection = navigateToHabitSection;
window.editHabitInline = editHabitInline;

window.openEditHabitCategoryModal = openEditHabitCategoryModal;
window.closeEditHabitCategoryModal = closeEditHabitCategoryModal;
window.saveEditHabitCategory = saveEditHabitCategory;
window.filterHabits = function(e) { habitSearchQuery = e.target.value; renderHabits(); };

// ===================================================================
// HABIT BATCH IMPORT
// ===================================================================
// Thin wrapper over the shared import shell (js/batch-import.js), mirroring
// the TODO import: Convert via LLM prompt / Upload JSON → paste → review →
// create. Per-item "category" names are created on confirm when missing;
// "group_id" must be a group the user belongs to (names aren't unique).
// next_due is computed purely from the frequency rule (same as new habits);
// calendar events come free via the Drive adapter's dirty marking.

function buildHabitImportPrompt(selectedCatNames, groups) {
  const catLine = selectedCatNames.length > 0
    ? `- "category": assign each habit to exactly one of these categories: ${selectedCatNames.map(n => `"${n}"`).join(', ')}. If none fits, you may propose a new category name.`
    : `- "category": a category name for the habit (a short label like "Health" or "Learning").`;
  const groupLine = (groups && groups.length > 0)
    ? `- "group_id": only for habits shared with a group; use one of these group ids: ${groups.map(g => `"${g.name}" → "${g.id}"`).join(', ')}. Omit otherwise.`
    : `- "group_id": only for habits shared with a group; omit otherwise (optional)`;
  return `Convert the following text into habits for DeLaClaw, a personal task manager (delaclaw.com).

Output a JSON array of objects, each with:
- "name": string (required, the habit)
- "frequency": string (required) — one of:
  - "every_N_days:N" (e.g. "every_N_days:1" for daily, "every_N_days:2" for every 2 days)
  - "every_N_weeks:N:Day1,Day2" (e.g. "every_N_weeks:1:Mon,Wed,Fri"; days: Mon Tue Wed Thu Fri Sat Sun)
  - "every_N_months:N:D" (e.g. "every_N_months:1:15" for monthly on the 15th)
  - "yearly:MM-DD" (e.g. "yearly:06-15")
${catLine}
${groupLine}

Example:
[
  { "name": "Read 20 pages", "frequency": "every_N_days:1", "category": "General" },
  { "name": "Gym", "frequency": "every_N_weeks:1:Mon,Wed,Fri", "category": "Health" }
]

Output ONLY valid JSON, no markdown fences, no commentary.

Paste your text below and I will convert it:`;
}

const HABIT_IMPORT_FREQ_EXAMPLES = [
  'every_N_days:1',
  'every_N_weeks:1:Mon,Wed,Fri',
  'every_N_months:1:1',
  'yearly:01-01',
];

window.openHabitImportModal = async function() {
  const { openBatchImportModal, ensureImportCategories, chunkedBatchInsert } = await import('./batch-import.js');
  const { parseHabitImportJSON, validateHabitImportItem } = await import('./habit-import.js');

  // Categories travel by raw path here (checkbox data, datalist,
  // copied prompt), so a bucket with any masked path segment isn't
  // offered — revealing it first brings it back. Pasted JSON can
  // still name it; that's the user's own text, not the app leaking.
  const cats = [..._habitTree.byId.values()]
    .filter(n => n.kind === 'bucket' && n.id !== _sharedHabitCatId && n.row.name !== '' && !habitPathHasMaskedSegment(n))
    .sort((a, b) => compareOrderKeys(orderKeyOf(a, _habitTree.byId), orderKeyOf(b, _habitTree.byId)))
    .map(n => ({ ...n.row, _path: pathLabelOf(n, _habitTree.byId) }));

  const groups = (state.sharing?.isReady?.() === true) ? state.sharing.getAllGroups() : [];

  await openBatchImportModal({
    modalId: 'importHabitModal',
    title: t('habits.import_title'),
    subtitle: t('habits.import_subtitle'),
    convertTitle: t('habits.import_convert_title'),
    convertDesc: t('habits.import_convert_desc'),
    uploadTitle: t('habits.import_upload_title'),
    uploadDesc: t('habits.import_upload_desc'),
    categoriesLabel: t('habits.import_categories_label'),
    selectAll: t('habits.import_select_all'),
    deselectAll: t('habits.import_deselect_all'),
    step1: t('habits.import_step1'),
    copy: t('habits.import_copy'),
    copied: t('habits.import_copied'),
    step2: t('habits.import_step2'),
    step3: t('habits.import_step3'),
    pastePlaceholder: t('habits.import_paste_placeholder'),
    uploadFile: t('habits.import_upload_file'),
    review: t('habits.import_review'),
    back: t('habits.import_back'),
    backToPaste: t('habits.import_back_to_paste'),
    ready: n => t('habits.import_ready', n),
    andMore: n => t('habits.import_and_more', n),
    reviewHeader: n => t('habits.import_review_header', n),
    selectedCount: (a, b) => t('habits.import_selected_count', a, b),
    confirm: n => t('habits.import_confirm', n),
    importing: t('habits.import_importing'),
    success: n => t('habits.import_success', n),
    failedPrefix: t('habits.import_failed'),
    newCategory: t('habits.import_new_category'),

    categories: [{ name: '', display: t('common.category_default') },
      ...cats.map(c => ({ name: c._path, display: c._path }))],
    promptDefaultCategory: 'General',
    groups: groups.map(g => ({ id: g.id, name: g.name })),
    sharingReady: !!(state.sharing?.isReady?.() === true),

    buildPrompt: buildHabitImportPrompt,
    parse: parseHabitImportJSON,
    validate: validateHabitImportItem,
    getTitle: it => it.name,
    fields: [
      { key: 'name', label: t('habits.import_field_name'), type: 'text' },
      { key: 'frequency_rule', label: t('habits.import_field_frequency'), type: 'datalist', options: HABIT_IMPORT_FREQ_EXAMPLES },
      { key: 'category', label: t('habits.import_field_category'), type: 'datalist',
        options: ['General', ...cats.map(c => c._path)] },
      { key: 'group_id', label: t('habits.import_field_group'), type: 'grouplist' },
    ],
    previewMeta: (it) => {
      const nc = (it.categoryIsNew && it.category) ? ` <span class="import-badge new-cat">${t('habits.import_new_category')}</span>` : '';
      const grp = it.groupName ? ` <span class="import-badge">${esc(it.groupName)}</span>` : '';
      const freq = it.frequency_rule ? ` <span class="import-preview-cat">${esc(it.frequency_rule)}</span>` : '';
      const cat = it.category ? ` <span class="import-preview-cat">${esc(it.category)}</span>` : '';
      return `${freq}${cat}${nc}${grp}`;
    },
    reviewBadges: (it, errors) => {
      let html = '';
      if (it.categoryIsNew && it.category) html += `<span class="import-badge new-cat">${t('habits.import_new_category')}: ${esc(it.category)}</span>`;
      if (errors.length > 0) {
        html += `<div class="import-item-errors">${errors.map(e => `<span>${esc(e.message)}</span>`).join('')}</div>`;
      }
      return html;
    },

    ensureCategories: (names) => ensureImportCategories(names, {
      table: 'habit_categories', getMap: () => _habitCatMap, reload: loadHabitCategories,
      getPathMap: () => _habitCatByPath,
      ensurePath: async (pathName) => {
        const segments = parseSectionPath(pathName);
        if (segments.length < 2) return;
        const parentId = await ensureHabitSectionChain(segments.slice(0, -1));
        const name = segments[segments.length - 1];
        if (!habitChildRow(parentId, name)) {
          const { error } = await state.db.from('habit_categories').insert({
            name, shortname: null, color: nextPaletteColor(_habitCatMap),
            sort_order: nextHabitSortOrder(parentId), kind: 'bucket', parent_id: parentId,
          });
          if (error) throw new Error(error.message);
          await loadHabitCategories();
        }
      },
    }),

    createItems: async (validItems, catMap) => {
      const resolveCat = (name) => {
        if (!name) return { id: _defaultHabitCatId, name: '' };
        const hit = catMap.get(name.toLowerCase());
        return hit ? { id: hit.id, name: hit.name } : { id: _defaultHabitCatId, name: '' };
      };

      const personalRows = [];
      const sharedItems = [];
      for (const it of validItems) {
        const { id: catId, name: catName } = resolveCat(it.category);
        // next_due computed purely — a new habit has no history to guard.
        const nextDue = it.frequency_rule ? normalizeHabitNextDue(computeNextDue(it.frequency_rule, null)) : null;
        if (it.group_id) sharedItems.push({ ...it, catId, catName, nextDue });
        else personalRows.push({
          name: it.name, frequency_rule: it.frequency_rule,
          category: catName, category_id: catId, is_draft: 0, next_due: nextDue,
        });
      }

      await chunkedBatchInsert('habits', personalRows);

      // Shared: same two-step as manual shared-habit creation
      // (addSharedHabit staged in memory + local pointer row).
      for (const it of sharedItems) {
        const sharedId = crypto.randomUUID();
        const actor = await getSharedHabitCompletionActor(it.group_id);
        const now = new Date().toISOString();
        const sharedItem = {
          id: sharedId, item_type: 'habit', name: it.name,
          frequency_rule: it.frequency_rule, creator_category: it.catName, origin: originStamp(it.catId, it.catName),
          created_by: actor, created_at: now, updated_at: now,
          completions: [],
        };
        if (it.nextDue != null) sharedItem.next_due = it.nextDue;
        let onStaged;
        let wasStaged = false;
        const stagedP = new Promise(resolve => { onStaged = () => { wasStaged = true; resolve(); }; });
        const upload = state.sharing.addSharedHabit(it.group_id, sharedItem, { onStaged });
        await Promise.race([stagedP, upload.then(() => {}, () => {})]);
        if (!wasStaged) throw new Error(`Could not stage "${it.name}" in the group`);
        const { data, error: ptrErr } = await state.db.from('habits').insert({
          name: '', frequency_rule: '', category: it.catName, category_id: it.catId, is_draft: 0,
          shared_id: sharedId, shared_group_id: it.group_id, next_due: it.nextDue,
        }).select().single();
        if (ptrErr) {
          state.sharing.deleteSharedHabit(it.group_id, sharedId).catch(() => {});
          throw new Error(ptrErr.message);
        }
        upload.then(() => {}, async () => {
          if (data?.id) await state.db.from('habits').delete().eq('id', data.id);
          await refreshHabits();
          showToast(`${t('habits.import_failed')} "${it.name}"`, 'error');
        });
      }
    },

    afterCreate: refreshHabits,
  });
};
