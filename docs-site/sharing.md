# Sharing

DeLaClaw lets you share TODOs, habits, list items, and events with other people through sharing groups, and talk to each group in a conversation kept in the group's own folder. This page explains the architecture, data flow, and security model.

This page describes the sharing implementation — built from the 14 design decisions made on 2026-09-07 (recorded in the "DeLaClaw design decisions" space, "Drive sharing" tab). Groups exist in the wild, so the file formats below are not free to break at will.

## Overview

Sharing is **decentralized**: there is no central DeLaClaw server. One user (the **creator**) hosts the shared data in a folder on their own Google Drive, and other users (**members**) connect to it via invite codes. The creator's folder is the single source of truth for all group data.

Groups are managed from the **Group** tab: the sidebar lists your groups with an Add / Join Group button, and selecting a group shows one line of header — back, its name (truncating, full name in the sidebar row), member and shared-item counts shed by width (shared items first, then the word members; the sidebar row keeps the full sentence), and the actions that belong to you (the Drive folder, invite code and rename for the creator, leave for everyone else) — over five subviews. **Items** is a read-only index of what the group holds; **[Routing](#routing-where-arrivals-land)** is where each member's arrivals land; **[Messages](#messages-the-group-conversation)** is the group's conversation; **Games** is chess, backgammon and tarot against the other member — playable when exactly two members are joined, explained when they are not; **Members** holds the roster, the invite field, and, for the creator, delete. Items is the landing view, with one exception: picking a group row that is wearing an unread count lands in Messages, since that count is presumably why you came. In Items, the index lists everything the group holds, one card per type in tab order (TODOs, habits, calendar events, list items), each wearing its tab's colour band and tinted body as Welcome's buckets do, laid out in the same adaptive grid as the other tabs — as many columns as the width honestly holds, one on a phone. Inside each type, items sit under the categories they live in on your side, in your own tree's order — flat colour-dot path headers, the same grouping Welcome uses for focus TODOs, General and Shared included — with settled items dimmed last in their category. Rows look like the items they are, and a pill appears only when a date matters — due, next due, or an event's span — since open, done and checked already read from the row itself. The index doesn't name who shared an item. Routing does, deliberately: a rule is about a person. Events have no bucket and stay one flat list, and an item whose pointer hasn't synced yet waits in a trailing “Not synced yet” group rather than pretending to be in General. Rows don't edit anything: clicking one takes you to the item in its own tab and highlights it there, because those surfaces already own editing. The index updates on its own as items sync: an item poll never rebuilds the tab — so it can't wipe an invite you're typing — and never repaints Routing.

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'background': '#fbfaf8', 'primaryColor': '#ffffff', 'primaryBorderColor': '#cbd5e1', 'primaryTextColor': '#0f172a', 'lineColor': '#334155'}}}%%
flowchart TB
    subgraph GROUP["Sharing group"]
        subgraph CREATOR["Creator (A)"]
            PA["Personal tables<br/>(Drive)"]
        end
        subgraph MEMBER["Member (B)"]
            PB["Personal tables<br/>(Drive)"]
        end
        subgraph SHARED["DeLaClaw-Shared-{groupId}<br/>(creator's Drive)"]
            direction TB
            GJ["group.json<br/>members, creator, name"]
            ITEMS["todos/habits/lists/events.json<br/>item files (plain JSON arrays)"]
            MSG["messages.json · extra_1.json<br/>the conversation and its read cursors"]
            EXTRA["extra_2/3/4.json · the game files<br/>extra_5..10.json · games.json<br/>spare placeholders · reserved, unused"]
        end
        PA -->|"direct file read/write"| SHARED
        PB -->|"shared folder read/write"| SHARED
    end
```

You can also choose a group while creating a calendar event. When sharing is ready and you belong to at least one group, Add Event shows a Group select — the same shared component the habit modal and batch import use, with "Personal (not shared)" selected by default, while quick-add popovers keep their radio list; picking a group creates the event and converts it to a shared pointer through the usual staged upload, so the group index and the calendar agree on one shared event. If that conversion fails, the event itself still exists and the toast says it stayed personal, rather than leaving you to guess.

## Concepts

**Group** — a named container that the creator creates. Each group has its own members, items, and invite codes.

**Invite code** — an opaque `DLC1.` prefixed string encoding exactly `{v, b, f}`: format version, backend type and the shared folder ID. No group ID, no expiry, no secret — base64url, not encryption. It is a pointer; access control is the Drive folder permission plus a matching pending invite. (Older drafts mentioned a local trusted-contacts allowlist. No such allowlist exists in the code; only stale comments remember it.)

**Local pointer** — when a shared item is displayed on a member's device, a minimal row exists in their local database (e.g. a `todos` row with `shared_id` + `shared_group_id` but empty `text`). The real content comes from the creator's item files at sync time.

**Shared category (`__shared__`)** — items received from others land in a protected `__shared__` category/list on the receiver's side, unless a [routing rule](#routing-where-arrivals-land) sends them to one of the receiver's own buckets. Items you share yourself stay in their current category.

**Nested sections** — TODO, Habit and List categories can be organised into nested sections, but sections themselves are never shared, and neither are buckets: sharing is per item. A bulk action can share a bucket's current items in one go, but the bucket does not become shared, items added later are not shared automatically, and each member files received items in their own tree. The section structure stays local to each member.

**Snooze** — snoozing a shared TODO or habit applies group-wide: every member sees it snoozed until the chosen date, and it wakes for everyone on that date.

**Conversation** — one flat message log per group, `messages.json`, with one read cursor per member in `extra_1.json`. A message is deliberately not a shared item: no pointer row, no bucket, no placement, no routing — every member reads the log whole. See [Messages](#messages-the-group-conversation).

**Sync intents** — each group entry keeps, per item file, two in-memory sets: locally created IDs not yet acknowledged by a successful upload (`createdIds`) and locally deleted IDs not yet acknowledged (`deletedIds`). Reconciliation consults them: a local item missing remotely is retained only with a pending create intent (otherwise it was deleted remotely and is dropped); a remote item missing locally is suppressed only with a pending delete intent (otherwise it is a remote creation and is accepted). Items present on both sides resolve by newer `updated_at`. Each upload captures the exact intents its payload represents and clears only those on success — an ID created while an upload is in flight stays pending, and failed uploads retain their intents. The logic lives in the backend-agnostic `sharing-file-reconcile.js`, shared by all file-based adapters; nothing is written to Drive, so there is nothing to prune.

## Backend-agnostic design

All sharing logic goes through an adapter interface (`sharing-interface.js`). Views (`todos.js`, `habits.js`, `lists.js`) never talk directly to a backend — they call `state.sharing.addItem()`, `state.sharing.unjoinGroup()`, etc.

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'background': '#fbfaf8', 'primaryColor': '#ffffff', 'primaryBorderColor': '#cbd5e1', 'primaryTextColor': '#0f172a', 'lineColor': '#334155'}}}%%
flowchart TB
    VIEWS["Feature views<br/>todos · habits · lists"]
    SI["Sharing interface<br/>(canonical contract)"]
    DRIVE["Drive adapter"]
    VIEWS -->|"state.sharing.*"| SI
    SI --> DRIVE
```

The adapter is validated at init time against the interface contract — a missing method is a hard error, not a silent runtime crash. Drive is the only sharing path.

## Drive ↔ Drive

The Google Drive sharing adapter is the only sharing path. Drive sharing has no server: the shared state is a folder in the **creator's** Google Drive, and every member reads and writes the same files through the Drive API. The joiner's own Drive only ever holds pointers (the `groups` personal table) with the shared folders' file IDs, plus one record per group the user created themselves (id and name — the group photo is mirrored onto the row once one is set). Access control is the Drive folder permission (writer, on the whole folder) plus a matching pending invite in `group.json`. There is no allowlist and no server to consult one.

### Storage layout

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'background': '#fbfaf8', 'primaryColor': '#ffffff', 'primaryBorderColor': '#cbd5e1', 'primaryTextColor': '#0f172a', 'lineColor': '#334155'}}}%%
flowchart LR
    subgraph CD["Creator's Drive"]
        direction TB
        CDP["My Drive/DeLaClaw/ <i>(personal)</i><br/>todos.json · habits.json<br/>lists.json · events.json · groups.json<br/>attachments/{itemId}/ <i>(item files)</i>"]
        CDS["My Drive/DeLaClaw-Shared/ <i>(shared root)</i><br/>DeLaClaw-Shared-{groupId}/<br/>group.json · todos.json · habits.json<br/>lists.json · events.json · extra_1..10.json<br/>messages.json · games.json"]
    end
    subgraph JD["Joiner's Drive"]
        direction TB
        JDP["My Drive/DeLaClaw/ <i>(personal)</i><br/>todos.json · habits.json · lists.json · events.json<br/>groups.json &#9668; <b>pointers + own-group names</b><br/>{id, folderId, fileIds} · {id, name}<br/>attachments/{itemId}/ <i>(item files)</i>"]
    end
