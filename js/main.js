import { lucideIcon } from './icons.js';
import { driveFolderNames, currentHostname } from './drive-folders.js';
import { initHero, showHero, hideHero, injectGateLogo } from './hero.js';
import { t, getLang, setLang, nextLang } from './i18n.js';
import { renderStorm, generateStorm, LOGO_DEFAULTS, animLoading, animLock, animUnlock } from './logo.js';
import { LOGOS, LABELS } from './backend-logos.js';
import state, { IDEAS_KEY, THEME_KEY, CURRENT_VIEW_KEY, STAY_CONNECTED_KEY, ALL_TABS } from './state.js';
import db from './db.js';
import { createRestAdapter } from './adapters/rest.js';
import { wrapWithOfflineCache, loadCacheSnapshot, driveCacheScope, showReadOnlyBanner, hideReadOnlyBanner, wrapReadOnlyAdapter, cacheSharingSnapshot } from './adapters/offline-cache.js';
import { DRIVE_SCOPE_FILE, clearStoredDriveEmail, getStoredDriveEmail } from './adapters/drive.js';
import { initCalSync, enableCalSync, disableCalSync, getCalSyncPrefs, reconcileAll as reconcileCalendar, reconcileLedger as reconcileCalendarLedger, syncTable as syncCalendarTable, markDirty as markCalDirty, markCategoryRenamed, deleteTypeEvents, pushType as pushCalType, resetCalendar as resetCalendarForImport, CAT_TABLE_TO_ITEM_TABLE } from './calendar-sync.js';

import { esc, showToast, showConfirmAction, closeConfirmAction, updateFooterStats, renderFooterIdentity, isEditing, fetchAll, isInstalledPWA, deviceClass, isTouchDevice, isMobileUA, parseDeepLink, parseGroupGameHash, highlightItem, DEEP_LINK_TYPE_MAP, swipeDirection, swipeScope, swipeStartInRect } from './utils.js';
import { initScrollEdgeShadows, suppressContextMenuWhileDragging } from './item-utils.js';

const SETTINGS_PANES = ['general', 'calendar', 'data', 'stats', 'agents', 'account'];
// Every tab the app can show. Boot, switchView and refreshCurrentView all
// consult this list so a stale saved view (e.g. a removed tab) falls back
// to Welcome instead of showing a blank page.
const VALID_VIEWS = ['welcome', 'todos', 'habits', 'calendar', 'flashcards', 'lists', 'groups'];
import { refreshTodos, renderTodos, getTodoCounts, initTodoModals, syncSharedTodos, repairSharedTodoPointers } from './todos.js';
import { refreshHabits, renderHabits, initHabitModals, syncSharedHabits, repairSharedHabitPointers } from './habits.js';
import { refreshBirthdays, initBirthdayModals, renderEditBirthdayPrivacySlot } from './birthdays.js';
import { refreshEvents, initEventModals, syncSharedEvents, repairSharedEventPointers, renderEditEventPrivacySlot } from './events.js';
import { renderCalendar, rerenderOpenCalendarDayPanel } from './calendar.js';
import { refreshFlashcards, renderFlashcards, initFlashcardModals, getFlashcardCounts } from './flashcards.js';
import { refreshLists, renderLists, initListModals, syncSharedListItems, repairSharedListItemPointers } from './lists.js';
import { renderGroups, rerenderSharedIndex, refreshSharedIndex, initGroupConversation, syncGroupConversation, updateGroupUnreadCounts, openAnnounceTips, openAnnounceGame, openGroupGame, ANNOUNCE_TIPS_HASH } from './groups.js';
import { parseGamesHash } from './games.js';
import { setPrivacyHooks, clearReveals, hasPrivacyReveals } from './privacy.js';
import { renderPrivacyGateSettings } from './privacy-gate.js';
import { renderGamesVisibilitySettings } from './games-visibility.js';
import { VISIT_ROW_ID, toLocalDateString, nextVisitRow } from './daily-visits.js';
import { isHabitSnoozed } from './calendar-pure.js';
import './sharing-ui.js'; // side effects: window.* sharing actions
import { SHARING_POINTER_TABLES, buildSharingCacheBlob } from './sharing-interface.js';
import { renderAgentsPane, applyAgentsI18n } from './agents-ui.js';
import { refreshWelcome, renderWelcome } from './welcome.js';
import { compareVersions } from '../migrations/version-compare.js';
import { materializeDemoCategories } from './demo-categories.js';

// Nav colours from the one tab identity, keyed by data-view rather
// than position: reordering or hiding tabs cannot repaint them.
// #app starts display:none, so this runs long before the nav shows.
for (const tab of ALL_TABS) {
  for (const el of document.querySelectorAll(`.view-tab[data-view="${tab.key}"], [data-tab-color="${tab.key}"]`)) {
    el.style.setProperty('--tab-color', tab.color);
    el.style.setProperty('--tab-color-light', tab.lightColor || tab.color);
  }
}

// Last-updated tracking (declared early so renderLastUpdated can be called from updateStaticLabels)
let _lastUpdatedAt = null;
let _lastUpdatedTimer = null;

// ===================================================================
// BACKEND-SCOPED localStorage — isolate per-backend settings so switching
// between Local, Drive, and Demo never leaks data across modes.
// Keys listed here are saved/restored under `scope:{mode}:{key}`.
// Global keys (STAY_CONNECTED_KEY, cc-lang, install-dismiss) are never scoped.
// ===================================================================
const SCOPED_LS_KEYS = [
  'claw_cc_theme',
  'claw_cc_current_view',
  'claw_cc_ideas',
];
const ACTIVE_MODE_KEY = 'claw_cc_active_mode';

/** Save all scoped keys into scope:{mode}:* and clear the bare keys. */
function saveLsScope(mode) {
  if (!mode) return;
  for (const key of SCOPED_LS_KEYS) {
    const val = localStorage.getItem(key);
    if (val !== null) localStorage.setItem(`scope:${mode}:${key}`, val);
    else localStorage.removeItem(`scope:${mode}:${key}`);
    localStorage.removeItem(key);
  }
}

/** Restore bare keys from scope:{mode}:* (missing keys are cleared). */
function restoreLsScope(mode) {
  for (const key of SCOPED_LS_KEYS) {
    const scoped = localStorage.getItem(`scope:${mode}:${key}`);
    if (scoped !== null) localStorage.setItem(key, scoped);
    else localStorage.removeItem(key);
  }
  localStorage.setItem(ACTIVE_MODE_KEY, mode);
}

/** Swap scoped localStorage from the previous active mode to newMode. */
function swapLsScope(newMode) {
  const prev = localStorage.getItem(ACTIVE_MODE_KEY);
  if (prev && prev !== newMode) {
    saveLsScope(prev);
    restoreLsScope(newMode);
  } else if (!prev) {
    // First use ever: existing bare keys belong to 'googledrive' (legacy default)
    if (newMode !== 'googledrive') {
      saveLsScope('googledrive');
      restoreLsScope(newMode);
    } else {
      localStorage.setItem(ACTIVE_MODE_KEY, 'googledrive');
    }
  }
  // Same mode → nothing to swap, just ensure marker is set
  localStorage.setItem(ACTIVE_MODE_KEY, newMode);
}

/** Materialize category tables in the demo adapter store from item data.
 * The logic lives in demo-categories.js; opts.preserveTables marks the
 * tables a backup restore must reinstate verbatim (see performImportFromText). */
function setDemoCategoriesFromData(data, opts) {
  if (!state.demoAdapter) return;
  materializeDemoCategories(state.demoAdapter._store, data, opts);
}

// ===================================================================
// ACTION GUARD — prevents double-fire on async save/add/edit actions.
// Wraps any async function so concurrent calls are silently dropped.
// Also adds .saving class on the triggering button for visual feedback
// (shimmer + disabled appearance via CSS) and disables it to enforce
// core principle: one click → disable till fulfilled.
// ===================================================================
function guard(fn) {
  let inFlight = false;
  return async function(...args) {
    if (state.readOnlyMode) { showToast(t('toast.readonly_blocked'), 'info'); return; }
    if (inFlight) return;
    inFlight = true;
    // Find the triggering button for visual feedback
    // Prefer explicit button passed as last arg (via this), else activeElement, else modal save
    let btn = null;
    // If last arg is an HTMLElement button (when caller passes `this`), use it
    const lastArg = args[args.length - 1];
    if (lastArg instanceof HTMLElement && lastArg.tagName === 'BUTTON') {
      btn = lastArg;
      args = args.slice(0, -1); // remove button from args
    } else {
      const active = document.activeElement;
      btn = (active && active.tagName === 'BUTTON') ? active
        : document.querySelector('.modal-overlay[style*="flex"] button.modal-save');
    }
    if (btn) {
      btn.disabled = true;
      btn.classList.add('saving', 'is-pending');
      btn.setAttribute('aria-busy', 'true');
    }
    try { await fn.apply(this, args); }
    finally {
      inFlight = false;
      if (btn) {
        btn.disabled = false;
        btn.classList.remove('saving', 'is-pending');
        btn.removeAttribute('aria-busy');
      }
    }
  };
}

// ===================================================================
// ICON HYDRATION — replace <span data-icon="..."> with SVGs from icons.js
// ===================================================================
function hydrateIcons() {
  document.querySelectorAll('[data-icon]').forEach(span => {
    const name = span.dataset.icon;
    const size = parseInt(span.dataset.size || '16');
    const color = span.dataset.color || undefined;
    span.outerHTML = lucideIcon(name, size, color);
  });
}
renderFooterIdentity();
hydrateIcons();

// ===================================================================
// MODAL-WIDE TEXTAREA RESIZE GRIP
// Custom grip at the textarea's bottom-right corner. Dragging it:
//  - Horizontal: modal grows by 2× dx (symmetric centering) so the
//    textarea's right edge tracks the cursor 1:1.
//  - Vertical: textarea height follows cursor 1:1.
// setPointerCapture keeps tracking even when cursor leaves the modal.
// ===================================================================
function _initWideModalResize(modal) {
  if (modal._resizeInit) return;
  modal._resizeInit = true;

  // Remove old standalone handle if present
  const old = modal.querySelector('.modal-resize-handle');
  if (old) old.remove();

  const ta = modal.querySelector('textarea');
  if (!ta) return;

  ta.style.resize = 'none';

  const wrapper = document.createElement('div');
  wrapper.className = 'textarea-resize-wrap';
  ta.parentNode.insertBefore(wrapper, ta);
  wrapper.appendChild(ta);

  const grip = document.createElement('div');
  grip.className = 'textarea-resize-grip';
  wrapper.appendChild(grip);

  let dragging = false, startX, startY, startW, startH;

  grip.addEventListener('pointerdown', e => {
    e.preventDefault();
    e.stopPropagation();
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    startW = modal.offsetWidth;
    startH = ta.offsetHeight;
    grip.setPointerCapture(e.pointerId);
  });
  grip.addEventListener('pointermove', e => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    const maxW = window.innerWidth * 0.92;
    modal.style.width = Math.min(Math.max(startW + dx * 2, 440), maxW) + 'px';
    ta.style.height = Math.max(startH + dy, 100) + 'px';
  });
  grip.addEventListener('pointerup', () => { dragging = false; });
  grip.addEventListener('pointercancel', () => { dragging = false; });
}

// Init on existing static .modal-wide elements
document.querySelectorAll('.modal-wide').forEach(_initWideModalResize);

// Watch for dynamically-inserted .modal-wide elements
new MutationObserver(muts => {
  for (const m of muts) {
    for (const node of m.addedNodes) {
      if (node.nodeType !== 1) continue;
      if (node.matches?.('.modal-wide')) _initWideModalResize(node);
      node.querySelectorAll?.('.modal-wide')?.forEach(_initWideModalResize);
    }
    for (const node of m.removedNodes) {
      if (node.nodeType !== 1) continue;
      const modals = node.matches?.('.modal-wide')
        ? [node]
        : [...(node.querySelectorAll?.('.modal-wide') || [])];
      modals.forEach(modal => {
        const ta = modal.querySelector('textarea');
        if (ta?._wideResizeObs) { ta._wideResizeObs.disconnect(); ta._wideResizeObs = null; }
        modal.style.width = '';
      });
    }
  }
}).observe(document.body, { childList: true, subtree: true });

// Reset modal-wide width + textarea inline size when overlay closes;
// re-init observer when overlay opens.
new MutationObserver(muts => {
  for (const m of muts) {
    if (m.type !== 'attributes' || m.attributeName !== 'class') continue;
    const el = m.target;
    if (!el.classList.contains('modal-overlay')) continue;
    const modal = el.querySelector('.modal-wide');
    if (!modal) continue;
    if (el.classList.contains('visible')) {
      // Modal opened — (re-)init resize observer
      _initWideModalResize(modal);
    } else {
      // Modal closed — reset dimensions & disconnect observer
      modal.style.width = '';
      const ta = modal.querySelector('textarea');
      if (ta) { ta.style.width = ''; ta.style.height = ''; }
      if (ta?._wideResizeObs) { ta._wideResizeObs.disconnect(); ta._wideResizeObs = null; }
    }
  }
}).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['class'] });

// ===================================================================
// BACKEND MODE PICKER
// ===================================================================
function getSelectedMode() {
  const active = document.querySelector('.backend-option.active');
  return active ? active.dataset.mode : 'googledrive';
}

function switchBackendMode(mode) {
  document.querySelectorAll('.backend-option').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.mode === mode);
  });

  // Pre-cache the Drive adapter module so the dynamic import() in connect()
  // resolves instantly on click — preserving the user-activation window that
  // mobile browsers require for the Google OAuth popup.
  if (mode === 'googledrive') import('./adapters/drive.js').catch(() => {});

  const keyField = document.getElementById('keyField');
  const urlField = document.getElementById('username');
  const urlLabel = document.getElementById('urlLabel');
  const urlLabelLink = document.getElementById('urlLabelLink');
  const keyLabelLink = document.getElementById('keyLabelLink');
  const hintEl = document.getElementById('loginHint');
  const highlightsEl = document.getElementById('gateHighlights');
  const submitBtn = document.querySelector('#loginForm button[type="submit"]');

  // All fields stay in flow (visibility:hidden, not display:none)
  // so .gate-box height is constant across modes.
  if (mode === 'demo') {
    if (keyField) { keyField.style.display = ''; keyField.style.visibility = 'hidden'; }
    if (urlField) { urlField.style.display = ''; urlField.style.visibility = 'hidden'; }
    if (urlLabel) { urlLabel.style.display = ''; urlLabel.style.visibility = 'hidden'; }
    if (hintEl) { hintEl.style.display = ''; hintEl.textContent = t('login.hint_demo'); }
    if (highlightsEl) highlightsEl.style.display = 'none';
    if (submitBtn) submitBtn.textContent = t('login.btn_demo');
  } else if (mode === 'googledrive') {
    if (keyField) keyField.style.display = 'none';
    if (urlField) urlField.style.display = 'none';
    if (urlLabel) urlLabel.style.display = 'none';
    if (hintEl) hintEl.style.display = 'none';
    if (highlightsEl) highlightsEl.style.display = '';
    if (submitBtn) submitBtn.textContent = t('login.btn_googledrive');
  } else if (mode === 'local') {
    if (keyField) { keyField.style.display = ''; keyField.style.visibility = 'hidden'; }
    if (urlField) { urlField.style.display = ''; urlField.style.visibility = ''; urlField.placeholder = 'http://localhost:3737'; }
    if (urlLabel) { urlLabel.style.display = ''; urlLabel.style.visibility = ''; }
    if (urlLabelLink) { urlLabelLink.textContent = t('login.url_label_local'); urlLabelLink.removeAttribute('href'); }
    if (hintEl) { hintEl.style.display = ''; hintEl.textContent = t('login.hint_local'); }
    if (highlightsEl) highlightsEl.style.display = 'none';
    if (submitBtn) submitBtn.textContent = t('login.connect');
  }
}

// ===================================================================
// GATE LOGIC
// ===================================================================
function initGate() {
  // Populate backend logo placeholders from single source of truth
  document.querySelectorAll('[data-backend-logo]').forEach(el => {
    const mode = el.dataset.backendLogo;
    const size = parseInt(el.dataset.logoSize, 10) || 18;
    if (LOGOS[mode]) el.innerHTML = LOGOS[mode](size);
  });
  document.querySelectorAll('.backend-option[data-mode]').forEach(btn => {
    const mode = btn.dataset.mode;
    if (LOGOS[mode] && !btn.querySelector('svg, .backend-icon-img')) {
      const labelSpan = btn.querySelector('.backend-option-label');
      if (labelSpan) btn.insertAdjacentHTML('afterbegin', LOGOS[mode](16));
      else btn.innerHTML = LOGOS[mode](16);
    }
  });
  // Wire up backend picker
  document.querySelectorAll('.backend-option').forEach(btn => {
    btn.addEventListener('click', () => switchBackendMode(btn.dataset.mode));
  });
  // Wire up compare link
  document.getElementById('backendCompareLink')?.addEventListener('click', (e)=>{e.preventDefault(); showCompareModal();});
  // Hero demo button: click starts demo directly
  const heroDemoBtn = document.getElementById('heroDemoBtn');
  if (heroDemoBtn) {
    heroDemoBtn.addEventListener('click', () => {
      switchBackendMode('demo');
      document.getElementById('loginForm')?.querySelector('button[type="submit"]')?.click();
    });
  }
  // Check if "Stay connected" credentials exist in localStorage
  const saved = getStayConnectedCreds();
  if (saved) {
    // Restore backend mode
    switchBackendMode(saved.mode || 'googledrive');
    // Inject static logo (hero is skipped)
    injectGateLogo();
    // Hide the login form entirely during auto-reconnect — only show the gate logo
    document.getElementById('loginForm').style.display = 'none';
    document.getElementById('username').value = saved.url;
    document.getElementById('password').value = saved.key;
    autoConnect(saved.url, saved.key, saved.mode);
    return;
  }
  // Set login hash (user is on the login page) — preserve #setup if present,
  // and preserve a deep-link hash (#type/id): it must survive the gate so
  // handleStartupDeepLink can still navigate to the linked item after
  // login/demo entry (a cold-pasted link otherwise dies here). The Tips
  // view link (#groups/tips) survives on the same terms.
  if (window.location.hash !== '#setup' && !parseDeepLink(window.location.hash)
    && window.location.hash !== ANNOUNCE_TIPS_HASH && !parseGamesHash(window.location.hash)
    && !parseGroupGameHash(window.location.hash)) {
    history.replaceState(null, '', '#login');
    showHero();
  }
  switchBackendMode('googledrive');
  // First visit: show welcome panel instead of login form
  const gateWelcome = document.getElementById('gateWelcome');
  gateWelcome.style.display = 'block';
  document.getElementById('loginForm').style.display = 'none';
  document.getElementById('gateGuideLink').style.display = 'none';
  // "Try the demo" button
  document.getElementById('gateWelcomeDemo').addEventListener('click', () => {
    switchBackendMode('demo');
    doLogin();
  });
  // "I already have an account" link
  document.getElementById('gateWelcomeLogin').addEventListener('click', (e) => { e.preventDefault();
    gateWelcome.style.display = 'none';
    document.getElementById('loginForm').style.display = 'flex';
    document.getElementById('gateGuideLink').style.display = 'none';
  });
  // Try auto-fill from Credential Management API
  if (window.PasswordCredential) {
    navigator.credentials.get({ password: true, mediation: 'optional' }).then(cred => {
      if (cred) {
        document.getElementById('username').value = cred.id;
        document.getElementById('password').value = cred.password;
      }
    }).catch(() => {});
  }
}

async function autoConnect(url, key, mode) {
  try {
    await connect(url, key, mode, /* skipDemoChooser */ true, { silentAuth: mode === 'googledrive' });
  } catch (e) {
    console.warn('[DeLaClaw] autoConnect failed:', e.message, e.orig || e);
    if (e.message === 'cal_migration_failed') {
      // Calendar migration gate failed — show the login form with the error
      // so the user can retry (same shape as the schema_missing path).
      showHero();
      const form = document.getElementById('loginForm');
      if (form) form.style.display = 'flex';
      const err = document.getElementById('loginError');
      if (err) err.textContent = t('cal_sync.migration_failed');
      return;
    }
    if (mode === 'googledrive') {
      // Silent OAuth refresh failed (common on mobile — Safari ITP blocks
      // third-party cookies in the GIS iframe). Show a minimal reconnect
      // screen instead of the full hero/gate. The "Reconnect" tap provides
      // the user gesture the browser needs for the OAuth popup.
      showDriveReconnectScreen(url, key);
      return;
    }
    if (e.message === 'schema_missing') {
      // New project without schema — don't clear creds, show actionable message
      showHero();
      const form = document.getElementById('loginForm');
      if (form) form.style.display = 'flex';
      const err = document.getElementById('loginError');
      renderSchemaMissingError(err);
      // Keep URL/key in form for user to retry after running schema
      const uEl = document.getElementById('username');
      const kEl = document.getElementById('password');
      if (uEl) uEl.value = url;
      if (kEl) kEl.value = key;
      return;
    }
    // Stored credentials are stale — clear them and show the full login form
    clearStayConnectedCreds();
    showHero();
    document.getElementById('loginForm').style.display = 'flex';
    document.getElementById('loginError').textContent = t('toast.session_expired');
    document.getElementById('username').value = '';
    document.getElementById('password').value = '';
    document.getElementById('username').focus();
  }
}

function showDriveReconnectScreen(url, key) {
  // Remove any previous instance
  document.getElementById('driveReconnectScreen')?.remove();

  const screen = document.createElement('div');
  screen.id = 'driveReconnectScreen';
  screen.className = 'drive-reconnect-screen';

  // Reuse the gate logo (storm SVG)
  const logoWrap = document.createElement('div');
  logoWrap.className = 'drive-reconnect-logo';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'storm-logo');
  svg.setAttribute('viewBox', '0 0 400 400');
  // Use the same generator as the gate logo
  svg.innerHTML = generateStorm(LOGO_DEFAULTS, 400);
  logoWrap.appendChild(svg);

  const title = document.createElement('h1');
  title.className = 'drive-reconnect-title';
  title.textContent = 'DeLaClaw';

  const msg = document.createElement('p');
  msg.className = 'drive-reconnect-msg';
  msg.textContent = t('login.drive_session_expired') || 'Your Google Drive session has expired.';

  const actions = document.createElement('div');
  actions.className = 'drive-reconnect-actions';

  const reconnectBtn = document.createElement('button');
  reconnectBtn.className = 'btn-primary drive-reconnect-primary';
  reconnectBtn.textContent = t('login.drive_reconnect') || 'Reconnect';
  reconnectBtn.addEventListener('click', async () => {
    reconnectBtn.disabled = true;
    reconnectBtn.textContent = t('toast.connecting') || 'Connecting…';
    // Drop the overlay so the gate's progress bar is visible while connecting
    screen.style.display = 'none';
    try {
      await connect(url, key, 'googledrive', true, { silentAuth: false });
      screen.remove();
    } catch (err) {
      // Restore the overlay so the user can retry
      screen.style.display = '';
      reconnectBtn.disabled = false;
      reconnectBtn.textContent = t('login.drive_reconnect') || 'Reconnect';
      msg.textContent = t('login.drive_reconnect_failed') || 'Could not reconnect — try again.';
    }
  });

  const backBtn = document.createElement('button');
  backBtn.className = 'drive-reconnect-secondary';
  backBtn.textContent = t('login.drive_back_to_login') || 'Switch account';
  backBtn.addEventListener('click', () => {
    screen.remove();
    clearStayConnectedCreds();
    showHero();
    document.getElementById('loginForm').style.display = 'flex';
  });

  actions.appendChild(reconnectBtn);
  actions.appendChild(backBtn);
  screen.appendChild(logoWrap);
  screen.appendChild(title);
  screen.appendChild(msg);
  screen.appendChild(actions);
  document.body.appendChild(screen);
}



