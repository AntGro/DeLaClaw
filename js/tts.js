// ── Text-to-speech for the full-audio run-through ──
// The engine behind the scene run-through's cue lines: the
// device's own speech synthesis (the Web Speech API's
// speechSynthesis), nothing downloaded, nothing sent anywhere —
// the text is handed to the operating system's voices. This
// module is deliberately the ONLY place that touches
// speechSynthesis: a future engine (NeuTTS) replaces these
// internals behind the same surface — speakTtsLine / cancelTts /
// setTtsRate / getTtsRate / assignTtsRoles — and the session
// machine in flashcards.js never learns which engine spoke.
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

export const TTS_RATES = [0.75, 1, 1.25, 1.5];
const TTS_RATE_KEY = 'delaclaw-tts-rate';
// Pitch spread for roles sharing one (or the default) voice:
// the first role keeps the natural pitch, the others cycle
// through fixed offsets so consecutive characters sound apart.
const TTS_PITCH_CYCLE = [1, 0.8, 1.2, 0.65, 1.35, 0.9, 1.1];

let _rate = null;

function readStoredRate() {
  try {
    const v = parseFloat(globalThis.localStorage?.getItem(TTS_RATE_KEY));
    return TTS_RATES.includes(v) ? v : 1;
  } catch { return 1; }
}

export function getTtsRate() {
  if (_rate == null) _rate = readStoredRate();
  return _rate;
}

export function setTtsRate(rate) {
  if (TTS_RATES.includes(rate)) {
    _rate = rate;
    try { globalThis.localStorage?.setItem(TTS_RATE_KEY, String(rate)); } catch { /* storage unavailable: the rate still applies to this session */ }
  }
  return getTtsRate();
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
// once — on end, on error, or on cancel — so a caller awaiting
// a cue can never wedge on a platform that swallows an event.
let _current = null;

export function cancelTts() {
  if (_current) {
    const rec = _current;
    _current = null;
    rec.cancelled = true;
    rec.resolve();
  }
  const s = synth();
  if (s && typeof s.cancel === 'function') {
    try { s.cancel(); } catch { /* a failed cancel leaves nothing speaking that the next speak won't supersede */ }
  }
}

export function ttsIsSpeaking() { return !!_current; }

// Speak one line and resolve when it ends (or is cancelled, or
// when no synthesis exists at all — a cueless device must not
// stall the run). A new call supersedes the utterance in
// flight: its promise resolves as if it had ended.
export function speakTtsLine(text, { lang, roleKey } = {}) {
  return new Promise(resolve => {
    cancelTts();
    const s = synth();
    if (!s || typeof s.speak !== 'function' || typeof globalThis.SpeechSynthesisUtterance === 'undefined') {
      resolve();
      return;
    }
    const rec = { resolve, cancelled: false };
    _current = rec;
    voicesReady().then(() => {
      if (rec.cancelled || _current !== rec) { resolve(); return; }
      const { voice, pitch } = roleVoice(roleKey);
      let utt;
      try {
        utt = new globalThis.SpeechSynthesisUtterance(String(text == null ? '' : text));
      } catch { if (_current === rec) _current = null; resolve(); return; }
      utt.lang = voice ? voice.lang : (lang || '');
      if (voice) utt.voice = voice;
      utt.rate = getTtsRate();
      utt.pitch = pitch;
      const done = () => { if (_current === rec) _current = null; resolve(); };
      utt.onend = done;
      utt.onerror = done;
      try { s.speak(utt); } catch { done(); }
    });
  });
}

if (typeof window !== 'undefined') {
  window.DelaclawTts = { speakTtsLine, cancelTts, setTtsRate, getTtsRate, assignTtsRoles, ttsIsSpeaking };
}