```

_Folder names shown for production (`delaclaw.com`); dev and preview builds use `DeLaClawDev/`, `DeLaClawDev-Shared/`, etc. — see "Drive folder naming" in [Backends](backends.md)._

- `group.json` — members (hashed IDs + pseudos), creator, name, and the optional group photo the creator can set (a small JPEG stored inline as a data URL — 192×192, at most 40,000 characters — shown in the Group tab; only that exact data-URL shape is honoured — an external URL or any other value is ignored. Photos stored under the earlier 384×384 size, up to the previous 150,000-character ceiling, are still shown; the creator's app quietly shrinks them to the current size when it loads the group)
- `todos.json` / `habits.json` / `lists.json` / `events.json` — item files: plain JSON arrays of item objects
- `messages.json` — the group conversation: a plain JSON array, the newest 200 messages kept
- `extra_1.json` — the conversation's read cursors, one monotonic row per member; the first placeholder, claimed for receipts
- `extra_2.json` / `extra_3.json` / `extra_4.json` — one game file per game: chess, backgammon, tarot. Each holds the pair of members it belongs to, the game's transcript (the position is rebuilt by replaying it), the last finished game and the two members' running tallies; a move is one verified write against the file as it stands, never a merge
- `extra_5..10.json` — empty placeholders, pre-authorize future features (avoids sending every member back through the Drive Picker)
- `games.json` — an empty named placeholder, still reserved and unused: the games live in the three extra files above, not here

Both conversation files existed empty in every group folder from creation, inside the required join set, so every member's grant already covered them and messaging needed no migration and no trip back through the Picker. That is what the placeholders were for.

- **Invite code**: `DLC1.<base64url({v:1, b:'googledrive', f:<folderId>})>` — one group-level code, no per-member tokens.
- **Access control**: Drive folder permission (writer on the whole folder, so every member can read, change and delete every item and reach the files directly in Drive) plus a pending invite matched by member ID; `group.json` holds the member list. Drive's permission list names every member's email to every other member, whatever `group.json` hashes. No RPC layer, no token hashing.
- **Member identity**: the member ID is the SHA-256 hash of the member's *normalized* email (never the raw email) — stable per user across invites. Normalization lowercases, and for Gmail only (`gmail.com`/`googlemail.com`) strips dots and `+tags`, mirroring Google's semantics; other providers treat dots as significant, so they are left untouched.
- **Sync**: every member polls every 15 s, keyed on each file's content checksum (`md5Checksum`) when Drive gives one, its `modifiedTime` only as fallback — two writes inside one `modifiedTime` tick would otherwise hide the second for good. There is **no optimistic locking**: the upload code carries `If-Match`/412 handling, but Drive returns no ETag, so no precondition is sent and uploads are unconditional whole-file writes. Reconciliation is intent-aware (`reconcileItems` in `sharing-file-reconcile.js`) — pending local creates are retained, pending local deletes suppress stale remote copies, a remote append is accepted, a row on both sides goes to the newer `updated_at`, a remote deletion beats a pending edit, and only deletions acknowledged by a successful upload propagate. It runs on the poll, and again **before every dirty item-file upload**: the flush downloads the file as Drive holds it, reconciles it against memory and uploads the result, so a member who wrote inside the same poll window keeps their rows. The collision window is the download-to-upload interval — about a second, where a whole 15-second poll window used to be — and two flushes whose intervals overlap still end last-upload-wins, nothing on Drive being able to refuse the second write. Only a dirty file pays the download, one per flush. A transient download failure never uploads blind on the debounced path: the file stays dirty with its staged work and retries, uncapped, like the personal tables. Hiding or closing the tab is the one best-effort path — it still downloads and reconciles, but uploads blind if that download fails transiently, a retry there being exactly what would never come. Remote changes first seen by a flush repaint through the same external refresh gate as a poll's. `group.json` is deliberately not on this path: roster rows carry no `updated_at`, some roster edits record no intent a merge could protect, and the roster merge would resurrect a removed member — roster writes are immediate actions, and a roster change flushed inside a poll window can still be overwritten, the poll reconciling what is actually on Drive. Two creator edits narrow their own window instead: a rename and a group-photo change each download the standing `group.json` first, adopt it wholesale (no merge) and re-apply only their field, so their exposure is the same download-to-upload interval as the item files'; every other roster write keeps the poll-window exposure. The member roster poll is intent-aware (`reconcileMembers`): rows this tab created but hasn't flushed yet are kept, everything else takes the remote version. Item-file polls skip types with unflushed staged changes or an upload in flight, the flush's own download being what reconciles the remote meanwhile. A downloaded version is recorded as seen whether its content changed or not, a joined group records each file's version at load, and a flush stamps its own upload's version, so an unchanged file is never redownloaded tick after tick and the poll never redownloads your own write. Hiding or closing the tab flushes dirty item files immediately, joined groups included, rather than waiting out the 2-second debounce. The two conversation files write through the same download-reconcile-upload cycle with merges of their own — the log by message id, the cursors per member by furthest position — on a 400-millisecond debounce for messages and the ordinary 2 seconds for cursors, and in that same tab-hide flush.
- **Drive scopes**: `drive.file` only — the full `drive` scope is never requested. A joiner who already holds the folder permission may be able to list the folder directly; otherwise they grant access file by file through the Google Picker, which is why every placeholder file is created up front.

### Local pointers and per-member buckets

Shared items do **not** force the same buckets on every member. Each member's personal database holds a **pointer row** per shared item (`shared_id` + `shared_group_id`, with empty `text`/`name`); the live content is overlaid from the group's item files at render time.

- Items **you** share stay in your current category with a shared badge.
- Items **received** from others land in the protected `__shared__` category, or in the bucket a routing rule names — and like any other row, the pointer can then be moved wherever you like.
- Ordering (`sort_order`) is per-member and never synced.
- [Privacy masking](privacy-masking.md) rides on the pointer the same way: the `privacy` flag is a personal-row column, so hiding a shared item masks it on your own devices only. The group file never changes, other members can't tell the flag exists, and the Group tab index reads your pointer before it paints a row.
- A group item and its personal pointer travel in different files, so another tab or device can see one before the other. New group items carry `shared_at`: for one minute, a client that created the item but has not seen its pointer yet waits and retries instead of planting a second pointer in `__shared__`. Repair is the convergence rule behind the grace period — at startup, after sharing changes, and after personal-table polls, duplicate pointers for one group + `shared_id` collapse to one, preferring a personal placement over `__shared__`, then latest `updated_at`, then row id. Only extra personal rows are deleted; the group item is untouched.
- When a shared item disappears remotely, the next sync deletes the local pointer; when a whole group becomes unreachable (member removed, or the group deleted), the pointers are purged and a toast says access was lost — no dialog, no unlink choice.

### Routing: where arrivals land

Sharing stamps an immutable origin on the item — who shared it and the bucket it lived in at that moment, frozen: later moves and renames on the sharer's side change nothing, and a hidden bucket's name travels like any other. Events are excluded — they have no bucket, so there is nothing to route by and nothing to route to. For TODOs, habits and list items, a group's **Routing** subview lets you say where each member's items land, by the bucket they were shared from ("Romain's *Courses* TODOs go to my *Shopping*"), with an "anything else" catch-all per member and type. Rules are per group, and the pane lists only origins that have actually arrived, plus your standing rules — never a member's tree, which you have no business seeing; the catch-all is what covers a bucket you have not seen yet. A sharer renaming their bucket keeps its id, so a rule made from the stamp still catches later arrivals under the frozen name.

A rule only chooses the arrival bucket, at the bottom of it; the item is an ordinary pointer afterwards and nothing re-routes it, and your own items never route. Setting a rule that governs items already here shows the counts first: what is still in Shared moves to the target as part of applying it — that part is not optional, though Cancel saves nothing at all, rule included — and a separate, unchecked sweep offers everything already placed elsewhere too, hand-placed and finished included, since where you put something by hand is recorded nowhere. With nothing to move, there is no dialog: the rule simply stands for future arrivals. Picking Shared removes the rule and moves nothing back. If items a standing rule governs are still in Shared — they landed on this device before the rule synced here, say, and sync never re-routes a pointer that already exists — picking the rule's target again re-runs the same dialog: the Shared stragglers move, with the same optional sweep of everything placed elsewhere. With nothing left in Shared, re-picking does nothing; items you placed elsewhere by hand are not outstanding, and no dialog nags you about them.

Rules are personal — one settings entry, synced with your own data and in your backups, never in the group. That entry syncs as one blob, newer-wins whole: two devices editing rules at once do not merge rule by rule. On another device a rule governs arrivals once your settings have synced there, and the pane shows it on your next visit; polls never repaint Routing under your hands. A rule whose target bucket is deleted or turned into a section stays standing, shown broken, and its items land in Shared until you pick another — a broken specific rule does not fall through to the catch-all, since silently landing somewhere else would hide the break.

Who an item came from is the stamp's answer wherever a stamp exists — for the group creator too. That matters when a member leaves or is removed: their items are handed to the creator (`created_by` is rewritten on removal, and a load maps a creator no longer on the roster to the group creator), which is what lets the creator keep managing them, unsharing included, but it is not history. Routing ignores that rewrite, so a former member whose stamped items remain keeps their own card in Routing — labelled “Former member”, since their name left with the roster, and one card per former member — with their origins, counts, catch-all and any standing rules, and the creator can rule those items like anyone else's. The pointer grace period reads the same identity: an item you originated waits for your pointer even if `created_by` was rewritten away, and a former member's arrival waits for nothing.

Items shared before the origin stamp route as far as the old fields allow, and no further. Where sharing always wrote a bucket name, that name is the fallback; an item with no bucket name at all can only be taken by the catch-all. Names conflate: two same-named buckets on the sharer's side read as one origin, and a very old TODO may carry an editor's bucket rather than the sharer's — which is why applying a rule shows counts first. For who shared it, the old fields name only `created_by`, so a pre-stamp item whose sharer left or was removed follows the rewrite above: it reads as the creator's own for the creator, and as the creator's for everyone else. The original sharer was overwritten and cannot be recovered.

Routing is also the one place a hidden origin name reads plainly, beside who shared it and how much arrived — the rule cannot be made otherwise. The target picker paints your buckets as your tabs do — colour dot, tree path, Shared in its violet — because a rule is easier to read in the colours you filed under; the origin side stays plain, since the stamp carries a name, not the sharer's colour. Your own hidden target is another matter: it stays dots with its eye in the picker, and items routed into it mask on arrival. That is the bucket doing its job, not the items vanishing.


```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'background': '#fbfaf8', 'primaryColor': '#ffffff', 'primaryBorderColor': '#cbd5e1', 'primaryTextColor': '#0f172a', 'lineColor': '#334155'}}}%%
flowchart LR
    SF["DeLaClaw-Shared-{id}<br/><b>todos.json</b><br/>item <i>abc123</i><br/>payload: text, done, done_by…"]
    PA["Member A's personal DB<br/>pointer row<br/>shared_id = <i>abc123</i><br/>category: <b>Work</b>"]
    PB["Member B's personal DB<br/>pointer row<br/>shared_id = <i>abc123</i><br/>category: <b>__shared__</b>"]
    SF --> PA
    SF --> PB
