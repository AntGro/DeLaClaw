# Privacy Masking — Cross-Cutting Contract

On-screen masking only. It hides content from whoever can see the
screen; it is not encryption, not access control, and not a sync
boundary. Per-type specifics (what counts as content on each surface)
stay in the feature contracts; this file is the mechanism they share.

## Scope

- Eight tables carry a nullable `privacy` column: `todos`,
  `todo_categories`, `habits`, `habit_categories`, `lists`,
  `list_items`, `events`, `birthdays`. Memory carries none — decks,
  cards, texts, drafts and PAO grids cannot be masked, and no surface
  may invent a setting for them. Adding a table means the column on
  every backend, a chain export from its tab, and every surface that
  paints it, in one change.
- The flag lives on the **personal row**. For a shared item that is the
  pointer, exactly like placement and sort order, so it syncs across
  that member's own devices and in backups, and never enters a group
  file, a payload or another member's client. Other members cannot
  tell it exists.
- Protected rows (General, `__shared__` categories) get no setting:
  Local triggers abort updates to them and restore skips them, so the
  flag could never stick. Their items carry their own.

## Resolution

- Three states: null = inherit, `'hidden'`, `'visible'`.
  `normalizePrivacy` reads anything else as inherit; there is no CHECK
  constraint on purpose.
- `js/privacy-pure.js` is the only inheritance logic: a chain
  nearest-first (item, bucket, sections above), nearest explicit wins,
  silence all the way up is visible. Events and birthdays have no
  bucket, so inherit reads visible — still three-state, for one
  popover everywhere. Corrupt parent loops stop, never spin.
- Chains come from the owning tab's exports (`todoPrivacyChain`,
  `habitPrivacyChain`, `listItemPrivacyChain`, and their node twins).
  Welcome, Calendar and the Group index ask those; no surface
  re-derives inheritance, and `row.privacy` must survive shared
  enrichment or a pointer silently unmasks.

## Absence, not blur

- Renderers ask `isMasked(chain)` before interpolating. Masked content
  never reaches the DOM in any form: no text nodes, `title`,
  `aria-label`, data attributes, tooltips, attachment filenames, group
  names or ids (a badge tooltip lists members), avatars, initials,
  turning ages, free-text frequencies, notes or a note's presence.
  CSS hiding, blurring or `display:none` over real text is a leak, and
  a hidden tab keeps its old DOM — which is why a privacy change
  repaints every view.
- Structure stays: dates, priority, done, status, counts, colours,
  edges, actions, drag. The placeholder is fixed-width dots
  (`PRIVACY_MASK`) so length does not leak, and name sorts key on it so
  alphabetical position does not either.
- Collection empties where collection exists: the calendar strips
  titles and attachments before any paint site sees them, so grid,
  strip, day panel and search cannot disagree. A cluster built from
  the real row interpolates ids, state and counts only.
- **Search uses the same predicate.** A masked row answers nothing
  about itself and a masked bucket's name matches nothing, while a
  visible bucket name still brings its masked items along as
  placeholders and a visible override inside a hidden bucket stays
  findable. Batch import travels by raw path, so a bucket with any
  masked path segment is not offered at all.
- Path labels mask per segment (`privacyPathLabel`). Pickers stay dots,
  since an `<option>` cannot hold a button; labels carry an eye via
  `privacyLabelEyeKey` — the bucket's own when masked, the nearest
  masked ancestor's when only a segment is dots.
- Confirmations name "a hidden item", never the content, revealed or
  not. Modals that revealed something empty themselves on close.

## Reveals

- A reveal names one key (`table:id`) and lasts for the session only:
  never persisted, never synced, cleared on tab switch and after a
  minute without another reveal, with a repaint — forgetting without
  repainting leaves the text in the DOM.
- Revealing a bucket or section reveals its whole subtree, because
  every descendant's chain passes through that key. Revealing an item
  reveals that item only.
- **There is no reveal-all**, no global toggle and no setting that
  disables masking wholesale (his decision). The eye is per row,
  bucket or section, inline beside the dots and always visible — never
  inside a hover cluster, where the one control a masked row needs
  would be hidden with the rest.
- Editing is explicit intent and reveals that one thing, usually
  without a repaint (the editor is about to anchor on the row).
  Navigating to an item, opening history or clicking through the Group
  index does not reveal it.

## What masking does not touch

- Google Calendar sync reads no flag: hidden TODOs, habits, events and
  birthdays mirror under their real titles, and the shared-item
  calendar fingerprints exclude the flag. Changing that is a product
  decision with a migration of already-synced titles, not a renderer
  tweak.
- Storage, backup, export, sharing payloads, attachment grants and
  counts are untouched. A masked item still counts, still syncs, still
  nags on schedule — only its words are absent.
- Identity changes carry `normalizePrivacy(row.privacy)` onto the new
  personal row: share, bulk share, unshare, keep-copies, copy to
  personal, events included. Dropping it would unmask something the
  user hid as a side effect of an unrelated action.
- Setting a flag is one checked write, pending-guarded per key, then a
  reload of that table and a repaint of every view. A failed write
  toasts; it never paints as masked while storage says otherwise.
