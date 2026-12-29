// ===================================================================
// GOOGLE DRIVE ADAPTER — in-memory runtime, per-table Drive persistence
// ===================================================================
// On connect: reads per-table JSON files from the environment's Drive folder
// (DeLaClaw/ on production, DeLaClawDev/ elsewhere — see js/drive-folders.js).
// At runtime: all reads/writes hit the in-memory store (instant).
// On mutation: debounced write-back per table (~2s after last change).
//
// Concurrency: no optimistic locking. Drive returns no ETag on these
// requests, so no If-Match precondition is ever sent and the 412 handling
// in the code never fires; uploads are unconditional whole-table writes.
// Reconciliation is intent-aware and runs on the poll, against the
// in-memory sync intents (createdIds/deletedIds — js/sharing-file-reconcile.js):
// a row absent remotely is a remote deletion unless this tab created it and
// hasn't uploaded it yet. Key-value tables (settings, prompts) keep their
// key-based merge (newer updated_at wins).
//
// Change detection: polls Drive every POLL_INTERVAL_MS for modified
// files and re-fetches only changed tables, reconciling (not overwriting)
// against the in-memory store with the same intent engine.
//
// Migration: legacy single-file → per-table conversion and subsequent
// schema migrations are handled by migrations/drive-migrations.js.
//
// Uses the demo adapter's DemoQueryBuilder under the hood — same
// chainable .from().select().eq().insert() interface.
// ===================================================================

import { createDemoAdapter } from './demo.js';
import { createIntentState, markCreated, markDeleted, reconcileItems, captureIntents, acknowledgeIntents } from '../sharing-file-reconcile.js';
import { DRIVE_MIGRATIONS } from '../../migrations/drive-migrations.js';
import { compareVersions } from '../../migrations/version-compare.js';
import { parseBackupVersion, newestBackupVersion, decideBackupAction } from './drive-backup-policy.js';
import { t } from '../i18n.js';
import { driveFolderNames, currentHostname } from '../drive-folders.js';
import { cacheTableRows, cacheSnapshot, driveCacheScope, readOnlyError, makeReadOnlyError } from './offline-cache.js';

export const DRIVE_SCOPE_FILE = 'https://www.googleapis.com/auth/drive.file';
export const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.app.created';

export function getDriveScope() {
  return `${DRIVE_SCOPE_FILE} ${CALENDAR_SCOPE}`;
}
// `DeLaClaw/` on production, `DeLaClawDev/` everywhere else (see js/drive-folders.js).
const DRIVE_FOLDER_NAME = driveFolderNames(currentHostname()).personal;
const DEBOUNCE_MS = 2000;
const POLL_INTERVAL_MS = 30000;
const MAX_RETRIES = 2;

// Tables that map to individual Drive files
const DRIVE_TABLES = [
  'projects', 'tasks', 'todos', 'habits', 'habit_completions',
  'flashcards', 'flashcard_notes', 'texts', 'text_line_progress', 'pao_entries', 'pao_stats',
  'birthdays', 'events', 'lists', 'list_items',
  'settings', 'prompts', 'daily_visits',
  'todo_categories', 'habit_categories', 'flashcard_decks',
  'gcal_sync', 'agent_grants', 'groups',
];

// ── Google Identity Services helpers ────────────────────────────
// sec: token scoped by clientId + dedup pending promise to avoid popup spam

let _cachedToken = null;
let _cachedClientId = null;
let _tokenExpiry = 0;
let _pendingPromise = null;
let _pendingClientId = null;

const _TOKEN_KEY_PREFIX = 'claw_drive_token:';

function _tokenKey(clientId) {
  // clientId is public — use as suffix to scope per OAuth client
  return `${_TOKEN_KEY_PREFIX}${clientId || 'default'}`;
}

function _persistToken(token, expiryMs, clientId, scopes) {
  try {
    sessionStorage.setItem(_tokenKey(clientId), JSON.stringify({ token, expiry: expiryMs, scopes: scopes || '' }));
  } catch (_) {}
}

function _loadPersistedToken(clientId) {
  try {
    const raw = sessionStorage.getItem(_tokenKey(clientId));
    if (!raw) return null;
    const { token, expiry, scopes } = JSON.parse(raw);
    // Still valid with ≥60s margin
    if (token && expiry && Date.now() < expiry - 60000) return { token, expiry, scopes: scopes || '' };
  } catch (_) {}
  return null;
}

/** Whether the most recent OAuth grant included calendar.app.created */
let _calendarScopeGranted = false;
export function wasCalendarScopeGranted() { return _calendarScopeGranted; }

function clearDriveTokenCache(clientId) {
  // If clientId given, clear only that scoped entry; otherwise clear all prefixed entries (defense on mode switch)
  _cachedToken = null;
  _cachedClientId = null;
  _tokenExpiry = 0;
  _pendingPromise = null;
  _pendingClientId = null;
  _waiterGeneration++;
  try {
    if (clientId) {
      sessionStorage.removeItem(_tokenKey(clientId));
    } else {
      // clear all scoped drive tokens
      const toRemove = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith(_TOKEN_KEY_PREFIX)) toRemove.push(k);
      }
      toRemove.forEach(k => sessionStorage.removeItem(k));
      // legacy unscoped key (pre-1.368)
      sessionStorage.removeItem('claw_drive_token');
    }
  } catch (_) {}
}

// Shared waiter, resolved when the tab is visible AND focused. Holds off
// silent token refreshes — GIS always opens a popup window, stealing focus.
let _tabUsableWaiter = null;
// Bumped whenever the token state is torn down (adapter destroy): waiters
// armed before the bump must not restart OAuth when they wake.
let _waiterGeneration = 0;

function _waitUntilTabUsable() {
  if (_tabUsableWaiter) return _tabUsableWaiter;
  _tabUsableWaiter = new Promise((resolve) => {
    const onUsable = () => {
      if (document.hidden || !document.hasFocus()) return;
      document.removeEventListener('visibilitychange', onUsable);
      window.removeEventListener('focus', onUsable);
      _tabUsableWaiter = null;
      resolve();
    };
    document.addEventListener('visibilitychange', onUsable);
    window.addEventListener('focus', onUsable);
    // In case the tab became usable between the check and arming the listeners
    onUsable();
  });
  return _tabUsableWaiter;
}

// Google account email for login_hint — persisted in localStorage (survives PWA
// restarts, unlike sessionStorage) so re-auth can skip the account chooser.
const _DRIVE_EMAIL_KEY = 'claw_drive_email';

export function getStoredDriveEmail() {
  try { return localStorage.getItem(_DRIVE_EMAIL_KEY) || ''; } catch { return ''; }
}

/**
 * Obtain a fresh token via the prompted OAuth flow (user gesture required).
 * The token is persisted to sessionStorage by the normal token path, so a
 * caller can simply reload the page afterwards to boot normally. Used by
 * the read-only banner's Sign-in button after a cold-start cache boot,
 * where no adapter instance exists to re-auth through.
 */
export function requestDriveToken(clientId) {
  return getGoogleAccessToken(clientId, true);
}

function storeDriveEmail(email) {
  try { if (email) localStorage.setItem(_DRIVE_EMAIL_KEY, email); } catch {}
}

export function clearStoredDriveEmail() {
  try { localStorage.removeItem(_DRIVE_EMAIL_KEY); } catch {}
}

function getGoogleAccessToken(clientId, promptIfNeeded = true) {
  // 1. In-memory cache — scoped by clientId
  if (_cachedToken && _cachedClientId === clientId && Date.now() < _tokenExpiry - 60000) {
    return Promise.resolve(_cachedToken);
  }
  // 2. sessionStorage cache (survives refresh within the ~1h token lifetime) — scoped
  const persisted = _loadPersistedToken(clientId);
  if (persisted) {
    _cachedToken = persisted.token;
    _cachedClientId = clientId;
    _tokenExpiry = persisted.expiry;
    // Restore calendar scope flag from persisted data
    if (persisted.scopes) {
      _calendarScopeGranted = persisted.scopes.includes(CALENDAR_SCOPE);
    }
    return Promise.resolve(_cachedToken);
  }
  // 3. Dedup in-flight request — prevents popup spam on concurrent getToken()
  if (_pendingPromise && _pendingClientId === clientId) {
    return _pendingPromise;
  }
  // 4. Fresh OAuth flow — single flight. Never start it from a hidden/
  // unfocused tab (GIS always opens a popup window): wait until usable.
  if (!promptIfNeeded && (document.hidden || !document.hasFocus())) {
    const generation = _waiterGeneration;
    console.log('[DeLaClaw] token refresh due but this tab is not active — holding the auth popup until you return. hidden:', document.hidden, 'hasFocus:', document.hasFocus());
    return _waitUntilTabUsable().then(() => {
      if (generation !== _waiterGeneration) throw new Error('drive_adapter_destroyed');
      console.log('[DeLaClaw] tab active again — retrying deferred token refresh');
      return getGoogleAccessToken(clientId, promptIfNeeded);
    });
  }
  _pendingClientId = clientId;
  _pendingPromise = new Promise((resolve, reject) => {
    if (typeof google === 'undefined' || !google.accounts) {
      reject(new Error('google_not_loaded'));
      return;
    }
    const client = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: getDriveScope(),
      login_hint: getStoredDriveEmail(),
      callback: (resp) => {
        if (resp.error) {
          reject(new Error(resp.error));
          return;
        }
        // Check granted scopes — Drive is mandatory
        const granted = resp.scope || '';
        console.log('[DeLaClaw] initial sign-in granted scopes:', new Date().toISOString(), granted);
        if (!granted.includes(DRIVE_SCOPE_FILE)) {
          reject(new Error('drive_scope_denied'));
          return;
        }
        _calendarScopeGranted = granted.includes(CALENDAR_SCOPE);
        _cachedToken = resp.access_token;
        _cachedClientId = clientId;
        _tokenExpiry = Date.now() + (resp.expires_in || 3600) * 1000;
        _persistToken(_cachedToken, _tokenExpiry, clientId, granted);
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        reject(new Error(err.type || 'auth_error'));
      },
    });
    // Always prompt: '' — the GIS default is 'select_account', which forces
    // the account chooser even when login_hint is set. '' shows consent UI
    // at once if needed (no session / no consent yet), and otherwise goes
    // straight to the hinted account. Background popups are prevented by
    // the tab-usability gate above, not by this parameter.
    client.requestAccessToken({ prompt: '' });
  }).finally(() => {
    _pendingPromise = null;
    _pendingClientId = null;
  });
  return _pendingPromise;
}

