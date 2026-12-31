# Habits — Feature Contract

## Purpose
Recurring habits with completions, draft workflow, categories with cross-category drag, inline editing, frequency picker, and structured + free-text `frequency_rule`.

User jobs:
- create habit with structured rule (e.g. `every_N_days:1`, `every_N_weeks:1:Mon,Fri`) or free-text ("every other weekend")
- save as draft (no due date) → promote to active later
- mark DONE today → creates `habit_completions` row
- see due-today in Welcome / Today
- view history, edit completions, edit last-done date
- manage categories: create, rename, recolor, reorder, delete
- drag habits between categories
- search by name

## Entry & Ownership
- Entry, tables, dependencies, dependents, guards: `.agents/CODEMAP.json` (`features[habits]`). A `frequency_rule` change reaches every dependent there — Welcome and Calendar included.

## UI / UX
- **Reused components:** `.page-empty-state`, `.modal`, `.project-card`, `.view-tab`, `.category-nav-btn`, bucket layout, toast
- **Header contrast:** category-coloured habit modals set `--cat-on-color` from the category colour beside `--cat-color`
- **Empty state:** shared `.page-empty-state` with Lucide icon + CTA
- **No habit calendar/heatmap view:** occurrences surface on the Calendar tab; completion history is the history modal's list.
- **Frequency picker:** rich structured-rule builder (`buildFrequencyPicker` / `readFrequencyPicker` / `prefillFrequencyPicker`) with type selectors, day pickers, interval inputs — used in add, edit, and inline edit
- **Inline edit:** `inlineEditText` for habit names with frequency picker integration in inline mode
- **Category nav:** reorderable via long-press drag (`initNavBtnReorder`), category `sort_order` persisted (habits themselves have no `sort_order`)
- **Cross-category drag:** `initItemDragDrop` with `crossOnly: true` — habits can be dragged between categories but not reordered within a category
- **Search:** text filter by name, category name and attachment names across all categories
- **Touch row actions (v2.32.146):** on touch-first devices (`html.touch`, set at boot from `isTouchDevice()`), a row shows Done + Edit plus a kebab menu holding attach/snooze/history/share/copy-link/copy-content/delete (see todos.md for the shared mechanism in `item-utils.js`). Welcome focus rows use the `welcome-*` variants (`welcome-mark-habit-done` + `edit-habit-inline`). Desktop unchanged.
- **Header actions:** sections keep add-category + edit and buckets share-all + edit, with extras behind the shared kebab in todos.md; hover/focus on desktop and visible controls on touch.

## Interaction Guards
- **Refresh gate:** `refreshHabits` is `js/refresh-cooldown.js` over `loadHabits`, never a local timestamp — a request inside the 500ms cooldown or behind a run in flight is delayed into exactly one trailing refresh (fixed end, later requests join it), a trailing or external one (poll, realtime, stale-tab) waits out an interaction (edit, drag, picker, unsnapshotted typed text) and replays coalesced, forced reads now and absorbs it, and a load that read nothing (`false`) starts no cooldown. Skipping lost the change that prompted the request. AGENTS 1.2 carries the class rule
- **Pending set:** module-level `_pendingHabitDones` in `js/habits.js` (not on `window`)
  - allow concurrent DONE on different habits
  - block same habit double DONE → prevents duplicate `habit_completions`
  - delegation only: `data-action` + `data-habit-id`/`data-id`; no inline `onclick` anywhere. `markHabitDone` re-checks the set, and `markHabitDoneNow` disables every matching Done button across views until settlement
- **Modal saves:** `guard()` wrapper (disabled + saving)

## Security
- **XSS:** see CODEMAP for current esc_count — wrap `name`, `frequency_rule`, `note` in `esc()`
- `renderMd()` for notes already escapes internally
- URL handling not needed, but links use safe allowlist if added

## i18n
- **Prefix:** `habits.` — see CODEMAP for current key count (EN/FR/ES)
- `frequency_rule` parsed client-side; display uses `t()` keys

## Business Invariants — Critical

