// ===================================================================
// SHARED ITEM UTILITIES — used by todos.js, habits.js, lists.js and flashcards.js
// ===================================================================

import { esc, showToast, isTouchDevice } from './utils.js';
import { t } from './i18n.js';
import { lucideIcon } from './icons.js';
import { bucketAddPosition } from './add-position-pure.js';
import db from './db.js';
import state from './state.js';

// ===================================================================
// SHARED DRAG STATE
// ===================================================================
export let isDragging = false;
export function setDragging(v) { isDragging = v; }

export const LONG_PRESS_MS = 150;
export const DRAG_THRESHOLD = 5;
export const DRAG_CLONE_SELECTOR = '[data-drag-clone="true"]';
export const DRAG_SOURCE_SELECTOR = '[data-drag-source="true"]';

const dragCleanupCallbacks = new Set();
let dragCleanupListenersBound = false;

export function markDragClone(clone) {
  clone.dataset.dragClone = 'true';
  clone.setAttribute('aria-hidden', 'true');
  return clone;
}

export function markDragSource(el) {
  if (el) el.dataset.dragSource = 'true';
}

export function unmarkDragSource(el) {
  if (el) delete el.dataset.dragSource;
}

function removeDragArtifacts() {
  document.querySelectorAll(DRAG_CLONE_SELECTOR).forEach(el => el.remove());
  document.querySelectorAll(DRAG_SOURCE_SELECTOR).forEach(el => {
    el.classList.remove('dragging');
    unmarkDragSource(el);
  });
  document.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
  document.body.style.userSelect = '';
  document.body.style.webkitUserSelect = '';
  document.body.classList.remove('item-drag-active');
  setDragging(false);
}

function runDragCleanups({ complete = false } = {}) {
  const callbacks = Array.from(dragCleanupCallbacks);
  for (const cleanup of callbacks) {
    try { cleanup({ complete }); }
    catch (e) { console.warn('Drag cleanup failed:', e); }
  }
  removeDragArtifacts();
}

function ensureDragCleanupListeners() {
  if (dragCleanupListenersBound) return;
  dragCleanupListenersBound = true;
  document.addEventListener('pointerup', () => runDragCleanups({ complete: true }));
  document.addEventListener('pointercancel', () => runDragCleanups({ complete: false }));
  document.addEventListener('contextmenu', () => runDragCleanups({ complete: false }));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) runDragCleanups({ complete: false });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') runDragCleanups({ complete: false });
  });
  window.addEventListener('blur', () => runDragCleanups({ complete: false }));
}

export function registerDragCleanup(cleanup) {
  ensureDragCleanupListeners();
  dragCleanupCallbacks.add(cleanup);
  return () => dragCleanupCallbacks.delete(cleanup);
}

// A browser's native long-press contextmenu can arrive after a drag has
// armed. Cancel that menu and keep the event from the document cleanup
// above; with no drag active, an ordinary right-click stays untouched.
export function suppressContextMenuWhileDragging(el, isDragActive, options) {
  el.addEventListener('contextmenu', e => {
    if (!isDragActive()) return;
    e.preventDefault();
    e.stopPropagation();
  }, options);
}

export function cleanupDragArtifacts() {
  runDragCleanups({ complete: false });
}

export function resetDragVisuals() {
  removeDragArtifacts();
}


// ── Pure touch row-action helpers ──
// On touch-first devices each item row shows at most two primary actions
// plus a kebab menu holding the rest. The preference lists below name, in
// order, the actions that may stay visible; the first two present win and
// everything else goes behind the menu. Keys are a button's data-action
// value, or 'tr-expand-toggle' for the text expand button (which carries
// no data-action). Welcome rows use welcome-* variants of the same
// actions, and calendar day rows calendar-* ones, so every spelling
// is listed. Returns indices, so the caller
// applies the split positionally even when two buttons share a key.
const TOUCH_PRIMARY_ACTIONS = {
  todo: ['toggle-todo', 'welcome-toggle-todo', 'calendar-toggle-todo', 'edit-todo-inline', 'calendar-edit-row'],
  habit: ['mark-habit-done', 'welcome-mark-habit-done', 'calendar-habit-done', 'open-edit-habit-modal', 'edit-habit-inline', 'calendar-edit-row'],
  list: ['attach-to-list-item', 'edit-list-item-inline'],
  card: ['open-edit-flashcard', 'delete-flashcard'],
  text: ['start-text-practice-for-text', 'start-text-practice-all-chunks'],
  draft: ['request-proposal', 'start-inline-edit-draft', 'delete-draft'],
  event: ['calendar-event-edit'],
  birthday: ['calendar-birthday-edit'],
};
function splitRowActions(keys, primarySelectors) {
  const primary = [];
  const overflow = [];
  const used = new Set();
  (keys || []).forEach((key, i) => {
    if (primary.length < 2 && key && (primarySelectors || []).includes(key) && !used.has(key)) {
      primary.push(i);
      used.add(key);
    } else {
      overflow.push(i);
    }
  });
  return { primary, overflow };
}
// ── End pure touch row-action helpers ──

// Touch row-action compaction: on touch-first devices each row shows its
// two primary actions plus a kebab menu with the rest (see
// TOUCH_PRIMARY_ACTIONS). Runs inside initItemHoverDelay's touch branch,
// so every surface using it is covered (TODOs, Habits, Lists,
// Memory cards/texts/drafts, the Welcome focus rows, which use the
// welcome-* action variants, and calendar day rows, recognised by
// data-cal-type, events and birthdays included: their edit stays
// primary and the rest goes behind the kebab). A row with no config
// is left alone.
function touchPrimaryConfigFor(item) {
  const d = (item && item.dataset) || {};
  if (d.cardId) return TOUCH_PRIMARY_ACTIONS.card;
  if (d.draftId) return TOUCH_PRIMARY_ACTIONS.draft;
  if (d.textId) return TOUCH_PRIMARY_ACTIONS.text;
  if (d.todoId || d.calType === 'todo') return TOUCH_PRIMARY_ACTIONS.todo;
  if (d.habitId || d.calType === 'habit') return TOUCH_PRIMARY_ACTIONS.habit;
  if (d.calType === 'event') return TOUCH_PRIMARY_ACTIONS.event;
  if (d.calType === 'birthday') return TOUCH_PRIMARY_ACTIONS.birthday;
  if (d.itemId) return TOUCH_PRIMARY_ACTIONS.list;
  if (d.taskId) return TOUCH_PRIMARY_ACTIONS.task;
  return null;
}

function rowActionKey(btn) {
  if (btn.dataset && btn.dataset.action) return btn.dataset.action;
  if (btn.classList && btn.classList.contains('tr-expand-toggle')) return 'tr-expand-toggle';
  return null;
}

function compactRowActionsForTouch(item, actions) {
  if (!actions || actions.querySelector('.row-action-kebab')) return;
  const config = touchPrimaryConfigFor(item);
  if (!config) return;
  const buttons = [...actions.querySelectorAll(':scope > button')];
  if (buttons.length <= 2) return;
  const { primary, overflow } = splitRowActions(buttons.map(rowActionKey), config);
  if (!primary.length || !overflow.length) return;
  const overflowSet = new Set(overflow);
  buttons.forEach((btn, i) => {
    if (overflowSet.has(i)) btn.classList.add('row-action-overflow');
  });
  const kebab = document.createElement('button');
  kebab.type = 'button';
  kebab.className = 'row-action-kebab';
  kebab.title = t('common.more_actions');
  kebab.setAttribute('aria-label', t('common.more_actions'));
  kebab.setAttribute('aria-haspopup', 'menu');
  kebab.setAttribute('aria-expanded', 'false');
  kebab.setAttribute('aria-controls', 'rowActionsMenu');
  kebab.innerHTML = lucideIcon('more-vertical', 16);
  // stopPropagation: an event/birthday day row edits on row click via
  // delegation, and the kebab carries no data-action of its own — the
  // bubble would open the edit modal under the menu.
  kebab.addEventListener('click', (e) => { e.stopPropagation(); openRowActionsMenu(kebab, actions); });
  actions.appendChild(kebab);
}

// Header actions, in priority order: the first two present stay in
// the header and any extras sit behind one kebab. Hidden buttons keep
// their original data-action and ids; the shared menu clones them.
/**
 * The add-position entry in a bucket header's action set (it lands
 * in the kebab overflow on both surfaces). The label and icon state
 * the bucket's CURRENT quick-add landing spot; choosing it flips the
 * bucket's `add_position` to the other end (js/add-position-pure.js).
 * `idAttr` carries the caller's own id attribute (data-id on Lists,
 * data-category on TODOs) so delegation routes it like its siblings.
 */
export function addPositionBtn(row, fallback, action, idAttr, cls = '') {
  const pos = bucketAddPosition(row, fallback);
  const label = esc(t(pos === 'top' ? 'common.add_position_top' : 'common.add_position_bottom'));
  const icon = pos === 'top' ? 'arrow-up-to-line' : 'arrow-down-to-line';
  return `<button type="button" class="${cls}" data-action="${action}" ${idAttr} data-add-position="${pos}" title="${label}" aria-label="${label}">${lucideIcon(icon, 14)}</button>`;
}

