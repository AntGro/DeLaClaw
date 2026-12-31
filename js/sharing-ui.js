// ===================================================================
// SHARING UI — Group tab card, share popovers, completion modal
// ===================================================================
//
// Renders the Group tab (groups, invite codes) and provides helpers for share badges, share-to-group
// popovers, and multi-assignee completion modals used by
// todos.js, habits.js, lists.js.
//
// Requires state.sharing (Drive sharing module) to be initialized.
// All UI is hidden when state.sharing is null.
//
// HYBRID MODEL:
//   - Sharing is always available with Drive backend (no scope gate)
//   - Groups + invite codes work with drive.file scope
//   - No auto-discovery and no trusted-contacts allowlist exist
//   - Join via invite code uses Google Picker for drive.file access
// ===================================================================

import state from './state.js';
import { t } from './i18n.js';
import { esc, escQ, showToast, showConfirmAction, isDesktopLike, setConfirmActionProgress } from './utils.js';
import { lucideIcon } from './icons.js';
import { LOGOS } from './backend-logos.js';
import { decodeInviteEnvelope } from './sharing-envelope.js';
import { serializeAttachments } from './attachments.js';
import { normalizePrivacy } from './privacy-pure.js';
import { SHARING_POINTER_TABLES, isRenderableGroupAvatarDataUrl, GROUP_AVATAR_SIZE } from './sharing-interface.js';
import { GAME_NAMES, gameWipeFacts } from './group-games.js';
import { pickAvatarImage } from './avatar-crop.js';

// ── Helpers ──────────────────────────────────────────────────────

/**
 * Standard busy styling for async buttons: disable + spinner + shimmer
 * sweep via the shared `loading`/`saving`/`is-pending` classes + aria-busy.
 * The spinner is the unambiguous signal; the pale shimmer alone can be
 * nearly invisible on light sharing buttons.
 */
function setBtnBusy(btn, busy) {
  if (!btn) return;
  btn.disabled = busy;
  btn.classList.toggle('loading', busy);
  btn.classList.toggle('saving', busy);
  btn.classList.toggle('is-pending', busy);
  if (busy) btn.setAttribute('aria-busy', 'true');
  else btn.removeAttribute('aria-busy');
}

/** Generate a deterministic color from a stable member id. */
function memberColor(seed) {
  let hash = 0;
  seed = String(seed || 'member');
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  const hues = [210, 340, 150, 30, 270, 190, 50, 310, 80, 230];
  return `oklch(0.65 0.15 ${hues[Math.abs(hash) % hues.length]})`;
}

/** Initials from display name. */
function initials(name, fallback = '?') {
  if (name && name.includes(' ')) {
    const parts = name.split(/\s+/);
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }
  if (name) return name[0].toUpperCase();
  return String(fallback || '?')[0].toUpperCase();
}

export function memberLabel(member) {
  return member?.display_name || member?.invited_label || member?.name || member?.member_id || 'Member';
}

/**
 * Members shown in the UI. Entries with status 'left' are tombstones kept in
 * group.json only so the creator's poll can revoke their Drive access — they
 * are never displayed (the member list must always reflect who has access).
 */
/** Members with access (excludes rows flipped to 'left'). Shared with the Group tab. */
export function visibleMembers(group) {
  return (group?.members || []).filter(m => m.status !== 'left');
}

/**
 * The group's avatar (creator-set photo, inline in group.json) as a
 * round image at the given size, or '' when none is set. The field is
 * remote content — it arrives from the creator's Drive — so only the
 * allowlisted JPEG data URL shape renders; anything else (an external
 * URL, an SVG, an oversized string) renders as no avatar at all.
 * Acceptance is the render tier (isRenderableGroupAvatarDataUrl): an
 * avatar stored under the old 384×384 limits still shows, until the
 * creator's client migrates it down to the current size.
 */
export function groupAvatarImgHtml(group, size = 22) {
  if (!isRenderableGroupAvatarDataUrl(group?.avatar)) return '';
  return `<span class="sharing-avatar sharing-group-avatar" style="width:${size}px;height:${size}px"><img src="${esc(group.avatar)}" alt="" width="${size}" height="${size}"></span>`;
}

/** The group avatar, or the generic placeholder disc when unset/invalid. */
export function groupAvatarHtml(group, size = 36) {
  return groupAvatarImgHtml(group, size)
    || `<span class="sharing-avatar sharing-group-avatar sharing-group-avatar-placeholder" style="width:${size}px;height:${size}px">${lucideIcon('users', Math.min(48, Math.max(12, Math.round(size * 0.55))), 'currentColor')}</span>`;
}

/** Small avatar circle HTML. */
export function avatarDot(member, size = 24) {
  const label = memberLabel(member);
  const color = memberColor(member?.member_id || label);
  const ini = initials(label, member?.member_id);
  return `<span class="sharing-avatar" style="width:${size}px;height:${size}px;background:${color};font-size:${Math.round(size * 0.42)}px" title="${esc(label)}">${esc(ini)}</span>`;
}

/** The header's counts, in pieces the one line can shed by width:
 *  members in words, members as an icon and a number for the narrowest
 *  phones, and the shared items, first to go. One renderer for the
 *  card and the in-place count refresh, so a poll cannot flatten the
 *  pieces back into a sentence that wraps. The sidebar row keeps the
 *  full sentence at every width. */
export function sharingGroupStatsHtml(group) {
  const memberCount = visibleMembers(group).length;
  const itemCount = state.sharing.getItems(group.id).length;
  const memberStr = memberCount === 1 ? t('sharing.member') : t('sharing.members', memberCount);
  const itemStr = itemCount === 1 ? t('sharing.shared_item') : t('sharing.shared_items', itemCount);
  return `<span class="sharing-group-count-members">${esc(memberStr)}</span>`
    + `<span class="sharing-group-count-short" title="${esc(memberStr)}">${lucideIcon('users', 13, 'currentColor')} ${memberCount}</span>`
    + `<span class="sharing-group-count-items">\u00b7 ${esc(itemStr)}</span>`;
}

/**
 * Render one group's management card (header, members, invite row, delete).
 * Used by the Group tab — the data-action handlers are identical everywhere
 * the card appears.
 */
