# Calendar Sync — Feature Contract

## Overview

Calendar sync creates and maintains a dedicated **DeLaClaw** calendar in the user's Google Calendar, populated from habits, TODOs, birthdays and user events (all-day except timed user events). The calendar is a **pure projection of the in-memory database** — it only changes when the DB changes, and is never read back to verify state.

## Availability

- **Drive backend**: fully operational (reuses the Drive OAuth token which includes `calendar.app.created` scope).
- **Demo backend**: tables and settings exist, but no real Calendar API calls are made.
- **Local SQLite**: not wired.


## Token

No separate OAuth flow. The Google token obtained during Drive sign-in includes `calendar.app.created` scope. Any device connected to Google Drive automatically has calendar access. The shared `gcal_sync_enabled` setting is the cross-device gate.

## Opt-in

Only possible when calendar sync is not already enabled. On enable:

1. Obtain the shared Google token from the Drive adapter.
2. Find or create the dedicated **DeLaClaw** calendar (name derived from the hostname: `DeLaClaw` on production, `DeLaClawDev` elsewhere).
3. Store `gcal_sync_enabled=true` and the calendar ID in the `settings` key-value table.
4. Run a full push of all enabled item types (habits, TODOs, birthdays, events).

## Opt-out

- **Master toggle off**: wipes every event in the DeLaClaw calendar (wipe-based: paginated list + batch delete, catching orphans with no ledger row), then clears the `gcal_sync` ledger. The calendar itself is kept for re-use (avoids orphaned/duplicate calendars). All-or-nothing: on wipe failure the error propagates and both the ledger and `gcal_sync_enabled` are left untouched, so the user can retry from a consistent state. Cross-device: any device reading the shared settings will see sync as disabled.
- **Account deletion** (`deleteCalendar=true`): deletes the entire DeLaClaw calendar from Google, clears the ledger, clears the stored calendar ID. The calendar DELETE response is verified: any failure other than 404 (already gone) throws before the ledger or calendar ID are cleared, and the account-deletion flow aborts — a calendar full of user data can never silently orphan.

## Event format

Events appear with hardcoded English type prefixes (not i18n, not language-aware):

- **TODO / Habit**: `[TODO][<category shortname>] <name>` / `[Habit][<category shortname>] <name>`; a shared item appends `[<group name>]`, and its category segment is the member's own local category — a received pointer with no real local category (null or `__shared__`) gets no category segment, never the creator's
- **Birthday**: `[Birthday] <name>`
- **Event**: `[Event] <title>`, `[Event][<group name>] <title>` when shared; note → description

If no category shortname exists, the category name is used; no category, no segment. Birthdays and events have no categories.

Habits, TODOs and birthdays are **all-day** (one day; TODOs even when the deadline carries a time). Birthdays are **yearly recurring** (`RRULE:FREQ=YEARLY`, Feb 29 anchored to the next leap year). User events keep their shape: full-day → `date` range with the stored inclusive end converted to Google's exclusive end (+1 day) at the boundary; timed → `dateTime` instants plus the event's own `timeZone` when set, never flattened to a day. Attachments never enter the mirror (no links in the description; an attachment-only shared change does not move the calendar fingerprint).

**Timezone rule (day-level types):** timed TODO deadlines are stored as UTC ISO strings, but the calendar is a day-level projection in the device's **local** timezone. Event dates are derived via `localDateStr()` — slicing the UTC string directly would put post-midnight local deadlines (e.g. 00:30 BST) on the previous day, and the same UTC round-trip once made `nextDay()` return the start date instead of the day after during BST. Date-only values (habits' `next_due`, birthdays, date-only TODO `due_date`) pass through unchanged.

Each event carries `extendedProperties.private` with `delaclaw_type` and `delaclaw_id` for identification.

## ID mapping

Event IDs are **deterministic**: the Google event ID is the item's UUID with dashes stripped (32 hex chars — valid base32hex). The `gcal_sync` table is a bare set of live `(item_type, item_id)` pairs; the event ID is derived, never stored. Rows written before the deterministic-ID migration still carry `gcal_event_id`, which wins while present so the migration's delete phase can address the old events.

Consequences:

- A `409` on create means "this item's event already exists" (retry after a crash between insert and entry write, or an interrupted migration) — the handler PATCHes the existing event into shape and records the entry, never duplicates.
- Cross-device races are safe: two tabs creating the same item's event converge on the same ID via 409 → patch.
- `last_synced_at` was write-only (nothing read it) and is gone.

