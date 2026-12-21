// ===================================================================
// privacy-pure.js — On-screen privacy masking: pure inheritance logic.
//
// Every item, bucket and section carries a three-state `privacy`
// setting on its PERSONAL row: null/undefined = inherit, 'hidden',
// or 'visible'. For a shared item the personal row is the pointer,
// exactly like positioning (category_id / sort_order), so the group
// file never changes and other members can't tell the flag exists.
//
// Resolution walks a chain nearest-first (item, bucket, section,
// parent sections…) and the nearest explicit setting wins; a chain
// with no explicit setting is visible. A chain is a list of entries
// { key, privacy }, where key is "table:id" — the key is what a
// session reveal names. Revealing a bucket or section reveals its
// whole subtree, because every descendant's chain passes through
// that entry's key.
//
// DOM-free and DB-free so tests can import it directly (same pattern
// as sections-pure.js). The session reveal set lives here too, since
// "is this masked right now" is one question, not two; timers and
// re-renders belong to privacy.js.
// ===================================================================

/** Anything that isn't an explicit setting means inherit. */
export function normalizePrivacy(v) {
  return v === 'hidden' || v === 'visible' ? v : null;
}

export function privacyKey(table, id) {
  return `${table}:${id}`;
}

/** One chain entry for a personal row, or null without a row/id. */
export function privacyEntry(table, row) {
  if (!row || row.id == null) return null;
  return { key: privacyKey(table, row.id), privacy: normalizePrivacy(row.privacy) };
}

/**
 * Chain for a bucket/section node and its ancestors, nearest first.
 * `byId` is a sections-pure tree map ({ row, parentId } nodes); a
 * missing node yields an empty chain, and a corrupt parent loop
 * stops instead of spinning (buildSectionTree already degrades
 * cycles to the top level — this is belt and braces).
 */
export function privacyChainForNode(table, nodeId, byId) {
  const chain = [];
  const seen = new Set();
  let id = nodeId;
  while (id != null && byId && byId.has(id) && !seen.has(id)) {
    seen.add(id);
    const node = byId.get(id);
    const entry = privacyEntry(table, node.row);
    if (entry) chain.push(entry);
    id = node.parentId;
  }
  return chain;
}

/**
 * Chain for an item: its own row first, then its bucket and the
 * sections above it. Events and birthdays have no bucket, so they
 * pass no bucketId and get a one-entry chain.
 */
export function privacyChainForItem({ table, row, bucketTable, bucketId, byId }) {
  const chain = [];
  const own = privacyEntry(table, row);
  if (own) chain.push(own);
  if (bucketTable && bucketId != null) chain.push(...privacyChainForNode(bucketTable, bucketId, byId));
  return chain;
}

/** Nearest explicit setting wins; silence all the way up is visible. */
export function resolvePrivacy(chain) {
  for (const entry of chain || []) {
    const p = normalizePrivacy(entry && entry.privacy);
    if (p) return p;
  }
  return 'visible';
}

export function isChainHidden(chain) {
  return resolvePrivacy(chain) === 'hidden';
}

// ── Session reveals ──────────────────────────────────────────────────
// A reveal names one key (an item, a bucket, a section) and lasts
// for this session only: privacy.js clears the set on tab switch and
// after an idle minute, and nothing here is ever persisted or synced.

const _reveals = new Set();

export function revealPrivacyKey(key) {
  if (key) _reveals.add(key);
}

export function hidePrivacyKey(key) {
  _reveals.delete(key);
}

export function clearPrivacyReveals() {
  _reveals.clear();
}

export function hasPrivacyReveals() {
  return _reveals.size > 0;
}

export function isPrivacyKeyRevealed(key) {
  return _reveals.has(key);
}

/**
 * The one question renderers and search ask: hidden by inheritance
 * AND not currently revealed, directly or through an ancestor.
 * Search uses the same predicate, so a hidden term matches nothing
 * while a revealed item searches normally.
 */
export function isMasked(chain) {
  if (!isChainHidden(chain)) return false;
  return !(chain || []).some(entry => entry && _reveals.has(entry.key));
}

/**
 * The eye a bucket label should carry, or null. A masked bucket keeps
 * its own eye, which reveals its subtree. A visible bucket inside a
 * hidden section isn't masked itself — nearest explicit wins — while
 * its path still shows dots for the section, and dots with no control
 * are a dead end. So the label then carries the nearest masked
 * ancestor's eye, which reveals that ancestor's whole subtree for the
 * session, exactly as the ancestor's own header eye would. Each
 * ancestor is judged on its own chain, so a revealed ancestor drops
 * out and the next masked one above it takes the eye.
 */
export function privacyLabelEyeKey(chain) {
  const entries = (chain || []).filter(Boolean);
  for (let i = 0; i < entries.length; i++) {
    if (isMasked(entries.slice(i))) return entries[i].key;
  }
  return null;
}
