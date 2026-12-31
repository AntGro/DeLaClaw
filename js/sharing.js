// ===================================================================
// SHARING FACTORY — selects the right sharing adapter by backend type
// ===================================================================
//
// Entry point for all sharing initialization. Consumers call
// createSharing(backendType, ...) and get back an object validated
// against the canonical SharingInterface (sharing-interface.js).
//
// Any missing or mistyped method is a hard error at init time,
// not a silent runtime crash.
//
// Currently supported:
//   - 'googledrive' → sharing-drive.js (createDriveSharing)
//   - 'demo'        → read-only stub (UI visible, group creation gated)
//   - 'cache'       → read-only sharing from the offline-cache snapshot
//                     (Drive auth lost; groups/items resolve, mutations
//                     reject — see createCachedSharing)
//
// ===================================================================

import { SHARING_INTERFACE, SHARING_ITEM_TYPES, SHARING_FILE_KEYS, validateSharingAdapter, isGroupAvatarDataUrl, GROUP_AVATAR_SIZE } from './sharing-interface.js';
import { encodeInviteEnvelope } from './sharing-envelope.js';
import { makeReadOnlyError } from './adapters/offline-cache.js';
import {
  createGroupMessaging, ensureMessageState, sanitizeMessages, sanitizeCursors,
  sortMessages, unreadCount,
} from './group-messages.js';
import {
  createGroupGames, ensureGameState, installGameFile, GAME_FILES, GAME_NAMES,
} from './group-games.js';

