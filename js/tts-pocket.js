// ── Pocket TTS engine for the full-audio run-through ──
// An alternative synthesis engine behind js/tts.js's surface
// (speakPocketLine / cancelPocket / primePocket /
// assignPocketRoles here; js/tts.js dispatches on the stored
// engine choice). The model is Kyutai's Pocket TTS — a small
// flow-matching language model over Mimi latents — in the
// ONNX bundle published by justdataplz/pocket-tts-web (the
// per-language exports of kyutai/pocket-tts-without-voice-
// cloning, preset voices only: these weights carry no voice
// encoder, so no voice cloning exists to expose). Synthesis
// runs entirely on-device: the model files are downloaded
// once, after the caller's first-use confirm, into Cache
// Storage, and every byte — download or cache hit — is
// verified against the SHA-256 pins below before use, the
// same fail-closed pattern as js/asr.js. Inference runs in a
// worker (built from the string constant at the bottom of
// this file, like the ASR worklet) on ONNX Runtime Web
// 1.20.0, itself fetched as pin-verified bytes and imported
// from a blob URL — never a page script. Decoded audio frames
// stream back and play through WebAudio; the AudioContext is
// owned by js/tts.js, which creates/resumes it synchronously
// inside the Start tap and hands it over on load
// (setPocketAudioContext), because WebKit unlocks audio for
// a gesture, not for a promise that resolves later (the
// v2.81.2 lesson, completed in v2.99.1 — the prime used to
// wait on this module's load whenever it had not landed).
//
// Formats reverse-engineered from the bundle and verified
// against the reference implementation (kyutai-labs/pocket-
// tts, MIT): voice prompt states are "PKV1" files — a 20-byte
// header (layers, prompt rows, heads, head dim) followed by
// per-layer fp16 K rows then V rows in [head, row, dim]
// order, seeded into the flow LM's KV cache at step = rows.
// The Mimi decoder's starting state is a "PTS1" file — a
// count followed by per-tensor records (dtype code, shape,
// byte length, raw bytes) in the decoder's state order.
// Generation: per ≤50-token sentence chunk (Kyutai's text
// preparation and chunking, ported below), prefill the text,
// then autoregress latents with 1-step LSD flow sampling
// (temperature 0.3, plain Gaussian noise), EOS when the EOS
// logit passes −4.0 from step 6 on, plus the chunk's
// frames-after-EOS tail; each latent is decoded by the
// streaming Mimi decoder from a fresh PTS1 state, with the
// reference's 5 ms fade-in on the chunk's first frame.

// ---------- Assets: locations, sizes, pins ----------

// Every asset — models, voices and the ONNX Runtime alike —
// is served from DeLaClaw's own GitHub Pages asset repo,
// under pocket/ (a verbatim mirror of the upstream bundle
// and runtime files), so the engine never depends on the
// upstream hosts at runtime. The SHA-256 pins below are the
// invariant: bytes from any source that do not match never
// run, wherever they were fetched from.
const POCKET_HOST = 'https://antgro.github.io/delaclaw-asr-assets/pocket/';
const POCKET_CACHE_NAME = 'delaclaw-pocket-tts-v3';

// DeLaClaw language code → bundle folder + preset voices, in
// assignment order. Spanish ships a single preset voice
// (lola); English ships four. French ships nine: estelle plus
// eight voices converted from Kyutai's gated-repo French
// embeddings, ordered as an F0 ladder alternating extremes so
// consecutive scene roles contrast most.
export const POCKET_LANGS = {
  fr: { folder: 'french', voices: ['estelle', 'charles', 'anna', 'paul', 'jane', 'daan', 'fantine', 'eponine', 'vera'] },
  en: { folder: 'english', voices: ['alba', 'jane', 'george', 'michael'] },
  es: { folder: 'spanish', voices: ['lola'] },
};

// The bundle a language resolves to; anything unknown
// resolves to French (the default text language), as in asr.js.
export function pocketLangFor(lang) {
  const known = Object.prototype.hasOwnProperty.call(POCKET_LANGS, lang);
  const p = known ? POCKET_LANGS[lang] : POCKET_LANGS.fr;
  return { code: known ? lang : 'fr', folder: p.folder, voices: p.voices };
}

// Byte size of every fetchable asset, from the served files:
// the confirm modal's number and the download bookkeeping.
export const POCKET_SIZES = {
  'ort/ort.bundle.min.mjs': 468451,
  'ort/ort-wasm-simd-threaded.wasm': 11241642,
  'french/text_conditioner.onnx': 4097582,
  'french/flow_lm_main.onnx': 76528630,
  'french/flow_lm_flow.onnx': 10059573,
  'french/mimi_decoder.onnx': 22727703,
  'french/mimi_init.bin': 2157988,
  'french/tokenizer.json': 91605,
  'french/voices/estelle.bin': 3784724,
  'french/voices/charles.bin': 3096596,
  'french/voices/anna.bin': 3809300,
  'french/voices/paul.bin': 3416084,
  'french/voices/jane.bin': 3661844,
  'french/voices/daan.bin': 1941524,
  'french/voices/fantine.bin': 3219476,
  'french/voices/eponine.bin': 3465236,
  'french/voices/vera.bin': 3342356,
  'english/text_conditioner.onnx': 4097581,
  'english/flow_lm_main.onnx': 76528630,
  'english/flow_lm_flow.onnx': 10059573,
  'english/mimi_decoder.onnx': 22727703,
  'english/mimi_init.bin': 2157988,
  'english/tokenizer.json': 90349,
  'english/voices/alba.bin': 3096596,
  'english/voices/george.bin': 3121172,
  'english/voices/jane.bin': 3686420,
  'english/voices/michael.bin': 3637268,
  'spanish/text_conditioner.onnx': 4097582,
  'spanish/flow_lm_main.onnx': 76528630,
  'spanish/flow_lm_flow.onnx': 10059573,
  'spanish/mimi_decoder.onnx': 22727703,
  'spanish/mimi_init.bin': 2157988,
  'spanish/tokenizer.json': 91854,
  'spanish/voices/lola.bin': 2727956,
};

// SHA-256 of every fetchable asset, taken from the bytes the
// upstreams serve. Every fetch — network or Cache Storage —
// is checked against its pin before the bytes are used; a
// mismatch throws and nothing runs.
export const POCKET_PINS = {
  'ort/ort.bundle.min.mjs': '2402c00e7666d5e42aa25d539a86b6cb6c0da7eb611606e3dbf396d34c56b0b0',
  'ort/ort-wasm-simd-threaded.wasm': '704f51767fe3e11443aac6b5509c8654688e4cea3d988f96a069390b6eccbabc',
  'french/text_conditioner.onnx': '102c12074a42a9919dfd633a6a5fd2026af0f7e074cf8872c1e509060809d0ca',
  'french/flow_lm_main.onnx': '2ae9f207d8cfabbd35825a0b87de73fa3f1db9f28af1f7e172deb6e863737c66',
  'french/flow_lm_flow.onnx': 'c209bb9d0d0a2ebb39356f0ce6a5c819970946d4699b11aa4e008c551c456a3f',
  'french/mimi_decoder.onnx': '8f89984372727479b88b89578edfab374ff9eb4adb0f543b17be54bcd42eb651',
  'french/mimi_init.bin': 'd8e6e57a0a6b306bcc53bc15ba26a27fdaa0f5e715c7d29a3077f0337d187b8f',
  'french/tokenizer.json': '39a8db2252a46ffcdca6867cf6d284066ffcd063c46e9d1a2e4e4445309414f0',
  'french/voices/estelle.bin': 'cc7bd53d6e39d0e18c64a8b0ca463af8c6d6669f98158f3839677ea73a1640ec',
  'french/voices/charles.bin': '72b04fb6fea3b3842b18bd2686490345169a67d8da9e17ef9d1a8a2b71df735f',
  'french/voices/anna.bin': '65b05c5e7670311c7c60ad2b5070a71e22034ce5bdfdb50744f5daea78d024a2',
  'french/voices/paul.bin': 'cdbe5a0ff62ae28cf522120104669c2bc8e86ac7d33418fe0dba4938964b9ec6',
  'french/voices/jane.bin': 'b54b8040e665e768303907f3aa874c1f0e34a37188771f1467e7094260a84db7',
  'french/voices/daan.bin': '5ace265aed107ced6ca9582f4dd5d8257b56c700eefde905bbcb2ef884fd0aab',
  'french/voices/fantine.bin': 'b2c4389afe805407adcf4872b340c97c1da3e98b1cd2d37bba91380e17ee1614',
  'french/voices/eponine.bin': '550490fd717b7ee712c866af0f665ea15f92c41dc09b600c6e6d050684460327',
  'french/voices/vera.bin': '0754d8b5d601b7c34a215d3fa86a46c70c6fb86161fb08e92ec35df0c07e52c8',
  'english/text_conditioner.onnx': 'b924847babead837bdc9f04831341b38fba6ba028ffc3d465176260ec488f3c6',
  'english/flow_lm_main.onnx': 'cbad0af944d0207ab0ef3dfbc34f4f1545bae85947fd8b5fa1af8bdc8b5b2d62',
  'english/flow_lm_flow.onnx': '6e0b318c55c16ec5e7425f63a67ea439c3891e2d94df04c25e4dd5f07d545e75',
  'english/mimi_decoder.onnx': '402c9f647cdf33ce995a0e7cc8e98d7a971a01835b539418701dca9dc8465e16',
  'english/mimi_init.bin': 'd8e6e57a0a6b306bcc53bc15ba26a27fdaa0f5e715c7d29a3077f0337d187b8f',
  'english/tokenizer.json': '37a055b0e6d5247dff00ddf91bcb808481431bc59ec72d1dd0f05e2271b96843',
  'english/voices/alba.bin': 'd406a82d7ae0d7b73dea11173cb64dedf9f103f79f65c5f6f4587eb1e3a67589',
  'english/voices/george.bin': '248a6b9088c9af8939553e4e579af29d5b77f726b35dfc01178a33af265c248d',
  'english/voices/jane.bin': 'a41207bd95eddf50ff20bc7394903ad7fec92ce72077559f74ce9aa77e3929e5',
  'english/voices/michael.bin': '01fb032948eb1bb9214c6ea2002360e3b6b575398c755ba310eee5e02444116f',
  'spanish/text_conditioner.onnx': '6cdf432f1254987792174bf906e412e5d5f076e343d1b8d092a05563ad78720b',
  'spanish/flow_lm_main.onnx': 'e0770794ea94c2e5695a9aad715889b3c73eacbc716ecbac9cf241bfac1f9e4b',
  'spanish/flow_lm_flow.onnx': '7c3ce4d2825f6f3da9dc7ee51fda5ce0820d517f3831ba2d0e0434f71c108542',
  'spanish/mimi_decoder.onnx': '9efe78e4833d60ae42e71187276aa7a55e75b9e321214e2e47c7cca5035cae48',
  'spanish/mimi_init.bin': 'd8e6e57a0a6b306bcc53bc15ba26a27fdaa0f5e715c7d29a3077f0337d187b8f',
  'spanish/tokenizer.json': '4e67b46738760dde52a41daa6d3b70459481aea1d733d6b082c575441ea85e9b',
  'spanish/voices/lola.bin': '3b1f11d8059d26cd2f3129bf5719d4c52833b0d7d01b0639914476aa3ad99c43',
};

