import { lucideIcon } from './icons.js';
import state, { LIST_NOTE_MAX_LEN, MAX_META_DISPLAY, SHARED_CATEGORY_COLOR } from './state.js';
import { esc, escQ, renderMd, showToast, showConfirmAction, balanceGrid, applySectionGrid, truncateWithShowMore, fetchAll, nextPaletteColor, onColorFor, autoResizeTextarea, snapshotTextInputs, restoreTextInputs, interactionInProgress, copyTextToClipboard, itemCopyText } from './utils.js';
import { isSectionRow, normalizeSectionFields, parseSectionPath, buildSectionTree, descendantsOf, descendantBucketIds, siblingNameTaken, planNodeMove, runBucketToSectionMigration, starBucketCarriedFields } from './sections-pure.js';
import { cleanupDragArtifacts, scrollToAndHighlight, initItemHoverDelay, initItemDragDrop, reorderItems, bulkSortOrder, inlineEditText, initNavBtnReorder, snapshotBuckets, animateBucketsFromSnapshot, snapshotRows, animateRowsFromSnapshot, captureInnerScrollPositions, restoreInnerScrollPositions, animateItemRemoval, overflowActionsHtml, addPositionBtn } from './item-utils.js';
import { bucketAddPosition, addPositionSortOrder } from './add-position-pure.js';
import { t } from './i18n.js';
import { sharedBadge, assigneeDots, openSharePopover } from './sharing-ui.js';
import { deferredOwnShareKeys, repairDuplicateSharedPointers, sharedPointerKey } from './shared-pointers.js';
import { createRoutingResolver, originStamp } from './shared-routing.js';
import { normalizeAttachments, serializeAttachments, ownAttachmentFiles, myAttachmentUploaderId, trashOwnItemAttachments, trashBatchItemAttachments, shareAttachmentsWithGroup, rollbackAttachmentGrants, attachmentsHtml, createAttachmentQueue } from './attachments.js';
import { mountBucketPicker, bucketNodeOption, bucketRootOption, closeBucketPicker } from './bucket-picker.js';
import { privacyChainForItem, privacyChainForNode, isMasked, privacyMaskHtml, privacyEyeBtn, privacyActionBtn, privacyPathLabel, revealPrivacy, privacyKey, PRIVACY_MASK, normalizePrivacy, copyContentGated } from './privacy.js';
import { createRefreshGate } from './refresh-cooldown.js';

// ===================================================================
// LISTS — GENERIC USER-CREATED LISTS (bucket layout)
// ===================================================================

// ── Pure list-item helpers ──
// sharedListItemPayload and listItemMatchesSearch stay here: they know
// the list-item shape (text/note) — the generic attachment helpers live
// in js/attachments.js (shared with TODOs and Habits since v2.32.193).
// (Extracted by tests via new Function slicing, same idiom as the
// flashcards pure session helpers.)
// The payload for a list item going to a group: text, list name and
// note, plus the attachment records when the item has any — the links
// travel with the item so members see them the moment it appears.
function sharedListItemPayload(item, listObj) {
  const payload = { text: item.text, list_name: listObj?.name || '', note: item.note || '' };
  const attachments = normalizeAttachments(item.attachments);
  if (attachments.length) payload.attachments = attachments;
  return payload;
}
// Pure: does a list item match a search query? Text, note, and
// attachment file names all count (v2.32.140) — searching "receipt"
// finds an item whose only match is a receipt.pdf chip. Case-insensitive;
// an empty query matches everything. Privacy isn't judged here: the
// caller never asks this about a masked item, which keeps the helper
// pure and the rule in one place.
function listItemMatchesSearch(item, q) {
  if (!q) return true;
  const query = String(q).toLowerCase();
  return (item.text && item.text.toLowerCase().includes(query))
    || (item.note && item.note.toLowerCase().includes(query))
    || normalizeAttachments(item.attachments).some(a => (a.name || '').toLowerCase().includes(query));
}
// ── End pure list-item helpers ──

// ── Pure list JSON export builders ──
// The kebab export (copy / download) carries only the content shown
// on screen — no ids, sort order or timestamps. An item entry is
// { text, note?, checked, attachments? } in that key order: the note
// is omitted when empty (nothing is displayed), `checked` is a real
// boolean, and attachments appear only when the item has any, as the
// stored parsed array. A bucket exports as a bare array of its item
// entries in display order. A section exports as the displayed tree
// by name — { name, buckets?, sections? } — where each bucket is
// { name, items } and sub-sections nest recursively; the `buckets`
// and `sections` keys are omitted when empty. (v2.40.19 exported the
// stored records verbatim; trimmed to displayed content in v2.40.20
// at Antoine's word.)
function listItemExportEntry(item) {
  const entry = { text: item.text ?? '' };
  if (item.note) entry.note = item.note;
  entry.checked = !!item.checked;
  const attachments = normalizeAttachments(item.attachments);
  if (attachments.length) entry.attachments = attachments;
  return entry;
}
// Display order, mirroring renderLists: unchecked first by
// sort_order, checked at the bottom.
function listExportItemCompare(a, b) {
  if ((a.checked || 0) !== (b.checked || 0)) return (a.checked || 0) - (b.checked || 0);
  return (a.sort_order || 0) - (b.sort_order || 0);
}
function listItemsInExportOrder(items, listId) {
  return (items || []).filter(i => i.list_id === listId).sort(listExportItemCompare);
}
function buildListBucketExport(items, listId) {
  return listItemsInExportOrder(items, listId).map(listItemExportEntry);
}
function buildListBucketExportNode(bucketRow, items) {
  return { name: bucketRow.name ?? '', items: buildListBucketExport(items, bucketRow.id) };
}
function buildListSectionExport(node, items) {
  const out = { name: node?.row?.name ?? '' };
  const buckets = [];
  const sections = [];
  for (const child of node?.children || []) {
    if (child.kind === 'bucket') buckets.push(buildListBucketExportNode(child.row, items));
    else sections.push(buildListSectionExport(child, items));
  }
  if (buckets.length) out.buckets = buckets;
  if (sections.length) out.sections = sections;
  return out;
}
// Download filename from the node name: filesystem-hostile characters
// become '-', surrounding dots/spaces are trimmed, capped at 100
// chars; an empty result falls back to 'list'.
function listExportFileName(row) {
  const raw = row && row.name != null ? String(row.name) : '';
  const clean = raw.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 100);
  return `${clean || 'list'}.json`;
}
// ── End pure list JSON export builders ──

let listSearchQuery = '';

// Distinct colors for list cards (cycles)
const LIST_COLORS = [
  '#14b8a6', // teal
  '#ef4444', // red
  '#a855f7', // purple
  '#3b82f6', // blue
  '#f59e0b', // amber
  '#10b981', // emerald
  '#ec4899', // pink
  '#06b6d4', // cyan
  '#f97316', // orange
  '#6366f1', // indigo
];

function getListColor(list, idx) {
  if (list.color) return list.color;
  // Stable fallback for legacy lists without a stored color:
  // hash the id so the color doesn't change when sort order changes.
  if (list.id) {
    let h = 0;
    for (let i = 0; i < list.id.length; i++) h = (h * 31 + list.id.charCodeAt(i)) | 0;
    return LIST_COLORS[Math.abs(h) % LIST_COLORS.length];
  }
  return LIST_COLORS[(idx >= 0 ? idx : 0) % LIST_COLORS.length];
}

// ── Nested sections ────────────────────────────────────────────────
// Lists have no separate category table: the lists table itself holds
// both buckets (kind='bucket') and sections (kind='section', whose row
// has no items). The tree is rebuilt from state.allLists on refresh.
const SECTION_DEFAULT_COLOR = '#3b82f6';
let _listTree = { roots: [], byId: new Map() };

function rebuildListTree() {
  _listTree = buildSectionTree(state.allLists || []);
}

function listRowById(id) {
  return (state.allLists || []).find(l => l.id === id) || null;
}

function getListPath(listId) {
  const node = _listTree.byId.get(listId);
  const row = listRowById(listId);
  if (!node || !row) return row?.name || '';
  // Each masked segment is replaced, so every display surface that
  // asks for a path gets the masked form without asking again.
  if (!node.parentId) return isMasked(listNodePrivacyChain(listId)) ? PRIVACY_MASK : (row.name || '');
  return privacyPathLabel('lists', node, _listTree.byId);
}

// ── Privacy masking ──
// The flag lives on the personal row — for a shared item that's the
// pointer, and refreshLists enriches pointers field by field (text,
// note, checked, attachments), so row.privacy survives enrichment
// untouched. Lists hold buckets and sections in one table, so a
// node's chain and an item's bucket chain walk the same tree.
function listNodePrivacyChain(id) {
  return privacyChainForNode('lists', id, _listTree.byId);
}
function listItemPrivacyChain(item) {
  return privacyChainForItem({ table: 'list_items', row: item, bucketTable: 'lists', bucketId: item.list_id, byId: _listTree.byId });
}
/** A masked node never answers a search by name (shortnames aren't
 *  searched at all here, masked or not). */
function listNodeNameMatches(node, q) {
  if (!q || isMasked(listNodePrivacyChain(node.id))) return false;
  return (node.row.name || '').toLowerCase().includes(q);
}

function listChildRow(parentId, name) {
  const target = (name || '').trim().toLowerCase();
  for (const node of _listTree.byId.values()) {
    if ((node.parentId || null) === (parentId || null) && (node.row.name || '').trim().toLowerCase() === target) return node.row;
  }
  return null;
}

function nextListSortOrder(parentId) {
  let max = -1;
  for (const node of _listTree.byId.values()) {
    if ((node.parentId || null) === (parentId || null)) max = Math.max(max, Number(node.row.sort_order) || 0);
  }
  return max + 1;
}

/** Convert a bucket list into a section: its items move to a '*' list.
 *  The star carries the list's icon — the section header always wears
 *  the folder, so the icon would otherwise be stranded on a row that
 *  never renders it. Privacy stays on the section, which the star
 *  inherits from. */
async function convertListBucketToSection(list) {
  const { data, error } = await state.db.from('lists').insert({
    name: '*', shortname: null, color: list.color || SECTION_DEFAULT_COLOR,
    sort_order: 0, kind: 'bucket', parent_id: list.id,
    ...starBucketCarriedFields(list, ['icon']),
  }).select();
  if (error) throw error;
  const starId = data?.[0]?.id;
  // Abort without flipping kind if the '*' bucket is missing — see
  // convertTodoBucketToSection.
  if (!starId) throw new Error('section-convert-star-missing');
  await runBucketToSectionMigration(state.db, {
    categoryTable: 'lists', itemTable: 'list_items', itemFk: 'list_id',
    categoryId: list.id, starId,
    itemPatch: { list_id: starId },
    itemRollbackPatch: { list_id: list.id },
    flipPatch: { kind: 'section', updated_at: new Date().toISOString() },
  });
  // Local state only changes once the database sequence succeeded.
  (state.allLists = state.allLists || []).push(normalizeSectionFields(data[0]));
  list.kind = 'section';
  rebuildListTree();
}

async function ensureListSectionChain(segments, startParentId = null, guardId = null) {
  let parentId = startParentId || null;
  for (const seg of (segments || [])) {
    let row = listChildRow(parentId, seg);
    if (row && guardId && (row.id === guardId || descendantsOf(_listTree.byId.get(guardId) || { children: [] }).some(n => n.id === row.id))) {
      throw new Error('section-cycle');
    }
    if (!row) {
      const { data, error } = await state.db.from('lists').insert({
        name: seg, shortname: null, color: SECTION_DEFAULT_COLOR,
        sort_order: nextListSortOrder(parentId), kind: 'section', parent_id: parentId,
      }).select();
      if (error) throw error;
      row = data?.[0] || null;
      if (!row) throw new Error('section-create-failed');
      // Keep local state + tree in sync without a full refresh
      (state.allLists = state.allLists || []).push(normalizeSectionFields(row));
      rebuildListTree();
    } else if (!isSectionRow(row)) {
      await convertListBucketToSection(row);
      row = listRowById(row.id);
      rebuildListTree();
    }
    parentId = row.id;
  }
  return parentId;
}

// ===================================================================
// DATA
// ===================================================================

// Rate-limited through the one refresh gate (js/refresh-cooldown.js):
// a request inside the cooldown, or behind a run in flight, is
// delayed into a single trailing refresh, never skipped, and a
// forced one (a row just written) reads now. loadLists returns false
// when it read nothing, so no cooldown starts over a failed load.
const refreshLists = createRefreshGate(loadLists, { held: interactionInProgress });

