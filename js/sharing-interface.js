// ===================================================================
// SHARING INTERFACE — canonical contract for all sharing adapters
// ===================================================================
//
// The Drive adapter MUST conform to this interface.
// The factory in sharing.js validates every adapter at creation time
// using validateSharingAdapter() — a missing or mistyped method is
// a hard error, not a silent runtime crash.
//
// Data shapes
// -----------
//
// SharingUser   { member_id?: string, display_name: string, backendUserId?: string }
//
// GroupMember   { member_id: string, /* deterministic per user: hash of their email, never the raw email.
//                                  Stable across invites, so a removed-then-reinvited member keeps the same ID. */
//                 role: 'creator'|'owner'|'member',
//                 status: 'pending'|'joined'|'left',
//                 display_name: string, /* user-chosen pseudo */
//                 invited_label?: string, joined_at?: string|null }
//
// Group         { id: string, name: string, backendType: string,
//                 created_by: string|null, members: GroupMember[], folderId?: string,
//                 avatar?: string|null /* creator-set group photo: a JPEG data
//                 URL (isGroupAvatarDataUrl) inline in group.json, or
//                 null/absent for none — never an external URL */ }
//
// SharedItem    { id: string, group_id: string, group_name?: string,
//                 item_type: 'todo'|'habit'|'list_item'|'event',
//                 payload?: object, assignees?: string[], done: boolean,
//                 done_by?: string[], created_by: string, created_at: string,
//                 shared_at?: string, /* when it entered the group; absent on pre-field items */
//                 updated_at: string }
//
// GroupMessage  { id: string, author_id: string, /* immutable; never created_by,
//                                  which removal rewrites to the creator */
//                 author_name: string, /* send-time pseudo snapshot; the roster
//                                  name wins while the author is a member */
//                 text: string, sent_at: string, /* absolute UTC; views render local */
//                 edited_at: string|null, updated_at: string,
//                 status: 'sent'|'sending'|'failed' } /* local only, annotated by
//                                  getMessages; never in the shared file */
//
// ReadCursor    { member_id: string, up_to_at: string, up_to_id: string,
//                 updated_at: string } /* read up to (up_to_at, up_to_id) in log
//                                  order; monotonic per member, merged by max */
//
// GroupGameState { game: 'chess'|'backgammon'|'tarot', fileKey: string,
//                 state: 'empty'|'ok'|'invalid'|'stale-pair',
//                 record: object|null, /* the canonical game file (js/group-games.js):
//                                  pair stamp, live game/match, lastGame stub,
//                                  member-keyed stats — never materialised state */
//                 view: object|null, /* the live game replayed from its transcript */
//                 tip: { id: string|null, length: number, last: string|null },
//                 pendingActor: string|'either'|null } /* the member id allowed
//                                  to upload next, 'either' between games, null
//                                  when nobody may (frozen, or another roster's) */
//
// Identity invariant:
// Emails are permission material, not identity. Shared identity is
// member_id + group-local display_name. Raw emails must not be stored in
// shared group state or emitted into agent-readable data.
//
// ===================================================================

/**
 * The shared item types, and the ONLY place they are enumerated.
 *
 * Each type names its group file (`todos.json`), the personal table
 * holding this member's pointer rows, and the typed getter the
 * interface below requires. The Drive adapter's file set, the offline
 * snapshot builder, the cached adapter's untyped reads, the demo stub
 * and every pointer-table sweep derive from this map, because a
 * hand-written list in each of those places is exactly how events
 * went missing from the offline cache: the type arrived, three lists
 * didn't notice, and a shared event simply vanished offline with no
 * error at all. Adding a type here without its getter (or a getter
 * without a type) fails the suite.
 */
export const SHARING_ITEM_TYPES = {
  todo:      { file: 'todos',  table: 'todos',      getter: 'getAllSharedTodos' },
  habit:     { file: 'habits', table: 'habits',     getter: 'getAllSharedHabits' },
  list_item: { file: 'lists',  table: 'list_items', getter: 'getAllSharedListItems' },
  event:     { file: 'events', table: 'events',     getter: 'getAllSharedEvents' },
};

/** Group file keys, in declaration order — `todos`, `habits`, … */
export const SHARING_FILE_KEYS = Object.values(SHARING_ITEM_TYPES).map(t => t.file);

/** Personal tables holding shared-item pointer rows. */
export const SHARING_POINTER_TABLES = Object.values(SHARING_ITEM_TYPES).map(t => t.table);

