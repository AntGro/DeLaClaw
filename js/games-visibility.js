// ===================================================================
// GAMES VISIBILITY — the per-user setting that hides the games
// ===================================================================
// DeLaClaw is a productivity app first, and the games are a
// temptation some users would rather not have in front of them.
// Settings → General → Games carries a master switch ("Show
// games") and one toggle per game under it. A hidden game leaves
// every surface that offers or advertises it: the game switchers
// of the built-in group's Games subview and of a real group's
// Games subview (all three hidden and the subview's chip itself
// goes), the deep links that name it (they land on the group
// without opening the pane), the your-move derivation (the group
// row pill, the app tab badge, the document title) and the group
// pane's fast loop.
//
// The setting is presentation only, and deliberately toothless
// against the data: games_state, the group game files, the stats
// and any game in progress are never touched, so re-showing a
// game restores it exactly as it stood, mid-game included. It is
// per-user — the other member of a group keeps their own view,
// and no group file is ever written because of it.
//
// Storage follows the announcements_state pattern: one personal
// settings blob (`games_visibility`) in the user's own settings
// table, synced through their Drive like every other personal
// table — so the choice follows the user across devices, unlike
// the biometric gate, which is per-device by nature. Demo mode
// falls back to localStorage. Games are opt-out: a missing or
// partial record means visible — only an explicit false hides.

import state from './state.js';
import { t } from './i18n.js';
import { esc, showToast } from './utils.js';
import { lucideIcon } from './icons.js';

export const GAMES_VISIBILITY_KEY = 'games_visibility';
export const GAMES_VISIBILITY_LS_KEY = 'claw_cc_games_visibility';
export const VISIBILITY_GAMES = ['chess', 'backgammon', 'tarot'];

const ALL_VISIBLE = { enabled: true, chess: true, backgammon: true, tarot: true };

/** Normalise a stored blob (or a raw object) into the full
 *  record. Shown-by-default semantics: a flag moves only on an
 *  explicit boolean — a missing key, a malformed blob or a
 *  non-boolean value all leave the game visible, because hiding
 *  is the opt-out the user has to ask for. */
export function parseGamesVisibility(raw) {
  let parsed = null;
  if (typeof raw === 'string' && raw) {
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
  } else if (raw && typeof raw === 'object') parsed = raw;
  const out = { ...ALL_VISIBLE };
  if (parsed && typeof parsed === 'object') {
    for (const key of ['enabled', ...VISIBILITY_GAMES]) {
      if (typeof parsed[key] === 'boolean') out[key] = parsed[key];
    }
  }
  return out;
}

/** Is one game visible under a record? The master switch gates
 *  every game; under it, the game's own toggle decides. A null
 *  record — nothing stored, or the load still in flight — shows
 *  everything: absence means visible. */
export function gameVisible(record, game) {
  if (!VISIBILITY_GAMES.includes(game)) return false;
  if (!record) return true;
  return record.enabled !== false && record[game] !== false;
}

/** The visible games, in the switchers' standing order. */
export function visibleGames(record) {
  return VISIBILITY_GAMES.filter(game => gameVisible(record, game));
}

export function anyGameVisible(record) {
  return visibleGames(record).length > 0;
}

/** The settings round-trip, announcements-style: three outcomes,
 *  kept distinct — the stored record, a fresh all-visible record
 *  (the query succeeded and no row exists), and null, the read
 *  itself failed. The distinction is load-bearing for the same
 *  reason as the reader state's: a failed read must never be
 *  mistaken for a fresh record, because the next save writes the
 *  whole blob and would erase the real one. */
export async function loadGamesVisibility(db) {
  try {
    const { data, error } = await db.from('settings').select('value').eq('key', GAMES_VISIBILITY_KEY);
    if (error) throw error;
    return parseGamesVisibility(data?.[0]?.value);
  } catch (e) {
    console.warn('loadGamesVisibility:', e);
    return null;
  }
}

export async function saveGamesVisibility(db, value) {
  const { error } = await db.from('settings').upsert(
    { key: GAMES_VISIBILITY_KEY, value: JSON.stringify(value), updated_at: new Date().toISOString() },
    { onConflict: 'key' });
  if (error) throw error;
}

/** Demo fallback, on the announce pattern: the demo adapter is
 *  reseeded on every boot, so localStorage is what survives a
 *  reload there. Deliberately no null outcome — a local read has
 *  no transient failure mode, and demo state is single-device
 *  with no synced blob anywhere for a blind write to clobber. */
export function loadGamesVisibilityLocal(storage) {
  try { return parseGamesVisibility(storage.getItem(GAMES_VISIBILITY_LS_KEY)); }
  catch { return { ...ALL_VISIBLE }; }
}

export function saveGamesVisibilityLocal(storage, value) {
  try { storage.setItem(GAMES_VISIBILITY_LS_KEY, JSON.stringify(value)); }
  catch (e) { console.warn('saveGamesVisibilityLocal:', e); }
}

