# ADR 0008: Category schema — dedicated tables with FK, CASCADE, and protected rows

Date: 2026-08-21
Status: Accepted

## Context

Categories in DeLaClaw organize items into buckets: TODOs into "Work" / "Personal", habits into "Health" / "Routine", flashcards into decks, wardrobe items into clothing types.

Originally, categories were plain strings stored directly on item rows (`todo.category = "Work"`). Category metadata was scattered across three storage layers:

- **Item rows**: category name as a string column
- **Settings table**: JSON blobs for colors and shortnames (`todo_category_colors`, `todo_category_shortnames`)
- **localStorage**: arrays for sort order

This made category operations fragile:

- **Rename**: required updating every item row matching the old string
- **Delete**: required finding and reassigning/deleting all items, then cleaning up settings and localStorage
- **Metadata**: color/shortname/order changes touched different storage layers in separate transactions, with no atomicity
- **Integrity**: no FK constraint, so orphaned category strings and stale metadata accumulated silently

## Decision

### Dedicated category tables with FK relationships

Each feature gets its own category table:

| Feature | Category table | Item FK |
|---|---|---|
| TODOs | `todo_categories` | `todos.category_id` |
| Habits | `habit_categories` | `habits.category_id` |
| Vestiaire | `vestiaire_categories` | `vestiaire.category_id` |
| Flashcards + Texts | `flashcard_decks` | `flashcards.deck_id`, `texts.deck_id` |

**One table per feature, not polymorphic.** Each feature has different category semantics — `flashcard_decks` covers both flashcards and texts (they share decks in the Memory UI), vestiaire has no sharing, habits have frequency-aware categorization. Separate tables keep schemas independent and avoid type-column filtering on every query.

### Schema choices

**Random hex IDs:**

All tables — including projects — use opaque auto-generated IDs (`lower(hex(randomblob(16)))` at the DB level, `crypto.randomUUID()` at the app level). Renaming a category or project changes only its `name` column; no FK updates needed, no aliasing.

**FK with CASCADE on delete:**

Items reference their category via `category_id` FK with `ON DELETE CASCADE`. Deleting a category deletes all its items. This is intentional: categories are organizational buckets, and deleting one means the user wants that bucket and its contents gone. App-level sharing cleanup runs before CASCADE fires to propagate shared-item deletion to all group members.

**Protected default rows:**

Each category table has a protected row (`is_protected=1`) for the General/default bucket. A `protect_category_row()` trigger at the DB level prevents DELETE or UPDATE on protected rows — not just UI hiding. This guarantees the invariant that every feature always has a default bucket.

The `__shared__` category is also a real protected row. Shared items land there and participate in the same FK/CASCADE/sort_order system as personal items, with no special-case code paths. Its color can be edited; its name and existence cannot.

**Metadata on category rows:**

Color, shortname, and sort_order live directly on the category row — not in settings JSON or localStorage. Category metadata is part of the same DB transaction as the category itself, survives across devices, and needs no cross-storage reconciliation.

### Shared schema structure

All four tables share the same column set:

```
id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16))))
name TEXT NOT NULL
shortname TEXT
color TEXT
sort_order INTEGER DEFAULT 0
is_protected INTEGER DEFAULT 0
owner_id TEXT
created_at TEXT DEFAULT (datetime('now'))
updated_at TEXT DEFAULT (datetime('now'))
```

## Consequences

- Positive: category rename is a single UPDATE on one row — no item rows touched, FKs handle it
- Positive: category delete is atomic — CASCADE removes items, trigger protects defaults, sharing cleanup runs first
- Positive: all category metadata in one place per transaction, no cross-storage reconciliation
- Positive: `__shared__` as a real row eliminates special-case code for shared items
- Positive: opaque IDs decouple identity from display, making renames free
- Positive: DB-level trigger enforcement means bugs in UI code cannot delete the default bucket
- Negative: each new feature that needs categories requires a new table (4 CREATE TABLEs, adapter support in Drive/demo/offline-cache)
- Negative: CASCADE delete is destructive — no soft-delete, no undo at the DB level (app-level confirmation required)
- Neutral: projects historically used user-typed slug IDs; existing slugs are preserved but new projects now use auto-generated IDs like categories

