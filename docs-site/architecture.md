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

    main -.-> direct["Direct Google API paths<br/>sharing-drive, calendar-sync,<br/>attachments, Drive backup"]
    direct -.-> drive
```

## Adapter pattern

Table access never talks to a backend directly: every read and write of a table goes through `db.js`, which delegates to the active adapter, and views carry no backend conditionals for it.

That is not the whole network picture, and the distinction matters. Four Drive-only mechanisms are not table access and do call Google directly, with the Drive adapter's token: sharing (`sharing-drive.js` reads and writes group folders, files and permissions through the Drive API), Google Calendar sync (`calendar-sync.js`, the Calendar API), attachments (`attachments.js` over the Drive adapter's upload and folder operations), and the Drive backup in `main.js` (its own Drive file search, create and upload). They sit behind their own interfaces or gates — sharing behind `sharing-interface.js`, the rest Drive-only and hidden or inert elsewhere — but they are not routed through `db.js`, and a new backend would have to answer for each of them separately.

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
  allEvents: [],             // calendar event objects
  offlineMode: false,         // legacy flag, no longer the read-only signal
  pausedMode: false,          // true when sync is paused
  readOnlyMode: false,        // Drive auth lost: cached data viewable, mutations blocked
  dbSchemaVersion: '0.000',   // from settings table
  sharing: null,              // sharing adapter instance
  authUser: null,             // authenticated user object
  tabVisibility: null,        // {key: bool} from settings DB
  tabOrder: null,             // [key, …] from settings DB
  // ...
};
```

On login, all data is fetched sequentially — sharing first, then `refreshTodos`, `refreshHabits`, `refreshBirthdays`, `refreshEvents`, `refreshFlashcards` and `refreshLists` — and stored in these arrays. Nothing is loaded per view: every tab's data is in memory before the first real render. Each module reads from and writes to the arrays, then calls its `render*()` function to update the DOM.

There is no virtual DOM, no reactivity system, and no framework state management. Each module owns its render function and re-renders its view in full when data changes.

Re-renders are funnelled through one refresh gate, `createRefreshGate()` in `js/refresh-cooldown.js`: a refresh is delayed, never skipped. TODOs, Habits and Lists refresh behind a 500 ms cooldown; Memory, events, birthdays, Welcome, Groups and the Calendar resize repaint have none. A request that lands inside a cooldown or behind a run in flight becomes exactly one trailing refresh at a fixed end — later requests join it rather than stacking — serialised so a slower, staler fetch cannot paint last, and absorbed if a forced run covers it. Refreshes caused from outside the tab (a Drive or sharing poll, realtime, a flush-merge repair, a stale-tab or auth-recovery refetch, a resize) are marked `external`: while the user is mid-interaction — inline edit, drag, an open row picker, popover or menu, or text typed somewhere no renderer snapshots — an external refresh is held and replays, coalesced, when the interaction ends. The user's own refreshes and forced runs are never held. Before this gate, an external change arriving during an inline edit was dropped by an `isEditing()` return in the change handler: the data landed, the screen never showed it until some unrelated refresh.

## Database schema

The canonical table list lives in `server/schema.sql` (SQLite base schema), with one exception named in the table below: `groups` exists only as a Drive file. CODEMAP (`.agents/CODEMAP.json`) indexes which modules use which table; this table is the shape, not the usage.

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
| `daily_visits` | Visit statistics (active days, streaks), one aggregate row | -- |
| `gcal_sync` | Google Calendar sync ledger: the bare set of live (`item_type`, `item_id`) pairs, the Google event id being derived from the item id. Drive-only in practice — the SQLite copy stays empty | -- |
| `agent_grants` | Delegated-agent tokens, hashed at rest (`token_hash` unique, scope, expiry, revocation). The Agents pane is behind a coming-soon gate and no connection method validates a token yet — see [ADR 0004](adrs/0004-delegated-agent-access-hashed-tokens.md) | -- |
| `groups` | **Not in `server/schema.sql`** — the Drive adapter's file-backed table, with no Local equivalent. One row per group the user created (id, kind, name) or joined (plus the folder and file ids, their own member id and the join time), in plain fields; both kinds also carry the group avatar mirrored from `group.json`, so the sidebar can render the photo without opening the folder. Nothing in it is encrypted, and no token is stored: the invite code that carries a folder id between people is a base64url envelope (`sharing-envelope.js`), explicitly obfuscation rather than encryption, with Drive folder permissions doing the access control | -- |

