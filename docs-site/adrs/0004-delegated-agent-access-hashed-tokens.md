# ADR 0004: Delegated agent access via hashed bearer tokens at adapter boundary

Date: 2026-07-20
Status: Superseded in practice — the verification contract specified here was not implemented. Agent access shipped as adapter-level token management (issue, list, revoke) with the validation method still to be decided; the current invariants live in the agents feature contract (`.agents/contracts/agents.md`). The feature is also behind a release gate (coming soon) as of October 2026.

## Context

DeLaClaw needs external agents (automations, background workers, custom tools) to act on behalf of a user without sharing the user's session. Must work across BYOB backends (Local, Drive) and must not require central infrastructure operated by the author.

Requirements:
- Revocable, scoped, expiring delegation
- Owner isolation preserved — agent cannot act across owners
- No plaintext secrets at rest — DB leak must not expose tokens
- Same surface for all backends via `js/db.js`, no `if (backend===)` in views

## Decision

Delegated access is implemented as an adapter-level capability. Agents authenticate using opaque bearer tokens. Backends MUST verify delegation and translate it into an owner-scoped authorization context before data access.

Contract:

- Authentication: caller passes `Authorization: Bearer <agent_token>`
- Storage: only `token_hash = sha256(token)` UNIQUE is persisted, plus `owner_id`, `scope`, `expires_at`, `revoked_at`, `last_used_at`; plaintext returned once on creation via `create_agent_grant()`
- Verification: hash the bearer, lookup unrevoked + unexpired grant, check scope, enforce `owner_id`
- Authorization: `owner only` for management, `owner or agent` for data access where verified agent's `owner_id` equals row's `owner_id`
- Lifecycle: revocation via `revoke_agent_grant(id)` → `revoked_at`; `last_used_at` throttled (5 min)

Trust model: storage adapter is trusted to verify hash + enforce owner isolation; agent is untrusted, limited by scope/expiry/revocation.

## Consequences

- Positive: no central auth service, scoped delegation, plaintext never stored, owner isolation preserved across all backends
- Positive: same `db.js` contract for REST/Drive/Demo
- Negative: each backend needs hash verification + scope + expiry + revocation; current Local/Drive implementations are incomplete (trusted-only gap)
- Negative: bearer token compromise remains possible; security depends on expiry, revocation, and scope limits — hashing protects stored secrets, not a stolen active token
- Neutral: adds agent_grants table + verification helpers per backend

## Alternatives considered

- Share user JWT with agent — rejected: not per-agent revocable, no scope, leaks session
- Short-lived signed JWTs with custom signer — rejected: key management + central infrastructure required
- Plaintext API keys — rejected: DB leak exposes tokens
- Service role bypass for agents — rejected: breaks owner isolation, violates BYOB trust model

## Amendment (2026-12-24)

The status line above is accurate and, if anything, generous: with the coming-soon gate on, the Settings > Agents pane renders the placeholder instead of the management UI, so issuing, listing and revoking are not reachable either. The `agent_grants` table, the hashing and the pane's code exist; no token can be created in the current UI, and nothing would validate one if it could. In particular the Local REST server performs no token validation at all — it has no authentication — so no agent should ever be pointed at it on the strength of this ADR.
