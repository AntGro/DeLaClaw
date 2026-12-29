// ===================================================================
// bucket-picker.js — Choosing a bucket, with its colour.
//
// A native <select> can carry neither a colour dot nor a button, so
// every bucket choice that used one read as a plain list of names and
// a masked bucket stayed dots with no eye of its own. This is the one
// custom picker instead: a trigger showing the current bucket as the
// tabs paint it (colour dot + name, bucketLabelHtml's dialect — the
// dot is the category, an edge never is) and a popover in the
// priority/privacy pickers' language, one row per bucket, tree path
// muted ahead of the name, the chosen row tinted with its own colour
// and checked.
//
// The caller owns the options and the choice: options arrive already
// segment-masked (privacyPathSegments), so a hidden name never reaches
// this module, let alone the DOM; a row whose path holds dots carries
// that path's eye beside it. Picking calls back with the value and
// nothing else — mutation, guards and read-only stay with the surface,
// whose trigger is a data-action like any other (so delegation blocks
// it in read-only before the picker can open). A surface repainting
// under an open picker closes it (closeBucketPicker): the popover
// lives on <body>, and a stale one would keep a revealed name in the
// DOM after the repaint masked it.
//
// Wired for the Group tab's Routing targets first, then swept over
// every other single bucket choice in the app: Welcome's quick-adds,
// the habit add/edit category, the TODO/habit/list inline edits, the
// section parents and the Memory deck pickers. What stays native is
// not a bucket choice of this shape — groups (no bucket colour),
// sorts, frequencies, timezones, the batch import's free-text
// category (it can name a bucket that does not exist yet) and its
// prompt checkboxes (many buckets, not one), and the extension popup
// (a different origin that can neither copy this DOM module verbatim
// nor reveal). Never a second picker.
// ===================================================================

import { lucideIcon } from './icons.js';
import { esc } from './utils.js';
import { t } from './i18n.js';
import { privacyEyeBtn, revealPrivacy, privacyPathSegments, privacyChainForNode, privacyLabelEyeKey, bucketDisplayName } from './privacy.js';

let _picker = null; // { el, trigger, cleanup }

/**
 * The closed picker: the current choice's dot and name in the box a
 * select used to be. `icon` replaces the dot where there is no bucket
 * colour to show (a target that no longer exists). The surface passes
 * its own data-action and data-* in `attrs`; this only paints.
 */
export function bucketPickerTriggerHtml({ label, color, icon, iconColor, ariaLabel, attrs = '', cls = '' }) {
  const mark = icon
    ? lucideIcon(icon, 14, iconColor || 'var(--red)')
    : `<span class="welcome-todo-cat-dot bucket-picker-dot" style="--cat-color:${esc(color)}"></span>`;
  return `<button type="button" class="bucket-picker-trigger ${cls}" ${attrs} aria-haspopup="listbox" aria-expanded="false" aria-label="${esc(ariaLabel || label)}" title="${esc(label)}">${mark}<span class="bucket-picker-trigger-name">${esc(label)}</span>${lucideIcon('chevron-down', 14, 'var(--muted)')}</button>`;
}

export function closeBucketPicker(restoreFocus = false) {
  if (!_picker) return;
  const { el, trigger, cleanup } = _picker;
  _picker = null;
  cleanup();
  el.remove();
  trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus && trigger.isConnected) trigger.focus();
}

/**
 * Open the picker under `trigger` (above it when the space below is
 * short, clamped to the viewport, the list scrolling inside itself).
 * Options: { value, name, path, color, eyeKey, separate } — `path` is
 * the muted ancestors ahead of the name, `separate` draws the divider
 * under the row (Shared above one's own buckets). `selectedValue` is
 * the standing choice, or null when none of the rows is it (a broken
 * target); the picker opens on it. Tapping the trigger again closes.
 * `options` may be a function, asked afresh on every open, so a
 * reveal never leaves the picker painting yesterday's dots. A row
 * may carry `icon` instead of a colour (Top level, a new deck, a
 * legacy name no bucket answers to). The eye is the picker's own,
 * everywhere: a reveal repaints the rows in place — the name where
 * the dots were, the picker still open on the same row — and never
 * repaints the surface behind, whose typed form state must survive
 * it. `onReveal` is only the caller's afterthought (a form field
 * repainting its trigger). While the biometric gate is prompting,
 * the outside-click, scroll and resize closers stand down, so the OS
 * prompt cannot take the picker with it; a cancelled or failed
 * verification reveals nothing and leaves the picker as it was.
 */