// ── Drive API helpers ───────────────────────────────────────────

async function findOrCreateFolder(token) {
  const q = encodeURIComponent(
    `name='${DRIVE_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`
  );
  const search = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`,
    { headers: { 'Authorization': `Bearer ${token}` } }
  );
  if (search.ok) {
    const { files } = await search.json();
    if (files && files.length > 0) return files[0].id;
  }

  const create = await fetch('https://www.googleapis.com/drive/v3/files', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: DRIVE_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });
  if (!create.ok) throw new Error('Failed to create Drive folder');
  return (await create.json()).id;
}

/** List all files in the environment's Drive folder with id, name, size, modifiedTime */
async function listFolderFiles(token, folderId) {
  const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
  const resp = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,size,modifiedTime)&pageSize=100`,
    { headers: { 'Authorization': `Bearer ${token}` } }
  );
  if (!resp.ok) throw new Error(`Failed to list Drive folder: ${resp.status}`);
  const { files } = await resp.json();
  return files || [];
}

// Pure: which files in a folder to trash, and whether the folder itself
// can go. A file still referenced by another item is spared, and the
// folder is trashed only when nothing referenced remains inside it —
// trashing the folder would trash everything in it.
function folderTrashPlan(contents, referencedIds) {
  const trashFileIds = [];
  let referencedRemain = false;
  for (const f of contents || []) {
    if (!f || !f.id) continue;
    if (referencedIds && referencedIds.has(f.id)) { referencedRemain = true; continue; }
    trashFileIds.push(f.id);
  }
  return { trashFileIds, trashFolder: !referencedRemain };
}

/** Download a file and return { data, etag } */
async function downloadFile(token, fileId) {
  const resp = await fetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
    { headers: { 'Authorization': `Bearer ${token}` } }
  );
  if (!resp.ok) throw new Error(`Drive download failed: ${resp.status}`);
  const etag = resp.headers.get('ETag');
  const data = await resp.json();
  return { data, etag };
}

/** Upload/update a file, with an optional ETag precondition parameter.
 *  Returns { id, etag } on success, throws on 412 (conflict). No caller
 *  can supply a real ETag — Drive returns none — so uploads are in
 *  practice unconditional and the 412 path never fires. */
async function uploadFile(token, folderId, fileId, fileName, data, ifMatchEtag, keepalive = false) {
  const json = JSON.stringify(data, null, 2);
  const metadata = { name: fileName, mimeType: 'application/json' };
  if (!fileId) metadata.parents = [folderId];

  const boundary = '---dlc-drive-boundary';
  const body = [
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}`,
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${json}`,
    `--${boundary}--`,
  ].join('\r\n');

  const url = fileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=multipart&fields=id`
    : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id`;

  const headers = {
    'Authorization': `Bearer ${token}`,
    'Content-Type': `multipart/related; boundary=${boundary}`,
  };
  if (ifMatchEtag) headers['If-Match'] = ifMatchEtag;

  // keepalive: true lets beforeunload flushes survive tab close (64KB body limit)
  const useKeepalive = keepalive && body.length <= 65536;

  const resp = await fetch(url, {
    method: fileId ? 'PATCH' : 'POST',
    headers,
    body,
    ...(useKeepalive ? { keepalive: true } : {}),
  });

  if (resp.status === 412) {
    const err = new Error('ETag conflict');
    err.code = 412;
    throw err;
  }
  if (!resp.ok) {
    const errText = await resp.text();
    const err = new Error(`Drive upload failed: ${resp.status} ${errText}`);
    err.code = resp.status;
    throw err;
  }

  const result = await resp.json();
  const etag = resp.headers.get('ETag');
  return { id: result.id, etag };
}

// ── List item attachments ─────────────────────────────────────────
// Multipart upload caps at 5 MB (Drive API limit) — larger files go
// through the resumable endpoint instead, so there is no user-facing
// size cap. The two upload functions below return the same record.
export const ATTACHMENT_MULTIPART_MAX_BYTES = 5 * 1024 * 1024;
const ATTACHMENTS_FOLDER_NAME = 'attachments';

/** Find the attachments subfolder under the app folder, creating it on first use. */
/** Find the attachments subfolder without creating it, or null. */
async function findAttachmentsFolder(token, parentFolderId) {
  const q = encodeURIComponent(
    `name='${ATTACHMENTS_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and '${parentFolderId}' in parents and trashed=false`
  );
  const search = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`,
    { headers: { 'Authorization': `Bearer ${token}` } }
  );
  if (!search.ok) return null;
  const { files } = await search.json();
  return files && files.length > 0 ? files[0].id : null;
}

async function findOrCreateAttachmentsFolder(token, parentFolderId) {
  const existing = await findAttachmentsFolder(token, parentFolderId);
  if (existing) return existing;
  const create = await fetch('https://www.googleapis.com/drive/v3/files', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: ATTACHMENTS_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [parentFolderId],
    }),
  });
  if (!create.ok) throw new Error('Failed to create Drive attachments folder');
  return (await create.json()).id;
}

// ── Pure attachment helpers ──
// (Extracted by tests via new Function slicing, same idiom as the
// flashcards pure session helpers.)
function uniqueDriveFileName(name, existingNames) {
  const taken = new Set(existingNames || []);
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let n = 1;
  let candidate = `${base} (${n})${ext}`;
  while (taken.has(candidate)) candidate = `${base} (${++n})${ext}`;
  return candidate;
}

/**
 * Claim a filename for an upload: dedupe against the names already
 * taken (folder listing + the item's own attachment names) and the
 * names claimed by uploads still in flight, then hold the chosen name
 * in `claimed` until the caller releases it. The claim is what makes
 * the naming correct — deduping against the other files' *raw* names
 * renamed the first file of a same-name batch for no reason.
 */
function claimAttachmentName(fileName, takenNames, claimed) {
  const name = uniqueDriveFileName(fileName, [...(takenNames || []), ...claimed]);
  claimed.add(name);
  return name;
}
// ── End pure attachment helpers ──

// ── Attachment upload transport ────────────────────────────────
// fetch() cannot report upload progress, so the file transfer goes
// over XMLHttpRequest (upload.onprogress); only the resumable session
// initiation stays on fetch (its body is a few bytes of JSON).
// An AbortSignal cancels the in-flight XHR; the promise then rejects
// with code 'aborted'. onProgress reports a 0..1 fraction of the file
// (for multipart, of the whole FormData body — metadata included).

/** Promise wrapper around one XHR call. Resolves with status, body and a header reader. */
function xhrRequest({ method, url, headers = {}, body = null, onUploadProgress = null, signal = null }) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const done = (fn, arg) => {
      if (settled) return;
      settled = true;
      if (signal && abortHandler) signal.removeEventListener('abort', abortHandler);
      fn(arg);
    };
    const abortHandler = () => xhr.abort();
    xhr.open(method, url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    if (signal) {
      if (signal.aborted) {
        const err = new Error('Upload aborted');
        err.code = 'aborted';
        done(reject, err);
        return;
      }
      signal.addEventListener('abort', abortHandler, { once: true });
    }
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onUploadProgress) onUploadProgress(e.loaded, e.total);
    };
    xhr.onload = () => done(resolve, {
      status: xhr.status,
      responseText: xhr.responseText,
      getResponseHeader: (h) => xhr.getResponseHeader(h),
    });
    xhr.onerror = () => {
      const err = new Error('Drive upload failed: network error');
      err.code = 'network';
      done(reject, err);
    };
    xhr.onabort = () => {
      const err = new Error('Upload aborted');
      err.code = 'aborted';
      done(reject, err);
    };
    xhr.send(body);
  });
}

/** Parse a Drive `Range: bytes=0-<last>` header to its last byte, or null. */
function parseRangeHeader(value) {
  const m = /^bytes=0-(\d+)$/.exec((value || '').trim());
  return m ? Number(m[1]) : null;
}

/**
 * Find the Drive folder for one item's attachments, or null. The folder
 * is named by folder key — the shared_id for a shared item (the stable
 * identity across members), the local id otherwise. A personal row
 * keeps its id forever; a shared item's local id is replaced by a fresh
 * pointer row when it is shared, so the local id would orphan the
 * folder at share time.
 */
async function findItemAttachmentsFolder(token, folderKey, parentFolderId) {
  const q = encodeURIComponent(
    `name='${folderKey}' and mimeType='application/vnd.google-apps.folder' and '${parentFolderId}' in parents and trashed=false`
  );
  const search = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`,
    { headers: { 'Authorization': `Bearer ${token}` } }
  );
  if (!search.ok) return null;
  const { files } = await search.json();
  return files && files.length > 0 ? files[0].id : null;
}

/** Find one item's attachments folder, creating it when missing. */
async function findOrCreateItemAttachmentsFolder(token, folderKey, parentFolderId) {
  const existing = await findItemAttachmentsFolder(token, folderKey, parentFolderId);
  if (existing) return existing;
  const create = await fetch('https://www.googleapis.com/drive/v3/files', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: folderKey,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [parentFolderId],
    }),
  });
  if (!create.ok) throw new Error('Failed to create Drive item attachments folder');
  return (await create.json()).id;
}

/**
 * Upload a user-picked file to the attachments folder via multipart
 * upload (FormData carries the binary part — the JSON-string body used
 * for table files cannot). Returns the attachment record stored on the
 * item: { drive_file_id, name, size, url }.
 */
