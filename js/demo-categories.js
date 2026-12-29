// ===================================================================
// DEMO CATEGORIES — materialize the category/deck tables of the demo
// adapter's in-memory store from a dataset, and point items at them.
//
// Two modes per table:
//  - derive (seed data): demo seed / LLM datasets carry no category
//    rows — items name their bucket by string ('Reading > Fiction').
//    Rows are built from those strings, sections and all, and items
//    are enriched with the matching category_id / deck_id.
//  - preserve (backup restore): the dataset's own category rows are
//    authoritative — they are restored verbatim (ids, parent_id,
//    sort_order, protected rows) and items keep the category_id /
//    deck_id they were exported with. Only an item whose FK does not
//    resolve against the restored rows is repaired, from its category
//    string. Re-deriving here would flatten nested sections: exported
//    items carry leaf names only, so the tree cannot be rebuilt from
//    strings.
// ===================================================================

import { DEFAULT_CATEGORY_PALETTE, GENERAL_CATEGORY_COLOR } from './state.js';

/**
 * Fill the store's category tables from `data`.
 * `opts.preserveTables` lists category tables ('todo_categories',
 * 'habit_categories', 'flashcard_decks') whose rows in `data` must be
 * restored as-is instead of derived from item strings.
 */
export function materializeDemoCategories(store, data, opts = {}) {
  const preserve = new Set(opts.preserveTables || []);

  function buildCatRows(items, nameField, tableName, allowPaths = false) {
    const names = [...new Set((items || []).map(i => i[nameField]).filter(Boolean))];
    const ts = new Date().toISOString();
    const rows = [
      // Protected default row (empty name, like real DB)
      { id: `demo-cat-${tableName}-default`, name: '', shortname: null, color: GENERAL_CATEGORY_COLOR, sort_order: 0, is_protected: true, created_at: ts, updated_at: ts },
      // Protected __shared__ row
      { id: `demo-cat-${tableName}-shared`, name: '__shared__', shortname: null, color: GENERAL_CATEGORY_COLOR, sort_order: 9999, is_protected: true, created_at: ts, updated_at: ts },
    ];
    // Full-name → bucket-row id lookup for enriching items ('' and
    // '__shared__' resolve to the protected rows).
    const lookup = new Map([['', rows[0].id], ['__shared__', rows[1].id]]);
    // sort_order is per sibling group: root rows count from 1 (as before),
    // children of a section count from 0.
    const sortCounters = new Map();
    const nextSort = (parentId) => {
      const key = parentId || '__root';
      const v = sortCounters.get(key) ?? (parentId ? 0 : 1);
      sortCounters.set(key, v + 1);
      return v;
    };
    const pathRows = new Map(); // 'A>B' path key → section/bucket row
    let paletteIdx = 0;
    let pathIdx = 0;
    const mkRow = (name, kind, parentId) => {
      const row = {
        id: null, name, shortname: null,
        color: kind === 'section' ? '#3b82f6' : DEFAULT_CATEGORY_PALETTE[paletteIdx++ % DEFAULT_CATEGORY_PALETTE.length],
        sort_order: nextSort(parentId), is_protected: false,
        kind, parent_id: parentId, created_at: ts, updated_at: ts,
      };
      rows.push(row);
      return row;
    };
    names.forEach((name, idx) => {
      // Nested sections: a category given as a path ('Reading > Fiction')
      // becomes a section chain plus a leaf bucket, so demo data can show
      // the feature. Decks take this path too since flashcard sections
      // landed (the Geography sample section).
      const segments = allowPaths ? name.split('>').map(s => s.trim()).filter(Boolean) : [name];
      if (segments.length <= 1) {
        const row = mkRow(name, 'bucket', null);
        row.id = `demo-cat-${tableName}-${idx}`;
        lookup.set(name, row.id);
        return;
      }
      let parentId = null;
      let key = '';
      segments.forEach((seg, i) => {
        key = key ? `${key}>${seg}` : seg;
        const isLeaf = i === segments.length - 1;
        let row = pathRows.get(key);
        if (!row) {
          row = mkRow(seg, isLeaf ? 'bucket' : 'section', parentId);
          row.id = `demo-cat-${tableName}-p${pathIdx++}`;
          pathRows.set(key, row);
        }
        if (isLeaf) lookup.set(name, row.id);
        parentId = row.id;
      });
    });
    store[tableName] = rows;
    return lookup;
  }

  // Restore a table's exported rows verbatim and return a resolver for
  // repairing items whose FK does not point at a restored row.
  function preserveCatRows(tableName) {
    const rows = JSON.parse(JSON.stringify(data[tableName] || []));
    store[tableName] = rows;
    const byId = new Map(rows.map(r => [r.id, r]));
    const defaultId = (rows.find(r => r.is_protected && r.name === '')
      || rows.find(r => r.name === ''))?.id || null;
    const resolveString = (name) => {
      if (!name) return defaultId;
      if (name === '__shared__') return rows.find(r => r.name === '__shared__')?.id || null;
      if (typeof name === 'string' && name.includes('>')) {
        // Walk the tree segment by segment (names are unique per parent).
        let parentId = null;
        let found = null;
        for (const seg of name.split('>').map(s => s.trim()).filter(Boolean)) {
          found = rows.find(r => r.name === seg && !r.is_protected && (r.parent_id ?? null) === parentId) || null;
          if (!found) return null;
          parentId = found.id;
        }
        return found ? found.id : null;
      }
      const matches = rows.filter(r => r.name === name && !r.is_protected && r.kind !== 'section');
      return matches.length === 1 ? matches[0].id : null;
    };
    return { byId, defaultId, resolveString };
  }

  // A preserved item keeps its exported FK when it resolves; a missing
  // or dangling FK is repaired from the item's category string, falling
  // back to the protected default row — never left dangling.
  function enrichPreserved(items, nameField, fkField, pres) {
    for (const item of (items || [])) {
      if (item[fkField] && pres.byId.has(item[fkField])) continue;
      item[fkField] = pres.resolveString(item[nameField]) || pres.defaultId;
    }
  }

  // Enrich items with category_id / deck_id (fall back to default row).
  // A path category ('Reading > Fiction') resolves to its leaf bucket;
  // the item's legacy category string becomes the leaf name.
  const leafName = (name) => (typeof name === 'string' && name.includes('>')) ? name.split('>').pop().trim() : name;

  if (preserve.has('todo_categories')) {
    enrichPreserved(store.todos, 'category', 'category_id', preserveCatRows('todo_categories'));
  } else {
    const todoLookup = buildCatRows(data.todos, 'category', 'todo_categories', true);
    for (const t of (store.todos || [])) { t.category_id = todoLookup.get(t.category) || todoLookup.get('') || null; t.category = leafName(t.category); }
  }

  if (preserve.has('habit_categories')) {
    enrichPreserved(store.habits, 'category', 'category_id', preserveCatRows('habit_categories'));
  } else {
    const habitLookup = buildCatRows(data.habits, 'category', 'habit_categories', true);
    for (const h of (store.habits || [])) { h.category_id = habitLookup.get(h.category) || habitLookup.get('') || null; h.category = leafName(h.category); }
  }

  if (preserve.has('flashcard_decks')) {
    const pres = preserveCatRows('flashcard_decks');
    enrichPreserved(store.flashcards, 'deck', 'deck_id', pres);
    enrichPreserved(store.texts, 'deck', 'deck_id', pres);
  } else {
    const deckLookup = buildCatRows([...(data.flashcards || []), ...(data.texts || [])], 'deck', 'flashcard_decks', true);
    for (const f of (store.flashcards || [])) f.deck_id = deckLookup.get(f.deck) || deckLookup.get('') || null;
    for (const tx of (store.texts || [])) tx.deck_id = deckLookup.get(tx.deck) || deckLookup.get('') || null;
  }

  // Explicit demo deck rows survive the derivation: a PAO grid carries
  // its type and letter code on the row, and its entries point at the
  // row by id — there is no item deck string to build it from.
  for (const row of (data.flashcard_decks || [])) {
    if (!store.flashcard_decks.some(r => r.id === row.id)) store.flashcard_decks.push({ ...row });
  }
}