export async function sha256Hex(buf) {
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// True when buf is exactly the pinned bytes for path. A path
// with no pin is never genuine: the upstreams serve only the
// pinned set, so anything else fails closed.
export async function verifyPocketPin(path, buf) {
  const pin = POCKET_PINS[path];
  if (!pin || !buf) return false;
  return (await sha256Hex(buf)) === pin;
}

export function pocketUrl(path) {
  return POCKET_HOST + path;
}

// Every asset one language needs, runtime first.
export function pocketLangFiles(lang) {
  const { folder, voices } = pocketLangFor(lang);
  const models = ['text_conditioner.onnx', 'flow_lm_main.onnx', 'flow_lm_flow.onnx', 'mimi_decoder.onnx', 'mimi_init.bin', 'tokenizer.json']
    .map(f => `${folder}/${f}`);
  return [...models, ...voices.map(v => `${folder}/voices/${v}.bin`)];
}

export function pocketRuntimeFiles() {
  return ['ort/ort.bundle.min.mjs', 'ort/ort-wasm-simd-threaded.wasm'];
}

// Whole-MB one-time download for a language, counting the
// shared runtime when it is not on the device yet — the
// number the first-use confirm names.
export function pocketDownloadMb(lang, runtimeCached) {
  let bytes = pocketLangFiles(lang).reduce((s, p) => s + (POCKET_SIZES[p] || 0), 0);
  if (!runtimeCached) bytes += pocketRuntimeFiles().reduce((s, p) => s + (POCKET_SIZES[p] || 0), 0);
  return Math.round(bytes / 1048576);
}

// True when only the shared runtime is already in Cache
// Storage — the confirm's size counts it only when missing.
export async function pocketRuntimeCached() {
  const cache = await openPocketCache();
  if (!cache) return false;
  for (const p of pocketRuntimeFiles()) {
    if (!(await cache.match(pocketUrl(p)))) return false;
  }
  return true;
}

async function openPocketCache() {
  try { return await caches.open(POCKET_CACHE_NAME); } catch { return null; }
}

// True when the runtime and the language's model already sit
// in Cache Storage, so the first-use download confirm can be
// skipped. Presence only — the bytes themselves are verified
// against their pins when the engine loads them.
export async function pocketAssetsCached(lang) {
  const cache = await openPocketCache();
  if (!cache) return false;
  for (const p of [...pocketRuntimeFiles(), ...pocketLangFiles(lang)]) {
    if (!(await cache.match(pocketUrl(p)))) return false;
  }
  return true;
}

// Fetch one asset, from Cache Storage when present, verifying
// the bytes against their SHA-256 pin either way (a poisoned
// cache entry fails closed exactly like a tampered download).
// Only verified bytes are ever cached or returned.
async function fetchPocketCached(path, onProgress) {
  const url = pocketUrl(path);
  const cache = await openPocketCache();
  if (cache) {
    const hit = await cache.match(url);
    if (hit) {
      const buf = await hit.arrayBuffer();
      if (await verifyPocketPin(path, buf)) return buf;
      throw new Error('pocket-tts integrity check failed: ' + path);
    }
  }
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + ': ' + r.status);
  let buf;
  if (onProgress && r.body && typeof r.body.getReader === 'function') {
    const total = +r.headers.get('content-length') || 0;
    const rd = r.body.getReader(), parts = [];
    let got = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; onProgress(got, total); }
    buf = await new Blob(parts).arrayBuffer();
  } else {
    buf = await r.arrayBuffer();
  }
  if (!(await verifyPocketPin(path, buf))) throw new Error('pocket-tts integrity check failed: ' + path);
  if (cache) {
    try { await cache.put(url, new Response(buf.slice(0))); } catch { /* cache full/blocked: the bytes are in hand anyway */ }
  }
  return buf;
}

// Download (or verify from cache) the runtime and one
// language's model + voices. Called only after the caller's
// first-use confirm; progress is reported in whole MB.
export async function downloadPocketAssets(lang, onProgress) {
  const paths = [...pocketRuntimeFiles(), ...pocketLangFiles(lang)];
  const total = paths.reduce((s, p) => s + (POCKET_SIZES[p] || 0), 0);
  let done = 0;
  for (const p of paths) {
    await fetchPocketCached(p, onProgress ? (got) => onProgress(Math.min(done + got, total), total) : null);
    done += POCKET_SIZES[p] || 0;
    if (onProgress) onProgress(done, total);
  }
  return total;
}

// ---------- Role → voice assignment (pure) ----------

// Playback-rate spread for roles sharing one voice — the
// same cycle js/tts.js applies as pitch for the same
// situation. A buffer source's rate shifts pitch with speed,
// so the spread is only audible away from rate 1; with
// several voices (English) roles simply take distinct
// voices at factor 1, exactly like the native assignment.
const POCKET_RATE_CYCLE = [1, 0.8, 1.2, 0.65, 1.35, 0.9, 1.1];

// Role → { voice, factor } for one text: round-robin over
// the language's preset voices when there are several; the
// single preset voice plus the rate cycle when there is one.
// Pure — unit-tested.
export function pocketRoleAssignment(roleKeys, lang) {
  const { voices } = pocketLangFor(lang);
  const map = new Map();
  (roleKeys || []).forEach((key, i) => {
    if (voices.length > 1) map.set(key, { voice: voices[i % voices.length], factor: 1 });
    else map.set(key, { voice: voices[0], factor: POCKET_RATE_CYCLE[i % POCKET_RATE_CYCLE.length] });
  });
  return map;
}

let _pocketRoleOrder = [];
let _pocketRoleLang = null;
let _pocketRoleMap = null;

export function assignPocketRoles(roleKeys, lang) {
  _pocketRoleOrder = [...(roleKeys || [])];
  _pocketRoleLang = lang || null;
  _pocketRoleMap = null;
}

function pocketRoleVoice(roleKey) {
  if (!_pocketRoleMap) _pocketRoleMap = pocketRoleAssignment(_pocketRoleOrder, _pocketRoleLang);
  if (roleKey != null && !_pocketRoleMap.has(roleKey)) {
    // A role the caller never declared: append it
    // deterministically rather than dropping its line (the
    // native assignment does the same).
    const grown = pocketRoleAssignment([..._pocketRoleOrder, roleKey], _pocketRoleLang);
    _pocketRoleMap.set(roleKey, grown.get(roleKey));
    _pocketRoleOrder = [..._pocketRoleOrder, roleKey];
  }
  return (roleKey != null && _pocketRoleMap.get(roleKey)) || { voice: pocketLangFor(_pocketRoleLang).voices[0], factor: 1 };
}