export function overflowActionsHtml(buttons) {
  const present = (buttons || []).filter(Boolean);
  const visible = present.slice(0, 2).join('');
  const overflow = present.slice(2);
  if (!overflow.length) return visible;
  const label = esc(t('common.more_actions'));
  return `${visible}<span class="actions-overflow" hidden>${overflow.join('')}</span><button type="button" class="todo-cat-shortname-btn actions-kebab" data-action="open-actions-menu" title="${label}" aria-label="${label}" aria-haspopup="menu" aria-expanded="false" aria-controls="rowActionsMenu">${lucideIcon('more-vertical', 16)}</button>`;
}

// Single shared kebab menu (same popover pattern as the chunk panel in
// flashcards.js: fixed, positioned by the trigger, flipped above when
// space below is short, clamped to the viewport). Menu rows are clones of
// the row's own overflow buttons, so tapping one fires the same
// data-action via delegation; the clones keep only styling-free classes
// (the done/history size rules would leak into the menu rows).
let _rowActionsMenu = null;
let _rowActionsMenuCleanup = null;

function getRowActionsMenu() {
  if (!_rowActionsMenu) {
    _rowActionsMenu = document.createElement('div');
    _rowActionsMenu.id = 'rowActionsMenu';
    _rowActionsMenu.className = 'row-actions-menu';
    _rowActionsMenu.setAttribute('role', 'menu');
    // A menu choice fires its original action via delegation, then closes.
    _rowActionsMenu.addEventListener('click', () => closeRowActionsMenu(true));
    document.body.appendChild(_rowActionsMenu);
  }
  return _rowActionsMenu;
}

// restoreFocus: true when the menu was dismissed by keyboard (Escape/Tab)
// or by choosing an item — focus goes back to the kebab that opened it.
// Outside clicks and scrolls leave focus where the user put it.
function closeRowActionsMenu(restoreFocus = false) {
  if (_rowActionsMenu) {
    _rowActionsMenu.classList.remove('open');
    if (_rowActionsMenu._forKebab) {
      _rowActionsMenu._forKebab.setAttribute('aria-expanded', 'false');
      if (restoreFocus) _rowActionsMenu._forKebab.focus();
    }
  }
  if (_rowActionsMenuCleanup) {
    _rowActionsMenuCleanup();
    _rowActionsMenuCleanup = null;
  }
}

function openRowActionsMenu(kebab, actions) {
  const menu = getRowActionsMenu();
  const overflowBtns = [...actions.querySelectorAll(':scope > button.row-action-overflow, :scope > .actions-overflow > button')];
  if (!overflowBtns.length) return;
  // Tapping the kebab again closes the menu.
  if (menu.classList.contains('open') && menu._forActions === actions) {
    closeRowActionsMenu();
    return;
  }
  closeRowActionsMenu();
  menu._forActions = actions;
  menu._forKebab = kebab;
  menu.innerHTML = '';
  for (const [i, btn] of overflowBtns.entries()) {
    const clone = btn.cloneNode(true);
    clone.classList.remove('row-action-overflow', 'todo-done-btn', 'habit-done-btn', 'habit-history-btn');
    clone.classList.add('header-menu-item');
    // A handler that opens its own popover must anchor to the visible
    // kebab, not this clone inside a menu that closes on choice.
    clone._actionsAnchor = kebab;
    clone.setAttribute('role', 'menuitem');
    // Roving tabindex: only the first item is tabbable; arrows move focus.
    clone.tabIndex = i === 0 ? 0 : -1;
    const label = document.createElement('span');
    label.textContent = btn.title || btn.getAttribute('aria-label') || '';
    clone.appendChild(label);
    menu.appendChild(clone);
  }
  menu.classList.add('open');
  kebab.setAttribute('aria-expanded', 'true');
  const rect = kebab.getBoundingClientRect();
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  let left = Math.min(rect.left, window.innerWidth - mw - 8);
  left = Math.max(8, left);
  let top = rect.bottom + 4;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, rect.top - mh - 4);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  const onDocClick = (e) => {
    // The kebab click that opened the menu is still bubbling when this
    // listener is added; ignore clicks on the kebab itself.
    if (kebab.contains(e.target)) return;
    if (!menu.contains(e.target)) closeRowActionsMenu();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { closeRowActionsMenu(true); return; }
    // Tab closes the menu and hands focus back to the kebab first, so the
    // browser's default Tab step continues from the kebab (the menu sits
    // at the end of <body>, tabbing from inside it would jump away).
    if (e.key === 'Tab') { closeRowActionsMenu(true); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    const items = [...menu.querySelectorAll('[role="menuitem"]')];
    if (!items.length) return;
    const idx = items.indexOf(document.activeElement);
    let next = idx;
    if (e.key === 'ArrowDown') next = idx < 0 ? 0 : (idx + 1) % items.length;
    else if (e.key === 'ArrowUp') next = idx < 0 ? items.length - 1 : (idx - 1 + items.length) % items.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    e.preventDefault();
    items.forEach((it, i) => { it.tabIndex = i === next ? 0 : -1; });
    items[next].focus();
  };
  const onScroll = () => closeRowActionsMenu();
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onKey);
  window.addEventListener('scroll', onScroll, true);
  _rowActionsMenuCleanup = () => {
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('scroll', onScroll, true);
  };
  // Opening the menu moves focus to its first item, for keyboard and
  // pointer users alike (a button takes focus without opening a keyboard).
  menu.querySelector('[role="menuitem"]')?.focus();
}

export function openActionsMenu(kebab) {
  if (kebab?.parentElement) openRowActionsMenu(kebab, kebab.parentElement);
}
window.openActionsMenu = openActionsMenu;


// ===================================================================
// HOVER DELAY — show action buttons on hover / single-click
// ===================================================================
// Replaces the per-surface hover-delay inits
export function initItemHoverDelay(container, {
  itemSelector,
  actionsSelector,
  rowSelector,
  textSelector,
  editingSelector = '.task-edit-input',
  onDblClick,
}) {
  const isTouch = isTouchDevice();

  // Track currently-visible actions so tapping elsewhere hides them
  let _activeActionsItem = null;

  function hideActiveActions() {
    if (_activeActionsItem) {
      const a = _activeActionsItem.querySelector(actionsSelector);
      if (a) a.classList.remove('visible');
      _activeActionsItem = null;
    }
  }

  // Dismiss actions when tapping outside on touch devices
  if (isTouch) {
    document.addEventListener('click', (e) => {
      if (_activeActionsItem && !_activeActionsItem.contains(e.target)) {
        hideActiveActions();
      }
    });
  }

  container.querySelectorAll(itemSelector).forEach(item => {
    let hoverTimer = null;
    let clickTimer = null;
    const actions = item.querySelector(actionsSelector);
    const row = item.querySelector(rowSelector);
    const text = item.querySelector(textSelector);

    if (!isTouch) {
      // Desktop: hover & single-click → show action buttons
      if (actions && row) {
        item.addEventListener('mouseenter', () => {
          hoverTimer = setTimeout(() => {
            if (item.querySelector(editingSelector)) return;
            // A chunk panel open on this item owns the hover: revealing
            // the row actions would shift the bar under the panel.
            if (item.classList.contains('chunk-panel-open')) return;
            // Hovering a segment must open the panel, never the row
            // actions — even if the item timer fires first (both delays
            // are 2s, so the order is a race).
            if (item.querySelector('.tr-seg:hover')) return;
            actions.classList.add('visible');
          }, 2000);
        });

        item.addEventListener('mouseleave', () => {
          if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; }
          if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
          // While a chunk panel is open the actions are frozen: hiding
          // them here would shift the bar under the panel. The panel
          // close unfreezes them (hiding them if the pointer has left
          // the item by then).
          if (!item.classList.contains('chunk-panel-open')) actions.classList.remove('visible');
        });

        item.addEventListener('click', (e) => {
          if (e.target.closest(actionsSelector)) return;
          if (e.target.closest('.tr-seg')) return;
          if (item.querySelector(editingSelector)) return;
          if (clickTimer) clearTimeout(clickTimer);
          clickTimer = setTimeout(() => {
            actions.classList.add('visible');
            if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; }
          }, 150);
        });
      }
    } else {
      // Touch: single tap → toggle action buttons
      // Exclude taps on show-more/show-less buttons and action buttons themselves
      if (actions) {
        compactRowActionsForTouch(item, actions);
        item.addEventListener('click', (e) => {
          // Skip if tapping on action buttons, show-more/less, or while editing/dragging
          if (e.target.closest(actionsSelector)) return;
          if (e.target.closest('.show-more-btn')) return;
          if (e.target.closest('button')) return;
          if (item.querySelector(editingSelector)) return;
          if (isDragging) return;

          const isVisible = actions.classList.contains('visible');
          hideActiveActions();
          if (!isVisible) {
            actions.classList.add('visible');
            _activeActionsItem = item;
          }
        });
      }
    }

    // Double-click → inline edit (all devices)
    item.addEventListener('dblclick', (e) => {
      if (actions && e.target.closest(actionsSelector)) return;
      if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
      if (onDblClick) {
        e.preventDefault();
        onDblClick(item);
      }
    });
  });
}


