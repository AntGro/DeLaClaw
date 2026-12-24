# Architecture

DeLaClaw is a single-page application with no build step. The browser loads vanilla JavaScript ES modules directly. All state lives in memory at runtime, backed by a pluggable database adapter.

## High-level overview

```mermaid
flowchart TD
    browser[Browser]
    browser --> index["index.html"]
    browser --> cssFile["style.css"]
    browser --> sw["sw.js (service worker)"]

    index -->|loads| main["js/main.js (bootstrap)"]
    main --> state["js/state.js (shared state)"]
    state --> db["js/db.js (adapter abstraction)"]

    db --> rest["adapters/rest.js<br/>(Bun + SQLite)"]
    db --> demo["adapters/demo.js<br/>(in-memory)"]
    db --> drive["adapters/drive.js<br/>(in-memory + Drive)"]

    drive --> calsync["js/calendar-sync.js<br/>(optional Google Calendar)"]
```

## Adapter pattern

The app never talks to a backend directly. All database access goes through `db.js`, which delegates to the active adapter.

### db.js

A thin abstraction exposing:

- `db.from(table)` — returns a chainable query builder (select/insert/update/delete)
- `db.channel(name)` — real-time subscriptions (returns a no-op channel on all active backends)
- `db.rpc(fn, params)` — remote procedure calls (REST posts to `/rest/v1/rpc/<fn>`; Demo and Drive return a no-op)

Every call to `db.from()` wraps the result in a `tracked()` Proxy. This Proxy intercepts `.then()` to drive the activity indicator: the header logo spins while a query is in flight, and flashes red on error.

### Adapters

Each adapter implements the same interface:

| Method | REST | Demo | Drive |
|---|---|---|---|
| `from(table)` | HTTP `QueryBuilder` class | In-memory array filter | In-memory (delegates to demo engine) |
| `channel(name)` | No-op | No-op | No-op |
| `rpc(fn, params)` | HTTP POST | No-op | No-op |
| `bulkSortOrder(table, updates)` | Individual PATCHes | In-memory store mutation | Delegates to demo + schedules Drive save |

The chainable query builder supports: `.select()`, `.insert()`, `.update()`, `.delete()`, `.upsert()`, `.eq()`, `.neq()`, `.gt()`, `.gte()`, `.lt()`, `.lte()`, `.is()`, `.order()`, `.limit()`, `.single()`.

All adapters return `{ data, error }` objects. Successful queries return `{ data: [...], error: null }`.

### Google Drive adapter (drive.js)

Combines the demo adapter's in-memory query engine with Google Drive persistence. On connect, it authenticates via Google Identity Services (`drive.file` scope, plus optional `calendar.app.created` for [Calendar sync](sync-architecture.md)), finds or creates a `DeLaClaw/` folder (`DeLaClawDev/` on dev and preview builds), and loads per-table JSON files (e.g. `todos.json`, `habits.json`) into memory. All runtime queries hit the in-memory store (instant). On any mutation, a 2-second debounced write-back uploads the changed table to Drive as its own JSON file. The adapter exposes `forceSave()` for explicit flushes (called on `beforeunload` and `visibilitychange` → hidden), and `reseed()` for backup imports. A 30-second polling loop checks Drive for external changes; an immediate poll also fires on window focus (covers both tab switch-back and window switch-back).

After a successful Drive flush, the optional Calendar sync module writes dirty items (habits, TODOs, birthdays, events) to a dedicated "DeLaClaw" Google Calendar ("DeLaClawDev" on dev and preview builds). See [Sync Architecture](sync-architecture.md) for the full flow.

## State management

All shared state lives in `js/state.js` as a single exported `state` object:

```javascript
const state = {
  db,                        // db.js abstraction
  allHabits: [],             // habit objects
  allHabitCompletions: [],   // habit completion records
  allBirthdays: [],          // birthday objects
  allLists: [],              // list objects
  allListItems: [],          // list item objects
  currentView: 'welcome',    // active tab
  offlineMode: false,         // true when serving cached data
  pausedMode: false,          // true when sync is paused
  dbSchemaVersion: '0.000',   // from settings table
  sharing: null,              // sharing adapter instance
  authUser: null,             // authenticated user object
  tabVisibility: null,        // {key: bool} from settings DB
  tabOrder: null,             // [key, …] from settings DB
  // ...
};
```

On login, all data is fetched sequentially (`refreshAll`, `refreshTodos`, `refreshHabits`, etc.) and stored in these arrays. Each module reads from and writes to the arrays, then calls its `render*()` function to update the DOM.

There is no virtual DOM, no reactivity system, and no framework state management. Each module owns its render function and re-renders its view in full when data changes.

## Database schema

The canonical table list lives in `server/schema.sql` (SQLite base schema).