// ---------- Pitch-preserving time-stretch (pure) ----------
// The run's speed used to be applied as a buffer source's
// playbackRate, which resamples: every frequency scales with
// the rate, so a voice at 1.5× also sounds a fifth higher —
// the chipmunk effect the user reported, where a pitch-
// preserving player (YouTube's accelerated mode) does not
// distort. The Pocket port has no generation-speed
// parameter, so the speed now re-times the decoded PCM here
// instead: WSOLA (waveform-similarity overlap-add) cuts the
// waveform into Hann-windowed grains, advances through the
// input faster than it writes the output (for rate > 1), and
// aligns each grain against the overlap of the previous one
// by cross-correlation, so the output is shorter while every
// grain keeps its original pitch. The role spread for
// single-voice languages stays on playbackRate, composed on
// top of the stretched audio exactly as before — it is a
// deliberate speaker differentiator, not a speed.
//
// createPcmStretcher is the streaming form used by the
// player (frames in, re-timed blocks out, flush() for the
// tail); timeStretchPcm is the one-shot form. Both run the
// same window steps over the same data, so for the same
// input they agree sample for sample — the property the
// suite pins. Window geometry at 24 kHz: a 768-sample
// (32 ms) window covers ≥ 2 pitch periods even for the
// deepest shipped voice (76 Hz), a 192-sample hop, and a
// ±384-sample alignment search.

export function createPcmStretcher(rate, sampleRate = 24000) {
  const r = rate > 0 && Number.isFinite(rate) ? rate : 1;
  if (r === 1) {
    // Identity: the caller still gets copies it owns.
    return {
      push: (samples) => (samples && samples.length ? samples.slice() : new Float32Array(0)),
      flush: () => new Float32Array(0),
    };
  }
  const scale = sampleRate / 24000;
  const win = Math.max(64, Math.round(768 * scale));
  const hop = Math.max(16, Math.round(192 * scale));
  const tol = Math.round(384 * scale);
  const overlap = win - hop;
  const window = new Float32Array(win);
  for (let i = 0; i < win; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / win);
  let inBuf = new Float32Array(0);
  // The input, zero-padded past its end by a search range
  // plus a window: every read the search or a placement makes
  // lands inside it, so the hot loops index it directly and
  // the not-yet-arrived (or past-the-end, at flush) tail
  // reads as the silence it stands for.
  let inPad = new Float32Array(win + tol);
  let outBuf = new Float32Array(0); // raw overlap-add
  let wgtBuf = new Float32Array(0); // window weights behind outBuf
  let nextOut = 0; // output position the next window lands at
  let placed = 0;
  let emitted = 0;
  let flushed = false;

  function placeWindow(inPos) {
    const end = nextOut + win;
    if (end > outBuf.length) {
      const o = new Float32Array(end + win); o.set(outBuf); outBuf = o;
      const w = new Float32Array(end + win); w.set(wgtBuf); wgtBuf = w;
    }
    for (let i = 0; i < win; i++) {
      outBuf[nextOut + i] += window[i] * inPad[inPos + i];
      wgtBuf[nextOut + i] += window[i];
    }
    nextOut += hop;
    placed++;
  }

  // Place the next window if the input it needs has arrived.
  // Mid-stream a step waits until its whole search range is
  // in hand, so a streamed cue makes exactly the one-shot
  // decisions; at flush the missing tail reads as silence.
  // The search anchors on the NOMINAL input position —
  // placed × hop × rate, the timeline the rate dictates —
  // never on the previously chosen position: anchoring on
  // the choice lets a periodic signal drag the anchor back
  // a period per step and quietly undo the rate.
  function step(flushing) {
    if (placed === 0) {
      if (!flushing && inBuf.length < win) return false;
      placeWindow(0);
      return true;
    }
    const nominal = placed * hop * r;
    if (!flushing && nominal + tol + win > inBuf.length) return false;
    // Candidates in order of distance from the nominal
    // position, so an exact tie keeps the closest one. The
    // correlation runs over every second sample of the
    // overlap — the peak it finds is the full search's peak
    // to within a sample, at half the cost.
    let bestPos = Math.max(0, Math.round(nominal));
    let bestScore = -Infinity;
    const nomR = Math.round(nominal);
    for (let m = 0; m <= tol; m++) {
      for (let s = 0; s < (m === 0 ? 1 : 2); s++) {
        const cand = nomR + (m === 0 ? 0 : (s === 0 ? -m : m));
        if (cand < 0) continue;
        let num = 0, den = 0;
        for (let i = 0; i < overlap; i += 2) {
          const c = inPad[cand + i];
          num += outBuf[nextOut + i] * c;
          den += c * c;
        }
        const score = den > 0 ? num / Math.sqrt(den) : 0;
        if (score > bestScore) { bestScore = score; bestPos = cand; }
      }
    }
    placeWindow(bestPos);
    return true;
  }

  // Hand out the output before `upto`, normalised by its
  // window weights. Samples before nextOut are final — every
  // window that can still touch them has been placed — so a
  // streamed cue emits them as soon as they exist. The gain
  // is capped so the first samples of a cue, where the
  // weights are still ramping up, restore their level
  // without amplifying rounding noise.
  function drain(upto) {
    if (upto <= emitted) return new Float32Array(0);
    const out = new Float32Array(upto - emitted);
    for (let i = emitted; i < upto; i++) {
      const w = wgtBuf[i] || 0;
      out[i - emitted] = w > 0.05 ? outBuf[i] * Math.min(1 / w, 4) : outBuf[i];
    }
    emitted = upto;
    return out;
  }

  return {
    push(samples) {
      if (flushed || !samples || !samples.length) return new Float32Array(0);
      const nb = new Float32Array(inBuf.length + samples.length);
      nb.set(inBuf);
      nb.set(samples, inBuf.length);
      inBuf = nb;
      inPad = new Float32Array(inBuf.length + win + tol);
      inPad.set(inBuf);
      while (step(false)) { /* place every window the input so far allows */ }
      return drain(nextOut);
    },
    flush() {
      if (flushed) return new Float32Array(0);
      flushed = true;
      const target = Math.round(inBuf.length / r);
      while (nextOut < target && step(true)) { /* run the tail out to the target length */ }
      return drain(target);
    },
  };
}

// Re-time a whole PCM buffer at constant pitch: the output
// is input/rate long (for rate > 0), pitch unchanged.
export function timeStretchPcm(samples, rate, sampleRate = 24000) {
  const s = createPcmStretcher(rate, sampleRate);
  const head = s.push(samples);
  const tail = s.flush();
  if (!tail.length) return head;
  if (!head.length) return tail;
  const out = new Float32Array(head.length + tail.length);
  out.set(head);
  out.set(tail, head.length);
  return out;
}

// ---------- Text preparation + tokenizer (pure) ----------
// Ports of Kyutai's prepare_text_prompt /
// split_into_best_sentences and of the SentencePiece
// unigram tokenizer the bundles ship as tokenizer.json
// (pieces + scores; identity normalizer, dummy prefix, byte
// fallback). The tokenizer port is verified token-for-token
// against Kyutai's own tokenizer on French test strings.

// Per-language text rules, from each bundle's bundle.json.
export const POCKET_TEXT_RULES = {
  fr: {
    remove_semicolons: true, append_terminal_punctuation: true, capitalize_first_letter: true,
    pad_with_spaces_for_short_inputs: false,
    replace_characters: { '"': '', '“': '', '”': '', '„': '', '«': '', '»': '', '’': "'", '‘': "'", ':': ',', '(': '', ')': '', '[': '', ']': '' },
  },
  en: {
    remove_semicolons: false, append_terminal_punctuation: true, capitalize_first_letter: true,
    pad_with_spaces_for_short_inputs: false, replace_characters: {},
  },
  es: {
    remove_semicolons: false, append_terminal_punctuation: true, capitalize_first_letter: true,
    pad_with_spaces_for_short_inputs: false,
    replace_characters: { '"': '', '“': '', '”': '', '„': '', '«': '', '»': '', '’': "'", '‘': "'", ':': ',', '(': '', ')': '', '[': '', ']': '', '¡': '', '¿': '' },
  },
};

const POCKET_OPENERS = "\"'“‘([«";
const POCKET_CLOSERS = "\"'”’)]»";
const POCKET_TERMINAL = '.!?…';
const POCKET_WEAK = ',;:–—';

function pocketEnsureTerminal(text) {
  let core = text;
  while (core.length && (POCKET_CLOSERS + ' ').includes(core[core.length - 1])) core = core.slice(0, -1);
  const closers = text.slice(core.length).trim();
  if (!core || POCKET_TERMINAL.includes(core[core.length - 1])) return text;
  if (POCKET_WEAK.includes(core[core.length - 1])) {
    let c2 = core;
    while (c2.length && (POCKET_WEAK + ' ').includes(c2[c2.length - 1])) c2 = c2.slice(0, -1);
    let c3 = c2;
    while (c3.length && POCKET_CLOSERS.includes(c3[c3.length - 1])) c3 = c3.slice(0, -1);
    const endsSentence = c3.length && POCKET_TERMINAL.includes(c3[c3.length - 1]);
    return c2 + (endsSentence ? '' : '.') + closers;
  }
  return text + '.';
}

