import { lucideIcon } from './icons.js';
import { t, getLang } from './i18n.js';
import state, { DEFAULT_CATEGORY_PALETTE } from './state.js';
import { APP_VERSION } from './version.js';
import { layoutLevel } from './sections-pure.js';
import { parseLocalDate } from './calendar-pure.js';

// ===================================================================
// UTILS
// ===================================================================
function esc(s) { const d = document.createElement('div'); d.textContent = s || ''; return d.innerHTML.replace(/"/g, '\x26quot;'); }
function escQ(s) { return esc(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'"); }

function deepEqual(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (typeof a !== typeof b) return false;
  if (typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  const ak = Object.keys(a), bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  for (const k of ak) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!deepEqual(a[k], b[k])) return false;
  }
  return true;
}

// Underscore italic: _text_ → <em>, Slack-style. The opening _ must
// not follow a word character (letter/digit/underscore) nor precede
// whitespace or another _; the closing _ must not follow whitespace
// or _ nor precede a word character. So snake_case, file_names and
// email addresses stay literal, and __ is never parsed (bold is **).
const UNDERSCORE_EM_RE = /(?<![\p{L}\p{N}_])_(?![\s_])(.+?)(?<![\s_])_(?![\p{L}\p{N}_])/gu;

/** Placeholder lift/restore shared by the markdown passes that must
 *  keep regions (code, URLs) out of an emphasis pass: a lifted region
 *  is swapped for a control-character placeholder — non-word,
 *  non-space, so the emphasis boundary rules still read the prose
 *  around it as continuous — and restored afterwards. `keep` picks
 *  what is stored for a match; by default the match itself (a code
 *  span in mdPlainText stores its contents instead: the delimiters
 *  are gone for good). */
function createLifter() {
  const lifted = [];
  return {
    lift(text, re, keep) {
      return text.replace(re, (...args) => {
        lifted.push(keep ? keep(...args) : args[0]);
        return `\u0001${lifted.length - 1}\u0002`;
      });
    },
    restore(text) {
      return text.replace(/\u0001(\d+)\u0002/g, (_, i) => lifted[Number(i)]);
    },
  };
}

/** renderMd's underscore pass. The regions underscores must never
 *  touch are lifted out first and restored after: code blocks and
 *  code spans (already HTML by this point), markdown-link
 *  destinations and bare URLs — an underscore there is an address
 *  character, not emphasis. */
function underscoreItalic(html) {
  const lifter = createLifter();
  html = lifter.lift(html, /<pre[^>]*>[\s\S]*?<\/pre>/g);
  html = lifter.lift(html, /<code[^>]*>[\s\S]*?<\/code>/g);
  html = lifter.lift(html, /\]\((?:https?:\/\/|www\.|#)[^\s)]*\)/g);
  html = lifter.lift(html, /https?:\/\/[^\s<&]+/g);
  html = lifter.lift(html, /www\.[^\s<&]+/g);
  html = html.replace(UNDERSCORE_EM_RE, '<em>$1</em>');
  return lifter.restore(html);
}

/** Lightweight markdown renderer: escapes HTML first, then applies markdown formatting */
function renderMd(text) {
  if (!text) return '';
  let html = esc(text);
  // Code blocks (``` ... ```) — must come before inline code
  html = html.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => `<pre class="md-code-block"><code>${code.trim()}</code></pre>`);
  // Inline code
  html = html.replace(/`([^`\n]+)`/g, '<code class="md-inline-code">$1</code>');
  // Bold
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  // Italic (single * not preceded/followed by space only)
  html = html.replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '<em>$1</em>');
  // Underscore italic (_text_) — before the link passes, with code
  // and URL regions lifted out (see underscoreItalic)
  html = underscoreItalic(html);
  // Links [text](url) — supports https://, http://, and www. prefixes
  html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  html = html.replace(/\[([^\]]+)\]\((www\.[^\s)]+)\)/g, '<a href="https://$2" target="_blank" rel="noopener">$1</a>');
  // Internal deep links [text](#type/id)
  html = html.replace(/\[([^\]]+)\]\(#((?:todo|habit|birthday|vest|flashcard|list|listitem)\/[\w-]+)\)/g, (_, text, ref) => {
    if (!parseDeepLink('#' + ref)) return `[${text}](#${ref})`;
    return `<a href="#${ref}" class="deep-link" data-deep-link="${ref}">${text}</a>`;
  });
  // The Tips view link [text](#groups/tips) — a view address, not
  // an item deep link, so parseDeepLink does not know it; it rides
  // the same anchor shape and main.js's deep-link click handler
  // routes it to the Tips pane.
  html = html.replace(/\[([^\]]+)\]\(#(groups\/tips)\)/g, '<a href="#$2" class="deep-link" data-deep-link="$2">$1</a>');
  // The per-game view links [text](#groups/games/chess) and
  // [text](#groups/games/backgammon) — same view-address family,
  // routed by the same click handler to the named game's pane.
  html = html.replace(/\[([^\]]+)\]\(#(groups\/games\/(?:chess|backgammon|tarot))\)/g, '<a href="#$2" class="deep-link" data-deep-link="$2">$1</a>');
  // A real group's game link [text](#groups/<groupId>/games/chess)
  // — the same family one level down, routed to that group's Games
  // subview. The id segment excludes the reserved words above, so
  // the solo links can never be captured by this pass.
  html = html.replace(/\[([^\]]+)\]\(#(groups\/(?!games\/|tips$)[\w-]+\/games\/(?:chess|backgammon|tarot))\)/g, '<a href="#$2" class="deep-link" data-deep-link="$2">$1</a>');
  // Bare URLs (not already in an <a> tag)
  html = html.replace(/(?<!href="|">)(https?:\/\/[^\s<&]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
  html = html.replace(/(?<!href="|"|\/)(www\.[^\s<&]+)/g, '<a href="https://$1" target="_blank" rel="noopener">$1</a>');
  // Markdown tables — detect pipe-delimited rows and convert to <table>
  html = renderMdTables(html);
  // Line breaks (only on remaining text, not inside <table> blocks)
  html = html.replace(/\n/g, '<br>');
  return html;
}

/**
 * The words renderMd would show, with none of its markup: links keep
 * only their label, emphasis and code markers go, bare URLs stay as
 * written. For titles that sit inside another control — a live anchor
 * inside a button is invalid and ambiguous — and for remote text that
 * must never become live markup. Returns plain text; callers esc() it.
 */
function mdPlainText(text) {
  if (!text) return '';
  const lifter = createLifter();
  let out = String(text);
  // Code contents and bare URLs are literal text, not markup: lift
  // them out before any emphasis pass runs — the same protection
  // underscoreItalic gives the renderer, so the plain text matches
  // what renderMd displays (`_my_var_` in a code span and a _foo_
  // segment in a URL survive; stripping the delimiters first would
  // expose them to the emphasis passes). Code stores its contents
  // (the delimiters go); a URL stores itself. The lift wraps the
  // whole conversion, so the ** and * passes gain the same
  // protection: markers inside code are content, not emphasis.
  // Links resolve before the bare-URL lift, so a link's address
  // never reaches the emphasis passes at all.
  out = lifter.lift(out, /```\w*\n?([\s\S]*?)```/g, (m, code) => code);
  out = lifter.lift(out, /`([^`\n]+)`/g, (m, code) => code);
  out = out.replace(/\[([^\]]+)\]\([^\s)]+\)/g, '$1');
  out = lifter.lift(out, /https?:\/\/[^\s]+/g);
  out = lifter.lift(out, /www\.[^\s]+/g);
  out = out.replace(/\*\*(.+?)\*\*/g, '$1');
  out = out.replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '$1');
  out = out.replace(UNDERSCORE_EM_RE, '$1');
  return lifter.restore(out);
}

/** Parse pipe-delimited markdown tables within already-escaped HTML */
function renderMdTables(html) {
  // Split by newlines, identify contiguous table blocks, convert them
  const lines = html.split('\n');
  const result = [];
  let i = 0;
  while (i < lines.length) {
    // A table needs at least: header row, separator row (with ---), and optionally data rows
    // Check if current line looks like a table row: starts/contains pipes
    if (isTableRow(lines[i]) && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      // Collect all contiguous table rows
      const tableLines = [lines[i], lines[i + 1]];
      let j = i + 2;
      while (j < lines.length && isTableRow(lines[j])) {
        tableLines.push(lines[j]);
        j++;
      }
      result.push(buildTable(tableLines));
      i = j;
    } else {
      result.push(lines[i]);
      i++;
    }
  }
  return result.join('\n');
}

function isTableRow(line) {
  if (!line) return false;
  const trimmed = line.trim();
  return trimmed.includes('|') && trimmed.split('|').length >= 2;
}

function isTableSeparator(line) {
  if (!line) return false;
  const trimmed = line.trim();
  // Separator row: cells contain only dashes, colons, spaces, and pipes
  const cells = splitTableRow(trimmed);
  return cells.length >= 1 && cells.every(c => /^[\s:]*-{1,}[\s:]*$/.test(c));
}

function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map(c => c.trim());
}

function buildTable(tableLines) {
  const headerCells = splitTableRow(tableLines[0]);
  // Parse alignment from separator row
  const sepCells = splitTableRow(tableLines[1]);
  const aligns = sepCells.map(c => {
    const t = c.trim();
    if (t.startsWith(':') && t.endsWith(':')) return 'center';
    if (t.endsWith(':')) return 'right';
    return 'left';
  });

  let tableHtml = '<table class="md-table"><thead><tr>';
  headerCells.forEach((cell, idx) => {
    const align = aligns[idx] || 'left';
    tableHtml += `<th style="text-align:${align}">${cell}</th>`;
  });
  tableHtml += '</tr></thead><tbody>';

  for (let r = 2; r < tableLines.length; r++) {
    const cells = splitTableRow(tableLines[r]);
    tableHtml += '<tr>';
    headerCells.forEach((_, idx) => {
      const align = aligns[idx] || 'left';
      tableHtml += `<td style="text-align:${align}">${cells[idx] || ''}</td>`;
    });
    tableHtml += '</tr>';
  }

  tableHtml += '</tbody></table>';
  return tableHtml;
}

let _toastTimer = null;
function showToast(msg, type = 'info', duration = 2500) {
  const t = document.getElementById('toast');
  // A new toast replaces the old timer, so an earlier expiry can't
  // hide (or blank) the message that superseded it.
  if (_toastTimer) clearTimeout(_toastTimer);
  t.textContent = msg;
  t.className = `toast show ${type}`;
  _toastTimer = setTimeout(() => {
    _toastTimer = null;
    t.className = 'toast';
    // Privacy masking: a toast can name a revealed item, so its text
    // leaves the DOM when it expires instead of sitting there hidden.
    t.textContent = '';
  }, duration);
}




// ===================================================================
// DELETE CONFIRMATION MODAL
// ===================================================================
// ===================================================================
let _confirmActionCallback = null;
let _confirmCancelCallback = null;
let _confirmActionKeepOpen = false;
let _confirmActionLocked = false;
let _confirmActionProgressText = null;

function showConfirmAction(title, message, onConfirm, detail, opts) {
  document.getElementById('confirmActionTitle').textContent = title;
  // Message is plain text by default. Callers whose message embeds a
  // markdown-rendered value (list item text, habit name) pass
  // opts.messageHtml with the value already run through renderMd —
  // otherwise the raw [text](url) syntax shows in the modal.
  const msgEl = document.getElementById('confirmActionMessage');
  if (opts?.messageHtml) msgEl.innerHTML = message;
  else msgEl.textContent = message;
  const detailEl = document.getElementById('confirmActionDetail');
  if (detail) {
    if (opts?.detailHtml) {
      detailEl.innerHTML = detail;
    } else {
      detailEl.textContent = detail;
    }
    detailEl.style.display = 'block';
  } else {
    detailEl.style.display = 'none';
  }
  // Toggle checkbox (optional)
  const toggleWrap = document.getElementById('confirmActionToggle');
  const toggleInput = document.getElementById('confirmActionToggleInput');
  const toggleLabel = document.getElementById('confirmActionToggleLabel');
  if (opts?.toggleLabel) {
    toggleLabel.textContent = opts.toggleLabel;
    toggleInput.checked = opts.toggleChecked !== false; // default true
    toggleWrap.style.display = '';
  } else {
    toggleWrap.style.display = 'none';
  }
  // Custom confirm button text (default: Delete)
  const btnTextEl = document.getElementById('confirmActionBtnText');
  if (btnTextEl) btnTextEl.textContent = opts?.btnText || 'Delete';
  // Custom icon (swap trash SVG for another Lucide icon)
  const iconWrap = document.querySelector('.confirm-action-icon-wrap');
  if (iconWrap) {
    if (opts?.iconSvg) {
      iconWrap.dataset.originalHtml = iconWrap.innerHTML;
      iconWrap.innerHTML = opts.iconSvg;
    }
  }
  // Custom button icon (swap trash SVG on the action button)
  const btnEl = document.getElementById('confirmActionBtn');
  if (btnEl) {
    const btnSvg = btnEl.querySelector('svg');
    if (opts?.btnIconSvg && btnSvg) {
      btnEl.dataset.originalBtnSvg = btnSvg.outerHTML;
      btnSvg.outerHTML = opts.btnIconSvg;
    }
  }
  // Translate Cancel button (allow custom label via opts)
  const cancelBtn = document.getElementById('confirmActionCancelBtn');
  if (cancelBtn) cancelBtn.textContent = opts?.cancelLabel || t('common.cancel');
  // Variant: 'neutral' uses accent color instead of red
  const modal = document.querySelector('.confirm-action-modal');
  if (modal) {
    modal.classList.toggle('confirm-neutral', opts?.variant === 'neutral');
  }
  // Confirm word (type "DELETE" to confirm)
  const confirmWordWrap = document.getElementById('confirmWordWrap');
  const confirmWordInput = document.getElementById('confirmWordInput');
  if (opts?.confirmWord && confirmWordWrap && confirmWordInput) {
    confirmWordInput.value = '';
    confirmWordInput.placeholder = opts.confirmPlaceholder || `Type ${opts.confirmWord} to confirm`;
    confirmWordWrap.style.display = '';
    // Disable confirm button until word matches
    const btn = document.getElementById('confirmActionBtn');
    if (btn) btn.disabled = true;
    confirmWordInput._handler = () => {
      if (btn) btn.disabled = confirmWordInput.value.trim() !== opts.confirmWord;
    };
    confirmWordInput.addEventListener('input', confirmWordInput._handler);
  } else if (confirmWordWrap) {
    confirmWordWrap.style.display = 'none';
  }
  _confirmActionCallback = onConfirm;
  _confirmActionKeepOpen = !!opts?.keepOpen;
  _confirmActionProgressText = opts?.progressText || null;
  _confirmCancelCallback = opts?.onCancel || null;
  document.getElementById('confirmActionModal').classList.add('visible');
}

function closeConfirmAction() {
  if (_confirmActionLocked) return; // deletion in progress
  document.getElementById('confirmActionModal').classList.remove('visible');
  // Privacy masking: the message and detail can carry a revealed
  // name (markdown HTML included), so nothing the caller put in the
  // modal stays in the hidden DOM after it closes. showConfirmAction
  // rewrites every one of these on each open.
  for (const id of ['confirmActionTitle', 'confirmActionMessage', 'confirmActionDetail', 'confirmActionToggleLabel']) {
    const el = document.getElementById(id);
    if (el) el.textContent = '';
  }
  const detailEl = document.getElementById('confirmActionDetail');
  if (detailEl) detailEl.style.display = 'none';
  const cancelCb = _confirmCancelCallback;
  _confirmActionCallback = null;
  _confirmCancelCallback = null;
  _confirmActionKeepOpen = false;
  if (cancelCb) try { cancelCb(); } catch {}
  // Reset busy state left by a keepOpen in-progress run
  const busyBtn = document.getElementById('confirmActionBtn');
  if (busyBtn) { busyBtn.classList.remove('loading'); busyBtn.disabled = false; }
  const cancelBtn2 = document.getElementById('confirmActionCancelBtn');
  if (cancelBtn2) cancelBtn2.style.display = '';
  _confirmActionProgressText = null;
  // Reset variant
  const modal = document.querySelector('.confirm-action-modal');
  if (modal) modal.classList.remove('confirm-neutral');
  // Reset toggle
  const toggleWrap = document.getElementById('confirmActionToggle');
  if (toggleWrap) toggleWrap.style.display = 'none';
  // Reset confirm word input
  const confirmWordWrap = document.getElementById('confirmWordWrap');
  const confirmWordInput = document.getElementById('confirmWordInput');
  if (confirmWordWrap) confirmWordWrap.style.display = 'none';
  if (confirmWordInput) {
    if (confirmWordInput._handler) {
      confirmWordInput.removeEventListener('input', confirmWordInput._handler);
      delete confirmWordInput._handler;
    }
    confirmWordInput.value = '';
  }
  const confirmBtn = document.getElementById('confirmActionBtn');
  if (confirmBtn) confirmBtn.disabled = false;
  // Reset custom button text
  const btnTextEl = document.getElementById('confirmActionBtnText');
  if (btnTextEl) btnTextEl.textContent = 'Delete';
  // Reset custom icon if it was changed
  const iconWrap = document.querySelector('.confirm-action-icon-wrap');
  if (iconWrap && iconWrap.dataset.originalHtml) {
    iconWrap.innerHTML = iconWrap.dataset.originalHtml;
    delete iconWrap.dataset.originalHtml;
  }
  // Reset custom button icon if it was changed
  const btnEl = document.getElementById('confirmActionBtn');
  if (btnEl && btnEl.dataset.originalBtnSvg) {
    const curSvg = btnEl.querySelector('svg');
    if (curSvg) curSvg.outerHTML = btnEl.dataset.originalBtnSvg;
    delete btnEl.dataset.originalBtnSvg;
  }
}

async function executeConfirmAction() {
  if (_confirmActionCallback) {
    const cb = _confirmActionCallback;
    const keepOpen = _confirmActionKeepOpen;
    const toggleInput = document.getElementById('confirmActionToggleInput');
    const toggleChecked = toggleInput ? toggleInput.checked : false;
    _confirmCancelCallback = null; // confirm path — do not fire cancel
    if (keepOpen) {
      // Lock the modal open with an in-progress effect (e.g. account
      // deletion, member removal): the confirm button shows a spinner,
      // Cancel is hidden, backdrop/Escape are blocked until the callback
      // settles, then the modal closes itself.
      _confirmActionLocked = true;
      const btn = document.getElementById('confirmActionBtn');
      const cancelBtn = document.getElementById('confirmActionCancelBtn');
      if (btn) {
        btn.disabled = true;
        btn.classList.add('loading');
        if (_confirmActionProgressText) {
          const btnTextEl = document.getElementById('confirmActionBtnText');
          if (btnTextEl) btnTextEl.textContent = _confirmActionProgressText;
        }
      }
      if (cancelBtn) cancelBtn.style.display = 'none';
      const wordWrap = document.getElementById('confirmWordWrap');
      if (wordWrap) wordWrap.style.display = 'none';
      _confirmActionCallback = null;
      _confirmActionKeepOpen = false;
      try {
        await cb(toggleChecked);
      } finally {
        _confirmActionLocked = false;
        closeConfirmAction();
      }
    } else {
      closeConfirmAction();
      await cb(toggleChecked);
    }
  }
}

// Close modals on overlay click / Escape
document.addEventListener('click', e => {
  if (e.target.id === 'snoozeModal') closeSnoozeModal();
  if (e.target.id === 'confirmActionModal') closeConfirmAction();
  if (e.target.id === 'addCategoryModal') closeAddCategoryModal();
  if (e.target.id === 'addHabitModal') closeAddHabitModal();
  if (e.target.id === 'editHabitModal') closeEditHabitModal();
  if (e.target.id === 'habitHistoryModal') closeHabitHistoryModal();
  if (e.target.id === 'addHabitCategoryModal') closeAddHabitCategoryModal();
  if (e.target.id === 'addBirthdayModal') closeAddBirthdayModal();
  if (e.target.id === 'editBirthdayModal') closeEditBirthdayModal();
  if (e.target.id === 'addListModal') closeAddListModal();
  if (e.target.id === 'editListModal') closeEditListModal();
  if (e.target.id === 'editCategoryModal') closeEditCategoryModal();
  if (e.target.id === 'editHabitCategoryModal') closeEditHabitCategoryModal();
  if (e.target.id === 'addEventModal') closeAddEventModal();
  if (e.target.id === 'editEventModal') closeEditEventModal();
  if (e.target.id === 'deleteSectionModal') closeDeleteSectionModal();
  if (e.target.id === 'deleteHabitSectionModal') closeDeleteHabitSectionModal();
  if (e.target.id === 'deleteListSectionModal') closeDeleteListSectionModal();
  if (e.target.id === 'habitSnoozeModal') closeHabitSnoozeModal();
});
// Escape routes through each modal's own close function — never a
// bare classList strip — because the close functions own the cleanup
// (privacy masking: every maskable edit modal empties its innerHTML
// there, so a revealed name can't survive in the hidden DOM). The
// list covers every modal that can show maskable content, plus the
// snooze and migration/compare modals that were already here;
// flashcards keep their own Escape handling (practice, chunk panel).
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  closeSnoozeModal(); closeConfirmAction(); closeAddCategoryModal();
  for (const name of ['closeAddHabitModal', 'closeEditHabitModal', 'closeHabitHistoryModal',
    'closeAddHabitCategoryModal', 'closeEditHabitCategoryModal', 'closeEditCategoryModal',
    'closeAddBirthdayModal', 'closeEditBirthdayModal', 'closeAddEventModal', 'closeEditEventModal',
    'closeAddListModal', 'closeEditListModal', 'closeDeleteSectionModal',
    'closeDeleteHabitSectionModal', 'closeDeleteListSectionModal', 'closeHabitSnoozeModal',
    'closeMigrationModal', 'closeCompareModal']) {
    if (window[name]) window[name]();
  }
});




// ===================================================================
// FOOTER STATS
// ===================================================================
// ===================================================================
const DB_SIZE_REFRESH_MS = 60 * 1000;
const _dbSizeByBackend = new Map();

function dbSizeBackendKey() {
  if (state.demoMode) return 'demo';
  if (state.driveMode) return 'googledrive';
  return document.getElementById('username')?.value?.trim() || 'default';
}

function dbSizeStateForCurrentBackend() {
  const key = dbSizeBackendKey();
  if (!_dbSizeByBackend.has(key)) {
    _dbSizeByBackend.set(key, { text: '—', fetchedAt: 0, unavailable: false, inFlight: null });
  }
  return _dbSizeByBackend.get(key);
}

function isMissingDbSizeRpc(error) {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const status = error.status || error.statusCode;
  const msg = String(error.message || error.error || '').toLowerCase();
  const details = String(error.details || '').toLowerCase();
  const combined = `${msg} ${details}`;
  return status === 404
    || code === 'PGRST202'
    || code === '42883'
    || (combined.includes('db_size_mb') && (
      combined.includes('could not find')
      || combined.includes('not found')
      || combined.includes('does not exist')
      || combined.includes('unknown rpc')
    ));
}

function setDbSizeText(text) {
  const el = document.getElementById('dbSizeMb');
  if (el) el.textContent = text;
}

// Footer identity links — single definition shared by the gate footer and
// the app footer, so the two can never drift apart. Icons are inlined via
// lucideIcon with an explicit 'currentColor': LUCIDE_COLORS would otherwise
// paint book-open/github in brand colours. Labels keep their data-i18n
// spans so a language switch re-translates them like any other static text.
const FOOTER_LINKS = [
  { href: 'https://docs.delaclaw.com/#/', icon: 'book-open', key: 'utils.footer_docs' },
  { href: 'https://github.com/AntGro/DeLaClaw', icon: 'github', label: 'GitHub' },
  { href: 'https://github.com/AntGro/DeLaClaw/blob/main/LICENSE', icon: 'scale', key: 'utils.footer_license' },
  { href: 'https://docs.delaclaw.com/#/privacy', icon: 'shield', key: 'utils.footer_privacy' },
];

function renderFooterIdentity() {
  const linksHtml = FOOTER_LINKS.map(l => {
    const label = l.key ? `<span data-i18n="${l.key}">${t(l.key)}</span>` : esc(l.label);
    return `<a href="${l.href}" target="_blank" rel="noopener" class="footer-link">${lucideIcon(l.icon, 13, 'currentColor')} ${label}</a>`;
  }).join('<span class="footer-sep">·</span>');
  document.querySelectorAll('.footer-links').forEach(el => { el.innerHTML = linksHtml; });
  const year = new Date().getFullYear();
  const gateCopy = document.querySelector('.gate-footer .footer-copyright');
  if (gateCopy) gateCopy.textContent = `© ${year} DeLaClaw · v${APP_VERSION}`;
  const appCopy = document.querySelector('.site-footer .footer-copyright');
  if (appCopy) appCopy.textContent = `© ${year} DeLaClaw`;
}

function updateFooterStats(viewCountsGetter) {
  const container = document.getElementById('dbStatsContainer');
  if (!container) return;

  // Get view-specific stats from the getter if provided
  const counts = viewCountsGetter ? viewCountsGetter() : null;
  let statsHtml = '';

  if (counts && counts.length) {
    statsHtml = counts.map(s => `<div class="db-stat">${s}</div>`).join('');
  }

  // DB size — only for backends with meaningful storage metrics
  if (state.demoMode) {
    // Demo mode: no persistent storage, skip DB size
    statsHtml += `<div class="db-stat">${lucideIcon('hard-drive', 14)} Demo</div>`;
  } else if (state.driveMode) {
    // Google Drive: show estimated data size from in-memory store
    statsHtml += `<div class="db-stat">${lucideIcon('hard-drive', 14)} Google Drive · <span id="dbSizeMb">—</span></div>`;
  } else {
    // Local: show DB size with limit
    statsHtml += `<div class="db-stat">${lucideIcon('hard-drive', 14)} ${t('utils.db')}: <span id="dbSizeMb">—</span> / 500 MB</div>`;
  }
  // Sharing groups count
  if (state.sharing) {
    try {
      const groupCount = state.sharing.getAllGroups().length;
      statsHtml += `<div class="db-stat" id="footerGroupCount">${lucideIcon('users', 14)} ${groupCount} group${groupCount !== 1 ? 's' : ''}</div>`;
    } catch { /* sharing not ready */ }
  }
  // App + DB version
  const dbVer = state.dbSchemaVersion || '—';
  statsHtml += `<div class="db-stat">${lucideIcon('git-branch', 14)} v${APP_VERSION} · DB v${dbVer}</div>`;
  container.innerHTML = statsHtml;

  // Fetch DB size via RPC (only relevant for the Local backend).
  // Some servers do not install the optional db_size_mb() function;
  // cache that capability miss so realtime footer refreshes do not spam 404s.
  if (state.db.connected && !state.demoMode && !state.driveMode) {
    const dbSizeState = dbSizeStateForCurrentBackend();
    setDbSizeText(dbSizeState.text);

    const stale = Date.now() - dbSizeState.fetchedAt > DB_SIZE_REFRESH_MS;
    if (!dbSizeState.unavailable && !dbSizeState.inFlight && stale) {
      dbSizeState.inFlight = state.db.rpc('db_size_mb')
        .then(({ data, error }) => {
          const rpcError = error || (data && typeof data === 'object' && data.error ? data : null);
          if (rpcError) {
            if (isMissingDbSizeRpc(rpcError)) dbSizeState.unavailable = true;
            dbSizeState.text = '—';
          } else {
            dbSizeState.text = data == null ? '—' : `${data} MB`;
          }
          dbSizeState.fetchedAt = Date.now();
          setDbSizeText(dbSizeState.text);
        })
        .catch(error => {
          if (isMissingDbSizeRpc(error)) dbSizeState.unavailable = true;
          dbSizeState.text = '—';
          dbSizeState.fetchedAt = Date.now();
          setDbSizeText(dbSizeState.text);
        })
        .finally(() => {
          dbSizeState.inFlight = null;
        });
    }
  }
  // Real stored byte total for Google Drive: personal folder + owned group
  // folders (joined groups live on their creator's Drive and are excluded).
  // Refreshed from file listings at startup, on each Drive poll, and after
  // every upload — no in-memory estimation.
  if (state.driveMode && state.driveAdapter) {
    const el = document.getElementById('dbSizeMb');
    if (!el) return;
    const personal = state.driveAdapter.drivePersonalBytes;
    const owned = typeof state.sharing?.getOwnedGroupsBytes === 'function'
      ? state.sharing.getOwnedGroupsBytes() : 0;
    const fmtBytes = (b) => b < 1024 * 1024 ? '<1MB' : `${Math.round(b / (1024 * 1024))} MB`;
    if (typeof personal === 'number') {
      const totalBytes = personal + (typeof owned === 'number' ? owned : 0);
      el.textContent = fmtBytes(totalBytes);
      return;
    }
    // Fallback: estimate from in-memory store (adapter predates byte tracking)
    try {
      const store = state.driveAdapter._store;
      let totalBytes = 0;
      for (const table of Object.keys(store)) {
        totalBytes += new Blob([JSON.stringify(store[table])]).size;
      }
      el.textContent = `~${fmtBytes(totalBytes)}`;
    } catch { /* non-critical */ }
  }
}





function formatRelativeDate(d) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diffDays = Math.round((target - today) / (1000 * 60 * 60 * 24));
  const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (diffDays === 0) return t('common.today_at', timeStr);
  if (diffDays === 1) return t('common.tomorrow_at', timeStr);
  if (diffDays === -1) return t('common.yesterday_at', timeStr);
  if (diffDays > 1 && diffDays <= 7) return t('common.in_days', diffDays);
  if (diffDays < -1 && diffDays >= -7) return t('common.days_ago', Math.abs(diffDays));
  const dateStr = d.toLocaleDateString(getLang(), { month: 'short', day: 'numeric' });
  return t('common.date_at', dateStr, timeStr);
}

// Day-only variant of formatRelativeDate for date-only TODO deadlines:
// same relative buckets, but no time is ever shown (none was set).
function formatRelativeDay(dateStr, now = new Date()) {
  const target = parseLocalDate(dateStr);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.round((target - today) / (1000 * 60 * 60 * 24));
  if (diffDays === 0) return t('common.today');
  if (diffDays === 1) return t('common.tomorrow');
  if (diffDays === -1) return t('common.yesterday');
  if (diffDays > 1 && diffDays <= 7) return t('common.in_days', diffDays);
  if (diffDays < -1 && diffDays >= -7) return t('common.days_ago', Math.abs(diffDays));
  return target.toLocaleDateString(getLang(), { month: 'short', day: 'numeric' });
}

// Snooze-until display: a snooze that lands exactly at midnight is
// day-only (no time was set, e.g. the "This week-end" preset) — show
// just the day. Any other time shows date + time as before.
function formatSnoozeUntil(value) {
  const date = new Date(value);
  const opts = { month: 'short', day: 'numeric' };
  if (date.getHours() !== 0 || date.getMinutes() !== 0) { opts.hour = '2-digit'; opts.minute = '2-digit'; }
  return date.toLocaleString(getLang(), opts);
}

// ===================================================================
// TRUNCATE WITH SHOW MORE (shared across item surfaces)
// ===================================================================
/** Visible length of text, counting [label](url) as just the label length */
function visibleLength(str) {
  return str.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').length;
}

function truncateWithShowMore(text, maxLen, id, field) {
  if (!text) return '';
  const firstLine = text.split('\n')[0];
  const renderedFull = renderMd(text);
  if (visibleLength(firstLine) <= maxLen && !text.includes('\n')) return renderedFull;
  // Truncate by visible length, keeping markdown links intact
  let cut = '';
  let vis = 0;
  const linkRe = /\[([^\]]*)\]\([^)]*\)/g;
  let last = 0;
  let m;
  while ((m = linkRe.exec(firstLine)) !== null) {
    // Plain text before this link
    const plain = firstLine.slice(last, m.index);
    if (vis + plain.length >= maxLen) {
      cut += plain.slice(0, maxLen - vis);
      vis = maxLen;
      break;
    }
    cut += plain;
    vis += plain.length;
    // The link — count only the label
    const label = m[1];
    if (vis + label.length > maxLen) {
      cut += plain.length ? '' : label.slice(0, maxLen - vis);
      vis = maxLen;
      break;
    }
    cut += m[0]; // keep full markdown link
    vis += label.length;
    last = m.index + m[0].length;
  }
  if (vis < maxLen) {
    const remaining = firstLine.slice(last);
    cut += remaining.slice(0, maxLen - vis);
  }
  const renderedFirstLine = renderMd(cut + '…');
  return `<span id="meta-${id}-${field}-short">${renderedFirstLine} <button class="show-more-btn" data-action="expand-meta" data-meta-id="${esc(id)}" data-meta-field="${esc(field)}" title="Show more">▼</button></span><span id="meta-${id}-${field}-full" style="display:none;">${renderedFull} <button class="show-more-btn" data-action="collapse-meta" data-meta-id="${esc(id)}" data-meta-field="${esc(field)}" title="Show less">▲</button></span>`;
}

function expandMeta(id, field) {
  document.getElementById(`meta-${id}-${field}-short`).style.display = 'none';
  document.getElementById(`meta-${id}-${field}-full`).style.display = 'inline';
}
function collapseMeta(id, field) {
  document.getElementById(`meta-${id}-${field}-short`).style.display = 'inline';
  document.getElementById(`meta-${id}-${field}-full`).style.display = 'none';
}

function isEditing() {
  return document.querySelector('.task-edit-input, .todo-edit-wrapper, [data-editing="true"]') !== null;
}

// Something a repaint would destroy is under the user's hands. What a
// delayed or external refresh waits out (js/refresh-cooldown.js); the
// user's own immediate one is its caller's call.
//
// In: an inline edit, a drag, an open row picker/popover/menu (renders
// close the bucket picker outright and orphan the rest), and typed
// text in an in-view box no renderer snapshots — Welcome's quick-adds,
// Memory's draft and feedback boxes, a group invite.
// Out, because a repaint cannot reach them: modals and the practice
// overlay (body-level; a session's queue holds its own rows and a
// rating writes by id), the static search inputs in index.html, and
// the TODO/habit/list quick-adds their renderers snapshot with focus.
// The privacy idle re-hide is deliberately not a caller: masking wins
// over an edit.
const HELD_TYPED_SELECTORS = '#welcomeView .todo-cat-input, #draftQuickInput, .fc-feedback-input, .sharing-invite-input, .groups-message-input, .groups-message-edit-input';
function interactionInProgress() {
  if (isEditing() || document.body.classList.contains('item-drag-active')) return true;
  if (document.querySelector('#bucketPickerPopover, #priorityPickerPopover, #deadlinePickerPopover, #welcomePriorityPickerPopover, #sharePopover, #rowActionsMenu.open')) return true;
  return [...document.querySelectorAll(HELD_TYPED_SELECTORS)].some(el => el.value?.trim());
}

// ── Balanced Grid Layout ──
const _gridObservers = new WeakMap();
function balanceGrid(gridEl, { min = 400, max = 700, gap = 14 } = {}) {
  if (!gridEl) return;
  const apply = () => {
    const n = gridEl.children.length;
    if (n === 0) { gridEl.style.gridTemplateColumns = ''; return; }
    const w = gridEl.clientWidth;
    if (w === 0) return;
    const maxCols = Math.max(1, Math.floor((w + gap) / (min + gap)));
    const minRows = Math.ceil(n / maxCols);
    const cols = Math.min(n, Math.ceil(n / minRows));
    if (cols <= 1) { gridEl.style.gridTemplateColumns = '1fr'; return; }
    const colW = Math.min(max, (w - (cols - 1) * gap) / cols);
    gridEl.style.gridTemplateColumns = `repeat(${cols}, ${colW}px)`;
  };
  apply();
  if (!_gridObservers.has(gridEl)) {
    const ro = new ResizeObserver(apply);
    ro.observe(gridEl);
    _gridObservers.set(gridEl, ro);
  }
}

// ===================================================================
// Section Grid Layout — per-level even grid for nested sections.
//
// A level container's direct children carry data-node-kind
// ('bucket' | 'section') and data-node-id. A section element contains
// exactly one level container of its own (its direct child with class
// 'section-level'). Layout is computed by sections-pure.layoutLevel:
// blocks at this level share one width (container width / widest row,
// clamped like balanceGrid), sections span the columns their footprint
// needs and never split across rows. A section's own level is then laid
// out capped at the span it was given, so a section is a true R×C
// rectangle of this level's cells.
// ===================================================================
const _sectionGridObservers = new WeakMap();
function _abstractDomNode(el) {
  const node = { id: el.dataset.nodeId, kind: el.dataset.nodeKind === 'section' ? 'section' : 'bucket', children: [] };
  if (node.kind === 'section') {
    const inner = [...el.children].find(c => c.classList?.contains('section-level'));
    if (inner) node.children = [...inner.children].filter(c => c.dataset?.nodeKind).map(_abstractDomNode);
  }
  return node;
}
function applySectionGrid(gridEl, { min = 400, max = 700, gap = 14 } = {}) {
  if (!gridEl) return;
  const applyContainer = (container, capOverride) => {
    const els = [...container.children].filter(c => c.dataset?.nodeKind);
    if (!els.length) { container.style.gridTemplateColumns = ''; return; }
    const w = container.clientWidth;
    if (!w) return;
    const maxCols = capOverride != null
      ? Math.max(1, capOverride)
      : Math.max(1, Math.floor((w + gap) / (min + gap)));
    const lay = layoutLevel(els.map(_abstractDomNode), maxCols);
    const m = Math.max(1, lay.maxBlocks);
    const colW = Math.min(max, (w - (m - 1) * gap) / m);
    container.style.gridTemplateColumns = m <= 1 && !capOverride ? '1fr' : `repeat(${m}, ${colW}px)`;
    els.forEach((el, i) => {
      const p = lay.placements[i];
      if (el.dataset.nodeKind === 'section' && p) {
        el.style.gridColumn = `span ${p.cols}`;
        el.dataset.spanCols = String(p.cols);
      }
    });
    for (const el of els) {
      if (el.dataset.nodeKind !== 'section') continue;
      const inner = [...el.children].find(c => c.classList?.contains('section-level'));
      if (inner) applyContainer(inner, Number(el.dataset.spanCols) || undefined);
    }
  };
  const apply = () => applyContainer(gridEl, null);
  apply();
  if (!_sectionGridObservers.has(gridEl)) {
    const ro = new ResizeObserver(apply);
    ro.observe(gridEl);
    _sectionGridObservers.set(gridEl, ro);
  }
}

// ===================================================================
// fetchAll — paginated read that defeats server-side row caps
// ===================================================================
// Some REST layers cap any unpaginated GET (PostgREST's default is
// 1000 rows). A plain `.from('x').select('*')` therefore silently
// truncates to the first rows once a table grows past that — the rows
// exist in the DB but never reach the client. This pages through with
// .range() until a short page is returned, so every row loads.
//
// Backends differ: only adapters that expose .range() page; the local
// REST, demo, and Drive adapters load whole tables in one shot and
// have no server-side row cap. So we only page when .range() exists,
// and otherwise run the query once.
//
// Usage — pass a factory that builds a FRESH query chain each call
// (a chain can't be re-awaited), without .range()/.limit():
//   const rows = await fetchAll(() =>
//     state.db.from('flashcards').select('*').order('created_at'));
//
// @param {() => object} buildQuery  — returns a fresh awaitable query
// @param {number} pageSize          — rows per page (default 1000)
// @returns {Promise<Array>}         — all rows (never the {data,error} envelope)
async function fetchAll(buildQuery, pageSize = 1000) {
  const probe = buildQuery();

  // Adapter without .range() (local REST / demo / Drive): no row cap,
  // one round-trip returns everything.
  if (typeof probe.range !== 'function') {
    const { data, error } = await probe;
    if (error) throw error;
    return data || [];
  }

  const all = [];
  let from = 0;
  let first = true;
  // Cap iterations as a belt-and-braces guard against a backend that
  // ignores range and keeps returning full pages.
  for (let guard = 0; guard < 10000; guard++) {
    const to = from + pageSize - 1;
    // First page reuses the probe chain; later pages need a fresh one.
    const q = first ? probe : buildQuery();
    first = false;
    const { data, error } = await q.range(from, to);
    if (error) throw error;
    const batch = data || [];
    all.push(...batch);
    if (batch.length < pageSize) break; // short page → last page
    from += pageSize;
  }
  return all;
}

// Exports
// ===================================================================
// ENVIRONMENT DETECTION
// ===================================================================

/**
 * True when DeLaClaw is running as an installed PWA (launched from the home
 * screen / app icon) rather than inside a normal browser tab.
 * Uses the standard display-mode media query plus the iOS Safari fallback.
 */
function isInstalledPWA() {
  return window.matchMedia('(display-mode: standalone)').matches
    || window.matchMedia('(display-mode: fullscreen)').matches
    || window.matchMedia('(display-mode: minimal-ui)').matches
    || window.navigator.standalone === true; // iOS Safari
}

/**
 * Best-effort device class: 'phone' | 'tablet' | 'computer'.
 * Web platforms cannot identify device type reliably, so this combines a
 * coarse-pointer check (touch-first device) with viewport width. The 768px
 * phone/tablet split is a convention, not ground truth — large phones in
 * landscape and small tablets sit near the boundary.
 */
function deviceClass() {
  const coarse = window.matchMedia('(pointer: coarse)').matches;
  if (!coarse) return 'computer';
  const w = Math.min(window.innerWidth, window.innerHeight); // orientation-agnostic
  return w < 768 ? 'phone' : 'tablet';
}

/**
 * True when the primary pointer is touch or the screen is phone-sized.
 * This is an *interaction* signal (should we use tap-to-reveal UI?), not a
 * device identity. Centralises the check previously inlined in item-utils.
 */
function isTouchDevice() {
  return window.matchMedia('(pointer: coarse)').matches
    || window.matchMedia('(max-width:480px)').matches
    || 'ontouchstart' in window;
}

/**
 * True for iOS/Android user agents. Intended only for deciding whether to
 * open a native-app deep link (appUrl) vs a web URL — a deliberately
 * UA-based check, since a touch laptop should NOT get a mobile app link.
 */
function isMobileUA() {
  return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
}



/**
 * True when the device offers a desktop-like pointing environment: a fine
 * pointer (mouse/trackpad) plus hover. Touchscreen laptops qualify —
 * what matters is capability, not device identity. Phones and tablets,
 * where touch is the primary input, return false.
 * Use this (not isTouchDevice/isMobileUA) when the deciding question is
 * "can the user comfortably multi-select?", e.g. the Google Picker join.
 */
function isDesktopLike() {
  return window.matchMedia('(pointer: fine)').matches
    && window.matchMedia('(hover: hover)').matches;
}

// ── Pure swipe helpers ──
// Swipe navigation: a quick, mostly-horizontal, single-finger swipe moves
// to the next (left swipe) or previous (right swipe) tab. Thresholds:
// more than 60px sideways, more sideways than vertical (1.5x), under
// 500ms. Anything else (short, vertical, slow) is a scroll or a tap.
const SWIPE_MIN_DX = 60;
const SWIPE_MAX_DT_MS = 500;
const SWIPE_MIN_RATIO = 1.5;
function swipeDirection(dx, dy, dtMs) {
  if (dtMs >= SWIPE_MAX_DT_MS) return null;
  if (Math.abs(dx) <= SWIPE_MIN_DX) return null;
  if (Math.abs(dx) <= Math.abs(dy) * SWIPE_MIN_RATIO) return null;
  return dx < 0 ? 'next' : 'prev';
}
// Scoped swipes: three surfaces own horizontal navigation themselves —
// the calendar grid (previous / next period), an announcements tip
// card (previous / next tip), and a conversation message bubble
// (swipe-to-reply: the drag is the bubble's, run by groups.js, and
// the tab never also switches). A swipe that STARTS on one of them
// belongs to it; anything else falls through to tab switching. The
// caller passes plain booleans describing the start target's
// ancestors, so the decision stays testable without a DOM. The three
// scopes are disjoint subtrees, so the order below is a tie-break
// that never actually ties.
function swipeScope({ calendar = false, tip = false, message = false } = {}) {
  if (message) return 'message';
  if (tip) return 'tip';
  if (calendar) return 'calendar';
  return 'tab';
}
// The calendar's scope is geometric, not just ancestral: #calendarGrid
// flex-fills the whole height between the toolbar and the footer, so
// under a short month most of its box is empty space below the
// rendered cells — a swipe starting there belongs to the tabs. The
// calendar module hands over the bounding box of what it actually
// rendered (window.calendarContentRect); a start point inside that
// box, or within SWIPE_CONTENT_MARGIN of it (a forgiving edge, not a
// second surface), is the calendar's. A null rect — nothing rendered
// — claims nothing.
const SWIPE_CONTENT_MARGIN = 32;
function swipeStartInRect(x, y, rect, margin = SWIPE_CONTENT_MARGIN) {
  if (!rect) return false;
  return x >= rect.left - margin && x <= rect.right + margin
    && y >= rect.top - margin && y <= rect.bottom + margin;
}
// ── End pure swipe helpers ──

/**
 * Auto-assign palette colors to category/deck rows that have no color.
 * Called after loading each category table. Persists to DB so it's one-time.
 * @param {string} table - DB table name (e.g. 'todo_categories')
 * @param {Map} catMap - the in-memory map of rows (id → row)
 */
async function backfillCategoryColors(table, catMap) {
  const missing = [];
  for (const row of catMap.values()) {
    if (!row.color && !row.is_protected) missing.push(row);
  }
  if (!missing.length) return;
  const palette = DEFAULT_CATEGORY_PALETTE;
  // Assign colors cycling through palette by sort_order position
  missing.sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  const updates = missing.map((row, i) => {
    const color = palette[i % palette.length];
    row.color = color;
    return { id: row.id, color };
  });
  // Persist each color to DB (fire-and-forget, already set in memory)
  for (const u of updates) {
    state.db.from(table).update({ color: u.color }).eq('id', u.id).then(() => {});
  }
}

// ===================================================================
// DEEP-LINK UTILITIES
// ===================================================================

/** Map item type prefix to its view name */
const DEEP_LINK_TYPE_MAP = {
  todo: 'todos', habit: 'habits',
  birthday: 'birthdays', flashcard: 'flashcards',
  list: 'lists', listitem: 'lists',
  todocat: 'todos', habitcat: 'habits',
  flashsection: 'flashcards', flashdeck: 'flashcards',
  flashtext: 'flashcards', flashdraft: 'flashcards',
};

/** Parse a deep-link hash like #todo/abc123 → { type, id } or null */
function parseDeepLink(hash) {
  if (!hash || !hash.startsWith('#')) return null;
  const parts = hash.slice(1).split('/');
  if (parts.length !== 2) return null;
  const [type, id] = parts;
  if (!DEEP_LINK_TYPE_MAP[type] || !id) return null;
  return { type, id };
}

const GROUP_GAME_NAMES = ['chess', 'backgammon', 'tarot'];

/** Parse a group-game view link, #groups/<groupId>/games/<game> →
 *  { groupId, game } or null. A view address in the #groups/tips
 *  shape, not an item deep link: the solo games live at
 *  #groups/games/<game>, whose second segment is the reserved word
 *  'games' itself — never a group id — so the two families can
 *  never collide. */
function parseGroupGameHash(hash) {
  if (!hash || !hash.startsWith('#')) return null;
  const parts = hash.slice(1).split('/');
  if (parts.length !== 4 || parts[0] !== 'groups' || parts[2] !== 'games') return null;
  const [, groupId, , game] = parts;
  if (!groupId || groupId === 'games' || groupId === 'tips') return null;
  if (!GROUP_GAME_NAMES.includes(game)) return null;
  return { groupId, game };
}

/** The group-game view link for a group and game. */
function groupGameHash(groupId, game) {
  return `#groups/${groupId}/games/${game}`;
}

/**
 * The one clipboard write: the async API first, a hidden textarea +
 * execCommand where it is unavailable or refuses (non-secure
 * context, denied permission). Resolves true when the text landed.
 * Every copy feature goes through here — the deep link, the list
 * JSON export, the item content copy — so the fallback exists once.
 */
async function copyTextToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { return !!document.execCommand('copy'); }
    catch { return false; }
    finally { document.body.removeChild(ta); }
  }
}

/**
 * An item's content as plain text for the clipboard: the text as it
 * reads on screen, then the note under it when there is one. No ids,
 * no metadata — the copy is the content, nothing else.
 */
function itemCopyText(text, note) {
  const body = text ?? '';
  return note && String(note).trim() ? `${body}\n${note}` : body;
}

/** Copy an item's deep link to clipboard and show toast */
function copyItemLink(type, id, btnEl) {
  const base = location.origin + location.pathname;
  const url = base + '#' + type + '/' + id;
  const animateBtn = () => {
    if (!btnEl) return;
    btnEl.classList.remove('copy-link-done');
    void btnEl.offsetWidth;
    btnEl.classList.add('copy-link-done');
    setTimeout(() => btnEl.classList.remove('copy-link-done'), 2000);
  };
  copyTextToClipboard(url).then(() => {
    showToast(t('common.link_copied'), 'success');
    animateBtn();
  });
}

/**
 * Success feedback on the copy-content button itself, beyond the
 * toast: the glyph swaps to clipboard-check under a success tint for
 * a beat, then the button restores itself. Display-only — the copy
 * has already landed by the time this runs. The token keeps a stale
 * timer from reverting a newer flash on the same element, and a row
 * that re-rendered mid-window simply takes its detached button with
 * it: the fresh render draws clipboard-copy, never a stuck check.
 */
const COPY_CONTENT_DONE_MS = 1200;
function flashCopyContentDone(el) {
  if (!el) return;
  const svg = el.querySelector('svg.lucide-icon');
  if (!svg) return;
  const size = parseInt(svg.getAttribute('width'), 10) || 16;
  const original = svg.outerHTML;
  const token = (el._copyDoneToken || 0) + 1;
  el._copyDoneToken = token;
  svg.outerHTML = lucideIcon('clipboard-check', size);
  el.classList.add('copy-content-done');
  setTimeout(() => {
    if (el._copyDoneToken !== token) return;
    el.classList.remove('copy-content-done');
    if (!el.isConnected) return;
    const current = el.querySelector('svg.lucide-icon');
    if (current && current.outerHTML !== original) current.outerHTML = original;
  }, COPY_CONTENT_DONE_MS);
}

/**
 * Copy an item's content (the row-action counterpart of
 * copyItemLink): the surface modules own the item, its privacy chain
 * and its payload, so this only routes by type to the surface's own
 * handler — each of which runs the privacy gate before copying
 * (privacy.js copyContentGated) and resolves whether the copy
 * landed, so the clicked button can flash its success glyph.
 */
async function copyItemContent(type, id, el) {
  const fn = { todo: window.copyTodoContent, listitem: window.copyListItemContent, habit: window.copyHabitContent }[type];
  if (typeof fn !== 'function') return;
  if (await fn(id, el)) flashCopyContentDone(el);
}

/** Scroll to an item element and apply the highlight animation */
function highlightItem(el) {
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  if (!el.getAttribute('tabindex')) el.setAttribute('tabindex', '-1');
  el.focus({ preventScroll: true });
  el.classList.remove('deep-link-highlight');
  void el.offsetWidth;
  el.classList.add('deep-link-highlight');
  el.addEventListener('animationend', () => el.classList.remove('deep-link-highlight'), { once: true });
}

/** Readable text color to sit ON a solid category color, following
 *  the WCAG 2.x contrast model (relative luminance + contrast ratio).
 *  Policy: white is preferred — headers are bold display text, so
 *  white is kept whenever it clears the WCAG AA large-text floor of
 *  3:1 against the color. Only genuinely pale colors, where white
 *  falls below 3:1, switch to near-black (which then always clears
 *  7:1). Picking "whichever ratio is higher" instead would flip
 *  every saturated mid-tone (the whole category palette) to dark
 *  text even though white is perfectly readable on them. Non-hex
 *  input falls back to white (the historical header treatment).
 *  Renderers expose the result as --cat-on-color next to --cat-color. */
function onColorFor(color) {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(String(color || '').trim());
  if (!m) return '#fff';
  let h = m[1];
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const lin = [0, 2, 4].map(i => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  const lum = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  return 1.05 / (lum + 0.05) >= 3 ? '#fff' : '#111';
}

/** Pick the next palette color not yet used by any entry in `catMapOrArray`.
 *  Accepts a Map (values iterated) or an Array of objects with optional `.color`. */
function nextPaletteColor(catMapOrArray) {
  const entries = catMapOrArray instanceof Map ? catMapOrArray.values() : (catMapOrArray || []);
  const usedColors = new Set();
  let count = 0;
  for (const c of entries) { if (c.color) usedColors.add(c.color); count++; }
  return DEFAULT_CATEGORY_PALETTE.find(c => !usedColors.has(c))
    || DEFAULT_CATEGORY_PALETTE[count % DEFAULT_CATEGORY_PALETTE.length];
}

// ── Auto-resize textarea (shared across all quick-add inputs) ──
function autoResizeTextarea(ta, maxHeight = 120) {
  ta.style.height = '0';
  const newHeight = Math.min(ta.scrollHeight, maxHeight);
  ta.style.height = newHeight + 'px';
  ta.style.overflowY = ta.scrollHeight > maxHeight ? 'auto' : 'hidden';
}
window.autoResizeTextarea = autoResizeTextarea;

// ── Preserve in-progress quick-add text across re-renders ──
// A background sharing sync (or the 15s poll) can trigger a full view
// re-render while the user is typing in a quick-add box. Snapshot the
// current values (keyed per input) before replacing the DOM and restore
// them after, so nothing the user typed is lost.
function snapshotTextInputs(root, selector, keyAttr) {
  const snap = { values: new Map(), focusKey: null };
  if (!root) return snap;
  root.querySelectorAll(selector).forEach(el => {
    const key = el.getAttribute(keyAttr);
    if (key == null) return;
    if (el.value) snap.values.set(key, el.value);
    if (document.activeElement === el) snap.focusKey = key;
  });
  return snap;
}

function restoreTextInputs(root, selector, keyAttr, snap) {
  if (!root || !snap) return;
  root.querySelectorAll(selector).forEach(el => {
    const v = snap.values.get(el.getAttribute(keyAttr));
    if (v !== undefined) el.value = v;
  });
  if (snap.focusKey != null) {
    const el = root.querySelector(`${selector}[${keyAttr}="${CSS.escape(snap.focusKey)}"]`);
    if (el) {
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }
}

// Update the confirm-action button label mid-run (keepOpen mode only).
// Lets a long callback report which step is in progress, e.g.
// setConfirmActionProgress(t('sharing.deleting_group')).
function setConfirmActionProgress(text) {
  if (!_confirmActionLocked) return;
  const btnTextEl = document.getElementById('confirmActionBtnText');
  if (btnTextEl) btnTextEl.textContent = text;
}

export {
  esc, escQ, deepEqual, renderMd, mdPlainText, showToast, formatRelativeDate, formatRelativeDay, formatSnoozeUntil,
  showConfirmAction, closeConfirmAction, executeConfirmAction, setConfirmActionProgress,
  updateFooterStats, renderFooterIdentity, truncateWithShowMore,
  isEditing, interactionInProgress, balanceGrid, applySectionGrid, fetchAll,
  isInstalledPWA, deviceClass, isTouchDevice, isMobileUA, isDesktopLike, swipeDirection, swipeScope, swipeStartInRect, SWIPE_CONTENT_MARGIN,
  backfillCategoryColors, nextPaletteColor, onColorFor,
  parseDeepLink, parseGroupGameHash, groupGameHash, copyItemLink, copyItemContent, copyTextToClipboard, itemCopyText, highlightItem, DEEP_LINK_TYPE_MAP,
  autoResizeTextarea,
  snapshotTextInputs, restoreTextInputs,
};

window.closeConfirmAction = closeConfirmAction;

// CSP delegation for utils handled in js/delegation.js — no per-module listeners

window.executeConfirmAction = executeConfirmAction;
window.expandMeta = expandMeta;
window.collapseMeta = collapseMeta;
window.copyItemLink = copyItemLink;
window.copyItemContent = copyItemContent;
