# Welcome — Feature Contract

## Purpose
Today / Welcome aggregation — focus TODOs, due habits, Memory review (cards, text chunks, PAO), upcoming birthdays, a rolling calendar strip and overview counts. Lists are not aggregated.

## Entry & Ownership
- **Entry:** `js/welcome.js`
- **State:** see `CODEMAP.json:features[welcome]` for current loc, esc_count, i18n_count, state, guards


## UI / UX
- **Reused components:** `.modal`, `.app-header`, `.btn`, toast
- **Header contrast:** every coloured section sets `--cat-on-color` from its own band colour; titles, icons and header buttons never hardcode white
- **Text revision counts:** only revisable chunks count; scene chunks with none of the focus role's lines are excluded, as in Memory
- **Scroll stability:** `renderWelcome` preserves `window.scrollY` and each bucket's inner `.welcome-items` scroll across re-renders (same pattern as Lists), so marking a habit done or toggling a TODO doesn't jump the page or the bucket to the top

## Interaction Guards
- **No pending set of its own:** every mutation delegates to the owning tab's handler (`toggleTodo`, `markHabitDone`, delete, snooze modal, priority), so the tabs' per-id sets and guards are the ones that fire. A Welcome-local mutation would bypass them — that is the reason to delegate, not a style preference. Delegation via `data-action`; no inline handlers
- **Modal saves:** `guard()` for snooze submit

## Security
- **XSS:** aggregated names and titles via `esc()` or `renderMd` (which escapes first); a new aggregated field is the easy miss here, since no single tab's renderer is reused for the focus rows

## i18n
- **Prefix:** `welcome.` — see CODEMAP for current key count