async function uploadAttachmentFile(token, folderId, file, name, { onProgress = null, signal = null, uploadedBy = null } = {}) {
  const metadata = { name, parents: [folderId] };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('file', file);
  const { status, responseText } = await xhrRequest({
    method: 'POST',
    url: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size,webViewLink',
    headers: { 'Authorization': `Bearer ${token}` },
    body: form,
    signal,
    onUploadProgress: (loaded, total) => { if (onProgress && total > 0) onProgress(loaded / total); },
  });
  if (status < 200 || status >= 300) {
    const err = new Error(`Drive upload failed: ${status} ${responseText}`);
    err.code = status;
    throw err;
  }
  const result = JSON.parse(responseText);
  const rec = {
    drive_file_id: result.id,
    name: result.name,
    size: Number(result.size) || file.size,
    url: result.webViewLink,
  };
  if (typeof uploadedBy === 'string' && uploadedBy) rec.uploaded_by = uploadedBy;
  return rec;
}

// 1 MB chunks — a multiple of Drive's 256 KB chunk quantum.
const ATTACHMENT_CHUNK_BYTES = 1024 * 1024;

/** One resumable chunk PUT (or an empty status-query PUT when the body is empty). */
async function putResumableChunk(sessionUri, body, contentRange, contentType, { onProgress = null, signal = null } = {}) {
  return xhrRequest({
    method: 'PUT',
    url: sessionUri,
    headers: {
      'Content-Type': contentType,
      'Content-Range': contentRange,
    },
    body,
    signal,
    onUploadProgress: (loaded) => { if (onProgress) onProgress(loaded); },
  });
}

function resumableContentRange(start, end, total) {
  return end > start ? `bytes ${start}-${end - 1}/${total}` : `bytes */${total}`;
}

/**
 * Ask a resumable session how far it got. Returns { offset } (bytes
 * confirmed, may be 0), { resource } when the file is already complete,
 * or null when the session cannot answer.
 */
async function queryResumableOffset(sessionUri, total, signal) {
  let res;
  try {
    res = await putResumableChunk(sessionUri, new Blob([]), resumableContentRange(0, 0, total), 'application/octet-stream', { signal });
  } catch { return null; }
  if (res.status === 200 || res.status === 201) {
    try { return { resource: JSON.parse(res.responseText) }; } catch { return null; }
  }
  if (res.status === 308) {
    const last = parseRangeHeader(res.getResponseHeader('Range'));
    return { offset: last == null ? 0 : last + 1 };
  }
  return null;
}

function attachmentRecordFromUpload(result, file, uploadedBy) {
  const rec = {
    drive_file_id: result.id,
    name: result.name,
    size: Number(result.size) || file.size,
    url: result.webViewLink,
  };
  if (typeof uploadedBy === 'string' && uploadedBy) rec.uploaded_by = uploadedBy;
  return rec;
}

/**
 * Upload a file above the multipart cap via the resumable endpoint:
 * a session-initiating POST returns a session URI, then the file goes
 * up in 1 MB chunks (Content-Range per chunk; 308 advances, 200/201
 * completes). A failed chunk is retried twice, then the session is
 * asked how far it got and the upload resumes from there instead of
 * restarting the file. Returns the same attachment record as
 * uploadAttachmentFile.
 */
async function uploadAttachmentFileResumable(token, folderId, file, name, { onProgress = null, signal = null, uploadedBy = null } = {}) {
  const metadata = { name, parents: [folderId] };
  const init = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size,webViewLink',
    {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': file.type || 'application/octet-stream',
        'X-Upload-Content-Length': String(file.size),
      },
      body: JSON.stringify(metadata),
    }
  );
  if (!init.ok) {
    const errText = await init.text().catch(() => '');
    const err = new Error(`Drive resumable upload failed: ${init.status} ${errText}`);
    err.code = init.status;
    throw err;
  }
  const sessionUri = init.headers.get('Location');
  if (!sessionUri) throw new Error('Drive resumable upload: no session URI');
  const total = file.size;
  let confirmed = 0; // bytes Drive has acknowledged
  const report = (sentInChunk) => {
    if (onProgress && total > 0) onProgress(Math.min(1, (confirmed + sentInChunk) / total));
  };
  if (total === 0) {
    // A zero-byte file has no chunks — the empty PUT completes it.
    const res = await putResumableChunk(sessionUri, new Blob([]), resumableContentRange(0, 0, 0), file.type || 'application/octet-stream', { signal });
    if (res.status === 200 || res.status === 201) {
      if (onProgress) onProgress(1);
      return attachmentRecordFromUpload(JSON.parse(res.responseText), file, uploadedBy);
    }
    const err = new Error(`Drive resumable upload failed: ${res.status} ${res.responseText}`);
    err.code = res.status;
    throw err;
  }
  while (confirmed < total) {
    const start = confirmed;
    const end = Math.min(total, start + ATTACHMENT_CHUNK_BYTES);
    let attempts = 0;
    let advanced = false;
    while (!advanced) {
      attempts++;
      try {
        const res = await putResumableChunk(sessionUri, file.slice(start, end), resumableContentRange(start, end, total), file.type || 'application/octet-stream', {
          onProgress: (loaded) => report(loaded),
          signal,
        });
        if (res.status === 200 || res.status === 201) {
          if (onProgress) onProgress(1);
          return attachmentRecordFromUpload(JSON.parse(res.responseText), file, uploadedBy);
        }
        if (res.status === 308) {
          const last = parseRangeHeader(res.getResponseHeader('Range'));
          if (last == null) throw new Error('Drive resumable upload: 308 without a Range header');
          confirmed = last + 1;
          advanced = true;
        } else {
          const err = new Error(`Drive resumable upload failed: ${res.status} ${res.responseText}`);
          err.code = res.status;
          throw err;
        }
      } catch (e) {
        if (e?.code === 'aborted') throw e;
        if (attempts < 3) continue; // retry the same chunk
        // Retries exhausted — ask the session how far it got and resume there.
        const q = await queryResumableOffset(sessionUri, total, signal);
        if (q?.resource) {
          if (onProgress) onProgress(1);
          return attachmentRecordFromUpload(q.resource, file);
        }
        if (q && q.offset > confirmed) { confirmed = q.offset; advanced = true; }
        else throw e;
      }
    }
  }
  // The loop only exits via a 200/201 return; reaching here means the
  // server never confirmed completion.
  throw new Error('Drive resumable upload: session ended without a file');
}

/** Trash an attachment file (recoverable from Drive trash). Best-effort: never throws. */
async function trashDriveFile(token, fileId) {
  try {
    const resp = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, {
      method: 'PATCH',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    });
    return resp.ok;
  } catch { return false; }
}

