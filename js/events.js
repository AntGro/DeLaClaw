import { lucideIcon } from './icons.js';
import state from './state.js';
import { esc, showToast, showConfirmAction, fetchAll, interactionInProgress } from './utils.js';
import { createRefreshGate } from './refresh-cooldown.js';
import { t, getLang } from './i18n.js';
import { wallTimeToInstant, instantToDateStr, instantToTimeStr, localTimeZone, toDateStr, parseLocalDate, gmtOffsetLabel, timedEventEndAfterStartTimeChange, timedEventEndDateAfterStartDateChange, allDayEventEndAfterStartChange } from './calendar-pure.js';
import { openSharePopover, renderShareGroupSelectRow } from './sharing-ui.js';
import { privacyActionBtn, privacyChainForItem, isChainHidden, isMasked, privacyKey, revealPrivacy } from './privacy.js';
import { deferredOwnShareKeys, repairDuplicateSharedPointers, sharedPointerKey } from './shared-pointers.js';
import { normalizeAttachments, serializeAttachments, ownAttachmentFiles, myAttachmentUploaderId, trashOwnItemAttachments, shareAttachmentsWithGroup, rollbackAttachmentGrants, attachmentsHtml, createAttachmentQueue } from './attachments.js';

// ===================================================================
// EVENTS — user calendar events (no page: events live on the Calendar)
// ===================================================================
// Timed events store absolute instants (start_ts / end_ts, UTC ISO)
// plus the IANA timezone they were entered in (timezone); rendering
// converts to the viewer's timezone (calendar-pure eventSpan /
// eventDatesInRange). Full-day events store an inclusive date range
// (start_date..end_date) and never convert. Shared events follow the
// TODO pattern: a minimal local pointer row (shared_id /
// shared_group_id) whose fields are enriched from the group payload
// (events.json) at load; edits/deletes of shared rows go through the
// sharing adapter, never the local row's payload fields.

const _pendingShare = new Set();
const _myCreatedSharedEventIds = new Set();

function isMySharedEvent(ev) {
  return !!ev?.shared_id && _myCreatedSharedEventIds.has(ev.shared_id);
}

// No cooldown: the gate holds an external reload (which repaints the
// Calendar grid, an open day panel and Welcome) until the interaction
// under the user's hands ends, then replays it once.
const refreshEvents = createRefreshGate(loadEvents, { cooldownMs: 0, held: interactionInProgress });

async function loadEvents() {
  if (!state.db.connected) return;
  let data;
  try {
    data = await fetchAll(() => state.db.from('events').select('*').order('created_at', { ascending: true }));
  } catch (error) {
    if (error.code === '42P01' || error.message?.includes('does not exist')) return;
    showToast(t('toast.failed_to_load'), 'error');
    return;
  }
  let rows = data || [];
  for (const ev of rows) ev.attachments = normalizeAttachments(ev.attachments);

  // Enrich shared pointers with live payload data (TODO pattern).
  if (state.sharing) {
    const sharedItems = state.sharing.getAllSharedItems().filter(i => i.item_type === 'event');
    const sharedById = new Map(sharedItems.map(i => [i.id, i]));
    const groupIds = new Set();
    for (const ev of rows) {
      if (!ev.shared_id) continue;
      const sh = sharedById.get(ev.shared_id);
      if (sh) {
        applyPayload(ev, sh.payload || {});
        ev.attachments = normalizeAttachments(sh.payload?.attachments);
        ev._shared = sh;
        if (ev.shared_group_id) groupIds.add(ev.shared_group_id);
      }
    }
    _myCreatedSharedEventIds.clear();
    if (typeof state.sharing.getCurrentMember === 'function') {
      const gidArr = [...groupIds];
      const members = await Promise.all(gidArr.map(gid => Promise.resolve(state.sharing.getCurrentMember(gid))));
      const memberIdPerGroup = new Map();
      gidArr.forEach((gid, i) => { if (members[i]?.member_id) memberIdPerGroup.set(gid, members[i].member_id); });
      for (const ev of rows) {
        if (!ev._shared || !ev.shared_group_id) continue;
        const myId = memberIdPerGroup.get(ev.shared_group_id);
        if (myId && ev._shared.created_by === myId) _myCreatedSharedEventIds.add(ev.shared_id);
      }
    }
    // Drop pointers whose shared payload could not be resolved.
    rows = rows.filter(ev => !ev.shared_id || ev._shared);
  }

  state.allEvents = rows;
  if (state.currentView === 'calendar' && window.renderCalendar) {
    window.renderCalendar();
  }
  // Notify views that show events (Welcome listens; same pattern as
  // todos-changed / habits-changed). Fires on every refresh, including
  // init and background sync — listeners guard on their own view.
  document.dispatchEvent(new CustomEvent('events-changed'));
}

function applyPayload(ev, p) {
  ev.title = p.title || '';
  ev.note = p.note || null;
  ev.all_day = p.all_day ? 1 : 0;
  ev.start_ts = p.start_ts || null;
  ev.end_ts = p.end_ts || null;
  ev.start_date = p.start_date || null;
  ev.end_date = p.end_date || null;
  ev.timezone = p.timezone || null;
}

// Privacy never enters the payload: the flag lives on the personal
// row (the pointer, when shared), so other members can't tell it
// exists. applyPayload likewise never reads it back.
function eventPayload(ev) {
  return {
    title: ev.title || '',
    note: ev.note || null,
    all_day: !!ev.all_day,
    start_ts: ev.start_ts || null,
    end_ts: ev.end_ts || null,
    start_date: ev.start_date || null,
    end_date: ev.end_date || null,
    timezone: ev.timezone || null,
    // The records travel in the payload (a real array, like TODOs) — so
    // share, unshare, copy and the edit merge all carry them, and a
    // shared edit never wipes them (v2.32.194 lesson, TODO-shaped).
    attachments: normalizeAttachments(ev.attachments),
  };
}

// ===================================================================
// MODALS — ADD / EDIT (one field builder, two prefixes: new / edit)
// ===================================================================