export function openBucketPicker(trigger, { options: optionsOrFn, selectedValue, onPick, onReveal }) {
  if (_picker?.trigger === trigger) { closeBucketPicker(); return; }
  closeBucketPicker();
  let options = typeof optionsOrFn === 'function' ? optionsOrFn() : optionsOrFn;
  if (!trigger || !options?.length) return;

  const el = document.createElement('div');
  el.className = 'priority-picker bucket-picker';
  el.id = 'bucketPickerPopover';
  el.setAttribute('role', 'listbox');
  const paintRows = () => {
    el.innerHTML = options.map(o => {
    const selected = selectedValue !== null && selectedValue !== undefined && o.value === selectedValue;
    return `<div class="bucket-picker-row${o.separate ? ' bucket-picker-separate' : ''}" style="--cat-color:${esc(o.color || 'var(--accent)')}">
        <button type="button" role="option" aria-selected="${selected}" tabindex="-1"
          class="priority-picker-option bucket-picker-option${selected ? ' active' : ''}" data-value="${esc(o.value)}">
          ${o.icon ? lucideIcon(o.icon, 14, o.iconColor || 'var(--muted)') : '<span class="welcome-todo-cat-dot bucket-picker-dot"></span>'}
          <span class="bucket-picker-text">${o.path ? `<span class="bucket-picker-path">${esc(o.path)} ></span>` : ''}<span class="bucket-picker-name">${esc(o.name)}</span></span>
          ${selected ? lucideIcon('check', 14, 'currentColor') : ''}
        </button>${o.eyeKey ? privacyEyeBtn(o.eyeKey) : ''}
      </div>`;
      }).join('');
    el.querySelectorAll('.privacy-eye-btn').forEach(b => { b.tabIndex = -1; });
  };
  paintRows();
  document.body.appendChild(el);

  // As wide as the trigger needs to read a path, never past the phone.
  // Fixed on <body>, above every modal, so no modal overflow can clip
  // it; re-run when a container the trigger lives in scrolls under it.
  const position = () => {
    const rect = trigger.getBoundingClientRect();
    const margin = 8, gap = 4;
    el.style.width = `${Math.min(Math.max(rect.width, 280), 320, window.innerWidth - margin * 2)}px`;
    const below = window.innerHeight - rect.bottom - gap - margin;
    const above = rect.top - gap - margin;
    const openAbove = el.scrollHeight > below && above > below;
    el.style.maxHeight = `${Math.max(120, openAbove ? above : below)}px`;
    el.style.left = `${Math.max(margin, Math.min(rect.left, window.innerWidth - el.offsetWidth - margin))}px`;
    el.style.top = `${openAbove ? Math.max(margin, rect.top - gap - el.offsetHeight) : rect.bottom + gap}px`;
    return rect;
  };
  position();
  trigger.setAttribute('aria-expanded', 'true');

  // Re-asked after a reveal repaints them. The eyes ride the roving
  // focus too (ArrowRight), never the tab order.
  let rows = [...el.querySelectorAll('.bucket-picker-option')];
  const focusRow = (i) => {
    rows.forEach((r, j) => { r.tabIndex = j === i ? 0 : -1; });
    rows[i]?.focus({ preventScroll: true });
    rows[i]?.scrollIntoView({ block: 'nearest' });
  };

  // The popover's own listeners: the rows carry no data-action (the
  // choice is the caller's callback), and the eye is handled here.
  let revealing = false;
  const onClick = async (e) => {
    if (_picker?.el !== el || revealing) return; // one pick, one callback; no pick under the gate
    const eye = e.target.closest('[data-action="privacy-reveal"]');
    if (eye) {
      // The eye reveals here, not through delegation: delegation
      // repaints the view, which closed this popover and made the
      // reader reopen it to see the name they just asked for (and
      // would take a modal's typed form with it). Rows repaint in
      // place on fresh options, focus back on the row the eye rode.
      e.stopPropagation();
      const idx = rows.indexOf(eye.closest('.bucket-picker-row')?.querySelector('.bucket-picker-option'));
      revealing = true;
      let ok = false;
      try { ok = await revealPrivacy(eye.dataset.privacyKey, { rerender: false }); }
      finally { revealing = false; }
      if (!ok || _picker?.el !== el) return; // gate refused: dots stand, picker stands
      onReveal?.();
      options = typeof optionsOrFn === 'function' ? optionsOrFn() : options;
      paintRows();
      rows = [...el.querySelectorAll('.bucket-picker-option')];
      position();
      focusRow(Math.max(0, Math.min(idx, rows.length - 1)));
      return;
    }
    const row = e.target.closest('.bucket-picker-option');
    if (!row) return;
    const value = row.dataset.value;
    closeBucketPicker();
    onPick?.(value);
  };
  const onDocClick = (e) => {
    if (revealing) return; // the gate prompt is up: blur and stray clicks are not a dismissal
    if (trigger.contains(e.target) || el.contains(e.target)) return;
    closeBucketPicker();
  };
  // A page scroll detaches a fixed popover from its trigger and
  // closes it; a scroll inside the list is the list being read. A
  // container the trigger lives in — a modal scrolling internally, a
  // bucket's task list — moves the trigger, so the picker follows it
  // instead of dying on the first wheel tick, and closes only once
  // the trigger itself has scrolled out of the viewport.
  const onScroll = (e) => {
    if (revealing) return;
    if (el.contains(e.target)) return;
    if (e.target !== document) {
      // Some other box scrolling — a text input re-centring its own
      // text on blur does exactly this — moves nothing here.
      if (e.target?.contains?.(trigger)) {
        const rect = position();
        if (rect.bottom < 0 || rect.top > window.innerHeight) closeBucketPicker();
      }
      return;
    }
    if (!el.contains(e.target)) closeBucketPicker();
  };
  const onResize = () => { if (!revealing) closeBucketPicker(); };
  // Roving focus as the kebab menu has it, plus the typeahead a native
  // select gave: a letter steps to the next bucket it starts, judged
  // on the painted name, so a masked bucket answers nothing.
  let typed = '', typedAt = 0;
  const onKey = (e) => {
    if (revealing) return;
    if (e.key === 'Escape') { e.preventDefault(); closeBucketPicker(true); return; }
    if (e.key === 'Tab') { closeBucketPicker(true); return; }
    const eye = document.activeElement?.closest?.('.privacy-eye-btn');
    const row = eye ? eye.closest('.bucket-picker-row')?.querySelector('.bucket-picker-option') : document.activeElement;
    const idx = rows.indexOf(row);
    if (e.key === 'ArrowRight' && !eye) {
      const btn = rows[idx]?.closest('.bucket-picker-row')?.querySelector('.privacy-eye-btn');
      if (btn) { e.preventDefault(); btn.focus(); }
      return;
    }
    if (e.key === 'ArrowLeft' && eye) { e.preventDefault(); focusRow(idx); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      if (e.key === 'Home') focusRow(0);
      else if (e.key === 'End') focusRow(rows.length - 1);
      else if (e.key === 'ArrowDown') focusRow(idx < 0 ? 0 : (idx + 1) % rows.length);
      else focusRow(idx < 0 ? rows.length - 1 : (idx - 1 + rows.length) % rows.length);
      return;
    }
    if (e.key.length !== 1 || e.metaKey || e.ctrlKey || e.altKey) return;
    const now = Date.now();
    typed = now - typedAt > 700 ? e.key : typed + e.key;
    typedAt = now;
    const names = options.map(o => String(o.name || '').toLowerCase());
    const order = rows.map((_, i) => (Math.max(idx, 0) + (typed.length === 1 ? 1 : 0) + i) % rows.length);
    const hit = order.find(i => names[i].startsWith(typed.toLowerCase()));
    if (hit !== undefined) { e.preventDefault(); focusRow(hit); }
  };
  el.addEventListener('click', onClick);
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onKey);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onResize);
  _picker = { el, trigger, cleanup: () => {
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onResize);
  } };

  const selected = rows.findIndex(r => r.getAttribute('aria-selected') === 'true');
  focusRow(selected >= 0 ? selected : 0);
}

