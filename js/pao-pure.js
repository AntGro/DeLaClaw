// ===================================================================
// pao-pure.js — Dependency-free pure helpers for PAO decks.
//
// A PAO (Person-Action-Object) deck is a 00-99 grid: each two-digit
// number carries a person, an action and an object, so a six-digit
// number can be read as one person doing another number's action on
// a third number's object. The deck starts empty — choosing the
// people is the user's own work — and a per-deck letter code says
// which initials each number asks for (49 -> DN under the default
// code's D for 4 and N for 9). The code is the user's to change:
// 5=E by default, but V (the Roman five) is one edit away.
//
// No imports: safe to load in Node (tests) and in any browser module.
// ===================================================================

// One letter per digit, 0 first. 0=O (the shape), 1-5 run A-E so the
// first half is simply alphabetical, then 6=S, 7=G, 8=H, 9=N — the
// letters the French chiffre-lettre tradition uses for the digits
// whose alphabetical letters (F, G, H, I) start too few names.
// A deck that never touches its code reads this one; the stored
// flashcard_decks.pao_code stays null until the user edits it.
export const PAO_DEFAULT_CODE = 'OABCDESGHN';

/**
 * Normalize a candidate letter code to exactly ten A-Z letters
 * (0 first), or null when it cannot be one. Accented letters fold to
 * their base letter, case and spacing are forgiven.
 */
export function parsePaoCode(value) {
  if (typeof value !== 'string') return null;
  const folded = value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().replace(/[\s,·|-]/g, '');
  return /^[A-Z]{10}$/.test(folded) ? folded : null;
}

/** The deck's effective code: its stored one when valid, else the default. */
export function paoCodeOrDefault(value) {
  return parsePaoCode(value) || PAO_DEFAULT_CODE;
}

/** Letters used by more than one digit, in code order. Duplicates are
 *  warned about in the settings, never blocked: a code is a personal
 *  mnemonic, and two digits sharing a letter may be deliberate. */
export function paoCodeDuplicates(code) {
  const letters = paoCodeOrDefault(code);
  const seen = new Set(), dups = [];
  for (const ch of letters) {
    if (seen.has(ch) && !dups.includes(ch)) dups.push(ch);
    seen.add(ch);
  }
  return dups;
}

/** The initials one grid cell asks for: 49 under the default code is DN. */
export function paoInitials(number, code) {
  const letters = paoCodeOrDefault(code);
  const n = Number(number);
  if (!Number.isInteger(n) || n < 0 || n > 99) return '';
  return letters[Math.floor(n / 10)] + letters[n % 10];
}

/** Two-digit display form: 0 -> '00', 49 -> '49'. */
export function paoNumberLabel(number) {
  return String(Number(number)).padStart(2, '0');
}

// ── Import / export ──
// One line per entry:
//
//   # code: OABCDESGHN
//   49 | Person | Action | Object
//
// The code header is optional and is the only comment line that means
// anything; other #-lines and blank lines are skipped. Tab and
// semicolon separate fields as well as |, so a spreadsheet paste
// works unchanged. The number may be padded (00) or not (0). A person
// is required; action and object may be left empty (a grid is often
// built people-first), so '49 | Person' is a valid line. When a number
// appears twice, the last line wins and the duplicate is reported so
// the preview can say so before anything is applied.
//
// A field may itself carry a pipe, a tab or a backslash. The export
// escapes exactly those three — \| for a pipe, \t for a tab,
// \\ for a backslash — and the import reads them back, so an
// export round-trips whatever a cell says. Semicolons and quotes need
// no escape: the export separates with pipes, so both ride through
// plain. Those three are the only escape sequences; a backslash
// before anything else is a literal backslash, so a hand-written or
// pre-escaping file imports as it always did — except a literal
// \|, \t or \\ in one, which now reads as the character it
// escapes (a literal \| used to split the field there instead).

const PAO_CODE_HEADER = /^#\s*code\s*:\s*(.+)$/i;

