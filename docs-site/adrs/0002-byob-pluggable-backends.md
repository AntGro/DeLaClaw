# ADR 0002: BYOB — pluggable backends via db.js proxy

Date: 2026-07-20
Status: Accepted — amended below (hosting, direct Google paths, Local's availability)

## Context

Personal OS must have 0 scaling cost for the author and data sovereignty for the user. Hosting user data centrally would create cost, liability, and privacy risk.

Requirement: user brings their own storage, author hosts only static files.

Options considered: Google Drive (files as tables), local Bun+SQLite (self-host anywhere), in-memory Demo. Need one surface for all, so views never branch on backend.

## Decision

- All business logic talks to `js/db.js` proxy, never directly to a backend
- Each adapter in `js/adapters/` implements same surface: `.from(table).select/insert/update/delete` + auth helpers
  - `rest` — Bun server `server/server.js` + SQLite, PostgREST-compatible
  - `drive` — Google Drive folder with JSON files + sharing protocol
  - `demo` — in-memory, seeded localized datasets, backend-scoped localStorage via `swapLsScope`
  - `offline-cache` — IndexedDB wrapper around any adapter, transparent
- Sharing protocols implement a common interface — no backend conditionals in views, add method to adapter instead
- Base schema + migrations runnable in local SQLite (`server/schema.sql`)

## Consequences

- Positive: zero scaling cost — author only serves GitHub Pages, users pay their own storage (free tier enough)
- Positive: views stay backend-agnostic, easy to test/demo, offline-first via cache
- Positive: demo mode isolated via scoped localStorage (16 keys) — no leak of real data
- Negative: adapter parity must be maintained manually, each new table needs 3 implementations + migrations
- Neutral: `VERSION` `latest_compat` gates schema changes across all backends

## Alternatives considered

- Single hosted-backend-only — rejected: central cost, not self-hostable, privacy
- PocketBase / Firebase — rejected: auth complexity (Neon JWKS), vendor lock-in
- Backend if-checks in views — rejected: leaks abstraction, maintenance burden (see AGENTS.md 1.3)

## Amendment (2026-12-24)

The decision stands; four statements above no longer describe the app.

- **Hosting moved.** The author serves Cloudflare Pages, not GitHub Pages — [ADR 0009](0009-cloudflare-pages-hosting.md). The zero-scaling-cost argument is unchanged.
- **"Never directly to a backend" holds for tables only.** Every table read and write goes through `db.js`, and views carry no backend conditionals for it. Sharing, Google Calendar sync, attachments and the Drive backup are not table access and call the Google APIs directly with the Drive adapter's token, behind their own interfaces or Drive-only gates. See [Architecture](../architecture.md).
- **Local is not selectable.** The Bun + SQLite backend is implemented, maintained and migrated alongside the others, but its option is hidden on the login screen and in the setup guide, in the hosted app and in a self-served copy alike. BYOB in practice today means Drive or Demo; Local is plumbing kept honest, not an offered mode. Its server also has no authentication and binds all interfaces, which any return to the UI has to answer first.
- **Smaller drifts.** There is no `latest_compat` in `VERSION` — schema version lives in the `settings` table and migrations run from it. The offline cache is not a transparent wrapper around any adapter: Local is wrapped, Drive snapshots its tables to IndexedDB itself and boots read-only from that snapshot when authorisation is lost, and Demo caches nothing. Scoped localStorage holds three keys, not sixteen.