// ===================================================================
// ITEM-LEVEL DRAG & DROP
// ===================================================================
// Replaces the per-surface drag-drop inits
export function initItemDragDrop(container, {
  itemSelector,
  excludeSelector = 'button, a, input, textarea, select',
  skipInsideSelector = null,
  idAttr,
  onReorder,
  crossContainerSelector = null,
  getContainerId = null,
  crossOnly = false,
  actionsSelector = null,
}) {
  cleanupDragArtifacts();
  let dragState = null;

  // Abort previous listeners on this container to prevent stacking
  if (container._itemDragAC) container._itemDragAC.abort();
  const ac = new AbortController();
  container._itemDragAC = ac;
  const sig = { signal: ac.signal };

  // Draggable rows are direct children. Descendant matches would make
  // insertBefore targets the container does not actually own.
  const itemsIn = (c) => Array.from(c.children).filter(el => el.matches(itemSelector));

  itemsIn(container).forEach(item => {
    if (skipInsideSelector && item.closest(skipInsideSelector)) return;
    item.style.touchAction = 'pan-y';
    item.setAttribute('draggable', 'false');
    let pressTimer = null;
    let startX = 0, startY = 0;
    let activated = false;
    let preventScroll = null;
    let unregisterCleanup = null;
    // A cross-container drop moves this same DOM row before the async
    // save/refresh replaces it, so the bound container can go stale.
    // Resolve the row's current valid parent for every press instead.
    let sourceContainer = container;
    const currentContainer = () => {
      const parent = item.parentElement;
      if (!item.isConnected || !parent) return null;
      return parent === container || (crossContainerSelector && parent.matches(crossContainerSelector)) ? parent : null;
    };

    const unregisterGlobalCleanup = () => {
      if (unregisterCleanup) {
        unregisterCleanup();
        unregisterCleanup = null;
      }
    };

    const cleanup = (wasDrag) => {
      unregisterGlobalCleanup();
      if (preventScroll) { item.removeEventListener('touchmove', preventScroll); preventScroll = null; }
      item.style.touchAction = 'pan-y';
      document.body.style.userSelect = '';
      document.body.style.webkitUserSelect = '';
      if (wasDrag) window.getSelection()?.removeAllRanges();
    };

    const finishDrag = async ({ complete = true } = {}) => {
      if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
      const active = dragState && dragState.el === item ? dragState : null;
      if (!active) { cleanup(false); return; }

      const ph = active.placeholder;
      if (!item.isConnected || !ph?.parentNode) complete = false;

      // Stop auto-scroll loop
      if (active.scrollRAF) { cancelAnimationFrame(active.scrollRAF); active.scrollRAF = null; }

      // The placeholder may have moved to a different container
      const dropContainer = (ph?.parentNode?.matches?.(crossContainerSelector || '____'))
        ? ph.parentNode : active.sourceContainer;

      // Build final order from the drop container
      let finalOrder = null;
      if (complete) {
        finalOrder = [];
        for (const child of dropContainer.children) {
          if (child === ph) finalOrder.push(active.id);
          else if (child === item) continue;
          else if (child.matches?.(itemSelector)) {
            finalOrder.push(child.dataset[idAttr]);
          }
        }
      }

      // Move item to placeholder position, then remove placeholder
      if (ph?.parentNode) {
        ph.parentNode.insertBefore(item, ph);
        ph.remove();
      }
      item.style.cssText = active.originalCssText || '';
      item.classList.remove('item-dragging');

      // Clear FLIP transforms on all containers' items
      if (crossContainerSelector) {
        document.querySelectorAll(crossContainerSelector).forEach(c => {
          itemsIn(c).forEach(el => { el.style.transition = ''; el.style.transform = ''; });
        });
      } else {
        itemsIn(active.sourceContainer).forEach(el => { el.style.transition = ''; el.style.transform = ''; });
      }

      try {
        if (active.pointerId && item.hasPointerCapture?.(active.pointerId)) item.releasePointerCapture(active.pointerId);
      } catch (_) {}

      // Detect change: either order changed within same container, or container changed
      const sourceId = getContainerId ? getContainerId(active.sourceContainer) : null;
      const targetId = getContainerId ? getContainerId(dropContainer) : null;
      const crossMove = sourceId != null && targetId != null && sourceId !== targetId;
      const orderChanged = complete && finalOrder && finalOrder.join('\x00') !== active.initialOrder.join('\x00');
      const changed = complete && (crossMove || orderChanged);

      dragState = null;
      setDragging(false);
      document.body.classList.remove('item-drag-active');
      cleanup(true);

      if (changed) {
        try {
          await onReorder(finalOrder, {
            draggedId: active.id,
            sourceContainerId: sourceId,
            targetContainerId: targetId,
            sourceContainer: active.sourceContainer,
            targetContainer: dropContainer,
          });
        } catch (e) { console.error('Item reorder failed:', e); }
      } else if (actionsSelector) {
        // Long press that ended in place — show action buttons as fallback
        const actions = item.querySelector(actionsSelector);
        if (actions) actions.classList.add('visible');
      }
    };

    const cancelDrag = () => { void finishDrag({ complete: false }); };

    // Prevent native drag ghost
    item.addEventListener('dragstart', e => e.preventDefault(), sig);
    suppressContextMenuWhileDragging(item, () => dragState?.el === item, sig);

    item.addEventListener('pointerdown', e => {
      if (state.readOnlyMode) return; // read-only: no drag / move
      if (e.target.closest(excludeSelector)) return;
      if (dragState) return;
      if (e.button !== 0) return;
      sourceContainer = currentContainer();
      if (!sourceContainer) return;
      startX = e.clientX;
      startY = e.clientY;
      activated = false;

      unregisterGlobalCleanup();
      unregisterCleanup = registerDragCleanup(({ complete }) => {
        void finishDrag({ complete });
      });

      preventScroll = (ev) => { if (activated) ev.preventDefault(); };
      item.addEventListener('touchmove', preventScroll, { passive: false });

      pressTimer = setTimeout(() => {
        // A refresh may have replaced the row during the long press.
        sourceContainer = currentContainer();
        if (!sourceContainer) { pressTimer = null; cleanup(false); return; }
        activated = true;
        e.preventDefault();
        setDragging(true);
        document.body.classList.add('item-drag-active');
        document.body.style.userSelect = 'none';
        document.body.style.webkitUserSelect = 'none';

        const rect = item.getBoundingClientRect();
        const initialOrder = itemsIn(sourceContainer).map(el => el.dataset[idAttr]).filter(Boolean);
        const originalCssText = item.style.cssText;

        // Placeholder holds the gap
        const placeholder = document.createElement('div');
        placeholder.className = 'item-drag-placeholder';
        placeholder.style.cssText = `height:${rect.height}px;`;
        sourceContainer.insertBefore(placeholder, item);

        // Real item goes position:fixed
        item.style.position = 'fixed';
        item.style.left = rect.left + 'px';
        item.style.top = rect.top + 'px';
        item.style.width = rect.width + 'px';
        item.style.boxSizing = 'border-box';
        item.style.zIndex = '1000';
        item.style.transition = 'none';
        item.style.margin = '0';
        item.classList.add('item-dragging');

        dragState = {
          el: item,
          id: item.dataset[idAttr],
          offsetX: e.clientX - rect.left,
          offsetY: e.clientY - rect.top,
          pointerId: e.pointerId,
          placeholder,
          initialOrder,
          originalCssText,
          lastClientX: e.clientX,
          lastClientY: e.clientY,
          sourceContainer,
          activeContainer: sourceContainer,
          scrollRAF: null,
        };

        // Continuous auto-scroll loop during drag
        const scrollLoop = () => {
          if (!dragState || dragState.el !== item) return;
          const y = dragState.lastClientY;
          const edgeSize = 40;
          const ac = dragState.activeContainer || dragState.sourceContainer;
          const scrollable = ac.scrollHeight > ac.clientHeight;
          if (scrollable) {
            const cRect = ac.getBoundingClientRect();
            if (y < cRect.top + edgeSize && ac.scrollTop > 0) {
              ac.scrollTop -= 6;
            } else if (y > cRect.bottom - edgeSize && ac.scrollTop < ac.scrollHeight - ac.clientHeight) {
              ac.scrollTop += 6;
            }
          }
          // Always allow page-level scroll too
          if (y < edgeSize) window.scrollBy(0, -6);
          else if (y > window.innerHeight - edgeSize) window.scrollBy(0, 6);
          dragState.scrollRAF = requestAnimationFrame(scrollLoop);
        };
        dragState.scrollRAF = requestAnimationFrame(scrollLoop);

        try { item.setPointerCapture(e.pointerId); } catch (_) {}
      }, LONG_PRESS_MS);
    }, sig);

    item.addEventListener('pointermove', e => {
      if (pressTimer && !activated) {
        if (Math.abs(e.clientX - startX) > DRAG_THRESHOLD || Math.abs(e.clientY - startY) > DRAG_THRESHOLD) {
          clearTimeout(pressTimer);
          pressTimer = null;
          cleanup(false);
        }
        return;
      }
      if (!dragState || dragState.el !== item) return;
      if (!item.isConnected || !dragState.placeholder.parentNode) { cancelDrag(); return; }
      e.preventDefault();

      // Move the fixed item with cursor
      item.style.left = (e.clientX - dragState.offsetX) + 'px';
      item.style.top = (e.clientY - dragState.offsetY) + 'px';
      dragState.lastClientX = e.clientX;
      dragState.lastClientY = e.clientY;

      const ph = dragState.placeholder;

      // Determine active container (cross-container or original)
      let activeContainer = dragState.activeContainer;
      if (crossContainerSelector) {
        const allContainers = Array.from(document.querySelectorAll(crossContainerSelector));
        for (const c of allContainers) {
          const r = c.getBoundingClientRect();
          if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
            activeContainer = c;
            break;
          }
        }
        // If the cursor is between containers (e.g. over a header), also check
        // if it's within the parent card's bounds — use that card's list container
        if (activeContainer === dragState.activeContainer) {
          for (const c of allContainers) {
            const card = c.closest('.project-card, .list-bucket');
            if (card) {
              const r = card.getBoundingClientRect();
              if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
                activeContainer = c;
                break;
              }
            }
          }
        }
      }

      // Container changed — move placeholder to new container
      if (activeContainer !== dragState.activeContainer) {
        // FLIP: capture old positions in previous container
        const oldSiblings = itemsIn(dragState.activeContainer).filter(el => el !== item);
        const oldRects = new Map();
        oldSiblings.forEach(el => oldRects.set(el, el.getBoundingClientRect()));

        // Move placeholder to new container
        // crossOnly returning home: restore placeholder next to the fixed item
        if (crossOnly && activeContainer === dragState.sourceContainer) {
          dragState.sourceContainer.insertBefore(ph, item);
        } else {
          activeContainer.appendChild(ph);
        }
        dragState.activeContainer = activeContainer;

        // FLIP: animate old container siblings
        oldSiblings.forEach(el => {
          const oldR = oldRects.get(el);
          const newR = el.getBoundingClientRect();
          const dy = oldR.top - newR.top;
          if (Math.abs(dy) < 1) return;
          el.style.transition = 'none';
          el.style.transform = `translateY(${dy}px)`;
          requestAnimationFrame(() => {
            el.style.transition = 'transform 0.15s ease';
            el.style.transform = '';
          });
        });
      }

      // crossOnly: skip within-container reorder when still in the original container
      if (crossOnly && activeContainer === dragState.sourceContainer) return;

      // Find insertion point within active container — vertical only
      // Clamp to the container's visible scroll area so the placeholder
      // never lands among items scrolled out of view.
      const cRect = activeContainer.getBoundingClientRect();
      const siblings = itemsIn(activeContainer).filter(el => el !== item);
      let insertBefore = null;
      for (const sib of siblings) {
        const r = sib.getBoundingClientRect();
        if (r.top > cRect.bottom) { insertBefore = sib; break; }  // below visible area
        if (r.bottom < cRect.top) continue;                        // above visible area
        const midY = r.top + r.height / 2;
        if (e.clientY < midY) { insertBefore = sib; break; }
      }

      // "Already at target" check
      if (insertBefore) {
        if (ph.nextElementSibling === insertBefore) return;
      } else {
        let afterPh = ph.nextElementSibling;
        while (afterPh === item) afterPh = afterPh.nextElementSibling;
        if (!afterPh || !afterPh.matches?.(itemSelector)) return;
      }

      // FLIP: capture old positions
      const rects = new Map();
      siblings.forEach(el => rects.set(el, el.getBoundingClientRect()));

      // Move placeholder
      if (insertBefore) {
        activeContainer.insertBefore(ph, insertBefore);
      } else {
        activeContainer.appendChild(ph);
      }

      // Keep placeholder visible inside scrollable container
      const phR = ph.getBoundingClientRect();
      if (phR.top < cRect.top) {
        activeContainer.scrollTop -= (cRect.top - phR.top);
      } else if (phR.bottom > cRect.bottom) {
        activeContainer.scrollTop += (phR.bottom - cRect.bottom);
      }

      // FLIP: animate from old to new
      siblings.forEach(el => {
        const oldR = rects.get(el);
        const newR = el.getBoundingClientRect();
        const dy = oldR.top - newR.top;
        if (Math.abs(dy) < 1) return;
        el.style.transition = 'none';
        el.style.transform = `translateY(${dy}px)`;
        requestAnimationFrame(() => {
          el.style.transition = 'transform 0.15s ease';
          el.style.transform = '';
        });
      });
    }, sig);

    item.addEventListener('pointerup', () => { void finishDrag({ complete: true }); }, sig);
    item.addEventListener('pointercancel', cancelDrag, sig);
    item.addEventListener('lostpointercapture', cancelDrag, sig);
  });
}

