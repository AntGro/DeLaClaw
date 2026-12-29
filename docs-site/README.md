# DeLaClaw

> A personal command center you own.

DeLaClaw is a no-build, self-hosted personal dashboard. It runs entirely in the browser as vanilla JavaScript ES modules, with pluggable backends — Google Drive, local SQLite, or in-memory demo.

## Features

- **Today** — Aggregated daily view: focus TODOs, due habits, memory reviews, upcoming birthdays, and a rolling 7-day Coming Up calendar
- **TODOs** — Categorised to-do lists with snooze, priority, deadlines, file attachments, and sharing
- **Habits** — Recurring habit tracker with calendar view, streak stats, file attachments, and sharing
- **Memory** — Spaced-repetition flashcards, [text and theatre revision](texts.md), and [PAO number grids](memory.md) with a per-deck letter code
- **Lists** — Shareable lists for anything that doesn't fit elsewhere, with file attachments (Google Drive)
- **Calendar** — [Month, week, day and year views](calendar.md) of TODOs, habits, birthdays and your own events (events with file attachments; birthday reminders with avatar photos)
- **Sharing** — Share TODOs, habits, list items, and events item by item with groups via shared Drive folders, and talk in a group conversation kept in the same folder (newest 200 messages, read receipts always on, polling rather than push). Group management lives on the Group tab
- **Privacy masking** — Hide an item, bucket or section on screen behind a fixed placeholder, revealed one at a time for the session only ([how it works, and its limits](privacy-masking.md))
- **Google Calendar sync** — Optionally mirror habits, TODOs, birthdays, and events to a dedicated Google Calendar

## Highlights

- PWA — install on any device, works offline via service worker + IndexedDB cache
- Internationalised — English, French, Spanish
- Dark and light themes
- Drag-and-drop reorder and inline editing where items have an order of their own — TODOs, Habits, Memory and Lists; Today and Calendar are aggregates, so they edit in place but have nothing to reorder. Alt+Left/Right switches tabs anywhere
- AI-agent friendly — CODEMAP dependency index + feature contracts for safe automated edits

## Getting started

Head to the [Setup Guide](setup.md) to pick a backend and start using DeLaClaw in under 60 seconds.

## Philosophy

- No DeLaClaw accounts, no subscriptions, no advertising or cross-site tracking. The one exception to name plainly: `index.html` loads the Cloudflare Web Analytics beacon (aggregate page views, no cookies), on the hosted site and in a self-served copy alike unless you remove the tag — see [Privacy](privacy.md)
- Your data stays yours — self-host on Google Drive (free) or run locally
- Zero build step — serve the files over HTTP (any static server) and open `index.html`; `file://` doesn't work because ES modules are blocked by CORS
- Source-available under the PolyForm Noncommercial License 1.0.0 — free for noncommercial use

## Links

- [GitHub](https://github.com/AntGro/DeLaClaw)
- [Live app](https://delaclaw.com)
- [YouTube](https://www.youtube.com/@DeLaClaw)
