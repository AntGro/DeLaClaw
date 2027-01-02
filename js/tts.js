// ── Text-to-speech for the full-audio run-through ──
// The engines behind the scene run-through's cue lines. The
// default is the device's own speech synthesis (the Web
// Speech API's speechSynthesis): nothing downloaded, nothing
// sent anywhere — the text is handed to the operating
// system's voices. The alternative is Pocket TTS
// (js/tts-pocket.js): a small neural model downloaded once
// and run entirely on-device, chosen per user in the run's
// engine control and dispatched from here — this module is
// the only place that knows which engine speaks, and the
// session machine in flashcards.js consumes the same surface
// either way: speakTtsLine / cancelTts / setTtsRate /
// getTtsRate / setTtsMineRate / getTtsMineRate /
// assignTtsRoles.
//
// iOS Safari realities the native path absorbs: synthesis only
// makes sound when a speak() has happened inside a user
// gesture (see primeTts — the caller primes synchronously in
// its tap handler, before any await), and an utterance's end
// event is not guaranteed to arrive, so every speak carries a
// watchdog (see speakTtsLine) and a swallowed event can never
// wedge the caller.
//
// Voice assignment: for a text, the caller hands the roles over
// in scene order (assignTtsRoles). Each role is matched to a
// voice whose language matches the text's language, round-robin,
// stable for the whole text. When only one voice matches, roles
// share it and differ by a stable per-role pitch instead; when
// none matches, the default voice speaks with the utterance
// language set (and the same pitch spread). The assignment is
// role → (voice index, pitch) — resolved against the voice list
// current at speak time, because getVoices() fills in
// asynchronously (voiceschanged) and an index stays meaningful
// while the concrete list is still arriving.

export const TTS_RATES = [1, 1.25, 1.5];
const TTS_RATE_KEY = 'delaclaw-tts-rate';
const TTS_RATE_MINE_KEY = 'delaclaw-tts-rate-mine';

// The synthesis engine: 'native' (the device's voices) or
// 'pocket' (the downloaded on-device model). Persisted, so
// the choice survives sessions; the default is native —
// Pocket is an opt-in the user evaluates deliberately.
export const TTS_ENGINES = ['native', 'pocket'];
const TTS_ENGINE_KEY = 'delaclaw-tts-engine';
let _engine = null;

export function getTtsEngine() {
  if (_engine == null) {
    let v = null;
    try { v = globalThis.localStorage?.getItem(TTS_ENGINE_KEY); } catch { /* storage unavailable: native for this session */ }
    _engine = TTS_ENGINES.includes(v) ? v : 'native';
  }
  return _engine;
}

export function setTtsEngine(engine) {
  if (TTS_ENGINES.includes(engine)) {
    _engine = engine;
    try { globalThis.localStorage?.setItem(TTS_ENGINE_KEY, engine); } catch { /* storage unavailable: the choice still applies to this session */ }
  }
  return getTtsEngine();
}

// The Pocket module, lazy-loaded on first need (its engine
// is a worker + a downloaded model; the native path must
// never pay for it). The sync handle lets cancel/prime —
// which cannot await — reach an already-loaded module.
let _pocketModulePromise = null;
let _pocketModuleSync = null;

export function loadPocketModule() {
  if (!_pocketModulePromise) {
    _pocketModulePromise = import('./tts-pocket.js').then(m => {
      _pocketModuleSync = m;
      // Hand the shared playback context over the moment the
      // module lands: it adopts the context the Start tap
      // unlocked instead of creating one of its own, outside
      // any gesture (see primePocketUnlock).
      if (_pocketCtx) { try { m.setPocketAudioContext(_pocketCtx); } catch { /* the module's own prime is the fallback */ } }
      return m;
    });
  }
  return _pocketModulePromise;
}

// Warm the Pocket module up while the session renders, so a
// Start tap with Pocket selected can prime its AudioContext
// synchronously (see primeTts). Fire and forget.
export function preloadPocket() {
  if (getTtsEngine() === 'pocket') loadPocketModule().catch(() => { /* the speak path retries the load */ });
}

