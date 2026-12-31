// ===================================================================
// ASR — on-device speech recognition for text revision ("Speak your
// line"), powered by tinyasr (https://github.com/dkaraush/tinyasr):
// quantized INT4 Zipformer models running as WebAssembly in a worker.
// Nothing is loaded at app boot: flashcards.js imports this module
// dynamically the first time the user taps Speak. The engine, the
// VAD/paragraph helpers and the French model pack are fetched from
// the project's GitHub Pages (CORS *) and kept in a dedicated Cache
// Storage cache — never in the service worker precache, and no audio
// ever leaves the device.
// ===================================================================

// ---- Pure scoring (imported by tests; no browser APIs below) ----

// One word, normalized for comparison: case, accents, ligatures,
// apostrophe variants and punctuation all ignored — speech cannot
// distinguish them, so the score must not either.
export function normalizeAsrWord(w) {
  return String(w).toLowerCase().replace(/\u0153/g, 'oe').replace(/\u00e6/g, 'ae')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2019\u2018]/g, "'").replace(/[.,;:!?\u2026\u00ab\u00bb"()\[\]\u2014\u2013-]/g, ' ').trim();
}

// Text -> [{ raw, n }] word tokens (raw as written, n normalized).
export function asrWordTokens(text) {
  return String(text).split(/\s+/).flatMap(tok =>
    normalizeAsrWord(tok).split(' ').filter(Boolean).map(n => ({ raw: tok, n })));
}

// Word-level Levenshtein alignment of the expected tokens (a) against
// the heard tokens (b): ops are ok / sub (a replaced by b) / del (a
// missing) / ins (b extra), in expected order with insertions placed
// where they were heard.
export function alignAsrWords(a, b) {
  const n = a.length, m = b.length;
  const D = Array.from({ length: n + 1 }, (_, i) => { const r = new Array(m + 1).fill(0); r[0] = i; return r; });
  for (let j = 0; j <= m; j++) D[0][j] = j;
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++)
    D[i][j] = Math.min(D[i - 1][j] + 1, D[i][j - 1] + 1, D[i - 1][j - 1] + (a[i - 1].n === b[j - 1].n ? 0 : 1));
  const ops = [];
  let i = n, j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && a[i - 1].n === b[j - 1].n) { ops.unshift({ t: 'ok', a: a[i - 1] }); i--; j--; }
    else if (i > 0 && j > 0 && D[i][j] === D[i - 1][j - 1] + 1) { ops.unshift({ t: 'sub', a: a[i - 1], b: b[j - 1] }); i--; j--; }
    else if (i > 0 && (j === 0 || D[i][j] === D[i - 1][j] + 1)) { ops.unshift({ t: 'del', a: a[i - 1] }); i--; }
    else { ops.unshift({ t: 'ins', b: b[j - 1] }); j--; }
  }
  return ops;
}

// Suggested rating for a word error rate, on the revision scale
// (1 Again / 2 Hard / 3 Good): a suggestion only — the user's own
// line marks and Submit still decide the recorded rating.
export function asrGradeForWer(wer) {
  return wer <= 5 ? 3 : wer <= 20 ? 2 : 1;
}

export function scoreAsrTranscript(expected, heard) {
  const A = asrWordTokens(expected), B = asrWordTokens(heard);
  const ops = alignAsrWords(A, B);
  const ok = ops.filter(o => o.t === 'ok').length;
  const sub = ops.filter(o => o.t === 'sub').length;
  const del = ops.filter(o => o.t === 'del').length;
  const ins = ops.filter(o => o.t === 'ins').length;
  const wer = A.length ? Math.round(100 * (sub + del + ins) / A.length) : 0;
  return { ops, ok, total: A.length, sub, del, ins, wer, grade: asrGradeForWer(wer) };
}

// ---- Engine (browser only; nothing here runs at import time) ----

const ASR_WEB = 'https://dkaraush.github.io/tinyasr/web/';
const ASR_MODELS = 'https://dkaraush.github.io/tinyasr/models/';
const ASR_MODEL_FILE = 'fr-de.tzf'; // French + German pack, language fixed to French
const ASR_LANG = 'fr';
export const ASR_MODEL_MB = 32.3; // gzipped download, shown in the first-use confirm
const ASR_CACHE_NAME = 'delaclaw-tinyasr-v1';

