# DeLaClaw

A personal life OS that runs in the browser. Your data lives in your Google Drive — no DeLaClaw account, no server, no SaaS. You sign in with Google; that is the only account involved.

[![Tests](https://github.com/AntGro/DeLaClaw/actions/workflows/test.yml/badge.svg)](https://github.com/AntGro/DeLaClaw/actions/workflows/test.yml)
[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/License-PolyForm_Noncommercial_1.0.0-blue.svg)](LICENSE)
[![Live Demo](https://img.shields.io/badge/demo-delaclaw.com-454dc6)](https://delaclaw.com)

<p align="center">
  <a href="https://delaclaw.com"><img src="screenshots/clawderlos.svg" alt="Clawderlos, the DeLaClaw mascot" width="240"></a>
</p>

<p align="center"><sub>Clawderlos, the DeLaClaw mascot — designed from a drawing by Clémence Grosnit</sub></p>

<p align="center">
  <picture>
    <source media="(max-width: 768px)" srcset="screenshots/today-scroll-iphone.svg">
    <img src="screenshots/today-scroll.svg" alt="DeLaClaw Today dashboard">
  </picture>
</p>

## What it does

DeLaClaw is a single-page productivity dashboard that runs entirely in the browser. Sign in with Google and your data is stored as JSON files in your own Google Drive — your personal files are never accessed. No API keys, no database, no backend to maintain.

### Modules

| Module | Description |
|---|---|
| **Today** | Daily briefing: focus TODOs, due habits, memory reviews, upcoming birthdays, stats, and Coming Up — a rolling 7-day calendar strip (today plus the next six days) |
| **TODOs** | Categorized tasks with 5 priority levels, due dates, snooze, drag-and-drop reordering, file attachments (Google Drive) |
| **Habits** | Recurring habits with structured scheduling rules (free-text rules survive only on legacy habits, and are not offered for new ones), completion tracking and history, snooze, file attachments (Google Drive) |
| **Calendar** | Month, week, day and year views bringing together TODOs, habits, birthdays and your own events, with per-type filters and a day panel for the selected date. Events are timed, spanning several days if needed (stored as instants with the IANA timezone they were entered in, rendered in the viewer's) or all-day over an inclusive date range, never converted, with file attachments (Google Drive) |
| **Memory** | Spaced repetition (FSRS algorithm) with deck organization, text memorization, and PAO number grids with a per-deck letter code and reflex/scene/long-number training |
| **Lists** | General-purpose checklists with file attachments (Google Drive) |
| **Group** | Each group under a one-line header (member and shared-item counts, shed by width) in four subviews — Items, a read-only index of what the group holds, rows clicking through to each item's own tab; Routing, your personal rules for where a member's TODOs, habits and list items land, by the bucket they were shared from, instead of Shared; Messages, a group conversation in bubbles in the group folder (newest 200 kept, read receipts always on, no push — it polls); Members, the roster and invites. Pinned first in the sidebar sits a built-in announcements group that is no one's Drive folder: release news and tips from the mascot, bundled with the app, read-only |

### Capabilities

- **Google Drive storage**: data saved as per-table JSON files in a `DeLaClaw/` folder in your Drive
- **Google Calendar sync**: optionally mirror habits, TODOs, birthdays, and events to a dedicated Google Calendar
- **Privacy masking**: hide an item, bucket or section on screen — a fixed placeholder replaces the content outright, checkboxes and dates keep working. An eye reveals an item, or a bucket/section with its whole subtree; reveals accumulate within the session, are never persisted, and re-hide after 60 seconds without a new reveal or on tab switch. Memory is not covered, and neither are group messages — a conversation reads plainly or not at all. Shared items hide per member — the flag never reaches the group, though sharing does stamp the origin bucket's name, hidden or not, so receivers can route by it. An optional per-device, per-site biometric gate (Face ID / Touch ID / fingerprint via WebAuthn, ten-minute unlock window) can guard reveals — a gate against casual hands, not encryption ([docs](docs-site/privacy-masking.md))
- **Nested sections**: TODOs, Habits, Lists and Memory decks organize buckets under nested sections
- **Offline fallback**: when Drive is unreachable, the app boots read-only from an IndexedDB snapshot of the last synced data
- **Backup and restore**: export your data (the personal tables, plus the joined-group list's metadata; shared item payloads stay in the group folders) as one JSON file, and restore from a file or pasted text
- **Batch and AI-assisted import**: TODOs and Habits import from JSON, either uploaded or produced by copying a prompt to an external LLM chat and pasting the result back, with a review step before anything is created
- **Tab order and visibility**: reorder or hide tabs in Settings
- **File attachments are Google Drive only**: uploading needs the Drive adapter, so attachments are absent in Demo (and in the hidden Local backend)
- **PWA**: installable on mobile and desktop via service worker with network-first caching
- **Dark and light themes** with automatic OS preference detection
- **Internationalization**: English, French, Spanish
- **Drag-and-drop** reordering across the item views
- **Keyboard shortcuts** for common actions
- **Zero frameworks**: vanilla JavaScript with ES modules, no build step

## Gallery

Generated replicas of the app, not screenshots. The tour below switches between tabs; the second replica is text revision, its masked lines revealing in order.

<p align="center">
  <picture>
    <source media="(max-width: 768px)" srcset="screenshots/tour-iphone.svg">
    <img src="screenshots/tour.svg" alt="Switching between tabs">
  </picture>
</p>

<p align="center"><sub>A guided tour switching between tabs</sub></p>

<p align="center">
  <picture>
    <source media="(max-width: 768px)" srcset="screenshots/revision-text-anim-iphone.svg">
    <img src="screenshots/revision-text-anim.svg" alt="Text revision mode">
  </picture>
</p>

<p align="center"><sub>Text revision: masked lines revealing in order</sub></p>

## Quick start

### Google Drive

1. Open [delaclaw.com](https://delaclaw.com)
2. Click "Connect with Google"
3. Sign in with your Google account — DeLaClaw creates a `DeLaClaw/` folder in your Drive with one JSON file per table
4. All data syncs automatically; no API keys or database setup needed

### Demo (no setup)

1. Open [delaclaw.com](https://delaclaw.com)
2. Click "Try the demo" and choose a dataset
3. All data lives in memory and resets on refresh

See [docs-site/setup.md](docs-site/setup.md) for detailed instructions.

## Architecture

Single-page application with no build step. The browser loads ES modules directly.

```
index.html              Shell: login gate, tab navigation, all views
style.css               All styles (dark + light themes, responsive)
js/
  main.js               App bootstrap, view switching, settings, footer
  state.js              Centralized state and constants
  db.js                 Adapter abstraction with Proxy-based activity tracking
  adapters/
    demo.js             In-memory adapter with sample data
    drive.js            Google Drive adapter (in-memory + per-table JSON persistence)
    drive-backup-policy.js  Pre-migration backup policy (pure)
    rest.js             Local backend adapter (Bun + SQLite)
    offline-cache.js    IndexedDB cache behind the read-only offline fallback
  calendar.js           Calendar views (month/week/day/year)
  calendar-pure.js      Pure calendar date/expansion logic
  calendar-sync.js      Google Calendar sync
  events.js             Calendar events (timed + timezone, or full-day) and their CRUD modals
  welcome.js            Today dashboard
  todos.js              TODO management
  habits.js             Habit tracking
  frequency-rule.js     Pure habit scheduling rules (next-due computation)
  pending-next-due.js   Per-habit in-flight next-due publish tracking (pure)
  flashcards.js         Flashcard SRS, text memorization, PAO grids
  pao-pure.js           PAO letter code, import/export, training planning (pure)
  scene-parse.js        Scene script parsing for text memorization (pure)
  birthdays.js          Birthday views and modals (Calendar and Today)
  lists.js              Checklists
  attachments.js        File attachments: upload queue, chips, Drive grants (Lists, TODOs, Habits, events)
  sections-pure.js      Nested-section tree logic for TODOs, Habits and Lists (pure)
  privacy-pure.js       On-screen privacy masking: inheritance and session reveals (pure)
  privacy.js            Privacy masking UI: placeholder, eye, three-state popover
  privacy-gate.js       Optional per-device biometric gate in front of reveals (WebAuthn)
  privacy-gate-pure.js  The gate's pure decisions: window, record, UV flag (pure)
  groups.js             Group tab: Items / Routing / Messages / Members
  group-messages.js     Group conversation engine: flat log, gates, read receipts (transport-free)
  announcements.js      The built-in announcements group: bundled announcements and tips, reader state
  bucket-picker.js      Shared bucket picker: colour dots, masked paths, eyes
  sharing.js            Sharing factory (selects the adapter by backend)
  sharing-ui.js         Sharing and group UI
  avatar-crop.js        Shared avatar crop picker (photo → JPEG data URL, 384×384 by default, 192×192 for group and birthday avatars)
  sharing-drive.js      Drive-backed sharing transport
  sharing-interface.js  Sharing adapter interface
  sharing-envelope.js   Invite-code envelope encoding
  sharing-file-reconcile.js  Sharing file reconciliation engine
  sharing-mutation-queue.js  Queued sharing mutations
  shared-pointers.js       Shared-pointer grace period and duplicate repair
  shared-routing.js     Shared-item routing: origin stamp, personal rules, landing resolver
  agents-ui.js          Settings > Agents pane
  daily-visits.js       Daily-visit aggregate tracking (pure)
  drive-folders.js      Environment-aware Drive folder names
  import-pure.js        Batch-import parsing helpers (pure)
  todo-import.js        TODO validation for batch import
  habit-import.js       Habit validation for batch import
  batch-import.js       Shared batch-import building blocks
  llm-services.js       External LLM chats the import flows link to, and their buttons
  delegation.js         CSP-safe event delegation
  i18n.js               Translation strings (en/fr/es)
  icons.js              Lucide icon rendering
  utils.js              Shared utilities
  item-utils.js         Drag-and-drop, inline editing
  refresh-cooldown.js   The one refresh gate: trailing runs, external changes held during interactions
  backend-logos.js      Backend brand icons (SVG)
  hero.js               Landing page animations
  logo.js               Logo animation engine
  bootstrap.js          Extracted inline init script (CSP-safe)
  sw-register.js        Service worker registration (CSP-safe)
  version.js            Auto-generated version constant
  demo-chooser.js       Demo dataset selector
  demo-data.js          Sample data for demo mode
sw.js                   Service worker (network-first + precache)
```

The adapter pattern (`db.js`) means the app logic never touches the storage directly. Each adapter exposes the same `.from(table).select()/.insert()/.update()/.delete()` interface.

Deleting a category deletes its items, explicitly, on every backend. Only the Local SQLite schema enforces foreign keys, with `ON DELETE CASCADE` on the category/deck keys — a backstop no delete relies on, since Drive and Demo have no FK enforcement at all. The app deletes TODO, habit and list items explicitly before their category or list, and a deck's contents explicitly before the deck: `deleteDeckContents` removes flashcards, texts with their progress, drafts targeting the deck, and PAO entries (PAO stats are the caller's checked first step). Shared-item deletion propagates to the group in the background from the category-delete pass, and a failure restores the local rows.

See [docs-site/architecture.md](docs-site/architecture.md) for details.

## Testing

```bash
bun tests/tests.js
```

Tests covering unit logic, adapter compliance, import/export, and structural checks (XSS escaping, generated-index freshness). All tests must pass before pushing to `dev`.

## License

[PolyForm Noncommercial 1.0.0](LICENSE) — see [NOTICE](NOTICE) for the attribution request.

DeLaClaw is source-available, not open source. You can use, modify, and distribute it for noncommercial purposes under the terms of the PolyForm Noncommercial License 1.0.0. Commercial use requires a separate license from the copyright holder. Versions released before the switch on 23 October 2026 (v2.30.2) were distributed under AGPL-3.0 and remain available under those terms.

## Third-party

- [Lucide](https://lucide.dev) icons (ISC License), embedded in `js/icons.js`
- [DM Sans](https://fonts.google.com/specimen/DM+Sans) font (SIL Open Font License 1.1), loaded from Google Fonts, with a subset embedded in the generated replicas; DM Mono is only named in the app's monospace font stack (the docs site loads it)
- Google Identity Services and the Google API client (Google APIs Terms of Service), on Google's CDN per its terms
- Cloudflare Web Analytics beacon
- Brand marks: theSVG and Dashboard Icons files in `icons/brand/`, plus the ChatGPT, Claude, Mistral and Muse marks embedded in `js/llm-services.js` — trademarks of their respective owners
- Docs site only, from jsDelivr: Docsify, docsify-themeable, Prism.js and Mermaid (all MIT)
- Clawderlos, the mascot — designed from a drawing by Clémence Grosnit

See [Attributions](docs-site/attributions.md) for full details.