function getStayConnectedCreds() {
  try {
    const raw = localStorage.getItem(STAY_CONNECTED_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.mode === 'demo') return parsed;
    if (parsed && parsed.mode === 'googledrive') return parsed;
    if (parsed && parsed.url && parsed.mode === 'local') return parsed;
    return null;
  } catch { return null; }
}

function saveStayConnectedCreds(url, key, mode) {
  const m = mode || 'googledrive';
  // Never persist keys — only URL and mode
  localStorage.setItem(STAY_CONNECTED_KEY, JSON.stringify({ url, key: '', mode: m }));
}

function clearStayConnectedCreds() {
  localStorage.removeItem(STAY_CONNECTED_KEY);
  clearStoredDriveEmail();
}

async function disconnect() {
  // Force-save and clean up Drive adapter before disconnecting
  if (state.driveMode && state.driveAdapter) {
    try { await state.driveAdapter.forceSave(); } catch {}
    if (state.sharing) { try { await state.sharing.forceSave(); } catch {} }
    if (state.sharing) { try { state.sharing.destroy(); } catch {} }
    if (state.driveAdapter.destroy) state.driveAdapter.destroy();
  }
  clearStayConnectedCreds();
  location.reload();
}


function renderSchemaMissingError(container) {
  if (!container) return;
  container.textContent = '';
  container.style.lineHeight = '1.4';
  container.style.maxWidth = '360px';

  const title = document.createElement('div');
  title.textContent = t('toast.schema_missing') || 'Tables not found on the server.';
  title.style.fontWeight = '600';
  title.style.marginBottom = '2px';
  container.appendChild(title);

  const hint = document.createElement('div');
  hint.textContent = t('toast.schema_missing_hint') || 'Make sure the DeLaClaw server is running with the schema loaded, then retry Connect.';
  hint.style.fontSize = '0.8em';
  hint.style.opacity = '0.75';
  hint.style.marginTop = '8px';
  container.appendChild(hint);
}

async function doLogin() {
  const url = document.getElementById('username').value.trim();
  const key = document.getElementById('password').value.trim();
  const stayConnected = document.getElementById('stayConnected').checked;
  const err = document.getElementById('loginError');
  const mode = getSelectedMode();
  if (mode !== 'demo' && mode !== 'googledrive' && (!url || (!key && mode !== 'local'))) { err.textContent = t('toast.enter_name'); return; }
  err.textContent = t('toast.connecting');
  try {
    const result = await connect(url, key, mode);
    if (result === false) {
      err.textContent = '';
      return;
    }
    err.textContent = '';
    // Save credentials if "Stay connected" is checked
    if (stayConnected) {
      saveStayConnectedCreds(url, key, mode);
    }
    // Hide the form — signals "successful login" to Chrome's password manager
    document.getElementById('loginForm').style.display = 'none';
    // Also explicitly store via Credential Management API
    if (window.PasswordCredential && mode !== 'demo') {
      try {
        const cred = new PasswordCredential({ id: url, password: key });
        await navigator.credentials.store(cred);
      } catch(e) {}
    }
  } catch (e) {
    if (e.message === 'schema_missing') {
      renderSchemaMissingError(err);
    } else if (e.message === 'google_not_loaded') {
      err.textContent = t('login.drive_gis_blocked') || 'Google sign-in is blocked. Disable your ad blocker or allow third-party scripts.';
    } else if (e.message === 'popup_closed_by_user' || e.message === 'access_denied') {
      err.textContent = t('login.drive_cancelled') || 'Google sign-in was cancelled.';
    } else if (e.message === 'drive_scope_denied') {
      err.textContent = t('login.drive_scope_denied') || 'DeLaClaw needs Google Drive access to store your data. Please try again and accept the Drive permission.';
    } else if (e.message === 'popup_failed_to_open') {
      err.textContent = t('login.drive_popup_blocked') || 'Pop-up blocked by your browser — please try again.';
    } else if (e.message === 'cal_migration_failed') {
      err.textContent = t('cal_sync.migration_failed');
    } else {
      console.error('[DeLaClaw] connect error:', e);
      err.textContent = t('toast.connection_failed');
    }
  }
}

// Ask the browser to keep this origin's storage (service-worker cache +
// IndexedDB snapshots, including the Drive read-only fallback) exempt
// from eviction. Best-effort: unsupported browsers no-op, and browsers
// grant persistence by their own heuristics (installed PWA, engagement).
function requestStoragePersistence() {
  if (!navigator.storage?.persist || !navigator.storage?.persisted) return;
  navigator.storage.persisted()
    .then(already => (already ? true : navigator.storage.persist()))
    .then(granted => console.log('[DeLaClaw] storage persistence:', granted ? 'granted' : 'browser-managed'))
    .catch(() => {});
}

document.addEventListener('DOMContentLoaded', () => {
  requestStoragePersistence();
  // Scroll-edge shadows on list containers (one delegated listener).
  initScrollEdgeShadows();
  // Touch-first layout: row actions collapse to two primary + kebab menu.
  document.documentElement.classList.toggle('touch', isTouchDevice());
  // Wrap all save/add/submit actions with guard() to prevent double-fire.
  // Deliberately NOT wrapped: audioRunSetEngine, audioRunSetRate and
  // audioRunSetMyLines —
  // guard() strips a trailing BUTTON argument (it treats it as the
  // visual-feedback trigger), and all three functions read their value from
  // that element's data-* attributes, so a wrapped call would arrive
  // with no element and silently do nothing. The one state-changing
  // step the engine switch can start — the Pocket model download —
  // runs through the confirm modal, whose executeConfirmAction IS
  // wrapped below.
  const guardedNames = [
    'saveNewBirthday', 'saveEditBirthday', 'removeAvatar',
    'saveNewEvent', 'saveEditEvent',
    'saveNewDraft', 'saveEditedProposal', 'saveNewFlashcard', 'saveEditFlashcard',
    'saveNewText', 'saveEditText', 'saveEditChunk', 'submitFeedback', 'submitTextReview', 'startAudioRun',
    'saveNewFlashDeck', 'saveEditDeck', 'savePaoEntry', 'applyPaoImport',
    'saveNewHabit', 'saveEditHabit', 'saveHabitCompletion', 'addHabitFromInput',
    'saveNewHabitCategory', 'saveEditHabitCategory',
    'promoteHabit',
    'saveNewList', 'saveEditList',
    'saveNewCategory', 'saveEditCategory', 'snoozeFor', 'submitSnooze', 'habitSnoozeFor', 'submitHabitSnooze', 'addTodoToCategory',
    'executeConfirmAction', 'confirmPasteBackup',
    'quickAddDraft', 'quickAddListItem',
  ];
  for (const name of guardedNames) {
    if (typeof window[name] === 'function') window[name] = guard(window[name]);
  }

  initGate();
  document.getElementById('loginForm').addEventListener('submit', e => {
    e.preventDefault();
    doLogin();
  });
  // Hero skip link — jump straight to login
  const heroSkip = document.getElementById('heroSkip');
  if (heroSkip) {
    heroSkip.addEventListener('click', e => {
      e.preventDefault();
      // Smooth-scroll to the gate so the storm transition plays out
      const gate = document.getElementById('gate');
      if (gate) {
        gate.scrollIntoView({ behavior: 'smooth' });
        // Focus the username field after scroll finishes
        setTimeout(() => document.getElementById('username')?.focus(), 800);
      } else {
        hideHero();
        window.scrollTo(0, 0);
        document.getElementById('username')?.focus();
      }
    });
  }

  // ── Setup Guide toggle ──
  const guideLink = document.getElementById('gateGuideLink');
  const guidePanel = document.getElementById('setupGuide');
  const gateBox = document.querySelector('.gate-box');
  const setupBack = document.getElementById('setupBack');
  const setupLocalDone = document.getElementById('setupLocalDone');
  const setupDriveDone = document.getElementById('setupDriveDone');

  function showGuide() {
    hideHero();
    window.scrollTo(0, 0);
    if (gateBox) gateBox.style.display = 'none';
    if (guidePanel) guidePanel.style.display = '';
    document.body.style.overflow = 'hidden';
    history.replaceState(null, '', '#setup');
  }
  function hideGuide() {
    if (guidePanel) guidePanel.style.display = 'none';
    if (gateBox) gateBox.style.display = '';
    document.body.style.overflow = '';
    history.replaceState(null, '', '#login');
  }
  function showSteps(path) {
    const local = document.getElementById('setupLocalSteps');
    const drive = document.getElementById('setupDriveSteps');
    const cardLocal = document.getElementById('setupPathLocal');
    const cardDrive = document.getElementById('setupPathDrive');
    [local, drive].forEach(el => el && (el.style.display = 'none'));
    [cardLocal, cardDrive].forEach(el => el?.classList.remove('active'));
    if (path === 'drive') {
      drive.style.display = ''; cardDrive.classList.add('active');
    } else {
      local.style.display = ''; cardLocal.classList.add('active');
    }
  }

  if (guideLink) guideLink.addEventListener('click', e => { e.preventDefault(); showGuide(); });
  if (setupBack) setupBack.addEventListener('click', hideGuide);
  if (setupLocalDone) setupLocalDone.addEventListener('click', hideGuide);
  if (setupDriveDone) setupDriveDone.addEventListener('click', hideGuide);
  document.getElementById('setupPathLocal')?.addEventListener('click', () => showSteps('local'));
  document.getElementById('setupPathDrive')?.addEventListener('click', () => showSteps('drive'));
  document.getElementById('setupCompareLink')?.addEventListener('click', (e) => { e.preventDefault(); showCompareModal(); });

  // ── Setup wizard: one step at a time ──
  document.querySelectorAll('.setup-steps').forEach(container => {
    const bar = container.querySelector('.setup-progress');
    if (!bar) return;
    const progressDots = bar.querySelectorAll('.setup-progress-step');
    const progressLines = bar.querySelectorAll('.setup-progress-line');
    const contentSteps = container.querySelectorAll('.setup-step[data-step]');
    const doneBtn = container.querySelector(':scope > .setup-done-btn');
    const totalSteps = contentSteps.length;
    if (!totalSteps) return;

    // Create nav buttons
    const nav = document.createElement('div');
    nav.className = 'setup-step-nav';
    const backBtn = document.createElement('button');
    backBtn.className = 'setup-nav-btn';
    backBtn.type = 'button';
    backBtn.textContent = t('setup.back') || 'Back';
    const nextBtn = document.createElement('button');
    nextBtn.className = 'setup-nav-btn setup-nav-next';
    nextBtn.type = 'button';
    nextBtn.textContent = t('setup.next') || 'Next';
    nav.appendChild(backBtn);
    nav.appendChild(nextBtn);
    if (doneBtn) container.insertBefore(nav, doneBtn);
    else container.appendChild(nav);

    function goTo(n) {
      // Show/hide content steps
      contentSteps.forEach(s => {
        s.style.display = parseInt(s.dataset.step) === n ? '' : 'none';
      });
      // Update progress dots + lines
      progressDots.forEach((dot, i) => {
        const sn = i + 1;
        dot.classList.toggle('done', sn < n);
        dot.classList.toggle('active', sn === n);
      });
      progressLines.forEach((line, i) => {
        line.classList.toggle('done', i + 1 < n);
      });
      // Nav visibility
      backBtn.style.display = n <= 1 ? 'none' : '';
      nextBtn.style.display = n >= totalSteps ? 'none' : '';
      if (doneBtn) doneBtn.style.display = n >= totalSteps ? '' : 'none';
    }

    backBtn.addEventListener('click', () => {
      const cur = [...progressDots].findIndex(d => d.classList.contains('active')) + 1;
      if (cur > 1) goTo(cur - 1);
    });
    nextBtn.addEventListener('click', () => {
      const cur = [...progressDots].findIndex(d => d.classList.contains('active')) + 1;
      if (cur < totalSteps) goTo(cur + 1);
    });
    progressDots.forEach((dot, i) => {
      dot.style.cursor = 'pointer';
      dot.addEventListener('click', () => goTo(i + 1));
    });

    goTo(1);
  });

  // Auto-show guide if URL hash is #setup
  if (window.location.hash === '#setup') showGuide();
});

// ===================================================================
// UNLOCK & INIT APP
// ===================================================================
// ===================================================================
// READ-ONLY MODE — Drive auth lost, cached data stays viewable.
// Entered two ways: (1) cold start — createDriveAdapter could not
// obtain a token but an offline-cache snapshot exists, so the app
// boots from the snapshot on a mutation-rejecting adapter;
// (2) mid-session — the Drive adapter reports its token dead.
// Mutations are blocked at every layer: the adapter (from() gate),
// delegation (read-action allowlist), item-utils (drag / inline
// edit / reorder) and guard().
// ===================================================================

/** OAuth failures that mean "no token obtainable" (vs. Drive/API errors). */
function isDriveAuthError(e) {
  const m = String(e?.message || e || '');
  return m.includes('could not obtain auth token') || m.includes('401') ||
    ['google_not_loaded', 'drive_scope_denied', 'access_denied', 'popup_closed',
     'popup_blocked_by_browser', 'popup_failed_to_open', 'interaction_required',
     'unauthorized_client', 'invalid_client', 'idpiframe_initialization_failed',
     'unknown'].includes(m);
}

let pendingReadOnlyBoot = null;

function enterReadOnlyMode({ lastSyncTs = null, onSignIn = null } = {}) {
  if (state.readOnlyMode) return;
  state.readOnlyMode = true;
  if (state.driveAdapter?.setReadOnly) state.driveAdapter.setReadOnly(true);
  showReadOnlyBanner(lastSyncTs, onSignIn);
}

function exitReadOnlyMode() {
  if (!state.readOnlyMode) return;
  state.readOnlyMode = false;
  if (state.driveAdapter?.setReadOnly) state.driveAdapter.setReadOnly(false);
  hideReadOnlyBanner();
}

// Used by delegation.js (classic script, no imports) to explain a block.
window.notifyReadOnly = () => showToast(t('toast.readonly_blocked'), 'info');

// ── Sharing snapshot for the read-only cache ────────────────────
// Mirror the live Drive sharing adapter's state (public groups, the
// per-group item files, the current user + my member id per group)
// into the offline cache, so a cold-start read-only boot can build a
// 'cache' sharing adapter and resolve shared items. Refreshed after
// the initial load, after sharing uploads land, and after remote /
// structural sharing changes — i.e. it always mirrors what the live
// adapter currently shows, the latest online version.
async function snapshotSharingCache() {
  try {
    const email = getStoredDriveEmail();
    if (!email || !state.driveMode) return;
    const blob = await buildSharingCacheBlob(state.sharing);
    if (blob) await cacheSharingSnapshot(driveCacheScope(email), blob);
  } catch (e) { console.warn('sharing cache snapshot:', e); }
}

let _sharingSnapTimer = null;
function scheduleSharingCacheSnapshot() {
  if (_sharingSnapTimer) clearTimeout(_sharingSnapTimer);
  _sharingSnapTimer = setTimeout(() => { _sharingSnapTimer = null; snapshotSharingCache(); }, 1000);
}