// Curated shortlist shown as its own group; the full IANA list follows.
// Options carry the zone's GMT offset ON THE EVENT'S DATE (DST-aware).
const COMMON_TIMEZONES = ['UTC', 'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'Europe/Madrid',
  'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
  'Asia/Dubai', 'Asia/Kolkata', 'Asia/Singapore', 'Asia/Tokyo', 'Australia/Sydney'];
const _tzOptionsCache = new Map();

function timezoneOptionsHTML(selected, dateStr) {
  const sel = selected || localTimeZone();
  const key = `${dateStr || ''}|${sel}`;
  const cached = _tzOptionsCache.get(key);
  if (cached) return cached;
  let zones = [];
  try { zones = Intl.supportedValuesOf('timeZone'); } catch { zones = []; }
  if (!zones.length) zones = [...COMMON_TIMEZONES];
  const local = localTimeZone();
  const label = (tz) => {
    const off = gmtOffsetLabel(tz, dateStr);
    return `${tz.replace(/_/g, ' ')}${off ? ` · ${off}` : ''}`;
  };
  const opt = (tz) => `<option value="${esc(tz)}"${tz === sel ? ' selected' : ''}>${esc(label(tz))}</option>`;
  // The selected zone and the device zone are pinned above the groups so
  // the common cases never need a scroll through ~400 entries.
  const pinned = [...new Set([sel, local])];
  const common = COMMON_TIMEZONES.filter(tz => !pinned.includes(tz) && zones.includes(tz));
  const rest = zones.filter(tz => !pinned.includes(tz));
  let html = pinned.map(opt).join('');
  if (common.length) html += `<optgroup label="${esc(t('events.tz_common'))}">${common.map(opt).join('')}</optgroup>`;
  html += `<optgroup label="${esc(t('events.tz_all'))}">${rest.map(opt).join('')}</optgroup>`;
  if (_tzOptionsCache.size > 8) _tzOptionsCache.clear();
  _tzOptionsCache.set(key, html);
  return html;
}

function eventFieldsHTML(p) {
  return `
    <label>${t('events.title_label')}</label>
    <input type="text" id="${p}EventTitle" class="modal-title-input" placeholder="${t('events.title_placeholder')}" maxlength="200"
      data-action="save-${p}-event-on-enter">
    <div class="event-mode" role="group" aria-label="${t('events.all_day')}">
      <button type="button" data-action="event-set-mode" data-prefix="${p}" data-mode="timed">${lucideIcon('clock', 14)}<span>${t('events.timed')}</span></button>
      <button type="button" data-action="event-set-mode" data-prefix="${p}" data-mode="allday">${lucideIcon('calendar-days', 14)}<span>${t('events.all_day')}</span></button>
    </div>
    <input type="checkbox" id="${p}EventAllDay" class="event-allday-state" tabindex="-1">
    <div class="event-schedule-stack">
      <div id="${p}EventTimeRow" class="event-schedule-layer">
        <div class="event-time-grid">
          <div class="event-datetime">
            <label>${t('events.start_label')}</label>
            <input type="date" id="${p}EventDate" data-action="event-field" data-prefix="${p}">
            <input type="time" id="${p}EventStartTime" value="09:00" data-action="event-field" data-prefix="${p}">
          </div>
          <span class="event-time-arrow">${lucideIcon('arrow-right', 15)}</span>
          <div class="event-datetime">
            <label>${t('events.end_label')}</label>
            <input type="date" id="${p}EventTimedEndDate" data-action="event-field" data-prefix="${p}">
            <input type="time" id="${p}EventEndTime" value="10:00" data-action="event-field" data-prefix="${p}">
          </div>
        </div>
        <label>${t('events.timezone_label')}</label>
        <select id="${p}EventTimezone" data-action="event-field" data-prefix="${p}"></select>
      </div>
      <div id="${p}EventEndDateRow" class="event-schedule-layer layer-off" inert>
        <div class="event-time-grid">
          <div class="event-datetime">
            <label>${t('events.start_label')}</label>
            <input type="date" id="${p}EventAllDayDate" data-action="event-field" data-prefix="${p}">
          </div>
          <span class="event-time-arrow">${lucideIcon('arrow-right', 15)}</span>
          <div class="event-datetime">
            <label>${t('events.end_date_label')}</label>
            <input type="date" id="${p}EventEndDate" data-action="event-field" data-prefix="${p}">
          </div>
        </div>
      </div>
    </div>
    <div class="modal-live-summary" id="${p}EventSummary" style="display:none"></div>
    <label>${t('events.note_label')}</label>
    <textarea id="${p}EventNote" placeholder="${t('events.note_placeholder')}" maxlength="1000" rows="3"></textarea>`;
}

function addEventModalHTML() {
  return `<div class="modal">
    <h2>${lucideIcon('calendar-plus', 20)} ${t('events.add_event')}</h2>
    ${eventFieldsHTML('new')}
    <div id="newEventShareRow" style="display:none"></div>
    <div class="modal-actions">
      <button class="modal-cancel" data-action="close-add-event">${t('common.cancel')}</button>
      <button class="modal-save" data-action="save-new-event">${t('common.add')}</button>
    </div>
  </div>`;
}

function editEventModalHTML() {
  return `<div class="modal">
    <h2>${lucideIcon('pencil', 20)} ${t('events.edit_event')}</h2>
    <input type="hidden" id="editEventId">
    ${eventFieldsHTML('edit')}
    <div class="event-attachments" id="editEventAttachments"></div>
    <div class="modal-actions">
      <button class="modal-delete" data-action="delete-event" id="editEventDeleteBtn" data-id="" title="${t('common.delete')}" aria-label="${t('common.delete')}">${lucideIcon('trash-2', 15)}</button>
      <span id="editEventShareSlot"></span>
      <span id="editEventPrivacySlot"></span>
      <button class="modal-cancel" data-action="close-edit-event">${t('common.cancel')}</button>
      <button class="modal-save" data-action="save-edit-event">${t('common.save')}</button>
    </div>
  </div>`;
}

