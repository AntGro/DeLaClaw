// ── Full-audio run-through: the pure plan and state machine ──
// The scene run-through in flashcards.js walks a plan built
// here from the session's line objects, and a small reducer
// decides what happens on every event (cue ended, beat ended,
// scored, skip, pause, resume, stop). Both halves are pure —
// the DOM side only executes the effects the reducer returns —
// so the advance rules are unit-tested without a browser.
//
// A plan step per session line:
//   cue with spoken text  → 'speak'  (TTS reads it)
//   cue without           → 'beat'   (nothing to say; a pause)
//   direction block       → 'beat'   (never spoken)
//   own line with text    → 'listen' (the Speak take)
//   own line without      → 'pass'   (no spoken text to check;
//                                     the machine walks over it
//                                     and it stays masked)
// Spoken text is the line's `spoken` field when it carries one
// (inline didascalies removed — they are never pronounced),
// else its plain text.
//
// Every step also carries a `rateClass` — 'mine' for the user's
// own lines, 'others' for everything else (cues and direction
// beats) — because the run keeps two speech rates, one per
// class: a step is spoken (or, for a beat, waited out) at its
// class's rate. The post-score beat reuses the scored listen
// step itself, so it lands in 'mine' by construction.
//
// The run has two modes for the user's own lines, chosen by
// the My-lines switch and carried into the plan as data
// (opts.speakMine): the dictation mode above, and listen-only
// — a read-through for a scene not yet learned, where own
// lines are spoken like everyone else's: with text → 'speak'
// (the runner reveals the line first, so it is read while it
// is heard), without text → 'beat' (shown, a pause, like a
// direction). A listen-only plan has no 'listen' and no
// 'pass' steps: nothing waits on the microphone, and every
// line ends up revealed.

export const AUDIO_RUN_BEAT_MS = 400;

// The My-lines switch: 'speak' (the user dictates their own
// lines — the default) or 'listen' (listen-only: the run
// speaks them). Persisted in localStorage under its own key,
// orthogonal to the TTS engine and rate choices.
export const AUDIO_MY_LINES_KEY = 'delaclaw-audio-my-lines';
export const AUDIO_MY_LINES_MODES = ['speak', 'listen'];

export function readAudioMyLinesMode(storage) {
  try {
    const v = storage ? storage.getItem(AUDIO_MY_LINES_KEY) : null;
    return AUDIO_MY_LINES_MODES.includes(v) ? v : 'speak';
  } catch { return 'speak'; }
}

export function writeAudioMyLinesMode(storage, mode) {
  if (!AUDIO_MY_LINES_MODES.includes(mode)) return readAudioMyLinesMode(storage);
  try { if (storage) storage.setItem(AUDIO_MY_LINES_KEY, mode); } catch { /* the choice still applies to this session's render */ }
  return mode;
}

// The idle audio bar's collapsed preference: the bar can
// shrink to a discreet pill (speaker + mic icons) for users
// who don't use the full-audio run, but it defaults to
// EXPANDED — the bar exists so the run is discoverable
// without scrolling, and a first-time user must see the
// whole offer. Persisted under its own key, orthogonal to
// the engine, rate and My-lines choices.
export const AUDIO_BAR_COLLAPSED_KEY = 'delaclaw-audio-bar-collapsed';

export function readAudioBarCollapsed(storage) {
  try {
    return storage ? storage.getItem(AUDIO_BAR_COLLAPSED_KEY) === '1' : false;
  } catch { return false; }
}

export function writeAudioBarCollapsed(storage, collapsed) {
  try { if (storage) storage.setItem(AUDIO_BAR_COLLAPSED_KEY, collapsed ? '1' : '0'); } catch { /* the choice still applies to this session's render */ }
  return !!collapsed;
}

// A direction's beat, and the beat after a scored line, in
// milliseconds: the base beat at 1×, scaled by the TTS rate so
// a faster run also breathes faster.
export function audioRunBeatMs(rate) {
  const r = rate > 0 ? rate : 1;
  return Math.round(AUDIO_RUN_BEAT_MS / r);
}