```

### Messages: the group conversation

Each group has one conversation, in the **Messages** subview: bubbles oldest first, with day separators — your words on the right, everyone else on the left under their group pseudo, consecutive messages from one author within five minutes reading as one run — local times, in the one viewport-filling pane: the log scrolls inside its card — a shadow at an edge, as on the buckets, means the conversation continues that way, and none at all when it fits — and the composer sits in flow below it, so it never covers a word, the site footer yielding its strip while the conversation is open. Text only — no threads, no reactions, no attachments; the app's own markdown renders, and a member's words are escaped like every other thing a member can write. Enter sends on a desktop-like pointer (Shift+Enter for a newline) and is a newline on a phone. It is not a messaging service: there is no DeLaClaw server, so there is no push, no notification and no delivery beyond the polls below. A message reaches a member when their app next asks Drive.

**What is kept.** The newest **200 messages**, and the pane says so quietly. Older ones are pruned after every reconcile, by the same arithmetic on every client — log order is `(sent_at, id)` for display and prune alike — so a stale copy re-prunes rather than resurrecting anything, and there is no archive to ask for. A message still waiting for its first successful upload is protected from the prune, so the file can hold a row or two over 200 until the flush after it lands. A message is 5,000 characters at most, trimmed, and 20 sends a minute per group; the gates live in the messaging engine (`group-messages.js`), not in the view, and a refusal keeps your draft and says why, the rate limit with its wait. Those are manners inside the app, not security: the log is a file every member holds writer access to, and a member editing it in Drive directly is bound by none of them.

**Editing and deleting.** You can edit your own messages — the message keeps its place and its send time and gains an edited marker — and nobody else's, the creator included. A message can be deleted hard, no tombstone, by its author or by the group creator, which is the whole of moderation. A failed edit or delete flush rolls back like an item mutation. A send is the exception: it appears at once, and if its upload fails it stays in the log marked failed, with a retry — the same id and send time, so a retry can never double-post — and the next landed flush of the file carries it even if you never tap retry. Sending, failed and sent are this tab's local state, never written into the shared file; an unlanded send lives in that tab, so closing it before any flush lands loses the message, the tab-hide flush being best effort as it is for items.

**Replies.** Any message can be answered: the reply button in its actions, or a rightward swipe on the bubble — drag it until the reply icon fills in, let go, and the composer shows who you are answering; a short drag just comes home, and a vertical drag scrolls as always. Your reply wears a compact quote at its head — the author's name and the first line or so of their words — captured when you send, so the quote reads exactly as it did then even if the original is later edited, deleted or pruned past the 200 kept. Tapping the quote takes you to the original and flashes it, when the original is still in the log; when it is not, the quote still says what was answered. Switching group or tab drops an unsent aim; your draft stays.

**Read receipts are always on.** There is no opt-out and no setting. Opening a conversation reads it whole and publishes your cursor — one monotonic row per member in `extra_1.json`, merged by furthest position, so no device can unread what another read. Your own cursor also lives in your personal settings, one entry per group, and is the authority; the published row is the copy members see, whichever read further wins, and a receipt whose transport fails simply rides the next flush. The pane speaks receipts once: seen-by under the latest message alone, roster members only, never the author or yourself. Up to three readers are named; past that the line is a capped avatar stack and a count ("Seen by 31 of 49"), and tapping it opens the full list, who has not seen it included, so fifty members lay out as five do. Arrivals while you are at the end stick and read; arrivals while you are up in the history keep your place behind an "N new" pill, and scrolling back to the end is what reads them. With no cursor yet the retained log is unread — your own messages never are.

**Unread is counts only.** A pill on the group row, a count on the Group tab and in the document title — never Welcome, never a toast, never a word of preview outside the pane. Messages cannot be [masked](privacy-masking.md): no personal row carries a flag, the conversation reads no privacy state, and the biometric gate guards nothing here. Counts are what keeps the words off other screens; opening the pane shows them.

**Polling, and the honest latency.** The ordinary 15-second group poll carries both files, metadata first, downloading only what changed — changed by content checksum when Drive gives one, never by timestamp alone, since two writes inside one modifiedTime tick would otherwise hide the second for good. A cursor merge Drive does not hold is republished, so receipts overwritten in an overlapping flush converge on the next poll. While a conversation is open it polls every 4 seconds instead — that one group, single-flight, an immediate first tick, stopped the moment you leave the subview, the group or the tab. So a message typically appears within a few seconds for someone looking at it and within 15 for someone with the app open elsewhere, and not at all for someone with the app closed. A poll repaints the log alone: the composer sits outside it, a per-group draft survives switching subview or tab, and an open inline edit holds even the log repaint until it closes.

**Concurrency and clocks.** Both files flush through the pre-flush download described under Storage layout, so a message another member flushed inside your poll window survives your write; two flushes whose download-to-upload intervals overlap — about a second — still end last-upload-wins for the whole file, Drive being unable to refuse the second write, and the intents reconcile on the next poll what is actually there. Times are the sender's clock: `sent_at` is absolute UTC as that device believed it, rendered in the reader's local time, and it decides log order and the 200 prune. A device with a badly wrong clock can file its messages out of order, or old enough to be pruned on arrival; edits resolve by newer `updated_at`, client clocks again. Nothing here has a server clock to appeal to.

**Authorship is a label, not proof.** A message carries an immutable `author_id` — never `created_by`, which removal rewrites — and a snapshot of the author's pseudo at send time. While the author is a member the roster name shows; after they leave or are removed, their messages stay, under the snapshot, marked former. But every member can write the file, in the app or in Drive, so a determined member can forge, rewrite or erase anyone's words outside the app's gates. The group is the trust boundary, exactly as it is for shared items.

**Who sees what, and when it ends.** A new joiner sees the retained 200 — there is no "from when you joined". A pending invitee already holds the Drive grant, so they can read the folder, conversation included, in Drive before joining; the app refuses their writes until the join names them. Leaving or being removed keeps your messages in the group and loses you the folder, subject to the same not-instant revocation as everything else in it. Deleting the group trashes the folder and the history with it, and the delete and leave confirms say so. The conversation is in the offline snapshot, landed messages and cursors, and renders read-only there with the composer disabled; it is not in a backup, which carries your pointers and your personal read cursors but no group file. Plain text throughout, in the creator's Drive: no encryption, end-to-end or otherwise — see [Privacy](privacy.md).

### The built-in announcements group

One row in the Group tab's sidebar is not a group at all: **DeLaClaw** sits pinned first, in every mode, and belongs to no one's Drive. It has no folder, no members, no items and no routing — it is bundled content rendered by the app, so selecting it loads nothing, and it cannot be deleted, left or shared into. It exists so the mascot can speak to every user of the app: release news, and occasionally a link to a poll hosted on Google Forms, which opens in the browser under Google's own terms.

It has three subviews of its own. **Announcements** borrows the conversation pane whole — bubbles, day separators, the mascot's byline — with one difference: there is no composer and no way to write, only a line saying so. Announcements are data inside the app (`js/announcements.js`), each with a stable id, the release's date and its text in the app's three languages; a new one ships with a release, never with a network fetch. **Tips** is a one-at-a-time pager of short how-tos, each with an illustrated simulator drawn for the device's width — unseen tips first, the order otherwise standing — and an "I've seen this tip" tick per tip. The Tips view has its own URL, `#groups/tips` — the Groups view's hash plus the subview, in the shape of the Settings panes' hashes: a cold-pasted link survives the login gate and lands on the Tips pane once the app has booted, and the first announcement links to it. Each game has a URL of the same shape — `#groups/games/chess`, `#groups/games/backgammon`, `#groups/games/tarot` — landing on that game's pane, and the address follows you as you switch games. Landing there does not mark the announcements read; the cursor advances only when the Announcements pane itself opens. **Games** holds three games against Clawderlos, the DeLaClaw mascot, behind a switcher: chess (three difficulty levels, your choice of side, undo, resign), backgammon — a Bauhaus-styled board with the doubling cube, played as matches: a race to 3, 5, 7 or 11 points over back-to-back games, Crawford rule included — and tarot, a two-player take on the French game: the whole deck dealt into face-down stacks and hands, thirty-nine tricks under the classic obligations (follow suit, trump, monter), won on points against a target set by the bouts — the Petit, the 21 and the Excuse — you capture. Each game keeps its own running record of your results against him at each level. The boards are single SVG drawings and the engines compute entirely on your device, so a game plays with no network at all. Games here is against the mascot alone. Real groups have a Games subview of their own — the same three games, member against member, playable when exactly two members are joined and explained when they are not — each game in its own file in the group folder (`extra_2.json` for chess, `extra_3.json` for backgammon, `extra_4.json` for tarot); the `games.json` reserved in every folder stays empty and unused.

The only state is the reader's: which announcement they have read up to, and which tips they have ticked. It lives in one personal settings entry (`announcements_state`), so it syncs through the reader's own Drive like their other settings and follows them across devices; demo mode, which has no personal Drive, keeps it in local storage instead. The games keep an entry of their own (`games_state`): the chess game as its move list in standard chess notation — a PGN movetext, a few hundred bytes for a long game — plus your side, the difficulty and the finished result, the position rebuilt by replaying the moves, and your record against Clawderlos alongside it. The backgammon game rides in the same entry as a compact transcript of dice, moves and cube events — about a kilobyte for a full game — replayed the same way. The tarot game is smaller still: the deal seed and one character per card played, a couple of hundred bytes for all thirty-nine tricks, its table rebuilt by replaying the deal and the plays. Unlike the reader state, it is kept best-effort: if a save fails — you are offline, say — the game simply continues in memory and that session may not be there next time; play is never interrupted over it. Unread announcements count on the group row, the Group tab's chip and the document title exactly as a group's unread messages do, and opening the pane reads them, as opening a conversation does. Nothing about the reading is reported anywhere — there is no DeLaClaw server to report it to.

### Lifecycle

