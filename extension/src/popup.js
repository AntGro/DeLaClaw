// ===================================================================
// popup.js — UI only (spec §6). The popup never runs auth and never
// touches Drive: it talks to the service worker by message and the
// worker does the work. All user data reaches the DOM via textContent;
// the popup builds no markup from user data.
//
// Guards (spec §7, the app's standing rule): every mutating control
// disables itself until its write settles; Done guards per habit ID.
// A failed write keeps the typed text and shows the error.
//
// Privacy: the worker decides what's masked (data.js) and this file
// only honours it. A masked habit's name stays in a closure until its
// eye is clicked, so it reaches the DOM in no form at all before
// then — no text, no title, no aria-label. The reveal goes into
// privacy-pure's session set, which here means this document: Chrome
// destroys the popup when it closes, so the next open starts masked
// again with nothing to clear. There's no idle timer as in the app,
// because a popup that loses focus is already gone.
// ===================================================================

import { VARIANT } from './variant.js';
import { makeT, pickLang } from './i18n.js';
import { buildCaptureText, PRIVACY_MASK, TODO_PRIORITIES } from './data.js';
import { isPrivacyKeyRevealed, privacyKey, revealPrivacyKey } from './privacy-pure.js';

const t = makeT(pickLang(chrome.i18n.getUILanguage()));

const $ = (id) => document.getElementById(id);
const els = {
  appName: $('appName'),
  variantTag: $('variantTag'),
  accountLine: $('accountLine'),
  confirmBox: $('confirmBox'),
  confirmText: $('confirmText'),
  confirmHint: $('confirmHint'),
  confirmBtn: $('confirmBtn'),
  signedOutBox: $('signedOutBox'),
  signInHint: $('signInHint'),
  signInBtn: $('signInBtn'),
  mainBox: $('mainBox'),
  quickAddTitle: $('quickAddTitle'),
  todoText: $('todoText'),
  todoCategory: $('todoCategory'),
  todoPriority: $('todoPriority'),
  todoDue: $('todoDue'),
  categoryLabel: $('categoryLabel'),
  priorityLabel: $('priorityLabel'),
  dueDateLabel: $('dueDateLabel'),
  addBtn: $('addBtn'),
  savePageBtn: $('savePageBtn'),
  pageTitle: $('pageTitle'),
  dueTitle: $('dueTitle'),
  loadingHabits: $('loadingHabits'),
  habitList: $('habitList'),
  noHabits: $('noHabits'),
  statusLine: $('statusLine'),
  openAppBtn: $('openAppBtn'),
  signOutBtn: $('signOutBtn'),
};

const pendingDone = new Set();
let currentTab = null;

function sendMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!res || !res.ok) return reject(new Error(res?.error || 'The extension failed.'));
      resolve(res);
    });
  });
}

function showStatus(message, isError = false) {
  els.statusLine.textContent = message || '';
  els.statusLine.classList.toggle('error', isError);
}

function setTexts() {
  els.appName.textContent = VARIANT.name;
  if (VARIANT.isDev) {
    els.variantTag.hidden = false;
    els.variantTag.textContent = 'DEV';
  }
  els.confirmText.textContent = t('confirmAccount');
  els.confirmHint.textContent = t('confirmAccountHint');
  els.confirmBtn.textContent = t('confirmButton');
  els.signInHint.textContent = t('signInHint');
  els.signInBtn.textContent = t('signIn');
  els.quickAddTitle.textContent = t('quickAdd');
  els.todoText.placeholder = t('todoPlaceholder');
  els.categoryLabel.textContent = t('categoryLabel');
  els.priorityLabel.textContent = t('priorityLabel');
  els.dueDateLabel.textContent = t('dueDateLabel');
  els.addBtn.textContent = t('addButton');
  els.savePageBtn.textContent = t('savePage');
  els.dueTitle.textContent = t('dueHabits');
  els.loadingHabits.textContent = t('loading');
  els.noHabits.textContent = t('noDueHabits');
  els.openAppBtn.textContent = t('openApp');
  els.signOutBtn.textContent = t('signOut');
  for (const p of TODO_PRIORITIES) {
    const opt = document.createElement('option');
    opt.value = p;
    opt.textContent = p;
    els.todoPriority.appendChild(opt);
  }
  els.todoPriority.value = 'normal';
}