/** One tree node as a picker row: segment-masked path, its own
 *  colour (the caller's fallback where the row stores none), and the
 *  eye of any dots in that path. Memory, which has no masking, paints
 *  its decks itself rather than borrow a chain that does not exist. */
export function bucketNodeOption(table, node, byId, { color, emptyIsGeneral = true } = {}) {
  const segments = privacyPathSegments(table, node, byId,
    (n) => bucketDisplayName(n.row, { emptyIsGeneral }));
  return {
    value: node.id,
    name: segments[segments.length - 1] || '',
    path: segments.slice(0, -1).join(' > '),
    color: color || node.row.color,
    eyeKey: privacyLabelEyeKey(privacyChainForNode(table, node.id, byId)),
  };
}

/** The section parents' first row: no bucket, so no dot. */
export function bucketRootOption() {
  return { value: '', name: t('common.section_root'), icon: 'home', separate: true };
}

// ── The form field ───────────────────────────────────────────────────
// Most bucket choices are not Routing's instant mutation but a field
// in a form read at save time, which is what the native <select> was.
// mountBucketPicker turns a placeholder into that field: the trigger,
// plus a hidden input carrying the value under the id the surface
// already reads, so save paths, defaults and validation do not move.
// The trigger's data-action goes through delegation like any other,
// so read-only blocks it before the picker can open; the field itself
// mutates nothing, and a pick lands once (the popover closes before
// the callback), so a surface's own save guard stays the only guard
// the choice needs. `options` is a function asked afresh on open and
// on repaint. A value no option answers to falls to the first option,
// exactly where a select with no selected option sat.
const _fields = new WeakMap(); // trigger -> control