// Returns [preparedText, framesAfterEosGuess].
export function preparePocketText(text, rules) {
  text = String(text == null ? '' : text).trim();
  const rc = rules.replace_characters || {};
  if (Object.keys(rc).length) {
    const parts = text.split(/(?<=\.)(?=[,;:])/);
    text = parts.map(part => {
      let p = [...part].map(ch => (ch in rc ? rc[ch] : ch)).join('');
      p = p.replace(/([.!?…])\s*[,;:]/g, '$1');
      return p;
    }).join('');
    text = text.split(/\s+/).join(' ');
  }
  if (text === '') throw new Error('pocket-empty-text');
  text = text.replace(/[\n\r]/g, ' ').replace(/  /g, ' ');
  if (rules.remove_semicolons) text = text.replace(/;/g, ',');
  const nWords = text.split(/\s+/).filter(Boolean).length;
  const guess = nWords <= 4 ? 3 : 1;
  if (rules.capitalize_first_letter) {
    let start = 0;
    while (start < text.length && POCKET_OPENERS.includes(text[start])) start++;
    if (start < text.length && text[start] !== text[start].toUpperCase() && text[start] === text[start].toLowerCase()) {
      text = text.slice(0, start) + text[start].toUpperCase() + text.slice(start + 1);
    }
  }
  if (rules.append_terminal_punctuation) text = pocketEnsureTerminal(text);
  if (rules.pad_with_spaces_for_short_inputs && text.split(/\s+/).filter(Boolean).length < 5) {
    text = ' '.repeat(8) + text;
  }
  return [text, guess];
}

// Build an encoder/decoder from a bundle tokenizer.json:
// pieces are [piece, score, type] with type 1 normal,
// 2 unknown, 3 control, 4 user-defined, 6 byte.
export function createPocketTokenizer(tokJson) {
  const pieces = tokJson.pieces;
  const scores = pieces.map(p => Number(p[1]));
  const types = pieces.map(p => Number(p[2]));
  const enc = new TextEncoder();
  const pieceBytes = pieces.map(p => enc.encode(p[0]));
  let minScore = Infinity;
  for (let i = 0; i < pieces.length; i++) if (types[i] === 1 || types[i] === 4) minScore = Math.min(minScore, scores[i]);
  const byFirst = new Map();
  for (let i = 0; i < pieces.length; i++) {
    if ((types[i] === 1 || types[i] === 4) && pieceBytes[i].length) {
      const k = pieceBytes[i][0];
      if (!byFirst.has(k)) byFirst.set(k, []);
      byFirst.get(k).push(i);
    }
  }
  const byteId = new Map();
  for (let i = 0; i < pieces.length; i++) if (types[i] === 6) byteId.set(parseInt(pieces[i][0].slice(3, -1), 16), i);

  function encode(text) {
    const normalized = (tokJson.add_dummy_prefix ? ' ' + String(text) : String(text)).replace(/ /g, '▁');
    const s = enc.encode(normalized);
    const n = s.length;
    const best = new Float64Array(n + 1).fill(-Infinity);
    const prev = new Array(n + 1).fill(null);
    best[0] = 0;
    for (let pos = 0; pos < n; pos++) {
      if (best[pos] === -Infinity) continue;
      const cands = byFirst.get(s[pos]);
      if (cands) {
        for (const i of cands) {
          const b = pieceBytes[i], L = b.length;
          if (pos + L > n) continue;
          let ok = true;
          for (let j = 0; j < L; j++) if (s[pos + j] !== b[j]) { ok = false; break; }
          if (!ok) continue;
          const sc = best[pos] + scores[i];
          if (sc > best[pos + L]) { best[pos + L] = sc; prev[pos + L] = [pos, i]; }
        }
      }
      let clen = 1;
      if (s[pos] >= 0xF0) clen = 4; else if (s[pos] >= 0xE0) clen = 3; else if (s[pos] >= 0xC0) clen = 2;
      if (pos + clen <= n) {
        const sc = best[pos] + minScore - 10.0;
        if (sc > best[pos + clen]) { best[pos + clen] = sc; prev[pos + clen] = [pos, -1]; }
      }
    }
    const ids = [];
    let pos = n;
    while (pos > 0) {
      const [p, i] = prev[pos];
      if (i === -1) {
        // Byte fallback: an uncovered span speaks as its
        // UTF-8 bytes, one byte piece each.
        const span = [];
        for (let k = p; k < pos; k++) span.push(byteId.get(s[k]));
        ids.push(...span.reverse());
      } else ids.push(i);
      pos = p;
    }
    return ids.reverse();
  }

  const dec = new TextDecoder('utf-8', { fatal: false });
  function decode(ids) {
    const bytes = [];
    for (const i of ids) {
      if (types[i] === 6) bytes.push(parseInt(pieces[i][0].slice(3, -1), 16));
      else if (types[i] === 1 || types[i] === 4) bytes.push(...pieceBytes[i]);
    }
    return dec.decode(new Uint8Array(bytes)).replace(/▁/g, ' ');
  }

  return { encode, decode };
}

const POCKET_TITLES = new Set(['Mr.', 'Mrs.', 'Ms.', 'Dr.', 'Prof.', 'Rev.', 'vs.', 'e.g.', 'i.e.',
  'M.', 'MM.', 'Sr.', 'Sra.', 'Srta.', 'Dra.', 'Sig.', 'Dott.', 'Dhr.', 'Mevr.',
  'sr.', 'sra.', 'srta.', 'dr.', 'dra.', 'prof.', 'sig.', 'dott.', 'dhr.', 'mevr.']);
const POCKET_DECIMAL_END = /\d[.,]\d+\W*$/;

function pocketMarkerTokens(tokenizer, marks) {
  const res = [];
  for (const mark of marks) {
    for (const closer of ['', ...POCKET_CLOSERS]) {
      const p = mark + closer;
      for (const t of tokenizer.encode(p)) if (tokenizer.decode([t]) === p) res.push(t);
    }
  }
  return res;
}

function pocketIsInner(tokens, idx, tokenizer) {
  const after = tokenizer.decode(tokens.slice(idx - 1, idx + 1));
  if (after.length >= 2 && /[\p{L}\p{N}]/u.test(after[1])) return true;
  const ws = Math.max(0, idx - 6);
  const words = tokenizer.decode(tokens.slice(ws, idx)).split(/\s+/).filter(Boolean);
  return !!words.length && POCKET_TITLES.has(words[words.length - 1]) && (words.length > 1 || ws === 0);
}

function pocketSkipClosers(tokens, idx, tokenizer) {
  const punct = tokenizer.decode(tokens.slice(idx - 1, idx));
  let start = idx;
  const stop = Math.min(tokens.length, idx + 8);
  for (let end = idx + 1; end <= stop; end++) {
    const window = tokenizer.decode(tokens.slice(idx - 1, end));
    const after = window.slice(punct.length);
    let l = 0;
    while (l < after.length && POCKET_CLOSERS.includes(after[l])) l++;
    const rest = after.slice(l);
    if (rest.startsWith(',') || rest.startsWith(';') || rest.startsWith(':')) return null;
    if (!after || [...after].some(c => !(POCKET_CLOSERS + '\ufffd').includes(c))) break;
    if (!after.includes('\ufffd')) start = end;
  }
  return start;
}

function pocketFindBoundaries(tokens, boundaryTokens, tokenizer, skipInner) {
  const bset = new Set(boundaryTokens);
  const indices = [0];
  let prevBoundary = false;
  for (let idx = 0; idx < tokens.length; idx++) {
    if (bset.has(tokens[idx])) { prevBoundary = true; continue; }
    if (prevBoundary) {
      if (skipInner && pocketIsInner(tokens, idx, tokenizer)) { prevBoundary = false; continue; }
      const start = pocketSkipClosers(tokens, idx, tokenizer);
      if (start !== null && start < tokens.length) indices.push(start);
    }
    prevBoundary = false;
  }
  indices.push(tokens.length);
  return indices;
}

function pocketSegments(tokens, boundaries, tokenizer) {
  const segs = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    segs.push([boundaries[i + 1] - boundaries[i], tokenizer.decode(tokens.slice(boundaries[i], boundaries[i + 1]))]);
  }
  return segs;
}

