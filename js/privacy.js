// ===================================================================
// privacy.js — On-screen privacy masking: the shared UI half.
//
// privacy-pure.js owns inheritance and the session reveal set; this
// module owns everything a renderer or a click needs: the fixed
// placeholder, the eye button, the three-state popover behind the
// kebab/row actions, and the reveal lifecycle (a reveal re-hides
// after a minute, and main.js clears every reveal on tab switch).
//
// Masking is real absence, not blur: renderers ask isMasked() before
// they interpolate, so hidden text never reaches the DOM in any form
// — no text nodes, title attributes, aria-labels or data attributes.
// ===================================================================

import state, { SHARED_CATEGORY } from './state.js';
import { t } from './i18n.js';
import { lucideIcon } from './icons.js';
import { esc, showToast, copyTextToClipboard } from './utils.js';
import {
  normalizePrivacy, privacyKey, privacyChainForNode, isMasked,
  revealPrivacyKey, clearPrivacyReveals, hasPrivacyReveals,
} from './privacy-pure.js';
import { ensurePrivacyUnlocked, setPrivacyGateLockHandler } from './privacy-gate.js';

export {
  normalizePrivacy, privacyKey, privacyEntry, privacyChainForNode,
  privacyChainForItem, resolvePrivacy, isChainHidden, isMasked,
  isPrivacyKeyRevealed, hasPrivacyReveals, privacyLabelEyeKey,
} from './privacy-pure.js';

/** Fixed width on purpose: the placeholder must not leak length. */
export const PRIVACY_MASK = '••••••••';

/** How long a reveal stays open without another reveal. */
const REVEAL_IDLE_MS = 60 * 1000;

// main.js registers the render routes, so this module never imports a
// view (every view imports this one).
let _hooks = { rerenderCurrent: null, rerenderAll: null, refreshTable: null };
export function setPrivacyHooks(hooks) {
  _hooks = { ..._hooks, ...(hooks || {}) };
}

export function privacyMaskHtml() {
  const label = esc(t('privacy.hidden_content'));
  return `<span class="privacy-mask" role="img" aria-label="${label}" title="${label}">${PRIVACY_MASK}</span>`;
}

/**
 * The eye on a masked row or header. `key` is "table:id" of the row
 * whose eye this is, so a bucket's eye reveals its whole subtree
 * (every descendant's chain passes through the bucket's key).
 */
export function privacyEyeBtn(key, cls = '') {
  const label = esc(t('privacy.reveal'));
  return `<button type="button" class="privacy-eye-btn ${cls}" data-action="privacy-reveal" data-privacy-key="${esc(key)}" title="${label}" aria-label="${label}">${lucideIcon('eye', 15, 'currentColor')}</button>`;
}

/**
 * The privacy entry in a kebab / row-action set. It carries only the
 * table, the id and the current explicit setting — never content —
 * and the icon reflects that explicit setting, not the inherited
 * one, because the popover edits the explicit setting.
 */
export function privacyActionBtn(table, row, cls = '') {
  if (!row || row.id == null) return '';
  const current = normalizePrivacy(row.privacy) || 'inherit';
  const label = esc(t('privacy.title'));
  const icon = current === 'hidden' ? 'eye-off' : 'eye';
  return `<button type="button" class="${cls}" data-action="privacy-open" data-privacy-table="${esc(table)}" data-privacy-id="${esc(row.id)}" data-privacy-current="${current}" title="${label}" aria-label="${label}">${lucideIcon(icon, 15, 'currentColor')}</button>`;
}

/**
 * A bucket/section path with each masked segment replaced, segment by
 * segment: a visible bucket inside a hidden section is
 * ["••••••••", "Bucket"], so a picker can mute the ancestors ahead of
 * the name without ever holding what the user hid. `labelFor` supplies
 * a node's plain name.
 */
export function privacyPathSegments(table, node, byId, labelFor = (n) => n.row.name ?? '') {
  if (!node) return [];
  const nodes = [];
  const seen = new Set();
  let cur = node;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    nodes.unshift(cur);
    cur = cur.parentId && byId ? byId.get(cur.parentId) : null;
  }
  return nodes.map(n => isMasked(privacyChainForNode(table, n.id, byId)) ? PRIVACY_MASK : labelFor(n));
}

/** The same path as one label, for category pickers and headers. */
export function privacyPathLabel(table, node, byId, labelFor) {
  return privacyPathSegments(table, node, byId, labelFor).join(' > ');
}

