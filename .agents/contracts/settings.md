# Settings — Core Contract

## Purpose
Cross-cutting app configuration — tabs, theme, language, calendar sync, usage stats, data import/export, agents pane, account. Group management is the Group tab, not Settings.

## Entry & Ownership
- **Entry:** `js/main.js` (settings pane switching, backup, loadSettings, usage stats) + `js/state.js` (STAY_CONNECTED_KEY) + `js/agents-ui.js` (agents pane) + `js/version.js`
- **State:** see `CODEMAP.json:core[main,state,agents-ui]` for current loc, esc_count, i18n_count
- Tables and dependencies: `.agents/CODEMAP.json`


## UI / UX
- **Reused components:** `.settings-nav-btn` with `data-pane`, `.settings-data-btn`, `.setting-group`, `.setting-hint`, `.usage-stats-container`, `.page-empty-state`
- **Panes** (index.html nav, no sharing pane): general, calendar, data, stats, agents, account
  - **general** — tab visibility/order, language picker (EN/FR/ES), theme toggle, the biometric reveal gate (`js/privacy-gate.js` renders its own group; privacy.md owns the semantics)
  - **calendar** — Google Calendar sync (hidden until Drive makes it applicable); see calendar-sync.md
  - **data** — backup export/import
  - **stats** — DB age, active days, streak via `daily_visits`
  - **agents** — gated by `COMING_SOON.agents`; see agents.md
  - **account** — disconnect, danger zone
- **Hash routing:** `#settings` and `#settings/<pane>` deep-link to specific panes
- **Deep-link hashes survive startup:** a `#type/id` hash is never clobbered on a cold load — the login gate skips its `#login` replaceState for it, the initial `switchView` skips its hash sync for it, and `navigateToItem` keeps it (switchView with skipHash) so the URL goes on pointing at the item. Without all three, a pasted link would land on the default view instead of the item (the gate and the startup view restore both rewrite the hash).
- **A named item outranks a leftover search:** `navigateToItem` clears the destination view's search before rendering, for every type in `DEEP_LINK_TYPE_MAP` — otherwise the tab only renders matches and the item toasts "not found" while it exists. Clearing empties `#<view>View .page-search` and dispatches `input`, so delegation cancels that view's pending debounce and its own filter handler clears the module query state; only the destination view is touched, and only when its box holds something. Landing also opens a collapsed Done list (`.archived-tasks`) through its toggle, since a done TODO is in the DOM but `display:none` there. The filter buttons give way on the same logic (v2.32.304): navigation clicks the destination view's own default button (TODOs Pending, Habits and Memory All) before rendering, only when that button isn't already active — the three filters are session-only module vars, so delegation to `set*Filter` moves state, active class and render together with nothing stored to write through. TODOs have no unfiltered state, since Pending and Snoozed partition the undone items: a TODO missing after the reset gets one synchronous look on the other side, kept only when it turns up, so a dead link leaves the filter where the reset put it and the browser never paints the intermediate state. `#birthday/<id>` still names the removed birthdays view, so it resolves nowhere. Events are the precedent this follows (`navigateToCalendarEvent` clears calendar search and re-enables the event funnel).

## Interaction Guards
- **Saves:** `guard()` for import/export, category edits, prompt saves
- Backend switch: disabled during connection test

## Security
- **XSS:** all category names/shortnames via `esc()` when rendering tabs and bucket headers

## i18n
- **Prefix:** `menu.` + `settings.` + `agents.` — see CODEMAP core modules for current key counts
- Language change must trigger `applyI18n()` for all panes

## Business Invariants

### Settings Table
- Key-value store: `schema_version`, `db_created_at`, the calendar-sync keys (`gcal_sync_enabled`, `gcal_calendar_id`, `gcal_sync_habits`/`_todos`/`_birthdays`/`_events`, transient markers — calendar-sync.md owns the list)
- `loadSettings()` reads at startup into `state.settings`
- `schema_version` bumped by each migration; pending migrations run automatically when it is behind

### Category Tables
- `todo_categories`, `habit_categories`, `flashcard_decks` — each has a protected default row (`name=''`, `is_protected=1`) guarded on Local by per-table triggers (`trg_protect_todo_categories`, `trg_protect_habit_categories`, `trg_protect_flashcard_decks`, each with a `_upd` variant; there is no `protect_category_row()` function). Drive/Demo have no trigger enforcement — app code must not delete or rename protected rows
- Item FKs are CASCADE in the Local schema only — a backstop. Deleting a user category deletes its items explicitly, on every backend; no delete relies on the cascade
- Shared-item deletion propagates to all group members from that explicit deletion pass, not from any cascade
- Shortnames live directly on category/deck/list table rows as a `shortname` column (not in settings table)