// ── Pocket's playback unlock, owned here ──
// The AudioContext Pocket plays through is created in THIS
// module, not in js/tts-pocket.js: this module is statically
// loaded, so the Start tap can reach the unlock synchronously,
// while the Pocket module (worker, pinned model, ONNX
// runtime) may not have finished loading when the tap lands.
// The old shape primed Pocket inside
// loadPocketModule().then(...) whenever the module had not
// landed yet — a resume issued from a promise continuation,
// outside the gesture: WebKit leaves such a context suspended
// until the NEXT user gesture, and a cue scheduled into a
// suspended context never sounds (its currentTime is frozen,
// its sources never play; the cue "ends" on its backstop
// timer and the run advances in silence — the v2.99.1
// report: silent until the user's first take, whose Stop tap
// was that next gesture, and silent for a whole listen-only
// run, which has no later gesture at all). So the context is
// created + resumed here, in the tap, and handed to the
// Pocket module when it loads (setPocketAudioContext — the
// module consults the hand-off before creating a context of
// its own). The module-load race is then irrelevant to the
// unlock.
let _pocketCtx = null;

// iOS 17+ lets a page choose the system audio session, and
// the right choice is a policy, not a constant (v2.99.3).
// WebAudio from a web app otherwise sits in the 'ambient'
// session: silenced by the ringer switch, and only promoted
// once a microphone capture has run — which is why Pocket
// sound also "arrived" right after the user's first spoken
// line (the v2.99.1 report). But the 'playback' type that
// cures that is playback-ONLY: with it set, a capture cannot
// start at all — v2.99.1 set it unconditionally at prime
// time, and a full audio run's dictation takes then never
// opened (the per-line flow, which never primes, kept
// working). So the type follows the run's shape, asserted
// by startAudioRun in the Start tap before any step runs
// (setRunAudioSession): a dictation run takes
// 'play-and-record' — capture stays possible AND the
// category is not the ringer-muted ambient one, so the
// first cue is audible before any take — and a listen-only
// run, which never captures, takes 'playback'. This
// module's own primes (primePocketUnlock below, also
// reached from the voice menu's Pocket selection) have no
// run context yet: they take 'play-and-record', the safe
// default — it never blocks a later capture and is not
// ambient — and the run Start that follows re-asserts its
// own type. Run teardown and natural finish reset the type
// to '' (resetAudioSession), so no run's choice outlives
// it. A hint only: feature-detected, try/caught everywhere,
// and never re-asserted while a recording is live.
function applyAudioSessionType(type) {
  try {
    const nav = globalThis.navigator;
    if (nav && 'audioSession' in nav && nav.audioSession) nav.audioSession.type = type;
  } catch { /* a hint, never a failure */ }
}

// The session a run needs, by shape: listen-only runs are
// pure playback; dictation runs must keep capture possible.
// Called by startAudioRun synchronously in the Start tap,
// right after the prime, before any step is built or run.
export function setRunAudioSession(listenOnly) {
  applyAudioSessionType(listenOnly ? 'playback' : 'play-and-record');
}

// Back to the browser default when a run ends (teardown or
// natural finish): no stale session type outlives the run.
export function resetAudioSession() {
  applyAudioSessionType('');
}

// Synchronously create + resume Pocket's shared playback
// context and set the safe-default audio session. Called from
// primeTts (Pocket selected) and from the voice menu's
// Pocket selection — both user gestures — so the unlock
// lands inside the tap that means it. Returns the context
// (or null where WebAudio does not exist).
export function primePocketUnlock() {
  applyAudioSessionType('play-and-record');
  try {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return null;
    if (!_pocketCtx) _pocketCtx = new AC();
    if (_pocketCtx.state === 'suspended') { _pocketCtx.resume().catch(() => { /* the cue guard retries */ }); }
    if (_pocketModuleSync) { try { _pocketModuleSync.setPocketAudioContext(_pocketCtx); } catch { /* the module's own prime is the fallback */ } }
    return _pocketCtx;
  } catch { return null; }
}

// The shared playback context primePocketUnlock created, or
// null before the first prime. js/tts-pocket.js receives it
// through setPocketAudioContext; this getter exists for the
// suite and for diagnostics.
export function sharedPocketAudioContext() { return _pocketCtx; }
// Pitch spread for roles sharing one (or the default) voice:
// the first role keeps the natural pitch, the others cycle
// through fixed offsets so consecutive characters sound apart.
const TTS_PITCH_CYCLE = [1, 0.8, 1.2, 0.65, 1.35, 0.9, 1.1];

let _rate = null;

// A stored rate reads back only when it is on the ladder;
// anything else — a value an older build offered (0.75× was
// selectable before the ladder settled at [1, 1.25, 1.5]),
// a hand-edited store — clamps to 1.
function readStoredRate(key) {
  try {
    const v = parseFloat(globalThis.localStorage?.getItem(key));
    return TTS_RATES.includes(v) ? v : 1;
  } catch { return 1; }
}