## Alternatives considered

- **Keep string categories with settings metadata** — rejected: three storage layers, no atomicity, rename/delete fragile, metadata drift proven in production
- **Single polymorphic categories table with type column** — rejected: different features have different semantics; type-column filtering on every query; schema coupling between unrelated features
- **Human-readable slug IDs** — rejected for categories: couples ID to display name, renames become FK migrations. Kept for projects where IDs are user-facing.
- **SET NULL on delete (orphan items)** — rejected: orphaned items with no category create UI confusion; user intent when deleting a category is to remove the bucket
- **App-level-only protection for defaults** — rejected: a bug in JS could delete the default bucket; DB trigger is the safety net

## Amendment (2026-10-23)

Two changes since this ADR was written; the decisions above are unchanged:

- **Vestiaire categories are gone.** The wardrobe migration (2.9.17) removed the vestiaire feature; its content moved into Lists. The category tables that remain are `todo_categories`, `habit_categories` and `flashcard_decks`, plus `lists`, whose rows are the Lists page's containers.
- **Sections extend the model.** Category rows (and `lists` rows) gained `kind` and `parent_id` for nested sections — see [ADR 0010](0010-nested-sections.md). The item FK/CASCADE and protected-row rules above are unchanged; sections layer on top of the same tables.

## Amendment (2026-12-24)

- **Trigger names.** There is no `protect_category_row()` — SQLite triggers are per table, so it is `trg_protect_todo_categories`, `trg_protect_habit_categories` and `trg_protect_flashcard_decks`, each with an `_upd` variant, and they abort any DELETE or UPDATE of a protected row. They exist only in Local SQLite: Drive and Demo have no trigger, so there the invariant is the app's own guards. A protected row's colour being editable, as claimed above for `__shared__`, is therefore not something the Local schema allows.
- **The shared column set diverged.** `kind` and `parent_id` arrived with sections (ADR 0010); `todo_categories` and `habit_categories` also carry `privacy` for on-screen masking, and `flashcard_decks` carries `deck_type` and `pao_code` instead — a deck is flashcards, texts or a PAO grid, so decks cover three things now, not two, and PAO entries and stats hang off the deck FK. `lists` rows are the fourth container table in practice, with their own shape. One table per feature is exactly why they could diverge; "all four tables share the same column set" is history.
- **Projects are gone**, not merely re-identified: the migration into Lists emptied `projects`, `tasks` and `prompts`, which stay in the schema only until every account has migrated. The slug-ID discussion above has no subject left.

## Amendment (2026-12-26)

- **`__shared__` is the default landing, not the only one.** A receiver's personal routing rules can land a received TODO, habit or list item in one of their own buckets instead, by the origin stamped at share; the protected row, and everything above about it, is unchanged — it is where arrivals go when no rule names anywhere else.

## Amendment (2026-12-28)

The decision text above speaks of CASCADE as the deletion mechanism ("App-level sharing cleanup runs before CASCADE fires", "CASCADE removes items"). That stopped being the mechanism, in two steps. Category delete was already local-first and explicit — items deleted one by one so calendar sync fires per item, then the category row — with shared-item deletion propagated to the group in the background and the local rows restored if that fails. Deck delete caught up in v2.32.340: `deleteDeckContents` removes a deck's flashcards, texts with their progress, targeting drafts and PAO entries explicitly, and plain deck delete and section subtree delete are its two callers. Drive and Demo enforce no foreign keys at all, so no delete on any backend relies on the cascade; the schema's `ON DELETE CASCADE` remains as a Local-only backstop, and the protected-row triggers are unchanged.