#### Invite → join

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'background': '#fbfaf8', 'actorBkg': '#ffffff', 'actorBorder': '#cbd5e1', 'actorTextColor': '#0f172a', 'actorLineColor': '#cbd5e1', 'signalColor': '#334155', 'signalTextColor': '#1e293b', 'noteBkgColor': '#fffbeb', 'noteBorderColor': '#f59e0b', 'noteTextColor': '#78350f', 'labelBoxBkgColor': '#0f172a', 'labelBoxBorderColor': '#0f172a', 'labelTextColor': '#ffffff'}}}%%
sequenceDiagram
    autonumber
    box rgb(239,246,255) Creator's Google account
    participant CP as Creator page<br/>(rendered UI)
    participant CA as Creator app<br/>(in-memory state + Drive API)
    participant CD as Creator's Drive
    end
    box rgb(255,251,235) Shared — lives in the creator's Drive
    participant SF as DeLaClaw-Shared-{id}
    end
    box rgb(240,253,244) Joiner's Google account
    participant JP as Joiner page<br/>(rendered UI)
    participant JA as Joiner app<br/>(in-memory state + Drive API)
    participant JD as Joiner's Drive
    end

    CP->>CA: Create group "{name}"
    CA->>CP: lock modal, show progress<br/>(folder → files → group.json)
    CA->>CD: findOrCreate DeLaClaw-Shared/
    CA->>SF: create subfolder DeLaClaw-Shared-{id}
    rect rgb(253, 237, 236)
    opt Step 3 or 4 fails
        CA->>CA: nothing created — nothing to trash
        CA->>CP: error toast, create modal unlocked
    end
    end
    CA->>SF: upload item files<br/>(todos/habits/lists/events.json)<br/>+ 10 empty extra_N.json placeholders<br/>+ empty messages.json / games.json<br/>then group.json LAST (its presence marks creation complete)
    rect rgb(253, 237, 236)
    opt Item-file or group.json upload fails
        SF-->>CA: Error
        CA->>CA: Partial folder trashed (best effort)<br/>no groups row written<br/>Tab killed mid-creation → orphan folder possible
        CA->>CP: error toast, create modal unlocked
    end
    end
    CA->>CD: upsert groups row<br/>(kind 'created', id + name — the group photo<br/>is mirrored onto the row once one is set)<br/>own groups are discovered from these rows
    rect rgb(253, 237, 236)
    opt Groups-row upsert fails
        CA->>CA: throw — folder trashed (best effort)<br/>never registered in memory, never shown<br/>creation is all-or-nothing
        CA->>CP: error toast, create modal unlocked
    end
    end
    CA->>CP: toast "group created"<br/>Group tab re-renders
    Note over CA,SF: creator-only: inviteUser throws<br/>unless the caller is the creator
    CP->>CA: invite B@email
    rect rgb(253, 237, 236)
    opt B already joined or has a pending invite
        CA->>CA: no Drive call, no group.json write
        CA->>CP: error toast
    end
    end
    CA->>SF: share folder with B@email (writer)
    rect rgb(253, 237, 236)
    opt Drive share fails
        SF-->>CA: Error — no invite issued<br/>no member row added to group.json
        CA->>CP: error toast
    end
    end
    CA->>SF: group.json += member<br/>{member_id: hash(email), status 'pending', display_name: null}
    rect rgb(253, 237, 236)
    opt group.json write fails
        CA->>CA: _groups: row rolled back,<br/>intent discarded — safe to retry<br/>Drive writer grant already issued — NOT revoked<br/>(reaped by the load-time audit)
        CA->>CP: error toast
    end
    end
    Note over CA,SF: no optimistic locking — Drive returns no ETag,<br/>so the upload is unconditional. A roster change<br/>another member flushed inside this poll window<br/>can be overwritten — the next poll reconciles<br/>what is actually on Drive
    CA->>CP: invite-code modal<br/>(DLC1 code + copy button)
    CA-->>JA: DLC1 invite code {b:'googledrive', f:folderId}
    Note over CA,JA: sent out of band — chat, email, …
    opt Non-desktop device (coarse pointer, no hover)
        JA->>JP: not-available notice<br/>no invite-code form offered
    end
    JP->>JA: open Join dialog, paste code
    JA->>JP: code modal (textarea + Join button)
    JA->>JA: decode → folderId
    rect rgb(253, 237, 236)
    opt Code undecodable
        JA->>JP: inline error in code modal<br/>modal stays open
    end
    opt Group already loaded
        JA->>JP: toast "already joined" (info) — no-op
    end
    end
    alt Direct path — joiner already has Drive folder access
        JA->>SF: list files directly (no Picker)
        JA->>JA: gate: all required files present<br/>(group, item types, extra_*, messages, games)
        rect rgb(253, 237, 236)
        opt File set incomplete
            JA->>JA: silent fallback to Picker path<br/>nothing rendered
        end
        end
        JA->>SF: download group.json + item files
        rect rgb(253, 237, 236)
        opt group.json or any item file unreadable<br/>or no pending invite
            JA->>JP: inline error in code modal<br/>modal stays open
        end
        end
    else Picker path — explicit file grants
        JA->>JP: picker modal<br/>expects the full required file set (group + item files + placeholders)
        JP->>JA: open Picker, select files
        JA->>SF: Google Picker → select shared files
        Note over JA,SF: Picker grants drive.file access<br/>to only the selected files —<br/>placeholders pre-authorize future item types
        rect rgb(253, 237, 236)
        opt Selection misses files (not the full required file set (group + item files + placeholders))
            JA->>JP: inline error in picker modal<br/>re-pick to retry
        end
        end
        JA->>JP: confirm modal<br/>(pseudo input, prefilled with Google account name)
        JP->>JA: confirm with chosen pseudo
        JA->>SF: download group.json + item files
        JA->>JA: match pending row by member_id
        rect rgb(253, 237, 236)
        opt group.json unreadable or no pending invite
            JA->>JP: inline error in confirm modal<br/>Drive access alone is not enough
        end
        end
    end
    Note over JA,SF: downloaded item files may carry attachment<br/>records — the joiner sees name, size and link<br/>and gets file access through the grant sweep —<br/>each member's client grants its own files<br/>on load and on spotting the fresh join
    Note over JA,SF: Run joinWithFileIds code, errors surface inline in the open modal
    JA->>JD: upsert groups row<br/>(groups.json, DeLaClawDev/ on dev builds)
    Note over JD: pointer only:<br/>{id, folderId, fileIds}
    rect rgb(253, 237, 236)
    opt Pointer upsert fails
        JA->>JP: inline error in code modal (direct)<br/>or confirm modal (picker)<br/>(group not joined — flip never ran)
    end
    end
    JA->>JA: _groups: entry stored in-memory<br/>(only after the pointer is persisted —<br/>a failed join never arms "already loaded")
    JA->>SF: pending → joined<br/>pseudo = picker confirm input, else Google account displayName<br/>(Drive about API, else email local part)<br/>(group.json re-uploaded)
    rect rgb(253, 237, 236)
    opt Re-upload fails
        JA->>JP: inline error in code modal (direct)<br/>or confirm modal (picker)<br/>pointer kept — the pending→joined flip self-heals at next startup
    end
    end
    JA->>JP: toast "joined"<br/>Group tab re-renders
    JA->>JA: sharing-changed → syncShared* (TODOs, habits, list items, events)<br/>pointers created for the group's items
    Note over JA: dated shared items → calendar events<br/>titled [TODO][category][group]
    JA->>JA: startPolling (15s)
    CA->>SF: next poll (≤15s): group.json modified?
    SF-->>CA: changed → re-download
    CA->>CA: diff members → newly joined
    CA->>CA: reconcile roster — rows this tab created<br/>but hasn't flushed yet are kept,<br/>everything else takes the remote version
    CA->>CP: toast ""{pseudo}" joined "{group}""<br/>member list re-renders
```

Joining requires two gates: Drive access to the folder (the join must download `group.json`) **and** a matching pending invite (by member ID, the hash of the joiner's email). Drive access alone is not enough.

Joining is desktop-only: the joiner must multi-select every group file in the Google file picker, which phones and tablets (coarse pointer, no hover) dismiss after a single tap. On such devices the join dialog says so instead of offering the invite-code form. The gate is capability-based (`isDesktopLike()`: fine pointer + hover), so touchscreen laptops are not gated.

If the group.json write fails at step 21, the Drive writer grant is left in place — it is reaped by the [load-time permission audit](sync-architecture.md?id=_3-%C2%B7-sharing-startup) on the next group load.

#### Create an item (creator and member)

The flow is identical for creator and member — shared items are collaboratively editable: any group member can add, update, or delete any item.

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'background': '#fbfaf8', 'actorBkg': '#ffffff', 'actorBorder': '#cbd5e1', 'actorTextColor': '#0f172a', 'actorLineColor': '#cbd5e1', 'signalColor': '#334155', 'signalTextColor': '#1e293b', 'noteBkgColor': '#fffbeb', 'noteBorderColor': '#f59e0b', 'noteTextColor': '#78350f', 'labelBoxBkgColor': '#0f172a', 'labelBoxBorderColor': '#0f172a', 'labelTextColor': '#ffffff'}}}%%
sequenceDiagram
    autonumber
    box rgb(240,253,244) Any member's Google account
    participant MA as Member app
    participant MD as Member's Drive
    end
    box rgb(255,251,235) Shared — lives in the creator's Drive
    participant SF as DeLaClaw-Shared-{id}
    end
    box rgb(239,246,255) Other member's Google account
    participant OA as Other member app
    participant OD as Other member's Drive
    end

    MA->>MD: insert pointer row<br/>text:'', shared_id=UUID<br/>category = own choice
    rect rgb(253, 237, 236)
    opt pointer insert fails
        MA->>MA: error toast — nothing shared
    end
    end
    rect rgb(253, 237, 236)
    opt item carries attachments (share-existing, bulk share)
        MA->>MD: shareFileWithGroup per file (reader)<br/>grants must land before the payload is published
        opt a grant fails
            MA->>MA: error toast — nothing staged<br/>item stays personal (bulk share: item skipped)
        end
    end
    end
    MA->>SF: addItem / addSharedHabit → stamp shared_at<br/>+ origin (TODO / habit / list item, events have no bucket)<br/>+ markCreated(id) intent + stage item in memory<br/>(onStaged hook fires) → debounced flush<br/>(2s per group+type, download + reconcile first,<br/>then an unconditional whole-file write)
    Note over MA,SF: intent cleared only after<br/>a successful upload —<br/>an id created mid-upload stays pending
    rect rgb(253, 237, 236)
    opt staging throws or upload fails
        SF-->>MA: throw
        MA->>MA: staged item + intent rolled back<br/>(no-op if staging itself threw)
        MA->>MD: delete pointer row
        MA->>MA: typed text restored, error toast
    end
    end
    MA->>MA: refresh → item appears immediately<br/>(text comes from the staged item)<br/>while the upload settles
    MA->>MA: toast "Shared!" on upload success
    Note over MA: dated item → calendar event<br/>titled [TODO][category][group]
    OA->>SF: next poll (≤15s): item file modified?
    rect rgb(253, 237, 236)
    opt poll download fails (transient)
        OA->>OA: warn + retried next poll,<br/>nothing changes
    end
    end
    SF-->>OA: changed → re-download + merge
    OA->>OD: syncShared*: repair duplicate pointers first<br/>new shared_id → create pointer (routing rule, else __shared__)
    OA->>OA: refresh → item appears with shared badge
    Note over MA,MD: Another tab or device of the creator may see<br/>the group item before the personal pointer. Within<br/>one minute of shared_at it waits and retries instead<br/>of planting __shared__. Later repair still collapses<br/>any duplicate pointers to one personal row.
    Note over OA: dated item → calendar event<br/>titled [TODO][category][group]
```