export function mountBucketPicker(el, { id = '', options, value, ariaLabel = '', cls = '', onPick } = {}) {
  if (!el) return null;
  const fresh = () => (typeof options === 'function' ? options() : options) || [];
  el.classList.add('bucket-picker-field');
  el.innerHTML = `<input type="hidden"${id ? ` id="${esc(id)}"` : ''}>`;
  const input = el.querySelector('input');
  const control = { el, input, trigger: null, onPick, fresh, ariaLabel, cls,
    get value() { return input.value; } };
  const paint = () => {
    const opts = fresh();
    const chosen = opts.find(o => o.value === input.value) || opts[0];
    if (chosen) input.value = chosen.value;
    const label = chosen ? (chosen.path ? `${chosen.path} > ${chosen.name}` : chosen.name) : '';
    const old = control.trigger;
    const holder = document.createElement('span');
    holder.innerHTML = bucketPickerTriggerHtml({
      label, color: chosen?.color, icon: chosen?.icon,
      iconColor: chosen?.icon ? (chosen.iconColor || 'var(--muted)') : undefined,
      ariaLabel: ariaLabel ? `${ariaLabel}: ${label}` : label,
      attrs: 'data-action="open-bucket-picker"', cls,
    });
    const painted = holder.firstElementChild;
    if (old) {
      // Repaint in place: an open popover anchors to this element,
      // and tapping it again must still be the tap that closes.
      old.className = painted.className;
      old.innerHTML = painted.innerHTML;
      old.setAttribute('aria-label', painted.getAttribute('aria-label'));
      old.title = painted.title;
      return;
    }
    control.trigger = painted;
    _fields.set(control.trigger, control);
    // The keys a select answered on its closed box. Opening still
    // goes through the trigger's click, so delegation's read-only
    // gate is the one door; Enter here opens rather than saving the
    // inline edit around it, and never reaches that edit's handler.
    control.trigger.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault(); e.stopPropagation();
      control.trigger.click();
    });
    el.appendChild(control.trigger);
  };
  control.refresh = paint;
  control.setValue = (v) => { input.value = v ?? ''; paint(); };
  input.value = value ?? '';
  paint();
  return control;
}

/** Delegation's one case for every field trigger. */
export function openBucketPickerField(trigger) {
  const control = _fields.get(trigger);
  if (!control) return;
  control.refresh(); // a reveal since the paint must not leave dots standing
  openBucketPicker(control.trigger, {
    options: control.fresh,
    selectedValue: control.input.value,
    onReveal: () => control.refresh(),
    onPick: (value) => {
      control.setValue(value);
      control.trigger.focus({ preventScroll: true });
      control.onPick?.(value);
    },
  });
}
window.openBucketPickerField = openBucketPickerField;
