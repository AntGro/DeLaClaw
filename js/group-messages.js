// ===================================================================
// GROUP MESSAGES — the messaging engine behind the sharing adapters
// ===================================================================
//
// A group's conversation is two sibling files in the group folder, and
// deliberately NOT a SHARING_ITEM_TYPES entry: a message has no local
// pointer row, no bucket, no placement — it is a flat log every member
// reads whole.
//
//   messages.json  the log, a plain JSON array, newest 200 kept
//   extra_1.json   the read cursors, one monotonic row per member
//                  (the first placeholder, claimed for receipts)
//
// Both files existed empty in every group folder since creation, in the
// required join set, so every member's grant already covers them and no
// migration exists. This module is transport-free: an adapter supplies
// a host (where entries live, who I am, how a dirty file flushes, where
// my personal cursor persists) and gets the whole messaging surface.
// The Drive adapter flushes through reconcileAndUploadGroupFile, the
// demo stub settles locally, and the read-only cache reuses the pure
// helpers below to answer reads from the offline snapshot.
//
// Message  { id, author_id, author_name, text, sent_at, edited_at,
//            updated_at, reply_to? }
//   author_id is immutable and never `created_by`: removal rewrites
//   created_by to the creator, and a former member's words must stay
//   theirs. author_name is the send-time snapshot of the author's
//   group pseudo — views show the roster name while the author is a
//   member and the snapshot (marked former) after they leave.
//   sent_at is absolute UTC at send, rendered in the reader's local
//   time; merge is by id, display and prune order is (sent_at, id).
//   updated_at carries edits through the reconcile (newer wins);
//   edited_at is what a view may show, null until an edit lands.
//   reply_to, when present, is { id, author_id, author_name, excerpt }:
//   a snapshot of the replied-to message captured at send time — its
//   id, its author's identity and a bounded excerpt of its words —
//   stored on the reply itself, so the quote renders exactly as sent
//   even if the original is later edited, deleted or pruned out of
//   the retained window. Older messages simply carry no reply_to.
//
// Cursor   { member_id, up_to_at, up_to_id, updated_at }
//   "Read everything up to (up_to_at, up_to_id) in log order."
//   Monotonic per member, merged by max, never by updated_at: a stale
//   device can never unread what another device read.
//
// Send state is local and never persisted into the shared file: a
// message this tab staged but no upload acknowledged is `sending`, one
// whose upload failed is `failed` and stays in the log, visible, with
// its create intent retained — so a retry (or the next successful
// flush of the file, whichever comes first) carries it, and the
// reconcile protects it meanwhile. Only getMessages annotates the
// status, on copies; the stored rows never carry it.
//
// Gates live here, not in a view: 5,000 characters, 20 sends a minute
// per group (client-side; the file is writable by every member, so this
// is manners, not security), own-message edits, hard delete by the
// author or the group creator, no tombstones. Receipts are always on,
// no opt-out: opening a conversation publishes a cursor.
//
// ===================================================================

import {
  createIntentState, markCreated, markDeleted, discardIntent,
  reconcileItems, captureIntents, acknowledgeIntents,
} from './sharing-file-reconcile.js';

export const MESSAGES_FILE = 'messages';
export const CURSORS_FILE = 'extra_1';
export const MESSAGE_FILES = [MESSAGES_FILE, CURSORS_FILE];

export const MESSAGE_LIMIT = 200;          // messages kept per group
export const MESSAGE_MAX_CHARS = 5000;
export const MESSAGE_RATE_LIMIT = 20;      // sends per group per minute
export const MESSAGE_RATE_WINDOW_MS = 60_000;
export const MESSAGE_POLL_MS = 4_000;      // open-conversation poll
export const REPLY_EXCERPT_MAX = 120;      // chars of the original a reply quotes

/** An error a view can toast by code, never by parsing the message. */
export function messageError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

/** Log order: sent_at, ties by id. The one order display and prune read. */
export function compareMessages(a, b) {
  if (a.sent_at !== b.sent_at) return a.sent_at < b.sent_at ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function sortMessages(messages) {
  return [...messages].sort(compareMessages);
}

/**
 * The rows of a downloaded log this app can stand behind. A group file
 * is writable by every member outside the app, so a row without the
 * identity and timestamp the merge reads is dropped, never guessed at.
 * Text is kept as written — the 5,000 gate is on the way in, and
 * truncating someone else's row on read would rewrite it on the next
 * upload.
 */
/**
 * A message's words as a quote carries them: one line, whitespace
 * collapsed, bounded to REPLY_EXCERPT_MAX. The snapshot is taken at
 * send time and never refreshed — it quotes what was replied to,
 * not what the original may have become since.
 */
export function replyExcerpt(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, REPLY_EXCERPT_MAX);
}