async function connect(url, key, mode = 'googledrive', skipDemoChooser = false, { silentAuth = false } = {}) {
  // url/key kept for local REST backend configuration

  let initialSharingLoad = Promise.resolve();
  // Set when this connect boots read-only from the offline cache and the
  // snapshot carried a sharing blob — the init flow then builds a
  // read-only 'cache' sharing adapter from it instead of Drive sharing.
  let readOnlySharingBlob = null;
  const loadInitialSharing = (label = 'sharing') => {
    if (!state.sharing?.loadAll) {
      initialSharingLoad = Promise.resolve();
      return initialSharingLoad;
    }
    initialSharingLoad = state.sharing.loadAll()
      .catch(e => console.warn(`${label} loadAll:`, e));
    return initialSharingLoad;
  };
  const loadSharingAndNotify = (label = 'sharing') => {
    const p = loadInitialSharing(label);
    p.then(() => document.dispatchEvent(new CustomEvent('sharing-changed')));
    return p;
  };

  // For demo mode, resolve the chooser BEFORE any state changes.
  // If the user cancels, nothing was modified — clean exit.
  let demoData = null;
  if (mode === 'demo') {
    const { getDemoData, getEmptyData } = await import('./demo-data.js');
    const lang = getLang();

    if (!skipDemoChooser) {
      const { showDemoChooser } = await import('./demo-chooser.js');
      const choice = await showDemoChooser(lang);
      if (choice.type === 'cancelled') return false;
      demoData = (choice.type === 'custom' && choice.data)
        ? Object.assign(getEmptyData(), choice.data)
        : getDemoData(lang);
    } else {
      demoData = getDemoData(lang);
    }
  }

  // Swap scoped localStorage to the target backend
  swapLsScope(mode);
  // Re-apply theme from the restored scope (may differ from pre-swap)
  const scopedTheme = localStorage.getItem(THEME_KEY);
  applyTheme(scopedTheme || getSystemTheme());

  let adapter;
  if (mode === 'demo') {
    const { createDemoAdapter } = await import('./adapters/demo.js');
    adapter = createDemoAdapter(demoData);
    state.demoAdapter = adapter;
    state.demoMode = true;
    setDemoCategoriesFromData(demoData);
    // Initialize sharing stub so share buttons render
    const { createSharing } = await import('./sharing.js');
    state.sharing = await createSharing('demo');
  } else if (mode === 'googledrive') {
    const { createDriveAdapter, getStoredDriveEmail, requestDriveToken } = await import('./adapters/drive.js');
    const errEl = document.getElementById('loginError');
    const progressEl = document.getElementById('driveProgress');
    const progressText = document.getElementById('driveProgressText');
    const progressFill = document.getElementById('driveProgressFill');
    let bootedReadOnly = false;
    try {
      adapter = await createDriveAdapter(GOOGLE_CLIENT_ID, (ev) => {
        if (!ev) return;
        // Hide error text, show progress bar
        if (errEl) errEl.textContent = '';
        if (progressEl) progressEl.style.display = '';
        if (progressText) progressText.textContent = ev.message || '';
        if (progressFill && ev.total > 0) {
          progressFill.style.width = `${Math.round((ev.progress / ev.total) * 100)}%`;
        } else if (progressFill && !ev.total) {
          // Indeterminate: pulse at 40%
          progressFill.style.width = '40%';
        }
        if (ev.status === 'ready' && progressEl) progressEl.style.display = 'none';
      }, { silent: silentAuth });
    } catch (e) {
      // Auth unobtainable — fall back to the offline-cache snapshot (the
      // latest online version) in read-only mode when a real one exists.
      // The schema_version marker distinguishes a populated snapshot
      // from an empty/never-synced cache.
      if (!isDriveAuthError(e)) throw e;
      const snap = await loadCacheSnapshot(driveCacheScope(getStoredDriveEmail())).catch(() => null);
      const hasSchema = (snap?.tables?.settings || []).some(r => r.key === 'schema_version');
      if (!snap || !hasSchema) throw e;
      // Shared content rides its own snapshot blob (groups + group item
      // files). When present, the init flow builds a read-only 'cache'
      // sharing adapter from it and the pointer rows below resolve
      // against it. When absent, the content-less pointer rows
      // (text/name '') are dropped so shared items don't render as
      // blank rows, matching the unresolved-pointer drop when sharing
      // is initialized.
      readOnlySharingBlob = snap.tables.__sharing__?.[0] || null;
      delete snap.tables.__sharing__;
      if (!readOnlySharingBlob) {
        for (const tbl of SHARING_POINTER_TABLES) {
          if (Array.isArray(snap.tables[tbl])) snap.tables[tbl] = snap.tables[tbl].filter(r => !r.shared_id);
        }
      }
      const { createDemoAdapter } = await import('./adapters/demo.js');
      adapter = wrapReadOnlyAdapter(createDemoAdapter(snap.tables));
      bootedReadOnly = true;
      if (progressEl) progressEl.style.display = 'none';
      // Applied once the app shell is visible (end of connect). Sign-in
      // obtains a fresh token, then reloads into a normal boot — the
      // persisted token makes the silent reconnect succeed.
      pendingReadOnlyBoot = {
        lastSyncTs: snap.latestTs || null,
        onSignIn: async () => {
          try {
            await requestDriveToken(GOOGLE_CLIENT_ID);
            location.reload();
          } catch (_) {
            showToast(t('login.drive_reconnect_failed'), 'error');
          }
        },
      };
    }
    if (!bootedReadOnly) {
      state.driveAdapter = adapter;
      state.driveMode = true;
      // A successful sign-in ends any read-only state carried over from
      // a previous connection in this page session.
      if (state.readOnlyMode) exitReadOnlyMode();
      // Mid-session auth loss → read-only; recovery → back to normal.
      adapter.onAuthStateChange?.((alive) => {
        if (alive) {
          if (state.readOnlyMode) {
            exitReadOnlyMode();
            adapter.pollNow?.();
            refreshCurrentView();
          }
        } else {
          enterReadOnlyMode({ onSignIn: () => adapter.reauth() });
        }
      });
    }

  } else if (mode === 'local') {
    adapter = createRestAdapter(url);
    // Test connection with raw adapter BEFORE wrapping with offline cache
    const { error } = await adapter.from('todos').select('id').limit(1);
    if (error) {
      console.warn('[DeLaClaw] local check failed:', error);
      const st = error.status || error.statusCode;
      const m = String(error.message || '').toLowerCase();
      const d = String(error.details || '').toLowerCase();
      const missing = st === 404 || m.includes('does not exist') || d.includes('does not exist') || m.includes('not found') || m.includes('could not find') || m.includes('schema');
      if (missing) {
        const e = new Error('schema_missing');
        e.orig = error;
        throw e;
      }
      throw new Error('Connection failed');
    }
    const scopeRef = url.replace(/^https?:\/\//, '');
    adapter = wrapWithOfflineCache(adapter, `local:${scopeRef}`);
  }
  db.setAdapter(adapter);

  // Switching to a non-Drive backend ends any read-only state carried
  // over from a previous Drive connection in this page session.
  if (state.readOnlyMode && mode !== 'googledrive') exitReadOnlyMode();

  // Calendar event-ID migration gate (Drive mode only): the app shell stays
  // hidden until the gcal_sync ledger is migrated to deterministic event
  // IDs. 'deferred' throws and returns to the login screen, like the schema
  // migrations — no app access with an unmigrated ledger.
  if (state.driveMode) {
    const { initCalSync, migrateEventIdsToDeterministic } = await import('./calendar-sync.js');
    initCalSync(adapter.getToken);
    const progressEl = document.getElementById('driveProgress');
    const progressText = document.getElementById('driveProgressText');
    const progressFill = document.getElementById('driveProgressFill');
    if (progressEl) {
      progressEl.style.display = '';
      if (progressText) progressText.textContent = t('cal_sync.migrating');
      if (progressFill) progressFill.style.width = '40%';
    }
    let migResult = 'deferred';
    try {
      migResult = await migrateEventIdsToDeterministic();
    } finally {
      if (progressEl) progressEl.style.display = 'none';
    }
    if (migResult === 'deferred') throw new Error('cal_migration_failed');
  }

  // Flush pending Drive saves and stop polling on page close
  if (mode === 'googledrive' && adapter.forceSave) {
    window.addEventListener('beforeunload', () => {
      // Force-save first, then clean up — destroy() clears timers
      adapter.forceSave().catch(() => {});
      if (state.sharing?.forceSave) state.sharing.forceSave().catch(() => {});
      if (adapter.destroy) adapter.destroy();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        // Flush when tab goes background (mobile doesn't reliably fire beforeunload)
        adapter.forceSave().catch(() => {});
        if (state.sharing?.forceSave) state.sharing.forceSave().catch(() => {});
      }
    });
    // Poll on window focus (catches desktop window switching, not just tab switching)
    window.addEventListener('focus', () => {
      if (adapter.pollNow) {
        console.log('[DeLaClaw] window focused, polling now');
        adapter.pollNow();
      }
    });
  }

  document.getElementById('gate').style.display = 'none';
  document.getElementById('gateToolbar').style.display = 'none';
  hideHero();
  document.getElementById('app').classList.add('active');

  // Cold-start read-only boot: the banner goes up only once the app
  // shell is visible (it prepends to body and offsets the app layout).
  if (pendingReadOnlyBoot) {
    const boot = pendingReadOnlyBoot;
    pendingReadOnlyBoot = null;
    enterReadOnlyMode(boot);
  }

  // The migration gate turns calendar sync off when the Calendar scope is
  // missing/revoked (instead of blocking the app forever) — tell the user
  // how to re-enable it.
  if (state.driveMode) {
    try {
      const { data } = await state.db.from('settings').select('value').eq('key', 'gcal_scope_missing').single();
      if (data?.value === 'true') {
        await state.db.from('settings').delete().eq('key', 'gcal_scope_missing');
        showToast(t('cal_sync.scope_disabled'), 'error');
      }
    } catch (_) {}
  }

  // Re-render logos now that the app is visible and layout is computed
  initLogos();

  // Footer backend badge — clickable for backends with a meaningful external URL
  const footerBackend = document.getElementById('footerBackend');
  if (footerBackend && LOGOS[mode]) {
    const logo = LOGOS[mode](14);
    const label = LABELS[mode] || mode;
    let href = null;
    if (mode === 'googledrive') {
      const fid = state.driveAdapter?.driveFolderId;
      // Drive folder ID: allowlist alphanumeric + -_ (Google ID format)
      if (fid && /^[\w-]+$/.test(fid)) {
        href = `https://drive.google.com/drive/folders/${fid}`;
      } else {
        href = 'https://drive.google.com';
      }
    }
    // Safe DOM: href set via property, logo is trusted SVG from LOGOS
    footerBackend.textContent = '';
    if (href && /^https:\/\/drive\.google\.com\//.test(href)) {
      const a = document.createElement('a');
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener';
      a.innerHTML = `${logo} <span>${label} ↗</span>`;
      footerBackend.appendChild(a);
    } else {
      footerBackend.innerHTML = `${logo} <span>${label}</span>`;
    }
  }


  // Load user settings from DB (before tab visibility / view restore)
  await loadSettings();

  // Init calendar sync module (for Drive and Demo backends only)
  if (state.demoMode || state.driveMode) {
    initCalSync(state.driveMode ? adapter.getToken : null);
    // Hook calendar sync to Drive flush so they stay coupled
    if (state.driveMode) {
      adapter._markCalDirty = markCalDirty;
      state.markCalDirty = markCalDirty; // shared-sync fingerprint diff marks pointers dirty directly
      state.syncCalendarTable = syncCalendarTable; // shared-sync drives the calendar directly: renames/remote edits touch no local row, so no flush would consume the dirty marks
      adapter._onTableFlushed = (table) => {
        (async () => {
          // A 412 merge can bring in a second pointer planted by another
          // device. Repair before the calendar mirror reads the table.
          const repair = {
            todos: [repairSharedTodoPointers, refreshTodos],
            habits: [repairSharedHabitPointers, refreshHabits],
            list_items: [repairSharedListItemPointers, refreshLists],
            events: [repairSharedEventPointers, refreshEvents],
          }[table];
          if (repair && state.sharing) {
            const { changed } = await repair[0]();
            // External, and not awaited: a merge repair repaints under
            // nobody's hands, and a held repaint must not hold the
            // calendar sync below it either.
            if (changed) repair[1](false, { external: true }).catch(e => console.warn('repair refresh:', e));
          }
          // Category table flush → sync the corresponding item table
          const itemTable = CAT_TABLE_TO_ITEM_TABLE[table];
          await syncCalendarTable(itemTable || table);
        })().catch(e => console.warn('Table flush follow-up:', e));
      };
    }
    // No full sync on page load — trust calendar is already synced.
    // Full push only happens on first enable (toggleCalSync).
    // The deterministic event-ID migration runs as a login gate in connect()
    // (before the app shell shows); nothing to do here.
  }

  // Restore view early (before async refreshes) to avoid flash
  applyTabVisibility();
  const validViews = VALID_VIEWS;
  const rawHash = location.hash.replace('#', '');
  const isSettingsHash = location.hash === '#settings' || location.hash.startsWith('#settings/');
  const hashView = validViews.includes(rawHash) ? rawHash : null;
  let savedView = hashView || localStorage.getItem(CURRENT_VIEW_KEY) || 'welcome';
  if (!isTabVisible(savedView)) {
    const firstVisible = getVisibleTabs()[0];
    savedView = firstVisible ? firstVisible.key : 'welcome';
  }
  switchView(savedView, isSettingsHash || !!parseDeepLink(location.hash) || location.hash === ANNOUNCE_TIPS_HASH || !!parseGamesHash(location.hash) || !!parseGroupGameHash(location.hash));
  // A deep-link hash must survive this switchView: its hash sync would
  // otherwise replace #type/id with #<view> before handleStartupDeepLink
  // (after data load) reads it, so a cold-pasted link would never navigate.

  // Listen for back/forward navigation
  window.addEventListener('hashchange', () => {
    const hash = location.hash;
    // Settings deep links
    if (hash === '#settings' || hash.startsWith('#settings/')) {
      // The Settings → Sharing pane was removed — sharing lives in the Group tab
      if (hash === '#settings/sharing') { location.hash = '#groups'; return; }
      const pane = hash.split('/')[1] || 'general';
      const modal = document.getElementById('settingsModal');
      if (!modal?.classList.contains('visible')) openSettings(pane);
      else if (SETTINGS_PANES.includes(pane)) switchSettingsPane(pane);
      return;
    }
    // Close settings if navigating away
    const settingsModal = document.getElementById('settingsModal');
    if (settingsModal?.classList.contains('visible')) closeSettings();
    if (hash === ANNOUNCE_TIPS_HASH) {
      navigateToAnnounceTips();
      return;
    }
    const gamesHashTarget = parseGamesHash(hash);
    if (gamesHashTarget) {
      navigateToAnnounceGame(gamesHashTarget);
      return;
    }
    const groupGameTarget = parseGroupGameHash(hash);
    if (groupGameTarget) {
      navigateToGroupGame(groupGameTarget);
      return;
    }
    const deepLink = parseDeepLink(hash);
    if (deepLink) {
      navigateToItem(deepLink.type, deepLink.id);
      return;
    }
    const raw = hash.replace('#', '');
    if (raw === 'birthdays') { location.hash = '#calendar'; return; } // birthdays page → calendar
    const h = validViews.includes(raw) ? raw : 'welcome';
    if (h !== state.currentView) switchView(h);
  });

  // Calendar sync auto-enable: if Calendar scope was granted at sign-in
  // and the user has never had calendar sync set (key absent), enable it.
  // Once the key exists (true or false), the user's choice is respected.
  if (state.driveMode && state.driveAdapter?.calendarScopeGranted) {
    const { data: syncSetting } = await state.db.from('settings').select('value').eq('key', 'gcal_sync_enabled');
    const keyExists = syncSetting && syncSetting.length > 0;
    if (!keyExists) {
      try {
        const calId = await enableCalSync();
        if (calId) {
          showToast(t('cal_sync.enabled'), 'success');
          await updateCalSyncUI();
          await reconcileCalendar();
        }
      } catch (e) {
        console.warn('Calendar sync auto-enable failed:', e);
      }
    }
  }

  dismissSchemaBanner();
  recordDailyVisit();

  // Clean up any legacy localStorage ideas (one-time)
  localStorage.removeItem(IDEAS_KEY);

  // Realtime subscription (skip for demo/googledrive — no Postgres backend)
  // Debounce: bulk sort_order updates emit one event per row; collapse into a single refresh.
  function debouncedHandler(fn, ms = 300) {
    let timer = null;
    return () => { clearTimeout(timer); timer = setTimeout(fn, ms); };
  }
  if (mode !== 'demo' && mode !== 'googledrive') {
    state.db.channel('tasks-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'todos' }, debouncedHandler(() => refreshTodos(false, { external: true }).then(() => markLastUpdated())))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'habits' }, debouncedHandler(() => refreshHabits(false, { external: true }).then(() => markLastUpdated())))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'habit_completions' }, debouncedHandler(() => refreshHabits(false, { external: true }).then(() => markLastUpdated())))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'birthdays' }, debouncedHandler(() => refreshBirthdays(false, { external: true }).then(() => markLastUpdated())))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'flashcards' }, debouncedHandler(() => refreshFlashcards(false, { external: true }).then(() => markLastUpdated())))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'flashcard_notes' }, debouncedHandler(() => refreshFlashcards(false, { external: true }).then(() => markLastUpdated())))
      .subscribe();
  }

  // ── Sharing resilience event listeners (must be registered before any loadAll fires) ──
  document.addEventListener('sharing-group-unreachable', (e) => {
    const name = e.detail?.groupName || '';
    showToast(t('sharing.group_unreachable', name), 'info');
    renderGroups(false, { external: true });
  });
  document.addEventListener('sharing-group-deletion-confirm', async (e) => {
    const { groupId, groupName } = e.detail || {};
    if (!groupId) return;
    showConfirmAction(
      t('sharing.group_confirm_delete_title'),
      t('sharing.group_confirm_delete_msg', groupName),
      async () => {
        await state.sharing.confirmGroupDeletion(groupId);
        renderGroups();
      },
      null,
      {
        btnText: t('sharing.group_confirm_remove_btn'),
        cancelLabel: t('sharing.group_confirm_keep_btn'),
        variant: 'neutral',
        iconSvg: lucideIcon('wifi-off', 24, 'currentColor'),
        onCancel: () => {
          state.sharing.keepGroup(groupId);
          renderGroups();
        },
      }
    );
  });
  document.addEventListener('sharing-group-recovered', () => {
    renderGroups(false, { external: true });
  });

  // Drive: wire poll-based change detection to the same refresh functions
  if (mode === 'googledrive' && state.driveAdapter) {
    // Personal polls are where a pointer planted by another device first
    // becomes visible beside this device's — repair before rendering.
    // Every table a view paints, categories and Memory's texts/PAO
    // included — an unmapped table was an external change dropped in
    // every state, not just mid-edit. The rest paints nothing:
    // settings reloads state only, and projects/tasks/prompts,
    // daily_visits (read on Settings open), gcal_sync, agent_grants
    // and groups (the sharing poll owns it) have no view to repaint.
    const ext = { external: true };
    const driveRefreshMap = {
      todos: async () => { if (state.sharing) await repairSharedTodoPointers(); await refreshTodos(false, ext); },
      todo_categories: () => refreshTodos(false, ext),
      habits: async () => { if (state.sharing) await repairSharedHabitPointers(); await refreshHabits(false, ext); },
      habit_categories: () => refreshHabits(false, ext),
      habit_completions: () => refreshHabits(false, ext),
      birthdays: () => refreshBirthdays(false, ext),
      events: async () => { if (state.sharing) await repairSharedEventPointers(); await refreshEvents(false, ext); },
      flashcards: () => refreshFlashcards(false, ext),
      flashcard_notes: () => refreshFlashcards(false, ext),
      flashcard_decks: () => refreshFlashcards(false, ext),
      texts: () => refreshFlashcards(false, ext),
      text_line_progress: () => refreshFlashcards(false, ext),
      pao_entries: () => refreshFlashcards(false, ext),
      pao_stats: () => refreshFlashcards(false, ext),
      lists: async () => { if (state.sharing) await repairSharedListItemPointers(); await refreshLists(false, ext); },
      list_items: async () => { if (state.sharing) await repairSharedListItemPointers(); await refreshLists(false, ext); },
      settings: () => loadSettings(),
    };
    state.driveAdapter._onExternalChange = (table) => {
      // No isEditing() return: that dropped the change outright. Each
      // view's gate holds its repaint while an interaction runs and
      // replays it, coalesced, when it ends (js/refresh-cooldown.js).
      // Pointer repair is data-only and runs either way.
      const fn = driveRefreshMap[table];
      if (fn) fn().then(() => markLastUpdated()).catch(e => console.warn('Drive refresh error:', e));
      else markLastUpdated();
    };

    // Wire up Drive sharing module
    state.sharingInitFailed = false;
    try {
      const { createSharing } = await import('./sharing.js');
      state.sharing = await createSharing('googledrive', {
        getToken: () => state.driveAdapter.getToken(),
        personalFolderId: state.driveAdapter.driveFolderId,
        capabilities: {
          openJoinPicker: (folderId) => state.driveAdapter.openSharedFolderPicker(folderId),
        },
        db: state.db,
        // Drive the sync bar for sharing uploads too (pending -> uploading -> synced)
        onSyncActivity: (active, error) => {
          if (active === true) state.driveAdapter.syncStart();
          else if (active === false) state.driveAdapter.syncEnd(error || false);
          state.driveAdapter.notifySharingState();
          // A landed sharing upload is new "latest online version" —
          // refresh the read-only cache's sharing snapshot.
          if (active === false && !error) scheduleSharingCacheSnapshot();
        },
      });
      state.driveAdapter.setSharingAdapter?.(state.sharing);
      loadInitialSharing('sharing');
      initialSharingLoad.then(() => snapshotSharingCache());
      // Ledger reconciliation: heal items whose calendar event was created
      // but whose gcal_sync entry was lost (or never written) before the
      // sharing poll starts driving its own calendar syncs.
      try { await reconcileCalendarLedger(); } catch (e) { console.warn('Calendar ledger reconciliation:', e); }
      state.sharing.startPolling();
      state.sharing.onUpdate((event, detail) => {
        // Local item mutations (item-*) are already rendered optimistically
        // by their callers; re-broadcasting them as sharing-changed would
        // round-trip through syncShared* -> refresh* and tear down in-flight
        // inline edits and drags. Only remote changes (poll's items-changed)
        // and structural events need the re-sync.
        // Conversation events are the Group tab's own: no pointer sync
        // reads a message, and re-broadcasting one would re-sync every
        // item type on each send and each 4s poll. The snapshot below
        // still takes them — the log belongs in the offline cache.
        if (!event.startsWith('item-') && event !== 'messages-changed' && event !== 'read-cursors-changed') {
          document.dispatchEvent(new CustomEvent('sharing-changed'));
        }
        // Remote / structural changes are new "latest online version" —
        // refresh the read-only cache's sharing snapshot. (Local item-*
        // events fire at staging time; their snapshot happens when the
        // upload lands, via onSyncActivity above.)
        if (!event.startsWith('item-')) scheduleSharingCacheSnapshot();
        if (event === 'member-joined' && detail?.member) {
          const name = detail.member.display_name || '';
          showToast(t('sharing.member_joined', name, detail.group?.name || ''), 'success');
        }
        if (event === 'attachment-grants-swept' && detail?.members?.length) {
          const names = detail.members.map(m => m.name).filter(Boolean).join(', ');
          showToast(t('sharing.attachments_shared_with_new_member', names || String(detail.members.length), detail.group?.name || ''), 'success');
        }
      });

    } catch (e) { console.warn('sharing init:', e); state.sharingInitFailed = true; }
  } else if (mode === 'googledrive' && readOnlySharingBlob) {
    // Read-only boot: sharing resolves from the cached group snapshot —
    // groups and shared items render, every mutation rejects. No Drive
    // sharing, no polling, no calendar ledger work (needs a token).
    state.sharingInitFailed = false;
    try {
      const { createSharing } = await import('./sharing.js');
      state.sharing = await createSharing('cache', { snapshot: readOnlySharingBlob });
      loadInitialSharing('sharing');
    } catch (e) { console.warn('sharing cache init:', e); state.sharingInitFailed = true; }
  }


  // Ensure shared groups/items are loaded before the first feature refresh.
  // Otherwise local shared pointers render as blank rows until the next poll.
  await initialSharingLoad;
  // Unread counts and the conversation's events, before the Group tab
  // is ever opened.
  initGroupConversation();

  // Initialize TODOs
  initTodoModals();
  if (state.sharing) await syncSharedTodos();
  await refreshTodos();

  // Initialize Habits
  initHabitModals();
  if (state.sharing) await syncSharedHabits();
  await refreshHabits();

  // Initialize Birthdays
  initBirthdayModals();
  await refreshBirthdays();

  // Initialize Events
  initEventModals();
  if (state.sharing) await syncSharedEvents();
  await refreshEvents();

  // Initialize Flashcards
  initFlashcardModals();
  await refreshFlashcards();

  // Initialize Lists
  initListModals();
  if (state.sharing) await syncSharedListItems();
  await refreshLists();

  // Re-render Welcome now that all data (birthdays, habits, flashcards…) is loaded.
  // The initial switchView() call above rendered Welcome before async data was ready.
  if (state.currentView === 'welcome') {
    await refreshWelcome();
    renderWelcome();
  }

  // Same for the Group tab: the early switchView() rendered it before the
  // sharing groups finished loading (loadAll emits no event on initial load),
  // so re-render now that getAllGroups() is populated.
  if (state.currentView === 'groups') renderGroups();

  markLastUpdated();

  // Deep-link navigation on startup — all page data is loaded, no retry loop needed
  handleStartupDeepLink();

  // Listen for sharing updates (Drive sharing module polls and fires sharing-changed)
  document.addEventListener('sharing-changed', async () => {
    try {
      // Each sync reports whether anything affecting the display changed
      // (pointer created/deleted/repaired, or shared content updated) —
      // refresh only the views that need it.
      // Syncs first (data only), repaints after and unawaited: each is
      // external, so a view held by an interaction must neither tear
      // it down nor block the other types' syncs behind the edit.
      const repaint = [];
      if (await syncSharedTodos()) repaint.push(refreshTodos);
      if (await syncSharedHabits()) repaint.push(refreshHabits);
      if (await syncSharedListItems()) repaint.push(refreshLists);
      if (await syncSharedEvents()) repaint.push(refreshEvents);
      for (const fn of repaint) fn(false, { external: true }).catch(e => console.warn('sharing refresh:', e));
    } catch (e) {
      console.warn('sharing refresh:', e);
    }
    // Update footer groups count
    const footerGc = document.getElementById('footerGroupCount');
    if (footerGc && state.sharing) {
      const gc = state.sharing.getAllGroups().length;
      footerGc.innerHTML = `${lucideIcon('users', 14)} ${gc} group${gc !== 1 ? 's' : ''}`;
    }
  });

  // A birthday added from the Welcome page must appear in its Upcoming
  // Birthdays bucket right away when it falls in the next 7 days —
  // refreshBirthdays only re-renders the Calendar tab itself.
  document.addEventListener('birthdays-changed', () => {
    if (state.currentView === 'welcome') {
      refreshWelcome().then(() => renderWelcome());
    }
  });

  // Notify the user when a joined group becomes unreachable (removed by the
  // creator, or the group was deleted): its item pointers were purged.
  document.addEventListener('sharing-group-removed-remotely', (e) => {
    const { groupName = '' } = e.detail || {};
    showToast(t('sharing.group_no_longer_accessible', groupName), 'info');
  });

  // Show demo banner if in demo mode
  if (mode === 'demo') initDemoBanner();

  // Offer PWA install on phones/tablets when not already installed.
  // In demo mode this stacks below the demo banner (see install-banner CSS).
  maybeShowInstallBanner();
}


// ===================================================================
// DEMO BANNER
// ===================================================================
function initDemoBanner() {
  // Remove any existing banner
  document.querySelector('.demo-banner')?.remove();

  const banner = document.createElement('div');
  banner.className = 'demo-banner';

  const left = document.createElement('span');
  left.textContent = t('demo.banner');

  const right = document.createElement('div');
  right.className = 'demo-banner-right';

  // Toggle demo data / empty
  const toggleBtn = document.createElement('button');
  toggleBtn.textContent = t('demo.show_empty');
  let showingData = true;
  toggleBtn.addEventListener('click', async () => {
    const { getDemoData, getEmptyData } = await import('./demo-data.js');
    if (showingData) {
      const empty = getEmptyData();
      state.demoAdapter.reseed(empty);
      setDemoCategoriesFromData(empty);
      toggleBtn.textContent = t('demo.show_data');
    } else {
      const data = getDemoData(getLang());
      state.demoAdapter.reseed(data);
      setDemoCategoriesFromData(data);
      toggleBtn.textContent = t('demo.show_empty');
    }
    showingData = !showingData;
    await refreshTodos();
    await refreshHabits();
    await refreshBirthdays();
    await refreshEvents();
    await refreshFlashcards();
    await refreshLists();
    refreshWelcome();
  });

  // Start my own space — leave demo for the setup guide
  const startOwnBtn = document.createElement('button');
  startOwnBtn.className = 'demo-banner-start';
  startOwnBtn.textContent = t('demo.start_own');
  startOwnBtn.addEventListener('click', () => {
    clearStayConnectedCreds();
    location.hash = '#setup';
    location.reload();
  });

  // Exit demo
  const exitBtn = document.createElement('button');
  exitBtn.textContent = t('demo.exit');
  exitBtn.addEventListener('click', () => disconnect());

  right.appendChild(toggleBtn);
  right.appendChild(startOwnBtn);
  right.appendChild(exitBtn);
  banner.appendChild(left);
  banner.appendChild(right);
  document.body.prepend(banner);
  document.body.classList.add('demo-mode');
  // Measure actual banner height and expose as CSS variable
  requestAnimationFrame(() => {
    document.body.style.setProperty('--demo-banner-h', banner.offsetHeight + 'px');
  });
}

function removeDemoBanner() {
  document.querySelector('.demo-banner')?.remove();
  document.body.classList.remove('demo-mode');
  document.body.style.removeProperty('--demo-banner-h');
}


// ===================================================================
// PURGE ITEMS OF AN UNREACHABLE GROUP (no dialog)
// ===================================================================
// 'sharing-group-purge-items' is dispatched by the sharing adapter when a
// joined group's folder becomes unreachable (member removed or group
// deleted): local item pointers are deleted outright, with no dialog.
document.addEventListener('sharing-group-purge-items', async (e) => {
  const groupId = e.detail?.groupId;
  if (!groupId || !state.db) return;
  try {
    for (const table of SHARING_POINTER_TABLES) {
      await state.db.from(table).delete().eq('shared_group_id', groupId);
    }
  } catch (err) { console.warn('sharing purge items:', err); return; }
  // The syncs can't see this deletion (the group is already gone from
  // memory), so refresh the views directly instead of relying on the
  // sharing-changed handler below. Forced past the refresh cooldown,
  // like every local pointer write the sync cannot see (refreshItemView
  // in sharing-ui.js): a reload left to trail the cooldown, or to wait
  // out an edit, would keep the purged group's items on screen.
  await refreshTodos(true);
  await refreshHabits(true);
  await refreshLists(true);
  await refreshEvents();
  document.dispatchEvent(new CustomEvent('sharing-changed'));
});


// ===================================================================
// INSTALL BANNER (PWA)
// ===================================================================
const INSTALL_DISMISS_KEY = 'claw_cc_install_dismissed';

// How-to-install YouTube Shorts, per platform (same videos embedded in the docs).
const INSTALL_VIDEOS = {
  ios: 'uRh2HcT_KcY',      // iPhone — Safari Share → Add to Home Screen
  android: '54JBnBFZM_I',  // Android — Chrome → Add to Home Screen
};

function isIOSDevice() {
  return /iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

/**
 * Show an "install the app" banner when the user is on a phone or tablet,
 * is NOT already running the installed PWA, and hasn't dismissed it before.
 * Android/Chromium gets a native install button (beforeinstallprompt).
 * Both platforms get a "Watch how" action that opens the matching install
 * video in an in-app lightbox (iOS has no programmatic install, so the video
 * is its primary path).
 */
function maybeShowInstallBanner() {
  if (isInstalledPWA()) return;                 // already installed — nothing to do
  if (deviceClass() === 'computer') return;     // laptops/desktops excluded
  if (localStorage.getItem(INSTALL_DISMISS_KEY) === '1') return; // user said not now
  if (document.getElementById('installBanner')) return;

  const isIOS = isIOSDevice();
  // Android/Chromium native install: if the event hasn't arrived yet, wait for
  // it before showing (so the Install button is live). iOS shows immediately.
  if (!isIOS && !window.__bipEvent) {
    window.addEventListener('bip-ready', () => maybeShowInstallBanner(), { once: true });
    return;
  }

  const banner = document.createElement('div');
  banner.id = 'installBanner';
  banner.className = 'install-banner';

  const left = document.createElement('span');
  left.className = 'install-banner-msg';
  left.textContent = t('install.banner');

  const right = document.createElement('div');
  right.className = 'install-banner-right';

  // Native install button — Android/Chromium only (iOS has no programmatic install)
  if (!isIOS) {
    const installBtn = document.createElement('button');
    installBtn.className = 'install-banner-go';
    installBtn.textContent = t('install.btn');
    installBtn.addEventListener('click', async () => {
      const evt = window.__bipEvent;
      if (!evt) { removeInstallBanner(); return; }
      evt.prompt();
      try { await evt.userChoice; } catch (e) {}
      delete window.__bipEvent;
      removeInstallBanner();
    });
    right.appendChild(installBtn);
  }

  // "Watch how" — opens the platform-matched install video in a lightbox.
  // On iOS this is the primary (and only) action, so style it accordingly.
  const watchBtn = document.createElement('button');
  watchBtn.textContent = t('install.watch');
  if (isIOS) watchBtn.className = 'install-banner-go';
  watchBtn.addEventListener('click', () => showInstallHowModal(isIOS ? 'ios' : 'android'));
  right.appendChild(watchBtn);

  const dismissBtn = document.createElement('button');
  dismissBtn.textContent = t('install.dismiss');
  dismissBtn.addEventListener('click', () => {
    localStorage.setItem(INSTALL_DISMISS_KEY, '1');
    removeInstallBanner();
  });
  right.appendChild(dismissBtn);

  banner.appendChild(left);
  banner.appendChild(right);
  document.body.prepend(banner);
  document.body.classList.add('install-mode');
  requestAnimationFrame(() => {
    document.body.style.setProperty('--install-banner-h', banner.offsetHeight + 'px');
  });

  // If the app gets installed while the banner is up, clear it.
  window.addEventListener('app-installed', removeInstallBanner, { once: true });
}

function removeInstallBanner() {
  document.getElementById('installBanner')?.remove();
  document.body.classList.remove('install-mode');
  document.body.style.removeProperty('--install-banner-h');
}

/** Lightbox that plays the platform-matched install Short inside the app. */
function showInstallHowModal(platform) {
  const videoId = INSTALL_VIDEOS[platform] || INSTALL_VIDEOS.ios;
  document.getElementById('installHowModal')?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'installHowModal';
  overlay.className = 'modal-overlay visible';
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeInstallHowModal(); });

  const modal = document.createElement('div');
  modal.className = 'modal install-how-modal';

  const h2 = document.createElement('h2');
  h2.textContent = t('install.how_title');

  const frameWrap = document.createElement('div');
  frameWrap.className = 'install-how-video';
  const iframe = document.createElement('iframe');
  iframe.src = `https://www.youtube.com/embed/${videoId}?autoplay=1&rel=0`;
  iframe.title = t('install.how_title');
  iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
  iframe.allowFullscreen = true;
  iframe.setAttribute('frameborder', '0');
  frameWrap.appendChild(iframe);

  const actions = document.createElement('div');
  actions.className = 'modal-actions';
  const closeBtn = document.createElement('button');
  closeBtn.className = 'btn';
  closeBtn.textContent = t('common.close') || 'Close';
  closeBtn.addEventListener('click', closeInstallHowModal);
  actions.appendChild(closeBtn);

  modal.appendChild(h2);
  modal.appendChild(frameWrap);
  modal.appendChild(actions);
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
}