// `part` splits the card for the Group tab's subviews: 'header' is the
// one-line name/stats/actions band that stays above every subview, 'members'
// the roster, invite row and delete button behind Members.
// The whole card remains the default, one renderer either way.
export async function sharingGroupCardHtml(group, { part } = {}) {
  let currentMember = null;
  try { currentMember = await state.sharing.getCurrentMember(group.id); } catch { currentMember = null; }
  const isCreator = !!currentMember && currentMember.member_id === group.created_by;
  const inviteCode = isCreator ? state.sharing.getInviteLink(group.id) : null;
  const invitePlaceholder = t('sharing.invite_placeholder');

  // Group health status
  const healthStatus = state.sharing.getGroupHealthStatus?.(group.id) || 'healthy';
  const isDisconnected = healthStatus !== 'healthy';
  const disconnectedClass = isDisconnected ? ' sharing-group-disconnected' : '';
  const disconnectedStamp = isDisconnected
    ? `<span class="sharing-group-disconnected-stamp" title="${esc(t('sharing.group_disconnected'))}">${lucideIcon('wifi-off', 14, 'currentColor')} <span class="sharing-group-disconnected-text">${t('sharing.group_disconnected')}</span></span>`
    : '';

  const avatarTitle = isRenderableGroupAvatarDataUrl(group.avatar) ? t('sharing.change_group_photo') : t('sharing.set_group_photo');
  const headerHtml = `<div class="sharing-group-header">
      ${isCreator ? `<button type="button" class="sharing-group-avatar-btn" data-action="sharing-group-avatar" data-group-id="${esc(group.id)}" title="${esc(avatarTitle)}" aria-label="${esc(avatarTitle)}"${isDisconnected ? ' disabled' : ''}>${groupAvatarHtml(group, 36)}</button>` : `<span class="sharing-group-avatar-wrap">${groupAvatarHtml(group, 36)}</span>`}
      <div class="sharing-group-info">
        <h4 title="${esc(group.name)}"><span class="sharing-group-name">${esc(group.name)}</span>${disconnectedStamp}</h4>
        <span class="sharing-group-stats">${sharingGroupStatsHtml(group)}</span>
      </div>
      <div class="sharing-group-actions">
        ${group.folderId ? `<a class="sharing-action-btn sharing-action-btn-compact sharing-drive-link" href="https://drive.google.com/drive/folders/${encodeURIComponent(group.folderId)}" target="_blank" rel="noopener" title="${t('sharing.open_drive_folder')}" aria-label="${t('sharing.open_drive_folder')}">${LOGOS.googledrive(14)}</a>` : ''}
        ${inviteCode ? `<button class="sharing-action-btn sharing-action-btn-compact sharing-copy-link-btn" data-action="sharing-copy-code" data-group-id="${esc(group.id)}" title="${t('sharing.copy_code')}" aria-label="${t('sharing.copy_code')}"${isDisconnected ? ' disabled' : ''}>${lucideIcon('key', 14)}</button>` : ''}
        ${isCreator ? `<button class="sharing-action-btn sharing-action-btn-compact sharing-rename-btn" data-action="sharing-rename-group" data-group-id="${esc(group.id)}" title="${t('sharing.rename_group')}" aria-label="${t('sharing.rename_group')}"${isDisconnected ? ' disabled' : ''}>${lucideIcon('pencil', 14)}</button>` : ''}
        ${!isCreator ? `<button class="sharing-action-btn sharing-action-btn-compact sharing-leave-btn" data-action="sharing-unjoin-group" data-group-id="${esc(group.id)}" title="${t('sharing.leave')}" aria-label="${t('sharing.leave')}"${isDisconnected ? ' disabled' : ''}>${lucideIcon('log-out', 14)}</button>` : ''}
      </div>
    </div>`;
  if (part === 'header') return `<div class="sharing-group-card sharing-group-card-header${disconnectedClass}">${headerHtml}</div>`;
  let html = `<div class="sharing-group-card${disconnectedClass}">${part === 'members' ? '' : headerHtml}
    <div class="sharing-members">`;

  for (const member of visibleMembers(group)) {
    const isYou = !!currentMember && member.member_id === currentMember.member_id;
    const canRemove = isCreator && !isYou;
    const hasJoined = member.status === 'joined' || member.role === 'owner' || member.role === 'creator' || !!member.joined_at;
    const isCreatorMember = member.role === 'creator';
    const label = memberLabel(member);
    const statusHtml = isYou ? ` <span class="sharing-you">(${t('sharing.you')})</span>`
      : isCreatorMember ? ` <span class="sharing-member-creator">${lucideIcon('crown', 12)} ${t('sharing.creator')}</span>`
      : hasJoined ? ` <span class="sharing-member-joined">${lucideIcon('check', 12)}</span>`
      : ` <span class="sharing-member-pending">${t('sharing.pending')}</span>`;
    const canCopyCode = isCreator && !isYou && !hasJoined && member.token && state.sharing.getMemberInviteLink;
    html += `<div class="sharing-member">
        ${avatarDot(member, 22)}
        <span class="sharing-member-email">${esc(label)}${statusHtml}</span>
        ${isYou ? `<button class="sharing-action-btn sharing-action-btn-compact" data-action="sharing-edit-my-name" data-group-id="${esc(group.id)}" data-member-id="${esc(member.member_id)}" data-current-name="${esc(label)}" title="${t('sharing.edit_name')}" aria-label="${t('sharing.edit_name')}">${lucideIcon('pencil', 12)}</button>` : ''}
        ${canCopyCode ? `<button class="sharing-action-btn sharing-action-btn-compact" data-action="sharing-copy-member-code" data-group-id="${esc(group.id)}" data-token="${esc(member.token)}" title="${t('sharing.copy_code')}" aria-label="${t('sharing.copy_code')}">${lucideIcon('key', 12)}</button>` : ''}
        ${canRemove ? `<button class="sharing-remove-btn" data-action="sharing-remove-member" data-group-id="${esc(group.id)}" data-member-id="${esc(member.member_id)}" title="${t('sharing.remove_member')}">${lucideIcon('x', 12)}</button>` : ''}
      </div>`;
  }

  html += `</div>
    ${isCreator ? `<div class="sharing-invite-row">
      <input type="text" class="sharing-invite-input" id="sharingInvite-${esc(group.id)}" placeholder="${invitePlaceholder}" data-action="sharing-invite-on-enter" data-group-id="${esc(group.id)}">
      <button class="sharing-invite-btn" data-action="sharing-invite" data-group-id="${esc(group.id)}">${lucideIcon('user-plus', 14)} ${t('sharing.invite')}</button>
    </div>` : ''}
    ${isCreator ? `<button class="sharing-delete-btn" data-action="sharing-delete-group" data-group-id="${esc(group.id)}">${lucideIcon('trash-2', 14)} ${t('sharing.delete_group')}</button>` : ''}
  </div>`;
  return html;
}

/** Render the full Group tab content. */
// ── Actions (exposed on window) ─────────────────────────────────

async function sharingCreateGroup() {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay visible';
  overlay.id = 'sharingCreateGroupModal';
  overlay.addEventListener('click', e => { if (e.target === overlay && !overlay.dataset.creating) overlay.remove(); });
  overlay.innerHTML = `<div class="modal">
    <h2>${lucideIcon('users', 20)} ${t('sharing.create_group')}</h2>
    <label>${t('sharing.group_name')}</label>
    <input type="text" id="sharingNewGroupName" placeholder="${t('sharing.group_name_placeholder')}" maxlength="60" data-action="sharing-create-group-on-enter">
    <div class="drive-progress" id="sharingCreateProgress" hidden>
      <p class="drive-progress-text" id="sharingCreateProgressText"></p>
      <div class="drive-progress-bar"><div class="drive-progress-fill" id="sharingCreateProgressFill"></div></div>
    </div>
    <div class="modal-actions">
      <button class="modal-cancel" id="sharingCreateGroupCancelBtn" data-action="close-modal" data-modal-id="sharingCreateGroupModal">${t('common.cancel')}</button>
      <button class="modal-save" id="sharingCreateGroupBtn" data-action="sharing-create-group-submit">${t('common.create')}</button>
    </div>
  </div>`;
  document.getElementById('app').appendChild(overlay);
  setTimeout(() => document.getElementById('sharingNewGroupName')?.focus(), 50);
}

async function sharingCreateGroupSubmit() {
  const overlay = document.getElementById('sharingCreateGroupModal');
  const input = document.getElementById('sharingNewGroupName');
  const name = input?.value.trim();
  if (!name || overlay?.dataset.creating) return;
  const btn = document.getElementById('sharingCreateGroupBtn');
  const cancelBtn = document.getElementById('sharingCreateGroupCancelBtn');
  const progressEl = document.getElementById('sharingCreateProgress');
  const progressText = document.getElementById('sharingCreateProgressText');
  const progressFill = document.getElementById('sharingCreateProgressFill');
  // Lock the modal while the group files are being created
  overlay.dataset.creating = '1';
  if (input) input.disabled = true;
  if (btn) { btn.disabled = true; btn.classList.add('loading'); btn.textContent = t('sharing.creating_group'); }
  if (cancelBtn) cancelBtn.disabled = true;
  if (progressEl) progressEl.hidden = false;
  const renderProgress = (ev) => {
    if (!ev) return;
    if (progressText) {
      if (ev.step === 'itemFiles' && ev.total > 0) progressText.textContent = t('sharing.creating_files', ev.done, ev.total);
      else if (ev.step === 'folder') progressText.textContent = t('sharing.creating_folder');
      else if (ev.step === 'groupFile') progressText.textContent = t('sharing.writing_group');
    }
    if (progressFill) {
      progressFill.style.width = (ev.step === 'itemFiles' && ev.total > 0)
        ? `${Math.round((ev.done / ev.total) * 100)}%`
        : '40%';
    }
  };
  try {
    const group = await state.sharing.createGroup(name, renderProgress);
    overlay.remove();
    showToast(t('sharing.group_created'), 'success');
    window.renderGroups?.();
  } catch (e) {
    showToast(e.message, 'error');
    delete overlay.dataset.creating;
    if (input) input.disabled = false;
    if (btn) { btn.disabled = false; btn.classList.remove('loading'); btn.textContent = t('common.create'); }
    if (cancelBtn) cancelBtn.disabled = false;
    if (progressEl) progressEl.hidden = true;
  }
}

/** Show a modal with an invite code (after group creation or member invite). */
function showInviteCodeModal(name, code, isNewGroup) {
  const title = isNewGroup ? t('sharing.group_created') : t('sharing.member_added');
  const hint = isNewGroup
    ? t('sharing.invite_code_hint', name)
    : t('sharing.member_code_hint', name);
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay visible';
  overlay.id = 'sharingInviteCodeModal';
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  overlay.innerHTML = `<div class="modal">
    <h2>${lucideIcon('key', 20)} ${title}</h2>
    <p>${hint}</p>
    <div class="sharing-invite-link-box sharing-invite-code-box">
      <input id="sharingInviteCodeInput" class="sharing-code-input" type="text" readonly value="${escQ(code)}" data-action="select-all-on-click">
      <button class="sharing-invite-btn" data-action="sharing-copy-code-value">${lucideIcon('copy', 14)} ${t('sharing.copy')}</button>
    </div>
    <div class="modal-actions">
      <button class="modal-save" data-action="close-modal" data-modal-id="sharingInviteCodeModal">${t('common.close')}</button>
    </div>
  </div>`;
  document.getElementById('app').appendChild(overlay);
  setTimeout(() => document.getElementById('sharingInviteCodeInput')?.select(), 50);
}

