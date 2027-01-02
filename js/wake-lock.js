// ── Screen Wake Lock ──
// During a full-audio run or a dictation take the screen must
// stay awake: an open microphone does not stop the auto-lock
// timer in a web page, and when the screen locks the page is
// suspended and the take dies with it. The Screen Wake Lock
// API (navigator.wakeLock, Safari 18.4+ / iOS 18.4+, installed
// PWAs included) suspends auto-lock while a lock is held.
//
// Holders are named — 'run' for a full-audio run-through,
// 'dictation' for a Speak recording. The lock is requested
// while any holder stands and released when the last one
// drops, so overlapping holders (a run holding the lock while
// one of its takes runs) never release it early. Every failure
// is swallowed: a wake lock must never break the flow it
// protects, and where the API is absent every call here is a
// silent no-op. No UI, no setting — the lock simply follows
// the run / recording lifecycle in flashcards.js.

const _holders = { run: false, dictation: false };
let _sentinel = null;    // the live WakeLockSentinel, if any
let _requesting = false; // a request() promise is in flight
let _listenersBound = false;

export function wakeLockSupported() {
  return typeof navigator !== 'undefined' && 'wakeLock' in navigator
    && typeof navigator.wakeLock?.request === 'function'
    && typeof document !== 'undefined';
}

export function wakeLockDesired() {
  return _holders.run || _holders.dictation;
}

// Whether a lock is actually held right now (a request can be
// in flight, or have been rejected, while a holder stands).
export function wakeLockHeld() {
  return !!_sentinel;
}

// The current holders, for tests and diagnostics.
export function wakeLockHolders() {
  return { run: _holders.run, dictation: _holders.dictation };
}

function bindWakeLockListeners() {
  if (_listenersBound || typeof document === 'undefined') return;
  _listenersBound = true;
  // The browser releases the lock itself when the page hides.
  // When the page comes back with a holder still standing, ask
  // again; a re-request outside a user gesture may be rejected
  // on strict implementations, which ensureWakeLock swallows —
  // the pointerdown below then retries on the next tap anywhere
  // while a holder stands.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') ensureWakeLock();
  });
  document.addEventListener('pointerdown', () => {
    if (wakeLockDesired() && !_sentinel) ensureWakeLock();
  }, true);
}

async function ensureWakeLock() {
  if (!wakeLockDesired() || _sentinel || _requesting || !wakeLockSupported()) return;
  bindWakeLockListeners();
  _requesting = true;
  try {
    const s = await navigator.wakeLock.request('screen');
    _requesting = false;
    if (!wakeLockDesired() || _sentinel) {
      // Every holder dropped while the request was in flight,
      // or a concurrent request landed first: hand this one
      // straight back.
      try { await s.release(); } catch { /* already gone */ }
      return;
    }
    _sentinel = s;
    s.addEventListener('release', () => { if (_sentinel === s) _sentinel = null; });
  } catch {
    _requesting = false;
    // Rejected (page hidden, no user activation, battery
    // saver): the visibility / pointerdown retries above pick
    // it up while a holder still stands.
  }
}

export function holdWakeLock(name) {
  if (!(name in _holders) || _holders[name]) return;
  _holders[name] = true;
  ensureWakeLock();
}

export function releaseWakeLock(name) {
  if (!(name in _holders) || !_holders[name]) return;
  _holders[name] = false;
  if (wakeLockDesired() || !_sentinel) return;
  const s = _sentinel;
  _sentinel = null;
  try {
    const p = s.release();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch { /* already released */ }
}