// ===================================================================
// REORDER ITEMS — update sort_order from ordered ID array
// ===================================================================
export async function reorderItems({
  orderedIds,
  allItems,
  tableName,
  reinitFn,
}) {
  if (state.readOnlyMode) return; // read-only: no reorder (also skips the optimistic in-memory sort_order update)
  // Diff: only PATCH items whose sort_order actually changed
  const updates = [];
  orderedIds.forEach((id, i) => {
    const item = allItems.find(x => x.id === id);
    if (!item) return;
    if (Number(item.sort_order ?? 0) !== i) updates.push({ id, sort_order: i });
    item.sort_order = i; // optimistic in-memory update after diff
  });

  if (reinitFn) reinitFn();

  if (updates.length === 0) return;

  showToast(t('toast.reordered'), 'success');

  bulkSortOrder(tableName, updates)
    .catch(e => console.error(`${tableName} reorder sync failed:`, e));
}

// ===================================================================
// BULK SORT ORDER — single RPC when available, parallel PATCHes fallback
// ===================================================================
export async function bulkSortOrder(tableName, updates) {
  if (state.readOnlyMode) return; // read-only backstop (adapter rejects too)
  if (updates.length === 0) return;
  await db.bulkSortOrder(tableName, updates);
}
// ===================================================================
// INNER SCROLL POSITION CAPTURE / RESTORE
// ===================================================================
// When a grid is rebuilt via innerHTML, scrollable inner lists (task-list,
// todo-cat-list, list-item-list, birthday-bucket-list)
// lose their scrollTop. Capture before innerHTML, restore after.

const SCROLLABLE_LIST_SELECTOR = '.task-list, .todo-cat-list, .list-item-list, .birthday-bucket-list, .welcome-items, .cal-day-list, .cal-week-page .cal-chips';

function scrollContainerKey(el) {
  // Key by the container's own identity (same attributes as bucketKey):
  // keying by the nearest ancestor id made every list in a grid share
  // the grid id, so one tick snapped all lists to a single scroll
  // position. The ancestor id stays only as a fallback for containers
  // with no identity of their own.
  const own = bucketKey(el) || (el.dataset.date ? 'date:' + el.dataset.date : null);
  if (own) return own;
  const card = el.closest('[id]');
  if (card?.id) return 'id:' + card.id;
  return null;
}

export function captureInnerScrollPositions(gridEl) {
  const map = new Map();
  if (!gridEl) return map;
  gridEl.querySelectorAll(SCROLLABLE_LIST_SELECTOR).forEach(el => {
    if (el.scrollTop <= 0) return;
    const key = scrollContainerKey(el);
    if (key) map.set(key, el.scrollTop);
  });
  return map;
}

export function restoreInnerScrollPositions(gridEl, map) {
  if (!gridEl) return;
  if (map?.size) {
    gridEl.querySelectorAll(SCROLLABLE_LIST_SELECTOR).forEach(el => {
      const key = scrollContainerKey(el);
      if (key && map.has(key)) el.scrollTop = map.get(key);
    });
  }
  // Rebuilt elements lose their scroll-edge shadow classes; re-apply them
  // here — every list render goes through this restore, including first
  // renders (empty map) where positions have nothing to restore.
  refreshScrollEdgeShadows(gridEl);
}


// ===================================================================
// SCROLL-EDGE SHADOWS — more content above / below
// ===================================================================
// A gradient strip at the edge of a scrollable list signals that the
// list continues in that direction. Two classes on the scroller itself
// drive sticky overlay strips (CSS in style.css) that stay pinned to
// the edge and paint above the content scrolling under them. One
// delegated capture-phase scroll listener updates the classes on
// scroll; refreshScrollEdgeShadows re-applies them after a re-render
// recreates the elements.