// ── Demo stub ─────────────────────────────────────────────────────
// Satisfies the full SharingInterface so state.sharing is truthy and
// share buttons render, but group and item mutations are no-ops.
// Unseeded, group queries return empty → the share popover shows "no
// groups, go to Settings" where the demo-specific message lives, and
// nothing here seeds a group of its own: a demo group would surface in
// that popover uninvited. Seeded (config.demoGroups, for staging the
// conversation in a browser without Drive), the groups are real
// in-memory entries and messaging is the whole engine over them — the
// same gates, log and cursors, settling locally instead of flushing.
// A seed is { group, messages?, readCursors?, myMemberId }.
function createDemoSharingStub(demoGroups = []) {
  const noop = () => {};
  const asyncNoop = async () => {};
  const stub = {};
  for (const [key, kind] of Object.entries(SHARING_INTERFACE)) {
    if (kind === 'fn') {
      // Query methods that return arrays → return []
      // Query methods that return a single value → return null
      // Mutation / lifecycle methods → no-op
      // Typed getters come from the type map: getAllSharedEvents was
      // missing here, so the demo stub returned a promise where every
      // caller expects an array.
      const isArrayQuery = [
        'getAllGroups', 'getItems', 'getAllSharedItems', 'getRequiredGroupFiles',
        'getMessages', 'getReadCursors',
        ...Object.values(SHARING_ITEM_TYPES).map(t => t.getter),
      ].includes(key);
      const isSyncQuery = ['getGroup', 'getGroupByFolderId', 'getInviteLink',
        'isJoinedViaLink', 'getCurrentMember', 'getAgentSafeGroup',
        'getMyReadCursor'].includes(key);
      if (key === 'loadAll') stub[key] = async () => [];
      else if (isArrayQuery) stub[key] = () => [];
      else if (isSyncQuery) stub[key] = () => null;
      else if (key === 'getCurrentUser') stub[key] = () => ({ id: 'demo', displayName: 'Demo' });
      else if (key === 'getCurrentMemberId') stub[key] = async () => 'demo';
      else if (key === 'getCurrentUserMemberId') stub[key] = async () => 'demo';
      else if (key === 'isJoinedViaLink') stub[key] = () => false;
      else if (key === 'poll') stub[key] = async () => false;
      else stub[key] = asyncNoop;
    } else {
      stub[key] = null;
    }
  }
  // Sync lifecycle helpers
  stub.startPolling = noop;
  stub.stopPolling = noop;
  stub.destroy = noop;
  stub.forceSave = asyncNoop;

  // Seeded groups and the messaging engine over them. Listeners are
  // real either way, so a staged conversation repaints on the same
  // events the Drive adapter emits.
  const entries = new Map();
  for (const seed of demoGroups || []) {
    if (!seed?.group?.id) continue;
    const entry = ensureMessageState({
      group: seed.group,
      myMemberId: seed.myMemberId || 'demo',
      messages: sanitizeMessages(seed.messages || []),
      readCursors: sanitizeCursors(seed.readCursors || []),
    });
    // The game files start pristine, as a fresh group's placeholders
    // do; uploads settle in memory through the games engine below.
    ensureGameState(entry);
    for (const game of GAME_NAMES) installGameFile(entry, game, []);
    entries.set(seed.group.id, entry);
  }
  let listeners = [];
  const emit = (event, detail) => {
    for (const fn of listeners) {
      try { fn(event, detail); } catch (e) { console.error('sharing listener error:', e); }
    }
  };
  stub.onUpdate = (fn) => {
    listeners.push(fn);
    return () => { listeners = listeners.filter(f => f !== fn); };
  };
  const personal = new Map();
  const messaging = createGroupMessaging({
    entry: (groupId) => entries.get(groupId) || null,
    me: async (groupId) => {
      const e = entries.get(groupId);
      return e?.group.members?.find(m => m.member_id === e.myMemberId) || null;
    },
    myId: (groupId) => entries.get(groupId)?.myMemberId || null,
    emit,
    loadPersonalCursor: async (groupId) => personal.get(groupId) || null,
    savePersonalCursor: async (groupId, cursor) => { personal.set(groupId, cursor); },
  });
  for (const key of ['getMessages', 'sendMessage', 'retryMessage', 'editMessage',
    'deleteMessage', 'getReadCursors', 'getMyReadCursor', 'getUnreadCount',
    'markMessagesRead', 'pollGroupMessages', 'startMessagePolling',
    'stopMessagePolling']) {
    stub[key] = (...args) => messaging[key](...args);
  }
  // The games engine over the same seeded entries — no transport, so
  // an upload runs the same verify-and-append against the installed
  // record and settles locally. Unseeded, every group is unloaded and
  // the reads answer null, like the Drive adapter's.
  const games = createGroupGames({
    entry: (groupId) => entries.get(groupId) || null,
    me: async (groupId) => {
      const e = entries.get(groupId);
      return e?.group.members?.find(m => m.member_id === e.myMemberId) || null;
    },
    myId: (groupId) => entries.get(groupId)?.myMemberId || null,
    emit,
  });
  stub.getGroupGame = (groupId, game) => games.getGroupGame(groupId, game);
  stub.uploadGroupGame = (groupId, game, next, opts) => games.uploadGroupGame(groupId, game, next, opts);
  // No transport to poll: a local upload already installed its
  // record, so a poll never finds a change.
  stub.pollGroupGame = async () => false;
  if (entries.size) {
    stub.loadAll = async () => stub.getAllGroups();
    stub.getAllGroups = () => [...entries.values()].map(e => e.group);
    stub.getGroup = (groupId) => entries.get(groupId)?.group || null;
    stub.getAgentSafeGroup = stub.getGroup;
    stub.getCurrentMember = (groupId) => {
      const e = entries.get(groupId);
      return e?.group.members?.find(m => m.member_id === e.myMemberId) || null;
    };
    stub.getCurrentMemberId = async (groupId) => entries.get(groupId)?.myMemberId || null;
    stub.hasPendingCreate = () => false;
    // The avatar setter is real over seeded entries (unlike rename,
    // which stays a no-op here): same creator gate and allowlist as
    // the Drive adapter, settling in memory and emitting like it.
    stub.setGroupAvatar = async (groupId, dataUrl) => {
      const e = entries.get(groupId);
      if (!e) throw new Error(`Group ${groupId} not loaded`);
      const me = e.group.members?.find(m => m.member_id === e.myMemberId) || null;
      if (!me || (me.role !== 'creator' && me.member_id !== e.group.created_by)) {
        throw new Error('Only the group creator can do this');
      }
      if (dataUrl !== null && !isGroupAvatarDataUrl(dataUrl)) {
        throw new Error('Group avatar must be a JPEG data URL within the size limit');
      }
      e.group.avatar = dataUrl;
      emit('group-changed', { groupId, group: e.group });
      return e.group;
    };
  }
  return stub;
}

