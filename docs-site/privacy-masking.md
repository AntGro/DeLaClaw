# Privacy Masking

Privacy masking hides content on screen without hiding it from you. A gift list, a medical habit, a surprise event — anything you'd rather not read out to whoever can see your screen — shows as `••••••••` until you tap an eye to reveal it. The data itself doesn't change, and neither does anything that isn't a screen: see [Honest limits](#honest-limits) before relying on this for more than it promises.

This page is about the masking feature. The legal policy is [Privacy](privacy.md).

## Three states, nearest one wins

Every item, bucket and section in TODOs, Habits and Lists carries a **Privacy on screen** setting, in its row or header actions. Calendar events and birthdays carry one too, at item level — they don't live in buckets, so there's nothing above them to inherit from. The setting has three states:

- **Inherit** — follow whatever contains it. This is the default, and it's what most rows keep.
- **Hidden** — mask the content until you reveal it.
- **Visible** — always show it, even inside something hidden.

Resolution walks outward from the item — item, bucket, section, parent sections — and the nearest explicit setting wins. Silence all the way up means visible, so a fresh account masks nothing.

A worked example. You keep a **Gifts** list and set the bucket itself to Hidden. The bucket's name and every item in it mask, because the items inherit. One item is a shared errand you don't mind anyone seeing — "Wrap everything by Friday" — so you set that item to Visible. Its own setting is nearer than the bucket's, so it shows in plain text inside an otherwise masked bucket. Later you file Gifts under a **Family** section and hide the section as well; nothing about Gifts changes, because the bucket's setting still sits closer to its items than the section's does.

The protected **General** and **Shared** buckets can't carry the setting themselves — they're the app's furniture, not yours to hide — but items inside them can be hidden one by one.

## What a masked thing looks like

Masking is real absence, not a blur. The renderers decide before they build any markup, so hidden text never reaches the page in any form — not as text, not in a tooltip, not in an accessibility label, not in a data attribute. In its place sits a fixed-width `••••••••`, fixed on purpose: a placeholder that grew with the original would leak how long the hidden name is.

Content goes; structure stays. A masked item keeps its checkbox, its dates and its place in the order, and you can still tick it, drag it and open its actions. Counts don't change. The line between the two is drawn where a leak would be: notes and attachment names mask with the item they belong to, a masked shared item keeps its shared badge but loses the group name, a masked birthday loses the photo and the turning age along with the name, and a habit's free-text frequency ("after therapy") masks because it's your own words, while a structured one stays because it's only a schedule. A masked list even wears the generic icon, since a chosen one — a gift box, say — can give away as much as a name; its colour and its place still identify it to you. A masked bucket or section masks its name everywhere that name would appear — the header, the navigation chips, and category pickers, where each segment of a path is judged on its own. A visible bucket inside a hidden section reads `•••••••• > Bucket` in a picker, so the picker stays usable without naming what you hid. Confirm dialogs follow the same rule, asking about "a hidden item" rather than naming it.

Calendar chips carry no eye of their own: a masked chip keeps its colour and its schedule — the start or end time that belongs to that day, plus the arrows that say a multi-day event runs on — and the eye waits in the day panel where there's room for it. Navigation chips are the same: the bucket or section header below them carries the eye. Everywhere an eye does appear it sits in the same place — inline beside the dots, inside the row or header, always visible — on the tabs, Today, the calendar day panel, and the Group index alike.

## Revealing, for now

A masked row or header carries an eye button, and it's the only control masking adds to the resting screen. The eye on an item reveals that item; the eye on a bucket or section reveals its whole subtree, because everything underneath passes through it. A bucket you've marked visible inside a hidden section gets an eye too, even though the bucket itself isn't masked — its path still shows dots for the section, and that eye is the section's, so tapping it reveals the section's whole subtree for the session rather than only its name. Every bucket picker carries the eye in its rows, beside the dots — the quick-adds, the edit modals, the inline edits, the section parents and Routing alike, since they are one shared picker rather than plain dropdowns (a dropdown option can't hold a button). Revealing from a picker keeps the form around it: what you had typed stays typed. The batch import is the honest exception, because its category is free text that can name a bucket that doesn't exist yet, so a bucket with any masked path segment isn't offered there at all.

Editing counts as intent, so opening an edit modal reveals that one thing — the modal has to show you the real name to let you change it, and the reveal runs on the same clock as any other. Events and birthdays carry their privacy control in that edit modal and in their day-panel row's actions cluster, the same cluster every other row has.

A reveal is for this session only, and a short one. It re-hides when you switch tabs, when the page reloads, and after a minute without another reveal — at which point the view re-renders, so the revealed text doesn't linger in the page behind your back. Nothing about a reveal is saved or synced, and there's deliberately no reveal-all: one button that unmasked everything would undo the point of hiding things separately.

## The biometric gate, if you want one

By default the eye asks nothing: masking is for shoulders and screen shares, and anyone holding your unlocked phone can tap it. If you'd rather they couldn't, Settings → General has a **biometric gate for hidden items**, off until you turn it on.

