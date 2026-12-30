# AGENTS.md — DeLaClaw Operating Manual

For any coding agent (Human, Claude, Cursor, Codex) working in this repo. This is the canonical copy of the operating manual for how DeLaClaw is built. A mirror lives at `~/AGENTS.md` for agents that read the global file — edit here, mirror there.

## 0. Purpose

DeLaClaw is an anti-SaaS personal life OS. Single-page app, no build step, no framework, vanilla JS (ES modules). Own your data: Google Drive | Local Bun+SQLite | Demo. PWA, dark/light, i18n (EN/FR/ES).

## 1. Core Product Principles

**1.1 Reuse components for unified style**
- Never create one-off buttons, cards, modals, or inputs. Reuse existing CSS: `.view-tab`, `.page-empty-state`, `.modal`, `.settings-data-btn`, `.project-card` (+ `.project-card-header`), `.category-nav-btn`, `.usage-stats-container`, etc.
- Icons: Lucide only, via `js/icons.js` (`data-icon`), never emoji in UI.
- I18n: all user strings via `t()` in `js/i18n.js`, with EN/FR/ES keys. No hardcoded UI text in JS/HTML.
- Styles: reuse CSS variables (`--cat-color`, `--bg`, `--text`, `--muted`). Solid header backgrounds with 6% tinted body (color-mix) since v1.348 overhaul.
- Theme compatibility: all new CSS must work in both dark and light mode. Never hardcode colours — use CSS variables (`--bg`, `--text`, `--muted`, `--accent`, `--surface`, `--surface2`, etc.). Test visibility and contrast in both themes; `color-mix` tints that look fine in light mode can vanish on dark surfaces.

**1.2 UI interaction guards**
- When adding any interactive element (button, toggle, checkbox, link that mutates state), ask: what happens if it fires 2x before the first promise resolves? Does it duplicate a task, double-toggle, double-insert?
- Rule: one-click → disable until fulfilled.
  - Modal saves: use `guard()` in `js/main.js` (adds `disabled` + `saving`/`is-pending` + `aria-busy`).
  - List items (habit DONE / TODO DONE): use per-ID pending Sets (`_pendingHabitDones`, `_pendingTodoToggles`). Allow concurrent different IDs, block same ID double-click.
  - Pass ids via `data-*-id` attributes for queryability; handlers read them from the delegated event. Inline `onclick` handlers were removed (none remain in `js/` or `index.html`) — never add one back.
- Enforced from v1.346. Tests guard existence of debounce/pending logic.
- **A refresh is delayed, never skipped, and an external one never repaints under the user's hands.** A skipped request is a lost one — nothing asks again, so the change sits in the data and off the screen (a sharing sync planting a pointer inside the old 500ms window; a Drive change landing mid inline-edit, dropped by an `isEditing()` return). The one gate is `createRefreshGate()` in `js/refresh-cooldown.js`: TODOs, Habits and Lists with the 500ms cooldown, Memory, events, birthdays, Welcome, Groups and the Calendar resize repaint with none. A request inside a cooldown or behind a run in flight becomes exactly one trailing refresh (fixed end, later requests join it), serialised so a staler fetch cannot paint last, absorbed by a forced run. An `external` request — Drive/sharing poll, realtime, flush-merge repair, stale-tab or auth-recovery refetch, resize — is additionally held while `interactionInProgress()` (utils.js: inline edit, drag, open row picker/popover/menu, typed text no renderer snapshots) and replays coalesced when it ends; the user's own immediate and forced runs are never held, and the privacy idle re-hide always paints. Modals and practice overlays are body-level and search/quick-add boxes are static or snapshot, so they are not interactions. A new cooldown or external repaint joins that gate; the suite rejects a per-view refresh timestamp, a skip, or an `isEditing()` drop. Debounces that trail, recurring polls and per-table queues drop no named change and stay as they are.

**1.3 Event delegation**
- `js/delegation.js` owns `data-action` dispatch via 4 document-level listeners (click/change/input/keydown). It is not the only listener in the app — drag-drop, hover, search, keyboard shortcuts and lifecycle handlers register their own document listeners in their modules. Elements declare their action with `data-action="do-something"`.
- Explicit `case` entries in the switch handle actions that need specific argument mapping. The `default` fallback camelCases the action name and calls the matching `window` function.
- **Never add `.onclick` or `addEventListener('click')` on an element that has `data-action`** — delegation already fires the handler, and the duplicate will call it twice (the calendar-sync double-toggle bug, v1.884).
- Dynamic elements without `data-action` (modals, overlays, one-time dismiss handlers) can use direct handlers safely.

