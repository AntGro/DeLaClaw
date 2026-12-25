// ===================================================================
// privacy-gate.js — The optional biometric gate in front of reveals.
//
// Off by default, per device and per origin. When the user turns it
// on, the platform authenticator (Face ID, Touch ID, a fingerprint,
// or the device PIN the platform itself offers instead) must verify
// them before anything masked is revealed; one success opens a
// five-minute window, then the gate re-locks and any reveal still on
// screen is cleared with a repaint.
//
// This is a gate, not encryption, and it says so in Settings. There
// is no server: enrolment stores only the credential id in this
// browser's localStorage, and a verification checks that the
// credential the platform returned is that one and that its
// authenticatorData carries the userVerified flag. No attestation,
// no signature check against a stored public key, no challenge a
// server issued — a determined person with the unlocked device and
// developer tools can walk around it, and the data at rest is exactly
// what it was. What it stops is the casual case it was built for:
// someone borrowing the unlocked phone and tapping an eye.
//
// The record is a global localStorage key, never scoped per backend
// and never synced: one device, one gate, demo included — a demo
// that revealed freely on a gated device would be a side door with
// sample data behind it, and enrolment from demo is the same
// device-local credential as anywhere else. An unenrolled device
// reveals exactly as it did before the gate existed.
// ===================================================================

import { t } from './i18n.js';
import { lucideIcon } from './icons.js';
import { esc, showToast } from './utils.js';
import {
  GATE_WINDOW_MS, gateDecision, parseGateRecord,
  bytesToBase64url, base64urlToBytes, authenticatorUserVerified,
} from './privacy-gate-pure.js';

const GATE_LS_KEY = 'cc-privacy-gate';

let _unlockedUntil = 0;
let _lockTimer = null;
let _pendingVerify = null; // one prompt at a time, shared by every caller
let _pendingSettings = false;
let _onLock = null;

/** privacy.js registers what re-locking must clear and repaint. */
export function setPrivacyGateLockHandler(fn) { _onLock = fn; }

function gateRecord() {
  try { return parseGateRecord(localStorage.getItem(GATE_LS_KEY)); } catch { return null; }
}

function saveGateRecord(record) {
  try {
    if (record) localStorage.setItem(GATE_LS_KEY, JSON.stringify(record));
    else localStorage.removeItem(GATE_LS_KEY);
  } catch { /* storage refused: the gate simply stays as it was */ }
}

export function privacyGateEnabled() {
  const r = gateRecord();
  return !!(r && r.enabled && r.credentialId);
}

async function platformAuthenticatorAvailable() {
  try {
    return !!(window.PublicKeyCredential
      && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
  } catch { return false; }
}

function lockGate() {
  _unlockedUntil = 0;
  clearTimeout(_lockTimer);
  _lockTimer = null;
  _onLock?.();
}

function openWindow() {
  _unlockedUntil = Date.now() + GATE_WINDOW_MS;
  clearTimeout(_lockTimer);
  // Re-locking clears reveals too: the reveal idle minute is shorter
  // than the window, but a reveal made at 4:59 would otherwise sit
  // on screen past the moment the gate closed.
  _lockTimer = setTimeout(lockGate, GATE_WINDOW_MS);
}

/**
 * One WebAuthn assertion against the enrolled credential. Resolves
 * true only when the platform returns that credential with the
 * userVerified flag set; a cancel, a failed face, a missing
 * credential and a browser error are all simply false. Concurrent
 * callers share the pending prompt, so a double-tap (or an eye and
 * an edit in the same breath) can never stack two OS prompts.
 */
function verifyWithPlatform(record) {
  if (_pendingVerify) return _pendingVerify;
  _pendingVerify = (async () => {
    try {
      const cred = await navigator.credentials.get({
        publicKey: {
          challenge: crypto.getRandomValues(new Uint8Array(32)),
          allowCredentials: [{ type: 'public-key', id: base64urlToBytes(record.credentialId) }],
          userVerification: 'required',
          timeout: 60000,
        },
      });
      if (!cred || bytesToBase64url(new Uint8Array(cred.rawId)) !== record.credentialId) return false;
      return authenticatorUserVerified(cred.response?.authenticatorData);
    } catch { return false; }
  })().finally(() => { _pendingVerify = null; });
  return _pendingVerify;
}

/**
 * The chokepoint every reveal asks. True at once when no gate is on
 * this device or the five-minute window is open; otherwise one
 * platform prompt, and only a success opens the window.
 */
export async function ensurePrivacyUnlocked() {
  const record = gateRecord();
  const decision = gateDecision(record, _unlockedUntil, Date.now());
  if (decision !== 'verify') return true;
  if (!await verifyWithPlatform(record)) {
    showToast(t('privacy.gate_failed'), 'error');
    return false;
  }
  openWindow();
  return true;
}

async function enrolCredential() {
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      // rp.id is left to default to this origin's host: enrolment is
      // per origin, so dev and production each enrol their own.
      rp: { name: 'DeLaClaw' },
      user: {
        id: crypto.getRandomValues(new Uint8Array(16)),
        name: 'delaclaw-privacy',
        displayName: 'DeLaClaw privacy',
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },   // ES256
        { type: 'public-key', alg: -257 }, // RS256
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'preferred',
      },
      attestation: 'none',
      timeout: 60000,
    },
  });
  if (!cred) return null;
  // Where the browser exposes it, hold enrolment to the same
  // userVerified check a reveal gets; older Safari may not, and the
  // create() itself already required user verification.
  const authData = cred.response?.getAuthenticatorData?.();
  if (authData && !authenticatorUserVerified(authData)) return null;
  return bytesToBase64url(new Uint8Array(cred.rawId));
}

