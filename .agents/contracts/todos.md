# Todos — Feature Contract

## Purpose
Quick standalone tasks with priority, due date, snooze, cross-category drag, category CRUD, sharing, and search.

User jobs:
- add a TODO fast with optional priority via quick-add picker → triage into category
- mark DONE / undo without duplicating
- drag TODOs between categories
- reorder category nav buttons
- filter by pending / done / snoozed
- find via search
- snooze with presets or custom date, unsnooze to re-snooze
- share/unshare TODOs, bulk-share a category, copy shared to personal
- manage categories (create, edit name/shortname/color, delete)
- see focus TODOs in Welcome / Today

## Entry & Ownership
- **Entry:** `js/todos.js`
- **State:** see `CODEMAP.json:features[todos]` for current loc, esc_count, i18n_count, state, guards


## UI / UX
- **Reused components:** `.page-empty-state`, `.modal`, `.btn`, `.project-card`, `.category-nav-btn`, `.empty-state`, toast
- **Search:** `filterTodos` / `todoSearchQuery` — filters across TODO text, category name and attachment names; clear via CSS `:not(:placeholder-shown)`
- **Filter tabs:** `setTodoFilter` with 3 modes: `pending` (active, not snoozed), `done`, `snoozed`
- **Category nav:** reorderable via long-press drag (`initNavBtnReorder`), `sort_order` persisted; displays shortname or name with `--cat-color`
- **Cross-category drag:** `initItemDragDrop` with `crossContainerSelector` — TODOs draggable between categories, updates `category_id` FK and re-numbers `sort_order`
- **Scroll-edge shadows (v2.32.185):** same helper as lists — see the lists contract; the TODO category lists carry the top/bottom inset shadow while there is more content in that direction.
- **Inline edit:** text + deadline (date, optional time) + category; a TODO has no note and no url column (a `note` key still rides in shared payloads, always empty — leftover, never read). Links are markdown inside the text, rendered by `renderMd` with its allowlist
- **Done section:** `toggleDoneTodos` shows/hides completed items per category; `deleteAllDoneTodos` bulk-deletes done items in a category
- **Touch row actions (v2.32.146):** on touch-first devices (`html.touch`, set at boot from `isTouchDevice()`), a row shows Done + Edit plus a kebab menu holding attach/snooze/share/copy-link/copy-content/delete. On touch-first devices, row actions must stay comfortable for touch manipulation, which may require different sizes and gaps from desktop. The menu rows are clones of the row's own buttons, so they fire the same `data-action` via delegation; the menu closes on outside tap, Escape, or scroll. **Kebab menu keyboard support (v2.32.169):** the kebab carries `aria-haspopup="menu"`, `aria-expanded` and `aria-controls` (the shared menu's id is `rowActionsMenu`, matching the groups add-menu convention); each clone carries `role="menuitem"` with roving tabindex (first item tabbable); opening the menu moves focus to its first item; Up/Down (wrap) and Home/End move focus between items; Escape, Tab, and choosing an item close the menu and return focus to the kebab (outside taps and scroll close without stealing focus). Mechanism lives in `item-utils.js` (`TOUCH_PRIMARY_ACTIONS` / `splitRowActions` / `compactRowActionsForTouch`, run inside `initItemHoverDelay`'s touch branch). Welcome focus rows use the `welcome-*` variants (Done + Edit). Desktop unchanged.
- **Header actions:** two management actions stay in the header and extras sit behind the shared kebab (`overflowActionsHtml` in `item-utils.js`, priority order): sections add-category + edit, buckets share-all + edit (copy link takes a missing slot), with copy-link/delete normally in the menu. Management clusters reveal on hover/focus with a mouse and stay visible on touch-first devices; menu clones keep the original `data-action`/ids, and a share popover chosen from a menu anchors to the visible kebab.

## Interaction Guards
- **Refresh gate:** `refreshTodos` is `js/refresh-cooldown.js` over `loadTodos`, never a local timestamp — a request inside the 500ms cooldown or behind a run in flight is delayed into exactly one trailing refresh (fixed end, later requests join it), a trailing or external one (poll, realtime, stale-tab) waits out an interaction (edit, drag, picker, unsnapshotted typed text) and replays coalesced, forced reads now and absorbs it, and a load that read nothing (`false`) starts no cooldown. Skipping lost the change that prompted the request. AGENTS 1.2 carries the class rule
- **Pending set:** `_pendingTodoToggles = Set<todoId>` for done/undone toggle
  - concurrent toggles on different IDs allowed, same ID blocked
  - pattern: `if (_pending.has(id)) return; _pending.add(id); try { ... } finally { _pending.delete(id); }`
- **Sharing pending set:** `_pendingShare = Set<key>` for share/unshare operations
- **Modal saves:** wrapped in `guard()` from `js/main.js`
- **Button contract:** `data-action` routed via `delegation.js` + `data-todo-id` for queryability

## Security
- **XSS:** `text` via `renderMd` (escapes first) or `esc()`; attachment names `esc()`
- `renderMd()` already escapes internally — don't double-wrap
- `showDeleteConfirm` uses `.textContent` (safe)
- **URLs:** only as markdown links in the text; `renderMd`'s allowlist decides, never raw `innerHTML`

## i18n
- **Prefix:** `todos.` — see CODEMAP for current key count (EN/FR/ES)
- No hardcoded UI text in JS
- Modals rebuild innerHTML on open (not on page load) so translations reflect the active language

## Business Invariants

### TODOs
- `priority ∈ {urgent, high, medium, low, normal}`
- `sort_order` per category, renumbered by drag (both containers on a cross move); `done` (integer, there is no `status` column) is never touched by reorder
- `due_date` — optional; either a date-only `YYYY-MM-DD` string (due at the end of that local day, no time shown) or a UTC ISO timestamp. Past due_date highlights the item as overdue (date-only: only once its day has passed). Date-only values that are not real calendar dates (e.g. `2026-02-31`) are dropped to null on read (`refreshTodos`, calendar-sync scan); batch import rejects them outright. Batch import preserves date-only `due_date` strings (end-of-day semantics); `snooze_until` still normalizes to ISO (timed). Due-soon = effective end within 24h, compared in milliseconds (never rounded hours)
- New TODOs inserted at top of category (min `sort_order - 1`) — unless the category carries `add_position: 'bottom'` (v2.43.0, `js/add-position-pure.js`), when a quick-add appends at max + 1 over the pending TODOs. The header kebab entry states the current spot and flips it (pending set `_pendingAddPosition`); protected categories carry no entry — their rows cannot be updated, the same rule as privacy. Share-from-add plants its pointer by the same rule; routed arrivals keep the routing resolver's `sort_order`. Habits (due-date order) and Memory decks (review queue) have no equivalent setting
- **Delete is a hard delete.** Confirmed, then the row goes (`db.from('todos').delete()`), a shared item is deleted from the group for every member (pointer re-inserted if that upload fails), and only the deleter's own attachment files are trashed in Drive. No trash, no undo, no soft-delete flag on any backend — the confirmation says it cannot be undone because it cannot
- **One due verdict:** `todoDueState(due, snoozeUntil, now)` in calendar-pure.js — actively snoozed is never overdue — and `todoCalendarPlacement` for calendar position (chip on the due date, no nag while sleeping; calendar.md). The Todos tab is the deliberate exception: its own row stays red in the Snoozed filter. A surface computing overdue from `due_date` alone will chase a snoozed TODO; that is the bug these helpers exist to prevent
- Bucket headers carry a copy-link button (`todocat` deep link, same as the section header) — shown unconditionally, every bucket is linkable, including General and protected ones; the link resolves via `#todosView [data-node-id]`

### Snooze
- `snooze_until` — filters TODO out of pending view until date passes
- Preset options: 1h, 3h, 1d, 3d, this week-end, 1w, 1m + custom datetime picker
- "This week-end" snoozes to the coming Saturday, day only — no time is set, so the item wakes at the start of Saturday (`nextSaturdayStr` in `js/calendar-pure.js`: strictly after today, so on a Saturday it is next Saturday). A snooze landing exactly at midnight shows just the day, no time (`formatSnoozeUntil` in `js/utils.js`, used by the toast and the item labels on the TODOs page and Welcome).
- The 1h/3h options only show when the TODO has a deadline with a specific hour (a UTC ISO `due_date`); a date-only or absent deadline hides them (`openSnoozeModal`)
- Snoozed items show moon icon with date; unsnooze button (moon-off icon) opens a confirmation modal before clearing `snooze_until`
- Changing snooze date requires unsnoozing first, then re-snoozing

### Quick-Add
- Priority can be set during quick-add via `openQuickAddPriorityPicker` / `setQuickAddPriority`
- Priority button updates dynamically (`updateQuickAddPriorityBtn`)
- Default quick-add priority: `normal` (no flag); Welcome page quick-add defaults to `medium`

### Category CRUD
- `openAddCategoryModal` / `saveNewCategory` — create with name, shortname, color
- `openEditCategoryModal` / `saveEditCategory` — edit name, shortname, color
- `deleteCategory` — deletes the category's TODOs explicitly, one by one, then the category row; shared-item deletion propagates to the group in the background, and a failure restores the local rows
- **Explicit item deletion before category delete**: items are deleted individually before the category row so that calendar dirty tracking (`markDirty`) fires for each item. Drive/Demo have no FK enforcement, so CASCADE alone would not trigger per-item sync
- Protected default row (`name=''`, `is_protected=1`) cannot be deleted
- `sort_order` on categories persisted and reorderable via nav button drag

### Sharing Operations
- `shareTodoFromAdd` — share a TODO at creation time
- `shareExistingTodo` — share an already-existing TODO to a group
- `bulkShareTodoCategory` — share all TODOs in a category at once
- `unshareTodo` — remove a TODO from sharing
- `copyTodoToPersonal` — copy a shared TODO into personal collection
- `syncSharedTodos()` reconciles local pointers against the group items (two-strike cleanup, calendar fingerprints); content is read from the payload at enrichment, never merged field by field

### Attachments (v2.32.193)
- Same mechanism as list items — see the lists contract for the upload/record/delete model. The generic helpers and queue live in `js/attachments.js`; `todos.js` wires a `todoAttachments` queue instance and `saveTodoAttachments`.
- The paperclip sits in `.todo-actions`, rendered only when Drive can upload (`canAttach = typeof state.driveAdapter?.uploadAttachment === 'function'`). On touch, Attach is NOT a primary — Done + Edit stay the primaries and Attach falls into the kebab automatically (`splitRowActions` caps primaries at 2).
- Records live in the `todos.attachments` TEXT column (migration 2.32.193, both backends; JSON string, same shape as `list_items.attachments` since 2.32.122). In-memory `todo.attachments` is always the parsed, validated array.
- Shared TODOs carry the records in the sharing payload (`payload.attachments`, real array) — the load enrichment copies `sh.payload?.attachments` into `todo.attachments`; the pointer row's column is never the source of truth. Every shared-payload write (priority, snooze, unsnooze, inline edit, attachments) merges onto the live payload via `sharedTodoPayload(todo, overrides)` (`state.sharing.getItems` + throw when unreadable — never write a stub). Building the payload from scratch drops every other field, including `attachments` (v2.32.194).
- Sharing an existing TODO or bulk-sharing a category carries the records into the payload and grants each file reader to the group first (`shareAttachmentsWithGroup`) — a grant failure aborts the share (single) or skips the item (bulk), and any grants already issued are rolled back on a later failure. The final toast counts the skipped items in its total (shared N of M, v2.32.198) — an all-skipped run still gets a toast instead of silence. Unsharing revokes the group's access to the unsharer's own files only (`revokeFileWithGroup`); unshare, copy-to-personal and leaving/deleting a group with keep-copies (`_convertGroupItemsToPersonal`, v2.32.195) all carry the records into the personal row.
- Deletes (single, clear-done, category, section subtree) trash only the deleter's own files with the batch reference check (`trashOwnItemAttachments`, `batchExcludeKeys` — raw ids + shared ids, never prefixed). Search matches attachment names. Welcome focus rows show read-only chips and no paperclip. Attach is not tab-only: the calendar day row carries the same cluster paperclip, pending chips cancel/retry there, removal via that row's inline-edit attachments box (calendar.md parity)

## Cross-Feature Edges
- `welcome.js` focus TODOs: undone, not actively snoozed, and (**any** non-normal priority — low included — or due today/overdue). A low flag is a focus claim, not a demotion
- Any change to filter/sort/priority → verify Welcome still shows expected set
- Sharing: uses `sharing-ui` + the group's shared files (type=todo)
- **Calendar sync**: category rename/shortname change calls `markCategoryRenamed('todo_categories')` → full calendar resync of all TODO events in that type

## Risks / Gotchas
- Double toggle creates done/undone race → must use `_pendingTodoToggles`
- Double share/unshare → must use `_pendingShare`
- Drag-drop reorder must not reset done state
- Cross-category drag updates `category_id` FK — must re-number `sort_order` in target
- Search clear button must stay CSS-only (avoid JS flicker)
- Category delete: deleting a category deletes all its TODOs — explicitly, item by item, never by FK cascade (the Local schema's CASCADE is a backstop only)

## Test Hooks
- `bun tests/tests.js`: esc usage, pendingSet existence, CODEMAP freshness
- Manual: drag TODO between categories, verify FK updated
- Manual: snooze → verify hidden from pending, unsnooze → verify reappears
- Manual: quick-add with priority, verify priority persists

## References
- `CODEMAP.json:features[todos]`
- Entry: `js/todos.js`, adapter: `js/adapters/`, icons: `js/icons.js`

## Nested Sections (v2.23.0)

- Categories are buckets (`kind='bucket'`, hold items) or sections (`kind='section'`, hold buckets/sub-sections, never items). `parent_id` is a plain column — never a foreign key — pointing at the containing section or null.
- Tree/path/order logic lives ONLY in `js/sections-pure.js` (`buildSectionTree`, `pathLabelOf`, `orderKeyOf`, `layoutLevel`); bad parent links (missing, bucket parent, cycle) degrade to the top level.
- Names are unique per parent across both kinds (case-insensitive); the same name is free under another parent. Item-facing pickers list buckets only, in tree order, labelled by full path.
- Typing a path (`A > B`) in add/edit category name fields creates/convert sections along the way; converting a bucket moves its items into a new `*` bucket inside it. `*` is an ordinary bucket afterwards.
- `sort_order` is per sibling group; chip drag reorders within a group, and dragging a chip onto another section's chips row (insert at the drop position) moves the node — a section's whole subtree follows. All drops happen at chips-row level: the chips row of a section with at most one child is hidden in normal rendering but revealed while any chip drag is in progress (`body.chip-drag-active`), or manually by clicking the section header itself (not its title or buttons — `toggle-section-chips`, one row open at a time, cleared when a chip drag finishes). Sections carry a `shortname` like buckets (editable in the same modal field, kept on convert) and section chips prefer it, exactly like bucket chips. Bucket → section conversion is check-every-write with the kind flip last: `runBucketToSectionMigration` (sections-pure) bulk-moves the items in one update, aborts before the flip on any failure, and rolls back if the flip itself fails — the items are moved back first and the `*` bucket is deleted only after that move-back succeeds (deleting it while items still point at it would orphan them on Drive and cascade-delete them on Local, whose item FKs are ON DELETE CASCADE); a failed rollback is reported alongside the original error instead of being swallowed, since the adapter reports failures as `{ error }`, never by throwing. An unchecked failure could otherwise leave items pointing at a section row, which renders nowhere. Moves are planned by `planNodeMove` in `js/sections-pure.js`, which enforces the cycle ban (never into itself or a descendant) and the per-parent unique-name rule. Section delete asks: move children up (inserted at the section's position) or delete the subtree (per-bucket sharing cleanup + explicit item deletion, as category delete).
- Sections are purely local: never shared, no bulk-share on sections, and a section rename/move never calls `markCategoryRenamed` (Google Calendar titles are bucket-only).
- **Renames are checked writes (2.32.39):** the category update error is checked before reload, calendar resync, modal close or success toast — a failed rename reports failure with the modal left open (same rule as `saveEditList`, and as the deck rename in flashcards).

### Nested-section grid (all sectioned pages)

- One mechanism for TODOs, Habits, Lists and Memory decks:
  `layoutLevel` in `js/sections-pure.js` decides spans from the tree
  alone, `applySectionGrid` in `js/utils.js` paints them and re-runs
  on resize. No page computes its own packing, and layout never reads
  pixel widths below the level it is laying out, so it cannot be
  circular.
- **Reading order is the order.** Nodes place in tree order, row by
  row; a node that does not fit the open row closes it. Nothing is
  packed into an earlier gap and nothing reorders for density —
  masonry packing was rejected for exactly that, and a denser layout
  that moves a bucket is a design change, not an optimisation.
- A section is a true rectangle of its level's cells: it spans whole
  columns, never splits across rows, and its own level is laid out
  capped at the span it was given. Its column count is the one that
  gives fewest rows, then fewest empty cells; a bucket is always one
  cell. Blocks at a level share one width (container over the widest
  row actually used, capped), so a lone card stops at the cap instead
  of stretching, and a narrow container degrades to one column rather
  than slivers.
- The DOM contract the layout reads: direct children carry
  `data-node-kind` and `data-node-id`, a section contains exactly one
  `.section-level` of its own. A renderer that breaks that shape gets
  no layout, silently.
- Corrupt trees degrade, never crash: a missing parent, a bucket
  parent, a self-parent or a cycle puts the row at the top level
  (`effectiveParentId`), and `parent_id` stays a plain column so bad
  links are renderable data, not FK failures.

## Privacy masking (v2.32.305)

- Chains come only from `todoPrivacyChain` / `todoNodePrivacyChain` over `js/privacy-pure.js` (nearest explicit `privacy` wins, silence is visible). Those two are the export Welcome and Calendar ask with `isMasked()` — no surface re-derives inheritance, and `row.privacy` must survive shared enrichment untouched, because the flag lives on the personal pointer.
- Masked content never reaches the DOM in any form — text, attachment chips, group name, `title`, `aria-label`, data attributes. Renderers ask `isMasked()` before interpolating and paint the fixed `PRIVACY_MASK` plus the eye; done TODOs go through the same renderer. Structure stays: done, dates, priority, counts, drag, every action.
- Search uses the same predicate. A masked TODO answers nothing about itself and a masked bucket's name matches nothing, while a visible bucket name still brings its masked TODOs along as placeholders and a visible override inside a hidden bucket stays findable. Revealed items search normally.
- Protected rows (General, `__shared__`) get no privacy setting — the Local triggers abort updates to them and backup restore skips them, so the flag could never stick. Their items still carry their own.
- Path labels mask per segment (`privacyPathLabel`), so pickers stay usable. Batch import travels by raw path, so a bucket with any masked path segment isn't offered at all; revealing it first brings it back.
- Sharing, unsharing, keep-copies and copy-to-personal carry `normalizePrivacy(todo.privacy)` onto the new personal row. The group payload never gains the flag. Opening an edit modal reveals that one thing on the session clock, and confirm dialogs name "a hidden item" rather than the content.