/**
 * A bucket/section row's plain display name. The protected General
 * row is stored as '' and the shared bucket as '__shared__' (an
 * ordinary row for lists, protected for categories); both read
 * through i18n, so a label never shows the stored sentinel. Lists
 * have no General, so callers there pass emptyIsGeneral: false.
 */
export function bucketDisplayName(row, { emptyIsGeneral = true } = {}) {
  if (!row) return emptyIsGeneral ? t('common.category_default') : '';
  if (row.name === SHARED_CATEGORY) return t('sharing.shared');
  if (!row.name) return emptyIsGeneral ? t('common.category_default') : '';
  return row.name;
}

/**
 * The bucket label every surface shares: Welcome's group headings,
 * the calendar day panel's, and the Group index's category headers.
 * `name` arrives segment-masked from privacyPathLabel, so a visible
 * section above a hidden bucket still reads normally. `eyeKey` comes
 * from privacyLabelEyeKey over the bucket's chain: the bucket's own
 * key when it's masked, the nearest masked ancestor's when only a
 * path segment is dots, and null when nothing in the path is hidden.
 * Either eye reveals a whole subtree for the session. The bucket
 * picker (bucket-picker.js) paints the same dot and eye in its rows,
 * on every single bucket choice — none is a native <select> any more,
 * whose <option> can't hold a button.
 */
export function bucketLabelHtml(color, name, eyeKey) {
  return `<div class="welcome-todo-cat-label" style="--cat-color:${color}"><span class="welcome-todo-cat-dot"></span><span class="bucket-label-name">${esc(name)}</span>${eyeKey ? privacyEyeBtn(eyeKey) : ''}</div>`;
}

// ── Reveal lifecycle ─────────────────────────────────────────────────

let _revealTimer = null;

function armRevealTimer() {
  clearTimeout(_revealTimer);
  _revealTimer = setTimeout(() => {
    if (!hasPrivacyReveals()) return;
    clearPrivacyReveals();
    // Re-render, don't just forget: the revealed text is sitting in
    // the DOM until a renderer replaces it with the placeholder.
    _hooks.rerenderCurrent?.();
  }, REVEAL_IDLE_MS);
}

/**
 * Reveal one item/bucket/section for this session and repaint — the
 * one chokepoint every reveal path goes through: the eyes, editing
 * (inline, modal, completion note), attaching a file. When the
 * biometric gate is on and the thing is actually masked, the
 * platform verifies the user first (privacy-gate.js); a refusal
 * reveals nothing and resolves false, and callers that were about to
 * show content (an editor prefilled with the real text) must stop.
 * `masked` defaults true because an eye only exists on masked
 * content; edit paths pass their chain's verdict, so editing
 * something visible never prompts.
 */
export async function revealPrivacy(key, { rerender = true, masked = true } = {}) {
  if (!key) return false;
  if (masked && !await ensurePrivacyUnlocked()) return false;
  revealPrivacyKey(key);
  armRevealTimer();
  if (rerender) _hooks.rerenderCurrent?.();
  return true;
}

const _pendingContentCopies = new Set();

/**
 * Copy an item's content to the clipboard behind the same gate as
 * edit/attach and the list JSON export: when the item is masked, the
 * copy runs through revealPrivacy first, and a gate refusal copies
 * nothing and shows nothing copied — an ungated copy would defeat
 * masking entirely, since the clipboard leaves the app with the real
 * text. A visible (or already session-revealed) item copies directly.
 * The pending set makes a double tap one copy (AGENTS 1.2).
 */
export async function copyContentGated({ key, masked, text }) {
  if (!key || _pendingContentCopies.has(key)) return false;
  _pendingContentCopies.add(key);
  try {
    if (!await revealPrivacy(key, { rerender: false, masked })) return false;
    if (!await copyTextToClipboard(text)) {
      showToast(t('common.copy_failed'), 'error');
      return false;
    }
    showToast(t('common.copied'), 'success');
    return true;
  } catch (e) {
    console.warn('copyContentGated:', e);
    return false;
  } finally {
    _pendingContentCopies.delete(key);
  }
}

// The gate re-locking clears every reveal and repaints, exactly like
// the idle minute: forgotten without a repaint, the text would sit
// in the DOM behind a locked gate.
setPrivacyGateLockHandler(() => {
  if (!hasPrivacyReveals()) return;
  clearReveals();
  _hooks.rerenderCurrent?.();
});

/**
 * Drop every reveal. main.js calls this on tab switch and re-renders
 * the view being left, since a hidden tab keeps its old DOM.
 */