const escapePaoField = (value) => String(value ?? '').trim()
  .replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\t/g, '\\t');
const unescapePaoField = (value) => value.replace(/\\([\\|t])/g, (_, c) => (c === 't' ? '\t' : c));

// Split on one separator, stepping over the three escape sequences so
// an escaped pipe stays in its field. Separator choice runs through
// this too, so only an unescaped tab, pipe or semicolon can separate.
function splitPaoLine(raw, sep) {
  const fields = [];
  let current = '';
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\' && /[\\|t]/.test(raw[i + 1] || '')) {
      current += raw.slice(i, i + 2); i++; continue;
    }
    if (raw[i] === sep) { fields.push(current); current = ''; continue; }
    current += raw[i];
  }
  fields.push(current);
  return fields;
}

export function parsePaoImport(text) {
  const byNumber = new Map();
  const linesOf = new Map(); // number -> every line that carried it
  const errors = [];
  let code = null, codeLine = null;
  String(text ?? '').split(/\r\n|\r|\n/).forEach((raw, i) => {
    const line = i + 1;
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (trimmed.startsWith('#')) {
      const m = PAO_CODE_HEADER.exec(trimmed);
      if (!m) return; // an ordinary comment
      if (code !== null) { errors.push({ line, kind: 'duplicate-code', raw: trimmed }); return; }
      const parsed = parsePaoCode(m[1]);
      if (!parsed) { errors.push({ line, kind: 'bad-code', raw: trimmed }); return; }
      code = parsed; codeLine = line;
      return;
    }
    const sep = ['\t', '|', ';'].find(c => splitPaoLine(raw, c).length > 1) ?? null;
    if (!sep) { errors.push({ line, kind: 'missing-fields', raw: trimmed }); return; }
    const fields = splitPaoLine(raw, sep).map(f => unescapePaoField(f).trim());
    if (fields.length > 4) { errors.push({ line, kind: 'too-many-fields', raw: trimmed }); return; }
    if (!/^\d+$/.test(fields[0]) || Number(fields[0]) > 99) {
      errors.push({ line, kind: 'bad-number', raw: trimmed });
      return;
    }
    const number = Number(fields[0]);
    const [, person = '', action = '', object = ''] = fields;
    if (!person) { errors.push({ line, kind: 'missing-fields', raw: trimmed }); return; }
    if (!linesOf.has(number)) linesOf.set(number, []);
    linesOf.get(number).push(line);
    byNumber.set(number, { number, person, action, object, line }); // last line wins
  });
  const entries = [...byNumber.values()].sort((a, b) => a.number - b.number);
  const duplicates = [...linesOf.entries()]
    .filter(([, lines]) => lines.length > 1)
    .map(([number, lines]) => ({ number, lines }))
    .sort((a, b) => a.number - b.number);
  return { entries, errors, duplicates, code, codeLine };
}

/**
 * What applying parsed entries to a deck's existing rows would do:
 * creates (empty cells), overwrites (filled cells whose content
 * changes, with the row they replace), and unchanged cells, which a
 * confirm does not rewrite.
 */
export function planPaoImport(entries, existing) {
  const byNumber = new Map((existing || []).map(r => [Number(r.number), r]));
  const creates = [], overwrites = [], unchanged = [];
  for (const entry of entries || []) {
    const row = byNumber.get(Number(entry.number));
    if (!row) { creates.push(entry); continue; }
    const same = ['person', 'action', 'object']
      .every(f => String(row[f] ?? '').trim() === String(entry[f] ?? '').trim());
    if (same) unchanged.push(entry);
    else overwrites.push({ entry, row });
  }
  return { creates, overwrites, unchanged };
}

/**
 * The deck as import-format text: the code header, then one line per
 * filled cell in number order. Empty cells are absent, so an export
 * re-imports to exactly the same grid and code.
 */