function initEventModals() {
  const app = document.getElementById('app');
  const m1 = document.createElement('div');
  m1.className = 'modal-overlay';
  m1.id = 'addEventModal';
  m1.innerHTML = addEventModalHTML();
  app.appendChild(m1);

  const m2 = document.createElement('div');
  m2.className = 'modal-overlay';
  m2.id = 'editEventModal';
  m2.dataset.action = 'close-edit-event';
  m2.dataset.overlayClose = 'true';
  m2.innerHTML = editEventModalHTML();
  app.appendChild(m2);
}

// ===================================================================
// MODAL OPEN / CLOSE + FIELD PLUMBING
// ===================================================================

function toggleEventAllDay(prefix, checked) {
  // The two schedule layers share one grid cell (the stack always takes
  // the taller timed layer's height), so the modal height is identical
  // in Timed and All day modes — visibility swaps, layout never moves.
  const timeRow = document.getElementById(`${prefix}EventTimeRow`);
  const endRow = document.getElementById(`${prefix}EventEndDateRow`);
  if (timeRow) { timeRow.classList.toggle('layer-off', checked); timeRow.inert = checked; }
  if (endRow) { endRow.classList.toggle('layer-off', !checked); endRow.inert = !checked; }
  document.querySelectorAll(`[data-action="event-set-mode"][data-prefix="${prefix}"]`)
    .forEach(b => b.classList.toggle('active', (b.dataset.mode === 'allday') === !!checked));
}

function setEventMode(prefix, mode) {
  const cb = document.getElementById(`${prefix}EventAllDay`);
  if (!cb) return;
  const allDay = mode === 'allday';
  if (cb.checked !== allDay) {
    // Each layer carries its own dates, so a mode switch hands the
    // current range over instead of resurrecting whatever the other
    // layer last held. An overnight timed event becomes a two-day
    // all-day one; coming back, an end that isn't after the start
    // (same day, end time behind) moves to start + 1 hour.
    const g = (id) => document.getElementById(`${prefix}Event${id}`);
    if (allDay) {
      g('AllDayDate').value = g('Date').value;
      g('EndDate').value = allDayEventEndAfterStartChange(g('Date').value, g('TimedEndDate').value || g('Date').value);
    } else {
      g('Date').value = g('AllDayDate').value;
      g('Date').dataset.prev = g('Date').value;
      g('TimedEndDate').value = g('EndDate').value || g('AllDayDate').value;
      const next = timedEventEndAfterStartTimeChange({
        startDate: g('Date').value, startTime: g('StartTime').value,
        endDate: g('TimedEndDate').value, endTime: g('EndTime').value,
        timeZone: g('Timezone')?.value || localTimeZone(),
      });
      g('TimedEndDate').value = next.endDate;
      g('EndTime').value = next.endTime;
    }
  }
  cb.checked = allDay;
  toggleEventAllDay(prefix, cb.checked);
  updateEventSummary(prefix);
}

/**
 * Live one-line summary of what will be created: the day and times as
 * entered, plus — when the event's timezone differs from the device's —
 * the converted local times. This is the instant model made visible
 * before saving. Also keeps the timezone options' GMT offsets in sync
 * with the chosen date (they shift with DST).
 */
function updateEventSummary(prefix, changedEl) {
  const el = document.getElementById(`${prefix}EventSummary`);
  if (!el) return;
  const g = (id) => document.getElementById(`${prefix}Event${id}`);
  // The end follows a start change, before the summary is built, so
  // the summary never prints an inverted range from a start edit.
  // Only the start fields trigger this: someone editing the end
  // itself isn't fought, and a still-valid duration keeps its end.
  // A start-time move that invalidates the end sets it an instant
  // hour later (midnight and DST handled in calendar-pure); a
  // start-date move shifts the end date by the same days, so the
  // duration survives. The previous start date rides in dataset.prev
  // because input and change both fire for one edit — the second
  // call sees a zero delta and does nothing.
  if (changedEl?.id === `${prefix}EventStartTime`) {
    const next = timedEventEndAfterStartTimeChange({
      startDate: g('Date').value, startTime: g('StartTime').value,
      endDate: g('TimedEndDate').value, endTime: g('EndTime').value,
      timeZone: g('Timezone')?.value || localTimeZone(),
    });
    g('TimedEndDate').value = next.endDate;
    g('EndTime').value = next.endTime;
  } else if (changedEl?.id === `${prefix}EventDate`) {
    const dateEl = g('Date');
    if (dateEl.value) {
      g('TimedEndDate').value = timedEventEndDateAfterStartDateChange(dateEl.dataset.prev, dateEl.value, g('TimedEndDate').value || dateEl.value);
      dateEl.dataset.prev = dateEl.value;
    }
  } else if (changedEl?.id === `${prefix}EventAllDayDate`) {
    if (g('AllDayDate').value && g('EndDate').value) g('EndDate').value = allDayEventEndAfterStartChange(g('AllDayDate').value, g('EndDate').value);
  }
  const allDay = g('AllDay')?.checked;
  const date = (allDay ? g('AllDayDate') : g('Date'))?.value;
  const sel = g('Timezone');
  if (sel && g('Date')?.value) {
    const cur = sel.value || localTimeZone();
    const fresh = timezoneOptionsHTML(cur, g('Date').value);
    if (sel.innerHTML !== fresh) { sel.innerHTML = fresh; sel.value = cur; }
  }
  let html = '';
  if (date) {
    const fmtDay = (ds) => parseLocalDate(ds).toLocaleDateString(getLang(), { weekday: 'short', day: 'numeric', month: 'short' });
    if (allDay) {
      const end = g('EndDate')?.value || date;
      html = end > date
        ? `${esc(fmtDay(date))} → ${esc(fmtDay(end))} · ${t('events.all_day')} · ${t('events.days_n', Math.round((parseLocalDate(end) - parseLocalDate(date)) / 86400000) + 1)}`
        : `${esc(fmtDay(date))} · ${t('events.all_day')}`;
    } else {
      const tz = sel?.value || localTimeZone();
      const st = g('StartTime')?.value;
      const et = g('EndTime')?.value;
      const endDate = g('TimedEndDate')?.value || date;
      if (st && et) {
        const city = (z) => z.split('/').pop().replace(/_/g, ' ');
        // Both days named whenever the event crosses one — "22:00 –
        // 02:00" under a single date would be a lie by omission.
        const range = (d1, t1, d2, t2) => d1 === d2
          ? `${fmtDay(d1)} · ${t1} – ${t2}`
          : `${fmtDay(d1)} ${t1} → ${fmtDay(d2)} ${t2}`;
        html = `${esc(range(date, st, endDate, et))} ${esc(city(tz))}`;
        const local = localTimeZone();
        if (tz !== local) {
          const sI = wallTimeToInstant(date, st, tz);
          const eI = wallTimeToInstant(endDate, et, tz);
          if (sI && eI) {
            const ld1 = instantToDateStr(sI, local), ld2 = instantToDateStr(eI, local);
            const lt1 = instantToTimeStr(sI, local), lt2 = instantToTimeStr(eI, local);
            // The local days appear when they differ from each other
            // or from the event's own start day; a same-day local
            // reading of a same-day event stays times only.
            const localText = (ld1 === ld2 && ld1 === date) ? `${lt1} – ${lt2}` : range(ld1, lt1, ld2, lt2);
            html += ` <span class="modal-summary-local">→ ${esc(localText)} ${esc(city(local))}</span>`;
          }
        }
      }
    }
  }
  el.innerHTML = html;
  el.style.display = html ? '' : 'none';
}