Removed in v2.32.190: `projects`, `tasks` and `prompts` no longer hold data — the migration moved their contents into Lists and emptied them. They remain in `server/schema.sql` and `DRIVE_TABLES` as storage-only legacy tables — present, not used; no module queries them.

### Category integrity

Each category/deck table has two protected rows (`is_protected=1`): the default (`name=''`) and the shared bucket (`name='__shared__'`). Per-table triggers prevent DELETE and UPDATE on protected rows in Local SQLite: `trg_protect_todo_categories`, `trg_protect_habit_categories` and `trg_protect_flashcard_decks`, each with an `_upd` variant. There is no single `protect_category_row()` function — SQLite has no such shared trigger body — and the other backends have no trigger at all, so the app's own guards are what hold the invariant there. Item foreign keys (`category_id` / `deck_id`) are **CASCADE** in the Local schema only — a backstop, never the mechanism: Drive and Demo enforce no FKs. Deleting a user-created category deletes its items explicitly, one by one (so calendar sync fires per item), then the category row; a deck's contents go the same way via `deleteDeckContents`. Shared-item deletion propagates to group members from that explicit pass, in the background, with the local rows restored if it fails.

### Nested sections

On the TODOs, Habits, Memory and Lists pages, category rows form a tree. Each row in `todo_categories`, `habit_categories`, `flashcard_decks` and `lists` carries:

- `kind` — `'bucket'` (holds items) or `'section'` (holds buckets and sub-sections, never items directly)
- `parent_id` — the containing section's id, or null at the top level. It is a plain column, deliberately **not** a foreign key, so backup restore never needs topological ordering.

Users write nesting as a path in the category name (`Reading > Fiction`); the full path is derived from the parent chain, and each row stores only its own name segment. Names are unique per parent across both kinds, and `sort_order` is per sibling group. Converting a bucket into a section moves its items into a new `*` bucket inside it. Deleting a non-empty section offers two choices: move its children up one level, or delete the whole subtree.

Sections are purely local: they are never shared to a group. Neither are buckets — sharing is per item, and a bulk share is a batch of item shares, so a bucket or list is never itself a shared object and each member files a shared item under their own containers. Renaming or moving a section never affects Google Calendar sync, whose event titles use bucket names only. All tree, path and layout logic lives in `js/sections-pure.js`; every level is laid out as its own even grid of strictly rectangular blocks, with a section's width chosen bottom-up as the smallest that gives its minimal internal row count.

### CHECK constraints

CHECK constraints are enforced at the database level:
- `tasks.status`: `draft`, `todo`, `in-progress`, `review`, `approved`, `revision`, `idea`, `idea-shipped`, `idea-plan-requested`
- `todos.priority`: `urgent`, `high`, `medium`, `low`, `normal`
- `flashcard_notes.proposal_status`: `pending`, `ready`, `accepted`, `rejected`
- `pao_entries.number`: 0 to 99

The demo adapter's in-memory engine — which Drive also runs on — mirrors the first three in JavaScript (`CHECK_CONSTRAINTS` in `adapters/demo.js`), so those hold on every backend. `pao_entries.number` is SQLite only; elsewhere the 0–99 range holds by construction, since the grid has no other cells.

## Service worker

`sw.js` implements a **network-first** strategy for all requests:

1. Try the network
2. On success: cache the response and serve it
3. On failure: serve from the SW precache

The precache (`PRECACHE_URLS`) includes all static assets. The `CACHE_VERSION` string is updated automatically by the pre-commit hook from the `VERSION` file (format: `dlc-X.Y.Z`).

