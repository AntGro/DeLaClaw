# BACKENDS.md — Backend Architecture & Protocol

DeLaClaw supports three backend adapters. This document is the single source of truth for how they work, how they differ, and how to maintain them.

---

## 1. Overview

| Backend | Storage | Auth | Sync | Offline | Availability |
|---------|---------|------|------|---------|--------------|
| **Google Drive** | Per-table JSON files | OAuth 2.0 | 30s polling (single-user) | Read-only IndexedDB snapshot (§6) | The hosted app's persistent backend |
| **Local** | SQLite (Bun server) | None | None (single-device) | N/A (is local) | In the code, hidden on the login screen — not selectable in the hosted app |
| **Demo** | In-memory | None | None | N/A | Try-it mode |

Delegated agent access is a coming-soon placeholder on every backend (§8); no agent connection exists.

---

## 2. Adapter Contract

Every adapter must expose this interface:

```js
{
  from(table)              → QueryBuilder   // chainable: .select() .eq() .insert() .update() .delete() .order() .limit() .single()
  channel(name)            → Channel        // { .on().subscribe() } or NoopChannel
  rpc(fn, params)          → Promise<{data, error}>
  bulkSortOrder(table, updates) → Promise   // batch-update sort_order; each adapter implements natively
}
```

### QueryBuilder return shape

All terminal methods (`.select()`, `.insert()`, `.update()`, `.delete()`, `.upsert()`) return:

```js
{ data: Array|Object|null, error: { message: string }|null }
```

### NoopChannel

Adapters without real-time support return a `NoopChannel`:

```js
{ on() { return this; }, subscribe() { return this; }, unsubscribe() { return this; } }
```

### Adding a new adapter

1. Implement the interface above
2. Add the backend option to `index.html` (picker button)
3. Wire it in `js/main.js` `connectAndInit()`
4. Add its CHECK constraints (or reuse the demo adapter — see §4)
5. Update this document's feature matrix
6. Add a CRUD smoke test (see §12)

---

## 3. Schema & Single Source of Truth

### The problem

Three adapters, two schema definitions:
- `server/schema.sql` — SQLite DDL (Local)
- `js/adapters/demo.js` — `CHECK_CONSTRAINTS` object (Demo + Drive)

These **must stay in sync**. The `draft` status bug (v1.105) was caused by the demo adapter missing statuses that existed in the SQL schema.

### Rules

1. **`server/schema.sql` is canonical.** It defines every table, column, default, and CHECK constraint for active backends.
2. **`js/adapters/demo.js` `CHECK_CONSTRAINTS`** must match the SQL CHECK constraints exactly. The `Demo CHECK_CONSTRAINTS …` tests in `tests/tests.js` enforce this automatically.
3. **Drive adapter** reuses the demo adapter's `DemoQueryBuilder` — no separate schema needed.

### Column defaults

| Column | SQLite | Demo adapter |
|--------|--------|--------------|
| `id` | `TEXT PRIMARY KEY` (app-generated) | `uid()` (crypto.randomUUID) |
| `created_at` | `datetime('now')` | `new Date().toISOString()` |
| `updated_at` | `datetime('now')` | `new Date().toISOString()` |
| `status` (tasks) | CHECK constraint | `CHECK_CONSTRAINTS` |

---

## 4. Per-Backend Details

