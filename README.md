# DeLaClaw

A personal life OS that runs in the browser. Your data lives in your Google Drive — no account, no server, no SaaS.

[![Tests](https://github.com/AntGro/DeLaClaw/actions/workflows/test.yml/badge.svg)](https://github.com/AntGro/DeLaClaw/actions/workflows/test.yml)
[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/License-PolyForm_Noncommercial_1.0.0-blue.svg)](LICENSE)
[![Live Demo](https://img.shields.io/badge/demo-delaclaw.com-454dc6)](https://delaclaw.com)

<p align="center">
  <a href="https://delaclaw.com"><img src="screenshots/clawderlos.svg" alt="Clawderlos, the DeLaClaw mascot" width="240"></a>
</p>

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
| **Today** | Daily briefing: focus TODOs, due habits, memory reviews, upcoming birthdays, stats |
| **TODOs** | Categorized tasks with 5 priority levels, due dates, snooze, drag-and-drop reordering, file attachments |
| **Habits** | Recurring habits with flexible scheduling (structured rules + free text), completion tracking, streaks, file attachments |
| **Memory** | Spaced repetition (FSRS algorithm) with deck organization, text memorization, and PAO number grids with a per-deck letter code and reflex/scene/long-number training |
| **Calendar** | Month, week, day and year views bringing together TODOs, habits, birthdays and your own events (timed events can run past midnight, with file attachments), with per-type filters |
| **Lists** | General-purpose checklists with file attachments (Google Drive) |
| **Group** | [COMING] Sharing-group management: members, invites, shared-item counts |

### Capabilities

- **Google Drive storage**: data saved as per-table JSON files in a `DeLaClaw/` folder in your Drive
- **Google Calendar sync**: optionally mirror habits, TODOs, birthdays, and events to a dedicated Google Calendar
- **Privacy masking**: hide an item, bucket or section on screen — a fixed placeholder replaces the content outright, checkboxes and dates keep working, and an eye reveals one thing at a time for the session only. Shared items hide per member, so your choice never reaches the group ([docs](docs-site/privacy-masking.md))
- **PWA**: installable on mobile and desktop via service worker with network-first caching
- **Dark and light themes** with automatic OS preference detection
- **Internationalization**: English, French, Spanish
- **Drag-and-drop** reordering across all list views
- **Keyboard shortcuts** for common actions
- **Zero frameworks**: vanilla JavaScript with ES modules, no build step

## Gallery

<p align="center">
  <picture>
    <source media="(max-width: 768px)" srcset="screenshots/tour-iphone.svg">
    <img src="screenshots/tour.svg" alt="Switching between tabs">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(max-width: 768px)" srcset="screenshots/revision-text-anim-iphone.svg">
    <img src="screenshots/revision-text-anim.svg" alt="Text revision mode">
  </picture>
</p>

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
  groups.js             Sharing-group management tab
  sharing.js            Sharing factory (selects the adapter by backend)
  sharing-ui.js         Sharing and group UI
  sharing-drive.js      Drive-backed sharing transport
  sharing-interface.js  Sharing adapter interface
  sharing-envelope.js   Invite-code envelope encoding
  sharing-file-reconcile.js  Sharing file reconciliation engine
  sharing-mutation-queue.js  Queued sharing mutations
  shared-pointers.js       Shared-pointer grace period and duplicate repair
  agents-ui.js          Settings > Agents pane
  daily-visits.js       Daily-visit aggregate tracking (pure)
  drive-folders.js      Environment-aware Drive folder names
  import-pure.js        Batch-import parsing helpers (pure)
  todo-import.js        TODO validation for batch import
  habit-import.js       Habit validation for batch import
  batch-import.js       Shared batch-import building blocks
  delegation.js         CSP-safe event delegation
  i18n.js               Translation strings (en/fr/es)
  icons.js              Lucide icon rendering
  utils.js              Shared utilities
  item-utils.js         Drag-and-drop, inline editing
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

Category/deck foreign keys use CASCADE on delete — deleting a category deletes its items.

See [docs-site/architecture.md](docs-site/architecture.md) for details.

## Testing

```bash
bun tests/tests.js
```

Tests covering unit logic, adapter compliance, import/export, and structural checks (XSS escaping, generated-index freshness). All tests must pass before pushing to `dev`.

## License

[PolyForm Noncommercial 1.0.0](LICENSE) — see [NOTICE](NOTICE) for the attribution request.

DeLaClaw is source-available, not open source. You can use, modify, and distribute it for noncommercial purposes under the terms of the PolyForm Noncommercial License 1.0.0. Commercial use requires a separate license from the copyright holder. Versions released before October 2026 were distributed under AGPL-3.0 and remain available under those terms.

## Third-party

- [Lucide](https://lucide.dev) icons (ISC License)
- [DM Sans](https://fonts.google.com/specimen/DM+Sans) font (Open Font License)

See [Attributions](docs-site/attributions.md) for full details.
