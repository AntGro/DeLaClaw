# ADR 0013: The biometric privacy gate is a local WebAuthn gate, not encryption

Date: 2026-12-29 (decided and shipped 2026-12-25, v2.32.342–v2.32.343)
Status: Accepted

## Context

Privacy masking hides chosen content on screen behind an eye. By default anyone holding the unlocked device can tap the eye and read everything — fine against a shared screen, useless against the borrowed-phone case the feature is actually for. Masking needed an optional lock that asks the device to verify its owner before a reveal.

The lock's shape is constrained by the app's architecture. There is no server: nothing can issue a challenge, hold a public key, or verify an assertion. The data at rest is the user's own files, unchanged by masking — masking is an on-screen feature, and anything calling itself protection here must not pretend to be more. The gate also has to work per device (a borrowed phone is the threat, not a borrowed account), per origin, and without breaking the demo or the browser extension, which are separate surfaces over the same data.

## Decision

The gate is a **local WebAuthn check in front of reveals** (`js/privacy-gate.js`, pure decisions in `js/privacy-gate-pure.js`):

- Off by default. When the user turns it on (Settings, General), revealing masked content first requires the platform authenticator — Face ID, Touch ID, a fingerprint, or the device PIN the platform itself offers instead.
- Enrolment stores only the credential id, in this browser's localStorage (`cc-privacy-gate`) — never synced, never scoped per backend: one device, one gate. Verification checks that the returned credential is the enrolled one and that its `authenticatorData` carries the userVerified flag. No attestation, no stored public key, no signature check, no server challenge — deliberately, because there is no server to do more and the honest guarantee is the casual one: it stops someone borrowing the unlocked phone and tapping an eye, not a determined person with the unlocked device and developer tools. Settings and the privacy policy say exactly this: **a gate, not encryption**; the data at rest is exactly what it was.
- One success opens a **ten-minute window** (`GATE_WINDOW_MS`), then the gate re-locks and any reveal still on screen is cleared with a repaint. One prompt at a time, shared by every caller.
- Enrolment is **per origin**: `rp.id` defaults to the host, so `delaclaw.com` and `dev.delaclaw.pages.dev` enrol separately, and an installed PWA is its own context again on some platforms. Clearing site data removes the gate — the locked-out path, stated in the docs, deliberately not a UI hint for borrowers. Removing the in-app record deletes only the local record; the passkey stays in the platform store until the user deletes it there.
- **Demo shares the device gate**: the record is global to the browser, not per backend, so a demo on a gated device cannot reveal freely — a side door with sample data behind it is still a side door, and enrolment from demo is the same device-local credential as anywhere else. An unenrolled device reveals exactly as it did before the gate existed.
- **The extension never reveals.** It cannot read the app's device-local gate state or run WebAuthn for the app's origin from a popup, so its eye was removed outright: the extension worker strips masked names to a fixed-width mask, and revealing happens only in the app, gate or no gate.
- The gate guards reveals only. Group messages are unmaskable and read no privacy state; Google Calendar sync is untouched — a hidden item still mirrors under its real title.

## Consequences

- Positive: the borrowed-phone case is covered with the platform's own biometrics, no password to invent, sync or leak, and no change to any stored data.
- Positive: the guarantee is stated at its real strength everywhere it is described (Settings, privacy policy, the privacy contract), so no user mistakes the gate for encryption of their Drive files.
- Negative: the gate is only as strong as the browser profile — clearing site data removes it, and developer tools walk around it. That is accepted and documented, not a bug to be fixed later by accretion.
- Negative: per-origin enrolment means the same user enrols separately on production, on the dev preview and possibly in the installed PWA.
- Neutral: `window.__dlcPrivacyGate` is a lock-only test surface (state plus expiring the window); nothing exposed can open the gate.

## Alternatives considered

- A PIN or password checked in the app — rejected: a secret the app stores or hashes itself is one more credential to protect, sync-decide and recover, and it verifies knowledge, not the person holding the device.
- Encrypting masked content at rest — rejected: it would change the data model of every backend and the sharing payloads for an on-screen feature, and key custody with no server is a worse problem than the one being solved.
- Full WebAuthn verification with a stored public key and signature checks — rejected as ceremony without a server: the client would be verifying itself, adding failure modes while buying no guarantee beyond the credential-id and userVerified checks.
- Gating the whole app at launch instead of reveals — rejected: masking is per-item and most of the app is unmasked; locking the app punishes every open for the few hidden rows.
