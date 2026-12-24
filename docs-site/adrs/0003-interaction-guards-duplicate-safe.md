# ADR 0003: Interaction guards for duplicate-safe UI actions

Date: 2026-07-20
Status: Accepted

## Context

DeLaClaw mutates data in place (toggle TODO DONE, mark habit DONE, approve task, save modals). Users sometimes click the same action multiple times. Because network operations (offline-cache + Drive) can be slow, the same action may execute multiple times before the first promise settles.

Observed bugs before guards: duplicate tasks, double-toggle creating two completions, modal save inserting twice.

## Decision

All mutating UI actions MUST be guarded against duplicate invocation until the associated asynchronous operation settles (success or failure).

Implementation:

- Modal saves use `guard()` in `js/main.js`, which:
  - returns immediately if already pending;
  - sets `disabled`, `saving` / `is-pending`, and `aria-busy`;
  - clears the pending state in `finally`.
- List actions use per-ID pending `Set`s (`window._pendingHabitDones`, `_pendingTodoToggles`, `_pendingTaskStatus`):
  - different IDs may execute concurrently;
  - repeated actions for the same ID are ignored;
  - pattern: `onclick="fn(id,this)"` + `data-*-id` attribute for queryability.
- Delete confirmation (`executeDeleteConfirm`) uses the same guard pattern and `textContent` (safe).

Enforced from v1.346, verified by `tests/tests.js` which checks for guard usage and pendingSet existence.

## Consequences

- Positive: no duplicate inserts/toggles, no UI jitter, accessible (`aria-busy`), concurrent different IDs still allowed
- Negative: every new mutating action must implement the guard pattern; automated tests enforce this requirement
- Neutral: adds ~3 lines per action but prevents whole class of race conditions

## Alternatives considered

- Debounce/throttle — rejected: hides race, does not prevent second insert if first is slow
- Disable whole UI — rejected: blocks concurrent different IDs, poor UX
- Rely on DB unique constraints — rejected: not all tables have natural uniqueness, UX still flashes duplicate

## Amendment (2026-12-24)

The rule stands and has spread well past the three sets named above; the wiring described here is gone.

- **No inline handlers.** `onclick="fn(id,this)"` no longer exists anywhere in `js/` or `index.html` — CSP dropped `unsafe-inline` from `script-src`, and `js/delegation.js` owns click, change, input and keydown through four document-level listeners. Elements declare `data-action` plus `data-*-id`, which is the half of the original pattern that survived and the reason it could.
- **`_pendingTaskStatus` went with tasks.** Projects and tasks were migrated into Lists and emptied. `_pendingHabitDones` and `_pendingTodoToggles` remain, joined by per-ID sets and in-flight flags wherever a mutation can be re-entered — bulk sharing, attachment queues, PAO rating writes, text-revision submits, draft and card actions. CODEMAP's `guards` field is the current inventory; this ADR should not be read as one.
- **Delete confirmation** is `showConfirmAction` / `executeConfirmAction` in `js/utils.js`, not `executeDeleteConfirm`, and a keep-open confirmation locks itself — spinner, Cancel hidden, backdrop and Escape blocked — until the callback settles.