function closeInstallHowModal() {
  // Removing the iframe stops playback.
  document.getElementById('installHowModal')?.remove();
}

async function onLangSwitchDemo(lang) {
  if (!state.demoMode || !state.demoAdapter) return;
  const { getDemoData } = await import('./demo-data.js');
  const data = getDemoData(lang);
  state.demoAdapter.reseed(data);
  setDemoCategoriesFromData(data);
  await refreshTodos();
  await refreshHabits();
  await refreshBirthdays();
  await refreshEvents();
  await refreshFlashcards();
  refreshWelcome();
  // Re-render banner text
  initDemoBanner();
}


// ===================================================================
// HEADER MENU (3-dot dropdown)
// ===================================================================
function applyLang() {
  // Highlight active language in menu
  const lang = getLang();
  document.querySelectorAll('.header-menu-lang-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.lang === lang);
  });
  // Highlight active language in gate toolbar
  document.querySelectorAll('.gate-lang-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.lang === lang);
  });
  updateStaticLabels();
}

function initHeaderMenu() {
  const menu = document.getElementById('headerMenu');
  const toggle = document.getElementById('headerMenuToggle');
  const dropdown = document.getElementById('headerMenuDropdown');
  if (!menu || !toggle || !dropdown) return;

  // Toggle dropdown
  toggle.addEventListener('click', (e) => {
    e.stopPropagation();
    menu.classList.toggle('open');
    // Update theme icon/label when opening
    if (menu.classList.contains('open')) updateMenuThemeItem();
  });

  // Language buttons (header menu)
  dropdown.querySelectorAll('.header-menu-lang-btn').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const lang = btn.dataset.lang;
      if (lang && lang !== getLang()) {
        setLang(lang);
        applyLang();
        await onLangSwitchDemo(lang);
        reRenderCurrentView();
      }
    });
  });

  // Language buttons (settings modal)
  document.querySelectorAll('.settings-lang-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const lang = btn.dataset.lang;
      if (lang && lang !== getLang()) {
        setLang(lang);
        applyLang();
        await onLangSwitchDemo(lang);
        reRenderCurrentView();
      }
    });
  });

  // Theme toggle
  document.getElementById('menuThemeToggle').addEventListener('click', (e) => {
    e.stopPropagation();
    toggleTheme();
    updateMenuThemeItem();
  });

  // Settings
  document.getElementById('menuSettings').addEventListener('click', (e) => {
    e.stopPropagation();
    menu.classList.remove('open');
    openSettings();
  });

  // Disconnect
  document.getElementById('menuDisconnect').addEventListener('click', () => {
    disconnect();
  });

  // Close on outside click
  document.addEventListener('click', () => menu.classList.remove('open'));
  menu.addEventListener('click', (e) => e.stopPropagation());
}

function updateMenuThemeItem() {
  const current = document.documentElement.getAttribute('data-theme') || getSystemTheme();
  const iconEl = document.getElementById('menuThemeIcon');
  if (iconEl) iconEl.innerHTML = current === 'light' ? lucideIcon('sun', 16) : lucideIcon('moon', 16);
  const themeSwitch = document.getElementById('themeToggle');
  if (themeSwitch) themeSwitch.classList.toggle('checked', current === 'dark');
  // Update gate theme button icon
  const gateBtn = document.getElementById('gateThemeBtn');
  if (gateBtn) gateBtn.innerHTML = current === 'light' ? lucideIcon('sun', 16) : lucideIcon('moon', 16);
}

function reRenderCurrentView() {
  const view = state.currentView;
  if (view === 'welcome') renderWelcome();
  else if (view === 'todos') renderTodos();
  else if (view === 'habits') renderHabits();
  else if (view === 'calendar') renderCalendar();
  else if (view === 'flashcards') renderFlashcards();
  else if (view === 'lists') renderLists();
  else if (view === 'groups') renderGroups();
}

function updateStaticLabels() {
  // Nav tabs
  const tabLabels = { tabWelcome: 'nav.today', tabTodos: 'nav.todos', tabHabits: 'nav.habits',
    tabCalendar: 'nav.calendar', tabFlashcards: 'nav.flashcards', tabLists: 'nav.lists', tabGroups: 'nav.groups' };
  for (const [id, key] of Object.entries(tabLabels)) {
    const el = document.getElementById(id);
    if (el) {
      // Keep the icon SVG, wrap text label in <span class="tab-label">
      const svg = el.querySelector('svg');
      const svgHtml = svg ? svg.outerHTML : '';
      el.innerHTML = svgHtml + ' <span class="tab-label">' + t(key) + '</span>'
        + (id === 'tabGroups' ? '<span class="tab-badge" hidden><span class="tab-badge-num"></span></span>' : '');
    }
  }
  updateGroupUnreadCounts(); // the label rewrite above took the tab chip with it
  // Login — re-apply all mode-specific labels (hint, button, url/key labels, visibility)
  const loginMode = getSelectedMode();
  switchBackendMode(loginMode);
  const stayLabel = document.querySelector('.stay-connected-label span');
  if (stayLabel) stayLabel.textContent = t('login.stay_connected');
  // Search inputs
  const searchMap = {
    'todosView': 'common.search',
    'habitsView': 'common.search',
    'flashcardsView': 'flashcards.search_placeholder',
    'listsView': 'lists.search_placeholder',
    'calendarView': 'common.search',
  };
  for (const [viewId, key] of Object.entries(searchMap)) {
    const view = document.getElementById(viewId);
    if (view) {
      const input = view.querySelector('.page-search');
      if (input) input.placeholder = t(key) + '…';
      const toggle = view.querySelector('.search-toggle');
      if (toggle) toggle.title = t('common.search');
    }
  }
  // Todo filters
  const todoFilterMap = { pending: 'todos.pending' };
  document.querySelectorAll('#todoFilters .filter-btn').forEach(btn => {
    const f = btn.dataset.filter;
    if (todoFilterMap[f]) btn.textContent = t(todoFilterMap[f]);
  });
  // Todo sort
  const todoSort = document.getElementById('todoSortBy');
  if (todoSort) {
    todoSort.options[0].text = t('todos.sort_manual');
    todoSort.options[1].text = t('todos.sort_due');
    todoSort.options[2].text = t('todos.sort_priority');
    todoSort.options[3].text = t('todos.sort_created');
  }
  // Habit filters
  const habitFilterMap = { all: 'habits.filter_all', overdue: 'habits.filter_overdue', today: 'habits.filter_today', tomorrow: 'habits.filter_tomorrow' };
  document.querySelectorAll('#habitFilters .filter-btn').forEach(btn => {
    const f = btn.dataset.filter;
    if (habitFilterMap[f]) btn.textContent = t(habitFilterMap[f]);
  });
  // Habit sort
  const habitSort = document.getElementById('habitSortBy');
  if (habitSort) {
    habitSort.options[0].text = t('habits.sort_due');
    habitSort.options[1].text = t('habits.sort_name');
    habitSort.options[2].text = t('habits.sort_last_done');
  }
  // Setup Guide
  const guideEl = document.getElementById('gateGuideLink');
  if (guideEl) guideEl.textContent = t('setup.guide_link');
  const compareLink = document.getElementById('backendCompareLink');
  if (compareLink) compareLink.textContent = t('compare.link');
  const setupBackLabel = document.getElementById('setupBackLabel');
  if (setupBackLabel) setupBackLabel.textContent = t('setup.back');
  const setupTitle = document.getElementById('setupTitle');
  if (setupTitle) setupTitle.textContent = t('setup.title');
  const setupSubtitle = document.getElementById('setupSubtitle');
  if (setupSubtitle) setupSubtitle.textContent = t('setup.subtitle');
  const schemaToggleLabel = document.getElementById('setupSchemaToggleLabel');
  if (schemaToggleLabel) schemaToggleLabel.textContent = t('setup.schema_toggle');
  const copyLabel = document.getElementById('setupCopyLabel');
  if (copyLabel) copyLabel.textContent = t('setup.copy_btn');
  const setupLocal1T = document.getElementById('setupLocal1Title');
  if (setupLocal1T) setupLocal1T.textContent = t('setup.local_1_title');
  const setupLocal1D = document.getElementById('setupLocal1Desc');
  if (setupLocal1D) setupLocal1D.textContent = t('setup.local_1_desc');
  const setupLocal2T = document.getElementById('setupLocal2Title');
  if (setupLocal2T) setupLocal2T.textContent = t('setup.local_2_title');
  const setupLocal2D = document.getElementById('setupLocal2Desc');
  if (setupLocal2D) setupLocal2D.innerHTML = t('setup.local_2_desc');
  const setupLocal3T = document.getElementById('setupLocal3Title');
  if (setupLocal3T) setupLocal3T.textContent = t('setup.local_3_title');
  const setupLocal3D = document.getElementById('setupLocal3Desc');
  if (setupLocal3D) setupLocal3D.innerHTML = t('setup.local_3_desc');
  // Drive setup guide
  const setupDriveName = document.getElementById('setupDriveName');
  if (setupDriveName) setupDriveName.textContent = t('setup.drive_name');
  const setupDriveDesc = document.getElementById('setupDriveDesc');
  if (setupDriveDesc) setupDriveDesc.textContent = t('setup.drive_desc');
  const setupDrive1T = document.getElementById('setupDrive1Title');
  if (setupDrive1T) setupDrive1T.textContent = t('setup.drive_1_title');
  const setupDrive1D = document.getElementById('setupDrive1Desc');
  if (setupDrive1D) setupDrive1D.innerHTML = t('setup.drive_1_desc', { folder: driveFolderNames(currentHostname()).personal });
  const setupDrive2T = document.getElementById('setupDrive2Title');
  if (setupDrive2T) setupDrive2T.textContent = t('setup.drive_2_title');
  const setupDrive2D = document.getElementById('setupDrive2Desc');
  if (setupDrive2D) setupDrive2D.innerHTML = t('setup.drive_2_desc');
  document.querySelectorAll('.setup-done-btn:not(#setupLoginBtn)').forEach(btn => btn.textContent = t('setup.done_btn'));
  // Header menu labels
  const menuLangLabel = document.getElementById('menuLangLabel');
  if (menuLangLabel) menuLangLabel.textContent = t('menu.language');
  const menuThemeLabel = document.getElementById('menuThemeLabel');
  if (menuThemeLabel) menuThemeLabel.textContent = t('menu.toggle_theme');
  const menuSettingsLabel = document.getElementById('menuSettingsLabel');
  if (menuSettingsLabel) menuSettingsLabel.textContent = t('menu.settings');
  const menuDisconnectLabel = document.getElementById('menuDisconnectLabel');
  if (menuDisconnectLabel) menuDisconnectLabel.textContent = t('menu.disconnect');
  // Settings modal
  const settingsTitle = document.getElementById('settingsTitle');
  if (settingsTitle) settingsTitle.textContent = t('menu.settings_title');
  const settingsNavGeneral = document.getElementById('settingsNavGeneral');
  if (settingsNavGeneral) settingsNavGeneral.textContent = t('menu.settings_general');
  const settingsPaneGeneralTitle = document.getElementById('settingsPaneGeneralTitle');
  if (settingsPaneGeneralTitle) settingsPaneGeneralTitle.textContent = t('menu.settings_general');
  const settingsNavCalendar = document.getElementById('settingsNavCalendar');
  if (settingsNavCalendar) settingsNavCalendar.textContent = t('cal_sync.nav');
  const settingsPaneCalendarTitle = document.getElementById('settingsPaneCalendarTitle');
  if (settingsPaneCalendarTitle) settingsPaneCalendarTitle.textContent = t('cal_sync.pane_title');
  const settingsCalSyncLabel = document.getElementById('settingsCalSyncLabel');
  if (settingsCalSyncLabel) settingsCalSyncLabel.textContent = t('cal_sync.label');
  const settingsCalSyncHint = document.getElementById('settingsCalSyncHint');
  if (settingsCalSyncHint) settingsCalSyncHint.textContent = t('cal_sync.hint');
  const settingsCalSyncToggleLabel = document.getElementById('settingsCalSyncToggleLabel');
  if (settingsCalSyncToggleLabel) settingsCalSyncToggleLabel.textContent = t('cal_sync.toggle');
  const settingsCalSyncHabitsLabel = document.getElementById('settingsCalSyncHabitsLabel');
  if (settingsCalSyncHabitsLabel) settingsCalSyncHabitsLabel.textContent = t('cal_sync.habits');
  const settingsCalSyncTodosLabel = document.getElementById('settingsCalSyncTodosLabel');
  if (settingsCalSyncTodosLabel) settingsCalSyncTodosLabel.textContent = t('cal_sync.todos');
  const settingsCalSyncBirthdaysLabel = document.getElementById('settingsCalSyncBirthdaysLabel');
  if (settingsCalSyncBirthdaysLabel) settingsCalSyncBirthdaysLabel.textContent = t('cal_sync.birthdays');
  const settingsCalSyncEventsLabel = document.getElementById('settingsCalSyncEventsLabel');
  if (settingsCalSyncEventsLabel) settingsCalSyncEventsLabel.textContent = t('cal_sync.events');
  const settingsCalSyncResyncLabel = document.getElementById('settingsCalSyncResyncLabel');
  if (settingsCalSyncResyncLabel) settingsCalSyncResyncLabel.textContent = t('cal_sync.resync');
  const settingsTabsLabel = document.getElementById('settingsTabsLabel');
  if (settingsTabsLabel) settingsTabsLabel.textContent = t('menu.settings_tabs');
  const settingsTabsHint = document.getElementById('settingsTabsHint');
  if (settingsTabsHint) settingsTabsHint.textContent = t('menu.settings_tabs_hint');
  const settingsLanguageLabel = document.getElementById('settingsLanguageLabel');
  if (settingsLanguageLabel) settingsLanguageLabel.textContent = t('menu.settings_language');
  // Highlight active language in settings picker
  document.querySelectorAll('.settings-lang-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.lang === getLang());
  });
  const settingsNavStats = document.getElementById('settingsNavStats');
  if (settingsNavStats) settingsNavStats.textContent = t('menu.settings_stats');
  const settingsPaneStatsTitle = document.getElementById('settingsPaneStatsTitle');
  if (settingsPaneStatsTitle) settingsPaneStatsTitle.textContent = t('menu.settings_stats');
  applyAgentsI18n();
  renderPrivacyGateSettings();
  renderGamesVisibilitySettings();
  // Account pane i18n
  const settingsNavAccountLabel = document.getElementById('settingsNavAccountLabel');
  if (settingsNavAccountLabel) settingsNavAccountLabel.textContent = t('account.nav');
  const settingsPaneAccountTitle = document.getElementById('settingsPaneAccountTitle');
  if (settingsPaneAccountTitle) settingsPaneAccountTitle.textContent = t('account.title');
  const settingsDangerZoneLabel = document.getElementById('settingsDangerZoneLabel');
  if (settingsDangerZoneLabel) settingsDangerZoneLabel.textContent = t('account.danger_zone');
  const settingsDangerZoneHint = document.getElementById('settingsDangerZoneHint');
  if (settingsDangerZoneHint) settingsDangerZoneHint.textContent = t('account.danger_hint');
  const deleteAccountBtnText = document.getElementById('deleteAccountBtnText');
  if (deleteAccountBtnText) deleteAccountBtnText.textContent = t('account.delete_btn');
  const settingsDisplayLabel = document.getElementById('settingsDisplayLabel');
  if (settingsDisplayLabel) settingsDisplayLabel.textContent = t('menu.settings_display');
  // Data pane
  const settingsNavData = document.getElementById('settingsNavData');
  if (settingsNavData) settingsNavData.textContent = t('menu.settings_data');
  const settingsPaneDataTitle = document.getElementById('settingsPaneDataTitle');
  if (settingsPaneDataTitle) settingsPaneDataTitle.textContent = t('menu.settings_data');
  const settingsBackupLabel = document.getElementById('settingsBackupLabel');
  if (settingsBackupLabel) settingsBackupLabel.textContent = t('menu.settings_backup');
  const settingsBackupHint = document.getElementById('settingsBackupHint');
  if (settingsBackupHint) settingsBackupHint.textContent = t('menu.settings_backup_hint');
  const settingsExportBtn = document.getElementById('settingsExportBtn');
  if (settingsExportBtn) settingsExportBtn.textContent = t('menu.settings_export_btn');
  const settingsDriveExportBtn = document.getElementById('settingsDriveExportBtn');
  if (settingsDriveExportBtn) settingsDriveExportBtn.textContent = t('menu.settings_drive_export_btn');
  const settingsCopyBackupBtn = document.getElementById('settingsCopyBackupBtn');
  if (settingsCopyBackupBtn) settingsCopyBackupBtn.textContent = t('menu.settings_copy_backup_btn');
  const settingsRestoreLabel = document.getElementById('settingsRestoreLabel');
  if (settingsRestoreLabel) settingsRestoreLabel.textContent = t('menu.settings_restore');
  const settingsRestoreHint = document.getElementById('settingsRestoreHint');
  if (settingsRestoreHint) settingsRestoreHint.textContent = t('menu.settings_restore_hint');
  const settingsImportBtn = document.getElementById('settingsImportBtn');
  if (settingsImportBtn) settingsImportBtn.textContent = t('menu.settings_import_btn');
  const settingsPasteBackupBtn = document.getElementById('settingsPasteBackupBtn');
  if (settingsPasteBackupBtn) settingsPasteBackupBtn.textContent = t('menu.settings_paste_backup_btn');
  // Flashcard toolbar buttons
  const flashPracticeBtn = document.getElementById('flashcardPracticeAllBtn');
  if (flashPracticeBtn) {
    const lbl = flashPracticeBtn.querySelector('.btn-label');
    if (lbl) lbl.textContent = t('flashcards.type_flashcard');
  }
  // Calendar toolbar labels
  const calTodayBtn = document.getElementById('calendarTodayBtn');
  if (calTodayBtn) {
    const lbl = calTodayBtn.querySelector('.btn-label');
    if (lbl) lbl.textContent = t('calendar.today');
  }
  const calAddBirthday = document.getElementById('calendarAddBirthdayLabel');
  if (calAddBirthday) calAddBirthday.textContent = t('birthdays.add_birthday');
  const calAddEvent = document.getElementById('calendarAddEventLabel');
  if (calAddEvent) calAddEvent.textContent = t('events.add_event');
  const calFE = document.getElementById('calendarFilterEvents');
  if (calFE) calFE.textContent = t('calendar.events');
  const calFT = document.getElementById('calendarFilterTodos');
  if (calFT) calFT.textContent = t('calendar.todos');
  const calFH = document.getElementById('calendarFilterHabits');
  if (calFH) calFH.textContent = t('calendar.habits');
  const calFB = document.getElementById('calendarFilterBirthdays');
  if (calFB) calFB.textContent = t('calendar.birthdays');
  const viewLabels = { calendarViewDay: 'calendar.day', calendarViewWeek: 'calendar.week', calendarViewMonth: 'calendar.month', calendarViewYear: 'calendar.year' };
  for (const [id, key] of Object.entries(viewLabels)) {
    const el = document.getElementById(id);
    if (el) el.textContent = t(key);
  }
  const flashTextBtn = document.getElementById('flashcardTextPracticeAllBtn');
  if (flashTextBtn) {
    const lbl = flashTextBtn.querySelector('.btn-label');
    if (lbl) lbl.textContent = t('flashcards.type_text');
    flashTextBtn.title = t('text_revision.practice') + ' ' + t('text_revision.texts');
  }
  // Flashcard filter buttons
  const flashFilterMap = { all: 'flashcards.filter_all', due: 'flashcards.filter_due', new: 'flashcards.filter_new', mastered: 'flashcards.filter_mastered' };
  document.querySelectorAll('#flashcardFilters .filter-btn').forEach(btn => {
    const f = btn.dataset.filter;
    if (flashFilterMap[f]) btn.textContent = t(flashFilterMap[f]);
  });
  // Flashcard sort options
  const flashSort = document.getElementById('flashcardSortBy');
  if (flashSort) {
    flashSort.options[0].text = t('flashcards.sort_default');
    flashSort.options[1].text = t('flashcards.sort_strength');
    flashSort.options[2].text = t('flashcards.sort_last_reviewed');
  }
  // Edit Habit modal labels (keep in sync on language switch)
  const editHabitTitle = document.getElementById('editHabitTitle');
  if (editHabitTitle) editHabitTitle.innerHTML = editHabitTitle.querySelector('svg')?.outerHTML + ' ' + t('habits.edit_habit');
  const editHabitNameLabel = document.getElementById('editHabitNameLabel');
  if (editHabitNameLabel) editHabitNameLabel.textContent = t('common.name');
  const editHabitFreqLabel = document.getElementById('editHabitFreqLabel');
  if (editHabitFreqLabel) editHabitFreqLabel.textContent = t('habits.frequency_rule');
  const editHabitCatLabel = document.getElementById('editHabitCategoryLabel');
  if (editHabitCatLabel) editHabitCatLabel.textContent = t('common.category');
  const editHabitLastDoneLabel = document.getElementById('editHabitLastDoneLabel');
  if (editHabitLastDoneLabel) editHabitLastDoneLabel.textContent = t('habits.last_done_optional');
  const editHabitCancelBtn = document.getElementById('editHabitCancelBtn');
  if (editHabitCancelBtn) editHabitCancelBtn.textContent = t('common.cancel');
  const editHabitSaveBtn = document.getElementById('editHabitSaveBtn');
  if (editHabitSaveBtn) editHabitSaveBtn.textContent = t('common.save');
  // Re-render tab config labels in settings (if settings modal is open)
  if (document.getElementById('settingsModal')?.classList.contains('visible')) {
    renderTabConfigList();
  }
  // Generic data-i18n elements
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const key = el.dataset.i18n;
    const val = t(key);
    if (val) el.textContent = val;
  });
  // Re-render footer "Updated" label in the new language
  renderLastUpdated();
}

