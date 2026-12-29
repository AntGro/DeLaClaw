import { lucideIcon } from './icons.js';
import state from './state.js';
import { esc, showToast, showConfirmAction, fetchAll, interactionInProgress } from './utils.js';
import { createRefreshGate } from './refresh-cooldown.js';
import { t, getLang } from './i18n.js';
import { toDateStr, parseLocalDate, nextBirthdayOccurrence } from './calendar-pure.js';
import { privacyActionBtn, privacyChainForItem, isChainHidden, isMasked, privacyKey, revealPrivacy } from './privacy.js';
import { pickAvatarImage, downscaleAvatarDataUrl, BIRTHDAY_AVATAR_SIZE, birthdayAvatarNeedsDownscale } from './avatar-crop.js';

// ===================================================================
// BIRTHDAYS — DATA & CRUD (no page: birthdays surface on the Calendar page)
// ===================================================================


// No cooldown: the gate holds an external reload (Calendar grid, open
// day panel, Welcome) until the interaction ends, then replays it once.
const refreshBirthdays = createRefreshGate(loadBirthdays, { cooldownMs: 0, held: interactionInProgress });

async function loadBirthdays() {
  if (!state.db.connected) return;
  let data;
  try {
    data = await fetchAll(() => state.db
      .from('birthdays')
      .select('*')
      .order('birthday', { ascending: true }));
  } catch (error) {
    if (error.code === '42P01' || error.message?.includes('does not exist')) return;
    showToast(t('toast.failed_to_load'), 'error');
    return;
  }
  state.allBirthdays = data || [];
  if (state.currentView === 'calendar' && window.renderCalendar) {
    window.renderCalendar();
  }
  // Mirror refreshEvents' events-changed: lets an open day panel refresh
  // on views where the grid isn't re-rendered (Welcome).
  document.dispatchEvent(new CustomEvent('birthdays-changed'));
  // Stored-avatar migration: kicked off after the load has painted,
  // never awaited — the decode must not block rendering (see below).
  void maybeMigrateBirthdayAvatars();
}

// Downscale results by avatar value, for the session: the shrink of
// a given photo runs once, however many rows carry it, and every row
// carrying it reuses the settled result (each row still writes itself
// back, conditionally — see maybeMigrateBirthdayAvatars). A value
// that cannot be shrunk (undecodable here, or still oversized after
// re-encoding) settles as null: attempted once per session per value,
// never once per load, never in a loop. A different value — a fresh
// legacy photo — earns a fresh shrink.
const _birthdayAvatarShrinks = new Map();

function shrinkBirthdayAvatar(avatar) {
  let pending = _birthdayAvatarShrinks.get(avatar);
  if (!pending) {
    pending = (async () => {
      try {
        const smaller = await downscaleAvatarDataUrl(avatar, BIRTHDAY_AVATAR_SIZE);
        return smaller && !birthdayAvatarNeedsDownscale(smaller) ? smaller : null;
      } catch { return null; }
    })();
    _birthdayAvatarShrinks.set(avatar, pending);
  }
  return pending;
}

/** Migration of a legacy birthday avatar. A photo stored under the
 *  old limits (a 384×384 frame, possibly tens of KB of data URL) is
 *  downscaled to the current ones (BIRTHDAY_AVATAR_SIZE) and saved
 *  back through the ordinary row update when birthdays load.
 *  Birthdays are the user's own rows — no sharing, no creator gate.
 *  Best-effort throughout, and never throws: any failure — an
 *  undecodable image, a re-encode still oversized, a failed write —
 *  leaves the stored photo working and surfaces no error. Once
 *  migrated, the stored value satisfies the limits, so the size
 *  check itself retires the migration for that photo.
 *
 *  The write-back never overwrites a photo that changed since the
 *  read: the shrink is async, so the row is re-read live immediately
 *  before the write (a refresh may have replaced state.allBirthdays
 *  wholesale while it ran, and a re-crop lands on the live row), and
 *  the update itself is conditional on the row still holding the
 *  exact value that was shrunk — a change from another tab landing
 *  between the check and the write wins the same way. A conditional
 *  update matching no row is that race lost, not an error, and the
 *  in-memory row is mutated only when the write actually landed. */