One-shot migration (`migrateEventIdsToDeterministic`, runs as a **login gate** in `connect()` before the app shell shows — a deferred migration throws `cal_migration_failed` and returns to the login screen, like the schema migrations):

1. **Row-driven gate**: migration work remains iff a `gcal_sync` row still carries `gcal_event_id` (inspects the rows, not the calendar prefs — sync-off with leftover rows is not "done").
2. Verifies the saved calendar (or creates it — also heals a stale `gcal_calendar_id`).
3. Loads the category maps (so rebuilt titles keep their `[Category]` prefixes), then checks every syncable item ID is derivable — fails before touching the calendar.
4. **Wipe phase**: deletes every event in the calendar (paginated `events.list` with `singleEvents=false` + an explicit far-past `timeMin`, batch deletes of 50) — ledger rows and orphans alike — then clears the ledger. All-or-nothing: a failed wipe throws before the ledger is touched.
5. **Recreate phase** (sync on only): full scan per enabled type via the normal `syncTable` path.
6. **Validation**: dirty sets empty, every syncable item has a ledger row — only then sets `gcal_event_id_migration=done`.

A 403 (calendar scope missing/revoked) turns calendar sync off instead of blocking the app forever: clears the ledger, sets `gcal_sync_enabled=false` + `gcal_scope_missing=true`, marks done; the app toasts how to re-enable (which re-requests the scope). Any other failure defers to the next login. Safe to re-run: the 409-on-create path heals partial runs (recreate → 409 → patch + entry).

While a wipe is in flight (`_wipeRunning`), `syncTable` returns early without consuming dirty sets, so events created mid-wipe keep their dirty marks for the next run instead of being orphaned by the ledger clear.

## Sync model

Calendar is a pure projection of the DB. It only updates when the DB updates:

- **No page-load reconciliation**: on page load, trust that the calendar is already synced.
- **No self-healing**: if an event is deleted externally in Google Calendar, it will not be re-created until the source item is next modified in DeLaClaw.
- **Sync at debounce**: mutations are instant in-memory. The Drive adapter debounces writes (~2s). After a successful table flush, the flush hook triggers `syncTable()` which processes only the dirty item IDs.

### Dirty-ID tracking

The Drive adapter extracts the item ID from each non-GET mutation (via builder `.eq('id', ...)` filter or insert body) and calls `markDirty(table, id)`. On flush, `syncTable()` consumes the dirty set and processes only those IDs. If the ID cannot be determined (bulk ops), a `__all__` sentinel forces a full scan for that type.

### Category shortname changes

Category tables (`habit_categories`, `todo_categories`) are separate from item tables. A category write does **not** automatically dirty any items. Only when the category's `shortname` or `name` actually changes does the rename handler (`saveEditCategory` / `saveEditHabitCategory`) call `markCategoryRenamed(catTable)`, which triggers a full scan of the corresponding item type so that all events get their summaries updated. Category inserts, color changes, and sort_order changes have no calendar effect.

## Per-type behaviour

### Habits

| Action | Calendar effect |
|--------|----------------|
| Created with `next_due` | Create event |
| `next_due` updated (done, inline edit, freq change, last-done edit) | Update event date |
| Renamed | Update event summary |
| Moved to another category | Update event summary (category shortname changes) |
| Deleted | Delete event |
| Category shortname changed | Update all events in that category |

### TODOs

| Action | Calendar effect |
|--------|----------------|
| Created with `due_date` or `snooze_until` | Create event |
| `due_date` or `snooze_until` updated | Update event date (`due_date` takes priority) |
| Renamed | Update event summary |
| Marked done | Delete event |
| Un-completed (done → not done) with a date | Re-create event |
| Snoozed | Update event date (only if no `due_date`) |
| Moved to another category | Update event summary |
| Deleted | Delete event |
| Category shortname changed | Update all events in that category |

**Date priority**: when a TODO has both `due_date` and `snooze_until` (the TODO column; `snoozed_until` is the habit column), `due_date` prevails — a snoozed TODO's mirrored event stays on its due date, matching the calendar chip. Only a TODO with no due date mirrors at its snooze date. An actively snoozed habit, by contrast, produces no event at all (`habitToEvent` returns null; it returns on the wake date at the stored `next_due`). Done TODOs, drafts/finished/free-text habits (null `next_due`) and undated items are ineligible by construction.

### Birthdays

| Action | Calendar effect |
|--------|----------------|
| Created with a date | Create yearly recurring event |
| Date changed | Update event date |
| Renamed | Update event summary |
| Deleted | Delete event |

### Events