/** The visibility session, on the announce reader's discipline:
 *  only a successful load is cached, writes are no-ops while the
 *  state is unavailable (never write blind on a failed read), and
 *  a failed save reverts the change it was persisting and throws,
 *  so a caller can surface it — an unsaved change is never
 *  presented as landed. Derivations never wait on the load: until
 *  a record lands, `visibility()` is the all-visible default,
 *  which is what an absent record means anyway. */
export function createGamesVisibility({ load, save }) {
  let current = null;   // the loaded record; null while unavailable
  let inflight = null;  // the shared in-flight load, if any
  async function ensure() {
    if (current) return current;
    if (!inflight) {
      inflight = (async () => {
        let loaded = null;
        try { loaded = await load(); } catch { loaded = null; }
        inflight = null;
        if (loaded) current = loaded;
        return current;
      })();
    }
    return inflight;
  }
  return {
    /** The loaded record, or null while no load has succeeded. */
    get: () => current,
    ensure,
    /** The record derivations read: the loaded one, or the
     *  all-visible default while none has landed. */
    visibility: () => current || { ...ALL_VISIBLE },
    /** Apply a patch ({enabled} and/or one flag per game) and
     *  persist. False while the state is unavailable; a failed
     *  save reverts the patch and throws. */
    async set(patch) {
      if (!current) return false;
      const previous = current;
      current = parseGamesVisibility({ ...current, ...patch });
      try { await save(current); }
      catch (e) { current = previous; throw e; }
      return true;
    },
  };
}

// ── The live session ────────────────────────────────────────────
// One instance for the app, wired the way the views wire the
// announce reader: the Drive settings blob, localStorage in
// demo, and no write at all in read-only mode.

const _liveVisibility = createGamesVisibility({
  load: async () => (state.demoMode
    ? loadGamesVisibilityLocal(localStorage)
    : await loadGamesVisibility(state.db)),
  save: async (value) => {
    if (state.readOnlyMode) return;
    if (state.demoMode) saveGamesVisibilityLocal(localStorage, value);
    else await saveGamesVisibility(state.db, value);
  },
});

export function ensureGamesVisibility() { return _liveVisibility.ensure(); }

/** The record every surface derives from, synchronously: the
 *  loaded one, or all-visible until a load lands. */
export function gamesVisibility() { return _liveVisibility.visibility(); }

export function gameIsVisible(game) { return gameVisible(gamesVisibility(), game); }
export function visibleGameKeys() { return visibleGames(gamesVisibility()); }
export function gamesAnyVisible() { return anyGameVisible(gamesVisibility()); }

export function setGamesVisibility(patch) { return _liveVisibility.set(patch); }

// ── Settings → General → Games ──────────────────────────────────
// Rendered into the General pane's container by openSettings and
// on language change, the privacy gate's pattern: every string
// goes through t() at paint time, and the rows are the standing
// .setting-toggle-row the Display group uses. One toggle at a
// time: while a save flies the rows wear .is-pending and further
// taps are ignored, so a double-tap can never double-flip.

const GAME_ROW_ICONS = { chess: 'crown', backgammon: 'backgammon', tarot: 'tarot-card' };
let _visTogglePending = false;

export async function renderGamesVisibilitySettings() {
  const box = document.getElementById('gamesVisibilitySettings');
  if (!box) return;
  await ensureGamesVisibility();
  const record = gamesVisibility();
  const row = (kind, icon, label, on, dim) => `
    <div class="setting-toggle-row${on ? ' checked' : ''}${dim ? ' vis-dim' : ''}${kind !== 'master' ? ' vis-child' : ''}" data-action="games-visibility-toggle" data-toggle="${kind}">
      <span class="setting-toggle-icon">${lucideIcon(icon, 16, 'currentColor')}</span>
      <span class="setting-toggle-text">${esc(label)}</span>
      <span class="setting-toggle-switch"></span>
    </div>`;
  box.innerHTML = `
    <div class="setting-group-label">${esc(t('games.vis_title'))}</div>
    <p class="setting-hint">${esc(t('games.vis_hint'))}</p>
    ${row('master', 'board-games', t('games.vis_show'), record.enabled, false)}
    ${VISIBILITY_GAMES.map(game => row(game, GAME_ROW_ICONS[game], t(`games.${game}`), record[game], !record.enabled)).join('')}`;
}

async function gamesVisibilityToggle(kind) {
  if (_visTogglePending) return;
  const record = gamesVisibility();
  const patch = kind === 'master' ? { enabled: !record.enabled }
    : VISIBILITY_GAMES.includes(kind) ? { [kind]: !record[kind] }
    : null;
  if (!patch) return;
  _visTogglePending = true;
  const box = document.getElementById('gamesVisibilitySettings');
  box?.querySelectorAll('.setting-toggle-row').forEach(r => r.classList.add('is-pending'));
  try {
    // A landed change repaints the surfaces it empties or fills:
    // the groups view (chips, switchers, counts) re-renders
    // behind the modal, so closing Settings shows the new state.
    if (await setGamesVisibility(patch)) window.renderGroups?.();
  } catch {
    showToast(t('toast.update_failed'), 'error');
  } finally {
    _visTogglePending = false;
    await renderGamesVisibilitySettings();
  }
}

window.gamesVisibilityToggle = (kind) => { gamesVisibilityToggle(kind); };