// ── Cached (read-only) sharing ────────────────────────────────
// Built from the snapshot blob main.js mirrors into the offline cache
// whenever the live Drive sharing adapter loads or syncs. Blob shape:
// { v, groups, itemsByGroup: { [groupId]: { [fileKey]: items } },
//   currentUser, currentMemberIds: { [groupId]: memberId } } — groups
// are the Drive adapter's public groups and the item arrays are its
// per-group file contents, so reads match the live adapter's shapes.
// Every mutation rejects with the shared read-only error; no polling.

function createCachedSharing(blob) {
  const groups = Array.isArray(blob?.groups) ? blob.groups : [];
  const itemsByGroup = blob?.itemsByGroup || {};
  const memberIds = blob?.currentMemberIds || {};
  const stub = createDemoSharingStub();

  // A missing key is empty, never an error: blobs written before a
  // type existed must still boot.
  const fileItems = (groupId, key) => {
    const items = key ? itemsByGroup[groupId]?.[key] : null;
    return Array.isArray(items) ? items : [];
  };
  const allItems = (key) => {
    const out = [];
    for (const g of groups) {
      for (const k of (key ? [key] : SHARING_FILE_KEYS)) {
        for (const item of fileItems(g.id, k)) out.push({ ...item, group_id: g.id, group_name: g.name });
      }
    }
    return out;
  };

  stub.loadAll = async () => groups;
  stub.getAllGroups = () => groups;
  stub.getGroup = (groupId) => groups.find(g => g.id === groupId) || null;
  stub.getAgentSafeGroup = stub.getGroup;
  stub.getGroupByFolderId = (folderId) => groups.find(g => g.folderId === folderId);
  stub.getItems = (groupId, itemType) => {
    if (itemType) return [...fileItems(groupId, SHARING_ITEM_TYPES[itemType]?.file)];
    const out = [];
    for (const k of SHARING_FILE_KEYS) out.push(...fileItems(groupId, k));
    return out;
  };
  stub.getAllSharedItems = (itemType) => allItems(itemType ? SHARING_ITEM_TYPES[itemType]?.file : null);
  for (const spec of Object.values(SHARING_ITEM_TYPES)) stub[spec.getter] = () => allItems(spec.file);
  // Habits alone need a filter: their file also holds completions.
  stub.getAllSharedHabits = () => allItems(SHARING_ITEM_TYPES.habit.file).filter(i => i.item_type === 'habit' && i.completions !== undefined);
  stub.getCurrentUser = () => blob?.currentUser || { display_name: 'Member', backendUserId: 'googledrive' };
  stub.getCurrentMemberId = async (groupId) => memberIds[groupId] || null;
  // The member id is a pure hash of the email, so it is the same in
  // every group — any per-group entry in the snapshot is the user's id.
  stub.getCurrentUserMemberId = async () => Object.values(memberIds)[0] || null;
  stub.getCurrentMember = (groupId) => {
    const g = groups.find(g => g.id === groupId);
    return g?.members?.find(m => m.member_id === memberIds[groupId]) || null;
  };
  stub.getInviteLink = (groupId) => {
    const g = groups.find(g => g.id === groupId);
    return g?.folderId ? encodeInviteEnvelope({ v: 1, b: 'googledrive', f: g.folderId }) : null;
  };
  stub.getMemberInviteLink = stub.getInviteLink;
  stub.getRequiredGroupFiles = () => [];
  stub.mapDocsToFileIds = () => ({});
  stub.hasPendingCreate = () => false;
  stub.poll = async () => false;

  // The conversation as the snapshot held it: landed rows only (the
  // builder drops the outbox), every one sent, cursors beside them so
  // unread counts read as they did online. A blob written before
  // messages has no logs, never an error.
  const messagesByGroup = blob?.messagesByGroup || {};
  const cachedMessages = (groupId) => sanitizeMessages(messagesByGroup[groupId]?.messages || []);
  const cachedCursors = (groupId) => sanitizeCursors(messagesByGroup[groupId]?.cursors || []);
  stub.getMessages = (groupId) => sortMessages(cachedMessages(groupId))
    .map(m => ({ ...m, status: 'sent' }));
  stub.getReadCursors = (groupId) => cachedCursors(groupId).map(c => ({ ...c }));
  stub.getMyReadCursor = (groupId) =>
    cachedCursors(groupId).find(c => c.member_id === memberIds[groupId]) || null;
  stub.getUnreadCount = (groupId) => unreadCount(
    cachedMessages(groupId), stub.getMyReadCursor(groupId), memberIds[groupId] || null);
  stub.pollGroupMessages = async () => false;
  stub.startMessagePolling = () => {};
  stub.stopMessagePolling = () => {};

  // Games are not carried in the offline snapshot (the blob holds
  // items and the conversation only): reads answer the empty state,
  // exactly a group whose placeholders were never played, and an
  // upload rejects read-only like every other mutation.
  stub.getGroupGame = (groupId, game) => ({
    game, fileKey: GAME_FILES[game], state: 'empty', record: null, view: null,
    tip: { id: null, length: 0, last: null }, pendingActor: null,
  });
  stub.pollGroupGame = async () => false;

  const rejectReadOnly = async () => { throw makeReadOnlyError(); };
  for (const key of [
    'createGroup', 'deleteGroup', 'renameGroup', 'setGroupAvatar', 'deleteOwnedGroups', 'leaveJoinedGroups',
    'inviteUser', 'removeUser', 'unjoinGroup', 'tryDirectJoin', 'joinWithFileIds', 'reconnectGroup',
    'addItem', 'updateItem', 'deleteItem', 'completeItem', 'uncompleteItem',
    'addSharedHabit', 'updateSharedHabit', 'deleteSharedHabit', 'addSharedHabitCompletion',
    'shareFileWithGroup', 'revokeFileWithGroup', 'sweepAttachmentGrants',
    // Sending is blocked read-only like every other mutation; marking
    // read too — a cursor this boot cannot publish or persist would
    // only pretend the group was read.
    'sendMessage', 'retryMessage', 'editMessage', 'deleteMessage', 'markMessagesRead',
    'uploadGroupGame',
  ]) stub[key] = rejectReadOnly;
  return stub;
}