/**
 * Mirror a live sharing adapter into the blob the offline cache stores.
 *
 * It lives beside the type map rather than in main.js so the suite and
 * the browser harness can run the real builder against a stubbed
 * adapter: a test that hand-writes a blob only proves the reader can
 * read what the test imagined, not what the app writes.
 *
 * `v` stays 1. Adding a file key is additive, and the cached reader
 * treats a missing key as empty, so a blob written before events
 * existed still boots — it just has no shared events until the next
 * online snapshot replaces it.
 */
export async function buildSharingCacheBlob(s) {
  if (!s?.getAllGroups) return null;
  const groups = s.getAllGroups();
  const itemsByGroup = {};
  const currentMemberIds = {};
  for (const g of groups) {
    itemsByGroup[g.id] = Object.fromEntries(
      Object.entries(SHARING_ITEM_TYPES).map(([type, spec]) => [spec.file, s.getItems(g.id, type)]),
    );
    try { currentMemberIds[g.id] = await s.getCurrentMemberId(g.id); }
    catch { currentMemberIds[g.id] = null; }
  }
  // The conversation, landed rows only: a sending or failed message is
  // this tab's outbox, not the group's log, and an offline boot must
  // not present it as delivered. Cursors ride along, mine at its
  // authoritative value (getReadCursors already resolves that), so
  // unread counts read the same offline as on. Additive like a file
  // key: a blob written before messages boots with empty logs.
  const messagesByGroup = {};
  for (const g of groups) {
    messagesByGroup[g.id] = {
      messages: (s.getMessages?.(g.id) || [])
        .filter(m => m.status === 'sent')
        .map(({ status, ...m }) => m),
      cursors: s.getReadCursors?.(g.id) || [],
    };
  }
  let currentUser = null;
  try { currentUser = await s.getCurrentUser(); } catch { /* identity is optional in the blob */ }
  return { v: 1, groups, itemsByGroup, messagesByGroup, currentUser, currentMemberIds };
}

/**
 * The group avatar allowlist — the trust boundary for a field that
 * arrives inside group.json from another user's Drive.
 *
 * A group photo is stored inline in group.json as a data URL produced
 * by the avatar crop pipeline (192×192, JPEG quality 0.7 — see
 * js/avatar-crop.js). Only that exact shape is ever honoured, so a
 * crafted group.json cannot point a member's app at an external URL
 * (tracking, or worse) or smuggle in an SVG. Two length tiers:
 *
 * - GROUP_AVATAR_MAX_LENGTH (40,000 chars) is the cap for a NEWLY SET
 *   avatar, enforced by every setter. It is sized to the 192×192
 *   pipeline: measured in Chromium, the worst case at 192×192 q0.7 is
 *   per-pixel noise at ~27K data-URL characters (2×2-block noise
 *   ~26K; a photo-like image ~4K), so 40K leaves ~1.5× headroom over
 *   the entropy ceiling while keeping the most-downloaded group file
 *   small — the photo is only ever displayed at 22–36px.
 * - GROUP_AVATAR_LEGACY_MAX_LENGTH (150,000 chars) is the ceiling
 *   RENDERERS accept. Avatars stored before the crop dropped from
 *   384×384 (whose noise ceiling measured ~104K chars) can run to the
 *   old cap; they must keep rendering, never vanish. The creator's
 *   client downscales such an avatar to the new limits on load and
 *   saves it back (see maybeMigrateGroupAvatar in sharing-drive.js),
 *   so the legacy tier only ever shrinks.
 *
 * Setters validate with isGroupAvatarDataUrl (the new cap);
 * renderers and "is a photo set?" checks validate with
 * isRenderableGroupAvatarDataUrl (the legacy ceiling).
 */
export const GROUP_AVATAR_PREFIX = 'data:image/jpeg;base64,';
export const GROUP_AVATAR_SIZE = 192; // px — the crop pipeline's output edge for group avatars
export const GROUP_AVATAR_MAX_LENGTH = 40000;
export const GROUP_AVATAR_LEGACY_MAX_LENGTH = 150000;

export function isGroupAvatarDataUrl(value, maxLength = GROUP_AVATAR_MAX_LENGTH) {
  if (typeof value !== 'string') return false;
  if (value.length > maxLength) return false;
  if (!value.startsWith(GROUP_AVATAR_PREFIX)) return false;
  const payload = value.slice(GROUP_AVATAR_PREFIX.length);
  return payload.length > 0 && payload.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(payload);
}

