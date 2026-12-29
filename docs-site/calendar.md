# Calendar

One page over four kinds of thing: your own events, TODOs with a deadline, habit occurrences, and birthdays. It owns none of them except events and birthdays, which have no tab of their own — a TODO or habit shown here is the same row its own tab shows, with the same actions. Weeks start on Monday. The view and the type filters are remembered per device; the search query is not.

## Views

- **Month** summarises. Seven columns at every width, five or six rows sharing the available height equally, floored at 92px — below that the page scrolls rather than the cells becoming slivers. A cell shows as many chips as fit its measured height and puts the rest behind a `+N` counter; shown plus N is always the day's total, and the counter never hides a chip that would have fitted in the counter's own space. Chips sort birthdays, events, TODOs, habits, so habits fall behind the counter first and a birthday survives a busy day. On a phone the cells give up on chips and show dots.
- **Week** scrolls. A day column never goes under 160px: container queries on the grid step the count 7, 4, 3, 2, 1 at the widths where the next count up stops fitting. Five and six never occur, so a pane that could squeeze six columns reads 4 + 3 rather than 6 + 1, and once wrapped the weekday header hides and each cell names its own day. A day caps at 60vh — short enough that the next row's headers stay in sight — and scrolls its chips inside under a pinned header. Every chip is there; a `+N` counter inside a scroller would be nonsense.
- **Day** is the day panel's contents as a page, and **Year** is twelve mini months with dots, a month title opening that month and a day opening its panel.
- Today's Coming Up strip is the same collection and the same cells over a rolling seven days, with one difference: a fixed three chips plus a counter, since a strip has no height to fit against. A search on the Calendar tab never leaks into it.

The funnel filters the four types, and its button is its own status: one sector per type, pale in the type's colour when shown, neutral when filtered out. Search matches titles and attachment file names, case-insensitively — never notes, never category names, and never anything masked, because a masked title is emptied at collection and there is nothing left to match.

## Colour: two edges, two meanings

A chip's 3px left edge is its category colour, or the type colour for events and birthdays. A day row's left edge is state instead, in the language of the tabs: a TODO's priority first, then overdue red, then grey; a habit's due status; the event colour; a birthday pink, orange in the week it falls. The category is the label above the row, so the edge is free to say something else. A habit row reads that occurrence's distance from today, never the habit's current status — an occurrence next month is green while the habit is due tomorrow.

Overdue is a solid red 3px right edge, on chips and rows alike, reserved transparent everywhere else so colouring it shifts nothing. An overdue low-priority TODO is therefore blue on the left and red on the right, saying both. Dots carry no overdue signal.

Tab colours come from one identity list in `js/state.js`, keyed by tab rather than position, so reordering or hiding tabs cannot repaint them and a tab is the same colour in the nav, on Today and in the Group index.

## TODOs and habits

An undone TODO sits on its due date; an overdue one also appears on today, since it still needs doing today, red-edged in both places. A **snoozed TODO keeps its chip and drops the nag**: while the snooze is active the chip stays on the real deadline — planning should not lose the one date a TODO has — but there is no overdue flag, no mirror onto today and no red edge. Expiry restores all of it. The TODOs tab's own snoozed row stays red in its Snoozed filter; only the calendar stops chasing.

Habits differ on purpose. A structured rule projects every occurrence in the range; a free-text rule pins one on its next due date. An overdue habit mirrors onto today. Occurrences inside a snooze window hide outright, a cadence having a next occurrence to show, and the habit wakes on its wake date, overdue if the due date passed meanwhile. Drafts and finished habits never appear.

## Events

Two shapes, never mixed. A **timed** event stores absolute instants plus the IANA timezone its wall times were entered in. A **full-day** event stores an inclusive date range and no timezone at all.

Placement follows from that. A timed event occupies the days its interval overlaps in the *viewer's* timezone, so the same event can sit on different dates for different viewers, and an end exactly at local midnight does not claim the new day. A full-day event never converts: it sits on its stored dates for everyone. Editing a timed event happens in the event's own timezone, so an unchanged edit round-trips to the same instants, and the form carries a real end date — 22:00 to 02:00 the next day is ordinary. Moving the start moves the end with it, by the same days or to an hour later when the end would otherwise be invalid; editing the end directly never triggers anything, and an inverted range is refused on save.

A multi-day chip says so: the first day keeps its start time and gains a trailing arrow, a middle day has an arrow on each side and no time, the last day leads with an arrow and the end time, both times in the viewer's timezone. Full-day events get the arrows without the times. There is no recurrence and no reminders.

Events take file attachments on the same mechanism as list items — see [Lists](lists.md#attachments) — and can be shared, item by item, including at creation. See [Sharing](sharing.md).

## Birthdays

A name, a date of birth, an optional note and an optional avatar photo, cropped in the browser. The occurrence is yearly, a 29 February birthday rolling to 1 March in non-leap years, and the age being turned rides on the chip after the name — quieter than the name, and the first thing a narrow cell's clamp spends — as well as on the day panel row. Birthdays are not shared and take no attachments; the note is stored and shown in the edit modal, never on the grid or on Today.

## The day panel

Clicking a day opens it over the page, in its own section order — events, habits, TODOs, birthdays — with an add menu for an event or a birthday on that date. Item modals stack above it and return to it, so an edit never drops you back on the grid.

Rows carry full actions, not a reduced calendar set. A TODO or habit row renders its own tab's action cluster on the real row, so snooze, share, attach, copy link, privacy, edit, delete and habit history cannot drift from the tab; the calendar supplies only Done and Edit, Edit anchoring the tab's inline editor on the day row. Habit Done is enabled on the next-due occurrence or its overdue mirror, disabled on a future occurrence, and absent for automatic or snoozed habits — the rest of the cluster is habit-level even then. Events and birthdays have no tab, so their clusters surface their modal's operations in the tabs' order: event share, paperclip, privacy, edit, delete; birthday privacy, edit, delete. Attachment chips show under the row, saved ones read-only there, pending uploads with cancel and retry; removal lives in the edit modal or the inline edit.

Masked content never reaches the panel either: titles, attachment names, a birthday's avatar and turning age are stripped at collection, and the eye in the panel is the only way back, for the session. See [Privacy Masking](privacy-masking.md).

## Google Calendar

Sync is optional, Drive-only, and one-way out to a dedicated calendar, with a toggle per type. A hidden item still mirrors under its real title: masking is an on-screen feature, and sync must not become a second, half-hidden copy. See [Sync Architecture](sync-architecture.md).

## Data model

| Table | Contents |
|---|---|
| `events` | id, title, note, all_day, start_ts / end_ts (UTC instants) and timezone, or start_date / end_date (inclusive), attachments, privacy, shared_id, shared_group_id, owner_id |
| `birthdays` | id, name, birthday, note, avatar_url, privacy, owner_id |
| `gcal_sync` | the sync ledger: live (`item_type`, `item_id`) pairs |

TODOs and habits are read from their own tables and never copied here. Placement, timezone conversion, occurrence expansion, chip fitting and edge colours are pure helpers in `js/calendar-pure.js`, tested without a browser; `js/calendar.js` renders.

Character limits: [Character Limits](char-limits.md) (event title 200, note 1000; birthday name 200, note 500).

## Related

- [Lists](lists.md) — the attachment mechanism events share
- [Sharing](sharing.md) — the group model
- [Privacy Masking](privacy-masking.md) — hiding items on screen
- [Sync Architecture](sync-architecture.md) — the Google Calendar mirror