### Backend Picker
- The login gate offers Drive and Demo. **Local is hidden, not removed:** its gate button is `display:none` in index.html, while the REST adapter, server and schema stay maintained plumbing (migrations and suite cover them; no Local-specific feature work).
- `STAY_CONNECTED_KEY` persists **no credentials**: `{url, key: '', mode}` only (`saveStayConnectedCreds` discards the key argument). Tokens and keys are memory-only and cleared on disconnect

### Backend-Scoped localStorage
- `swapLsScope(newMode)` isolates per-backend settings so switching backends doesn't leak real user data into demo mode
- Scoped keys are exactly `SCOPED_LS_KEYS` (theme, current view, ideas) — global keys (STAY_CONNECTED_KEY, lang, install-dismiss) are never scoped, and a new per-backend key must be added to that list or it leaks across modes

### Daily Visits / Stats
- `daily_visits` holds **exactly one row** (`singleton`: created_at, num_active_days, current/max streak, last_connection_date; js/daily-visits.js). Same-day or backwards-clock loads write nothing; a later local date advances it, streak incrementing only on the exact next day. No per-visit history exists to query
- Stats pane renders DB age (from `db_created_at`), active days, current streak; unavailable in demo

### Backup Export/Import
- `BACKUP_TABLES` (main.js) is the enumeration, in restore order: category/deck parents → habits/texts/lists → todos, completions, flashcards, notes, text progress, `pao_entries`, `pao_stats`, birthdays, events, list items → settings, daily_visits → `groups`. A new table is backed up only when added there, parents before children. **Not in the backup:** `prompts`, `gcal_sync`, `agent_grants`, and shared item payloads (they live in the group folders; `groups` rows are metadata and file ids). The legacy `sharing_groups`/`sharing_members`/`sharing_items` names are skipped by name on import and stored by no adapter
- Export is strict: a table that fails after one retry aborts the whole backup naming the missing tables — a partial backup is never downloaded, copied or pushed as success. `_meta` is `{version: 1, exported_at, tables}`; there is no `source_url`
- Import: calendar settings are snapshotted before any table is touched and mirrored events cleared first; clear runs in reverse `_meta.tables` order (protected rows skipped individually), insert forward, protected default ids skipped, `owner_id` stripped from every row. Category/deck inserts also skip any row flagged `is_protected`, whatever backend minted its id — the target's protected pair survives the clear, so the backup's pair is never inserted alongside it. Stale group refs are cleared across `SHARING_POINTER_TABLES` when sharing is ready. In-memory backends then reseed, run pending migrations if the backup's schema is behind, re-inject the pre-import calendar settings over the backup's, refresh and reconcile the calendar — migrations run after the restore, not before settings
- Category tables a backup carries are reinstated **verbatim** on every backend (ids, `parent_id`, `sort_order`) — nested sections survive a restore. On in-memory backends the post-reseed materialization (`js/demo-categories.js`) preserves those rows and the items' exported `category_id`/`deck_id`; derivation from item strings is only for tables the backup lacks (seed/LLM datasets carry no category rows). Exported items name leaf buckets only, so a derived restore cannot rebuild the tree — it flattens sections (the v2.40.16 fix)

## Adapter & Backend
- All backends implement settings table

## Sharing
- Settings are per-user, not shared
- Sharing management lives in the Group tab (the Settings → Sharing pane was removed in v2.10.4); `#settings/sharing` deep links redirect to `#groups`

## Cross-Feature Edges
- Changing category color → all features using bucket layout must re-render (todos, habits, lists, flashcards)
- Theme toggle → affects hero, gate, storm, all header backgrounds
- Language change → all features re-render via `applyI18n()`

## Risks / Gotchas
- Category duplication on lang switch (fixed May 31) — root cause SW caching stale JS
- Demo mode leaking real categories — fixed via `swapLsScope` sandbox
- A backup taken before a feature's table joined `BACKUP_TABLES` restores without it; `_meta.tables` decides what an import touches
- Stats pane loads lazily (`loadUsageStats()` called only when pane activated)

## Test Hooks
- `bun tests/tests.js`: theme var usage, esc for category names, CODEMAP freshness
- Manual: switch language → verify no duplicate categories, theme persists after reload
- Manual: export backup, import on fresh instance, verify all data restored
- Manual: deep-link `#settings/sharing` → verify it redirects to the Group tab

## References
- `CODEMAP.json:core[main,state,version]`
- Entry: `js/state.js`, `js/main.js:switchSettingsPane()`