function fillEventForm(prefix, ev, presetDate) {
  const g = (id) => document.getElementById(`${prefix}Event${id}`);
  const tzSel = g('Timezone');
  const tz = ev?.timezone || localTimeZone();
  const dateForTz = ev?.all_day ? (ev.start_date || presetDate) : (ev?.start_ts ? instantToDateStr(ev.start_ts, tz) : presetDate);
  if (tzSel) tzSel.innerHTML = timezoneOptionsHTML(tz, dateForTz);
  g('Title').value = ev?.title || '';
  g('Note').value = ev?.note || '';
  const allDay = !!ev?.all_day;
  g('AllDay').checked = allDay;
  // Both layers get a coherent range even though only one shows: a
  // mode switch hands the visible range over anyway, and this keeps
  // the hidden layer from ever holding a stale preset.
  if (allDay) {
    g('AllDayDate').value = ev.start_date || presetDate || '';
    g('EndDate').value = ev.end_date || ev.start_date || presetDate || '';
    g('Date').value = g('AllDayDate').value;
    g('TimedEndDate').value = g('EndDate').value;
  } else if (ev?.start_ts) {
    // Edit in the event's own timezone: the wall dates and times the
    // user set, overnight end date included, not the viewer's days.
    g('Date').value = instantToDateStr(ev.start_ts, tz);
    g('StartTime').value = instantToTimeStr(ev.start_ts, tz) || '09:00';
    g('TimedEndDate').value = instantToDateStr(ev.end_ts, tz) || g('Date').value;
    g('EndTime').value = instantToTimeStr(ev.end_ts, tz) || '10:00';
    g('AllDayDate').value = g('Date').value;
    g('EndDate').value = g('TimedEndDate').value;
  } else {
    g('Date').value = presetDate || '';
    g('TimedEndDate').value = presetDate || '';
    g('AllDayDate').value = presetDate || '';
    g('EndDate').value = presetDate || '';
  }
  g('Date').dataset.prev = g('Date').value;
  toggleEventAllDay(prefix, allDay);
  if (tzSel) tzSel.value = tz;
  updateEventSummary(prefix);
}

/** Read a form into event fields, or null (a toast explains why). */
function readEventForm(prefix) {
  const g = (id) => document.getElementById(`${prefix}Event${id}`);
  const title = g('Title').value.trim();
  const note = g('Note').value.trim();
  const allDay = g('AllDay').checked;
  const date = (allDay ? g('AllDayDate') : g('Date')).value;
  if (!title) { showToast(t('events.enter_title'), 'error'); return null; }
  if (!date) { showToast(t('events.enter_date'), 'error'); return null; }
  if (allDay) {
    const endDate = g('EndDate').value || date;
    if (endDate < date) { showToast(t('events.end_before_start'), 'error'); return null; }
    return { title, note: note || null, all_day: 1, start_date: date, end_date: endDate, start_ts: null, end_ts: null, timezone: null };
  }
  const endDate = g('TimedEndDate').value || date;
  const startTime = g('StartTime').value;
  const endTime = g('EndTime').value;
  const tz = g('Timezone').value || localTimeZone();
  if (!startTime || !endTime) { showToast(t('events.enter_times'), 'error'); return null; }
  const start_ts = wallTimeToInstant(date, startTime, tz);
  const end_ts = wallTimeToInstant(endDate, endTime, tz);
  if (!start_ts || !end_ts || end_ts <= start_ts) { showToast(t('events.end_after_start'), 'error'); return null; }
  return { title, note: note || null, all_day: 0, start_ts, end_ts, start_date: null, end_date: null, timezone: tz };
}

function openAddEventModal(presetDate) {
  const modal = document.getElementById('addEventModal');
  modal.innerHTML = addEventModalHTML();
  modal.style.setProperty('--cat-color', 'var(--event-color)');
  modal.style.setProperty('--cat-on-color', '#fff');
  // Share-at-creation: only when sharing is up and the user belongs to
  // at least one group — otherwise the row stays hidden entirely.
  // isReady exists only on the Drive adapter (the demo stub and the
  // read-only cache don't implement it), hence the optional call, the
  // same gate the TODO and habit flows use. This once read a
  // `sharing.initialized` property nothing ever set, which kept the
  // row hidden for everyone, always.
  const shareRow = document.getElementById('newEventShareRow');
  const groups = (state.sharing?.isReady?.() === true) ? state.sharing.getAllGroups() : [];
  renderShareGroupSelectRow(shareRow, groups, { id: 'newEventGroup' });
  const now = new Date();
  fillEventForm('new', null, presetDate || toDateStr(now.getFullYear(), now.getMonth(), now.getDate()));
  modal.classList.add('visible');
  if (window.setCalendarDayBehind) window.setCalendarDayBehind(true);
  setTimeout(() => document.getElementById('newEventTitle').focus(), 100);
}

