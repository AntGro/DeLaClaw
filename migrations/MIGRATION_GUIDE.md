# Migration Guide

## Version System

DeLaClaw uses a **single version number** for both the app and the database schema, stored in two places:

- **`VERSION`** file (repo root) — `latest` field is the app version
- **`settings.schema_version`** (Local / Drive) — DB version, bumped by migrations

### Format

`X.Y.Z` (semantic versioning) — e.g. `1.939.0`, `1.939.1`, `2.0.0`. Patch increments on every commit, minor on features, major on breaking schema changes. Legacy two-part versions (`X.YYY`, e.g. `1.939`) are treated as `X.YYY.0` when compared.

The `VERSION` file carries `latest` (current app version, bumped on every
commit). DB compatibility is handled by the migrations themselves, which run
automatically when `schema_version` is behind.

---

## How Migrations Work Per Backend

| Backend | Schema source | Migration strategy | User action required |
|---|---|---|---|
| **Local** | `server/schema.sql` (SQLite DDL) | `CREATE TABLE IF NOT EXISTS`, then the pending entries in `migrations/local-migrations.js`, both on server startup | No — automatic on startup |
| **Google Drive** | Per-table JSON files in Drive | JS migration functions run on connect when `schema_version` is behind. New fields handled gracefully (undefined + defaults) | No — automatic on connect |
| **Demo** | Schemaless (in-memory) | Same as Drive — new fields are simply absent on old objects | No — automatic |

### Local (Bun + SQLite)

`server/schema.sql` is the SQLite schema. The Bun server applies it on startup with `CREATE TABLE IF NOT EXISTS`, then runs every entry in `migrations/local-migrations.js` whose key is newer than `settings.schema_version`, in version order. `CREATE TABLE IF NOT EXISTS` alone can't add a column to a table that already exists, which is exactly what those migrations are for — a new column needs an `ALTER TABLE` entry there as well as a line in `schema.sql`.

Migration runner behaviour:
1. **Backup first** — before the batch runs, the `.db` file is copied to `<name>-backup-v{currentVersion}.db` alongside the original.
2. **One transaction each** — a migration is usually a SQL string; it can also be a function `(db) => {}` for a transform SQL can't express. The runner bumps `schema_version` in the same transaction, so the stamp never moves without the change.
3. **Stop on failure** — a migration that throws rolls back and ends the batch, leaving the database at the last version that applied cleanly. The server still starts, and the next startup retries from there.

A database with no tables at all is fresh, so `schema.sql` creates it at the current shape and the server stamps it with the latest migration key rather than replaying history over it. Replaying wouldn't work anyway: the earliest migration adds a column the schema just created.

### Google Drive & Demo

Google Drive stores data as per-table JSON files in a `DeLaClaw/` folder. When the app adds a new field, old records have `undefined` for that field — the app handles this with default values or conditional checks, same as Demo.

For structural changes (new tables, renamed fields, table splits), Drive uses **JS migration functions** defined in `migrations/drive-migrations.js`. They run on connect when `schema_version` in `settings.json` is behind the app version. These are JavaScript transforms — not SQL — that modify the in-memory store. Example:

```js
export const DRIVE_MIGRATIONS = {
  '1.140': async (store) => {
    // New table
    if (!store.texts) store.texts = [];
  },
  '1.145': async (store) => {
    // Rename field
    (store.todos || []).forEach(t => {
      t.priority = t.importance;
      delete t.importance;
    });
  },
};
```

Migration runner behaviour:
1. **Backup first** — before any migration runs, all table data is saved to `backup-v{currentVersion}.json` in the DeLaClaw/ Drive folder. This is a full snapshot that can be used for manual recovery.
2. **Sequential execution** — migrations run in version order. After each one succeeds, `schema_version` is bumped in `settings.json` and all tables are flushed to Drive.
3. **Safe resume** — if a migration fails mid-batch, `schema_version` reflects the last fully-applied step. Next connect retries from where it stopped, and the backup is still intact.

Demo mode is truly schemaless with no migration mechanism — data doesn't persist across refresh, so there's nothing to migrate.

---

## Writing a Migration

1. Write the schema change
2. Bump `latest` in `VERSION` to match
3. Update `server/schema.sql` to include the change for new installs
5. If the new field is used in app code, ensure it handles `undefined` / missing values for Drive and Demo backends
6. If adding a new CHECK constraint, update `CHECK_CONSTRAINTS` in `js/adapters/demo.js` (Demo ↔ SQLite parity is enforced by tests)
7. If the change is structural (new table, renamed field, table split), add a matching entry in `migrations/drive-migrations.js`
8. Add a matching entry in `migrations/local-migrations.js` for Local backend
9. Commit — the pre-commit and commit-msg hooks will verify

### Migration Template

```sql
-- Migration X.Y.Z: Description

-- ... your DDL / DML here ...

-- Bump schema version
UPDATE settings SET value = 'X.Y.Z', updated_at = now()
WHERE key = 'schema_version';
```

### New Table Template

```sql
CREATE TABLE IF NOT EXISTS your_table (
  id TEXT PRIMARY KEY,
  -- columns...
  created_at TEXT DEFAULT (datetime('now'))
);
```

After creating the table, also add it to:
- `js/main.js` — `BACKUP_TABLES` array
- `js/demo-data.js` — empty array entry

---

## Git Hooks

Hooks live in `.githooks/` (tracked in the repo). Activate them with:

```sh
git config core.hooksPath .githooks
```

| Hook | What it does |
|---|---|
| **pre-commit** | Blocks commits without a `VERSION` bump. Auto-regenerates `js/version.js` and updates `sw.js` cache version. Lints staged code for pictographic emoji. |
| **commit-msg** | Enforces the `Checked:` trailer with impact review tags. See `COMMIT_CHECKLIST.md`. |

---

## Dev / Prod Workflow

| Branch | Deploys to |
|---|---|
| `dev` | `dev.delaclaw.pages.dev` |
| `main` | `delaclaw.com` |

1. Write migration on a feature branch
2. Test against the Local backend
3. Merge to `dev`, verify on preview
4. Merge to `main`, verify in production