function fillCategories(categories, defaultCategoryId) {
  els.todoCategory.replaceChildren();
  const general = document.createElement('option');
  general.value = defaultCategoryId || '';
  general.textContent = t('generalCategory');
  els.todoCategory.appendChild(general);
  for (const c of categories) {
    const opt = document.createElement('option');
    opt.value = c.id;
    // A hidden category arrives already masked and stays selectable:
    // the worker kept the real name, and quick-add re-reads it there.
    opt.textContent = c.name;
    if (c.masked) opt.title = t('hiddenContent');
    els.todoCategory.appendChild(opt);
  }
  els.todoCategory.value = defaultCategoryId || '';
}

// The app's Lucide eye (js/icons.js), built node by node because the
// popup sets no markup at all. Keep the path in step with LUCIDE_PATHS.
function eyeIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [k, v] of Object.entries({
    width: '15', height: '15', viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round',
    'stroke-linejoin': 'round', 'aria-hidden': 'true',
  })) svg.setAttribute(k, v);
  const outline = document.createElementNS(ns, 'path');
  outline.setAttribute('d', 'M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0');
  const pupil = document.createElementNS(ns, 'circle');
  pupil.setAttribute('cx', '12');
  pupil.setAttribute('cy', '12');
  pupil.setAttribute('r', '3');
  svg.append(outline, pupil);
  return svg;
}

// One habit's eye reveals that habit and nothing else. The popup shows
// no buckets, so there's no subtree to open — a sibling in the same
// hidden bucket keeps its own eye.
function privacyEye(habit, nameEl) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'privacy-eye-btn';
  btn.title = t('reveal');
  btn.setAttribute('aria-label', t('reveal'));
  btn.appendChild(eyeIcon());
  btn.addEventListener('click', () => {
    revealPrivacyKey(privacyKey('habits', habit.id));
    nameEl.classList.remove('privacy-mask');
    nameEl.removeAttribute('role');
    nameEl.removeAttribute('aria-label');
    nameEl.removeAttribute('title');
    nameEl.textContent = habit.name || '';
    btn.remove();
  });
  return btn;
}

function renderHabits(habits, today) {
  els.loadingHabits.hidden = true;
  els.habitList.replaceChildren();
  els.noHabits.hidden = habits.length !== 0;
  for (const h of habits) {
    const li = document.createElement('li');
    li.className = 'habit-row';
    const name = document.createElement('span');
    name.className = 'habit-name';
    // A habit revealed earlier in this popup stays revealed if the
    // list renders again; closing the popup is what re-hides it.
    const masked = h.masked && !isPrivacyKeyRevealed(privacyKey('habits', h.id));
    if (masked) {
      name.classList.add('privacy-mask');
      name.setAttribute('role', 'img');
      name.setAttribute('aria-label', t('hiddenContent'));
      name.title = t('hiddenContent');
      name.textContent = PRIVACY_MASK;
    } else {
      name.textContent = h.name || '';
    }
    li.appendChild(name);
    if (masked) li.appendChild(privacyEye(h, name));
    if (h.next_due && h.next_due < today) {
      const badge = document.createElement('span');
      badge.className = 'overdue-badge';
      badge.textContent = t('overdue');
      li.appendChild(badge);
    }
    const btn = document.createElement('button');
    btn.className = 'btn small';
    btn.dataset.habitId = h.id;
    btn.textContent = t('doneButton');
    btn.disabled = pendingDone.has(h.id);
    btn.addEventListener('click', () => markHabitDone(h.id, btn, li));
    li.appendChild(btn);
    els.habitList.appendChild(li);
  }
}

async function markHabitDone(habitId, btn, li) {
  if (pendingDone.has(habitId)) return;
  pendingDone.add(habitId);
  btn.disabled = true;
  btn.classList.add('is-pending');
  btn.setAttribute('aria-busy', 'true');
  showStatus('');
  try {
    await sendMessage({ type: 'markHabitDone', habitId });
    li.remove();
    if (els.habitList.children.length === 0) els.noHabits.hidden = false;
    showStatus(t('habitDoneOk'));
  } catch (e) {
    showStatus(e.message, true);
  } finally {
    pendingDone.delete(habitId);
    btn.disabled = false;
    btn.classList.remove('is-pending');
    btn.removeAttribute('aria-busy');
  }
}

