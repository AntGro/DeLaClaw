# ADR 0011: Announcements as bundled content in a synthetic group

Date: 2026-12-29 (decided and shipped 2026-12-28, v2.35–v2.37)
Status: Accepted

## Context

DeLaClaw needs a channel for release news and short how-tos that reaches every user: people who never enable sharing, demo users, and users whose groups are all someone else's. The Group tab is where a user already looks for things addressed to them, and its conversation pane is the app's one reading surface for a dated log.

The alternatives all cost something the app refuses elsewhere. A fetched feed (a JSON file on the site, or a Drive file the author writes) makes reading the news a network request, gives the app a remote content channel that must be secured and versioned, and lets content change under a build that was tested against other words. A real sharing group hosted in the author's Drive would make the author a member of every user's group list, with real folders, polls and permissions for what is a one-way notice. A separate News tab spends the scarcest UI resource — a tab — on content that changes a few times a year.

## Decision

Announcements are **bundled content rendered as a synthetic group**:

- `js/announcements.js` holds the announcements and the tips as data inside the app: stable ids, a release-date `sent_at`, and text in the app's three languages. A new announcement ships with a release, never with a network fetch; reading makes no request.
- `groups.js` pins a synthetic row (`__announcements__`) first in the Group sidebar in every mode — Drive, demo and no-adapter included. It is never an adapter group: no folder, no entry in `getAllGroups`, never polled, flushed, routed or indexed, not deletable, leavable or shareable-into, and selecting it loads no group file.
- The Announcements pane borrows the conversation UI (bubbles, runs, day separators) with no composer and no send path — a read-only notice stands where the composer would. One deliberate divergence: the log is top-anchored (the first announcement under the pane top), where real conversations anchor at the end.
- Tips are a one-at-a-time pager of short how-tos with animated simulators of the feature they teach, unseen first with the order frozen per visit, and a per-tip "seen" tick guarded until its save settles. The Tips subview owns a URL, `#groups/tips`, routed like the Settings pane hashes. A tip is a rendered surface of the app: a feature change that alters what a tip depicts updates the tip in the same ship (AGENTS.md §7).
- The only state is the reader's own: one personal settings blob (`announcements_state` — read cursor plus seen-tip ids, whole-blob, newer-wins per key) synced through the reader's own Drive; demo falls back to localStorage, read-only mode writes neither. Nothing about the reading is reported anywhere — there is no server to report it to.
- The reader state is authoritative state with a write-back, so it follows the never-write-blind rule the group files set: the load distinguishes stored / fresh / unavailable, a failed read leaves the state unavailable and blocks every write until a load has succeeded, and a failed save reverts the change it was persisting and surfaces the error — a transient failure can never erase the stored blob or present an unsaved tick as landed.
- Polls are never in-app: an announcement links out to a Google Form, which `renderMd` renders as an external link.

## Consequences

- Positive: the channel works identically for every user and every mode, offline included, with no infrastructure, no remote-content trust boundary, and no new tab.
- Positive: content is reviewed, translated and versioned with the code that renders it; a build's announcements are exactly the ones it was tested with.
- Negative: news is only as fresh as the user's app build — an announcement cannot be published, corrected or retracted between releases.
- Negative: the synthetic group is a permanent special case in the Group tab (its own subviews, its own anchor, its own unread plumbing through `updateGroupUnreadCounts`), fenced off from every adapter path by the invariants in the sharing contract.
- Neutral: read/seen state syncs per reader through their own settings, so it follows the user across devices but is invisible to the author — there are no read statistics, by construction.

## Alternatives considered

- A fetched announcements feed — rejected: a network dependency and a remote content channel for a few messages a year; content could drift from the build rendering it.
- A real group in the author's Drive — rejected: real folders, polls, permissions and a membership relationship for a one-way notice; breaks for demo and offline users.
- A dedicated News tab — rejected: a tab is the app's scarcest surface, and the Group tab's conversation pane already does this job.