export function formatPaoExport(entries, code) {
  const lines = [`# code: ${paoCodeOrDefault(code)}`];
  const rows = [...(entries || [])]
    .filter(r => Number.isInteger(Number(r.number)) && Number(r.number) >= 0 && Number(r.number) <= 99
      && String(r.person ?? '').trim())
    .sort((a, b) => Number(a.number) - Number(b.number));
  for (const r of rows) {
    lines.push(`${paoNumberLabel(r.number)} | ${escapePaoField(r.person)} | ${escapePaoField(r.action)} | ${escapePaoField(r.object)}`);
  }
  return lines.join('\n') + '\n';
}

// ── Training ──
// Three layers over the filled cells only: reflexes (one entry, one
// direction, spaced), scenes (one six-digit scene at a time), and
// long numbers (scenes chained). Everything here is pure and takes
// its randomness as an argument, so a session is reproducible in
// tests; flashcards.js owns the overlay, the clock and the writes.
//
// A direction is one of the six reflexes an entry carries. The field
// must be filled — a people-first grid trains people — and a reverse
// direction (field -> number) is only offered when that field's text
// is unique in the deck: two entries sharing an action would make
// "juggling -> ?" unanswerable, so the ambiguous reflex sits out
// until the grid tells them apart. Forward reflexes never sit out.
export const PAO_ROLES = ['person', 'action', 'object'];
export const PAO_DIRECTIONS = [
  'number_person', 'number_action', 'number_object',
  'person_number', 'action_number', 'object_number',
];
export const paoDirectionRole = (direction) =>
  PAO_ROLES.find(r => direction === `number_${r}` || direction === `${r}_number`) || null;
export const paoDirectionIsForward = (direction) => String(direction).startsWith('number_');

const paoField = (row, role) => String(row?.[role] ?? '').trim();
const paoFieldKey = (value) => value.trim().toLowerCase();

// ── The wording fingerprint ──
// A stats row says which wording it was trained on (pao_stats.wording,
// the role's trimmed text at the write), and a row whose wording no
// longer matches the cell is simply not the cell's stats any more:
// every read goes through paoReflexItems below, so the queue, the
// counts, the dots and the modal cannot disagree, and no edit ever
// has to delete anything — a refused delete can no longer leave stale
// reflexes behind with no retry, which is what the delete-on-edit
// reset could do. Rewording a role back before retraining it revives
// its stats exactly, because nothing was removed; retraining (or a
// long number pulling it due) overwrites the one row entry+direction
// allows and restamps it, and only then is the old wording's state
// gone. Null or missing wording is a row written before the column
// existed: it matches whatever the cell says and is stamped on its
// next write, so a legacy grid keeps its schedule — at the price that
// a rewording before that first new write cannot be told apart. ''
// is not legacy: it fingerprints an empty field and matches nothing a
// filled role says, though no write can produce it (only filled roles
// train). Comparison is trimmed on both sides, so a whitespace-only
// difference — which a save trims away anyway — is not a rewording.
export const paoRoleWording = (entry, role) => paoField(entry, role);
export function paoStatsMatchWording(stats, entry, role) {
  if (!stats) return false;
  if (stats.wording === null || stats.wording === undefined) return true;
  return String(stats.wording).trim() === paoField(entry, role);
}

/** Entries whose `role` field is filled and unique in the deck. */
export function paoUniqueRoleEntries(entries, role) {
  const filled = (entries || []).filter(r => paoField(r, role));
  const counts = new Map();
  for (const r of filled) counts.set(paoFieldKey(paoField(r, role)), (counts.get(paoFieldKey(paoField(r, role))) || 0) + 1);
  return filled.filter(r => counts.get(paoFieldKey(paoField(r, role))) === 1);
}

