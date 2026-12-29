// Shared-item routing: where an item someone else shares lands here.
//
// Sharing stamps an immutable top-level `origin` on the group item —
// who shared it and the bucket it lived in at that moment (id + name,
// frozen; later moves and renames on the sharer's side never rewrite
// it, and a hidden bucket's name travels like any other, by decision).
// Each member keeps personal rules in one settings blob: items from
// this member, from that bucket, land in this bucket of mine instead
// of Shared — plus an optional "anything else from this member"
// catch-all per type. A rule only chooses the landing bucket; the
// pointer is an ordinary pointer afterwards, movable like any other,
// and nothing re-routes it behind the user's back.
//
// This module is deliberately import-free: the pure matcher is tested
// directly, and the loader takes the db / sharing adapter it reads
// through, so the three pointer syncs can ask it for a landing bucket
// without a cycle back into any view. The resolver loads rules,
// buckets and sort cursors itself — startup sync runs before the tabs
// have refreshed their category maps, so nothing here may read them.

export const SHARED_ROUTING_KEY = 'shared_routing_rules';
export const SHARED_BUCKET_NAME = '__shared__';

// The routable types and the personal tables behind each. Events have
// no bucket and birthdays / flashcards are never shared, so this map
// is the whole surface — the Group tab's Routing pane derives from it.
export const ROUTING_TYPES = {
  todo: { pointerTable: 'todos', bucketTable: 'todo_categories', fk: 'category_id', nameField: 'category' },
  habit: { pointerTable: 'habits', bucketTable: 'habit_categories', fk: 'category_id', nameField: 'category' },
  list_item: { pointerTable: 'list_items', bucketTable: 'lists', fk: 'list_id', nameField: null },
};

/**
 * The origin a group item carries, old items included. New items have
 * the immutable stamp; items shared before it fall back to the leaf
 * name sharing always wrote (`creator_category` / `payload.category`
 * / `payload.list_name`) and `created_by`. `bucket_name` stays null
 * when no stamp exists at all — '' is a real bucket (the sharer's
 * General), absence is not. This is the one identity resolver for
 * routing and the pointer grace period: a stamped `member_id` is who
 * shared the item, whatever `created_by` says now. That field is
 * management ownership, not history — removal rewrites it to the
 * group creator, and a load maps a creator no longer on the roster
 * (a leaver, say) to the creator too, so reading it beside the stamp
 * made a former member's items the creator's own and hid them from
 * the creator's Routing pane. The fallback's limits are honest ones:
 * a TODO shared before late November 2026 may carry an editor's
 * bucket, and a pre-stamp item's sharer was overwritten by that same
 * rewrite and cannot be recovered; the stamp fixes future items
 * only, which is why applying a rule shows counts and asks first
 * instead of sweeping silently.
 */
export function sharedItemOrigin(item) {
  if (!item) return { member_id: null, bucket_id: null, bucket_name: null };
  const stamp = item.origin;
  if (stamp && typeof stamp === 'object' && (stamp.member_id || stamp.bucket_id || typeof stamp.bucket_name === 'string')) {
    return {
      member_id: stamp.member_id || item.created_by || null,
      bucket_id: stamp.bucket_id || null,
      bucket_name: typeof stamp.bucket_name === 'string' ? stamp.bucket_name : null,
    };
  }
  const legacy = item.item_type === 'habit' ? item.creator_category
    : item.item_type === 'list_item' ? item.payload?.list_name
    : item.payload?.category;
  return {
    member_id: item.created_by || null,
    bucket_id: null,
    bucket_name: typeof legacy === 'string' ? legacy : null,
  };
}

/** The origin stamp a share site hands the adapter; the adapter adds
 *  the member id, the one half only it can state authoritatively. */
export function originStamp(bucketId, bucketName) {
  return { bucket_id: bucketId || null, bucket_name: typeof bucketName === 'string' ? bucketName : '' };
}

/** Whether this item is mine, by the resolver above alone — never by
 *  `created_by` beside it. An item I originated stays mine even if
 *  that field was rewritten away, and a former member's item handed
 *  to me as creator is still theirs to route. (Unshare-vs-copy reads
 *  `created_by` on purpose: the creator must keep managing items
 *  whose sharer is gone.) Own items are never routed: the share flow
 *  plants my pointer where I put the item, and the sync's grace
 *  period + duplicate repair own the recovery path — a rule landing
 *  on top of either would fight both. */
export function isOwnSharedItem(item, myMemberId) {
  if (!item || !myMemberId) return false;
  return sharedItemOrigin(item).member_id === myMemberId;
}

export function ruleMatchesOrigin(rule, origin) {
  if (rule.catch_all) return false;
  // Ids when both sides have one: a rename or a same-named bucket in
  // another section can never steal the rule. Otherwise the frozen
  // name — a rule made from a stamped item still catches the same
  // bucket's pre-stamp items, and the reverse.
  if (rule.bucket_id && origin.bucket_id) return rule.bucket_id === origin.bucket_id;
  return typeof rule.bucket_name === 'string' && rule.bucket_name === origin.bucket_name;
}