The optimistic render above is the TODO add-row flow. Since v2.9.0 the same pattern applies to every shared mutation — share-existing, bulk share, rename, mark done, delete, unshare, habit edits and completions, list item edit/toggle: the view refreshes on in-memory staging via the `onStaged` hook, the debounced flush (2s per group+type, downloading and reconciling the file before it writes) settles it in the background, a failed upload rolls the local state back with an error toast, and a failed pre-flush download simply defers the flush with the staging intact.

#### Modify an item (rename, mark done, habit completion)

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'background': '#fbfaf8', 'actorBkg': '#ffffff', 'actorBorder': '#cbd5e1', 'actorTextColor': '#0f172a', 'actorLineColor': '#cbd5e1', 'signalColor': '#334155', 'signalTextColor': '#1e293b', 'noteBkgColor': '#fffbeb', 'noteBorderColor': '#f59e0b', 'noteTextColor': '#78350f', 'labelBoxBkgColor': '#0f172a', 'labelBoxBorderColor': '#0f172a', 'labelTextColor': '#ffffff'}}}%%
sequenceDiagram
    autonumber
    box rgb(240,253,244) Any member's Google account
    participant MA as Member app
    participant MD as Member's Drive
    end
    box rgb(255,251,235) Shared — lives in the creator's Drive
    participant SF as DeLaClaw-Shared-{id}
    end
    box rgb(239,246,255) Other member's Google account
    participant OA as Other member app
    end

    rect rgb(253, 237, 236)
    opt mutation adds an attachment (any item)
        MA->>MD: upload file to the item's folder<br/>then shareFileWithGroup per file (reader)
        opt a grant fails
            MA->>MA: attach aborted — error toast<br/>file stays unlinked in the uploader's Drive
        end
    end
    end
    MA->>MA: stage mutation in memory<br/>updateItem: merge changes + updated_at<br/>completeItem: done / done_by=[hashId] / done_at<br/>habit completion: push {id, completed_at,<br/>completed_by} + updateSharedHabit publishes next_due<br/>(onStaged hook fires → view refreshes)
    rect rgb(253, 237, 236)
    opt group not loaded / item not found
        MA->>MA: throw — nothing staged,<br/>error toast
    end
    end
    MA->>SF: debounced flush — download the file as it stands<br/>reconcile intent-aware against memory<br/>(remote appends and other rows survive)
    MA->>SF: upload the result in background — serialized per item<br/>by the in-memory mutation queue<br/>(unconditional whole-file write — Drive returns no ETag)
    Note over MA,SF: no precondition to fail, so flushes whose<br/>download-to-upload intervals overlap still end<br/>last-upload-wins — about a second, not a poll window
    rect rgb(253, 237, 236)
    opt pre-flush download fails (transient)
        MA->>MA: nothing written, file stays dirty<br/>staging and waiters kept, retry re-armed<br/>(tab hide or close uploads blind instead)
    end
    end
    rect rgb(253, 237, 236)
    opt upload fails
        SF-->>MA: throw
        MA->>MA: queue recomputes the item:<br/>oldest-pending base + replay of<br/>surviving mutations<br/>(a newer mutation staged mid-upload survives)
        MA->>MA: view refreshed, error toast
    end
    end
    OA->>SF: next poll (≤15s): item file modified?
    rect rgb(253, 237, 236)
    opt poll download fails (transient)
        OA->>OA: warn + retried next poll,<br/>nothing changes
    end
    end
    SF-->>OA: changed → re-download + intent-aware merge
    OA->>OA: sharing-changed → sync pointers + refresh
    Note over OA: attribution = stable hashId + timestamp<br/>(done_by / completion entries)
    Note over OA: date fields diffed vs fingerprint →<br/>markCalDirty → calendar event patched<br/>(done → event deleted)
```

#### Attachments

List items, TODOs and Habits can carry file attachments — the mechanics (upload, progress, same-name handling, the record-is-truth rule, deletion) are documented in [Lists](lists.md#attachments). This section covers only the group rules.

Attaching a file to a shared item follows the same modify path for the link itself (the attachment record joins the payload for list items, TODOs and events, and the shared habit object top-level for habits), with one extra step before the payload update: the file lives in the uploader's own Drive, so it is shared with every other joined member as reader (`shareFileWithGroup`). Member emails are read at runtime from group.json's permission list (the group folder's list as fallback) and never stored. Sharing an existing item with attachments carries its records into the payload the same way, granting each file reader to the group first — a grant failure aborts the share and the item stays personal; the bulk share does the same per item, skipping the ones whose grants fail. The final toast counts the skipped items in its total (shared N of M) — an all-skipped run still reports 0 of M instead of staying silent. Access level is reader by default: readers cannot re-share or delete, and the owner may also disable download/print/copy per file. A member who joins later still sees the attachment (name, size, link — the join downloads the current item files) and gets file access through the grant sweep (which scans list items, TODOs, habits and events): every member's client grants its own files reader to the new member, on group load and when the poll spots the fresh join. A failed grant is silent and retried on the next load or fresh join. When the sweep grants your files, you see a toast naming the new member. Until the sweep runs, clicking the link lands on Drive's request-access page. Unsharing an item revokes the group's access to your own files on it (`revokeFileWithGroup`); another member's files keep their grants — only their owner can revoke them. Leaving a group with keep-copies, copying a shared item to personal, and the personal copy made by unsharing all keep the original attachment records, still pointing at the shared files. Deleting a whole list trashes your own attachments on every item in it, the same as deleting each item; deleting a section does the same for its whole subtree — the same holds for clearing done TODOs and for deleting a TODO or habit category or section subtree.

#### Delete an item

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'background': '#fbfaf8', 'actorBkg': '#ffffff', 'actorBorder': '#cbd5e1', 'actorTextColor': '#0f172a', 'actorLineColor': '#cbd5e1', 'signalColor': '#334155', 'signalTextColor': '#1e293b', 'noteBkgColor': '#fffbeb', 'noteBorderColor': '#f59e0b', 'noteTextColor': '#78350f', 'labelBoxBkgColor': '#0f172a', 'labelBoxBorderColor': '#0f172a', 'labelTextColor': '#ffffff'}}}%%
sequenceDiagram
    autonumber
    box rgb(240,253,244) Any member's Google account
    participant MA as Member app
    participant MD as Member's Drive
    end
    box rgb(255,251,235) Shared — lives in the creator's Drive
    participant SF as DeLaClaw-Shared-{id}
    end
    box rgb(239,246,255) Other member's Google account
    participant OA as Other member app
    participant OD as Other member's Drive
    end

    MA->>MD: delete local pointer row
    rect rgb(253, 237, 236)
    opt pointer delete fails
        MA->>MA: error toast — shared delete<br/>never attempted
    end
    end
    MA->>SF: deleteItem — splice from in-memory items<br/>+ markDeleted(id) intent (onStaged fires) →<br/>debounced flush, download + reconcile first<br/>(not via the mutation queue, unconditional write)
    rect rgb(253, 237, 236)
    opt staging throws or upload fails
        SF-->>MA: throw
        MA->>MA: item re-inserted at original index,<br/>intents restored<br/>(no-op if staging itself threw)
        MA->>MD: restore pointer row,<br/>view refreshed, error toast
    end
    end
    rect rgb(253, 237, 236)
    opt item has attachments (any item)
        MA->>MD: trash my recorded files + my folder<br/>only files whose uploaded_by is mine —<br/>other members' files never attempted
    end
    end
    MA->>MA: toast "Deleted", refresh →<br/>item disappears
    OA->>SF: next poll (≤15s): item file modified?
    rect rgb(253, 237, 236)
    opt poll download fails (transient)
        OA->>OA: warn + retried next poll,<br/>nothing changes
    end
    end
    SF-->>OA: changed → re-download
    OA->>OA: reconcileItems: item missing remotely,<br/>no pending create intent →<br/>drop as remote deletion
    OA->>OD: syncShared*: shared_id gone remotely →<br/>delete local pointer
    OA->>OA: refresh → item disappears<br/>(calendar event deleted as orphaned<br/>sync entry on next full sync)
    Note over MA,OA: intent-aware merge —<br/>a conflicting concurrent edit<br/>cannot resurrect the deleted item:<br/>the deleter's pending delete suppresses<br/>the stale copy when the poll reconciles
    Note over MA,OA: intents are in-memory only<br/>(per tab, per item file) —<br/>nothing is written to Drive,<br/>nothing to prune
```

#### Member unjoins