**1.4 Modular & abstract-first**
- Adapter pattern: business logic talks to the `db.js` proxy, never directly to any backend. Each backend in `js/adapters/` must implement the same surface: `.from(table).select/insert/update/delete`, plus auth helpers. One carve-out, by design: attachments are Drive-only, so `js/attachments.js` and the views that offer them probe `state.driveAdapter` (`typeof state.driveAdapter?.uploadAttachment === 'function'`) and hide the affordance where it is absent (Demo/Local). Capability probe, not a backend branch — don't generalise it.
- Sharing protocols: all sharing goes through an adapter interface (`js/sharing-interface.js`), validated at init by `validateSharingAdapter()`, whose `SHARING_ITEM_TYPES` is the only enumeration of the shared types (todo, habit, list_item, event). Every surface that reads shared items — the item views plus `calendar.js`, `groups.js`, `welcome.js`, `events.js`, `calendar-sync.js` — talks to the `state.sharing` abstraction, never to a backend directly.
- Don't add backend-specific conditionals in views beyond the attachment probe above. Add a method to the adapter interface instead.
- Single responsibility: `utils.js` = generic helpers, `item-utils.js` = drag-drop + inline edit, `db.js` = activity tracking proxy only. Abstract first, implement second.

**1.5 AI-native dependency index (CODEMAP) + Feature contracts — mandatory for agents**
- Generated: `.agents/CODEMAP.json` + `.agents/CODEMAP.md` (human-readable matrix). Source: `scripts/generate-codemap.js`. Do not hand-edit. Sizes and counts live in CODEMAP itself — do not restate them here.
- Contains per `js/*.js`: `entry`, `loc`, `tables`, `state`, `depends_on`, `dependents` (blast radius), `ui_components` (reusable CSS), `i18n_prefix`, `guards` (`guard`/`pendingSet`), `esc_count`, `window_exposed`.
- Features, core modules and adapters are enumerated in CODEMAP itself — it is the source of truth, so they are not listed here. `features` covers the `ALL_TABS` tabs plus birthdays, events and privacy; `tables` is a usage index (tables queried through `.from()` in `js/`), not the schema. `welcome` aggregates todos, habits, flashcards/texts/PAO and stats, plus a calendar strip carrying birthdays, events, todos and habits — not lists or groups.
- Feature contracts: `.agents/contracts/*.md` — agent-only, NOT in `docs-site`. Captures invariants CODEMAP can't: single source of truth (`isStructuredRule()`), guard patterns, XSS fields, welcome edges, business rules. BEFORE editing a feature, agents MUST read `CODEMAP.json:features[feature]` + `contracts/<feature>.md` if present.
- Rule: BEFORE editing any `js/*.js`, agents MUST read `.agents/CODEMAP.json` → `features[feature]` and relevant `core` entries. Reuse `depends_on` + `ui_components`, check `dependents` for impact scope, follow `guards` per AGENTS 1.2, verify `esc_count`/`tables` for XSS/schema impact.
- Freshness: pre-commit regenerates JSON+MD and stages them, best-effort (a generator failure does not block the commit). The gate is `tests/tests.js`, which regenerates and fails if the committed JSON differs. No manual sync.
- Impact: `scripts/impact.js` reads staged diff + CODEMAP `dependents` to suggest `Checked:` trailer (e.g. a `todos` change → `welcome [x]` + `xss [x]`, from todos' `dependents` in CODEMAP — read them there, dynamic imports included, never from memory). Pre-commit prints `[impact] Checked: …` hint; commit-msg prints full blast-radius report on failure.
- Keep it small: exclude `demo-data.js`, don't index function bodies. The suite caps the JSON at 100KB; nothing is truncated to fit (`depends_on`, `dependents`, `state` and `window_exposed` are complete lists — a silently capped blast radius is worse than a bigger file). If the cap ever bites, cut a field, don't slice one.

**1.6 Architecture Decision Records (ADRs) — public context, SHOULD read**
- Location: `docs-site/adrs/` — numbered `0001-*.md`, `0002-*.md` …
- Public, NOT agent-only — captures *why* a decision was made, vs contracts which capture *what* must stay true.
- Agents SHOULD read relevant ADR before major refactor: adapter change → `0002-byob-pluggable-backends.md`, build/tooling → `0001-no-build-github-pages-byob.md`, hosting → `0009-cloudflare-pages-hosting.md` (0001's hosting part is superseded by 0009).
- If a change introduces a significant architectural decision (new pattern, trade-off, cost model, security boundary), agents MUST surface a proposal for a new ADR in chat/review rather than silently pushing an ADR alongside the code. ADR creation is a discussion, not an implementation detail.
- Not enforced on every edit like CODEMAP/contracts, but provides rationale to avoid re-litigating past decisions.

**1.7 Single sources — reuse, never re-derive**
Pointers only; the module comments and `.agents/contracts/` carry the detail.
- `ALL_TABS` (`js/state.js`) — every tab's key, element, icon, colour and label: nav, tab order/visibility, Settings rows, Welcome bands, Group index cards, SVG replicas.
- `js/calendar-pure.js` — `itemEdgeColor()` (row edge = state, never category), `todoDueState()` / `todoCalendarPlacement()` / `habitDueStatus()` / `isHabitSnoozed()` (snooze, below), `fitChipCount()` (day-cell chip overflow). A new surface painting an item reads these; it does not restate what "overdue" or "soon" means.
- `SHARING_ITEM_TYPES` (`js/sharing-interface.js`) — the shared types and their file, pointer table and getter. File lists, offline snapshot and pointer sweeps derive from it; a hand-written list elsewhere is how shared events once vanished offline. Group messages are deliberately not an entry (no pointer, bucket or placement — `js/group-messages.js`, `messages.json` + `extra_1.json` cursors), so every surface that must carry them — polls, flush, snapshot — names them explicitly; a new group file decides which side of that line it is on, and a non-item file is wired into all three or it silently stops syncing.
- `ROUTING_TYPES` / `originStamp()` (`js/shared-routing.js`) — the routable subset (TODO, habit, list item; events have no bucket) and the immutable origin every share site stamps, a hidden bucket's name included. A new share site stamps it, a new pointer sync asks the resolver where arrivals land; the sharing contract carries the rest.
- `todoActionsHtml()` (`js/todos.js`) / `habitActionsHtml()` (`js/habits.js`) — the item action rows, reused by the tabs and the calendar day panel. New item action = new button there, not a second row builder.
- `chunkHasRoleLines()` (`js/flashcards.js`) — whether a text chunk carries the focus role's lines; revision pickers, counts and the progress bar all ask it, so they cannot disagree. Chunking itself is `js/scene-parse.js`.
- PAO is a Memory deck type, not a tab: `deck_type='pao'` on `flashcard_decks`, grid in `pao_entries`, reflex stats in `pao_stats`, pure helpers in `js/pao-pure.js`, UI and training in `js/flashcards.js`, due counts on Welcome. A deck starts empty; the letter code is per-deck and the user's.
- Privacy masking (`js/privacy-pure.js` + `js/privacy.js`): on-screen only, never synced, no reveal-all. `privacy` lives on the personal row of the todo/habit/list item and bucket tables plus `birthdays` and `events`; Memory (decks, cards, texts, PAO) and group messages are deliberately out — the conversation reads no privacy state, unread showing as counts only. A new surface rendering any of those must resolve the item's chain and mask — including search, tooltips, counts that would leak a name, and confirm dialogs.
- `js/bucket-picker.js` — choosing a bucket with its colour: dot, segment-masked path, eye, keyboard whole. Every single bucket choice uses it (Routing's targets, Welcome quick-adds, habit category, inline edits, section parents, Memory decks); a form field is `mountBucketPicker`, hidden input under the id the save path reads. Native selects that remain choose no bucket (group, sort, frequency, timezone) or are not one choice (batch import's free-text category and checkboxes, the extension popup). Never a second picker.
- Snooze defers, never moves the deadline. TODO: `snooze_until` is an instant (timed presets exist); while active the row and calendar chip stay on the real due date with the nag dropped — no overdue flag, no mirror onto today — and overdue returns in full at expiry. Habit: `snoozed_until` is a date, the habit wakes on it, occurrences inside the window are hidden outright, `next_due` untouched.

## 2. UI / UX System

- Welcome / Today aggregates focus TODOs, due habits, Memory reviews (flashcards, texts, PAO training), stats, plus a rolling 7-day Coming Up strip reusing the Calendar tab's day cells (birthdays, events, TODOs, habits). Lists and Groups are not on it.
- Shared where they apply, not everywhere: search + clear button (CSS `:not(:placeholder-shown)`) on TODOs, Habits, Calendar, Memory and Lists — Welcome and Groups have none; drag-drop reorder on the item views (TODOs, Habits, Memory, Lists) — Calendar, Welcome and Groups have no drag; inline edit with note field where items are editable in place; keyboard shortcuts are global.
- Empty states use shared `.page-empty-state` (icon + title + hint + CTA) with i18n keys.

## 3. Security

- **XSS**: No `innerHTML` with user data unless escaped. Wrap all user fields (`name`, `text`, `note`, `brand`, etc.) in `esc()` when interpolating into template literals. `renderMd()` and `truncateWithShowMore()` already esc internally, don't double-wrap. `showConfirmAction` uses `.textContent` by default (safe); its `messageHtml`/`detailHtml` options take `innerHTML` only with content already run through `renderMd`.
- **Safe DOM for URLs**: TODO/list links with user-provided URLs must use safe allowlist check, not raw `innerHTML`.
- **CSP hardening (sec-004)**: No vendored JS and no `cdn.jsdelivr.net` for app code since three.js was dropped (Nov 2026) — the hero storm is a single SVG from hero to gate (logo.js), no canvas stage. CSP meta in `index.html`: `default-src 'self'; script-src 'self' accounts.google.com apis.google.com gstatic cloudflareinsights; style-src 'self' 'unsafe-inline'...;` — `unsafe-inline` removed from `script-src` since v1.350 (inline scripts extracted to `js/bootstrap.js` + `js/sw-register.js`). `style-src` still needs `unsafe-inline` for `style=` attributes. Cloudflare Web Analytics beacon allowed in both `script-src` (`static.cloudflareinsights.com`) and `connect-src` (`cloudflareinsights.com`).
- **Google Identity exception**: GSI (`accounts.google.com/gsi/client` + `apis.google.com/js/api.js`) must stay CDN per Google ToS, no SRI allowed. Documented exception allowed only via CSP.

## 4. Backend & Data

- Tables: canonical list lives in `server/schema.sql` (Local SQLite). Personal tables, category/deck tables, and the cross-backend table `daily_visits` exist on all backends. Sharing runs on Drive files, not SQL tables: the joined-group list is the Drive adapter's file-backed `groups` table (no Local equivalent). No adapter stores or reads the legacy `sharing_groups` / `sharing_members` / `sharing_items` tables (out of the backup enumeration since v2.32.215); the names survive in exactly one place, the restore skip-list in `js/main.js` (`LEGACY_BACKUP_TABLES`), so an old backup carrying them restores without resurrecting them. Storage-only legacy tables no module queries (`projects`, `tasks`, `prompts`) likewise remain in `server/schema.sql` and the Drive file list — present, not used; don't build on them.
- **Category integrity**: each category/deck table has two protected rows (`is_protected=1`): the default (`name=''`) and the shared bucket (`name='__shared__'`). Per-table triggers (`trg_protect_todo_categories`, `trg_protect_habit_categories`, `trg_protect_flashcard_decks`, each with a `_upd` variant) prevent DELETE/UPDATE on protected rows in Local SQLite; the other backends rely on the app never offering it. Item FKs (`category_id` / `deck_id`) are **CASCADE** in the Local schema only — Drive and Demo enforce no FKs, so CASCADE is a Local backstop and elsewhere nothing at all — never the mechanism. TODO/habit category delete is local-first and explicit (items deleted one by one so calendar sync fires, then the category, UI unblocked), with shared-item deletion propagated to the group in the background and the local rows restored if that fails.
- **Write-backs are conditional**: a migration or repair that reads a value, transforms it asynchronously and saves it back (the avatar migrations are the standing examples) never overwrites a value that changed since the read — re-read the live value immediately before the write and make the write itself conditional on the value read, so a change landing in between (another tab, another device, a refresh) wins; a conditional write that matches nothing is a lost race, not an error, and mutates nothing in memory.
- Schema version in `settings` key `schema_version`, migrations in `migrations/`.
- Base schema + migrations must be runnable in local SQLite (`server/schema.sql`).
- Vendor: none since three.js was dropped (Nov 2026) — the `vendor/` directory, `scripts/update-vendor.sh`, and the weekly `vendor-check.yml` action were all removed with it.
- **Local backend is hidden**: no login option exposes it (his decision, Oct 16, 2026) — keep it hidden without removing it. The code (`js/adapters/rest.js`, `server/`, `server/schema.sql`) stays as maintained plumbing: migrations run on both backends and the suite covers it; no Local-specific feature work.

## 5. Git, Versioning, Commit

- **Target branch**: `dev` (preview at `dev.delaclaw.pages.dev`). `main` only when stable + user-approved. All PRs (including bot) target `dev`.
- **CI is main-only**: `.github/workflows/test.yml` triggers on `main` push and PRs into `main`, nothing else. `dev` gets no CI at all — the local suite run before pushing is the dev gate, and CI first sees the code at the `main` PR or merge. Never cite CI as evidence a `dev` commit is green.
- **Release steps, every commit**: bump `VERSION` by hand → `node extension/package.mjs` and stage `extension/dist/` (pre-commit does not run it, and the suite asserts both stamped manifests equal `VERSION` and the copied pure modules are verbatim, so skipping it is a red suite; packaging mechanics only — the extension is not a documented feature) → regenerate the Gallery replicas if the rendered UI changed (§7) → run the full suite on that exact tree → commit with the `Checked:` trailer.
- **Hooks**: ALWAYS `git config core.hooksPath .githooks` on fresh clone/subagent. Bump `latest` in `VERSION` by hand and stage it — pre-commit rejects the commit if `VERSION` isn't staged, then regenerates `js/version.js`, updates `sw.js` CACHE_VERSION, `.agents/CODEMAP.json/.md` (via `scripts/generate-codemap.js`) and `privacy.html` (via `scripts/generate-privacy.js`, from `docs-site/privacy.md` — the policy's single source; never hand-edit the HTML), prints the `[impact] Checked: …` hint and blocks emoji. Commit-msg enforces `Checked:` trailer and on failure runs `scripts/impact.js --staged` to show blast radius from CODEMAP dependents and suggested trailer.
- **VERSION file**: `latest` bumped every commit (X.Y.Z — patch per commit, minor on features, major on breaking schema). See `COMMIT_CHECKLIST.md`.
- **Checked trailer**: Format `Checked: versioning [x], i18n [~], docs [~], readme [~], checklist [~], tests [~], welcome [~], prompts [~], xss [x]` — decide each individually, no batch-marking. `[x]` = diff touches area, `[~]` = does not. Bare item = rejected. Lesson v1.145: tests + xss left unmarked by inertia. Use CODEMAP `dependents` to assess `welcome` impact.
- **Commit style**: `feat|fix|refactor|chore|ci|docs(scope): message`. Include test result (e.g. `N passed`) when relevant.
- **Never suppress `git stash pop` output** — a failed pop (e.g. conflict with test-regenerated files) silently leaves work in the stash while the tree looks clean; lesson Sep 22, 2026: always check pop output and `git stash list` afterwards.

## 6. Testing

- `node tests/tests.js` (or `bun`). All tests must pass before pushing — on `dev` this local run is the only gate there is (CI is main-only, §5). Package the extension first, or the manifest tests fail on the version alone. Covers: unit logic, adapter compliance, import/export, window-assignment guard, XSS esc usage, CODEMAP freshness (`.agents/CODEMAP.json` matches regenerated output).
- PWA: `CACHE_VERSION` + `PRECACHE_URLS` in `sw.js` — `cache.addAll` fails entire install if any entry 404, so list must be exact. Include new `js/*.js` files.
- CODEMAP: `scripts/generate-codemap.js` is deterministic and carries no timestamp, so regenerating an unchanged tree is a no-op diff. The suite fails if the committed JSON differs from a fresh regeneration — locally on `dev`, in CI only once the code reaches `main`.

## 7. Docs

- `docs-site/attributions.md` must list all third-party assets with correct load source (CDN, embedded, or self-hosted). Update when a third-party asset changes.
- `docs-site/setup.md`, `architecture.md`, `sharing.md` must stay in sync with adapter changes.
- No personal info, workspace config, memory files in public repo.
- **Mermaid diagrams** (`docs-site/`): read `.agents/skills/mermaid-diagrams.md` before creating or editing Mermaid diagrams. Validate every touched block with the Mermaid v10 parser (`mermaid.parse`, node + jsdom shim) before committing — a block missing its `sequenceDiagram` header fails to render with no useful error (lesson v2.9.6).
- **README replicas**: the Gallery SVGs are generated (`scripts/generate-*-svg.js` on `scripts/svg-kit.js`) and byte-pinned by freshness tests, which enforce generator↔SVG sync only. A change that alters the rendered UI of a replicated tab or session (layout, text, colours, components) must update the affected generator and regenerate (`scripts/regen-screenshots.sh`) in the same commit — app↔generator sync is a reviewer duty, not a test.
- **Announcements tips**: the built-in group's Tips (`js/announcements.js`) are a user-facing surface of the app, checked the same way as the replicas and the contracts. Read `.agents/skills/designing-tips.md` before adding a tip or editing a tip's text or scene. When a feature is added or an interaction changes, check whether a tip should be added or an existing tip's simulation updated, in the same commit. A tip whose depicted UI or interaction no longer matches the app is a stale surface, exactly like a stale replica.

Keep this file short, accurate, and alive. When you learn a durable lesson that prevents a bug, add it here.