/** Render-side acceptance: a stored avatar at either tier renders. */
export function isRenderableGroupAvatarDataUrl(value) {
  return isGroupAvatarDataUrl(value, GROUP_AVATAR_LEGACY_MAX_LENGTH);
}

/**
 * The pixel dimensions a JPEG data URL declares, read from its SOF
 * marker — no decode, so it runs anywhere. Returns null when the
 * value is not a parseable JPEG stream.
 */
export function groupAvatarDimensions(value) {
  if (typeof value !== 'string' || !value.startsWith(GROUP_AVATAR_PREFIX)) return null;
  let bytes;
  try {
    const bin = atob(value.slice(GROUP_AVATAR_PREFIX.length));
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } catch { return null; }
  if (bytes.length < 4 || bytes[0] !== 0xFF || bytes[1] !== 0xD8) return null;
  let off = 2;
  while (off + 4 <= bytes.length) {
    if (bytes[off] !== 0xFF) return null;
    const marker = bytes[off + 1];
    if (marker === 0xDA) return null; // SOS: image data starts, no SOF seen
    const segLen = (bytes[off + 2] << 8) | bytes[off + 3];
    if (segLen < 2) return null;
    // SOF0–SOF15 carry the frame size, except DHT (C4), JPG (C8), DAC (CC).
    if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
      if (off + 9 > bytes.length) return null;
      const height = (bytes[off + 5] << 8) | bytes[off + 6];
      const width = (bytes[off + 7] << 8) | bytes[off + 8];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    off += 2 + segLen;
  }
  return null;
}

/**
 * True when a stored avatar predates the current limits — longer than
 * the new cap, or declaring a frame larger than the 192px output —
 * and is therefore due the creator-side downscale on load. A value
 * that does not even render (not an allowlisted data URL) is not
 * ours to migrate; it stays ignored, as before.
 */
export function groupAvatarNeedsDownscale(value) {
  if (!isRenderableGroupAvatarDataUrl(value)) return false;
  if (value.length > GROUP_AVATAR_MAX_LENGTH) return true;
  const dims = groupAvatarDimensions(value);
  return !!dims && (dims.width > GROUP_AVATAR_SIZE || dims.height > GROUP_AVATAR_SIZE);
}

/**
 * Every key that a sharing adapter MUST expose.
 * Value = 'fn' (function/async function) or 'any' (any type, incl. null).
 */