// Hosts are flex-column scrollers only: a grid container must never
// be one — the ::before/::after strips become grid items there and
// displace the real cells (the Welcome calendar strip). The group
// conversation log and the group sidebar list ride the same cue but
// stay out of SCROLLABLE_LIST_SELECTOR: that selector also drives the
// grid capture/restore of inner scroll positions, and the log keeps
// its reader's place by its own logic (groups.js).
const SCROLL_EDGE_SELECTOR = SCROLLABLE_LIST_SELECTOR + ', .groups-messages-log, .groups-list';

// A shadow measurement is only valid for the size at which it was
// taken: a bucket card's height transition (or a window resize, or a
// font reflow) can change a scroller's height after the last scroll /
// render update and leave a stale class behind — a bottom shadow on a
// list with nothing to scroll, seen on nested buckets whose cards
// animate on render. The observer re-measures whenever a host's size
// changes. The class toggles cannot retrigger it: the strips are
// net-zero height and only their opacity changes.
let _scrollEdgeObserver = null;
const _scrollEdgeObserved = new WeakSet();
function observeScrollEdgeHost(el) {
  if (typeof ResizeObserver !== 'function' || _scrollEdgeObserved.has(el)) return;
  _scrollEdgeObserved.add(el);
  if (!_scrollEdgeObserver) {
    _scrollEdgeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (!entry.target.isConnected) { _scrollEdgeObserver.unobserve(entry.target); _scrollEdgeObserved.delete(entry.target); continue; }
        updateScrollEdgeShadows(entry.target);
      }
    });
  }
  _scrollEdgeObserver.observe(el);
}

export function updateScrollEdgeShadows(el) {
  if (!el || !(el instanceof Element)) return;
  // The host class carries the overlay strips (style.css): the shadow
  // must paint above the scrolled items, which an inset box-shadow on
  // the scroller itself can never do (it paints under the children).
  el.classList.add('scroll-edge-host');
  observeScrollEdgeHost(el);
  const canScroll = el.scrollHeight > el.clientHeight + 1;
  el.classList.toggle('scrollable--more-above', canScroll && el.scrollTop > 0);
  el.classList.toggle('scrollable--more-below', canScroll && el.scrollTop + el.clientHeight < el.scrollHeight - 1);
}

export function refreshScrollEdgeShadows(rootEl) {
  if (!rootEl) return;
  rootEl.querySelectorAll(SCROLL_EDGE_SELECTOR).forEach(updateScrollEdgeShadows);
}

let _scrollEdgeInit = false;
export function initScrollEdgeShadows() {
  if (_scrollEdgeInit) return;
  _scrollEdgeInit = true;
  window.addEventListener('scroll', (e) => {
    const t = e.target;
    if (t instanceof Element && t.matches(SCROLL_EDGE_SELECTOR)) updateScrollEdgeShadows(t);
  }, true);
  refreshScrollEdgeShadows(document);
}


// ===================================================================
// ITEM REMOVAL ANIMATION
// ===================================================================
// Smoothly collapses and fades an item out. Returns a Promise that
// resolves when the transition finishes (or after a safety timeout).
export function animateItemRemoval(el) {
  return new Promise(resolve => {
    if (!el) { resolve(); return; }
    const h = el.offsetHeight;
    // Lock current height so it can be transitioned to 0
    el.style.height = h + 'px';
    el.style.overflow = 'hidden';
    // eslint-disable-next-line no-unused-expressions
    el.offsetHeight; // force reflow
    el.classList.add('item-removing');
    let resolved = false;
    const done = () => { if (!resolved) { resolved = true; resolve(); } };
    el.addEventListener('transitionend', function handler(e) {
      if (e.propertyName === 'height') {
        el.removeEventListener('transitionend', handler);
        done();
      }
    });
    // Safety: resolve even if transitionend never fires
    setTimeout(done, 350);
    requestAnimationFrame(() => {
      el.style.height = '0';
    });
  });
}