function closeAddEventModal() {
  { const m = document.getElementById('addEventModal'); m?.classList.remove('visible'); if (m) m.innerHTML = ''; } // nothing typed left in hidden DOM; the opener rebuilds it
  if (window.setCalendarDayBehind) window.setCalendarDayBehind(false);
}

async function openEditEventModal(id) {
  const ev = (state.allEvents || []).find(x => x.id === id);
  if (!ev) return;
  // Editing is an explicit ask to see the event, so it reveals for
  // the session. No re-render: the surfaces behind the modal stay
  // masked until something else repaints them, which is the safer
  // of the two readings.
  if (!await revealPrivacy(privacyKey('events', ev.id), { rerender: false, masked: isMasked(privacyChainForItem({ table: 'events', row: ev })) })) return;
  const modal = document.getElementById('editEventModal');
  modal.innerHTML = editEventModalHTML();
  modal.style.setProperty('--cat-color', 'var(--event-color)');
  modal.style.setProperty('--cat-on-color', '#fff');
  document.getElementById('editEventId').value = id;
  fillEventForm('edit', ev, null);
  document.getElementById('editEventDeleteBtn').dataset.id = id;
  renderEditEventShareSlot(ev);
  renderEditEventPrivacySlot();
  renderEditEventAttachments();
  modal.classList.add('visible');
  if (window.setCalendarDayBehind) window.setCalendarDayBehind(true);
  setTimeout(() => document.getElementById('editEventTitle').focus(), 100);
}

// Share / unshare / copy, by who created the shared item — one
// builder for the edit modal's action row and the calendar day rows.
function eventShareActionBtn(ev, { cls = '', size = 16 } = {}) {
  if (!state.sharing) return '';
  const btn = (action, icon, key) => `<button class="${cls}" data-action="${action}" data-id="${esc(ev.id)}" title="${t(key)}" aria-label="${t(key)}">${lucideIcon(icon, size)}</button>`;
  if (!ev.shared_id) return btn('share-event', 'share', 'sharing.share');
  if (isMySharedEvent(ev)) return btn('unshare-event', 'share-off', 'sharing.unshare');
  return btn('copy-event-to-personal', 'copy', 'sharing.copy_to_personal');
}

function renderEditEventShareSlot(ev) {
  const slot = document.getElementById('editEventShareSlot');
  if (!slot) return;
  slot.innerHTML = eventShareActionBtn(ev, { cls: 'btn', size: 15 });
}

/** The privacy control in the edit modal's action row — the day
 *  rows carry the same button in their hover cluster.
 *  Exported through main.js's re-render-all so the icon follows a
 *  change made from this very modal. */
function renderEditEventPrivacySlot() {
  const slot = document.getElementById('editEventPrivacySlot');
  const id = document.getElementById('editEventId')?.value;
  if (!slot || !id) return;
  const ev = (state.allEvents || []).find(x => x.id === id);
  slot.innerHTML = ev ? privacyActionBtn('events', ev, 'btn') : '';
}

function closeEditEventModal() {
  { const m = document.getElementById('editEventModal'); m?.classList.remove('visible'); if (m) m.innerHTML = ''; } // no revealed title, note or attachment name left in hidden DOM; the opener rebuilds it
  if (window.setCalendarDayBehind) window.setCalendarDayBehind(false);
}

/** Render the paperclip + chips inside the open edit modal. */
function renderEditEventAttachments() {
  const slot = document.getElementById('editEventAttachments');
  if (!slot) return;
  const id = document.getElementById('editEventId')?.value;
  const ev = (state.allEvents || []).find(x => x.id === id);
  if (!ev) { slot.innerHTML = ''; return; }
  // Drive-only, like the TODO paperclip: the upload needs the Drive
  // adapter, absent in Demo/Local.
  const canAttach = typeof state.driveAdapter?.uploadAttachment === 'function';
  slot.innerHTML = `${canAttach ? `<button class="btn" data-action="attach-to-event" data-id="${esc(ev.id)}" title="${t('events.attach_file')}" aria-label="${t('events.attach_file')}">${lucideIcon('paperclip', 15)}<span>${t('events.attach_file')}</span></button>` : ''}${attachmentsHtml(ev, { pending: eventAttachments.pendingFor(ev.id), actions: { remove: 'remove-event-attachment', cancel: 'cancel-event-attachment', retry: 'retry-event-attachment' }, i18nPrefix: 'events' })}`;
}

/** The queue's render: the modal section, plus the calendar behind it so
 * the day panel's read-only chips update without waiting for a save. */
function renderEventAttachments() {
  renderEditEventAttachments();
  window.refreshCalendarSurfaces?.(); // grid and/or the open day panel, Welcome included
}

// ===================================================================
// CRUD
// ===================================================================

async function saveNewEvent() {
  const fields = readEventForm('new');
  if (!fields) return;
  const shareRow = document.getElementById('newEventShareRow');
  const groupId = (shareRow && shareRow.style.display !== 'none')
    ? (document.getElementById('newEventGroup')?.value || '') : '';
  const wantShare = !!(groupId && state.sharing);
  // With a group chosen, the id is fixed client-side so the row can be
  // converted to a shared pointer immediately after the insert.
  const row = wantShare ? { id: crypto.randomUUID(), ...fields } : fields;
  const { error } = await state.db.from('events').insert(row);
  if (error) { showToast(t('toast.failed_to_add') + ': ' + error.message, 'error'); return; }
  closeAddEventModal();
  showToast(t('events.event_added', fields.title), 'success');
  await refreshEvents();
  if (wantShare) {
    convertEventToShared(row, groupId, { failurePrefix: t('events.share_failed_personal') }).then(async (ok) => {
      if (ok) showToast(t('sharing.shared') + '!', 'success');
      await refreshEvents();
      pokeCalendarSync();
    }).catch(async (e) => { showToast(`${t('events.share_failed_personal')} (${e.message})`, 'error'); await refreshEvents(); });
  } else {
    pokeCalendarSync();
  }
}