// The scroll decision when a run step begins: the DOM layer
// measures how far the step's line sits from the top of the
// overlay's visible area (deltaPx — positive when the line is
// below its target, negative when above) and asks whether to
// scroll, and how. A line already at the top region (within
// 2 px) does not scroll, so short scenes never jitter. A jump
// longer than two viewport heights goes instantly — a smooth
// animation that long would chase the run — and so does any
// scroll under reduced motion. Everything else is smooth.
export function audioRunScrollBehavior(deltaPx, viewportPx, reducedMotion) {
  if (!isFinite(deltaPx) || Math.abs(deltaPx) <= 2) return null;
  if (reducedMotion || !(viewportPx > 0) || Math.abs(deltaPx) > 2 * viewportPx) return 'auto';
  return 'smooth';
}

// Whether the run speaks the user's own lines (listen-only):
// some step is a 'speak' step of the 'mine' class. A dictation
// plan turns the user's lines into 'listen' steps instead, so
// nothing in it is spoken at the mine rate — the running
// cluster's My-lines speed ladder follows this: it renders
// only when the run actually speaks those lines.
export function audioRunSpeaksMine(steps) {
  return (steps || []).some(s => s && s.action === 'speak' && s.rateClass === 'mine');
}

export function planAudioRun(lines, opts) {
  const speakMine = !!(opts && opts.speakMine);
  return (lines || []).map((l, i) => {
    const text = (l.spoken != null ? l.spoken : l.plain) || '';
    if (l.kind === 'dir') return { lineIdx: i, action: 'beat', roleKey: null, text: '', rateClass: 'others' };
    if (l.kind === 'cue') {
      return text.trim()
        ? { lineIdx: i, action: 'speak', roleKey: l.speaker || null, text, rateClass: 'others' }
        : { lineIdx: i, action: 'beat', roleKey: null, text: '', rateClass: 'others' };
    }
    if (speakMine) {
      return text.trim()
        ? { lineIdx: i, action: 'speak', roleKey: l.speaker || null, text, rateClass: 'mine' }
        : { lineIdx: i, action: 'beat', roleKey: null, text: '', rateClass: 'mine' };
    }
    return text.trim()
      ? { lineIdx: i, action: 'listen', roleKey: l.speaker || null, text, rateClass: 'mine' }
      : { lineIdx: i, action: 'pass', roleKey: null, text: '', rateClass: 'mine' };
  });
}

// Where a run starts: the first step whose line is still masked
// and which the machine can act on, extended backwards over the
// cue/direction steps that introduce it — the cue that sets up
// the user's next line is spoken even when it is already on
// screen (the session's leading cues sit revealed from the
// start, and a cascade may have shown the cue before a masked
// line). -1 when nothing masked remains to drive.
// Listen-only (opts.fromTop) is a read-through: it always
// starts at the top of the scene and speaks every block,
// masked or not — a fully revealed scene can be re-listened
// to, so no masked line is required, only a non-empty plan.
export function audioRunStartPos(steps, maskedLineIdx, opts) {
  if (opts && opts.fromTop) return (steps && steps.length) ? 0 : -1;
  const masked = maskedLineIdx instanceof Set ? maskedLineIdx : new Set(maskedLineIdx || []);
  let pos = (steps || []).findIndex(s => s.action !== 'pass' && masked.has(s.lineIdx));
  if (pos < 0) return -1;
  while (pos > 0) {
    const prev = steps[pos - 1];
    if (prev.action === 'speak' || prev.action === 'beat') pos--;
    else break;
  }
  return pos;
}