// The run keeps two rates: one for the other roles' lines
// (getTtsRate — the original single rate, key unchanged, so
// an existing choice carries over) and one for the user's
// own lines (getTtsMineRate). The mine rate has its own key;
// until the user sets it there, it follows the others rate,
// so the second control changes nothing until it is touched.
export function getTtsRate() {
  if (_rate == null) _rate = readStoredRate(TTS_RATE_KEY);
  return _rate;
}

export function setTtsRate(rate) {
  if (TTS_RATES.includes(rate)) {
    _rate = rate;
    try { globalThis.localStorage?.setItem(TTS_RATE_KEY, String(rate)); } catch { /* storage unavailable: the rate still applies to this session */ }
  }
  return getTtsRate();
}

let _rateMine = null; // null = no mine rate set (stored or this session)

export function getTtsMineRate() {
  if (_rateMine == null) {
    try {
      const v = parseFloat(globalThis.localStorage?.getItem(TTS_RATE_MINE_KEY));
      if (TTS_RATES.includes(v)) _rateMine = v;
    } catch { /* storage unavailable: fall through to the others rate */ }
  }
  return _rateMine != null ? _rateMine : getTtsRate();
}

export function setTtsMineRate(rate) {
  if (TTS_RATES.includes(rate)) {
    _rateMine = rate;
    try { globalThis.localStorage?.setItem(TTS_RATE_MINE_KEY, String(rate)); } catch { /* storage unavailable: the rate still applies to this session */ }
  }
  return getTtsMineRate();
}

function synth() {
  return typeof globalThis !== 'undefined' ? globalThis.speechSynthesis : undefined;
}

function voicesNow() {
  const s = synth();
  if (!s || typeof s.getVoices !== 'function') return [];
  try { return s.getVoices() || []; } catch { return []; }
}

// Resolves once the voice list is populated, or after a short
// wait — some platforms never fire voiceschanged when the list
// stays empty, and a cue must never hang on it.
let _voicesPromise = null;
function voicesReady() {
  if (voicesNow().length) return Promise.resolve();
  if (_voicesPromise) return _voicesPromise;
  _voicesPromise = new Promise(resolve => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    const s = synth();
    if (s && typeof s.addEventListener === 'function') {
      const onChange = () => { if (voicesNow().length) finish(); };
      try { s.addEventListener('voiceschanged', onChange); } catch { /* the timeout below still resolves */ }
    }
    setTimeout(finish, 600);
  });
  return _voicesPromise;
}

// The voices that can speak a language ('fr' | 'en' | 'es'): a
// voice matches when its lang tag is the language itself or a
// regional variant of it (fr-FR, fr-CA, …). Pure — unit-tested.
export function pickTtsVoices(voices, lang) {
  const want = String(lang || '').toLowerCase().replace('_', '-');
  if (!want) return [];
  return (voices || []).filter(v => {
    const vl = String((v && v.lang) || '').toLowerCase().replace('_', '-');
    return vl === want || vl.startsWith(want + '-');
  });
}

// Role → { voice, pitch } for one text: round-robin over the
// matching voices when there are several; the single matching
// voice (or none — the default voice) plus the pitch cycle when
// there aren't. Pure — unit-tested.
export function ttsRoleAssignment(roleKeys, voices, lang) {
  const matching = pickTtsVoices(voices, lang);
  const map = new Map();
  (roleKeys || []).forEach((key, i) => {
    if (matching.length > 1) map.set(key, { voice: matching[i % matching.length], pitch: 1 });
    else if (matching.length === 1) map.set(key, { voice: matching[0], pitch: TTS_PITCH_CYCLE[i % TTS_PITCH_CYCLE.length] });
    else map.set(key, { voice: null, pitch: TTS_PITCH_CYCLE[i % TTS_PITCH_CYCLE.length] });
  });
  return map;
}

let _roleOrder = [];
let _roleLang = null;
let _roleMap = null;
let _roleMapKey = '';

// Declare the roles of the text about to be spoken, in scene
// order. The assignment is recomputed lazily against the voice
// list current at each speak (see the header), so a list that
// arrives late still lands on the same per-role indices.
export function assignTtsRoles(roleKeys, lang) {
  _roleOrder = [...(roleKeys || [])];
  _roleLang = lang || null;
  _roleMap = null;
  _roleMapKey = '';
}