async function loadLists() {
  if (!state.db.connected) return false;
  let lists;
  try {
    lists = await fetchAll(() => state.db
      .from('lists')
      .select('*')
      .order('sort_order', { ascending: true })
      .order('name', { ascending: true }));
  } catch (e1) {
    if (e1.code === '42P01' || e1.message?.includes('does not exist')) return false;
    showToast(t('toast.failed_to_load'), 'error');
    return false;
  }
  state.allLists = lists || [];
  for (const row of state.allLists) normalizeSectionFields(row);
  rebuildListTree();

  let items;
  try {
    items = await fetchAll(() => state.db
      .from('list_items')
      .select('*')
      .order('sort_order', { ascending: true }));
  } catch (e2) {
    if (e2.code === '42P01' || e2.message?.includes('does not exist')) return false;
    showToast(t('toast.failed_to_load'), 'error');
    return false;
  }
  state.allListItems = items || [];
  for (const item of state.allListItems) item.attachments = normalizeAttachments(item.attachments);

  // Enrich shared list item pointers with live data from Drive
  if (state.sharing) {
    const sharedItems = state.sharing.getAllSharedItems().filter(i => i.item_type === 'list_item');
    const sharedById = new Map(sharedItems.map(i => [i.id, i]));

    for (const item of state.allListItems) {
      if (!item.shared_id) continue;
      const sh = sharedById.get(item.shared_id);
      if (sh) {
        item.text = sh.payload?.text || sh.payload?.title || '';
        item.note = sh.payload?.note || null;
        item.checked = sh.done ? 1 : 0;
        item.attachments = normalizeAttachments(sh.payload?.attachments);
        item._shared = sh;
      }
    }

    // Precompute which shared list items the current user created
    _myCreatedSharedListItemIds.clear();
    if (typeof state.sharing.getCurrentMember === 'function') {
      const groupIds = new Set(state.allListItems.filter(i => i.shared_group_id).map(i => i.shared_group_id));
      const memberIdPerGroup = new Map();
      const gidArr = [...groupIds];
      const members = await Promise.all(gidArr.map(gid => Promise.resolve(state.sharing.getCurrentMember(gid))));
      gidArr.forEach((gid, i) => { if (members[i]?.member_id) memberIdPerGroup.set(gid, members[i].member_id); });
      for (const item of state.allListItems) {
        if (!item._shared || !item.shared_group_id) continue;
        const myId = memberIdPerGroup.get(item.shared_group_id);
        if (myId && item._shared.created_by === myId) _myCreatedSharedListItemIds.add(item.shared_id);
      }
    }

    // Drop shared pointers whose remote data couldn't be resolved
    state.allListItems = state.allListItems.filter(i => !i.shared_id || i._shared);
  }

  if (state.currentView === 'lists') {
    renderLists();
  }
}


// ===================================================================
// RENDERING — bucket cards
// ===================================================================

function renderLists() {
  const grid = document.getElementById('listsGrid');
  if (!grid) return;
  closeBucketPicker(); // a body-level picker must not outlive the repaint
  cleanupDragArtifacts();

  // A background sharing sync can re-render while the user is typing in a
  // quick-add box — keep the in-progress text (and focus) across the render.
  const pendingInputs = snapshotTextInputs(grid, '.list-quick-input', 'data-list-id');

  const lists = state.allLists || [];
  const allItems = state.allListItems || [];

  // Empty state
  if (lists.length === 0) {
    grid.innerHTML = `<div class="page-empty-state">
      <div class="empty-icon">${lucideIcon('list', 48, 'var(--muted)')}</div>
      <h3>${t('lists.empty_title')}</h3>
      <p>${t('lists.empty_hint')}</p>
      <button class="empty-cta" data-action="open-add-list">${lucideIcon('plus', 16)} ${t('lists.empty_cta')}</button>
    </div>`;
    renderListNavButtons([], {});
    return;
  }

  const sortedLists = [...lists].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));

  // Group items by list
  const grouped = {};
  sortedLists.forEach(l => { grouped[l.id] = []; });
  allItems.forEach(item => {
    if (grouped[item.list_id]) {
      // Apply search filter (text, note and attachment file names).
      // A masked item answers nothing about itself, checked items
      // included; a visible override inside a hidden list still
      // matches by its own text and brings the masked card along.
      if (listSearchQuery && (isMasked(listItemPrivacyChain(item)) || !listItemMatchesSearch(item, listSearchQuery))) return;
      grouped[item.list_id].push(item);
    }
  });

  // Sort items within each list: unchecked first by sort_order, checked at bottom
  for (const listId of Object.keys(grouped)) {
    grouped[listId].sort((a, b) => {
      if ((a.checked || 0) !== (b.checked || 0)) return (a.checked || 0) - (b.checked || 0);
      return (a.sort_order || 0) - (b.sort_order || 0);
    });
  }

  // Tree of buckets + sections (the Shared list is a synthetic root
  // bucket, always first, never inside a section).
  const sharedList = lists.find(l => l.name === SHARED_LIST_NAME) || null;
  const sharedVisible = !!sharedList && (grouped[sharedList.id] || []).length > 0;
  const rootNodes = _listTree.roots.filter(n => !sharedList || n.id !== sharedList.id);
  const navLists = [...(sharedList ? [sharedList] : []), ...rootNodes.map(n => n.row)];

  renderListNavButtons(navLists, grouped);
  initListNavBtnReorder();

  let html = '';
  if (sharedVisible) html += renderListCard(sharedList, grouped[sharedList.id] || [], 0);
  html += renderListLevel(rootNodes, grouped, false);

  // Empty state — nothing rendered (e.g. only an empty Shared list)
  if (!html) {
    grid.innerHTML = `<div class="page-empty-state">
      <div class="empty-icon">${lucideIcon('list', 48, 'var(--muted)')}</div>
      <h3>${t('lists.empty_title')}</h3>
      <p>${t('lists.empty_hint')}</p>
      <button class="empty-cta" data-action="open-add-list">${lucideIcon('plus', 16)} ${t('lists.empty_cta')}</button>
    </div>`;
    return;
  }

  const scrollY = window.scrollY;
  const innerScrolls = captureInnerScrollPositions(grid);
  grid.innerHTML = html;
  grid.className = 'project-grid';
  restoreTextInputs(grid, '.list-quick-input', 'data-list-id', pendingInputs);
  window.scrollTo(0, scrollY);
  restoreInnerScrollPositions(grid, innerScrolls);

  // Init hover-delay + drag-drop for each bucket card
  for (const node of _listTree.byId.values()) {
    if (node.kind !== 'bucket') continue;
    const card = grid.querySelector(`.list-bucket[data-list-id="${CSS.escape(node.id)}"]`);
    if (!card) continue;
    const listEl = card.querySelector('.list-item-list');
    if (listEl) {
      initListHoverDelay(listEl);
      initListItemDragDrop(node.id, listEl);
    }
  }
  for (const node of _listTree.byId.values()) {
    if (node.kind === 'section') initListSectionNavBtnReorder(node.id);
  }
  applySectionGrid(grid);
}

/** Is a tree node visible under the current search query? */
function listNodeSearchVisible(node, grouped, ancestorMatched) {
  if (!listSearchQuery) return true;
  const q = listSearchQuery.toLowerCase();
  if (ancestorMatched || listNodeNameMatches(node, q)) return true;
  if (node.kind === 'bucket') return (grouped[node.id] || []).length > 0;
  return node.children.some(c => listNodeSearchVisible(c, grouped, false));
}

function renderListLevel(nodes, grouped, ancestorMatched) {
  let html = '';
  for (const node of nodes) {
    if (!listNodeSearchVisible(node, grouped, ancestorMatched)) continue;
    const matched = ancestorMatched || listNodeNameMatches(node, listSearchQuery.toLowerCase());
    html += node.kind === 'section'
      ? renderListSection(node, grouped, matched)
      : renderListCard(node.row, grouped[node.id] || [], 0);
  }
  return html;
}

function renderListSection(node, grouped, ancestorMatched = false) {
  const list = node.row;
  const bucketIds = descendantBucketIds(node);
  const total = bucketIds.reduce((sum, id) => sum + (grouped[id] || []).length, 0);
  const chips = node.children.map(child => {
    const isSec = child.kind === 'section';
    const count = isSec
      ? descendantBucketIds(child).reduce((sum, id) => sum + (grouped[id] || []).length, 0)
      : (grouped[child.id] || []).length;
    const isSharedList = !isSec && child.row.name === SHARED_LIST_NAME;
    const label = isSec ? (child.row.shortname || child.row.name || '') : (isSharedList ? t('sharing.shared') : (child.row.shortname || child.row.name || ''));
    const title = isSec ? (child.row.name || '') : (isSharedList ? t('sharing.shared') : (child.row.name || ''));
    const childMasked = isMasked(listNodePrivacyChain(child.id));
    const color = getListColor(child.row, 0);
    const action = isSec ? 'navigate-to-list-section' : 'navigate-to-list';
    return `<button class="category-nav-btn" style="--cat-color:${color}" data-action="${action}" data-id="${esc(child.id)}" title="${esc(childMasked ? t('privacy.hidden_content') : title)}">${childMasked ? privacyMaskHtml() : esc(label)} (${count})</button>`;
  }).join('');
  const childrenHtml = renderListLevel(node.children, grouped, ancestorMatched)
    || `<p class="empty-msg">${t('common.section_empty')}</p>`;
  const sectionMasked = isMasked(listNodePrivacyChain(list.id));
  return `<div class="section-block" id="list-section-${esc(list.id)}" data-list-id="${esc(list.id)}" data-node-kind="section" data-node-id="${esc(list.id)}" style="--cat-color:${list.color || SECTION_DEFAULT_COLOR};--cat-on-color:${onColorFor(list.color || SECTION_DEFAULT_COLOR)}">
    <div class="section-header" data-action="toggle-section-chips">
      <div class="section-header-left">
        <h3 class="section-name">${lucideIcon('folder', 16)} ${sectionMasked ? privacyMaskHtml() + privacyEyeBtn(privacyKey('lists', list.id)) : esc(list.name || '')}</h3>
        <span class="section-stats">(${total})</span>
      </div>
      <div class="section-header-actions">
        ${overflowActionsHtml([
          `<button class="todo-cat-shortname-btn" data-action="open-add-list-in-section" data-id="${esc(list.id)}" title="${esc(t('lists.add_list'))}">${lucideIcon('folder-plus', 14)}</button>`,
          `<button class="todo-cat-shortname-btn" data-action="open-edit-list" data-id="${esc(list.id)}" title="${t('lists.edit_list')}">${lucideIcon('pencil', 14)}</button>`,
          `<button class="todo-cat-shortname-btn" data-action="copy-item-link" data-link-type="list" data-id="${esc(list.id)}" title="${t('common.copy_link')}" aria-label="${t('common.copy_link')}">${lucideIcon('link', 14)}</button>`,
          `<button class="todo-cat-shortname-btn" data-action="export-list-json-copy" data-id="${esc(list.id)}" title="${t('lists.export_json_copy')}">${lucideIcon('copy', 14)}</button>`,
          `<button class="todo-cat-shortname-btn" data-action="export-list-json-download" data-id="${esc(list.id)}" title="${t('lists.export_json_download')}">${lucideIcon('download', 14)}</button>`,
          privacyActionBtn('lists', list, 'todo-cat-shortname-btn'),
          `<button class="todo-cat-delete-btn" data-action="delete-list-section" data-id="${esc(list.id)}" title="${t('common.delete')}">${lucideIcon('trash-2', 14)}</button>`,
        ])}
      </div>
    </div>
    <div class="category-nav-buttons section-chips${node.children.length > 1 ? '' : ' section-chips-collapsed'}" id="listSectionChips-${esc(list.id)}">${chips}</div>
    <div class="section-level">${childrenHtml}</div>
  </div>`;
}

function navigateToListSection(sectionId) {
  const el = document.getElementById('list-section-' + sectionId);
  if (!el) return;
  const list = listRowById(sectionId);
  scrollToAndHighlight(el, list?.color || SECTION_DEFAULT_COLOR);
}

