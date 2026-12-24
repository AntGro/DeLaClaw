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