### Frequency Rules
- `isStructuredRule()` in `js/frequency-rule.js` is **SINGLE SOURCE OF TRUTH** (`STRUCTURED_PREFIXES`: `every_N_days:`, `every_N_weeks:`, `every_N_months:`, `yearly:` — the consolidated forms only). `js/habits.js` imports and re-exports it; Node contexts (tests, import validator) use the pure module directly. Legacy `daily` / `weekly:` / `monthly:` / `monthly_weekday:` are NOT structured as stored: `normalizeFrequencyRule()` rewrites them to the consolidated forms at load, import, picker prefill and calendar expansion, and every structured test must run on a normalized rule
- `computeNextDue()` (also `js/frequency-rule.js`) deterministic client-side for structured rules — must not be duplicated elsewhere
- For free-text / custom rules (`isStructuredRule()==false`), `updateHabitNextDue()` sets `next_due = null`: the due date is not client-deterministic and no in-app resolver fills it in (code comments naming an external heartbeat describe no shipped mechanism)
- Bug history: duplicated prefix list once computed a weekly-Friday rule as lastDone+5 days (confused day index with offset) → produced Wednesday. Fixed by the single source `isStructuredRule()`, now in `js/frequency-rule.js`.

### Initial Next-Due (No Completions)
- **Pure interval rules** (`every_N_days`, `every_N_weeks` without specific days): `next_due = today` — habit starts immediately
- **Anchored rules** (weekly on specific days, monthly on a date/weekday, yearly): `next_due` = next valid occurrence on or after today — e.g. "first Monday of each month" created on a Sunday schedules the next first Monday, not today
- The interval never applies to the **first** occurrence: with no completion there is no anchor, so when the current week's/month's occurrence has already passed, the first due is the *next* period's occurrence (advance one period), never N periods on — in all three interval branches (`every_N_weeks` N>1, `every_N_months` day-of-month and weekday modes; v2.32.205)
- Implementation: anchored rules use yesterday as the base date so the existing "next after base" logic naturally includes today as a candidate

### Early Completion & Next-Due
- **`updateHabitNextDue` two-mode behavior:**
  - **Completion path** (`earlyGuard: true`, default): if the computed next-due ≤ current due date, recompute from the current due date — early-completion guard (e.g. `every_N_weeks:1:Fri` done on Wednesday → next Friday, not same Friday)
  - **No success-path re-render on shared chains**: the optimistic refresh already shows the published values (`_pendingSharedNextDue` makes `refreshHabits` trust the local recompute), so a second full re-render when the background chain settles would tear down in-flight inline edits and drags. Success handlers only release the pending id; failure handlers still re-render to roll the optimistic staging back.
