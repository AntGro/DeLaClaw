// ===================================================================
// add-position-pure.js — Per-bucket quick-add landing spot.
//
// A bucket row (a `lists` row or a `todo_categories` row) may carry
// an `add_position`: 'top' or 'bottom' — where the next quick-added
// item lands. Missing or anything else means the surface's historic
// default: Lists append at the bottom, TODOs prepend at the top, so
// an untouched account behaves exactly as before the setting
// existed. Only manually ordered surfaces carry it: Habits order by
// due date and Memory decks by the review queue, so neither offers
// the setting.
//
// Like positioning itself (category_id / sort_order), the field
// lives on the personal bucket row — for a shared item the pointer
// is planted with the sort this computes, and the group file never
// hears about the setting.
//
// DOM-free and DB-free so tests can import it directly (same pattern
// as privacy-pure.js / sections-pure.js).
// ===================================================================

/** Anything that isn't an explicit position means "surface default". */
export function normalizeAddPosition(v) {
  return v === 'top' || v === 'bottom' ? v : null;
}

/** The position a bucket's quick-add uses: its own setting, else the surface default. */
export function bucketAddPosition(row, fallback) {
  return normalizeAddPosition(row?.add_position) || fallback;
}

/**
 * The sort_order for a newly quick-added item among `items` (the
 * rows it will be ordered with — every item in a list, the pending
 * TODOs in a category): one past the current extreme in the
 * position's direction, 0 in an empty bucket.
 */
export function addPositionSortOrder(items, position) {
  const orders = (items || []).map(i => i.sort_order || 0);
  if (!orders.length) return 0;
  return position === 'top' ? Math.min(...orders) - 1 : Math.max(...orders) + 1;
}