async function maybeMigrateBirthdayAvatars() {
  for (const b of state.allBirthdays || []) {
    const avatar = b.avatar_url;
    if (!birthdayAvatarNeedsDownscale(avatar)) continue;
    const smaller = await shrinkBirthdayAvatar(avatar);
    if (!smaller) continue;
    try {
      const live = (state.allBirthdays || []).find(r => r.id === b.id);
      if (!live || live.avatar_url !== avatar) continue; // changed since the read: the newer photo wins
      const { data, error } = await state.db.from('birthdays')
        .update({ avatar_url: smaller }).eq('id', b.id).eq('avatar_url', avatar).select();
      if (error) continue;
      if (Array.isArray(data) && data.length === 0) continue; // changed elsewhere between check and write: keep theirs
      live.avatar_url = smaller;
    } catch { /* best-effort: the stored photo keeps working as-is */ }
  }
}

// ===================================================================
// MODALS — ADD / EDIT
// ===================================================================

function addBirthdayModalHTML() {
  return `<div class="modal">
    <h2>${lucideIcon('cake', 20)} ${t('birthdays.add_birthday')}</h2>
    <div class="birthday-identity">
      <div class="new-birthday-avatar-preview" id="newBirthdayAvatarPreview" data-action="pick-new-birthday-avatar" title="${t('birthdays.upload_photo')}">${lucideIcon('user', 30)}</div>
      <div class="birthday-identity-fields">
        <div class="birthday-name-field">
          <label>${t('common.name')}</label>
          <input type="text" id="newBirthdayName" class="modal-title-input" placeholder="${t('birthdays.name_placeholder')}" maxlength="200"
            data-action="save-new-birthday-on-enter">
        </div>
        <div class="birthday-date-row">
          <label>${t('birthdays.birthday_label')}</label>
          <input type="date" id="newBirthdayDate" class="modal-title-input" data-action="birthday-field" data-prefix="new">
        </div>
      </div>
    </div>
    <div class="birthday-photo-actions" id="newBirthdayPhotoActions" style="display:none">
      <button type="button" class="btn new-birthday-avatar-clear" id="newBirthdayAvatarClear" data-action="clear-new-birthday-avatar">${lucideIcon('x', 14)} ${t('common.remove')}</button>
    </div>
    <div class="modal-live-summary" id="newBirthdaySummary" style="display:none"></div>
    <label>${t('birthdays.note_label')}</label>
    <textarea id="newBirthdayNote" placeholder="${t('birthdays.note_placeholder')}" maxlength="500" rows="3"></textarea>
    <div class="modal-actions">
      <button class="modal-cancel" data-action="close-add-birthday">${t('common.cancel')}</button>
      <button class="modal-save" data-action="save-new-birthday">${t('common.add')}</button>
    </div>
  </div>`;
}

