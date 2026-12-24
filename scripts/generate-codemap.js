#!/usr/bin/env node
/**
 * DeLaClaw CODEMAP generator — T2 enriched
 * Scans js/*.js + js/adapters/*.js, builds dependency graph for AI agents.
 * Output: .agents/CODEMAP.json + .agents/CODEMAP.md
 * Run: bun scripts/generate-codemap.js or node scripts/generate-codemap.js
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const JS_DIR = path.join(ROOT, 'js');
const ADAPTER_DIR = path.join(JS_DIR, 'adapters');
const OUT_DIR = path.join(ROOT, '.agents');
const OUT_JSON = path.join(OUT_DIR, 'CODEMAP.json');
const OUT_MD = path.join(OUT_DIR, 'CODEMAP.md');
const VERSION_FILE = path.join(ROOT, 'VERSION');

const EXCLUDE = new Set(['version.js', 'demo-data.js','demo-chooser.js']); // demo-chooser is core but keep; demo-data excluded from size

// Shared components that actually exist in style.css. Check a class
// against the stylesheet before adding it here: this registry once
// listed .bucket-card, .card-header, .pill and others no rule defined,
// so agents were sent to reuse components that render unstyled.
const SHARED_CSS = [
  'view-tab','page-empty-state','modal','settings-data-btn',
  'usage-stats-container','app-header','search-wrapper','page-search',
  'btn','project-card','project-card-header','category-nav-btn','toast'
];

// Tables the app queries through .from() in js/. The top-level index is
// this list unioned with whatever the scan actually finds, and only
// tables with a caller are emitted, so a new table appears even if this
// list lags and a dead one drops out on its own. Storage-only legacy
// tables no module queries (projects, tasks, prompts — still in
// server/schema.sql and the Drive file list) are deliberately absent:
// this is a usage index, not the schema.
const KNOWN_TABLES = [
  'todos','todo_categories','habits','habit_categories','habit_completions',
  'flashcards','flashcard_decks','flashcard_notes','texts','text_line_progress',
  'pao_entries','pao_stats','birthdays','events','lists','list_items',
  'settings','gcal_sync','agent_grants','groups','daily_visits'
];

// User-facing surfaces: the ALL_TABS tabs (js/state.js) plus the domain
// modules with no tab of their own. Everything else is core. AGENTS.md
// 1.5 tells agents to read features[feature] before editing, so a
// surface missing here is a surface that rule cannot be followed for.
const FEATURE_NAMES = ['welcome','todos','habits','calendar','flashcards',
  'lists','groups','birthdays','events','privacy'];

function read(p){ try { return fs.readFileSync(p,'utf-8'); } catch { return ''; } }

function parseFile(filePath) {
  const txt = read(filePath);
  const name = path.basename(filePath);
  if (!txt) return null;

  // Static and dynamic imports, resolved against this file's own
  // directory so '../state.js' from an adapter and './state.js' from a
  // view name the same module. Names are basenames (unique across js/),
  // except migrations/, which keeps its prefix. The old regexes captured
  // each specifier twice in different spellings ('./i18n', 'i18n.js') and
  // missed dynamic import() entirely.
  const imports = [];
  const importRe = /(?:from\s+|import\s*\(\s*)['"](\.[^'"]+)['"]/g;
  let m;
  while ((m = importRe.exec(txt)) !== null) {
    const resolved = path.relative(ROOT, path.resolve(path.dirname(filePath), m[1]));
    const bare = resolved.replace(/\.js$/, '');
    imports.push(bare.startsWith('migrations/') ? bare : path.basename(bare));
  }

  // Length > 1 drops the from('x') placeholder in adapter comments.
  const tables = [...new Set([...txt.matchAll(/from\(['"]([a-z_]+)['"]\)/g)].map(x=>x[1]))].filter(t=>t.length>1);
  // 'js' is the filename in prose (state.js), never a key.
  const stateKeys = [...new Set([...txt.matchAll(/state\.([A-Za-z0-9_]+)/g)].map(x=>x[1]))].filter(k=>k!=='js');
  const guards = [];
  if (/\bguard\s*\(/.test(txt)) guards.push('guard');
  if (/_pending[A-Za-z0-9_]*|pendingSet|_pendingTodo|_pendingHabit|_pendingTask/.test(txt)) guards.push('pendingSet');

  const escCount = (txt.match(/\besc\s*\(/g) || []).length;
  const i18nCalls = [...txt.matchAll(/\bt\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map(x=>x[1]);
  const i18nCount = new Set(i18nCalls).size;
  const i18nPrefix = (() => {
    if (!i18nCalls.length) return null;
    const prefixes = i18nCalls.map(k=>k.split('.')[0]).filter(Boolean);
    const freq = {};
    prefixes.forEach(p=>freq[p]=(freq[p]||0)+1);
    const top = Object.entries(freq).sort((a,b)=>b[1]-a[1])[0];
    return top ? `${top[0]}.` : null;
  })();

  const windowExposed = [...new Set([...txt.matchAll(/window\.([A-Za-z0-9_]+)\s*=/g)].map(x=>x[1]))];

  // Whole class tokens only: substring matching credited 'btn' and
  // 'modal' to any file naming a -btn or a modal- variant.
  const usedCss = SHARED_CSS.filter(c => new RegExp(`(?<![-\\w])${c}(?![-\\w])`).test(txt));

  const loc = txt.split('\n').length;

  return {
    file: path.relative(ROOT, filePath),
    name,
    loc,
    imports: [...new Set(imports)].sort(),
    tables: [...new Set(tables)].sort(),
    state: stateKeys.sort(),
    guards: [...new Set(guards)],
    escCount,
    i18nCount,
    i18nPrefix,
    windowExposed,
    sharedCss: usedCss
  };
}

// Scan
const allFiles = [];
for (const f of fs.readdirSync(JS_DIR).filter(f=>f.endsWith('.js')).sort()) {
  if (EXCLUDE.has(f) && f !== 'demo-chooser.js') {
    if (f === 'demo-data.js') continue;
  }
  const p = path.join(JS_DIR, f);
  const parsed = parseFile(p);
  if (parsed) allFiles.push(parsed);
}
for (const f of fs.readdirSync(ADAPTER_DIR).filter(f=>f.endsWith('.js')).sort()) {
  const p = path.join(ADAPTER_DIR, f);
  const parsed = parseFile(p);
  if (parsed) {
    parsed.file = path.relative(ROOT, p);
    parsed.adapter = true;
    allFiles.push(parsed);
  }
}

// Reverse deps, keyed by exact basename. Matching by endsWith once put
// every 'utils' importer on item-utils.js and left utils.js with no
// dependents at all — a blast radius that reads as "safe to change".
const byBase = {};
allFiles.forEach(f=>{ byBase[f.name.replace(/\.js$/,'')]=f; });
const dependentsMap = {};
allFiles.forEach(f=>{ dependentsMap[f.name]=[]; });
allFiles.forEach(f=>{
  f.imports.forEach(imp=>{
    const target = byBase[imp];
    if (target && target.name !== f.name && !dependentsMap[target.name].includes(f.name)) {
      dependentsMap[target.name].push(f.name);
    }
  });
});

// Separate features vs core
const features = {};
const core = {};
allFiles.forEach(f=>{
  const base = f.name.replace('.js','');
  const entry = {
    entry: f.file,
    loc: f.loc,
    tables: f.tables,
    state: f.state,
    depends_on: f.imports,
    dependents: (dependentsMap[f.name]||[]).sort(),
    ui_components: f.sharedCss,
    i18n_prefix: f.i18nPrefix,
    guards: f.guards,
    esc_count: f.escCount,
    i18n_count: f.i18nCount,
    window_exposed: f.windowExposed
  };
  if (FEATURE_NAMES.includes(base)) {
    features[base]=entry;
  } else {
    core[base]=entry;
  }
});

// Tables usage: known list unioned with what the scan found, callers only.
const tables = {};
[...new Set([...KNOWN_TABLES, ...allFiles.flatMap(f=>f.tables)])].sort().forEach(t=>{
  const usedBy = allFiles.filter(f=>f.tables.includes(t)).map(f=>f.name.replace(/\.js$/,'')).sort();
  if (usedBy.length) tables[t] = { used_by: usedBy };
});

// Version
let version = '0.0.0';
try {
  const vtxt = read(VERSION_FILE);
  const mm = vtxt.match(/^latest=([0-9]+\.[0-9]+\.[0-9]+)/m);
  if (mm) version = mm[1];
} catch {}

const out = {
  meta: {
    version,
    // No timestamp: the output is a pure function of the source, so a
    // regeneration with no code change is a no-op diff and the freshness
    // test compares the whole file.
    loc_total: allFiles.reduce((a,b)=>a+b.loc,0),
    files_scanned: allFiles.length,
    tier: 'T2-enriched',
    note: 'Generated by scripts/generate-codemap.js — do not hand-edit. Read before editing any feature.'
  },
  features,
  core,
  tables,
  css_registry: SHARED_CSS
};

// Ensure dir
if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive:true });
fs.writeFileSync(OUT_JSON, JSON.stringify(out, null, 2));
console.log(`✅ ${path.relative(ROOT, OUT_JSON)} — ${(fs.statSync(OUT_JSON).size/1024).toFixed(1)} KB, ${out.meta.files_scanned} files`);

 // Markdown
let md = `# DeLaClaw CODEMAP — T2 enriched

> Generated from ${out.meta.files_scanned} modules (v${version}). Total LOC ${out.meta.loc_total}. Do not hand-edit.
> Source: \`scripts/generate-codemap.js\`

## How to use (AI agents)

1. Before editing a feature, read its entry here: \`${path.basename(OUT_JSON)}\` → features[feature]
2. Check \`depends_on\` to reuse, \`dependents\` to assess blast radius, \`tables\` + \`state\` for data impact, \`ui_components\` for style reuse.
3. \`welcome.js\` aggregates all others — changes to any feature likely need welcome check.
4. Guards: if modifying interactive element, ensure \`guard()\` or \`pendingSet\` pattern per AGENTS.md 1.2.

## Features (${Object.keys(features).length})

| Feature | LOC | Tables | State | Depends | Dependents | UI | Guards | esc | i18n |
|---------|-----|--------|-------|---------|------------|----|--------|-----|------|
`;

Object.entries(features).sort().forEach(([k,v])=>{
  md+=`| ${k} | ${v.loc} | ${v.tables.join(',')||'-'} | ${v.state.join(',')} | ${v.depends_on.join(',')} | ${v.dependents.join(',')||'-'} | ${v.ui_components.join(',')||'-'} | ${v.guards.join(',')||'-'} | ${v.esc_count} | ${v.i18n_count} |\n`;
});

md+=`\n## Core modules (${Object.keys(core).length})

| Module | LOC | Tables | Depends | Dependents | Risks |
|--------|-----|--------|---------|------------|-------|
`;
Object.entries(core).sort((a,b)=>b[1].loc-a[1].loc).forEach(([k,v])=>{
  const risks = [];
  if (v.esc_count>0) risks.push(`esc:${v.esc_count}`);
  if (v.guards.length) risks.push(v.guards.join('+'));
  if (v.window_exposed.length) risks.push(`window:${v.window_exposed.length}`);
  md+=`| ${k} | ${v.loc} | ${v.tables.join(',')||'-'} | ${v.depends_on.join(',')} | ${v.dependents.join(',')||'-'} | ${risks.join(',')||'-'} |\n`;
});

md+=`\n## Tables → used by

| Table | Used by |
|-------|---------|
`;
Object.entries(tables).sort().forEach(([t,v])=>{
  md+=`| ${t} | ${v.used_by.join(', ')||'-'} |\n`;
});

md+=`\n## Adapters

All business logic talks to \`db.js\` proxy. Implementations in \`js/adapters/\` must expose \`from(table).select/insert/update/delete\`.

- rest.js: Bun+SQLite REST
- demo.js: in-memory (seeded)
- drive.js: in-memory + Drive JSON persistence
- offline-cache.js: wraps any adapter, IndexedDB
- drive-backup-policy.js: pure backup/restore policy for the Drive adapter

## CSS registry (reusable)

- ${SHARED_CSS.join(', ')}

## Freshness

- Pre-commit: regenerates and stages JSON+MD, best-effort (a generator failure does not block the commit)
- Test: \`node tests/tests.js\` regenerates and asserts the committed JSON matches; that suite is the gate. CI runs it only on main push/PR, so on dev the local run is the only one
`;

fs.writeFileSync(OUT_MD, md);
console.log(`✅ ${path.relative(ROOT, OUT_MD)} — ${(fs.statSync(OUT_MD).size/1024).toFixed(1)} KB`);