export const SHARING_INTERFACE = {
  // ── Identity ────────────────────────────────────────────────
  getCurrentUser:           'fn',   // () => SharingUser | Promise<SharingUser>
  getCurrentMemberId:       'fn',   // (groupId) => Promise<string|null>
  getCurrentUserMemberId:   'fn',   // () => Promise<string|null> — the current user's member id, group-independent (hash of their email); the uploader id stamped on attachment records

  // ── Groups — lifecycle ──────────────────────────────────────
  createGroup:              'fn',   // (name: string, onProgress?: (ev: {step, done, total}) => void) => Promise<Group>
  loadAll:                  'fn',   // () => Promise<Group[]>
  deleteGroup:              'fn',   // (groupId) => Promise<void> — creator-only, throws otherwise
  renameGroup:              'fn',   // (groupId, newName: string) => Promise<Group> — creator-only, throws otherwise
  setGroupAvatar:           'fn',   // (groupId, dataUrl: string|null, opts?: { expectedAvatar?: string|null }) => Promise<Group> — creator-only, throws otherwise; null clears; dataUrl must satisfy isGroupAvatarDataUrl (the new-avatar cap; renderers accept the legacy ceiling — see the allowlist note above); opts.expectedAvatar makes the write conditional — if the refreshed group.json no longer holds that exact avatar, nothing is written and the group is returned as refreshed (the avatar migration's stale-write guard)
  deleteOwnedGroups:        'fn',   // () => Promise<void> — delete every group created by the user; throws on any failure (account-deletion flow)
  leaveJoinedGroups:        'fn',   // () => Promise<void> — leave every joined group (strict); throws on any failure (account-deletion flow)

  // ── Groups — membership ─────────────────────────────────────
  // inviteUser/removeUser are creator-only and throw otherwise.
  inviteUser:               'fn',   // (groupId, inviteTargetOrLabel) => Promise<void>
  removeUser:               'fn',   // (groupId, member_id) => Promise<void>
  unjoinGroup:              'fn',   // (groupId, opts?) => Promise<void> — the only leave path; opts.strict throws instead of warning (account-deletion flow)

  // ── Groups — join flow ──────────────────────────────────────
  // joinWithFileIds requires a matching pending invite (by emailHash) AND the
  // full required file set (getRequiredGroupFiles); Drive access alone is not
  // enough, and a partial file grant can never half-join.
  tryDirectJoin:            'fn',   // (connectionRef) => Promise<Group|null>
  joinWithFileIds:          'fn',   // (connectionRef, fileIds) => Promise<Group>
  getRequiredGroupFiles:    'fn',   // () => string[] — file keys a join must include
  mapDocsToFileIds:         'fn',   // (docs) => {key: fileId} — map Drive docs to required file keys
  reconnectGroup:           'fn',   // (groupId, newUrl, newAnonKey, token) => Promise<Group>

  // ── Groups — queries ────────────────────────────────────────
  getAllGroups:              'fn',   // () => Group[]
  getGroup:                 'fn',   // (groupId) => Group|null
  getCurrentMember:         'fn',   // (groupId) => GroupMember|null | Promise<GroupMember|null>
  getAgentSafeGroup:        'fn',   // (groupId) => Group|null
  getItems:                 'fn',   // (groupId, itemType?) => SharedItem[]
  getGroupByFolderId:       'fn',   // (connectionRef) => Group|undefined
  getInviteLink:            'fn',   // (groupId) => string|null
  isJoinedViaLink:          'fn',   // (groupId) => boolean

  // ── Items — queries ─────────────────────────────────────────
  getAllSharedItems:         'fn',   // (itemType?) => SharedItem[]
  getAllSharedHabits:        'fn',   // () => SharedItem[]
  getAllSharedTodos:         'fn',   // () => SharedItem[]
  getAllSharedListItems:     'fn',   // () => SharedItem[]
  getAllSharedEvents:        'fn',   // () => SharedItem[]
  hasPendingCreate:          'fn',   // (groupId, itemId) => boolean — true while this tab staged the item but no upload acknowledged it yet

  // ── Items — invite codes ────────────────────────────────────
  getMemberInviteLink:       'any',  // (groupId, token) => string|null | null for Drive (uses getInviteLink)

  // ── Items — CRUD ────────────────────────────────────────────
  addItem:                  'fn',   // (groupId, itemData) => Promise<SharedItem>; itemData may carry onStaged(item), fired after in-memory staging, before the Drive upload; a failed upload rolls back the staging and rethrows
  updateItem:               'fn',   // (groupId, itemId, changes, opts?) => Promise<SharedItem>; opts.onStaged like addItem; a failed upload restores the previous in-memory values
  deleteItem:               'fn',   // (groupId, itemId, opts?) => Promise<void>; opts.onStaged like addItem; a failed upload restores the item and its intents
  completeItem:             'fn',   // (groupId, itemId, doneBy?, opts?) => Promise<SharedItem>
  uncompleteItem:           'fn',   // (groupId, itemId, opts?) => Promise<SharedItem>

  // ── Attachments ─────────────────────────────────────────────
  shareFileWithGroup:       'fn',   // (groupId, fileId, role?) => Promise<string[]> — share a Drive file (e.g. a list item attachment) with every other joined member, as reader; returns the shared member_ids
  revokeFileWithGroup:      'fn',   // (groupId, fileId, member_ids?) => Promise<string[]> — revoke on unshare: remove every other joined member's access to one of my Drive files; with member_ids, only those members' access is removed (rollback of a partial share); returns the revoked member_ids
  sweepAttachmentGrants:    'fn',   // (groupId) => Promise<string[]> — join-backfill: grant every currently-joined member reader access to my own attachment files in the group; returns the member_ids granted

  // ── Items — habits (type-specific) ──────────────────────────
  addSharedHabit:           'fn',   // (groupId, habitData, opts?) => Promise<SharedItem>; opts.onStaged like addItem
  updateSharedHabit:        'fn',   // (groupId, sharedId, changes, opts?) => Promise<SharedItem>; opts.onStaged like addItem
  deleteSharedHabit:        'fn',   // (groupId, sharedId, opts?) => Promise<void>; opts.onStaged like addItem
  addSharedHabitCompletion:  'fn',  // (groupId, sharedId, completion, opts?) => Promise<SharedItem>; opts.onStaged like addItem

  // ── Group messages (js/group-messages.js) ───────────────────
  // A flat log in messages.json plus read cursors in extra_1.json, not
  // a SHARING_ITEM_TYPES entry: no pointer row, no bucket. Gates are in
  // the engine — 200 kept, 5,000 chars, 20 sends a minute per group,
  // receipts always on — and gate failures reject with a string
  // err.code ('message_empty' | 'message_too_long' |
  // 'message_rate_limited' | 'message_forbidden' | 'message_not_found'
  // | 'message_group_not_loaded') a view toasts by. Events, through
  // onUpdate: 'messages-changed' { groupId, messages } and
  // 'read-cursors-changed' { groupId, cursors }, local staging and
  // remote polls alike.
  getMessages:              'fn',   // (groupId) => GroupMessage[] — log order (sent_at, id), status annotated
  sendMessage:              'fn',   // (groupId, text, opts?: { id?, onStaged? }) => Promise<GroupMessage>; opts.id idempotent (standing message returned, failed one retried); a failed upload rejects carrying messageId and the message stays in the log as failed
  retryMessage:             'fn',   // (groupId, messageId) => Promise<GroupMessage> — same id and sent_at; a sent message is a no-op
  editMessage:              'fn',   // (groupId, messageId, text, opts?: { onStaged? }) => Promise<GroupMessage> — author only; a failed upload rolls back
  deleteMessage:            'fn',   // (groupId, messageId, opts?: { onStaged? }) => Promise<void> — author or group creator, hard delete, no tombstone; a failed upload restores
  getReadCursors:           'fn',   // (groupId) => ReadCursor[] — published rows, mine authoritative
  getMyReadCursor:          'fn',   // (groupId) => ReadCursor|null
  getUnreadCount:           'fn',   // (groupId) => number — others' messages past my cursor
  markMessagesRead:         'fn',   // (groupId, messageId?) => Promise<ReadCursor|null> — default the log's end; advance only, no advance no write; transport failure never throws
  pollGroupMessages:        'fn',   // (groupId) => Promise<boolean> — one messages+cursors poll, downloads only a changed file
  startMessagePolling:      'fn',   // (groupId) => void — the open conversation's 4s poll, one group at a time, immediate first tick
  stopMessagePolling:       'fn',   // () => void

  // ── Group games (js/group-games.js) ─────────────────────────
  // One file per game on the claimed placeholders extra_2 (chess),
  // extra_3 (backgammon), extra_4 (tarot) — not a SHARING_ITEM_TYPES
  // entry, like the conversation. Each file is a pair-stamped record
  // whose transcript is the state (replayed on read) with member-keyed
  // stats folded in the same upload that ends a game. Writes are
  // verify-and-append, immediate, never debounced: the caller composes
  // the whole next record and names the tip it extends; the upload
  // aborts before writing when the file moved, is another roster's, or
  // cannot be read, rejecting with a string err.code ('game_tip_moved'
  // | 'game_not_your_turn' | 'game_pair_mismatch' |
  // 'game_invalid_remote' | 'game_invalid_local' | 'game_forbidden' |
  // 'game_group_not_loaded') carrying the installed state as
  // err.gameState. Event, through onUpdate: 'games-changed'
  // { groupId, game }.
  getGroupGame:             'fn',   // (groupId, game) => GroupGameState|null — null for an unloaded group; the read-only cache answers the empty state
  uploadGroupGame:          'fn',   // (groupId, game, nextRecord, opts?: { baseTip, baseFingerprint }) => Promise<GroupGameState> — one verified write; the read-only cache rejects read_only
  pollGroupGame:            'fn',   // (groupId, game) => Promise<boolean> — one game file's poll (metadata first, downloads only on change); the Games pane's fast loop drives it, the 15s poll carries the rest

  // ── Sync ────────────────────────────────────────────────────
  poll:                     'fn',   // () => Promise<boolean>
  forceSave:                'fn',   // () => Promise<void>
  startPolling:             'fn',   // () => void
  stopPolling:              'fn',   // () => void
  onUpdate:                 'fn',   // (fn) => void | unsubscribe
  destroy:                  'fn',   // () => void

  // ── Capabilities ────────────────────────────────────────────
  openJoinPicker:           'any',  // ((ref) => Promise<any[]>) | null
};

/**
 * Validate that `adapter` implements every required key.
 * Throws on the first violation — fail loud at init, not at runtime.
 *
 * @param {Object} adapter
 * @param {string} label — backend label (for error messages)
 */
export function validateSharingAdapter(adapter, label) {
  for (const [key, kind] of Object.entries(SHARING_INTERFACE)) {
    if (!(key in adapter)) {
      throw new Error(`Sharing adapter "${label}" is missing required key: ${key}`);
    }
    if (kind === 'fn' && typeof adapter[key] !== 'function') {
      throw new Error(
        `Sharing adapter "${label}": ${key} must be a function, got ${typeof adapter[key]}`
      );
    }
  }
}