function sharingCopyCodeValue() {
  const input = document.getElementById('sharingInviteCodeInput');
  if (input) {
    navigator.clipboard.writeText(input.value).then(() => {
      showToast(t('common.copied'), 'success');
    });
  }
}

async function sharingCopyCode(groupId) {
  const code = state.sharing?.getInviteLink(groupId);
  if (code) {
    try {
      await navigator.clipboard.writeText(code);
      showToast(t('common.copied'), 'success');
    } catch {
      showInviteCodeModal('', code, true);
    }
  }
}

async function sharingCopyMemberCode(groupId, token) {
  const code = state.sharing?.getMemberInviteLink?.(groupId, token);
  if (code) {
    try {
      await navigator.clipboard.writeText(code);
      showToast(t('common.copied'), 'success');
    } catch {
      showInviteCodeModal('', code);
    }
  }
}

/** The games-wipe sentence for a membership confirm (D2), or ''
 *  when the group holds no game records. Composed from the three
 *  game files' already-loaded state — no downloads — naming what
 *  is actually there, per game: a live game or match first, then
 *  the score when any tally stands, then a finished game when only
 *  its stub remains. The score reads from the viewer's side: their
 *  wins first. Only the member performing the action ever sees it;
 *  the other member gets no pre-warning. */
async function gamesWipeSentence(groupId) {
  if (typeof state.sharing?.getGroupGame !== 'function') return '';
  const me = (await state.sharing.getCurrentMember?.(groupId))?.member_id || null;
  const parts = [];
  for (const game of GAME_NAMES) {
    const facts = gameWipeFacts(game, state.sharing.getGroupGame(groupId, game));
    if (!facts) continue;
    if (facts.live) parts.push(t(`sharing.games_wipe_live_${game}`));
    else if (facts.anyStats) {
      const other = facts.pair.find(mid => mid !== me) || facts.pair[1];
      const mine = me && facts.pair.includes(me) ? me : facts.pair[0];
      parts.push(t(`sharing.games_wipe_score_${game}`, facts.won[mine] || 0, facts.won[other] || 0));
    } else if (facts.stub) parts.push(t('sharing.games_wipe_finished'));
  }
  return parts.length ? t('sharing.games_wipe_warning', parts.join(', ')) : '';
}

async function sharingInvite(groupId, btnEl, inputEl) {
  // Resolve the invite input relative to the clicked element rather than a
  // global id lookup, so the handler always reads the field the user typed in.
  const row = btnEl?.closest('.sharing-invite-row') || inputEl?.closest('.sharing-invite-row');
  const input = inputEl || row?.querySelector('.sharing-invite-input') || document.getElementById(`sharingInvite-${groupId}`);
  const name = input?.value.trim();
  if (!name) return;
  const btn = btnEl || row?.querySelector('.sharing-invite-btn') || input?.nextElementSibling;
  if (btn?.disabled) return;
  const runInvite = async () => {
    setBtnBusy(btn, true);
    try {
      const result = await state.sharing.inviteUser(groupId, name);
      input.value = '';
      const inviteCode = result?.inviteCode
        || (result?.token && state.sharing.getMemberInviteLink ? state.sharing.getMemberInviteLink(groupId, result.token, result.expiresAt) : null)
        || state.sharing.getInviteLink?.(groupId)
        || null;
      // The render is not awaited: the invite has succeeded, so a slow or
      // failed re-render must neither delay feedback nor turn it into an error.
      window.renderGroups?.();
      if (inviteCode) {
        showInviteCodeModal(name, inviteCode);
      } else {
        showToast(t('sharing.member_added'), 'success');
      }
    } catch (e) {
      showToast(e.message, 'error');
    } finally {
      if (btn && document.body.contains(btn)) setBtnBusy(btn, false);
    }
  };
  // The wipe warning (D2): a completed join changes the roster and
  // the pair's games go with it — but the invite only pauses on a
  // confirm when records actually exist to lose. With none, the
  // flow is the direct invite it has always been.
  const wipe = await gamesWipeSentence(groupId);
  if (wipe) {
    showConfirmAction(
      t('sharing.invite'),
      wipe,
      () => { runInvite(); },
      null,
      {
        variant: 'neutral',
        btnText: t('sharing.invite'),
        iconSvg: lucideIcon('user-plus', 28),
        btnIconSvg: lucideIcon('user-plus', 15, 'currentColor'),
      }
    );
    return;
  }
  await runInvite();
}

async function sharingRemoveMember(groupId, member_id) {
  const group = state.sharing?.getGroup?.(groupId);
  const member = (group?.members || []).find(m => m.member_id === member_id);
  const label = memberLabel(member);
  const wipe = await gamesWipeSentence(groupId);
  showConfirmAction(
    t('sharing.remove_member'),
    t('sharing.remove_member_confirm', label) + (wipe ? ` ${wipe}` : ''),
    async () => {
      try {
        await state.sharing.removeUser(groupId, member_id);
        showToast(t('sharing.member_removed'), 'info');
        window.renderGroups?.();
      } catch (e) { showToast(e.message, 'error'); }
    },
    null,
    { keepOpen: true, progressText: t('sharing.removing_member') }
  );
}

async function sharingUnjoinGroup(groupId) {
  const wipe = await gamesWipeSentence(groupId);
  showConfirmAction(
    t('sharing.leave'),
    t('sharing.leave_confirm') + (wipe ? ` ${wipe}` : ''),
    async (keepCopies) => {
      try {
        if (keepCopies) {
          setConfirmActionProgress(t('sharing.deleting_converting_items'));
          await _convertGroupItemsToPersonal(groupId);
          // The 'left' flip in unjoinGroup uploads group.json immediately,
          // while table writes are debounced — force the converted tables to
          // Drive first. Otherwise a hard crash between the flip and the
          // flush would lose the kept copies after the flip went through.
          await state.driveAdapter.flushTables?.();
        }
        setConfirmActionProgress(t('sharing.leaving_group'));
        await state.sharing.unjoinGroup(groupId);
        setConfirmActionProgress(t('sharing.refreshing_views'));
        await _refreshViewsAfterItemsChanged();
        showToast(t('sharing.left_group'), 'info');
        window.renderGroups?.();
        document.dispatchEvent(new CustomEvent('sharing-changed'));
      } catch (e) { showToast(e.message, 'error'); }
    },
    null,
    {
      toggleLabel: t('sharing.leave_keep_copies'),
      variant: 'neutral',
      btnText: t('sharing.leave'),
      iconSvg: lucideIcon('log-out', 28),
      btnIconSvg: lucideIcon('log-out', 15, 'currentColor'),
      keepOpen: true,
    }
  );
}

async function sharingEditMyName(groupId, member_id, currentName) {
  // Replace the member row with an inline input
  const row = document.querySelector(`.sharing-member [data-action="sharing-edit-my-name"][data-group-id="${CSS.escape(groupId)}"][data-member-id="${CSS.escape(member_id)}"]`)?.closest('.sharing-member');
  if (!row) return;
  const nameSpan = row.querySelector('.sharing-member-email');
  if (!nameSpan || nameSpan.querySelector('.sharing-edit-name-input')) return;

  const prevHtml = nameSpan.innerHTML;
  nameSpan.innerHTML = `<input class="sharing-edit-name-input" type="text" value="${esc(currentName)}" maxlength="50" autocomplete="off">`;
  const input = nameSpan.querySelector('input');
  input.focus();
  input.select();

  const save = async () => {
    const newName = input.value.trim();
    if (!newName || newName === currentName) {
      nameSpan.innerHTML = prevHtml;
      return;
    }
    input.disabled = true;
    try {
      await state.sharing.updateMyDisplayName(groupId, newName);
      showToast(t('sharing.name_updated'), 'info');
      window.renderGroups?.();
    } catch (e) {
      showToast(e.message, 'error');
      nameSpan.innerHTML = prevHtml;
    }
  };

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); save(); }
    if (e.key === 'Escape') { nameSpan.innerHTML = prevHtml; }
  });
  input.addEventListener('blur', save);
}