// Split a line into generation chunks of at most maxTokens
// tokens, on sentence boundaries (with the reference's
// comma fallback and decimal gluing). Returns the chunk
// strings; each is re-prepared by the caller before tokenizing.
export function splitPocketChunks(text, rules, tokenizer, maxTokens = 50) {
  const [prepared] = preparePocketText(text, rules);
  const trimmed = prepared.trim();
  const tokens = tokenizer.encode(trimmed);
  const eosTokens = pocketMarkerTokens(tokenizer, ['.', '!', '...', '?']);
  const bounds = pocketFindBoundaries(tokens, eosTokens, tokenizer, true);
  let segs = pocketSegments(tokens, bounds, tokenizer);
  const fbTokens = pocketMarkerTokens(tokenizer, [',', ';', ':']);
  const refined = [];
  for (const [n, t] of segs) {
    if (n <= maxTokens) { refined.push([n, t]); continue; }
    const sub = tokenizer.encode(t.trim());
    const sb = pocketFindBoundaries(sub, fbTokens, tokenizer, true);
    const ss = pocketSegments(sub, sb, tokenizer);
    if (ss.length > 1) refined.push(...ss); else refined.push([n, t]);
  }
  const glued = [];
  for (const [n, t] of refined) {
    const prevSeg = glued[glued.length - 1];
    if (prevSeg && POCKET_DECIMAL_END.test(prevSeg[1]) && (prevSeg[0] + n <= maxTokens || !POCKET_DECIMAL_END.test(t))) {
      glued[glued.length - 1] = [prevSeg[0] + n, prevSeg[1].replace(/\s+$/, '') + ' ' + t.trim()];
    } else glued.push([n, t]);
  }
  const chunks = [];
  let cur = '', curN = 0;
  for (const [n, s] of glued) {
    if (cur === '') { cur = s; curN = n; continue; }
    if (curN + n > maxTokens) { chunks.push(cur.trim()); cur = s; curN = n; }
    else { cur += ' ' + s; curN += n; }
  }
  if (cur !== '') chunks.push(cur.trim());
  return chunks;
}

// ---------- Engine (browser only; nothing runs at import time) ----------

let _audioCtx = null;
let _handedCtx = null;

// The playback context's owner is js/tts.js: it creates the
// context synchronously inside the Start tap (its module is
// statically loaded; this one is lazy) and hands it over
// here when this module loads. A handed context is adopted
// as-is — creating a second one in this module would reopen
// the race the hand-off closes: a context born outside the
// gesture stays suspended on iOS, and every cue scheduled
// into it plays in silence (v2.99.1).
export function setPocketAudioContext(ctx) {
  if (!ctx) return;
  _handedCtx = ctx;
  if (!_audioCtx) _audioCtx = ctx;
}

// Create (or resume) the shared AudioContext — the handed
// one when js/tts.js supplied it, a module-owned one only
// when nothing was handed over. Called synchronously from
// primePocket inside the Start tap so WebKit's gesture
// unlock covers the whole run; also called defensively at
// speak time.
export function primePocket() {
  try {
    if (!_audioCtx) _audioCtx = _handedCtx || null;
    if (!_audioCtx) {
      const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AC) return;
      _audioCtx = new AC();
    }
    if (_audioCtx.state === 'suspended') { _audioCtx.resume().catch(() => {}); }
  } catch { /* an unlock attempt, never a failure */ }
}

// Bounded wait for the playback context to actually reach
// 'running', at cue start: resume is re-issued and the state
// is polled for a short window before anything is scheduled.
// A cue scheduled into a suspended context never sounds —
// currentTime is frozen, the sources never play, no onended
// ever fires, and the cue settles on its backstop timer: the
// run advances and reveals lines in complete silence. If the
// context still has not flipped when the window closes, the
// cue proceeds anyway — the prime-time unlock in js/tts.js
// is the cure, this is the guard rail, and a wedged run
// helps no one. Resolves the final running-ness.
export async function awaitPocketCtxRunning(maxMs = 300) {
  const ctx = _audioCtx;
  if (!ctx) return false;
  if (ctx.state === 'running') return true;
  try { const p = ctx.resume(); if (p && typeof p.catch === 'function') p.catch(() => { /* polled below regardless */ }); } catch { /* polled below regardless */ }
  const deadline = Date.now() + Math.max(0, maxMs);
  while (ctx.state !== 'running' && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 20));
  }
  return ctx.state === 'running';
}

let _worker = null;
let _workerReady = null;
let _workerSeq = 0;
const _workerWaiters = new Map();
const _loadedLangs = new Map(); // lang code -> promise

// The pinned runtime bundle eagerly evaluates
// new URL('ort-wasm-simd-threaded.wasm', import.meta.url),
// which throws when import.meta.url is a blob URL. The
// default it computes is never used — the wasm bytes always
// arrive via env.wasm.wasmBinary — so after pin verification
// that one expression is rewritten to the canonical absolute
// URL. Any other bytes fail the pin and never reach here.
const ORT_URL_NEEDLE = 'new URL("ort-wasm-simd-threaded.wasm",import.meta.url)';
const ORT_URL_REWRITE = 'new URL("https://antgro.github.io/delaclaw-asr-assets/pocket/ort/ort-wasm-simd-threaded.wasm")';

async function ensurePocketWorker() {
  if (_workerReady) return _workerReady;
  const p = (async () => {
    if (typeof Float16Array === 'undefined') throw new Error('pocket-float16-unsupported');
    const [bundleBuf, wasmBuf] = await Promise.all([
      fetchPocketCached('ort/ort.bundle.min.mjs'),
      fetchPocketCached('ort/ort-wasm-simd-threaded.wasm'),
    ]);
    let bundleText = new TextDecoder().decode(bundleBuf);
    if (!bundleText.includes(ORT_URL_NEEDLE)) throw new Error('pocket-ort-patch-missing');
    bundleText = bundleText.replace(ORT_URL_NEEDLE, ORT_URL_REWRITE);
    const ortUrl = URL.createObjectURL(new Blob([bundleText], { type: 'text/javascript' }));
    const src = POCKET_WORKER_SRC.replace('__ORT_URL__', JSON.stringify(ortUrl));
    const worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })), { type: 'module' });
    _worker = worker;
    worker.onmessage = (e) => {
      const msg = e.data || {};
      if (msg.type === 'error' && _workerWaiters.has('ready')) {
        const w = _workerWaiters.get('ready');
        _workerWaiters.delete('ready');
        w.reject(new Error(msg.message || 'pocket-worker-error'));
        return;
      }
      if (msg.type === 'ready') {
        const w = _workerWaiters.get('ready');
        if (w) { _workerWaiters.delete('ready'); w.resolve(); }
        return;
      }
      if (msg.type === 'lang-ready' || msg.type === 'lang-error') {
        const w = _workerWaiters.get('lang:' + msg.lang);
        if (w) { _workerWaiters.delete('lang:' + msg.lang); msg.type === 'lang-ready' ? w.resolve() : w.reject(new Error(msg.message || 'pocket-lang-load-failed')); }
        return;
      }
      const cue = _current;
      if (!cue || msg.id !== cue.id) return;
      if (msg.type === 'frame') cue.onFrame(msg.pcm);
      else if (msg.type === 'done') cue.onGenerated();
      else if (msg.type === 'error') cue.fail(new Error(msg.message || 'pocket-generation-failed'));
    };
    worker.onerror = () => {
      const cue = _current;
      if (cue) cue.fail(new Error('pocket-worker-error'));
    };
    const ready = new Promise((resolve, reject) => _workerWaiters.set('ready', { resolve, reject }));
    worker.postMessage({ type: 'init', wasmBinary: wasmBuf }, [wasmBuf]);
    await ready;
    return worker;
  })();
  _workerReady = p;
  // A failed start (network, integrity, unsupported
  // platform) must not poison the engine for the session:
  // the next speak retries from scratch.
  p.catch(() => { if (_workerReady === p) _workerReady = null; });
  return p;
}

async function ensurePocketLang(lang) {
  const { code } = pocketLangFor(lang);
  if (_loadedLangs.has(code)) return _loadedLangs.get(code);
  const p = (async () => {
    const worker = await ensurePocketWorker();
    const paths = pocketLangFiles(code);
    const buffers = {};
    for (const path of paths) buffers[path] = await fetchPocketCached(path);
    const ready = new Promise((resolve, reject) => _workerWaiters.set('lang:' + code, { resolve, reject }));
    // The worker takes ownership of the buffers; Cache
    // Storage keeps its own copies for the next session.
    worker.postMessage({ type: 'load-lang', lang: code, buffers }, Object.values(buffers));
    await ready;
  })();
  _loadedLangs.set(code, p);
  p.catch(() => { if (_loadedLangs.get(code) === p) _loadedLangs.delete(code); });
  return p;
}

// One cue in flight, mirroring the native engine: a new
// speak supersedes it, cancel settles it, and every failure
// resolves it (after naming itself through onError) so the
// run can never wedge on this engine.
let _current = null;

export function cancelPocket() {
  const cue = _current;
  if (!cue) return;
  cue.cancelled = true;
  if (_worker) { try { _worker.postMessage({ type: 'cancel', id: cue.id }); } catch { /* the settle below is what matters */ } }
  cue.settle();
}

export function pocketIsSpeaking() { return !!_current; }