/**
 * Every trainable reflex of a deck, joined to its stats row when one
 * exists: [{ entry, direction, role, forward, stats, statsRow }].
 * Stats are keyed entry + direction (pao_stats); a reflex never
 * reviewed, or pulled forward before its first review, may have no
 * row or a row with no last_review. This join is the one place the
 * wording fingerprint is read: `stats` is the row only when its
 * wording still matches the cell (null = legacy, matches), so a
 * reworded role reads as never trained on every surface built here.
 * `statsRow` is the stored row whatever it says — the write target
 * alone, so retraining overwrites the one row the unique key allows
 * instead of inserting beside it; no surface may read state from it.
 */
export function paoReflexItems(entries, stats) {
  const byKey = new Map((stats || []).map(s => [`${s.entry_id}|${s.direction}`, s]));
  const unique = Object.fromEntries(PAO_ROLES.map(r => [r, new Set(paoUniqueRoleEntries(entries, r).map(x => x.id))]));
  const items = [];
  for (const entry of entries || []) {
    for (const role of PAO_ROLES) {
      if (!paoField(entry, role)) continue;
      const directions = [`number_${role}`];
      if (unique[role].has(entry.id)) directions.push(`${role}_number`);
      for (const direction of directions) {
        const statsRow = byKey.get(`${entry.id}|${direction}`) || null;
        items.push({ entry, direction, role, forward: paoDirectionIsForward(direction),
          stats: paoStatsMatchWording(statsRow, entry, role) ? statsRow : null, statsRow });
      }
    }
  }
  return items;
}

// Due means a next_review that has arrived — including a reflex a
// long number pulled forward before it was ever reviewed (no
// last_review yet, but it has already failed in the wild). New means
// never reviewed and not pulled.
export const paoReflexIsDue = (item, now) =>
  !!(item.stats?.next_review && new Date(item.stats.next_review) <= now);
export const paoReflexIsNew = (item) => !item.stats?.last_review && !item.stats?.next_review;

export function paoReflexCounts(items, now) {
  return {
    due: items.filter(i => paoReflexIsDue(i, now)).length,
    fresh: items.filter(paoReflexIsNew).length,
    total: items.length,
  };
}

// One reflex's scheduling state, in the language the text-chunk bar
// already speaks (renderTextItem in flashcards.js): new, due, on
// track, mastered — mastered being a stability of 21 days or more
// with the review still ahead. Due is tested first, unlike a chunk:
// a reflex a long number pulled forward has no last_review yet, and
// it is due, not new (paoReflexIsDue above). A reviewed row with no
// next_review is not due here either, so a dot never claims a review
// the reflex queue would not serve.
export function paoReflexState(stats, now) {
  if (stats?.next_review && new Date(stats.next_review) <= now) return 'due';
  if (!stats?.last_review) return 'new';
  return (stats.stability || 0) >= 21 ? 'mastered' : 'ok';
}

/**
 * The three dots of every filled cell: entry id -> { person, action,
 * object }, each filled role its two directions apart —
 * { forward, reverse }, number -> role and role -> number, each
 * state its own (a weakest-wins dot hid which direction lagged, and
 * the two are trained and scheduled apart). Built on paoReflexItems,
 * so the states are exactly the reflexes the queue serves: an empty
 * field is null (the hollow dot), and a reverse sitting out for
 * shared wording is 'off' (the hollow half), never a state — a stale
 * stats row behind it cannot claim a review. Forward never sits out,
 * so a filled role always carries a forward state.
 */
export function paoGridStates(entries, stats, now) {
  const byEntry = new Map((entries || []).map(e => [e.id,
    Object.fromEntries(PAO_ROLES.map(r => [r, null]))]));
  for (const item of paoReflexItems(entries, stats)) {
    const roles = byEntry.get(item.entry.id);
    if (!roles) continue;
    roles[item.role] ??= { forward: null, reverse: 'off' };
    roles[item.role][item.forward ? 'forward' : 'reverse'] = paoReflexState(item.stats, now);
  }
  return byEntry;
}

