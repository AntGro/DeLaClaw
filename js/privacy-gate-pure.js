// ===================================================================
// privacy-gate-pure.js — The biometric reveal gate's pure decisions.
//
// DOM-free and storage-free (same pattern as privacy-pure.js) so the
// suite can pin the window arithmetic, the stored record's shape and
// the authenticator-data check with real inputs. privacy-gate.js owns
// WebAuthn, localStorage, timers and the Settings UI.
// ===================================================================

/** One successful verification opens reveals for five minutes. */
export const GATE_WINDOW_MS = 5 * 60 * 1000;

/** The unlock window is open strictly until its deadline. */
export function gateWindowOpen(unlockedUntil, now) {
  return typeof unlockedUntil === 'number' && unlockedUntil > now;
}

/**
 * What a reveal must do: 'off' (no gate on this device — reveals work
 * exactly as they did before the gate existed), 'open' (inside the
 * five-minute window), or 'verify' (prompt first). A record without a
 * credential id is off whatever its flag says: a gate nobody can pass
 * would lock the user out of their own hidden items.
 */
export function gateDecision(record, unlockedUntil, now) {
  if (!record || !record.enabled || !record.credentialId) return 'off';
  return gateWindowOpen(unlockedUntil, now) ? 'open' : 'verify';
}

/**
 * The stored record, or null. Only a credential id (base64url), the
 * on/off flag and when it was enrolled ever persist; anything else in
 * the slot — another app version, hand-edited storage — reads as no
 * gate rather than a broken one.
 */
export function parseGateRecord(raw) {
  if (!raw) return null;
  let v;
  try { v = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return null; }
  if (!v || typeof v.credentialId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(v.credentialId)) return null;
  return {
    enabled: v.enabled === true,
    credentialId: v.credentialId,
    createdAt: typeof v.createdAt === 'number' ? v.createdAt : null,
  };
}

export function bytesToBase64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64urlToBytes(s) {
  const b64 = String(s).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - b64.length % 4) % 4));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

/**
 * The userVerified flag (UV, 0x04) in WebAuthn authenticatorData:
 * 32 bytes of rpIdHash, then one flags byte. This is the one claim
 * the app checks itself — that the authenticator says it verified
 * the user (Face ID, Touch ID, fingerprint, or the device PIN the
 * platform offers instead), not merely that a credential was touched.
 * Short or missing data is not verified.
 */
export function authenticatorUserVerified(authenticatorData) {
  const bytes = authenticatorData instanceof Uint8Array
    ? authenticatorData
    : (authenticatorData ? new Uint8Array(authenticatorData) : null);
  return !!bytes && bytes.length > 32 && (bytes[32] & 0x04) !== 0;
}