// ── The state machine ──
// Phases: idle → cue | beat | listen (per step), paused (with
// pausedPhase remembering where), done, stopped. `gen` is the
// session generation: the DOM layer stamps every asynchronous
// continuation with the gen it started under and hands it back
// with its event; an event stamped with another gen is stale —
// the run it belonged to was stopped or replaced — and is
// ignored, so a late utterance end or timer can never advance
// (or resurrect) a run that has moved on.

export function createAudioRunState(steps, startPos) {
  return { steps: steps || [], pos: startPos || 0, phase: 'idle', pausedPhase: null, gen: 1 };
}

function currentStep(state) { return state.steps[state.pos] || null; }

// Enter the step at state.pos: emit its effect and set the
// phase, walking over 'pass' steps. Running off the end
// finishes the run.
function enterCurrent(state, effects) {
  for (;;) {
    const step = currentStep(state);
    if (!step) { state.phase = 'done'; effects.push({ type: 'finish' }); return effects; }
    if (step.action === 'pass') { state.pos++; continue; }
    if (step.action === 'speak') { state.phase = 'cue'; effects.push({ type: 'speak', step }); return effects; }
    if (step.action === 'listen') { state.phase = 'listen'; effects.push({ type: 'listen', step }); return effects; }
    state.phase = 'beat'; effects.push({ type: 'beat', step }); return effects;
  }
}

function advance(state) {
  state.pos++;
  return enterCurrent(state, []);
}

// The one event entry point. Returns the effects for the DOM
// layer to execute, in order. Events that don't apply to the
// current phase (a cue-end landing while paused, a second
// start, anything stamped with a stale gen) return [].
export function audioRunEvent(state, type, gen) {
  if (!state || state.phase === 'done' || state.phase === 'stopped') return [];
  if (gen != null && gen !== state.gen) return [];
  switch (type) {
    case 'start': {
      if (state.phase !== 'idle') return [];
      return enterCurrent(state, []);
    }
    case 'cue-ended': {
      if (state.phase !== 'cue') return [];
      return advance(state);
    }
    case 'beat-ended': {
      if (state.phase !== 'beat') return [];
      return advance(state);
    }
    case 'scored': {
      if (state.phase !== 'listen') return [];
      // The take is scored and revealed: a short beat, then the
      // beat's end advances like any other beat.
      state.phase = 'beat';
      return [{ type: 'beat', step: currentStep(state) }];
    }
    case 'skip': {
      if (state.phase === 'cue') return [{ type: 'cancel-tts' }, ...advance(state)];
      if (state.phase === 'beat') return [{ type: 'cancel-beat' }, ...advance(state)];
      if (state.phase === 'listen') {
        // Stop the take without scoring it and reveal the line
        // as failed — the state a double tap would have set —
        // then move on.
        const step = currentStep(state);
        return [{ type: 'cancel-record' }, { type: 'fail-line', step }, ...advance(state)];
      }
      return [];
    }
    case 'pause': {
      if (state.phase === 'cue') { state.pausedPhase = 'cue'; state.phase = 'paused'; return [{ type: 'cancel-tts' }]; }
      if (state.phase === 'beat') { state.pausedPhase = 'beat'; state.phase = 'paused'; return [{ type: 'cancel-beat' }]; }
      if (state.phase === 'listen') { state.pausedPhase = 'listen'; state.phase = 'paused'; return [{ type: 'pause-asr' }]; }
      return [];
    }
    case 'resume': {
      if (state.phase !== 'paused') return [];
      const was = state.pausedPhase;
      state.pausedPhase = null;
      if (was === 'cue') { state.phase = 'cue'; return [{ type: 'speak', step: currentStep(state) }]; }
      if (was === 'beat') { state.phase = 'beat'; return [{ type: 'beat', step: currentStep(state) }]; }
      if (was === 'listen') { state.phase = 'listen'; return [{ type: 'resume-asr' }]; }
      state.phase = 'idle';
      return [];
    }
    case 'stop': {
      state.phase = 'stopped';
      state.pausedPhase = null;
      return [{ type: 'teardown' }];
    }
    default:
      return [];
  }
}