function editBirthdayModalHTML() {
  return `<div class="modal">
    <h2>${lucideIcon('pencil', 20)} ${t('birthdays.edit_birthday')}</h2>
    <input type="hidden" id="editBirthdayId">
    <div class="birthday-identity">
      <div class="new-birthday-avatar-preview" id="editBirthdayAvatarPreview" data-action="edit-birthday-avatar" data-id="" title="${t('birthdays.upload_photo')}"></div>
      <div class="birthday-identity-fields">
        <div class="birthday-name-field">
          <label>${t('common.name')}</label>
          <input type="text" id="editBirthdayName" class="modal-title-input" maxlength="200">
        </div>
        <div class="birthday-date-row">
          <label>${t('birthdays.birthday_label')}</label>
          <input type="date" id="editBirthdayDate" class="modal-title-input" data-action="birthday-field" data-prefix="edit">
        </div>
      </div>
    </div>
    <div class="modal-live-summary" id="editBirthdaySummary" style="display:none"></div>
    <label>${t('birthdays.note_label')}</label>
    <textarea id="editBirthdayNote" maxlength="500" rows="3"></textarea>
    <div class="modal-actions">
      <button class="modal-delete" data-action="delete-birthday" id="editBirthdayDeleteBtn" data-id="">${lucideIcon('trash-2', 14)} ${t('common.delete')}</button>
      <span id="editBirthdayPrivacySlot"></span>
      <button class="modal-cancel" data-action="close-edit-birthday">${t('common.cancel')}</button>
      <button class="modal-save" data-action="save-edit-birthday">${t('common.save')}</button>
    </div>
  </div>`;
}

/**
 * Live summary under the date field: the next occurrence, the age
 * turned, and how far away it is — the same figures the calendar
 * chip shows, visible before saving.
 */