// ── Settings ─────────────────────────────────────────────────────────
// Rendered into the General pane's container by openSettings and on
// language change, so every string goes through t() at paint time.

export async function renderPrivacyGateSettings() {
  const box = document.getElementById('privacyGateSettings');
  if (!box) return;
  const record = gateRecord();
  const available = await platformAuthenticatorAvailable();
  const btn = (action, icon, label) =>
    `<button type="button" class="settings-data-btn" data-action="${action}">${lucideIcon(icon, 16)}<span>${esc(label)}</span></button>`;
  let body;
  if (!available && !record) {
    body = `<p class="setting-hint">${esc(t('privacy.gate_unavailable'))}</p>`;
  } else if (!record) {
    body = btn('privacy-gate-enable', 'lock', t('privacy.gate_enable'));
  } else if (record.enabled) {
    body = `<p class="setting-hint">${esc(t('privacy.gate_on'))}</p>`
      + btn('privacy-gate-disable', 'eye', t('privacy.gate_disable'))
      + ' ' + btn('privacy-gate-remove', 'trash-2', t('privacy.gate_remove'));
  } else {
    body = `<p class="setting-hint">${esc(t('privacy.gate_off'))}</p>`
      + btn('privacy-gate-enable', 'lock', t('privacy.gate_enable'))
      + ' ' + btn('privacy-gate-remove', 'trash-2', t('privacy.gate_remove'));
  }
  box.innerHTML = `
    <div class="setting-group-label">${esc(t('privacy.gate_title'))}</div>
    <p class="setting-hint">${esc(t('privacy.gate_hint'))}</p>
    ${body}`;
}

/** One Settings action at a time; the buttons disable while it runs. */
async function settingsAction(fn) {
  if (_pendingSettings) return;
  _pendingSettings = true;
  const box = document.getElementById('privacyGateSettings');
  box?.querySelectorAll('button').forEach(b => { b.disabled = true; });
  try { await fn(); } finally {
    _pendingSettings = false;
    await renderPrivacyGateSettings();
  }
}

async function enableGate() {
  await settingsAction(async () => {
    const record = gateRecord();
    if (record) {
      // Re-enabling proves the enrolled credential still answers,
      // so the gate never turns on in a state nobody can pass.
      if (!await verifyWithPlatform(record)) { showToast(t('privacy.gate_failed'), 'error'); return; }
      saveGateRecord({ ...record, enabled: true });
      openWindow();
    } else {
      let credentialId = null;
      try { credentialId = await enrolCredential(); } catch { credentialId = null; }
      if (!credentialId) { showToast(t('privacy.gate_failed'), 'error'); return; }
      saveGateRecord({ enabled: true, credentialId, createdAt: Date.now() });
      openWindow();
    }
    showToast(t('privacy.gate_enabled'), 'success');
  });
}

async function disableGate() {
  await settingsAction(async () => {
    const record = gateRecord();
    if (!record) return;
    // Verification even inside an open window: turning the gate off
    // outlives the window, so it asks again.
    if (record.enabled && !await verifyWithPlatform(record)) {
      showToast(t('privacy.gate_failed'), 'error');
      return;
    }
    saveGateRecord({ ...record, enabled: false });
    lockGate();
  });
}

async function removeGate() {
  await settingsAction(async () => {
    const record = gateRecord();
    if (!record) return;
    if (record.enabled && !await verifyWithPlatform(record)) {
      showToast(t('privacy.gate_failed'), 'error');
      return;
    }
    // The local record goes; the passkey itself stays in the
    // platform's store until the user deletes it there — the hint
    // in Settings says the credential lives on the device.
    saveGateRecord(null);
    lockGate();
  });
}

window.privacyGateEnable = () => { enableGate(); };
window.privacyGateDisable = () => { disableGate(); };
window.privacyGateRemove = () => { removeGate(); };

// Test surface, lock-only by construction: it can report the gate's
// state and expire the window early, never open it. Verification
// harnesses enrol through the real WebAuthn flow (a virtual
// authenticator) and use this to reach expiry without waiting.
window.__dlcPrivacyGate = {
  state: () => ({ enabled: privacyGateEnabled(), unlockedUntil: _unlockedUntil }),
  expireWindow: () => lockGate(),
};
