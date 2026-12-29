# ADR 0005: Sharing behind a backend adapter interface

Date: 2026-07-20
Status: Accepted

## Context

DeLaClaw needs to share todos, habits, and lists between users (groups, invites, shared items, completions). Original implementation was Google Drive only — folder with JSON files. A second backend implementation must not leak branching into views.

If sharing logic lived in views with backend conditionals, every view (`todos.js`, `habits.js`, `lists.js`) would duplicate branching, leak backend details, and break when adding a third backend. Also violates BYOB principle of adapter parity.

Requirements:
- Same sharing behavior across backends (Drive, Local)
- Views must stay backend-agnostic
- Owner isolation preserved — shared items still enforce owner_id
- Must not require central infrastructure operated by author

## Decision

Sharing is implemented behind a backend adapter interface, not as conditional logic in views.

- Interface: groups, invites, items, completions — common methods for create/join/leave, share/unshare, and completion tracking
- Views interact only with the sharing abstraction, never directly with backend storage
- Each backend provides its own implementation behind same interface:
  - Drive: files/folders + permission ACLs
- Synchronization preserves set semantics — order does not affect sharing state
- Member identity is adapter-owned and group-local: shared state exposes `memberId`, `displayName`, `invitedLabel`, role/status, and join timestamps; raw emails remain permission material only
- Views use `getCurrentMember(groupId)` for "you" detection and `removeUser(groupId, memberId)` for removal; agents use `getAgentSafeGroup(groupId)` to avoid invite tokens or backend permission details

All mutating views check the sharing abstraction; no backend conditionals in feature code — new behavior is added to the adapter interface instead.

## File-based sync reconciliation (amended 2026-09-12)

For file-based backends (Drive, and future kDrive/Dropbox), item synchronization is not implemented per adapter. The reconciliation logic lives in a backend-agnostic engine (`sharing-file-reconcile.js`, zero dependencies): per group entry and item file, in-memory `createdIds`/`deletedIds` intent sets track local creates/deletes not yet acknowledged by a successful upload. Reconciliation retains pending creates, drops remotely-deleted items, and suppresses stale remote copies of pending deletes; both-sides conflicts resolve by newer `updated_at`. Each upload captures the exact intents its payload represents and acknowledges only those on success, so an id created while an upload is in flight stays pending and failed writes retain intents.

Drive transport specifics — ETags, 412 conflict retries, file discovery, polling — stay in the Drive adapter (`sharing-drive.js`), which calls the engine for every merge.

Consequence: future file-based adapters get correct create/delete propagation for free, but must call `markCreated`/`markDeleted` on every local mutation — otherwise reconciliation silently degrades to last-writer-wins.

## Consequences

- Positive: views remain backend-agnostic, new backends only need to implement sharing interface
- Positive: owner isolation enforced at adapter boundary for each implementation
- Positive: sharing behavior is testable via adapter contract, not per-view
- Negative: adapter interface must evolve when new sharing concepts appear (e.g. item ownership on group delete), requiring changes in multiple implementations
- Neutral: introduces dedicated sharing abstraction layer between features and storage

## Alternatives considered

- Backend branching in views — rejected: leaks abstraction, duplicates logic, breaks when adding backends
- Sharing as separate service operated by author — rejected: scaling cost, central infra, violates BYOB
- Drive-only sharing — rejected: not usable for Local users, no server-side enforcement
- Sharing via public links with no groups — rejected: no revocation, no owner isolation, poor UX for ongoing collaboration

## Amendment (2026-12-24)

The interface decision stands. What it covers, and what has actually been built behind it, has changed.

