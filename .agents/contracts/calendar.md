# Contract — Calendar & Events

Invariants the calendar surfaces must keep. Dependencies and tables:
`.agents/CODEMAP.json` (calendar / events features). See the per-type
contracts, plus calendar-sync.md for the Google Calendar mirror.

## User events (v2.31.0)

- Storage is one `events` table on every backend (Drive file
  `events.json`, schema migration 2.28.0). Two shapes, never mixed:
  - **Timed**: `start_ts` / `end_ts` are absolute instants (UTC ISO);
    `timezone` is the IANA zone the wall times were entered in.
  - **Full-day**: `start_date`..`end_date` is an INCLUSIVE date range;
    instants and timezone are null.
- Placement is viewer-relative for timed events: the occupied days
  are the days the instant interval overlaps in the VIEWER's
  timezone (`eventSpan` / `eventDatesInRange` in calendar-pure.js).
  An end exactly at local midnight does not claim the new day.
  Full-day events never convert — they sit on their stored dates for
  every viewer.
- Editing a timed event happens in the event's own timezone (the
  form re-derives wall times from the instants in `timezone`), so an
  unchanged edit round-trips to the same instants.
- All placement/conversion logic lives in calendar-pure.js and is
  behaviorally tested; calendar.js only renders.

## Sharing

- Shared events ride the generic sharing item path
  (`item_type: 'event'`, group file `events.json`), with the TODO
  pointer pattern: a minimal local row (`title: ''`, `shared_id`,
  `shared_group_id`) enriched from the payload at load
  (`refreshEvents`), pointers created/dropped by `syncSharedEvents`.
- Any group member can edit or delete a shared event; the payload in
  the group file is canonical — edits go through
  `sharing.updateItem`, never the local row.
- Group lifecycle covers events like the other types: leave/delete
  converts or drops event pointers (`sharing-ui.js`).

## Google Calendar mirror

- Events mirror like the other types (see calendar-sync.md):
  prefix `[Event]` (`[Event][<group>]` when shared), note →
  description, timed payloads carry `dateTime` + the event's
  `timeZone`, full-day payloads use `date` with the exclusive end
  converted at the boundary (stored inclusive end + 1 day).
- Gated by the `gcal_sync_events` setting (default on), alongside
  the habits/todos/birthdays toggles.

## Grid ordering (Month/Week cells)