async function saveEditEvent() {
  const id = document.getElementById('editEventId').value;
  const ev = (state.allEvents || []).find(x => x.id === id);
  if (!ev) return;
  const fields = readEventForm('edit');
  if (!fields) return;
  if (ev.shared_id && ev.shared_group_id) {
    // Shared: the payload is canonical — update it via the adapter, merging
    // onto the LIVE payload (v2.32.194 pattern): building from eventPayload
    // alone would write the row's possibly stale fields over a concurrent
    // change, including attachments added by another member.
    try {
      await state.sharing.updateItem(ev.shared_group_id, ev.shared_id, { payload: sharedEventPayload(ev, { ...fields, all_day: !!fields.all_day }) });
    } catch (e) { showToast(e.message, 'error'); return; }
    closeEditEventModal();
    showToast(t('events.event_updated'), 'success');
    await refreshEvents();
    pokeCalendarSync();
    return;
  }
  const { error } = await state.db.from('events').update({ ...fields, updated_at: new Date().toISOString() }).eq('id', id);
  if (error) { showToast(t('toast.update_failed') + ': ' + error.message, 'error'); return; }
  closeEditEventModal();
  showToast(t('events.event_updated'), 'success');
  await refreshEvents();
  pokeCalendarSync();
}

async function deleteEvent(id) {
  const ev = (state.allEvents || []).find(x => x.id === id);
  if (!ev) return;
  showConfirmAction(
    t('events.delete_title'),
    // Hidden stays unquoted even here: the edit modal revealed the
    // event for the session, but a confirmation shouldn't repeat a
    // title the user chose to keep off screen.
    t('events.delete_confirm', isChainHidden(privacyChainForItem({ table: 'events', row: ev })) ? t('privacy.hidden_item') : ev.title),
    async () => {
      if (ev.shared_id && ev.shared_group_id) {
        try { await state.sharing.deleteItem(ev.shared_group_id, ev.shared_id); }
        catch (e) { showToast(e.message, 'error'); return; }
      }
      const { error } = await state.db.from('events').delete().eq('id', id);
      if (error) { showToast(t('toast.delete_failed'), 'error'); return; }
      await trashOwnItemAttachments(ev, state.allEvents || []);
      closeEditEventModal();
      showToast(t('events.event_removed'), 'info');
      await refreshEvents();
      pokeCalendarSync();
    }
  );
}

/** After any event change, the Google Calendar mirror needs a pass. */
function pokeCalendarSync() {
  if (typeof state.syncCalendarTable === 'function') {
    state.syncCalendarTable('events').catch(() => {});
  }
}

// ── Attachments ──
// Mirrors saveTodoAttachments: shared events write through the sharing
// payload ({ payload: {...} } partial update); personal events update the
// events row. Throws on failure — the queue turns it into an error chip.
// The live shared payload for a shared event — the single source for the
// attachment save. Building the payload from eventPayload(ev) alone would
// write the row's (possibly stale) fields over a concurrent change; read
// it live and throw when it cannot be read: writing a stub payload would
// wipe the shared fields it doesn't carry. (v2.32.194 pattern)
function sharedEventPayload(ev, overrides = {}) {
  const live = state.sharing.getItems(ev.shared_group_id, 'event')
    .find(i => i.id === ev.shared_id);
  if (!live?.payload) throw new Error('shared payload unavailable');
  return { ...live.payload, ...overrides };
}

async function saveEventAttachments(ev, next) {
  if (!ev) return;
  const payload = normalizeAttachments(next);
  if (ev.shared_id && ev.shared_group_id && state.sharing) {
    await state.sharing.updateItem(ev.shared_group_id, ev.shared_id, { payload: sharedEventPayload(ev, { attachments: payload }) });
    return;
  }
  const { error } = await state.db.from('events').update({ attachments: serializeAttachments(payload) }).eq('id', ev.id);
  if (error) throw error;
}

const eventAttachments = createAttachmentQueue({
  getItem: (id) => (state.allEvents || []).find(e => e.id === id),
  getLocalItems: () => state.allEvents || [],
  saveAttachments: saveEventAttachments,
  render: renderEventAttachments,
  actions: { remove: 'remove-event-attachment', cancel: 'cancel-event-attachment', retry: 'retry-event-attachment' },
  i18nPrefix: 'events',
});

function eventAttachmentPending(id) { return eventAttachments.pendingFor(id); }
// Attaching is explicit intent, like the TODO paperclip: a masked
// event reveals for the session, or its pending chips could not show.
window.attachToEvent = async (id, el) => { const ev = (state.allEvents || []).find(x => x.id === id); if (!await revealPrivacy(privacyKey('events', id), { rerender: false, masked: ev ? isMasked(privacyChainForItem({ table: 'events', row: ev })) : true })) return; return eventAttachments.attach(id, el); };
window.removeEventAttachment = (id, fileId, el) => eventAttachments.remove(id, fileId, el);
window.cancelEventAttachment = (id, fileId, el) => eventAttachments.cancel(id, fileId, el);
window.retryEventAttachment = (id, fileId, el) => eventAttachments.retry(id, fileId, el);

// ===================================================================
// SHARING — share / unshare / copy (TODO pattern)
// ===================================================================

/**
 * Convert a personal event row into a shared one in the given group:
 * stage the item in the group's events.json, swap the local row for a
 * pointer, and roll the swap back if the Drive upload fails after
 * staging. Resolves true when the event ended up shared. Used by the
 * edit modal's Share action and by Add Event's share-at-creation.
 */
