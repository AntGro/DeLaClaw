# Privacy

DeLaClaw is designed so that your data stays yours. This document explains what happens with your information.

## Where your data lives

DeLaClaw does not operate a central server. Depending on which backend mode you choose:

- **Google Drive**: your data is stored as JSON files in a `DeLaClaw/` folder (`DeLaClawDev/` on dev and preview builds) in your own Google Drive — one file per table, covering TODOs, habits, lists, calendar events, birthdays, flashcards and texts, PAO grids and their training statistics, settings, and the pointers to any sharing groups you belong to. Attachments are files in the same folder. Authentication uses Google Identity Services directly in the browser. No data passes through any DeLaClaw server.
- **Local (Bun + SQLite)**: a self-hosted backend kept in the code but **not offered on the hosted app's login screen**, so it is not currently a choosable mode there. If you run it yourself, know what it is: the Bun server has **no authentication at all and binds every network interface** (Bun's default), so anyone who can reach its port on your network can read and write the whole database. Run it only on a network you trust, or behind your own access control.
- **Demo**: data exists only in browser memory and is lost when you close or refresh the page.

## Google scopes

DeLaClaw requests one or more Google scopes depending on your usage:

- **`drive.file`** (default) — limits access strictly to files and folders that DeLaClaw itself creates. Used for personal data storage, backups, and the sharing feature (group folders are created and accessed under this scope; joining a group grants access to that group's files only).
- **`calendar.app.created`** (optional) — limits access to calendars that DeLaClaw itself creates. Requested together with `drive.file` when you connect Google Drive; it is optional at consent, and you can decline it and enable Calendar sync later from Settings. DeLaClaw creates a dedicated calendar — `DeLaClaw` on delaclaw.com, `DeLaClawDev` on dev/preview builds — and writes events for your habits, TODOs, birthdays, and your own calendar events. It does not read or modify any other calendar.

You can revoke any of these scopes at any time from your Google Account permissions page. Calendar sync can be disabled independently in Settings: this deletes all events from the DeLaClaw calendar (the empty calendar itself is kept so it can be reused if you re-enable sync).

## Sharing and user-to-user data exchange

DeLaClaw has an optional sharing feature that lets you exchange TODOs, habits, list items, and events with other people via shared Google Drive folders, and talk to each group in a conversation stored in the same folder. The limits below are the real ones, not a finished product's promises. When you use sharing:

- You explicitly choose which items to share and with whom, item by item (a bulk action can share a bucket's current items, but the bucket itself is never shared and later items are not shared automatically), by creating sharing groups and inviting members by email.
- Shared data (group metadata and the shared items) is stored in a shared Google Drive folder in the group creator's Drive. The invite grants **writer access to the whole group folder**, not read access to selected items: every member can read, change and delete every shared item in the group, whoever added it, and can reach the folder's files directly in Google Drive.
- **Members can see each other's email addresses.** The app stores only hashed member IDs and chosen pseudos in the group file, but Drive's own permission list for the folder names every member's Google account email, and any member can read it (the app itself reads it at runtime to grant attachment access). Pseudos, who marked an item done or completed a habit, and the timestamps of those actions, invites and joins are shared with the whole group. The group's creator can also set a group photo: the image is cropped and shrunk on their device, stored inside the group file itself, and shown to every member — treat it like anything else in the folder, visible to the whole group and to anyone with the folder. Snoozing a shared TODO or habit is group-wide: everyone sees it snoozed.
- Joining requires two things: Drive access to the folder and a pending invite for your account. The invite code itself only names the backend and the folder — it carries no group ID, no expiry and no secret, so treat it as a pointer, not a credential; the Drive permission and the pending invite are the gates.
- Leaving is not instant revocation. Only the folder's owner can revoke a Drive permission, so a leaver keeps folder access until the creator's app next polls and revokes it — possibly indefinitely if the creator never opens the app again. The member list can therefore understate who still has Drive access.
- Files attached to a shared item stay in the uploader's own Google Drive, and the app grants each group member reader access to those specific files only — they are never copied into the group folder. **Those grants are per file and only their owner can revoke them.** Unsharing an item revokes the group's access to the unsharer's own files on it, and nobody else's. Leaving a group, being removed from one, and deleting the group revoke none of them: a former member keeps reader access to every attachment they were granted, and their own files stay shared with the group, until each file's owner revokes the grant in Google Drive.
- The Group tab's index lists everything a group holds. It is read-only and honours your own on-screen masking, but it shows every member the same shared content.
- Sharing a TODO, habit or list item also shares where it came from: who shared it and the name and opaque id of the bucket it was shared from, hidden bucket included, frozen at the moment of sharing and stored on the item in the group file, so other members can route arrivals into their own buckets. A group's Routing view shows that name plainly, beside who shared it. Only that name and id travel — the bucket itself, its other items and its hidden setting do not, and later moves or renames on your side change nothing already stamped. Events have no bucket and carry no such stamp. Your routing rules are the opposite kind of data: a personal settings entry, synced with your own data and carried in your backups, never written to the group.
- **Group messages are plain text in the creator's Drive.** Each group has one conversation, a JSON file in the group folder, holding the newest 200 messages — text, author, send time, edit time — with no encryption of any kind, end-to-end or otherwise. Google holds it as it holds the rest of the folder, the creator owns the file, and every member can read all of it, in the app or directly in Drive. There is no DeLaClaw server in the path, which also means no push and no notifications: messages arrive when a member's app polls, every 4 seconds while the conversation is open, every 15 while the app is open elsewhere, and not at all while it is closed.
- **Read receipts are always on, with no opt-out.** Opening a conversation publishes how far you have read — one cursor row per member, in a file in the group folder, readable by every member — and the conversation shows who has seen the latest message. Your own cursor is also kept in your personal settings. If you do not want a group to know you have read it, do not open the conversation; there is no setting that opens it quietly.
- **Retention is 200 messages, and deletion is real but narrow.** Older messages are pruned automatically and there is no archive. You can edit your own messages and delete them; the group creator can delete anyone's. A deleted message leaves the file — but anyone who read it has read it, a member's offline snapshot may hold it until their next sync, and Google Drive keeps its own file version history under the creator's account, which DeLaClaw neither controls nor purges.
- **A new member sees the history, and an invitee can read before joining.** Joining shows the retained 200 messages, not just what comes after. An invite grants Drive access to the folder at once, so a pending invitee can read the conversation in Drive before they ever join in the app; the app only refuses their writes until they do.
- **Authorship is a label, not a security property.** A message names its author by hashed member ID and a snapshot of their pseudo, and that survives leaving or removal — your messages stay in the group, marked former, when you go. But every member holds writer access to the file, so outside the app a member can forge, alter or erase anyone's words, and the limits the app enforces (5,000 characters, 20 sends a minute, editing only your own) bind only the app. Treat a group as people you trust with the folder, because that is what it is.
- **Times are the sender's clock, and writes can collide.** Send times come from the sender's device and decide the order and what the 200-message prune keeps, so a wrong clock misfiles messages. Two members writing in the same second can end with one whole-file write overwriting the other; the app reconciles before uploading and on the next poll, which narrows that window to about a second and does not close it. A message whose upload failed stays visible in the sender's tab for retry and is not in the group until a flush lands.
- **Deleting a group deletes its conversation** for everyone, with the folder; leaving keeps your messages in the group and ends your access once the creator's app revokes it, on the same not-instant terms as the rest of the folder. Messages are not in backups or exports — those carry your group pointers and your personal read cursors, no group file — so there is no copy to restore a history from.
- Backups and exports contain your personal tables, including group pointers (folder and file IDs) and shared-item pointer rows, but not the shared items' content or any group's messages, which live in the group folders. A backup file is plain JSON: whoever holds it can read everything in it, masked or not.

Sharing is entirely opt-in. If you do not enable sharing, no data is exchanged with other users.

## The built-in announcements group

The Group tab always shows one built-in group that is not a sharing group: it has no Drive folder, no members, and nothing you can share into it. Its announcements and tips ship inside the app itself — reading them makes no network request, and a new announcement arrives only with an app update. The only state is yours: how far you have read and which tips you have marked as seen, stored in your personal settings and synced with your own data like the rest of it (in demo mode it stays in your browser's local storage). Nothing about your reading is sent to DeLaClaw or to anyone else — there is no DeLaClaw server to send it to. An announcement may link to a poll hosted on Google Forms; following the link opens Google Forms in your browser, where Google's own terms and privacy policy govern anything you submit there.

## On-screen privacy masking

[Privacy masking](privacy-masking.md) hides chosen content on your screen behind dots until you reveal it. It is a screen-share and shoulder-surfing feature, and nothing more:

- The data is unchanged and unencrypted in your Drive. By default there is no password on the reveal eye; anyone holding your unlocked device can tap it. An optional per-device biometric gate (Settings, General) can ask the device to verify you — Face ID, Touch ID, fingerprint, or the device PIN — before revealing, for ten minutes at a time. It is a gate, not encryption: it stops casual hands, not a determined person with your unlocked device, and it changes nothing at rest. Enrolment stores only a passkey credential id in this browser's localStorage; it never leaves the device, and no biometric data is ever accessible to the app — the platform does the check and reports only success or failure.
- **Google Calendar sync ignores masking.** A hidden event, TODO, habit or birthday still syncs to the DeLaClaw calendar under its real title. If that calendar is visible to other people, masking in DeLaClaw protects nothing on it.
- **Exports and backups carry real names and real text**, masked or not.
- **Memory is not covered**: decks, flashcards, texts and PAO grids have no privacy setting.
- **Group messages are not covered**: a conversation has no masking setting and the biometric gate does not guard it. Outside the conversation only an unread count shows — no preview, no toast — but opening it shows the words.
- For a shared item the flag is yours alone — it masks your screens only; other members keep seeing the item, and the group file never changes.
- Structure still shows: counts, dates, colours and the shape of your sections remain visible.

## Deleting your data

Settings offers account deletion for the Drive backend. It deletes the groups you created (for all their members), leaves the groups you joined, deletes the synced DeLaClaw calendar, then permanently deletes your personal DeLaClaw folder and its files, and revokes the OAuth token. Any step failing aborts the flow so you can retry. What it cannot do: revoke attachment grants other people own (files they shared with you stay shared by them), remove copies other members kept, or erase backups you downloaded or pushed to a backups folder — delete those yourself. Browser storage (below) is cleared through your browser's site-data controls. You can also revoke DeLaClaw's Google scopes at any time from your Google Account permissions page; that stops future access but deletes nothing.

## What DeLaClaw does not do

- **No DeLaClaw telemetry.** The app sends no data to any DeLaClaw-operated service — there isn't one. The app does load Cloudflare Web Analytics (below), and opening an install video loads YouTube; both are listed under External requests rather than waved away.
- **No cookies.** DeLaClaw does not set any cookies.
- **No third-party tracking.** No Google Analytics, no Meta Pixel, no advertising scripts.
- **No user accounts on our side.** There is no DeLaClaw account system. Authentication is handled entirely by your chosen backend (Google OAuth, or none for local/demo).

## Analytics

The app includes **Cloudflare Web Analytics** — the tag is in `index.html` unconditionally, so a self-served copy loads it too unless the tag is removed. It is a privacy-focused analytics service that collects aggregate page-view metrics (no cookies, no client-side state, no personal data, no cross-site tracking). See [Cloudflare's privacy policy](https://www.cloudflare.com/privacypolicy/).

DeLaClaw also keeps a `daily_visits` record in your own database — a single row counting the days you opened the app, your current day streak, your longest streak, and the dates of your first and most recent visit — to power the usage statistics shown in Settings. This data stays entirely in your chosen backend — it is never sent to any external service.

## What is stored in your browser

DeLaClaw uses browser-standard storage mechanisms for local preferences:

- **localStorage**: theme preference, language, active tab, stay-connected backend choice (URL and mode), sharing preferences, tab visibility/order settings, the optional biometric gate's passkey credential id (device-local, never sent anywhere), and — for the Drive backend — **the Google account email you signed in with** (`claw_drive_email`), kept so re-authentication can skip the account chooser.
- **sessionStorage**: for the Drive backend, **your Google OAuth access token**, with its expiry and granted scopes, so a page refresh within the token's roughly one-hour life does not re-prompt you. It is a real credential: anyone with access to that browser tab's storage while it is valid could use it within the scopes you granted. It is not a password and no password is ever stored, but "no credentials are stored" would be false, so this policy does not say it.
- **IndexedDB**: an offline snapshot of your database tables, scoped by backend mode and account — and, when sharing is in use, **a mirror of your shared groups too: the group metadata, the shared items' content, each group's conversation and read cursors as last synced, and the current member IDs**, so shared items and conversations render read-only offline. Group messages therefore sit unencrypted in every member's browser storage as well as in the creator's Drive, until the snapshot is replaced or the site data cleared. It serves read-only data when the network or sign-in is unavailable; it is refreshed on successful syncs and otherwise stays in your browser, unencrypted, until you clear your browser's site data.
- **Service Worker cache**: static app assets (HTML, CSS, JS, icons) for offline loading. Versioned and replaced on each update.

DeLaClaw sends none of this anywhere; it is readable by anyone with access to your unlocked browser profile.

## External requests

When using DeLaClaw, your browser makes requests to:

- **Google Identity Services** (`accounts.google.com/gsi/client`) (if using Google Drive mode): OAuth token flow for Drive and Calendar authentication. Subject to [Google's privacy policy](https://policies.google.com/privacy).
- **Google Drive API** (`www.googleapis.com`) (if using Google Drive mode): reading and writing your data files and shared folders. Subject to [Google's privacy policy](https://policies.google.com/privacy).
- **Google Calendar API** (`www.googleapis.com/calendar/`) (if Calendar sync is enabled): creating and updating events in the dedicated DeLaClaw calendar. Subject to [Google's privacy policy](https://policies.google.com/privacy).
- **Google APIs** (`apis.google.com`) (if using Google Drive mode): the Google API client library, loaded to power the Google Picker used when joining a sharing group. Subject to [Google's privacy policy](https://policies.google.com/privacy).
- **Google OAuth** (`oauth2.googleapis.com`) (if using Google Drive mode): revoking the access token when you disconnect. Subject to [Google's privacy policy](https://policies.google.com/privacy).
- **Google Static** (`www.gstatic.com`): Google Identity Services scripts used during Google Drive authentication. Subject to [Google's privacy policy](https://policies.google.com/privacy).
- **Google Fonts** (`fonts.googleapis.com` for the stylesheet, `fonts.gstatic.com` for the font files themselves): to load the DM Sans typeface. Subject to [Google's privacy policy](https://policies.google.com/privacy).
- **Google Picker frames** (`docs.google.com`, `content.google.com`, and `content.googleapis.com`) (if you join a sharing group through the file picker): the picker dialog Google renders for selecting the group folder's files. Subject to [Google's privacy policy](https://policies.google.com/privacy).
- **YouTube** (`www.youtube.com`): the install-help modal embeds a YouTube video and plays it with autoplay when you open it, and the documentation's setup page embeds the same videos. Loading an embed tells YouTube your IP address and browser details and is subject to [Google's privacy policy](https://policies.google.com/privacy); YouTube may set its own cookies in that frame. Nothing loads from YouTube until you open the modal or that docs page.
- **Cloudflare Web Analytics** (`static.cloudflareinsights.com`): aggregate page-view metrics (no cookies, no personal data). Subject to [Cloudflare's privacy policy](https://www.cloudflare.com/privacypolicy/).
- **Cloudflare Pages** (`delaclaw.com`, `dev.delaclaw.pages.dev`): serves the static app files for the hosted version and the development preview. Subject to [Cloudflare's privacy policy](https://www.cloudflare.com/privacypolicy/).
- **GitHub Pages** (`antgro.github.io`) (only if you use Speak your lines in text revision): downloads the on-device speech-recognition engine and the speech model for your text's language (French, English or Spanish; about 31 MB per language, once, then cached on the device) from DeLaClaw's own asset repo (`antgro.github.io/delaclaw-asr-assets`), which holds a verbatim copy of the tinyasr project's files. The app verifies every file against a pinned SHA-256 hash before running it. The request carries no user data — it is a plain file download, and GitHub sees your IP address as any web server would. Recognition itself runs entirely on your device: your voice is never sent anywhere. Subject to [GitHub's privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).
- **Your device's speech synthesis** (only if you use the full audio run in text revision): the scene's lines are spoken by your device's own built-in voices — the other roles' lines, and in listen-only mode your own lines too. The text is handed to the operating system's speech synthesis on the device itself — nothing is downloaded for it and nothing is sent anywhere.
- **GitHub Pages** (`antgro.github.io`) (only if you select the Pocket engine in the full audio run and confirm its download): downloads the on-device Pocket TTS voice model for your text's language (French, English or Spanish; about 113–139 MB, once, then cached on the device) and the ONNX Runtime Web inference runtime (about 11 MB, once) from DeLaClaw's own asset repo (`antgro.github.io/delaclaw-asr-assets`), which holds a verbatim copy of the upstream files. The app verifies every file against a pinned SHA-256 hash before running it. The requests carry no user data — they are plain file downloads, and GitHub sees your IP address as any web server would. Synthesis itself runs entirely on your device: the lines are synthesised by the downloaded model on the device, and no text or audio is sent anywhere. Subject to [GitHub's privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

The app itself makes no other external requests. Two flows hand you over to someone else on purpose, and only when you ask:

- **AI import prompts.** Some import flows build a prompt for you to copy and offer links to ChatGPT, Claude, Mistral and Muse. DeLaClaw sends them nothing — the prompt reaches a service only if you paste it there, under that service's own policy, and it can contain whatever data the prompt includes (for example the material you are importing or, in some flows, existing names so the result can match them). Read the prompt before pasting it.
- **Links you open** — attachment links to Google Drive, URLs stored on your own items — go wherever they point.

## Data sharing with third parties

DeLaClaw does not sell, share, or transfer any user data to third parties for any purpose, including advertising, analytics, or AI training. The only data exchange is user-to-user sharing as described above, which you control entirely.

## Source code

DeLaClaw's source code is publicly available at [github.com/AntGro/DeLaClaw](https://github.com/AntGro/DeLaClaw) under the PolyForm Noncommercial License 1.0.0 — free for personal and other noncommercial use; commercial use requires permission. You can inspect exactly what the app does and modify it.

## Changes

If this policy changes, the change will be visible in the repository commit history.