function updateBirthdaySummary(prefix) {
  const el = document.getElementById(`${prefix}BirthdaySummary`);
  if (!el) return;
  const dob = document.getElementById(`${prefix}BirthdayDate`)?.value;
  let html = '';
  if (dob) {
    const now = new Date();
    const today = toDateStr(now.getFullYear(), now.getMonth(), now.getDate());
    const occ = nextBirthdayOccurrence(dob, today);
    if (occ) {
      const fmt = parseLocalDate(occ.date).toLocaleDateString(getLang(), { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
      const days = Math.round((parseLocalDate(occ.date) - parseLocalDate(today)) / 86400000);
      const when = days === 0 ? t('calendar.today') : days === 1 ? t('birthdays.tomorrow') : t('birthdays.in_days', days);
      html = `${esc(fmt)} · ${t('calendar.turns', occ.turningAge)} <span class="modal-summary-local">· ${esc(when)}</span>`;
    }
  }
  el.innerHTML = html;
  el.style.display = html ? '' : 'none';
}

function initBirthdayModals() {
  const app = document.getElementById('app');

  // Add Birthday Modal
  const m1 = document.createElement('div');
  m1.className = 'modal-overlay';
  m1.id = 'addBirthdayModal';
  m1.innerHTML = addBirthdayModalHTML();
  app.appendChild(m1);

  // Edit Birthday Modal
  const m2 = document.createElement('div');
  m2.className = 'modal-overlay';
  m2.id = 'editBirthdayModal';
  m2.dataset.action = 'close-edit-birthday';
  m2.dataset.overlayClose = 'true';
  m2.innerHTML = editBirthdayModalHTML();
  app.appendChild(m2);
}

// ===================================================================
// CRUD OPERATIONS
// ===================================================================

let newBirthdayAvatarDataUrl = null;

function pickNewBirthdayAvatar() {
  pickAvatarImage({
    title: t('birthdays.crop_photo'),
    size: BIRTHDAY_AVATAR_SIZE,
    onSave: (dataUrl) => {
      newBirthdayAvatarDataUrl = dataUrl;
      // Show preview (DOM API — no innerHTML with URL)
      const preview = document.getElementById('newBirthdayAvatarPreview');
      const previewImg = document.createElement('img');
      previewImg.src = dataUrl;
      previewImg.alt = 'avatar';
      preview.replaceChildren(previewImg);
      document.getElementById('newBirthdayPhotoActions').style.display = '';
    },
  });
}

function clearNewBirthdayAvatar() {
  newBirthdayAvatarDataUrl = null;
  const preview = document.getElementById('newBirthdayAvatarPreview');
  preview.innerHTML = lucideIcon('user', 30);
  const actions = document.getElementById('newBirthdayPhotoActions');
  if (actions) actions.style.display = 'none';
}

function openAddBirthdayModal(presetDate) {
  const modal = document.getElementById('addBirthdayModal');
  modal.innerHTML = addBirthdayModalHTML();
  modal.style.setProperty('--cat-color', 'var(--pink)');
  modal.style.setProperty('--cat-on-color', '#fff');
  document.getElementById('newBirthdayName').value = '';
  document.getElementById('newBirthdayDate').value = presetDate || '';
  document.getElementById('newBirthdayNote').value = '';
  clearNewBirthdayAvatar();
  updateBirthdaySummary('new');
  modal.classList.add('visible');
  if (window.setCalendarDayBehind) window.setCalendarDayBehind(true);
  setTimeout(() => document.getElementById('newBirthdayName').focus(), 100);
}

function closeAddBirthdayModal() {
  { const m = document.getElementById('addBirthdayModal'); m?.classList.remove('visible'); if (m) m.innerHTML = ''; } // nothing typed left in hidden DOM; the opener rebuilds it
  if (window.setCalendarDayBehind) window.setCalendarDayBehind(false);
}

async function saveNewBirthday() {
  const name = document.getElementById('newBirthdayName').value.trim();
  const date = document.getElementById('newBirthdayDate').value;
  const note = document.getElementById('newBirthdayNote').value.trim();

  if (!name) { showToast(t('birthdays.enter_name'), 'error'); return; }
  if (!date) { showToast(t('birthdays.enter_date'), 'error'); return; }

  const row = { name, birthday: date };
  if (note) row.note = note;
  if (newBirthdayAvatarDataUrl) row.avatar_url = newBirthdayAvatarDataUrl;

  const { error } = await state.db.from('birthdays').insert(row);
  if (error) { showToast(t('toast.failed_to_add') + ': ' + error.message, 'error'); return; }

  closeAddBirthdayModal();
  showToast(t('birthdays.birthday_added', name), 'success');
  await refreshBirthdays();
}

async function openEditBirthdayModal(id) {
  const b = state.allBirthdays.find(x => x.id === id);
  if (!b) return;
  // Editing reveals for the session (the avatar preview hangs off
  // this modal too); no re-render, so the calendar behind stays
  // masked until something else repaints it.
  if (!await revealPrivacy(privacyKey('birthdays', b.id), { rerender: false, masked: isMasked(privacyChainForItem({ table: 'birthdays', row: b })) })) return;
  const modal = document.getElementById('editBirthdayModal');
  modal.innerHTML = editBirthdayModalHTML();
  modal.style.setProperty('--cat-color', 'var(--pink)');
  modal.style.setProperty('--cat-on-color', '#fff');
  document.getElementById('editBirthdayId').value = id;
  document.getElementById('editBirthdayName').value = b.name;
  document.getElementById('editBirthdayDate').value = b.birthday;
  document.getElementById('editBirthdayNote').value = b.note || '';
  updateBirthdaySummary('edit');
  setEditBirthdayAvatarPreview(b.avatar_url);
  document.getElementById('editBirthdayAvatarPreview').dataset.id = id;
  document.getElementById('editBirthdayDeleteBtn').dataset.id = id;
  renderEditBirthdayPrivacySlot();
  modal.classList.add('visible');
  if (window.setCalendarDayBehind) window.setCalendarDayBehind(true);
  setTimeout(() => document.getElementById('editBirthdayName').focus(), 100);
}

/** The privacy control in the edit modal's action row — a birthday
 *  has no kebab, and calendar rows carry only the eye when masked.
 *  Main.js re-runs this on re-render-all so the icon follows a
 *  change made from this very modal. */
function renderEditBirthdayPrivacySlot() {
  const slot = document.getElementById('editBirthdayPrivacySlot');
  const id = document.getElementById('editBirthdayId')?.value;
  if (!slot || !id) return;
  const b = (state.allBirthdays || []).find(x => x.id === id);
  slot.innerHTML = b ? privacyActionBtn('birthdays', b, 'btn') : '';
}

function setEditBirthdayAvatarPreview(avatarUrl) {
  const preview = document.getElementById('editBirthdayAvatarPreview');
  if (!preview) return;
  preview.replaceChildren();
  if (avatarUrl) {
    const img = document.createElement('img');
    img.src = avatarUrl;
    img.alt = 'avatar';
    preview.appendChild(img);
  } else {
    preview.innerHTML = lucideIcon('user', 30);
  }
}

function closeEditBirthdayModal() {
  { const m = document.getElementById('editBirthdayModal'); m?.classList.remove('visible'); if (m) m.innerHTML = ''; } // no revealed name, note or avatar left in hidden DOM; the opener rebuilds it
  if (window.setCalendarDayBehind) window.setCalendarDayBehind(false);
}

async function saveEditBirthday() {
  const id = document.getElementById('editBirthdayId').value;
  const name = document.getElementById('editBirthdayName').value.trim();
  const date = document.getElementById('editBirthdayDate').value;
  const note = document.getElementById('editBirthdayNote').value.trim();

  if (!name) { showToast(t('birthdays.enter_name'), 'error'); return; }
  if (!date) { showToast(t('birthdays.enter_date'), 'error'); return; }

  const { error } = await state.db.from('birthdays').update({
    name, birthday: date, note: note || null, updated_at: new Date().toISOString()
  }).eq('id', id);
  if (error) { showToast(t('toast.update_failed') + ': ' + error.message, 'error'); return; }

  closeEditBirthdayModal();
  showToast(t('birthdays.birthday_updated'), 'success');
  await refreshBirthdays();
}

async function deleteBirthday(id) {
  const b = state.allBirthdays.find(x => x.id === id);
  if (!b) return;
  showConfirmAction(
    t('birthdays.delete_title'),
    // The edit modal revealed the birthday for the session, but a
    // confirmation shouldn't repeat a name kept off screen.
    t('birthdays.delete_confirm', isChainHidden(privacyChainForItem({ table: 'birthdays', row: b })) ? t('privacy.hidden_item') : b.name),
    async () => {
      const { error } = await state.db.from('birthdays').delete().eq('id', id);
      if (error) { showToast(t('toast.delete_failed'), 'error'); return; }
      closeEditBirthdayModal();
      showToast(t('birthdays.birthday_removed'), 'info');
      await refreshBirthdays();
    }
  );
}

// ===================================================================
// AVATAR — Upload / View / Delete
// ===================================================================

function handleAvatarClick(id) {
  const b = state.allBirthdays.find(x => x.id === id);
  if (!b) return;
  showAvatarPreview(id, b.avatar_url, b.name);
}

function pickAvatarFile(id) {
  pickAvatarImage({
    title: t('birthdays.crop_photo'),
    size: BIRTHDAY_AVATAR_SIZE,
    onSave: async (dataUrl) => {
      try {
        const { error } = await state.db.from('birthdays').update({ avatar_url: dataUrl }).eq('id', id);
        if (error) throw new Error(t('toast.failed_to_save'));
        const b = state.allBirthdays.find(x => x.id === id);
        if (b) b.avatar_url = dataUrl;
        setEditBirthdayAvatarPreview(dataUrl);
        // Update the preview overlay if still open
        const previewOverlay = document.getElementById('avatarPreviewOverlay');
        if (previewOverlay) {
          const frame = previewOverlay.querySelector('.avatar-preview-frame');
          if (frame) frame.innerHTML = `<img src="${esc(dataUrl)}" alt="" class="avatar-preview-img">`;
          // Show remove button if it wasn't there (was placeholder before)
          const actions = previewOverlay.querySelector('.avatar-preview-actions');
          if (actions && !actions.querySelector('.avatar-remove-btn')) {
            actions.insertAdjacentHTML('beforeend',
              `<button class="avatar-action-btn avatar-remove-btn" data-action="remove-avatar" data-id="${esc(id)}" title="${t('birthdays.remove_photo')}">${lucideIcon('trash-2', 18)}</button>`);
          }
        }
        if (window.renderCalendar) window.renderCalendar();
        showToast(t('birthdays.photo_updated'), 'success');
      } catch (e) {
        // The crop helper toasts the message and keeps the crop open
        // for a retry — the failed-save behaviour this flow had.
        throw new Error(t('toast.failed_to_save'));
      }
    },
  });
}

function showAvatarPreview(id, url, name) {
  let overlay = document.getElementById('avatarPreviewOverlay');
  if (overlay) overlay.remove();
  overlay = document.createElement('div');
  overlay.id = 'avatarPreviewOverlay';
  overlay.className = 'modal-overlay';
  const initial = (name || '?').charAt(0).toUpperCase();
  const hasPhoto = !!url;
  const previewContent = hasPhoto
    ? `<div class="avatar-preview-frame"><img src="${esc(url)}" alt="${esc(name)}" class="avatar-preview-img"></div>`
    : `<div class="avatar-preview-frame"><div class="avatar-preview-placeholder">${initial}</div></div>`;
  const removeBtn = hasPhoto
    ? `<button class="avatar-action-btn avatar-remove-btn" data-action="remove-avatar" data-id="${esc(id)}" title="${t('birthdays.remove_photo')}">${lucideIcon('trash-2', 18)}</button>`
    : '';
  overlay.innerHTML = `<div class="modal avatar-preview-modal">
    <h2>${esc(name)}</h2>
    ${previewContent}
    <div class="avatar-preview-actions">
      <button class="avatar-action-btn" data-action="pick-avatar-file" data-id="${esc(id)}" title="${hasPhoto ? t('birthdays.change_photo') : t('birthdays.upload_photo')}">${lucideIcon('upload', 18)}</button>
      ${removeBtn}
    </div>
    <div class="modal-actions">
      <button class="modal-cancel" data-action="close-avatar-preview">${t('common.close')}</button>
    </div>
  </div>`;
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  document.getElementById('app').appendChild(overlay);
  overlay.style.display = 'flex';
}

async function removeAvatar(id) {
  const { error } = await state.db.from('birthdays').update({ avatar_url: null }).eq('id', id);
  if (error) { showToast(t('toast.failed_to_save'), 'error'); return; }
  const b = state.allBirthdays.find(x => x.id === id);
  if (b) b.avatar_url = null;
  const overlay = document.getElementById('avatarPreviewOverlay');
  if (overlay) overlay.remove();
  setEditBirthdayAvatarPreview(null);
  if (window.renderCalendar) window.renderCalendar();
  showToast(t('birthdays.photo_removed'), 'success');
}

export { refreshBirthdays, initBirthdayModals, renderEditBirthdayPrivacySlot };

// Window bindings for inline onclick handlers
window.openAddBirthdayModal = openAddBirthdayModal;
window.updateBirthdaySummary = updateBirthdaySummary;
window.closeAddBirthdayModal = closeAddBirthdayModal;
window.saveNewBirthday = saveNewBirthday;
window.openEditBirthdayModal = openEditBirthdayModal;
window.closeEditBirthdayModal = closeEditBirthdayModal;
window.saveEditBirthday = saveEditBirthday;
window.deleteBirthday = deleteBirthday;
window.handleAvatarClick = handleAvatarClick;
window.pickAvatarFile = pickAvatarFile;
window.closeAvatarPreviewModal = function() {
  const overlay = document.getElementById('avatarPreviewOverlay');
  if (overlay) overlay.remove();
};
window.removeAvatar = removeAvatar;
window.pickNewBirthdayAvatar = pickNewBirthdayAvatar;
window.clearNewBirthdayAvatar = clearNewBirthdayAvatar;