const THREADS_SRC = `// Each engine has its own memory and helpers: live recognition and language ID can run concurrently.
let MEM, H = 0, ctl, runTask;
const mem = () => new Uint8Array(MEM.buffer);
function str(p) { if (!p) return null; const m = mem(); let e = p; while (m[e]) e++; return new TextDecoder().decode(m.slice(p, e)); }
const SPIN = 2000;  // checks before sleeping (the next step usually comes within microseconds)
function parallel_for(n, task, ctx) {
  ctl[1] = n; ctl[4] = task; ctl[5] = ctx; Atomics.store(ctl, 2, 0); Atomics.store(ctl, 3, 0);
  Atomics.add(ctl, 0, 1); Atomics.notify(ctl, 0);
  for (;;) { const i = Atomics.add(ctl, 2, 1); if (i >= n) break; runTask(task, ctx, i); }
  // every helper reports once per step (all of them started before the first): ctx is not used after this returns
  for (let k = 0, done; (done = Atomics.load(ctl, 3)) < H; k++) if (k > SPIN) Atomics.wait(ctl, 3, done, 1);
}
async function instantiate(m, name) {
  const now = () => performance.now() / 1000;
  if (m.mt && m.threads > 1 && self.crossOriginIsolated && typeof SharedArrayBuffer === "function") {
    const helpers = [];
    let src, timeout;
    try {
      MEM = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true });
      ctl = new Int32Array(new SharedArrayBuffer(64));  // step, n, next task, helpers done, task, ctx
      const mod = new WebAssembly.Module(m.mt);
      const ex = new WebAssembly.Instance(mod, { env: { memory: MEM, now, parallel_for } }).exports;
      runTask = ex[name + "_web_task"];
      if (!runTask) throw new Error("not a threaded build");
      const STACK = 1 << 20, alloc = ex[name + "_alloc"];
      src = URL.createObjectURL(new Blob([m.helper], { type: "text/javascript" }));
      await new Promise((resolve, reject) => {
        let up = 0;
        timeout = setTimeout(() => reject(new Error("helper startup timed out")), 10000);
        for (let k = 1; k < m.threads; k++) {
          const w = new Worker(src);
          helpers.push(w);
          w.onerror = w.onmessageerror = e => { e.preventDefault(); reject(e); };
          w.onmessage = () => { if (++up === m.threads - 1) resolve(); };
          w.postMessage({ mod, name, memory: MEM, ctl, top: alloc(STACK) + STACK, tls: alloc(ex.__tls_size.value), spin: SPIN });
        }
      });
      H = helpers.length;
      for (const w of helpers) w.onerror = w.onmessageerror = w.onmessage = null;
      return ex;
    } catch (err) {
      helpers.forEach(w => w.terminate());
      runTask = null;
      console.warn(name + ": using one thread", err);
    } finally {
      clearTimeout(timeout);
      if (src) URL.revokeObjectURL(src);
    }
  }
  const ex = new WebAssembly.Instance(new WebAssembly.Module(m.wasm), { env: { now } }).exports;
  MEM = ex.memory;
  return ex;
}`;
const WORKER_SRC = `// Recognition worker: tinyasr (WebAssembly), one Models per downloaded model, one Session per recording. All the
// session logic (streaming pass, re-decodes, Silero VAD, end of turn) is in the library; this only moves bytes and JSON.
let x = null;
const models = {};  // file -> tinyasr_models pointer
const BEAM = 1;  // beam width of the full-context pass (0: the library's default, 4; 1: greedy): greedy, beam 4 is ~20% slower in wasm
let S = 0, M = 0;
function put(b) { const p = x.tinyasr_alloc(b.length); mem().set(b, p); return [p, b.length]; }
function cstr(s) { return put(new TextEncoder().encode(s + "\0")); }
function free([p, n]) { x.tinyasr_dealloc(p, n); }
function withPcm(a, f) {
  const p = x.tinyasr_alloc(a.length * 4);
  new Float32Array(MEM.buffer, p, a.length).set(a);
  try { return f(p); } finally { x.tinyasr_dealloc(p, a.length * 4); }
}
let vad = null, para = null;

function load(file, buf) {
  if (models[file]) return;
  const a = put(new Uint8Array(buf)), v = put(vad), err = x.tinyasr_alloc(256);
  const m = x.tinyasr_load(a[0], a[1], v[0], v[1], err, 256);
  free(a); free(v);
  const e = str(err); x.tinyasr_dealloc(err, 256);
  if (!m) throw new Error(e || "could not load " + file);
  if (para) {
    const pb = put(para), pe = x.tinyasr_alloc(256);
    x.tinyasr_set_para(m, pb[0], pb[1], pe, 256);
    free(pb); x.tinyasr_dealloc(pe, 256);
  }
  if (H) x.tinyasr_set_parallel_for(m, x.tinyasr_web_parallel_for(), 0, H + 1);
  models[file] = m;
}
// A session / file takes exactly one language (tinylid picks it, below); without one, or with several, the library
// returns NULL and says why
function create(make, lang) {
  const l = cstr(lang || ""), err = x.tinyasr_alloc(512);
  mem()[err] = 0;
  const p = make(l[0], err, 512), e = str(err);
  free(l); x.tinyasr_dealloc(err, 512);
  if (!p) throw new Error(e || "could not start recognition");
  return p;
}
const newSession = lang => create((l, err, n) => x.tinyasr_session_new(M, l, x.tinyasr_clock(), BEAM, 0, err, n), lang);
function stop() {
  if (!S) return;
  postMessage({ type: "events", ev: JSON.parse(str(x.tinyasr_session_finish(S))) });
  x.tinyasr_session_free(S); S = 0;
}

onmessage = async ev => {
  const m = ev.data;
  try {
    if (m.type === "init") {
      vad = new Uint8Array(m.vad);
      para = m.para ? new Uint8Array(m.para) : null;
      x = await instantiate(m, "tinyasr");
      postMessage({ type: "ready", threads: H + 1 });
    } else if (m.type === "model") {
      const t = performance.now();
      load(m.file, m.buf);
      postMessage({ type: "loaded", file: m.file, ms: performance.now() - t });
    } else if (m.type === "start") {
      stop();
      M = models[m.file];
      S = newSession(m.lang);
    } else if (m.type === "replay") {
      // auto-detect switched the language: the old session is dropped (no events), a new one hears the recording so far
      if (S) { x.tinyasr_session_free(S); S = 0; }
      M = models[m.file];
      S = newSession(m.lang);
      const ev = [];
      for (const c of m.chunks) ev.push(...JSON.parse(str(withPcm(c, p => x.tinyasr_session_push(S, p, c.length)))));
      postMessage({ type: "events", reset: true, ev });
      if (m.finish) stop();
    } else if (m.type === "audio") {
      if (S) postMessage({ type: "events", ev: JSON.parse(str(withPcm(m.x, p => x.tinyasr_session_push(S, p, m.x.length)))) });
    } else if (m.type === "stop") {
      stop(); postMessage({ type: "stopped" });
    } else if (m.type === "file") {
      stop();
      const t = performance.now();
      const totalSec = m.x.length / 16000;
      const f = create((l, err, n) => x.tinyasr_file_new(models[m.file], l, BEAM, err, n), m.lang);
      const drain = () => {
        for (let r; (r = x.tinyasr_file_next(f));) {
          postMessage({ type: "events", ev: [{ type: "commit", words: JSON.parse(str(r)) }] });
          postMessage({ type: "progress", done: totalSec > 0 ? Math.min(1, x.tinyasr_file_position(f) / totalSec) : 1, lang: str(x.tinyasr_file_lang(f)) });
        }
      };
      for (let off = 0; off < m.x.length; off += 80000) {
        const ch = m.x.subarray(off, Math.min(off + 80000, m.x.length));
        withPcm(ch, p => x.tinyasr_file_push(f, p, ch.length));
        drain();
      }
      x.tinyasr_file_finish(f);
      drain();
      const lang = str(x.tinyasr_file_lang(f));
      x.tinyasr_file_free(f);
      postMessage({ type: "filedone", rtf: (performance.now() - t) / 1000 / totalSec, lang });
    }
  } catch (err) { postMessage({ type: "error", text: String(err && err.stack || err) }); }
};`;
const HELPER_SRC = `// A helper thread of either engine: the same module on the shared memory, its own stack and thread-local
// storage; runs its share of every parallel step (see parallel_for there)
onmessage = ev => {
  const w = ev.data;
  const e = new WebAssembly.Instance(w.mod, { env: { memory: w.memory, now: () => performance.now() / 1000, parallel_for: () => { throw new Error("nested parallel step"); } } }).exports;
  e.__stack_pointer.value = w.top; e.__wasm_init_tls(w.tls);
  postMessage("up");
  const ctl = w.ctl, runTask = e[w.name + "_web_task"]; let seen = 0;
  for (;;) {
    for (let k = 0; Atomics.load(ctl, 0) === seen; k++) if (k > w.spin) Atomics.wait(ctl, 0, seen);
    seen = Atomics.load(ctl, 0);
    const n = ctl[1], task = ctl[4], ctx = ctl[5];
    for (;;) { const i = Atomics.add(ctl, 2, 1); if (i >= n) break; runTask(task, ctx, i); }
    Atomics.add(ctl, 3, 1); Atomics.notify(ctl, 3);
  }
};`;