/**
 * Create a sharing adapter for the given backend type.
 *
 * @param {'googledrive'|'demo'|'cache'} backendType
 * @param {Object} config — backend-specific configuration
 * @returns {Promise<SharingAdapter>}
 */
export async function createSharing(backendType, config = {}) {
  let adapter;

  switch (backendType) {
    case 'googledrive': {
      const { createDriveSharing } = await import('./sharing-drive.js');
      adapter = createDriveSharing(
        config.getToken,
        config.personalFolderId,
        config.capabilities,
        config.db,
        {
          onSyncActivity: config.onSyncActivity,
          // The legacy group-avatar downscale (stored 384×384 photos
          // re-encoded at the current 192×192) needs canvas/Image, so
          // the DOM helper is injected — lazily, keeping the adapter
          // itself free of DOM image work.
          downscaleGroupAvatar: async (dataUrl) => {
            const { downscaleAvatarDataUrl } = await import('./avatar-crop.js');
            return downscaleAvatarDataUrl(dataUrl, GROUP_AVATAR_SIZE);
          },
        },
      );
      break;
    }

    case 'demo': {
      adapter = createDemoSharingStub(config.demoGroups);
      break;
    }

    case 'cache': {
      adapter = createCachedSharing(config.snapshot);
      break;
    }

    default:
      throw new Error(`Sharing not supported for backend: ${backendType}`);
  }

  // Validate against the canonical interface — fail loud at init
  validateSharingAdapter(adapter, backendType);

  return adapter;
}

// Re-export createDriveSharing for backward compatibility
export { createDriveSharing } from './sharing-drive.js';