/** Delete a file from Drive */
async function deleteFile(token, fileId) {
  await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${token}` },
  });
}

// ── Merge logic for conflict resolution ─────────────────────────

/** Merge two arrays of records by id. Newer updated_at wins per record. */
function mergeRecords(local, remote) {
  const map = new Map();
  for (const r of remote) map.set(r.id, r);
  for (const r of local) {
    const existing = map.get(r.id);
    if (!existing) {
      map.set(r.id, r);
    } else {
      const localTime = r.updated_at || r.created_at || '';
      const remoteTime = existing.updated_at || existing.created_at || '';
      if (localTime >= remoteTime) map.set(r.id, r);
    }
  }
  return [...map.values()];
}

/** Merge for key-value tables (settings, prompts) — keyed by 'key' not 'id' */
function mergeKeyValueRecords(local, remote) {
  const map = new Map();
  for (const r of remote) map.set(r.key, r);
  for (const r of local) {
    const existing = map.get(r.key);
    if (!existing) {
      map.set(r.key, r);
    } else {
      const localTime = r.updated_at || '';
      const remoteTime = existing.updated_at || '';
      if (localTime >= remoteTime) map.set(r.key, r);
    }
  }
  return [...map.values()];
}

const KEY_VALUE_TABLES = new Set(['settings', 'prompts']);

function mergeTable(tableName, local, remote) {
  if (KEY_VALUE_TABLES.has(tableName)) return mergeKeyValueRecords(local, remote);
  return mergeRecords(local, remote);
}

// ── Drive Adapter ───────────────────────────────────────────────

// ── Google Picker API (lazy-loaded for sharing join flow) ────────

let _pickerApiLoaded = false;

async function ensurePickerApi() {
  if (_pickerApiLoaded) return;
  // Wait for gapi script to load
  if (typeof gapi === 'undefined') {
    await new Promise((resolve, reject) => {
      let elapsed = 0;
      const iv = setInterval(() => {
        if (typeof gapi !== 'undefined') { clearInterval(iv); resolve(); }
        elapsed += 100;
        if (elapsed > 10000) { clearInterval(iv); reject(new Error('Google API not loaded')); }
      }, 100);
    });
  }
  await new Promise((resolve, reject) => {
    gapi.load('picker', { callback: () => { _pickerApiLoaded = true; resolve(); }, onerror: reject });
  });
}

export async function createDriveAdapter(clientId, onStatus, { silent = false } = {}) {
  // onStatus receives: { status, message?, progress?, total? }
  const emit = (status, message, progress, total) => {
    if (onStatus) onStatus({ status, message, progress, total });
  };

  emit('authenticating', t('menu.drive_signing_in'));

  const token = await getGoogleAccessToken(clientId, !silent);

  // Persist the Google account email for login_hint on future re-auth —
  // lets Google skip the account chooser (notably the iOS PWA popup).
  try {
    const about = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)', {
      headers: { 'Authorization': `Bearer ${token}` },
    });
    if (about.ok) {
      const { user } = await about.json();
      if (user && user.emailAddress) storeDriveEmail(user.emailAddress);
    }
  } catch { /* non-fatal: hint just won't be available */ }

  emit('loading', t('menu.drive_connecting'));

  const folderId = await findOrCreateFolder(token);

  // Attachments subfolder id, resolved lazily on first upload.
  let attachmentsFolderId = null;
  // Per-item attachments subfolders, by folder key (shared_id for shared
  // items, local id otherwise) — resolved lazily, then cached.
  const itemAttachmentsFolderIds = new Map();
  // Folder keys known to have no per-item folder, and whether the parent
  // attachments folder is known absent — a miss is cached per session so
  // a big batch delete doesn't re-search Drive for every folder-less
  // item (v2.32.198). Both are invalidated the moment a folder is
  // created (upload) or found, so a folder created later in the session
  // is never skipped.
  const missingItemAttachmentsFolders = new Set();
  let attachmentsFolderMissing = false;
  // Names claimed by uploads still in flight, by Drive folder id — so
  // two uploads racing the same folder can't take the same name.
  const claimedAttachmentNames = new Map();

  // Per-table file IDs, ETags, and modified times
  const fileMeta = {}; // { tableName: { fileId, etag, modifiedTime } }
  const dirtyTables = new Set();
  const saveTimers = {};

  // ── Per-table sync intents (createdIds/deletedIds) ──
  // Same engine as shared group files (js/sharing-file-reconcile.js): deletion
  // is only absence in a file backend, so a plain overwrite/union cannot tell
  // "deleted on another device" apart from "not yet seen". Intents disambiguate:
  // a row this tab created but hasn't uploaded is retained; a row this tab
  // deleted but hasn't uploaded suppresses the stale remote copy. Captured per
  // upload, acknowledged only on success. Key-value tables (settings, prompts)
  // keep their key-based merge — intents are id-keyed only.
  const tableIntents = {}; // { tableName: { createdIds: Set, deletedIds: Set } }
  const intentStateFor = (table) => {
    if (!tableIntents[table]) tableIntents[table] = createIntentState();
    return tableIntents[table];
  };
  const INTENT_TABLES = new Set(DRIVE_TABLES.filter(t => !KEY_VALUE_TABLES.has(t)));

  /** Record create/delete intents for one local mutation (id-keyed tables only). */
  function markDriveMutationIntents(table, builder, result, beforeIds) {
    const intents = intentStateFor(table);
    const rows = Array.isArray(result?.data) ? result.data : (result?.data ? [result.data] : []);
    if (builder._method === 'POST') {
      for (const row of rows) if (row?.id) markCreated(intents, row.id);
    } else if (builder._method === 'PUT') {
      // Upsert: only ids that did not exist before this mutation are creations;
      // rows that already existed are updates (no presence change).
      for (const row of rows) {
        if (row?.id && beforeIds && !beforeIds.has(row.id)) markCreated(intents, row.id);
      }
    } else if (builder._method === 'DELETE') {
      if (rows.length > 0) {
        for (const row of rows) if (row?.id) markDeleted(intents, row.id);
      } else {
        // No rows echoed back: fall back to the id filter when the delete
        // named exactly one row (e.g. .delete().eq('id', x)).
        const idFilter = builder._filters?.find(f => f.col === 'id' && f.op === 'eq');
        if (idFilter?.val != null) markDeleted(intents, idFilter.val);
      }
    }
    // PATCH (update): no presence change — no intent.
  }

  // ── Load: list files, read data from whatever format exists ──

  const existingFiles = await listFolderFiles(token, folderId);
  const filesByName = new Map(existingFiles.map(f => [f.name, f]));

  let initialData = {};

  // Check for per-table files
  const hasPerTableFiles = DRIVE_TABLES.some(t => filesByName.has(`${t}.json`));

  if (hasPerTableFiles) {
    // Normal load: read each per-table file in parallel
    let loaded = 0;
    const total = DRIVE_TABLES.filter(t => filesByName.has(`${t}.json`)).length;
    emit('loading', t('menu.drive_loading_tables'), 0, total);
    const readPromises = DRIVE_TABLES.map(async (table) => {
      const fileName = `${table}.json`;
      const fileInfo = filesByName.get(fileName);
      if (fileInfo) {
        const { data, etag } = await downloadFile(token, fileInfo.id);
        fileMeta[table] = { fileId: fileInfo.id, etag, modifiedTime: fileInfo.modifiedTime, size: Number(fileInfo.size || 0) };
        initialData[table] = Array.isArray(data) ? data : [];
        loaded++;
        emit('loading', t('menu.drive_loading_table', table), loaded, total);
      } else {
        initialData[table] = [];
        fileMeta[table] = { fileId: null, etag: null, modifiedTime: null, size: 0 };
      }
    });
    await Promise.all(readPromises);
  } else {
    // Fresh install: no files at all
    for (const table of DRIVE_TABLES) {
      initialData[table] = [];
      fileMeta[table] = { fileId: null, etag: null, modifiedTime: null };
    }
  }

  const isFreshInstall = !hasPerTableFiles;

  // ── Create in-memory adapter seeded with loaded data ──

  const gcalKeysAtInit = (initialData.settings || []).filter(r => r.key?.startsWith('gcal_')).map(r => r.key);
  console.log('[drive-init] settings loaded from Drive, gcal keys:', gcalKeysAtInit);

  const inner = createDemoAdapter(initialData);

  // ── Read-only fallback state ──
  // When the token is declared dead, the app switches to read-only mode:
  // in-memory data stays viewable, mutations are rejected at from().
  // authStateCb is registered by main.js: (alive: boolean) => void.
  let authStateCb = null;
  let readOnlyMode = false;

  // ── Offline-cache snapshots ──
  // Mirror every table confirmed on Drive into IndexedDB so a later cold
  // start with unobtainable auth can boot read-only from the latest
  // online version. Scoped by account email; skipped until it is known.
  function snapshotTableToCache(table, rows) {
    const email = getStoredDriveEmail();
    if (!email) return;
    cacheTableRows(driveCacheScope(email), table, rows).catch(() => {});
  }
  function snapshotAllToCache() {
    const email = getStoredDriveEmail();
    if (!email) return;
    const snap = {};
    for (const table of DRIVE_TABLES) snap[table] = inner._store[table] || [];
    cacheSnapshot(driveCacheScope(email), snap).catch(() => {});
  }

  // ── Token refresh helper ──

  let _tokenDead = false;
  let _reauthPending = false;
  // Consecutive silent-refresh failures — a single transient hiccup (sleep/wake,
  // network blip) must not declare the token dead and pop a sign-in dialog.
  let _silentFailStreak = 0;
  const MAX_SILENT_FAILURES = 3;
  // One-shot visibility/focus handler that defers the re-auth popup until the
  // tab is visible AND focused again (armed when a background/unfocused tab
  // hits the dead-token path). document.hidden alone is not enough: a tab
  // that is active in a window behind another window still counts as
  // "visible", so the popup would steal focus from what the user is doing.
  let _reauthVisibilityHandler = null;

  function tabIsUsable() {
    return !document.hidden && document.hasFocus();
  }

  function isUserBusy() {
    // Inline editing, modal open, or flashcard/text practice active
    return !!(
      document.querySelector('.task-edit-input, .todo-edit-wrapper, [data-editing="true"]') ||
      document.querySelector('.modal-overlay[style*="flex"]') ||
      document.querySelector('.practice-overlay')
    );
  }

  function noteTokenAlive() {
    const wasDead = _tokenDead;
    _tokenDead = false;
    if (wasDead && authStateCb) authStateCb(true);
  }

  function noteTokenDead() {
    if (_tokenDead) return;
    _tokenDead = true;
    if (authStateCb) authStateCb(false);
    scheduleReauthWhenFree();
  }

  async function proactiveReauth() {
    if (_reauthPending) return;
    _reauthPending = true;
    try {
      const tok = await getGoogleAccessToken(clientId, true);
      if (tok) noteTokenAlive();
    } catch {
      // User dismissed the popup — stay in dead state, retry next flush cycle
    } finally {
      _reauthPending = false;
    }
  }

  function scheduleReauthWhenFree() {
    if (!_tokenDead || _reauthPending) return;
    console.log('[DeLaClaw] reauth visibility check — hidden:', document.hidden, 'hasFocus:', document.hasFocus());
    if (!tabIsUsable()) {
      // Never open a sign-in popup from a background or unfocused tab — defer
      // the prompted re-auth until the user is back on this tab instead of
      // startling them. Listens for both visibilitychange and focus: switching
      // back to an already-visible window fires focus, not visibilitychange.
      if (!_reauthVisibilityHandler) {
        _reauthVisibilityHandler = () => {
          if (!tabIsUsable()) return;
          document.removeEventListener('visibilitychange', _reauthVisibilityHandler);
          window.removeEventListener('focus', _reauthVisibilityHandler);
          _reauthVisibilityHandler = null;
          scheduleReauthWhenFree();
        };
        document.addEventListener('visibilitychange', _reauthVisibilityHandler);
        window.addEventListener('focus', _reauthVisibilityHandler);
      }
      return;
    }
    if (!isUserBusy()) {
      proactiveReauth();
    } else {
      // Check again in 2s until user finishes
      setTimeout(scheduleReauthWhenFree, 2000);
    }
  }

  async function getToken() {
    try {
      const tok = await getGoogleAccessToken(clientId, false);
      if (tok) { noteTokenAlive(); _silentFailStreak = 0; return tok; }
    } catch (err) {
      // Adapter destroyed while a refresh was deferred: stay dead quietly,
      // without feeding the silent-failure streak or triggering re-auth.
      if (err && err.message === 'drive_adapter_destroyed') return null;
      /* silent refresh failed */
    }
    _silentFailStreak++;
    // Only declare the token dead after consecutive silent failures — a single
    // transient failure must not escalate to a prompted sign-in popup.
    if (_silentFailStreak < MAX_SILENT_FAILURES) return _cachedToken;
    // Silent refresh failed — token is dead: switch the app to read-only
    noteTokenDead();
    return _cachedToken;
  }

  // ── Run pending migrations ──

  if (isFreshInstall) {
    // Fresh install: create all table files on Drive with progress, set schema to latest.
    // settings.json is the completion marker: it is written last, only after every other
    // table file was created and the category tables were seeded. A partial failure therefore
    // never leaves a "setup complete" stamp behind — the retry takes the normal load path
    // with no schema_version, runs the pending migrations, and the category migration
    // re-seeds the protected rows.
    const latestVersion = Object.keys(DRIVE_MIGRATIONS).sort(compareVersions).pop() || '0';
    const tablesToCreate = DRIVE_TABLES.filter(t => t !== 'settings');
    const total = tablesToCreate.length + 1; // + settings.json, written last
    emit('loading', t('menu.drive_creating_tables'), 0, total);
    const tok = await getToken();
    if (!tok) throw new Error('Drive setup failed: could not obtain auth token');
    let created = 0;
    await Promise.all(tablesToCreate.map(async (table) => {
      const result = await uploadFile(tok, folderId, null, `${table}.json`, []);
      fileMeta[table] = { fileId: result.id, etag: result.etag, modifiedTime: new Date().toISOString() };
      created++;
      emit('loading', t('menu.drive_creating_progress', created, total, table), created, total);
    }));

    // Seed protected rows for category tables (fresh install has empty arrays)
    const now = new Date().toISOString();
    const catSeed = [
      ['todo_categories',      '_default_todo_cat',  '_shared_todo_cat'],
      ['habit_categories',     '_default_habit_cat', '_shared_habit_cat'],
      ['flashcard_decks',      '_default_deck',      '_shared_deck'],
    ];
    for (const [table, defId, sharedId] of catSeed) {
      if (!inner._store[table]) inner._store[table] = [];
      inner._store[table].push(
        { id: defId,    name: '',           shortname: null, color: null, sort_order: 0,    is_protected: 1, owner_id: null, created_at: now, updated_at: now },
        { id: sharedId, name: '__shared__', shortname: null, color: null, sort_order: 9999, is_protected: 1, owner_id: null, created_at: now, updated_at: now },
      );
    }
    // Flush seeded category tables to Drive (parallel) — still before settings.json exists
    const seedTok = await getToken();
    if (!seedTok) throw new Error('Drive setup failed: could not obtain auth token for seed flush');
    await Promise.all(catSeed.map(async ([table]) => {
      const meta = fileMeta[table] || {};
      const result = await uploadFile(seedTok, folderId, meta.fileId, `${table}.json`, inner._store[table]);
      fileMeta[table] = { fileId: result.id || meta.fileId, etag: result.etag, modifiedTime: new Date().toISOString() };
    }));
    // Set schema_version to latest — no migrations needed — and write settings.json last,
    // in a single upload, so it only ever exists once setup fully succeeded.
    if (!inner._store.settings) inner._store.settings = [];
    inner._store.settings.push({ key: 'schema_version', value: latestVersion });
    const settingsResult = await uploadFile(seedTok, folderId, null, 'settings.json', inner._store.settings);
    fileMeta.settings = { fileId: settingsResult.id, etag: settingsResult.etag, modifiedTime: new Date().toISOString() };
    created++;
    emit('loading', t('menu.drive_creating_progress', created, total, 'settings'), created, total);
  } else {
    // ── Run pending migrations (existing installs only) ──

    const pendingMigrations = Object.keys(DRIVE_MIGRATIONS)
      .sort(compareVersions);

    if (pendingMigrations.length > 0) {
      const settings = inner._store.settings || [];
      const svEntry = settings.find(s => s.key === 'schema_version');
      const currentVersion = svEntry ? String(svEntry.value) : '0';

      let toRun = pendingMigrations.filter(v => compareVersions(v, currentVersion) > 0);

      if (toRun.length > 0) {
        // Context object for migrations that need Drive API access
        const migrationCtx = {
          token, folderId, fileMeta, filesByName,
          getToken, DRIVE_TABLES,
          uploadFile, downloadFile, deleteFile, listFolderFiles,
        };

        // ── Pre-migration backup policy (see js/adapters/drive-backup-policy.js) ──
        // A lingering backup-v{B}.json means "a migration batch from B failed":
        // restore the tables from it and re-run from B. Otherwise snapshot the
        // current tables. The backup is deleted after the batch succeeds, so it
        // never accumulates.
        const tok = await getToken();
        if (!tok) throw new Error('Drive migration failed: could not obtain auth token');
        // settings.json is written once, at the end of the batch, so the
        // schema_version on Drive moves exactly once per batch: a backup whose
        // version equals the current version always means "its batch did not
        // complete". No batch-target tracking needed.
        const backupVersion = newestBackupVersion(filesByName.keys());
        const action = decideBackupAction(backupVersion, currentVersion);
        let backupName = null;
        let backupId = null;
        if (action === 'restore') {
          // A previous batch from this backup's version did not complete:
          // overwrite every table file in place from the backup — never
          // delete-then-restore, or a failed restore would leave zero table
          // files and the next connect would take the fresh-install branch.
          backupName = `backup-v${backupVersion}.json`;
          const found = filesByName.get(backupName);
          backupId = found.id;
          emit('migrating', t('menu.drive_restoring_backup'), 0, toRun.length);
          // A successful download is exactly the bytes that were written: the
          // backup was validated before upload and Drive revisions are atomic.
          const backupData = (await downloadFile(tok, found.id)).data;
          for (const table of DRIVE_TABLES) {
            inner._store[table] = Array.isArray(backupData[table]) ? backupData[table] : [];
          }
          const restoreTok = await getToken();
          if (!restoreTok) throw new Error('Drive migration failed: could not obtain auth token for restore');
          await Promise.all(DRIVE_TABLES.map(async (table) => {
            const meta = fileMeta[table] || {};
            const result = await uploadFile(restoreTok, folderId, meta.fileId || null, `${table}.json`, inner._store[table]);
            fileMeta[table] = { fileId: result.id || meta.fileId, etag: result.etag, modifiedTime: new Date().toISOString() };
          }));
          // Local and remote are identical by construction now: any sync intents
          // pending from before the restore are definitionally stale — drop them.
          for (const table of DRIVE_TABLES) {
            if (INTENT_TABLES.has(table)) tableIntents[table] = createIntentState();
          }
          // Drop any other (older) backups; the restored one is deleted on success.
          for (const [name, f] of filesByName) {
            if (name !== backupName && parseBackupVersion(name) !== null) {
              try { await deleteFile(tok, f.id); } catch (e) { console.warn('[DeLaClaw] could not delete stale backup', name, e); }
              filesByName.delete(name);
            }
          }
          // Re-run the batch from the backup's version on clean state.
          toRun = pendingMigrations.filter(v => compareVersions(v, backupVersion) > 0);
        } else {
          // 'snapshot' (no backup) or 'stale' (its batch completed): drop any
          // backups, then snapshot the current tables.
          for (const [name, f] of filesByName) {
            if (parseBackupVersion(name) !== null) {
              try { await deleteFile(tok, f.id); } catch (e) { console.warn('[DeLaClaw] could not delete stale backup', name, e); }
              filesByName.delete(name);
            }
          }
          // Build-time validation: JSON.stringify either succeeds completely
          // or throws before any network call, and the upload below either
          // lands as one atomic revision or fails — Drive never exposes a
          // half-written file.
          const backupData = {};
          for (const table of DRIVE_TABLES) {
            const rows = inner._store[table] || [];
            if (!Array.isArray(rows)) throw new Error(`Drive backup failed: table ${table} is not an array`);
            backupData[table] = JSON.parse(JSON.stringify(rows));
          }
          backupName = `backup-v${currentVersion}.json`;
          backupData._meta = {
            backup_of: currentVersion,
            created_at: new Date().toISOString(),
            reason: `pre-migration (${toRun.length} pending: ${toRun.join(', ')})`,
          };
          emit('migrating', t('menu.drive_backing_up'), 0, toRun.length);
          const created = await uploadFile(tok, folderId, null, backupName, backupData);
          backupId = created.id;
          filesByName.set(backupName, { id: created.id, name: backupName });
        }

        // Run each migration, then write settings.json once at the end.
        // Each migration flushes only its changed tables (settings.json is NOT
        // written per migration): the schema_version on Drive moves exactly
        // once per batch, from the pre-batch version to the final one. So a
        // backup whose version equals the current schema_version always means
        // "its batch did not complete" — no batch-target tracking needed.
        // Progress model: bar reaches 100% only after the last upload completes.
        let completedUnits = 0;
        // Pessimistic total: 1 (run) + 1 (flush) per migration + 1 (settings write); adjusted per step
        let totalUnits = toRun.length * 2 + 1;

        for (let i = 0; i < toRun.length; i++) {
          const version = toRun[i];
          emit('migrating', t('menu.drive_migrating', version), completedUnits, totalUnits);

          // Snapshot tables to detect which ones changed
          const snapshots = {};
          for (const table of DRIVE_TABLES) {
            snapshots[table] = JSON.stringify(inner._store[table] || []);
          }

          await DRIVE_MIGRATIONS[version](inner._store, migrationCtx);
          completedUnits++; // migration function done

          // Update schema_version in memory (the Drive write is deferred to
          // the end of the batch)
          const entry = (inner._store.settings || []).find(s => s.key === 'schema_version');
          if (entry) {
            entry.value = version;
          } else {
            if (!inner._store.settings) inner._store.settings = [];
            inner._store.settings.push({ key: 'schema_version', value: version });
          }

          // Flush only tables that actually changed (settings.json excluded:
          // written once, after the loop).
          const dirtyTables = new Set();
          for (const table of DRIVE_TABLES) {
            if (table === 'settings') continue;
            if (JSON.stringify(inner._store[table] || []) !== snapshots[table]) {
              dirtyTables.add(table);
            }
          }

          // Adjust totalUnits: replace the pessimistic 1 flush with actual dirty count
          totalUnits += dirtyTables.size - 1;

          const flushTok = await getToken();
          if (flushTok) {
            let flushed = 0;
            for (const table of dirtyTables) {
              const fileName = `${table}.json`;
              const meta = fileMeta[table] || {};
              let result;
              try {
                result = await uploadFile(flushTok, folderId, meta.fileId, fileName, inner._store[table] || []);
              } catch (uploadErr) {
                console.error(`[DeLaClaw] migration ${version} flush failed for ${table}:`, uploadErr);
                throw uploadErr;
              }
              fileMeta[table] = { fileId: result.id || meta.fileId, etag: result.etag, modifiedTime: new Date().toISOString() };
              flushed++;
              completedUnits++;
              emit('migrating', t('menu.drive_migrating_sync', version, flushed, dirtyTables.size), completedUnits, totalUnits);
            }
          }
        }

        // Write settings.json once, at the end of the batch, with the final
        // schema_version. This is the batch's completion marker: it only lands
        // on Drive after every migration's tables were uploaded. A failure
        // before this point leaves the pre-batch version behind, and the retry
        // restores the pre-migration backup and re-runs the batch from clean
        // state. Always written, even if no migration touched the settings
        // table (a pure version-bump migration changes nothing else).
        {
          const settingsTok = await getToken();
          if (!settingsTok) throw new Error('Drive migration failed: could not obtain auth token for settings write');
          const settingsMeta = fileMeta.settings || {};
          const settingsResult = await uploadFile(settingsTok, folderId, settingsMeta.fileId, 'settings.json', inner._store.settings || []);
          fileMeta.settings = { fileId: settingsResult.id || settingsMeta.fileId, etag: settingsResult.etag, modifiedTime: new Date().toISOString() };
          completedUnits++;
          emit('migrating', t('menu.drive_migrating', toRun[toRun.length - 1]), completedUnits, totalUnits);
        }

        // Batch complete: delete the pre-migration backup. A lingering backup
        // always means "a migration failed and will be retried from clean
        // state" — never a historical archive. (If this delete crashes, the
        // next connect sees a stale backup — version older than settings —
        // and removes it before snapshotting fresh.)
        if (backupId) {
          try {
            await deleteFile(tok, backupId);
          } catch (e) {
            console.warn('[DeLaClaw] could not delete pre-migration backup', backupName, e);
          }
          filesByName.delete(backupName);
        }
      }
    }
  }

  // ── Per-table flush with ETag conflict handling ──

  const flushingTables = new Set();
  const flushPromises = {};

  async function flushTable(table, retries = 0, keepalive = false) {
    // If a flush is already in progress, wait for it then re-flush
    // to capture any writes that happened during the previous flush.
    while (flushingTables.has(table)) {
      await (flushPromises[table] || Promise.resolve());
    }
    flushingTables.add(table);
    const p = (async () => {
      try {
        const tok = await getToken();
        if (!tok) { console.warn(`Drive: no token for save of ${table}`); return; }

        const localData = inner._store[table] || [];
        const meta = fileMeta[table] || {};
        const fileName = `${table}.json`;
        const useIntents = INTENT_TABLES.has(table);
        const intents = useIntents ? intentStateFor(table) : null;
        // Capture exactly which intents this upload represents. Only a success
        // acknowledges them — a mutation made while the request is in flight
        // stays pending (same contract as shared group files).
        const captured = useIntents ? captureIntents(intents, localData) : null;

        try {
          const result = await uploadFile(tok, folderId, meta.fileId, fileName, localData, meta.etag, keepalive);
          fileMeta[table] = {
            fileId: result.id || meta.fileId,
            etag: result.etag,
            modifiedTime: new Date().toISOString(),
            // Exact stored byte length: uploadFile sends JSON.stringify(data, null, 2)
            size: new TextEncoder().encode(JSON.stringify(localData, null, 2)).length,
          };
          if (useIntents) acknowledgeIntents(intents, captured);
          // The uploaded array is now the latest online version — mirror
          // it into the offline cache for the read-only fallback.
          snapshotTableToCache(table, localData);
        } catch (err) {
          if (err.code === 412 && retries < MAX_RETRIES) {
            console.warn(`Drive: ETag conflict on ${table}, merging (attempt ${retries + 1})`);
            const { data: remoteData, etag: newEtag } = await downloadFile(tok, meta.fileId);
            // Intent-aware reconciliation (not a blind union): a row present
            // locally but absent remotely is a remote deletion — unless this
            // tab created it and hasn't uploaded it yet. Key-value tables keep
            // their key-based merge.
            inner._store[table] = useIntents
              ? reconcileItems(localData, Array.isArray(remoteData) ? remoteData : [], intents)
              : mergeTable(table, localData, Array.isArray(remoteData) ? remoteData : []);
            fileMeta[table] = { ...meta, etag: newEtag };
            flushingTables.delete(table);
            delete flushPromises[table];
            return flushTable(table, retries + 1, keepalive);
          }
          if (err.code === 404 && meta.fileId && retries < MAX_RETRIES) {
            // The tracked file no longer exists (deleted by a migration,
            // another client, or in the Drive UI): drop the stale meta
            // and retry as a create. Without this, every debounced flush
            // PATCHes the dead id and fails forever.
            console.warn(`Drive: file for ${table} not found, recreating it`);
            fileMeta[table] = { fileId: null, etag: null, modifiedTime: null, size: 0 };
            flushingTables.delete(table);
            delete flushPromises[table];
            return flushTable(table, retries + 1, keepalive);
          }
          throw err;
        }
      } catch (e) {
        console.error(`Drive: save failed for ${table}`, e);
        // Rethrow: callers decide — the debounced path re-schedules the retry
        // (the table stays dirty), forceSave tracks per-table success, and
        // flushTables gates operations on the upload actually succeeding.
        throw e;
      } finally {
        flushingTables.delete(table);
        delete flushPromises[table];
      }
    })();
    flushPromises[table] = p;
    return p;
  }

  function scheduleSave(table) {
    dirtyTables.add(table);
    if (saveTimers[table]) clearTimeout(saveTimers[table]);
    updateSyncBarState(); // show orange (pending)
    saveTimers[table] = setTimeout(async () => {
      delete saveTimers[table];
      syncStart(); // show blue (uploading)
      let _err = false;
      try {
        await flushTable(table);
        dirtyTables.delete(table); // only clear dirty after successful flush
        // Notify listener (e.g. calendar sync) — skip keepalive flushes
        if (adapter._onTableFlushed) {
          try { adapter._onTableFlushed(table); } catch (_) {}
        }
      } catch (e) {
        _err = true;
        console.error(`Drive: debounced flush failed for ${table}`, e);
        // Re-schedule retry — table stays in dirtyTables, bar will show orange
        scheduleSave(table);
      } finally { syncEnd(_err); }
    }, DEBOUNCE_MS);
  }

  // ── Polling for external changes ──

  let pollTimer = null;

  async function pollForChanges() {
    // Skip while a token refresh is deferred: avoids a wake-up herd of
    // duplicate Drive requests.
    if (_tabUsableWaiter) return;
    try {
      const tok = await getToken();
      if (!tok) return;

      const files = await listFolderFiles(tok, folderId);

      // Collect changed tables, then download in parallel
      const toFetch = [];
      for (const file of files) {
        const tableName = file.name.replace('.json', '');
        if (!DRIVE_TABLES.includes(tableName)) continue;
        const meta = fileMeta[tableName];
        if (!meta) continue;
        if (dirtyTables.has(tableName) || flushingTables.has(tableName)) continue;
        if (meta.modifiedTime && file.modifiedTime > meta.modifiedTime) {
          toFetch.push({ file, tableName });
        }
      }

      if (toFetch.length === 0) return;

      syncStart(); // show blue while downloading external changes
      let _err = false;
      try {
        await Promise.all(toFetch.map(async ({ file, tableName }) => {
        const { data, etag } = await downloadFile(tok, file.id);
        const newData = Array.isArray(data) ? data : [];
        const oldData = inner._store[tableName] || [];

        // Intent-aware reconciliation instead of a blind overwrite: a row
        // present in memory but absent on Drive is a remote deletion — unless
        // this tab created it and hasn't uploaded it yet (createdIds). A row
        // this tab deleted but hasn't uploaded suppresses the stale remote
        // copy instead of resurrecting it.
        const reconciled = INTENT_TABLES.has(tableName)
          ? reconcileItems(oldData, newData, intentStateFor(tableName))
          : newData;

        // Only update + notify if data actually changed (skip our own writes)
        if (JSON.stringify(reconciled) !== JSON.stringify(oldData)) {
          if (tableName === 'settings') {
            const oldGcal = oldData.filter(r => r.key?.startsWith('gcal_')).map(r => r.key);
            const newGcal = newData.filter(r => r.key?.startsWith('gcal_')).map(r => r.key);
            console.log('[drive-poll] settings overwritten, gcal keys: old=%o new=%o', oldGcal, newGcal);
          }
          inner._store[tableName] = reconciled;
          snapshotTableToCache(tableName, reconciled);
          fileMeta[tableName] = { fileId: file.id, etag, modifiedTime: file.modifiedTime, size: Number(file.size || 0) };
          if (adapter._onExternalChange) adapter._onExternalChange(tableName);
        } else {
          // Same data (our own flush reflected back) — update metadata only
          fileMeta[tableName] = { fileId: file.id, etag, modifiedTime: file.modifiedTime, size: Number(file.size || 0) };
        }
      }));
      } catch (e) { _err = true; throw e; }
      finally { syncEnd(_err); }
    } catch (e) {
      console.warn('Drive: poll failed', e);
    }
  }

  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(pollForChanges, POLL_INTERVAL_MS);
  }

  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  // ── Global sync bar (permanent, 4-state) ──
  // green = all clear | orange = dirty/debounce pending | blue animated = uploading | red = error

  let _syncCount = 0;
  let _syncBar = null;
  let _syncErrorTimeout = null;

  function ensureSyncBar() {
    if (_syncBar) return _syncBar;
    _syncBar = document.createElement('div');
    _syncBar.className = 'drive-sync-bar synced';
    document.body.appendChild(_syncBar);
    return _syncBar;
  }

  const SYNC_TITLES = {
    synced: 'All changes saved to Drive',
    pending: 'Changes waiting to sync',
    active: 'Uploading to Drive…',
    error: 'Sync error — retrying'
  };

  let _sharingAdapter = null;
  function updateSyncBarState() {
    const bar = ensureSyncBar();
    bar.classList.remove('synced', 'pending', 'active', 'error');
    if (_syncCount > 0) {
      bar.classList.add('active');
      bar.title = SYNC_TITLES.active;
      if (_syncErrorTimeout) { clearTimeout(_syncErrorTimeout); _syncErrorTimeout = null; }
    } else if (dirtyTables.size > 0 || Object.keys(saveTimers).length > 0 || _sharingAdapter?.hasPendingUploads?.()) {
      bar.classList.add('pending');
      bar.title = SYNC_TITLES.pending;
      if (_syncErrorTimeout) { clearTimeout(_syncErrorTimeout); _syncErrorTimeout = null; }
    } else {
      bar.classList.add('synced');
      bar.title = SYNC_TITLES.synced;
    }
  }

  function syncStart() {
    _syncCount++;
    updateSyncBarState();
  }

  function syncEnd(error) {
    _syncCount = Math.max(0, _syncCount - 1);
    if (error) {
      const bar = ensureSyncBar();
      bar.classList.remove('synced', 'pending', 'active');
      bar.classList.add('error');
      bar.title = SYNC_TITLES.error;
      if (_syncErrorTimeout) clearTimeout(_syncErrorTimeout);
      _syncErrorTimeout = setTimeout(() => { _syncErrorTimeout = null; updateSyncBarState(); }, 2500);
    } else {
      updateSyncBarState();
    }
  }

  // ── Wrapped adapter ──

  const adapter = {
    from(table) {
      const builder = inner.from(table);
      // Ensure insert/upsert/delete always returns data (including auto-generated IDs)
      // so the dirty-tracking wrapper can extract item IDs from result.data.
      builder._returnRow = true;
      const origThen = builder.then.bind(builder);
      builder.then = (resolve, reject) => {
        // Read-only mode (token dead): reads hit the in-memory store as
        // usual; mutations are rejected without touching the store, so
        // nothing is queued for a flush that cannot succeed.
        if (readOnlyMode && builder._method !== 'GET') {
          resolve({ data: null, error: readOnlyError() });
          return;
        }
        // Snapshot pre-mutation ids so upserts can tell created rows from updated ones.
        const beforeIds = (builder._method === 'PUT' && INTENT_TABLES.has(table))
          ? new Set((inner._store[table] || []).map(r => r.id))
          : null;
        origThen(async (result) => {
          if (builder._method !== 'GET') {
            scheduleSave(table);
            // Sync intents feeding the poll + 412 reconciliation below.
            if (INTENT_TABLES.has(table)) markDriveMutationIntents(table, builder, result, beforeIds);
            // Track dirty item IDs for calendar sync
            if (adapter._markCalDirty) {
              let itemId = null;
              const idFilter = builder._filters?.find(f => f.col === 'id' && f.op === 'eq');
              if (idFilter) {
                itemId = idFilter.val;
              } else {
                // Try result first (covers auto-generated IDs from insert/upsert)
                const rows = Array.isArray(result?.data) ? result.data : (result?.data ? [result.data] : []);
                if (rows.length === 1 && rows[0]?.id) {
                  itemId = rows[0].id;
                } else if (builder._body) {
                  const body = Array.isArray(builder._body) ? builder._body : [builder._body];
                  if (body.length === 1 && body[0]?.id) itemId = body[0].id;
                }
                // Multi-row or no id → null triggers full scan
              }
              adapter._markCalDirty(table, itemId);
            }
          }
          resolve(result);
        }, reject);
      };
      return builder;
    },

    channel() { return inner.channel(); },
    rpc(fn, params) { return inner.rpc(fn, params); },

    async bulkSortOrder(table, updates) {
      if (readOnlyMode) throw makeReadOnlyError();
      await inner.bulkSortOrder(table, updates);
      if (updates.length > 0) scheduleSave(table);
    },

    reseed(data) {
      if (readOnlyMode) throw makeReadOnlyError();
      inner.reseed(data);
      for (const table of DRIVE_TABLES) scheduleSave(table);
    },

    /**
     * Run any pending Drive migrations on the in-memory store.
     * Call after reseed() when importing a backup whose schema_version
     * may be behind the current app version.
     * Dirty tables are scheduled for save automatically.
     */
    async runPendingMigrations() {
      const pendingMigrations = Object.keys(DRIVE_MIGRATIONS)
        .sort(compareVersions);
      if (!pendingMigrations.length) return 0;

      const settings = inner._store.settings || [];
      const svEntry = settings.find(s => s.key === 'schema_version');
      const currentVersion = svEntry ? String(svEntry.value) : '0';

      const toRun = pendingMigrations.filter(v => compareVersions(v, currentVersion) > 0);
      if (!toRun.length) return 0;

      const migrationCtx = {
        token: await getToken(), folderId, fileMeta, filesByName,
        getToken, DRIVE_TABLES,
        uploadFile, downloadFile, deleteFile, listFolderFiles,
      };

      for (const version of toRun) {
        await DRIVE_MIGRATIONS[version](inner._store, migrationCtx);

        // Bump schema_version in memory
        const entry = (inner._store.settings || []).find(s => s.key === 'schema_version');
        if (entry) {
          entry.value = version;
        } else {
          if (!inner._store.settings) inner._store.settings = [];
          inner._store.settings.push({ key: 'schema_version', value: version });
        }
      }

      // Schedule save for all tables — migrations may have touched any of them
      for (const table of DRIVE_TABLES) scheduleSave(table);
      return toRun.length;
    },

    get _store() { return inner._store; },

    async forceSave() {
      for (const table of Object.keys(saveTimers)) {
        clearTimeout(saveTimers[table]);
        delete saveTimers[table];
      }
      const tablesToSave = [...dirtyTables];
      dirtyTables.clear();
      if (tablesToSave.length > 0) {
        syncStart();
        let _err = false;
        const flushed = [];
        try {
          // flushTable rethrows on failure: settle per table so one failure
          // doesn't skip the rest. Failed tables are re-scheduled for the
          // debounced retry instead of being silently dropped from dirtyTables.
          const results = await Promise.all(tablesToSave.map(t =>
            flushTable(t, 0, true).then(
              () => ({ t, ok: true }),
              (e) => ({ t, ok: false, err: e }),
            ),
          ));
          for (const r of results) {
            if (r.ok) flushed.push(r.t);
            else { _err = true; scheduleSave(r.t); }
          }
        } finally { syncEnd(_err); }
        // Notify listeners (e.g. calendar sync) for tables that actually
        // flushed. The debounced path does this per table — forceSave must
        // too, otherwise a tab-hide save uploads to Drive but the calendar
        // event is never created.
        if (adapter._onTableFlushed) {
          for (const t of flushed) {
            try { adapter._onTableFlushed(t); } catch (_) {}
          }
        }
      }
    },

    /**
     * Upload dirty tables now instead of waiting for the debounce timer.
     * Rethrows the first failure so callers can gate an operation on its
     * writes actually reaching Drive (e.g. the leave flow forces the
     * converted tables up before flipping 'left' in group.json — a hard
     * crash between the flip and the debounced flush would otherwise lose
     * the kept copies). Tables that failed stay dirty and keep their
     * debounced retry. Notifies _onTableFlushed for uploaded tables so the
     * calendar sync runs, like the debounced path.
     */
    async flushTables(tables) {
      const targets = tables ? tables.filter(t => dirtyTables.has(t)) : [...dirtyTables];
      const flushed = [];
      for (const t of targets) {
        if (saveTimers[t]) { clearTimeout(saveTimers[t]); delete saveTimers[t]; }
        try {
          await flushTable(t);
          dirtyTables.delete(t); // only clear dirty after successful flush
          flushed.push(t);
        } catch (e) {
          scheduleSave(t); // keep the debounced retry alive for the rest
          throw e;
        }
      }
      if (adapter._onTableFlushed) {
        for (const t of flushed) {
          try { adapter._onTableFlushed(t); } catch (_) {}
        }
      }
    },

    get connected() { return true; },
    get isFreshInstall() { return isFreshInstall; },
    get calendarScopeGranted() { return _calendarScopeGranted; },
    get driveFolderId() { return folderId; },
    get driveFileMeta() { return { ...fileMeta }; },

    /** Real stored byte total of the personal Drive folder (from file listings). */
    get drivePersonalBytes() {
      return Object.values(fileMeta).reduce((n, m) => n + (Number(m?.size) || 0), 0);
    },

    /** Expose token getter for sharing module. */
    getToken,
    /**
     * List item attachments — upload a user-picked file to the item's own
     * subfolder <app folder>/attachments/<folderKey>/ and return the
     * record stored on the item. folderKey is the shared_id for a shared
     * item, the local id otherwise (see findItemAttachmentsFolder).
     * Files past the 5 MB multipart cap use the resumable endpoint.
     * The dedupe scope is one item: a name used on another item never
     * forces a (1) suffix here, and an item's folder holds a handful of
     * files, so the 100-file listing cap never blinds the dedupe.
     * existingItemNames covers files uploaded before per-item folders
     * (they live in the flat folder, not the item's) and any name the
     * folder listing missed. opts: { onProgress (0..1 fraction),
     * signal (AbortSignal), itemId (folder key), existingItemNames }.
     */
    async uploadAttachment(file, { onProgress = null, signal = null, itemId = null, existingItemNames = [], uploadedBy = null } = {}) {
      if (!file) throw new Error('No file');
      const tok = await getToken();
      if (!tok) throw new Error('No valid token — please sign in again');
      if (!attachmentsFolderId) attachmentsFolderId = await findOrCreateAttachmentsFolder(tok, folderId);
      attachmentsFolderMissing = false; // the parent now exists
      // Per-item folder (cached); without an item key the upload lands in
      // the flat folder, as before.
      let targetFolderId = attachmentsFolderId;
      if (itemId) {
        targetFolderId = itemAttachmentsFolderIds.get(itemId);
        if (!targetFolderId) {
          targetFolderId = await findOrCreateItemAttachmentsFolder(tok, itemId, attachmentsFolderId);
          itemAttachmentsFolderIds.set(itemId, targetFolderId);
          missingItemAttachmentsFolders.delete(itemId); // the folder now exists
        }
      }
      // listFolderFiles caps at 100 — past that a duplicate name is
      // cosmetic only (records key on drive_file_id, never on name).
      const existing = await listFolderFiles(tok, targetFolderId).catch(() => []);
      let claimed = claimedAttachmentNames.get(targetFolderId);
      if (!claimed) { claimed = new Set(); claimedAttachmentNames.set(targetFolderId, claimed); }
      const name = claimAttachmentName(file.name, [...existing.map(f => f.name), ...existingItemNames], claimed);
      try {
        const opts = { onProgress, signal, uploadedBy };
        if (file.size > ATTACHMENT_MULTIPART_MAX_BYTES) {
          return uploadAttachmentFileResumable(tok, targetFolderId, file, name, opts);
        }
        return uploadAttachmentFile(tok, targetFolderId, file, name, opts);
      } finally {
        // Released either way: on success the file is in the folder, so
        // the next listing sees it; on failure nothing is there to hold.
        claimed.delete(name);
      }
    },

    /**
     * Trash one item's attachments folder (one call — trashing a folder
     * trashes everything inside it, including orphans from cancelled
     * uploads). Best-effort: false when there is no folder or the trash
     * fails; never throws. The recorded files themselves are trashed
     * individually by the caller, so legacy flat-folder files are covered
     * too — this call only cleans the folder and its orphans.
     * Reference check (v2.32.138): every file in the folder that another
     * item still references is spared, and the folder itself is trashed
     * only when nothing referenced remains inside it — otherwise the
     * folder trash would defeat the caller's reference check.
     * referencedIds is the Set of drive_file_ids to spare. The listing
     * caps at 100 files, so a referenced file past that is invisible here.
     */
    async trashItemAttachmentsFolder(itemId, referencedIds = new Set()) {
      try {
        if (!itemId) return false;
        const tok = await getToken();
        if (!tok) return false;
        // Find-only: never create the parent folder just to look for a child.
        // A known-absent parent or per-item folder is not re-searched: the
        // miss is cached per session (see the declarations above), so a
        // batch delete over folder-less items costs one search per key.
        if (!attachmentsFolderId) {
          if (attachmentsFolderMissing) return false;
          attachmentsFolderId = await findAttachmentsFolder(tok, folderId);
          if (!attachmentsFolderId) { attachmentsFolderMissing = true; return false; }
        }
        let itemFolderId = itemAttachmentsFolderIds.get(itemId);
        if (!itemFolderId) {
          if (missingItemAttachmentsFolders.has(itemId)) return false;
          itemFolderId = await findItemAttachmentsFolder(tok, itemId, attachmentsFolderId);
          if (!itemFolderId) { missingItemAttachmentsFolders.add(itemId); return false; }
        }
        itemAttachmentsFolderIds.delete(itemId);
        claimedAttachmentNames.delete(itemFolderId);
        const { trashFileIds, trashFolder } = folderTrashPlan(await listFolderFiles(tok, itemFolderId).catch(() => []), referencedIds);
        for (const fid of trashFileIds) {
          try { await trashDriveFile(tok, fid); } catch {}
        }
        if (!trashFolder) return false;
        const trashed = await trashDriveFile(tok, itemFolderId);
        if (trashed) missingItemAttachmentsFolders.add(itemId);
        return trashed;
      } catch { return false; }
    },
    /** Trash an attachment file from Drive. Best-effort, returns false on failure. */
    async trashAttachmentFile(driveFileId) {
      const tok = await getToken();
      if (!tok || !driveFileId) return false;
      return trashDriveFile(tok, driveFileId);
    },
    /** Read-only mode control — main.js drives it from auth state. */
    setReadOnly(v) { readOnlyMode = !!v; },
    get readOnly() { return readOnlyMode; },
    /** Register the auth-state listener: cb(true) = token alive, cb(false) = token dead. */
    onAuthStateChange(cb) { authStateCb = cb; },
    /** Prompted re-auth for the read-only banner's Sign-in button. */
    reauth() { return proactiveReauth(); },
    /** Sync-bar controls for the sharing adapter's debounced uploads. */
    syncStart,
    syncEnd,
    notifySharingState: () => updateSyncBarState(),
    setSharingAdapter(sharing) { _sharingAdapter = sharing; },

    /** Force a prompted re-auth that includes the Calendar scope.
     *  Requests only calendar.app.created incrementally;
     *  include_granted_scopes preserves the existing Drive grant.
     *  No prompt:'consent' — Google shows consent for the new scope only. */
    async requestCalendarScope() {
      _cachedToken = null;
      _cachedClientId = null;
      _tokenExpiry = 0;
      try { sessionStorage.removeItem(_tokenKey(clientId)); } catch {}
      return new Promise((resolve, reject) => {
        if (typeof google === 'undefined' || !google.accounts) {
          reject(new Error('google_not_loaded'));
          return;
        }
        const client = google.accounts.oauth2.initTokenClient({
          client_id: clientId,
          scope: CALENDAR_SCOPE,
          include_granted_scopes: true,
          callback: (resp) => {
            if (resp.error) {
              reject(new Error(resp.error));
            } else {
              const granted = resp.scope || '';
              console.log('[DeLaClaw] requestCalendarScope granted scopes:', granted);
              console.log('[DeLaClaw] calendar.app.created present:', granted.includes(CALENDAR_SCOPE));
              _calendarScopeGranted = granted.includes(CALENDAR_SCOPE);
              _cachedToken = resp.access_token;
              _cachedClientId = clientId;
              _tokenExpiry = Date.now() + (resp.expires_in || 3600) * 1000;
              _persistToken(_cachedToken, _tokenExpiry, clientId, granted);
              noteTokenAlive();
              resolve(resp.access_token);
            }
          },
          error_callback: (err) => {
            reject(new Error(err.type || 'auth_error'));
          },
        });
        client.requestAccessToken();
      });
    },

    /** Open Google Picker to select files inside a shared folder.
     *  Used for drive.file scope: Picker grants per-file access. */
    async openSharedFolderPicker(folderId) {
      await ensurePickerApi();
      const tok = await getToken();
      const appId = clientId.split('-')[0];

      return new Promise((resolve) => {
        // Primary view: contents of the shared folder
        const folderView = new google.picker.DocsView()
          .setParent(folderId)
          .setIncludeFolders(false)
          .setMode(google.picker.DocsViewMode.LIST);

        // Fallback view: "Shared with me" (in case setParent fails)
        const sharedView = new google.picker.DocsView()
          .setOwnedByMe(false)
          .setIncludeFolders(true)
          .setSelectFolderEnabled(true);

        const picker = new google.picker.PickerBuilder()
          .enableFeature(google.picker.Feature.MULTISELECT_ENABLED)
          .addView(folderView)
          .addView(sharedView)
          .setOAuthToken(tok)
          .setAppId(appId)
          .setCallback((data) => {
            if (data.action === google.picker.Action.PICKED) {
              resolve(data.docs.map(d => ({
                id: d[google.picker.Document.ID],
                name: d[google.picker.Document.NAME],
                mimeType: d[google.picker.Document.MIME_TYPE],
              })));
            } else if (data.action === google.picker.Action.CANCEL) {
              resolve(null);
            }
          })
          .build();

        picker.setVisible(true);
      });
    },

    // Callback for external change notification
    _onExternalChange: null,

    // Callback after a table flush (e.g. calendar sync)
    _onTableFlushed: null,

    startPolling,
    stopPolling,
    /** Trigger an immediate poll for external changes (e.g. on tab foreground). */
    pollNow() { pollForChanges().catch(() => {}); },

    destroy() {
      authStateCb = null;
      stopPolling();
      for (const t of Object.keys(saveTimers)) clearTimeout(saveTimers[t]);
      if (_reauthVisibilityHandler) {
        document.removeEventListener('visibilitychange', _reauthVisibilityHandler);
        window.removeEventListener('focus', _reauthVisibilityHandler);
        _reauthVisibilityHandler = null;
      }
      clearDriveTokenCache(clientId);
    },

    /**
     * Permanently delete the user's personal DeLaClaw Drive folder and every
     * file inside it. Unlike trashing, this cannot be undone.
     * Returns { ok: true } on success or { ok: false, error: string } — the
     * caller aborts the account deletion on failure.
     */
    async deletePersonalData() {
      try {
        const tok = await getToken();
        if (!tok) return { ok: false, error: 'No valid token — please sign in again' };

        // List every file in the personal folder, then permanently delete
        // each one before deleting the folder itself.
        let pageToken = null;
        const childIds = [];
        do {
          const url = new URL('https://www.googleapis.com/drive/v3/files');
          url.searchParams.set('q', `'${folderId}' in parents and trashed = false`);
          url.searchParams.set('fields', 'files(id),nextPageToken');
          url.searchParams.set('pageSize', '100');
          if (pageToken) url.searchParams.set('pageToken', pageToken);
          const listRes = await fetch(url, { headers: { 'Authorization': `Bearer ${tok}` } });
          if (!listRes.ok) return { ok: false, error: `Could not list personal files (HTTP ${listRes.status})` };
          const data = await listRes.json();
          for (const f of data.files || []) childIds.push(f.id);
          pageToken = data.nextPageToken;
        } while (pageToken);

        for (const id of childIds) {
          const delRes = await fetch(`https://www.googleapis.com/drive/v3/files/${id}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${tok}` },
          });
          if (!delRes.ok) return { ok: false, error: `Could not permanently delete a personal file (HTTP ${delRes.status})` };
        }

        const folderRes = await fetch(`https://www.googleapis.com/drive/v3/files/${folderId}`, {
          method: 'DELETE',
          headers: { 'Authorization': `Bearer ${tok}` },
        });
        if (!folderRes.ok) return { ok: false, error: `Could not permanently delete the personal folder (HTTP ${folderRes.status})` };
        return { ok: true };
      } catch (e) {
        return { ok: false, error: e.message || 'Unexpected error' };
      }
    },

    /**
     * Revoke the OAuth token. Best effort — runs last, after the data is
     * gone, so a revoke failure never blocks the wipe.
     */
    async revokeToken() {
      try {
        const tok = await getToken();
        if (tok) await fetch(`https://oauth2.googleapis.com/revoke?token=${tok}`, { method: 'POST' });
      } catch { /* best effort */ }
      clearDriveTokenCache(clientId);
    },
  };

  // The just-loaded state is the latest online version — snapshot it
  // into the offline cache before declaring ready.
  snapshotAllToCache();

  startPolling();

  // Show the sync bar from connect: it was created lazily on the first
  // sync event, so a fresh load with no mutations showed no bar at all
  // until the first change (it only appeared once something went dirty).
  updateSyncBarState();

  emit('ready');
  return adapter;
}