async function sharingRenameGroup(groupId, el) {
  // Replace the group name heading with an inline editor (creator-only;
  // the button is rendered only for creators): heading-sized input plus
  // explicit confirm/cancel buttons.
  const card = el?.closest('.sharing-group-card');
  const h4 = card?.querySelector('.sharing-group-info h4');
  if (!h4 || h4.querySelector('.sharing-rename-input')) return;
  const currentName = state.sharing.getGroup(groupId)?.name || '';
  const prevHtml = h4.innerHTML;
  let settled = false;

  h4.innerHTML = `<span class="sharing-rename-wrap">`
    + `<input class="sharing-rename-input" type="text" value="${esc(currentName)}" maxlength="60" autocomplete="off" aria-label="${esc(t('sharing.rename_group'))}">`
    + `<button type="button" class="sharing-rename-confirm" title="${esc(t('save'))}">${lucideIcon('check', 14)}</button>`
    + `<button type="button" class="sharing-rename-cancel" title="${esc(t('cancel'))}">${lucideIcon('x', 14)}</button>`
    + `</span>`;
  const input = h4.querySelector('.sharing-rename-input');
  const confirmBtn = h4.querySelector('.sharing-rename-confirm');
  const cancelBtn = h4.querySelector('.sharing-rename-cancel');
  if (!input || !confirmBtn || !cancelBtn) return;
  input.focus();
  input.select();

  const setLocked = (locked) => {
    input.disabled = locked;
    confirmBtn.disabled = locked;
    cancelBtn.disabled = locked;
  };
  const cancel = () => {
    if (settled) return;
    settled = true;
    h4.innerHTML = prevHtml;
  };
  const save = async () => {
    if (settled) return;
    settled = true;
    const newName = input.value.trim();
    if (!newName || newName === currentName) {
      h4.innerHTML = prevHtml;
      return;
    }
    setLocked(true);
    try {
      await state.sharing.renameGroup(groupId, newName);
      showToast(t('sharing.group_renamed'), 'success');
      window.renderGroups?.();
    } catch (e) {
      showToast(e.message, 'error');
      h4.innerHTML = prevHtml;
    }
  };

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); save(); }
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  });
  // Blur cancels — never saves. The pointerdown guard below keeps the input
  // focused when a button is pressed, so the click reaches save()/cancel()
  // instead of being swallowed by the blur.
  input.addEventListener('blur', cancel);
  confirmBtn.addEventListener('pointerdown', (e) => e.preventDefault());
  cancelBtn.addEventListener('pointerdown', (e) => e.preventDefault());
  confirmBtn.addEventListener('click', save);
  cancelBtn.addEventListener('click', cancel);
}

// ── Group avatar (creator-only photo) ───────────────────────────
// The header avatar opens this preview for the creator (the button
// renders for creators only, and the opener re-checks, since
// delegation can be triggered programmatically); everyone else sees
// the plain image. Upload runs the shared crop pipeline and persists
// through the adapter's creator-gated setter; remove clears it.

async function sharingGroupAvatar(groupId) {
  const group = state.sharing?.getGroup(groupId);
  if (!group) return;
  let currentMember = null;
  try { currentMember = await state.sharing.getCurrentMember(groupId); } catch { currentMember = null; }
  if (!currentMember || currentMember.member_id !== group.created_by) return;
  const hasPhoto = isRenderableGroupAvatarDataUrl(group.avatar);
  let overlay = document.getElementById('groupAvatarPreviewOverlay');
  if (overlay) overlay.remove();
  overlay = document.createElement('div');
  overlay.id = 'groupAvatarPreviewOverlay';
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `<div class="modal avatar-preview-modal">
    <h2>${esc(group.name)}</h2>
    <div class="avatar-preview-frame">${groupAvatarHtml(group, 128)}</div>
    <div class="avatar-preview-actions">
      <button class="avatar-action-btn" data-action="sharing-group-avatar-pick" data-group-id="${esc(group.id)}" title="${esc(hasPhoto ? t('sharing.change_group_photo') : t('sharing.set_group_photo'))}">${lucideIcon('upload', 18)}</button>
      ${hasPhoto ? `<button class="avatar-action-btn avatar-remove-btn" data-action="sharing-group-avatar-remove" data-group-id="${esc(group.id)}" title="${esc(t('sharing.remove_group_photo'))}">${lucideIcon('trash-2', 18)}</button>` : ''}
    </div>
    <div class="modal-actions">
      <button class="modal-cancel" data-action="sharing-group-avatar-close">${t('common.close')}</button>
    </div>
  </div>`;
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  document.getElementById('app').appendChild(overlay);
  overlay.style.display = 'flex';
}

function sharingGroupAvatarClose() {
  const overlay = document.getElementById('groupAvatarPreviewOverlay');
  if (overlay) overlay.remove();
}

async function sharingGroupAvatarPick(groupId) {
  const saved = await pickAvatarImage({
    title: t('sharing.group_photo'),
    size: GROUP_AVATAR_SIZE,
    onSave: (dataUrl) => state.sharing.setGroupAvatar(groupId, dataUrl),
  });
  if (!saved) return;
  sharingGroupAvatarClose();
  showToast(t('sharing.group_photo_updated'), 'success');
  window.renderGroups?.();
}

async function sharingGroupAvatarRemove(groupId, el) {
  const btn = el?.closest('button') || el;
  if (btn?.disabled) return;
  setBtnBusy(btn, true);
  try {
    await state.sharing.setGroupAvatar(groupId, null);
    sharingGroupAvatarClose();
    showToast(t('sharing.group_photo_removed'), 'success');
    window.renderGroups?.();
  } catch (e) {
    showToast(e.message, 'error');
    setBtnBusy(btn, false);
  }
}

// ── Group cleanup helpers ──────────────────────────────────────

/**
 * Convert all items belonging to a group into personal items.
 * Nulls shared_id and shared_group_id; moves items in __shared__ category to General.
 * Each update carries the pointer's own privacy setting explicitly
 * (normalizePrivacy), like the copy-to-personal inserts do: the flag
 * lives on the personal row, and keeping an item must never unmask it.
 * Inherited masking needs no carry — an item in a user bucket stays in
 * that bucket, and the only move (__shared__ to General) runs between
 * two protected rows, which carry no privacy setting of their own.
 * Every DB call is throw-on-error: a silent conversion failure would let the
 * leave proceed (flush + 'left' flip) while pointers still reference the group.
 */