/**
 * A reply reference as the log may carry it, or null. The id is the
 * reference; the rest is the denormalised snapshot a view renders
 * when the original is gone. Anything malformed is dropped whole —
 * a crafted file can neither smuggle an unbounded excerpt nor point
 * a quote at a non-string id — while the message itself stands.
 */
export function sanitizeReplyRef(r) {
  if (!r || typeof r !== 'object') return null;
  if (typeof r.id !== 'string' || !r.id) return null;
  return {
    id: r.id,
    author_id: typeof r.author_id === 'string' ? r.author_id : '',
    author_name: typeof r.author_name === 'string' ? r.author_name : '',
    excerpt: typeof r.excerpt === 'string' ? replyExcerpt(r.excerpt) : '',
  };
}

export function sanitizeMessages(rows) {
  const out = [];
  for (const m of Array.isArray(rows) ? rows : []) {
    if (!m || typeof m !== 'object') continue;
    if (typeof m.id !== 'string' || !m.id) continue;
    if (typeof m.author_id !== 'string' || !m.author_id) continue;
    if (typeof m.text !== 'string') continue;
    if (typeof m.sent_at !== 'string' || !m.sent_at) continue;
    const replyTo = sanitizeReplyRef(m.reply_to);
    out.push({
      id: m.id,
      author_id: m.author_id,
      author_name: typeof m.author_name === 'string' ? m.author_name : '',
      text: m.text,
      sent_at: m.sent_at,
      edited_at: typeof m.edited_at === 'string' ? m.edited_at : null,
      updated_at: typeof m.updated_at === 'string' && m.updated_at ? m.updated_at : m.sent_at,
      ...(replyTo ? { reply_to: replyTo } : {}),
    });
  }
  return sortMessages(out);
}

export function sanitizeCursors(rows) {
  const out = [];
  for (const c of Array.isArray(rows) ? rows : []) {
    if (!c || typeof c !== 'object') continue;
    if (typeof c.member_id !== 'string' || !c.member_id) continue;
    if (typeof c.up_to_at !== 'string' || !c.up_to_at) continue;
    out.push({
      member_id: c.member_id,
      up_to_at: c.up_to_at,
      up_to_id: typeof c.up_to_id === 'string' ? c.up_to_id : '',
      updated_at: typeof c.updated_at === 'string' ? c.updated_at : c.up_to_at,
    });
  }
  return mergeCursors([], out);
}

/**
 * The newest MESSAGE_LIMIT, deterministic in log order, plus any
 * protected row (a pending create) the cut would take: a message this
 * tab sent but no upload acknowledged yet — clock skew or a long
 * failure can date it older than the cut — is never pruned out from
 * under its sender. The file may hold a row or two over the limit
 * until the flush after the acknowledgement, which prunes again.
 * No delete intent is recorded for a pruned row: a stale remote copy
 * re-accepted by the reconcile is re-pruned by the same arithmetic.
 */
export function pruneMessages(messages, protectedIds = new Set(), limit = MESSAGE_LIMIT) {
  const sorted = sortMessages(messages);
  if (sorted.length <= limit) return sorted;
  const kept = sorted.slice(-limit);
  const keptIds = new Set(kept.map(m => m.id));
  const extra = sorted.filter(m => protectedIds.has(m.id) && !keptIds.has(m.id));
  return extra.length ? sortMessages([...kept, ...extra]) : kept;
}

/** Cursor order: (up_to_at, up_to_id), the log position each names. */
export function compareCursors(a, b) {
  if (!a) return b ? -1 : 0;
  if (!b) return 1;
  if (a.up_to_at !== b.up_to_at) return a.up_to_at < b.up_to_at ? -1 : 1;
  const ai = a.up_to_id || '', bi = b.up_to_id || '';
  return ai < bi ? -1 : ai > bi ? 1 : 0;
}

export function maxCursor(a, b) {
  return compareCursors(a, b) >= 0 ? (a || null) : b;
}