## Business Invariants
- Focus TODOs: undone, not actively snoozed, and (**any** non-normal priority, low included, or due today/overdue), sorted by priority then deadline. Due is day-level here (`parseLocalDate` of `due_date` at or before today), so a TODO due tonight is in focus all day
- **TODO actions from Welcome**: done, snooze, inline edit, privacy setting, copy link, copy content, delete, and the priority flag beside the text. No paperclip and no share: attachment chips are read-only here, and the calendar day row — not Welcome — is the surface with full cluster parity. Welcome's rows are hand-built, so a new tab action does **not** arrive by construction; adding one is a decision, stated per surface
- **TODO inline edit rows must stay inside the card**: no horizontal overflow — the deadline fields wrap within the card instead of being cut.
- **Dropdown chevrons sit clear of the right border**: the native arrow is painted flush against the edge on iOS Safari, so the selects that remain outside a modal (`select.inline-edit-input`, the frequency picker) reuse the modal select's custom chevron. Bucket choices are not selects at all: the shared picker's trigger (`.welcome-quick-cat-select` is its quick-add sizing) carries a Lucide chevron inside its own padding, the flashcard proposal deck included.
- **Welcome quick-add rows fit narrow buckets**: the input shrinks, the buttons never shrink, and the row wraps instead of ever being cut.
- **Quick-add category selector**: buckets only (never sections, never `__shared__`), in tree order, labelled by segment-masked full path — not limited to categories of currently visible items, and a masked bucket stays selectable under its dots
- **Quick-add default priority**: `medium` (differs from TODOs page default of `normal`)
- Due habits: the **stored** `next_due` at or before today, drafts, snoozed and automatic habits excluded, sorted by that date. Nothing is recomputed here — no `computeNextDue`, no completion scan: a habit done today leaves because its recompute moved `next_due`, and a free-text or finished habit (null `next_due`) can never appear
- **Habit actions from Welcome**: done, snooze, history, share/unshare/copy, inline edit, privacy setting, copy link, copy content, delete — the tab's own handlers, so early-done confirmation and pending guards behave identically. No paperclip, as for TODOs
- Flashcard reviews: one due count and one new count across every deck (never per deck), plus practiced-today. The flashcard day runs 06:00 to 06:00, and practiced means at least 10 cards reviewed in it; one chunk is a text session. Average retrievability is flashcards.js's `retrievability` (the FSRS power curve), imported — never a Welcome-local curve; the Today replica slices the same block. Cards, texts and chunk progress arrive root-practice-scoped from flashcards.js, so a card or text whose deck was deleted before v2.32.340 counts in no due/new/total, practiced-today or average here (see flashcards.md Deck FK).
- **PAO training (2.32.330):** in the Memory Review bucket after texts, same shape (separator, counts, one button), only when a grid has filled cells — an empty grid is never nagged about. Counts are `getPaoTrainingDecks()` reflex due/new summed over grids (the menu's own numbers, never cells, never merged into card/text counts); the button stays caught up (secondary) because scenes/long numbers train regardless, and there is no practiced-today state (reflexes are one layer of three). A PAO row joins the Memory overview card. **Overview due means due (2.32.331):** all three Memory rows (cards, chunks, reflexes) count due only — new keeps its Memory Review line, so a fresh grid never reads as 600 due. The button switches to Memory and opens `openPaoTrainingEntry`, so several grids pick a deck there.
- **Text revision**: due/new counts over `getRevisableTextProgress()` (role-less chunks already excluded by flashcards.js), never a reading-completion percentage and never re-derived here
- Birthdays: next 7 days
- **Overview events card**: the Overview shows the number of distinct calendar events in the next 7 days (today + 6, the Coming Up strip's window at offset 0), counted from `collectRangeEvents` and deduplicated by event id — a multi-day event places one entry per day it occupies. It follows the Calendar funnel like the strip (events filtered out there count as 0).
- **Upcoming Birthdays header + button**: a + button (same ghost style as the Coming Up nav buttons) opens the normal add-birthday modal (`data-action="open-add-birthday"`, no preset date). Saving dispatches `birthdays-changed`, which re-renders Welcome when it is the current view — so the new birthday appears in the bucket right away when its next occurrence falls in the next 7 days, and nowhere otherwise.
- **Calendar strip**: reuses the Calendar tab's week cells (`collectRangeEvents` + `dayCellHTML` from calendar.js) — same chips, same overdue mirrors, same day-panel modal on click. It uses the Calendar tab's funnel filter (no override), so a strip cell never shows an item its day panel would hide; it never passes a search query. Navigation (prev/next week, Today) uses a Welcome-owned offset (`wCalWeekOffset`) that never moves the Calendar tab's anchor and resets on `refreshWelcome()`; nav re-renders only the calendar section. Event mutations notify via `events-changed` (dispatched by `refreshEvents`), same pattern as todos/habits-changed.
- **Calendar strip window**: rolling 7 days — today + the next 6 — not the Mon–Sun week. Prev/next shift the window by 7 days (the buttons keep their prev/next-week labels); Today resets the offset to 0. The Calendar tab keeps its Mon–Sun weeks (`getWeekDates` untouched).
- **Calendar strip scrolling**: the strip has the same scroll treatment as `.welcome-items` (`flex:1; min-height:0; overflow-y:auto`), so it scrolls inside the capped section instead of clipping on phones. It also needs `grid-auto-rows:max-content`: `flex:1` gives the strip a definite height, and day cells have `overflow:hidden` (automatic minimum size 0), so without it the grid compresses rows below content height instead of overflowing and scrolling.
- **Calendar strip on phones**: the strip switches to one day per row at 640px — the width where the compact-phones rule hides chips — so the dots-only state never appears on Welcome, at any width. The weekday sits next to the day number in the cell header row (`.cal-day-head`), never below it, and the month label matches the section-header size. No JS change: `fitCalendarChips` only runs on `#calendarGrid`, never on Welcome cells.
- **Container width**: `.welcome-container` must keep `width:100%` — without it the container shrink-wraps to its content and its width follows the week's chip titles. Do not remove it.
- Freshness is event-driven: `todos-changed` / `habits-changed` / `events-changed` listeners here, `birthdays-changed` in main.js, each re-rendering only when Welcome is current; Memory counts refresh with the view. `renderWelcome` re-syncs its caches from state first, so a privacy repaint cannot paint stale rows — only `refreshWelcome` re-anchors the strip offset
- `impact.js` suggests `welcome [x]` when any of those change — check blast radius

## Sharing
- Aggregates shared TODOs/habits if present via `syncSharedTodos/Habits`

## Cross-Feature Edges
- This IS the cross-feature aggregator — any change to todos, habits, flashcards, texts, birthdays requires verifying Welcome still renders correctly
- Changing what `next_due` means → Welcome's due set moves with it, since it reads the stored value
- Changing text progress tracking → Welcome reading section must update

## Risks / Gotchas
- Hand-built focus rows drift from the tabs silently: audit actions, masking and chips per surface when a tab row changes
- Welcome must not flash on reload (every view container starts hidden until its view is active)

## Test Hooks
- `bun tests/tests.js`: esc usage, pendingSet existence, CODEMAP freshness
- Manual: mark habit DONE in habits page → Welcome due count decreases without reload
- Manual: advance text reading → Welcome progress updates

## References
- `CODEMAP.json:features[welcome]`
- Entry: `js/welcome.js`, State aggregates

## Privacy masking (v2.32.305)

- Welcome aggregates, so it's where a leak would land if a tab masked something and this page didn't. Every surface here asks the owning tab's chain (`todoPrivacyChain`, `habitPrivacyChain`, the birthday's own row) with `isMasked()`; nothing re-derives inheritance, and the calendar strip inherits the calendar's already-emptied titles.
- Masked content never reaches the DOM: TODO and habit text, read-only attachment chips, group names, a birthday's name, photo and turning age. The day label, dates, counts and actions stay, and each masked row carries its eye. Category labels arrive segment-masked from the owning tab and gain an eye when the category itself is masked, so one tap reveals the group.
- Memory has no privacy setting at all — no column on any Memory table (privacy.md) — and this page must not invent one for it.
- A privacy change or a reveal re-renders every view, not just the visible one: a hidden tab keeps its old DOM, and hiding something in its own tab must not leave the text sitting in Welcome's markup.