async function _convertGroupItemsToPersonal(groupId) {
  const nullShared = { shared_id: null, shared_group_id: null };
  const dbThrow = async (promise, what) => {
    const { data, error } = await promise;
    if (error) throw new Error(`${what}: ${error.message || error}`);
    return data;
  };

  // Build a lookup of shared-layer data so we can enrich pointers (which store
  // text/name as '' locally) before severing the shared link.
  const sharedLookup = new Map();
  if (state.sharing) {
    for (const si of state.sharing.getAllSharedItems()) {
      if (si.group_id === groupId) sharedLookup.set(si.id, si);
    }
  }

  // Build a separate lookup for habits via getAllSharedHabits() which normalizes
  // name/frequency_rule to top-level and merges completions from child items + legacy payload.
  const sharedHabitLookup = new Map();
  if (state.sharing?.getAllSharedHabits) {
    for (const sh of state.sharing.getAllSharedHabits()) {
      if (sh.group_id === groupId) sharedHabitLookup.set(sh.id, sh);
    }
  }

  // ── Todos ──
  {
    const cats = await dbThrow(
      state.db.from('todo_categories').select('id, name, is_protected'),
      'load todo categories');
    const sharedCat = cats?.find(c => c.is_protected && c.name === '__shared__');
    const defaultCat = cats?.find(c => c.is_protected && c.name !== '__shared__');

    const rows = await dbThrow(
      state.db.from('todos').select('id, text, shared_id, category_id, privacy').eq('shared_group_id', groupId),
      'load shared todos');
    for (const row of (rows || [])) {
      const sh = row.shared_id ? sharedLookup.get(row.shared_id) : null;
      const enriched = {};
      if (sh) {
        enriched.text = sh.payload?.text || sh.payload?.title || row.text || '';
        if (sh.payload?.priority) enriched.priority = sh.payload.priority;
        if (sh.payload?.due_date) enriched.due_date = sh.payload.due_date;
        // Keep the original attachments, still pointing at the shared files
        // (v2.32.195) — the grants survive leaving, so the links keep
        // opening. The records keep their original uploaded_by, so a later
        // delete of the kept copy never trashes another member's file.
        const atts = serializeAttachments(sh.payload?.attachments);
        if (atts) enriched.attachments = atts;
      }
      // Move __shared__ category items to General
      if (sharedCat && defaultCat && row.category_id === sharedCat.id) {
        enriched.category = '';
        enriched.category_id = defaultCat.id;
      }
      await dbThrow(
        state.db.from('todos').update({ ...nullShared, ...enriched, privacy: normalizePrivacy(row.privacy) }).eq('id', row.id),
        `convert todo ${row.id}`);
    }
  }

  // ── Habits ──
  {
    const cats = await dbThrow(
      state.db.from('habit_categories').select('id, name, is_protected'),
      'load habit categories');
    const sharedCat = cats?.find(c => c.is_protected && c.name === '__shared__');
    const defaultCat = cats?.find(c => c.is_protected && c.name !== '__shared__');

    const rows = await dbThrow(
      state.db.from('habits').select('id, name, shared_id, category_id, frequency_rule, privacy').eq('shared_group_id', groupId),
      'load shared habits');
    for (const row of (rows || [])) {
      const sh = row.shared_id ? sharedHabitLookup.get(row.shared_id) : null;
      const enriched = {};
      if (sh) {
        enriched.name = sh.name || sh.payload?.name || row.name || '';
        enriched.frequency_rule = sh.frequency_rule || sh.payload?.frequency_rule || row.frequency_rule || '';
        // Keep the original attachments — top-level on the shared habit
        // (v2.32.195), same keep-the-records rule as list items and TODOs.
        const atts = serializeAttachments(sh.attachments);
        if (atts) enriched.attachments = atts;
      }
      if (sharedCat && defaultCat && row.category_id === sharedCat.id) {
        enriched.category = '';
        enriched.category_id = defaultCat.id;
      }
      await dbThrow(
        state.db.from('habits').update({ ...nullShared, ...enriched, privacy: normalizePrivacy(row.privacy) }).eq('id', row.id),
        `convert habit ${row.id}`);

      // Restore completions from the shared layer — they were deleted locally
      // when the habit was originally shared.
      if (sh?.completions?.length && row.id) {
        for (const c of sh.completions) {
          await dbThrow(
            state.db.from('habit_completions').insert({
              habit_id: row.id,
              completed_at: c.completed_at,
              note: c.note || null,
            }),
            `restore completion for habit ${row.id}`);
        }
      }
    }
  }

  // ── List items ──
  {
    const rows = await dbThrow(
      state.db.from('list_items').select('id, text, note, shared_id, privacy').eq('shared_group_id', groupId),
      'load shared list items');
    for (const row of (rows || [])) {
      const sh = row.shared_id ? sharedLookup.get(row.shared_id) : null;
      const enriched = {};
      if (sh) {
        enriched.text = sh.payload?.text || sh.payload?.title || row.text || '';
        if (sh.payload?.note != null) enriched.note = sh.payload.note;
        // Keep the original attachments, still pointing at the shared files
        // (v2.32.136) — the grants survive leaving, so the links keep
        // opening. The records keep their original uploaded_by, so a later
        // delete of the kept copy never trashes another member's file.
        if (Array.isArray(sh.payload?.attachments) && sh.payload.attachments.length) {
          enriched.attachments = JSON.stringify(sh.payload.attachments);
        }
      }
      await dbThrow(
        state.db.from('list_items').update({ ...nullShared, ...enriched, privacy: normalizePrivacy(row.privacy) }).eq('id', row.id),
        `convert list item ${row.id}`);
    }
  }

  // ── Events ──
  {
    const rows = await dbThrow(
      state.db.from('events').select('id, title, shared_id, privacy').eq('shared_group_id', groupId),
      'load shared events');
    for (const row of (rows || [])) {
      const sh = row.shared_id ? sharedLookup.get(row.shared_id) : null;
      const enriched = {};
      if (sh) {
        const p = sh.payload || {};
        enriched.title = p.title || row.title || '';
        enriched.note = p.note ?? null;
        enriched.all_day = p.all_day ? 1 : 0;
        enriched.start_ts = p.start_ts || null;
        enriched.end_ts = p.end_ts || null;
        enriched.start_date = p.start_date || null;
        enriched.end_date = p.end_date || null;
        enriched.timezone = p.timezone || null;
        // Keep the original attachments, still pointing at the shared files
        // (v2.32.199, same as lists since v2.32.136 and TODOs/habits since
        // v2.32.195) — the grants survive leaving, so the links keep
        // opening. The records keep their original uploaded_by, so a later
        // delete of the kept copy never trashes another member's file.
        const atts = serializeAttachments(p.attachments);
        if (atts) enriched.attachments = atts;
      }
      await dbThrow(
        state.db.from('events').update({ ...nullShared, ...enriched, privacy: normalizePrivacy(row.privacy) }).eq('id', row.id),
        `convert event ${row.id}`);
    }
  }
}

/**
 * Re-read one item type from the DB after a local pointer write the shared
 * sync cannot see. The sync reports a change only when it plants, drops
 * or repairs a pointer itself, or shared content moves —
 * a pointer this device merely re-files (a routing rule applied) or
 * severs (keep-copies conversion) is none of those, so the tabs, which
 * render from their caches on a switch, would keep showing the old
 * placement or group chip until an incidental refresh. Forced past the
 * refresh cooldown, like a privacy write: the row was just written, and
 * a reload left to trail it would repaint the old state meanwhile.
 * Dynamic imports avoid a static cycle (todos/habits/lists import sharing-ui). The refresh's own
 * event (todos-changed / habits-changed) repaints Welcome or the calendar
 * when either is open; closed, they render the fresh cache on the switch,
 * as lists do — lists have no listener to carry.
 */
export async function refreshItemView(type) {
  if (type === 'todo') await (await import('./todos.js')).refreshTodos(true);
  else if (type === 'habit') await (await import('./habits.js')).refreshHabits(true);
  else if (type === 'list_item') await (await import('./lists.js')).refreshLists(true);
  else if (type === 'event') await (await import('./events.js')).refreshEvents();
}

/** Every type, for the group-wide writes (leave, delete). */
async function _refreshViewsAfterItemsChanged() {
  for (const type of ['todo', 'habit', 'list_item', 'event']) await refreshItemView(type);
}

/**
 * Delete all local items belonging to a group.
 */
async function _deleteGroupItems(groupId) {
  for (const table of SHARING_POINTER_TABLES) {
    await state.db.from(table).delete().eq('shared_group_id', groupId);
  }
}

async function sharingDeleteGroup(groupId) {
  const group = state.sharing.getGroup(groupId);
  // Count active members (excluding creator)
  const otherMembers = (group?.members || []).filter(m => m.status === 'joined' && m.role !== 'creator' && m.role !== 'owner');
  const detail = otherMembers.length > 0 ? t('sharing.delete_group_has_members').replace('{0}', otherMembers.length) : null;

  showConfirmAction(
    t('sharing.delete_group'),
    t('sharing.delete_group_confirm'),
    async (keepItems) => {
      try {
        if (keepItems) {
          setConfirmActionProgress(t('sharing.deleting_converting_items'));
          await _convertGroupItemsToPersonal(groupId);
        } else {
          setConfirmActionProgress(t('sharing.deleting_items'));
          await _deleteGroupItems(groupId);
        }
        setConfirmActionProgress(t('sharing.deleting_group'));
        await state.sharing.deleteGroup(groupId);
        setConfirmActionProgress(t('sharing.refreshing_views'));
        await _refreshViewsAfterItemsChanged();
        showToast(t('sharing.group_deleted'), 'info');
        window.renderGroups?.();
        // Refresh all pages to reflect changes
        document.dispatchEvent(new CustomEvent('sharing-changed'));
      } catch (e) { showToast(e.message, 'error'); }
    },
    detail,
    { toggleLabel: t('sharing.delete_group_keep_items'), keepOpen: true }
  );
}

// ── Join via invite code ───────────────────────────────────────

function showJoinCodeError(msg, errEl) {
  if (errEl) {
    errEl.textContent = msg;
    errEl.style.display = '';
  } else {
    showToast(msg, 'error');
  }
}

export async function handleJoinCode(rawCode, opts = {}) {
  const errEl = opts.errorEl || null;
  const code = String(rawCode || '').trim();
  const env = decodeInviteEnvelope(code);
  if (!env) {
    showJoinCodeError(t('sharing.join_code_invalid'), errEl);
    return false;
  }
  if (!state.sharing) {
    showJoinCodeError(t('sharing.join_unavailable'), errEl);
    return false;
  }

  const activeMode = localStorage.getItem('claw_cc_active_mode');
  if (env.b === 'googledrive' && activeMode !== 'googledrive') {
    showJoinCodeError(t('sharing.join_backend_drive'), errEl);
    return false;
  }

  const connectionRef = env.f;

  // Check if already joined via this folderId / invite code.
  const existing = state.sharing.getGroupByFolderId?.(connectionRef);
  if (existing) {
    showToast(t('sharing.already_joined', existing.name || ''), 'info');
    window.renderGroups?.();
    return true;
  }

  const group = await state.sharing.tryDirectJoin(connectionRef);
  if (group) {
    if (group._pendingJoin) {
      showJoinConfirmModal(group, (name) => state.sharing.joinWithFileIds(null, { display_name: name }));
    } else {
      showToast(t('sharing.joined_group', group.name || ''), 'success');
      window.renderGroups?.();
    }
    return true;
  }

  if (!state.sharing.openJoinPicker) {
    showJoinCodeError(t('sharing.join_failed'), errEl);
    return false;
  }

  showJoinPickerModal(connectionRef);
  return true;
}