On install, the SW calls `skipWaiting()`. On activate, it purges old caches and calls `clients.claim()`. The page reloads automatically when an updated SW takes over — but not on the very first install, where the page already runs the code it just fetched and a reload would interrupt the user (e.g. entering the demo from a shared link).

## Version management

The `VERSION` file at the repo root is the single source of truth:

```
latest=X.Y.Z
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
  shared-routing.js        Shared-item routing: origin stamp, personal rules, landing resolver
  sharing-ui.js            Share popovers, badges, join flow, completion modal
  groups.js                Group tab: Items / Routing / Messages / Games / Members
  group-messages.js        Group conversation engine: flat log, gates, read receipts (transport-free)
  announcements.js         The built-in announcements group: bundled announcements and tips, reader state
  chess.js                 Pure chess: legal moves, SAN/PGN, game results, the opponent's alpha-beta search (quiescence, in-search repetition, node budgets)
  backgammon.js            Pure backgammon: rules, transcript replay, the opponent's expectimax search and doubling-cube model
  tarot.js                 Pure tarot (1v1): the full deal over stacks and a hand, trick obligations, bout scoring
  games.js                 The announcements group's Games subview: solo chess, backgammon and tarot vs Clawderlos, and the board renderers the group panes reuse
  games-visibility.js      Per-user games-visibility setting: master + per-game toggles, presentation only — records never touched
  group-games.js           Group games engine: one claimed file per game, verify-and-append uploads, transition judges (transport-free)
  group-chess.js           Group chess pane; also hosts the games-pane shell the three group games share (switcher, fast loop)
  group-backgammon.js      Group backgammon pane: composition bound to the roll's flight, Validate/Cancel, race auto-play
  group-tarot.js           Group tarot pane: one verify-and-append upload per card, concede at the recomputed stake
  bucket-picker.js         Shared bucket picker: colour dots, masked paths, eyes
  agents-ui.js             Settings > Agents pane
  delegation.js            All click/change/input/keydown handling: 4 document-level listeners routing data-action (classic script, no imports)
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
  calendar.js              Calendar page: day/week/month/year, day panel, chips and filters (see calendar.md)
  calendar-pure.js         Pure calendar date/expansion logic
  lists.js                 Checklists
  sections-pure.js         Nested-section tree logic for TODOs, Habits, Memory and Lists (pure)
  attachments.js           Attachment records, chips and upload queues (Drive transport in adapters/drive.js)
  avatar-crop.js           The one avatar crop pipeline (group + birthday photos), JPEG downscaler and dimension reader
  llm-services.js          External LLM chats the import flows link to, and their shared button markup
  privacy-pure.js          On-screen privacy masking: inheritance and session reveals (pure)
  privacy.js               Privacy masking UI: placeholder, eye, three-state popover
  privacy-gate.js          Optional per-device biometric gate in front of reveals (WebAuthn)
  privacy-gate-pure.js     The gate's pure decisions: window, record, UV flag (pure)
  refresh-cooldown.js      The one refresh gate: trailing runs, external changes held during interactions
  daily-visits.js          Daily-visit single-row aggregate (pure)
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
  hero.js                  Landing page scroll-driven storm animation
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
  CODEMAP.json             Auto-generated dependency index (see AGENTS.md §1.5)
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
- **Cross-container**: TODOs, Habits, and Lists support dragging items between categories/lists — drop updates the FK and re-numbers `sort_order` in both source and target containers. Memory cards and texts can be dropped into another deck of the same type, but have no `sort_order` of their own, so a within-deck drag snaps back; PAO cells are positions and never drag
- **Persistence**: one `bulkSortOrder(table, updates)` call per reorder, whose cost is the adapter's business — Demo mutates the in-memory store, Drive does the same and schedules one debounced save of that table, and Local REST issues one PATCH per moved row in parallel. It is a single call, not a single database write on every backend
- **Auto-scroll**: scrollable containers auto-scroll when dragging near edges