- Chips in a day cell sort by type: **Birthdays, Events, TODOs, Habits**
  (`TYPE_ORDER` in calendar.js, applied to every day's list). Within a
  type the sort is stable, so items keep load order.
- This also decides the +N overflow cutoff: chips hide from the end,
  so Habits fall behind the counter first and a birthday or event
  survives a busy day. `MAX_CHIPS` is only the Welcome strip's fixed
  cutoff and the month grid's pre-fit state.
- The day panel keeps its own section order (Events, Habits, TODOs,
  Birthdays) — deliberately different from the grid.
- The day panel title (`.cal-day-title-main`, via `dayTitleParts`) capitalizes
  the weekday and month in all locales via `formatToParts` (Intl returns
  them lowercase in French/Spanish); locale word order and particles stay
  untouched. No-op in English.
- `collectRangeEvents` / `dayCellHTML` are exported for the Welcome
  strip. `dayCellHTML` wraps the day number and the weekday label in one
  `.cal-day-head` row, so the weekday always sits next to the number.
  `collectRangeEvents` takes an optional `show` override (default:
  the tab's funnel filter) — the strip uses the default, so its cells
  agree with the day panel; a caller that must ignore the filter passes
  all-true explicitly.

- Week view day columns never go under 160px (v2.32.314). Container
  queries on `#calendarGrid` step the count 7 -> 4 -> 3 -> 2 -> 1 at
  the exact widths the next count up stops fitting (1144 / 652 / 488 /
  324px, 4px gaps included); 5 and 6 never occur, so a pane that could
  squeeze six columns reads 4 + 3 rather than 6 + 1. Wrapped, the
  weekday header hides and each cell names its day. Month view stays
  seven columns at every width.
- Week scrolls, month summarises (v2.32.316). Week days cap at
  60vh — shorter than `--card-max-height` on purpose, so the next
  row's headers stay in sight — and scroll their chips inside, header
  pinned. A week cell is not a `<button>` — the cell opens the day on
  click, the header button carries keyboard access — and it shows
  every chip: no +N counter, and the chip fitter skips week cells.
  The shared scroll-edge shadows apply, scroll positions survive
  re-renders by date, and like the buckets there is no
  `overscroll-behavior`.
- Month rows share the available height equally above the 640px dots
  breakpoint, five rows or six, floored at 92px; below the floor the
  page scrolls instead of cells becoming slivers. No internal
  scrolling: `fitCalendarChips` measures every chip at its real
  height (`flex: none` — a shrunken chip pretends to fit, which is
  how a busy day once set the row height) and `fitChipCount` in
  calendar-pure.js picks the prefix, the counter counted against
  the same area. Shown + N is the day's total always, masked and
  continuation chips included, and the counter never hides one chip
  that would have fitted without it. The calendar replica calls the
  same `fitChipCount`, so its cutoff cannot drift from the app's; a
  month that fits its canvas leaves the --scroll variant nowhere to
  travel. Phones keep dots and 56px cells.

- Colour edges, two encodings, never mixed. A **chip's** 3px left
  edge is its category colour (type colour for events and
  birthdays), replacing the square dot that sat there — same
  encoding, the title 9px wider, an avatar chip's title unchanged
  (its left padding trims instead). Overdue, on chips and day rows
  alike, is a **solid red 3px right edge**, the left edge's mirror
  (v2.32.322, replacing the dashed outline): reserved transparent
  on every chip and row, its width taken from the right padding
  (chip 3+3, row 3+10 — the totals the content always had), so
  colouring it shifts nothing, and hover never repaints either
  edge. Dots (phones, year) never carried an overdue signal and
  still don't. A **day-panel row's** left edge is state, in the tabs'
  language, through the one `itemEdgeColor` in calendar-pure.js
  (the Group index reads it too): TODO priority over overdue over
  grey, habit due status, event colour, birthday pink and orange
  in its week, settled muted. A habit row reads its occurrence's
  own distance from today, never the habit's current status, so a
  weekly habit's occurrence next month is green while the habit is
  due tomorrow; the collected overdue flag still wins in the
  status, but the left edge is `itemEdgeColor` unmodified now that
  the right carries overdue — an overdue low-priority TODO is blue
  left and red right, saying both, while a plain overdue TODO or
  habit is red on both, because that is what its state edge already
  says on its own tab. Day rows and their wrapper take the tabs'
  item radius, 8px (`.bucket-item`; bucket cards are 11-12px);
  chips keep 2px, being ~20px labels whose edges 8px would eat.
  The category is
  the label above the row. An event's wrapper card carries the
  edge, not the row inside it, so it runs the attachments' full
  height. `habitDueStatus` lives in calendar-pure.js beside the
  helper; the Habits tab binds it to the local today. The calendar,
  Today and tour replicas paint the chip edge at the same geometry.

- **Snoozed TODOs keep the chip, drop the nag (2026-12-23, his
  decision).** `todoCalendarPlacement` in calendar-pure.js: the chip
  stays on the real due date, but while the snooze is active — the
  tabs' instant test, timed snoozes included — there is no overdue
  flag and no mirror onto today, so no red right edge, no overdue
  sub-line, and the day row's left edge is priority or grey. Expiry
  restores overdue in full. Habits differ on purpose: occurrences
  inside the window hide outright, a cadence having a next occurrence
  to show, where a TODO has one deadline planning must not lose.
  Welcome's strip shares `collectRangeEvents`, so it inherits this;
  its focus list already excluded snoozed TODOs. Google Calendar sync
  is untouched — the mirrored event sits on the due date, which is
  the same decision. The Todos tab's own snoozed row stays red in the
  Snoozed filter; only the calendar stops chasing. The calendar and
  Today replica generators call the same pure helper.

## Views and preferences

- Day / Week / Month / Year; Month is the default only on first use.
  Granularity and the type filters persist per device in localStorage
  (`CALENDAR_PREFS_KEY`, like theme and current tab) — never a synced
  setting, so devices don't fight; the search query by contrast is
  session-only. A restored view is validated against the known four,
  a missing filter key reads on, and the toolbar is re-synced from
  state on paint (static HTML defaults are not truth).
- Filters cover every collected type (TODOs, habits, birthdays,
  events — `CAL_FILTER_TYPES`, the disc/menu/filter one list); all
  four may be off at once. The add menu offers Birthday and Event,
  from the toolbar and from an open day (that day prefilled).
- Navigation steps by the current granularity; the toolbar label's
  day/month/year segments open jump pickers, anchor day kept when
  valid in the target month, clamped otherwise. Year is mini-months
  with dots (month name → that month, day → day panel); week shows
  chips at every width (scrolling cells, no dots, no +N); dots are
  phones' month grid and the year view only.
- Day view and day panel are the same `dayGroupsHTML`: Events,
  Habits, TODOs, Birthdays sections, per-category subsections for
  habits and TODOs.

## Scoped swipe navigation (v2.40.0–v2.40.3)

- One global touch handler in main.js owns every horizontal swipe;
  the pure decision helpers live in utils.js (`swipeDirection`,
  `swipeScope`, `swipeStartInRect`). A qualifying swipe is single-
  finger, more than 60px horizontal, more than 1.5× horizontal over
  vertical, under 500ms; anything else is a scroll or a tap. No
  swipe starts from an editable field, the header, an open modal,
  popover or menu, the chunk panel or the practice overlay, or
  while a drag runs; the gesture's trailing click is swallowed so
  it cannot activate whatever lands under the finger.
- Scope is decided once, from where the swipe STARTED, and exactly
  one action runs — a scoped surface consumes the gesture, the tab
  never also switches:
  - **Calendar**: the start point is inside `#calendarGrid` AND
    within the rendered content rect (`window.calendarContentRect()`,
    captured in the touchstart frame, so a scroll or rotation
    mid-gesture cannot re-measure the screen) grown by a 32px
    margin (`SWIPE_CONTENT_MARGIN`). The grid box alone does not
    scope: `#calendarGrid` flex-fills the height, so its empty tail
    below a short month is tab territory, and the toolbar above
    the grid is outside the grid entirely. A null rect (nothing
    rendered) claims nothing; a missing rect provider (a
    mixed-version cache) falls back to the grid box alone.
  - **Tip card**: a start on `.groups-tip-card` steps the
    announcements tip pager (`groupsTipStep`), clamped at both
    ends — no wrap.
  - **Message bubble**: a start on a `.groups-message` inside the
    real conversation's section (`.groups-conversation[data-group-id]`)
    is consumed here and yielded to the bubble's own gesture —
    swipe-to-reply, run by groups.js (see the sharing contract).
    The announcements pane's bubbles are not conversation bubbles
    (their section carries no group id) and keep the tab
    behaviour, as does a start anywhere else in the conversation
    pane — composer, log gaps, headers.
  - Anything else switches tabs through the visible-tab order,
    wrapping around.
- A scoped calendar swipe steps by the current granularity through
  `calendarNavAnimated` (`calendarNav` when the animated entry
  point is absent); button and keyboard navigation keep the
  instant `calendarNav`.
- The animations belong to the gesture: a swipe-initiated period
  change slides the old and new periods on a track (300ms), the
  track's height cross-animating only where the grid's height is
  content-driven — a flex-filled grid slides its painted content
  inside an unmoving box; a swipe-initiated tab switch slides the
  incoming view in from the swipe's side (44px offset + fade,
  280ms). The same actions from buttons, the tab bar or the
  keyboard stay instant. The tip card's slide (300ms, height
  cross-animated) is the exception: buttons, dots and the swipe
  all land in the one `_slideToTip`. A navigation requested
  mid-slide settles the running one instantly first; any other
  calendar repaint cancels a period slide where it stands.