function renderListCard(list, items, idx) {
  const color = getListColor(list, idx);
  const count = items.length;
  const isSharedList = list.name === SHARED_LIST_NAME;
  const displayName = isSharedList ? t('sharing.shared') : list.name;
  const listMasked = isMasked(listNodePrivacyChain(list.id));
  // A chosen icon can say as much as a name, so a masked list wears
  // the generic one; its colour and place still identify it to its
  // owner.
  const listIcon = isSharedList ? 'users' : (listMasked ? 'list' : (list.icon || 'list'));

  let itemsHtml = '';
  if (count === 0 && !listSearchQuery) {
    itemsHtml = `<div class="list-empty-cat" style="padding:12px 0;color:var(--muted);font-size:0.82rem;text-align:center;">${t('lists.no_items')}</div>`;
  } else {
    itemsHtml = items.map(item => renderListItem(item)).join('');
  }

  // Quick-add input — not shown for the auto-managed Shared list
  const quickAddHtml = isSharedList ? '' : `<div class="list-quick-add">
    <textarea class="list-quick-input" placeholder="${esc(t('lists.add_item'))}" maxlength="2000"
      data-action="quick-add-input" data-list-id="${esc(list.id)}" rows="1" style="resize:none;overflow:hidden;"></textarea>
    <button class="list-quick-add-btn" data-action="quick-add-list-item" data-list-id="${esc(list.id)}" title="${esc(t('lists.add_item'))}">${lucideIcon('plus', 16)}</button>
    ${state.sharing ? `<button class="sharing-share-btn" data-action="share-list-item-from-add" data-list-id="${esc(list.id)}" title="${esc(t('sharing.share'))}">${lucideIcon('share', 16)}</button>` : ''}
  </div>`;

  const shareableItems = items.filter(i => !i.shared_id);
  const shareListBtn = (state.sharing && shareableItems.length > 0)
    ? `<button class="archive-project-btn" data-action="bulk-share-list" data-id="${esc(list.id)}" title="${esc(t('sharing.share_all'))}">
          ${lucideIcon('share', 14)}
        </button>`
    : '';

  // The __shared__ list is an ordinary row, not a protected one, but
  // it keeps having no header actions at all — privacy included, for
  // consistency with the protected Shared buckets on the other tabs.
  // Its items still carry their own setting.
  const headerActions = isSharedList ? '' : `<div class="project-header-actions">${overflowActionsHtml([
        shareListBtn,
        `<button class="archive-project-btn" data-action="open-edit-list" data-id="${esc(list.id)}" title="${t('lists.edit_list')}">${lucideIcon('pencil', 14)}</button>`,
        `<button class="archive-project-btn" data-action="copy-item-link" data-link-type="list" data-id="${esc(list.id)}" title="${t('common.copy_link')}" aria-label="${t('common.copy_link')}">${lucideIcon('link', 14)}</button>`,
        `<button class="archive-project-btn" data-action="export-list-json-copy" data-id="${esc(list.id)}" title="${t('lists.export_json_copy')}">${lucideIcon('copy', 14)}</button>`,
        `<button class="archive-project-btn" data-action="export-list-json-download" data-id="${esc(list.id)}" title="${t('lists.export_json_download')}">${lucideIcon('download', 14)}</button>`,
        privacyActionBtn('lists', list, 'archive-project-btn'),
        addPositionBtn(list, 'bottom', 'toggle-list-add-position', `data-id="${esc(list.id)}"`, 'archive-project-btn'),
        `<button class="todo-cat-delete-btn" data-action="delete-list" data-id="${esc(list.id)}" title="${t('common.delete')}">${lucideIcon('trash-2', 16)}</button>`,
      ])}</div>`;

  return `<div class="project-card list-bucket" data-list-id="${esc(list.id)}" data-node-kind="bucket" data-node-id="${esc(list.id)}" style="--cat-color:${color};--cat-on-color:${onColorFor(color)}">
    <div class="project-card-header">
      <div style="display:flex;align-items:center;gap:8px;">
        <span>${lucideIcon(listIcon, 18)}</span>
        <strong style="font-size:1rem;">${listMasked ? privacyMaskHtml() + privacyEyeBtn(privacyKey('lists', list.id)) : esc(displayName)}</strong>
        <span style="font-size:0.78rem;opacity:0.75;">(${count})</span>
      </div>
      ${headerActions}
    </div>
    ${quickAddHtml}
    <div class="task-list list-item-list" data-list-id="${esc(list.id)}">
      ${itemsHtml}
    </div>
  </div>`;
}

function renderListItem(item) {
  // Masked means absent: no text, no note (not even its presence —
  // the note block simply doesn't render), no attachment chips, no
  // group name. The checkbox, checked state, drag and every action
  // stay, and the eye reveals for now.
  const masked = isMasked(listItemPrivacyChain(item));
  const checkedCls = item.checked ? ' list-item-checked' : '';
  const checkIcon = item.checked
    ? lucideIcon('check-square', 16, 'var(--accent)')
    : lucideIcon('square', 16, 'var(--muted)');
  // The check button is a toggle: its state must reach the accessibility
  // tree (aria-pressed), not just the row's CSS class and the icon, and
  // its name is the action it performs — the same common.done/common.undo
  // pair the TODO toggle uses.
  const checkTitle = item.checked ? t('common.undo') : t('common.done');
  const noteHtml = item.note && !masked
    ? `<div class="list-item-note">${truncateWithShowMore(item.note, MAX_META_DISPLAY, item.id, 'listnote')}</div>`
    : '';
  // Attachments render as link chips under the text — only the link is
  // stored on the item, the file itself is never fetched on page load.
  // Pending uploads render as chips too (ring instead of a link), so the
  // user sees them the moment files are picked.
  const attachmentsChipsHtml = masked ? '' : attachmentsHtml(item, {
    pending: listItemAttachments.pendingFor(item.id),
    actions: { remove: 'remove-list-item-attachment', cancel: 'cancel-list-item-attachment', retry: 'retry-list-item-attachment' },
    i18nPrefix: 'lists',
  });

  // Shared list item badge
  const isShared = item.shared_id && item.shared_group_id;
  // Drive-only: the upload needs the Drive adapter (absent in Demo/Local).
  const canAttach = typeof state.driveAdapter?.uploadAttachment === 'function';
  let sharedHtml = '';
  if (isShared && state.sharing) {
    const group = state.sharing.getAllGroups().find(g => g.id === item.shared_group_id);
    sharedHtml = sharedBadge(masked ? '' : (group?.name || ''), masked ? null : item.shared_group_id); // no group id either: the badge tooltip would list the members
  }

  return `<div class="bucket-item list-item${checkedCls}" data-item-id="${item.id}">
    ${sharedHtml}
    <div class="list-item-row">
      <button class="list-check-btn" data-action="toggle-list-item-check" data-id="${esc(item.id)}" title="${checkTitle}" aria-label="${checkTitle}" aria-pressed="${item.checked ? 'true' : 'false'}">${checkIcon}</button>
      <div class="list-item-content">
        <span class="list-item-text">${masked ? privacyMaskHtml() + privacyEyeBtn(privacyKey('list_items', item.id)) : truncateWithShowMore(item.text, 120, item.id, 'listtext')}</span>
        ${noteHtml}
        ${attachmentsChipsHtml}
      </div>
      <div class="list-item-actions">
        ${!isShared && state.sharing ? `<button data-action="share-existing-list-item" data-id="${esc(item.id)}" title="${t('sharing.share')}">${lucideIcon('share', 14)}</button>` : ''}
        ${isShared && _myCreatedSharedListItemIds.has(item.shared_id) ? `<button data-action="unshare-list-item" data-id="${esc(item.id)}" title="${t('sharing.unshare')}">${lucideIcon('share-off', 14)}</button>` : ''}
        ${isShared && !_myCreatedSharedListItemIds.has(item.shared_id) ? `<button data-action="copy-list-item-to-personal" data-id="${esc(item.id)}" title="${t('sharing.copy_to_personal')}">${lucideIcon('copy', 14)}</button>` : ''}
        ${canAttach ? `<button data-action="attach-to-list-item" data-id="${esc(item.id)}" title="${t('lists.attach_file')}" aria-label="${t('lists.attach_file')}">${lucideIcon('paperclip', 14)}</button>` : ''}
        <button data-action="copy-item-link" data-link-type="listitem" data-id="${esc(item.id)}" title="${t('common.copy_link')}" aria-label="${t('common.copy_link')}">${lucideIcon('link', 14)}</button>
        <button data-action="copy-item-content" data-content-type="listitem" data-id="${esc(item.id)}" title="${t('common.copy_content')}" aria-label="${t('common.copy_content')}">${lucideIcon('clipboard-copy', 14)}</button>
        ${privacyActionBtn('list_items', item)}
        <button data-action="edit-list-item-inline" data-id="${esc(item.id)}" title="Edit">${lucideIcon('pencil', 14)}</button>
        <button data-action="delete-list-item" data-id="${esc(item.id)}" title="Delete">${lucideIcon('trash-2', 14)}</button>
      </div>
    </div>
  </div>`;
}

function renderListNavButtons(lists, grouped) {
  const container = document.getElementById('listsNavButtons');
  if (!container) return;
  // Hide shared list from nav when empty
  const navLists = lists.filter(l => l.name !== SHARED_LIST_NAME || (grouped[l.id] || []).length > 0);
  // Shared list always first in nav when visible
  navLists.sort((a, b) => {
    const aShared = a.name === SHARED_LIST_NAME ? 0 : 1;
    const bShared = b.name === SHARED_LIST_NAME ? 0 : 1;
    return aShared - bShared;
  });
  container.innerHTML = navLists.map((list, idx) => {
    const isSection = isSectionRow(list);
    const count = isSection
      ? descendantBucketIds(_listTree.byId.get(list.id) || { kind: 'section', children: [] }).reduce((sum, id) => sum + (grouped[id] || []).length, 0)
      : (grouped[list.id] || []).length;
    const color = getListColor(list, idx);
    const shortname = list.shortname;
    const isSharedList = list.name === SHARED_LIST_NAME;
    const displayName = isSharedList ? t('sharing.shared') : (shortname || list.name);
    const action = isSection ? 'navigate-to-list-section' : 'navigate-to-list';
    const masked = isMasked(listNodePrivacyChain(list.id));
    return `<button class="category-nav-btn" style="--cat-color:${color}" data-action="${action}" data-id="${esc(list.id)}" title="${esc(masked ? t('privacy.hidden_content') : (isSharedList ? t('sharing.shared') : list.name))} (${count})">${masked ? privacyMaskHtml() : esc(displayName)} (${count})</button>`;
  }).join('');
}

function navigateToList(listId) {
  const card = document.querySelector(`.list-bucket[data-list-id="${listId}"]`);
  if (!card) return;
  scrollToAndHighlight(card, 'var(--accent)');
}

async function reorderListSiblings(orderedIds) {
  const reorderable = orderedIds.filter(id => {
    const l = (state.allLists || []).find(ls => ls.id === id);
    return l && l.name !== SHARED_LIST_NAME;
  });
  const updates = [];
  reorderable.forEach((id, i) => {
    const l = (state.allLists || []).find(ls => ls.id === id);
    if (l && Number(l.sort_order ?? 0) !== i) updates.push({ id, sort_order: i });
    if (l) l.sort_order = i;
  });
  await bulkSortOrder('lists', updates);
  const grid = document.getElementById('listsGrid');
  const snapshot = snapshotBuckets(grid);
  await refreshLists();
  animateBucketsFromSnapshot(grid, snapshot, 600);
  showToast(t('toast.reordered'), 'success');
}

/** Cross-section chip drag — see todoNavCrossDrop in todos.js. */
function listNavCrossDrop() {
  return {
    rootEl: document.getElementById('listsView'),
    rowOwner: (rowEl) => rowEl.id === 'listsNavButtons' ? null
      : rowEl.id.startsWith('listSectionChips-') ? rowEl.id.slice('listSectionChips-'.length) : undefined,
    canDrop: (dragId, parentId) => {
      const node = _listTree.byId.get(dragId);
      if (!node || (node.parentId || null) === (parentId || null)) return false;
      return !planNodeMove(state.allLists || [], dragId, parentId, null).error;
    },
    onMove: (dragId, parentId, beforeId) => moveListNodeToParent(dragId, parentId, beforeId),
  };
}

async function moveListNodeToParent(dragId, parentId, beforeId) {
  const plan = planNodeMove(state.allLists || [], dragId, parentId, beforeId);
  if (plan.error || !plan.updates?.length) return;
  // FLIP glide around the re-render — see moveTodoNodeToParent.
  const grid = document.getElementById('listsGrid');
  const snapshot = snapshotBuckets(grid);
  for (const u of plan.updates) {
    await state.db.from('lists').update({ parent_id: u.parent_id, sort_order: u.sort_order }).eq('id', u.id);
  }
  await refreshLists();
  animateBucketsFromSnapshot(grid, snapshot, 600);
}

function initListNavBtnReorder() {
  const skipIds = new Set();
  const sharedList = (state.allLists || []).find(l => l.name === SHARED_LIST_NAME);
  if (sharedList) skipIds.add(sharedList.id);
  initNavBtnReorder('listsNavButtons', {
    idAttr: 'id',
    skipIds,
    onReorder: reorderListSiblings,
    crossDrop: listNavCrossDrop(),
  });
}

function initListSectionNavBtnReorder(sectionId) {
  initNavBtnReorder('listSectionChips-' + sectionId, {
    idAttr: 'id',
    skipIds: new Set(),
    onReorder: reorderListSiblings,
    crossDrop: listNavCrossDrop(),
  });
}


// ===================================================================
// HOVER-DELAY, DRAG & DROP, INLINE EDIT
// ===================================================================

function initListHoverDelay(listEl) {
  initItemHoverDelay(listEl, {
    itemSelector: '.list-item',
    rowSelector: '.list-item-row',
    actionsSelector: '.list-item-actions',
    textSelector: '.list-item-text',
    onDblClick: (item) => {
      const id = item.dataset.itemId;
      if (id) editListItemInlineFull(id);
    },
  });
}

function initListItemDragDrop(listId, listEl) {
  initItemDragDrop(listEl, {
    itemSelector: '.list-item',
    idAttr: 'itemId',
    actionsSelector: '.list-item-actions',
    crossContainerSelector: '.list-item-list',
    getContainerId: (el) => el.dataset.listId,
    onReorder: async (orderedIds, { draggedId, sourceContainerId, targetContainerId, sourceContainer } = {}) => {
      const allItems = state.allListItems || [];
      const crossMove = sourceContainerId && targetContainerId && sourceContainerId !== targetContainerId;

      if (crossMove) {
        // --- Cross-list move ---
        const movedItem = allItems.find(x => x.id === draggedId);
        if (!movedItem) return;

        // Update list_id in memory
        movedItem.list_id = targetContainerId;

        // Diff target list — dragged item handled in FK update below
        const targetUpdates = [];
        let draggedSortOrder = 0;
        orderedIds.forEach((id, i) => {
          const it = allItems.find(x => x.id === id);
          if (!it) return;
          if (id === draggedId) { draggedSortOrder = i; }
          else if (Number(it.sort_order ?? 0) !== i) { targetUpdates.push({ id, sort_order: i }); }
          it.sort_order = i;
        });

        // Diff source list
        const sourceItems = allItems
          .filter(x => x.list_id === sourceContainerId)
          .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
        const sourceUpdates = [];
        sourceItems.forEach((it, i) => {
          if (Number(it.sort_order ?? 0) !== i) sourceUpdates.push({ id: it.id, sort_order: i });
          it.sort_order = i;
        });

        // DB: write list_id + sort_order for dragged item, then bulk the rest
        await state.db.from('list_items').update({ list_id: targetContainerId, sort_order: draggedSortOrder }).eq('id', draggedId);
        await Promise.all([
          bulkSortOrder('list_items', targetUpdates),
          bulkSortOrder('list_items', sourceUpdates),
        ]);

        // Refresh: sharing cleanup if needed
        if (movedItem.shared_id && movedItem.shared_group_id && state.sharing) {
          // Shared items keep their sharing data, only list_id is local
        }

        await refreshLists();
        showToast(t('toast.moved'), 'success');
      } else {
        // --- Same-list reorder ---
        await reorderItems({
          orderedIds,
          allItems,
          tableName: 'list_items',
          reinitFn: () => initListItemDragDrop(sourceContainerId || listId, sourceContainer || listEl),
        });
      }
    },
  });
}