// SCROLL TO & HIGHLIGHT
// ===================================================================
export function scrollToAndHighlight(element, color, durationMs = 1500) {
  if (!element) return;
  const header = document.querySelector('.app-header');
  if (header) {
    const headerBottom = header.getBoundingClientRect().bottom;
    const elementTop = element.getBoundingClientRect().top;
    const offset = elementTop - headerBottom - 8;
    window.scrollBy({ top: offset, behavior: 'smooth' });
  } else {
    element.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  if (color) {
    element.style.boxShadow = `0 0 0 2px ${color}`;
    setTimeout(() => { element.style.boxShadow = ''; }, durationMs);
  }
}


// ===================================================================
// INLINE TEXT EDIT — generic textarea-replace pattern
// ===================================================================
// Options:
//   maxLength    — textarea maxLength
//   saveFn(text) — called with trimmed new text on save
//   refreshFn()  — called after edit finishes (save or cancel)
//   extraEl      — optional DOM element appended below textarea (e.g. deadline row)
//   onStart()    — called before replacing span (e.g. expand parent)
//   onFinish()   — called after edit ends (e.g. restore parent)
//   collectExtra() — optional fn returning extra update data from extraEl
// Track the active inline edit so we can cancel it cleanly
let _activeInlineEdit = null;
let _inlineEditRefreshTimer = null;
let _datePickerJustClosed = false;
// Monotonic edit generation: incremented on every inlineEditText()
// start. A finishing edit refreshes only if its generation is still
// the latest — a newer edit may have started (and even finished)
// while this one faded out, and a stale refresh must not pre-empt
// or duplicate the newer edit's own refresh.
let _inlineEditGeneration = 0;

export function inlineEditText(spanEl, originalText, { maxLength, saveFn, refreshFn, extraEl, onStart, onFinish, collectExtra, multiline, containerEl }) {
  if (state.readOnlyMode) return; // read-only: no inline editing
  if (spanEl.dataset.editing) return;

  // Capture this edit's generation (see finishEdit): a refresh is
  // stale once any newer edit has started.
  const myGeneration = ++_inlineEditGeneration;

  // Cancel any other active inline edit first (discard + restore span)
  if (_activeInlineEdit) {
    _activeInlineEdit();
    _activeInlineEdit = null;
  }

  // Clear any deferred refresh timer (including one set by the cancel above or a prior blur)
  if (_inlineEditRefreshTimer) {
    clearTimeout(_inlineEditRefreshTimer);
    _inlineEditRefreshTimer = null;
  }

  spanEl.dataset.editing = 'true';

  const input = document.createElement('textarea');
  input.className = 'task-edit-input';
  input.value = originalText;
  input.rows = 1;
  input.style.resize = 'none';
  input.style.overflow = 'hidden';
  input.style.width = '100%';
  input.style.boxSizing = 'border-box';
  input.style.flex = 'none';
  if (maxLength) input.maxLength = maxLength;

  // Action buttons (Save + Cancel) at bottom-right of edit form
  const actionRow = document.createElement('div');
  actionRow.className = 'inline-edit-actions';
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'inline-edit-cancel-btn';
  cancelBtn.innerHTML = lucideIcon('x', 14) + ' ' + t('common.cancel');
  const confirmBtn = document.createElement('button');
  confirmBtn.type = 'button';
  confirmBtn.className = 'inline-edit-save-btn';
  confirmBtn.innerHTML = lucideIcon('check', 14) + ' ' + t('common.save');
  actionRow.appendChild(cancelBtn);
  actionRow.appendChild(confirmBtn);

  // Build edit root: textarea + optional extras + action row
  const wrapper = document.createElement('div');
  wrapper.className = 'todo-edit-wrapper';
  wrapper.appendChild(input);
  if (extraEl) wrapper.appendChild(extraEl);
  wrapper.appendChild(actionRow);
  const root = wrapper;

  if (onStart) onStart();

  function autoSize() {
    input.style.height = '0';
    input.style.height = input.scrollHeight + 'px';
  }

  let finished = false;
  const finishEdit = async (save, deferRefresh = false) => {
    if (finished) return;
    finished = true;
    if (_modalFocusWatcher) { clearInterval(_modalFocusWatcher); _modalFocusWatcher = null; }
    _activeInlineEdit = null;
    const trimmed = input.value.trim();
    if (save && trimmed && trimmed !== originalText) {
      const extra = collectExtra ? collectExtra() : undefined;
      await saveFn(trimmed, extra);
    } else if (save && collectExtra) {
      const extra = collectExtra();
      if (extra) await saveFn(originalText, extra);
    }
    if (onFinish) onFinish();
    if (_containerMousedownHandler && containerEl) {
      containerEl.removeEventListener('mousedown', _containerMousedownHandler, true);
    }
    delete spanEl.dataset.editing;

    // Fade out the edit wrapper, then restore the span
    root.classList.remove('inline-edit-visible');
    await new Promise(r => {
      const done = () => r();
      root.addEventListener('transitionend', function h(e) {
        if (e.propertyName === 'opacity') { root.removeEventListener('transitionend', h); done(); }
      });
      setTimeout(done, 200);
    });

    spanEl.textContent = save && trimmed ? trimmed : originalText;
    root.replaceWith(spanEl);

    // Refresh only if this is still the newest edit: a newer edit may
    // have started — and even finished — while this one faded out, and
    // the upfront clearTimeout cannot cover a timer that is only
    // created below, after the fade-out. The newer edit's own finish
    // refreshes instead. (_activeInlineEdit is not enough here: it is
    // cleared as soon as the newer edit starts finishing.)
    if (myGeneration !== _inlineEditGeneration) return;
    if (deferRefresh) {
      // Defer refresh — will be cancelled if another edit starts soon
      _inlineEditRefreshTimer = setTimeout(() => {
        _inlineEditRefreshTimer = null;
        if (myGeneration === _inlineEditGeneration) refreshFn();
      }, 350);
    } else {
      await refreshFn();
    }
  };

  // Register cancel function: discard + restore span, defer refresh (caller clears the timer)
  _activeInlineEdit = () => finishEdit(false, true);

  confirmBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    finishEdit(true);
  });
  cancelBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    finishEdit(false);
  });

  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !multiline) { e.preventDefault(); finishEdit(true); }
    if (e.key === 'Escape') { e.preventDefault(); finishEdit(false); }
  });
  input.addEventListener('input', autoSize);

  // Track whether the most recent mousedown was inside the container so the
  // focusout handler can distinguish "clicked empty space in the same item"
  // (should keep the edit open) from "clicked outside" (should cancel).
  let _clickedInsideContainer = false;
  let _modalFocusWatcher = null;
  // A visible modal overlay that does not contain the edit is a modal
  // ABOVE the edit. An overlay the edit lives inside does not count —
  // the calendar day panel is itself a modal overlay.
  const modalAboveEdit = () => [...document.querySelectorAll('.modal-overlay.visible')].some((m) => !m.contains(root));
  let _containerMousedownHandler = null;
  if (containerEl) {
    _containerMousedownHandler = () => { _clickedInsideContainer = true; setTimeout(() => { _clickedInsideContainer = false; }, 200); };
    containerEl.addEventListener('mousedown', _containerMousedownHandler, true);
  }

  // Native date/time-picker guard: on iOS, tapping "Done" blurs the date
  // input and moves focus to <body>, which would otherwise trigger
  // cancel. On desktop Chrome the picker has no confirm button, so
  // clicking outside to dismiss it can also land outside the edit
  // wrapper. Setting a short flag on date/time-input blur lets the
  // focusout handler skip cancellation.
  root.querySelectorAll('input[type="date"], input[type="datetime-local"], input[type="time"]').forEach(di => {
    di.addEventListener('blur', () => {
      _datePickerJustClosed = true;
      setTimeout(() => { _datePickerJustClosed = false; }, 300);
    });
  });

  // Blur anywhere inside the wrapper → cancel (delay lets button clicks register first)
  root.addEventListener('focusout', () => {
    // Snapshot whether a modal is above the edit at blur time: on the
    // mouse path the modal closes synchronously inside the click that
    // caused the blur, so by the deferred check below it is already
    // gone — the snapshot is what proves it was there.
    const modalAtBlur = modalAboveEdit();
    setTimeout(() => {
      if (finished) return;
      if (root.contains(document.activeElement)) return;
      // The bucket picker lives on <body>, so its rows are outside the
      // edit by construction: an open picker is the edit being used,
      // not left. A pick or Escape puts focus back on the trigger, and
      // a click that closed the picker first still cancels here.
      if (document.getElementById('bucketPickerPopover')) return;
      // If focus moved to another interactive element in the same item (e.g.
      // last-done date picker), keep the inline edit open.
      if (containerEl && containerEl.contains(document.activeElement)) return;
      // A modal ABOVE the edit defers the cancel (e.g. the
      // remove-attachment confirm spawned by the form's own controls):
      // the modal owns focus until it closes — don't cancel, and don't
      // pull focus back into the textarea behind it. A one-shot
      // watcher returns focus to the input once the modal is gone, so
      // click-away cancel keeps working afterwards. This check runs
      // before the refocus guards below, which would otherwise steal
      // the focus back.
      if (modalAtBlur || modalAboveEdit()) {
        if (!_modalFocusWatcher) {
          _modalFocusWatcher = setInterval(() => {
            if (finished || !modalAboveEdit()) {
              clearInterval(_modalFocusWatcher);
              _modalFocusWatcher = null;
              if (!finished) input.focus();
            }
          }, 100);
        }
        return;
      }
      // If the user clicked non-focusable space inside the item, keep open
      // and re-focus the input so the next outside click still triggers focusout.
      if (_clickedInsideContainer) { input.focus(); return; }
      // If a native date picker just closed (iOS Done / Chrome dismiss),
      // keep the edit open — the value landed in the input already.
      if (_datePickerJustClosed) { input.focus(); return; }
      finishEdit(false, true);
    }, 150);
  });
  if (extraEl) {
    extraEl.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !multiline) { e.preventDefault(); finishEdit(true); }
      if (e.key === 'Escape') { e.preventDefault(); finishEdit(false); }
    });
  }

  spanEl.replaceWith(root);
  requestAnimationFrame(() => {
    root.classList.add('inline-edit-visible');
    requestAnimationFrame(() => {
      autoSize();
      if (extraEl) {
        extraEl.querySelectorAll('textarea').forEach(ta => {
          ta.style.height = '0';
          ta.style.height = ta.scrollHeight + 'px';
        });
      }
      input.focus();
      // Place cursor at end; re-apply after a short delay for mobile
      // browsers where the soft keyboard can reset selection
      const placeCursorAtEnd = () => {
        const len = input.value.length;
        input.setSelectionRange(len, len);
      };
      placeCursorAtEnd();
      setTimeout(placeCursorAtEnd, 50);

      // Scroll the textarea into view within the scrollable task list
      // without changing the deck's maxHeight
      const parentList = input.closest('.task-list');
      if (parentList) {
        const parentRect = parentList.getBoundingClientRect();
        const inputRect = input.getBoundingClientRect();
        if (inputRect.bottom > parentRect.bottom) {
          parentList.scrollTop += (inputRect.bottom - parentRect.bottom) + 16;
        } else if (inputRect.top < parentRect.top) {
          parentList.scrollTop -= (parentRect.top - inputRect.top) + 16;
        }
      }
    });
  });
}