// ── Storm Logo Initialization ──

function initLogos() {
  document.querySelectorAll('svg.storm-logo').forEach(svg => {
    renderStorm(svg, LOGO_DEFAULTS);
  });
}

// Re-render logos when theme changes (opacity might need refresh)
const _origToggleTheme = window.toggleTheme;
if (_origToggleTheme) {
  window.toggleTheme = function() {
    _origToggleTheme();
  };
}

// Expose for use in app.js or other modules
window.initLogos = initLogos;
window.renderStormLogo = renderStorm;

// ===================================================================
// GATE TOOLBAR (theme + language on login page)
// ===================================================================
function initGateToolbar() {
  // Theme toggle
  const themeBtn = document.getElementById('gateThemeBtn');
  if (themeBtn) themeBtn.addEventListener('click', () => toggleTheme());

  // Language buttons
  document.querySelectorAll('.gate-lang-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const lang = btn.dataset.lang;
      if (lang && lang !== getLang()) {
        setLang(lang);
        applyLang();
        await onLangSwitchDemo(lang);
        reRenderCurrentView();
      }
    });
  });
}

// Init lang and header menu on page load
(function() { applyLang(); initHeaderMenu(); initGateToolbar(); initLogos(); })();

// Auto-collapse title and switch to icon-only tabs when header is cramped
(function() {
  const header = document.querySelector('.app-header');
  const switcher = document.querySelector('.view-switcher');
  if (!header || !switcher) return;

  let rafId = null;
  function scheduleCheck() {
    if (rafId) return;
    rafId = requestAnimationFrame(() => { rafId = null; checkOverflow(); });
  }

  function checkOverflow() {
    // Disconnect observers while measuring to prevent feedback loops
    ro.disconnect();
    mo.disconnect();

    // Reset to full state to measure natural width
    header.classList.remove('title-collapsed');
    switcher.classList.remove('icon-only');
    void switcher.scrollWidth;

    const tabs = switcher.querySelectorAll('.view-tab');
    const isCramped = () => {
      const anyTruncated = Array.from(tabs).some(tab => tab.style.display !== 'none' && tab.scrollWidth > tab.clientWidth + 1);
      return anyTruncated || switcher.scrollWidth > switcher.clientWidth + 1;
    };

    // Step 1: collapse title text if cramped
    if (isCramped()) {
      header.classList.add('title-collapsed');
      void switcher.scrollWidth;
    }

    // Step 2: if any tab is narrower than 2.5× the icon size, switch to icon-only
    const ICON_SIZE = 18;
    const iconOnlyThreshold = 85;
    const visibleTabs = Array.from(tabs).filter(tab => tab.style.display !== 'none');
    if (visibleTabs.some(tab => tab.clientWidth < iconOnlyThreshold)) {
      switcher.classList.add('icon-only');
    }

    // Re-observe after state is settled
    ro.observe(switcher);
    mo.observe(switcher, { childList: true, subtree: true });
  }

  const ro = new ResizeObserver(scheduleCheck);
  ro.observe(switcher);
  // MO for child/subtree changes only (not attributes — we toggle classes ourselves)
  const mo = new MutationObserver(scheduleCheck);
  mo.observe(switcher, { childList: true, subtree: true });
  checkOverflow();
})();


// ===================================================================
// THEME
// ===================================================================
function getSystemTheme() {
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  // Keep mobile browser chrome in sync
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = theme === 'light' ? '#edeeed' : '#08090d';
  updateMenuThemeItem();
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') || getSystemTheme();
  const next = current === 'dark' ? 'light' : 'dark';
  localStorage.setItem(THEME_KEY, next);
  applyTheme(next);
}

// Init theme on page load
(function() {
  const stored = localStorage.getItem(THEME_KEY);
  applyTheme(stored || getSystemTheme());
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if (!localStorage.getItem(THEME_KEY)) applyTheme(getSystemTheme());
  });
})();


// ===================================================================
// TAB VISIBILITY
// ===================================================================

function getTabVisibility() {
  return state.tabVisibility;
}

function saveTabVisibility(vis) {
  state.tabVisibility = vis;
  _persistSetting('tab_visibility', JSON.stringify(vis));
}

function isTabVisible(key) {
  const vis = state.tabVisibility;
  if (!vis) return true; // all visible by default
  return vis[key] !== false;
}

// ── Tab Order ──
function getTabOrder() {
  return state.tabOrder;
}

function saveTabOrder(order) {
  state.tabOrder = order;
  _persistSetting('tab_order', JSON.stringify(order));
}

function getOrderedTabs() {
  const order = getTabOrder();
  if (!order) return ALL_TABS;
  // Sort ALL_TABS by the stored order, falling back to original position
  return [...ALL_TABS].sort((a, b) => {
    const ai = order.indexOf(a.key);
    const bi = order.indexOf(b.key);
    return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
  });
}

function applyTabVisibility() {
  const vis = getTabVisibility();
  const ordered = getOrderedTabs();
  const switcher = document.querySelector('.view-switcher');
  // Apply visibility and reorder DOM
  ordered.forEach(tab => {
    const el = document.getElementById(tab.tabId);
    if (el) {
      const visible = !vis || vis[tab.key] !== false;
      el.style.display = visible ? '' : 'none';
      switcher.appendChild(el); // moves element to end → builds correct order
    }
  });
}

function getVisibleTabs() {
  return getOrderedTabs().filter(t => isTabVisible(t.key));
}

// ── Settings Modal ──
let _tabConfigState = {};
let _tabConfigOrder = []; // current order of tab keys in the settings list

function openSettings(pane) {
  const vis = getTabVisibility() || {};
  _tabConfigState = {};
  const ordered = getOrderedTabs();
  _tabConfigOrder = ordered.map(t => t.key);
  ordered.forEach(tab => {
    _tabConfigState[tab.key] = vis[tab.key] !== false;
  });
  renderTabConfigList();
  // Reset to first pane (or target pane if specified)
  switchSettingsPane(pane && SETTINGS_PANES.includes(pane) ? pane : 'general');
  // Init theme toggle state
  updateMenuThemeItem();
  // Init calendar sync toggles
  updateCalSyncUI().catch(() => {});
  renderPrivacyGateSettings();
  renderGamesVisibilitySettings();
  // Calendar sync click handlers: all handled via delegation.js
  // (data-action="toggle-cal-sync" → window.toggleCalSync,
  //  data-action="toggle-cal-sync-*" → explicit cases calling toggleCalSyncSub)
  hydrateIcons();
  document.getElementById('settingsModal').classList.add('visible');
  const scrollY = window.scrollY;
  document.body.classList.add('no-scroll');
  document.body.style.top = `-${scrollY}px`;
  document.body.dataset.scrollY = scrollY;
}

function closeSettings() {
  document.getElementById('settingsModal').classList.remove('visible');
  document.body.classList.remove('no-scroll');
  const scrollY = parseInt(document.body.dataset.scrollY || '0', 10);
  document.body.style.top = '';
  window.scrollTo(0, scrollY);
  // Restore view hash
  const viewHash = '#' + (state.currentView || 'welcome');
  if (location.hash.startsWith('#settings')) history.replaceState(null, '', viewHash);
}

function switchSettingsPane(paneKey) {
  document.querySelectorAll('.settings-nav-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.pane === paneKey);
  });
  document.querySelectorAll('.settings-pane').forEach(pane => {
    pane.classList.toggle('active', pane.id === `settingsPane-${paneKey}`);
  });
  if (paneKey === 'stats') { loadUsageStats(); }
  if (paneKey === 'agents') { renderAgentsPane(); }
  // Sync URL hash
  const settingsHash = paneKey === 'general' ? '#settings' : '#settings/' + paneKey;
  if (location.hash !== settingsHash) history.replaceState(null, '', settingsHash);
}

function renderTabConfigList() {
  const list = document.getElementById('tabConfigList');
  if (!list) return;
  list.innerHTML = _tabConfigOrder.map(key => {
    const tab = ALL_TABS.find(t => t.key === key);
    if (!tab) return '';
    const locked = tab.key === 'welcome';
    const checked = locked || _tabConfigState[tab.key] ? 'checked' : '';
    const lockedClass = locked ? ' locked' : '';
    return `<div class="tab-config-item ${checked}${lockedClass}" data-tab-key="${tab.key}">
      <span class="tab-config-drag">${lucideIcon('grip-vertical', 14, 'var(--muted)')}</span>
      <span class="tab-config-icon">${lucideIcon(tab.icon, 18, tab.color)}</span>
      <span class="tab-config-label">${t(tab.labelKey)}</span>
      <span class="tab-config-toggle"></span>
    </div>`;
  }).join('');
  initTabConfigDrag(list);
  initTabConfigToggle(list);
}

function initTabConfigToggle(list) {
  list.querySelectorAll('.tab-config-item').forEach(item => {
    const toggle = item.querySelector('.tab-config-toggle');
    if (!toggle) return;
    const key = item.dataset.tabKey;
    if (key === 'welcome') return; // locked
    toggle.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleTabConfigItem(key);
    });
  });
}

function initTabConfigDrag(list) {
  let dragState = null;
  list.querySelectorAll('.tab-config-item').forEach(item => {
    suppressContextMenuWhileDragging(item, () => dragState?.el === item);
    item.addEventListener('pointerdown', e => {
      // Only initiate drag from the drag handle
      if (!e.target.closest('.tab-config-drag')) return;
      e.preventDefault();
      const rect = item.getBoundingClientRect();
      dragState = { el: item, key: item.dataset.tabKey, offsetY: e.clientY - rect.top, clone: null };
      const clone = item.cloneNode(true);
      clone.style.cssText = `position:fixed;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;opacity:0.85;z-index:1000;pointer-events:none;box-shadow:0 4px 20px rgba(0,0,0,0.3);background:var(--surface);border-radius:8px;border:2px solid var(--accent);`;
      document.body.appendChild(clone);
      dragState.clone = clone;
      item.classList.add('dragging');
      try { item.setPointerCapture(e.pointerId); } catch (_) {}
    });
    item.addEventListener('pointermove', e => {
      if (!dragState || dragState.el !== item) return;
      e.preventDefault();
      dragState.clone.style.top = (e.clientY - dragState.offsetY) + 'px';
      list.querySelectorAll('.tab-config-item:not(.dragging)').forEach(el => {
        el.classList.remove('drag-over');
        const r = el.getBoundingClientRect();
        if (e.clientY >= r.top && e.clientY <= r.bottom) el.classList.add('drag-over');
      });
    });
    const finishDrag = () => {
      if (!dragState || dragState.el !== item) return;
      if (dragState.clone) dragState.clone.remove();
      item.classList.remove('dragging');
      let targetKey = null;
      list.querySelectorAll('.tab-config-item').forEach(el => {
        if (el.classList.contains('drag-over')) { targetKey = el.dataset.tabKey; el.classList.remove('drag-over'); }
      });
      const draggedKey = dragState.key;
      dragState = null;
      if (targetKey && targetKey !== draggedKey) {
        const fromIdx = _tabConfigOrder.indexOf(draggedKey);
        const toIdx = _tabConfigOrder.indexOf(targetKey);
        if (fromIdx !== -1 && toIdx !== -1) {
          _tabConfigOrder.splice(fromIdx, 1);
          _tabConfigOrder.splice(toIdx, 0, draggedKey);
          saveTabOrder(_tabConfigOrder);
          renderTabConfigList();
          applyTabVisibility();
        }
      }
    };
    item.addEventListener('pointerup', finishDrag);
    item.addEventListener('pointercancel', finishDrag);
  });
}

function toggleTabConfigItem(key) {
  if (key === 'welcome') return;
  _tabConfigState[key] = !_tabConfigState[key];
  // Ensure at least one tab remains visible (besides Today which is always on)
  const anyVisible = Object.values(_tabConfigState).some(v => v);
  if (!anyVisible) {
    _tabConfigState[key] = true;
    showToast(t('menu.settings_tabs_hint'));
    return;
  }
  renderTabConfigList();
  // Apply immediately
  saveTabVisibility(_tabConfigState);
  applyTabVisibility();
  if (!_tabConfigState[state.currentView]) {
    const firstVisible = getOrderedTabs().find(t => _tabConfigState[t.key]);
    if (firstVisible) switchView(firstVisible.key);
  }
}

// ── AI Settings ──

// Fire-and-forget upsert to settings table (used by tab config)
function _persistSetting(key, value) {
  if (!state.db?.connected) return;
  state.db.from('settings').upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' }).then(({ error }) => {
    if (error) console.warn(`Could not save setting ${key}:`, error.message);
  });
}

async function loadSettings() {
  try {
    const { data, error } = await state.db.from('settings').select('key,value');
    if (error) { console.warn('Settings table not available:', error.message); return; }
    if (data) {
      for (const row of data) {
        if (row.key === 'schema_version') state.dbSchemaVersion = row.value || '0.00';
        if (row.key === 'tab_visibility') { try { state.tabVisibility = JSON.parse(row.value); } catch { /* keep null */ } }
        if (row.key === 'tab_order') { try { state.tabOrder = JSON.parse(row.value); } catch { /* keep null */ } }
      }
    }
  } catch (e) { console.warn('Could not load settings:', e.message); }
}

// ── Daily Visit Tracking ──
// Single-row aggregate in daily_visits (see js/daily-visits.js): one row
// counts active days and tracks the current/max streak. Reconnecting the
// same day, or with the local clock moved backwards, is a no-op.
async function recordDailyVisit() {
  if (state.demoMode || !state.db?.connected) return;
  try {
    const today = toLocalDateString(new Date());
    const { data: rows } = await state.db.from('daily_visits').select('*').limit(1);
    const row = rows?.[0] || null;
    const next = nextVisitRow(row, today);
    if (!next) return;
    if (row) {
      await state.db.from('daily_visits').update(next).eq('id', VISIT_ROW_ID);
    } else {
      await state.db.from('daily_visits').insert(next);
    }
  } catch (e) { console.warn('Could not record visit:', e.message); }
}

async function loadUsageStats() {
  const container = document.getElementById('usageStatsContainer');
  if (!container) return;
  if (state.demoMode || !state.db?.connected) {
    container.innerHTML = `<span class="setting-hint">${t('menu.settings_stats_unavailable')}</span>`;
    return;
  }
  try {
    // Load db_created_at
    const { data: settingsData } = await state.db.from('settings').select('value').eq('key', 'db_created_at').single();
    const dbCreated = settingsData?.value ? new Date(JSON.parse(settingsData.value)) : null;

    // Load the aggregate visit row (single row; see js/daily-visits.js)
    const { data: visitRows } = await state.db.from('daily_visits').select('*').limit(1);
    const visitRow = visitRows?.[0] || null;
    const totalDays = visitRow?.num_active_days ?? 0;
    const streak = visitRow?.current_streak ?? 0;

    // DB age in calendar days (midnight-normalised to avoid sub-24h rounding)
    let dbAgeDays = null;
    if (dbCreated) {
      const now = new Date(); now.setHours(0,0,0,0);
      const inst = new Date(dbCreated); inst.setHours(0,0,0,0);
      dbAgeDays = Math.round((now - inst) / 86400000);
    }

    let html = '';
    if (dbAgeDays !== null) {
      html += `<div class="usage-stat-card">
        <div class="usage-stat-value">${dbAgeDays}</div>
        <div class="usage-stat-label">${t('menu.settings_stats_db_age')}</div>
        <div class="usage-stat-sub">${dbCreated.toLocaleDateString()}</div>
      </div>`;
    }
    html += `<div class="usage-stat-card">
      <div class="usage-stat-value">${totalDays}</div>
      <div class="usage-stat-label">${t('menu.settings_stats_total_days')}</div>
    </div>`;
    html += `<div class="usage-stat-card">
      <div class="usage-stat-value">${streak}</div>
      <div class="usage-stat-label">${t('menu.settings_stats_streak')}</div>
    </div>`;
    container.innerHTML = html;
  } catch (e) {
    console.warn('Could not load usage stats:', e.message);
    container.innerHTML = `<span class="setting-hint">${t('menu.settings_stats_unavailable')}</span>`;
  }
}