async function addTodo() {
  const text = els.todoText.value.trim();
  if (!text || els.addBtn.disabled) return;
  els.addBtn.disabled = true;
  els.addBtn.classList.add('is-pending');
  els.addBtn.setAttribute('aria-busy', 'true');
  showStatus(t('adding'));
  try {
    await sendMessage({
      type: 'quickAdd',
      text,
      priority: els.todoPriority.value || 'normal',
      categoryId: els.todoCategory.value || null,
      dueDate: els.todoDue.value || null,
    });
    els.todoText.value = '';
    els.todoDue.value = '';
    showStatus(t('addedOk'));
  } catch (e) {
    // The typed text stays put — nothing is dropped silently.
    showStatus(e.message, true);
  } finally {
    els.addBtn.disabled = false;
    els.addBtn.classList.remove('is-pending');
    els.addBtn.removeAttribute('aria-busy');
    els.todoText.focus();
  }
}

async function loadPopupData() {
  els.loadingHabits.hidden = false;
  try {
    const data = await sendMessage({ type: 'getPopupData' });
    fillCategories(data.categories, data.defaultCategoryId);
    renderHabits(data.dueHabits, data.today);
  } catch (e) {
    els.loadingHabits.hidden = true;
    showStatus(e.message, true);
  }
}

async function refresh() {
  showStatus('');
  els.confirmBox.hidden = true;
  els.signedOutBox.hidden = true;
  els.mainBox.hidden = true;
  els.signOutBtn.hidden = true;
  let status;
  try {
    status = await sendMessage({ type: 'getStatus' });
  } catch (e) {
    showStatus(e.message, true);
    return;
  }
  if (!status.signedIn) {
    els.signedOutBox.hidden = false;
    els.accountLine.textContent = '';
    return;
  }
  els.signOutBtn.hidden = false;
  els.accountLine.textContent = status.email ? `${t('signedInAs')} ${status.email}` : '';
  if (!status.confirmed) {
    els.confirmBox.hidden = false;
    return;
  }
  els.mainBox.hidden = false;
  await loadPopupData();
  await loadCurrentTab();
}

async function loadCurrentTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.url || !tab.title) return;
    currentTab = tab;
    els.pageTitle.textContent = tab.title;
  } catch (_) {
    // activeTab may not cover this tab; capture stays unavailable.
  }
}

function wireEvents() {
  els.signInBtn.addEventListener('click', async () => {
    els.signInBtn.disabled = true;
    try {
      await sendMessage({ type: 'signIn' });
      await refresh();
    } catch (e) {
      showStatus(e.message, true);
    } finally {
      els.signInBtn.disabled = false;
    }
  });
  els.confirmBtn.addEventListener('click', async () => {
    els.confirmBtn.disabled = true;
    try {
      const status = await sendMessage({ type: 'getStatus' });
      await sendMessage({ type: 'confirmAccount', email: status.email });
      await refresh();
    } catch (e) {
      showStatus(e.message, true);
    } finally {
      els.confirmBtn.disabled = false;
    }
  });
  els.signOutBtn.addEventListener('click', async () => {
    try {
      await sendMessage({ type: 'signOut' });
    } catch (_) { /* already signed out locally */ }
    await refresh();
  });
  els.openAppBtn.addEventListener('click', () => {
    chrome.tabs.create({ url: VARIANT.appUrl });
  });
  els.addBtn.addEventListener('click', addTodo);
  els.todoText.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addTodo();
  });
  els.savePageBtn.addEventListener('click', () => {
    if (!currentTab) return;
    els.todoText.value = buildCaptureText(currentTab.title, currentTab.url);
    els.todoText.focus();
  });
}

// Theme follows the OS preference; the app's own variables come from
// style.css, injected by the packaging script.
if (window.matchMedia('(prefers-color-scheme: light)').matches) {
  document.documentElement.setAttribute('data-theme', 'light');
}
setTexts();
wireEvents();
refresh();