|  | **Google Drive** | **Local (Bun + SQLite)** | **Demo** |
|---|---|---|---|
| **Adapter** | `drive.js` — wraps the demo adapter with per-table Drive persistence, intent-aware poll reconciliation, and polling for external changes. There is no optimistic locking: Drive returns no ETag, so the `If-Match`/412 code path never fires (§7) | `rest.js` — plain HTTP client with chainable PostgREST-like API | `demo.js` — full in-memory query builder with CHECK constraints |
| **Architecture** | Stores one JSON file per table in a `DeLaClaw/` Drive folder (`DeLaClawDev/` on dev and preview builds). Reads/writes hit in-memory store (instant). Debounced per-table write-back flushes to Drive after 2s of inactivity. Polls Drive every 30s for external changes | `server/server.js` — Bun REST server + static file server. SQLite schema applied on startup via `CREATE TABLE IF NOT EXISTS` | Seeded with localized sample data from `demo-data.js` (EN/FR/ES). All operations run against in-memory JS objects. Nothing persists across refresh |
| **Auth** | Google OAuth 2.0 via Google Identity Services. Scope: `drive.file` (only files created by the app) + optional `calendar.app.created` (only calendars created by the app, for [Calendar sync](sync-architecture.md)). "Stay connected" triggers silent re-auth on reload (`prompt: ''`); clears credentials on failure | None. ⚠️ Server binds to `0.0.0.0` by default, exposing the API to the local network | None |
| **Session** | OAuth access token in memory and in `sessionStorage` (with expiry and scopes, so a refresh inside its ~1h life skips re-auth); the signed-in Google email in localStorage (`claw_drive_email`) so re-auth can skip the account chooser; "stay connected" saves the backend choice | N/A | N/A |
| **Sync** | Polls Drive every 30s via `files.list` — re-fetches only tables whose `modifiedTime` changed. Skips locally-dirty tables. External change callback available for UI refresh. Immediate poll also fires on window focus | None. Single-server, single-device | N/A |
| **Offline** | Read-only fallback: every table confirmed on Drive is mirrored to an IndexedDB snapshot. If Google auth is unobtainable at startup, the app boots read-only from the snapshot (the latest online version); if the token dies mid-session, the app switches to read-only in place. Editing, moving and deleting are blocked until sign-in succeeds | N/A — data is local. Server process dying → connection errors | N/A |
| **Agent support** | Coming soon — the Agents pane is gated (`COMING_SOON.agents`) and no agent connection exists. The per-table JSON layout is what would make one possible (§8) | None | N/A |
| **Storage limits** | Free tier: 15 GB shared across Gmail/Drive/Photos. DeLaClaw JSON typically < 1 MB | SQLite limit: ~281 TB. Effectively unlimited | N/A |
| **Security** | Inherits Google account security. `drive.file` scope → no access to user's other Drive files. `calendar.app.created` scope → no access to user's other calendars | No auth, no encryption at rest. Trusted local networks only. **TODO:** bind to `127.0.0.1`; add optional auth token | N/A |
| **Setup** | Click "Connect with Google" → authorize → folder and data file created automatically | `cd server && bun run server.js` — but the hosted login screen does not offer Local, so this is for running your own copy. The server is unauthenticated and binds every interface (Bun's default), not just localhost | Click "Demo" on login screen, choose a sample dataset or start empty |
| **Purpose** | Primary persistent backend — no database, no API keys, just a Google account. Optional Calendar sync sends habits, TODOs, birthdays, and events to a dedicated Google Calendar | Self-hosted option for privacy-conscious users on trusted networks | Try DeLaClaw without any backend. Also serves as the Drive adapter's query engine |

### Drive folder naming — production vs preview builds

The Drive backend derives its folder names from the hostname, so preview builds can
never read or write production data:

| Host | Personal folder | Backups folder | Shared root |
|---|---|---|---|
| `delaclaw.com` (production) | `DeLaClaw/` | `DeLaClaw Backups/` | `DeLaClaw-Shared/` |
| anything else (`dev.delaclaw.pages.dev`, PR previews, `localhost`) | `DeLaClawDev/` | `DeLaClawDev Backups/` | `DeLaClawDev-Shared/` |

Group subfolders follow the shared root (`DeLaClawDev-Shared-{groupId}` off-production).
The rule lives in `js/drive-folders.js` — pure functions of the hostname.

---

## 4b. Data Flow

The read/write/sync paths differ between backends:

### Google Drive — local-first

```mermaid
flowchart TD
    subgraph write["Write (user action)"]
        direction TB
        A["view code"] -->|"db.from(table).update()"| B["in-memory store (instant)"]
        B --> C["render"]
        B -->|"debounced, 2s"| D["upload table JSON to Drive"]
        D -->|"after successful flush"| E["Calendar sync (dirty items only)"]
    end

    subgraph poll["External change (polling)"]
        direction TB
        F["Drive polling (30s)"] --> G["modifiedTime changed?"]
        G --> H["re-fetch changed tables"]
        H --> I["merge into memory"]
        I --> J["render"]
    end
```

All reads and writes hit the in-memory store immediately. The Drive adapter delegates to the
demo engine for query execution. Mutations mark the table dirty; a 2-second debounce per table
uploads the JSON file to Drive, unconditionally — Drive returns no ETag, so there is
no `If-Match` precondition to fail and no 412 to retry (§7). Reconciliation happens on
the poll, not on the flush. `forceSave()` flushes on `beforeunload` / `visibilitychange`.

After a successful Drive flush, the Calendar sync module writes dirty items (habits, TODOs, birthdays, events) to the dedicated Google Calendar. For the full Drive + Calendar sync flow including dirty tracking and debounce, see [Sync Architecture](sync-architecture.md).

### Demo — ephemeral in-memory

```
WRITE (user action)
  view code ──► db.from(table).update() ──► in-memory store (instant) ──► render

No persistence, no sync. Data resets on page reload.
```

### Local (Bun + SQLite) — backend-first

> The backend is fully implemented and supported by the adapter layer, but the **Local** option is currently hidden on the app's login screen, so end users cannot select it in the hosted app for now.

```mermaid
flowchart TD
    A["view code"] -->|"db.from(table).update()"| B["HTTP POST to localhost"]
    B --> C["SQLite"]
    C --> D["response"]
    D --> E["refresh*()"]
    E -->|"re-fetch via HTTP"| F["state.*"]
    F --> G["render"]
```

No realtime. Single-user, single-device.

---

## 5. Migrations

See `migrations/MIGRATION_GUIDE.md` for the full protocol. Key points:

- **Single version number** shared between app (`VERSION` file) and DB (`settings.schema_version`).
- **Local/Drive migrations** in `migrations/local-migrations.js` and `migrations/drive-migrations.js`.
- **Pre-commit hook** blocks commits without a VERSION bump; auto-generates `js/version.js`.

### Dev / prod workflow

| Branch | Deploys to |
|--------|------------|
| `dev` | `dev.delaclaw.pages.dev` |
| `main` | `delaclaw.com` |

1. Write migration on feature branch
2. Test on `dev`, verify on preview
3. Merge to `main` when stable

### Backend-specific notes

- **Local:** `server/schema.sql` uses `CREATE TABLE IF NOT EXISTS` — new columns require a migration or DB reset. Auto-migration runs on server start: `server.js` applies pending `LOCAL_MIGRATIONS` in version order when `schema_version` is behind, backing up the `.db` file first.
- **Drive / Demo:** Schema is implicit (in-memory objects). New columns just appear as `undefined` in old data — the app should handle missing fields gracefully.

---

## 6. Offline Behavior

### Google Drive

The Drive adapter mirrors every table it has confirmed on Drive (initial load, each successful flush, each poll reconciliation) into an IndexedDB snapshot, scoped by Google account. Two failure shapes are handled:

- **Auth unobtainable at startup** (expired/revoked token, dead Google session, GIS unreachable): if a snapshot exists, the app boots from it in read-only mode instead of failing the connect. A banner shows the last sync time and a Sign-in button; signing in reloads into a normal session. With no snapshot, connect fails as before.
- **Token dies mid-session**: silent refresh is attempted first, as usual. Once the token is declared dead, the app switches to read-only mode in place — in-memory data (including not-yet-flushed changes, which flush on recovery) stays viewable, and a banner offers Sign-in.

In read-only mode, mutations are blocked at every layer: the adapter rejects insert/update/upsert/delete, bulk sort-order writes and reseeds; the UI blocks mutating actions, drag-and-drop, inline editing and modal saves. One deliberate exception: flashcard and text revision sessions run normally — cards flip, lines reveal, sessions complete — but nothing is persisted and no FSRS update is made in memory or in the database, so everything stays due exactly as the last online version left it. One nuance: a text-chunk score still joins the in-memory history for the session (the summary curve and segment fill reflect it), even though it is never written to the database. Shared data is snapshotted too: whenever sharing loads or syncs, the groups, their item files, each group's conversation and read cursors, and the current member ids are mirrored into the cache alongside the tables, and a cold-start read-only session initializes sharing from that snapshot, so shared items — TODOs, habits, list items and calendar events alike — render read-only like everything else. The conversation does too: the landed messages as last synced (a send no upload acknowledged is never snapshotted), with the composer disabled and saying why, and marking read refused like every other messaging mutation — a read-only session publishes no receipt. The snapshot derives its item types from the same map the Drive adapter builds its group files from, so a new shared type can't quietly go missing offline the way events once did; a snapshot written before a type existed simply reads that type as empty until the next online sync replaces it. (A snapshot written before group caching existed has no sharing data; its content-less shared pointer rows are dropped instead.) A mid-session read-only session keeps the live sharing adapter, so already-loaded shared items stay visible there as well. At boot the app also requests persistent storage (`navigator.storage.persist()`), asking the browser to exempt the service-worker cache and the snapshots from eviction. A plain network drop with a still-valid token is unchanged: in-memory state is preserved and flushes retry until they succeed.

### Local

N/A — the server and client are on the same machine (or local network).

### Demo

N/A — everything is in-memory.

### Future consideration

A write queue (store pending writes in IndexedDB, replay on reconnect) would make Drive usable in flaky-network scenarios.

---

## 7. Cross-Device Sync

Multi-device sync is supported on the **Drive** backend. The per-table JSON files live in the user's Google Drive, so any number of devices signed into the same Google account read and write the same data. Changes made on one device appear on the others within the 30-second poll interval — under one minute in practice — and an immediate poll also fires when a tab regains focus.

### Conflict resolution

When multiple devices are active at the same time:

- **Poll path** — an idle device re-fetches tables whose `modifiedTime` changed on Drive and reconciles them against memory with the sync-intent engine (`sharing-file-reconcile.js`), not by wholesale replacement: a row absent remotely is a remote deletion unless this tab created it and has not uploaded it yet, a row this tab deleted but has not uploaded suppresses the stale remote copy, and rows present on both sides resolve by newer `updated_at`. Key-value tables (`settings`, `prompts`) are the exception — the poll takes the remote version. Locally-dirty or flushing tables are skipped until they flush.
- **Flush path** — unconditional. The adapter carries `If-Match`/412 handling, but **Google Drive returns no ETag on these requests** (verified by spike; the same finding is recorded in the code), so no precondition is ever sent and no 412 ever comes back. That code is dead, and no document should present it as protection. A flush uploads the whole table as this tab holds it.

The honest consequence: the poll narrows the window, it does not close it. Two devices editing the same table inside one poll window — each dirty, so each skipping the other's change — end with the later flush overwriting the earlier one's table wholesale, including edits to unrelated rows. Different tables never conflict. This is same-account multi-device sync, not a multi-user model: there is no collaboration or per-user attribution.

**Local** (Bun server bound to one machine) and **Demo** (ephemeral in-memory) are single-device.

---

## 8. Agent Integration

**Not shipped.** Delegated agent access is gated behind `COMING_SOON.agents`: the Agents pane renders a coming-soon placeholder, no grants can be created through the UI, and no agent reads or writes a user's data today. Earlier drafts of this page described a working agent with task pickup, flashcard proposals and habit `next_due` computation; none of that runs — the task queue's table was removed with the Projects tab, and the rest was never wired to a live connection. It is removed here rather than left as a capability claim.

What the architecture would give such a feature, if it ships: the Drive backend's per-table JSON files mean an agent could read and write only the table it needs, and the app's 30-second `modifiedTime` poll would surface those edits without a reload. The conflict caveat of §7 would apply unchanged — Drive returns no ETag, so an agent write and an app flush to the same table inside one poll window are last-flush-wins, with no precondition to catch it. Local would need the user's server reachable, which its unauthenticated all-interfaces bind makes a bad idea as it stands; Demo is ephemeral.

---

## 9. Storage & Quotas

### Reporting

**Current:** Settings shows the real stored byte total for the Drive backend — the personal folder's files plus owned group folders, from Drive's own file listings (`drivePersonalBytes` and the sharing adapter's owned-groups total), refreshed at startup, on each poll and after every upload. Joined groups are excluded: they live on their creator's Drive. There is no per-table breakdown, no quota percentage, and no equivalent figure for Local or Demo.

### Limits by backend

| Backend | Limit | What counts |
|---------|-------|-------------|
| Drive free | 15 GB shared | Per-table JSON files (typically < 1 MB total) |
| Local SQLite | Disk space | Single `.db` file |
| Demo | Browser memory | Ephemeral |

---

## 10. Backup & Restore

### Export

`generateBackupJSON()` in `js/main.js` reads all tables in `BACKUP_TABLES` order and produces a JSON file:

```json
{
  "_meta": { "version": 1, "exported_at": "...", "tables": [...] },
  ...
}
```

**Export options:**
- **Download:** Browser download as `.json` file.
- **Push to Drive:** Available when connected to Drive backend. Saves a timestamped backup file in the `DeLaClaw Backups/` folder (`DeLaClawDev Backups/` on dev and preview builds).

Group folders are not in a backup: shared items, the conversation and its read cursors live in the creator's Drive and stay there. What a backup does carry is your side of it — the group pointers, the shared-item pointer rows, and your personal read cursors in `settings` — so a restore reattaches to groups you can still reach and remembers how far you had read, but restores no message anyone deleted and no history a deleted group took with it.

If a table fails to export, it is retried once after a short delay; if it still fails, the export aborts with an error naming the tables — no partial backup file is produced or uploaded.

### Import

`importBackup()` / `performImportFromText()` in `js/main.js` restore a backup by **deleting the current rows first, then inserting the backup's** — it is a replace, not an upsert or a merge, and the confirm dialog says so. Calendar events for the wiped items are cleared before the delete loop, protected category rows survive the delete, legacy sharing table names in old backups are ignored, and inserts run in `BACKUP_TABLES` order (parent tables first for FK integrity), in batches. Category and deck rows come back exactly as exported — ids, `parent_id` nesting and order included — on every backend: the insert skips any protected category row (the target keeps its own protected pair), and in Demo mode the restore reinstates the backup's rows rather than re-deriving categories from item names. There is no rollback if an insert fails partway: export first.

### Backend migration (data portability)

To move data between backends:
1. Connect to source backend
2. Export backup JSON
3. Connect to target backend (fresh schema)
4. Import backup JSON

**Limitation:** Backend-specific features don't transfer. Only data moves.

### Automated backups (future)

Options:
- **Scheduled export:** Cron job that runs `generateBackupJSON()` and pushes to Drive or local disk.

---

## 11. Security Model

| Aspect | Drive | Local | Demo |
|--------|-------|-------|------|
| Auth | Google OAuth | None | None |
| Encryption in transit | HTTPS | HTTP (localhost) | N/A |
| Encryption at rest | Google-managed | None | N/A |
| Access control | `drive.file` + optional `calendar.app.created` scopes | None — **open API** | N/A |

### Known risks

1. **Local server on `0.0.0.0`:** Exposes the full API to the local network. Should default to `127.0.0.1`.
2. **No HTTPS on local:** Data travels in plaintext on localhost. Fine for `127.0.0.1`; risky if bound to a network interface.
3. **Drive token scope:** mitigated — tokens scoped by clientId and dedup promise since sec-003.

### Hardening roadmap

- [ ] Local server: bind to `127.0.0.1` by default, optional `--host` flag
- [ ] Local server: optional bearer token auth

---

## 12. Testing Strategy

### The suite (every commit)

`node tests/tests.js` (or `bun tests/tests.js`). Its own header still calls it static analysis, and much of it is — grep/regex guards over source, including the CHECK-constraint parity test (`demo.js CHECK_CONSTRAINTS` against the SQL CHECK constraints), i18n gaps, XSS escaping, CODEMAP freshness and module-chain checks. But it is not only that: it dynamically imports real modules and runs them (pure logic, migrations, the demo adapter), and under Bun it exercises SQLite schema and local migrations against real databases. What it does not do is drive a browser.

### Removed (2026-09-12)

The Playwright integration tests (archive + delete flow, TODO priority flow, flashcard import flow, browser smoke test) were removed: the browser-automation tests were never run reliably. Browser behaviour is verified by hand, in demo mode and on the dev preview, which is why phone and Safari checks are often still owed after a change ships to `dev`.

### Missing test coverage

- [ ] **CRUD smoke test per adapter:** Insert, select, update, delete across all adapters. Currently only tested implicitly through the local Bun server.
- [ ] **Offline cache test:** Simulate network failure, verify cached data is returned, verify write fails gracefully.
- [ ] **Drive flush test:** Verify debounced write-back to Drive after mutation.
- [ ] **Schema parity test for SQLite:** Verify `server/schema.sql` matches demo adapter CHECK constraints (table names, column names, CHECK constraints).

---

## 13. Setup

See the [Setup Guide](setup.md) for step-by-step instructions for each backend.

---

## Appendix: Table Inventory

Tables tracked in `BACKUP_TABLES` (import order):

| Table | Purpose | FK dependencies |
|-------|---------|-----------------|
| `todo_categories` | TODO category containers | — |
| `habit_categories` | Habit category containers | — |
| `flashcard_decks` | Flashcard deck containers | — |
| `habits` | Habit definitions | — |
| `texts` | Long-form texts | — |
| `lists` | User-created lists | — |
| `todos` | TODO items | `todo_categories.id` |
| `habit_completions` | Habit check-ins | `habits.id` |
| `flashcards` | Flashcard Q/A pairs | `flashcard_decks.id` |
| `flashcard_notes` | Draft flashcard proposals | — |
| `text_line_progress` | Reading progress per line | `texts.id` |
| `pao_entries` | PAO grid cells ([Memory](memory.md)) | `flashcard_decks.id` |
| `pao_stats` | PAO reflex state, entry + direction ([Memory](memory.md)) | `pao_entries.id` |
| `birthdays` | Birthday tracker | — |
| `events` | Calendar events | — |
| `list_items` | Items within lists | `lists.id` |
| `settings` | App settings (key/value) | — |
| `daily_visits` | Visit statistics (active days, streaks) | — |
| `groups` | Joined-group pointers + created-group name records | — |

