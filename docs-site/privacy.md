# Privacy

DeLaClaw is designed so that your data stays yours. This document explains what happens with your information.

## Where your data lives

DeLaClaw does not operate a central server. Depending on which backend mode you choose:

- **Google Drive**: your data is stored as JSON files in a `DeLaClaw/` folder (`DeLaClawDev/` on dev and preview builds) in your own Google Drive. Authentication uses Google Identity Services directly in the browser. No data passes through any DeLaClaw server.
- **Local (Bun + SQLite)**: your data is stored in a SQLite file on your machine.
- **Demo**: data exists only in browser memory and is lost when you close or refresh the page.

## Google scopes

DeLaClaw requests one or more Google scopes depending on your usage:

- **`drive.file`** (default) — limits access strictly to files and folders that DeLaClaw itself creates. Used for personal data storage, backups, and the sharing feature (group folders are created and accessed under this scope; joining a group grants access to that group's files only).
- **`calendar.app.created`** (optional) — limits access to calendars that DeLaClaw itself creates. Requested together with `drive.file` when you connect Google Drive; it is optional at consent, and you can decline it and enable Calendar sync later from Settings. DeLaClaw creates a dedicated calendar — `DeLaClaw` on delaclaw.com, `DeLaClawDev` on dev/preview builds — and writes events for your habits, TODOs, birthdays, and your own calendar events. It does not read or modify any other calendar.

You can revoke any of these scopes at any time from your Google Account permissions page. Calendar sync can be disabled independently in Settings: this deletes all events from the DeLaClaw calendar (the empty calendar itself is kept so it can be reused if you re-enable sync).

## Sharing and user-to-user data exchange

DeLaClaw offers an optional sharing feature that lets you exchange TODOs, habits, lists, and events with other users via shared Google Drive folders. When you use sharing:

- You explicitly choose which items to share and with whom by creating sharing groups and inviting members by email.
- Shared data (group metadata, shared TODOs, habits, lists, and events) is stored in shared Google Drive folders that all group members can access.
- Files attached to a shared item are the exception: they stay in the uploader's own Google Drive, and the app grants each group member reader access to those specific files only — they are never copied into the group folder. Unsharing the item revokes that access.
- Access is controlled by Google Drive's own folder permissions: the creator shares the group folder with its members, and joining a group requires an invite code issued by the creator.

Sharing is entirely opt-in. If you do not enable sharing, no data is exchanged with other users.

## What DeLaClaw does not do

- **No telemetry.** The app sends no data to any DeLaClaw-operated service.
- **No cookies.** DeLaClaw does not set any cookies.
- **No third-party tracking.** No Google Analytics, no Meta Pixel, no advertising scripts.
- **No user accounts on our side.** There is no DeLaClaw account system. Authentication is handled entirely by your chosen backend (Google OAuth, or none for local/demo).

## Analytics

The hosted version at `delaclaw.com` includes **Cloudflare Web Analytics**, a privacy-focused analytics service that collects aggregate page-view metrics (no cookies, no client-side state, no personal data, no cross-site tracking). See [Cloudflare's privacy policy](https://www.cloudflare.com/privacypolicy/).

DeLaClaw also keeps a `daily_visits` record in your own database — a single row counting the days you opened the app, your current day streak, your longest streak, and the dates of your first and most recent visit — to power the usage statistics shown in Settings. This data stays entirely in your chosen backend — it is never sent to any external service.

## What is stored in your browser

DeLaClaw uses browser-standard storage mechanisms for local preferences:

- **localStorage**: theme preference, language, active tab, stay-connected backend choice (URL and mode only — no credentials are stored), sharing preferences, and tab visibility/order settings.
- **IndexedDB**: offline cache of your database tables, scoped by backend mode and account. It serves read-only data when the network is unavailable and lets the app start while offline; it is refreshed on every successful sync and otherwise stays in your browser until you clear your browser's site data.
- **Service Worker cache**: static app assets (HTML, CSS, JS, icons) for offline loading. Versioned and replaced on each update.

None of this data leaves your browser.

## External requests

When using DeLaClaw, your browser makes requests to:

- **Google Identity Services** (`accounts.google.com/gsi/client`) (if using Google Drive mode): OAuth token flow for Drive and Calendar authentication. Subject to [Google's privacy policy](https://policies.google.com/privacy).
- **Google Drive API** (`www.googleapis.com`) (if using Google Drive mode): reading and writing your data files and shared folders. Subject to [Google's privacy policy](https://policies.google.com/privacy).
- **Google Calendar API** (`www.googleapis.com/calendar/`) (if Calendar sync is enabled): creating and updating events in the dedicated DeLaClaw calendar. Subject to [Google's privacy policy](https://policies.google.com/privacy).
- **Google APIs** (`apis.google.com`) (if using Google Drive mode): the Google API client library, loaded to power the Google Picker used when joining a sharing group. Subject to [Google's privacy policy](https://policies.google.com/privacy).
- **Google OAuth** (`oauth2.googleapis.com`) (if using Google Drive mode): revoking the access token when you disconnect. Subject to [Google's privacy policy](https://policies.google.com/privacy).
- **Google Static** (`www.gstatic.com`): Google Identity Services scripts used during Google Drive authentication, and the DM Sans font files. Subject to [Google's privacy policy](https://policies.google.com/privacy).
- **Google Fonts** (`fonts.googleapis.com`): to load the DM Sans typeface. Subject to [Google's privacy policy](https://policies.google.com/privacy).
- **Cloudflare Web Analytics** (`static.cloudflareinsights.com`): aggregate page-view metrics on the hosted version (no cookies, no personal data). Subject to [Cloudflare's privacy policy](https://www.cloudflare.com/privacypolicy/).
- **Cloudflare Pages** (`delaclaw.com`, `dev.delaclaw.pages.dev`): serves the static app files for the hosted version and the development preview. Subject to [Cloudflare's privacy policy](https://www.cloudflare.com/privacypolicy/).

No other external requests are made.

## Data sharing with third parties

DeLaClaw does not sell, share, or transfer any user data to third parties for any purpose, including advertising, analytics, or AI training. The only data exchange is user-to-user sharing as described above, which you control entirely.

## Source code

DeLaClaw's source code is publicly available at [github.com/AntGro/DeLaClaw](https://github.com/AntGro/DeLaClaw) under the PolyForm Noncommercial License 1.0.0 — free for personal and other noncommercial use; commercial use requires permission. You can inspect exactly what the app does and modify it.

## Changes

If this policy changes, the change will be visible in the repository commit history.