function roleVoice(roleKey) {
  const voices = voicesNow();
  const key = _roleLang + '|' + voices.map(v => `${v.name}|${v.lang}`).join(';');
  if (!_roleMap || key !== _roleMapKey) {
    _roleMap = ttsRoleAssignment(_roleOrder, voices, _roleLang);
    _roleMapKey = key;
  }
  if (roleKey != null && !_roleMap.has(roleKey)) {
    // A role the caller never declared (a session shape the
    // planner didn't foresee): append it deterministically
    // rather than dropping its line.
    const grown = ttsRoleAssignment([..._roleOrder, roleKey], voices, _roleLang);
    _roleMap.set(roleKey, grown.get(roleKey));
    _roleOrder = [..._roleOrder, roleKey];
  }
  return (roleKey != null && _roleMap.get(roleKey)) || { voice: null, pitch: 1 };
}

// The one utterance in flight. Its promise resolves exactly
// once — on end, on error, on cancel, or when its watchdog
// gives up waiting for an event the platform swallowed — so a
// caller awaiting a cue can never wedge.
let _current = null;

export function cancelTts() {
  if (_pocketModuleSync) { try { _pocketModuleSync.cancelPocket(); } catch { /* the native settle below is independent */ } }
  if (_current) {
    const rec = _current;
    _current = null;
    rec.cancelled = true;
    if (rec.finish) rec.finish(); else rec.resolve();
  }
  const s = synth();
  if (s && typeof s.cancel === 'function') {
    try { s.cancel(); } catch { /* a failed cancel leaves nothing speaking that the next speak won't supersede */ }
  }
}

export function ttsIsSpeaking() { return !!_current; }

// WebKit can leave the synthesiser paused — after a cancel,
// an interruption, a route change — and a speak() issued
// into a paused synthesiser queues forever: no sound, no
// error, no end event. Resume defensively before speaking.
function resumeIfPaused(s) {
  try { if (s && s.paused && typeof s.resume === 'function') s.resume(); } catch { /* a failed resume leaves the watchdog in charge */ }
}

// Unlock synthesis for the page, once: one real, short, quiet
// utterance, spoken synchronously by the caller's tap
// handler. WebKit only lets speechSynthesis make sound when
// a speak() has happened inside a user gesture; the run's
// first real cue sits behind module loads and voice waits,
// and a speak issued then can be silently swallowed — no
// audio, and typically no end event either. The prime must
// be a real utterance: an empty or zero-volume one is not
// reliably accepted as speech by iOS, so a short word at low
// volume is spoken instead. Best effort: on a platform
// without the restriction nothing is lost but the blip.
let _primed = false;
export function primeTts() {
  // Pocket's unlock is its AudioContext, and it happens
  // HERE, synchronously in this tap: primePocketUnlock owns
  // the context in this module precisely so the unlock never
  // waits on the Pocket module's load (see there). The
  // module, when present, is primed too — it adopts the same
  // shared context; when absent, the load is kicked off and
  // the hand-off in loadPocketModule delivers the context
  // when it lands.
  if (getTtsEngine() === 'pocket') {
    primePocketUnlock();
    if (_pocketModuleSync) _pocketModuleSync.primePocket();
    else loadPocketModule().then(m => m.primePocket()).catch(() => { /* the speak path surfaces real failures */ });
  }
  if (_primed) return;
  const s = synth();
  if (!s || typeof s.speak !== 'function' || typeof globalThis.SpeechSynthesisUtterance === 'undefined') return;
  _primed = true;
  try {
    const u = new globalThis.SpeechSynthesisUtterance('OK');
    u.volume = 0.2;
    u.rate = 1.5;
    resumeIfPaused(s);
    s.speak(u);
  } catch { /* an unlock attempt, never a failure */ }
}

// How long a speak may run without an end/error event before
// its promise resolves anyway: the estimate assumes ~13
// characters per second at rate 1, then more than doubles it
// and adds a flat margin, with a floor. A healthy platform
// ends the utterance itself long before this; the watchdog
// only fires when the event was swallowed, and the caller's
// own staleness guards absorb a late real end. Pure —
// unit-tested.
export function ttsWatchdogMs(text, rate) {
  const len = String(text == null ? '' : text).length;
  const r = rate > 0 ? rate : 1;
  return Math.max(3000, Math.round((len / (13 * r)) * 1000 * 2.5) + 2000);
}

// Speak one line with the Pocket engine: the assignment is
// (re)declared against the roles this module already holds,
// then the Pocket module speaks with the line's rate (the
// caller's per-class rate, or the run's others rate when the
// caller passes none). A load or synthesis failure names
// itself through onError and resolves — the cue is skipped,
// never wedged.
async function speakPocketLine(text, { lang, roleKey, rate, onError } = {}) {
  let mod;
  try {
    mod = await loadPocketModule();
  } catch (err) {
    if (typeof onError === 'function') {
      try { onError((err && err.name) || 'pocket-load-failed'); } catch { /* a diagnostic must never break the speak */ }
    }
    return;
  }
  mod.assignPocketRoles(_roleOrder, _roleLang || lang);
  await mod.speakPocketLine(text, { lang, roleKey, rate: rate > 0 ? rate : getTtsRate(), onError });
}