function showCompareModal() {
  document.getElementById('compareModal')?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'compareModal';
  overlay.className = 'modal-overlay visible';
  overlay.addEventListener('click', e => { if (e.target === overlay) closeCompareModal(); });

  const check = '<span class="compare-check"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#22c55e" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span>';
  const cross = '<span class="compare-cross"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></span>';

  const rows = [
    { key: 'compare.setup', vals: ['compare.setup_drive', 'compare.setup_local'] },
    { key: 'compare.multi_device', vals: [check + ' ' + esc(t('compare.polling')), cross], raw: true },
    { key: 'compare.offline', vals: [cross, check], raw: true },
    { key: 'compare.data_location', vals: ['compare.loc_drive', 'compare.loc_local'] },
    { key: 'compare.storage', vals: ['compare.sto_drive', 'compare.sto_local'] },
    { key: 'compare.cost', vals: ['compare.free', 'compare.free'] },
  ];

  const backends = ['googledrive', 'local'];
  const thead = `<tr><th></th>${backends.map(b =>
    `<th class="compare-th-${b}"><span class="compare-th-inner">${LOGOS[b](16)}${esc(LABELS[b])}</span></th>`
  ).join('')}</tr>`;
  const tbody = rows.map(r => {
    const cells = r.vals.map(v => `<td>${r.raw ? v : esc(t(v))}</td>`).join('');
    return `<tr><td class="compare-label">${esc(t(r.key))}</td>${cells}</tr>`;
  }).join('');

  overlay.innerHTML = `<div class="modal compare-modal">
    <h2>${esc(t('compare.title'))}</h2>
    <p class="compare-subtitle">${esc(t('compare.subtitle'))}</p>
    <div class="compare-table-wrap">
      <table class="compare-table">${thead}${tbody}</table>
    </div>
    <p class="compare-footnote">${esc(t('compare.storage_note'))}</p>
    <button class="compare-close-btn" data-action="close-compare-modal">${esc(t('schema.close'))}</button>
  </div>`;
  document.body.appendChild(overlay);
}

function closeCompareModal() {
  document.getElementById('compareModal')?.remove();
}

function dismissSchemaBanner() {
  const banner = document.getElementById('schema-banner');
  if (banner) {
    banner._schemaRO?.disconnect();
    banner.remove();
  }
  document.body.style.removeProperty('--schema-banner-h');
}

window.openSettings = openSettings;
window.closeSettings = closeSettings;
window.switchSettingsPane = switchSettingsPane;
window.toggleTabConfigItem = toggleTabConfigItem;

// ── Data Backup & Restore ──

const BACKUP_TABLES = [
  // category / deck parents first (items FK into these)
  'todo_categories', 'habit_categories', 'flashcard_decks',
  // parent tables
  'habits', 'texts', 'lists',
  // child / independent tables
  'todos', 'habit_completions', 'flashcards', 'flashcard_notes',
  'text_line_progress', 'pao_entries', 'pao_stats', 'birthdays', 'events', 'list_items',
  'settings', 'daily_visits',
  // sharing: the Drive file-backed groups table (created + joined
  // group rows: metadata and file ids — shared item payloads live in
  // the group folders' own files, not in any personal table)
  'groups',
];

async function fetchTableWithRetry(table) {
  try {
    return await fetchAll(() => state.db.from(table).select('*'));
  } catch (e) {
    // One retry for a transient failure (e.g. a dropped Local request);
    // a second failure propagates to the caller, which records the table.
    console.warn(`Retrying ${table} after export error:`, e.message);
    await new Promise(r => setTimeout(r, 500));
    return fetchAll(() => state.db.from(table).select('*'));
  }
}

async function generateBackupJSON() {
  const backup = { _meta: { version: 1, exported_at: new Date().toISOString(), tables: [] } };
  const failed = [];
  for (const table of BACKUP_TABLES) {
    try {
      backup[table] = await fetchTableWithRetry(table);
      backup._meta.tables.push(table);
    } catch (e) {
      console.warn(`Skipping ${table}:`, e.message);
      failed.push(table);
    }
  }
  if (failed.length) {
    // Strict: never report a partial backup as a success. Both callers
    // abort on this throw, so no file is downloaded or pushed to Drive.
    const err = new Error(t('menu.settings_backup_incomplete', failed.join(', ')));
    err.failedTables = failed;
    throw err;
  }
  return backup;
}

async function exportBackup() {
  const btn = document.querySelector('.settings-data-btn[data-action="export-backup"]');
  if (btn) btn.disabled = true;
  try {
    const backup = await generateBackupJSON();
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const date = new Date().toISOString().slice(0, 10);
    a.href = url; a.download = `delaclaw-backup-${date}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
    showToast(t('menu.settings_backup_done'));
  } catch (e) {
    console.error('Export failed:', e);
    // An incomplete backup names the missing tables; anything else is generic.
    showToast(e.failedTables?.length ? e.message : t('menu.settings_backup_error'));
  } finally {
    if (btn) btn.disabled = false;
  }
}

// Clipboard copies are gated to small backups: a multi-MB JSON string is
// unwieldy to paste anywhere, and a huge clipboard write can stall the tab.
const BACKUP_COPY_MAX_BYTES = 10 * 1024 * 1024;

async function copyBackup() {
  const btn = document.querySelector('.settings-data-btn[data-action="copy-backup"]');
  if (btn) btn.disabled = true;
  try {
    // Same strict generation path as the download: an incomplete backup
    // throws here, so nothing is copied.
    const backup = await generateBackupJSON();
    const json = JSON.stringify(backup, null, 2);
    if (new Blob([json]).size >= BACKUP_COPY_MAX_BYTES) {
      showToast(t('menu.settings_backup_too_large'));
      return;
    }
    await navigator.clipboard.writeText(json);
    showToast(t('menu.settings_backup_copied'));
  } catch (e) {
    console.error('Copy backup failed:', e);
    // An incomplete backup names the missing tables; anything else is generic.
    showToast(e.failedTables?.length ? e.message : t('menu.settings_backup_error'));
  } finally {
    if (btn) btn.disabled = false;
  }
}

const GOOGLE_CLIENT_ID = '883846698493-5v6hfn0vvnq7mn5gua454cgvibbgqt8i.apps.googleusercontent.com';

function getGoogleAccessToken() {
  return new Promise((resolve, reject) => {
    if (typeof google === 'undefined' || !google.accounts) {
      reject(new Error('Google Identity Services not loaded'));
      return;
    }
    const client = google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: DRIVE_SCOPE_FILE,
      callback: (resp) => {
        if (resp.error) reject(new Error(resp.error));
        else resolve(resp.access_token);
      },
    });
    client.requestAccessToken();
  });
}

// `DeLaClaw Backups/` on production, `DeLaClawDev Backups/` everywhere else.
const DRIVE_FOLDER_NAME = driveFolderNames(currentHostname()).backups;

async function getOrCreateDriveFolder(token) {
  // Check settings for cached folder ID (all adapters return arrays here)
  if (state.db.connected) {
    const { data } = await state.db.from('settings').select('value').eq('key', 'drive_backup_folder_id');
    const cached = data && data.length ? data[0].value : null;
    if (cached) {
      // Verify folder still exists
      const check = await fetch(`https://www.googleapis.com/drive/v3/files/${cached}?fields=id,trashed`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      if (check.ok) {
        const f = await check.json();
        if (!f.trashed) return cached;
      }
    }
  }

  // Search for existing folder
  const q = encodeURIComponent(`name='${DRIVE_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const search = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`, {
    headers: { 'Authorization': `Bearer ${token}` },
  });
  if (search.ok) {
    const { files } = await search.json();
    if (files && files.length > 0) {
      const folderId = files[0].id;
      if (state.db.connected) await state.db.from('settings').upsert({ key: 'drive_backup_folder_id', value: folderId });
      return folderId;
    }
  }

  // Create folder
  const create = await fetch('https://www.googleapis.com/drive/v3/files', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ name: DRIVE_FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }),
  });
  if (!create.ok) throw new Error('Failed to create Drive folder');
  const folder = await create.json();
  if (state.db.connected) await state.db.from('settings').upsert({ key: 'drive_backup_folder_id', value: folder.id });
  return folder.id;
}

async function exportToGoogleDrive() {
  const btn = document.querySelector('.settings-data-btn[data-action="export-to-drive"]');
  const label = document.getElementById('settingsDriveExportBtn');
  if (btn) btn.disabled = true;
  if (label) label.textContent = 'Authenticating…';
  try {
    // In Drive mode reuse the adapter's token (same drive.file scope, deduped + refreshed).
    // Other modes get their own standalone token since no Drive session exists.
    const inDriveMode = localStorage.getItem('claw_cc_active_mode') === 'googledrive';
    const token = (inDriveMode && state.driveAdapter)
      ? await state.driveAdapter.getToken()
      : await getGoogleAccessToken();
    if (label) label.textContent = 'Exporting…';
    const backup = await generateBackupJSON();
    const json = JSON.stringify(backup, null, 2);
    const date = new Date().toISOString().slice(0, 10);
    const fileName = `delaclaw-backup-${date}.json`;

    const folderId = await getOrCreateDriveFolder(token);

    // Multipart upload: metadata + file content
    const metadata = { name: fileName, mimeType: 'application/json', parents: [folderId] };
    const boundary = '---delaclaw-backup-boundary';
    const body = [
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}`,
      `--${boundary}\r\nContent-Type: application/json\r\n\r\n${json}`,
      `--${boundary}--`
    ].join('\r\n');

    const resp = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    });

    if (!resp.ok) {
      const err = await resp.text();
      throw new Error(`Drive API error ${resp.status}: ${err}`);
    }

    const result = await resp.json();
    showToast(`Saved to Google Drive: ${DRIVE_FOLDER_NAME}/${result.name}`);
    // Show link to folder
    const linkEl = document.getElementById('driveBackupLink');
    if (linkEl) {
      // Safe DOM — validate folderId (P0 sec-002)
      const safeFid = /^[\w-]+$/.test(folderId) ? folderId : '';
      const safeHref = safeFid ? `https://drive.google.com/drive/folders/${safeFid}` : 'https://drive.google.com';
      linkEl.textContent = '';
      const iconSpan = document.createElement('span');
      iconSpan.innerHTML = lucideIcon('external-link', 14, 'var(--accent)');
      linkEl.appendChild(iconSpan);
      linkEl.appendChild(document.createTextNode(' '));
      const a = document.createElement('a');
      a.href = safeHref;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = `Open ${DRIVE_FOLDER_NAME}`;
      linkEl.appendChild(a);
      linkEl.style.display = '';
    }
  } catch (e) {
    if (e.message === 'Google Identity Services not loaded') {
      showToast('Google sign-in not available — check your connection');
    } else if (e.message === 'popup_closed_by_user') {
      // User cancelled — no toast needed
    } else {
      console.error('Drive export failed:', e);
      showToast('Drive export failed: ' + e.message);
    }
  } finally {
    if (btn) btn.disabled = false;
    if (label) label.textContent = t('menu.settings_drive_export_btn') || 'Save to Google Drive';
  }
}

window.exportToGoogleDrive = exportToGoogleDrive;

// Shared destructive-restore confirm (file and pasted-text imports alike).
function restoreConfirmOpts() {
  return {
    btnText: t('menu.settings_restore') || 'Restore',
    iconSvg: '<svg class="confirm-action-icon-svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>',
    btnIconSvg: '<svg class="lucide-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>'
  };
}

function importBackup() {
  const input = document.getElementById('backupFileInput');
  if (!input) return;
  input.value = '';
  input.addEventListener('change', async () => {
    const file = input.files[0];
    if (!file) return;
    showConfirmAction(
      t('menu.settings_restore'),
      t('menu.settings_restore_confirm'),
      () => performImport(file),
      null,
      restoreConfirmOpts()
    );
  }, { once: true });
  input.click();
}

async function performImport(file) {
  return performImportFromText(await file.text());
}

// The parser is shared by the file import and the pasted-text import:
// both feed the same JSON text in, and the same restore runs.
async function performImportFromText(text) {
  const btns = document.querySelectorAll('.settings-data-btn[data-action="import-backup"], .settings-data-btn[data-action="import-backup-paste"]');
  btns.forEach(b => b.disabled = true);

  const progressEl = document.getElementById('importProgress');
  const progressText = document.getElementById('importProgressText');
  const progressFill = document.getElementById('importProgressFill');
  const showProgress = (msg, current, total) => {
    if (progressEl) progressEl.style.display = '';
    if (progressText) progressText.textContent = msg;
    if (progressFill && total > 0) progressFill.style.width = `${Math.round((current / total) * 100)}%`;
  };
  const hideProgress = () => { if (progressEl) progressEl.style.display = 'none'; };

  try {
    let backup;
    try {
      backup = JSON.parse(text);
    } catch {
      showToast(t('menu.settings_restore_invalid'));
      return;
    }
    if (!backup._meta || backup._meta.version !== 1) {
      showToast(t('menu.settings_restore_invalid'));
      return;
    }
    // ── Snapshot calendar settings BEFORE any table is touched ──
    // The backup's own calendar keys are meaningless in this account, so we
    // always re-inject the pre-import values after reseed.
    const CAL_KEYS = ['gcal_sync_enabled', 'gcal_calendar_id',
      'gcal_sync_habits', 'gcal_sync_todos', 'gcal_sync_birthdays', 'gcal_sync_events'];
    const savedCalSettings = {};
    if (state.driveMode) {
      for (const k of CAL_KEYS) {
        const { data } = await state.db.from('settings').select('value').eq('key', k).single();
        if (data?.value != null) savedCalSettings[k] = data.value;
      }
    }

    // ── Clear existing calendar events BEFORE the delete loop wipes
    //    gcal_sync records and settings from the in-memory store. ──
    const syncWasEnabled = savedCalSettings.gcal_sync_enabled === 'true';
    if (syncWasEnabled && savedCalSettings.gcal_calendar_id) {
      for (const itemType of ['todo', 'habit', 'birthday', 'event']) {
        try { await deleteTypeEvents(itemType); } catch (_) { /* best effort */ }
      }
    }

    // Delete in reverse order (children before parents)
    // Legacy Supabase-era sharing tables: no adapter stores or reads them
    // (sharing lives in Drive group files) and backups only ever contain
    // them empty — skip them by name instead of attempting a restore.
    const LEGACY_BACKUP_TABLES = new Set(['sharing_groups', 'sharing_members', 'sharing_items']);
    const metaTables = (backup._meta.tables || []).filter(table => {
      if (!LEGACY_BACKUP_TABLES.has(table)) return true;
      console.info(`Skipping legacy table ${table}: no longer used`);
      return false;
    });
    const tables = [...metaTables].reverse();
    const CATEGORY_TABLES = new Set(['todo_categories', 'habit_categories', 'flashcard_decks']);
    const PROTECTED_IDS = new Set([
      '_default_todo_cat', '_shared_todo_cat',
      '_default_habit_cat', '_shared_habit_cat',
      '_default_vest_cat', '_shared_vest_cat',
      '_default_deck', '_shared_deck',
    ]);
    const totalSteps = tables.length + metaTables.length;
    let step = 0;
    for (const table of tables) {
      showProgress(t('menu.settings_restore_clearing', table), ++step, totalSteps);
      try {
        const pk = (table === 'settings' || table === 'prompts') ? 'key' : 'id';
        if (CATEGORY_TABLES.has(table)) {
          // Delete non-protected rows individually — bulk delete would be blocked
          // by the protect trigger when it hits a protected row (rolls back entire statement)
          const { data: rows } = await state.db.from(table).select('id,is_protected');
          for (const row of (rows || [])) {
            if (row.is_protected) continue;
            try { await state.db.from(table).delete().eq('id', row.id); } catch {}
          }
        } else {
          await state.db.from(table).delete().neq(pk, '___nonexistent___');
        }
      } catch (e) { console.warn(`Could not clear ${table}:`, e.message); }
    }
    // Insert in forward order (parents before children)
    const importOrder = metaTables;
    let totalRows = 0;
    for (const table of importOrder) {
      showProgress(t('menu.settings_restore_restoring', table), ++step, totalSteps);
      const rows = backup[table];
      if (!rows || !rows.length) continue;
      try {
        for (let i = 0; i < rows.length; i += 100) {
          const batch = rows.slice(i, i + 100)
            .filter(r => !PROTECTED_IDS.has(r.id))        // skip protected defaults (already exist)
            // Category tables: skip ANY protected row, not just the legacy
            // ids above — a backup from another backend carries its own
            // protected ids (demo: demo-cat-*), and the target's protected
            // pair always survives the delete loop, so inserting the
            // backup's pair would duplicate the default/shared rows.
            .filter(r => !(CATEGORY_TABLES.has(table) && (r.is_protected === true || r.is_protected === 1)))
            .map(r => {
              const { owner_id, ...rest } = r;            // strip owner_id — trigger stamps new uid
              return rest;
            });
          if (!batch.length) continue;
          const { error } = await state.db.from(table).insert(batch);
          if (error) { console.warn(`Insert into ${table} batch ${i}:`, error.message); }
        }
        totalRows += rows.length;
      } catch (e) { console.warn(`Failed to restore ${table}:`, e.message); }
    }
    // Validate shared items: clear stale group refs if sharing is connected
    let sharedCleaned = 0;
    if (state.sharing?.isReady?.() === true) {
      showProgress(t('menu.settings_restore_sharing'), step, totalSteps);
      const validGroupIds = new Set(state.sharing.getAllGroups().map(g => g.id));
      for (const table of SHARING_POINTER_TABLES) {
        try {
          const { data: rows } = await state.db.from(table).select('id,shared_group_id');
          if (!rows) continue;
          for (const row of rows) {
            if (row.shared_group_id && !validGroupIds.has(row.shared_group_id)) {
              await state.db.from(table).update({ shared_id: null, shared_group_id: null }).eq('id', row.id);
              sharedCleaned++;
            }
          }
        } catch (e) { console.warn(`Shared cleanup for ${table}:`, e.message); }
      }
    }
    hideProgress();
    showToast(t('menu.settings_restore_done', totalRows));
    if (sharedCleaned > 0) {
      showToast(t('menu.settings_restore_shared_cleaned', sharedCleaned), 'info');
    }
    // In demo/drive mode, reseed the in-memory adapter instead of reloading
    // (reload would re-create the adapter with default/empty data)
    const inMemAdapter = (state.demoMode && state.demoAdapter) ? state.demoAdapter
      : (state.driveMode && state.driveAdapter) ? state.driveAdapter : null;
    if (inMemAdapter) {
      const reseedData = {};
      for (const table of metaTables) {
        reseedData[table] = backup[table] || [];
      }
      inMemAdapter.reseed(reseedData);

      // Run pending migrations if the backup's schema is behind the app
      if (inMemAdapter.runPendingMigrations) {
        const migrated = await inMemAdapter.runPendingMigrations();
        if (migrated > 0) {
          showToast(t('menu.settings_restore_migrated', migrated), 'info');
        }
      }
      // Category tables the backup carries are restored verbatim (the
      // reseed already placed them); only a table the backup lacks is
      // re-derived from item strings. Deriving unconditionally flattened
      // nested sections — exported items name leaf buckets only.
      const preserveTables = [...CATEGORY_TABLES]
        .filter(table => Array.isArray(backup[table]) && backup[table].length > 0);
      setDemoCategoriesFromData(reseedData, { preserveTables });

      // Re-inject saved calendar settings over whatever the backup had
      if (state.driveMode && Object.keys(savedCalSettings).length > 0) {
        const now = new Date().toISOString();
        for (const [k, v] of Object.entries(savedCalSettings)) {
          await state.db.from('settings').upsert(
            { key: k, value: v, updated_at: now },
            { onConflict: 'key' }
          );
        }
      }
      await refreshTodos();
      await refreshHabits();
      await refreshBirthdays();
      await refreshEvents();
      await refreshFlashcards();
      await refreshLists();
      refreshWelcome();
      // Reconcile calendar AFTER refreshes so state.allHabits / state.allBirthdays
      // are populated (syncTable reads them from state, not from the DB).
      if (syncWasEnabled) {
        await reconcileCalendar();
      }
      closeSettings();
    } else {
      // Reload to reflect new data
      setTimeout(() => location.reload(), 1200);
    }
  } catch (e) {
    console.error('Import failed:', e);
    showToast(t('menu.settings_restore_error'));
  } finally {
    hideProgress();
    btns.forEach(b => b.disabled = false);
  }
}

window.exportBackup = exportBackup;
window.copyBackup = copyBackup;
// ── Import from pasted text ──────────────────────────────────────────

function openPasteBackupModal() {
  document.getElementById('pasteBackupOverlay')?.remove();
  const overlay = document.createElement('div');
  overlay.id = 'pasteBackupOverlay';
  overlay.className = 'modal-overlay visible';
  overlay.addEventListener('click', e => { if (e.target === overlay) closePasteBackupModal(); });
  overlay.innerHTML = `<div class="modal modal-wide">
    <h2>${esc(t('menu.settings_paste_backup_title'))}</h2>
    <textarea id="pasteBackupText" rows="10" placeholder="${esc(t('menu.settings_paste_backup_placeholder'))}"></textarea>
    <div class="modal-actions">
      <button type="button" class="modal-cancel" data-action="close-paste-backup-modal">${esc(t('common.cancel'))}</button>
      <button type="button" class="modal-save" data-action="confirm-paste-backup">${esc(t('menu.settings_import_btn'))}</button>
    </div>
  </div>`;
  document.body.appendChild(overlay);
  document.getElementById('pasteBackupText')?.focus();
}

function closePasteBackupModal() {
  document.getElementById('pasteBackupOverlay')?.remove();
}

function confirmPasteBackup() {
  const text = (document.getElementById('pasteBackupText')?.value || '').trim();
  if (!text) {
    showToast(t('menu.settings_paste_backup_empty'));
    return;
  }
  closePasteBackupModal();
  showConfirmAction(
    t('menu.settings_restore'),
    t('menu.settings_restore_confirm'),
    () => performImportFromText(text),
    null,
    restoreConfirmOpts()
  );
}

window.importBackup = importBackup;
window.openPasteBackupModal = openPasteBackupModal;
window.closePasteBackupModal = closePasteBackupModal;
window.confirmPasteBackup = confirmPasteBackup;


// ===================================================================
// VIEW SWITCHER
// ===================================================================
// currentView is in state

// ── Privacy masking routes ──
// privacy.js can't import a view (every view imports it), so main.js
// hands it the render and refresh routes. Flashcards aren't maskable
// and don't appear here at all.
//
// The Group tab gets pane-level treatment rather than a full render:
// renderGroups() rebuilds the management card, which would wipe an
// invite being typed just because someone clicked an eye. A reveal
// repaints the index from the flags already loaded; a flag change
// reloads the pointers first, since the cached copy is exactly what's
// stale. An index that was never rendered holds nothing to leak, and
// its first render loads the flags before it paints.
function renderGroupsPrivacy(reloadFlags) {
  if (!document.querySelector('#groupsView .groups-shared-index')) {
    if (!reloadFlags) renderGroups();
    return;
  }
  if (reloadFlags) refreshSharedIndex();
  else rerenderSharedIndex();
}

const _privacyRenders = {
  welcome: () => renderWelcome(),
  todos: () => renderTodos(),
  habits: () => renderHabits(),
  calendar: () => renderCalendar(),
  lists: () => renderLists(),
  groups: () => renderGroupsPrivacy(false),
};

function rerenderPrivacyView(view) {
  _privacyRenders[view]?.();
  // A day panel can sit over Welcome, whose render doesn't touch the
  // modal. renderCalendar() already repaints it on the Calendar tab,
  // and repainting it twice would only cost its scroll position.
  if (view !== 'calendar') rerenderOpenCalendarDayPanel();
}