`leaveGroup` is removed — `unjoinGroup` is the only leave path. Leaving flips the member row to `status: 'left'` (kept, not deleted) so the creator's next poll can revoke the Drive permission — only the folder owner can revoke it — before clearing the row. `status: 'left'` rows are never displayed — which means **the member list can understate who has access**: the leaver disappears from it while still holding the Drive writer permission. If the creator never opens the app again, that permission lingers indefinitely; if the `'left'` write itself failed, the creator never sees the marker at all and only the load-time permission audit can catch the orphan grant. Attachment file grants are not affected: they are per-file grants in each uploader's Drive, not folder grants, so the leaver keeps reader access to files they were granted, and their own files stay shared with the group. Your messages stay in the group under your send-time pseudo, marked former, and the leave confirm says the conversation goes on without you; keep-copies copies items, never messages. If the local groups-row delete never reaches Drive, the next load repairs it: a joined group whose own member row is already `'left'` in `group.json` is dropped without surfacing it, and the row delete is retried.

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'background': '#fbfaf8', 'actorBkg': '#ffffff', 'actorBorder': '#cbd5e1', 'actorTextColor': '#0f172a', 'actorLineColor': '#cbd5e1', 'signalColor': '#334155', 'signalTextColor': '#1e293b', 'noteBkgColor': '#fffbeb', 'noteBorderColor': '#f59e0b', 'noteTextColor': '#78350f', 'labelBoxBkgColor': '#0f172a', 'labelBoxBorderColor': '#0f172a', 'labelTextColor': '#ffffff'}}}%%
sequenceDiagram
    autonumber
    box rgb(240,253,244) Member's Google account
    participant MP as Member page<br/>(rendered UI)
    participant MA as Member app<br/>(in-memory state + Drive API)
    participant MD as Member's Drive
    participant CAL as Calendar<br/>Sync
    end
    box rgb(255,251,235) Shared — lives in the creator's Drive
    participant SF as DeLaClaw-Shared-{id}
    end
    box rgb(239,246,255) Creator's Google account
    participant CA as Creator app
    end

    MP->>MA: leave group
    MA->>MP: confirm dialog: keep copies?
    alt keep copies
    MA->>MA: "copy content from the in-memory shared payloads<br/>(local pointers store text/name as '' — enriched<br/>before the link is cut)"
    MA->>MA: "in-place row updates, ids preserved:<br/>shared_id/shared_group_id → null, enriched fields copied,<br/>__shared__ items → General, habit completions re-inserted<br/>tables marked dirty"
    rect rgb(253, 237, 236)
    opt "The conversion throws (a DB select/update/insert fails)"
        MA->>MP: "Error toast — the leave is aborted,<br/>the group stays joined<br/>Retry is safe: already-converted pointers<br/>no longer match and are skipped"
    end
    end
    MA->>MD: "forced flush — the converted tables are uploaded<br/>before the 'left' flip, so a hard crash can no longer<br/>lose the kept copies after the flip"
    rect rgb(253, 237, 236)
    opt The forced flush fails
        MA->>MP: "Error toast — the leave is aborted, the group stays joined<br/>Tables stay dirty — the debounced retry uploads them later<br/>Retrying the leave re-runs the conversion as a no-op"
    end
    end
    MA->>CAL: "table flush → dirty rows re-sync →<br/>events re-titled without the [group] segment (same event id)"
    end
    MA->>SF: Flip own row to status 'left' (+ left_at)<br/>in group.json
    rect rgb(253, 237, 236)
    opt The 'left' write fails (best-effort, swallowed)
        MA->>MA: "console.warn only — the leave continues locally<br/>The creator never sees the marker, so the Drive permission<br/>is never revoked (the lingering-permission caveat noted above)"
    end
    end
    MA->>MA: "delete groups row<br/>staged in memory — table marked dirty<br/>no Drive request fires here"
    MA->>MA: "drop group, emit group-left<br/>purge the member's still-shared pointers outright<br/>(kept copies were converted to personal before the flip)<br/>the 15s poll keeps running — it simply<br/>skips this group from the next cycle on"
    MA->>MD: "debounced flush (~2s)<br/>uploads the groups-row delete"
    rect rgb(253, 237, 236)
    opt The groups-row delete never reaches Drive
        MA->>MA: "Warned, non-fatal — the leave continues<br/>group dropped from memory this session<br/>The stale row persists — on the next load<br/>the self-leave repair drops the group<br/>and retries the row delete"
    end
    end
    Note over MA: "no copies → the leave purges the member's still-shared pointers outright<br/>their events are deleted"
    Note over SF: creator's next poll (≤15s)<br/>sees the 'left' row
    CA->>SF: revoke leaver's Drive permission<br/>(owner-only operation)
    rect rgb(253, 237, 236)
    opt The revoke fails (swallowed silently, no log)
        CA->>CA: "The 'left' row is still cleared below<br/>Backstop: the load-time permission audit revokes writer grants<br/>with no matching member row in group.json"
    end
    end
    CA->>SF: clear the 'left' row<br/>from group.json
    rect rgb(253, 237, 236)
    opt The group.json save fails
        CA->>CA: "Error logged — the 'left' row is kept<br/>Retried on the next 15s poll<br/>The leaver already lost access, the row is never displayed"
    end
    end
    Note over CA,SF: attachment file grants survive —<br/>they are per-file grants in each uploader's Drive,<br/>not folder grants, so the leaver keeps reader<br/>access to files they were granted and their own<br/>files stay shared with the group
```

#### Creator removes a member

Removal reassigns the member's items to the creator, but not their words: messages carry an immutable `author_id`, so the conversation keeps them under the send-time pseudo, marked former, and their read cursor simply stops moving. The creator can delete any of them afterwards, as they can any message.


```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'background': '#fbfaf8', 'actorBkg': '#ffffff', 'actorBorder': '#cbd5e1', 'actorTextColor': '#0f172a', 'actorLineColor': '#cbd5e1', 'signalColor': '#334155', 'signalTextColor': '#1e293b', 'noteBkgColor': '#fffbeb', 'noteBorderColor': '#f59e0b', 'noteTextColor': '#78350f', 'labelBoxBkgColor': '#0f172a', 'labelBoxBorderColor': '#0f172a', 'labelTextColor': '#ffffff'}}}%%
sequenceDiagram
    autonumber
    box rgb(239,246,255) Creator's Google account
    participant CP as Creator page<br/>(rendered UI)
    participant CA as Creator app<br/>(in-memory state + Drive API)
    end
    box rgb(255,251,235) Shared — lives in the creator's Drive
    participant SF as DeLaClaw-Shared-{id}
    end

    CP->>CA: remove member (confirm dialog)
    CA->>SF: "reassign the member's items to the creator<br/>created_by rewrite + updated_at bump, per item file"
    rect rgb(253, 237, 236)
    opt An item-file upload fails
        CA->>CP: "Error toast — the removal is aborted<br/>nothing changed, the member stays in the group"
    end
    end
    CA->>SF: "revoke the member's folder Drive permission"
    rect rgb(253, 237, 236)
    opt "The revoke fails (swallowed silently, no log)"
        CA->>CA: "The removal continues — the row is cleared below<br/>Backstop: the load-time permission audit revokes writer grants<br/>with no matching member row in group.json"
    end
    end
    CA->>SF: "group.json −= member row, save"
    rect rgb(253, 237, 236)
    opt The group.json save fails
        CA->>CP: "Error toast — the member row stays<br/>The permission is already revoked,<br/>so the member's next poll hits definite access loss and purges the group<br/>The row is cleared when the removal is retried"
    end
    end
    CA->>CP: "emit member-removed → success toast,<br/>re-render the Group tab"
    Note over CA,SF: "the member detects this asynchronously<br/>on their next 15s poll — see Member loses access"
    Note over CA,SF: attachment file grants survive —<br/>they are per-file grants in each uploader's Drive,<br/>not folder grants, so the removed member keeps<br/>reader access to files they were granted and<br/>their own files stay shared with the group
```

#### Member loses access (removed or group deleted)

Removal and deletion are treated the same from the member's side: the group
folder becomes unreachable either way, and Drive cannot tell "you were
removed" from "the group was deleted" (both surface as 404). So a definite
access loss purges the group — pointers deleted outright, no dialog — and a
toast says access was lost. What distinguishes access loss from a flaky
connection is the error's `reason` field: a 404, or a 403 carrying a known
access-loss reason (`insufficientPermissions`, `forbidden`), proves the folder
is gone for good. Anything else — a throttled 403, a 403 with an unknown or
missing reason, a 5xx, a network blip — is transient and retried on the next
poll; it never purges.

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'background': '#fbfaf8', 'actorBkg': '#ffffff', 'actorBorder': '#cbd5e1', 'actorTextColor': '#0f172a', 'actorLineColor': '#cbd5e1', 'signalColor': '#334155', 'signalTextColor': '#1e293b', 'noteBkgColor': '#fffbeb', 'noteBorderColor': '#f59e0b', 'noteTextColor': '#78350f', 'labelBoxBkgColor': '#0f172a', 'labelBoxBorderColor': '#0f172a', 'labelTextColor': '#ffffff'}}}%%
sequenceDiagram
    autonumber
    box rgb(240,253,244) Removed member's Google account
    participant MP as Member page<br/>(rendered UI)
    participant MA as Member app<br/>(in-memory state + Drive API)
    participant MD as Member's Drive
    participant CAL as Calendar<br/>Sync
    end
    box rgb(255,251,235) Shared — lives in the creator's Drive
    participant SF as DeLaClaw-Shared-{id}
    end

    Note over MA,SF: "member's next 15s poll:<br/>group files → 404, or 403 with a known access-loss reason"
    MA->>MA: "definite access loss:<br/>drop the group from memory, delete all item pointers outright<br/>(no dialog — removal and deletion are treated the same)<br/>stage the groups-row delete, tables marked dirty"
    MA->>MD: "debounced flush (~2s)<br/>uploads the groups-row + pointer deletes"
    rect rgb(253, 237, 236)
    opt The flush fails
        MA->>MA: "Warned, non-fatal — tables stay dirty,<br/>the debounced retry uploads them later<br/>Worst case the group re-surfaces on the next load<br/>and the access-loss purge runs again"
    end
    end
    MA->>CAL: "table flush → dirty rows re-sync →<br/>deleted pointers → their events are deleted"
    MA->>MP: info toast — "You no longer have access to {group}"<br/>the 15s poll keeps running — it simply<br/>skips this group from the next cycle on
    Note over MA,SF: "transient failures never purge:<br/>throttled 403s, 403s with an unknown or missing reason,<br/>5xx, network blips — retried on the next 15s poll"
    Note over MA: "a joined group that fails to load with definite access loss<br/>never reaches the poll — it is purged at startup instead"
```