/**
 * The rule governing one received item, or null for Shared. A specific
 * origin beats the member's catch-all; own items and items whose
 * sharer is unknown match nothing.
 */
export function matchRoutingRule(rules, { groupId, type, item, myMemberId } = {}) {
  const origin = sharedItemOrigin(item);
  if (!origin.member_id || isOwnSharedItem(item, myMemberId)) return null;
  const mine = (rules || []).filter(r => r && r.group_id === groupId && r.type === type && r.member_id === origin.member_id);
  return mine.find(r => ruleMatchesOrigin(r, origin)) || mine.find(r => r.catch_all) || null;
}

/** A rule's target, judged at landing time: the bucket may have been
 *  deleted, turned into a section, or be Shared itself since the rule
 *  was made. Any of those lands in Shared and leaves the rule standing
 *  for the Routing pane to show broken — never auto-deleted, since the
 *  bucket may come back and the intent was the user's. */
export function validRoutingTarget(row) {
  return !!row && row.kind !== 'section' && row.name !== SHARED_BUCKET_NAME;
}

export function parseRoutingRules(value) {
  let parsed = value;
  if (typeof value === 'string') {
    try { parsed = JSON.parse(value); } catch { return []; }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(r => r && typeof r === 'object' && r.group_id && ROUTING_TYPES[r.type] && r.member_id && r.target_id);
}

/** One settings blob for every rule: settings merge newer-wins per
 *  key, so per-rule keys would resurrect deleted rules from a stale
 *  device; the blob travels in Drive sync and backups as it stands. */
export async function loadRoutingRules(db) {
  try {
    const { data, error } = await db.from('settings').select('value').eq('key', SHARED_ROUTING_KEY);
    if (error) throw error;
    return parseRoutingRules(data?.[0]?.value);
  } catch (e) {
    console.warn('loadRoutingRules:', e);
    return [];
  }
}

export async function saveRoutingRules(db, rules) {
  const { error } = await db.from('settings').upsert(
    { key: SHARED_ROUTING_KEY, value: JSON.stringify(rules), updated_at: new Date().toISOString() },
    { onConflict: 'key' });
  if (error) throw error;
}

/** Bottom-of-bucket sort cursors: a routed arrival joins the end of
 *  its bucket, bulk shares keeping their order behind what is already
 *  there, instead of scattering through sort_order 0 ties. */
export function sortCursors(rows, fk) {
  const cursors = new Map();
  for (const row of rows || []) {
    const bucketId = row?.[fk];
    if (!bucketId) continue;
    const order = Number(row.sort_order) || 0;
    cursors.set(bucketId, cursors.has(bucketId) ? Math.max(cursors.get(bucketId), order) : order);
  }
  return {
    next(bucketId) {
      const value = cursors.has(bucketId) ? cursors.get(bucketId) + 1 : 0;
      cursors.set(bucketId, value);
      return value;
    },
  };
}

/**
 * A landing resolver for one pointer sync, or null when no rule could
 * possibly fire (the common case — a poll every 15s must not grow
 * table reads for members who never made a rule). `targetFor(item)`
 * answers the bucket row and the sort_order to plant with, consuming
 * a cursor slot, so callers ask only once the insert is certain;
 * null means Shared, exactly as before rules existed.
 */
export async function createRoutingResolver({ db, sharing, type, items }) {
  const spec = ROUTING_TYPES[type];
  if (!spec || !db || !(items || []).length) return null;
  const rules = (await loadRoutingRules(db)).filter(r => r.type === type);
  if (!rules.length) return null;
  const groupIds = [...new Set(items.map(i => i.group_id).filter(Boolean))];
  if (!groupIds.some(id => rules.some(r => r.group_id === id))) return null;
  try {
    const [bucketsRes, pointersRes, memberIds] = await Promise.all([
      db.from(spec.bucketTable).select('*'),
      db.from(spec.pointerTable).select(`id,${spec.fk},sort_order`),
      Promise.all(groupIds.map(async id => {
        try { return [id, await sharing.getCurrentMemberId(id)]; } catch { return [id, null]; }
      })),
    ]);
    if (bucketsRes.error) throw bucketsRes.error;
    const buckets = new Map((bucketsRes.data || []).map(row => [row.id, row]));
    const myIds = new Map(memberIds);
    const cursors = sortCursors(pointersRes.data || [], spec.fk);
    return {
      rules,
      targetFor(item) {
        const rule = matchRoutingRule(rules, {
          groupId: item.group_id, type, item, myMemberId: myIds.get(item.group_id),
        });
        const row = rule ? buckets.get(rule.target_id) : null;
        if (!validRoutingTarget(row)) return null;
        return { row, sort_order: cursors.next(row.id) };
      },
    };
  } catch (e) {
    // Routing must never block a sync: Shared is always a safe landing.
    console.warn(`createRoutingResolver (${type}):`, e);
    return null;
  }
}