setPrivacyHooks({
  // An eye click, or the idle minute running out.
  rerenderCurrent: () => rerenderPrivacyView(state.currentView),
  // A flag changed. Every view repaints, not just the visible one:
  // a hidden tab keeps its old DOM, and hiding something here must
  // not leave its text sitting in Welcome's markup. Each render is
  // guarded on its own, because a view whose data hasn't loaded yet
  // shouldn't stop the others from masking.
  rerenderAll: () => {
    for (const view of Object.keys(_privacyRenders)) {
      try {
        if (view === 'groups') renderGroupsPrivacy(true);
        else _privacyRenders[view]();
      } catch (e) { console.warn(`privacy rerender ${view}:`, e); }
    }
    try { rerenderOpenCalendarDayPanel(); } catch (e) { console.warn('privacy rerender day panel:', e); }
    // The edit modal the change may have come from stays open on
    // purpose — the user is editing that event or birthday — but its
    // privacy icon should say what the setting now is.
    try { renderEditEventPrivacySlot(); renderEditBirthdayPrivacySlot(); } catch {}
  },
  // Forced where the refresh has a cooldown: the flag was just
  // written, and a reload left to trail the cooldown would repaint
  // the old setting in the meantime.
  refreshTable: async (table) => {
    if (table === 'todos' || table === 'todo_categories') await refreshTodos(true);
    else if (table === 'habits' || table === 'habit_categories') await refreshHabits(true);
    else if (table === 'lists' || table === 'list_items') await refreshLists(true);
    else if (table === 'events') await refreshEvents();
    else if (table === 'birthdays') await refreshBirthdays();
  },
});

// ── Swipe tab-switch transition ────────────────────────────────
// Only the touch swipe passes a direction (see the swipe handler
// below): the incoming view settles in from a short offset on the
// side the swipe came from. A two-view track like the tips' is
// wrong here — views differ wildly in height, scroll position and
// sticky furniture, and the outgoing view is already hidden by the
// switch itself — so the incoming view slides the last stretch
// alone. A second swipe mid-flight cancels the running animation
// where it stands rather than queueing behind it. Under
// prefers-reduced-motion the switch stays instant.
let _viewSwipeAnim = null;

function _swipeReducedMotion() {
  return typeof window !== 'undefined' && !!window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function _animateSwipedViewIn(view, dir) {
  if (_viewSwipeAnim) {
    try { _viewSwipeAnim.cancel(); } catch { /* already gone */ }
    _viewSwipeAnim = null;
  }
  if (_swipeReducedMotion()) return;
  const el = document.getElementById(`${view}View`);
  if (!el || typeof el.animate !== 'function') return;
  const from = dir === 'next' ? 44 : -44;
  const anim = el.animate(
    [{ transform: `translateX(${from}px)`, opacity: 0.45 },
     { transform: 'translateX(0px)', opacity: 1 }],
    { duration: 280, easing: 'cubic-bezier(0.22, 0.61, 0.36, 1)' });
  _viewSwipeAnim = anim;
  anim.onfinish = () => { if (_viewSwipeAnim === anim) _viewSwipeAnim = null; };
}

function switchView(view, skipHash, opts) {
  // Unknown views (a stale saved view from a removed tab, a stale hash)
  // fall back to Welcome instead of showing a blank page.
  if (!VALID_VIEWS.includes(view)) view = 'welcome';
  // Re-clicking the current tab scrolls to the top (after the re-render
  // below, since Habits/Memory restore the page scroll position while
  // rendering — scrolling first would be undone).
  const sameTab = view === state.currentView;
  // Reveals don't travel. Leaving a tab drops every reveal and
  // repaints the tab being left BEFORE the switch, because a hidden
  // tab keeps its old DOM — without the repaint, revealed text would
  // sit there waiting for whoever comes back. Re-clicking the same
  // tab only scrolls to the top, so its reveals stay; the idle minute
  // still closes them. This is also what keeps a deep link honest:
  // navigation through here lands on a masked row, highlighted, and
  // never auto-reveals it.
  if (!sameTab && hasPrivacyReveals()) {
    clearReveals();
    try { rerenderPrivacyView(state.currentView); } catch (e) { console.warn('privacy rerender on switch:', e); }
  }
  // Animate header logo on page transition
  const headerLogo = document.querySelector('.header-logo');
  if (headerLogo && view !== state.currentView) {
    if (window._logoAnim) window._logoAnim.stop();
    const px = headerLogo.getBoundingClientRect().width || 28;
    const base = { ...LOGO_DEFAULTS };
    const anim = animUnlock(headerLogo, base);
    window._logoAnim = anim;
    anim.promise.then(() => renderStorm(headerLogo, base));
  }
  state.currentView = view;
  localStorage.setItem(CURRENT_VIEW_KEY, view);
  // Sync URL hash (no reload)
  if (!skipHash) {
    const newHash = '#' + view;
    if (location.hash !== newHash) history.replaceState(null, '', newHash);
  }
  const welcomeView = document.getElementById('welcomeView');
  const todosView = document.getElementById('todosView');
  const habitsView = document.getElementById('habitsView');
  const calendarView = document.getElementById('calendarView');
  const flashcardsView = document.getElementById('flashcardsView');
  const listsView = document.getElementById('listsView');
  const groupsView = document.getElementById('groupsView');
  const tabWelcome = document.getElementById('tabWelcome');
  const tabTodos = document.getElementById('tabTodos');
  const tabHabits = document.getElementById('tabHabits');
  const tabCalendar = document.getElementById('tabCalendar');
  const tabFlashcards = document.getElementById('tabFlashcards');
  const tabLists = document.getElementById('tabLists');
  const tabGroups = document.getElementById('tabGroups');

  // Hide all
  if (welcomeView) welcomeView.style.display = 'none';
  todosView.style.display = 'none';
  if (habitsView) habitsView.style.display = 'none';
  if (calendarView) calendarView.style.display = 'none';
  if (flashcardsView) flashcardsView.style.display = 'none';
  if (listsView) listsView.style.display = 'none';
  if (groupsView) groupsView.style.display = 'none';
  if (tabWelcome) tabWelcome.classList.remove('active');
  tabTodos.classList.remove('active');
  if (tabHabits) tabHabits.classList.remove('active');
  if (tabCalendar) tabCalendar.classList.remove('active');
  if (tabFlashcards) tabFlashcards.classList.remove('active');
  if (tabLists) tabLists.classList.remove('active');
  if (tabGroups) tabGroups.classList.remove('active');

  if (view === 'welcome') {
    if (welcomeView) welcomeView.style.display = '';
    if (tabWelcome) tabWelcome.classList.add('active');
    // Welcome aggregates its own stats (weekly completions, etc.) — refresh needed
    refreshWelcome().then(() => { renderWelcome(); markLastUpdated(); });
  } else if (view === 'todos') {
    todosView.style.display = '';
    tabTodos.classList.add('active');
    renderTodos();
  } else if (view === 'habits') {
    if (habitsView) habitsView.style.display = '';
    if (tabHabits) tabHabits.classList.add('active');
    renderHabits();
  } else if (view === 'calendar') {
    if (calendarView) calendarView.style.display = '';
    if (tabCalendar) tabCalendar.classList.add('active');
    renderCalendar();
  } else if (view === 'flashcards') {
    if (flashcardsView) flashcardsView.style.display = '';
    if (tabFlashcards) tabFlashcards.classList.add('active');
    renderFlashcards(); if (window._pendingPracticeStart) { delete window._pendingPracticeStart; if (typeof window.startPractice === 'function') window.startPractice('__all'); } if (window._pendingTextPracticeStart) { delete window._pendingTextPracticeStart; if (typeof window.startTextPractice === 'function') window.startTextPractice('__all'); } if (window._pendingPaoTrainingStart) { delete window._pendingPaoTrainingStart; if (typeof window.openPaoTrainingEntry === 'function') window.openPaoTrainingEntry('__all'); }
  } else if (view === 'lists') {
    if (listsView) listsView.style.display = '';
    if (tabLists) tabLists.classList.add('active');
    renderLists();
  } else if (view === 'groups') {
    if (groupsView) groupsView.style.display = '';
    if (tabGroups) tabGroups.classList.add('active');
    renderGroups();
  }

  // Scroll active tab into view on mobile (horizontal carousel)
  const activeTab = document.querySelector('.view-tab.active');
  if (activeTab) activeTab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });

  updateViewFooterStats();
  syncGroupConversation(); // the 4s message poll lives and dies with its pane

  // A swipe-initiated switch slides the incoming view in; tab-bar
  // taps, deep links, Alt+Arrow and programmatic switches keep the
  // instant switch above (they pass no direction).
  if (!sameTab && opts && opts.swipeDir) _animateSwipedViewIn(view, opts.swipeDir);

  if (sameTab && window.scrollY > 0) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

// ===================================================================

// ===================================================================
// VIEW-AWARE FOOTER STATS
// ===================================================================
function updateViewFooterStats() {
  const view = state.currentView;
  const icon = (name, sz = 14) => lucideIcon(name, sz);
  const viewCountsMap = {
    welcome: () => [
      `${icon('home')} ${t('nav.today')}`,
    ],
    todos: () => {
      const c = getTodoCounts();
      return [
        `${icon('circle-dot')} Pending: ${c.pending}`,
        `${icon('circle-check')} Done: ${c.done}`,
      ];
    },
    habits: () => {
      const todayLocal = toLocalDateString(new Date());
      const overdue = state.allHabits.filter(c => c.next_due && String(c.next_due).slice(0, 10) < todayLocal && !isHabitSnoozed(c, todayLocal)).length;
      return [
        `${icon('repeat')} Habits: ${state.allHabits.length}`,
        `${icon('alert-triangle')} Overdue: ${overdue}`,
      ];
    },
    birthdays: () => [
      `${icon('cake')} Birthdays: ${state.allBirthdays.length}`,
    ],
    events: () => [
      `${icon('calendar-days')} Events: ${(state.allEvents || []).length}`,
    ],
    flashcards: () => {
      const c = getFlashcardCounts();
      return [
        `${icon('book-open')} Cards: ${c.cards}`,
        `${icon('file-text')} Drafts: ${c.drafts}`,
      ];
    },
    lists: () => [
      `${icon('list')} Lists: ${(state.allLists || []).length}`,
      `${icon('list-checks')} Items: ${(state.allListItems || []).length}`,
    ],
  };
  updateFooterStats(viewCountsMap[view] || null);
}

// ===================================================================
// LAST UPDATED LABEL
// ===================================================================

function markLastUpdated() {
  _lastUpdatedAt = Date.now();
  renderLastUpdated();
  updateViewFooterStats();
  if (!_lastUpdatedTimer) {
    _lastUpdatedTimer = setInterval(renderLastUpdated, 60000);
  }
}

function renderLastUpdated() {
  const el = document.getElementById('lastUpdatedLabel');
  if (!el || !_lastUpdatedAt) return;
  const secs = Math.round((Date.now() - _lastUpdatedAt) / 1000);
  let text;
  if (secs < 5) text = t('utils.updated_just_now');
  else if (secs < 60) text = t('utils.updated_s_ago', secs);
  else if (secs < 3600) text = t('utils.updated_m_ago', Math.floor(secs / 60));
  else text = t('utils.updated_h_ago', Math.floor(secs / 3600));
  el.textContent = text;
}

// ===================================================================
// STALE-TAB REFRESH — re-fetch data when returning to a hidden tab
// ===================================================================
const STALE_TAB_MS = 2 * 60 * 1000; // 2 minutes

// Both callers are external (stale-tab return, auth recovery): a tab
// can be returned to with an edit still open, so the refetch is held
// and replayed like a poll's, render chained behind the hold.
const _viewRefreshMap = {
  welcome:    () => refreshWelcome(false, { external: true }).then(() => { renderWelcome(); markLastUpdated(); }),
  todos:      () => refreshTodos(false, { external: true }).then(() => { renderTodos(); markLastUpdated(); }),
  habits:     () => refreshHabits(false, { external: true }).then(() => { renderHabits(); markLastUpdated(); }),
  birthdays:  () => refreshBirthdays(false, { external: true }).then(() => { renderBirthdays(); markLastUpdated(); }),
  flashcards: () => refreshFlashcards(false, { external: true }).then(() => markLastUpdated()),
  lists:      () => refreshLists(false, { external: true }).then(() => { renderLists(); markLastUpdated(); }),
};

// Refresh whatever view is showing (auth recovery, stale-tab return).
// An unknown current view falls back to Welcome's refresher; a known view
// with no refresher (groups, calendar — their renders read fresh state)
// is a no-op. A stale saved view (e.g. a removed tab) must never leave a
// refresh unhandled.
function refreshCurrentView() {
  const view = VALID_VIEWS.includes(state.currentView) ? state.currentView : 'welcome';
  const fn = _viewRefreshMap[view];
  if (!fn) return Promise.resolve();
  return fn().catch(() => {});
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden || !state.db?.connected) return;
  const staleSince = _lastUpdatedAt ? Date.now() - _lastUpdatedAt : Infinity;
  if (staleSince < STALE_TAB_MS) return;
  const fn = _viewRefreshMap[state.currentView];
  if (fn) fn();
});

// ===================================================================
// SEARCH TOGGLE — collapsible search input
// ===================================================================
function toggleSearch(btn) {
  const wrapper = btn.closest('.search-wrapper');
  wrapper.classList.add('expanded');
  const input = wrapper.querySelector('.page-search');
  input.focus();
  if (!input.dataset.searchBlur) {
    input.dataset.searchBlur = '1';
    input.addEventListener('blur', function() {
      if (!input.value.trim()) {
        wrapper.classList.remove('expanded');
        // Only a whitespace-only query needs clearing through the
        // filter. An already-empty one was applied when it was typed,
        // and re-dispatching here re-renders the grid mid-click — blur
        // lands between mousedown and mouseup, so the row the user
        // just pressed gets replaced and the click is lost.
        if (input.value) {
          input.value = '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
    });
  }
}

// ===================================================================
// KEYBOARD SHORTCUT — Alt+Arrow to switch pages
// ===================================================================
document.addEventListener('keydown', e => {
  // Only respond to Alt+Left / Alt+Right (Option+Left/Right on Mac)
  if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
  // Skip if focus is inside an input/textarea/select (avoid hijacking text editing)
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  // Skip if any modal is open
  if (document.querySelector('.modal-overlay.visible, .modal.visible')) return;
  e.preventDefault();
  const tabs = getVisibleTabs();
  if (tabs.length < 2) return;
  const idx = tabs.findIndex(t => t.key === state.currentView);
  const cur = idx === -1 ? 0 : idx;
  const next = e.key === 'ArrowRight'
    ? (cur + 1) % tabs.length
    : (cur - 1 + tabs.length) % tabs.length;
  switchView(tabs[next].key);
});

window.switchView = switchView;

// ===================================================================
// SWIPE NAVIGATION — swipe left/right to switch tabs (touch only)
// ===================================================================
// Mirrors the Alt+Arrow keyboard shortcut above: same tab list
// (getVisibleTabs, respecting the user's tab order/visibility), same
// wrap-around, same modal guard, plus the touch-specific guards (no
// swipe from an editable field, the header, an open popover, or while
// a drag is running). Quick swipes never arm the long-press drag
// (150ms hold), but the drag guard stays for safety. The trailing
// click of the swipe gesture is swallowed (capture, once, with a
// 350ms fallback) so it cannot toggle or activate whatever sits under
// the finger in the newly shown tab.
//
// Three surfaces scope the gesture to themselves (swipeScope, decided
// from where the swipe STARTED): on the calendar the swipe navigates
// the calendar by its current period instead of switching tabs, on
// an announcements tip card it steps to the previous / next tip
// (clamped at both ends, like the card's own step buttons), and on a
// conversation message bubble the swipe is the bubble's own — the
// swipe-to-reply drag, which groups.js runs itself (finger-follow,
// threshold, snap-back); this handler only yields it. A scoped
// swipe is consumed here: the tab never also switches. A start
// anywhere else in the conversation pane — the composer, the log's
// gaps, the headers — is not on a bubble and keeps the tab
// behaviour, and the announcements pane's bubbles (no data-group-id
// on their section) are not conversation bubbles either.
//
// Every swipe-initiated change is animated: the calendar period
// slides (calendarNavAnimated), the tip card slides (groupsTipStep),
// and a tab switch slides the incoming view in (switchView's
// swipeDir). The same actions from buttons, the tab bar or the
// keyboard stay instant — only the gesture carries a direction.
//
// The calendar's scope is the RENDERED content, not the grid box:
// #calendarGrid flex-fills the height between the toolbar and the
// footer, so under a short month most of its box is empty space, and
// a swipe starting down there must keep the tab behaviour. The
// touchstart handler captures the content rect from the calendar
// module (window.calendarContentRect) in the same frame as the
// start point; at touchend the start point is tested against that
// rect plus a small margin (swipeStartInRect). The toolbar above
// the grid is outside #calendarGrid entirely, so it keeps the tab
// behaviour whatever the margin says.
let _swipeStart = null;
if (isTouchDevice()) {
  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { _swipeStart = null; return; }
    const t = e.touches[0];
    _swipeStart = { x: t.clientX, y: t.clientY, time: Date.now(), target: e.target };
    // The content rect belongs to the gesture's first frame: read it
    // now, beside the start point, not at touchend — a scroll or a
    // rotation in between would measure a different screen than the
    // one the finger landed on. Absent provider (a mixed-version
    // cache) leaves calRect undefined and the grid box decides, as
    // it did before the rect existed.
    if (e.target.closest && e.target.closest('#calendarGrid')
        && typeof window.calendarContentRect === 'function') {
      _swipeStart.calRect = window.calendarContentRect();
    }
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    if (!_swipeStart || e.changedTouches.length !== 1) { _swipeStart = null; return; }
    const t = e.changedTouches[0];
    const dir = swipeDirection(t.clientX - _swipeStart.x, t.clientY - _swipeStart.y, Date.now() - _swipeStart.time);
    const startTarget = _swipeStart.target;
    const startX = _swipeStart.x, startY = _swipeStart.y, startCalRect = _swipeStart.calRect;
    _swipeStart = null;
    if (!dir) return;
    // Guards: editable field, header (tabs), open modal/popover, drag.
    if (startTarget.closest && startTarget.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (startTarget.closest && startTarget.closest('.app-header')) return;
    if (document.querySelector('.modal-overlay.visible, .modal.visible')) return;
    if (document.getElementById('chunkPanel')) return;
    const practice = document.getElementById('practiceOverlay');
    if (practice && getComputedStyle(practice).display !== 'none') return;
    if (document.querySelector('.header-menu.open, .row-actions-menu.open')) return;
    if (document.body.classList.contains('item-drag-active')) return;
    // One decision point for every horizontal swipe: the scope is
    // read from the recorded start target, then exactly one action
    // runs — a scoped surface consumes the gesture, anything else
    // falls through to the tab switch below.
    const inGrid = !!(startTarget.closest && startTarget.closest('#calendarGrid'));
    const startMessage = startTarget.closest && startTarget.closest('.groups-message');
    const scope = swipeScope({
      // Inside the grid AND on (or just beside) the rendered
      // content: the grid's empty tail below a short month is tab
      // territory. No rect provider → the grid box alone decides.
      calendar: inGrid && (startCalRect === undefined
        ? true
        : swipeStartInRect(startX, startY, startCalRect)),
      tip: !!(startTarget.closest && startTarget.closest('.groups-tip-card')),
      // A conversation bubble: inside the real conversation's
      // section (the one carrying a group id) and not the
      // announcements pane, whose bubbles wear the same class but
      // answer nothing.
      message: !!(startMessage && startMessage.closest('.groups-conversation[data-group-id]')
        && !startMessage.closest('.groups-announce-conversation')),
    });
    // Swallow the trailing click of this gesture: after the action,
    // the click would otherwise land on whatever sits under the
    // finger (a day cell, a tip button, or the newly shown tab).
    const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); cleanupSwallow(); };
    const timer = setTimeout(cleanupSwallow, 350);
    function cleanupSwallow() {
      document.removeEventListener('click', swallow, true);
      clearTimeout(timer);
    }
    document.addEventListener('click', swallow, true);
    if (scope === 'calendar') {
      // The swipe takes the animated nav (period slide); the plain
      // calendarNav is the fallback for a mixed-version cache whose
      // calendar module predates it.
      const nav = window.calendarNavAnimated || window.calendarNav;
      if (typeof nav === 'function') {
        nav(dir === 'next' ? 1 : -1);
        return;
      }
    }
    if (scope === 'tip' && typeof window.groupsTipStep === 'function') {
      window.groupsTipStep(dir === 'next' ? 1 : -1);
      return;
    }
    if (scope === 'message') {
      // The bubble owns the gesture end to end: groups.js has been
      // running the drag since the claim (follow, gutter, snap-back)
      // and spends or drops the reply aim at its own touchend. The
      // tab never also switches — the click swallow above is this
      // handler's only part in it.
      return;
    }
    const tabs = getVisibleTabs();
    if (tabs.length < 2) return;
    const idx = tabs.findIndex(t => t.key === state.currentView);
    const cur = idx === -1 ? 0 : idx;
    const next = dir === 'next'
      ? (cur + 1) % tabs.length
      : (cur - 1 + tabs.length) % tabs.length;
    // The direction rides along so the incoming view slides in;
    // every other switchView caller stays instant.
    switchView(tabs[next].key, false, { swipeDir: dir });
  }, { passive: true });
}

// ===================================================================
// DEEP-LINK NAVIGATION
// ===================================================================
/**
 * A click that names an item outranks a leftover search that would hide
 * it (the rule navigateToCalendarEvent already applies to events), so
 * navigation clears the destination view's search first. Emptying the
 * input and dispatching `input` reuses the delegated search route:
 * delegation cancels any pending debounce for that view and calls its
 * own filter handler immediately, which clears the module's query state
 * and re-renders — no per-view clear exports, and main.js never reaches
 * into module internals. The re-render matters most when the user is
 * already on the destination view, since navigateToItem doesn't
 * re-render in that case. Only the destination view is touched, and
 * only when its box actually holds something; the query state is set
 * exclusively from these static inputs, so an empty box means no filter.
 * Views without a search box (welcome, groups, and the removed
 * birthdays view that DEEP_LINK_TYPE_MAP still names) are a no-op here.
 */