function sharingOpenJoinCodeModal() {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay visible';
  overlay.id = 'sharingJoinCodeModal';
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  // Joining requires multi-selecting every group file in the Google file
  // picker. Gate on pointing capability, not device identity: phones and
  // tablets (coarse pointer, no hover) can't multi-select — the picker
  // dismisses after a single tap — while touchscreen laptops (fine pointer
  // + hover) can. Show a notice instead of the form when not desktop-like.
  if (!isDesktopLike()) {
    overlay.innerHTML = `<div class="modal">
    <h2>${lucideIcon('log-in', 20)} ${t('sharing.join_group')}</h2>
    <p>${t('sharing.join_not_available_on_touch')}</p>
    <div class="modal-actions">
      <button class="modal-cancel" data-action="close-modal" data-modal-id="sharingJoinCodeModal">${t('common.close')}</button>
    </div>
  </div>`;
    document.getElementById('app').appendChild(overlay);
    return;
  }
  overlay.innerHTML = `<div class="modal">
    <h2>${lucideIcon('log-in', 20)} ${t('sharing.join_group')}</h2>
    <p>${t('sharing.join_code_hint')}</p>
    <label for="sharingJoinCodeInput">${t('sharing.invite_code_label')}</label>
    <textarea id="sharingJoinCodeInput" class="sharing-code-textarea" rows="4" placeholder="${t('sharing.invite_code_placeholder')}" data-action="sharing-join-code-on-enter"></textarea>
    <div id="sharingJoinCodeError" class="sharing-join-error" style="display:none"></div>
    <div class="modal-actions">
      <button class="modal-cancel" data-action="close-modal" data-modal-id="sharingJoinCodeModal">${t('common.cancel')}</button>
      <button class="modal-save" id="sharingJoinCodeBtn" data-action="sharing-join-code-submit">${lucideIcon('log-in', 16)} ${t('sharing.join_confirm_btn')}</button>
    </div>
  </div>`;
  document.getElementById('app').appendChild(overlay);
  setTimeout(() => document.getElementById('sharingJoinCodeInput')?.focus(), 50);
}

async function sharingJoinCodeSubmit() {
  const modal = document.getElementById('sharingJoinCodeModal');
  const input = document.getElementById('sharingJoinCodeInput');
  const errEl = document.getElementById('sharingJoinCodeError');
  const btn = document.getElementById('sharingJoinCodeBtn');
  const code = input?.value.trim() || '';
  if (errEl) errEl.style.display = 'none';
  if (!code) {
    showJoinCodeError(t('sharing.join_code_invalid'), errEl);
    return;
  }
  if (btn?.disabled) return;
  if (btn) { setBtnBusy(btn, true); btn.textContent = t('common.loading'); }
  try {
    const ok = await handleJoinCode(code, { errorEl: errEl });
    if (ok) modal?.remove();
  } catch (e) {
    console.warn('join code failed:', e);
    showJoinCodeError(e.message || t('sharing.join_failed'), errEl);
  } finally {
    if (btn && document.body.contains(btn)) {
      setBtnBusy(btn, false);
      btn.innerHTML = `${lucideIcon('log-in', 16)} ${t('sharing.join_confirm_btn')}`;
    }
  }
}

function showJoinConfirmModal(group, onConfirm) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay visible';
  overlay.id = 'sharingJoinConfirmModal';
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  const ownerLine = group._creatorName
    ? `<p class="sharing-join-owner">${lucideIcon('user', 14)} ${t('sharing.join_confirm_owner', esc(group._creatorName))}</p>` : '';
  const hintLine = group.name
    ? `<p>${t('sharing.join_confirm_hint', esc(group.name))}</p>` : '';
  overlay.innerHTML = `<div class="modal">
    <h2>${lucideIcon('users', 20)} ${t('sharing.join_confirm_title')}</h2>
    ${hintLine}
    ${ownerLine}
    <label for="joinDisplayName" class="sharing-join-name-label">${t('sharing.join_confirm_name_label')}</label>
    <input type="text" id="joinDisplayName" class="sharing-invite-input"
      placeholder="${t('sharing.join_confirm_name')}"
      value="${esc(group._suggestedName || '')}" />
    <div id="joinConfirmError" class="sharing-join-error" style="display:none"></div>
    <div class="modal-actions">
      <button class="modal-cancel" data-action="close-modal" data-modal-id="sharingJoinConfirmModal">${t('common.cancel')}</button>
      <button class="modal-save" id="joinConfirmBtn">${lucideIcon('log-in', 16)} ${t('sharing.join_confirm_btn')}</button>
    </div>
  </div>`;
  document.getElementById('app').appendChild(overlay);
  document.getElementById('joinConfirmBtn').addEventListener('click', async () => {
    const btn = document.getElementById('joinConfirmBtn');
    const errEl = document.getElementById('joinConfirmError');
    if (errEl) errEl.style.display = 'none';
    if (btn?.disabled) return;
    if (btn) { setBtnBusy(btn, true); btn.textContent = t('common.loading'); }
    try {
      const display_name = document.getElementById('joinDisplayName')?.value.trim() || '';
      const joined = await onConfirm(display_name);
      overlay.remove();
      document.getElementById('sharingJoinModal')?.remove();
      showToast(t('sharing.joined_group', joined?.name || group.name || ''), 'success');
      window.renderGroups?.();
    } catch (e) {
      console.warn('join confirm failed:', e);
      if (errEl) { errEl.textContent = e.message || t('sharing.join_failed'); errEl.style.display = ''; }
      if (btn) { setBtnBusy(btn, false); btn.innerHTML = `${lucideIcon('log-in', 16)} ${t('sharing.join_confirm_btn')}`; }
    }
  });
}

function showJoinPickerModal(folderId) {
  // The file count is derived from the required file set — never hard-coded.
  const fileCount = state.sharing.getRequiredGroupFiles().length;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay visible';
  overlay.id = 'sharingJoinModal';
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  overlay.innerHTML = `<div class="modal">
    <h2>${lucideIcon('users', 20)} ${t('sharing.join_group')}</h2>
    <p>${t('sharing.join_picker_hint')}</p>
    <p class="sharing-join-file-list">${t('sharing.join_expected_files', fileCount)}</p>
    <div id="sharingJoinError" class="sharing-join-error" style="display:none"></div>
    <div class="modal-actions">
      <button class="modal-cancel" data-action="close-modal" data-modal-id="sharingJoinModal">${t('common.cancel')}</button>
      <button class="modal-save" id="sharingJoinPickerBtn" data-action="sharing-open-join-picker" data-folder-id="${esc(folderId)}">${lucideIcon('folder-open', 16)} ${t('sharing.select_files')}</button>
    </div>
  </div>`;
  document.getElementById('app').appendChild(overlay);
}

function showJoinError(msg) {
  const el = document.getElementById('sharingJoinError');
  if (el) { el.textContent = msg; el.style.display = ''; }
}