function editListItemInline(id) {
  return editListItemInlineFull(id);
}

async function editListItemInlineFull(id) {
  const item = (state.allListItems || []).find(x => x.id === id);
  if (!item) return;
  // Editing — pencil or double-click, same path — is explicit
  // intent, so the item reveals first. No re-render: the editor is
  // about to replace this row's text in place.
  if (!await revealPrivacy(privacyKey('list_items', id), { rerender: false, masked: isMasked(listItemPrivacyChain(item)) })) return;
  const el = document.querySelector(`.list-item[data-item-id="${id}"] .list-item-text`);
  if (!el) return;

  const actionsEl = el.closest('.list-item')?.querySelector('.list-item-actions');
  if (actionsEl) actionsEl.classList.remove('visible');

  const extras = document.createElement('div');
  extras.className = 'inline-edit-extras';

  // Note row
  const row = document.createElement('div');
  row.className = 'inline-edit-row inline-edit-row-note';
  const label = document.createElement('label');
  label.className = 'inline-edit-label';
  label.textContent = t('common.notes');
  const input = document.createElement('textarea');
  input.className = 'task-edit-input';
  input.value = item.note || '';
  input.placeholder = t('lists.note_placeholder');
  input.rows = 1;
  input.maxLength = LIST_NOTE_MAX_LEN;
  input.style.overflow = 'hidden';
  input.style.resize = 'none';
  input.style.width = '100%';
  input.style.boxSizing = 'border-box';
  input.style.flex = 'none';
  // Allow Enter to create newlines — stop propagation so extraEl handler doesn't finishEdit
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') e.stopPropagation();
  });
  // Auto-size the textarea
  input.addEventListener('input', () => {
    input.style.height = '0';
    input.style.height = input.scrollHeight + 'px';
  });
  row.appendChild(label);
  row.appendChild(input);
  extras.appendChild(row);

  // List selector row — move item between lists
  const allLists = state.allLists || [];
  if (allLists.length > 1) {
    const listRow = document.createElement('div');
    listRow.className = 'inline-edit-row';
    const listLabel = document.createElement('label');
    listLabel.className = 'inline-edit-label';
    listLabel.textContent = t('common.list');
    // The shared coloured picker over exactly the rows the select
    // offered, in its order — Shared only for an item already in it,
    // sections as they stood. Paths read segment-masked with eyes
    // where the select could only dot the whole name.
    const listField = document.createElement('span');
    listField.className = 'list-inline-picker';
    mountBucketPicker(listField, {
      value: item.list_id, ariaLabel: t('common.list'),
      options: () => (state.allLists || [])
        .filter(l => l.name !== SHARED_LIST_NAME || l.id === item.list_id)
        .map(l => _listTree.byId.get(l.id)).filter(Boolean)
        .map(n => n.row.name === SHARED_LIST_NAME
          ? { ...bucketNodeOption('lists', n, _listTree.byId, { color: SHARED_CATEGORY_COLOR, emptyIsGeneral: false }), name: t('sharing.shared'), path: '' }
          : bucketNodeOption('lists', n, _listTree.byId, { color: getListColor(n.row), emptyIsGeneral: false })),
    });
    listRow.appendChild(listLabel);
    listRow.appendChild(listField);
    extras.appendChild(listRow);
  }

  const listSelect = extras.querySelector('.list-inline-picker input[type="hidden"]');

  inlineEditText(el, item.text, {
    maxLength: 2000,
    extraEl: extras,
    containerEl: el.closest('.list-item'),
    collectExtra: () => ({
      note: input.value.trim(),
      list_id: listSelect ? listSelect.value : item.list_id,
    }),
    saveFn: async (newText, extra) => {
      const updates = {};
      if (newText !== item.text) updates.text = newText;
      if (extra && (extra.note || '') !== (item.note || '')) updates.note = extra.note || null;
      if (extra && extra.list_id && extra.list_id !== item.list_id) updates.list_id = extra.list_id;
      if (Object.keys(updates).length === 0) return;

      // Shared → text & note go to Drive payload
      if (item.shared_id && item.shared_group_id && state.sharing) {
        const drivePayload = {};
        if ('text' in updates) drivePayload.text = updates.text;
        if ('note' in updates) drivePayload.note = updates.note;
        if (Object.keys(drivePayload).length > 0) {
          const currentPayload = item._shared?.payload || {};
          // Optimistic: upload in the background; a failure rolls the
          // in-memory shared item back (adapter) and refreshes the view.
          state.sharing.updateItem(item.shared_group_id, item.shared_id, { payload: { ...currentPayload, ...drivePayload } })
            .catch(e => {
              console.warn('Failed to update shared list item:', e);
              renderLists();
              showToast(t('toast.update_failed'), 'error');
            });
        }
        // list_id is local-only — update pointer directly
        if ('list_id' in updates) {
          await state.db.from('list_items').update({ list_id: updates.list_id }).eq('id', id);
        }
        Object.assign(item, updates);
        showToast(t('toast.updated'), 'success');
        return;
      }

      // Normal → local DB
      updates.updated_at = new Date().toISOString();
      const { error } = await state.db.from('list_items').update(updates).eq('id', id);
      if (error) { showToast(t('toast.update_failed') + ': ' + error.message, 'error'); return; }
      Object.assign(item, updates);
      showToast(t('toast.updated'), 'success');
    },
    refreshFn: renderLists,
  });
}


// ===================================================================
// CRUD — ITEMS
// ===================================================================

async function quickAddListItem(inputEl, listId) {
  // Support delegation: inputEl may be event or element, listId may be in dataset
  let actualInput = null;
  let actualListId = listId;

  if (inputEl && inputEl.target) {
    // Called as event handler wrapper via delegation - resolve
    const el = inputEl.target.closest ? inputEl.target.closest('[data-action="quick-add-list-item"]') : null;
    if (el) {
      actualListId = el.dataset.listId || actualListId;
      const wrapper = el.closest('.list-quick-add');
      actualInput = wrapper ? wrapper.querySelector('.list-quick-input') : null;
    }
  } else if (typeof inputEl === 'string' && !listId) {
    // Called as quickAddListItem(listId) from old onkeydown handler - not used anymore
    actualListId = inputEl;
    actualInput = null;
  } else if (inputEl && inputEl.dataset && inputEl.dataset.listId) {
    // inputEl is actually the input with data-list-id
    actualInput = inputEl;
    actualListId = inputEl.dataset.listId || listId;
  } else {
    actualInput = inputEl;
  }

  // If called via button click delegation, actualInput is the input element sibling
  if (!actualInput && typeof actualListId === 'string') {
    // fallback: try to find via DOM if we have listId but no input
    // Will search for quick-input in same list-bucket
    const card = document.querySelector(`.list-bucket[data-list-id="${actualListId}"]`);
    if (card) actualInput = card.querySelector('.list-quick-input');
  }

  // If actualInput is still the button, find its sibling input
  if (actualInput && actualInput.classList && actualInput.classList.contains('list-quick-add-btn')) {
    const wrapper = actualInput.closest('.list-quick-add');
    actualInput = wrapper ? wrapper.querySelector('.list-quick-input') : null;
  }

  // For quick-add-input Enter handler: actualInput is the input itself
  if (actualInput && !actualListId) {
    actualListId = actualInput.dataset.listId || actualInput.getAttribute('data-list-id');
  }

  const inputToUse = actualInput;
  if (!inputToUse) return;
  const text = inputToUse.value.trim();
  if (!text) return;

  // Show saving state on the quick-add row
  const wrapper = inputToUse.closest('.list-quick-add');
  const btn = wrapper && wrapper.querySelector('.list-quick-add-btn');
  const btnHtml = btn ? btn.innerHTML : '';
  if (btn) btn.innerHTML = `<span class="list-saving-spinner"></span>`;
  inputToUse.disabled = true;

  const items = (state.allListItems || []).filter(i => i.list_id === actualListId);
  const listRow = (state.allLists || []).find(l => l.id === actualListId);
  // The bucket's add_position decides the landing spot; Lists default
  // to the bottom (the historic max + 1) when the row carries none.
  const sortOrder = addPositionSortOrder(items, bucketAddPosition(listRow, 'bottom'));

  const { error } = await state.db.from('list_items').insert({
    list_id: actualListId,
    text,
    sort_order: sortOrder,
  });

  // Restore input state
  inputToUse.disabled = false;
  if (btn) btn.innerHTML = btnHtml;

  if (error) { showToast(t('toast.failed_to_add') + ': ' + error.message, 'error'); return; }

  inputToUse.value = '';
  if (inputToUse.tagName === 'TEXTAREA') { inputToUse.style.height = ''; }
  showToast(t('toast.added'), 'success');
  await refreshLists();
}

// ── Bucket add position (header kebab): flip where quick-adds land ──
const _pendingAddPosition = new Set();

async function toggleListAddPosition(id, btnEl) {
  if (!id || _pendingAddPosition.has(id)) return;
  const list = (state.allLists || []).find(l => l.id === id);
  if (!list || isSectionRow(list)) return;
  _pendingAddPosition.add(id);
  const btn = btnEl instanceof HTMLElement ? btnEl : null;
  if (btn) { btn.disabled = true; btn.classList.add('is-pending'); btn.setAttribute('aria-busy', 'true'); }
  try {
    const next = bucketAddPosition(list, 'bottom') === 'top' ? 'bottom' : 'top';
    const { error } = await state.db.from('lists').update({ add_position: next }).eq('id', id);
    if (error) throw error;
    list.add_position = next;
    showToast(t(next === 'top' ? 'common.add_position_top' : 'common.add_position_bottom'), 'success');
    await refreshLists();
  } catch (e) {
    showToast(t('toast.failed_to_update') + ': ' + (e.message || e), 'error');
  } finally {
    _pendingAddPosition.delete(id);
    if (btn) { btn.disabled = false; btn.classList.remove('is-pending'); btn.removeAttribute('aria-busy'); }
  }
}
window.toggleListAddPosition = toggleListAddPosition;

const _pendingListItemToggles = new Set();

