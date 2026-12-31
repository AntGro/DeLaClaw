// ===================================================================
// DRIVE SHARING ADAPTER — implements SharingInterface for Google Drive
// ===================================================================

import { deepEqual } from './utils.js';
import { driveFolderNames, currentHostname } from './drive-folders.js';
import { encodeInviteEnvelope } from './sharing-envelope.js';
import {
  createIntentState,
  markCreated,
  markDeleted,
  discardIntent,
  unionItems,
  reconcileItems,
  reconcileMembers,
  mergeMemberLists,
  captureIntents,
  acknowledgeIntents,
} from './sharing-file-reconcile.js';
import { t } from './i18n.js';
import { createMutationQueue } from './sharing-mutation-queue.js';
import { SHARING_FILE_KEYS, SHARING_ITEM_TYPES, isGroupAvatarDataUrl, groupAvatarNeedsDownscale } from './sharing-interface.js';
import {
  createGroupMessaging, ensureMessageState, sanitizeMessages, sanitizeCursors,
  pruneMessages, MESSAGE_FILES, CURSORS_FILE,
} from './group-messages.js';
import {
  createGroupGames, ensureGameState, installGameFile,
  emptyGameFile, joinedPairOf, isFreshReset,
  GAME_FILES, GAME_FILE_KEYS, GAME_NAMES,
} from './group-games.js';
//
// See sharing-interface.js for the abstract contract this implements.
//
// JOINING: link join only (drive.file scope). No auto-discovery, no
// trusted-contacts allowlist, and the full drive scope is never
// requested.
//      A creates group → A invites B by email (shares folder) →
//      A sends B invite code → B pastes code →
//      Google Picker opens → B selects the shared files →
//      Picker grants drive.file access → B saves the file IDs in the
//      groups table → done.
//
// Scenarios (A=Alice, B=Bob, C=Carol, D=Dave):
//
//   S1: A(file) creates group, invites B(file) via link
//       A creates folder+files (app owns → drive.file OK)
//       A shares folder with B (app owns → OK)
//       A copies invite code → sends to B
//       B pastes invite code → Picker → selects files → joined
//
//   S2: B leaves a joined group
//       B removes the groups-table row → polling stops
//       Drive permissions untouched (B still has user-level access
//       but DeLaClaw no longer loads it)
//
// Folder structure (inside the user's Google Drive).
// Production names shown; dev/preview builds use the DeLaClawDev* variants
// (see js/drive-folders.js):
//
//   My Drive/
//   ├── DeLaClaw/                          ← personal data (existing)
//   │   └── groups.json                    ← joined pointers + created-group names (a personal table)
//   └── DeLaClaw-Shared/                   ← shared root (one per user)
//       └── DeLaClaw-Shared-{groupId}/     ← per-group subfolder
//           ├── group.json                 ← metadata + member list
//           ├── todos.json                 ← shared todos
//           ├── habits.json                ← shared habits
//           ├── lists.json                 ← shared list items
//           └── events.json                ← shared calendar events
//
// Identity:
//   User email comes from the Drive About API (no extra OAuth scope needed).
//
// Scope:
//   drive.file — app-created files + Picker-granted access for joining.
//
// Trust model:
//   Link join: explicit user consent (clicking a link + using Picker).
//
// ===================================================================

// `DeLaClaw-Shared/` on production, `DeLaClawDev-Shared/` everywhere else
// (see js/drive-folders.js). Group subfolders always live under the shared root.
const { sharedRoot: SHARED_ROOT_NAME, groupPrefix: GROUP_PREFIX } =
  driveFolderNames(currentHostname());
const POLL_MS          = 15_000;      // 15s — faster than personal (30s)
const MAX_RETRIES      = 2;
const ITEM_TYPES       = SHARING_FILE_KEYS; // one enumeration, in sharing-interface.js
const EXTRA_COUNT      = 10;
const EXTRA_FILES      = Array.from({ length: EXTRA_COUNT }, (_, i) => `extra_${i + 1}`);
// Named files beyond the item types. Created empty at group creation,
// exactly like the extra_* files, and part of the required set so every
// member's grant covers them from day one. messages.json is the group
// conversation now (js/group-messages.js, with extra_1.json claimed for
// its read cursors); games.json is still a reserved placeholder no
// sync logic reads or writes — the group games claimed extra_2/3/4
// instead, one file per game (js/group-games.js).
const RESERVED_FILES   = ['messages', 'games'];
// The complete file set a group folder must contain. Joining is gated on ALL of
// these: the pending → 'joined' flip only happens when the joiner has access to
// every file, so a partial grant (e.g. group.json alone) can never half-join.
const REQUIRED_GROUP_FILES = ['group', ...ITEM_TYPES, ...EXTRA_FILES, ...RESERVED_FILES];
// group.json is written LAST during createGroup: its presence marks creation as
// complete. The created row in the groups table is only written afterwards,
// so a row always points at a fully created group.

// ── Drive API helpers (self-contained, no drive.js dependency) ──

async function driveGet(token, url) {
  const res = await fetch(url, {
    headers: { 'Authorization': `Bearer ${token}` },
  });
  if (!res.ok) {
    const err = new Error(`Drive GET ${res.status}`);
    err.code = res.status;
    // Surface the Drive error reason (e.g. rateLimitExceeded vs
    // insufficientPermissions): per the Drive docs the reason field is what
    // distinguishes a usage-limit 403 from a privilege 403 — the status
    // code alone cannot. Non-JSON bodies keep today's shape.
    try {
      const reason = (await res.json())?.error?.errors?.[0]?.reason;
      if (reason) err.reason = reason;
    } catch {}
    throw err;
  }
  return res;
}

async function driveAboutUser(token) {
  const res = await driveGet(token,
    'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,display_name,photoLink)');
  const { user } = await res.json();
  return { email: user.emailAddress, name: user.display_name || '', photo: user.photoLink || '' };
}

async function driveFindFolder(token, name, parentId) {
  let q = `name='${name}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  if (parentId) q += ` and '${parentId}' in parents`;
  const res = await driveGet(token,
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=1`);
  const { files } = await res.json();
  return files?.[0] ?? null;
}

async function driveCreateFolder(token, name, parentId) {
  const meta = { name, mimeType: 'application/vnd.google-apps.folder' };
  if (parentId) meta.parents = [parentId];
  const res = await fetch('https://www.googleapis.com/drive/v3/files?fields=id,name', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(meta),
  });
  if (!res.ok) throw new Error(`Drive createFolder ${res.status}`);
  return res.json();
}

async function driveFindOrCreateFolder(token, name, parentId) {
  return await driveFindFolder(token, name, parentId) ?? await driveCreateFolder(token, name, parentId);
}

async function driveListChildren(token, folderId, mime) {
  let q = `'${folderId}' in parents and trashed=false`;
  if (mime) q += ` and mimeType='${mime}'`;
  const res = await driveGet(token,
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime)&pageSize=200&orderBy=name`);
  const { files } = await res.json();
  return files || [];
}

/**
 * Find a file by name inside a folder.
 * Works for both owned and shared-with-me files.
 */
async function driveFindFile(token, folderId, fileName) {
  const q = `name='${fileName}' and '${folderId}' in parents and trashed=false`;
  const res = await driveGet(token,
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,size,modifiedTime,md5Checksum)&pageSize=1`);
  const { files } = await res.json();
  return files?.[0] ?? null;
}

async function driveDownload(token, fileId) {
  const res = await driveGet(token,
    `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`);
  return { data: await res.json(), etag: res.headers.get('ETag') };
}

/**
 * Wrap a file-download failure with file context, preserving the Drive
 * status code so callers can distinguish access loss (403/404) from
 * transient failures.
 */
function downloadError(what, err) {
  const e = new Error(`sharing: failed to download ${what}: ${err?.message || err}`);
  if (err?.code != null) e.code = err.code;
  else if (err?.status != null) e.code = err.status;
  if (err?.reason != null) e.reason = err.reason;
  return e;
}

// Drive 403 reasons that mean "throttled / quota", not "access lost".
// The status code alone cannot tell them apart — the reason field is the
// signal (https://developers.google.com/workspace/drive/api/guides/handle-errors#403-errors).
const DRIVE_RATE_LIMIT_REASONS = new Set([
  'rateLimitExceeded',
  'userRateLimitExceeded',
  'dailyLimitExceeded',
  'quotaExceeded',
  'sharingRateLimitExceeded',
]);

/** True when a Drive error is a throttle/quota 403 — transient, never an access-loss signal. */
function isDriveRateLimited(err) {
  return !!err && DRIVE_RATE_LIMIT_REASONS.has(err.reason);
}

// 403 reasons that positively identify lost access (the folder permission was
// revoked). Anything else fails open: an unknown or missing reason is treated
// as transient and retried, rather than risk purging a group on a signal we
// cannot read.
const DRIVE_ACCESS_LOSS_REASONS = new Set([
  'insufficientPermissions',
  'forbidden',
]);

/** True when a Drive error proves the group folder is unreachable for good:
 *  the member was removed or the group was deleted. A 404 is always access
 *  loss (Drive never throttles via 404); a 403 counts only with a known
 *  access-loss reason — rate-limit reasons and unknown/missing reasons are
 *  transient and retried on the next cycle. */
function isDefiniteAccessLoss(err) {
  const code = err?.code ?? err?.status;
  if (code === 404) return true;
  if (code === 403) {
    if (isDriveRateLimited(err)) return false;
    return DRIVE_ACCESS_LOSS_REASONS.has(err?.reason);
  }
  return false;
}

async function driveUpload(token, folderId, fileId, fileName, data, etag) {
  const json = JSON.stringify(data, null, 2);
  const boundary = '---dlc-sharing';
  const meta = { name: fileName, mimeType: 'application/json' };
  if (!fileId) meta.parents = [folderId];

  const body = [
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}`,
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${json}`,
    `--${boundary}--`,
  ].join('\r\n');

  const url = fileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=multipart&fields=id,modifiedTime,md5Checksum`
    : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime,md5Checksum`;
  const headers = {
    'Authorization': `Bearer ${token}`,
    'Content-Type': `multipart/related; boundary=${boundary}`,
  };
  if (etag) headers['If-Match'] = etag;

  const res = await fetch(url, { method: fileId ? 'PATCH' : 'POST', headers, body });
  if (res.status === 412) throw Object.assign(new Error('ETag conflict'), { code: 412 });
  if (!res.ok) throw new Error(`Drive upload ${res.status}: ${await res.text()}`);

  const result = await res.json();
  // Exact stored byte length of the uploaded payload
  const size = new TextEncoder().encode(json).length;
  return { id: result.id, etag: res.headers.get('ETag'), modifiedTime: result.modifiedTime, size, md5Checksum: result.md5Checksum };
}

async function driveFileMeta(token, fileId) {
  const res = await driveGet(token,
    `https://www.googleapis.com/drive/v3/files/${fileId}?fields=modifiedTime,size,md5Checksum`);
  return res.json();
}

/**
 * Download a file together with the version it was seen at. The metadata
 * is read BEFORE the content, never after: a write landing between the
 * two then leaves the recorded modifiedTime older than the content, so
 * the next poll downloads once more — the reverse order could record a
 * version newer than the content held and skip that change for good.
 */
async function driveDownloadWithMeta(token, fileId) {
  const meta = await driveFileMeta(token, fileId);
  const { data, etag } = await driveDownload(token, fileId);
  return { data, etag, modifiedTime: meta.modifiedTime, size: Number(meta.size || 0), md5Checksum: meta.md5Checksum };
}

/**
 * Record a downloaded file version as seen. Called after every successful
 * poll download, changed content or not: stamping only on a change left an
 * identical rewrite (or, for a joined group loaded without versions, every
 * file) newer than the record for ever, so the 15s poll redownloaded it on
 * every tick.
 */
function recordSeenVersion(meta, etag, fileMeta) {
  meta.etag = etag;
  meta.modifiedTime = fileMeta.modifiedTime;
  meta.size = Number(fileMeta.size || 0);
  meta.md5Checksum = fileMeta.md5Checksum;
}

/**
 * Whether Drive holds content this tab has not seen. The checksum
 * decides when both sides have one, never the timestamp alone: two
 * members flushing one file inside the same modifiedTime tick — two
 * read cursors landing together is the ordinary case — leave the
 * second write at a time a strict `>` has already recorded, so a
 * timestamp-only poll skips it for good and the tabs diverge in
 * silence (the live seen-by that named one reader of two, Dec 2026).
 * modifiedTime stays the fallback for a version with no checksum.
 */
function driveFileChanged(fileMeta, meta) {
  if (fileMeta?.md5Checksum && meta?.md5Checksum) return fileMeta.md5Checksum !== meta.md5Checksum;
  return (fileMeta?.modifiedTime || '') > (meta?.modifiedTime || '');
}

/** Move a file or folder to Drive trash (recoverable for ~30 days). */
async function driveTrashFile(token, fileId) {
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, {
    method: 'PATCH',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ trashed: true }),
  });
  if (!res.ok) {
    const err = new Error(`Drive trash ${res.status}: ${await res.text()}`);
    err.code = res.status;
    throw err;
  }
}

async function driveShareWithUser(token, fileId, email, role = 'writer') {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}/permissions?sendNotificationEmail=false&fields=id,emailAddress,role,type`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'user', role, emailAddress: email }),
    });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `Share failed: ${res.status}`);
  }
  return res.json();
}

async function driveListPermissions(token, fileId) {
  const res = await driveGet(token,
    `https://www.googleapis.com/drive/v3/files/${fileId}/permissions?fields=permissions(id,emailAddress,role,type)`);
  const { permissions } = await res.json();
  return permissions || [];
}

// ── Group ACL helpers ──

/**
 * Ordered Drive ids whose permission lists can reveal the group's
 * member emails: group.json first — under the drive.file scope a
 * joined member's app cannot see the group FOLDER through the API
 * (the creator's app created it; members picked the group's FILES in
 * the join picker, never the folder), while group.json was picked by
 * every member and its ACL carries the same emails, inherited from
 * the folder share. The folder is the fallback (the creator's app
 * can always see it).
 */
function groupAclFileIds(e) {
  const ids = [];
  if (e?.gMeta?.fileId) ids.push(e.gMeta.fileId);
  if (e?.folderId && e.folderId !== e?.gMeta?.fileId) ids.push(e.folderId);
  return ids;
}

/**
 * List the permissions that reveal the group's member emails, trying
 * group.json then the group folder (see groupAclFileIds). Throws a
 * named error when neither is reachable, so grant/revoke failures
 * blame the group ACL instead of surfacing a raw folder 404.
 */
async function driveListGroupAcl(tok, e) {
  let lastErr = null;
  for (const id of groupAclFileIds(e)) {
    try { return await driveListPermissions(tok, id); }
    catch (err) { lastErr = err; }
  }
  const err = new Error('group ACL not reachable: group.json and the group folder both failed');
  if (lastErr) { err.code = lastErr.code; err.reason = lastErr.reason; }
  throw err;
}
// ── End group ACL helpers ──