/**
 * Per-member monotonic merge — never reconcileItems, whose absence
 * means deletion: a cursor row missing on one side is a member who
 * has not read there yet, and the further cursor always wins, so no
 * device can unread another's reading.
 */
export function mergeCursors(local, remote) {
  const byMember = new Map();
  for (const c of [...(remote || []), ...(local || [])]) {
    const cur = byMember.get(c.member_id);
    if (!cur || compareCursors(c, cur) > 0
      || (compareCursors(c, cur) === 0 && (c.updated_at || '') > (cur.updated_at || ''))) {
      byMember.set(c.member_id, c);
    }
  }
  return [...byMember.values()].sort((a, b) => (a.member_id < b.member_id ? -1 : 1));
}

/** Whether a message sits after a cursor in log order. */
export function messageAfterCursor(message, cursor) {
  if (!cursor) return true;
  if (message.sent_at !== cursor.up_to_at) return message.sent_at > cursor.up_to_at;
  return message.id > (cursor.up_to_id || '');
}

/**
 * Unread for one member: other people's messages past their cursor.
 * Own messages are never unread, whatever their state; no cursor yet
 * (a fresh joiner) means the retained log is unread until opened.
 */
export function unreadCount(messages, cursor, myId) {
  return (messages || []).filter(m => m.author_id !== myId && messageAfterCursor(m, cursor)).length;
}

/** Text as the log stores it, or the coded error a view toasts. */
export function validateMessageText(text) {
  const clean = String(text ?? '').trim();
  if (!clean) throw messageError('message_empty', 'Message is empty');
  if (clean.length > MESSAGE_MAX_CHARS) {
    throw messageError('message_too_long',
      `Message is ${clean.length} characters, the limit is ${MESSAGE_MAX_CHARS}`,
      { limit: MESSAGE_MAX_CHARS });
  }
  return clean;
}

/** The messaging state one group entry carries, created lazily. */
export function ensureMessageState(entry) {
  if (!Array.isArray(entry.messages)) entry.messages = [];
  if (!Array.isArray(entry.readCursors)) entry.readCursors = [];
  if (!entry.messageIntents) entry.messageIntents = createIntentState();
  if (!entry.messageOutbox) entry.messageOutbox = new Map(); // id -> { status: 'sending'|'failed' }
  return entry;
}

/**
 * The engine. Host:
 *   entry(groupId)                  the loaded group entry, or null
 *   me(groupId)                     Promise<member|null> — my roster row
 *   myId(groupId)                   my member id synchronously, or null
 *   flush(groupId, fileKey)         Promise — upload one dirty file;
 *                                   omitted, the file settles locally (demo)
 *   emit(event, detail)
 *   loadPersonalCursor(groupId)     Promise<cursor|null>
 *   savePersonalCursor(groupId, c)  Promise
 *   pollGroup(groupId)              Promise<boolean> — one messages+cursors
 *                                   poll; omitted, polling is a no-op
 *   now() / newId()                 injectable clock and ids (tests)
 */