- **Immediate next_due on all shared mutation paths**: `_pendingSharedNextDue` (from `js/pending-next-due.js`) tracks shared habits with a next_due publish in flight; while present, `refreshHabits` trusts the locally recomputed value over (stale) shared storage, so the new due date renders immediately — not only once the debounced uploads land. All six chains (Done, inline last-done, edit modal, inline frequency edit, completion delete, completion date edit) register the id BEFORE the local recompute and release it on settlement; the whole pre-upload section (recompute AND actor lookup) is under the cleanup guarantee so the marker is never stranded. Reference-counted per habit id: overlapping mutations on the same habit cannot release each other's marker. The Done/inline-last-done/modal paths recompute from a `previewLastDoneLatest` preview of the staging result (pure mirror of `planLastDoneEdit`, handles the clear-date case) so the optimistic refresh shows the right date. The recomputed next_due is folded into the same staged shared mutation as the completion/content change (one debounced upload, not two): Done via `addSharedHabitCompletion`'s `next_due` opt, last-done via `setSharedHabitLastDone`'s `next_due` opt, inline freq via `sharedUpdates`, delete/date-edit via the combined `updateSharedHabit`, edit modal via a single `updateSharedHabit` carrying name/frequency/completions/next_due (completions computed by `computeSharedLastDoneCompletions`).
- **No stale closure on the next_due publish**: ALL six background chains (Done, inline last-done, edit modal, inline frequency edit, completion delete, completion date edit) must publish `updateHabitNextDue`'s return value, never `habit.next_due` — the captured `habit` object goes stale when a refresh replaces `state.allHabits` mid-chain or races an edit session, which would publish the pre-edit due date.
- **Share stamps next_due from the LATEST completion**: `state.allHabitCompletions` is newest-first, so its last element is a habit's OLDEST completion. `shareExistingHabit` and `bulkShareHabitCategory` re-sort the copied completions oldest-first (`sortHabitCompletionList` — the order shared lists are stored in) and anchor the shared copy's next_due on `latestHabitCompletion`. (Bug v2.32.224 and earlier: both took the last element of the newest-first list, stamping the shared copy one period past the habit's first-ever completion.)
- **One-directional heal of a provably stale shared next_due**: every publish sets at least `computeNextDue(rule, latest completion)` — the early-completion guard only steps further forward — so on refresh, a stored shared value behind that recompute is provably stale and `refreshHabits` republishes the recompute (`healedSharedNextDue`) and renders it immediately. A stored value at or ahead of the recompute is never touched; finished habits, free-text rules, a missing stored date and recomputes that would finish the habit are left alone; a publish already in flight (`_pendingSharedNextDue`) wins as-is.
- **Pointer cleanup needs two strikes**: `syncSharedHabits` only deletes a local pointer after the shared item misses two consecutive syncs (`_syncMissStrikes`); a single empty read (transient skew around a flush) must never wipe pointers.
- **Manual edit path** (`earlyGuard: false`): `next_due` is honestly recomputed from the asserted last-done date — no `min()`, no early-completion skip. A backdate can move it earlier (even overdue); asserting a recent completion moves it forward. No double-advance: edits rewrite the latest completion, never append one. Used when editing last-done or changing frequency
- **A completion covers its own period** (inside `computeNextDue`): for `every_N_months`, the completion's month (fixed Oct 2026); for `every_N_weeks` with N > 1 and set days, the completion's whole ISO week — every rule day in it, not just the ones after the completion (v2.32.204, Antoine's call). The next due is a full interval on: "every 12 weeks on Fri" done Wed Dec 2, 2026 is due Fri Feb 26, 2027, never that week's Friday. With no completions there is no period to cover — the first occurrence on or after today stands. N = 1 weekly is exempt: its same-week next matching day is the interval.
- **No today-clamp in `computeNextDue`**: the computed date may be in the past — a habit neglected for more than one period is overdue, and the overdue badge/filter/counts exist for exactly that. (The old clamp made the overdue state unreachable.)
- **`next_due` is a local calendar date, never a UTC instant**: stored as `YYYY-MM-DD` in the device's local timezone. A date-only string must never be parsed with `new Date()` (UTC midnight = the previous local day west of UTC) — readers use `parseLocalDate()` (`js/calendar-pure.js`), and sorting/comparison uses the plain string. `computeNextDue()` accepts both a full timestamp (marking done; converted to its local day) and a date-only string (stored `next_due`, picked last-done date, Calendar expansion cursor) through the same helper. Date-picked completions are stamped via `habitDateInputToIso()` (local noon). Bug history: west of UTC a daily habit still showed "due today" after being marked done, and Calendar expansion stalled after the first occurrence.
- **Completion delete/edit recomputation:** deleting or editing a completion recomputes `next_due` from the habit's frequency rule and the new latest remaining completion (`earlyGuard: false`). Never blindly clears to null — always passes the real rule and latest date through `updateHabitNextDue`

### Draft Habits
- `is_draft` field: draft habits have no `next_due`, skip due computation, show a distinct "draft" status badge
- "Save as draft" toggle in add modal
- `promoteHabit()` converts draft → active (sets `is_draft = false`), then `next_due` is computed normally
- Drafts are excluded from calendar view and Welcome aggregation

### End Date & Finished Habits
- Optional `end_date` (local `YYYY-MM-DD`, same convention as `next_due`): the last day an occurrence may be due. An occurrence exactly ON the end date is still due; only a recomputed next due **strictly after** it finishes the habit (`habitFinishedFor()` — pure string comparison)
- Finishing is a **state, not a deletion**: `is_finished` set, `next_due` cleared, completion history kept, "Finished" badge instead of the due label, no Done button; manual delete unchanged. Finished habits stay in their category (and sink to the bottom via the null `next_due` sort)
- **Smooth rank change (v2.32.184):** marking a habit done FLIP-animates the rows to their new ranks (`snapshotRows` / `animateRowsFromSnapshot` in item-utils.js, 250ms) — the refresh rebuilds the grid, so a CSS transition alone cannot move them. Only rows whose old and new spots are both on screen animate; a row whose new rank is below the fold just appears there. The Welcome Done button funnels through the same `markHabitDone`, but the Habits grid is hidden while Welcome is showing, so nothing animates there — and the welcome row itself leaves the focus list rather than changing rank.
- **Scroll-edge shadows (v2.32.185):** same helper as lists — see the lists contract; the habit category lists (`.todo-cat-list`) carry the top/bottom inset shadow while there is more content in that direction.
- Enforced **only** in `updateHabitNextDue()` (the single recompute choke point): completion, creation, last-done/frequency/end-date edits all finish — and revive — through it. Extending or clearing the end date revives the habit with an honestly recomputed `next_due`. Callers changing the end date in the same save pass it as the `endDate` option; shared chains publish the outcome via the `out` option (`out.isFinished`), never from a captured habit object
- The end date is editable in the add modal, the edit modal, and the inline editor (a date row alongside frequency/category; clearing the input removes it). Inline saves recompute whenever frequency or end date changes — personal habits included (the v2.10.49–66 shared-immediacy refactor had narrowed the inline recompute to shared only, silently dropping it for personal frequency edits; restored with the end-date wiring)
- Backup save/load carry the fields by construction: export is whole-row (`select('*')`), restore inserts rows wholesale (only `owner_id` stripped), and pre-feature backups get the fields defaulted by migration 2.18.0 on reseed
- A habit whose final occurrence is never marked done stays overdue past its end date — finishing is triggered by recompute, not by the calendar
- Free-text rules never auto-finish: their `next_due` is null and not client-deterministic, so the recompute preserves their previous finished state
- Shared habits: `end_date` / `is_finished` are shared-canonical fields on the shared item, exactly like `frequency_rule` — all six mutation chains publish them in the same staged mutation as `next_due`, pointers mirror them from shared storage, and share/unshare/copy carry them across
- Finished habits are excluded wherever drafts are (Welcome, Calendar, counts); since their `next_due` is null, due counts and calendar-sync exclude them by construction. Calendar expansion additionally caps occurrences at `end_date` for still-active habits (`expandHabitOccurrences`)

### Last-Done Editing
- **`planLastDoneEdit` pure helper:** shared decision logic for editing last-done date. Both `setLocalHabitLastDone` (DB operations) and `setSharedHabitLastDone` (shared storage array) delegate to it. Returns `{ kept, toDelete, updateId, needsInsert }`
- **Last-done relative labels use local calendar days:** yesterday evening reads "yesterday" shortly after midnight; elapsed 24-hour periods never define today. Future stamps clamp to today.
- **Last-done edit deletes future completions:** setting last-done to date X removes all completions after X and ensures one exists on X. The "last done" display always reflects the latest remaining completion

### Categories
- Category CRUD: create (with name, shortname, color), edit (rename, recolor), delete
- **Category FK**: `category_id` FK → `habit_categories(id)`, CASCADE in the Local schema only, as a backstop. Deleting a category deletes all its habits + completions explicitly, item by item; shared-item deletion propagates to the group in the background from that pass
- **Explicit item deletion before category delete**: items are deleted individually before the category row so that calendar dirty tracking (`markDirty`) fires for each item. Drive/Demo have no FK enforcement, so CASCADE alone would not trigger per-item sync
- Protected default row (`name=''`, `is_protected=1`) cannot be deleted
- Category nav order persisted via `sort_order`, reorderable by long-press drag

### Attachments (v2.32.193)
- Same mechanism as list items — see the lists contract for the upload/record/delete model. The generic helpers and queue live in `js/attachments.js`; `habits.js` wires a `habitAttachments` queue instance and `saveHabitAttachments`.
- The paperclip sits in `.habit-actions`, rendered only when Drive can upload (`canAttach = typeof state.driveAdapter?.uploadAttachment === 'function'`). On touch, Attach is NOT a primary — Done + Edit stay the primaries and Attach falls into the kebab automatically (`splitRowActions` caps primaries at 2).
- Records live in the `habits.attachments` TEXT column (migration 2.32.193, both backends; JSON string, same shape as `list_items.attachments` since 2.32.122). In-memory `habit.attachments` is always the parsed, validated array.
- Shared habits carry the records **top-level** on the shared habit object (`sh.attachments`, not `payload.attachments`) — the load enrichment reads them from there, and shared writes go through `state.sharing.updateSharedHabit(groupId, sharedId, { attachments })`. The join-backfill sweep reads both shapes (`ownAttachmentFileIds` checks `payload?.attachments ?? attachments`) and scans lists, todos and habits.
- Attachments live on the habit itself, never on its completions: deleting a habit trashes only the deleter's own files and leaves the completions path untouched. Category and section-subtree deletes trash the deleted habits' own files with the batch reference check.
- Sharing an existing habit or bulk-sharing a category sets `attachments` on the shared habit object and grants each file reader to the group first (`shareAttachmentsWithGroup`) — a grant failure aborts the share (single) or skips the item (bulk), and any grants already issued are rolled back on a later failure. The final toast counts the skipped items in its total (shared N of M, v2.32.198) — an all-skipped run still gets a toast instead of silence. Unsharing revokes the group's access to the unsharer's own files only (`revokeFileWithGroup`); unshare, copy-to-personal and leaving/deleting a group with keep-copies (`_convertGroupItemsToPersonal`, v2.32.195) all carry the records into the personal row.
- Search matches attachment names. Welcome focus rows show read-only chips and no paperclip. Attach is not tab-only: the calendar day row carries the same cluster paperclip (pending chips cancel/retry there; removal via the day row's inline-edit attachments box) — see calendar.md parity. The Habits card remains the only surface with removable saved chips outside an editor.


## Sharing
- Sharing via the Drive adapter (shared folder JSON, type=habits)
- `syncSharedHabits()` reconciles local pointers against the group habits (two-strike cleanup above); completions are the embedded array on the shared habit, read at enrichment — there is no per-completion merge
- Shared habit IDs are canonical: the shared record id is the value stored in every local pointer's `shared_id`
- `creator_category` is origin metadata only. Local category placement remains personal and must not rewrite `creator_category`
- Leaving/deleting a group with keep-copies: completions are re-inserted locally from the shared habit's embedded array (they were deleted locally at share time), attachment records kept as-is
- Share buttons shown whenever sharing is enabled/initialized, even if no group exists yet

## Cross-Feature Edges
- Welcome aggregates due habits via `state.allHabits` + `allHabitCompletions`; drafts excluded
- `frequency_rule` change → verify `welcome.js` rendering
- Habit mark-done, delete, and history are also exposed from Welcome — must behave identically
- **Calendar sync**: category rename/shortname change calls `markCategoryRenamed('habit_categories')` → full calendar resync of all habit events in that type

## Risks / Gotchas
- Double DONE → duplicate completion row → must guard with pendingSet
- Free-text rules (e.g. "every other weekend") are not deterministic in client — `next_due` stays null; nothing parses them into an interval
- Changing `STRUCTURED_PREFIXES` → update only in `js/frequency-rule.js`, single source
- Cross-category drag updates `category_id` + the cached `category` name only. Habits have no `sort_order`: within a bucket they order by the chosen sort (due / name / last-done), so there is nothing to re-number and no within-category reorder to persist

## Test Hooks
- `bun tests/tests.js`: esc usage, pendingSet existence, CODEMAP freshness
- Manual: create a weekly-Friday habit, mark done Wed (early-done confirm), verify next_due = the Friday after the imminent one (early-completion guard), not Wed+5
- Manual: create habit `every_N_months:1:first:Mon` with no last-done, verify next_due = next first Monday (not today)
- Manual: create habit `every_N_days:3` with no last-done, verify next_due = today
- Manual: edit a weekly-Friday habit's last-done to Monday → next_due is recomputed honestly from Monday (`earlyGuard: false`, no `min()`): that week's Friday, even if the stored date was later
- Manual: change frequency from weekly-Friday to daily → next_due = last-done + 1 day, past or not (no min, no today-clamp)
- Manual: save habit as draft, verify no next_due, promote, verify next_due computed
- Manual: drag habit between categories, verify `category_id` updated and the row re-sorts by the active sort, nothing renumbered
- Manual: reorder category nav buttons, reload, verify order persists

## References
- `CODEMAP.json:features[habits]`
- Entry: `js/habits.js`

## Snooze (v2.19.0)

- A habit can be snoozed until a local date (`snoozed_until`, YYYY-MM-DD, same convention as `next_due`/`end_date`). It is snoozed strictly before that date and wakes ON it (`isHabitSnoozed()` in `js/calendar-pure.js`). Date-based only — no indefinite pause.
- Presets are tomorrow / this week-end / 1 week / 2 weeks / 1 month + a custom future date; "This week-end" snoozes to the coming Saturday (`nextSaturdayStr` in `js/calendar-pure.js`: strictly after today, so on a Saturday it is next Saturday).
- Snoozing NEVER touches `frequency_rule`, last done, completions, or `next_due`: **defer, not skip** (owner's call). A due date that passes during the window is simply overdue on return; the user marks it done or edits last-done to advance. By construction the snooze cannot interact with the end-date finish rule — do not add skip/advance logic.
- While actively snoozed the habit is excluded from every due surface, exactly like drafts/finished: Habits page due filters (`habitDueStatus()` returns `'snoozed'`), Welcome due list and mini-calendar, the footer overdue count, Calendar page occurrences inside the window (occurrences on/after the wake date show), and Google Calendar sync (eligibility gates exclude it, so any existing event is removed by the normal orphan/targeted delete paths). The card stays in its category with a "Snoozed until …" line, no Done button, and an unsnooze (moon-off) button; changing the date means unsnooze first, then re-snooze (same rule as TODOs).
- Shared habits: snooze is **group-wide**, like TODO snooze — the value lives on the shared item, `applyHabitSnooze()` publishes it via `updateSharedHabit`, and `refreshHabits` mirrors it onto pointers with its own row-sync comparison (independent of the next_due publish guard). Share/copy/unshare/bulk-share carry it across.

## Automatic Habits (v2.20.0)

- `is_auto` on the habit (shared-canonical, like `end_date`); `is_auto` / `auto: 1` marks roll-generated completions (local column / shared object field). Auto completions are unattributed (`completed_by` empty) and read-only in history — the roll re-validates from the schedule, so editing one is meaningless.
- Predicate `isAutoHabit()`: flag set + not a draft + structured rule. Free-text rules can never be automatic in effect.
- The roll runs inside `refreshHabits` (`rollAutoHabits`, re-entrancy-guarded): for each automatic, unfinished, not-actively-snoozed habit, `planAutoRoll` (pure, `calendar-pure.js`) steps the stored `next_due` with the same `computeNextDue` the Calendar expansion uses — one auto completion per occurrence strictly before today; today's occurrence is NOT pre-validated. The end-date finish rule applies to the stepped next occurrence; occurrences past `end_date` are never recorded.
- No Done and no snooze buttons for automatic habits (an already-set snooze still defers the roll; it catches up on wake). Excluded from the Welcome due list; shown on the Calendar (day panel shows the Auto badge instead of Done) and synced to Google Calendar via `next_due` as usual.

## Nested Sections (v2.23.0)

- Same mechanism as TODOs, on `habit_categories` (see the TODOs contract): `kind`/`parent_id`, tree logic only in `js/sections-pure.js`, names unique per parent, per-group `sort_order`, path typing creates/converts (items move to a `*` bucket on conversion).
- `populateHabitCategorySelect` and every other item-facing picker list buckets only, in tree order, labelled by full path — a habit can never be assigned to a section.
- Bucket headers carry a copy-link button (`habitcat` deep link, same as the section header) — shown unconditionally; the link resolves via `#habitsView [data-node-id]`
- Section rename/move never calls `markCategoryRenamed('habit_categories')`; bucket labels are the only ones that appear in Google Calendar titles.
- **Renames are checked writes (2.32.39):** the category update error is checked before reload, calendar resync, modal close or success toast — a failed rename reports failure with the modal left open (same rule as `saveEditList`, and as the deck rename in flashcards).
- Section delete: move children up or delete subtree (explicit per-habit deletion so calendar dirty tracking fires, sharing cleanup per bucket, as category delete).

## Privacy masking (v2.32.305)

- Chains come only from `habitPrivacyChain` / `habitNodePrivacyChain` over `js/privacy-pure.js`; Welcome, Calendar asks the same rules rather than re-deriving them. The flag lives on the personal row, so a shared habit's pointer carries it and the group habit never does.
- Masked content never reaches the DOM — name, attachment chips, group name, completion notes in history, tooltips, labels. A structured frequency is schedule and stays; a free-text one is the user's own words and masks with the name (`habitFrequencyHtml`). Due and last-done dates, draft state, status and counts stay.
- Search and sort use the masked verdict, not the name: a masked habit answers nothing about itself, a masked bucket's name matches nothing, and name sort keys on `PRIVACY_MASK` so alphabetical position can't leak where the name sits. A visible bucket name still brings masked habits along as placeholders.
- Protected rows get no privacy setting (Local triggers, backup restore); their habits still do. Path labels mask per segment, and batch import doesn't offer a bucket with a masked path segment.
- Identity changes carry `normalizePrivacy(habit.privacy)` onto the new personal row. Edit and history follow the same rule as TODOs: editing reveals that one habit for the session, history of a masked habit shows dates without name or notes.