async function driveRemovePermission(token, fileId, permissionId) {
  await fetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}/permissions/${permissionId}`,
    { method: 'DELETE', headers: { 'Authorization': `Bearer ${token}` } });
}

// Pure: the permission ids to remove from a file so that the given emails
// lose access. Only permissions carrying a listed email match — anyone
// else's access (e.g. someone the owner shared with outside the group)
// is left alone.
function revocablePermissionIds(filePerms, emails) {
  if (!Array.isArray(filePerms) || !emails || emails.size === 0) return [];
  const ids = [];
  for (const p of filePerms) {
    if (p && p.id && p.emailAddress && emails.has(p.emailAddress)) ids.push(p.id);
  }
  return ids;
}

// Join-backfill (v2.32.131): the distinct Drive file ids of MY attachments
// in a group's list-item payloads — the files the grant sweep must share.
// Pure: items is the group's lists typeData, myId is my member id for the group.
function ownAttachmentFileIds(items, myId) {
  const ids = new Set();
  if (!myId || !Array.isArray(items)) return [];
  for (const item of items) {
    // Shared TODOs and list items carry attachments in the payload;
    // shared habits carry them top-level (v2.32.193).
    const atts = item?.payload?.attachments ?? item?.attachments;
    if (!Array.isArray(atts)) continue;
    for (const a of atts) {
      if (a && a.drive_file_id && a.uploaded_by === myId) ids.add(a.drive_file_id);
    }
  }
  return [...ids];
}

// Pure: the member_ids of every joined member except me, from a group
// roster. The roster carries member_id (never id) — reading .id yields
// undefined and the revoke/sweep then matches nobody (006c30f review).
function otherJoinedMemberIds(members, myId) {
  return (members || [])
    .filter(m => m && m.status === 'joined' && m.member_id && m.member_id !== myId)
    .map(m => m.member_id);
}

// Pure: the display name of a member id in a roster — display_name, else
// invited_label, else '' (the sweep toast falls back to the count then).
function memberDisplayNameFromRoster(members, id) {
  const m = (members || []).find(m => m && m.member_id === id);
  return m ? (m.display_name || m.invited_label || '') : '';
}

// ── Merge ───────────────────────────────────────────────────────
// Item merging lives in sharing-file-reconcile.js (backend-agnostic):
// unionItems for remote-vs-remote snapshots, reconcileItems for
// intent-aware local-vs-remote reconciliation.

function _itemsChangedDrive(oldArr, newArr) {
  if (oldArr.length !== newArr.length) return true;
  const oldById = new Map(oldArr.map(it => [it.id, it]));
  for (const n of newArr) {
    const o = oldById.get(n.id);
    if (!o) return true;
    if (!deepEqual(o, n)) return true;
  }
  return false;
}

// ── Migration: items.json → per-type files ──────────────────────

/**
 * If a legacy items.json exists, split its contents into per-type files
 * and trash items.json. Idempotent.
 */
async function migrateItemsJson(tok, folderId, entry) {
  const legacyFile = await driveFindFile(tok, folderId, 'items.json');
  if (!legacyFile) return;

  try {
    const { data } = await driveDownload(tok, legacyFile.id);
    const items = Array.isArray(data) ? data : [];

    if (items.length > 0) {
      for (const type of ITEM_TYPES) {
        const itemType = type === 'lists' ? 'list_item' : type.slice(0, -1);
        const typedItems = items.filter(i => i.item_type === itemType);
        if (typedItems.length > 0) {
          entry.typeData[type] = unionItems(entry.typeData[type] || [], typedItems);
        }
      }
      // Save migrated data to per-type files
      for (const type of ITEM_TYPES) {
        if (entry.typeData[type]?.length) {
          const fileName = `${type}.json`;
          const meta = entry.typeMeta[type] || {};
          if (!meta.fileId) {
            const existing = await driveFindFile(tok, folderId, fileName);
            if (existing) { meta.fileId = existing.id; meta.size = Number(existing.size || 0); }
          }
          const r = await driveUpload(tok, folderId, meta.fileId, fileName, entry.typeData[type]);
          entry.typeMeta[type] = { fileId: r.id, etag: r.etag, modifiedTime: r.modifiedTime, size: r.size, md5Checksum: r.md5Checksum };
        }
      }
    }

    // Trash legacy file
    await driveTrashFile(tok, legacyFile.id);
    console.log(`sharing: migrated items.json → per-type files for folder ${folderId}`);
  } catch (err) {
    console.warn('sharing: items.json migration error:', err);
  }
}

// ── Public API ──────────────────────────────────────────────────

/**
 * Create a Drive sharing manager.
 *
 * @param {() => Promise<string>} getToken  — returns a valid Google access token
 * @param {string} appId  — Google Cloud project number (numeric prefix of client ID)
 * @returns {DriveSharingManager}
 */
/**
 * @param {() => Promise<string>} getToken
 * @param {string} personalFolderId
 * @param {Object} [capabilities]  — backend-specific hooks so the UI never
 *   reaches past state.sharing. Adapters supply their own
 *   implementations (or omit the ones that don't apply).
 * @param {(folderId: string) => Promise<Array|null>} [capabilities.openJoinPicker]
 * @param {Object} [db] — db proxy (js/db.js). Group rows live in the
 *   groups personal table; the adapter reads/writes them through db so
 *   persistence and cross-device polling come from the Drive adapter
 *   instead of bespoke file code.
 */
export function createDriveSharing(getToken, personalFolderId, capabilities = {}, db = null, opts = {}) {
  const onSyncActivity = opts.onSyncActivity;
  // Optional DOM-backed image shrinker for the legacy group-avatar
  // migration (injected by sharing.js; absent in tests/offline use —
  // the migration then simply never runs).
  const downscaleGroupAvatar = opts.downscaleGroupAvatar;
  let _user   = null;            // { email, name, photo }
  let _rootId  = null;           // DeLaClaw-Shared folder id (own)
  const _groups = new Map();     // groupId → GroupEntry

  let _loaded = false;           // true after loadAll() completes
  let _pollTimer = null;
  let _pollRunning = false;     // single-flight guard for poll()
  let _listeners = [];

  // GroupEntry shape:
  // {
  //   folderId: string,
  //   group: { id, name, created_by, members, created_at },
  //   typeData: { todos: [], habits: [], lists: [] },
  //   typeMeta: { todos: { fileId, etag, modifiedTime }, ... },
  //   typeIntents: { todos: { createdIds, deletedIds }, ... }, // in-memory sync intents
  //   gMeta: { fileId, etag, modifiedTime },
  //   joinedViaLink: boolean,   // true if joined via invite code
  // }

  // ── Groups table (joined + created) ──
  // Rows live in the groups personal table (the row id is the group id), seeded into
  // memory by the Drive adapter at connect. _groupRows is a read cache,
  // refreshed from the table after every mutation and at each poll.
  // Joined rows (kind 'joined') are pointers to another user's shared folder:
  //   { id, kind: 'joined', folder_id, name, file_ids: { group, todos, habits, lists, extra_1..extra_10, messages, games }, member_id, joined_at, updated_at }
  // Created rows (kind 'created') record groups this user created: the group
  // itself is discovered by scanning Drive, the row only stores { id,
  // kind: 'created', name, created_at, updatedAt } so skipped/deleted notices
  // can name it even when its Drive folder is unreachable.
  let _groupRows = [];

  /** Rows for groups joined via invite code (kind !== 'created'). */
  const _joinedRows = () => _groupRows.filter(r => r.kind !== 'created');

  /** Name stored in the groups table for a groupId (joined pointer or created
   *  record), or null. Names groups whose Drive folder is unreachable. */
  const _storedGroupName = (groupId) =>
    _groupRows.find(r => r.id === groupId)?.name || null;

  // Groups whose load failed transiently in the current loadAll() run
  // (a required file failed to download without a definite access loss).
  // groupId → { name }. Rebuilt on every loadAll; the Sharing pane renders
  // them with a "skipped" chip. A group that loads fine never lands here.
  const _skippedGroups = new Map();

  // ── Internals ──

  function emit(event, detail) {
    for (const fn of _listeners) {
      try { fn(event, detail); } catch (e) { console.error('sharing listener error:', e); }
    }
  }

  async function token() { return getToken(); }

  async function ensureUser() {
    if (!_user) _user = await driveAboutUser(await token());
    return _user;
  }

  async function ensureRoot() {
    if (_rootId) return _rootId;
    const tok = await token();
    const folder = await driveFindOrCreateFolder(tok, SHARED_ROOT_NAME, null);
    _rootId = folder.id;
    return _rootId;
  }

  function fallbackDisplayName(value, fallback = 'Member') {
    const v = String(value || '').trim();
    if (!v) return fallback;
    return v.includes('@') ? v.split('@')[0] : v;
  }

  async function sha256Hex(str) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(str)));
    return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
  }

  /** Canonical form of an email for identity purposes. Always lowercases;
   *  for Gmail the local part is normalized too: Google ignores dots and
   *  +tags, and googlemail.com is an alias of gmail.com. Other providers
   *  treat dots as significant, so their local parts are left untouched —
   *  stripping dots globally could merge two distinct mailboxes into one ID. */
  function normalizeEmail(email) {
    const lower = String(email || '').trim().toLowerCase();
    const at = lower.lastIndexOf('@');
    if (at === -1) return lower;
    let local = lower.slice(0, at);
    let domain = lower.slice(at + 1);
    if (domain === 'googlemail.com') domain = 'gmail.com';
    if (domain === 'gmail.com') {
      const plus = local.indexOf('+');
      if (plus !== -1) local = local.slice(0, plus);
      local = local.replace(/\./g, '');
    }
    return `${local}@${domain}`;
  }

  /** Member ID — deterministic per user: 16 hex chars of SHA-256 of the
   *  normalized email. Stable across invites, so a removed-then-reinvited
   *  member keeps the same ID. The raw email is never persisted
   *  in group.json. */
  async function memberIdFromEmail(email) {
    return (await sha256Hex(normalizeEmail(email))).slice(0, 16);
  }

  async function currentMemberId(groupId) {
    const member = await getCurrentMemberInternal(groupId);
    return member?.member_id || null;
  }

  async function normalizeMember(member = {}) {
    const member_id = member.member_id || null;
    const joined_at = member.joined_at ?? null;
    const role = member.role === 'owner' ? 'creator' : (member.role || 'member');
    const invited_label = member.invited_label ?? null;
    const display_name = fallbackDisplayName(
      member.display_name || invited_label || member_id,
    );
    return {
      member_id,
      role,
      status: member.status || (joined_at || role === 'creator' ? 'joined' : 'pending'),
      display_name,
      invited_label,
      invited_at: member.invited_at ?? null,
      joined_at,
      // Kept so a 'left' marker written by unjoinGroup survives normalization
      // until the creator's poll revokes the Drive permission and clears it.
      left_at: member.left_at ?? member.left_at ?? null,
      drive_permission_id: member.drive_permission_id || member.permissionId || null,
    };
  }

  async function normalizeGroup(group, folderId = '') {
    const rawMembers = Array.isArray(group?.members) ? group.members : [];
    const members = [];
    for (const m of rawMembers) members.push(await normalizeMember(m));
    const created_by = typeof group?.created_by === 'string'
      ? group.created_by
      : (group?.created_by?.member_id || members.find(m => m.role === 'creator' || m.role === 'owner')?.member_id || null);
    return {
      ...(group || {}),
      backendType: group?.backendType || 'googledrive',
      created_by,
      members,
    };
  }

  async function normalizeEntry(entry) {
    if (!entry?.group) return entry;
    const rawGroup = entry.group;
    entry.group = await normalizeGroup(rawGroup, entry.folderId);
    const memberIds = new Set(entry.group.members.map(m => m.member_id));
    const normalizeMemberRef = ref => (ref && memberIds.has(ref) ? ref : null);
    for (const type of ITEM_TYPES) {
      entry.typeData[type] = (entry.typeData[type] || []).map(item => ({
        ...item,
        assignees: (item.assignees || []).map(normalizeMemberRef).filter(Boolean),
        done_by: (item.done_by || []).map(normalizeMemberRef).filter(Boolean),
        created_by: normalizeMemberRef(item.created_by) || entry.group.created_by || null,
      }));
    }
    // The conversation as loaded: sanitized, in log order, pruned to
    // the retained limit (nothing is pending at load, so nothing is
    // protected). author_id is left exactly as written — the member
    // rewrite above is for item ownership, and a former member's
    // messages must never become the creator's.
    ensureMessageState(entry);
    entry.messages = pruneMessages(sanitizeMessages(entry.messages));
    entry.readCursors = sanitizeCursors(entry.readCursors);
    // The game files as loaded: classified against the roster just
    // normalized (the pair stamp reads it), frozen or stale records
    // installed exactly as classified — never repaired, never reset
    // here. A stale file's reset is the engine's self-heal, offered
    // by the load paths once the entry is published (noteLoaded).
    ensureGameState(entry);
    for (const game of GAME_NAMES) {
      installGameFile(entry, game, entry.gamesRaw?.[GAME_FILES[game]]);
    }
    delete entry.gamesRaw;
    // In-memory sync intents (createdIds/deletedIds) start empty on every
    // load: they only track mutations made by this tab since the load.
    // memberIntents covers the group.json roster; typeIntents covers item files.
    if (!entry.memberIntents) entry.memberIntents = createIntentState();
    if (!entry.typeIntents) entry.typeIntents = {};
    for (const type of ITEM_TYPES) {
      if (!entry.typeIntents[type]) entry.typeIntents[type] = createIntentState();
    }
    return entry;
  }

  /** Intent state for one group entry + item file; created lazily. */
  function intentStateFor(entry, type) {
    if (!entry.typeIntents) entry.typeIntents = {};
    if (!entry.typeIntents[type]) entry.typeIntents[type] = createIntentState();
    return entry.typeIntents[type];
  }

  // ── Optimistic-mutation rollback ──
  // Every mutating method stages in memory first (the onStaged point), then
  // uploads. If the upload throws, the staging is rolled back so no zombie
  // item or stale intent survives to be resurrected by a later flush/merge.
  /** Snapshot an id's intent membership so a failed upload can restore it exactly. */
  function snapshotIntents(intents, id) {
    return { created: intents.createdIds.has(id), deleted: intents.deletedIds.has(id) };
  }
  function restoreIntents(intents, id, snap) {
    if (snap.created) intents.createdIds.add(id); else intents.createdIds.delete(id);
    if (snap.deleted) intents.deletedIds.add(id); else intents.deletedIds.delete(id);
  }
  /** Remove a staged item from the current array by id (the array may have been replaced since staging). */
  function removeStagedById(entry, key, id) {
    const arr = entry.typeData[key] || [];
    const ix = arr.findIndex(i => i.id === id);
    if (ix >= 0) arr.splice(ix, 1);
  }

  // ── Per-item optimistic-mutation sequencing ──
  // Staging stays immediate (the UI unblocks on staging); uploads for the
  // same item are serialized by the queue, and a failed upload recomputes
  // the item as oldest-pending-base + replays of the surviving mutations —
  // a failed mutation never reaches Drive, newer mutations survive it.
  // See js/sharing-mutation-queue.js.
  const _mutationQueue = createMutationQueue();
  function _mutationKey(groupId, type, itemId) {
    return groupId + '|' + type + '|' + itemId;
  }

  /** Intent state for one group entry's member roster; created lazily. */
  function memberIntentsFor(entry) {
    if (!entry.memberIntents) entry.memberIntents = createIntentState();
    return entry.memberIntents;
  }

  // My member id, once derived: the email hash is the same in every
  // group, and the synchronous messaging reads (unread counts, my
  // cursor) need it without an await.
  let _selfMemberId = null;
  async function selfMemberId() {
    if (_selfMemberId) return _selfMemberId;
    const user = await ensureUser();
    if (!user?.email) return null;
    _selfMemberId = await memberIdFromEmail(user.email);
    return _selfMemberId;
  }

  async function getCurrentMemberInternal(groupId) {
    const entry = _groups.get(groupId);
    if (!entry) return null;
    if (!entry.group?.members?.length) return null;
    // Member IDs are deterministic per email, so the current user is found by
    // direct ID match — no email hash or hint fallbacks needed.
    const selfId = await selfMemberId();
    if (!selfId) return null;
    return entry.group.members.find(m => m.member_id === selfId) || null;
  }

  /** Throw unless the current user is the group's creator. */
  async function assertCreator(groupId) {
    const e = _groups.get(groupId);
    if (!e) throw new Error(`Group ${groupId} not loaded`);
    const me = await getCurrentMemberInternal(groupId);
    if (!me || (me.role !== 'creator' && me.member_id !== e.group.created_by)) {
      throw new Error('Only the group creator can do this');
    }
  }

  /** Non-throwing creator check (for poll-time sweeps). */
  async function isCreatorOf(groupId) {
    const e = _groups.get(groupId);
    if (!e) return false;
    const me = await getCurrentMemberInternal(groupId);
    return !!me && (me.role === 'creator' || me.member_id === e.group.created_by);
  }

  // Avatar values this session has already attempted to migrate, per
  // group: a value that cannot be shrunk (undecodable here, or still
  // over the cap after re-encoding) is attempted once per session per
  // value, never once per load or poll. A different value — a fresh
  // legacy avatar arriving — earns a fresh attempt.
  const _avatarMigrationAttempts = new Map();

  /** Creator-side migration of a legacy group avatar. An avatar stored
   *  under the old limits (384×384, up to 150K chars) is downscaled to
   *  the current ones (192×192, ≤40K chars) and saved back through the
   *  ordinary setter — refresh-before-write included — when this
   *  client loads the group, or when a poll brings the oversized value
   *  into memory (never on an unchanged poll tick). Best-effort
   *  throughout, and never throws: only the creator's client writes
   *  (a member's client renders the legacy avatar as-is and attempts
   *  nothing), and any failure — no downscaler wired, an undecodable
   *  image, a re-encode still over the cap, a failed upload — leaves
   *  the legacy avatar working and surfaces no error. Once migrated,
   *  the stored value satisfies the limits, so the size check itself
   *  retires the migration for that avatar. */
  async function maybeMigrateGroupAvatar(groupId) {
    try {
      const e = _groups.get(groupId);
      if (!e) return;
      const avatar = e.group?.avatar;
      if (!groupAvatarNeedsDownscale(avatar)) return;
      if (_avatarMigrationAttempts.get(groupId) === avatar) return;
      _avatarMigrationAttempts.set(groupId, avatar);
      if (typeof downscaleGroupAvatar !== 'function') return;
      if (!(await isCreatorOf(groupId))) return;
      const smaller = await downscaleGroupAvatar(avatar);
      // Still over the cap (pathological noise) or unencodable: keep
      // the legacy avatar rather than dropping or looping on it.
      if (!smaller || !isGroupAvatarDataUrl(smaller)) return;
      // Conditional on the value read above: if the avatar changed
      // while the shrink ran (the creator set a new one from another
      // tab), the setter's refresh sees a different standing value
      // and writes nothing — the newer avatar wins, and if it is
      // itself oversized it becomes its own migration candidate on
      // the next load/poll trigger. The attempts entry above names
      // the value that was shrunk, never the one that replaced it,
      // so the abort cannot retire the newer value's own attempt.
      await sharing.setGroupAvatar(groupId, smaller, { expectedAvatar: avatar });
    } catch (err) {
      console.warn(`sharing: group avatar downscale for ${groupId} skipped:`, err);
    }
  }

  // groupIds with a leave-revocation sweep currently in flight (poll re-entry guard).
  const _revokingLeft = new Set();

  /**
   * Creator-side sweep: members who left are kept as `status: 'left'` markers in
   * group.json (never displayed) until the creator's app revokes their Drive
   * permission — only the folder owner can do that — and clears the entry.
   */
  async function revokeLeftMembers(groupId, tok) {
    const e = _groups.get(groupId);
    if (!e || _revokingLeft.has(groupId)) return;
    const leftMembers = (e.group.members || []).filter(m => m.status === 'left');
    if (!leftMembers.length) return;
    _revokingLeft.add(groupId);
    try {
      for (const m of leftMembers) {
        if (m.role === 'creator' || m.role === 'owner') continue; // never revoke the owner
        const permissionId = m.drive_permission_id || (m.member_id || '').replace(/^drive-perm-/, '');
        if (permissionId) await driveRemovePermission(tok, e.folderId, permissionId).catch(() => {});
      }
      const leftIds = new Set(leftMembers.map(m => m.member_id));
      e.group.members = (e.group.members || []).filter(m => !leftIds.has(m.member_id));
      for (const id of leftIds) markDeleted(memberIntentsFor(e), id);
      await saveGroup(groupId);
      emit('group-changed', { groupId, group: e.group });
    } finally {
      _revokingLeft.delete(groupId);
    }
  }

  /**
   * Creator-side permission audit, run once per group load: list the folder's
   * Drive permissions and revoke any writer grant with no matching member row
   * in group.json. Such orphans are left by a failed invite write (grant
   * issued, row never persisted) or a failed revocation. Creator tabs only —
   * a member must never touch another owner's folder ACL. Best-effort: audit
   * failures are logged and never fail the load.
   */
  async function auditFolderPermissions(groupId, tok) {
    const e = _groups.get(groupId);
    if (!e) return;
    if (!(await isCreatorOf(groupId))) return;
    let perms;
    try {
      perms = await driveListPermissions(tok, e.folderId);
    } catch (err) {
      console.warn(`sharing: permission audit list failed for ${groupId}:`, err);
      return;
    }
    const memberIds = new Set((e.group.members || []).map(m => m.member_id));
    for (const p of perms || []) {
      if (p.type !== 'user' || p.role !== 'writer' || !p.emailAddress) continue;
      const id = await memberIdFromEmail(p.emailAddress).catch(() => null);
      if (!id || memberIds.has(id)) continue;
      try {
        await driveRemovePermission(tok, e.folderId, p.id);
      } catch (err) {
        console.warn(`sharing: permission audit revoke failed for ${p.emailAddress}:`, err);
      }
    }
  }

  /**
   * Repair a join whose pending→joined flip never reached Drive: the pointer
   * row (kind 'joined') was persisted but the group.json re-upload failed.
   * The only writer of our own pending→joined transition is the join, so a
   * 'joined' pointer with our member row still 'pending' is unambiguous.
   * Runs at startup (see loadAll), best-effort like the permission audit: a
   * failed repair is logged and retried on the next load, never fails startup.
   * Note: the pseudo chosen at join time lived only in the failed upload, so
   * the repair falls back the same way the join does on empty input.
   */
  async function repairPendingJoinFlip(groupId) {
    const e = _groups.get(groupId);
    if (!e) return;
    const me = await ensureUser().catch(() => null);
    const selfId = me?.email ? await memberIdFromEmail(me.email).catch(() => null) : null;
    if (!selfId) return;
    const member = (e.group.members || []).find(m => m.member_id === selfId);
    if (!member || member.status !== 'pending') return;
    const row = _groupRows.find(r => r.id === groupId);
    member.status = 'joined';
    member.joined_at = member.joined_at || row?.joined_at || new Date().toISOString();
    if (!member.display_name) member.display_name = me.name || fallbackDisplayName(me.email);
    markCreated(memberIntentsFor(e), selfId);
    try {
      await saveGroup(groupId);
      emit('group-changed', { groupId, group: e.group });
    } catch (err) {
      console.warn(`sharing: pending→joined repair upload failed for ${groupId} (retried on next load):`, err);
    }
  }

  /**
   * Self-leave repair: a previous unjoinGroup wrote our member row as
   * status 'left' in group.json but the groups-table row delete never
   * landed, so the group would re-surface on every load — and the pointer
   * sync would re-add pointers for items already converted to personal
   * copies. The only writer of our own 'left' status is unjoinGroup, and a
   * re-invite revives the row in place (resetting the status), so a 'left'
   * row at load time unambiguously means "I left, finish the job": drop
   * the group without surfacing it and retry the row delete.
   * Runs at startup (see loadAll), best-effort like the permission audit: a
   * failed repair is logged and retried on the next load, never fails startup.
   */
  async function repairSelfLeave(groupId) {
    const e = _groups.get(groupId);
    if (!e) return;
    const me = await ensureUser().catch(() => null);
    const selfId = me?.email ? await memberIdFromEmail(me.email).catch(() => null) : null;
    if (!selfId) return;
    const member = (e.group.members || []).find(m => m.member_id === selfId);
    if (!member || member.status !== 'left') return;
    _groups.delete(groupId);
    if (db) {
      const { error } = await db.from('groups').delete().eq('id', groupId);
      if (error) console.warn(`sharing: self-leave repair groups-row delete failed for ${groupId}:`, error.message);
      await refreshGroupRows();
    } else {
      _groupRows = _groupRows.filter(r => r.id !== groupId);
    }
  }

  function publicMember(member) {    return {
      member_id: member.member_id,
      role: member.role,
      status: member.status,
      display_name: member.display_name,
      invited_label: member.invited_label,
      joined_at: member.joined_at,
    };
  }

  function publicGroup(entry) {
    if (!entry) return null;
    return {
      ...entry.group,
      members: (entry.group.members || []).map(publicMember),
      folderId: entry.folderId,
    };
  }

  /** Re-read group rows from the groups table. */
  async function refreshGroupRows() {
    if (!db) return; // no db wired (tests): keep the in-memory copy
    try {
      const { data } = await db.from('groups').select('*');
      _groupRows = Array.isArray(data) ? data : [];
    } catch (err) {
      console.warn('sharing: failed to load groups table:', err);
      _groupRows = [];
    }
  }

  /** Update the stored name of a groups-table row (created or joined kind). */
  async function _updateGroupRowName(groupId, name) {
    if (db) {
      const updatedAt = new Date().toISOString();
      let { error } = await db.from('groups')
        .update({ name, updated_at: updatedAt }).eq('id', groupId);
      if (error) {
        // The Drive write already succeeded, so group.json stays authoritative.
        // The local row is derived persistence — retry once before warning.
        ({ error } = await db.from('groups')
          .update({ name, updated_at: updatedAt }).eq('id', groupId));
      }
      if (error) console.warn('sharing: failed to update group name in groups table:', error.message);
      else await refreshGroupRows();
    } else {
      const row = _groupRows.find(r => r.id === groupId);
      if (row) row.name = name;
    }
  }

  /** Update the stored avatar of a groups-table row (created or joined kind). */
  async function _updateGroupRowAvatar(groupId, avatar) {
    if (db) {
      const updatedAt = new Date().toISOString();
      let { error } = await db.from('groups')
        .update({ avatar, updated_at: updatedAt }).eq('id', groupId);
      if (error) {
        // The Drive write already succeeded, so group.json stays authoritative.
        // The local row is derived persistence — retry once before warning.
        ({ error } = await db.from('groups')
          .update({ avatar, updated_at: updatedAt }).eq('id', groupId));
      }
      if (error) console.warn('sharing: failed to update group avatar in groups table:', error.message);
      else await refreshGroupRows();
    } else {
      const row = _groupRows.find(r => r.id === groupId);
      if (row) row.avatar = avatar;
    }
  }

  /** Load a joined group using explicit file IDs (no search queries needed).
   *  Returns the entry; publishes it to _groups unless opts.cache === false
   *  (the join path holds the entry locally and publishes it only once the
   *  join pointer is persisted). */
  async function loadGroupWithIds(folderId, groupId, fileIds, opts = {}) {
    const tok = await token();

    // Download group.json + all type files in parallel, each with the
    // version it was seen at (metadata first — see driveDownloadWithMeta):
    // a joined file loaded without a modifiedTime reads as newer than the
    // record on every poll. A failed download aborts the whole group
    // load — groups are never partially loaded (see loadGroup). loadAll()
    // isolates the failure per folder; the group is retried on the next
    // page load.
    const downloads = [
      fileIds.group
        ? driveDownloadWithMeta(tok, fileIds.group).catch(err => { throw downloadError(`group.json for joined group ${groupId}`, err); })
        : Promise.resolve(null),
      ...[...ITEM_TYPES, ...MESSAGE_FILES, ...GAME_FILE_KEYS].map(type =>
        fileIds[type]
          ? driveDownloadWithMeta(tok, fileIds[type]).catch(err => { throw downloadError(`${type}.json for joined group ${groupId}`, err); })
          : Promise.resolve(null)
      ),
    ];
    const [gResult, ...typeResults] = await Promise.all(downloads);

    let group = { id: groupId, name: groupId, created_by: null, members: [], created_at: null };
    let gMeta = {};
    if (gResult) {
      group = gResult.data;
      gMeta = { fileId: fileIds.group, etag: gResult.etag, modifiedTime: gResult.modifiedTime, size: gResult.size, md5Checksum: gResult.md5Checksum };
    }

    const typeData = {};
    const typeMeta = {};
    const loaded = {};
    const gamesRaw = {};
    const fileKeys = [...ITEM_TYPES, ...MESSAGE_FILES, ...GAME_FILE_KEYS];
    for (let i = 0; i < fileKeys.length; i++) {
      const type = fileKeys[i];
      const r = typeResults[i];
      if (r) {
        // A game file is an object once played (the pristine
        // placeholder is the array []): its data is kept raw for the
        // games engine to classify, never coerced to an item array.
        if (GAME_FILE_KEYS.includes(type)) gamesRaw[type] = r.data;
        else loaded[type] = Array.isArray(r.data) ? r.data : [];
        typeMeta[type] = { fileId: fileIds[type], etag: r.etag, modifiedTime: r.modifiedTime, size: r.size, md5Checksum: r.md5Checksum };
      } else {
        // File absent (not failed — a failed download throws above).
        // A row written before the messaging files were read names
        // them all the same — they were always in the required set —
        // so absence here is a partial record, and the flush's file
        // search is what heals it.
        loaded[type] = [];
        typeMeta[type] = {};
      }
      if (ITEM_TYPES.includes(type)) typeData[type] = loaded[type];
    }
    const entry = await normalizeEntry({
      folderId, group, typeData, typeMeta, gMeta, joinedViaLink: true,
      messages: loaded.messages, readCursors: loaded.extra_1, gamesRaw,
    });
    entry.owned = false; // joined group: files live on the creator's Drive, excluded from storage figure
    if (opts.cache !== false) {
      _groups.set(groupId, entry);
      // A game file the load found stale gets its self-heal offer
      // now the entry is published (the join flow's own reset runs
      // later, once this member's flip lands — a pending member is
      // outside the pair, so the heal cannot fire early).
      _games.noteLoaded(groupId);
      // A legacy oversized avatar on a group this user created is
      // downscaled and saved back here (creator-gated, best-effort).
      await maybeMigrateGroupAvatar(groupId);
    }
    return entry;
  }

  /** Map item_type to the per-type file key. */
  function typeKey(itemType) {
    return SHARING_ITEM_TYPES[itemType]?.file || (itemType + 's');
  }

  /** Load a single group from its Drive subfolder. */
  async function loadGroup(folderId, groupId, opts = {}) {
    // opts: { owned } — owned=true only for the user's own groups (kind
    // 'created' rows in the groups table). Joined groups reference someone
    // else's folder and must never be trashed here.
    const { owned = false } = opts;
    const tok = await token();

    // Find all core files in parallel. A throw here means the listing itself
    // failed ("couldn't look properly") — the caller isolates it per folder and
    // must NOT treat the group as incomplete.
    const fileKeys = [...ITEM_TYPES, ...MESSAGE_FILES, ...GAME_FILE_KEYS];
    const [gFile, ...typeFiles] = await Promise.all([
      driveFindFile(tok, folderId, 'group.json'),
      ...fileKeys.map(type => driveFindFile(tok, folderId, `${type}.json`)),
    ]);

    // The created row is only written after group.json lands, so its absence
    // on an owned folder means the folder's files were deleted on Drive
    // (or the folder was swapped): surface the skipped notice via a throw
    // instead of silently dropping the user's own group.
    if (!gFile && owned) {
      throw downloadError(`group.json for own group ${groupId}`, new Error('not found'));
    }

    // Download all found files in parallel. A failed download aborts the
    // whole group load — groups are never partially loaded (a half-loaded
    // group could show the user's items as missing, inviting recreates that
    // become duplicates once the real file loads). loadAll() isolates the
    // failure per folder; the group is retried on the next page load.
    const downloads = [];
    downloads.push(gFile
      ? driveDownload(tok, gFile.id).then(r => ({ ...r, file: gFile }))
      : Promise.resolve(null));
    for (let i = 0; i < fileKeys.length; i++) {
      const file = typeFiles[i];
      downloads.push(file
        ? driveDownload(tok, file.id).then(r => ({ ...r, file }))
            .catch(err => { throw downloadError(`${fileKeys[i]}.json for group ${groupId}`, err); })
        : Promise.resolve(null));
    }
    const [gResult, ...typeResults] = await Promise.all(downloads);

    let group = { id: groupId, name: groupId, created_by: null, members: [], created_at: null };
    let gMeta = {};
    if (gResult) {
      group = gResult.data;
      gMeta = { fileId: gFile.id, etag: gResult.etag, modifiedTime: gFile.modifiedTime, size: Number(gFile.size || 0), md5Checksum: gFile.md5Checksum };
    }

    const typeData = {};
    const typeMeta = {};
    const loaded = {};
    const gamesRaw = {};
    for (let i = 0; i < fileKeys.length; i++) {
      const type = fileKeys[i];
      const r = typeResults[i];
      if (r) {
        // Game files keep their raw data for the games engine, like
        // the joined load — an object once played, [] while pristine.
        if (GAME_FILE_KEYS.includes(type)) gamesRaw[type] = r.data;
        else loaded[type] = Array.isArray(r.data) ? r.data : [];
        typeMeta[type] = { fileId: r.file.id, etag: r.etag, modifiedTime: r.file.modifiedTime, size: Number(r.file.size || 0), md5Checksum: r.file.md5Checksum };
      } else {
        // File absent (not failed — a failed download throws above).
        loaded[type] = [];
        typeMeta[type] = {};
      }
      if (ITEM_TYPES.includes(type)) typeData[type] = loaded[type];
    }

    const entry = await normalizeEntry({
      folderId, group, typeData, typeMeta, gMeta,
      messages: loaded.messages, readCursors: loaded.extra_1, gamesRaw,
    });
    entry.owned = owned; // owned=true only for the user's own groups: their files live on the user's own Drive
    _groups.set(groupId, entry);

    // A game file the load found stale gets its self-heal offer now
    // the entry is published — the poll recorded its version as
    // seen, so it will not download the file again to offer it.
    _games.noteLoaded(groupId);

    // Creator-only hygiene: reap folder writer grants with no member row
    // (orphans from failed invite writes or failed revocations). Best-effort,
    // never fails the load.
    if (owned) await auditFolderPermissions(groupId, tok);

    // Migrate legacy items.json if present
    await migrateItemsJson(tok, folderId, entry);

    // A legacy oversized avatar on a group this user created is
    // downscaled and saved back here (creator-gated, best-effort,
    // never fails the load).
    await maybeMigrateGroupAvatar(groupId);

    return entry;
  }

  /** Refresh the in-memory group from Drive ahead of a whole-group edit
   *  that owns exactly one field (renameGroup, setGroupAvatar): download
   *  the group.json now on Drive and adopt it wholesale — Object.assign,
   *  the poll's adoption shape — so the saveGroup that follows cannot
   *  overwrite a roster change another member flushed since this tab's
   *  last poll. Deliberately NOT a merge: mergeMemberLists is never
   *  involved (see saveGroup on why a merge could resurrect a removed
   *  member); the caller re-applies only its own field onto the adopted
   *  copy, and reads its restore value from that copy. The collision
   *  window that remains is the download-to-upload interval, the same
   *  residual the item files live with. A failed download aborts the
   *  edit — these writes are never made blind. With no fileId known
   *  there is nothing to download yet: saveGroup resolves the file
   *  itself, so the refresh is skipped. */
  async function refreshGroupForWholeEdit(e, groupId) {
    if (!e.gMeta?.fileId) return;
    const tok = await token();
    const { data, etag } = await driveDownload(tok, e.gMeta.fileId);
    if (!data || typeof data !== 'object') {
      throw new Error(`Group ${groupId}: group.json download returned no group`);
    }
    Object.assign(e.group, await normalizeGroup(data, groupId));
    if (etag) e.gMeta.etag = etag;
  }

  /** Persist group.json: an unconditional whole-file write. Drive returns
   *  no ETag on these requests, so no If-Match precondition is ever sent and
   *  the 412 branch below never fires — it is kept, not protection. A roster
   *  change another member flushed inside this poll window can be
   *  overwritten; the poll reconciles what is actually on Drive. (The two
   *  creator edits that own a single field — rename and avatar — narrow
   *  their own window at the caller: refreshGroupForWholeEdit above.)
   *  Deliberately NOT on the pre-flush download path below: roster rows
   *  carry no updated_at, a display-name edit, a leave flip and a rename
   *  record no intent a merge could protect, mergeMemberLists keeps a local
   *  row absent remotely (a removed member would be resurrected), and a
   *  fresh join first seen mid-save would skip the poll's announcements and
   *  attachment sweep. Roster writes are immediate user actions, never a
   *  debounced dirty flush; making them safe is its own design. */
  async function saveGroup(groupId, retries = 0) {
    const e = _groups.get(groupId);
    if (!e) return;
    const tok = await token();

    // If we don't have a fileId for group.json, find it first
    if (!e.gMeta.fileId) {
      const gFile = await driveFindFile(tok, e.folderId, 'group.json');
      if (gFile) {
        const { data, etag } = await driveDownload(tok, gFile.id);
        const remoteGroup = await normalizeGroup(data || {}, groupId);
        e.gMeta = { fileId: gFile.id, etag, modifiedTime: gFile.modifiedTime, size: Number(gFile.size || 0), md5Checksum: gFile.md5Checksum };
        e.group.members = mergeMemberLists(e.group.members, remoteGroup.members || [], memberIntentsFor(e));
      }
    }

    // Capture exactly which roster intents this upload represents. Only a success
    // acknowledges them — and only the ones still current at that point, so a
    // member added/removed while this request is in flight stays pending.
    const memberIntents = memberIntentsFor(e);
    const capturedMemberIntents = captureIntents(memberIntents, e.group.members.map(m => ({ id: m.member_id })));

    try {
      const r = await driveUpload(tok, e.folderId, e.gMeta.fileId, 'group.json', e.group, e.gMeta.etag);
      e.gMeta = { fileId: r.id, etag: r.etag, modifiedTime: r.modifiedTime, size: r.size, md5Checksum: r.md5Checksum };
      acknowledgeIntents(memberIntents, capturedMemberIntents);
    } catch (err) {
      if (err.code === 412 && retries < MAX_RETRIES) {
        const { data, etag } = await driveDownload(tok, e.gMeta.fileId);
        const remoteGroup = await normalizeGroup(data || {}, groupId);
        e.group.members = mergeMemberLists(e.group.members, remoteGroup.members || [], memberIntentsFor(e));
        e.gMeta.etag = etag;
        return saveGroup(groupId, retries + 1);
      }
      throw err;
    }
  }

  // ── Pre-flush download + reconcile ──
  // Drive returns no ETag, so an upload can never be made conditional: two
  // members flushing one file inside a 15s poll window used to end
  // last-flush-wins for the whole file, unrelated rows included. The fix is
  // to read before writing — download the file as it stands, reconcile it
  // against memory, upload the result. The collision window shrinks from
  // the poll interval to the download-to-upload interval (about a second):
  // two flushes whose intervals overlap still end last-upload-wins, because
  // nothing on Drive can refuse the second write. One download per dirty
  // flush, never a meta check first — a modifiedTime comparison would trust
  // the same timestamp the poll can already miss on, and save nothing when
  // the file did change.
  //
  // This is the one cycle every debounced group file writes through. A file
  // is a spec, so the next one supplies its own merge and inherits the
  // failure policy, the version stamping and the dead-412 retry instead of
  // restating them:
  //   { folderId, fileName, meta,          meta is mutated in place
  //     remoteUsable(data),                optional shape check on the download
  //     readLocal(),                       current in-memory content
  //     merge(local, remote),              the file's reconciliation
  //     install(merged, localBefore),      put it in memory, notify views
  //     capture(payload), acknowledge(c) } optional per-upload intent bookkeeping
  // Group messages are the second caller: messages.json merges by id
  // (reconcileItems, then log order and the prune) and the cursor file
  // merges per member — neither has a transport of its own.
  //
  // Download failure, by kind:
  //   - definite access loss: throw. The file is gone or revoked, a blind
  //     PATCH can only fail too, and the poll owns the purge.
  //   - transient (offline, 5xx, throttled or unknown-reason 403): never
  //     upload blind on the debounced path — that is the overwrite this
  //     exists to prevent. The error is tagged retrySharedFlush and the
  //     flush keeps the file dirty, its waiters and their staging, and
  //     re-arms; no rollback, no toast for a blip, the next attempt
  //     downloads whatever landed meanwhile. Like the personal tables'
  //     debounced retry, this has no cap: the sync bar shows pending for
  //     exactly as long as it is true.
  //   - a download whose shape remoteUsable rejects is retryable the same
  //     way and is never reconciled against (an item file read as [] would
  //     drop every row without a create intent) nor overwritten.
  //   - bestEffort (forceSave: tab hide/close, disconnect) uploads blind
  //     on a transient failure only. A retry may never come — destroy
  //     clears the timers — so certain loss of the staged work is traded
  //     against the possible loss of a concurrent write, in the rare case
  //     where the download failed but the upload works (offline, both
  //     fail). Access loss and an unusable remote still throw.
  async function reconcileAndUploadGroupFile(tok, spec, { bestEffort = false, retries = 0 } = {}) {
    const { folderId, fileName, meta } = spec;
    if (meta.fileId) {
      let downloaded = null;
      try {
        const r = await driveDownload(tok, meta.fileId);
        if (spec.remoteUsable && !spec.remoteUsable(r.data)) {
          throw Object.assign(
            new Error(`sharing: ${fileName} on Drive has an unusable shape, refusing to reconcile against or overwrite it`),
            { unusableRemote: true });
        }
        downloaded = r;
      } catch (err) {
        if (isDefiniteAccessLoss(err)) throw err;
        if (!bestEffort || err.unusableRemote) { err.retrySharedFlush = true; throw err; }
        console.warn(`sharing: pre-flush download of ${fileName} failed, force-saving blind:`, err);
      }
      if (downloaded) {
        meta.etag = downloaded.etag;
        // Local is read after the download, so a mutation staged while it
        // was in flight reconciles too instead of being installed over.
        // No await between here and the upload call: driveUpload serializes
        // the payload synchronously, so what was merged is what is sent.
        const local = spec.readLocal();
        spec.install(spec.merge(local, downloaded.data), local);
      }
    }
    // No fileId: the file does not exist on Drive yet, so there is nothing
    // to reconcile against and the upload creates it.
    const payload = spec.readLocal();
    const captured = spec.capture ? spec.capture(payload) : null;
    try {
      const r = await driveUpload(tok, folderId, meta.fileId, fileName, payload, meta.etag);
      // The upload's own version, so the poll never redownloads this write.
      // A failed upload stamps nothing: the seen version stays old, the next
      // poll downloads the remote again and heals any rolled-back staging.
      Object.assign(meta, { fileId: r.id, etag: r.etag, modifiedTime: r.modifiedTime, size: r.size, md5Checksum: r.md5Checksum });
      if (spec.acknowledge) spec.acknowledge(captured);
      return r;
    } catch (err) {
      // Dead today (Drive sends no ETag, so no precondition is sent), kept
      // for a backend that has one: download again and re-reconcile.
      if (err.code === 412 && retries < MAX_RETRIES) {
        return reconcileAndUploadGroupFile(tok, spec, { bestEffort, retries: retries + 1 });
      }
      throw err;
    }
  }

  // ── Debounced shared-item flush ──
  // Mirrors the personal-table write path (js/adapters/drive.js): mutations
  // stage in memory immediately and mark the (group, type) dirty; a single
  // debounced upload carries everything staged within the window. Each caller
  // gets a promise that settles with the flush covering its staging — the
  // failure/rollback contract is unchanged, only the timing coalesces.
  const SHARED_FLUSH_DEBOUNCE_MS = 2000;
  // A conversation is read live: sends coalesce a burst of typing, not
  // two seconds of it. The cursor file keeps the ordinary debounce —
  // a receipt a second late is still a receipt.
  const MESSAGE_FLUSH_DEBOUNCE_MS = 400;
  const _sharedDirty = new Set();       // "groupId:type" with unflushed staged changes
  const _sharedFlushTimers = new Map(); // key -> timeout id
  function hasPendingUploads() {
    return _sharedDirty.size > 0 || _sharedFlushing.size > 0 || _sharedFlushTimers.size > 0;
  }
  // Tell the host (sync bar) that sharing upload state changed.
  function notifySyncActivity(active, error) {
    if (typeof onSyncActivity === 'function') onSyncActivity(active, error);
  }
  const _sharedFlushing = new Map();    // key -> the flush in flight (never rejects)
  const _sharedWaiters = new Map();     // key -> [{ resolve, reject }] for the next flush

  const _sharedFlushKey = (groupId, type) => `${groupId}:${type}`;

  function _armSharedFlush(groupId, type) {
    const key = _sharedFlushKey(groupId, type);
    if (_sharedFlushTimers.has(key)) return;
    _sharedFlushTimers.set(key, setTimeout(() => {
      _sharedFlushTimers.delete(key);
      notifySyncActivity();
      _runSharedFlush(groupId, type);
    }, type === 'messages' ? MESSAGE_FLUSH_DEBOUNCE_MS : SHARED_FLUSH_DEBOUNCE_MS));
    notifySyncActivity();
  }

  /**
   * Schedule the debounced upload for (groupId, type). The returned promise
   * resolves when a flush covering this call's staging succeeds, and rejects
   * when that flush fails — the caller's rollback path then runs exactly as
   * with an immediate upload.
   */
  function scheduleSharedFlush(groupId, type) {
    const key = _sharedFlushKey(groupId, type);
    _sharedDirty.add(key);
    return new Promise((resolve, reject) => {
      if (!_sharedWaiters.has(key)) _sharedWaiters.set(key, []);
      _sharedWaiters.get(key).push({ resolve, reject });
      _armSharedFlush(groupId, type);
    });
  }

  /**
   * Run one debounced flush generation, or join the one in flight. A
   * best-effort caller (forceSave) that meets a flush already running waits
   * it out and flushes again if anything is still waiting — the in-flight
   * attempt was the debounced one, which defers on a failed pre-flush
   * download, and tab close is exactly when deferring loses the work.
   */
  async function _runSharedFlush(groupId, type, { bestEffort = false } = {}) {
    const key = _sharedFlushKey(groupId, type);
    const inFlight = _sharedFlushing.get(key);
    if (inFlight) {
      await inFlight;
      if (!(_sharedWaiters.get(key) || []).length) return;
      if (bestEffort) return _runSharedFlush(groupId, type, { bestEffort });
      _armSharedFlush(groupId, type);
      return;
    }
    if (!(_sharedWaiters.get(key) || []).length) return;
    const run = _flushSharedGeneration(groupId, type, bestEffort);
    _sharedFlushing.set(key, run);
    return run;
  }

  /**
   * One flush generation: download, reconcile and upload the current state,
   * then settle exactly the waiters attached before it started. Mutations
   * staged while it is in flight belong to the next generation and get a
   * fresh timer afterwards, even when the reconcile happened to carry them
   * — their promise settles with a flush that set out to cover them.
   */
  async function _flushSharedGeneration(groupId, type, bestEffort) {
    const key = _sharedFlushKey(groupId, type);
    const waiters = _sharedWaiters.get(key) || [];
    _sharedWaiters.delete(key);
    notifySyncActivity(true);
    try {
      // One generation machinery, two file families: the item files
      // and the conversation's (messages + read cursors).
      if (MESSAGE_FILES.includes(type)) await saveMessageFile(groupId, type, { bestEffort });
      else await saveTypedItems(groupId, type, { bestEffort });
      for (const w of waiters) w.resolve();
    } catch (err) {
      if (err?.retrySharedFlush) {
        // The pre-flush download failed transiently and nothing was
        // written. Keep the staging, the dirty mark and the waiters (ahead
        // of anything staged meanwhile) and let the timer below retry:
        // rolling back here would lose the mutation to a network blip the
        // upload itself never met.
        console.warn(`sharing: flush of ${type} for ${groupId} deferred, will retry:`, err);
        _sharedWaiters.set(key, [...waiters, ...(_sharedWaiters.get(key) || [])]);
      } else {
        // Fail fast, like an immediate upload: each caller runs its
        // rollback, which re-stages whatever still needs uploading (or
        // nothing, if the rollback restored the pre-staging state).
        for (const w of waiters) w.reject(err);
      }
    } finally {
      // Dirty means "waiters are still unflushed", decided here rather than
      // per branch: clearing it on a success that a mid-flight mutation
      // joined would hand a still-dirty type to the poll.
      if (!(_sharedWaiters.get(key) || []).length) _sharedDirty.delete(key);
      _sharedFlushing.delete(key);
      notifySyncActivity(false);
    }
    if ((_sharedWaiters.get(key) || []).length) _armSharedFlush(groupId, type);
  }

  /**
   * True while this tab has staged the item but no upload has acknowledged
   * it yet. Views use it to tell "being shared right now" apart from "new
   * from another member" when creating local pointers.
   */
  function hasPendingCreate(groupId, itemId) {
    const e = _groups.get(groupId);
    if (!e) return false;
    for (const type of ITEM_TYPES) {
      if (intentStateFor(e, type).createdIds.has(itemId)) return true;
    }
    return false;
  }

  /** Persist a per-type items file through the pre-flush download above:
   *  the file as Drive holds it is reconciled intent-aware against memory
   *  (reconcileItems — a pending create is retained, a pending delete
   *  suppresses the stale remote copy, a remote append is accepted, a row
   *  on both sides goes to the newer updated_at, and a remote deletion
   *  beats a pending edit, edits carrying no intent of their own) and the
   *  result is uploaded whole. Still no optimistic locking — Drive returns
   *  no ETag — so overlapping download-to-upload intervals end
   *  last-upload-wins; a whole poll window no longer does. */
  async function saveTypedItems(groupId, type, { bestEffort = false } = {}) {
    const e = _groups.get(groupId);
    if (!e) return;
    const tok = await token();
    const fileName = `${type}.json`;
    if (!e.typeMeta[type]) e.typeMeta[type] = {};
    const meta = e.typeMeta[type];

    // If we don't have a fileId, search for existing file to avoid
    // duplicates. A file found this way goes through the same download and
    // reconcile as a known one — its download failure is no longer swallowed
    // into a blind overwrite.
    if (!meta.fileId) {
      const existing = await driveFindFile(tok, e.folderId, fileName);
      if (existing) meta.fileId = existing.id;
    }

    const intents = intentStateFor(e, type);
    await reconcileAndUploadGroupFile(tok, {
      folderId: e.folderId,
      fileName,
      meta,
      remoteUsable: Array.isArray,
      readLocal: () => e.typeData[type] || [],
      merge: (local, remote) => reconcileItems(local, remote, intents),
      install: (merged, before) => {
        e.typeData[type] = merged;
        // Remote changes first seen here are announced exactly as the poll
        // announces them, and at install time rather than after the upload:
        // the upload stamps its own version as seen, so the poll would never
        // download this content again, and a failed upload must not leave
        // memory holding changes no view was told about. items-changed
        // repaints through the external refresh gate, held under an edit or
        // a drag. The reconcile itself marks nothing dirty, so this cannot
        // arm another flush of its own.
        if (_itemsChangedDrive(before, merged)) {
          emit('items-changed', { groupId, type, items: merged });
        }
      },
      // Capture exactly which intents this upload represents. Only a success
      // acknowledges them — and only the ones still current at that point, so
      // an id created/deleted while this request is in flight stays pending.
      capture: payload => captureIntents(intents, payload),
      acknowledge: captured => acknowledgeIntents(intents, captured),
    }, { bestEffort });
  }

  /** Persist one conversation file through the same pre-flush download
   *  as the item files: the engine (js/group-messages.js) supplies the
   *  file's merge — messages by id then log order and the prune, cursors
   *  per member by max — and this adds only the transport. */
  async function saveMessageFile(groupId, fileKey, { bestEffort = false } = {}) {
    const e = _groups.get(groupId);
    if (!e) return;
    const tok = await token();
    const fileName = `${fileKey}.json`;
    if (!e.typeMeta[fileKey]) e.typeMeta[fileKey] = {};
    const meta = e.typeMeta[fileKey];
    if (!meta.fileId) {
      const existing = await driveFindFile(tok, e.folderId, fileName);
      if (existing) meta.fileId = existing.id;
    }
    await reconcileAndUploadGroupFile(tok, {
      folderId: e.folderId,
      fileName,
      meta,
      ..._messaging.fileSpec(groupId, fileKey),
    }, { bestEffort });
  }

  /** Persist one game file through the same pre-flush download as
   *  every group file: the engine (js/group-games.js) supplies the
   *  spec — verify-and-append, so the reconcile's download is judged
   *  (tip, pair, pending actor) before anything uploads, and a
   *  mismatch aborts with the fresh file installed instead. */
  async function saveGameFile(groupId, fileKey) {
    const e = _groups.get(groupId);
    if (!e) return;
    const tok = await token();
    const fileName = `${fileKey}.json`;
    if (!e.typeMeta[fileKey]) e.typeMeta[fileKey] = {};
    const meta = e.typeMeta[fileKey];
    if (!meta.fileId) {
      const existing = await driveFindFile(tok, e.folderId, fileName);
      if (existing) meta.fileId = existing.id;
    }
    await reconcileAndUploadGroupFile(tok, {
      folderId: e.folderId,
      fileName,
      meta,
      ..._games.fileSpec(groupId, fileKey),
    });
  }

  /**
   * A game upload is immediate — a move is a discrete action its
   * player waits to see land, never a debounced coalesce. Whole
   * upload transactions serialize per file in the engine
   * (js/group-games.js), so at most one run per file is ever live
   * from it; this chain serializes the flush runs themselves the
   * same way, so a flush requested while one is in flight waits it
   * out, then runs its own verify against the file that landed.
   * The in-flight run is registered in _sharedFlushing under the
   * flush key, so the 15s poll skips the file while it is ours to
   * write, and forceSave can wait it out. The returned promise
   * settles with this caller's own upload.
   */
  function flushGameFileNow(groupId, fileKey) {
    const key = _sharedFlushKey(groupId, fileKey);
    const run = (async () => {
      const inFlight = _sharedFlushing.get(key);
      if (inFlight) await inFlight;
      notifySyncActivity(true);
      try {
        await saveGameFile(groupId, fileKey);
      } finally {
        notifySyncActivity(false);
      }
    })();
    // The registry holds a never-rejecting shadow of the run; the
    // caller keeps the real promise and its coded rejection. The
    // shadow clears itself once settled, unless a later flush for
    // the same file has already replaced it.
    const shadow = run.catch(() => {});
    _sharedFlushing.set(key, shadow);
    shadow.then(() => {
      if (_sharedFlushing.get(key) === shadow) _sharedFlushing.delete(key);
    });
    return run;
  }

  /**
   * The membership flows' games wipe (the pair-epoch rule): replace
   * a group's three game files with the fresh empty schema for the
   * pair the roster has at call time, each through the engine's
   * verify-and-append — never a blind write — tip-checked against
   * the installed record (and, over a frozen file, bound to the
   * installed damage's fingerprint, so a file damaged differently
   * since the load refuses and — under required — aborts like any
   * failed reset). Callers place it against their roster
   * change: the leaver and the remover run it while the pair being
   * wiped is still the joined pair (everything goes, D10); the
   * joiner runs it after their flip with onlyStalePair, against
   * files a dead roster left behind. A file already holding the
   * fresh schema (or the pristine placeholder) is left alone — a
   * group that never played costs no writes.
   *
   * required: the first failed reset throws, so the caller can
   * abort the roster change (the removal) — and restore-on-failure
   * makes the abort whole: every file this call already wiped is
   * written back from the record it was wiped from, newest first,
   * before the error propagates, so an aborted removal leaves the
   * games standing as they were. A restore is an engine write like
   * any other and can itself fail; the abort still happens then,
   * and the error names the games that could not be restored
   * (err.unrestored, and in its message) — the one crack in the
   * guarantee, surfaced rather than hidden. Only a record stamped
   * with the pair being wiped (state 'ok') can be written back: a
   * stale-pair or unreadable file wiped in the same call is not
   * restorable — it held a dead roster's records, or none the app
   * stands behind. Without required (join, leave) each file's
   * failure is logged and the rest still run: a leave or a join
   * must not fail over a games write, and the engine's self-heal
   * is the backstop.
   */
  async function resetGroupGameFiles(groupId, { onlyStalePair = false, required = false } = {}) {
    const e = _groups.get(groupId);
    if (!e) return;
    const pair = joinedPairOf(e.group);
    if (pair.length !== 2) return;
    // Pre-wipe records of the files this call takes, newest last —
    // the required path's restore source (see the doc above). Only
    // state 'ok' records are snapshotted: they alone can be
    // written back through the engine.
    const wiped = [];
    for (const game of GAME_NAMES) {
      const st = _games.getGroupGame(groupId, game);
      if (!st || st.state === 'empty') continue;
      if (onlyStalePair && st.state !== 'stale-pair') continue;
      if (st.state === 'ok' && isFreshReset(game, st.record, pair)) continue;
      try {
        await _games.uploadGroupGame(groupId, game,
          emptyGameFile(game, pair),
          { baseTip: st.tip, baseFingerprint: st.fingerprint });
        if (required && st.state === 'ok' && st.record) {
          wiped.push({ game, record: st.record });
        }
      } catch (err) {
        if (!required) {
          console.warn(`sharing: games reset for ${game} in group ${groupId} failed (non-fatal):`, err);
          continue;
        }
        // Restore-on-failure: write back every file this call
        // already wiped, against the tip the wipe left standing,
        // then let the original failure abort the caller. A failed
        // restore is collected, not thrown — the abort must still
        // happen — and named on the error that surfaces.
        const unrestored = [];
        for (let i = wiped.length - 1; i >= 0; i--) {
          const snap = wiped[i];
          try {
            const cur = _games.getGroupGame(groupId, snap.game);
            await _games.uploadGroupGame(groupId, snap.game, snap.record,
              { baseTip: cur ? cur.tip : null });
          } catch (restoreErr) {
            unrestored.push(snap.game);
            console.warn(`sharing: games restore for ${snap.game} in group ${groupId} failed:`, restoreErr);
          }
        }
        if (unrestored.length) {
          err.unrestored = unrestored;
          err.message = `${err.message} The removal was aborted, but the ${unrestored.join(' and ')} records could not be restored.`;
        }
        throw err;
      }
    }
  }

  /** One conversation file at a poll: metadata first, a download only
   *  for a version this tab has not seen, the engine's merge installed
   *  and announced. A dirty or flushing file is its flush's to own, as
   *  with the item files; a file with no id yet waits for a flush to
   *  find or create it. Errors are the caller's to log — definite
   *  access loss is the group.json poll's purge to make, not this
   *  file's. */
  async function _pollMessageFile(tok, groupId, fileKey) {
    const e = _groups.get(groupId);
    if (!e) return false;
    const fkey = _sharedFlushKey(groupId, fileKey);
    if (_sharedDirty.has(fkey) || _sharedFlushing.has(fkey)) return false;
    const meta = e.typeMeta[fileKey];
    if (!meta?.fileId) return false;
    const fileMeta = await driveFileMeta(tok, meta.fileId);
    if (!driveFileChanged(fileMeta, meta)) return false;
    const { data, etag } = await driveDownload(tok, meta.fileId);
    const changed = _messaging.installRemote(groupId, fileKey, data);
    // Seen either way, once applied — the item files' rule.
    recordSeenVersion(e.typeMeta[fileKey], etag, fileMeta);
    // Cursors converge. Two receipts whose download-to-upload intervals
    // overlapped end last-upload-wins, and the loser would never write
    // again — no advance, no write — so their reading stayed lost while
    // this tab held it in memory. The merge is monotonic per member, so
    // a merged file Drive does not hold is simply republished; the
    // flush reconciles again before writing, and once Drive holds the
    // merge this stays quiet.
    if (fileKey === CURSORS_FILE
      && JSON.stringify(e.readCursors) !== JSON.stringify(sanitizeCursors(data))) {
      scheduleSharedFlush(groupId, fileKey)
        .catch(err => console.warn(`sharing: cursor republish ${groupId}:`, err));
    }
    return changed;
  }

  async function _pollMessageFiles(groupId, tok) {
    const t = tok || await token();
    let changed = false;
    for (const fileKey of MESSAGE_FILES) {
      try { changed = (await _pollMessageFile(t, groupId, fileKey)) || changed; }
      catch (err) { console.warn(`sharing poll ${fileKey} ${groupId}:`, err); }
    }
    return changed;
  }

  /** One game file at a poll: metadata first, a download only for a
   *  version this tab has not seen, the engine's classification
   *  installed and announced. A file this tab is flushing is its
   *  flush's to own, as with the item and conversation files; a file
   *  with no id yet waits for a flush to find or create it. */
  async function _pollGameFile(tok, groupId, fileKey) {
    const e = _groups.get(groupId);
    if (!e) return false;
    const fkey = _sharedFlushKey(groupId, fileKey);
    if (_sharedDirty.has(fkey) || _sharedFlushing.has(fkey)) return false;
    const meta = e.typeMeta[fileKey];
    if (!meta?.fileId) return false;
    const fileMeta = await driveFileMeta(tok, meta.fileId);
    if (!driveFileChanged(fileMeta, meta)) return false;
    const { data, etag } = await driveDownload(tok, meta.fileId);
    const changed = _games.installRemote(groupId, fileKey, data);
    // Seen either way, once applied — the item files' rule.
    recordSeenVersion(e.typeMeta[fileKey], etag, fileMeta);
    return changed;
  }

  async function _pollGameFiles(groupId, tok) {
    const t = tok || await token();
    let changed = false;
    for (const fileKey of GAME_FILE_KEYS) {
      try { changed = (await _pollGameFile(t, groupId, fileKey)) || changed; }
      catch (err) { console.warn(`sharing poll ${fileKey} ${groupId}:`, err); }
    }
    return changed;
  }

  // ── Group messages ──
  // The engine in js/group-messages.js, hosted here: entries in _groups,
  // identity from the roster, dirty files through the debounced flush
  // above, my personal read cursor in settings — one key per group, so
  // two devices reading different groups never clobber each other the
  // way one whole-blob key would. The published cursor row is the copy
  // other members see; the personal one is authoritative for my unread
  // count, and whichever read further wins.
  const _messaging = createGroupMessaging({
    entry: (groupId) => _groups.get(groupId) || null,
    me: (groupId) => getCurrentMemberInternal(groupId),
    myId: () => _selfMemberId,
    flush: (groupId, fileKey) => scheduleSharedFlush(groupId, fileKey),
    emit,
    pollGroup: (groupId) => _pollMessageFiles(groupId),
    loadPersonalCursor: async (groupId) => {
      if (!db) return null;
      const { data, error } = await db.from('settings').select('value')
        .eq('key', `group_read_cursor_${groupId}`);
      if (error) throw error;
      try { return JSON.parse(data?.[0]?.value || 'null'); } catch { return null; }
    },
    savePersonalCursor: async (groupId, cursor) => {
      if (!db) return;
      const { error } = await db.from('settings').upsert(
        { key: `group_read_cursor_${groupId}`, value: JSON.stringify(cursor), updated_at: new Date().toISOString() },
        { onConflict: 'key' });
      if (error) throw error;
    },
  });

  // ── Group games ──
  // The engine in js/group-games.js, hosted here like the
  // conversation: entries in _groups, identity from the roster, and
  // uploads through flushGameFileNow — immediate, serialized per
  // file, registered as flushing so the poll leaves the file to its
  // writer. The 15s poll carries the three files' metadata for every
  // group (below), which is what a later phase's your-move badge and
  // the pair-mismatch detection read.
  const _games = createGroupGames({
    entry: (groupId) => _groups.get(groupId) || null,
    me: (groupId) => getCurrentMemberInternal(groupId),
    myId: () => _selfMemberId,
    flush: (groupId, fileKey) => flushGameFileNow(groupId, fileKey),
    emit,
  });

  // ── Public interface ──

  const sharing = {
    // ─── Identity ───

    async getCurrentUser() {
      const user = await ensureUser();
      return { display_name: user.name || fallbackDisplayName(user.email), backendUserId: 'googledrive' };
    },

    // The uploader id for attachment records: the member id is purely a
    // hash of the email, so it is the same in every group — and it is the
    // only identity available for a personal item, which belongs to no
    // group. Null when the account email cannot be read. (Kept separate
    // from getCurrentMemberId, which must return the group row's id —
    // the group is the authority for completion authorship.)
    async getCurrentUserMemberId() {
      try {
        const user = await ensureUser();
        return user?.email ? await memberIdFromEmail(user.email) : null;
      } catch { return null; }
    },

    async getCurrentMemberId(groupId) {
      return currentMemberId(groupId);
    },

    // ─── Groups ───

    /** Create a new shared group. Returns the group object. */
    /**
     * Create a group folder with group.json, item files and placeholder files.
     * onProgress (optional) receives { step, done, total } where step is one of
     * 'folder' | 'groupFile' | 'itemFiles'; itemFiles reports per-file progress.
     */
    async createGroup(name, onProgress) {
      const user = await ensureUser();
      const rootId = await ensureRoot();
      const tok = await token();
      const groupId = crypto.randomUUID().slice(0, 8);

      onProgress?.({ step: 'folder', done: 0, total: 0 });
      const subfolder = await driveCreateFolder(tok, `${GROUP_PREFIX}${groupId}`, rootId);
      try {
        const creatorMemberId = await memberIdFromEmail(user.email);
        const group = {
          id: groupId,
          name,
          backendType: 'googledrive',
          created_by: creatorMemberId,
          members: [
            {
              member_id: creatorMemberId,
              role: 'creator',
              status: 'joined',
              display_name: user.name || fallbackDisplayName(user.email),
              invited_at: null, // never invited: created the group
              joined_at: new Date().toISOString(),
            },
          ],
          created_at: new Date().toISOString(),
        };

        // Create empty per-type files + placeholder files (extra_*,
        // messages, games) in parallel, reporting per-file progress as
        // each upload resolves.
        const allFiles = [
          ...ITEM_TYPES.map(type => ({ key: type, name: `${type}.json` })),
          ...EXTRA_FILES.map(name => ({ key: name, name: `${name}.json` })),
          ...RESERVED_FILES.map(name => ({ key: name, name: `${name}.json` })),
        ];
        const totalFiles = allFiles.length;
        let doneFiles = 0;
        const results = await Promise.all(
          allFiles.map(f => driveUpload(tok, subfolder.id, null, f.name, []).then(r => {
            doneFiles++;
            onProgress?.({ step: 'itemFiles', done: doneFiles, total: totalFiles });
            return r;
          }))
        );

        // group.json is written LAST: its presence marks the group as fully
        // created. A missing group.json at load time means a partial creation.
        onProgress?.({ step: 'groupFile', done: 0, total: 0 });
        const gRes = await driveUpload(tok, subfolder.id, null, 'group.json', group);

        const typeMeta = {};
        const typeData = {};
        for (let i = 0; i < allFiles.length; i++) {
          const { key } = allFiles[i];
          const r = results[i];
          if (ITEM_TYPES.includes(key) || MESSAGE_FILES.includes(key) || GAME_FILE_KEYS.includes(key)) {
            typeMeta[key] = { fileId: r.id, etag: r.etag, modifiedTime: r.modifiedTime, size: r.size, md5Checksum: r.md5Checksum };
            if (ITEM_TYPES.includes(key)) typeData[key] = [];
          } else {
            // The remaining placeholders (extra_5..10, games) are unused
            // for now, but their bytes count toward the owned-group
            // storage total.
            typeMeta[key] = { fileId: r.id, size: r.size };
          }
        }

        const typeIntents = {};
        for (const type of ITEM_TYPES) typeIntents[type] = createIntentState();

        const entry = {
          folderId: subfolder.id,
          group,
          typeData,
          typeMeta,
          typeIntents,
          gMeta: { fileId: gRes.id, etag: gRes.etag, modifiedTime: gRes.modifiedTime, size: gRes.size, md5Checksum: gRes.md5Checksum },
          messages: [],
          readCursors: [],
          owned: true,
        };
        // The game files were just uploaded pristine ([]), the pair
        // so far the creator alone: install them as such, the same
        // classification a load would make.
        ensureGameState(entry);
        for (const game of GAME_NAMES) installGameFile(entry, game, []);
        // Record the created group in the groups table (kind 'created') BEFORE
        // it exists in memory or in the UX: loadAll discovers own groups from
        // these rows (each folder is found by its deterministic
        // DeLaClaw-Shared-{groupId} name). The row is written only after
        // group.json lands, so a row always points at a fully created group;
        // the stored name lets skipped/deleted notices name the group even
        // when its Drive folder is unreachable. A failed upsert throws: the
        // catch below trashes the folder (best effort) and nothing is ever
        // registered or emitted, so creation is all-or-nothing.
        const createdRow = {
          id: groupId, kind: 'created', name,
          created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        };
        if (db) {
          const { error } = await db.from('groups').upsert(createdRow, { onConflict: 'id' });
          if (error) throw new Error(`Failed to record created group: ${error.message}`);
          await refreshGroupRows();
        } else {
          const ix = _groupRows.findIndex(r => r.id === groupId);
          if (ix >= 0) _groupRows[ix] = createdRow;
          else _groupRows.push(createdRow);
        }
        _groups.set(groupId, entry);

        emit('group-created', { group });
        return group;
      } catch (err) {
        // Best-effort cleanup: trash the partial folder so a failed creation
        // leaves no debris on Drive. A tab killed mid-creation (before this
        // runs) may leave a small orphan folder — accepted: no row is ever
        // written for it, so the app never sees it, and it holds at most a
        // few small JSON files.
        try { await driveTrashFile(tok, subfolder.id); }
        catch (cleanupErr) { console.warn('sharing: failed to trash partial group folder', subfolder.id, cleanupErr); }
        throw err;
      }
    },

    /** Load all groups: own + joined (link) + auto-discovered (if full Drive scope). */
    async loadAll() {
      const tok = await token();
      const promises = [];
      // Skipped marks are rebuilt every run: a group that loads fine this
      // time must not keep a stale chip from a previous failure.
      _skippedGroups.clear();
      // One bad folder must not take down every other group: isolate per-folder
      // load failures. A folder whose listing throws is skipped, never trashed.
      // A skipped group is recorded so the UI can show it with a chip instead
      // of silently dropping it; it is retried on the next page load. The
      // name stored in the groups table (if any) names the group directly.
      const isolate = (p, label, groupId, name) => promises.push(
        p.catch(err => {
          console.warn(`sharing: failed to load ${label}:`, err);
          if (groupId) _skippedGroups.set(groupId, { name: name || _storedGroupName(groupId) || groupId });
          return null;
        })
      );

      // Load the groups table (joined pointers + created records, seeded
      // into memory by the Drive adapter at connect)
      await refreshGroupRows();

      // Own groups: the groups table (kind 'created' rows) is the source of
      // truth — no DeLaClaw-Shared/ folder scan. Each folder is found by its
      // deterministic name DeLaClaw-Shared-{groupId} (one name search per
      // group). A missing folder (trashed or renamed on Drive) surfaces the
      // skipped chip with the stored name instead of silently dropping the
      // group; the row stays until the group is deleted.
      for (const row of _groupRows) {
        if (row.kind !== 'created') continue;
        const gid = row.id;
        if (!gid || _groups.has(gid)) continue;
        const name = row.name || _storedGroupName(gid) || gid;
        isolate(
          driveFindFolder(tok, GROUP_PREFIX + gid, null).then(folder => {
            if (!folder) {
              _skippedGroups.set(gid, { name });
              return null;
            }
            return loadGroup(folder.id, gid, { owned: true });
          }),
          `own group folder (${gid})`,
          gid,
          name
        );
      }

      // Joined groups: load using saved file IDs. A definite access loss here
      // (removed from the group, or the group was deleted) cleans the group
      // up immediately — the poll only covers loaded groups, so a skipped
      // group would otherwise never be purged. Anything else (throttled or
      // unknown-reason 403s, 5xx, network blips) is transient: rethrow and
      // retry on the next load.
      const loadJoined = (joined) => {
        const p = joined.file_ids
          ? loadGroupWithIds(joined.folder_id, joined.id, joined.file_ids)
          : loadGroup(joined.folder_id, joined.id); // pointer without file_ids: search-based load
        return p.catch(async err => {
          if (isDefiniteAccessLoss(err)) {
            await this.handleStaleGroup(joined.id);
            return null;
          }
          throw err;
        });
      };
      for (const joined of _joinedRows()) {
        if (_groups.has(joined.id)) continue;
        isolate(loadJoined(joined), `joined group ${joined.id}`, joined.id, joined.name);
      }

      await Promise.all(promises);

      // Post-load repairs (best-effort, never fail the load):
      // - join-flip: a kind-'joined' pointer whose own member row is still
      //   'pending' means the pending→joined re-upload failed after the
      //   pointer was persisted. Flip it now.
      // - self-leave: a kind-'joined' pointer whose own member row is
      //   already 'left' in group.json means a previous leave completed the
      //   flip but the groups-table row delete never landed. Drop the group
      //   without surfacing it (so the pointer sync can't re-add pointers
      //   for already-converted copies) and retry the row delete.
      for (const row of _groupRows) {
        if (row.kind !== 'joined' || !_groups.has(row.id)) continue;
        try {
          await repairPendingJoinFlip(row.id);
        } catch (err) {
          console.warn(`sharing: pending→joined repair failed for ${row.id} (retried on next load):`, err);
        }
        try {
          await repairSelfLeave(row.id);
        } catch (err) {
          console.warn(`sharing: self-leave repair failed for ${row.id} (retried on next load):`, err);
        }
      }

      // Join-backfill (v2.32.131): grant my own attachment files to members
      // who joined while I was away. Best-effort, never fails the load.
      for (const gid of _groups.keys()) {
        try {
          await this.sweepAttachmentGrants(gid);
        } catch (err) {
          console.warn(`sharing: attachment grant sweep failed for ${gid} (retried on next load):`, err);
        }
      }

      // Messaging identity and my personal read cursors, best-effort:
      // the synchronous unread reads need both, and a failure here
      // costs an unread count until the next load, never the load.
      try {
        await selfMemberId();
        await _messaging.prime([..._groups.keys()]);
      } catch (err) {
        console.warn('sharing: messaging prime failed:', err);
      }

      _loaded = true;
      return this.getAllGroups();
    },

    getAllGroups() {
      return Array.from(_groups.values()).map(e => publicGroup(e));
    },

    /**
     * Real stored byte total of the user's OWN group folders on Drive.
     * Only entries with owned=true are counted: joined groups live on the
     * creator's Drive, not the user's, so they are excluded.
     */
    getOwnedGroupsBytes() {
      let total = 0;
      for (const e of _groups.values()) {
        if (!e.owned) continue;
        total += Number(e.gMeta?.size || 0);
        for (const key of [...ITEM_TYPES, ...EXTRA_FILES, ...RESERVED_FILES]) total += Number(e.typeMeta?.[key]?.size || 0);
      }
      return total;
    },

    /** Groups whose load failed transiently in the last loadAll() run.
     *  [{ id, name }]. Rendered by the Sharing pane with a "skipped"
     *  chip; retried on the next page load. */
    getSkippedGroups() {
      return [..._skippedGroups.entries()].map(([id, s]) => ({ id, name: s.name }));
    },

    getGroup(groupId) {
      const e = _groups.get(groupId);
      return e ? publicGroup(e) : null;
    },

    getGroupName(groupId) {
      const e = _groups.get(groupId);
      return e?.group?.name || _storedGroupName(groupId) || '';
    },

    async getCurrentMember(groupId) {
      return getCurrentMemberInternal(groupId);
    },

    getAgentSafeGroup(groupId) {
      const e = _groups.get(groupId);
      return e ? publicGroup(e) : null;
    },

    async deleteGroup(groupId) {
      const e = _groups.get(groupId);
      if (!e) return;
      const user = await ensureUser();

      // Only the creator can delete
      const currentMember = await getCurrentMemberInternal(groupId);
      if (!currentMember || currentMember.member_id !== e.group.created_by) {
        throw new Error('Only the group creator can delete it');
      }

      const tok = await token();

      // Revoke Drive permissions for all non-owner members before trashing
      try {
        const perms = await driveListPermissions(tok, e.folderId);
        for (const perm of perms) {
          // Keep owner permission, revoke everyone else
          if (perm.role === 'owner') continue;
          try { await driveRemovePermission(tok, e.folderId, perm.id); }
          catch (err) { console.warn('sharing: failed to revoke permission for', perm.emailAddress, err); }
        }
      } catch (err) { console.warn('sharing: could not list permissions before delete:', err); }

      // Trash the entire subfolder (recoverable on Drive)
      await driveTrashFile(tok, e.folderId);
      _groups.delete(groupId);
      // Drop the created-group row from the groups table
      if (db) {
        const { error } = await db.from('groups').delete().eq('id', groupId);
        if (error) console.warn('sharing: failed to remove created-group row:', error.message);
        else await refreshGroupRows();
      } else {
        _groupRows = _groupRows.filter(r => r.id !== groupId);
      }
      emit('group-deleted', { groupId });
    },

    /**
     * Delete every group created by the current user. Used by the
     * account-deletion flow: any failure throws and aborts the wipe.
     * This removes the group for all members, not just the deleter —
     * the folder lives in the creator's Drive, so it cannot survive
     * without them. A created group whose folder is already gone on
     * Drive counts as deleted (its row is dropped) — including a folder
     * that vanished after the group was loaded, where the trash throws
     * 404; anything else that fails to load or delete aborts the whole pass.
     */
    async deleteOwnedGroups() {
      await refreshGroupRows();
      const tok = await token();
      for (const row of _groupRows.filter(r => r.kind === 'created' && r.id)) {
        if (!_groups.has(row.id)) {
          // Not loaded (skipped at startup): locate the folder now.
          const folder = await driveFindFolder(tok, GROUP_PREFIX + row.id, null);
          if (!folder) {
            // Folder already gone on Drive — nothing left to delete.
            if (db) {
              const { error } = await db.from('groups').delete().eq('id', row.id);
              if (error) console.warn('sharing: failed to drop row for missing group folder:', error.message);
            }
            _groupRows = _groupRows.filter(r => r.id !== row.id);
            continue;
          }
          await loadGroup(folder.id, row.id, { owned: true });
        }
        try {
          await this.deleteGroup(row.id);
        } catch (err) {
          if (err?.code !== 404) throw err;
          // The folder vanished from Drive after the group was loaded —
          // counts as already deleted: drop the local state and continue.
          _groups.delete(row.id);
          if (db) {
            const { error } = await db.from('groups').delete().eq('id', row.id);
            if (error) console.warn('sharing: failed to drop row for missing group folder:', error.message);
            else await refreshGroupRows();
          } else {
            _groupRows = _groupRows.filter(r => r.id !== row.id);
          }
        }
      }
    },

    /**
     * Rename a group. Creator-only — throws otherwise.
     * The Drive folder is id-based (DeLaClaw-Shared-{groupId}), so only
     * group.json and the local groups row change. The group is
     * refreshed from Drive first (refreshGroupForWholeEdit) and only
     * the name is re-applied onto the adopted copy, so a roster change
     * flushed since this tab's last poll survives the rename.
     */
    async renameGroup(groupId, newName) {
      const e = _groups.get(groupId);
      if (!e) throw new Error(`Group ${groupId} not loaded`);
      await assertCreator(groupId);
      const name = String(newName ?? '').trim();
      if (!name) throw new Error('Group name cannot be empty');
      if (name.length > 60) throw new Error('Group name must be 60 characters or fewer');
      await refreshGroupForWholeEdit(e, groupId);
      if (name === e.group.name) return e.group; // no-op

      // Stage the new name before the upload (saveGroup serializes e.group);
      // a failed upload restores the previous name — read from the
      // refreshed copy above — so no half-renamed state survives locally.
      const prevName = e.group.name;
      e.group.name = name;
      try {
        await saveGroup(groupId);
      } catch (err) {
        e.group.name = prevName;
        throw err;
      }
      await _updateGroupRowName(groupId, name);
      // Calendar titles embed the group name: this event flows through
      // 'sharing-changed' → syncShared*, whose calendar fingerprint (which
      // includes the group name) marks every pointer in this group dirty and
      // drives the calendar sync directly — a rename writes no local row, so
      // no Drive flush would consume the dirty marks.
      emit('group-changed', { groupId, group: e.group });
      return e.group;
    },

    /**
     * Set or clear the group's avatar. Creator-only — throws otherwise.
     * The photo travels inline in group.json as a data URL (the field
     * the crop pipeline produces, allowlisted in sharing-interface.js:
     * group.json is remote content for every member, so nothing else —
     * no external URL, no SVG, nothing oversized — is ever staged);
     * null clears it. A NEW value must satisfy the current limits
     * (192×192, ≤40K chars — isGroupAvatarDataUrl's default cap); a
     * larger stored value is a legacy avatar, which renders as-is and
     * is migrated down by the creator's client on load
     * (maybeMigrateGroupAvatar), never accepted here. The group is refreshed from Drive first
     * (refreshGroupForWholeEdit) and only the avatar is re-applied
     * onto the adopted copy, so a roster change flushed since this
     * tab's last poll survives the set. A failed upload restores the
     * previous value — read from the refreshed copy — so no half-set
     * avatar survives locally.
     *
     * opts.expectedAvatar makes the write conditional (the avatar
     * migration passes the legacy value it downscaled): if the
     * refreshed copy no longer holds that exact value — the creator
     * set a new avatar from another tab while the caller worked —
     * the newer avatar wins: nothing is written, nothing is thrown,
     * and the group is returned as refreshed, so the caller can tell
     * from group.avatar ≠ dataUrl that its write did not land.
     */
    async setGroupAvatar(groupId, dataUrl, opts = {}) {
      const e = _groups.get(groupId);
      if (!e) throw new Error(`Group ${groupId} not loaded`);
      await assertCreator(groupId);
      if (dataUrl !== null && !isGroupAvatarDataUrl(dataUrl)) {
        throw new Error('Group avatar must be a JPEG data URL within the size limit');
      }
      await refreshGroupForWholeEdit(e, groupId);
      const prevAvatar = e.group.avatar ?? null;
      if (opts.expectedAvatar !== undefined && prevAvatar !== opts.expectedAvatar) return e.group; // avatar changed since the caller's read: keep the newer one
      if (dataUrl === prevAvatar) return e.group; // no-op
      e.group.avatar = dataUrl;
      try {
        await saveGroup(groupId);
      } catch (err) {
        e.group.avatar = prevAvatar;
        throw err;
      }
      await _updateGroupRowAvatar(groupId, dataUrl);
      emit('group-changed', { groupId, group: e.group });
      return e.group;
    },

    // ─── Membership ───

    /** Invite a user. Creator-only. Drive uses the email only for the permission grant;
     *  group.json stores an opaque member id + email hash + label, never the raw email. */
    async inviteUser(groupId, inviteTarget) {
      const e = _groups.get(groupId);
      if (!e) throw new Error(`Group ${groupId} not loaded`);
      await assertCreator(groupId);
      const tok = await token();
      const email = String(inviteTarget || '').trim();
      if (!email) throw new Error('Invite target required');

      // Member IDs are stable per email: the same person always maps to the same
      // ID. Refuse to invite someone who is already a joined or pending member —
      // checked against the in-memory roster before any Drive call, so a repeated
      // click can neither demote a joined member nor mint a duplicate invite.
      // The raw email is never persisted in group.json.
      const member_id = await memberIdFromEmail(email);
      const existing = e.group.members.find(m => m.member_id === member_id);
      if (existing && existing.role !== 'creator') {
        if (existing.status === 'joined') throw new Error(t('sharing.already_member', email));
        if (existing.status === 'pending') throw new Error(t('sharing.already_invited', email));
      }

      // Grant Drive editor access on the subfolder. The email is permission material only.
      const perm = await driveShareWithUser(tok, e.folderId, email, 'writer');
      // Snapshot the roster mutation so a failed group.json write can roll it
      // back: the invite is then exactly as if it never happened, and
      // retrying passes the duplicate-invite guard. (The Drive grant already
      // issued is left alone — the load-time permission audit reaps it if the
      // invite is never retried.)
      let undoRosterChange = null;
      if (existing && existing.role === 'creator') {
        // Inviting the creator's own address: nothing to change.
      } else if (existing) {
        // Re-invite (e.g. after a 'left' marker or a prior removal): reset to
        // a fresh pending invite on the same stable ID. invited_at is re-stamped
        // so the new invite is a newer generation than any prior join — see
        // resolveMemberStatusConflict.
        const prev = { ...existing };
        const invited_at = new Date().toISOString();
        existing.role = 'member';
        existing.status = 'pending';
        existing.left_at = null;
        existing.invited_at = invited_at;
        existing.joined_at = null;
        existing.display_name = null;
        existing.invited_label = fallbackDisplayName(email);
        existing.drive_permission_id = perm.id;
        markCreated(memberIntentsFor(e), member_id);
        undoRosterChange = () => { Object.assign(existing, prev); };
      } else {
        e.group.members.push({
          member_id,
          role: 'member',
          status: 'pending',
          display_name: null,
          invited_label: fallbackDisplayName(email),
          invited_at: new Date().toISOString(),
          joined_at: null,
          drive_permission_id: perm.id,
        });
        markCreated(memberIntentsFor(e), member_id);
        undoRosterChange = () => {
          e.group.members = e.group.members.filter(m => m.member_id !== member_id);
        };
      }
      try {
        await saveGroup(groupId);
      } catch (err) {
        undoRosterChange?.();
        discardIntent(memberIntentsFor(e), member_id);
        throw err;
      }

      emit('member-invited', { groupId, member_id });
      return { member_id };
    },

    /**
     * Share a Drive file (e.g. a list item attachment, which lives in the
     * uploader's own Drive) with every other joined member of the group,
     * as reader. Member emails are permission material: they are read at
     * runtime from group.json's permission list (the group folder's as
     * fallback — see driveListGroupAcl) and matched to the roster via
     * memberIdFromEmail — never stored, never returned.
     * Members who already have access are skipped. Returns the member_ids
     * the file was shared with; a group with no other joined members is
     * a no-op returning []. Any member may call it (the file is theirs);
     * only the creator path (invite/remove) is creator-gated.
     */
    async shareFileWithGroup(groupId, fileId, role = 'reader') {
      const e = _groups.get(groupId);
      if (!e) throw new Error(`Group ${groupId} not loaded`);
      const tok = await token();
      const myId = await currentMemberId(groupId).catch(() => null);
      const others = new Set((e.group.members || [])
        .filter(m => m.status === 'joined' && m.member_id !== myId)
        .map(m => m.member_id));
      if (others.size === 0) return [];
      // Skip members who already have access to this file — re-granting
      // is an error on some Drive responses. One list call, not one per member.
      const already = new Set();
      try {
        for (const p of await driveListPermissions(tok, fileId)) {
          if (p.type === 'user' && p.emailAddress) {
            const id = await memberIdFromEmail(p.emailAddress).catch(() => null);
            if (id) already.add(id);
          }
        }
      } catch { /* treat as none already shared */ }
      const aclPerms = await driveListGroupAcl(tok, e);
      const shared = [];
      for (const p of aclPerms || []) {
        if (p.type !== 'user' || !p.emailAddress) continue;
        const id = await memberIdFromEmail(p.emailAddress).catch(() => null);
        if (!id || !others.has(id) || already.has(id)) continue;
        await driveShareWithUser(tok, fileId, p.emailAddress, role);
        shared.push(id);
      }
      return shared;
    },

    /**
     * Revoke on unshare (v2.32.135): remove every other joined member's
     * reader access to one of MY files. Only the file owner can revoke,
     * so this only ever touches files I uploaded; another member's files
     * are never attempted. Best-effort per permission — a failed revoke
     * leaves that grant in place (the pre-existing behaviour) and is
     * logged, never thrown.
     */
    async revokeFileWithGroup(groupId, fileId, member_ids) {
      const e = _groups.get(groupId);
      if (!e || !fileId) return [];
      const tok = await token();
      if (!tok) return [];
      const myId = await currentMemberId(groupId).catch(() => null);
      if (!myId) return [];
      // With member_ids, only those members lose access — the rollback of
      // a partial share (v2.32.142) must not touch grants that predate the
      // share. Without it, every other joined member loses access (unshare).
      let others = new Set(otherJoinedMemberIds(e.group.members, myId));
      if (Array.isArray(member_ids)) {
        const wanted = new Set(member_ids);
        others = new Set([...others].filter(id => wanted.has(id)));
      }
      if (others.size === 0) return [];
      // The group members' emails, from the group ACL (group.json
      // first, the group folder as fallback — see driveListGroupAcl).
      const aclPerms = await driveListGroupAcl(tok, e);
      const idByEmail = new Map();
      for (const p of aclPerms || []) {
        if (p.type !== 'user' || !p.emailAddress) continue;
        const id = await memberIdFromEmail(p.emailAddress).catch(() => null);
        if (id && others.has(id)) idByEmail.set(p.emailAddress, id);
      }
      if (idByEmail.size === 0) return [];
      const filePerms = await driveListPermissions(tok, fileId);
      const emailByPerm = new Map((filePerms || []).filter(p => p && p.id).map(p => [p.id, p.emailAddress]));
      const revoked = [];
      for (const permId of revocablePermissionIds(filePerms, new Set(idByEmail.keys()))) {
        try {
          await driveRemovePermission(tok, fileId, permId);
          const member_id = idByEmail.get(emailByPerm.get(permId));
          if (member_id) revoked.push(member_id);
        } catch (err) {
          console.warn(`sharing: revoke failed for ${fileId} permission ${permId}:`, err);
        }
      }
      return [...new Set(revoked)];
    },

    /**
     * Join-backfill (v2.32.131): grant every currently-joined member reader
     * access to my own attachment files in this group. Called on group load
     * (covers members who joined while I was away) and when the poll spots
     * a fresh join. Idempotent — shareFileWithGroup skips members who already
     * have access — so re-running is a no-op for them. Best-effort: a file
     * whose grants fail is logged and left for the next load or join; the
     * member can still use Drive's request-access link.
     */
    async sweepAttachmentGrants(groupId) {
      const e = _groups.get(groupId);
      if (!e) return [];
      const myId = await currentMemberId(groupId).catch(() => null);
      if (!myId) return [];
      const granted = [];
      // Lists, TODOs and events carry attachments in the payload; habits
      // top-level (ownAttachmentFileIds reads both shapes). One pass per type.
      for (const type of ['lists', 'todos', 'habits', 'events']) {
        for (const fileId of ownAttachmentFileIds(e.typeData[type] || [], myId)) {
          try {
            granted.push(...await this.shareFileWithGroup(groupId, fileId, 'reader'));
          } catch (err) {
            console.warn(`sharing: attachment grant sweep failed for ${fileId}:`, err);
          }
        }
      }
      const memberIds = [...new Set(granted)];
      if (memberIds.length) {
        // The file owner should know the new member can now open their
        // files — surface it as a toast, not just a console line. Names
        // come from the group row; an unresolvable name falls back to the
        // listener showing the count instead.
        const members = memberIds.map(id => {
          return { id, name: memberDisplayNameFromRoster(e.group.members, id) };
        });
        emit('attachment-grants-swept', { groupId, group: e.group, members });
      }
      return memberIds;
    },

    /** Remove a member from a group. Creator-only. Reassigns the removed
     *  member's items to the creator, revokes Drive access, deletes the
     *  member row from group.json. The removed member's client detects the
     *  lost access on its next poll and purges its local pointers. */
    async removeUser(groupId, member_id) {
      const e = _groups.get(groupId);
      if (!e) throw new Error(`Group ${groupId} not loaded`);
      await assertCreator(groupId);
      const tok = await token();
      const member = e.group.members.find(m => m.member_id === member_id);
      if (!member) throw new Error('Member not found');
      if (member.role === 'creator') throw new Error('Cannot remove the creator');

      // 0. Wipe the pair's game files while the pair is still the
      // joined pair (the pair-epoch rule). Required: a failed reset
      // aborts the removal here, with the roster untouched, and
      // restore-on-failure writes back any file the wipe already
      // took — the games stand as they were, or the error names
      // the ones that could not be restored. The member must not
      // be removed while their games survive.
      await resetGroupGameFiles(groupId, { required: true });

      // 1. Reassign the removed member's items to the creator, so no ghost
      // creator IDs linger in the shared files. A rewrite failure aborts the
      // removal with nothing changed. updated_at is bumped so the new owner
      // wins any concurrent-edit merge.
      const creatorId = e.group.created_by || await currentMemberId(groupId);
      const now = new Date().toISOString();
      for (const type of ITEM_TYPES) {
        const items = e.typeData[type] || [];
        if (!items.some(item => item.created_by === member_id)) continue;
        for (const item of items) {
          if (item.created_by === member_id) {
            item.created_by = creatorId;
            item.updated_at = now;
          }
        }
        await saveTypedItems(groupId, type);
      }

      // 2. Revoke folder access.
      const permissionId = member.drive_permission_id || (member.member_id || '').replace(/^drive-perm-/, '');
      if (permissionId) await driveRemovePermission(tok, e.folderId, permissionId).catch(() => {});

      e.group.members = e.group.members.filter(m => m.member_id !== member_id);
      markDeleted(memberIntentsFor(e), member_id);
      await saveGroup(groupId);
      emit('member-removed', { groupId, member_id });
    },

    /** Update your own display name (pseudo) in a group. */
    async updateMyDisplayName(groupId, newName) {
      const e = _groups.get(groupId);
      if (!e) return;
      const currentMember = await getCurrentMemberInternal(groupId);
      if (!currentMember) return;
      const m = e.group.members.find(m => m.member_id === currentMember.member_id);
      if (m) m.display_name = newName;
      await saveGroup(groupId);
      emit('group-changed', { groupId, group: e.group });
    },

    // ─── Items ───

    async addItem(groupId, { id: presetId, item_type, payload, assignees = [], origin, onStaged } = {}) {
      const e = _groups.get(groupId);
      if (!e) throw new Error(`Group ${groupId} not loaded`);

      const member_id = await currentMemberId(groupId);
      if (!member_id) throw new Error('Current group member not found');
      const item = {
        id: presetId || crypto.randomUUID(),
        item_type,             // 'todo' | 'habit' | 'list_item'
        payload,               // mirrors the fields of the native type
        assignees,             // memberIds
        done: false,
        done_by: [],
        done_at: null,
        created_by: member_id,
        // Immutable routing origin (js/shared-routing.js): top-level,
        // never in the payload edits replace wholesale, and the member
        // half stamped here — the adapter is the one place that knows
        // it authoritatively. Events carry no bucket and pass none.
        ...(origin ? { origin: { member_id, bucket_id: origin.bucket_id || null, bucket_name: typeof origin.bucket_name === 'string' ? origin.bucket_name : '' } } : {}),
        created_at: new Date().toISOString(),
        shared_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      const key = typeKey(item_type);
      if (!e.typeData[key]) e.typeData[key] = [];
      e.typeData[key].push(item);
      const intents = intentStateFor(e, key);
      const prevIntents = snapshotIntents(intents, item.id);
      markCreated(intents, item.id);
      // Fires after the item is staged in memory, before the Drive upload —
      // lets callers render optimistically without waiting for the network.
      if (typeof onStaged === 'function') onStaged(item);
      try {
        await scheduleSharedFlush(groupId, key);
      } catch (err) {
        removeStagedById(e, key, item.id);
        restoreIntents(intents, item.id, prevIntents);
        throw err;
      }
      emit('item-added', { groupId, item });
      return item;
    },

    async updateItem(groupId, itemId, changes, { onStaged } = {}) {
      const e = _groups.get(groupId);
      if (!e) throw new Error(`Group ${groupId} not loaded`);

      // Find item across all type files
      let item = null;
      let key = null;
      for (const type of ITEM_TYPES) {
        item = (e.typeData[type] || []).find(i => i.id === itemId);
        if (item) { key = type; break; }
      }
      if (!item) throw new Error(`Item ${itemId} not found`);

      const prev = { ...item };
      const stagedAt = new Date().toISOString();
      const mkey = _mutationKey(groupId, key, itemId);
      Object.assign(item, changes, { updated_at: stagedAt });
      if (typeof onStaged === 'function') onStaged(item);
      const entry = _mutationQueue.enqueue(mkey, {
        restore: () => {
          // The array may have been replaced since staging — restore into the current holder.
          const cur = (e.typeData[key] || []).find(i => i.id === itemId);
          if (cur) {
            for (const k of Object.keys(cur)) if (!(k in prev)) delete cur[k];
            Object.assign(cur, prev);
          }
        },
        replay: () => {
          const cur = (e.typeData[key] || []).find(i => i.id === itemId);
          if (cur) Object.assign(cur, changes, { updated_at: stagedAt });
        },
      });
      // Emit at staging time (not post-flush): the debounced upload lands
      // seconds later, and a late emit would round-trip through
      // sharing-changed -> sync -> refresh, tearing down in-flight edits.
      emit('item-updated', { groupId, item });
      await _mutationQueue.runSerialized(mkey, entry, () => scheduleSharedFlush(groupId, key));
      return item;
    },

    async deleteItem(groupId, itemId, { onStaged } = {}) {
      const e = _groups.get(groupId);
      if (!e) throw new Error(`Group ${groupId} not loaded`);

      for (const type of ITEM_TYPES) {
        const arr = e.typeData[type] || [];
        const idx = arr.findIndex(i => i.id === itemId);
        if (idx >= 0) {
          const intents = intentStateFor(e, type);
          const prevIntents = snapshotIntents(intents, itemId);
          const [removed] = arr.splice(idx, 1);
          markDeleted(intents, itemId);
          if (typeof onStaged === 'function') onStaged({ groupId, itemId });
          try {
            await scheduleSharedFlush(groupId, type);
          } catch (err) {
            const cur = e.typeData[type] || [];
            if (!cur.some(i => i.id === itemId)) cur.splice(Math.min(idx, cur.length), 0, removed);
            restoreIntents(intents, itemId, prevIntents);
            throw err;
          }
          break;
        }
      }
      emit('item-deleted', { groupId, itemId });
    },

    /**
     * Complete a shared item.
     * @param {string[]} doneBy — emails of who did it; defaults to current user
     */
    async completeItem(groupId, itemId, doneBy, opts) {
      const normalizedDoneBy = (Array.isArray(doneBy) ? doneBy : [doneBy]).filter(Boolean);
      if (!normalizedDoneBy.length) {
        const member_id = await currentMemberId(groupId);
        if (member_id) normalizedDoneBy.push(member_id);
      }
      return this.updateItem(groupId, itemId, {
        done: true,
        done_by: normalizedDoneBy,
        done_at: new Date().toISOString(),
      }, opts);
    },

    async uncompleteItem(groupId, itemId, opts) {
      return this.updateItem(groupId, itemId, { done: false, done_by: [], done_at: null }, opts);
    },

    // ─── Shared Habits (new format) ───

    /**
     * Add a shared habit to a group's habits.json.
     * Uses the new format: { id, item_type:'habit', name, frequency_rule,
     * creator_category, created_by, completions:[] }
     */
    async addSharedHabit(groupId, habitData, { onStaged } = {}) {
      const e = _groups.get(groupId);
      if (!e) throw new Error(`Group ${groupId} not loaded`);
      // The habit may be old; shared_at is when it entered the group.
      habitData.shared_at = new Date().toISOString();
      // Complete the routing origin the share site started, with the
      // member id only the adapter can state — a habit whose actor
      // never resolved (created_by '') still routes by its stamp.
      if (habitData.origin && !habitData.origin.member_id) {
        const member_id = await currentMemberId(groupId).catch(() => null);
        if (member_id) habitData.origin = { ...habitData.origin, member_id };
      }
      if (!e.typeData.habits) e.typeData.habits = [];
      e.typeData.habits.push(habitData);
      const intents = intentStateFor(e, 'habits');
      const prevIntents = snapshotIntents(intents, habitData.id);
      markCreated(intents, habitData.id);
      if (typeof onStaged === 'function') onStaged(habitData);
      try {
        await scheduleSharedFlush(groupId, 'habits');
      } catch (err) {
        removeStagedById(e, 'habits', habitData.id);
        restoreIntents(intents, habitData.id, prevIntents);
        throw err;
      }
      emit('item-added', { groupId, item: habitData });
      return habitData;
    },

    /**
     * Update a shared habit in a group's habits.json.
     * Merges `changes` into the habit with matching id.
     */
    async updateSharedHabit(groupId, sharedId, changes, { onStaged } = {}) {
      const e = _groups.get(groupId);
      if (!e) throw new Error(`Group ${groupId} not loaded`);
      const items = e.typeData.habits || [];
      const item = items.find(h => h.id === sharedId);
      if (!item) throw new Error(`Shared habit ${sharedId} not found`);
      const prev = { ...item };
      const stagedAt = new Date().toISOString();
      const mkey = _mutationKey(groupId, 'habits', sharedId);
      Object.assign(item, changes, { updated_at: stagedAt });
      if (typeof onStaged === 'function') onStaged(item);
      const entry = _mutationQueue.enqueue(mkey, {
        restore: () => {
          const cur = (e.typeData.habits || []).find(h => h.id === sharedId);
          if (cur) {
            for (const k of Object.keys(cur)) if (!(k in prev)) delete cur[k];
            Object.assign(cur, prev);
          }
        },
        replay: () => {
          const cur = (e.typeData.habits || []).find(h => h.id === sharedId);
          if (cur) Object.assign(cur, changes, { updated_at: stagedAt });
        },
      });
      // Emit at staging time (not post-flush): the debounced upload lands
      // seconds later, and a late emit would round-trip through
      // sharing-changed -> sync -> refresh, tearing down in-flight edits.
      emit('item-updated', { groupId, item });
      await _mutationQueue.runSerialized(mkey, entry, () => scheduleSharedFlush(groupId, 'habits'));
      return item;
    },

    /**
     * Delete a shared habit from a group's habits.json.
     */
    async deleteSharedHabit(groupId, sharedId, { onStaged } = {}) {
      const e = _groups.get(groupId);
      if (!e) throw new Error(`Group ${groupId} not loaded`);
      const items = e.typeData.habits || [];
      const idx = items.findIndex(h => h.id === sharedId);
      if (idx >= 0) {
        const intents = intentStateFor(e, 'habits');
        const prevIntents = snapshotIntents(intents, sharedId);
        const [removed] = items.splice(idx, 1);
        markDeleted(intents, sharedId);
        if (typeof onStaged === 'function') onStaged({ groupId, itemId: sharedId });
        try {
          await scheduleSharedFlush(groupId, 'habits');
        } catch (err) {
          const cur = e.typeData.habits || [];
          if (!cur.some(h => h.id === sharedId)) cur.splice(Math.min(idx, cur.length), 0, removed);
          restoreIntents(intents, sharedId, prevIntents);
          throw err;
        }
      }
      emit('item-deleted', { groupId, itemId: sharedId });
    },

    /**
     * Add a completion to a shared habit on Drive.
     */
    async addSharedHabitCompletion(groupId, sharedId, completion, { onStaged, next_due, is_finished } = {}) {
      const e = _groups.get(groupId);
      if (!e) throw new Error(`Group ${groupId} not loaded`);
      const items = e.typeData.habits || [];
      const item = items.find(h => h.id === sharedId);
      if (!item) throw new Error(`Shared habit ${sharedId} not found`);
      if (!item.completions) item.completions = [];
      const prevCompletions = item.completions.slice();
      const prevNextDue = item.next_due;
      const prevFinished = item.is_finished;
      const prevUpdatedAt = item.updated_at;
      const stagedAt = new Date().toISOString();
      const mkey = _mutationKey(groupId, 'habits', sharedId);
      item.completions.push(completion);
      // Optional: publish the recomputed next_due in the same staged mutation
      // so the whole Done lands in one debounced upload instead of two.
      if (next_due !== undefined) item.next_due = next_due;
      if (is_finished !== undefined) item.is_finished = is_finished;
      item.updated_at = stagedAt;
      if (typeof onStaged === 'function') onStaged(item);
      const entry = _mutationQueue.enqueue(mkey, {
        restore: () => {
          const cur = (e.typeData.habits || []).find(h => h.id === sharedId);
          if (cur) {
            cur.completions = prevCompletions;
            cur.next_due = prevNextDue;
            cur.is_finished = prevFinished;
            cur.updated_at = prevUpdatedAt;
          }
        },
        replay: () => {
          const cur = (e.typeData.habits || []).find(h => h.id === sharedId);
          if (cur) {
            cur.completions.push(completion);
            if (next_due !== undefined) cur.next_due = next_due;
            if (is_finished !== undefined) cur.is_finished = is_finished;
            cur.updated_at = stagedAt;
          }
        },
      });
      // Emit at staging time (not post-flush): the debounced upload lands
      // seconds later, and a late emit would round-trip through
      // sharing-changed -> sync -> refresh, tearing down in-flight edits.
      emit('item-updated', { groupId, item });
      await _mutationQueue.runSerialized(mkey, entry, () => scheduleSharedFlush(groupId, 'habits'));
      return item;
    },

    /**
     * Get all shared habits across all groups (new format).
     * Returns items with group_id / group_name annotated.
     */
    getAllSharedHabits() {
      const out = [];
      for (const e of _groups.values()) {
        for (const item of (e.typeData.habits || [])) {
          if (item.item_type === 'habit' && item.completions !== undefined) {
            out.push({ ...item, group_id: e.group.id, group_name: e.group.name });
          }
        }
      }
      return out;
    },

    getAllSharedTodos() {
      return this.getAllSharedItems('todo');
    },

    getAllSharedListItems() {
      return this.getAllSharedItems('list_item');
    },

    getAllSharedEvents() {
      return this.getAllSharedItems('event');
    },

    /**
     * True while this tab has staged the item but no upload has acknowledged
     * it yet. Views use it to tell "being shared right now" apart from "new
     * from another member" when creating local pointers.
     */
    hasPendingCreate(groupId, itemId) {
      return hasPendingCreate(groupId, itemId);
    },

    /** Get items for one group, optionally filtered by type. */
    getItems(groupId, itemType) {
      const e = _groups.get(groupId);
      if (!e) return [];
      if (itemType) {
        const key = typeKey(itemType);
        return [...(e.typeData[key] || [])];
      }
      const out = [];
      for (const type of ITEM_TYPES) out.push(...(e.typeData[type] || []));
      return out;
    },

    /** Get all shared items across all groups, annotated with group_id / group_name. */
    getAllSharedItems(itemType) {
      const out = [];
      for (const e of _groups.values()) {
        const types = itemType ? [typeKey(itemType)] : ITEM_TYPES;
        for (const type of types) {
          for (const item of (e.typeData[type] || [])) {
            out.push({ ...item, group_id: e.group.id, group_name: e.group.name });
          }
        }
      }
      return out;
    },

    // ─── Group messages ───
    // The engine's surface, whole (js/group-messages.js; the interface
    // documents each call). Views talk to state.sharing, never to the
    // engine directly.

    getMessages: (groupId) => _messaging.getMessages(groupId),
    sendMessage: (groupId, text, opts) => _messaging.sendMessage(groupId, text, opts),
    retryMessage: (groupId, messageId) => _messaging.retryMessage(groupId, messageId),
    editMessage: (groupId, messageId, text, opts) => _messaging.editMessage(groupId, messageId, text, opts),
    deleteMessage: (groupId, messageId, opts) => _messaging.deleteMessage(groupId, messageId, opts),
    getReadCursors: (groupId) => _messaging.getReadCursors(groupId),
    getMyReadCursor: (groupId) => _messaging.getMyReadCursor(groupId),
    getUnreadCount: (groupId) => _messaging.getUnreadCount(groupId),
    markMessagesRead: (groupId, messageId) => _messaging.markMessagesRead(groupId, messageId),
    pollGroupMessages: (groupId) => _messaging.pollGroupMessages(groupId),
    startMessagePolling: (groupId) => _messaging.startMessagePolling(groupId),
    stopMessagePolling: () => _messaging.stopMessagePolling(),

    // ─── Group games ───
    // The engine's surface (js/group-games.js; the interface
    // documents each call).

    getGroupGame: (groupId, game) => _games.getGroupGame(groupId, game),
    uploadGroupGame: (groupId, game, next, opts) => _games.uploadGroupGame(groupId, game, next, opts),
    // The fast loop's single-file poll: the same metadata-first
    // check the 15s poll runs over all three files, for one.
    pollGroupGame: async (groupId, game) => {
      const fileKey = GAME_FILES[game];
      if (!fileKey) return false;
      return _pollGameFile(await token(), groupId, fileKey);
    },

    // ─── Polling ───

    startPolling() {
      if (_pollTimer) return;
      _pollTimer = setInterval(() => this.poll().catch(e => console.warn('sharing poll:', e)), POLL_MS);
    },

    stopPolling() {
      if (_pollTimer) { clearInterval(_pollTimer); _pollTimer = null; }
    },

    /** Force-save all groups and their items to Drive. */
    async forceSave() {
      // Flush only what is actually dirty. group.json mutations (join, leave,
      // rename) save immediately via saveGroup — never debounced — so there
      // is nothing to flush for them here. Re-uploading clean files would
      // make Disconnect take ~10s+ with zero pending changes. Joined groups
      // flush like owned ones: only dirty item files are written, members
      // hold writer access to them, and the debounced flush already writes
      // them — skipping them here lost exactly the mutation staged inside
      // the debounce window before a tab hide or close.
      // Best-effort, unlike the debounced flush: the pre-flush download and
      // reconcile still run, but a transient download failure uploads blind
      // rather than deferring to a retry that tab close or disconnect would
      // clear (see reconcileAndUploadGroupFile). Sharing uploads carry no
      // keepalive, so beforeunload remains unreliable either way; the
      // tab-hide flush is the one that usually lands.
      for (const [groupId] of _groups) {
        for (const type of [...ITEM_TYPES, ...MESSAGE_FILES]) {
          const key = _sharedFlushKey(groupId, type);
          // Cancel any pending debounce and flush dirty types now; the
          // flush settles the waiters attached to it.
          if (_sharedFlushTimers.has(key)) {
            clearTimeout(_sharedFlushTimers.get(key));
            _sharedFlushTimers.delete(key);
          }
          if (_sharedDirty.has(key) || (_sharedWaiters.get(key) || []).length) {
            // An upload failure is settled inside the flush (its waiters
            // reject, nothing throws); this guard is for anything
            // unexpected around it, so one bad group or type can never
            // skip the groups still to flush.
            try {
              await _runSharedFlush(groupId, type, { bestEffort: true });
            } catch (err) {
              console.warn(`sharing: force-save flush failed for ${groupId} ${type}:`, err);
            }
          }
        }
        // Game uploads are never staged-and-dirty — they run
        // immediately — so there is nothing new to flush here; what
        // force-save owes them is waiting out one already in flight,
        // so a tab closing on a just-played move gives its upload
        // the chance to land.
        for (const fileKey of GAME_FILE_KEYS) {
          const inFlight = _sharedFlushing.get(_sharedFlushKey(groupId, fileKey));
          if (inFlight) await inFlight;
        }
      }
    },

    async poll() {
      // Single-flight: a poll that overruns the 15s interval must not run
      // concurrently with the next tick — two overlapping polls could load
      // the same newly discovered group twice and emit duplicate events.
      // A skipped tick simply waits for the next one.
      if (_pollRunning) {
        console.debug('sharing poll: previous poll still running, skipping tick');
        return false;
      }
      _pollRunning = true;
      try {
        // Arrow function so `this` (the adapter) is inherited unchanged.
        const pollOnce = async () => {
          const tok = await token();
          let changed = false;
          const staleGroupIds = [];  // groups to remove after iteration

          // Our own member ID, so the poll never announces our own join back to us.
          const me = await ensureUser().catch(() => null);
          const selfMemberId = me?.email ? await memberIdFromEmail(me.email).catch(() => null) : null;

          // Re-read group rows: the Drive adapter's table poll may have picked
          // up a join/unjoin/group-creation from another device since the last cycle.
          await refreshGroupRows();

          // Discover groups created or joined on another device since the last
          // cycle: load any table row not yet in memory (same loading as loadAll,
          // isolated per group so one bad row can't break the poll). Newly loaded
          // groups join the per-group loop below and announce themselves with
          // 'group-discovered' so the UI updates live. Skipped until the initial
          // load completes to avoid racing loadAll.
          if (_loaded) {
            for (const row of _groupRows) {
              if (!row?.id || _groups.has(row.id)) continue;
              const skipName = row.name || _storedGroupName(row.id) || row.id;
              try {
                if (row.kind === 'created') {
                  const folder = await driveFindFolder(tok, GROUP_PREFIX + row.id, null);
                  if (!folder) {
                    _skippedGroups.set(row.id, { name: skipName });
                    continue;
                  }
                  await loadGroup(folder.id, row.id, { owned: true });
                } else if (row.kind === 'joined') {
                  try {
                    if (row.file_ids) await loadGroupWithIds(row.folder_id, row.id, row.file_ids);
                    else await loadGroup(row.folder_id, row.id);
                  } catch (err) {
                    if (isDefiniteAccessLoss(err)) {
                      await this.handleStaleGroup(row.id);
                      changed = true;
                      continue;
                    }
                    throw err;
                  }
                } else {
                  continue;
                }
                if (_groups.has(row.id)) {
                  _skippedGroups.delete(row.id);
                  changed = true;
                  // 'group-discovered', not 'group-created': the Group tab
                  // auto-selects on 'group-created', which must stay reserved for
                  // a group created on this device.
                  await _messaging.prime([row.id]).catch(() => {});
                  emit('group-discovered', { group: _groups.get(row.id).group });
                }
              } catch (err) {
                console.warn(`sharing poll discover group ${row.id}:`, err);
                _skippedGroups.set(row.id, { name: skipName });
              }
            }
          }

          for (const [groupId, e] of _groups) {
            // Poll per-type files
            for (const type of ITEM_TYPES) {
              // Skip types with unflushed local changes or an upload in flight —
              // same rule as the personal tables (js/adapters/drive.js): the
              // debounced flush owns the file until it settles, and its own
              // pre-flush download is what reconciles the remote meanwhile.
              const fkey = _sharedFlushKey(groupId, type);
              if (_sharedDirty.has(fkey) || _sharedFlushing.has(fkey)) continue;
              const meta = e.typeMeta[type];
              if (!meta?.fileId) {
                // For joined groups without a file ID, skip (can't discover by search under drive.file)
                if (e.joinedViaLink) continue;
                // Check if file was created by another user since last poll
                try {
                  const file = await driveFindFile(tok, e.folderId, `${type}.json`);
                  if (file) {
                    const { data, etag } = await driveDownload(tok, file.id);
                    e.typeData[type] = reconcileItems(e.typeData[type] || [], Array.isArray(data) ? data : [], intentStateFor(e, type));
                    e.typeMeta[type] = { fileId: file.id, etag, modifiedTime: file.modifiedTime, size: Number(file.size || 0), md5Checksum: file.md5Checksum };
                    changed = true;
                  }
                } catch (err) { console.warn(`sharing poll discover ${type} ${groupId}:`, err); }
                continue;
              }
              try {
                const fileMeta = await driveFileMeta(tok, meta.fileId);
                if (driveFileChanged(fileMeta, meta)) {
                  const { data, etag } = await driveDownload(tok, meta.fileId);
                  const remote = Array.isArray(data) ? data : [];
                  const itemsChanged = _itemsChangedDrive(e.typeData[type] || [], remote);
                  if (itemsChanged) {
                    e.typeData[type] = reconcileItems(e.typeData[type] || [], remote, intentStateFor(e, type));
                  }
                  // Seen either way: an identical rewrite is downloaded
                  // once, not on every tick (see recordSeenVersion).
                  recordSeenVersion(e.typeMeta[type], etag, fileMeta);
                  if (itemsChanged) {
                    changed = true;
                    emit('items-changed', { groupId, type, items: e.typeData[type] });
                  }
                }
              } catch (err) { console.warn(`sharing poll ${type} ${groupId}:`, err); }
            }

            // The conversation, on the same tick and the same rules as
            // the item files — metadata first, changed files only. An
            // open conversation polls its own group faster (4s, the
            // engine's timer); this is what keeps unread counts honest
            // for every other group.
            if (await _pollMessageFiles(groupId, tok)) changed = true;

            // The game files ride the same tick: their metadata is
            // what makes an opponent's move (and a roster change that
            // strands a record) visible within one poll cycle.
            if (await _pollGameFiles(groupId, tok)) changed = true;

            // Poll group.json (membership changes)
            if (e.gMeta.fileId) {
              try {
                const meta = await driveFileMeta(tok, e.gMeta.fileId);
                if (driveFileChanged(meta, e.gMeta)) {
                  const { data, etag } = await driveDownload(tok, e.gMeta.fileId);
                  const normalizedGroup = data ? await normalizeGroup(data, groupId) : null;
                  if (normalizedGroup && !deepEqual(normalizedGroup, e.group)) {
                    // Members who just joined (pending → joined since our last
                    // view): announce them so the UX can toast. Diffed before the
                    // local state is overwritten; our own member ID is excluded.
                    const wasJoined = new Set((e.group.members || [])
                      .filter(m => m.status === 'joined').map(m => m.member_id));
                    const freshJoins = (normalizedGroup.members || []).filter(m =>
                      m.status === 'joined' && m.member_id && !wasJoined.has(m.member_id) && m.member_id !== selfMemberId);
                    // Intent-aware roster: rows this tab created but hasn't
                    // flushed yet survive the overwrite, so a poll landing
                    // mid-upload can't drop them; everything else takes the
                    // remote version.
                    const members = reconcileMembers(
                      e.group.members || [], normalizedGroup.members || [], memberIntentsFor(e));
                    // A creator-side rename arrives here: persist the new name on
                    // the local groups row so name lookups stay correct even when
                    // the Drive folder is unreachable.
                    const nameChanged = normalizedGroup.name && normalizedGroup.name !== e.group.name;
                    // The same for a creator-side avatar change (set or cleared).
                    const avatarChanged = (normalizedGroup.avatar ?? null) !== (e.group.avatar ?? null);
                    Object.assign(e.group, normalizedGroup);
                    e.group.members = members;
                    if (nameChanged) await _updateGroupRowName(groupId, normalizedGroup.name);
                    if (avatarChanged) await _updateGroupRowAvatar(groupId, normalizedGroup.avatar ?? null);
                    // A legacy oversized avatar arriving into memory is
                    // the creator-side migration's second trigger (the
                    // first is load): gated on the value having changed,
                    // so an unchanged poll tick never re-checks it.
                    if (avatarChanged) maybeMigrateGroupAvatar(groupId);
                    changed = true;
                    emit('group-changed', { groupId, group: e.group });
                    for (const m of freshJoins) emit('member-joined', { groupId, group: e.group, member: m });
                    // Join-backfill: the fresh joiners can now open my files
                    // attached before they joined. Fire-and-forget — the poll
                    // must not wait on Drive grants.
                    if (freshJoins.length) this.sweepAttachmentGrants(groupId).catch(err => console.warn(`sharing: attachment grant sweep failed for ${groupId}:`, err));
                  }
                  // Seen either way, and only once the change above has
                  // been applied — a throw before here leaves the version
                  // unrecorded, so the next poll retries it.
                  recordSeenVersion(e.gMeta, etag, meta);
                }
              } catch (err) {
                // Group files unreachable. A definite access loss (member removed
                // or group deleted) queues the group for cleanup; anything else —
                // throttled or unknown-reason 403s, 5xx, network blips — is
                // transient and retried on the next poll.
                if (isDefiniteAccessLoss(err)) {
                  staleGroupIds.push(groupId);
                } else {
                  console.warn(`sharing poll group ${groupId}:`, err);
                }
              }
            }

            // Creator-side: process 'left' markers — revoke those members' Drive
            // access (only the folder owner can) and clear the entries.
            try {
              if (await isCreatorOf(groupId)) await revokeLeftMembers(groupId, tok);
            } catch (err) { console.warn(`sharing poll revoke-left ${groupId}:`, err); }
          }

          // Clean up groups whose files are gone (group deleted, or we were removed)
          if (staleGroupIds.length) {
            for (const gid of staleGroupIds) {
              await this.handleStaleGroup(gid);

            }
            changed = true;
          }

          return changed;
        };
        return await pollOnce();
      } finally {
        _pollRunning = false;
      }
    },

    /**
     * Clean up a group whose folder became unreachable (member removed or
     * group deleted): drop it from memory and purge the groups-table row.
     * Local item pointers are deleted outright via 'sharing-group-purge-items'
     * (handled in main.js — the adapter has no db access). Shared by the poll
     * and by loadAll: a joined group that fails to load with a definite
     * access loss never reaches the poll, so it is cleaned up at startup
     * instead.
     */
    async handleStaleGroup(groupId) {
      const row = _groupRows.find(r => r.id === groupId);
      // Live group data first, then the name stored in the groups table
      // row (survives an unreachable folder).
      const groupName = _groups.get(groupId)?.group?.name || row?.name || groupId;
      _groups.delete(groupId);
      _skippedGroups.delete(groupId); // cleanup beats a transient skip mark
      emit('group-deleted', { groupId });
      // Handled in main.js via state.db (the adapter has no db access).
      try { document.dispatchEvent(new CustomEvent('sharing-group-purge-items', { detail: { groupId } })); } catch {}
      try { document.dispatchEvent(new CustomEvent('sharing-group-removed-remotely', { detail: { groupName } })); } catch {}
      // Purge the groups-table row
      if (db) {
        const { error } = await db.from('groups').delete().eq('id', groupId);
        if (error) console.warn('sharing: purge groups-row delete failed:', error.message);
        await refreshGroupRows();
      } else {
        _groupRows = _groupRows.filter(r => r.id !== groupId);
      }
    },

    // ─── Events ───

    /** Register a listener. Returns an unsubscribe function. */
    onUpdate(fn) {
      _listeners.push(fn);
      return () => { _listeners = _listeners.filter(f => f !== fn); };
    },

    /** True while a sharing upload is staged/debounced/in-flight (sync bar). */
    hasPendingUploads,

    // ─── Link join ───

    /** Try to join a shared group by direct folder access (needs full Drive scope).
     *  Returns the group object on success, null when the grant is insufficient
     *  (the caller falls back to the Picker). Failures once the full file set
     *  is confirmed — unreadable files, no pending invite, pointer/re-upload
     *  failure — are NOT picker-fixable, so they propagate to the caller
     *  instead of misrouting to the Picker. */
    async tryDirectJoin(folderId) {
      const tok = await token();
      let fileIds;
      try {
        const children = await driveListChildren(tok, folderId);
        if (children.length === 0) return null;
        fileIds = this.mapDocsToFileIds(children);
      } catch {
        return null; // permission denied → Picker supplies the missing access
      }
      // Incomplete grant → Picker (it supplies the missing file access). This
      // check lives here — not just in joinWithFileIds — so a partial grant
      // still falls back instead of surfacing an inline error.
      const missing = REQUIRED_GROUP_FILES.filter(k => !fileIds[k]);
      if (missing.length > 0) return null;
      // Full access confirmed: downstream failures are not picker-fixable.
      return this.joinWithFileIds(folderId, fileIds);
    },

    /** Join a shared group using explicit file IDs (from Picker or direct access).
     *  Requires a matching pending invite (by email hash) — Drive access alone is not enough.
     *  @param {string} folderId — the shared subfolder ID
     *  @param {Object} fileIds — Drive file IDs keyed by every getRequiredGroupFiles() entry (group, todos, habits, lists, the extra_* placeholders, messages, games)
     *  @param {Object} [opts] — { display_name } pseudo chosen by the joiner */
    async joinWithFileIds(folderId, fileIds, opts = {}) {
      // Gate the join on the full file set: flipping to 'joined' with only a
      // partial grant (e.g. group.json alone) would leave item sync broken with
      // no recovery except leave + rejoin. The direct-join path checks the file
      // set itself before calling here (incomplete grant → Picker fallback),
      // so this throw is a backstop: in the Picker path it surfaces as an
      // inline error in the confirm modal.
      const missing = REQUIRED_GROUP_FILES.filter(k => !fileIds?.[k]);
      if (missing.length > 0) {
        throw new Error(
          `Cannot join group: missing files: ${missing.map(k => `${k}.json`).join(', ')}`
        );
      }
      const tok = await token();
      const user = await ensureUser();

      // Read group.json to get groupId
      let groupId, groupData;
      if (fileIds.group) {
        const { data } = await driveDownload(tok, fileIds.group);
        groupData = data;
        groupId = data?.id;
      }
      if (!groupId) throw new Error('Could not read group metadata');

      // Already loaded?
      if (_groups.has(groupId)) {
        emit('group-joined', { groupId, group: _groups.get(groupId).group });
        return _groups.get(groupId).group;
      }

      // Load group data using explicit file IDs. The entry is held locally and
      // published to _groups only once the pointer below is persisted: a failed
      // join must not arm the already-loaded shortcut, so a retry re-runs the
      // full join instead of toasting "joined" for a partial join.
      const e = await loadGroupWithIds(folderId, groupId, fileIds, { cache: false });

      // Pending-invite gate: only a member with a matching pending invite may join.
      // Member IDs are deterministic per email, so the joiner matches their own row directly.
      if (e) {
        const selfId = await memberIdFromEmail(user.email);
        const member = e.group.members.find(m => m.status === 'pending' && m.member_id === selfId);
        if (!member) throw new Error('No pending invite for this account');

        // Persist the pointer BEFORE flipping to joined: if the group.json
        // re-upload below fails, the join stays retryable (re-pasting the
        // code finds the still-pending row), whereas a flipped group.json
        // with no pointer row is unrecoverable.
        // member_id identifies this client's own membership row. The row id is
        // the group id: the Drive adapter's poll reconciliation is keyed on id
        // with newer updated_at winning, which preserves the old
        // union-by-folderId conflict behavior across devices.
        const now = new Date().toISOString();
        // name is stored in the pointer so the deleted/skipped notices can name
        // the group even when its Drive folder is unreachable (no group.json).
        const entry = { id: groupId, kind: 'joined', folder_id: folderId, name: groupData?.name || null, file_ids: fileIds, member_id: member.member_id, joined_at: now, updated_at: now };
        if (db) {
          const { error } = await db.from('groups').upsert(entry, { onConflict: 'id' });
          if (error) throw new Error(`join: failed to persist joined group: ${error.message}`);
          await refreshGroupRows();
        } else {
          const existing = _groupRows.findIndex(j => j.folder_id === folderId || j.id === groupId);
          if (existing >= 0) _groupRows[existing] = entry;
          else _groupRows.push(entry);
        }

        // Publish to _groups only now that the pointer is persisted.
        _groups.set(groupId, e);

        member.status = 'joined';
        member.joined_at = now;
        const pseudo = String(opts?.display_name || '').trim();
        member.display_name = pseudo || user.name || fallbackDisplayName(user.email);
        markCreated(memberIntentsFor(e), member.member_id);
        await saveGroup(groupId);

        // The flip landed: reset any game file a previous roster
        // left behind, stamped now with the pair this join just
        // formed (the pair-epoch rule). Best-effort — the join
        // itself has completed, and the engine's self-heal is the
        // backstop for a reset that does not land.
        await resetGroupGameFiles(groupId, { onlyStalePair: true });
      }

      const group = _groups.get(groupId)?.group;
      emit('group-joined', { groupId, group });
      this.startPolling();
      return group;
    },

    /** Leave a joined group (removes the groups-table row + group.json). */
    // reconnectGroup is a no-op for Drive (kept for adapter interface parity)
    async reconnectGroup() { return null; },

    async unjoinGroup(groupId, opts = {}) {
      // Mark self as 'left' in remote group.json. Best-effort by default;
      // pass { strict: true } (account-deletion flow) to throw on failure.
      // The entry is kept — not deleted — so the creator's next poll can
      // revoke this member's Drive permission (only the folder owner can
      // revoke it) before clearing the entry.
      const e = _groups.get(groupId);
      if (opts.strict && !e) throw new Error(`Group ${groupId} is not loaded`);
      if (e) {
        // Wipe the pair's game files BEFORE the 'left' flip, while
        // this member is still a joined member of the pair being
        // wiped (the pair-epoch rule). Best-effort like the flip
        // itself — also in strict mode: the account-deletion path
        // must not gain a new abort source here, and the remaining
        // member's client heals a file the wipe missed.
        await resetGroupGameFiles(groupId);
        try {
          const currentMember = await getCurrentMemberInternal(groupId);
          const self = currentMember && (e.group.members || []).find(m => m.member_id === currentMember.member_id);
          if (self) {
            self.status = 'left';
            self.left_at = new Date().toISOString();
            await saveGroup(groupId);
          }
        } catch (err) {
          if (opts.strict) throw err;
          console.warn('sharing: unjoin group.json update failed (non-fatal):', err);
        }
      }
      if (db) {
        const { error } = await db.from('groups').delete().eq('id', groupId);
        if (error) {
          if (opts.strict) throw new Error(`Could not remove the local group record: ${error.message}`);
          console.warn('sharing: unjoin groups-row delete failed:', error.message);
        }
        await refreshGroupRows();
      } else {
        _groupRows = _groupRows.filter(r => r.id !== groupId);
      }
      _groups.delete(groupId);
      emit('group-left', { groupId });
      // Purge the member's still-shared pointers outright. The orphan dialog
      // that used to offer unlinking them is gone; kept copies were already
      // converted to personal by the leave dialog before this ran.
      try { document.dispatchEvent(new CustomEvent('sharing-group-purge-items', { detail: { groupId } })); } catch {}
    },

    /**
     * Leave every joined group. Used by the account-deletion flow: any
     * failure throws and aborts the wipe. Unlike the interactive leave,
     * there is no keep-copies dialog — shared pointers are purged outright
     * (personal data is wiped right after anyway). The Drive permission
     * itself is revoked on the creator's next poll; "left" here means the
     * flip and the local purge landed.
     */
    async leaveJoinedGroups() {
      await refreshGroupRows();
      for (const row of _joinedRows()) {
        if (!_groups.has(row.id)) {
          // Not loaded (skipped at startup): try a targeted load now.
          // Definite access loss means the group is already gone for us —
          // clean up and continue; anything else aborts the wipe.
          try {
            if (row.file_ids) await loadGroupWithIds(row.folder_id, row.id, row.file_ids);
            else await loadGroup(row.folder_id, row.id);
          } catch (err) {
            if (isDefiniteAccessLoss(err)) {
              await this.handleStaleGroup(row.id);
              continue;
            }
            throw err;
          }
        }
        await this.unjoinGroup(row.id, { strict: true });
      }
    },

    /** Get the invite code for a group. */
    getInviteLink(groupId) {
      const e = _groups.get(groupId);
      if (!e) return null;
      return encodeInviteEnvelope({ v: 1, b: 'googledrive', f: e.folderId });
    },

    /** Member invite code (Drive: same as getInviteLink, token unused). */
    getMemberInviteLink(groupId, _token) {
      return this.getInviteLink(groupId);
    },

    /** Find a group by its Drive folder ID (for duplicate join detection). */
    getGroupByFolderId(folderId) {
      for (const [, e] of _groups) {
        if (e.folderId === folderId) return e.group;
      }
      return null;
    },

    /** Check if a group was joined via invite code. */
    isJoinedViaLink(groupId) {
      return _groups.get(groupId)?.joinedViaLink === true;
    },

    // ─── Backend capabilities (injected, backend-agnostic) ───

    /** Open a backend-specific file picker for join-via-link.
     *  Returns array of selected docs or null if cancelled.
     *  Null/undefined when the backend has no picker concept. */
    openJoinPicker: capabilities.openJoinPicker ?? null,

    /** File keys a join must include (group + item files + placeholders).
     *  The pending → 'joined' flip is gated on this full set. */
    getRequiredGroupFiles() { return [...REQUIRED_GROUP_FILES]; },

    /** Map Drive docs (listed children or Picker picks) to file IDs keyed by
     *  required group-file key (filename without the .json suffix). Files
     *  outside the required set are ignored; accepted keys always derive
     *  from getRequiredGroupFiles(), never hard-coded. */
    mapDocsToFileIds(docs) {
      const fileIds = {};
      for (const d of docs || []) {
        const key = String(d?.name || '').replace('.json', '');
        if (REQUIRED_GROUP_FILES.includes(key)) fileIds[key] = d.id;
      }
      return fileIds;
    },

    isReady() { return _loaded; },

    // ─── Lifecycle ───

    destroy() {
      this.stopPolling();
      _messaging.stopMessagePolling();
      for (const t of _sharedFlushTimers.values()) clearTimeout(t);
      _sharedFlushTimers.clear();
      _sharedDirty.clear();
      _sharedFlushing.clear();
      _sharedWaiters.clear();
      _groups.clear();
      _groupRows = [];
      _user = null;
      _selfMemberId = null;
      _rootId = null;
      _listeners = [];
    },

    /** Number of loaded groups (for testing / debugging). */
    get groupCount() { return _groups.size; },
  };

  return sharing;
}