Turning it on enrols a passkey with the device itself — Face ID on an iPhone, Touch ID on a Mac, a fingerprint on Android, with the device PIN as the platform's own fallback. There is no DeLaClaw password and no server: the app stores only the credential's id in that browser, and your biometrics never leave the device's secure hardware. From then on, revealing anything hidden on that device — an eye, an edit modal, a double-click, attaching a file, even switching a setting back to Visible — asks the device to verify you first. One verification opens reveals for **ten minutes**; after that the gate re-locks and anything still revealed re-hides. The reveals themselves keep their own shorter life (a minute without another reveal, or a tab switch), so the window only decides whether you're asked again.

It is per device and per site: your phone and your laptop each enrol their own, a device you never enrolled reveals as before, and the setting never syncs. Turning the gate off or removing the credential asks for verification too. Where a browser has no platform authenticator, Settings says so plainly instead of offering a button that can't work.

Be clear about what this is. It is a gate, not encryption: your data at rest is exactly what it was, exports still see everything, and a determined person with your unlocked device and developer tools can walk around it. It exists for the ordinary case — someone borrowing your phone — and for that case it is enough.

## Search

Search asks the same question the renderers ask, so a hidden term matches nothing. Typing a masked item's text, its note, an attachment's name, or a hidden bucket's name into a search box doesn't surface it — otherwise the search box would be an oracle anyone could probe. Two things still work the way you'd expect: searching a *visible* bucket's name brings its masked items along as placeholders, and a visible item inside a hidden bucket stays findable by its own text. An item you've revealed for the session searches normally, since you've already chosen to have it on screen. Sorting by name treats a masked item as the placeholder, too — its alphabetical position would otherwise hint at where the real name sits.

## Shared items: your flag, your devices

For a shared item, the setting lives on your personal [pointer row](sharing.md), exactly like which bucket you filed it in and where it sits in the order. The group file never changes, and other members can't tell the flag exists — hiding a shared TODO hides it on your screens only, while everyone else keeps seeing it as usual. Each member makes their own choice, and yours syncs across your own devices with the rest of your personal data. The Group tab's shared-item index honours the same pointer, so an item you hid in its own tab doesn't read out in the index either.

Group messages cannot be masked at all. A message has no personal row to
carry a flag — it is a line in a log every member reads whole — so the
conversation reads no privacy state, and opening it shows it plainly,
biometric gate included. What keeps it off other screens is narrower: outside
the conversation itself, unread is only a count — on the group row, the Group
tab and the document title — never a toast, a Welcome line or a word of
preview. If the words themselves must not be seen, do not open the pane.

Buckets and sections are never shared as structures, so hiding one is a purely local decision about your own filing — with one plain exception: sharing an item stamps the name of the bucket it was shared from, hidden or not, so other members can route arrivals by it. The name and its opaque id travel; the bucket, its other items and its hidden setting do not. In a group's Routing subview that name reads plainly, beside who shared the item and how much arrived — a rule about a bucket nobody may name would be no rule at all. Your own hidden bucket, chosen as a routing target, stays masked: dots with its eye in the picker, and items routed into it mask on arrival. If arrivals seem to disappear into it, they have not vanished; they are masked where you sent them.

## Honest limits

Masking is **on-screen only**. It's for screen shares, open-plan offices and shoulders, not for keeping data from anyone who has access to it:

- **Your data is untouched.** Hidden content sits in your Drive (or your local database) in the same form as everything else. There's no encryption; the optional biometric gate guards the eye on one device, but anyone determined, with your unlocked device, can get past a gate that was built for casual hands.
- **Exports and backups see everything.** Data exports and backup files carry real names and real text, masked or not. Delegated agent access is a coming-soon placeholder — no agent connection exists today, so there is no agent to see anything; if that ships, masking will not be a boundary for it unless it is built as one.
- **Google Calendar sync is untouched.** A hidden event still syncs under its real title, and so do synced TODOs, habits and birthdays. If the synced calendar is visible to other people, masking in DeLaClaw won't protect what's on it.
- **Memory isn't covered yet.** Decks, cards, texts and PAO grids have no privacy setting in this pass.
- **Group messages aren't covered either.** No personal row, no flag: the conversation is plain when open, and only an unread count shows anywhere else.
- **Structure still shows.** Counts, dates, colours and the shape of your sections remain visible. Masking hides what things say, not that they exist.

## Data model

| Where | What |
|---|---|
| `privacy` column | Nullable text on `todos`, `habits`, `list_items`, `events`, `birthdays`, `todo_categories`, `habit_categories` and `lists`. `NULL` means inherit; the only explicit values are `'hidden'` and `'visible'`, and anything else reads as inherit |
| `js/privacy-pure.js` | The inheritance logic and the session reveal set, DOM-free so tests and the extension use the app's own rules rather than a copy |
| `js/privacy.js` | The shared UI half: placeholder, eye button, the three-state popover, and the reveal lifecycle — `revealPrivacy()` is the one chokepoint every reveal path awaits |
| `js/privacy-gate.js` | The optional per-device biometric gate: WebAuthn enrolment and verification, the ten-minute window, the Settings section |
| `js/privacy-gate-pure.js` | The gate's pure decisions — window arithmetic, the stored record, the userVerified flag — DOM-free so the suite can pin them |

## Related

- [Sharing](sharing.md) — pointer rows, per-member buckets, the Group tab index
- [Lists](lists.md) — lists, sections, items and attachments
- [Privacy](privacy.md) — the legal policy
