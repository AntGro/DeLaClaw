// Shared-pointer convergence: a group item and its personal pointer
// travel in different Drive files, so another tab or device can see one
// before the other. The creator grace period avoids the common duplicate;
// repair enforces the invariant when timing or clocks defeat the grace.

export const SHARED_POINTER_GRACE_MS = 60_000;

export function sharedPointerKey(groupId, sharedId) {
  return `${groupId || ''}\u0000${sharedId || ''}`;
}

// Milliseconds until an own share may be treated as missing its pointer.
// Missing shared_at (items shared before the field existed) gets no grace.
// A timestamp more than one grace period in the future is clock skew, not
// evidence of a just-staged share, so it gets no grace either.
export function ownShareGraceDelay(item, myMemberId, now = Date.now()) {
  if (!item || !myMemberId || item.created_by !== myMemberId) return 0;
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

// Extra rows beyond one pointer per group + shared_id. A personal
// placement beats the automatically created Shared one; latest
// updated_at and then row id make the keeper the same on every device.
export function duplicateSharedPointers(rows, isSharedPlacement = () => false) {
  const byItem = new Map();
  for (const row of rows || []) {
    if (!row?.shared_id || !row.shared_group_id) continue;
    const key = sharedPointerKey(row.shared_group_id, row.shared_id);
    if (!byItem.has(key)) byItem.set(key, []);
    byItem.get(key).push(row);
  }
  const extras = [];
  for (const pointers of byItem.values()) {
    if (pointers.length < 2) continue;
    pointers.sort((a, b) =>
      Number(isSharedPlacement(a)) - Number(isSharedPlacement(b))
      || pointerUpdatedAt(b) - pointerUpdatedAt(a)
      || String(a.id).localeCompare(String(b.id)));
    extras.push(...pointers.slice(1));
  }
  return extras;
}

// Delete only extra personal rows, through the normal database path so
// Drive intents and calendar dirty marks see the deletion. The group item
// is never touched. A failed delete keeps the row for a later repair.
export async function repairDuplicateSharedPointers(db, table, rows, isSharedPlacement) {
  const deleted = new Set();
  for (const extra of duplicateSharedPointers(rows, isSharedPlacement)) {
    try {
      const { error } = await db.from(table).delete().eq('id', extra.id);
      if (error) throw error;
      deleted.add(extra.id);
    } catch (e) {
      console.warn(`shared pointer repair (${table}):`, e);
    }
  }
  return {
    rows: (rows || []).filter(row => !deleted.has(row.id)),
    changed: deleted.size > 0,
  };
}
