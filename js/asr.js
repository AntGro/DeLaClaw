// ===================================================================
// ASR — on-device speech recognition for text revision ("Speak your
// line"), powered by tinyasr (https://github.com/dkaraush/tinyasr):
// quantized INT4 Zipformer models running as WebAssembly in a worker.
// Nothing is loaded at app boot: flashcards.js imports this module
// dynamically the first time the user taps Speak. The engine, the
// VAD/paragraph helpers and the model packs are fetched from
// DeLaClaw's own asset host (antgro.github.io/delaclaw-asr-assets —
// a verbatim copy of the upstream files) and kept in a
// dedicated Cache Storage cache — never in the service worker
// precache, and no audio ever leaves the device. Every fetched file
// is verified against a pinned SHA-256 before use (see ASR_PINS
// below): changed bytes fail the load closed instead of running.
// The dictation language is the text's own language — French,
// English or Spanish. While a recording runs, its audio also feeds
// a streaming session whose live partial transcripts drive the
// end-of-line auto-stop (asrAutoStopCheck); the score itself always
// comes from the file decode of the buffered audio.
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

// Text -> [{ raw, d, head, n }] word tokens. `n` is the normalized
// sub-word the scoring aligns on; `raw` is the whole written word
// the sub-word came from; `d` is this sub-word's display fragment
// and `head` says whether it opens its written word. One written
// word can yield several sub-words (normalizeAsrWord turns hyphens
// and punctuation into spaces: "belle-mère" is two), and the
// fragments partition the written word — each carries the
// separators that follow it, leading punctuation rides on the
// first — so joining fragments (glued inside a word, spaced
// between words; see asrDisplayText) renders every written word
// exactly once, as written. Display must be built from `d`/`head`,
// never from `raw`: printing `raw` once per sub-word doubles every
// hyphenated compound.
export function asrWordTokens(text) {
  return String(text).split(/\s+/).filter(Boolean).flatMap(tok => {
    const subs = normalizeAsrWord(tok).split(' ').filter(Boolean);
    let frags = asrWordFragments(tok);
    // The fragment split mirrors the normalization split; should
    // they ever disagree (a piece that normalizes away), fall back
    // to the whole word on the first sub-word and nothing on the
    // rest, so the word still displays exactly once.
    if (frags.length !== subs.length) frags = subs.map((_, i) => (i === 0 ? tok : ''));
    return subs.map((n, i) => ({ raw: tok, d: frags[i], head: i === 0, n }));
  });
}