async function sharingOpenJoinPicker(folderId) {
  const btn = document.getElementById('sharingJoinPickerBtn');
  const errEl = document.getElementById('sharingJoinError');
  if (errEl) errEl.style.display = 'none';
  if (btn) { setBtnBusy(btn, true); btn.textContent = t('common.loading'); }

  try {
    const docs = await state.sharing.openJoinPicker(folderId);
    if (!docs) {
      if (btn) { setBtnBusy(btn, false); btn.innerHTML = `${lucideIcon('folder-open', 16)} ${t('sharing.select_files')}`; }
      return;
    }

    // Map picked docs to required file keys via the adapter (never hard-coded)
    // so new required files are picked up automatically.
    const requiredKeys = state.sharing.getRequiredGroupFiles();
    const fileIds = state.sharing.mapDocsToFileIds(docs);

    if (!fileIds.group) {
      const folderDoc = docs.find(d => d.mimeType === 'application/vnd.google-apps.folder');
      if (folderDoc) {
        const group = await state.sharing.tryDirectJoin(folderDoc.id);
        if (group) {
          document.getElementById('sharingJoinModal')?.remove();
          showToast(t('sharing.joined_group', group.name || ''), 'success');
          window.renderGroups?.();
          return;
        }
      }
      showJoinError(t('sharing.join_no_files'));
      if (btn) { setBtnBusy(btn, false); btn.innerHTML = `${lucideIcon('folder-open', 16)} ${t('sharing.select_files')}`; }
      return;
    }

    // All required files (group + item files + placeholders) must be
    // selected: a partial grant can never half-join — the pending →
    // 'joined' flip is gated on the full set inside joinWithFileIds.
    const missing = requiredKeys.filter(k => !fileIds[k]);
    if (missing.length > 0) {
      const names = missing.map(k => `${k}.json`).join(', ');
      showJoinError(t('sharing.join_missing_files', names));
      if (btn) { setBtnBusy(btn, false); btn.innerHTML = `${lucideIcon('folder-open', 16)} ${t('sharing.select_files')}`; }
      return;
    }

    // Ask the joiner to choose their pseudo, then join (requires a pending invite).
    const me = await state.sharing.getCurrentUser().catch(() => null);
    showJoinConfirmModal(
      { name: '', _suggestedName: me?.display_name || '' },
      (name) => state.sharing.joinWithFileIds(folderId, fileIds, { display_name: name }),
    );
    if (btn) { setBtnBusy(btn, false); btn.innerHTML = `${lucideIcon('folder-open', 16)} ${t('sharing.select_files')}`; }
  } catch (e) {
    showJoinError(e.message || t('sharing.join_failed'));
    if (btn) { setBtnBusy(btn, false); btn.innerHTML = `${lucideIcon('folder-open', 16)} ${t('sharing.select_files')}`; }
  }
}

// ── Shared badge (used by todos/habits/lists) ───────────────────

/** Return inline HTML for a shared badge showing the group name. */
export function sharedBadge(groupName, groupId) {
  return `<span class="shared-badge" ${groupId ? `data-group-id="${esc(groupId)}"` : ''}>${lucideIcon('users', 12)} ${esc(groupName)}</span>`;
}

// ── Shared-badge hover tooltip (1s delay, shows group members) ──

let _badgeHoverTimer = null;
let _badgeTooltip = null;

function removeBadgeTooltip() {
  if (_badgeHoverTimer) { clearTimeout(_badgeHoverTimer); _badgeHoverTimer = null; }
  if (_badgeTooltip) { _badgeTooltip.remove(); _badgeTooltip = null; }
}

function showBadgeTooltip(badge) {
  const groupId = badge.dataset.groupId;
  if (!groupId || !state.sharing) return;
  const group = state.sharing.getGroup(groupId);
  if (!group?.members?.length) return;

  removeBadgeTooltip();

  const tip = document.createElement('div');
  tip.className = 'shared-badge-tooltip';

  const activeMembers = visibleMembers(group);
  tip.innerHTML = activeMembers.map(m => {
    const label = memberLabel(m);
    return `<div class="shared-badge-tooltip-row">${avatarDot(m, 20)}<span>${esc(label)}</span></div>`;
  }).join('');

  document.body.appendChild(tip);
  _badgeTooltip = tip;

  // Position relative to badge, flip if overflowing
  const br = badge.getBoundingClientRect();
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;

  let top = br.bottom + 6;
  let left = br.left + (br.width / 2) - (tw / 2);

  // Flip above if overflows bottom
  if (top + th > window.innerHeight - 8) top = br.top - th - 6;
  // Clamp horizontal
  if (left < 8) left = 8;
  if (left + tw > window.innerWidth - 8) left = window.innerWidth - 8 - tw;

  tip.style.top = `${top}px`;
  tip.style.left = `${left}px`;

  // Dismiss on scroll or outside interaction
  const dismissOnScroll = () => removeBadgeTooltip();
  window.addEventListener('scroll', dismissOnScroll, { once: true, capture: true });

  tip.addEventListener('mouseleave', removeBadgeTooltip);
}

function initBadgeHover() {
  document.body.addEventListener('mouseenter', (e) => {
    const badge = e.target.closest?.('.shared-badge[data-group-id]');
    if (!badge) return;
    removeBadgeTooltip();
    _badgeHoverTimer = setTimeout(() => showBadgeTooltip(badge), 1000);
  }, true);

  document.body.addEventListener('mouseleave', (e) => {
    const badge = e.target.closest?.('.shared-badge[data-group-id]');
    if (!badge) return;
    // Cancel pending hover timer
    if (_badgeHoverTimer) { clearTimeout(_badgeHoverTimer); _badgeHoverTimer = null; }
    // Allow moving from badge into tooltip
    setTimeout(() => {
      if (_badgeTooltip && !_badgeTooltip.matches(':hover') && !badge.matches(':hover')) {
        removeBadgeTooltip();
      }
    }, 100);
  }, true);

  // Click: toggle tooltip immediately
  document.body.addEventListener('click', (e) => {
    const badge = e.target.closest?.('.shared-badge[data-group-id]');
    if (!badge) {
      if (_badgeTooltip && !e.target.closest('.shared-badge-tooltip')) removeBadgeTooltip();
      return;
    }
    if (_badgeHoverTimer) { clearTimeout(_badgeHoverTimer); _badgeHoverTimer = null; }
    if (_badgeTooltip) { removeBadgeTooltip(); } else { showBadgeTooltip(badge); }
  }, { passive: false });
}

// Init once on load
if (typeof document !== 'undefined') initBadgeHover();

/** Return inline HTML for assignee avatar dots. */
export function assigneeDots(assignees, maxShow = 3) {
  if (!assignees?.length) return '';
  let html = '<span class="assignee-dots">';
  const show = assignees.slice(0, maxShow);
  for (const a of show) {
    const member = typeof a === 'string' ? { member_id: a, display_name: a } : a;
    html += avatarDot(member, 18);
  }
  if (assignees.length > maxShow) {
    html += `<span class="assignee-overflow">+${assignees.length - maxShow}</span>`;
  }
  html += '</span>';
  return html;
}

// ── Share-to-group popover ──────────────────────────────────────

function positionSharePopover(popover, anchorEl) {
  const rect = anchorEl.getBoundingClientRect();
  const margin = 8;
  const gap = 4;
  const viewportW = document.documentElement.clientWidth || window.innerWidth;
  const viewportH = window.innerHeight || document.documentElement.clientHeight;
  const maxViewportHeight = Math.max(0, viewportH - margin * 2);

  popover.style.position = 'fixed';
  popover.style.zIndex = '300';
  popover.style.setProperty('--share-popover-max-height', `${maxViewportHeight}px`);

  const popW = popover.offsetWidth;
  const naturalH = Math.min(popover.scrollHeight, maxViewportHeight);
  const availableBelow = Math.max(0, viewportH - rect.bottom - gap - margin);
  const availableAbove = Math.max(0, rect.top - gap - margin);
  const openAbove = naturalH > availableBelow && availableAbove > availableBelow;
  const available = openAbove ? availableAbove : availableBelow;
  const maxH = Math.min(naturalH, Math.max(96, available), maxViewportHeight);

  popover.style.setProperty('--share-popover-max-height', `${maxH}px`);

  const preferredTop = openAbove ? rect.top - gap - maxH : rect.bottom + gap;
  const top = Math.max(margin, Math.min(preferredTop, viewportH - margin - maxH));
  const preferredLeft = rect.left + rect.width / 2 - popW / 2;
  const left = Math.max(margin, Math.min(preferredLeft, viewportW - margin - popW));

  popover.style.top = `${top}px`;
  popover.style.left = `${left}px`;
}

/**
 * The "Share to" radio list for the share popover, where the choice
 * is the whole interaction. Modals use the select below instead — a
 * radio per group takes a line each in a form that's already a stack
 * of fields. Group names come from remote folders, so they stay escaped.
 */
export function shareGroupOptionsHtml(groups, { name = 'shareGroup', selectedId = '' } = {}) {
  const radio = (value, label) => `
              <label class="share-popover-radio">
                <input type="radio" name="${esc(name)}" value="${esc(value)}" ${value === selectedId ? 'checked' : ''}>
                ${esc(label)}
              </label>`;
  return `<div class="share-popover-section">
          <div class="share-popover-label">${t('sharing.share_to')}</div>
          <div class="share-popover-option-list share-popover-group-list">
            ${(groups || []).map(g => radio(g.id, g.name || '')).join('')}
          </div>
        </div>`;
}

/**
 * Options for a modal group select: "Personal (not shared)" first
 * (sharing.no_group, the one wording every modal uses), then the
 * groups. An unknownId the user no longer belongs to — a batch-import
 * row can carry one — stays as its own selected option rather than
 * silently becoming personal.
 */
