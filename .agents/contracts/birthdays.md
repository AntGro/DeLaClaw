# Birthdays — Feature Contract

## Purpose
Birthday reminders with avatar photos and a crop modal. There is no
Birthdays page: birthdays surface on the Calendar (every granularity,
the day panel) and Welcome, alongside TODOs, habits and events. The
calendar surfaces themselves — views, persisted preferences, filters,
chips and dots, day sections, action parity — are contracted in
calendar.md and not restated here; this file is what is true of a
birthday.

User jobs:
- add a birthday with name, date, note, avatar photo (crop/pan/zoom),
  from the Calendar add menu or an open day (that day prefilled)
- see the yearly occurrence, with the turning age
- edit name/date/note/avatar, set privacy, delete

## Entry & Ownership
- Entry, tables, dependencies, dependents, guards: `.agents/CODEMAP.json`
- The `birthdays` table kept when the page was removed; the data was not

## UI / UX
- **Add:** Calendar "+" menu → Birthday or Event (toolbar and day
  panel alike); a birthday is not the only menu item
- **Edit:** a day row click, or its cluster pencil, opens the edit
  modal stacked over the day panel (the panel stays open behind,
  blurred; every exit returns to it)
- **Row actions:** a birthday day row carries the shared cluster —
  privacy setting, edit, delete (calendar.md parity). No sharing, no
  attachments, no copy link: `#birthday/<id>` resolves nowhere, so
  there is no deep link to copy. The avatar stays in the modal, where
  the photo it changes is
- **Delete:** from the cluster or the edit modal, confirmed; the modal
  closes, the day panel does not — `refreshBirthdays()` re-renders the
  calendar (and dispatches `birthdays-changed`, so an open panel over
  Welcome refreshes too) and the row is simply gone
- **Note is stored-only:** collected nowhere, rendered on no calendar
  surface and not on Welcome, matched by no search. The edit modal is
  its only reader (his decision; do not surface it as a display bug)
- **Empty state:** n/a (no page)

## Interaction Guards
- Modal saves ride `guard()` (main.js guarded-names list) and are checked writes: a returned error toasts and leaves
  the modal open, never a success toast over a failed write
- Avatar crop save writes the row directly (edit) or stages a data URL
  for the insert (add)

## Security
- **XSS:** `name` and the avatar data URL go through `esc()` wherever
  they are interpolated (chips, rows, preview); the edit preview sets
  `img.src` as a property. Confirmations use textContent paths
- An avatar is a JPEG data URL in the row itself, so it travels with
  the table — backup, offline cache and Drive file alike. There is no
  separate binary and no fetch on demand. It is the user's own data,
  not a trust boundary: no render-side cap, only the crop's output
  size and the load-time migration below bound it

## i18n
- **Prefix:** `birthdays.`; calendar strings `calendar.`; month and
  weekday names via `Intl`, no hardcoded names

## Business Invariants
- Row: `name`, `birthday` (date-only), optional `note`, `avatar_url`,
  `privacy`. Crop state lives in the modal UI only — re-cropping starts
  from the stored 192px square, the original photo is not kept
- Avatar crop persists a 192px JPEG data URL (`BIRTHDAY_AVATAR_SIZE`
  in avatar-crop.js — the largest rendering is the 128px preview
  overlay). A stored photo over the limits — a frame larger than
  192px, or a data URL longer than 40,000 chars — is downscaled and
  saved back when birthdays load (`maybeMigrateBirthdayAvatars`):
  best-effort, once per value per session, never blocking the load's
  render, and any failure keeps the stored photo working. The shrink
  is per photo, not per row: rows carrying the same photo share one
  downscale, and each writes its own row back. The write-back is
  conditional (AGENTS §4): the live row is re-read immediately
  before the write and the update matches only while the row still
  holds the exact value that was shrunk, so a re-crop or another
  tab's change landing mid-shrink wins; a write that lands nowhere
  mutates nothing in memory
- Occurrence math (`birthdayInMonth` / `birthdaysInRange`,
  js/calendar-pure.js): JS Date overflow semantics, so Feb 29 reads
  Mar 1 on non-leap years, matching Welcome's `getNextBirthday()`.
  Occurrences depend only on the requested range (every month it
  spans), never on the view's anchor month. The Google mirror differs
  on purpose: a yearly RRULE anchored to the next leap year
  (calendar-sync.md)
- Turning age is derived from the occurrence, never stored
- Birthdays are private: no sharing type, no pointer, no bucket.
  `category` on the row is legacy and read by no surface
- `#birthdays` redirects to `#calendar`; a stale saved view falls back
  rather than painting blank

## Cross-Feature Edges
- Welcome: the Coming Up strip (shared collection) plus its own
  upcoming-birthday reading; a masked birthday is masked on both
- **Calendar sync**: yearly recurring events; delete, rename and date
  changes dirty the row through the normal path

## Privacy masking (v2.32.305)

- A birthday has no bucket, so its chain is its own row (`privacyChainForItem` with no bucket) and inherit reads as visible. The setting is still three-state, for one shared popover across the app.
- Masked, the name never reaches the DOM and neither do the things that identify as surely as a name: the avatar photo, the initial disc's letter, and the turning age. The date, the day label and the occurrence itself stay — that's the point of the reminder. Collection empties the title and avatar, so grid chips, the Welcome strip and the day panel can't disagree.
- The control lives in the edit modal's action row and on the day row's cluster. Opening the modal reveals that birthday for the session, without re-rendering the calendar behind it; closing it empties the modal, so no revealed name, note or avatar stays in hidden DOM. Delete confirms say "a hidden item" instead of naming it, revealed or not.
- Birthdays aren't shared and calendar sync is untouched, so a hidden birthday still mirrors to Google Calendar under its real name.
