// Shared-pointer convergence: a group item and its personal pointer
// travel in different Drive files, so another tab or device can see one
// before the other. The creator grace period avoids the common duplicate;
// repair enforces the invariant when timing or clocks defeat the grace.

import { normalizePrivacy } from './privacy-pure.js';
import { isOwnSharedItem } from './shared-routing.js';

export const SHARED_POINTER_GRACE_MS = 60_000;

export function sharedPointerKey(groupId, sharedId) {
  return `${groupId || ''}\u0000${sharedId || ''}`;
}

// Milliseconds until an own share may be treated as missing its pointer.
// "Own" is routing's resolver (js/shared-routing.js): the origin stamp
// where one exists, `created_by` only without it — so an event, which
// stamps nothing, reads exactly as before. An item I originated keeps
// its grace even if `created_by` was rewritten away, and a former
// member's item handed to me as creator gets none: no pointer of mine
// is in flight for it, so it lands (routed, if a rule says so) at once,
// like any other arrival. Missing shared_at (items shared before the
// field existed) gets no grace. A timestamp more than one grace period
// in the future is clock skew, not evidence of a just-staged share, so
// it gets no grace either.
export function ownShareGraceDelay(item, myMemberId, now = Date.now()) {
  if (!isOwnSharedItem(item, myMemberId)) return 0;
  const sharedAt = Date.parse(item.shared_at || '');
  if (!Number.isFinite(sharedAt)) return 0;
  const delay = sharedAt + SHARED_POINTER_GRACE_MS - now;
  return delay > 0 && delay <= SHARED_POINTER_GRACE_MS * 2 ? delay : 0;
}

const _graceTimers = new Map();

function scheduleGraceRetry(key, delay, retry) {
  const at = Date.now() + delay;
  const pending = _graceTimers.get(key);
  if (pending && pending.at <= at) return;
  if (pending) clearTimeout(pending.timer);
  const timer = setTimeout(() => {
    _graceTimers.delete(key);
    Promise.resolve()
      .then(retry)
      .catch(e => console.warn('shared pointer grace retry:', e));
  }, delay + 50);
  timer?.unref?.();
  _graceTimers.set(key, { timer, at });
}

// Keys of own, just-shared items whose pointer creation must wait. One
// retry is scheduled for the earliest expiry; that sync reschedules any
// items still inside their grace period.
export async function deferredOwnShareKeys(items, sharing, retryKey, retry, now = Date.now()) {
  const deferred = new Set();
  const memberIds = new Map();
  let earliest = Infinity;
  for (const item of items || []) {
    if (!item?.group_id || !item.shared_at) continue;
    if (!memberIds.has(item.group_id)) {
      let memberId = null;
      try { memberId = await sharing.getCurrentMemberId(item.group_id); } catch { /* no grace without identity */ }
      memberIds.set(item.group_id, memberId);
    }
    const delay = ownShareGraceDelay(item, memberIds.get(item.group_id), now);
    if (!delay) continue;
    deferred.add(sharedPointerKey(item.group_id, item.id));
    earliest = Math.min(earliest, delay);
  }
  if (deferred.size && typeof retry === 'function') scheduleGraceRetry(retryKey, earliest, retry);
  return deferred;
}

function pointerUpdatedAt(row) {
  const at = Date.parse(row?.updated_at || '');
  return Number.isFinite(at) ? at : 0;
}

// The privacy a set of duplicate pointers resolves to: an explicit
// setting beats inherit, and hidden beats visible. Privacy is the one
// loser field repair must not discard — one placement has to lose,
// but "hide this" was an instruction, and an unresolved duplicate
// must never make hidden content visible.
export function mergedPointerPrivacy(pointers) {
  const settings = (pointers || []).map(r => normalizePrivacy(r?.privacy));
  if (settings.includes('hidden')) return 'hidden';
  if (settings.includes('visible')) return 'visible';
  return null;
}

/**
 * One keeper per group + shared_id, with privacy merged across the
 * duplicates. A personal placement beats the automatically created
 * Shared one; latest updated_at and then row id make the keeper the
 * same on every device and in every fetch order. The keeper is a copy
 * carrying the merged flag, so readers (the Group index) and repair
 * get the same answer; `privacyChanged` says whether the stored
 * keeper row still needs that flag written onto it.
 */
export function resolveSharedPointers(rows, isSharedPlacement = () => false) {
  const byItem = new Map();
  for (const row of rows || []) {
    if (!row?.shared_id || !row.shared_group_id) continue;
    const key = sharedPointerKey(row.shared_group_id, row.shared_id);
    if (!byItem.has(key)) byItem.set(key, []);
    byItem.get(key).push(row);
  }
  const resolved = new Map();
  for (const [key, pointers] of byItem) {
    const ordered = [...pointers].sort((a, b) =>
      Number(isSharedPlacement(a)) - Number(isSharedPlacement(b))
      || pointerUpdatedAt(b) - pointerUpdatedAt(a)
      || String(a.id).localeCompare(String(b.id)));
    const privacy = mergedPointerPrivacy(ordered);
    resolved.set(key, {
      keeper: { ...ordered[0], privacy },
      extras: ordered.slice(1),
      privacyChanged: privacy !== normalizePrivacy(ordered[0].privacy),
    });
  }
  return resolved;
}

// Extra rows beyond one pointer per group + shared_id.
export function duplicateSharedPointers(rows, isSharedPlacement = () => false) {
  return [...resolveSharedPointers(rows, isSharedPlacement).values()].flatMap(r => r.extras);
}

// Delete only extra personal rows, through the normal database path so
// Drive intents and calendar dirty marks see the deletion. The group item
// is never touched. A failed delete keeps the row for a later repair.
//
// Order is the whole point when privacy needs merging: the merged flag
// lands on the keeper BEFORE anything is deleted, and a failed write
// skips that item's deletes entirely, so no failure can leave the only
// copy holding "hide this" deleted while the keeper never received it.
// A failed delete after a good write is harmless — the setting already
// survives on the keeper, and the next repair just retries the delete.
export async function repairDuplicateSharedPointers(db, table, rows, isSharedPlacement) {
  const deleted = new Set();
  const keepers = new Map(); // id -> keeper copy whose merged flag is stored
  for (const { keeper, extras, privacyChanged } of resolveSharedPointers(rows, isSharedPlacement).values()) {
    if (!extras.length) continue;
    if (privacyChanged) {
      try {
        const { error } = await db.from(table).update({ privacy: keeper.privacy }).eq('id', keeper.id);
        if (error) throw error;
      } catch (e) {
        console.warn(`shared pointer repair (${table}): privacy merge failed, keeping duplicates:`, e);
        continue;
      }
      keepers.set(keeper.id, keeper);
    }
    for (const extra of extras) {
      try {
        const { error } = await db.from(table).delete().eq('id', extra.id);
        if (error) throw error;
        deleted.add(extra.id);
      } catch (e) {
        console.warn(`shared pointer repair (${table}):`, e);
      }
    }
  }
  return {
    rows: (rows || []).filter(row => !deleted.has(row.id)).map(row => keepers.get(row.id) || row),
    changed: deleted.size > 0 || keepers.size > 0,
  };
}