async function toggleListItemCheck(id, btnEl) {
  if (!id) return;
  if (_pendingListItemToggles.has(id)) return;
  _pendingListItemToggles.add(id);

  // FLIP: snapshot row positions before the save — the render rebuilds
  // the grid, so the rank change glides from these positions.
  const listsGrid = document.getElementById('listsGrid');
  const rowSnapshot = snapshotRows(listsGrid, '.list-item', 'data-item-id');

  const safeId = CSS && CSS.escape ? CSS.escape(id) : id.replace(/"/g, '\"');
  const allBtns = document.querySelectorAll(`button[data-action="toggle-list-item-check"][data-id="${safeId}"]`);
  const targetBtn = btnEl instanceof HTMLElement ? btnEl : (allBtns[0] || null);
  const toToggle = new Set([...allBtns, ...(targetBtn ? [targetBtn] : [])]);
  toToggle.forEach(b => { b.disabled = true; b.classList.add('saving', 'is-pending'); b.setAttribute('aria-busy', 'true'); });

  try {
    const item = (state.allListItems || []).find(x => x.id === id);
    if (!item) return;
    const newVal = item.checked ? 0 : 1;

    // Shared → Drive only (optimistic)
    if (item.shared_id && item.shared_group_id && state.sharing) {
      // Stage locally, refresh on staging; the upload runs in the background.
      // A failure rolls the in-memory shared item back (adapter).
      let onStaged;
      const staged = new Promise(resolve => { onStaged = resolve; });
      const upload = newVal
        ? state.sharing.completeItem(item.shared_group_id, item.shared_id, undefined, { onStaged })
        : state.sharing.uncompleteItem(item.shared_group_id, item.shared_id, { onStaged });
      upload.then(
        () => {},
        (e) => { renderLists(); showToast(e.message, 'error'); }
      );
      await Promise.race([staged, upload.then(() => {}, () => {})]);
      item.checked = newVal;
      renderLists();
      return;
    }

    // Normal → local DB
    const { error } = await state.db.from('list_items').update({
      checked: newVal,
      updated_at: new Date().toISOString(),
    }).eq('id', id);
    if (error) { showToast(t('toast.update_failed'), 'error'); return; }
    item.checked = newVal;
    renderLists();
  } finally {
    _pendingListItemToggles.delete(id);
    // The render above rebuilt the grid; glide moved rows to their new ranks.
    animateRowsFromSnapshot(listsGrid, '.list-item', 'data-item-id', rowSnapshot);
    // Re-assert aria-pressed from the settled state: after a re-render
    // these nodes are detached and this is a no-op, but on the error path
    // (no re-render, no state change) the live buttons must still report
    // the state the item actually kept.
    const settled = (state.allListItems || []).find(x => x.id === id);
    toToggle.forEach(b => {
      b.disabled = false; b.classList.remove('saving', 'is-pending'); b.removeAttribute('aria-busy');
      if (settled) b.setAttribute('aria-pressed', settled.checked ? 'true' : 'false');
    });
  }
}

async function deleteListItem(id) {
  const item = (state.allListItems || []).find(x => x.id === id);
  if (!item) return;
  showConfirmAction(
    t('common.delete'),
    isMasked(listItemPrivacyChain(item)) ? `Remove ${esc(t('privacy.hidden_item'))}?` : `Remove "${renderMd(item.text)}"?`,
    async () => {
      const pointerRow = item.shared_id ? { ...item } : null;
      const { error } = await state.db.from('list_items').delete().eq('id', id);
      if (error) { showToast(t('toast.delete_failed'), 'error'); return; }

      // Shared → delete from Drive too (removes for all group members).
      // The upload runs in the background; a failure restores the pointer row.
      if (item.shared_id && item.shared_group_id && state.sharing) {
        let onStaged;
        const staged = new Promise(resolve => { onStaged = resolve; });
        const upload = state.sharing.deleteItem(item.shared_group_id, item.shared_id, { onStaged });
        upload.then(
          () => {},
          async (e) => {
            console.warn('Failed to delete shared list item from Drive:', e);
            if (pointerRow) await state.db.from('list_items').insert(pointerRow);
            renderLists();
            showToast(t('toast.delete_failed'), 'error');
          }
        );
        await Promise.race([staged, upload.then(() => {}, () => {})]);
      }

      // Animate item out before re-rendering
      const el = document.querySelector(`[data-item-id="${CSS.escape(id)}"]`);
      await animateItemRemoval(el);

      // Best-effort: trash MY Drive attachments so they don't linger
      // orphaned in the attachments folder. Never another member's files:
      // only the file's owner can trash a Drive file, and the decision is
      // to leave other members' files alone entirely — no attempt is made.
      // A failure here never blocks the deletion — the links are already
      // gone with the row.
      await trashOwnItemAttachments(item, state.allListItems);

      showToast(t('toast.removed'), 'info');
      await refreshLists();
    },
    null,
    { messageHtml: true }
  );
}

// ── List item attachments ──────────────────────────────────────────
// Pending (optimistic) attachments: uploads in flight or failed,
// keyed by item id, then by a client-side pending id. Memory-only — a
// reload drops them (the XHR dies with the page; a file that already
// ── List item attachments ──
// The upload queue, chips and grant orchestration live in
// js/attachments.js (shared with TODOs and Habits since v2.32.193);
// this instance wires it to the list_items column and the shared
// list-item payload. Attach renders in the row actions on desktop and
// behind the kebab on touch (TOUCH_PRIMARY_ACTIONS.list).
/** Write an item's attachment list — payload for shared items, column for personal ones. */
async function saveListItemAttachments(item, next) {
  if (item.shared_id && item.shared_group_id && state.sharing) {
    const currentPayload = item._shared?.payload || {};
    await state.sharing.updateItem(item.shared_group_id, item.shared_id, {
      payload: { ...currentPayload, attachments: next },
    });
    return;
  }
  const { error } = await state.db.from('list_items')
    .update({ attachments: serializeAttachments(next) })
    .eq('id', item.id);
  if (error) throw error;
}

const listItemAttachments = createAttachmentQueue({
  getItem: (id) => (state.allListItems || []).find(x => x.id === id),
  getLocalItems: () => state.allListItems || [],
  saveAttachments: saveListItemAttachments,
  render: () => renderLists(),
  actions: { remove: 'remove-list-item-attachment', cancel: 'cancel-list-item-attachment', retry: 'retry-list-item-attachment' },
  i18nPrefix: 'lists',
});

// ===================================================================
// CRUD — LISTS
// ===================================================================

function addListModalHTML() {
  return `<div class="modal">
    <h2>${lucideIcon('list', 20)} ${t('lists.add_list')}</h2>
    <label>${t('common.name')}</label>
    <input type="text" id="newListName" placeholder="${t('lists.name_placeholder')}" maxlength="100"
      data-action="save-new-list-on-enter">
    <div class="modal-row">
      <div class="modal-field">
        <label>${t('common.shortname')}</label>
        <input type="text" id="newListShortname" placeholder="${t('common.shortname_placeholder')}" maxlength="20"
          data-action="save-new-list-on-enter">
      </div>
      <div class="modal-field">
        <label>${t('common.color')}</label>
        <input type="color" id="newListColor">
      </div>
    </div>
    <div class="modal-actions">
      <button class="modal-cancel" data-action="close-add-list">${t('common.cancel')}</button>
      <button class="modal-save" data-action="save-new-list">${t('common.add')}</button>
    </div>
  </div>`;
}

function editListModalHTML() {
  return `<div class="modal">
    <h2>${lucideIcon('pencil', 20)} ${t('lists.edit_list')}</h2>
    <input type="hidden" id="editListId">
    <label>${t('common.name')}</label>
    <input type="text" id="editListName" maxlength="100"
      data-action="save-edit-list-on-enter">
    <label>${t('common.section_parent')}</label>
    <span id="editListParentField"></span>
    <div class="modal-row">
      <div class="modal-field">
        <label>${t('common.shortname')}</label>
        <input type="text" id="editListShortname" maxlength="20" placeholder="${t('common.shortname_placeholder')}"
          data-action="save-edit-list-on-enter">
      </div>
      <div class="modal-field">
        <label>${t('common.color')}</label>
        <input type="color" id="editListColor">
      </div>
    </div>
    <div class="modal-actions">
      <button class="modal-cancel" data-action="close-edit-list">${t('common.cancel')}</button>
      <button class="modal-save" data-action="save-edit-list">${t('common.save')}</button>
    </div>
  </div>`;
}

function initListModals() {
  const app = document.getElementById('app');

  const m1 = document.createElement('div');
  m1.className = 'modal-overlay';
  m1.id = 'addListModal';
  m1.innerHTML = addListModalHTML();
  app.appendChild(m1);

  const m2 = document.createElement('div');
  m2.className = 'modal-overlay';
  m2.id = 'editListModal';
  m2.dataset.action = 'close-edit-list';
  m2.dataset.overlayClose = 'true';
  m2.innerHTML = editListModalHTML();
  app.appendChild(m2);

  const m3 = document.createElement('div');
  m3.className = 'modal-overlay';
  m3.id = 'deleteListSectionModal';
  m3.dataset.action = 'close-delete-list-section-modal';
  m3.dataset.overlayClose = 'true';
  m3.innerHTML = deleteListSectionModalHTML();
  app.appendChild(m3);
}

function openAddListModal(parentId = null) {
  const modal = document.getElementById('addListModal');
  modal.innerHTML = addListModalHTML();
  modal.dataset.parentId = parentId || '';
  document.getElementById('newListName').value = '';
  document.getElementById('newListShortname').value = '';
  document.getElementById('newListColor').value = nextPaletteColor(state.allLists);
  modal.classList.add('visible');
  setTimeout(() => document.getElementById('newListName').focus(), 100);
}

function openAddListInSection(sectionId) {
  openAddListModal(sectionId);
}

function closeAddListModal() {
  { const m = document.getElementById('addListModal'); m.classList.remove('visible'); m.innerHTML = ''; } // no revealed name left in hidden DOM; the opener rebuilds it
}

async function saveNewList() {
  const segments = parseSectionPath(document.getElementById('newListName').value.trim());
  const shortname = document.getElementById('newListShortname').value.trim();
  const color = document.getElementById('newListColor').value;

  if (!segments.length) { showToast(t('toast.enter_name'), 'error'); return; }
  const modal = document.getElementById('addListModal');
  const startParentId = modal?.dataset.parentId || null;
  const name = segments[segments.length - 1];
  try {
    const parentId = await ensureListSectionChain(segments.slice(0, -1), startParentId);
    if (siblingNameTaken(state.allLists || [], parentId, name, null)) {
      showToast(t('toast.list_exists_at_level', name), 'error'); return;
    }
    const { error } = await state.db.from('lists').insert({
      name,
      shortname: shortname || null,
      color: color || '#14b8a6',
      sort_order: nextListSortOrder(parentId),
      kind: 'bucket', parent_id: parentId,
    });
    if (error) { showToast(t('toast.failed_to_add') + ': ' + error.message, 'error'); return; }
  } catch (e) {
    showToast(t('toast.failed_to_add') + ': ' + e.message, 'error'); return;
  }

  closeAddListModal();
  showToast(t('toast.added'), 'success');
  await refreshLists();
}

/** Fill the edit modal's parent picker: Root + sections, excluding the
 *  row being edited and its descendants. */
function populateListParentSelect(currentRow) {
  const field = document.getElementById('editListParentField');
  if (!field) return;
  mountBucketPicker(field, {
    id: 'editListParent',
    value: currentRow?.parent_id || '',
    ariaLabel: t('common.section_parent'),
    options: () => {
      const excluded = new Set();
      if (currentRow) {
        excluded.add(currentRow.id);
        const node = _listTree.byId.get(currentRow.id);
        if (node) for (const d of descendantsOf(node)) excluded.add(d.id);
      }
      return [bucketRootOption(), ...[..._listTree.byId.values()]
        .filter(n => n.kind === 'section' && !excluded.has(n.id) && n.row.name !== SHARED_LIST_NAME)
        .map(n => bucketNodeOption('lists', n, _listTree.byId,
          { color: getListColor(n.row), emptyIsGeneral: false }))];
    },
  });
}

async function openEditListModal(listId) {
  const list = (state.allLists || []).find(l => l.id === listId);
  if (!list) return;
  // Editing is explicit intent: the modal shows the real name, and
  // the reveal keeps the card behind it honest. No re-render — the
  // modal is about to cover the view.
  if (!await revealPrivacy(privacyKey('lists', listId), { rerender: false, masked: isMasked(listNodePrivacyChain(listId)) })) return;
  const modal = document.getElementById('editListModal');
  modal.innerHTML = editListModalHTML();
  document.getElementById('editListId').value = listId;
  document.getElementById('editListName').value = list.name || '';
  document.getElementById('editListShortname').value = list.shortname || '';
  document.getElementById('editListColor').value = list.color || '#14b8a6';
  populateListParentSelect(list);
  modal.classList.add('visible');
  setTimeout(() => document.getElementById('editListName').focus(), 100);
}

function closeEditListModal() {
  { const m = document.getElementById('editListModal'); m.classList.remove('visible'); m.innerHTML = ''; } // no revealed name left in hidden DOM; the opener rebuilds it
}

async function saveEditList() {
  const id = document.getElementById('editListId').value;
  const list = listRowById(id);
  if (!list) return;
  const rawName = document.getElementById('editListName').value.trim();
  const shortname = document.getElementById('editListShortname').value.trim();
  const color = document.getElementById('editListColor').value;

  // Parent picker chooses the parent; a typed path overrides it.
  let targetName = rawName;
  let targetParentId = document.getElementById('editListParent')?.value || null;
  if (rawName.includes('>')) {
    const segments = parseSectionPath(rawName);
    if (!segments.length) { showToast(t('toast.enter_name'), 'error'); return; }
    targetName = segments[segments.length - 1];
    try {
      targetParentId = await ensureListSectionChain(segments.slice(0, -1), null, id);
    } catch (e) {
      showToast(t('toast.name_required'), 'error'); return;
    }
  }
  if (!targetName) { showToast(t('toast.enter_name'), 'error'); return; }
  if (siblingNameTaken(state.allLists || [], targetParentId, targetName, id)) {
    showToast(t('toast.list_exists_at_level', targetName), 'error'); return;
  }
  const isSection = isSectionRow(list);
  const updates = {
    name: targetName,
    shortname: shortname || null,
    color: color || '#14b8a6',
    parent_id: targetParentId,
    updated_at: new Date().toISOString(),
  };
  if (targetParentId !== (list.parent_id || null)) updates.sort_order = nextListSortOrder(targetParentId);

  const { error } = await state.db.from('lists').update(updates).eq('id', id);
  if (error) { showToast(t('toast.update_failed') + ': ' + error.message, 'error'); return; }

  closeEditListModal();
  showToast(t('toast.updated'), 'success');
  await refreshLists();
}

async function deleteList(listId) {
  const list = (state.allLists || []).find(l => l.id === listId);
  if (!list) return;
  if (isSectionRow(list)) { deleteListSection(listId); return; }
  const items = (state.allListItems || []).filter(i => i.list_id === listId);
  const itemCount = items.length;
  const shownName = isMasked(listNodePrivacyChain(listId)) ? t('privacy.hidden_bucket') : list.name;
  const msg = itemCount > 0
    ? `Delete "${shownName}" and its ${itemCount} item(s)?`
    : `Delete "${shownName}"?`;
  showConfirmAction(
    t('common.delete'),
    msg,
    async () => {
      // Snapshots for rollback.
      const listRow = { ...list };
      const itemRows = items.map(i => ({ ...i }));
      // Delete locally first to unblock the UI.
      if (itemCount > 0) await state.db.from('list_items').delete().eq('list_id', listId);
      const { error } = await state.db.from('lists').delete().eq('id', listId);
      if (error) { showToast(t('toast.delete_failed'), 'error'); return; }
      showToast(t('toast.removed'), 'info');
      await refreshLists();
      // Attachment cleanup runs unawaited after the refresh (v2.32.198):
      // deleting a list is deleting each of its items, and the reference
      // set is computed once for the batch.
      trashBatchItemAttachments(items, state.allListItems).catch(e => console.warn('Failed to trash batch attachments:', e));
      // Delete shared items from Drive in the background (sequential, etag
      // order). A failure restores the list and its items locally.
      if (state.sharing) {
        const sharedItems = items.filter(i => i.shared_id && i.shared_group_id);
        if (sharedItems.length) {
          const upload = (async () => {
            for (const item of sharedItems) {
              await state.sharing.deleteItem(item.shared_group_id, item.shared_id);
            }
          })();
          upload.catch(async (e) => {
            console.warn('Failed to delete shared list items from Drive:', e);
            await state.db.from('lists').insert(listRow);
            for (const r of itemRows) await state.db.from('list_items').insert(r);
            await refreshLists();
            showToast(t('toast.delete_failed'), 'error');
          });
        }
      }
    }
  );
}


// ===================================================================
// EXPORTS
// ===================================================================

// ── Section delete (Lists) ───────────────────────────────────────
// Empty sections delete directly; non-empty sections ask: delete the
// subtree, or move its children up one level.
let _pendingListSectionDelete = null;

function deleteListSection(sectionId) {
  const node = _listTree.byId.get(sectionId);
  const list = listRowById(sectionId);
  if (!node || !list || !isSectionRow(list)) return;
  if (!node.children.length) {
    showConfirmAction(t('common.delete'), t('common.section_delete_empty', isMasked(listNodePrivacyChain(sectionId)) ? t('privacy.hidden_bucket') : list.name), async () => {
      await state.db.from('lists').delete().eq('id', sectionId);
      showToast(t('toast.deleted'), 'info');
      await refreshLists();
    });
    return;
  }
  _pendingListSectionDelete = sectionId;
  const modal = document.getElementById('deleteListSectionModal');
  if (!modal) return;
  modal.innerHTML = deleteListSectionModalHTML();
  document.getElementById('deleteListSectionName').textContent = isMasked(listNodePrivacyChain(sectionId)) ? t('privacy.hidden_bucket') : list.name;
  modal.classList.add('visible');
}

function deleteListSectionModalHTML() {
  return `<div class="modal">
    <h2>${lucideIcon('folder', 20)} ${t('common.section_delete_title')}</h2>
    <p>${t('common.section_delete_msg')} <strong id="deleteListSectionName"></strong></p>
    <div class="modal-actions">
      <button class="modal-cancel" data-action="close-delete-list-section-modal">${t('common.cancel')}</button>
      <button class="btn" data-action="delete-list-section-move-up">${t('common.section_delete_move_up')}</button>
      <button class="modal-save" data-action="delete-list-section-subtree">${t('common.section_delete_subtree')}</button>
    </div>
  </div>`;
}

function closeDeleteListSectionModal() {
  _pendingListSectionDelete = null;
  { const m = document.getElementById('deleteListSectionModal'); m?.classList.remove('visible'); if (m) m.innerHTML = ''; } // no revealed name left in hidden DOM
}

async function deleteListSectionMoveUp() {
  const sectionId = _pendingListSectionDelete;
  if (!sectionId) return;
  _pendingListSectionDelete = null;
  { const m = document.getElementById('deleteListSectionModal'); m?.classList.remove('visible'); if (m) m.innerHTML = ''; } // no revealed name left in hidden DOM
  const node = _listTree.byId.get(sectionId);
  if (!node) return;
  const parentId = node.parentId || null;
  const parentChildren = [..._listTree.byId.values()]
    .filter(n => (n.parentId || null) === parentId)
    .sort((a, b) => (Number(a.row.sort_order) || 0) - (Number(b.row.sort_order) || 0));
  const moving = [...node.children];
  const movingIds = new Set(moving.map(n => n.id));
  const rest = parentChildren.filter(n => n.id !== sectionId);
  const at = Math.max(0, parentChildren.findIndex(n => n.id === sectionId));
  const finalOrder = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
  for (let i = 0; i < finalOrder.length; i++) {
    const n = finalOrder[i];
    const updates = { sort_order: i, updated_at: new Date().toISOString() };
    if (movingIds.has(n.id)) updates.parent_id = parentId;
    if (Number(n.row.sort_order) !== i || updates.parent_id !== undefined) {
      await state.db.from('lists').update(updates).eq('id', n.id);
    }
  }
  await state.db.from('lists').delete().eq('id', sectionId);
  showToast(t('toast.deleted'), 'info');
  await refreshLists();
}

async function deleteListSectionSubtree() {
  const sectionId = _pendingListSectionDelete;
  if (!sectionId) return;
  _pendingListSectionDelete = null;
  { const m = document.getElementById('deleteListSectionModal'); m?.classList.remove('visible'); if (m) m.innerHTML = ''; } // no revealed name left in hidden DOM
  const node = _listTree.byId.get(sectionId);
  if (!node) return;
  const subtree = [node, ...descendantsOf(node)];
  const bucketIds = subtree.filter(n => n.kind === 'bucket').map(n => n.id);
  const sectionIds = subtree.filter(n => n.kind === 'section').map(n => n.id).reverse();
  const listRows = subtree.map(n => ({ ...n.row }));
  const itemRows = [];
  for (const bid of bucketIds) {
    const { data } = await state.db.from('list_items').select('*').eq('list_id', bid);
    for (const r of (data || [])) itemRows.push(r);
  }
  for (const bid of bucketIds) await state.db.from('list_items').delete().eq('list_id', bid);
  for (const bid of bucketIds) await state.db.from('lists').delete().eq('id', bid);
  for (const sid of sectionIds) await state.db.from('lists').delete().eq('id', sid);
  showToast(t('toast.deleted'), 'info');
  await refreshLists();
  // Attachment cleanup runs unawaited after the refresh (v2.32.198) —
  // see deleteList: reference set once for the subtree.
  trashBatchItemAttachments(itemRows, state.allListItems).catch(e => console.warn('Failed to trash batch attachments:', e));
  if (state.sharing) {
    const sharedItems = itemRows.filter(i => i.shared_id && i.shared_group_id);
    if (sharedItems.length) {
      (async () => {
        for (const item of sharedItems) await state.sharing.deleteItem(item.shared_group_id, item.shared_id);
      })().catch(async (e) => {
        console.warn('Failed to delete shared list items from Drive:', e);
        for (const r of listRows) await state.db.from('lists').insert(r);
        for (const r of itemRows) await state.db.from('list_items').insert(r);
        await refreshLists();
        showToast(t('toast.delete_failed'), 'error');
      });
    }
  }
}

// ── Shared List Items — sync pointers ─────────────────────────────

let _syncingListItems = false;
let _bulkShareInProgress = new Set();
const _pendingShare = new Set();
// ── Shared list: auto-created landing list for received shared items ──
const SHARED_LIST_NAME = '__shared__';
const _myCreatedSharedListItemIds = new Set(); // shared_ids where current user is creator

async function getOrCreateSharedList(localLists) {
  // Look for existing shared list (by internal name)
  let existing = localLists.find(l => l.name === SHARED_LIST_NAME);
  if (existing) return existing;

  const maxOrder = localLists.reduce((m, l) => Math.max(m, l.sort_order || 0), 0);
  const { data: created, error } = await state.db.from('lists').insert({
    name: SHARED_LIST_NAME,
    color: SHARED_CATEGORY_COLOR,
    icon: 'users',
    sort_order: maxOrder + 1,
  }).select().single();

  if (error) {
    console.warn('getOrCreateSharedList: failed to create', error);
    return null;
  }

  let result = created;
  if (!result?.id) {
    // Fallback: query for it
    const rows = await fetchAll(() => state.db.from('lists').select('id,name,sort_order,color,icon').eq('name', SHARED_LIST_NAME));
    result = rows?.[0] || null;
  }
  if (result) localLists.push(result);
  return result;
}

// Last-seen updated_at per shared list item: detects remote content edits,
// which change the in-memory item (and therefore the rendered view) without
// touching any local pointer row.
const _sharedListItemSeenAt = new Map();

async function syncSharedListItems() {
  if (_syncingListItems) return false;
  _syncingListItems = true;
  try {
    return await _doSyncSharedListItems();
  } finally {
    _syncingListItems = false;
  }
}
async function repairSharedListItemPointers(rows, lists) {
  if (!state.db?.connected) return { rows: rows || [], changed: false };
  if (!rows) {
    rows = await fetchAll(() => state.db.from('list_items')
      .select('id,shared_id,shared_group_id,list_id,updated_at,privacy')
      .not('shared_id', 'is', null)).catch(() => []) || [];
  }
  if (!lists?.some(l => l.name === SHARED_LIST_NAME)) {
    lists = await fetchAll(() => state.db.from('lists').select('id,name')).catch(() => null) || lists || [];
  }
  const sharedListId = lists.find(l => l.name === SHARED_LIST_NAME)?.id || null;
  return repairDuplicateSharedPointers(state.db, 'list_items', rows,
    row => !!sharedListId && row.list_id === sharedListId);
}

async function _doSyncSharedListItems() {
  if (!state.sharing || !state.db.connected) return;

  const sharedItems = state.sharing.getAllSharedItems().filter(i => i.item_type === 'list_item');
  const sharedById = new Map(sharedItems.map(i => [i.id, i]));

  // Get current local pointers
  let localPointers;
  try {
    const res = await fetchAll(() => state.db
      .from('list_items')
      .select('id,shared_id,shared_group_id,list_id,updated_at,privacy')
      .not('shared_id', 'is', null));
    localPointers = res || [];
  } catch { localPointers = []; }

  let localLists = state.allLists || [];
  if (localLists.length === 0) {
    try {
      localLists = await fetchAll(() => state.db
        .from('lists')
        .select('id,name,sort_order')
        .order('sort_order', { ascending: true })
        .order('name', { ascending: true }));
    } catch { localLists = []; }
  }

  let localItemsForOrder = state.allListItems || [];
  if (localItemsForOrder.length === 0) {
    try {
      localItemsForOrder = await fetchAll(() => state.db
        .from('list_items')
        .select('id,list_id,sort_order'));
    } catch { localItemsForOrder = []; }
  }

  const repaired = await repairSharedListItemPointers(localPointers, localLists);
  localPointers = repaired.rows;
  const existingSharedIds = new Set(localPointers.map(p => p.shared_id));
  let needsRefresh = repaired.changed;
  const deferred = await deferredOwnShareKeys(
    sharedItems.filter(sh => !existingSharedIds.has(sh.id)), state.sharing, 'list_items',
    async () => { if (await syncSharedListItems()) await refreshLists(); });

  // Remote content edits bump updated_at on every mutation — a change here
  // means the rendered item changed even though no pointer row moved.
  for (const sh of sharedItems) {
    const prevSeen = _sharedListItemSeenAt.get(sh.id);
    _sharedListItemSeenAt.set(sh.id, sh.updated_at);
    if (prevSeen !== undefined && prevSeen !== sh.updated_at) needsRefresh = true;
  }

  const routing = sharedItems.some(sh => !existingSharedIds.has(sh.id))
    ? await createRoutingResolver({ db: state.db, sharing: state.sharing, type: 'list_item', items: sharedItems })
    : null;

  // Create pointers for new shared items — a landing rule's list, or Shared
  for (const sh of sharedItems) {
    if (existingSharedIds.has(sh.id)) continue;

    // Skip items this tab staged but hasn't planted a pointer for yet —
    // the share flow inserts the real pointer right after staging. Without
    // this the sync would plant a duplicate in the Shared list.
    if (state.sharing.hasPendingCreate(sh.group_id, sh.id)) continue;
    if (deferred.has(sharedPointerKey(sh.group_id, sh.id))) continue;

    // DB check to prevent race duplicates, before a rule spends a
    // sort slot or the Shared list is created for an item that
    // turns out to be planted already.
    try {
      const existing = await fetchAll(() => state.db
        .from('list_items')
        .select('id')
        .eq('shared_id', sh.id));
      if (existing && existing.length > 0) continue;
    } catch { /* proceed */ }

    // The rule first: when every arrival routes, no empty Shared
    // list is created just to be looked at.
    const routed = routing?.targetFor(sh);
    const targetList = routed?.row || await getOrCreateSharedList(localLists);
    if (!targetList) continue;
    const sortOrder = routed ? routed.sort_order
      : localItemsForOrder.filter(i => i.list_id === targetList.id)
          .reduce((m, i) => Math.max(m, i.sort_order || 0), 0) + 1;

    await state.db.from('list_items').insert({
      list_id: targetList.id,
      text: '',
      sort_order: sortOrder,
      shared_id: sh.id,
      shared_group_id: sh.group_id,
    });
    // Keep the snapshot honest, or a bulk arrival all lands on one
    // sort_order and orders by whatever the fetch happened to return.
    localItemsForOrder.push({ list_id: targetList.id, sort_order: sortOrder });
    needsRefresh = true;
  }

  // Remove pointers for deleted shared items
  for (const ptr of localPointers) {
    if (!sharedById.has(ptr.shared_id)) {
      const group = state.sharing?.getAllGroups().find(g => g.id === ptr.shared_group_id);
      if (group) {
        // Group exists but item gone from remote → delete local pointer
        await state.db.from('list_items').delete().eq('id', ptr.id);
        _sharedListItemSeenAt.delete(ptr.shared_id);
        needsRefresh = true;
      }
      // else: group not loaded — transient skip, or the group was dropped and
      // its pointers were already purged. Leave the pointer; the next sync
      // re-evaluates it.
    }
  }

  return needsRefresh;
}

async function shareListItemFromAdd(btn, listId) {
  // Delegation support: btn may be an event, button element, or legacy list id.
  let actualBtn = btn;
  let actualListId = listId;
  if (typeof btn === 'string') {
    actualListId = btn;
    const safeListId = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(btn) : btn.replace(/"/g, '\\"');
    actualBtn = document.querySelector(`[data-action="share-list-item-from-add"][data-list-id="${safeListId}"]`);
  } else if (btn && btn.target) {
    // event case
    actualBtn = btn.target.closest ? btn.target.closest('[data-action="share-list-item-from-add"]') : btn.target;
    actualListId = actualBtn ? actualBtn.dataset.listId : listId;
  } else if (btn && btn.dataset && btn.dataset.listId) {
    actualListId = btn.dataset.listId || listId;
    actualBtn = btn;
  }
  const addRow = actualBtn && typeof actualBtn.closest === 'function' ? actualBtn.closest('.list-quick-add') : null;
  if (!addRow) return;
  const input = addRow.querySelector('.list-quick-input');
  const text = input?.value.trim();
  if (!text) return;
  const guardKey = `add-${actualListId}`;
  if (_pendingShare.has(guardKey)) return;

  // Find list name for payload context
  const listObj = (state.allLists || []).find(l => l.id === actualListId);

  openSharePopover(actualBtn, (groupId) => {
    if (_pendingShare.has(guardKey)) return;
    _pendingShare.add(guardKey);
    if (actualBtn) { actualBtn.disabled = true; actualBtn.classList.add('is-pending'); actualBtn.setAttribute('aria-busy', 'true'); }

    // Resolves once the shared item is staged in memory, before the Drive upload.
    let onStaged;
    const staged = new Promise(resolve => { onStaged = resolve; });

    (async () => {
      // Pre-generate UUID for pointer → Drive linkage
      const presetId = crypto.randomUUID();

      // 1. Insert local pointer FIRST (prevents race with syncSharedListItems)
      // Same quick-add row, so the pointer lands where the bucket's
      // add_position puts a plain quick-add (positioning is local to
      // the pointer, exactly like a personal item's sort_order).
      const items = (state.allListItems || []).filter(i => i.list_id === actualListId);
      const { error: ptrErr } = await state.db.from('list_items').insert({
        list_id: actualListId,
        text: '',
        sort_order: addPositionSortOrder(items, bucketAddPosition(listObj, 'bottom')),
        shared_id: presetId,
        shared_group_id: groupId,
      });
      if (ptrErr) { showToast(t('toast.failed_to_add') + ': ' + ptrErr.message, 'error'); return; }

      // 2. The shared upload runs in the background: success toasts, failure
      // rolls the pointer row back and restores the typed text.
      const upload = state.sharing.addItem(groupId, {
        id: presetId,
        item_type: 'list_item',
        payload: { text, list_name: listObj?.name || '' },
        origin: originStamp(listObj?.id || actualListId, listObj?.name || ''),
        onStaged,
      });
      upload.then(
        () => showToast(t('sharing.shared') + '!', 'success'),
        async (driveErr) => {
          await state.db.from('list_items').delete().eq('shared_id', presetId);
          input.value = text;
          await refreshLists();
          showToast(driveErr.message, 'error');
        }
      );

      // Unblock the UI once the item is staged in memory — don't wait for the
      // upload. If the upload fails before staging, the failure branch above
      // handles the rollback, so don't hang here.
      await Promise.race([staged, upload.then(() => {}, () => {})]);

      input.value = '';
      await refreshLists();
    })().catch(e => showToast(e.message, 'error'))
      .finally(() => {
        _pendingShare.delete(guardKey);
        if (actualBtn) { actualBtn.disabled = false; actualBtn.classList.remove('is-pending'); actualBtn.removeAttribute('aria-busy'); }
      });
  }, { showAssignees: false });
}
window.shareListItemFromAdd = shareListItemFromAdd;

async function shareExistingListItem(id, el) {
  if (!state.sharing) return;
  if (_pendingShare.has(id)) return;
  const item = (state.allListItems || []).find(i => i.id === id);
  if (!item || item.shared_id) return;
  const btn = el instanceof HTMLElement ? el : document.querySelector(`[data-action="share-existing-list-item"][data-id="${CSS.escape(id)}"]`);
  if (!btn) return;
  const listObj = (state.allLists || []).find(l => l.id === item.list_id);
  openSharePopover(btn, async (groupId) => {
    if (_pendingShare.has(id)) return;
    _pendingShare.add(id);
    if (btn) { btn.disabled = true; btn.classList.add('is-pending'); btn.setAttribute('aria-busy', 'true'); }
    try {
      const sharedId = crypto.randomUUID();
      const attachments = normalizeAttachments(item.attachments);
      const payload = sharedListItemPayload(item, listObj);
      // Share each attached file with the group BEFORE the payload goes
      // out — members must be able to open the links the moment the item
      // appears for them. A failure aborts the share outright: the item
      // stays personal and nothing is staged (a partial grant is rolled
      // back inside shareAttachmentsWithGroup).
      const shareResult = attachments.length
        ? await shareAttachmentsWithGroup(groupId, attachments)
        : { ok: true, granted: [] };
      if (!shareResult.ok) {
        showToast(t('lists.share_attachments_failed'), 'error');
        return;
      }
      // The grants went out before the payload — every failure path below
      // rolls them back, or the group keeps read access to files that were
      // never shared. Exactly once: the background rejection handler and
      // the !wasStaged branch below can both fire for one failed upload,
      // and the revoke is idempotent but the Drive calls should not double.
      let grantsRolledBack = false;
      const rollBackGrantsOnce = async () => {
        if (grantsRolledBack) return;
        grantsRolledBack = true;
        await rollbackAttachmentGrants(groupId, shareResult.granted);
      };
      // 1. Stage the shared item in memory first: this marks the created
      // intent and the dirty type, so the poll skips it and the
      // orphan-pointer cleanup can't see a pointer whose item isn't staged.
      // The snapshot allows a full rollback if the Drive upload fails.
      const personalItem = { ...item };
      let onStaged;
      let wasStaged = false;
      const staged = new Promise(resolve => { onStaged = () => { wasStaged = true; resolve(); }; });
      let localStaged = false;
      // 2. The shared upload runs in the background: success toasts, failure
      // drops the pointer and restores the personal item — but only when the
      // local staging below actually happened.
      const upload = state.sharing.addItem(groupId, {
        id: sharedId,
        item_type: 'list_item',
        payload,
        origin: originStamp(listObj?.id || item.list_id, listObj?.name || ''),
        onStaged,
      });
      upload.then(
        () => showToast(t('sharing.shared') + '!', 'success'),
        async (e) => {
          console.error('[DeLaClaw] share existing list item failed:', e);
          await rollBackGrantsOnce();
          if (localStaged) {
            await state.db.from('list_items').delete().eq('shared_id', sharedId);
            await state.db.from('list_items').insert(personalItem);
            await refreshLists();
          }
          showToast(e.message, 'error');
        }
      );
      await Promise.race([staged, upload.then(() => {}, () => {})]);
      if (!wasStaged) {
        await rollBackGrantsOnce();
        return;
      }
      // 3. Stage locally: pointer in, personal item out.
      const { error: ptrErr } = await state.db.from('list_items').insert({
        list_id: item.list_id,
        text: '',
        sort_order: item.sort_order || 0,
        shared_id: sharedId,
        shared_group_id: groupId,
        // The explicit setting moves to the pointer;
        // sharedListItemPayload never carries it, so the group can't
        // tell it exists.
        privacy: normalizePrivacy(item.privacy),
      });
      if (ptrErr) {
        // Back out the staged shared item — it hasn't uploaded yet — and
        // the grants, or the group keeps access to files never shared.
        state.sharing.deleteItem(groupId, sharedId).catch(() => {});
        await rollBackGrantsOnce();
        showToast(t('toast.failed_to_add') + ': ' + ptrErr.message, 'error');
        return;
      }
      await state.db.from('list_items').delete().eq('id', item.id);
      localStaged = true;
      await refreshLists();
    } catch (e) {
      showToast(e.message, 'error');
    } finally {
      _pendingShare.delete(id);
      if (btn) { btn.disabled = false; btn.classList.remove('is-pending'); btn.removeAttribute('aria-busy'); }
    }
  }, { showAssignees: false });
}
window.shareExistingListItem = shareExistingListItem;

// ── Bulk share all personal items in a list ──
async function bulkShareList(listId, el) {
  if (!state.sharing) return;
  if (_bulkShareInProgress.has(listId)) return;
  const listItems = (state.allListItems || []).filter(i => i.list_id === listId && !i.shared_id);
  if (!listItems.length) { showToast(t('sharing.share_all_nothing'), 'info'); return; }
  const listObj = (state.allLists || []).find(l => l.id === listId);
  const btn = el instanceof HTMLElement ? el : document.querySelector(`[data-action="bulk-share-list"][data-id="${CSS.escape(listId)}"]`);
  if (!btn) return;
  openSharePopover(btn, async (groupId) => {
    const msg = t('sharing.share_all_confirm', listItems.length);
    showConfirmAction(
      t('sharing.share_all'),
      msg,
      async () => {
        if (_bulkShareInProgress.has(listId)) return;
        _bulkShareInProgress.add(listId);
        if (btn) { btn.disabled = true; btn.classList.add('is-pending'); btn.setAttribute('aria-busy', 'true'); }
        try {
          // Stage each item in the shared memory first, then plant the local
          // pointer: the created intent and dirty type keep the poll and the
          // orphan-pointer cleanup from misreading the in-between state. The
          // debounced flush uploads everything in one go.
          const staged = [];
          for (const item of listItems) {
            const sharedId = crypto.randomUUID();
            const attachments = normalizeAttachments(item.attachments);
            const payload = sharedListItemPayload(item, listObj);
            // Files first, payload second — same as the single-item share.
            // A file-share failure skips this item (it stays personal);
            // the partial grant is rolled back inside
            // shareAttachmentsWithGroup. The final toast counts the
            // skipped items in its total (shared N of M).
            const shareResult = attachments.length
              ? await shareAttachmentsWithGroup(groupId, attachments)
              : { ok: true, granted: [] };
            if (!shareResult.ok) {
              console.error('[DeLaClaw] bulk share list item file-share failed:', sharedId);
              continue;
            }
            let onStaged;
            let wasStaged = false;
            const stagedP = new Promise(resolve => { onStaged = () => { wasStaged = true; resolve(); }; });
            const upload = state.sharing.addItem(groupId, {
              id: sharedId,
              item_type: 'list_item',
              payload,
              origin: originStamp(listObj?.id || listId, listObj?.name || ''),
              onStaged,
            });
            await Promise.race([stagedP, upload.then(() => {}, () => {})]);
            if (!wasStaged) {
              console.error('[DeLaClaw] bulk share list item staging failed:', sharedId);
              await rollbackAttachmentGrants(groupId, shareResult.granted);
              continue;
            }
            const { error: ptrErr } = await state.db.from('list_items').insert({
              list_id: listId,
              text: '',
              sort_order: item.sort_order ?? 0,
              shared_id: sharedId,
              shared_group_id: groupId,
              privacy: normalizePrivacy(item.privacy),
            });
            if (ptrErr) {
              // Back out the staged shared item — it hasn't uploaded yet —
              // and the grants, or the group keeps access to files never shared.
              state.sharing.deleteItem(groupId, sharedId).catch(() => {});
              await rollbackAttachmentGrants(groupId, shareResult.granted);
              continue;
            }
            await state.db.from('list_items').delete().eq('id', item.id);
            staged.push({
              sharedId,
              upload,
              granted: shareResult.granted,
              personalItem: { ...item },
            });
          }
          // Unblock the UI on staging.
          await refreshLists();
          _bulkShareInProgress.delete(listId);
          if (btn) { btn.disabled = false; btn.classList.remove('is-pending'); btn.removeAttribute('aria-busy'); }
          let ok = 0;
          for (const s of staged) {
            try {
              await s.upload;
              ok++;
            } catch (e) {
              console.error('[DeLaClaw] bulk share list item failed:', e);
              await rollbackAttachmentGrants(groupId, s.granted);
              await state.db.from('list_items').delete().eq('shared_id', s.sharedId);
              await state.db.from('list_items').insert(s.personalItem);
            }
          }
          await refreshLists();
          // The total is every item attempted, not just the staged ones:
          // items skipped at grant, staging or pointer time still count,
          // so a partial run never reports "N of N" while items silently
          // stayed personal — and an all-skipped run still gets a toast.
          if (ok === listItems.length && ok > 0) showToast(t('sharing.share_all_done', ok), 'success');
          else if (ok > 0) showToast(t('sharing.share_all_partial', ok, listItems.length), 'error');
          else if (staged.length > 0) showToast(t('toast.failed_to_add'), 'error');
          else showToast(t('sharing.share_all_partial', 0, listItems.length), 'error');
        } finally {
          _bulkShareInProgress.delete(listId);
          if (btn) { btn.disabled = false; btn.classList.remove('is-pending'); btn.removeAttribute('aria-busy'); }
        }
      },
      null,
      { variant: 'neutral', btnText: t('sharing.share_all'), iconSvg: lucideIcon('share', 28), btnIconSvg: lucideIcon('share', 15, 'currentColor') }
    );
  }, { showAssignees: false });
}
window.bulkShareList = bulkShareList;

// ── Unshare list item (creator only): move shared item back to personal ──
async function unshareListItem(id, el) {
  if (!state.sharing) return;
  const item = (state.allListItems || []).find(i => i.id === id);
  if (!item || !item.shared_id || !item.shared_group_id) return;

  showConfirmAction(
    t('sharing.unshare'),
    t('sharing.unshare_confirm'),
    async () => {
      const btn = el instanceof HTMLElement ? el : document.querySelector(`[data-action="unshare-list-item"][data-id="${CSS.escape(id)}"]`);
      if (btn) { btn.disabled = true; btn.classList.add('is-pending'); }
      try {
        const pointerRow = { ...item };
        // 1. Create personal list item (same list) — keeping the original
        // attachments, still pointing at the shared files (v2.32.136).
        const { data: newItem, error: insErr } = await state.db.from('list_items').insert({
          list_id: item.list_id,
          text: item.text || '',
          note: item.note || '',
          checked: item.checked ? 1 : 0,
          sort_order: item.sort_order || 0,
          attachments: serializeAttachments(item.attachments),
          privacy: normalizePrivacy(item.privacy),
        }).select().single();
        if (insErr) { showToast(insErr.message, 'error'); return; }
        // 2. Delete the local pointer
        await state.db.from('list_items').delete().eq('id', item.id);
        // 3. Unblock the UI on local staging; the shared delete runs in the
        // background. A failure drops the personal copy and restores the pointer.
        await refreshLists();
        if (btn) { btn.disabled = false; btn.classList.remove('is-pending'); }
        let onStaged;
        const staged = new Promise(resolve => { onStaged = resolve; });
        const upload = state.sharing.deleteItem(item.shared_group_id, item.shared_id, { onStaged });
        upload.then(
          async () => {
            // Revoke on unshare (v2.32.135): the group loses access to MY
            // files on this item. Another member's files keep their grants
            // — only their owner can revoke them. Best-effort, silent.
            for (const a of ownAttachmentFiles(item.attachments, await myAttachmentUploaderId(item))) {
              try { await state.sharing?.revokeFileWithGroup?.(item.shared_group_id, a.drive_file_id); } catch (err) {
                console.warn(`sharing: revoke on unshare failed for ${a.drive_file_id}:`, err);
              }
            }
            showToast(t('sharing.unshared'), 'success');
          },
          async (e) => {
            console.warn('Failed to delete shared list item from Drive:', e);
            if (newItem?.id) await state.db.from('list_items').delete().eq('id', newItem.id);
            await state.db.from('list_items').insert(pointerRow);
            await refreshLists();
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
window.unshareListItem = unshareListItem;

// ── Copy list item to personal (non-creator) ──
async function copyListItemToPersonal(id, el) {
  if (!state.sharing) return;
  const item = (state.allListItems || []).find(i => i.id === id);
  if (!item || !item.shared_id || !item.shared_group_id) return;

  const btn = el instanceof HTMLElement ? el : document.querySelector(`[data-action="copy-list-item-to-personal"][data-id="${CSS.escape(id)}"]`);
  if (btn) { btn.disabled = true; btn.classList.add('is-pending'); }
  try {
    // Place copy in the same list as the shared item, unless it's the __shared__ list
    const itemList = (state.allLists || []).find(l => l.id === item.list_id);
    let personalList = (itemList && itemList.name !== '__shared__' && !isSectionRow(itemList)) ? itemList : (state.allLists || []).find(l => l.name !== '__shared__' && !isSectionRow(l));
    if (!personalList) {
      // Auto-create a personal list
      const maxOrder = (state.allLists || []).reduce((m, l) => Math.max(m, l.sort_order || 0), 0);
      const { data: newList, error: listErr } = await state.db.from('lists').insert({
        name: t('lists.default_list_name') || 'My List',
        sort_order: maxOrder + 1,
      }).select().single();
      if (listErr || !newList) { showToast(listErr?.message || 'Failed to create list', 'error'); return; }
      personalList = newList;
    }
    const items = (state.allListItems || []).filter(i => i.list_id === personalList.id);
    const maxItemOrder = items.reduce((m, i) => Math.max(m, i.sort_order || 0), 0);
    const { error: insErr } = await state.db.from('list_items').insert({
      list_id: personalList.id,
      text: item.text || '',
      note: item.note || '',
      checked: item.checked ? 1 : 0,
      sort_order: maxItemOrder + 1,
      // Keep the original attachments, still pointing at the shared files
      // (v2.32.136) — same rule as the leave-flow keep-copies.
      attachments: serializeAttachments(item.attachments),
      privacy: normalizePrivacy(item.privacy),
    });
    if (insErr) { showToast(insErr.message, 'error'); return; }
    showToast(t('sharing.copied_to_personal'), 'success');
    await refreshLists();
  } catch (e) {
    showToast(e.message, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.classList.remove('is-pending'); }
  }
}
window.copyListItemToPersonal = copyListItemToPersonal;

document.addEventListener('input', e => {
  if (e.target.tagName === 'TEXTAREA' && e.target.classList.contains('list-quick-input')) {
    autoResizeTextarea(e.target);
  }
});

// ── JSON export (bucket / section kebab) ──────────────────────────
// Read-only: the payload is built from the in-memory rows the UI
// renders, so demo and Drive agree. Masked content in scope goes
// through the same reveal gate as edit/attach — the export carries
// real text, so an unrevealed hidden bucket, section or item blocks
// it until the privacy gate unlocks. Under an active search the
// export mirrors the filtered view instead (see the helpers below),
// and the gate scope follows the exported set.
const _pendingListJsonExports = new Set();

// The items renderLists shows from `items` under the current search:
// the same per-item predicate its grouped build applies — a masked
// item answers nothing about itself, checked items included, and
// anything else must match the query. Only called with a query set.
function listItemsShownUnderSearch(items) {
  return (items || []).filter(item =>
    !(isMasked(listItemPrivacyChain(item)) || !listItemMatchesSearch(item, listSearchQuery)));
}

// The grouped map renderLists builds (bucket id → shown items),
// which listNodeSearchVisible reads to decide node visibility.
function listSearchGrouped(shownItems) {
  const grouped = {};
  for (const l of state.allLists || []) grouped[l.id] = [];
  for (const item of shownItems) {
    if (grouped[item.list_id]) grouped[item.list_id].push(item);
  }
  return grouped;
}

// The ancestorMatched value renderLists renders a node's children
// with: the node's own name match, or any ancestor's — renderListLevel
// ORs listNodeNameMatches down the path from the root, which is all
// this walk recomputes (the exported node is on screen, so every
// ancestor above it rendered too).
function listNodeSearchMatched(node) {
  const q = listSearchQuery.toLowerCase();
  let matched = false;
  const seen = new Set();
  for (let cur = node; cur && !seen.has(cur.id); cur = cur.parentId ? _listTree.byId.get(cur.parentId) : null) {
    seen.add(cur.id);
    if (listNodeNameMatches(cur, q)) matched = true;
  }
  return matched;
}

// A copy of a section node holding only the children renderLists
// would paint under the current search: each child passes the same
// listNodeSearchVisible check renderListLevel applies, and the
// matched flag propagates into sub-sections exactly as on screen.
function pruneListSectionForSearch(node, grouped, matched) {
  const q = listSearchQuery.toLowerCase();
  const children = [];
  for (const child of node.children || []) {
    if (!listNodeSearchVisible(child, grouped, matched)) continue;
    children.push(child.kind === 'section'
      ? pruneListSectionForSearch(child, grouped, matched || listNodeNameMatches(child, q))
      : child);
  }
  return { ...node, children };
}

function resolveListJsonExport(id) {
  const row = listRowById(id);
  if (!row) return null;
  const allItems = state.allListItems || [];
  if (isSectionRow(row)) {
    const node = _listTree.byId.get(id);
    if (listSearchQuery && node) {
      // Mirror the rendered view: shown items only, and only the
      // descendant nodes the search leaves on screen. The gate scope
      // follows the exported set, so a masked item the search already
      // excludes cannot block an export that doesn't carry it.
      const shownItems = listItemsShownUnderSearch(allItems);
      const pruned = pruneListSectionForSearch(node, listSearchGrouped(shownItems), listNodeSearchMatched(node));
      const bucketIds = descendantBucketIds(pruned);
      const scopeItems = bucketIds.flatMap(bid => listItemsInExportOrder(shownItems, bid));
      const nodeRows = [row, ...descendantsOf(pruned).map(n => n.row)];
      return { row, scopeItems, nodeRows, value: buildListSectionExport(pruned, shownItems) };
    }
    const bucketIds = node ? descendantBucketIds(node) : [];
    const scopeItems = bucketIds.flatMap(bid => listItemsInExportOrder(allItems, bid));
    const nodeRows = node ? [row, ...descendantsOf(node).map(n => n.row)] : [row];
    return { row, scopeItems, nodeRows, value: buildListSectionExport(node || { row, children: [] }, allItems) };
  }
  if (listSearchQuery) {
    const shownItems = listItemsShownUnderSearch(allItems);
    return { row, scopeItems: listItemsInExportOrder(shownItems, id), nodeRows: [row], value: buildListBucketExport(shownItems, id) };
  }
  return { row, scopeItems: listItemsInExportOrder(allItems, id), nodeRows: [row], value: buildListBucketExport(allItems, id) };
}

async function copyListJsonText(text) {
  await copyTextToClipboard(text);
}

function downloadListJson(text, fileName) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function exportListJson(id, mode) {
  if (!id || _pendingListJsonExports.has(`${id}:${mode}`)) return;
  const resolved = resolveListJsonExport(id);
  if (!resolved) return;
  const masked = resolved.nodeRows.some(r => isMasked(listNodePrivacyChain(r.id)))
    || resolved.scopeItems.some(i => isMasked(listItemPrivacyChain(i)));
  _pendingListJsonExports.add(`${id}:${mode}`);
  try {
    if (masked && !await revealPrivacy(privacyKey('lists', id), { rerender: false, masked: true })) return;
    const json = JSON.stringify(resolved.value, null, 2);
    if (mode === 'copy') {
      await copyListJsonText(json);
      showToast(t('lists.export_json_copied'), 'success');
    } else {
      downloadListJson(json, listExportFileName(resolved.row));
      showToast(t('lists.export_json_downloaded'), 'success');
    }
  } catch (e) {
    console.error('List JSON export failed:', e);
    showToast(t('lists.export_json_error'), 'error');
  } finally {
    _pendingListJsonExports.delete(`${id}:${mode}`);
  }
}

async function exportListJsonCopy(id) { await exportListJson(id, 'copy'); }
async function exportListJsonDownload(id) { await exportListJson(id, 'download'); }

export { refreshLists, renderLists, initListModals, syncSharedListItems, repairSharedListItemPointers, getListPath, listItemPrivacyChain, listNodePrivacyChain };

// Window bindings
window.openAddListModal = openAddListModal;
window.openAddListInSection = openAddListInSection;
window.closeAddListModal = closeAddListModal;
window.saveNewList = saveNewList;
window.openEditListModal = openEditListModal;
window.closeEditListModal = closeEditListModal;
window.saveEditList = saveEditList;
window.deleteList = deleteList;
window.deleteListSection = deleteListSection;
window.closeDeleteListSectionModal = closeDeleteListSectionModal;
window.deleteListSectionMoveUp = deleteListSectionMoveUp;
window.deleteListSectionSubtree = deleteListSectionSubtree;
window.navigateToList = navigateToList;
window.navigateToListSection = navigateToListSection;
window.exportListJsonCopy = exportListJsonCopy;
window.exportListJsonDownload = exportListJsonDownload;
window.renderLists = renderLists;
window.quickAddListItem = quickAddListItem;
window.toggleListItemCheck = toggleListItemCheck;
window.editListItemInline = editListItemInline;
window.editListItemInlineFull = editListItemInlineFull;
window.deleteListItem = deleteListItem;
// Attaching is explicit intent too, and the pending chips would
// otherwise be masked out of existence while the upload runs.
window.attachToListItem = async (id, el) => { const item = (state.allListItems || []).find(x => x.id === id); if (!await revealPrivacy(privacyKey('list_items', id), { rerender: false, masked: item ? isMasked(listItemPrivacyChain(item)) : true })) return; return listItemAttachments.attach(id, el); };
// Copying content is gated exactly like attaching: a masked item
// must unlock before its real text can leave the app.
window.copyListItemContent = async (id, el) => { const item = (state.allListItems || []).find(x => x.id === id); if (!item) return; return copyContentGated({ key: privacyKey('list_items', id), masked: isMasked(listItemPrivacyChain(item)), text: itemCopyText(item.text, item.note) }); };
window.removeListItemAttachment = (id, fid, el) => listItemAttachments.remove(id, fid, el);
window.cancelListItemAttachment = (id, pid, el) => listItemAttachments.cancel(id, pid, el);
window.retryListItemAttachment = (id, pid, el) => listItemAttachments.retry(id, pid, el);
window.filterLists = function(e) { listSearchQuery = e.target.value; renderLists(); };
