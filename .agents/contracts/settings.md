# Settings — Core Contract

## Purpose
Cross-cutting app configuration — theme, language, backend picker, sharing management, agent tokens, usage stats, data import/export, and category table management.

## Entry & Ownership
- **Entry:** `js/main.js` (settings pane switching, backup, loadSettings, usage stats) + `js/state.js` (STAY_CONNECTED_KEY) + `js/agents-ui.js` (agents pane) + `js/version.js`
- **State:** see `CODEMAP.json:core[main,state,agents-ui]` for current loc, esc_count, i18n_count
- **Tables:** `settings` (key-value: `schema_version`, theme, etc.), `prompts`, `daily_visits`, `agent_grants`, `todo_categories`, `habit_categories`, `flashcard_decks`

## Dependencies
- **Depends on:** `db`, `i18n`, `icons`, `utils`, `state`, all feature modules (for data loading)
- **Dependents:** all features read `settings` for config; all features use category/deck tables

## UI / UX
- **Reused components:** `.settings-nav-btn` with `data-pane`, `.settings-data-btn`, `.setting-group`, `.setting-hint`, `.usage-stats-container`, `.page-empty-state`
- **Panes:** `['general', 'calendar', 'sharing', 'data', 'stats', 'agents', 'account']`
  - **general** — language picker (EN/FR/ES), theme toggle (dark/light)
  - **sharing** — sharing group management
  - **data** — backup export/import, backend connection
  - **stats** — usage statistics: DB age, visit count, streak via `daily_visits`
  - **agents** — API token management for external agents (`agent_grants`)
- **Hash routing:** `#settings` and `#settings/<pane>` deep-link to specific panes
- **Deep-link hashes survive startup:** a `#type/id` hash is never clobbered on a cold load — the login gate skips its `#login` replaceState for it, the initial `switchView` skips its hash sync for it, and `navigateToItem` keeps it (switchView with skipHash) so the URL goes on pointing at the item. Without all three, a pasted link would land on the default view instead of the item (the gate and the startup view restore both rewrite the hash).
- **A named item outranks a leftover search:** `navigateToItem` clears the destination view's search before rendering, for every type in `DEEP_LINK_TYPE_MAP` — otherwise the tab only renders matches and the item toasts "not found" while it exists. Clearing empties `#<view>View .page-search` and dispatches `input`, so delegation cancels that view's pending debounce and its own filter handler clears the module query state; only the destination view is touched, and only when its box holds something. Landing also opens a collapsed Done list (`.archived-tasks`) through its toggle, since a done TODO is in the DOM but `display:none` there. The filter buttons give way on the same logic (v2.32.304): navigation clicks the destination view's own default button (TODOs Pending, Habits and Memory All) before rendering, only when that button isn't already active — the three filters are session-only module vars, so delegation to `set*Filter` moves state, active class and render together with nothing stored to write through. TODOs have no unfiltered state, since Pending and Snoozed partition the undone items: a TODO missing after the reset gets one synchronous look on the other side, kept only when it turns up, so a dead link leaves the filter where the reset put it and the browser never paints the intermediate state. The Lists name sort is not a filter and still flattens sections away, and `#birthday/<id>` still names the removed birthdays view. Events are the precedent this follows (`navigateToCalendarEvent` clears calendar search and re-enables the event funnel).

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
- Key-value store: `schema_version`, `gcal_sync_enabled`, `gcal_calendar_id`, `gcal_sync_habits`, `gcal_sync_todos`, `gcal_sync_birthdays`
- `loadSettings()` reads at startup into `state.settings`
- `schema_version` bumped by each migration; pending migrations run automatically when it is behind

### Category Tables
- `todo_categories`, `habit_categories`, `flashcard_decks` — each has a protected default row (`name=''`, `is_protected=1`) guarded by `protect_category_row()` trigger
- Item FKs use CASCADE on delete — deleting a user category deletes its items
- App-level sharing cleanup runs before CASCADE to propagate shared-item deletion to all group members
- Shortnames live directly on category/deck/list table rows as a `shortname` column (not in settings table)

### Backend Picker
- Drive | Local | Demo — mode-aware labels/hints/placeholders
- `#login` hash timing fixed to avoid race
- `STAY_CONNECTED_KEY` persists connection credentials in localStorage

### Backend-Scoped localStorage
- `swapLsScope(newMode)` isolates per-backend settings so switching backends doesn't leak real user data into demo mode
- Scoped keys: theme, view, category config — global keys (STAY_CONNECTED_KEY, lang, install-dismiss) are never scoped

### Daily Visits / Stats
- `daily_visits` table: upsert on each app load for visit tracking
- Stats pane renders DB age, total visits, streak

### Backup Export/Import
- `BACKUP_TABLES` order: category/deck parents → parent tables → child/independent tables → settings/prompts/usage → sharing (groups → members → items) → groups
- Clear runs in reverse order (children before parents)
- Export: `_meta` includes version, timestamp, table list, and `source_url`
- Import: strips `owner_id` from all rows (trigger stamps new UID), runs migrations before applying settings

## Adapter & Backend
- `db.from('settings')`, `db.from('prompts')`, `db.from('daily_visits')`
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
- Backup import must run migrations before applying settings
- Stats pane loads lazily (`loadUsageStats()` called only when pane activated)

## Test Hooks
- `bun tests/tests.js`: theme var usage, esc for category names, CODEMAP freshness
- Manual: switch language → verify no duplicate categories, theme persists after reload
- Manual: export backup, import on fresh instance, verify all data restored
- Manual: deep-link `#settings/sharing` → verify it redirects to the Group tab

## References
- `CODEMAP.json:core[main,state,version]`
- Tables: `settings`, `prompts`, `daily_visits`
- Entry: `js/state.js`, `js/main.js:switchSettingsPane()`