// ===================================================================
// NAV BUTTON REORDER — sortable drag-and-drop for category-nav-btn pills
// ===================================================================
// Shared across all pages. Long-press a nav pill to pick it up; other
// pills slide apart with CSS transitions to show where it will land.
// Drop to commit. `onReorder(orderedIds)` receives the full new order.
export function initNavBtnReorder(containerId, { idAttr, onReorder, skipIds, crossDrop } = {}) {
  const container = document.getElementById(containerId);
  if (!container) return;
  const allBtns = () => Array.from(container.querySelectorAll('.category-nav-btn'));
  // With crossDrop, even a single chip is a valid drag source (it can
  // be dragged OUT to another row), so the usual <2 early return —
  // which exists for pure reordering — does not apply.
  if (allBtns().length < 2 && !crossDrop) return;

  let dragState = null;

  const draggableBtns = allBtns().filter(b => {
    const id = b.dataset[idAttr];
    return id && !(skipIds && skipIds.has(id));
  });

  draggableBtns.forEach(btn => {
    const entityId = btn.dataset[idAttr];
    let pressTimer = null;
    let startX = 0, startY = 0;
    let activated = false;
    let preventScroll = null;
    let unregisterCleanup = null;

    const unregisterGlobalCleanup = () => {
      if (unregisterCleanup) { unregisterCleanup(); unregisterCleanup = null; }
    };

    const cleanup = (wasDrag) => {
      unregisterGlobalCleanup();
      if (preventScroll) { btn.removeEventListener('touchmove', preventScroll); preventScroll = null; }
      document.body.style.userSelect = '';
      document.body.style.webkitUserSelect = '';
      if (wasDrag) window.getSelection()?.removeAllRanges();
    };

    const finishDrag = async ({ complete = true } = {}) => {
      if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
      const active = dragState && dragState.el === btn ? dragState : null;
      if (!active) { cleanup(false); return; }

      const ph = active.placeholder;
      if (active.hlEl) { active.hlEl.classList.remove('nav-drop-target'); active.hlEl = null; }
      // Cross-container drop: read the insertion anchor from the
      // placeholder's position in the TARGET row before it is removed.
      const cross = complete ? active.crossTarget : null;
      let crossBeforeId = null;
      if (cross && cross.row && ph?.parentNode === cross.row) {
        let sib = ph.nextElementSibling;
        while (sib === btn) sib = sib.nextElementSibling;
        if (sib?.classList?.contains('category-nav-btn')) crossBeforeId = sib.dataset[idAttr] || null;
      }

      // Build final order from placeholder position
      let finalOrder;
      if (complete && ph?.parentNode === container) {
        finalOrder = [];
        for (const child of container.children) {
          if (child === ph) finalOrder.push(entityId);
          else if (child === btn) continue;
          else if (child.classList.contains('category-nav-btn')) {
            finalOrder.push(child.dataset[idAttr]);
          }
        }
      }

      // Suppress the click event the browser fires after pointerup —
      // without this, delegation.js would navigate to the category.
      // Self-cleans after 400ms so it never eats a later deliberate click.
      function suppress(ev) {
        ev.stopPropagation();
        ev.preventDefault();
        document.removeEventListener('click', suppress, true);
        clearTimeout(suppressTimer);
      }
      document.addEventListener('click', suppress, true);
      const suppressTimer = setTimeout(() => {
        document.removeEventListener('click', suppress, true);
      }, 400);

      // Move button to placeholder's DOM position, then remove placeholder.
      // This way the button reappears at its new spot — no flash at the old one.
      if (ph?.parentNode === container) container.insertBefore(btn, ph);
      if (ph?.parentNode) ph.remove();
      btn.style.cssText = active.originalCssText || '';
      btn.classList.remove('nav-btn-dragging');
      allBtns().forEach(b => { b.style.transition = ''; b.style.transform = ''; });
      if (crossDrop?.rootEl) {
        crossDrop.rootEl.querySelectorAll('.category-nav-btn').forEach(b => { b.style.transition = ''; b.style.transform = ''; });
        // A chips row manually revealed via the section header
        // (section-chips-open) closes again once the move finishes.
        crossDrop.rootEl.querySelectorAll('.section-chips-open').forEach(r => r.classList.remove('section-chips-open'));
      }

      try {
        if (active.pointerId && btn.hasPointerCapture?.(active.pointerId)) btn.releasePointerCapture(active.pointerId);
      } catch (_) {}

      const changed = complete && finalOrder && finalOrder.join('\x00') !== active.initialOrder.join('\x00');

      dragState = null;
      setDragging(false);
      document.body.classList.remove('chip-drag-active');
      cleanup(true);

      if (cross) {
        try { await crossDrop.onMove(entityId, cross.parentId, crossBeforeId); }
        catch (e) { console.error('Nav btn cross-move failed:', e); }
      } else if (changed) {
        try { await onReorder(finalOrder); }
        catch (e) { console.error('Nav btn reorder failed:', e); }
      }
    };

    const cancelDrag = () => { void finishDrag({ complete: false }); };

    // Prevent native HTML drag ghost on touch/mouse
    btn.addEventListener('dragstart', e => e.preventDefault());
    suppressContextMenuWhileDragging(btn, () => dragState?.el === btn);

    btn.addEventListener('pointerdown', e => {
      if (state.readOnlyMode) return; // read-only: no nav reorder
      if (dragState) return;
      if (e.button !== 0) return;
      startX = e.clientX;
      startY = e.clientY;
      activated = false;

      unregisterGlobalCleanup();
      unregisterCleanup = registerDragCleanup(({ complete }) => {
        void finishDrag({ complete });
      });

      preventScroll = (ev) => { if (activated) ev.preventDefault(); };
      btn.addEventListener('touchmove', preventScroll, { passive: false });

      pressTimer = setTimeout(() => {
        if (!btn.isConnected || btn.parentElement !== container) { pressTimer = null; cleanup(false); return; }
        activated = true;
        e.preventDefault();
        setDragging(true);
        // Reveals the normally-hidden chips rows (sections with at
        // most one child) for the duration of the drag, so drops can
        // target every section's row. CSS: .section-chips-collapsed.
        document.body.classList.add('chip-drag-active');
        document.body.style.userSelect = 'none';
        document.body.style.webkitUserSelect = 'none';

        const rect = btn.getBoundingClientRect();
        const initialOrder = allBtns().map(b => b.dataset[idAttr]).filter(Boolean);
        const originalCssText = btn.style.cssText; // preserve --cat-color etc.

        // Invisible placeholder takes the button's space in flex flow
        const placeholder = document.createElement('span');
        placeholder.className = 'nav-btn-placeholder';
        placeholder.style.cssText = `display:inline-block;width:${rect.width}px;height:${rect.height}px;flex-shrink:0;visibility:hidden;`;
        container.insertBefore(placeholder, btn);

        // The actual button goes position:fixed — user drags the real thing
        // (same colors, font, styling — no clone needed).
        // It stays at its DOM position so pointer capture is never broken.
        btn.style.position = 'fixed';
        btn.style.left = rect.left + 'px';
        btn.style.top = rect.top + 'px';
        btn.style.width = rect.width + 'px';
        btn.style.boxSizing = 'border-box';
        btn.style.zIndex = '1000';
        btn.style.transition = 'none';
        btn.style.margin = '0';
        btn.classList.add('nav-btn-dragging');

        dragState = {
          el: btn,
          id: entityId,
          offsetX: e.clientX - rect.left,
          offsetY: e.clientY - rect.top,
          pointerId: e.pointerId,
          placeholder,
          initialOrder,
          originalCssText,
          crossTarget: null,
          hlEl: null,
        };

        try { btn.setPointerCapture(e.pointerId); } catch (_) {}
      }, LONG_PRESS_MS);
    });

    // ── Cross-container drop (opt-in via crossDrop) ──
    // The dragged chip can leave its own chips row: dropping on
    // another row inserts at the pointer's position among that row's
    // chips (new parent = the row's owner). All drops happen at
    // chips-row level — rows of sections with at most one child are
    // revealed for the duration of the drag. canDrop (view-supplied)
    // refuses cycles, name collisions and same-parent targets, and
    // refused targets simply never highlight.
    // FLIP-animate a chips row's chips around a placeholder move, so
    // chips glide instead of jumping when the placeholder enters,
    // leaves or shifts inside a row during a cross-container drag
    // (the in-container path has its own FLIP for the home row).
    const flipChipsAround = (rowEl, mutate) => {
      if (!rowEl) { mutate(); return; }
      const chips = Array.from(rowEl.querySelectorAll('.category-nav-btn')).filter(b => b !== btn);
      chips.forEach(b => { b.style.transition = 'none'; b.style.transform = ''; });
      const oldRects = new Map(chips.map(b => [b, b.getBoundingClientRect()]));
      mutate();
      chips.forEach(b => {
        const o = oldRects.get(b);
        const n = b.getBoundingClientRect();
        const dx = o.left - n.left;
        const dy = o.top - n.top;
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) b.style.transform = `translate(${dx}px,${dy}px)`;
      });
      rowEl.offsetHeight; // force reflow before enabling transitions
      chips.forEach(b => {
        if (b.style.transform) { b.style.transition = 'transform 0.25s ease'; b.style.transform = ''; }
      });
    };

    const positionPlaceholderInRow = (rowEl, x, y) => {
      const ph = dragState.placeholder;
      const chips = Array.from(rowEl.querySelectorAll('.category-nav-btn')).filter(b => b !== btn);
      const rowsG = [];
      for (const chip of chips) {
        const r = chip.getBoundingClientRect();
        const midY = r.top + r.height / 2;
        let g = rowsG.find(rw => Math.abs(midY - rw.midY) < r.height * 0.6);
        if (g) g.items.push({ el: chip, rect: r });
        else rowsG.push({ midY, items: [{ el: chip, rect: r }] });
      }
      rowsG.sort((a, b) => a.midY - b.midY);
      rowsG.forEach(rw => rw.items.sort((a, b) => a.rect.left - b.rect.left));
      let targetRow = rowsG[0];
      if (rowsG.length > 1) {
        let minDist = Infinity;
        for (const rw of rowsG) { const d = Math.abs(y - rw.midY); if (d < minDist) { minDist = d; targetRow = rw; } }
      }
      let insertBefore = null;
      if (targetRow) {
        for (const item of targetRow.items) {
          if (x < item.rect.left + item.rect.width / 2) { insertBefore = item.el; break; }
        }
        if (!insertBefore) {
          const ri = rowsG.indexOf(targetRow);
          if (ri < rowsG.length - 1) insertBefore = rowsG[ri + 1].items[0].el;
        }
      }
      flipChipsAround(rowEl, () => {
        if (insertBefore) {
          if (ph.parentNode !== rowEl || ph.nextElementSibling !== insertBefore) rowEl.insertBefore(ph, insertBefore);
        } else if (ph.parentNode !== rowEl || ph.nextElementSibling) {
          rowEl.appendChild(ph);
        }
      });
    };

    const updateCrossTarget = (e) => {
      const ds = dragState;
      if (!ds) return false;
      const prevPE = btn.style.pointerEvents;
      btn.style.pointerEvents = 'none';
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      btn.style.pointerEvents = prevPE;
      const root = crossDrop.rootEl;
      let target = null;
      if (hit && root && root.contains(hit)) {
        // Drops happen at chips-row level only: sections whose row
        // is normally hidden (at most one child) have it revealed
        // for the duration of the drag (body.chip-drag-active), so
        // every section owns a visible row to drop into.
        const rowEl = hit.closest('.category-nav-buttons');
        if (rowEl && rowEl !== container && root.contains(rowEl)) {
          const pid = crossDrop.rowOwner(rowEl);
          if (pid !== undefined && crossDrop.canDrop(entityId, pid)) target = { parentId: pid, row: rowEl, hl: rowEl };
        }
      }
      if (ds.hlEl && (!target || ds.hlEl !== target.hl)) { ds.hlEl.classList.remove('nav-drop-target'); ds.hlEl = null; }
      ds.crossTarget = target;
      if (!target) return false;
      if (target.hl) { target.hl.classList.add('nav-drop-target'); ds.hlEl = target.hl; }
      const curRow = ds.placeholder.parentNode?.classList?.contains('category-nav-buttons') ? ds.placeholder.parentNode : null;
      if (curRow && curRow !== target.row) {
        // Leaving another row: glide its chips closed behind the placeholder.
        flipChipsAround(curRow, () => positionPlaceholderInRow(target.row, e.clientX, e.clientY));
      } else {
        positionPlaceholderInRow(target.row, e.clientX, e.clientY);
      }
      return true;
    };

    btn.addEventListener('pointermove', e => {
      if (pressTimer && !activated) {
        if (Math.abs(e.clientX - startX) > DRAG_THRESHOLD || Math.abs(e.clientY - startY) > DRAG_THRESHOLD) {
          clearTimeout(pressTimer); pressTimer = null; cleanup(false);
        }
        return;
      }
      if (!dragState || dragState.el !== btn) return;
      e.preventDefault();

      // Button follows cursor instantly (transition:none already set)
      btn.style.left = (e.clientX - dragState.offsetX) + 'px';
      btn.style.top = (e.clientY - dragState.offsetY) + 'px';

      if (crossDrop) {
        if (updateCrossTarget(e)) return;
        // No cross target: make sure the placeholder is back home
        // before the in-container positioning below runs, gliding
        // the chips of the row it leaves (and of the home row).
        const phEl = dragState.placeholder;
        if (phEl.parentNode !== container) {
          const oldRow = phEl.parentNode?.classList?.contains('category-nav-buttons') ? phEl.parentNode : null;
          flipChipsAround(oldRow, () => flipChipsAround(container, () => container.insertBefore(phEl, btn)));
        }
      }

      // Determine insertion point — supports multi-row flex wrapping
      const ph = dragState.placeholder;
      const siblings = allBtns().filter(b => b !== btn);

      // Group siblings into rows by vertical midpoint
      const rows = [];
      for (const sib of siblings) {
        const r = sib.getBoundingClientRect();
        const midY = r.top + r.height / 2;
        let row = rows.find(rw => Math.abs(midY - rw.midY) < r.height * 0.6);
        if (row) { row.items.push({ el: sib, rect: r }); }
        else { rows.push({ midY, items: [{ el: sib, rect: r }] }); }
      }
      rows.sort((a, b) => a.midY - b.midY);
      rows.forEach(rw => rw.items.sort((a, b) => a.rect.left - b.rect.left));

      // Find closest row to cursor Y
      let targetRow = rows[0];
      if (rows.length > 1) {
        let minDist = Infinity;
        for (const rw of rows) {
          const d = Math.abs(e.clientY - rw.midY);
          if (d < minDist) { minDist = d; targetRow = rw; }
        }
      }

      // Within that row, find insertion by X midpoint
      let insertBefore = null;
      if (targetRow) {
        for (const item of targetRow.items) {
          if (e.clientX < item.rect.left + item.rect.width / 2) {
            insertBefore = item.el; break;
          }
        }
        // Past all items in row → insert before first item of next row, or end
        if (!insertBefore) {
          const ri = rows.indexOf(targetRow);
          if (ri < rows.length - 1) insertBefore = rows[ri + 1].items[0].el;
        }
      }

      // Check if placeholder is already at the target position
      if (insertBefore) {
        if (ph.nextElementSibling === insertBefore) return;
      } else {
        // "end" means no visible element after placeholder (btn is fixed, ignore it)
        let afterPh = ph.nextElementSibling;
        while (afterPh === btn) afterPh = afterPh.nextElementSibling;
        if (!afterPh) return;
      }

      // FLIP: clear stale transforms, snapshot current positions
      siblings.forEach(b => { b.style.transition = 'none'; b.style.transform = ''; });
      const oldRects = new Map();
      siblings.forEach(b => oldRects.set(b, b.getBoundingClientRect()));

      // Move placeholder (only this moves — btn stays put in DOM)
      if (insertBefore) {
        container.insertBefore(ph, insertBefore);
      } else {
        // End of list — append so ph is the last flex item
        // (btn is position:fixed, out of flex flow, so DOM order after it is fine)
        container.appendChild(ph);
      }

      // FLIP: inverse-transform then transition to zero
      siblings.forEach(b => {
        const oldR = oldRects.get(b);
        const newR = b.getBoundingClientRect();
        const dx = oldR.left - newR.left;
        const dy = oldR.top - newR.top;
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
          b.style.transform = `translate(${dx}px,${dy}px)`;
        }
      });
      container.offsetHeight; // force reflow before enabling transitions
      siblings.forEach(b => {
        if (b.style.transform) {
          b.style.transition = 'transform 0.25s ease';
          b.style.transform = '';
        }
      });
    });

    btn.addEventListener('pointerup', () => { void finishDrag({ complete: true }); });
    btn.addEventListener('pointercancel', cancelDrag);
    btn.addEventListener('lostpointercapture', cancelDrag);
  });
}