/**
 * One reflex session's queue, mirroring the flashcard convention
 * (selectSessionCards in flashcards.js): relearning/short-interval
 * first, then the rest of what is due stalest first, then new — and
 * no new reflex while anything is due in the deck. Shuffled within
 * the failed and new groups so a session is not the grid in order;
 * the overdue group keeps its stalest-first order under the cap, then
 * shuffles for presentation, as orderSessionQueue does. A pulled
 * never-reviewed reflex counts as due (it failed in a long number),
 * never as new material the due rule would hold back.
 */
export function planPaoReflexQueue(items, now, size = 20, rng = Math.random) {
  const shuffle = (arr) => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  };
  const due = items.filter(i => paoReflexIsDue(i, now));
  const failed = due.filter(i => i.stats.last_review && i.stats.stability > 0 && i.stats.stability <= 2);
  const overdue = due.filter(i => !failed.includes(i))
    .sort((a, b) => new Date(a.stats.next_review) - new Date(b.stats.next_review));
  const fresh = due.length > 0 ? [] : items.filter(paoReflexIsNew);
  const groups = { failed: [], overdue: [], fresh: [] };
  let total = 0;
  for (const [key, group] of [['failed', failed], ['overdue', overdue], ['fresh', shuffle(fresh)]]) {
    for (const item of group) {
      if (total >= size) break;
      groups[key].push(item); total++;
    }
    if (total >= size) break;
  }
  return [...shuffle(groups.failed), ...shuffle(groups.overdue), ...groups.fresh];
}

/**
 * The grade a latency suggests, assuming the answer came: a reflex
 * is meant to be instant, so under two seconds is Easy, under five
 * Good, slower Hard. Again is never suggested — only the user knows
 * the answer did not come — and any of the four buttons overrides
 * the suggestion, which is a highlight, not a decision.
 */
export function paoSuggestedRating(latencyMs) {
  if (!Number.isFinite(latencyMs) || latencyMs < 0) return 3;
  if (latencyMs < 2000) return 4;
  if (latencyMs < 5000) return 3;
  return 2;
}

/** Last-20 latency history, the recent_scores shape: a JSON list. */
export function paoAppendLatency(value, latencyMs) {
  let list = [];
  if (Array.isArray(value)) list = value;
  else if (typeof value === 'string') { try { list = JSON.parse(value); } catch { list = []; } }
  list = (Array.isArray(list) ? list : []).filter(n => Number.isFinite(n) && n >= 0);
  if (Number.isFinite(latencyMs) && latencyMs >= 0) list.push(Math.round(latencyMs));
  return list.slice(-20);
}

// ── Scenes and long numbers ──
// A scene is three numbers: one's person, a second's action, a
// third's object. Roles draw only from entries whose field is filled
// and unique (decoding must have exactly one answer), and a scene
// avoids repeating a number while the pools allow it. A grid with a
// single complete cell can still train — repetitively, but honestly;
// a grid missing a whole role cannot, and the menu says so.
export function paoScenePools(entries) {
  return Object.fromEntries(PAO_ROLES.map(r => [r, paoUniqueRoleEntries(entries, r)]));
}
export const paoScenesPossible = (entries) =>
  PAO_ROLES.every(r => paoScenePools(entries)[r].length > 0);

export function makePaoScene(entries, rng = Math.random) {
  const pools = paoScenePools(entries);
  if (!PAO_ROLES.every(r => pools[r].length > 0)) return null;
  const used = new Set();
  const scene = {};
  for (const role of PAO_ROLES) {
    const fresh = pools[role].filter(r => !used.has(Number(r.number)));
    const pool = fresh.length ? fresh : pools[role];
    const row = pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))];
    scene[role] = row;
    used.add(Number(row.number));
  }
  return scene;
}

export const paoSceneDigits = (scene) =>
  PAO_ROLES.map(r => paoNumberLabel(scene[r].number)).join('');

/** Digits only, as typed: spaces and separators are forgiven. */
export const paoTypedDigits = (value) => String(value ?? '').replace(/\D/g, '');

