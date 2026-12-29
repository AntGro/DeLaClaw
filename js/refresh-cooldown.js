// One refresh gate for every view an outside change can repaint:
// TODOs, Habits and Lists rate-limit their reloads, and Memory,
// events, birthdays, Welcome, the Calendar resize repaint and Groups
// join with no cooldown — they need the same hold, not a second
// mechanism beside it. Settings reload paints nothing, and the search
// debounces and poll single-flights already trail or recur.
//
// The cooldown exists so an explicit refresh and the realtime or poll
// refresh it provokes do not fetch the same tables back to back. It
// used to SKIP a request landing inside it, and a skipped request is
// a lost one: a sharing sync that planted a pointer inside the window
// was never asked again, so the item sat in the data and off the screen
// until some incidental refresh. A request is now delayed, never
// dropped:
//
// - Inside the cooldown it schedules exactly one trailing refresh at
//   the cooldown's end. Later requests join that one and never push it
//   back — the end is fixed by the last completion, so a steady stream
//   of requests cannot debounce the refresh away forever.
// - While a refresh is in flight, a request queues the same one
//   trailing refresh to run as soon as that run settles: the in-flight
//   fetch may predate whatever prompted the request, and running the
//   two concurrently (what the old guard did, its timestamp being set
//   only at completion) let the slower, staler fetch paint last.
//   Serialising also means a request that arrives mid-run is not then
//   made to wait out a cooldown that started after it arrived.
// - A forced request (the caller just wrote the row: a privacy flag, a
//   routing apply, a purge) runs now, or first in line behind an
//   in-flight run. It satisfies a pending trailing refresh instead of
//   leaving one behind it, so the forced read is never followed by a
//   redundant repaint.
// - A trailing refresh that comes due mid-interaction waits it out
//   rather than tearing it down — the request may have been made before
//   the edit started, which is exactly the window delaying opens and
//   skipping never had.
// - An EXTERNAL request (a Drive or sharing poll, realtime, a flush
//   merge's repair, the stale-tab or auth-recovery refetch, a calendar
//   resize) is held the same way even when it could run at once: the
//   user did not ask for it, so it never repaints under their hands —
//   and never drops either, which is what the old isEditing() return in
//   the Drive handler did, leaving the change in the store and off the
//   screen until some incidental refresh. Held requests coalesce into
//   the one pending run, so a poll every few seconds during a long
//   edit still lands as a single repaint. The user's own immediate and
//   forced runs are not held: their callers asked for now.
// - Every caller gets a promise for the run that answers it: a delayed
//   caller resolves when the trailing (or the forced run that absorbed
//   it) finishes, and rejects with its error. Awaiting a refresh
//   therefore means the data is in, where awaiting a skipped one used
//   to mean nothing. The run itself must never await its own gate —
//   that run is the one the gate is waiting on.
//
// The cooldown runs from completion, as it always did, and only a run
// that actually refreshed starts one: the run returns false when it
// read nothing (disconnected, a failed load), so a retry is never made
// to wait out a refresh that never happened. A tab switched away
// meanwhile changes nothing here — the run re-reads the cache, repaints
// only its own view when that view is showing, and fires its
// *-changed event either way.
//
// Pure and clock-injected so the suite drives it with a fake clock
// instead of sleeping through real cooldowns.

export const REFRESH_COOLDOWN_MS = 500;
// How often a trailing refresh held by an edit or a drag looks again.
// Short enough that the data lands as the interaction ends, long enough
// not to spin for the length of an edit.
export const REFRESH_HELD_RECHECK_MS = 250;

export function createRefreshGate(run, {
  cooldownMs = REFRESH_COOLDOWN_MS,
  heldRecheckMs = REFRESH_HELD_RECHECK_MS,
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (timer) => clearTimeout(timer),
  held = () => false,
} = {}) {
  let lastCompletedAt = -Infinity;
  let running = null;   // promise of the run in flight
  let pending = null;   // the one trailing refresh, however many asked

  function execute() {
    const p = (async () => {
      const result = await run();
      if (result !== false) lastCompletedAt = now();
      return result;
    })();
    running = p;
    // Registered before any caller can await p, so the trailing refresh
    // is already under way when an awaiting caller resumes.
    const settled = () => { if (running === p) running = null; startPending(); };
    p.then(settled, settled);
    return p;
  }

  function arm(pendingRun, ms) {
    if (pendingRun.timer !== null) clearTimer(pendingRun.timer);
    pendingRun.timer = setTimer(() => { pendingRun.timer = null; startPending(); }, ms);
  }

  function startPending() {
    if (!pending || running) return;
    if (!pending.force) {
      // A request that queued behind a run bypasses the cooldown that
      // run's completion started; one made inside a cooldown waits for
      // its fixed end.
      const dueAt = pending.afterRun ? -Infinity : lastCompletedAt + cooldownMs;
      const wait = dueAt - now();
      if (wait > 0) { arm(pending, wait); return; }
      if (held()) { arm(pending, heldRecheckMs); return; }
    }
    const next = pending;
    pending = null;
    if (next.timer !== null) clearTimer(next.timer);
    execute().then(next.resolve, next.reject);
  }

  return function requestRefresh(force = false, { external = false } = {}) {
    if (pending) {
      // One trailing refresh answers everyone. Forcing it brings it
      // forward (and past a held interaction); joining it plainly
      // moves nothing, the timer included.
      const { promise } = pending; // forcing may start it, which clears pending
      if (force && !pending.force) { pending.force = true; startPending(); }
      return promise;
    }
    // External and held: queue it like any delayed request — the
    // pending run's recheck is the replay, at most heldRecheckMs after
    // the interaction ends.
    if (!running && (force || (!(external && held()) && now() - lastCompletedAt >= cooldownMs))) return execute();
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    pending = { promise, resolve, reject, force: !!force, afterRun: !!running, timer: null };
    startPending();
    return promise;
  };
}