// Speak one line with the Pocket engine and resolve when its
// playback ends (or is cancelled, or fails — the failure is
// named through onError first, like the native engine).
// opts: { lang, roleKey, rate, onError } — the rate is the
// run's speed ladder value, handed over by js/tts.js; it
// re-times the decoded frames through the pitch-preserving
// stretcher above, never through playbackRate.
export function speakPocketLine(text, { lang, roleKey, rate, onError } = {}) {
  return new Promise(resolve => {
    if (_current) cancelPocket();
    primePocket();
    const cue = {
      id: ++_workerSeq,
      cancelled: false,
      settled: false,
      sources: [],
      nextTime: 0,
      frames: 0,
      factor: 1,
      stretcher: null,
      generated: false,
      endTimer: null,
      watchdog: null,
      settle: null,
      onFrame: null,
      onGenerated: null,
      fail: null,
    };
    _current = cue;
    const stopSources = () => {
      for (const s of cue.sources) { try { s.stop(); } catch { /* already ended */ } }
      cue.sources = [];
    };
    const finish = () => {
      if (cue.settled) return;
      cue.settled = true;
      stopSources();
      if (cue.watchdog) { clearTimeout(cue.watchdog); cue.watchdog = null; }
      if (cue.endTimer) { clearTimeout(cue.endTimer); cue.endTimer = null; }
      if (_current === cue) _current = null;
      resolve();
    };
    cue.settle = finish;
    cue.fail = (err) => {
      if (cue.settled) return;
      if (typeof onError === 'function') {
        try { onError((err && err.name && err.name !== 'Error') ? err.name : ((err && err.message) || 'pocket-error')); } catch { /* a diagnostic must never break the speak */ }
      }
      finish();
    };
    // Watchdog: generation + playback of a line is bounded by
    // a generous multiple of its reading time; a platform
    // that swallows an event can never wedge the run.
    const str = String(text == null ? '' : text);
    const r = rate > 0 ? rate : 1;
    cue.watchdog = setTimeout(() => {
      if (_worker) { try { _worker.postMessage({ type: 'cancel', id: cue.id }); } catch { /* settled below regardless */ } }
      cue.fail(new Error('pocket-watchdog'));
    }, Math.max(20000, Math.round((str.length / (13 * r)) * 1000 * 4) + 15000));

    // The run's speed re-times the decoded PCM through the
    // pitch-preserving stretcher (see the pure section above);
    // playbackRate keeps only the role spread. At rate 1
    // there is no stretcher and frames schedule as they are.
    cue.stretcher = r !== 1 ? createPcmStretcher(r, 24000) : null;

    const schedulePcm = (pcm) => {
      if (cue.settled || cue.cancelled || !pcm || !pcm.length) return;
      const ctx = _audioCtx;
      if (!ctx) { cue.fail(new Error('pocket-no-audiocontext')); return; }
      const buf = ctx.createBuffer(1, pcm.length, 24000);
      buf.getChannelData(0).set(pcm);
      const srcNode = ctx.createBufferSource();
      srcNode.buffer = buf;
      srcNode.playbackRate.value = cue.factor;
      srcNode.connect(ctx.destination);
      const startAt = Math.max(ctx.currentTime + 0.03, cue.nextTime);
      try { srcNode.start(startAt); } catch { cue.fail(new Error('pocket-playback-failed')); return; }
      cue.nextTime = startAt + buf.duration / srcNode.playbackRate.value;
      cue.frames++;
      cue.sources.push(srcNode);
      srcNode.onended = () => {
        cue.sources = cue.sources.filter(s => s !== srcNode);
        if (cue.generated && cue.sources.length === 0) finish();
      };
    };
    cue.onFrame = (pcm) => {
      if (cue.settled || cue.cancelled) return;
      schedulePcm(cue.stretcher ? cue.stretcher.push(pcm) : pcm);
    };
    cue.onGenerated = () => {
      // The stretcher's tail — the last fraction of the line,
      // still inside its overlap window — is scheduled before
      // the end-of-cue bookkeeping below reads the sources.
      if (cue.stretcher) schedulePcm(cue.stretcher.flush());
      cue.generated = true;
      if (cue.frames === 0) { finish(); return; }
      if (cue.sources.length === 0) { finish(); return; }
      // The last scheduled source's onended settles the cue;
      // this timer is its backstop (an ended event swallowed
      // by the platform must not wedge the run either).
      const ctx = _audioCtx;
      if (ctx) {
        const ms = Math.max(50, (cue.nextTime - ctx.currentTime) * 1000 + 250);
        cue.endTimer = setTimeout(() => { if (cue.generated && !cue.settled) finish(); }, ms);
      }
    };

    (async () => {
      try {
        const { voice, factor } = pocketRoleVoice(roleKey);
        cue.factor = factor;
        cue.voice = voice;
        await ensurePocketLang(lang);
        if (cue.settled || cue.cancelled) return;
        // Generation starts only once playback can actually
        // move (see awaitPocketCtxRunning): frames generated
        // now would schedule into a suspended context and
        // die silent on the end-of-cue timer.
        await awaitPocketCtxRunning();
        if (cue.settled || cue.cancelled) return;
        if (!_worker) throw new Error('pocket-worker-missing');
        _worker.postMessage({ type: 'speak', id: cue.id, text: str, lang: pocketLangFor(lang).code, voice });
      } catch (err) {
        cue.fail(err);
      }
    })();
  });
}

if (typeof window !== 'undefined') {
  window.DelaclawPocketTts = { speakPocketLine, cancelPocket, primePocket, setPocketAudioContext, awaitPocketCtxRunning, assignPocketRoles, pocketAssetsCached, downloadPocketAssets, pocketDownloadMb, pocketRoleAssignment, verifyPocketPin, pocketRuntimeCached };
}

// ---------- Worker ----------
// The whole synthesis pipeline lives in the worker: ORT
// sessions per language, the tokenizer + text preparation
// (the pure code above is NOT shared into the worker — the
// worker carries its own copy in this string, kept in step
// by the parity test in tests/tests.js), the KV-cache state
// machine, LSD sampling and the streaming Mimi decode.
// Frames are posted back as transferable Float32Arrays.

