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
  may invent a setting for them. Group messages carry none either: no
  personal row exists to hold a flag, the conversation reads no privacy
  state and the gate guards nothing there — outside the pane unread is
  counts only, never a preview, which is the whole protection. Adding a table means the column on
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
- Path labels mask per segment (`privacyPathLabel`, over
  `privacyPathSegments`). The shared bucket picker
  (`js/bucket-picker.js`) carries the eye in its rows on every single
  bucket choice — Routing, Welcome quick-adds, habit category, the
  TODO/habit/list inline edits, the section parents; Memory decks use
  the same picker with no masking to carry. A form field's eye reveals
  through `revealPrivacy(key, {rerender: false})` and repaints the
  picker alone, because delegation's repaint would take the typed
  form (a modal, an inline edit) with it. What stays native chooses
  no bucket, or is not one choice: groups, sorts, frequencies,
  timezones, the batch import's free-text category and prompt
  checkboxes, the extension popup (below). Labels carry an eye via
  `privacyLabelEyeKey` — the bucket's own when masked, the nearest
  masked ancestor's when only a segment is dots. An open picker is
  body-level DOM, so a surface repaint closes it: a revealed name
  must not outlive the repaint that masked it.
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

## The biometric gate (optional, per device)

- Off by default. `js/privacy-gate.js` + `js/privacy-gate-pure.js`;
  the record is one global localStorage key (`cc-privacy-gate`:
  enabled flag, credential id, enrolment time), never scoped per
  backend, never synced, never in a backup. Demo shares the device
  gate and can enrol — a demo that revealed freely on a gated device
  would be a side door. Unenrolled device = reveals exactly as before.
- **One chokepoint**: `revealPrivacy(key, {rerender, masked})` is
  async and every reveal path awaits it — eyes (tabs, Welcome,
  calendar day panel, Group index, bucket/section headers and path
  labels), inline edits, edit modals, habit-completion note edit,
  attach flows, the item content copy and the list JSON export (both
  carry an item's real text out of the app, so an ungated copy would
  defeat masking). A refusal resolves false and the caller must not show
  content. Edit paths pass their chain's `isMasked` verdict, so
  editing something visible never prompts; an eye defaults masked.
  Unmasking by setting is gated in `setPrivacy` (`visible`, or
  `inherit` from an explicit `hidden`); hiding never prompts. A new
  surface that shows masked content must go through the chokepoint —
  the suite pins that no view calls it unawaited or touches
  `revealPrivacyKey`.
- **What the check proves, exactly**: there is no server, so no
  attestation verification, no signature check against a stored
  public key, no server-issued challenge. A reveal runs
  `navigator.credentials.get` with `userVerification:'required'`
  against the enrolled credential id and accepts only that credential
  back with the UV flag (0x04) set in authenticatorData. Enrolment is
  platform-only, `attestation:'none'`, resident key preferred, and
  holds `getAuthenticatorData()` to the UV check where the browser
  exposes it. This stops casual hands on an unlocked device; it is
  not a boundary against developer tools, storage edits, or reading
  the data where it rests. Never describe it as more.
- One success opens a **ten-minute window** (`GATE_WINDOW_MS`,
  in memory only); concurrent callers share the pending prompt.
  The window governs asking, not reveal lifetime — the idle minute
  and tab switch are unchanged — but re-locking clears reveals and
  repaints, so a reveal made at 9:59 does not outlive the gate.
  Disabling or removing the credential verifies again even inside
  the window; re-enabling proves the credential still answers.
  Removing deletes the local record only; the passkey stays in the
  platform store until the user deletes it there.
- Enrolment is **per origin**: `rp.id` defaults to the host, so
  `delaclaw.com` and `dev.delaclaw.pages.dev` enrol separately, and
  an installed PWA is its own context again on some platforms.
  Clearing site data removes the gate — the locked-out path, stated
  here and in docs, deliberately not a UI hint for borrowers.
- **The extension never reveals.** It cannot read the app's
  device-local gate state or run WebAuthn for the app's origin from a
  popup, so its eye was removed outright: the worker strips masked
  names to dots and revealing happens in the app, gate or no gate.
- `window.__dlcPrivacyGate` is lock-only test surface (state +
  expire the window); nothing exposed can open the gate.

## What masking does not touch

- Google Calendar sync reads no flag: hidden TODOs, habits, events and
  birthdays mirror under their real titles, and the shared-item
  calendar fingerprints exclude the flag. Changing that is a product
  decision with a migration of already-synced titles, not a renderer
  tweak.
- Sharing an item stamps its origin bucket's **name and bucket id** on the group item, hidden bucket included, by decision — receivers route arrivals by them and the Routing pane shows the name plainly. The bucket, its other items and its flag never travel; only that name and id, frozen at share. A receiver's own hidden routing target stays dots with its eye, and routed items mask on arrival.
- Storage, backup, export, sharing payloads, attachment grants and
  counts are untouched — exports are not gated either (his earlier
  decision stands; the gate guards screens, not files the user asks
  for). Google Calendar sync and delegated agents (coming-soon, no
  connection exists) likewise: the gate is not a boundary for them. A masked item still counts, still syncs, still
  nags on schedule — only its words are absent.
- Identity changes carry `normalizePrivacy(row.privacy)` onto the new
  personal row: share, bulk share, unshare, keep-copies, copy to
  personal, events included. Dropping it would unmask something the
  user hid as a side effect of an unrelated action.
- Setting a flag is one checked write, pending-guarded per key, then a
  reload of that table and a repaint of every view. A failed write
  toasts; it never paints as masked while storage says otherwise.