// One scene, six digits: the cap every typed PAO field carries. A long
// number is scenes of six with a field each, never one long field, so
// no PAO input ever legitimately holds more.
export const PAO_SCENE_DIGITS = 6;

/**
 * What a PAO digit field may hold after an edit: digits only, at most
 * `cap` of them, with the caret's digit position alongside so the
 * field can put it back where the user was typing. `caret` is the
 * raw selectionStart (null = the end). Excess is trimmed from the
 * insertion point, not the end of the field: typing a seventh digit
 * into a full field changes nothing wherever the caret is, and an
 * overlong paste fills the field without pushing out digits that
 * were already there. Non-digits simply never land, typed or pasted,
 * so "12 34 56 78" pasted whole still gives its first six digits.
 */
export function paoCapDigits(value, cap = PAO_SCENE_DIGITS, caret = null) {
  const raw = String(value ?? '');
  const limit = Math.max(0, Math.floor(Number(cap)) || 0);
  let digits = paoTypedDigits(raw);
  let pos = caret === null || caret === undefined
    ? digits.length
    : paoTypedDigits(raw.slice(0, Math.max(0, caret))).length;
  if (digits.length > limit) {
    const excess = digits.length - limit;
    let end = Math.min(digits.length, Math.max(0, pos));
    const start = Math.max(0, end - excess);
    if (end - start < excess) end = start + excess;
    digits = digits.slice(0, start) + digits.slice(end);
    pos = start;
  }
  return { digits, caret: Math.min(pos, digits.length) };
}

/**
 * Score one recalled scene against the truth, pair by pair. A pair
 * is right only at its own position — the right person in the object
 * slot is a miss, because the digits are the point. `missed` names
 * the roles whose pair failed, which is what a long number pulls
 * forward into reflex practice.
 */
export function scorePaoScene(scene, typed) {
  const truth = paoSceneDigits(scene);
  const got = paoTypedDigits(typed).slice(0, PAO_SCENE_DIGITS);
  const pairs = PAO_ROLES.map((role, i) => ({
    role, entry: scene[role],
    expected: truth.slice(i * 2, i * 2 + 2),
    typed: got.slice(i * 2, i * 2 + 2),
    ok: got.slice(i * 2, i * 2 + 2) === truth.slice(i * 2, i * 2 + 2),
  }));
  const digitsOk = [...truth].filter((d, i) => got[i] === d).length;
  return { truth, typed: got, pairs, exact: got === truth,
    digitsOk, missed: pairs.filter(p => !p.ok) };
}

/** A long number: 12, 30 or 60 digits as scenes of six. */
export function makePaoLong(entries, digits, rng = Math.random) {
  const count = Math.max(1, Math.round(Number(digits) / 6) || 1);
  const scenes = [];
  for (let i = 0; i < count; i++) {
    let scene = makePaoScene(entries, rng);
    if (!scene) return null;
    // Never the same scene twice running while the grid can avoid it;
    // a one-cell grid keeps its only scene.
    for (let tries = 0; tries < 12 && scenes.length
        && paoSceneDigits(scene) === paoSceneDigits(scenes[scenes.length - 1]); tries++) {
      scene = makePaoScene(entries, rng);
    }
    scenes.push(scene);
  }
  return scenes;
}

/**
 * The reflexes a missed pair pulls forward: both directions of that
 * role — the number did not summon the image while encoding, or the
 * image did not give the number back while recalling, and a long
 * number cannot tell which. Deduplicated across a whole recall, so
 * the same cell missed twice is pulled once.
 */
export function paoPulledReflexes(scores) {
  const seen = new Set(), pulled = [];
  for (const score of scores || []) {
    for (const pair of score.missed || []) {
      for (const direction of [`number_${pair.role}`, `${pair.role}_number`]) {
        const key = `${pair.entry.id}|${direction}`;
        if (seen.has(key)) continue;
        seen.add(key);
        pulled.push({ entry: pair.entry, direction, role: pair.role });
      }
    }
  }
  return pulled;
}