async function convertEventToShared(ev, groupId, { failurePrefix = '' } = {}) {
  // Share-at-creation passes a prefix, because a bare Drive error
  // after the "added" toast leaves the user guessing whether the
  // event exists and whether it shared. It exists, and it didn't.
  const reportFailure = (msg) => showToast(failurePrefix ? `${failurePrefix} (${msg})` : msg, 'error');
  const sharedId = crypto.randomUUID();
  const payload = eventPayload(ev);
  // Grants first: the payload carries the attachment records, so the
  // files must be readable by the group before the item is staged (a
  // grant failure aborts the share; rollback on any later failure).
  const evAttachmentsShare = normalizeAttachments(ev.attachments);
  let granted = [];
  if (evAttachmentsShare.length) {
    const grant = await shareAttachmentsWithGroup(groupId, evAttachmentsShare);
    if (!grant.ok) { reportFailure(t('events.share_attachments_failed')); return false; }
    granted = grant.granted;
  }
  const rollBackGrantsOnce = (() => {
    let done = false;
    return async () => { if (!done) { done = true; await rollbackAttachmentGrants(groupId, granted); } };
  })();
  const personalRow = { ...ev };
  delete personalRow._shared;
  let onStaged;
  let wasStaged = false;
  const staged = new Promise(resolve => { onStaged = () => { wasStaged = true; resolve(); }; });
  const upload = state.sharing.addItem(groupId, { id: sharedId, item_type: 'event', payload, onStaged });
  upload.catch(() => {}); // handled via the awaits below
  await Promise.race([staged, upload.then(() => {}, () => {})]);
  if (!wasStaged) {
    const err = await upload.then(() => null, (e) => e);
    await rollBackGrantsOnce();
    if (err) reportFailure(err.message);
    return false;
  }
  const { error: ptrErr } = await state.db.from('events').insert({
    // The privacy flag moves onto the pointer — it's personal
    // placement, like a TODO's category, and the payload never sees it.
    title: '', all_day: 0, shared_id: sharedId, shared_group_id: groupId, privacy: ev.privacy ?? null,
  });
  if (ptrErr) {
    state.sharing.deleteItem(groupId, sharedId).catch(() => {});
    await rollBackGrantsOnce();
    reportFailure(ptrErr.message);
    return false;
  }
  await state.db.from('events').delete().eq('id', ev.id);
  const uploaded = await upload.then(() => true, async (driveErr) => {
    // Upload failed after the swap: restore the personal row.
    await rollBackGrantsOnce();
    await state.db.from('events').delete().eq('shared_id', sharedId);
    await state.db.from('events').insert(personalRow);
    reportFailure(driveErr.message);
    return false;
  });
  return uploaded;
}

async function shareEvent(id, el) {
  if (!state.sharing) return;
  if (_pendingShare.has(id)) return;
  const ev = (state.allEvents || []).find(x => x.id === id);
  if (!ev || ev.shared_id) return;
  const btn = el instanceof HTMLElement ? el : document.querySelector(`[data-action="share-event"][data-id="${CSS.escape(id)}"]`);
  if (!btn) return;
  openSharePopover(btn, (groupId) => {
    if (_pendingShare.has(id)) return;
    _pendingShare.add(id);
    btn.disabled = true; btn.classList.add('is-pending'); btn.setAttribute('aria-busy', 'true');
    convertEventToShared(ev, groupId).then(async (ok) => {
      if (ok) {
        showToast(t('sharing.shared') + '!', 'success');
        closeEditEventModal();
      }
      await refreshEvents();
      pokeCalendarSync();
    }).catch(e => showToast(e.message, 'error'))
      .finally(() => {
        _pendingShare.delete(id);
        if (btn) { btn.disabled = false; btn.classList.remove('is-pending'); btn.removeAttribute('aria-busy'); }
      });
  }, { showAssignees: false });
}