#### Creator deletes a group

Deletion revokes every member's folder permission and trashes the subfolder immediately (recoverable from Drive trash). No deletion marker is written — members take the access-loss path of "Member loses access" below. Attachment file grants survive the deletion too — they are per-file grants in each uploader's Drive, not folder grants. Calendar events follow through the debounced table flush: kept items' events are re-titled (personal, no `[Group]`), deleted pointers' events are removed. The conversation is in the trashed folder, so deleting the group deletes the history for everyone — the confirm names it — and no backup anywhere holds a copy; only Drive's trash, for as long as Google keeps it, could give it back, and the app has no path that restores a group from there.

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'background': '#fbfaf8', 'actorBkg': '#ffffff', 'actorBorder': '#cbd5e1', 'actorTextColor': '#0f172a', 'actorLineColor': '#cbd5e1', 'signalColor': '#334155', 'signalTextColor': '#1e293b', 'noteBkgColor': '#fffbeb', 'noteBorderColor': '#f59e0b', 'noteTextColor': '#78350f', 'labelBoxBkgColor': '#0f172a', 'labelBoxBorderColor': '#0f172a', 'labelTextColor': '#ffffff'}}}%%
sequenceDiagram
    autonumber
    box rgb(239,246,255) Creator's Google account
    participant CA as Creator app
    participant CD as Creator's Drive
    participant CAL as Calendar<br/>Sync
    end
    box rgb(255,251,235) Shared — lives in the creator's Drive
    participant SF as DeLaClaw-Shared-{id}
    end
    box rgb(240,253,244) Member's Google account
    participant MA as Member app
    end

    CA->>CA: confirm dialog (warns if members remain):<br/>keep-items toggle
    alt keep items
    CA->>CA: pointers → personal items<br/>(__shared__ items → General)
    else delete items
    CA->>CA: delete own item pointers
    end
    rect rgb(253, 237, 236)
    opt DB write fails (either branch)
        CA->>CA: error toast — group untouched
    end
    end
    CA->>SF: list permissions → revoke all non-owner
    Note over CA,SF: list/revoke failures are non-fatal —<br/>warn + continue, folder is trashed next anyway
    CA->>CD: trash the subfolder
    rect rgb(253, 237, 236)
    opt trash fails
        CA->>CA: error toast — group kept<br/>local item changes already applied
    end
    end
    Note over CA,SF: attachment file grants survive —<br/>they are per-file grants in each uploader's Drive,<br/>not folder grants, so members keep reader access<br/>to files they were granted
    CA->>CA: _groups: drop group<br/>delete created-group row
    Note over CA: row-delete failure only warns —<br/>group already dropped from memory
    CA->>CA: emit group-deleted → sharing-changed<br/>(via main.js onUpdate)
    CA->>CA: info toast, re-render the Group tab<br/>sharing-changed → refresh all pages
    alt keep items
    CA->>CAL: debounced flush → PATCH events<br/>personal titles, no [Group]
    else delete items
    CA->>CAL: debounced flush → full scan<br/>DELETE orphaned events
    end
    Note over CA,MA: no deletion marker is written —<br/>members take the access-loss path of<br/>"Member loses access"
    MA->>SF: next poll: folder → 404
    MA->>MA: "definite access loss → drop group from memory<br/>purge pointers outright (no dialog)<br/>info toast — no longer have access"
```

#### Creator renames a group

Rename is creator-only. The Drive folder is id-based (`DeLaClaw-Shared-{id}`), so only `group.json` and the local `groups` rows change. Before writing, the rename re-downloads `group.json` and applies the new name to that copy — adopted wholesale, never merged — so a roster change another member flushed since the last poll is not overwritten; if the download fails the rename aborts rather than writing blind. Setting the group photo follows the same refresh-then-write shape. New photos are cropped to 192×192 (at most 40,000 characters inline); a photo stored at the earlier 384×384 size is downscaled and re-saved by the creator's app when it next loads the group, and keeps displaying for everyone in the meantime. Members pick the new name up on the next 15-second poll; calendar event titles (`[Type][Category][Group]`) are re-written through the calendar fingerprint, which includes the group name.

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'background': '#fbfaf8', 'actorBkg': '#ffffff', 'actorBorder': '#cbd5e1', 'actorTextColor': '#0f172a', 'actorLineColor': '#cbd5e1', 'signalColor': '#334155', 'signalTextColor': '#1e293b', 'noteBkgColor': '#fffbeb', 'noteBorderColor': '#f59e0b', 'noteTextColor': '#78350f', 'labelBoxBkgColor': '#0f172a', 'labelBoxBorderColor': '#0f172a', 'labelTextColor': '#ffffff'}}}%%
sequenceDiagram
    autonumber
    box rgb(239,246,255) Creator's Google account
    participant CP as Creator page<br/>(rendered UI)
    participant CA as Creator app
    participant CD as Creator's Drive
    end
    box rgb(255,251,235) Shared — lives in the creator's Drive
    participant SF as DeLaClaw-Shared-{id}
    end
    box rgb(240,253,244) Member's Google account
    participant MP as Member page<br/>(rendered UI)
    participant MA as Member app
    end

    CP->>CA: inline edit → renameGroup(id, new name)
    CA->>CA: verify caller is the creator (else throw)
    Note over CA: empty name → throw
    CA->>SF: download group.json (refresh before writing)
    CA->>CA: adopt the downloaded group wholesale —<br/>a roster change flushed since<br/>the last poll survives the rename
    rect rgb(253, 237, 236)
    opt download fails
        CA->>CP: error toast, edit cancelled — never write blind
    end
    end
    Note over CA: same name as the refreshed group → no-op
    CA->>CA: capture previous name,<br/>stage new name in memory<br/>(upload serializes e.group)
    CA->>SF: upload group.json (new name, unconditional write)
    rect rgb(253, 237, 236)
    opt upload fails
        CA->>CA: restore previous in-memory name
        CA->>CP: error toast, edit cancelled
    end
    end
    CA->>CA: update local groups row → emit group-changed
    CA->>CP: success toast, re-render the Group tab
    MA->>SF: next 15s poll: group.json changed
    MA->>MA: update in-memory name + local groups row
    MA->>MA: emit group-changed (adapter-internal)
    MA->>MP: main.js onUpdate → sharing-changed<br/>→ re-render the Group tab
    Note over CA,MA: calendar fingerprint includes the group name —<br/>pointers in this group are marked dirty and the calendar<br/>sync is driven directly (no local row is written,<br/>so no flush would consume the dirty marks) —<br/>existing events are re-titled
```

#### Member deletes their DeLaClaw account connection (deleteAccount)

This is DeLaClaw's Drive-backed account wipe, not deletion of the Google account
itself — externally deleted Google accounts are handled manually (see below).
It runs as gated steps, in order: (1) the groups the user created are deleted —
for all their members; (2) joined groups are left, with no keep-copies dialog;
(3) the synced DeLaClaw calendar is deleted; (4) the personal `DeLaClaw/` folder
(`DeLaClawDev/` on dev and preview builds) and every file in it is permanently
deleted. If any step fails, the whole flow aborts: the account connection stays
intact and the user can retry. The OAuth token is revoked last (best effort),
then the app disconnects and reloads to the login gate.

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'background': '#fbfaf8', 'actorBkg': '#ffffff', 'actorBorder': '#cbd5e1', 'actorTextColor': '#0f172a', 'actorLineColor': '#cbd5e1', 'signalColor': '#334155', 'signalTextColor': '#1e293b', 'noteBkgColor': '#fffbeb', 'noteBorderColor': '#f59e0b', 'noteTextColor': '#78350f', 'labelBoxBkgColor': '#0f172a', 'labelBoxBorderColor': '#0f172a', 'labelTextColor': '#ffffff'}}}%%
sequenceDiagram
    autonumber
    box rgb(240,253,244) Member's browser
    participant UI as Settings UI
    participant MA as Member app
    participant SH as Sharing adapter
    end
    box rgb(240,253,244) Member's Google account
    participant CAL as Synced calendar
    participant MD as Member's Drive
    end

    UI->>MA: click Delete account<br/>(Settings > Account > Danger zone)
    MA->>UI: type-to-confirm dialog,<br/>names what will be deleted
    UI->>MA: confirm word typed
    MA->>SH: 1. deleteOwnedGroups()
    SH->>MD: for each created group:<br/>revoke member permissions,<br/>trash DeLaClaw-Shared-{id}
    rect rgb(253, 237, 236)
    opt a group delete fails
        SH-->>MA: throw
        MA->>UI: error toast — account deletion aborted,<br/>connection intact, retry possible
    end
    end
    MA->>SH: 2. leaveJoinedGroups()
    SH->>MD: for each joined group:<br/>flip own row to 'left' in group.json,<br/>purge shared pointers (no keep-copies dialog)
    rect rgb(253, 237, 236)
    opt a leave fails
        SH-->>MA: throw
        MA->>UI: error toast — account deletion aborted
    end
    end
    Note over SH,MD: the Drive permission itself is revoked<br/>on the creator's next poll — eventual, not awaited
    MA->>MA: 3. disableCalSync(deleteCalendar: true)<br/>if calendar sync is enabled
    MA->>CAL: DELETE synced calendar
    rect rgb(253, 237, 236)
    opt calendar DELETE fails
        MA->>UI: error toast — account deletion aborted
    end
    end
    MA->>MD: 4. deletePersonalData()<br/>list files, DELETE each permanently,<br/>then DELETE the DeLaClaw/ folder
    rect rgb(253, 237, 236)
    opt any DELETE fails
        MA->>UI: error toast — account deletion aborted
    end
    end
    MA->>MA: 5. revokeToken() best effort,<br/>then disconnect()
    MA->>UI: reload to login gate