const POCKET_WORKER_SRC = `
import * as ort from __ORT_URL__;
ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'warning';

const GEN = { temperature: 0.3, eosThreshold: -4.0, maxTokens: 50, minFramesBeforeEos: 6,
              sampleRate: 24000, samplesPerFrame: 1920, latentDim: 32, layers: 6, heads: 16, cap: 400, headDim: 64 };
const TEXT_RULES = ${JSON.stringify(POCKET_TEXT_RULES)};
const LANG_FOLDER = { fr: 'french', en: 'english', es: 'spanish' };

function wEnsureTerminal(text, CLOSERS, TERMINAL, WEAK) {
  let core = text;
  while (core.length && (CLOSERS + ' ').includes(core[core.length - 1])) core = core.slice(0, -1);
  const closers = text.slice(core.length).trim();
  if (!core || TERMINAL.includes(core[core.length - 1])) return text;
  if (WEAK.includes(core[core.length - 1])) {
    let c2 = core;
    while (c2.length && (WEAK + ' ').includes(c2[c2.length - 1])) c2 = c2.slice(0, -1);
    let c3 = c2;
    while (c3.length && CLOSERS.includes(c3[c3.length - 1])) c3 = c3.slice(0, -1);
    const endsSentence = c3.length && TERMINAL.includes(c3[c3.length - 1]);
    return c2 + (endsSentence ? '' : '.') + closers;
  }
  return text + '.';
}

const W_OPENERS = "\\u0022'\\u201c\\u2018([\\u00ab";
const W_CLOSERS = "\\u0022'\\u201d\\u2019)]\\u00bb";
const W_TERMINAL = '.!?\\u2026';
const W_WEAK = ',;:\\u2013\\u2014';

function wPrepare(text, rules) {
  text = String(text == null ? '' : text).trim();
  const rc = rules.replace_characters || {};
  if (Object.keys(rc).length) {
    const parts = text.split(/(?<=\\.)(?=[,;:])/);
    text = parts.map(part => {
      let p = [...part].map(ch => (ch in rc ? rc[ch] : ch)).join('');
      p = p.replace(/([.!?\\u2026])\\s*[,;:]/g, '$1');
      return p;
    }).join('');
    text = text.split(/\\s+/).join(' ');
  }
  if (text === '') throw new Error('pocket-empty-text');
  text = text.replace(/[\\n\\r]/g, ' ').replace(/  /g, ' ');
  if (rules.remove_semicolons) text = text.replace(/;/g, ',');
  const nWords = text.split(/\\s+/).filter(Boolean).length;
  const guess = nWords <= 4 ? 3 : 1;
  if (rules.capitalize_first_letter) {
    let start = 0;
    while (start < text.length && W_OPENERS.includes(text[start])) start++;
    if (start < text.length && text[start] !== text[start].toUpperCase() && text[start] === text[start].toLowerCase()) {
      text = text.slice(0, start) + text[start].toUpperCase() + text.slice(start + 1);
    }
  }
  if (rules.append_terminal_punctuation) text = wEnsureTerminal(text, W_CLOSERS, W_TERMINAL, W_WEAK);
  if (rules.pad_with_spaces_for_short_inputs && text.split(/\\s+/).filter(Boolean).length < 5) {
    text = ' '.repeat(8) + text;
  }
  return [text, guess];
}

function wCreateTokenizer(tokJson) {
  const pieces = tokJson.pieces;
  const scores = pieces.map(p => Number(p[1]));
  const types = pieces.map(p => Number(p[2]));
  const enc = new TextEncoder();
  const pieceBytes = pieces.map(p => enc.encode(p[0]));
  let minScore = Infinity;
  for (let i = 0; i < pieces.length; i++) if (types[i] === 1 || types[i] === 4) minScore = Math.min(minScore, scores[i]);
  const byFirst = new Map();
  for (let i = 0; i < pieces.length; i++) {
    if ((types[i] === 1 || types[i] === 4) && pieceBytes[i].length) {
      const k = pieceBytes[i][0];
      if (!byFirst.has(k)) byFirst.set(k, []);
      byFirst.get(k).push(i);
    }
  }
  const byteId = new Map();
  for (let i = 0; i < pieces.length; i++) if (types[i] === 6) byteId.set(parseInt(pieces[i][0].slice(3, -1), 16), i);
  function wEncode(text) {
    const normalized = (tokJson.add_dummy_prefix ? ' ' + String(text) : String(text)).replace(/ /g, '▁');
    const s = enc.encode(normalized);
    const n = s.length;
    const best = new Float64Array(n + 1).fill(-Infinity);
    const prev = new Array(n + 1).fill(null);
    best[0] = 0;
    for (let pos = 0; pos < n; pos++) {
      if (best[pos] === -Infinity) continue;
      const cands = byFirst.get(s[pos]);
      if (cands) {
        for (const i of cands) {
          const b = pieceBytes[i], L = b.length;
          if (pos + L > n) continue;
          let ok = true;
          for (let j = 0; j < L; j++) if (s[pos + j] !== b[j]) { ok = false; break; }
          if (!ok) continue;
          const sc = best[pos] + scores[i];
          if (sc > best[pos + L]) { best[pos + L] = sc; prev[pos + L] = [pos, i]; }
        }
      }
      let clen = 1;
      if (s[pos] >= 0xF0) clen = 4; else if (s[pos] >= 0xE0) clen = 3; else if (s[pos] >= 0xC0) clen = 2;
      if (pos + clen <= n) {
        const sc = best[pos] + minScore - 10.0;
        if (sc > best[pos + clen]) { best[pos + clen] = sc; prev[pos + clen] = [pos, -1]; }
      }
    }
    const ids = [];
    let pos = n;
    while (pos > 0) {
      const pr = prev[pos];
      const p = pr[0], i = pr[1];
      if (i === -1) {
        const span = [];
        for (let k = p; k < pos; k++) span.push(byteId.get(s[k]));
        ids.push(...span.reverse());
      } else ids.push(i);
      pos = p;
    }
    return ids.reverse();
  }
  const dec = new TextDecoder('utf-8', { fatal: false });
  function wDecode(ids) {
    const bytes = [];
    for (const i of ids) {
      if (types[i] === 6) bytes.push(parseInt(pieces[i][0].slice(3, -1), 16));
      else if (types[i] === 1 || types[i] === 4) bytes.push(...pieceBytes[i]);
    }
    return dec.decode(new Uint8Array(bytes)).replace(/\\u2581/g, ' ');
  }
  return { encode: wEncode, decode: wDecode };
}

const W_TITLES = new Set(['Mr.', 'Mrs.', 'Ms.', 'Dr.', 'Prof.', 'Rev.', 'vs.', 'e.g.', 'i.e.',
  'M.', 'MM.', 'Sr.', 'Sra.', 'Srta.', 'Dra.', 'Sig.', 'Dott.', 'Dhr.', 'Mevr.',
  'sr.', 'sra.', 'srta.', 'dr.', 'dra.', 'prof.', 'sig.', 'dott.', 'dhr.', 'mevr.']);
const W_DECIMAL_END = /\\d[.,]\\d+\\W*$/;

function wMarkerTokens(tokenizer, marks) {
  const res = [];
  for (const mark of marks) {
    for (const closer of ['', ...W_CLOSERS]) {
      const p = mark + closer;
      for (const t of tokenizer.encode(p)) if (tokenizer.decode([t]) === p) res.push(t);
    }
  }
  return res;
}

function wIsInner(tokens, idx, tokenizer) {
  const after = tokenizer.decode(tokens.slice(idx - 1, idx + 1));
  if (after.length >= 2 && /[\\p{L}\\p{N}]/u.test(after[1])) return true;
  const ws = Math.max(0, idx - 6);
  const words = tokenizer.decode(tokens.slice(ws, idx)).split(/\\s+/).filter(Boolean);
  return !!words.length && W_TITLES.has(words[words.length - 1]) && (words.length > 1 || ws === 0);
}

function wSkipClosers(tokens, idx, tokenizer) {
  const punct = tokenizer.decode(tokens.slice(idx - 1, idx));
  let start = idx;
  const stop = Math.min(tokens.length, idx + 8);
  for (let end = idx + 1; end <= stop; end++) {
    const window = tokenizer.decode(tokens.slice(idx - 1, end));
    const after = window.slice(punct.length);
    let l = 0;
    while (l < after.length && W_CLOSERS.includes(after[l])) l++;
    const rest = after.slice(l);
    if (rest.startsWith(',') || rest.startsWith(';') || rest.startsWith(':')) return null;
    if (!after || [...after].some(c => !(W_CLOSERS + '\\ufffd').includes(c))) break;
    if (!after.includes('\\ufffd')) start = end;
  }
  return start;
}

function wFindBoundaries(tokens, boundaryTokens, tokenizer, skipInner) {
  const bset = new Set(boundaryTokens);
  const indices = [0];
  let prevBoundary = false;
  for (let idx = 0; idx < tokens.length; idx++) {
    if (bset.has(tokens[idx])) { prevBoundary = true; continue; }
    if (prevBoundary) {
      if (skipInner && wIsInner(tokens, idx, tokenizer)) { prevBoundary = false; continue; }
      const start = wSkipClosers(tokens, idx, tokenizer);
      if (start !== null && start < tokens.length) indices.push(start);
    }
    prevBoundary = false;
  }
  indices.push(tokens.length);
  return indices;
}

function wSegments(tokens, boundaries, tokenizer) {
  const segs = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    segs.push([boundaries[i + 1] - boundaries[i], tokenizer.decode(tokens.slice(boundaries[i], boundaries[i + 1]))]);
  }
  return segs;
}

function wSplitChunks(text, rules, tokenizer, maxTokens) {
  const prepared = wPrepare(text, rules)[0];
  const trimmed = prepared.trim();
  const tokens = tokenizer.encode(trimmed);
  const eosTokens = wMarkerTokens(tokenizer, ['.', '!', '...', '?']);
  const bounds = wFindBoundaries(tokens, eosTokens, tokenizer, true);
  const segs = wSegments(tokens, bounds, tokenizer);
  const fbTokens = wMarkerTokens(tokenizer, [',', ';', ':']);
  const refined = [];
  for (const pair of segs) {
    const n = pair[0], t = pair[1];
    if (n <= maxTokens) { refined.push([n, t]); continue; }
    const sub = tokenizer.encode(t.trim());
    const sb = wFindBoundaries(sub, fbTokens, tokenizer, true);
    const ss = wSegments(sub, sb, tokenizer);
    if (ss.length > 1) refined.push(...ss); else refined.push([n, t]);
  }
  const glued = [];
  for (const pair of refined) {
    const n = pair[0], t = pair[1];
    const prevSeg = glued[glued.length - 1];
    if (prevSeg && W_DECIMAL_END.test(prevSeg[1]) && (prevSeg[0] + n <= maxTokens || !W_DECIMAL_END.test(t))) {
      glued[glued.length - 1] = [prevSeg[0] + n, prevSeg[1].replace(/\\s+$/, '') + ' ' + t.trim()];
    } else glued.push([n, t]);
  }
  const chunks = [];
  let cur = '', curN = 0;
  for (const pair of glued) {
    const n = pair[0], s = pair[1];
    if (cur === '') { cur = s; curN = n; continue; }
    if (curN + n > maxTokens) { chunks.push(cur.trim()); cur = s; curN = n; }
    else { cur += ' ' + s; curN += n; }
  }
  if (cur !== '') chunks.push(cur.trim());
  return chunks;
}

// Gaussian noise (Box-Muller), std = sqrt(temperature).
function wNoise(std) {
  const out = new Float32Array(GEN.latentDim);
  for (let i = 0; i < GEN.latentDim; i += 2) {
    let u = 0;
    while (u === 0) u = Math.random();
    const v = Math.random();
    const r = Math.sqrt(-2 * Math.log(u)) * std;
    out[i] = r * Math.cos(2 * Math.PI * v);
    if (i + 1 < GEN.latentDim) out[i + 1] = r * Math.sin(2 * Math.PI * v);
  }
  return out;
}

// PKV1 voice prompt state -> per-layer KV caches.
function wParseVoice(buf) {
  const dv = new DataView(buf);
  const layers = dv.getUint32(4, true), rows = dv.getUint32(8, true);
  const heads = dv.getUint32(12, true), dim = dv.getUint32(16, true);
  const half = new Uint16Array(buf, 20);
  const perLayer = 2 * rows * heads * dim;
  const state = [];
  for (let li = 0; li < layers; li++) {
    // The file stores raw fp16 bit patterns; the caches are
    // written through Uint16 views so the bits land unchanged.
    const K = new Float16Array(heads * GEN.cap * dim);
    const V = new Float16Array(heads * GEN.cap * dim);
    const Ku = new Uint16Array(K.buffer), Vu = new Uint16Array(V.buffer);
    const block = half.subarray(li * perLayer, (li + 1) * perLayer);
    for (let h = 0; h < heads; h++) {
      for (let p = 0; p < rows; p++) {
        for (let d = 0; d < dim; d++) {
          Ku[(h * GEN.cap + p) * dim + d] = block[h * rows * dim + p * dim + d];
          Vu[(h * GEN.cap + p) * dim + d] = block[rows * heads * dim + h * rows * dim + p * dim + d];
        }
      }
    }
    state.push({ K, V, step: rows });
  }
  return state;
}

// PTS1 mimi starting state -> ort tensors in state order.
function wParseMimiInit(buf) {
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  const count = dv.getUint32(4, true);
  let off = 8;
  const tensors = [];
  for (let i = 0; i < count; i++) {
    const dt = u8[off], nd = u8[off + 1];
    off += 2;
    const dims = [];
    for (let j = 0; j < nd; j++) { dims.push(dv.getUint32(off, true)); off += 4; }
    const blen = dv.getUint32(off, true);
    off += 4;
    const numel = dims.reduce((a, b) => a * b, 1);
    let tensor;
    // Slice copies: a tensor's data is not necessarily
    // aligned in the file for a direct typed-array view.
    if (dt === 0) tensor = new ort.Tensor('float32', new Float32Array(buf.slice(off, off + blen)), dims);
    else if (dt === 1) tensor = new ort.Tensor('int64', new BigInt64Array(buf.slice(off, off + blen)), dims);
    else if (dt === 2) tensor = new ort.Tensor('bool', new Uint8Array(buf.slice(off, off + blen)), dims);
    else tensor = new ort.Tensor('float16', new Float16Array(buf.slice(off, off + blen)), dims);
    tensors.push(tensor);
    off += blen;
  }
  return tensors;
}

const langs = new Map(); // code -> { cond, main, flow, mimi, mimiInit, tokenizer, voices: Map }
let cancelId = 0;

async function wRunMain(L, state, seq, textEmb) {
  const feeds = {
    sequence: new ort.Tensor('float32', seq, [1, seq.length / GEN.latentDim, GEN.latentDim]),
    text_embeddings: new ort.Tensor('float32', textEmb, [1, textEmb.length / 1024, 1024]),
  };
  for (let li = 0; li < GEN.layers; li++) {
    feeds['state_' + (3 * li)] = new ort.Tensor('float16', state[li].K, [1, GEN.heads, GEN.cap, GEN.headDim]);
    feeds['state_' + (3 * li + 1)] = new ort.Tensor('float16', state[li].V, [1, GEN.heads, GEN.cap, GEN.headDim]);
    feeds['state_' + (3 * li + 2)] = new ort.Tensor('int64', BigInt64Array.from([BigInt(state[li].step)]), [1]);
  }
  const res = await L.main.run(feeds);
  for (let li = 0; li < GEN.layers; li++) {
    const nk = res['out_state_' + (3 * li)];
    const nv = res['out_state_' + (3 * li + 1)];
    const st = state[li];
    const newLen = nk.dims[2];
    if (newLen) {
      const kd = nk.data, vd = nv.data;
      for (let h = 0; h < GEN.heads; h++) {
        for (let p = 0; p < newLen; p++) {
          const srcBase = (h * newLen + p) * GEN.headDim;
          const dstBase = (h * GEN.cap + st.step + p) * GEN.headDim;
          for (let d = 0; d < GEN.headDim; d++) {
            st.K[dstBase + d] = kd[srcBase + d];
            st.V[dstBase + d] = vd[srcBase + d];
          }
        }
      }
    }
    st.step = Number(res['out_state_' + (3 * li + 2)].data[0]);
  }
  return [res.conditioning.data, Number(res.eos_logit.data[0])];
}

async function wGenerate(id, L, text, voiceName) {
  const rules = TEXT_RULES[L.code];
  const chunks = wSplitChunks(text, rules, L.tokenizer, GEN.maxTokens);
  const std = Math.sqrt(GEN.temperature);
  let totalFrames = 0;
  for (const chunk of chunks) {
    if (cancelId === id) return totalFrames;
    const prepared = wPrepare(chunk, rules);
    const framesAfterEos = prepared[1] + 2;
    const tokenIds = L.tokenizer.encode(prepared[0]);
    const state = wParseVoice(L.voices.get(voiceName));
    const emb = await L.cond.run({ token_ids: new ort.Tensor('int64', BigInt64Array.from(tokenIds.map(BigInt)), [1, tokenIds.length]) });
    await wRunMain(L, state, new Float32Array(0), emb.embeddings.data);
    const maxGen = Math.ceil((tokenIds.length / 3.0 + 2.0) * 12.5);
    let mimiState = wParseMimiInit(L.mimiInitBuf);
    let prev = new Float32Array(GEN.latentDim).fill(NaN);
    let eosStep = -1;
    let firstFrame = true;
    for (let step = 0; step < maxGen; step++) {
      if (cancelId === id) return totalFrames;
      const out = await wRunMain(L, state, prev, new Float32Array(0));
      const cond = out[0], eosLogit = out[1];
      if (eosLogit > GEN.eosThreshold && eosStep < 0 && step >= GEN.minFramesBeforeEos) eosStep = step;
      if (eosStep >= 0 && step >= eosStep + framesAfterEos) break;
      const noise = wNoise(std);
      const fd = await L.flow.run({
        c: new ort.Tensor('float32', Float32Array.from(cond), [1024]),
        s: new ort.Tensor('float32', new Float32Array([0]), [1, 1]),
        t: new ort.Tensor('float32', new Float32Array([1]), [1, 1]),
        x: new ort.Tensor('float32', noise, [1, GEN.latentDim]),
      });
      const latent = new Float32Array(GEN.latentDim);
      for (let d = 0; d < GEN.latentDim; d++) latent[d] = noise[d] + fd.flow_dir.data[d];
      const feeds = { latent: new ort.Tensor('float32', latent, [1, 1, GEN.latentDim]) };
      for (let i = 0; i < mimiState.length; i++) feeds['state_' + i] = mimiState[i];
      const mres = await L.mimi.run(feeds);
      const frame = Float32Array.from(mres.audio_frame.data);
      if (firstFrame) {
        for (let i = 0; i < 120; i++) frame[i] *= i / 119;
        firstFrame = false;
      }
      mimiState = [];
      for (let i = 0; i < 56; i++) mimiState.push(mres['out_state_' + i]);
      self.postMessage({ type: 'frame', id, pcm: frame }, [frame.buffer]);
      totalFrames++;
      prev = latent;
    }
  }
  return totalFrames;
}

self.onmessage = async (e) => {
  const msg = e.data || {};
  try {
    if (msg.type === 'init') {
      ort.env.wasm.wasmBinary = msg.wasmBinary;
      self.postMessage({ type: 'ready' });
      return;
    }
    if (msg.type === 'load-lang') {
      const folder = LANG_FOLDER[msg.lang];
      const B = msg.buffers;
      const opts = { executionProviders: ['wasm'] };
      const L = { code: msg.lang, voices: new Map() };
      L.cond = await ort.InferenceSession.create(new Uint8Array(B[folder + '/text_conditioner.onnx']), opts);
      L.main = await ort.InferenceSession.create(new Uint8Array(B[folder + '/flow_lm_main.onnx']), opts);
      L.flow = await ort.InferenceSession.create(new Uint8Array(B[folder + '/flow_lm_flow.onnx']), opts);
      L.mimi = await ort.InferenceSession.create(new Uint8Array(B[folder + '/mimi_decoder.onnx']), opts);
      L.mimiInitBuf = B[folder + '/mimi_init.bin'];
      L.tokenizer = wCreateTokenizer(JSON.parse(new TextDecoder().decode(B[folder + '/tokenizer.json'])));
      for (const key of Object.keys(B)) {
        if (key.includes('/voices/')) L.voices.set(key.split('/').pop().replace(/\\.bin$/, ''), B[key]);
      }
      langs.set(msg.lang, L);
      self.postMessage({ type: 'lang-ready', lang: msg.lang });
      return;
    }
    if (msg.type === 'cancel') { cancelId = msg.id; return; }
    if (msg.type === 'speak') {
      const L = langs.get(msg.lang);
      if (!L) throw new Error('pocket-lang-not-loaded');
      cancelId = 0;
      const frames = await wGenerate(msg.id, L, msg.text, msg.voice);
      if (cancelId !== msg.id) self.postMessage({ type: 'done', id: msg.id, frames });
      return;
    }
  } catch (err) {
    if (msg.type === 'load-lang') {
      self.postMessage({ type: 'lang-error', lang: msg.lang, message: String(err && err.message || err) });
    } else if (msg.type === 'speak') {
      self.postMessage({ type: 'error', id: msg.id, message: String(err && err.message || err), name: String(err && err.name || 'Error') });
    } else {
      self.postMessage({ type: 'error', id: msg.id || 0, message: String(err && err.message || err), name: String(err && err.name || 'Error') });
    }
  }
};
`;

// Exported for the suite's parity test: the worker's copies
// of the text functions must agree with this module's.
export { POCKET_WORKER_SRC };