function clearDestinationSearch(view) {
  const input = document.querySelector(`#${view}View .page-search`);
  if (!input || !input.value) return;
  input.value = '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * The filter buttons give way for the same reason the search does: each
 * set removes items from the DOM outright (a snoozed TODO renders
 * nowhere on Pending, Memory decks with nothing left under Mastered
 * disappear entirely, so deck links fail too), and navigation ended in
 * "item not found" for items that exist. Clicking the view's own default
 * button goes through delegation to its set*Filter, which moves the
 * module state, the buttons' active class and the render together.
 * Nothing here persists — the three filters are module vars that start
 * at these defaults on every load — so there's no stored copy to write
 * through. Only the destination view, and only when its default button
 * isn't already active, so an unfiltered landing renders exactly as
 * before. The Lists name sort isn't a filter and stays untouched, even
 * though it flattens sections away.
 */
const DESTINATION_FILTER_DEFAULTS = {
  todos: ['todoFilters', 'pending'],
  habits: ['habitFilters', 'all'],
  flashcards: ['flashcardFilters', 'all'],
};

function resetDestinationFilter(view) {
  const spec = DESTINATION_FILTER_DEFAULTS[view];
  if (!spec) return;
  const btn = document.querySelector(`#${spec[0]} .filter-btn[data-filter="${spec[1]}"]`);
  if (btn && !btn.classList.contains('active')) btn.click();
}

/**
 * TODOs are the one set with no unfiltered state to reset to: Pending
 * and Snoozed partition the undone items, so whichever side navigation
 * picks hides the other. The reset above lands on Pending, and a TODO
 * that isn't there gets one look on the other side, kept only when the
 * item actually turns up. Done TODOs never need this — the Done list
 * ignores the filter. The flip, the lookup and the flip back for a dead
 * link all run synchronously, so the browser never paints the
 * intermediate state and a link to a deleted TODO leaves the filter
 * where the reset put it.
 */
function findTodoInOtherFilter(id, view) {
  const buttons = [...document.querySelectorAll('#todoFilters .filter-btn')];
  const current = buttons.find(b => b.classList.contains('active'));
  const other = buttons.find(b => b !== current && ['pending', 'snoozed'].includes(b.dataset.filter));
  if (!current || !other) return null;
  other.click();
  const el = findItemElement('todo', id, view);
  if (!el) current.click();
  return el;
}

function navigateToItem(type, id) {
  const view = DEEP_LINK_TYPE_MAP[type];
  if (!view) { showToast(t('common.item_not_found'), 'error'); return; }

  clearDestinationSearch(view);
  resetDestinationFilter(view);
  if (state.currentView !== view) {
    // Keep the deep-link hash: the URL must go on pointing at the item
    // (a refresh re-lands on it) instead of being replaced by #<view>.
    switchView(view, true);
  }
  // Settle a snoozed TODO's filter in this same task, before the browser
  // paints: waiting for the first retry would show Pending for 150ms and
  // then jump. The retries below repeat the look for data that arrives
  // late, when a jump is unavoidable anyway.
  if (type === 'todo' && !findItemElement(type, id, view)) findTodoInOtherFilter(id, view);
  let attempts = 0;
  const maxAttempts = 3;
  const tryFind = () => {
    attempts++;
    // The other-filter look runs per attempt rather than once up front,
    // so a TODO whose data arrives during the retries still lands.
    const el = findItemElement(type, id, view)
      || (type === 'todo' ? findTodoInOtherFilter(id, view) : null);
    if (el) {
      expandParentIfNeeded(type, id, el);
      highlightItem(el);
    } else if (attempts < maxAttempts) {
      setTimeout(tryFind, 150);
    } else {
      showToast(t('common.item_not_found'), 'error');
    }
  };
  requestAnimationFrame(() => setTimeout(tryFind, 150));
}

function findItemElement(type, id, view) {
  const eid = CSS.escape(id);
  const selectors = {
    todo: `[data-todo-id="${eid}"]`,
    habit: `[data-habit-id="${eid}"]`,
    birthday: `.birthday-card[data-id="${eid}"]`,
    vest: `[data-vest-id="${eid}"]`,
    flashcard: `[data-card-id="${eid}"]`,
    flashsection: `[data-node-id="${eid}"]`,
    flashdeck: `[data-node-id="${eid}"]`,
    flashtext: `[data-text-id="${eid}"]`,
    flashdraft: `[data-draft-id="${eid}"]`,
    list: `[data-list-id="${eid}"]`,
    listitem: `[data-item-id="${eid}"]`,
    todocat: `[data-node-id="${eid}"]`,
    habitcat: `[data-node-id="${eid}"]`,
  };
  const sel = selectors[type];
  // Scope to the destination view. Welcome renders focus TODOs and due
  // habits with the same data-*-id attributes and sits earlier in the
  // page, so a document-wide query matched that hidden copy first:
  // navigation switched tabs, then scrolled and highlighted an element
  // nobody could see. Only the bucket selectors were scoped before.
  const root = document.getElementById(`${view}View`);
  return sel && root ? root.querySelector(sel) : null;
}

function expandParentIfNeeded(type, id, el) {
  // A done TODO is always in the DOM, but inside its bucket's collapsed
  // Done list (.archived-tasks is display:none until opened), so
  // highlighting it as-is showed the user nothing at all — no scroll, no
  // highlight, no toast. Open that list through its own toggle, which
  // also flips the arrow. Buckets and sections themselves don't collapse
  // in the current renderers (only their chips rows do), so this is the
  // one collapsed container a named item can hide inside.
  const doneList = el.closest('.archived-tasks:not(.visible)');
  if (doneList) {
    const toggle = doneList.previousElementSibling;
    if (toggle?.dataset.action === 'toggle-done-todos') toggle.click();
    else doneList.classList.add('visible');
  }
  const bucket = el.closest('.bucket-collapsed');
  if (bucket) {
    const header = bucket.querySelector('.bucket-header, .project-card-header');
    if (header) header.click();
  }
}

/** The Tips view link (#groups/tips): land on the Groups tab with
 *  the announcements group open on its Tips subview. The hash is
 *  kept — switchView is told to skip its hash sync, as for item
 *  deep links, so the URL goes on pointing at the Tips view and a
 *  refresh re-lands on it. */
function navigateToAnnounceTips() {
  if (state.currentView !== 'groups') switchView('groups', true);
  openAnnounceTips();
}

/** A per-game view link (#groups/games/<game>): land on the
 *  Groups tab with the announcements group open on the Games
 *  subview showing that game. The hash is kept, as for Tips. */
function navigateToAnnounceGame(game) {
  if (state.currentView !== 'groups') switchView('groups', true);
  openAnnounceGame(game);
}

/** A group-game view link (#groups/<groupId>/games/<game>): land
 *  on the Groups tab with that group open on its Games subview
 *  showing that game. The hash is kept, as for the solo links. */
function navigateToGroupGame(target) {
  if (state.currentView !== 'groups') switchView('groups', true);
  openGroupGame(target.groupId, target.game);
}

function handleStartupDeepLink() {
  // The Tips view link, on startup as on hashchange
  if (location.hash === ANNOUNCE_TIPS_HASH) {
    navigateToAnnounceTips();
    return;
  }
  // A per-game view link, on startup as on hashchange
  const gamesHashTarget = parseGamesHash(location.hash);
  if (gamesHashTarget) {
    navigateToAnnounceGame(gamesHashTarget);
    return;
  }
  // A group-game view link, on startup as on hashchange
  const groupGameTarget = parseGroupGameHash(location.hash);
  if (groupGameTarget) {
    navigateToGroupGame(groupGameTarget);
    return;
  }
  // Settings deep link on startup
  if (location.hash === '#settings' || location.hash.startsWith('#settings/')) {
    // The Settings → Sharing pane was removed — sharing lives in the Group tab
    if (location.hash === '#settings/sharing') { location.hash = '#groups'; return; }
    const pane = location.hash.split('/')[1] || 'general';
    openSettings(pane);
    return;
  }
  const deepLink = parseDeepLink(location.hash);
  if (deepLink) {
    navigateToItem(deepLink.type, deepLink.id);
  }
}

// Delegated click handler for deep links in rendered markdown
document.addEventListener('click', (e) => {
  // Explicit deep links rendered by renderMd [text](#type/id)
  const deepLink = e.target.closest('a.deep-link[data-deep-link]');
  if (deepLink) {
    e.preventDefault();
    const val = deepLink.dataset.deepLink;
    // The Tips view link is a view address, not an item: route it
    // to its pane instead of navigateToItem. (Without this, a
    // reader already standing on #groups/tips — where a subview
    // switch leaves the hash — would get no navigation at all
    // from the hashchange path, the hash never changing.)
    if (val === 'groups/tips') {
      history.pushState(null, '', '#' + val);
      navigateToAnnounceTips();
      return;
    }
    // A per-game view link rides the same anchor shape.
    const gamesLinkTarget = parseGamesHash('#' + val);
    if (gamesLinkTarget) {
      history.pushState(null, '', '#' + val);
      navigateToAnnounceGame(gamesLinkTarget);
      return;
    }
    // A real group's game link rides it too, one segment deeper.
    const groupGameLinkTarget = parseGroupGameHash('#' + val);
    if (groupGameLinkTarget) {
      history.pushState(null, '', '#' + val);
      navigateToGroupGame(groupGameLinkTarget);
      return;
    }
    const parts = val.split('/');
    if (parts.length === 2) {
      const [type, id] = parts;
      history.pushState(null, '', '#' + val);
      navigateToItem(type, id);
    }
    return;
  }
  // Full-URL links that point back to this app with a deep-link hash
  const anyLink = e.target.closest('a[href]');
  if (anyLink) {
    try {
      const url = new URL(anyLink.href, location.href);
      if (url.origin === location.origin && url.pathname === location.pathname && url.hash) {
        const parsed = parseDeepLink(url.hash);
        if (parsed) {
          e.preventDefault();
          history.pushState(null, '', url.hash);
          navigateToItem(parsed.type, parsed.id);
        }
      }
    } catch (_) { /* invalid URL, let browser handle */ }
  }
});

window.navigateToItem = navigateToItem;

function clearPageSearch(btn) {
  const input = btn.closest('.search-input-wrap').querySelector('.page-search');
  if (input) {
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  }
}

window.toggleTheme = toggleTheme;
window.disconnect = disconnect;

// ── Calendar sync settings ──

async function updateCalSyncUI() {
  const prefs = await getCalSyncPrefs();
  const mainRow = document.querySelector('[data-action="toggle-cal-sync"]');
  const subSettings = document.getElementById('calSyncSubSettings');
  if (mainRow) mainRow.classList.toggle('checked', prefs.enabled);
  if (subSettings) subSettings.style.display = prefs.enabled ? '' : 'none';
  // Sub-toggles
  const hRow = document.querySelector('[data-action="toggle-cal-sync-habits"]');
  const tRow = document.querySelector('[data-action="toggle-cal-sync-todos"]');
  const bRow = document.querySelector('[data-action="toggle-cal-sync-birthdays"]');
  const eRow = document.querySelector('[data-action="toggle-cal-sync-events"]');
  if (hRow) hRow.classList.toggle('checked', prefs.habits);
  if (tRow) tRow.classList.toggle('checked', prefs.todos);
  if (bRow) bRow.classList.toggle('checked', prefs.birthdays);
  if (eRow) eRow.classList.toggle('checked', prefs.events);
  // Show calendar nav button only for Drive and Demo backends
  const calNavBtn = document.getElementById('settingsNavCalendarBtn');
  if (calNavBtn) calNavBtn.style.display = (state.demoMode || state.driveMode) ? '' : 'none';
}

let _calSyncBusy = false;

function _calSyncProgressCb(progressEl, progressText, progressFill, msgKey, doneKey) {
  return (ev) => {
    if (!ev) return;
    if (ev.done) {
      if (progressText) progressText.textContent = t(`cal_sync.${doneKey}`);
      if (progressFill) progressFill.style.width = '100%';
      setTimeout(() => { if (progressEl) progressEl.style.display = 'none'; }, 1500);
    } else {
      // ev.type == null → calendar-wide wipe (no per-type phase)
      const label = ev.type == null ? null : t(`cal_sync.${ev.type === 'habit' ? 'habits' : ev.type === 'todo' ? 'todos' : 'birthdays'}`);
      if (progressText) progressText.textContent = label == null ? t('cal_sync.removing_all') : t(`cal_sync.${msgKey}`, label);
      if (progressFill && ev.total > 0) progressFill.style.width = `${Math.round(((ev.index + 0.5) / ev.total) * 100)}%`;
    }
  };
}

async function toggleCalSync() {
  if (_calSyncBusy) return;
  _calSyncBusy = true;
  const row = document.querySelector('[data-action="toggle-cal-sync"]');
  if (row) row.classList.add('is-pending');
  const progressEl = document.getElementById('calSyncProgress');
  const progressText = document.getElementById('calSyncProgressText');
  const progressFill = document.getElementById('calSyncProgressFill');
  try {
    const prefs = await getCalSyncPrefs();
    if (prefs.enabled) {
      if (progressEl) progressEl.style.display = '';
      if (progressFill) progressFill.style.width = '0%';
      try {
        await disableCalSync({
          onProgress: _calSyncProgressCb(progressEl, progressText, progressFill, 'removing_type', 'remove_complete'),
        });
        showToast(t('cal_sync.disabled'), 'success');
      } catch (err) {
        // Wipe failed: disableCalSync leaves the ledger and the enabled flag
        // untouched, so report and let the user retry.
        console.error('[cal-sync] disable failed', err);
        showToast(t('cal_sync.disable_failed'), 'error');
      } finally {
        if (progressEl) progressEl.style.display = 'none';
      }
    } else {
      const calId = await enableCalSync();
      if (!calId) return;
      if (progressEl) progressEl.style.display = '';
      if (progressFill) progressFill.style.width = '0%';
      await updateCalSyncUI();
      await reconcileCalendar(
        _calSyncProgressCb(progressEl, progressText, progressFill, 'syncing_type', 'sync_complete'),
      );
      showToast(t('cal_sync.enabled'), 'success');
    }
    await updateCalSyncUI();
  } finally {
    _calSyncBusy = false;
    if (row) row.classList.remove('is-pending');
  }
}

/**
 * Resynchronize: wipe the DeLaClaw calendar (every event, including orphans
 * with no ledger row), clear the ledger, then full-push all current items.
 * Wipe-based: strictly equivalent to toggling sync off then on (same two
 * code paths, same calendar kept for re-use).
 */
async function resyncCalSync() {
  if (_calSyncBusy) return;
  const prefs = await getCalSyncPrefs();
  if (!prefs.enabled) return;
  _calSyncBusy = true;
  const btn = document.querySelector('[data-action="resync-cal-sync"]');
  if (btn) { btn.classList.add('is-pending'); btn.disabled = true; }
  // Disable the sync toggles while the resync runs — flipping one mid-resync
  // would race the delete-all + full-push sequence.
  const toggleRows = [
    '[data-action="toggle-cal-sync"]',
    '[data-action="toggle-cal-sync-habits"]',
    '[data-action="toggle-cal-sync-todos"]',
    '[data-action="toggle-cal-sync-birthdays"]',
    '[data-action="toggle-cal-sync-events"]',
  ].map(s => document.querySelector(s)).filter(Boolean);
  toggleRows.forEach(r => r.classList.add('is-pending'));
  const progressEl = document.getElementById('calSyncProgress');
  const progressText = document.getElementById('calSyncProgressText');
  const progressFill = document.getElementById('calSyncProgressFill');
  try {
    if (progressEl) progressEl.style.display = '';
    if (progressFill) progressFill.style.width = '0%';
    try {
      await disableCalSync({
        onProgress: _calSyncProgressCb(progressEl, progressText, progressFill, 'removing_type', 'remove_complete'),
      });
    } catch (err) {
      // Wipe failed: the calendar, ledger and enabled flag are untouched —
      // abort the resync so the user can retry from a consistent state.
      console.error('[cal-sync] resync wipe failed', err);
      showToast(t('cal_sync.resync_failed'), 'error');
      await updateCalSyncUI();
      return;
    }
    const calId = await enableCalSync();
    if (!calId) {
      // Re-enable failed (e.g. token/scope issue): stay disabled with events
      // deleted — the user can toggle sync back on manually to re-push.
      showToast(t('cal_sync.enable_failed'), 'error');
      await updateCalSyncUI();
      return;
    }
    await reconcileCalendar(
      _calSyncProgressCb(progressEl, progressText, progressFill, 'syncing_type', 'sync_complete'),
    );
    showToast(t('cal_sync.resynced'), 'success');
    await updateCalSyncUI();
  } finally {
    _calSyncBusy = false;
    if (btn) { btn.classList.remove('is-pending'); btn.disabled = false; }
    toggleRows.forEach(r => r.classList.remove('is-pending'));
  }
}

async function toggleCalSyncSub(subKey) {
  if (_calSyncBusy) return;
  _calSyncBusy = true;
  const row = document.querySelector(`[data-action="toggle-cal-sync-${subKey}"]`);
  if (row) row.classList.add('is-pending');
  const progressEl = document.getElementById('calSyncProgress');
  const progressText = document.getElementById('calSyncProgressText');
  const progressFill = document.getElementById('calSyncProgressFill');
  try {
    const settingKey = `gcal_sync_${subKey}`;
    const { data } = await state.db.from('settings').select('value').eq('key', settingKey).single();
    const current = data?.value !== 'false'; // defaults to true
    const newVal = !current;
    await state.db.from('settings').upsert(
      { key: settingKey, value: newVal ? 'true' : 'false', updated_at: new Date().toISOString() },
      { onConflict: 'key' }
    );
    await updateCalSyncUI();
    // subKey is 'habits', 'todos', 'birthdays' or 'events' → item type is singular
    const itemType = subKey.replace(/s$/, ''); // 'habit', 'todo', 'birthday', 'event'
    const label = t(`cal_sync.${subKey}`);
    const msgKey = newVal ? 'syncing_type' : 'removing_type';
    const doneKey = newVal ? 'sync_complete' : 'remove_complete';
    if (progressEl) progressEl.style.display = '';
    if (progressFill) progressFill.style.width = '40%'; // indeterminate pulse
    if (progressText) progressText.textContent = t(`cal_sync.${msgKey}`, label);
    if (!newVal) {
      await deleteTypeEvents(itemType);
    } else {
      await pushCalType(itemType);
    }
    if (progressText) progressText.textContent = t(`cal_sync.${doneKey}`);
    if (progressFill) progressFill.style.width = '100%';
    setTimeout(() => { if (progressEl) progressEl.style.display = 'none'; }, 1500);
  } finally {
    _calSyncBusy = false;
    if (row) row.classList.remove('is-pending');
  }
}

window.toggleCalSync = toggleCalSync;
window.toggleCalSyncSub = toggleCalSyncSub;
window.resyncCalSync = resyncCalSync;
window.markCategoryRenamed = markCategoryRenamed;

// ── Delete account (Settings > Account > Danger Zone) ──

(function initDeleteAccount() {
  const btn = document.getElementById('deleteAccountBtn');
  if (!btn) return;
  // Hide in demo mode — no account to delete
  if (state.demoMode) {
    const pane = document.getElementById('settingsPane-account');
    if (pane) pane.style.display = 'none';
    const nav = document.querySelector('[data-pane="account"]');
    if (nav) nav.style.display = 'none';
    return;
  }
  btn.addEventListener('click', () => {
    const lang = getLang();
    const confirmWord = lang === 'fr' ? 'SUPPRIMER' : lang === 'es' ? 'ELIMINAR' : 'DELETE';
    // Pick backend-specific message; name the actual Drive folder being deleted
    const bodyKey = state.driveMode ? 'account.confirm_body_drive' : 'account.confirm_body_local';
    const folderName = driveFolderNames(currentHostname()).personal;
    showConfirmAction(
      t('account.confirm_title'),
      t(bodyKey, { folder: folderName }),
      async () => {
        // Show progress inside the modal
        const msgEl = document.getElementById('confirmActionMessage');
        const detailEl = document.getElementById('confirmActionDetail');
        const iconWrap = document.querySelector('.confirm-action-icon-wrap');
        if (detailEl) detailEl.style.display = 'none';
        if (iconWrap) iconWrap.innerHTML = '';

        function setStep(text) {
          if (msgEl) msgEl.textContent = text;
        }

        // The wipe runs as gated steps: any failure aborts the whole flow and
        // the account connection stays intact, so the user can retry. Steps
        // are naturally retryable: a re-run only processes what is left.
        const abort = (stepKey, err) => {
          console.error(`[account] deletion aborted at ${stepKey}`, err);
          showToast(t('account.step_failed', { step: t(stepKey) }), 'error');
          window.location.href = window.location.origin + window.location.pathname;
        };

        // 1. Delete groups created by this user — removes them for all
        // members, so it runs first while the token is known good.
        if (state.sharing) {
          try {
            setStep(t('account.step_created_groups'));
            await state.sharing.deleteOwnedGroups();
          } catch (err) { abort('account.step_created_groups', err); return; }

          // 2. Leave joined groups (no keep-copies dialog — personal data
          // is wiped next anyway).
          try {
            setStep(t('account.step_joined_groups'));
            await state.sharing.leaveJoinedGroups();
          } catch (err) { abort('account.step_joined_groups', err); return; }
        }

        // 3. Delete the synced calendar — it must actually be deleted before
        // account data goes, so a calendar full of user data can never
        // silently orphan.
        try {
          const prefs = await getCalSyncPrefs();
          if (prefs?.enabled) {
            setStep(t('account.step_calendar'));
            await disableCalSync({ deleteCalendar: true });
          }
        } catch (err) { abort('account.step_calendar', err); return; }

        // 4. Permanently delete personal data via the adapter.
        setStep(t('account.step_data'));
        const result = await (db.adapter?.deletePersonalData?.() || { ok: false, error: 'Not supported' });
        if (!result.ok) { abort('account.step_data', new Error(result.error || 'unknown error')); return; }

        // 5. Revoke OAuth (best effort, last) and disconnect — tears down
        // the adapter, clears creds, reloads to gate.
        setStep(t('account.step_signout'));
        try { await db.adapter?.revokeToken?.(); } catch { /* best effort */ }
        await disconnect();
      },
      null,
      {
        keepOpen: true,
        btnText: t('account.delete_btn'),
        iconSvg: lucideIcon('alert-triangle', 32, '#ef4444'),
        btnIconSvg: lucideIcon('trash-2', 16, '#fff'),
        confirmWord,
        confirmPlaceholder: t('account.confirm_placeholder'),
      }
    );
  });
})();

window.toggleSearch = toggleSearch;
window.clearPageSearch = clearPageSearch;
window.dismissSchemaBanner = dismissSchemaBanner;
window.showCompareModal = showCompareModal;
window.closeCompareModal = closeCompareModal;

// CSP delegation for main handled in js/delegation.js — no per-module listeners

// --- Environment badge + dev favicon ---
(function() {
  const h = location.hostname;
  let env = null;
  if (h.startsWith('dev.') || h.includes('dev.delaclaw')) env = 'DEV';
  else if (h === 'localhost' || h === '127.0.0.1') env = 'LOCAL';
  if (!env) return;
  const badge = document.createElement('div');
  badge.className = 'env-badge';
  badge.textContent = env;
  document.body.appendChild(badge);
  // Swap favicon
  const favLink = document.querySelector('link[rel="icon"]');
  if (favLink) favLink.href = 'icons/favicon-dev.png';
})();