```

#### Externally deleted Google accounts

If a member deletes their Google account outside DeLaClaw, their Drive permission dies but their row stays in `group.json` — a ghost member. There is no detection for this: the row lingers until the creator removes it from the member list. No automatic polling or enforcement.

### Design decisions (decided 2026-09-07)

The flows above surfaced 14 design questions, all decided on 2026-09-07 and recorded in the **DeLaClaw design decisions** space ("Drive sharing" tab). That was decided under a greenfield assumption — sharing unexposed, no groups in the wild — which no longer holds: groups exist, so formats are not free to break. Twelve more were decided with the attachments work in November 2026 (items 15–26), and six with group messaging on 2026-12-27 (items 27–32).

1. **Join notification** — the creator's poll shows a toast when a pending invitee flips to joined.
2. **Deletion sync intents** — each group entry keeps per-item-file in-memory `createdIds`/`deletedIds` intent sets; reconciliation retains pending creates, drops remotely-deleted items, and suppresses remotely-stale copies of pending deletes. Each upload acknowledges only the intents its payload represented, so an ID created mid-upload stays pending. The logic is backend-agnostic (`sharing-file-reconcile.js`), shared by all file-based adapters.
3. **leave vs unjoin** — `leaveGroup` removed; `unjoinGroup` is the only leave path. Leaving flips the member row to `status: 'left'`; the creator's poll revokes the leaver's Drive permission (owner-only) and clears the row, so leaving actually removes folder access. `left` rows are never displayed.
4. **Member IDs** — opaque hashes, never raw emails; members pick a pseudo, the hash stays immutable.
5. **Join admission** — joining requires a matching pending invite (by member ID, the hash of the joiner's email); Drive access alone is not enough.
6. **Removed members' items** — reassigned to the creator (`created_by` rewrite), no ghost creator IDs, so the creator keeps managing them. The routing origin stamp is the exception: it is immutable and not rewritten, and routing — the matcher, the own-item skip, the Routing pane, its counts and sweep, and the pointer grace period — reads the stamp's member wherever one exists, never `created_by` beside it. A former member whose stamped items remain therefore keeps a “Former member” card in Routing, the creator's included; a pre-stamp item's sharer was overwritten by the rewrite and cannot be recovered. Leaving lands in the same place: no rewrite is written, but a load maps a creator no longer on the roster to the group creator.
7. **Creator-only enforcement** — `inviteUser`/`removeUser` throw unless the caller is the creator; the invite/remove UI is hidden from non-creators.
8. **Account deletion** — superseded 2026-09-29: the wipe now runs in gated order — created groups deleted (for all members), joined groups left, synced calendar deleted, personal Drive folder permanently deleted; any step failing aborts the flow and the connection stays intact. (Was: joined groups left alone, created groups left in place, calendar deleted, personal folder trashed.)
9. **Externally deleted accounts** — no detection; ghost rows linger until the creator removes them.
10. **Placeholder exhaustion** — decided as `extra_N.json` raised from 10 to 12; the code never followed: `EXTRA_COUNT` is 10, so a group folder holds `extra_1..10.json`, of which `extra_1.json` is now the conversation's read cursors (item 27). Behaviour at exhaustion deferred.
11. **Received-item placement** — `__shared__`, unless the receiver's routing rules name a bucket of their own.
12. **Access loss** — a joined group whose folder becomes unreachable (member removed, or the group deleted) is purged: pointers deleted outright, no dialog; a toast says access was lost.
13. **No removal notice file** — removal is detected as definite access loss on the next poll (404, or 403 with a known access-loss reason). Throttled or unknown-reason 403s never purge.
14. **Group deletion** — permissions revoked and the folder trashed immediately; no deletion marker, no grace period; members purge on access loss.
15. **Attachment access level** — reader by default (decided 2026-11-21): readers cannot re-share or delete, and the owner may also disable download/print/copy per file.
16. **Attachment authorship (`uploaded_by`)** — every attachment record carries the uploader's member id (a hash, never an email), compulsory since v2.32.127; records without it are dropped on read, and an upload with no resolvable id is refused before it starts.
17. **Sharing an existing item carries its attachments** — the records join the payload and each file is granted reader to the group first; a grant failure aborts the share (the bulk share skips that item). Join-backfill is covered by the membership-change grant sweep (v2.32.131): every member's client grants its own files reader to a new member, on group load and when the poll spots the fresh join; the file owner sees a toast naming the new member when the sweep grants their files (v2.32.133). Revoke on unshare (v2.32.135): unsharing revokes the group's access to the unsharer's own files only; another member's files keep their grants.
18. **Deleting an item never touches another member's files** (v2.32.132) — only the deleter's own files are trashed, and the per-item folder trash only ever finds the deleter's own folder; removing a single chip trashes the file only when it is the remover's. If the deleter's member id cannot be resolved, nothing is trashed at all.
19. **Attachment grants survive leave, removal and group deletion** (decided 2026-11-21) — only the file owner can revoke a grant, so leaving or being removed cannot claw files back; the grants stay, and the Unjoin, Remove and Delete-group flows document that.
20. **Deleting a list trashes each item's attachments** (v2.32.135) — deleting a list is deleting each of its items: the deleter's own files on every item are trashed, plus each item's own folder; deleting a section does the same for its whole subtree.
21. **Keep-copies and personal copies keep the original attachments** (v2.32.136, decided 2026-11-21) — leaving with keep-copies, copying a shared item to personal, and the personal copy made by unsharing all carry the attachment records as-is, still pointing at the shared files; no file copies are made. The `files.copy` option was considered and set aside for this simple version.
22. **Deleting never breaks another item's link** (v2.32.138, decided 2026-11-21) — deleting an item or removing a chip trashes a file only when no other visible item still references it; the folder is trashed only when nothing referenced remains inside it. The check covers your own items and the shared payloads; another member's personal copy is invisible to your client and can still dangle.
23. **Chips show the uploader in the tooltip** (v2.32.139, decided 2026-11-21) — on a shared item, each chip's tooltip names the member who uploaded the file, resolved from the group row; personal items show no uploader.
24. **The Lists search matches attachment file names** (v2.32.140, decided 2026-11-21) — searching matches item text, note, and attachment names, case-insensitively.
25. **Revoke and sweep toast read `member_id`, not `id`** (v2.32.141, from the 006c30f commit review, 2026-11-21) — the revoke built its member set from `m.id`, but rosters carry `member_id`, so unsharing revoked nothing and the sweep toast never named anyone; both now go through pure helpers tested with real rosters.
26. **Failed shares roll back their grants** (v2.32.142, from the 006c30f commit review, 2026-11-21) — a grant failure mid-share, a failed payload upload or pointer insert, a failed record save, and a cancel mid-share all revoke the grants already issued, and only for the members newly granted in that operation; a failed revoke is logged, never thrown.

27. **A message is not a shared item** (2026-12-27) — `messages.json` plus `extra_1.json` for read cursors, deliberately not a `SHARING_ITEM_TYPES` entry: no pointer, bucket, placement or routing, every member reads the log whole. Both files were already in the required join set, so no migration. The engine is transport-free (`group-messages.js`) and both files flush through the pre-flush download with merges of their own — log by id, cursors by furthest position, never the item merge, whose absence means deletion.
28. **200 kept, 5,000 characters, 20 a minute** (2026-12-27) — the newest 200, pruned deterministically after every reconcile with pending sends protected; gates in the engine, not a view, and manners rather than security, the file being member-writable. Own-message edits only, hard delete by author or creator, no tombstones. A failed send stays visible with its intent, unlike a failed edit or delete, which rolls back.
29. **Receipts always on** (2026-12-27) — no opt-out: one monotonic cursor per member published to the group, the personal settings cursor authoritative, seen-by under the latest message alone. Opening a conversation reads it whole.
30. **Authorship survives membership** (2026-12-27) — immutable `author_id`, never `created_by`, plus a send-time pseudo snapshot, marked former after leaving or removal. A label, not proof: any member can write the file outside the app.
31. **Counts only, no push, unmaskable** (2026-12-27) — unread is a number on the group row, the tab and the title, never a toast, Welcome or a preview; 4-second polling while the pane is open, 15 otherwise, and nothing when the app is closed. No personal row means no privacy flag.
32. **The conversation belongs to the group** (2026-12-27) — a joiner sees the retained 200, a pending invitee can already read the folder in Drive, leaving keeps your messages and loses you the folder, deleting the group takes the history with it. In the offline snapshot read-only; in no backup.
33. **The announcements group is not a group** (2026-12-28) — a synthetic row pinned first in the sidebar, bundled content in `announcements.js`, never an adapter group: no folder, no poll, no routing, no index entry. Announcements ship with releases (no fetch), the pane has no write path, and the reader state (read cursor, seen tips) is one personal settings blob — the reader's own Drive, never a group file, never reported anywhere. Polls ride out as Google Forms links in the announcement text.


## Module structure

| Module | Role |
|---|---|
| `sharing-interface.js` | Canonical method contract; validated at init |
| `sharing-envelope.js` | Invite code encode/decode (`DLC1.<base64url>`) |
| `sharing-drive.js` | Drive adapter |
| `sharing-ui.js` | Share popovers, badges, join flow (group management itself is the Group tab, `groups.js`) |
| `sharing-file-reconcile.js` | Intent-aware item-file reconciliation |
| `sharing-mutation-queue.js` | Per-item queued update mutations |
| `shared-pointers.js` | Creator grace period and duplicate personal-pointer repair |
| `shared-routing.js` | Shared-item routing: origin stamp, personal rules, landing resolver |
| `group-messages.js` | The conversation engine: log, gates, receipts, outbox — transport-free; Drive hosts it, demo settles locally, the cache reads the snapshot |
| `group-games.js` | The group games engine: pair stamp, verify-and-append writes, judged transitions — transport-free; Drive hosts it, demo settles locally, the cache answers empty |
| `groups.js` | The Group tab: sidebar, Items / Routing / Messages / Games / Members |
| `announcements.js` | The built-in announcements group: bundled announcements and tips, reader state — deliberately outside the sharing adapter |
| `sharing.js` | Factory that picks adapter by backend mode |

## Related

- [ADR 0005 — Sharing behind adapter interface](adrs/0005-sharing-behind-adapter-interface.md)
- [Setup Guide](setup.md)
- [Privacy — Google Drive scopes and data exchange](privacy.md)
- [Privacy Masking](privacy-masking.md) — the per-member `privacy` flag on the pointer row