- Under `prefers-reduced-motion` — or without the Web Animations
  API — every one of these changes is the instant change it was
  before.

## Calendar search (v2.32.42)

- The toggle is the shared `.search-wrapper` (same UX as the other
  tabs: search icon, input + clear ×, collapse on blur when empty),
  in the toolbar-right next to the + add button — not with the funnel
  filter on the left. The placeholder/title come from `common.search`
  via the `searchMap` in main.js.
- Matching is title/name plus attachment names, case-insensitive
  substring on the collected `title` and on each collected
  attachment's `name` (`(ev.attachments || []).some(...)`; TODOs,
  habits and events all carry attachments in the collected objects,
  masked rows none).
  Notes are never matched — they are not collected — and neither are
  category names.
- The query is session-only (`calSearch` module var, never persisted):
  a reload starts unfiltered. Closing the input clears the query
  (blur-collapse of an empty input dispatches an input event, which
  clears the filter; the × clears it and keeps the input open).
- Filtering happens in `collectRangeEvents(start, end, show, search)`,
  whose 4th parameter defaults to `''` (no filter). The four Calendar
  tab call sites (month, week, year, day panel) pass `calSearch`; the
  Welcome strip never passes a query, so a tab search never leaks
  into Welcome. Filtering applies after the type sort, so chip order
  and the +N cutoff follow the filtered set.