// Speak one line and resolve when it ends (or is cancelled, or
// when no synthesis exists at all — a cueless device must not
// stall the run). A new call supersedes the utterance in
// flight: its promise resolves as if it had ended. With the
// Pocket engine selected the line goes to js/tts-pocket.js
// instead; the contract is the same.
//
// The rate is the caller's: the run passes the rate of the
// line's class (the user's own lines and the other roles keep
// separate speeds). A caller that passes no rate gets the
// run's others rate — the historical single-rate behaviour.
export function speakTtsLine(text, { lang, roleKey, rate, watchdogMs, onError } = {}) {
  if (getTtsEngine() === 'pocket') return speakPocketLine(text, { lang, roleKey, rate, onError });
  const speakRate = rate > 0 ? rate : getTtsRate();
  return new Promise(resolve => {
    // Supersede the utterance in flight, if any. With nothing
    // in flight there is nothing to cancel — and on iOS a
    // cancel() issued immediately before a speak() can take
    // the new utterance down with it, so it is not sent idly.
    if (_current) cancelTts();
    const s = synth();
    if (!s || typeof s.speak !== 'function' || typeof globalThis.SpeechSynthesisUtterance === 'undefined') {
      resolve();
      return;
    }
    const rec = { resolve, cancelled: false, timer: null, settled: false, finish: null };
    _current = rec;
    // Settle exactly once: clear the watchdog, drop the
    // in-flight marker, resolve.
    const finish = () => {
      if (rec.settled) return;
      rec.settled = true;
      if (rec.timer) { clearTimeout(rec.timer); rec.timer = null; }
      if (_current === rec) _current = null;
      resolve();
    };
    rec.finish = finish;
    voicesReady().then(() => {
      if (rec.cancelled || _current !== rec) { finish(); return; }
      const { voice, pitch } = roleVoice(roleKey);
      const str = String(text == null ? '' : text);
      const armWatchdog = () => {
        if (rec.timer) clearTimeout(rec.timer);
        const ms = watchdogMs != null ? watchdogMs : ttsWatchdogMs(str, speakRate);
        rec.timer = setTimeout(() => {
          rec.timer = null;
          // The end event never came. Settle first, so the
          // wedged utterance's own late events are inert,
          // then stop whatever sound it may be making.
          finish();
          try { s.cancel(); } catch { /* the settle above is what matters */ }
        }, ms);
      };
      const attempt = (useVoice) => {
        if (rec.cancelled || rec.settled) return;
        let utt;
        try {
          utt = new globalThis.SpeechSynthesisUtterance(str);
        } catch { finish(); return; }
        const v = useVoice ? voice : null;
        utt.lang = v ? v.lang : (lang || '');
        if (v) utt.voice = v;
        utt.rate = speakRate;
        utt.pitch = pitch;
        utt.onend = () => finish();
        utt.onerror = (ev) => {
          // A cancel surfaces here as an error on some
          // platforms — that path is a settle, not a failure.
          if (rec.cancelled || rec.settled) { finish(); return; }
          // Name the failure for the caller (the run shows it
          // in its status line): a silent synthesiser teaches
          // nothing, an error name is diagnostic data.
          if (typeof onError === 'function') {
            try { onError((ev && ev.error) || 'unknown'); } catch { /* a diagnostic must never break the speak */ }
          }
          // The assigned voice is the one thing a retry can
          // change: say the line once more with the default
          // voice (utterance language still set) before
          // giving it up as unspoken.
          if (useVoice && voice) { attempt(false); return; }
          finish();
        };
        resumeIfPaused(s);
        try { s.speak(utt); } catch {
          if (useVoice && voice) { attempt(false); return; }
          finish();
          return;
        }
        armWatchdog();
      };
      attempt(true);
    });
  });
}

if (typeof window !== 'undefined') {
  window.DelaclawTts = { speakTtsLine, cancelTts, primeTts, primePocketUnlock, setRunAudioSession, resetAudioSession, sharedPocketAudioContext, setTtsRate, getTtsRate, setTtsMineRate, getTtsMineRate, assignTtsRoles, ttsIsSpeaking, getTtsEngine, setTtsEngine, loadPocketModule, preloadPocket };
}