| Table | Purpose | Key relationships |
|---|---|---|
| `todos` | Standalone TODOs with priority and due dates | `category_id` -> `todo_categories.id` |
| `todo_categories` | TODO category containers | -- |
| `habits` | Habit definitions with scheduling rules | `category_id` -> `habit_categories.id` |
| `habit_categories` | Habit category containers | -- |
| `habit_completions` | Completion log for habits | `habit_id` -> `habits.id` |
| `flashcards` | SRS flashcards with FSRS scheduling data | `deck_id` -> `flashcard_decks.id` |
| `flashcard_decks` | Deck containers: flashcards, texts, PAO grids (`deck_type`, `pao_code`) | -- |
| `flashcard_notes` | Draft notes with AI proposal workflow | -- |
| `texts` | Full texts for memorization (chunked) | -- |
| `text_line_progress` | Per-chunk SRS progress for texts | `text_id` -> `texts.id` |
| `pao_entries` | Filled cells of PAO grids, one row per number 0-99 ([Memory](memory.md)) | `deck_id` -> `flashcard_decks.id` |
| `pao_stats` | PAO reflex state, one row per entry + direction ([Memory](memory.md)) | `entry_id` -> `pao_entries.id` |
| `birthdays` | Birthday records with optional avatars | -- |
| `events` | User calendar events: timed instants + entry timezone, or full-day date ranges | -- |
| `lists` | Checklist containers | -- |
| `list_items` | Items within lists | `list_id` -> `lists.id` |
| `settings` | Key-value store (schema version, preferences) | -- |
| `daily_visits` | Visit statistics (active days, streaks) | -- |
| `groups` | Groups the user has joined (encrypted tokens) + name records for groups they created | -- |

Removed in v2.32.190: `projects`, `tasks` and `prompts` no longer hold data — the migration moved their contents into Lists and emptied them. They stay in `server/schema.sql` and `DRIVE_TABLES` only so the migration can flush them, and are dropped once every account has migrated.

### Category integrity

Each category/deck table has one protected default row (`name=''`, `is_protected=1`). A `protect_category_row()` trigger prevents DELETE/UPDATE on protected rows. Item foreign keys (`category_id` / `deck_id`) use **CASCADE** on delete — deleting a user-created category deletes all its items. App-level sharing cleanup runs before CASCADE to propagate shared-item deletion to group members.

### Nested sections

On the TODOs, Habits and Lists pages, category rows form a tree. Each row in `todo_categories`, `habit_categories` and `lists` carries:

- `kind` — `'bucket'` (holds items) or `'section'` (holds buckets and sub-sections, never items directly)
- `parent_id` — the containing section's id, or null at the top level. It is a plain column, deliberately **not** a foreign key, so backup restore never needs topological ordering.

Users write nesting as a path in the category name (`Reading > Fiction`); the full path is derived from the parent chain, and each row stores only its own name segment. Names are unique per parent across both kinds, and `sort_order` is per sibling group. Converting a bucket into a section moves its items into a new `*` bucket inside it. Deleting a non-empty section offers two choices: move its children up one level, or delete the whole subtree.

Sections are purely local: they are never shared to a group (sharing stays per bucket), and renaming or moving a section never affects Google Calendar sync, whose event titles use bucket names only. All tree, path and layout logic lives in `js/sections-pure.js`; every level is laid out as its own even grid of strictly rectangular blocks, with a section's width chosen bottom-up as the smallest that gives its minimal internal row count.

### CHECK constraints

CHECK constraints are enforced at the database level:
- `tasks.status`: `draft`, `todo`, `in-progress`, `review`, `approved`, `revision`, `idea`, `idea-shipped`, `idea-plan-requested`
- `todos.priority`: `urgent`, `high`, `medium`, `low`, `normal`
- `flashcard_notes.proposal_status`: `pending`, `ready`, `accepted`, `rejected`

The demo adapter mirrors these constraints in JavaScript.

## Service worker

`sw.js` implements a **network-first** strategy for all requests:

1. Try the network
2. On success: cache the response and serve it
3. On failure: serve from the SW precache

The precache (`PRECACHE_URLS`) includes all static assets. The `CACHE_VERSION` string is updated automatically by the pre-commit hook from the `VERSION` file (format: `dlc-X.Y.Z`).

On install, the SW calls `skipWaiting()`. On activate, it purges old caches and calls `clients.claim()`. The page listens for `controllerchange` events and reloads automatically when a new SW takes over.

## Version management

The `VERSION` file at the repo root is the single source of truth:

```
latest=2.32.89
```

The pre-commit hook (`.githooks/pre-commit`):
1. Verifies `VERSION` is staged and `latest` has increased
2. Regenerates `js/version.js` with the exported `APP_VERSION` constant
3. Updates `CACHE_VERSION` in `sw.js`
4. Regenerates `.agents/CODEMAP.json` and `.agents/CODEMAP.md` from source
5. Stages all generated files
6. Prints an impact hint from CODEMAP `dependents` to help fill the `Checked:` trailer

Schema version is stored in the `settings` table (`key = 'schema_version'`). Pending migrations from `migrations/` run automatically on startup (Local) or on connect (Drive) when it is behind.

## File structure