export function createGroupMessaging(host) {
  const now = host.now || (() => new Date().toISOString());
  const newId = host.newId || (() => crypto.randomUUID());
  const emit = host.emit || (() => {});
  const _personal = new Map();       // groupId -> cursor|null, once loaded
  const _sendLog = new Map();        // groupId -> [{ id, at }] accepted this tab
  const _unpublished = new Set();    // groups whose cursor flush failed
  let _pollTimer = null;
  let _pollGroupId = null;
  let _pollRunning = false;

  function entryOrThrow(groupId) {
    const e = host.entry(groupId);
    if (!e) throw messageError('message_group_not_loaded', `Group ${groupId} not loaded`);
    return ensureMessageState(e);
  }

  /** A stored row as views read it: a copy, with this tab's send state. */
  function annotate(entry, m) {
    return { ...m, status: entry.messageOutbox.get(m.id)?.status || 'sent' };
  }

  function getMessages(groupId) {
    const e = host.entry(groupId);
    if (!e) return [];
    ensureMessageState(e);
    return sortMessages(e.messages).map(m => annotate(e, m));
  }

  function announceMessages(groupId) {
    emit('messages-changed', { groupId, messages: getMessages(groupId) });
  }
  function announceCursors(groupId) {
    emit('read-cursors-changed', { groupId, cursors: getReadCursors(groupId) });
  }

  async function flush(groupId, fileKey) {
    if (host.flush) return host.flush(groupId, fileKey);
    // No transport (demo): the file settles here, intents acknowledged
    // exactly as a landed upload would acknowledge them.
    const spec = fileSpec(groupId, fileKey);
    spec.acknowledge?.(spec.capture?.(spec.readLocal()));
  }

  /**
   * The transport-free half of one group file: what a flush reads, how
   * a download merges, what installing it announces, and the intent
   * bookkeeping a landed upload acknowledges. The Drive adapter adds
   * the folder, the file name and the meta, and inherits its failure
   * policy from reconcileAndUploadGroupFile.
   */
  function fileSpec(groupId, fileKey) {
    const e = entryOrThrow(groupId);
    if (fileKey === CURSORS_FILE) {
      return {
        remoteUsable: Array.isArray,
        readLocal: () => e.readCursors,
        merge: (local, remote) => mergeCursors(local, sanitizeCursors(remote)),
        install: (merged, before) => {
          e.readCursors = merged;
          if (JSON.stringify(before) !== JSON.stringify(merged)) announceCursors(groupId);
        },
      };
    }
    const intents = e.messageIntents;
    return {
      remoteUsable: Array.isArray,
      readLocal: () => e.messages,
      // By id, intent-aware, then log order and the prune — a concurrent
      // append survives, a pending create is retained and protected
      // from the cut, a pending delete suppresses the stale copy, a
      // remote deletion beats a pending edit, same row newer wins.
      merge: (local, remote) => pruneMessages(
        reconcileItems(local, sanitizeMessages(remote), intents),
        intents.createdIds),
      install: (merged, before) => {
        e.messages = merged;
        // A row the merge dropped (pruned, remotely deleted) takes its
        // local send state with it; a pending create is protected, so
        // this only ever clears state for rows that truly left the log.
        const ids = new Set(merged.map(m => m.id));
        for (const id of [...e.messageOutbox.keys()]) if (!ids.has(id)) e.messageOutbox.delete(id);
        if (JSON.stringify(before) !== JSON.stringify(merged)) announceMessages(groupId);
      },
      capture: payload => captureIntents(intents, payload),
      acknowledge: captured => {
        acknowledgeIntents(intents, captured);
        // What the upload carried has landed, failed sends included:
        // their state clears whoever's flush carried them.
        for (const id of captured.createdIds) {
          if (captured.payloadIds.has(id)) e.messageOutbox.delete(id);
        }
      },
    };
  }

  /** Apply a downloaded file (the poll's path), announcing real change. */
  function installRemote(groupId, fileKey, data) {
    const e = host.entry(groupId);
    if (!e || !Array.isArray(data)) return false;
    ensureMessageState(e);
    const spec = fileSpec(groupId, fileKey);
    const before = spec.readLocal();
    const merged = spec.merge(before, data);
    if (JSON.stringify(before) === JSON.stringify(merged)) return false;
    spec.install(merged, before);
    return true;
  }

  // ── Identity and permission ──

  async function joinedMe(groupId) {
    const me = await host.me(groupId);
    if (!me) throw messageError('message_forbidden', 'Current group member not found');
    // A pending invitee holds Drive access and can read the retained
    // log; writing waits for the join that names them in the roster.
    if (me.status && me.status !== 'joined') {
      throw messageError('message_forbidden', 'Join the group before writing to it');
    }
    return me;
  }

  function isCreator(entry, me) {
    return me.role === 'creator' || me.member_id === entry.group?.created_by;
  }

  // ── Rate limit ──

  function assertRate(groupId, entry, me) {
    const at = Date.parse(now());
    const since = at - MESSAGE_RATE_WINDOW_MS;
    // This tab's accepted sends, and my rows already in the log — the
    // second half is what makes the limit hold across my devices, the
    // first what keeps a send-then-delete from laundering a slot.
    const ids = new Set();
    for (const s of _sendLog.get(groupId) || []) if (s.at > since) ids.add(s.id);
    for (const m of entry.messages) {
      const t = Date.parse(m.sent_at);
      if (m.author_id === me.member_id && t > since && t <= at) ids.add(m.id);
    }
    if (ids.size >= MESSAGE_RATE_LIMIT) {
      const oldest = Math.min(
        ...(_sendLog.get(groupId) || []).filter(s => s.at > since).map(s => s.at),
        ...entry.messages.filter(m => m.author_id === me.member_id)
          .map(m => Date.parse(m.sent_at)).filter(t => t > since && t <= at));
      throw messageError('message_rate_limited',
        `At most ${MESSAGE_RATE_LIMIT} messages a minute in one group`,
        { limit: MESSAGE_RATE_LIMIT, retryAfterMs: Math.max(0, oldest + MESSAGE_RATE_WINDOW_MS - at) });
    }
  }

  // ── Sending ──

  async function deliver(groupId, entry, message) {
    entry.messageOutbox.set(message.id, { status: 'sending' });
    try {
      await flush(groupId, MESSAGES_FILE);
    } catch (err) {
      // The message stays in the log, visible as failed, its create
      // intent retained: a retry — or the next flush of the file that
      // lands — carries it. Nothing is rolled back; words the user
      // typed are never silently dropped. A transient pre-flush
      // download failure never reaches here: the flush defers and
      // retries it, and the message simply stays `sending`.
      if (entry.messages.some(m => m.id === message.id)) {
        entry.messageOutbox.set(message.id, { status: 'failed' });
      }
      announceMessages(groupId);
      err.messageId = message.id;
      throw err;
    }
    entry.messageOutbox.delete(message.id);
    announceMessages(groupId);
    const cur = entry.messages.find(m => m.id === message.id);
    return cur ? annotate(entry, cur) : { ...message, status: 'sent' };
  }

  /**
   * Send one message. opts.id makes the call idempotent — the same id
   * again returns the standing message (retrying it if it failed),
   * never a second copy; opts.onStaged(message) fires at staging, so a
   * view renders optimistically before the network. opts.reply is the
   * quote snapshot the view captured when the reply was aimed (the
   * target may since have been deleted — the snapshot is the quote),
   * sanitised here like any row the log carries and stored on the
   * message; a retry needs no second telling, the reference rides
   * the row. Rejects with a coded error for the gates, and with the
   * transport error (carrying messageId) when the upload fails — the
   * message itself stays in the log as failed either way.
   */
  async function sendMessage(groupId, text, opts = {}) {
    const e = entryOrThrow(groupId);
    if (opts.id) {
      const standing = e.messages.find(m => m.id === opts.id);
      if (standing) {
        return e.messageOutbox.get(standing.id)?.status === 'failed'
          ? retryMessage(groupId, standing.id)
          : annotate(e, standing);
      }
    }
    const clean = validateMessageText(text);
    const me = await joinedMe(groupId);
    assertRate(groupId, e, me);
    const at = now();
    const replyTo = sanitizeReplyRef(opts.reply);
    const message = {
      id: opts.id || newId(),
      author_id: me.member_id,
      author_name: me.display_name || '',
      text: clean,
      sent_at: at,
      edited_at: null,
      updated_at: at,
      ...(replyTo ? { reply_to: replyTo } : {}),
    };
    e.messages = sortMessages([...e.messages, message]);
    markCreated(e.messageIntents, message.id);
    e.messageOutbox.set(message.id, { status: 'sending' });
    if (!_sendLog.has(groupId)) _sendLog.set(groupId, []);
    _sendLog.get(groupId).push({ id: message.id, at: Date.parse(at) });
    opts.onStaged?.(annotate(e, message));
    announceMessages(groupId);
    return deliver(groupId, e, message);
  }

  /**
   * Retry a failed send, same id, same sent_at. A sent message is a
   * no-op. A retry is a write like any other: membership and authorship
   * are checked before anything flushes, exactly as edit and delete
   * check them — a member who has left, or fallen back to pending,
   * since the send failed cannot push the message into the log in the
   * window before their Drive grant is revoked, and no one retries
   * another member's words. (markMessagesRead is the deliberate
   * exception among the writes: a cursor row is the caller's own and
   * asserts only that they read what their grant lets them read.)
   */
  async function retryMessage(groupId, messageId) {
    const e = entryOrThrow(groupId);
    const me = await joinedMe(groupId);
    const message = e.messages.find(m => m.id === messageId);
    if (!message) throw messageError('message_not_found', `Message ${messageId} not found`);
    if (message.author_id !== me.member_id) {
      throw messageError('message_forbidden', 'Only the author can retry a message');
    }
    if (!e.messageOutbox.has(messageId)) return annotate(e, message);
    markCreated(e.messageIntents, messageId);
    e.messageOutbox.set(messageId, { status: 'sending' });
    announceMessages(groupId);
    return deliver(groupId, e, message);
  }

  /** Edit my own message. The creator deletes anyone's, edits no one's but theirs. */
  async function editMessage(groupId, messageId, text, opts = {}) {
    const e = entryOrThrow(groupId);
    const clean = validateMessageText(text);
    const me = await joinedMe(groupId);
    const message = e.messages.find(m => m.id === messageId);
    if (!message) throw messageError('message_not_found', `Message ${messageId} not found`);
    if (message.author_id !== me.member_id) {
      throw messageError('message_forbidden', 'Only the author can edit a message');
    }
    if (clean === message.text) return annotate(e, message);
    const prev = { ...message };
    const at = now();
    Object.assign(message, { text: clean, edited_at: at, updated_at: at });
    opts.onStaged?.(annotate(e, message));
    announceMessages(groupId);
    try {
      await flush(groupId, MESSAGES_FILE);
    } catch (err) {
      // Roll the staging back, unless a reconcile meanwhile installed
      // something else for this row — that something is newer truth.
      const cur = e.messages.find(m => m.id === messageId);
      if (cur && cur.updated_at === at) Object.assign(cur, prev);
      announceMessages(groupId);
      throw err;
    }
    announceMessages(groupId);
    const cur = e.messages.find(m => m.id === messageId);
    return cur ? annotate(e, cur) : { ...message, status: 'sent' };
  }

  /**
   * Hard delete, no tombstone: the author, or the group creator for
   * anyone's. A failed own send deletes the same way — through the
   * flush, because a timed-out upload may still have landed.
   */
  async function deleteMessage(groupId, messageId, opts = {}) {
    const e = entryOrThrow(groupId);
    const me = await joinedMe(groupId);
    const idx = e.messages.findIndex(m => m.id === messageId);
    if (idx < 0) throw messageError('message_not_found', `Message ${messageId} not found`);
    const message = e.messages[idx];
    if (message.author_id !== me.member_id && !isCreator(e, me)) {
      throw messageError('message_forbidden', 'Only the author or the group creator can delete a message');
    }
    const intents = e.messageIntents;
    const prevIntents = { created: intents.createdIds.has(messageId), deleted: intents.deletedIds.has(messageId) };
    const prevOutbox = e.messageOutbox.get(messageId);
    e.messages.splice(idx, 1);
    e.messageOutbox.delete(messageId);
    markDeleted(intents, messageId);
    opts.onStaged?.({ groupId, messageId });
    announceMessages(groupId);
    try {
      await flush(groupId, MESSAGES_FILE);
    } catch (err) {
      if (!e.messages.some(m => m.id === messageId)) {
        e.messages = sortMessages([...e.messages, message]);
      }
      discardIntent(intents, messageId);
      if (prevIntents.created) intents.createdIds.add(messageId);
      if (prevIntents.deleted) intents.deletedIds.add(messageId);
      if (prevOutbox) e.messageOutbox.set(messageId, prevOutbox);
      announceMessages(groupId);
      throw err;
    }
    announceMessages(groupId);
  }

  // ── Receipts ──

  async function primePersonalCursor(groupId) {
    if (_personal.has(groupId)) return _personal.get(groupId);
    let cursor = null;
    try { cursor = await host.loadPersonalCursor?.(groupId) || null; }
    catch (err) { console.warn(`sharing: personal read cursor load failed for ${groupId}:`, err); }
    _personal.set(groupId, cursor);
    return cursor;
  }

  /** Load my personal cursors for the groups a session holds. */
  async function prime(groupIds) {
    await Promise.all((groupIds || []).map(id => primePersonalCursor(id)));
  }

  function publishedCursor(entry, memberId) {
    return entry.readCursors.find(c => c.member_id === memberId) || null;
  }

  /** My cursor: the personal one is authoritative, the published copy
   *  the fallback and the healer — whichever read further wins. */
  function getMyReadCursor(groupId) {
    const e = host.entry(groupId);
    if (!e) return null;
    ensureMessageState(e);
    const myId = host.myId(groupId);
    return maxCursor(_personal.get(groupId) || null, myId ? publishedCursor(e, myId) : null);
  }

  /** Every member's published cursor, mine at its authoritative value. */
  function getReadCursors(groupId) {
    const e = host.entry(groupId);
    if (!e) return [];
    ensureMessageState(e);
    const myId = host.myId(groupId);
    const mine = getMyReadCursor(groupId);
    const rows = e.readCursors.filter(c => c.member_id !== myId).map(c => ({ ...c }));
    if (mine && myId) rows.push({ ...mine, member_id: myId });
    return rows;
  }

  function getUnreadCount(groupId) {
    const e = host.entry(groupId);
    if (!e) return 0;
    ensureMessageState(e);
    return unreadCount(e.messages, getMyReadCursor(groupId), host.myId(groupId));
  }

  /**
   * Read up to a message (default: the log's end, failed own sends
   * aside), if that advances my cursor. Personal settings first — that
   * copy is authoritative — then the published row, through the same
   * debounced flush as everything else. Transport failure never throws
   * here: receipts are not worth an error toast, the personal cursor
   * stands, and the published row rides the next flush of its file.
   * No advance, no write at all.
   */
  async function markMessagesRead(groupId, messageId) {
    const e = host.entry(groupId);
    if (!e) return null;
    ensureMessageState(e);
    const me = await host.me(groupId).catch(() => null);
    if (!me) return null;
    await primePersonalCursor(groupId);
    const current = getMyReadCursor(groupId);
    const target = messageId
      ? e.messages.find(m => m.id === messageId)
      : [...sortMessages(e.messages)].reverse()
          .find(m => e.messageOutbox.get(m.id)?.status !== 'failed');
    if (!target) return current;
    const candidate = {
      member_id: me.member_id,
      up_to_at: target.sent_at,
      up_to_id: target.id,
      updated_at: now(),
    };
    if (compareCursors(candidate, current) <= 0) {
      // No advance is no write — unless the last publish never landed.
      // Memory already holds the merged row, so without this the failed
      // flush was the only attempt there would ever be.
      if (_unpublished.has(groupId)) {
        try { await flush(groupId, CURSORS_FILE); _unpublished.delete(groupId); }
        catch (err) { console.warn(`sharing: read cursor publish failed for ${groupId}:`, err); }
      }
      return current;
    }
    _personal.set(groupId, candidate);
    try { await host.savePersonalCursor?.(groupId, candidate); }
    catch (err) { console.warn(`sharing: personal read cursor save failed for ${groupId}:`, err); }
    e.readCursors = mergeCursors(e.readCursors, [candidate]);
    announceCursors(groupId);
    try { await flush(groupId, CURSORS_FILE); _unpublished.delete(groupId); }
    catch (err) {
      _unpublished.add(groupId);
      console.warn(`sharing: read cursor publish failed for ${groupId}:`, err);
    }
    return candidate;
  }

  // ── The open-conversation poll ──
  // The 15s group poll already carries messages and cursors; while a
  // conversation is open its group alone polls every 4s, two metadata
  // checks and a download only for a file that changed. One group at a
  // time, single-flight, an immediate poll on open.

  async function pollGroupMessages(groupId) {
    if (!host.pollGroup || !host.entry(groupId)) return false;
    return host.pollGroup(groupId);
  }

  function startMessagePolling(groupId) {
    stopMessagePolling();
    _pollGroupId = groupId;
    const tick = async () => {
      if (_pollRunning || _pollGroupId !== groupId) return;
      _pollRunning = true;
      try { await pollGroupMessages(groupId); }
      catch (err) { console.warn(`sharing: message poll ${groupId}:`, err); }
      finally { _pollRunning = false; }
    };
    tick();
    _pollTimer = setInterval(tick, MESSAGE_POLL_MS);
  }

  function stopMessagePolling() {
    if (_pollTimer) { clearInterval(_pollTimer); _pollTimer = null; }
    _pollGroupId = null;
  }

  return {
    getMessages, sendMessage, retryMessage, editMessage, deleteMessage,
    getReadCursors, getMyReadCursor, getUnreadCount, markMessagesRead,
    pollGroupMessages, startMessagePolling, stopMessagePolling,
    // Adapter plumbing, not the interface: the file specs a transport
    // flushes through, the poll's install, and the cursor prime.
    fileSpec, installRemote, prime,
  };
}