// The display fragments of one written word (see asrWordTokens):
// maximal runs of non-separator characters, each closed by the
// separator run that follows it; a leading separator run opens the
// first fragment and a trailing one closes the last, so the
// fragments concatenate back to the word exactly. The separator
// set is normalizeAsrWord's punctuation class.
function asrWordFragments(tok) {
  const frags = [];
  let lead = '', cur = null;
  for (const m of tok.matchAll(/[^.,;:!?…«»"()\[\]—–-]+|[.,;:!?…«»"()\[\]—–-]+/g)) {
    const s = m[0];
    if (/^[.,;:!?…«»"()\[\]—–-]/.test(s)) {
      if (cur !== null) { frags.push(cur + s); cur = null; }
      else lead += s;
    } else {
      cur = (cur === null ? lead : '') + s;
      lead = '';
    }
  }
  if (cur !== null) frags.push(cur);
  else if (lead && frags.length) frags[frags.length - 1] += lead;
  return frags;
}

// The display text of a token span, exactly as written: fragments
// glue inside a written word and join with one space between
// written words. Tokens without fragments (foreign fixtures) fall
// back to their raw, space-joined as before.
export function asrDisplayText(tokens) {
  return tokens.map((tok, i) => (i && tok.head !== false ? ' ' : '') + (tok.d !== undefined ? tok.d : tok.raw)).join('');
}

// ---- Number equivalence ----
// A recognizer freely chooses digits or number words ("20" vs
// "vingt"), and languages write compound numbers differently —
// hyphenated, spaced, or as one word. Both token streams are
// canonicalized before alignment: every maximal number phrase (digits
// or number words in French, English, Spanish, German, Italian or
// Portuguese) collapses to a single token whose normalized form is
// the number itself. Non-number words pass through untouched.
const ASR_NUM_SMALL = {
  zero: 0, cero: 0, null: 0,
  un: 1, une: 1, uno: 1, una: 1, um: 1, uma: 1, one: 1, ein: 1, eins: 1, eine: 1,
  deux: 2, two: 2, dos: 2, duas: 2, dois: 2, due: 2, zwei: 2,
  trois: 3, three: 3, tres: 3, tre: 3, drei: 3,
  quatre: 4, four: 4, cuatro: 4, quatro: 4, quattro: 4, vier: 4,
  cinq: 5, five: 5, cinco: 5, funf: 5, cinque: 5,
  six: 6, seis: 6, sechs: 6, sei: 6,
  sept: 7, seven: 7, siete: 7, sete: 7, sieben: 7, sette: 7,
  huit: 8, eight: 8, ocho: 8, oito: 8, acht: 8, otto: 8,
  neuf: 9, nine: 9, nueve: 9, nove: 9, neun: 9,
  dix: 10, ten: 10, diez: 10, dez: 10, zehn: 10, dieci: 10,
  onze: 11, eleven: 11, once: 11, elf: 11,
  douze: 12, twelve: 12, doce: 12, zwolf: 12, dodici: 12,
  treize: 13, thirteen: 13, trece: 13, treze: 13, dreizehn: 13, tredici: 13,
  quatorze: 14, fourteen: 14, catorce: 14, catorze: 14, vierzehn: 14, quattordici: 14,
  quinze: 15, fifteen: 15, quince: 15, funfzehn: 15, quindici: 15,
  seize: 16, sixteen: 16, dieciseis: 16, dezasseis: 16, dezesseis: 16, sechzehn: 16, sedici: 16,
  diecisiete: 17, dezassete: 17, dezessete: 17, siebzehn: 17, diciassette: 17,
  dieciocho: 18, dezoito: 18, achtzehn: 18, diciotto: 18,
  diecinueve: 19, dezanove: 19, dezenove: 19, neunzehn: 19, diciannove: 19,
  veintiuno: 21, veintiun: 21, veintiuna: 21, veintidos: 22, veintitres: 23,
  veinticuatro: 24, veinticinco: 25, veintiseis: 26, veintisiete: 27,
  veintiocho: 28, veintinueve: 29,
  ventuno: 21, ventidue: 22, ventitre: 23, ventiquattro: 24, venticinque: 25,
  ventisei: 26, ventisette: 27, ventotto: 28, ventinove: 29,
  trentuno: 31, trentotto: 38,
  // Precomputed hundreds (Spanish / Portuguese gendered forms are
  // single words with a fixed value, unlike the generic hundred word).
  doscientos: 200, doscientas: 200, trescientos: 300, trescientas: 300,
  cuatrocientos: 400, cuatrocientas: 400, quinientos: 500, quinientas: 500,
  seiscientos: 600, seiscientas: 600, setecientos: 700, setecientas: 700,
  ochocientos: 800, ochocientas: 800, novecientos: 900, novecientas: 900,
  duzentos: 200, duzentas: 200, trezentos: 300, trezentas: 300,
  quatrocentos: 400, quatrocentas: 400, quinhentos: 500, quinhentas: 500,
  seiscentos: 600, seiscentas: 600, setecentos: 700, setecentas: 700,
  oitocentos: 800, oitocentas: 800, novecentos: 900, novecentas: 900,
};
const ASR_NUM_TENS = {
  vingt: 20, vingts: 20, twenty: 20, veinte: 20, vinte: 20, zwanzig: 20, venti: 20,
  trente: 30, thirty: 30, treinta: 30, trinta: 30, dreissig: 30, 'dreißig': 30, trenta: 30,
  quarante: 40, forty: 40, cuarenta: 40, quarenta: 40, vierzig: 40, quaranta: 40,
  cinquante: 50, fifty: 50, cincuenta: 50, cinquenta: 50, funfzig: 50, cinquanta: 50,
  soixante: 60, sixty: 60, sesenta: 60, sessenta: 60, sechzig: 60, sessanta: 60,
  septante: 70, seventy: 70, setenta: 70, siebzig: 70, settanta: 70,
  huitante: 80, eighty: 80, ochenta: 80, oitenta: 80, achtzig: 80, ottanta: 80,
  nonante: 90, ninety: 90, noventa: 90, neunzig: 90, novanta: 90,
};
const ASR_NUM_HUNDRED = new Set(['hundred', 'cent', 'cents', 'hundert', 'cento', 'cem', 'cien', 'ciento']);
const ASR_NUM_THOUSAND = new Set(['thousand', 'mille', 'mil', 'tausend', 'mila']);
const ASR_NUM_CONNECTORS = new Set(['et', 'y', 'e', 'und', 'and']);
const ASR_DE_UNITS = { ein: 1, eins: 1, zwei: 2, drei: 3, vier: 4, funf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10 };
const ASR_IT_UNITS = { uno: 1, due: 2, tre: 3, quattro: 4, cinque: 5, sei: 6, sette: 7, otto: 8, nove: 9, dieci: 10 };

// Classify one normalized token as a number component, or null.
// German compounds are single tokens (einundzwanzig, zweihundert,
// dreitausend), as are Italian thousand compounds (duemila).
function classifyAsrNumberWord(w) {
  if (w in ASR_NUM_SMALL) return { type: 'add', v: ASR_NUM_SMALL[w] };
  if (w in ASR_NUM_TENS) return { type: 'add', v: ASR_NUM_TENS[w] };
  if (ASR_NUM_HUNDRED.has(w)) return { type: 'hundred' };
  if (ASR_NUM_THOUSAND.has(w)) return { type: 'thousand' };
  let m = w.match(/^([a-z]+)und([a-z]+)$/);
  if (m && m[1] in ASR_DE_UNITS && m[2] in ASR_NUM_TENS) return { type: 'add', v: ASR_DE_UNITS[m[1]] + ASR_NUM_TENS[m[2]] };
  m = w.match(/^([a-z]+)(hundert|tausend)$/);
  if (m && m[1] in ASR_DE_UNITS) return { type: m[2] === 'hundert' ? 'scaled100' : 'scaled1000', v: ASR_DE_UNITS[m[1]] };
  m = w.match(/^([a-z]+)mila$/);
  if (m && m[1] in ASR_IT_UNITS) return { type: 'scaled1000', v: ASR_IT_UNITS[m[1]] };
  return null;
}

// Parse the number phrase starting at tokens[i]; returns
// { value, len } (len in tokens, connectors included) or null.
function parseAsrNumber(tokens, i) {
  let total = 0, current = 0, j = i, saw = false, prevQuatre = false;
  while (j < tokens.length) {
    const w = tokens[j].n;
    if (/^\d+$/.test(w)) {
      if (saw) break;
      return { value: parseInt(w, 10), len: 1 };
    }
    const c = classifyAsrNumberWord(w);
    if (!c) {
      // A connector belongs to the phrase only when a number follows it.
      if (saw && ASR_NUM_CONNECTORS.has(w) && j + 1 < tokens.length && classifyAsrNumberWord(tokens[j + 1].n)) { j++; continue; }
      break;
    }
    if (c.type === 'add') {
      // French quatre-vingt(s): 4 x 20, not 4 + 20.
      if ((w === 'vingt' || w === 'vingts') && prevQuatre && current === 4) current = 80;
      else current += c.v;
      prevQuatre = w === 'quatre';
    } else if (c.type === 'hundred') { current = (current || 1) * 100; prevQuatre = false; }
    else if (c.type === 'thousand') { total += (current || 1) * 1000; current = 0; prevQuatre = false; }
    else if (c.type === 'scaled100') { current += c.v * 100; prevQuatre = false; }
    else if (c.type === 'scaled1000') { total += c.v * 1000; prevQuatre = false; }
    saw = true; j++;
  }
  return saw ? { value: total + current, len: j - i } : null;
}

// Collapse every number phrase in a token stream to one token whose
// normalized form is the number itself, so digits and number words
// (in any supported language) align as equal.
export function mergeAsrNumbers(tokens) {
  const out = [];
  let i = 0;
  while (i < tokens.length) {
    if (/^\d+$/.test(tokens[i].n) || classifyAsrNumberWord(tokens[i].n)) {
      const p = parseAsrNumber(tokens, i);
      if (p) {
        // The merged token displays as the whole phrase as written
        // (fragments rejoined, so "quatre-vingt-dix" stays one
        // hyphenated word), never as its sub-words' raws joined.
        const span = tokens.slice(i, i + p.len);
        const disp = asrDisplayText(span);
        out.push({ raw: disp, d: disp, head: span[0].head, n: String(p.value) });
        i += p.len;
        continue;
      }
    }
    out.push(tokens[i]); i++;
  }
  return out;
}

// ---- Currency equivalence ----
// A price is often written twice — the word and the symbol ("Cent
// euros €") — but spoken once, so an unpronounced symbol must not
// score as a deletion. Both token streams canonicalize currency
// the same way: the currency words (French, English, Spanish) and
// the symbols map to one canonical token per currency — the symbol
// itself — with singular and plural collapsed together, so "un
// euro" and "1 €" are the same unit, as are "cent euros" and
// "100 €" (the number pass runs first). An adjacent word+symbol
// pair in one currency is a double-write of that single spoken
// unit: it collapses to the word's token and the symbol-derived
// token is dropped. A repeated word stays two tokens — only a
// word+symbol pair collapses, never word+word — so provenance
// rides on the canonical token as `sym` (true when the token came
// from the written symbol rather than the word).
const ASR_CURRENCY_SYMBOLS = new Set(['€', '$', '£', '¥']);
const ASR_CURRENCY_WORDS = {
  euro: '€', euros: '€',
  dollar: '$', dollars: '$', dolar: '$', dolares: '$',
  livre: '£', livres: '£', pound: '£', pounds: '£', libra: '£', libras: '£',
  yen: '¥', yenes: '¥',
};

// How one token classifies as currency — { cur, sym }: the
// canonical symbol, and whether the token came from the written
// symbol — or null when it is not a currency token.
function classifyAsrCurrency(tok) {
  if (ASR_CURRENCY_SYMBOLS.has(tok.n)) return { cur: tok.n, sym: true };
  const cur = ASR_CURRENCY_WORDS[tok.n];
  return cur ? { cur, sym: false } : null;
}

// A currency symbol glued to its amount in one written word
// ("100€", "€100", "$5", "euros€") is several spoken units in one
// token; split it so the parts canonicalize like their spaced
// forms. The fragments split at the symbol character, so the
// parts still partition the written word. Symbol-first glue is
// emitted in spoken order — amount, then currency — exactly like
// "100 €"; the pair's rendered form follows that order too
// ("€100" displays glued as "100€"), the one place the diff does
// not reproduce the written order, accepted because the spoken
// unit is the same.
function splitAsrGluedCurrency(tok) {
  const d = tok.d !== undefined ? tok.d : tok.raw;
  let m = tok.n.match(/^(\d+)([€$£¥])$/);
  if (m) {
    const at = d.indexOf(m[2]);
    if (at < 0) return [tok];
    return [
      { raw: tok.raw, d: d.slice(0, at), head: tok.head, n: m[1] },
      { raw: tok.raw, d: d.slice(at), head: false, n: m[2] },
    ];
  }
  m = tok.n.match(/^([€$£¥])(\d+)$/);
  if (m) {
    return [
      { raw: tok.raw, d: d.replace(m[1], ''), head: tok.head, n: m[2] },
      { raw: tok.raw, d: m[1], head: false, n: m[1] },
    ];
  }
  m = tok.n.match(/^([a-z]+)([€$£¥])$/);
  if (m && ASR_CURRENCY_WORDS[m[1]]) {
    const at = d.indexOf(m[2]);
    if (at < 0) return [tok];
    return [
      { raw: tok.raw, d: d.slice(0, at), head: tok.head, n: m[1] },
      { raw: tok.raw, d: d.slice(at), head: false, n: m[2] },
    ];
  }
  return [tok];
}

// Canonicalize currency in a token stream: currency words and
// symbols map to the currency's symbol token, and an adjacent
// word+symbol double-write of one currency collapses to the
// word's token. The surviving token keeps the word's display
// fragments, so the diff renders the word as written and the
// symbol never appears as a scored unit; a symbol standing alone
// (no adjacent word) keeps its own token and renders as written,
// so written "€" still matches spoken "euros" as an ok.
export function mergeAsrCurrencies(tokens) {
  const out = [];
  for (const tok of tokens) {
    for (const part of splitAsrGluedCurrency(tok)) {
      const c = classifyAsrCurrency(part);
      if (!c) { out.push(part); continue; }
      const prev = out[out.length - 1];
      if (prev && prev.cur === c.cur && prev.sym !== c.sym) {
        // One spoken unit written twice: drop the symbol-derived
        // token. If it was emitted first (symbol before the word),
        // the word's token takes its place.
        if (!c.sym) out[out.length - 1] = { raw: part.raw, d: part.d, head: part.head, n: c.cur, cur: c.cur, sym: false };
        continue;
      }
      out.push({ raw: part.raw, d: part.d, head: part.head, n: c.cur, cur: c.cur, sym: c.sym });
    }
  }
  return out;
}

// The canonicalization every scoring path shares — the score and
// the auto-stop detector must judge the same stream: number
// phrases collapse first, then currency words and symbols unify.
function canonicalizeAsrTokens(tokens) {
  return mergeAsrCurrencies(mergeAsrNumbers(tokens));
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

// Per-line preselect for the scene flow: a dictated line is revealed
// known when the transcript is close enough, failed otherwise. The
// user can still flip it with a tap — a starting state, not a verdict,
// and Submit remains the only path that records anything.
export function asrLineStateForWer(wer) {
  return wer <= 20 ? 'known' : 'failed';
}

export function scoreAsrTranscript(expected, heard) {
  const A = canonicalizeAsrTokens(asrWordTokens(expected)), B = canonicalizeAsrTokens(asrWordTokens(heard));
  const ops = alignAsrWords(A, B);
  const ok = ops.filter(o => o.t === 'ok').length;
  const sub = ops.filter(o => o.t === 'sub').length;
  const del = ops.filter(o => o.t === 'del').length;
  const ins = ops.filter(o => o.t === 'ins').length;
  const wer = A.length ? Math.round(100 * (sub + del + ins) / A.length) : 0;
  return { ops, ok, total: A.length, sub, del, ins, wer, grade: asrGradeForWer(wer) };
}

// ---- Auto-stop detector (pure; unit-tested) ----
// Has the live decoded stream reached the end of the expected line?
// Both token streams go through the scorer's canonicalisation
// (normalisation, number-phrase collapse and currency unification)
// and its ordered word alignment, so progress is a position in the
// expected line, never a pattern search: a phrase repeated inside
// the line cannot fake
// the end, because hearing its first occurrence only advances the
// position to that occurrence. Fires only when the alignment has
// accounted for the whole expected sequence with the final expected
// token actually spoken — matched, or substituted by a heard word
// (said wrong is still said) — and the words skipped on the way
// (deletions) stay within a small budget: jumping straight to the
// final phrase after skipping the middle must not fire. Extra heard
// words never block: they are insertions, scored as extras later.
export function asrAutoStopCheck(expectedTokens, decodedTokens, opts) {
  const maxDelRatio = opts && typeof opts.maxDelRatio === 'number' ? opts.maxDelRatio : 0.1;
  const A = canonicalizeAsrTokens(expectedTokens || []);
  const B = canonicalizeAsrTokens(decodedTokens || []);
  if (!A.length || !B.length) return false;
  const ops = alignAsrWords(A, B);
  let del = 0, lastOp = null;
  for (const o of ops) {
    if (o.t === 'del') del++;
    if (o.t !== 'ins') lastOp = o;
  }
  if (!lastOp || (lastOp.t !== 'ok' && lastOp.t !== 'sub')) return false;
  return del <= Math.max(1, Math.floor(A.length * maxDelRatio));
}

// ---- Run-capture take windows (pure) ----
// A full-audio run keeps one recording open across all its takes
// (see beginRunCapture below): the takes are windows over that
// continuous buffer, delimited by sample offsets. A take's window
// opens ASR_TAKE_PREROLL_SAMPLES before its turn boundary, so
// speech that starts a hair before the turn (the user jumping in
// as the cue ends) is inside the take, and everything the mic
// heard earlier — the preceding cue's tail included — is outside
// it: never decoded, never shown to the auto-stop detector.
export const ASR_TAKE_PREROLL_SAMPLES = 6400; // 0.4 s at 16 kHz

// The samples in [start, end) out of a chunked 16 kHz recording
// (chunks are concatenated in order; offsets clamp to the
// recording). Pure: the windowing arithmetic is unit-tested.
export function sliceAsrChunks(chunks, start, end) {
  const list = chunks || [];
  const total = list.reduce((a, c) => a + c.length, 0);
  const s = Math.max(0, Math.min(start || 0, total));
  const e = Math.max(s, Math.min(end == null ? total : end, total));
  const out = new Float32Array(e - s);
  let base = 0, o = 0;
  for (const c of list) {
    const cs = base;
    base += c.length;
    if (base <= s || cs >= e) continue;
    const from = Math.max(0, s - cs), to = Math.min(c.length, e - cs);
    out.set(c.subarray(from, to), o);
    o += to - from;
  }
  return out;
}

// ---- Engine (browser only; nothing here runs at import time) ----

const ASR_WEB = 'https://antgro.github.io/delaclaw-asr-assets/web/';
const ASR_MODELS = 'https://antgro.github.io/delaclaw-asr-assets/models/';
const ASR_CACHE_NAME = 'delaclaw-tinyasr-v3';

// Dictation languages = DeLaClaw's three languages. French has its
// own pack; English and Spanish share one. `mb` is the pack's real
// gzipped size in MiB, shown in the first-use download confirm.
export const ASR_PACKS = {
  fr: { file: 'fr-de.tzf', mb: 30.8 },
  en: { file: 'en-es-it-pt.tzf', mb: 30.7 },
  es: { file: 'en-es-it-pt.tzf', mb: 30.7 },
};

// The pack a dictation language resolves to; anything unknown
// resolves to French (the default text language).
export function asrPackForLang(lang) {
  const known = Object.prototype.hasOwnProperty.call(ASR_PACKS, lang);
  const p = known ? ASR_PACKS[lang] : ASR_PACKS.fr;
  return { code: known ? lang : 'fr', file: p.file, mb: p.mb };
}

// Whole-MB download size of a language's pack, for the confirm copy.
export function asrPackMb(lang) { return Math.round(asrPackForLang(lang).mb); }

// SHA-256 of every fetchable asset, taken from the upstream
// dkaraush/tinyasr git blobs; the self-hosted copies on
// antgro.github.io/delaclaw-asr-assets serve exactly those bytes
// (verified live at the flip). Every fetch — network or Cache
// Storage — is checked against its pin before the bytes are used;
// a mismatch throws and nothing runs.
export const ASR_PINS = {
  'tinyasr-relaxed.wasm': '02f5b68c069a71596817992adfdfeb1657e979b39fdb9463c48ecbef7acf1e1d',
  'tinyasr.wasm': 'feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7',
  'fr-de.tzf.gz': 'bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226',
  'en-es-it-pt.tzf.gz': '7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20',
  'silero_vad.onnx.gz': '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13',
  'tinypar.tpar.gz': 'e8b35212b43fd673de7fd86ced813fe44a2b126132a52b1c394d227e04917f4c',
};

export async function sha256Hex(buf) {
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// True when buf is exactly the pinned bytes for fileName. A file
// with no pin is never genuine: the assets origin serves only the
// pinned set, so anything else fails closed.
export async function verifyAsrPin(fileName, buf) {
  const pin = ASR_PINS[fileName];
  if (!pin || !buf) return false;
  return (await sha256Hex(buf)) === pin;
}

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
// The live streaming session (see beginAsrStreaming): the words the
// session has committed, its still-open partial, and the callbacks
// of the recording that owns it. `ending` marks a teardown in
// flight: the worker's session-finish events are then swallowed
// instead of feeding a transcript nobody is listening to anymore.
let streamState = null;
let stoppedWaiter = null;

async function openAsrCache() {
  try { return await caches.open(ASR_CACHE_NAME); } catch { return null; }
}

// True when the engine + the language's pack already sit in Cache
// Storage, so the first-use download confirm can be skipped.
export async function asrAssetsCached(lang) {
  const pack = asrPackForLang(lang);
  const cache = await openAsrCache();
  if (!cache) return false;
  const has = async url => !!(await cache.match(url));
  return (await has(ASR_MODELS + pack.file + '.gz') || await has(ASR_MODELS + pack.file))
    && (await has(ASR_WEB + 'tinyasr-relaxed.wasm') || await has(ASR_WEB + 'tinyasr.wasm'))
    && (await has(ASR_MODELS + 'silero_vad.onnx.gz') || await has(ASR_MODELS + 'silero_vad.onnx'));
}

// Fetch one asset, from Cache Storage when present, verifying the
// bytes against their SHA-256 pin either way (a poisoned cache
// entry fails closed exactly like a tampered download). Only
// verified bytes are ever cached or returned.
async function fetchCached(url, onProgress) {
  const fileName = url.split('/').pop();
  const cache = await openAsrCache();
  if (cache) {
    const hit = await cache.match(url);
    if (hit) {
      const buf = await hit.arrayBuffer();
      if (await verifyAsrPin(fileName, buf)) return buf;
      throw new Error('tinyasr integrity check failed: ' + fileName);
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
  if (!(await verifyAsrPin(fileName, buf))) throw new Error('tinyasr integrity check failed: ' + fileName);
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

// The text of a word list, joined the way the recognizer writes it
// (a word carries its own leading space unless it joins the last).
function asrWordsText(words) {
  return words.map((w, i) => (i && !w.join ? ' ' : '') + w.text).join('').trim();
}

function onAsrWorkerMessage(ev) {
  const m = ev.data;
  if (m.type === 'ready') { readyWaiter && readyWaiter.resolve(); readyWaiter = null; }
  else if (m.type === 'loaded') { loadedWaiter && loadedWaiter.resolve(); loadedWaiter = null; }
  else if (m.type === 'stopped') {
    if (stoppedWaiter) { stoppedWaiter.resolve(); stoppedWaiter = null; }
  }
  else if (m.type === 'error') {
    const err = new Error(m.text || 'tinyasr worker error');
    if (readyWaiter) { readyWaiter.reject(err); readyWaiter = null; }
    if (loadedWaiter) { loadedWaiter.reject(err); loadedWaiter = null; }
    if (fileJob) { fileJob.reject(err); fileJob = null; }
    if (stoppedWaiter) { stoppedWaiter.resolve(); stoppedWaiter = null; }
    // A streaming session that errors is simply over: the recording
    // itself continues on the buffered file path, only the live
    // partials (and with them the auto-stop) stop coming.
    if (streamState && !streamState.ending) {
      const s = streamState; streamState = null;
      if (s.onError) s.onError(err);
    }
  } else if (m.type === 'events' && streamState) {
    if (!streamState.ending) {
      for (const e of m.ev) {
        if (e.type === 'commit') { streamState.words.push(...e.words); streamState.open = []; streamState.tail = []; }
        else if (e.type === 'replace') { streamState.words.splice(0, streamState.words.length, ...e.words); streamState.open = []; streamState.tail = []; }
        else if (e.type === 'partial') { streamState.open = e.open || []; streamState.tail = e.tail || []; }
      }
      if (streamState.onPartial) {
        streamState.onPartial(asrWordsText([...streamState.words, ...streamState.open, ...streamState.tail]));
      }
    }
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
      job.resolve(asrWordsText(job.words));
    }
  }
}

// Load the engine once and the pack for `lang` on top of it; later
// calls reuse the running worker, and a second language's pack is
// just a second model load in the same worker (the worker keeps one
// model per file). onProgress(downloadedBytes, totalBytes) reports
// the pack download only (the small files are not worth a bar).
const packPromises = new Map();
let packChain = Promise.resolve();
export function ensureAsrEngine(lang, onProgress) {
  const pack = asrPackForLang(lang);
  if (packPromises.has(pack.file)) return packPromises.get(pack.file);
  const p = (async () => {
    if (!enginePromise) {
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
      })().catch(e => { enginePromise = null; throw e; });
    }
    await enginePromise;
    // Pack loads serialize: the worker answers one 'loaded' at a
    // time and loadedWaiter is a single slot.
    const load = async () => {
      const buf = await fetchAsrFile(ASR_MODELS, pack.file, onProgress);
      const loaded = new Promise((resolve, reject) => { loadedWaiter = { resolve, reject }; });
      asrWorker.postMessage({ type: 'model', file: pack.file, buf }, [buf]);
      await loaded;
    };
    const chained = packChain.then(load, load);
    packChain = chained.catch(() => {});
    await chained;
  })().catch(e => { packPromises.delete(pack.file); throw e; });
  packPromises.set(pack.file, p);
  return p;
}

// Transcribe 16 kHz mono samples through the worker's file path (the
// full-context second pass — the accurate one), with the pack and
// language the samples were spoken in. Resolves with the transcript.
export async function transcribeAsrSamples(samples, lang) {
  if (!asrWorker) throw new Error('tinyasr engine is not ready');
  if (fileJob) throw new Error('tinyasr is already transcribing');
  const pack = asrPackForLang(lang);
  return new Promise((resolve, reject) => {
    fileJob = { words: [], resolve, reject, onProgress: null };
    const x = samples instanceof Float32Array ? samples : Float32Array.from(samples);
    try { asrWorker.postMessage({ type: 'file', file: pack.file, x, lang: pack.code }, [x.buffer]); }
    catch (e) { fileJob = null; reject(e); }
  });
}

// ---- Live streaming session ----
// While a recording runs, the same audio the recorder buffers is
// also fed to a streaming session in the worker (the library's
// first pass: partial transcripts as the user speaks, finalized by
// its VAD into commits). The streaming transcript only drives the
// live status line and the auto-stop detector — the score always
// comes from the file decode of the buffered audio, the library's
// full-context pass. If the session cannot start or dies mid-take,
// the recording continues exactly as it did before streaming
// existed; the partials simply stop arriving.

// End the worker's streaming session, if any, and wait (briefly)
// for its teardown: the session-finish events it posts on the way
// out must be swallowed by the ending stream, never land in a later
// session or in a file job. Resolves immediately when no session
// is live; a wedged worker times out instead of hanging the stop.
function teardownAsrStream() {
  if (!streamState) return Promise.resolve();
  if (streamState.teardown) return streamState.teardown;
  streamState.ending = true;
  const done = new Promise(resolve => { stoppedWaiter = { resolve }; });
  try { if (asrWorker) asrWorker.postMessage({ type: 'stop' }); } catch { /* the timeout below covers a dead worker */ }
  streamState.teardown = Promise.race([done, new Promise(r => setTimeout(r, 1000))])
    .then(() => { if (streamState && streamState.ending) streamState = null; });
  return streamState.teardown;
}

// Open a streaming session for `lang` (the pack must already be
// loaded via ensureAsrEngine). onPartial(text) fires whenever the
// live transcript changes; onError(err) fires if the session dies —
// the recording is unaffected either way. Resolves false when no
// session could be opened (no worker, or one is somehow live).
export async function beginAsrStreaming(lang, onPartial, onError) {
  if (!asrWorker) return false;
  await teardownAsrStream();
  if (streamState) return false;
  const pack = asrPackForLang(lang);
  streamState = { words: [], open: [], tail: [], onPartial, onError, ending: false, teardown: null };
  try { asrWorker.postMessage({ type: 'start', file: pack.file, lang: pack.code }); }
  catch { streamState = null; return false; }
  return true;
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
  // `total` counts every sample pushed into `chunks` (the take
  // windows of a run capture are offsets into it); `run` is null
  // for an ordinary recording, or the run-capture state: `gate`
  // is the sample offset the streaming session starts hearing at
  // (null = it hears nothing), `boundary` the open take's window
  // start (null = no take open).
  const rec = { stream, ctx, chunks, paused: false, total: 0, run: null };
  const srcNode = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'p');
  // While paused the mic stays open but the audio is dropped, so a
  // pause leaves no gap (and no trace) in the recording. While a
  // streaming session is live, each chunk is also fed to it (the
  // demo's split: a copy stays in the recording buffer for the file
  // decode, the original is transferred to the worker). A run
  // capture buffers everything the same way, but its streaming
  // session hears only the open take's window: the gate keeps the
  // preceding cue (and everything before the pre-roll) out of the
  // detector's stream, exactly as the window keeps it out of the
  // file decode.
  node.port.onmessage = ev => {
    if (rec.paused) return;
    const data = ev.data;
    const start = rec.total;
    rec.total += data.length;
    if (rec.run) {
      chunks.push(data.slice());
      const gate = rec.run.gate;
      if (gate != null && streamState && !streamState.ending && asrWorker) {
        const from = Math.max(0, gate - start);
        if (from < data.length) {
          const part = from === 0 ? data : data.slice(from);
          try { asrWorker.postMessage({ type: 'audio', x: part }, [part.buffer]); }
          catch { /* the buffered copy is safe; the session just misses this chunk */ }
        }
      }
      return;
    }
    if (streamState && !streamState.ending && asrWorker) {
      chunks.push(data.slice());
      try { asrWorker.postMessage({ type: 'audio', x: data }, [data.buffer]); }
      catch { /* the buffered copy is safe; the session just misses this chunk */ }
    } else chunks.push(data);
  };
  srcNode.connect(node);
  if (ctx.state === 'suspended') await ctx.resume();
  recState = rec;
}

// Pause / resume sample accumulation. Safe no-ops (returning false)
// when there is no recording to act on.
export function pauseAsrRecording() {
  if (!recState || recState.paused) return false;
  recState.paused = true;
  return true;
}

export function resumeAsrRecording() {
  if (!recState || !recState.paused) return false;
  recState.paused = false;
  return true;
}

export function asrIsPaused() { return !!(recState && recState.paused); }

function closeAsrMic() {
  if (!recState) return;
  recState.stream.getTracks().forEach(tr => tr.stop());
  recState.ctx.close();
}

export function cancelAsrRecording() {
  closeAsrMic();
  recState = null;
  teardownAsrStream();
}

// Stop the recording and transcribe what was said, in the language
// the session's text is written in. The final transcript is the
// file decode of the buffered audio (the library's full-context
// pass — the accurate one); the streaming session, if any, is ended
// first and its transcript is not used for the score.
export async function stopAsrRecording(lang) {
  if (!recState) return '';
  const { chunks } = recState;
  closeAsrMic();
  recState = null;
  await teardownAsrStream();
  const n = chunks.reduce((a, c) => a + c.length, 0);
  const all = new Float32Array(n);
  let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.length; }
  return transcribeAsrSamples(all, lang);
}

// ---- Run capture ----
// The full-audio run's answer to the cue→microphone gap: instead
// of opening the mic when a listen step begins (getUserMedia, a
// fresh AudioContext and worklet, a fresh streaming session —
// every take paid that startup after the cue had already ended,
// and speech at the boundary was lost), the run arms ONE capture
// during the steps before the take: mic, context and streaming
// session open while the preceding cue is still playing and stay
// open for the whole run. Each take is then a window over the
// continuous buffer (see sliceAsrChunks): openRunTake stamps the
// window's start a pre-roll before the turn, endRunTake decodes
// exactly that window through the same file path a manual take
// uses. The streaming session hears only the window (the gate in
// the chunk handler), so the auto-stop detector never sees the
// cue the user was listening to — on a phone the cue plays out
// loud and the open mic does hear it; the window and the gate
// are what keep it out of the take. What this cannot settle from
// here: how iOS routes audio while a mic is open during
// speech-synthesis playback (its audio-session switch can duck
// or reroute the cue) — the capture side is exact, the playback
// side is the device's call.

export function asrRunCaptureActive() { return !!(recState && recState.run); }

export function asrRunTakeOpen() { return !!(recState && recState.run && recState.run.boundary != null); }

// Open the run's capture: the microphone and a streaming session
// (the engine must already be loaded — the caller arms this only
// once the pack is cached). The session hears nothing until the
// first take opens its gate. Resolves false when no capture
// could be opened (no worker, mic refused): the run then falls
// back to per-take recordings, exactly as before.
export async function beginRunCapture(lang, onPartial, onError) {
  if (!asrWorker) return false;
  if (recState && recState.run) return true;
  if (!recState) {
    try { await startAsrRecording(); } catch { return false; }
  }
  if (!recState || recState.run) return false;
  recState.run = { gate: null, boundary: null };
  const ok = await beginAsrStreaming(lang, onPartial, onError);
  if (!ok) { recState.run = null; return false; }
  return true;
}

// Open the current take: its window starts a pre-roll before
// this moment (speech that began as the cue ended is inside),
// and the streaming session starts hearing from the same
// offset. Returns the window's start sample, or -1 when no run
// capture is live. The caller opens a fresh streaming session
// for the take first (beginAsrStreaming), so the detector's
// stream holds this take's words only.
export function openRunTake() {
  if (!recState || !recState.run) return -1;
  const boundary = Math.max(0, recState.total - ASR_TAKE_PREROLL_SAMPLES);
  recState.run.boundary = boundary;
  recState.run.gate = boundary;
  return boundary;
}

// Close the open take and transcribe its window — the file
// decode of exactly [boundary, now], the same full-context pass
// a manual take gets. The streaming session ends with the take
// (the next take opens a fresh one); the capture itself — mic,
// context, buffer — stays open for the run's next take.
export async function endRunTake(lang) {
  if (!recState || !recState.run || recState.run.boundary == null) return '';
  const start = recState.run.boundary;
  const end = recState.total;
  recState.run.gate = null;
  recState.run.boundary = null;
  const samples = sliceAsrChunks(recState.chunks, start, end);
  await teardownAsrStream();
  return transcribeAsrSamples(samples, lang);
}

// Discard the open take without scoring it (a skip, a cancel):
// the gate closes, the window is dropped, the capture stays
// open for whatever the run does next.
export function cancelRunTake() {
  if (!recState || !recState.run) return;
  recState.run.gate = null;
  recState.run.boundary = null;
  teardownAsrStream();
}

// End the run's capture outright (the run finished or was torn
// down): mic closed, streaming session ended, buffer dropped —
// the ordinary cancel path, which the run flag simply rides.
export function endRunCapture() {
  if (!recState || !recState.run) return;
  recState.run = null;
  cancelAsrRecording();
}

if (typeof window !== 'undefined') {
  window.DelaclawAsr = { ensureAsrEngine, asrAssetsCached, transcribeAsrSamples, startAsrRecording, stopAsrRecording, cancelAsrRecording, asrIsRecording, pauseAsrRecording, resumeAsrRecording, asrIsPaused, scoreAsrTranscript, asrLineStateForWer, verifyAsrPin, asrPackForLang, asrPackMb, beginAsrStreaming, asrAutoStopCheck, beginRunCapture, openRunTake, endRunTake, cancelRunTake, endRunCapture, asrRunCaptureActive, asrRunTakeOpen, sliceAsrChunks };
}