| Action | Calendar effect |
|--------|----------------|
| Created (timed or full-day) | Create event in its own shape |
| Retimed / reshaped / renamed / note edited | Update event |
| Attachment-only change | No calendar work |
| Deleted | Delete event |

Shared TODOs/habits/events resolve through `resolveSharedRow` before any of this: a pointer whose sharing data is not loaded yet is **deferred** (skipped, its event never orphan-deleted); a pointer whose remote item is gone is ineligible, so its event is deleted. Remote edits reach the mirror via the per-type calendar fingerprints in todos.js / habits.js / events.js (`shared*CalFingerprint`), which diff only the fields the mirror reads and dirty the pointer.

## Type toggles

Each type (habits, TODOs, birthdays, events) has an independent toggle in settings (`gcal_sync_habits`, `gcal_sync_todos`, `gcal_sync_birthdays`, `gcal_sync_events`). Defaults: all `true` (absent key reads on).

- **Disabling a type**: deletes all existing calendar events for that type (entry-based) and removes their `gcal_sync` entries. Failed deletes keep their entries and requeue the IDs so a later run retries. Future mutations of that type do not trigger calendar work. Cross-device.
- **Re-enabling a type**: runs a full push of all items of that type.
- **Known gap (verified in code, not a design rule):** the type→table maps in `pushType` and `deleteTypeEvents` list only habit/todo/birthday. Toggling events off still deletes their mirrored events and clears successful ledger entries (the delete is item-type driven), but failed deletes are not requeued; toggling events back on pushes nothing immediately — events return at the next startup ledger reconciliation or on their next mutation. Fixing the maps closes it; do not contract around it.

## Resynchronize

The Resynchronize button (settings, shown while sync is active) is strictly equivalent to toggling sync off then on: wipe the calendar → clear the ledger → verify/create the calendar → full-push all types. Toggles are greyed out while it runs.

## Startup ledger reconciliation

Once at startup — after the tables load, before the sharing poll starts — `reconcileLedger()` diffs every syncable item (dated TODOs, habits, birthdays, events) against its `gcal_sync` entries. Items with no entry (event created but the entry write/upload was lost, or the sync never ran for them) are marked dirty and synced: the normal targeted path creates the event, or 409-adopts it when the event already exists. Purely local unless something is actually missing. Entries without items (the reverse direction) are left to Resynchronize, which deletes their orphaned events. An out-of-band event deletion in Google Calendar keeps its ledger entry, so it is never resurrected by this check.

## Batch API

Calendar operations are sent to Google's Calendar batch endpoint (`multipart/mixed`). Requests are split into chunks of at most **50 operations** (Google's limit).

## Error handling

Failed operations (network error, 429, 5xx) go back into the per-table dirty set and are retried on a later `syncTable` run — a failed op is never silently dropped. Other 4xx are not retried. Update on a 404 keeps the entry without resurrecting the event. Per-type deletion (`deleteTypeEvents`) requeues failed IDs the same way; entries are only cleared for events actually deleted (2xx/404/410).

Calendar-wide wipes (migration, toggle-off, resync) are all-or-nothing: any event surviving the batch delete throws before the ledger is cleared, so the ledger always describes the calendar.

`_wipeRunning` only stops syncs that have not started yet; a sync already awaiting a Google response is not recalled (a same-session race: e.g. toggling sync off while a create is in flight can leave one event behind). Deliberately accepted as-is (Sep 2026): the race window is a single API round-trip on an interactive action, and a global calendar lock was judged not worth the complexity. Cross-device races are outside any in-memory guard by design; deterministic IDs make concurrent writes converge.

## Settings storage

All calendar settings live in the shared `settings` key-value table (persisted through the Drive backend):

- `gcal_sync_enabled` — master toggle
- `gcal_calendar_id` — the DeLaClaw calendar's Google ID
- `gcal_sync_habits` — type toggle
- `gcal_sync_todos` — type toggle
- `gcal_sync_birthdays` — type toggle
- `gcal_sync_events` — type toggle
- `gcal_scope_missing` — transient marker set by the migration gate when the calendar scope is missing (consumed at startup with a toast, then deleted)
- `gcal_event_id_migration` — `done` once the deterministic-ID migration completed

## Privacy masking (v2.32.305)

- Sync doesn't read the `privacy` flag at all. Masking is on-screen only, so hidden events, TODOs, habits and birthdays mirror under their real titles, and the shared-item calendar fingerprints don't include the flag, so toggling it changes nothing about what the mirror holds. If that ever changes, it's a product decision with its own migration of already-synced titles, not a renderer tweak.