export function clearReveals() {
  clearTimeout(_revealTimer);
  _revealTimer = null;
  clearPrivacyReveals();
}

// ── The three-state popover ──────────────────────────────────────────

const _pendingPrivacy = new Set();

function closePrivacyPopover() {
  document.getElementById('privacyPopover')?.remove();
  document.removeEventListener('click', closePrivacyPopover);
  window.removeEventListener('scroll', closePrivacyPopover, { capture: true });
}

function openPrivacyPopover(btn) {
  const table = btn?.dataset.privacyTable;
  const id = btn?.dataset.privacyId;
  if (!table || !id) return;
  const wasOpen = !!document.getElementById('privacyPopover');
  closePrivacyPopover();
  if (wasOpen) return;
  const current = btn.dataset.privacyCurrent || 'inherit';
  // Anchor to the visible kebab when the choice came from a menu clone.
  const anchor = btn._actionsAnchor || btn;
  const rect = anchor.getBoundingClientRect();

  const pop = document.createElement('div');
  pop.className = 'priority-picker privacy-popover';
  pop.id = 'privacyPopover';
  pop.setAttribute('role', 'menu');
  const options = [
    { key: 'inherit', icon: 'circle-off', label: t('privacy.inherit'), hint: t('privacy.inherit_hint') },
    { key: 'hidden', icon: 'eye-off', label: t('privacy.hidden'), hint: t('privacy.hidden_hint') },
    { key: 'visible', icon: 'eye', label: t('privacy.visible'), hint: t('privacy.visible_hint') },
  ];
  pop.innerHTML = `<div class="privacy-popover-title">${esc(t('privacy.title'))}</div>` + options.map(o => `
    <button type="button" role="menuitemradio" aria-checked="${o.key === current}"
      class="priority-picker-option privacy-option${o.key === current ? ' active' : ''}"
      data-action="privacy-set" data-privacy-table="${esc(table)}" data-privacy-id="${esc(id)}" data-privacy-value="${o.key}" data-privacy-current="${current}">
      ${lucideIcon(o.icon, 15, 'currentColor')}
      <span class="privacy-option-text"><span>${esc(o.label)}</span><small>${esc(o.hint)}</small></span>
      ${o.key === current ? lucideIcon('check', 14) : ''}
    </button>`).join('');
  document.body.appendChild(pop);
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  let left = Math.max(8, Math.min(rect.left, window.innerWidth - pw - 8));
  let top = rect.bottom + 4;
  if (top + ph > window.innerHeight - 8) top = Math.max(8, rect.top - ph - 4);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  pop.querySelector('.privacy-option.active, .privacy-option')?.focus();
  setTimeout(() => {
    document.addEventListener('click', closePrivacyPopover, { once: true });
    window.addEventListener('scroll', closePrivacyPopover, { once: true, capture: true });
  }, 0);
}

async function setPrivacy(el) {
  const { privacyTable: table, privacyId: id, privacyValue: value, privacyCurrent: current } = el?.dataset || {};
  if (!table || !id) return;
  // Unmasking by setting is a reveal with a longer life: 'visible'
  // always can show content, and dropping an explicit 'hidden' to
  // inherit can too. Hiding, and changes that can only hide or keep,
  // never prompt.
  if ((value === 'visible' || (value === 'inherit' && current === 'hidden'))
      && !await ensurePrivacyUnlocked()) { closePrivacyPopover(); return; }
  const key = privacyKey(table, id);
  if (_pendingPrivacy.has(key)) return; // one click → one write
  _pendingPrivacy.add(key);
  closePrivacyPopover();
  try {
    const { error } = await state.db.from(table)
      .update({ privacy: value === 'inherit' ? null : value }).eq('id', id);
    if (error) throw error;
    // Reload the affected data, then repaint EVERY view: a tab you
    // aren't looking at keeps its old DOM, and hiding something here
    // must not leave its text sitting in Welcome's markup.
    await _hooks.refreshTable?.(table);
    _hooks.rerenderAll?.();
  } catch (e) {
    console.warn('setPrivacy:', e);
    showToast(t('toast.failed_to_update'), 'error');
  } finally {
    _pendingPrivacy.delete(key);
  }
}

window.privacyReveal = (el) => revealPrivacy(el?.dataset?.privacyKey);
window.privacyOpen = (el) => openPrivacyPopover(el);
window.privacySet = (el) => { setPrivacy(el); };