- **Events share too.** The context above lists todos, habits and lists; calendar events joined them on the same generic item path, attachments included, and birthdays deliberately did not. Sharing is per item throughout — a bucket, list or section is never a shared object, and a bulk share is a batch of item shares.
- **Drive is the only real implementation.** "Same sharing behavior across backends (Drive, Local)" was a requirement, not an outcome: `createSharing` knows Drive, a read-only demo stub, and a read-only cache adapter built from the offline snapshot. Local has no sharing, and is not selectable in the UI in any case (ADR 0002's amendment). The alternative rejected above as "Drive-only sharing" is, in effect, where the app is — the interface is what keeps that from leaking into the views, and it is validated at init, so a second implementation still has a contract to meet rather than a codebase to imitate.
- **Not generally live.** Group management is behind a coming-soon gate: the Group tab shows a placeholder, with early access for people who already belong to a group. The logic and existing groups are unaffected.
- **Any member can update or delete any group item**, not only its creator; unshare is the creator's, and other members get copy-to-personal. Member identity stays a stable hashed id with a timestamped log, as decided here.

## Amendment (2026-12-27)

The reconciliation section above lists "ETags, 412 conflict retries" among the Drive transport specifics. That code exists in the adapter, but it has never run: Google Drive returns no ETag on these requests, so no `If-Match` precondition is sent and no 412 comes back. Uploads are unconditional whole-file writes, and the intent engine earns its keep wherever a download meets memory — on the poll, and now before a dirty item-file upload (below). The dead branch is kept for now; nothing should cite it as protection. The decision itself — reconciliation in a backend-agnostic engine, transport in the adapter — stands, and is what a future backend with real preconditions would plug into.

The poll window is no longer the collision window for item files. A dirty item file is downloaded and reconciled intent-aware before it is uploaded (`reconcileAndUploadGroupFile` in the Drive adapter, the engine still backend-agnostic), so a member who wrote inside the same poll window keeps their rows; only flushes whose download-to-upload intervals overlap — about a second — end last-upload-wins, and a transient download failure defers the debounced flush rather than writing blind. This is not optimistic locking and does not become it: nothing on Drive can refuse the second write. `group.json` stays a blind whole-file write, roster rows carrying neither timestamps nor the intents a merge would need. The personal tables are untouched and keep their poll-window caveat — same account, other devices, a different risk and a different decision.

## Amendment (2026-12-27, group messaging)

Groups gained a conversation, and it is recorded here rather than in a new ADR because it is this decision applied, not a new one: the interface grew, the views stayed backend-agnostic, and no infrastructure appeared.

- **Two files the folders already had.** `messages.json` for the flat log and `extra_1.json` — the first placeholder — for read cursors. Both were in the required join set from creation, so every grant covered them and there was no migration. The placeholders earned their keep exactly as intended; `extra_2..10.json` and `games.json` remain.
- **Not an item type.** A message has no pointer, bucket or placement, so it is deliberately outside `SHARING_ITEM_TYPES` and every derivation from it. The cost is named: the snapshot, the polls and the flush list carry the conversation explicitly, where a type would have been carried by construction. The alternative — inventing a pointer row for a line in a log — would have made routing, masking and repair all answer questions about something that is not an item.
- **A transport-free engine behind the interface.** `group-messages.js` holds the log, the gates and the receipts; Drive hosts it over the group folder, the demo stub in memory, the cache from the snapshot. Both files write through the pre-flush download above, with merges of their own — cursors by furthest position, never the item merge, whose absence means deletion.
- **No push, by construction.** With no server there is nothing to push from: 4-second polling while a conversation is open, 15 otherwise, nothing when the app is closed. Receipts are always on, retention is the newest 200, and authorship is a label on a member-writable file, not a security property. A real messaging service would give delivery, encryption and proof of authorship; it would also be the central infrastructure this ADR refused, and the conversation is sized to what a shared folder can honestly do.

## Amendment (2026-12-28)

The 2026-12-24 amendment above records group management as "behind a coming-soon gate". That is no longer true: the gate was removed outright in v2.34.13 — not flipped. The Group tab is ungated: no release flag, no access phrase, no persisted per-device unlock; the phrase check, the unlock state and the placeholder render were deleted from the code, and the tab renders its real interface directly. The rest of this ADR is unaffected.

## Amendment (2026-12-29)

The 2026-12-27 amendment above says `group.json` "stays a blind whole-file write". That is now overbroad. Since v2.40.4, the two creator edits that own exactly one field — **rename** (`renameGroup`) and the **group photo** (`setGroupAvatar`) — refresh before writing (`refreshGroupForWholeEdit` in the Drive adapter): download the `group.json` now on Drive, adopt it wholesale — no merge, the roster merge of the item path is never involved, for the resurrection reasons the 2026-12-27 amendment gives — re-apply only their field, then save. A failed or empty download aborts the edit rather than writing blind. Their collision window is the download-to-upload interval, the same residual the item files live with.

Every other roster write remains a blind whole-file write with the poll-window exposure: invite and re-invite, member removal, the join flip and its load-time repair, a member's own display-name edit, the leave flip, and the creator's sweep that clears `left` rows. Those are multi-field or roster-structural changes with no single field to re-apply onto an adopted copy, and they record no intent a merge could protect; making them safe is still its own design, not a caller of the item mechanism. The 2026-12-27 sentence should be read with this carve-out.