let enginePromise = null;
let asrWorker = null;
let readyWaiter = null;
let loadedWaiter = null;
let fileJob = null;

async function openAsrCache() {
  try { return await caches.open(ASR_CACHE_NAME); } catch { return null; }
}

// True when the engine + model already sit in Cache Storage, so the
// first-use download confirm can be skipped.
export async function asrAssetsCached() {
  const cache = await openAsrCache();
  if (!cache) return false;
  const has = async url => !!(await cache.match(url));
  return (await has(ASR_MODELS + ASR_MODEL_FILE + '.gz') || await has(ASR_MODELS + ASR_MODEL_FILE))
    && (await has(ASR_WEB + 'tinyasr-relaxed.wasm') || await has(ASR_WEB + 'tinyasr.wasm'))
    && (await has(ASR_MODELS + 'silero_vad.onnx.gz') || await has(ASR_MODELS + 'silero_vad.onnx'));
}

async function fetchCached(url, onProgress) {
  const cache = await openAsrCache();
  if (cache) {
    const hit = await cache.match(url);
    if (hit) return hit.arrayBuffer();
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
  if (cache) {
    try { await cache.put(url, new Response(buf.slice(0))); } catch { /* cache full/blocked: the bytes are in hand anyway */ }
  }
  return buf;
}

async function gunzip(buf) {
  const b = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  if (b[0] !== 0x1f || b[1] !== 0x8b) return buf;
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

// A model-side file (name.gz preferred, plain name as fallback), as in
// the tinyasr demo.
async function fetchAsrFile(base, name, onProgress) {
  try { return await gunzip(await fetchCached(base + name + '.gz', onProgress)); }
  catch { return await gunzip(await fetchCached(base + name, onProgress)); }
}

// The relaxed-SIMD build where the browser supports it, else the plain
// one (same results, slower), as in the demo.
async function pickAsrWasm(name) {
  try {
    const b = await fetchCached(ASR_WEB + name + '-relaxed.wasm');
    if (b && WebAssembly.validate(b)) return b;
  } catch { /* fall through to the plain build */ }
  return fetchCached(ASR_WEB + name + '.wasm');
}

function onAsrWorkerMessage(ev) {
  const m = ev.data;
  if (m.type === 'ready') { readyWaiter && readyWaiter.resolve(); readyWaiter = null; }
  else if (m.type === 'loaded') { loadedWaiter && loadedWaiter.resolve(); loadedWaiter = null; }
  else if (m.type === 'error') {
    const err = new Error(m.text || 'tinyasr worker error');
    if (readyWaiter) { readyWaiter.reject(err); readyWaiter = null; }
    if (loadedWaiter) { loadedWaiter.reject(err); loadedWaiter = null; }
    if (fileJob) { fileJob.reject(err); fileJob = null; }
  } else if (fileJob) {
    if (m.type === 'events') {
      for (const e of m.ev) {
        if (e.type === 'commit') fileJob.words.push(...e.words);
        else if (e.type === 'replace') fileJob.words.splice(0, fileJob.words.length, ...e.words);
      }
    } else if (m.type === 'progress') {
      fileJob.onProgress && fileJob.onProgress(m.done);
    } else if (m.type === 'filedone') {
      const job = fileJob; fileJob = null;
      job.resolve(job.words.map((w, i) => (i && !w.join ? ' ' : '') + w.text).join('').trim());
    }
  }
}

// Load the engine and the French model once; later calls reuse the
// running worker. onProgress(downloadedBytes, totalBytes) reports the
// model download only (the small files are not worth a progress bar).
export function ensureAsrEngine(onProgress) {
  if (enginePromise) return enginePromise;
  enginePromise = (async () => {
    const [wasm, vad, para] = await Promise.all([
      pickAsrWasm('tinyasr'),
      fetchAsrFile(ASR_MODELS, 'silero_vad.onnx'),
      fetchAsrFile(ASR_MODELS, 'tinypar.tpar').catch(() => null),
    ]);
    const src = URL.createObjectURL(new Blob([THREADS_SRC, WORKER_SRC], { type: 'text/javascript' }));
    asrWorker = new Worker(src);
    asrWorker.onmessage = onAsrWorkerMessage;
    const ready = new Promise((resolve, reject) => { readyWaiter = { resolve, reject }; });
    // Single-threaded on purpose: the multi-threaded build needs
    // cross-origin isolation, whose COOP/COEP headers would endanger
    // the Google Identity / Drive flows. Short lines transcribe
    // several times faster than real time on one thread.
    asrWorker.postMessage(
      { type: 'init', wasm, vad, para, mt: null, threads: 1, helper: HELPER_SRC },
      [wasm, vad].concat(para ? [para] : []));
    await ready;
    const buf = await fetchAsrFile(ASR_MODELS, ASR_MODEL_FILE, onProgress);
    const loaded = new Promise((resolve, reject) => { loadedWaiter = { resolve, reject }; });
    asrWorker.postMessage({ type: 'model', file: ASR_MODEL_FILE, buf }, [buf]);
    await loaded;
  })().catch(e => { enginePromise = null; throw e; });
  return enginePromise;
}

// Transcribe 16 kHz mono samples through the worker's file path (the
// full-context second pass — the accurate one). Resolves with the
// transcript text.
export async function transcribeAsrSamples(samples) {
  if (!asrWorker) throw new Error('tinyasr engine is not ready');
  if (fileJob) throw new Error('tinyasr is already transcribing');
  return new Promise((resolve, reject) => {
    fileJob = { words: [], resolve, reject, onProgress: null };
    const x = samples instanceof Float32Array ? samples : Float32Array.from(samples);
    try { asrWorker.postMessage({ type: 'file', file: ASR_MODEL_FILE, x, lang: ASR_LANG }, [x.buffer]); }
    catch (e) { fileJob = null; reject(e); }
  });
}

// ---- Microphone ----
// The mic at the device's own rate (a 16 kHz AudioContext on a 48 kHz
// input gives silence on some setups), resampled to 16 kHz in the
// worklet — the tinyasr demo's recorder, raw audio first (the model
// was trained on it), processed audio as fallback.
let recState = null;

export function asrIsRecording() { return !!recState; }

export async function startAsrRecording() {
  if (recState) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('microphone unavailable');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  } catch {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  }
  const ctx = new AudioContext();
  // The processor is a same-origin file: script-src 'self' refuses
  // blob: worklet modules, and the CSP is not widened for this.
  await ctx.audioWorklet.addModule(new URL('./asr-worklet.js', import.meta.url).href);
  const chunks = [];
  const srcNode = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'p');
  node.port.onmessage = ev => chunks.push(ev.data);
  srcNode.connect(node);
  if (ctx.state === 'suspended') await ctx.resume();
  recState = { stream, ctx, chunks };
}

function closeAsrMic() {
  if (!recState) return;
  recState.stream.getTracks().forEach(tr => tr.stop());
  recState.ctx.close();
}

export function cancelAsrRecording() {
  closeAsrMic();
  recState = null;
}

// Stop the recording and transcribe what was said.
export async function stopAsrRecording() {
  if (!recState) return '';
  const { chunks } = recState;
  closeAsrMic();
  recState = null;
  const n = chunks.reduce((a, c) => a + c.length, 0);
  const all = new Float32Array(n);
  let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.length; }
  return transcribeAsrSamples(all);
}

if (typeof window !== 'undefined') {
  window.DelaclawAsr = { ensureAsrEngine, asrAssetsCached, transcribeAsrSamples, startAsrRecording, stopAsrRecording, cancelAsrRecording, asrIsRecording, scoreAsrTranscript, ASR_MODEL_MB };
}