async function unshareEvent(id, el) {
  if (!state.sharing) return;
  const ev = (state.allEvents || []).find(x => x.id === id);
  if (!ev || !ev.shared_id || !ev.shared_group_id) return;
  showConfirmAction(
    t('sharing.unshare'),
    t('sharing.unshare_confirm'),
    async () => {
      const btn = el instanceof HTMLElement ? el : document.querySelector(`[data-action="unshare-event"][data-id="${CSS.escape(id)}"]`);
      if (btn) { btn.disabled = true; btn.classList.add('is-pending'); }
      try {
        const fields = eventPayload(ev);
        const { data: personalRow, error: insErr } = await state.db.from('events').insert({
          title: fields.title, note: fields.note, all_day: fields.all_day ? 1 : 0,
          start_ts: fields.start_ts, end_ts: fields.end_ts,
          start_date: fields.start_date, end_date: fields.end_date, timezone: fields.timezone,
          attachments: serializeAttachments(fields.attachments),
          privacy: ev.privacy ?? null, // the pointer's flag follows the event home
        }).select().single();
        if (insErr) { showToast(insErr.message, 'error'); return; }
        const pointerRow = { ...ev };
        delete pointerRow._shared;
        await state.db.from('events').delete().eq('id', ev.id);
        let onStaged;
        const staged = new Promise(resolve => { onStaged = resolve; });
        const upload = state.sharing.deleteItem(ev.shared_group_id, ev.shared_id, { onStaged });
        upload.then(
          async () => {
            // The group loses access to the unsharer's own files only — other
            // members' files keep their grants (v2.32.135). The personal
            // copy keeps the records, so the files stay readable for the owner.
            for (const file of ownAttachmentFiles(ev.attachments, await myAttachmentUploaderId(ev))) {
              try { await state.sharing.revokeFileWithGroup(ev.shared_group_id, file.drive_file_id); } catch {}
            }
            showToast(t('sharing.unshared'), 'success');
          },
          async (e) => {
            console.warn('Failed to unshare event on Drive:', e);
            if (personalRow?.id) await state.db.from('events').delete().eq('id', personalRow.id);
            await state.db.from('events').insert(pointerRow);
            await refreshEvents();
            showToast(e.message, 'error');
          }
        );
        await Promise.race([staged, upload.then(() => {}, () => {})]);
        closeEditEventModal();
        await refreshEvents();
        pokeCalendarSync();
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

async function copyEventToPersonal(id, el) {
  if (!state.sharing) return;
  const ev = (state.allEvents || []).find(x => x.id === id);
  if (!ev || !ev.shared_id) return;
  const btn = el instanceof HTMLElement ? el : document.querySelector(`[data-action="copy-event-to-personal"][data-id="${CSS.escape(id)}"]`);
  if (btn) { btn.disabled = true; btn.classList.add('is-pending'); }
  try {
    const fields = eventPayload(ev);
    const { error: insErr } = await state.db.from('events').insert({
      title: fields.title, note: fields.note, all_day: fields.all_day ? 1 : 0,
      start_ts: fields.start_ts, end_ts: fields.end_ts,
      start_date: fields.start_date, end_date: fields.end_date, timezone: fields.timezone,
      attachments: serializeAttachments(fields.attachments),
      // A copy of a hidden event stays hidden; otherwise copying
      // would put the title straight back on the calendar.
      privacy: ev.privacy ?? null,
    });
    if (insErr) { showToast(insErr.message, 'error'); return; }
    showToast(t('sharing.copied_to_personal'), 'success');
    await refreshEvents();
    pokeCalendarSync();
  } catch (e) {
    showToast(e.message, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.classList.remove('is-pending'); }
  }
}

// ===================================================================
// SHARED POINTER SYNC — create/drop local pointers as group events
// appear and disappear remotely (TODO pattern), and drive the Google
// Calendar mirror when a remote edit changes payload fields.
// ===================================================================

const _sharedEventCalFp = new Map();
const _sharedEventSeenAt = new Map();
function sharedEventCalFingerprint(sh) {
  const p = sh.payload || {};
  return JSON.stringify([
    p.title || '', p.note || null, p.all_day ? 1 : 0,
    p.start_ts || null, p.end_ts || null,
    p.start_date || null, p.end_date || null, p.timezone || null,
    sh.group_name || '',
  ]);
}

let _syncingEvents = false;
async function syncSharedEvents() {
  if (_syncingEvents) return false;
  _syncingEvents = true;
  try {
    return await _doSyncSharedEvents();
  } finally {
    _syncingEvents = false;
  }
}

async function repairSharedEventPointers(rows) {
  if (!state.db?.connected) return { rows: rows || [], changed: false };
  if (!rows) {
    const all = await fetchAll(() => state.db.from('events').select('id,shared_id,shared_group_id,updated_at,privacy')).catch(() => []);
    rows = (all || []).filter(ev => ev.shared_id);
  }
  return repairDuplicateSharedPointers(state.db, 'events', rows);
}

async function _doSyncSharedEvents() {
  if (!state.sharing || !state.db?.connected) return false;

  const allShared = state.sharing.getAllSharedItems().filter(i => i.item_type === 'event');
  let localShared = [];
  try {
    const rows = await fetchAll(() => state.db.from('events').select('id,shared_id,shared_group_id,updated_at,privacy'));
    localShared = (rows || []).filter(ev => ev.shared_id);
  } catch (e) {
    console.warn('syncSharedEvents: failed to load local pointers', e);
    localShared = (state.allEvents || []).filter(ev => ev.shared_id);
  }
  const repaired = await repairSharedEventPointers(localShared);
  localShared = repaired.rows;
  const localBySharedId = new Map(localShared.map(ev => [ev.shared_id, ev]));
  const driveSharedIds = new Set(allShared.map(i => i.id));
  let needsRefresh = repaired.changed;
  const deferred = await deferredOwnShareKeys(
    allShared.filter(sh => !localBySharedId.has(sh.id)), state.sharing, 'events',
    async () => { if (await syncSharedEvents()) await refreshEvents(); });

  // Create pointers for new shared events
  for (const sh of allShared) {
    if (!localBySharedId.has(sh.id)) {
      if (state.sharing.hasPendingCreate(sh.group_id, sh.id)) continue;
      if (deferred.has(sharedPointerKey(sh.group_id, sh.id))) continue;
      const { data: existing } = await state.db.from('events').select('id').eq('shared_id', sh.id).limit(1);
      if (existing?.length) continue;
      const { error } = await state.db.from('events').insert({
        title: '', all_day: 0, shared_id: sh.id, shared_group_id: sh.group_id,
      });
      if (error) { console.warn('syncSharedEvents: failed to create pointer', sh.id, error); continue; }
      needsRefresh = true;
    }
  }

  // Calendar dirty marks + remote-edit detection
  let calDirtyMarked = false;
  for (const sh of allShared) {
    const fp = sharedEventCalFingerprint(sh);
    const prev = _sharedEventCalFp.get(sh.id);
    _sharedEventCalFp.set(sh.id, fp);
    if (prev !== undefined && prev !== fp) {
      const pointer = localBySharedId.get(sh.id);
      if (pointer) { state.markCalDirty?.('events', pointer.id); calDirtyMarked = true; }
    }
    const prevSeen = _sharedEventSeenAt.get(sh.id);
    _sharedEventSeenAt.set(sh.id, sh.updated_at);
    if (prevSeen !== undefined && prevSeen !== sh.updated_at) needsRefresh = true;
  }
  if (calDirtyMarked) await state.syncCalendarTable?.('events');

  // Cleanup: pointers whose shared item vanished while the group lives
  for (const local of localShared) {
    if (!driveSharedIds.has(local.shared_id)) {
      const group = state.sharing.getAllGroups().find(g => g.id === local.shared_group_id);
      if (group) {
        await state.db.from('events').delete().eq('id', local.id);
        _sharedEventSeenAt.delete(local.shared_id);
        needsRefresh = true;
      }
    }
  }

  return needsRefresh;
}

export { refreshEvents, initEventModals, eventShareActionBtn, eventAttachmentPending, isMySharedEvent, syncSharedEvents, repairSharedEventPointers, renderEditEventPrivacySlot };

window.syncSharedEvents = syncSharedEvents;
window.openAddEventModal = openAddEventModal;
window.closeAddEventModal = closeAddEventModal;
window.saveNewEvent = saveNewEvent;
window.openEditEventModal = openEditEventModal;
window.closeEditEventModal = closeEditEventModal;
window.saveEditEvent = saveEditEvent;
window.deleteEvent = deleteEvent;
window.toggleEventAllDay = toggleEventAllDay;
window.setEventMode = setEventMode;
window.updateEventSummary = updateEventSummary;
window.shareEvent = shareEvent;
window.unshareEvent = unshareEvent;
window.copyEventToPersonal = copyEventToPersonal;