- **Filter-status disc**: the funnel button keeps its plain `.btn`
  shape and size; only its background is one radial sector per
  filterable type (`buildFilterDiscBackground` in calendar-pure.js,
  driven by `CAL_FILTER_TYPES` in calendar.js, in menu order
  clockwise from the top) — pale (the type colour at 15% over the
  surface) when shown, the neutral button background
  (`var(--surface2)`) when filtered out, so it reads as switched
  off. Display-only: toggling stays in the funnel menu. The icon
  keeps the button's own colour with no halo. The sector width comes
  from the list length, never a hard-coded count — adding a type is
  one entry in `CAL_FILTER_TYPES` plus its funnel toggle, its
  `calShow` default and its `collectRangeEvents` branch.
  `syncCalendarToolbar` repaints the disc on every filter change.

## Day modal (v2.32.12)

- **Background scroll lock**: opening the day modal locks page scroll
  (body fixed at the saved offset, same pattern as Settings) on both
  Welcome and Calendar; closing it restores the position. The lock is
  owned by the day modal via a flag, so it never steals another
  modal's lock.
- **Stacked item modals**: opening an event/birthday add/edit modal
  from the day modal does NOT close it. The day modal stays open
  underneath, blurred and below the item overlay
  (`#calendarDayOverlay.cal-day-behind`, z-index 150 under the item
  overlay's 200). Every exit path (cancel / save / delete) goes
  through the item modal's close function, which clears the behind
  state — so the user returns to the day modal, never to the tab view.
  Delete paths no longer close the day modal either.
- **Header contrast:** day-panel group bands and coloured item modals carry `--cat-on-color` beside `--cat-color`; pale bands take near-black text, not hardcoded white
- **Row buttons are the tabs' cluster (v2.32.322)**: every day row
  carries one `.cal-row-actions`, the `.todo-actions` /
  `.habit-actions` values exactly — three columns, two at exactly
  four buttons, hidden until hover, click, tap or keyboard focus
  (`:focus-within`, since an event row is a div and its pencil is
  the tab stop). Done is an ordinary icon button first in the
  cluster, no longer an always-visible circle apart from it; a
  future habit occurrence keeps it disabled, and an automatic
  habit's badge stays visible outside, being a state. No row is a
  `<button>`: a button can't hold the masked eye or the cluster,
  and the eye parked beside one broke the wrapper's transparent-row
  selector (a grey strip on hover). Events and birthdays are divs
  that still edit on row click — delegation takes the closest
  `data-action`, so the eye and the cluster's buttons win. The masked eye sits inline beside the dots in the
  title, always visible, as on the tabs. Touch: every day row is
  recognised by `data-cal-type` (`TOUCH_PRIMARY_ACTIONS` in
  item-utils.js) — Done + Edit primary for TODOs/habits, Edit for
  events/birthdays, everything else behind the kebab; a row with at
  most two buttons needs no kebab. Chips carry no buttons (the cell
  opens the panel).
- **Full action parity (supersedes the tabs-only rule).** A TODO or
  habit day row renders the tab's own cluster builder on the real row
  (`todoActionsHtml` / `habitActionsHtml`, state deciding the set in
  one place: snooze/unsnooze, share/unshare/copy, attach, copy link,
  privacy setting, edit, delete, habit history), so set, order and
  handlers cannot drift from the tabs. The calendar supplies only its
  own Done and Edit buttons: Edit anchors the tabs' inline editor on
  the day row; habit Done is enabled only on the next-due occurrence
  (or its overdue mirror on today), disabled on a future occurrence,
  absent for automatic/snoozed habits — the rest of the cluster is
  habit-level even on a future occurrence. The TODO priority flag
  sits beside the text, always visible, as on the tab. Events and
  birthdays have no tab, so their clusters surface their modal's own
  operations in the tabs' order, each the modal's own handler with its
  confirmations and guards: event share/unshare/copy, paperclip
  (Drive only), privacy, edit, delete (no copy link — no deep link);
  birthday privacy, edit, delete (no sharing, attachments or copy
  link; the avatar stays in the modal). A new action on a tab row
  therefore reaches the panel by construction for TODOs/habits; an
  event/birthday modal operation must be added to `calEventActions` /
  `calBirthdayActions` explicitly. The cluster reads the real row for
  state only — builders interpolate ids, state and counts, never a
  title, so a masked row's cluster leaks nothing.
- **Panel freshness**: an open day panel re-renders after add/edit/
  delete — and after a day row's own snooze, share, priority or
  attachment. `refreshCalendarSurfaces()` is the one path: the grid
  on the Calendar tab (which re-renders the panel), the open panel
  alone elsewhere (Welcome). The `*-changed` listeners and the
  attachment queues call it (a queue skips it while an inline edit
  owns the row, repainting the edit's attachments box instead;
  pending chips show in the panel with cancel/retry, saved chips
  stay read-only there). Same-day refreshes preserve the panel's
  scroll position.

## Attachments (v2.32.199)

- Same mechanism as lists/TODOs/habits (see the lists contract for the
  shared model): one record shape `{drive_file_id, name, size, url,
  uploaded_by}`; canonical storage is a JSON string in the event's
  `attachments` TEXT column (migration 2.32.199, both backends) and a real
  array in the sharing payload.
- A shared event's records travel in the payload, like a TODO's.
  `eventPayload(ev)` carries them, so share, unshare and copy carry them
  — and the edit merge reads the live payload via `sharedEventPayload`
  and throws when unreadable, never a stub, so saving an edit never
  wipes attachments added by another member (the v2.32.194 pattern,
  event-shaped; the attachment save uses the same helper).
- Attach lives in the edit modal (paperclip + chips in
  `#editEventAttachments`, Drive-only gate) and, since v2.32.323, on
  the day row's cluster: a new event has no row until it is saved, so
  the add modal cannot attach. The queue's render re-renders the
  modal section and the calendar surfaces, so the day panel updates
  without waiting for a save.
- The **day panel** shows read-only chips for events, TODOs and habits,
  inside the row's card — for events the chips sit after the row
  (never inside it, so a chip click can't open the edit modal)
  within the `.cal-row-wrap` card; for
  TODOs/habits they take a second line inside the row. The grid day
  cells and the Welcome strip show no chips. Calendar search matches
  attachment names as well as titles.
- Attachment **management** in the day panel: the cluster paperclip
  attaches (pending chips carry cancel/retry); removal stays in the
  event edit modal or the TODO/habit inline edit, whose form
  carries a live attachments box (Attach button + removable chips,
  re-rendered by the item's upload queue while the edit is open —
  `opts.attachments` from the calendar wrappers only; the home tabs
  manage attachments on the card, not in their inline edit).
- Share grants each file reader first and rolls the grants back on any
  later failure (pointer-insert failure, upload failure after the swap).
  Unshare and copy-to-personal carry the records; unshare revokes the
  group's access to the unsharer's own files only. Leaving/deleting a
  group with keep-copies carries the records (`_convertGroupItemsToPersonal`
  events branch, v2.32.199). Deleting an event trashes only the deleter's
  own files — the shared path already awaits the remote delete first, so
  there is no delete-ordering hazard here. The join-backfill sweep scans
  events alongside lists, TODOs and habits.
- The Google Calendar mirror is untouched: attachment-only changes
  no-op (attachments are not in the shared-event fingerprint), and no
  attachment link is written into the mirrored description.

## Explicitly out of scope (deferred by the user, Oct 24, 2026)

- User-event recurrence and reminders. (Welcome surfacing and demo
  sample events, deferred at the same time, have since shipped: the
  Coming Up strip and overview count, and demo-data events.)

## Privacy masking (v2.32.305)

- `collectRangeEvents` empties a masked row's title at collection and carries only `masked`, the privacy key and the explicit setting, so no paint site — grid, strip, day panel, search — can leak what it never received. TODOs and habits ask their owning tab's chain; events and birthdays have no bucket, so their chain is their own row and inherit reads as visible.
- Masked content never reaches the DOM: titles, attachment chips, a birthday's avatar, initial and turning age, tooltips and labels. Chips keep their type colour and a timed event's start time, but carry no eye — the whole cell opens the day panel, and the eye lives there. Day-panel rows keep their eye, and category labels arrive segment-masked with an eye when the category is masked.
- Calendar search can't match what collection already emptied, so a hidden title surfaces nothing. Dots on phones and in the year view were never content and stay.
- Events carry their privacy control in the edit modal's action row and on the day row's cluster (birthdays likewise); opening the modal reveals the event for the session. A shared event's flag sits on the pointer and follows it through share, unshare and keep-copies; the payload never carries it.
- Google Calendar sync is untouched on purpose: a hidden event still mirrors under its real title. Masking is an on-screen feature, and sync must not silently become a second, half-hidden copy.

## Event modal: share at creation, end date, and the end following the start

- Add Event offers "Personal (not shared)" (`sharing.no_group`, the one wording) or one of the user's groups, through `renderShareGroupSelectRow` in sharing-ui.js — a plain select under a Group label, the habit modal's original shape, now shared by the habit modal and batch import (`shareGroupSelectOptionsHtml`, which also keeps an unknown imported group id as its own option). Radios stay in the share popover, where the choice is the whole interaction. The row appears only when the Drive adapter reports ready (`state.sharing?.isReady?.() === true`) and a group exists; the demo stub and read-only cache don't implement `isReady`, so the optional call is the gate, never a property an adapter might not set.
- Choosing a group runs the existing `convertEventToShared` conversion after the personal insert: grants, staging with the adapter's immutable `shared_at`, pointer insert, personal-row delete, then rollback if the upload fails. Pointer sync skips the staged item through `hasPendingCreate`, other devices get the creator grace period, and repair still enforces one pointer per group and shared id. Creation has no attachments or privacy setting to carry, but the shared conversion keeps both for the edit modal's Share action. A failed conversion leaves the personal event in place and says so in the toast, with the underlying error after it; only success says "Shared".
- Timed events carry a real end date in the form (start date+time, end date+time, end date defaulting to the start date), so 22:00 to 02:00 next day is ordinary. Storage never changed: instants plus entry timezone. Editing round-trips both wall dates in the event's own timezone. The two schedule layers still share one grid cell, so the modal height doesn't move across modes, and a mode switch hands the visible range over (overnight becomes two all-day days; coming back, an invalid end moves to start + 1 hour) rather than resurrecting a stale end.
- Only a start field moves an end, and only when the end would otherwise be invalid or the whole event is moving. `timedEventEndAfterStartTimeChange` sends an end at or before the new start one INSTANT hour later in the form's timezone — across spring-forward, 01:30 ends at wall 03:30, because 02:30 doesn't exist and `wallTimeToInstant` owns that policy. `timedEventEndDateAfterStartDateChange` shifts the end date by the same days as a start-date move, preserving wall duration and overnightness (dataset.prev makes the input+change double fire a zero delta the second time). `allDayEventEndAfterStartChange` brings an end date that has fallen before the start up to the start. Delegation passes the changed element on both input and change, the adjustment runs before the live summary, and editing an end directly never triggers it — an inverted range toasts on save.
- Labels attach each time to its own day whenever a timed event crosses midnight: the modal summary (event timezone and local conversion, the latter naming its days when they differ), the calendar day panel, and the Group index pill. A label's end day is the end instant's day, never `spanEnd`, which backs off a midnight end for placement and would misdate it.
- The personalised-demo prompt teaches `end_date` for timed events, and normalisation rolls an end time behind the start (no end_date given) to the next day instead of degrading the party to full-day.

- Grid and Welcome chips carry symmetric continuation arrows, decided by `eventChipParts` in calendar-pure.js from the placement flags alone: the first day of a multi-day event keeps its start time and gains a trailing arrow, a middle day has an arrow on each side and no time, and the last day leads with an arrow and the end time, both times in the viewer's timezone. Full-day events get the arrows minus the times; a single-day event gets none, and an end exactly at midnight never grows a trailing arrow, because placement gives the next day no chip to promise. The marks are flex items that never shrink (`.cal-chip-body`), so only the title clamps. Arrows are `aria-hidden` with the continuation stated in visually hidden words, and a masked chip keeps the marks, since the mask covers the title rather than the schedule. The calendar, Today and tour replicas call the same helper and stroke the arrow as a path, because U+2192 isn't in DM Sans or its embedded subset.