```
index.html                 Single-page shell (login gate + all views)
style.css                  All styles (dark + light themes, responsive)
sw.js                      Service worker
manifest.json              PWA manifest
VERSION                    Version source of truth
CNAME                      Leftover GitHub Pages artifact (Cloudflare Pages ignores it)

js/
  main.js                  Bootstrap, view switching, settings, login, footer
  state.js                 Shared state object
  db.js                    Adapter abstraction with activity tracking
  version.js               Auto-generated version constants
  calendar-sync.js         Google Calendar sync (Drive backend, optional)
  adapters/
    rest.js                Local Bun+SQLite REST adapter
    demo.js                In-memory adapter
    drive.js               Google Drive adapter (in-memory + per-table JSON persistence)
    drive-backup-policy.js Pre-migration backup policy (pure)
    offline-cache.js       IndexedDB caching layer
  sharing.js               Sharing factory (Drive adapter)
  sharing-interface.js     Sharing adapter interface contract
  sharing-drive.js         Google Drive sharing adapter (per-table JSON)
  sharing-envelope.js      DLC1 invite-code encode/decode
  sharing-file-reconcile.js  Sharing file reconciliation engine
  sharing-mutation-queue.js  Queued sharing mutations
  shared-pointers.js       Shared-pointer grace period and duplicate repair
  sharing-ui.js            Sharing UI: Group tab, share popovers, completion modal
  groups.js                Sharing-group management tab (behind the coming-soon gate)
  agents-ui.js             Settings > Agents pane
  delegation.js            Cross-module action delegation for shared items
  welcome.js               Today dashboard
  todos.js                 TODO management
  habits.js                Habit tracking
  frequency-rule.js        Pure habit scheduling rules (next-due computation)
  pending-next-due.js      Per-habit in-flight next-due publish tracking (pure)
  flashcards.js            Flashcard SRS, text memorization, PAO grids
  pao-pure.js              PAO letter code, import/export, training planning (pure)
  scene-parse.js           Scene script parsing for text memorization (pure)
  birthdays.js             Birthday data + CRUD modals (no page; surfaces on Calendar)
  events.js                Event data + CRUD modals (no page; lives on Calendar)
  calendar.js              Calendar page (todos, habits, birthdays, events month grid)
  calendar-pure.js         Pure calendar date/expansion logic
  lists.js                 Checklists
  sections-pure.js         Nested-section tree logic for TODOs, Habits and Lists (pure)
  privacy-pure.js          On-screen privacy masking: inheritance and session reveals (pure)
  privacy.js               Privacy masking UI: placeholder, eye, three-state popover
  daily-visits.js          Daily-visit aggregate tracking (pure)
  drive-folders.js         Environment-aware Drive folder names
  import-pure.js           Batch-import parsing helpers (pure)
  todo-import.js           TODO validation for batch import
  habit-import.js          Habit validation for batch import
  batch-import.js          Shared batch-import building blocks
  i18n.js                  Translation strings (en/fr/es)
  icons.js                 Lucide icon rendering + path data
  utils.js                 Shared utilities (escaping, toasts, markdown)
  item-utils.js            Drag-and-drop, inline editing, hover actions
  backend-logos.js         Backend picker logo SVGs
  hero.js                  Landing page animations
  logo.js                  Logo animation engine (hero storm SVG + gate logo)
  demo-chooser.js          Demo dataset selector UI
  demo-data.js             Sample data for demo mode
  bootstrap.js             ES module loader (extracted from inline script)
  sw-register.js           Service worker registration

server/
  server.js                Bun HTTP server (PostgREST-compatible API)
  schema.sql               SQLite base schema

migrations/                Incremental schema migrations
tests/
  tests.js                 Unit + adapter + integration + guard tests
icons/
  brand/                   Self-hosted brand SVGs (thesvg.org + dashboard-icons)
.agents/
  CODEMAP.json             Auto-generated dependency index (see AGENTS.md §1.4)
  CODEMAP.md               Human-readable matrix summary
  contracts/               Feature contracts (business invariants per feature)
.githooks/
  pre-commit               VERSION enforcement + CODEMAP regeneration + impact hint
```

## Internationalization

`js/i18n.js` exports a `t(key)` function that returns the translated string for the active language. All UI text goes through `t()`. Currently supported: English, French, Spanish.

Language is stored in `localStorage` and can be changed in Settings. The `t()` function falls back to English if a key is missing in the active language.

## Drag-and-drop

`js/item-utils.js` provides reusable drag-and-drop reordering via long-press (150ms threshold). Both category nav buttons and bucket items (TODOs, Lists, Flashcard drafts) share the same UX:

- **Activation**: long-press on touch/pointer (`LONG_PRESS_MS = 150`), not native HTML drag events
- **Native context menu**: suppressed only while that item is dragging, so a browser long-press menu cannot interrupt the drag and an ordinary right-click remains available
- **Visual**: the real item follows the cursor/finger; a placeholder gap shows the drop position; siblings slide with FLIP animation. No visible drag handles — shadow-only to indicate float
- **Cross-container**: TODOs, Habits, and Lists support dragging items between categories/lists — drop updates the FK and re-numbers `sort_order` in both source and target containers
- **Persistence**: `sort_order` updates are batched into a single DB write
- **Auto-scroll**: scrollable containers auto-scroll when dragging near edges