export function shareGroupSelectOptionsHtml(groups, { selectedId = '', unknownId = '' } = {}) {
  const list = groups || [];
  let html = `<option value=""${(selectedId || unknownId) ? '' : ' selected'}>${t('sharing.no_group')}</option>`
    + list.map(g => `<option value="${esc(g.id)}"${g.id === selectedId ? ' selected' : ''}>${esc(g.name || '')}</option>`).join('');
  if (unknownId && !list.some(g => g.id === unknownId)) {
    html += `<option value="${esc(unknownId)}" selected>${esc(unknownId)}</option>`;
  }
  return html;
}

/**
 * Fill a modal's Group row — label plus plain select, the habit
 * modal's original shape — or hide it entirely when there are no
 * groups to offer. Callers gate on sharing readiness and pass [] when
 * it isn't ready, so hidden-when-unavailable lives in one place.
 */
export function renderShareGroupSelectRow(rowEl, groups, { id, selectedId = '' } = {}) {
  if (!rowEl) return false;
  if (!(groups || []).length) { rowEl.innerHTML = ''; rowEl.style.display = 'none'; return false; }
  rowEl.innerHTML = `<label>${t('sharing.group')}</label><select id="${esc(id)}">${shareGroupSelectOptionsHtml(groups, { selectedId })}</select>`;
  rowEl.style.display = '';
  return true;
}

/** Open a share-to-group popover near the given button element. */
export function openSharePopover(anchorEl, onShare, opts = {}) {
  anchorEl = anchorEl?._actionsAnchor || anchorEl;
  closeSharePopover();
  if (!state.sharing) return;
  const groups = state.sharing.getAllGroups();
  if (!groups.length) {
    // Show popover with a prompt to create a group
    const popover = document.createElement('div');
    popover.className = 'share-popover';
    popover.id = 'sharePopover';
    popover.style.visibility = 'hidden';
    popover.innerHTML = `
      <div class="share-popover-body">
        <div class="share-popover-section">
          <p class="share-popover-empty-hint">${t('sharing.no_groups_create_hint')}</p>
          <a class="share-popover-create-link" data-action="share-popover-open-sharing">${lucideIcon('settings', 14)} ${t('sharing.open_sharing_settings')}</a>
        </div>
      </div>
    `;
    document.body.appendChild(popover);
    positionSharePopover(popover, anchorEl);
    popover.style.visibility = '';
    setTimeout(() => {
      document.addEventListener('click', _closeSharePopoverOutside, true);
    }, 0);
    return;
  }

  const showAssignees = opts.showAssignees !== false;

  const popover = document.createElement('div');
  popover.className = 'share-popover';
  popover.id = 'sharePopover';
  popover.style.visibility = 'hidden';

  let selectedGroupId = groups[0].id;

  const renderPopover = () => {
    const selectedGroup = groups.find(g => g.id === selectedGroupId) || groups[0];
    const members = visibleMembers(selectedGroup);

    popover.innerHTML = `
      <div class="share-popover-body">
        ${shareGroupOptionsHtml(groups, { selectedId: selectedGroupId })}
        ${showAssignees ? `<div class="share-popover-section">
          <div class="share-popover-label">${t('sharing.assign_to')}</div>
          <div class="share-popover-option-list share-popover-member-list">
            ${members.map(m => `
              <label class="share-popover-check">
                <input type="checkbox" value="${esc(m.member_id)}" checked>
                ${esc(memberLabel(m))}
              </label>
            `).join('')}
          </div>
        </div>` : ''}
      </div>
      <button class="share-popover-submit" data-action="submit-share-popover">${lucideIcon('share', 14)} ${t('sharing.share')}</button>
    `;

    popover.querySelectorAll('input[name="shareGroup"]').forEach(radio => {
      radio.addEventListener('change', () => {
        selectedGroupId = radio.value;
        renderPopover();
      });
    });

    if (popover.isConnected) positionSharePopover(popover, anchorEl);
  };

  renderPopover();

  document.body.appendChild(popover);
  positionSharePopover(popover, anchorEl);
  popover.style.visibility = '';

  popover._onShare = onShare;

  setTimeout(() => {
    document.addEventListener('click', _closeSharePopoverOutside, true);
  }, 0);
}

function _closeSharePopoverOutside(e) {
  const pop = document.getElementById('sharePopover');
  if (pop && !pop.contains(e.target)) closeSharePopover();
}

export function closeSharePopover() {
  const pop = document.getElementById('sharePopover');
  if (pop) pop.remove();
  document.removeEventListener('click', _closeSharePopoverOutside, true);
}

function submitSharePopover() {
  const pop = document.getElementById('sharePopover');
  if (!pop) return;
  const groupId = pop.querySelector('input[name="shareGroup"]:checked')?.value;
  const assignees = [...pop.querySelectorAll('.share-popover-check input:checked')].map(cb => cb.value);
  if (pop._onShare && groupId) {
    pop._onShare(groupId, assignees);
  }
  closeSharePopover();
}

// ── Completion modal ────────────────────────────────────────────

/** Show "who did this?" modal for multi-assignee items. */
export async function showCompletionModal(groupId, itemId, assignees, currentMemberId) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay visible';
  overlay.id = 'sharingCompletionModal';
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });

  overlay.innerHTML = `<div class="modal sharing-completion-modal">
    <h2>${lucideIcon('circle-check', 20)} ${t('sharing.who_did_this')}</h2>
    <div class="sharing-completion-list">
      ${assignees.map(member_id => {
        const member = state.sharing?.getGroup?.(groupId)?.members?.find(m => m.member_id === member_id) || { member_id, display_name: member_id };
        return `
        <label class="share-popover-check">
          <input type="checkbox" value="${esc(member_id)}" ${member_id === currentMemberId ? 'checked' : ''}>
          ${esc(memberLabel(member))}
        </label>`;
      }).join('')}
    </div>
    <div class="modal-actions">
      <button class="modal-cancel" data-action="close-modal" data-modal-id="sharingCompletionModal">${t('common.cancel')}</button>
      <button class="modal-save" data-action="sharing-complete-submit" data-group-id="${esc(groupId)}" data-item-id="${esc(itemId)}">${t('common.done')}</button>
    </div>
  </div>`;

  document.getElementById('app').appendChild(overlay);
}

async function sharingCompleteSubmit(groupId, itemId) {
  const modal = document.getElementById('sharingCompletionModal');
  if (!modal) return;
  const doneBy = [...modal.querySelectorAll('.share-popover-check input:checked')].map(cb => cb.value);
  if (!doneBy.length) return;
  const btn = modal.querySelector('.modal-save');
  setBtnBusy(btn, true);
  try {
    await state.sharing.completeItem(groupId, itemId, doneBy);
    showToast(t('common.done') + '!', 'success');
    modal.remove();
  } catch (e) {
    showToast(e.message, 'error');
    setBtnBusy(btn, false);
  }
}

// ── Expose actions on window (CSP delegation handled in js/delegation.js) ──

window.sharingCreateGroup = sharingCreateGroup;
window.sharingCreateGroupSubmit = sharingCreateGroupSubmit;
window.sharingInvite = sharingInvite;
window.sharingRemoveMember = sharingRemoveMember;
window.sharingUnjoinGroup = sharingUnjoinGroup;
window.sharingEditMyName = sharingEditMyName;
window.sharingRenameGroup = sharingRenameGroup;
window.sharingGroupAvatar = sharingGroupAvatar;
window.sharingGroupAvatarPick = sharingGroupAvatarPick;
window.sharingGroupAvatarRemove = sharingGroupAvatarRemove;
window.sharingGroupAvatarClose = sharingGroupAvatarClose;
window.sharingDeleteGroup = sharingDeleteGroup;
window.sharingCopyCode = sharingCopyCode;
window.sharingCopyMemberCode = sharingCopyMemberCode;
window.sharingCopyCodeValue = sharingCopyCodeValue;
window.sharingOpenJoinCodeModal = sharingOpenJoinCodeModal;
window.sharingJoinCodeSubmit = sharingJoinCodeSubmit;
window.sharingCopyLink = sharingCopyCode;
window.sharingCopyMemberLink = sharingCopyMemberCode;
window.sharingCopyLinkValue = sharingCopyCodeValue;
window.sharingOpenJoinPicker = sharingOpenJoinPicker;
window.submitSharePopover = submitSharePopover;
window.sharePopoverOpenSharing = function() {
  closeSharePopover();
  if (typeof window.switchView === 'function') window.switchView('groups');
  else location.hash = '#groups';
};
window.sharingCompleteSubmit = sharingCompleteSubmit;