// ===================================================================
// BUCKET FLIP — smooth reorder animation for .project-card containers
// ===================================================================

function bucketKey(el) {
  return el.id || el.dataset.category || el.dataset.listId || el.dataset.deck || null;
}

/** Snapshot positions of all .project-card elements inside a container. */
export function snapshotBuckets(container) {
  const map = new Map();
  if (!container) return map;
  container.querySelectorAll('.project-card').forEach(el => {
    const key = bucketKey(el);
    if (key) map.set(key, el.getBoundingClientRect());
  });
  return map;
}

/** FLIP-animate .project-card elements from their snapshotted positions to current ones. */
export function animateBucketsFromSnapshot(container, snapshot, durationMs = 600) {
  if (!container || !snapshot.size) return;
  container.querySelectorAll('.project-card').forEach(el => {
    const key = bucketKey(el);
    const oldRect = key && snapshot.get(key);
    if (!oldRect) return;
    const newRect = el.getBoundingClientRect();
    const dx = oldRect.left - newRect.left;
    const dy = oldRect.top - newRect.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    el.style.transition = 'none';
    el.style.transform = `translate(${dx}px, ${dy}px)`;
    // eslint-disable-next-line no-unused-expressions
    el.offsetHeight; // force reflow before enabling transition
    el.style.transition = `transform ${durationMs}ms ease`;
    el.style.transform = '';
    el.addEventListener('transitionend', function handler(e) {
      if (e.propertyName !== 'transform') return;
      el.style.transition = '';
      el.removeEventListener('transitionend', handler);
    });
  });
}

// ===================================================================
// ROW FLIP — rank changes inside a list (habit Done, list tick)
// ===================================================================
// The re-render rebuilds the rows, so a CSS transition alone cannot
// move them. Mirrors snapshotBuckets / animateBucketsFromSnapshot, but
// rows only move vertically and only animate when both positions are
// on screen (a row whose new rank is below the fold just appears
// there, as before).
export function snapshotRows(container, rowSelector, keyAttr) {
  const map = new Map();
  if (!container) return map;
  container.querySelectorAll(rowSelector).forEach(el => {
    const key = el.getAttribute(keyAttr);
    if (key) map.set(key, el.getBoundingClientRect());
  });
  return map;
}

export function animateRowsFromSnapshot(container, rowSelector, keyAttr, snapshot, durationMs = 250) {
  if (!container || !snapshot.size) return;
  if (container.offsetParent === null) return; // hidden tab — nothing visible to move
  container.querySelectorAll(rowSelector).forEach(el => {
    const key = el.getAttribute(keyAttr);
    const oldRect = key && snapshot.get(key);
    if (!oldRect) return;
    const newRect = el.getBoundingClientRect();
    const dy = oldRect.top - newRect.top;
    if (Math.abs(dy) < 1) return;
    if (!rowMoveVisible(oldRect, newRect, el)) return;
    el.style.transition = 'none';
    el.style.transform = `translateY(${dy}px)`;
    // eslint-disable-next-line no-unused-expressions
    el.offsetHeight; // force reflow before enabling transition
    el.style.transition = `transform ${durationMs}ms ease-out`;
    el.style.transform = '';
    el.addEventListener('transitionend', function handler(e) {
      if (e.propertyName !== 'transform') return;
      el.style.transition = '';
      el.removeEventListener('transitionend', handler);
    });
  });
}

// A row move animates only when its old and new spots are both on
// screen — inside the window viewport and, when the row lives in an
// inner scroll container, inside that container's visible area.
function rowMoveVisible(oldRect, newRect, el) {
  const inWindow = r => r.top >= 0 && r.bottom <= window.innerHeight;
  if (!inWindow(oldRect) || !inWindow(newRect)) return false;
  const scroller = el.closest('.task-list, .todo-cat-list');
  if (!scroller) return true;
  const box = scroller.getBoundingClientRect();
  const inBox = r => r.top >= box.top && r.bottom <= box.bottom;
  return inBox(oldRect) && inBox(newRect);
}
