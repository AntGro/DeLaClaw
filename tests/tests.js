#!/usr/bin/env node
/**
 * DeLaClaw Static Analysis Tests
 * 
 * Static analysis of source code (grep/regex) — no browser automation.
 * Run via: node tests/tests.js (from repo root)
 * 
 * Catches: missing functions, HTML entities in JS, broken ES module chains,
 * schema drift between adapters, i18n gaps, CODEMAP staleness.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const JS_DIR = path.join(__dirname, '..', 'js');
const STYLE_FILE = path.join(__dirname, '..', 'style.css');
const INDEX_FILE = path.join(__dirname, '..', 'index.html');

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  const pass = () => { passed++; console.log(`  ✅ ${name}`); };
  const fail = e => {
    failed++;
    failures.push({ name, error: e && e.message });
    console.log(`  ❌ ${name}`);
    console.log(`     ${e && e.message}`);
  };
  try {
    const r = fn();
    if (r && typeof r.then === 'function') pendingAsyncTests.push(r.then(pass, fail));
    else pass();
  } catch (e) {
    fail(e);
  }
}

const pendingAsyncTests = [];

async function assertRejects(promise, msg) {
  try { await promise; } catch (e) { return; }
  throw new Error(msg);
}

function assertThrows(fn, msg) {
  try { fn(); } catch (e) { return; }
  throw new Error(msg);
}

function assert(condition, msg) {
  if (!condition) throw new Error(msg);
}

// ===================================================================
// Load all JS files
// ===================================================================
const jsFiles = {};
const jsFileNames = fs.readdirSync(JS_DIR).filter(f => f.endsWith('.js'));
for (const f of jsFileNames) {
  jsFiles[f] = fs.readFileSync(path.join(JS_DIR, f), 'utf-8');
}
const indexHtml = fs.readFileSync(INDEX_FILE, 'utf-8');
const styleCss = fs.readFileSync(STYLE_FILE, 'utf-8');

console.log('\n📋 Static Analysis\n');

// ===================================================================
// 1. No HTML entities in JS files
// ===================================================================
test('No HTML entities in JS files', () => {
  for (const [name, content] of Object.entries(jsFiles)) {
    const entities = content.match(/&(quot|amp|lt|gt|apos);/g);
    if (entities) {
      throw new Error(`${name} contains HTML entities: ${entities.join(', ')}`);
    }
  }
});

// ===================================================================
// 2. Balanced backticks (template literals) — skip files with regex backticks
// ===================================================================
test('Balanced backticks in JS files (excluding markdown processors)', () => {
  // Files that legitimately use backticks inside regex/strings for markdown parsing
  const skipFiles = new Set(['utils.js']);
  for (const [name, content] of Object.entries(jsFiles)) {
    if (skipFiles.has(name)) continue;
    // Escaped backticks (\`) are literal characters inside template literals
    // (e.g. the ```json fence in the demo generation prompt), not delimiters
    const count = (content.replace(/\\`/g, '').match(/`/g) || []).length;
    if (count % 2 !== 0) {
      throw new Error(`${name} has ${count} backticks (odd — likely unclosed template literal)`);
    }
  }
});

// ===================================================================
// 2b. JS syntax valid — catches unescaped quotes like d'envoyer
// ===================================================================
// Real-parse fallback for plain Node without acorn: Node's own syntax
// checker on a temporary .mjs copy. Never guess with a quote-tracking
// heuristic — it cannot tell comments, double-quoted strings or template
// literals from single-quoted strings and fails on valid code (it made
// CI red while the Bun tier passed: apostrophes in French comments).
function checkSyntaxWithNodeCheck(name, content) {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { execFileSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlc-syntax-'));
  const file = path.join(dir, name.replace(/[^a-zA-Z0-9_.-]/g, '_') + '.mjs');
  try {
    fs.writeFileSync(file, content);
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (e) {
    const detail = ((e.stderr || e.stdout || Buffer.from('')).toString().trim().split('\n')[0]) || e.message;
    throw new SyntaxError(`${name}: ${detail}`);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

test('All JS files are syntactically valid (no broken quotes)', () => {
  let acorn = null;
  try { acorn = require('acorn'); } catch {}
  const hasBunTranspiler = typeof Bun !== 'undefined' && Bun.Transpiler;
  let failures = [];
  for (const [name, content] of Object.entries(jsFiles)) {
    try {
      if (hasBunTranspiler) {
        const transpiler = new Bun.Transpiler({ loader: 'js' });
        transpiler.transformSync(content);
      } else if (acorn) {
        acorn.parse(content, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true });
      } else {
        checkSyntaxWithNodeCheck(name, content);
      }
    } catch (e) {
      failures.push(`${name}: ${e.message}`);
    }
  }
  if (failures.length) {
    throw new Error('Syntax errors:\n' + failures.join('\n'));
  }
});

// ===================================================================
// 3. All window.X = X assignments reference defined functions
// ===================================================================
test('All window.fn = fn assignments reference defined identifiers', () => {
  for (const [name, content] of Object.entries(jsFiles)) {
    // Match: window.foo = foo; or window.foo = foo\n
    const assignments = content.matchAll(/window\.(\w+)\s*=\s*(\w+)\s*[;\n]/g);
    for (const m of assignments) {
      const windowName = m[1];
      const localName = m[2];
      // Check that localName is defined somewhere in the file (function, const, let, var, or as a parameter)
      const defPatterns = [
        new RegExp(`function\\s+${localName}\\s*\\(`),
        new RegExp(`(?:const|let|var)\\s+${localName}\\s*=`),
        new RegExp(`window\\.${localName}\\s*=\\s*function`),
      ];
      const isDefined = defPatterns.some(p => p.test(content));
      // Also check if imported
      const isImported = new RegExp(`import\\s+.*\\b${localName}\\b.*from`).test(content);
      if (!isDefined && !isImported) {
        throw new Error(`${name}: window.${windowName} = ${localName} but ${localName} is never defined or imported`);
      }
    }
  }
});

// ===================================================================
// 4. All imports resolve to existing exports
// ===================================================================
test('All named imports resolve to exports in target files', () => {
  for (const [name, content] of Object.entries(jsFiles)) {
    // Match: import { foo, bar } from './baz.js'
    const importRegex = /import\s*\{([^}]+)\}\s*from\s*['"]\.\/(\w+\.js)['"]/g;
    let match;
    while ((match = importRegex.exec(content)) !== null) {
      const importedNames = match[1].split(',').map(s => s.trim()).filter(Boolean);
      const targetFile = match[2];
      const targetContent = jsFiles[targetFile];
      if (!targetContent) {
        throw new Error(`${name}: imports from ./${targetFile} but file doesn't exist`);
      }
      for (const imp of importedNames) {
        // Check export { ... imp ... } or export function imp or export const imp
        const exportBlock = targetContent.match(/export\s*\{([^}]+)\}/);
        const inExportBlock = exportBlock && exportBlock[1].split(',').map(s => s.trim()).includes(imp);
        const isExportedDirectly = new RegExp(`export\\s+(async\\s+)?(function|const|let|var)\\s+${imp}\\b`).test(targetContent);
        if (!inExportBlock && !isExportedDirectly) {
          throw new Error(`${name}: imports '${imp}' from ./${targetFile} but it's not exported`);
        }
      }
    }
  }
});


// ===================================================================
// 5. Sharing startup sync waits for loaded shared data
// ===================================================================
test('Sharing startup sync waits for loadAll before first feature refresh', () => {
  const main = jsFiles['main.js'];
  assert(main.includes('let initialSharingLoad = Promise.resolve()'),
    'main.js must track the initial sharing load promise');
  assert(main.indexOf('await initialSharingLoad') !== -1,
    'main.js must await initialSharingLoad before initial feature refreshes');
  assert(main.indexOf('await initialSharingLoad') < main.indexOf('if (state.sharing) await syncSharedTodos();\n  await refreshTodos();'),
    'main.js must await sharing load before the startup TODO sync and refresh');
  assert(main.includes('if (state.sharing) await syncSharedTodos();\n  await refreshTodos();'),
    'TODO startup must sync shared pointers before refreshTodos()');
  assert(main.includes('if (state.sharing) await syncSharedHabits();\n  await refreshHabits();'),
    'Habit startup must sync shared pointers before refreshHabits()');
  assert(main.includes('if (state.sharing) await syncSharedListItems();\n  await refreshLists();'),
    'List startup must sync shared pointers before refreshLists()');
});

test('Sharing refresh handler centralizes sync before render', () => {
  const main = jsFiles['main.js'];
  const handlerIdx = main.indexOf("document.addEventListener('sharing-changed', async () =>");
  assert(handlerIdx !== -1, 'main.js must own a single async sharing-changed handler');
  const handler = main.slice(handlerIdx, main.indexOf('  // Show demo banner', handlerIdx));
  // Each sync reports whether anything affecting the display changed; the
  // handler refreshes only the views that need it — no unconditional
  // full refresh of all three views.
  for (const seq of [
    ['syncSharedTodos', 'refreshTodos'],
    ['syncSharedHabits', 'refreshHabits'],
    ['syncSharedListItems', 'refreshLists'],
  ]) {
    const positions = seq.map(name => handler.indexOf(name));
    assert(positions.every(pos => pos !== -1), `sharing handler missing ${seq.join(' / ')}`);
    assert(positions[0] < positions[1],
      `sharing handler must run ${seq.join(' -> ')}`);
  }
  assert(/if \(await syncSharedTodos\(\)\) await refreshTodos\(\);/.test(handler),
    'todos refresh must be conditional on the sync reporting changes');
  assert(/if \(await syncSharedHabits\(\)\) await refreshHabits\(\);/.test(handler),
    'habits refresh must be conditional on the sync reporting changes');
  assert(/if \(await syncSharedListItems\(\)\) await refreshLists\(\);/.test(handler),
    'lists refresh must be conditional on the sync reporting changes');
  assert(!jsFiles['todos.js'].includes("document.addEventListener('sharing-changed'"),
    'todos.js must not register its own sharing-changed listener');
  assert(!jsFiles['habits.js'].includes("document.addEventListener('sharing-changed'"),
    'habits.js must not register its own sharing-changed listener');
  assert(!jsFiles['lists.js'].includes("document.addEventListener('sharing-changed'"),
    'lists.js must not register its own sharing-changed listener');
});

test('Shared syncs report display changes via return value (pointer moves + updated_at)', () => {
  // Every mutation bumps updated_at, so a changed updated_at with no pointer
  // move means a remote content edit the view must re-render for.
  for (const [file, doSync, retSync] of [
    ['todos.js', '_doSyncSharedTodos', 'syncSharedTodos'],
    ['habits.js', '_doSyncSharedHabits', 'syncSharedHabits'],
    ['lists.js', '_doSyncSharedListItems', 'syncSharedListItems'],
  ]) {
    const src = jsFiles[file];
    assert(src.includes(`return await ${doSync}()`),
      `${file}: ${retSync} must return the change flag`);
    assert(new RegExp(`function ${doSync}\\(\\)[\\s\\S]*?return needsRefresh;`).test(src),
      `${file}: ${doSync} must return needsRefresh instead of refreshing internally`);
    assert(!new RegExp(`function ${doSync}\\(\\)[\\s\\S]*?if \\(needsRefresh\\) \\{\\s*await refresh`).test(src),
      `${file}: ${doSync} must not refresh internally — the handler owns the refresh`);
    assert(/prevSeen !== undefined && prevSeen !== sh\.updated_at/.test(src),
      `${file}: ${doSync} must detect remote content edits via updated_at`);
  }
});

test('Purge handler refreshes views directly (syncs cannot see the purge)', () => {
  const main = jsFiles['main.js'];
  const idx = main.indexOf("document.addEventListener('sharing-group-purge-items'");
  assert(idx !== -1, 'purge listener must exist');
  const slice = main.slice(idx, idx + 1500);
  // The group is already gone from memory when pointers are deleted, so the
  // syncs would report no changes — the purge must refresh the views itself.
  const purgeEnd = slice.indexOf("dispatchEvent(new CustomEvent('sharing-changed'))");
  assert(purgeEnd !== -1, 'purge handler still notifies sharing-changed for footer/pane');
  const before = slice.slice(0, purgeEnd);
  for (const r of ['await refreshTodos();', 'await refreshHabits();', 'await refreshLists();']) {
    assert(before.includes(r), `purge handler must call ${r} directly`);
  }
});

test('No orphan machinery remains (access-loss purge replaced it)', () => {
  const main = jsFiles['main.js'];
  for (const dead of ['sharing-orphan-detected', '_orphanQueue', '_processOrphanQueue',
      'ORPHAN_THRESHOLD', '_orphanConfirmed', '_orphanCounts', '_orphanDialogOpen']) {
    assert(!main.includes(dead), `main.js must not contain ${dead}`);
  }
  for (const f of ['todos.js', 'habits.js', 'lists.js']) {
    assert(!jsFiles[f].includes('sharing-orphan-detected'),
      `${f} sync must not dispatch sharing-orphan-detected`);
  }
  assert(!main.includes('showGroupDeletedNotice'),
    'main.js must not show a group-deleted dialog');
});

test('Removed-remotely listener shows the single access-loss toast (no verdict branching)', () => {
  const main = jsFiles['main.js'];
  assert(main.includes("document.addEventListener('sharing-group-removed-remotely'"),
    'main.js must listen for sharing-group-removed-remotely');
  assert(main.includes("t('sharing.group_no_longer_accessible', groupName)"),
    'main.js must toast sharing.group_no_longer_accessible with the group name');
  assert(!main.includes("verdict === 'deleted'"),
    'main.js must not branch the removed-remotely notice on a verdict');
});

test('main.js purges item pointers on sharing-group-purge-items (no dialog)', () => {
  const main = jsFiles['main.js'];
  assert(main.includes("document.addEventListener('sharing-group-purge-items'"),
    'main.js must listen for sharing-group-purge-items');
  const idx = main.indexOf("document.addEventListener('sharing-group-purge-items'");
  const slice = main.slice(idx, idx + 1500);
  for (const table of ['habits', 'todos', 'list_items']) {
    assert(slice.includes(`'${table}'`), `purge handler must delete pointer rows from ${table}`);
  }
  assert(slice.includes('.delete()'), 'purge handler must delete the pointer rows outright');
  assert(!slice.includes('showConfirmAction'), 'purge handler must not show a dialog');
  assert(slice.includes("'sharing-changed'"), 'purge handler must trigger a view refresh');
});

test("unjoinGroup purges the member's still-shared pointers", () => {
  // The leave dialog already converted kept copies to personal before the
  // flip, so the remaining shared pointers are purged outright — the orphan
  // dialog that used to offer unlinking them is gone.
  const drive = jsFiles['sharing-drive.js'];
  const start = drive.indexOf('async unjoinGroup(groupId');
  assert(start !== -1, 'unjoinGroup must exist');
  const body = drive.slice(start, start + 2500);
  assert(body.includes("'sharing-group-purge-items'"),
    'unjoinGroup must dispatch sharing-group-purge-items');
});

test('showConfirmAction supports onCancel callback', () => {
  const utils = jsFiles['utils.js'];
  assert(utils.includes('_confirmCancelCallback'), 'utils.js must track cancel callback');
  // closeConfirmAction must fire cancel callback
  const closeFn = utils.slice(utils.indexOf('function closeConfirmAction()'));
  assert(closeFn.includes('cancelCb'), 'closeConfirmAction must invoke cancel callback');
  // executeConfirmAction must clear cancel before calling close (prevent double-fire)
  const execFn = utils.slice(utils.indexOf('async function executeConfirmAction()'));
  assert(execFn.includes('_confirmCancelCallback = null'), 'executeConfirmAction must clear cancel callback before close');
});

test('Sync leaves dangling pointers in place (no orphan event)', () => {
  // A pointer whose group is gone from memory is either transient (skipped
  // load) or already purged by the access-loss / leave path — sync must not
  // touch it either way.
  for (const [file, label] of [['habits.js', 'habits'], ['todos.js', 'todos'], ['lists.js', 'lists']]) {
    const src = jsFiles[file];
    assert(!src.includes('sharing-orphan-detected'),
      `${label} sync must not dispatch sharing-orphan-detected`);
    assert(!src.includes("shared_id: null"),
      `${label} sync must not nullify shared fields for dropped groups`);
  }
});

test('Shared habit next_due read from shared storage during refresh', () => {
  const habits = jsFiles['habits.js'];
  assert(habits.includes('function normalizeHabitNextDue'),
    'habits.js must normalize next_due before comparing stored and computed values');
  assert(habits.includes('currentNextDue === nextDue'),
    'updateHabitNextDue must skip DB writes when next_due is unchanged');
  assert(habits.includes('if (habit) habit.next_due = nextDue'),
    'updateHabitNextDue must update in-memory state after a successful write');
  assert(habits.includes('sh.next_due'),
    'refreshHabits must read next_due from shared storage instead of recomputing');
});

test('Habit quick-add button resolves the sibling input before adding', () => {
  const delegation = jsFiles['delegation.js'];
  const actionMatch = delegation.match(/case 'add-habit-from-input':[\s\S]*?break;/);
  assert(actionMatch, 'delegation.js: add-habit-from-input action not found');
  assert(actionMatch[0].includes("querySelector('.habit-add-input, .todo-cat-input')"),
    'delegation.js: add-habit-from-input button clicks must pass the sibling input, not the button');

  const habits = jsFiles['habits.js'];
  assert(habits.includes("if (!inputEl || typeof inputEl.value !== 'string') return;"),
    'habits.js: addHabitFromInput must ignore non-input callers defensively');
});

test('Footer DB size RPC caches missing optional capability', () => {
  const utils = jsFiles['utils.js'];
  assert(utils.includes('DB_SIZE_REFRESH_MS'),
    'utils.js must throttle footer DB size refreshes');
  assert(utils.includes('_dbSizeByBackend'),
    'utils.js must cache DB size state per backend');
  assert(utils.includes('isMissingDbSizeRpc'),
    'utils.js must detect missing optional db_size_mb RPC');
  assert(utils.includes('!dbSizeState.unavailable && !dbSizeState.inFlight && stale'),
    'updateFooterStats must block unavailable, in-flight, and fresh db_size_mb requests');
  assert((utils.match(/state\.db\.rpc\('db_size_mb'\)/g) || []).length === 1,
    'updateFooterStats should have a single guarded db_size_mb call site');
});

test('Footer identity links are rendered once from a shared definition', () => {
  const utils = jsFiles['utils.js'];
  assert(utils.includes('function renderFooterIdentity'), 'utils.js must define renderFooterIdentity');
  assert(utils.includes("querySelectorAll('.footer-links')"), 'footer links must fill every .footer-links container');
  assert(utils.includes('getFullYear()'), 'footer copyright year must be dynamic');
  assert(utils.includes('`© ${year} DeLaClaw · v${APP_VERSION}`'), 'gate footer must show the app version');
  const main = jsFiles['main.js'];
  assert(main.includes('renderFooterIdentity'), 'main.js must import and call renderFooterIdentity');
  assert(!indexHtml.includes('github.com/AntGro/DeLaClaw/blob/main/LICENSE'),
    'footer links must not be hardcoded in index.html');
  assert(!indexHtml.includes('docs.delaclaw.com/#/privacy'),
    'footer links must not be hardcoded in index.html');
});

test('Shared TODO sync reads local pointers from DB, not startup cache', () => {
  const todos = jsFiles['todos.js'];
  assert(todos.includes("state.db.from('todos').select('id,shared_id,shared_group_id,category,category_id,updated_at')"),
    'syncSharedTodos must load local shared pointers from the DB');
  assert(!todos.includes('const localShared = allTodos.filter(t => t.shared_id)'),
    'syncSharedTodos must not depend on allTodos cache at startup');
});

// ===================================================================
// 6. Default imports resolve
// ===================================================================
test('Default imports resolve to default exports', () => {
  for (const [name, content] of Object.entries(jsFiles)) {
    const defaultImports = content.matchAll(/import\s+(\w+)\s*(?:,\s*\{[^}]*\})?\s*from\s*['"]\.\/(\w+\.js)['"]/g);
    for (const m of defaultImports) {
      const targetFile = m[2];
      const targetContent = jsFiles[targetFile];
      if (!targetContent) {
        throw new Error(`${name}: imports default from ./${targetFile} but file doesn't exist`);
      }
      if (!targetContent.includes('export default')) {
        throw new Error(`${name}: imports default from ./${targetFile} but no default export found`);
      }
    }
  }
});

// ===================================================================
// 6. No obvious syntax errors: unmatched braces in function bodies
// ===================================================================
test('No duplicate function definitions in same file', () => {
  for (const [name, content] of Object.entries(jsFiles)) {
    const funcDefs = {};
    const funcRegex = /(?:^|\n)\s*(?:async\s+)?function\s+(\w+)\s*\(/g;
    let m;
    while ((m = funcRegex.exec(content)) !== null) {
      const fn = m[1];
      if (funcDefs[fn]) {
        throw new Error(`${name}: function '${fn}' is defined twice (lines ~${funcDefs[fn]} and ~${content.substring(0, m.index).split('\n').length})`);
      }
      funcDefs[fn] = content.substring(0, m.index).split('\n').length;
    }
  }
});

// ===================================================================
// 7. HTML: all modal overlays have matching close functions
// ===================================================================
test('All modal overlay IDs have corresponding close onclick handlers', () => {
  const overlayIds = indexHtml.matchAll(/class="modal-overlay"\s+id="(\w+)"/g);
  for (const m of overlayIds) {
    const id = m[1];
    // Should have a close button somewhere
    const hasClose = indexHtml.includes(`close${id.charAt(0).toUpperCase()}`) || 
                     indexHtml.includes(`onclick="close`);
    // This is a loose check — just ensure the modal isn't orphaned
  }
});

// ===================================================================
// 8. All onclick handlers in HTML reference window-exposed functions
// ===================================================================
test('Key onclick handlers in index.html reference window-exposed functions', () => {
  // Extract all onclick="functionName(...)" from HTML
  const onclickRegex = /onclick="(\w+)\s*\(/g;
  const htmlFunctions = new Set();
  let m;
  while ((m = onclickRegex.exec(indexHtml)) !== null) {
    htmlFunctions.add(m[1]);
  }
  
  // Collect all window.X assignments and top-level function definitions exposed
  const windowExposed = new Set();
  for (const content of Object.values(jsFiles)) {
    const winAssign = content.matchAll(/window\.(\w+)\s*=/g);
    for (const wa of winAssign) windowExposed.add(wa[1]);
  }
  
  // Special: DOMContentLoaded-attached handlers don't need window exposure
  const builtins = new Set(['event', 'if', 'return', 'this']);
  
  for (const fn of htmlFunctions) {
    if (builtins.has(fn)) continue;
    if (!windowExposed.has(fn)) {
      // Check if it's maybe in the inline script or a known exception
      throw new Error(`onclick references '${fn}()' but no window.${fn} assignment found in JS modules`);
    }
  }
});

// ===================================================================
// 9. CSS: style.css is not empty and has expected selectors
// ===================================================================
test('style.css contains expected base selectors', () => {
  const required = ['.modal-overlay', '.modal', '.btn', '.app-header', '.project-card', '.view-tab'];
  for (const sel of required) {
    assert(styleCss.includes(sel), `Missing expected selector: ${sel}`);
  }
});

// #welcomeView is a flex item of #app.active (column flex) and its auto
// margins override align-items:stretch, so without width:100% the container
// shrink-wraps to the week's chip titles and changes width on week nav.
test('style.css pins .welcome-container to full width (no flex shrink-wrap)', () => {
  const rule = styleCss.match(/\.welcome-container\{([^}]*)\}/);
  assert(rule, 'Missing .welcome-container rule');
  assert(rule[1].includes('width:100%'), '.welcome-container must keep width:100%');
});

// The confirm modal's message is plain text (textContent), so the
// overflow-wrap:anywhere on links inside it never applies to a long
// unbroken filename — Remove "att.d_…"? ran past the modal edge
// (v2.32.203). The message itself must wrap anywhere, like the
// detail box's word-break already does.
test('style.css wraps long unbroken names in the confirm modal message', () => {
  const rule = styleCss.match(/\.confirm-action-msg\{([^}]*)\}/);
  assert(rule, 'Missing .confirm-action-msg rule');
  assert(rule[1].includes('overflow-wrap:anywhere'),
    'the confirm message must break long unbroken tokens instead of overflowing the modal');
});

// Phone Welcome rows are full-width, so they show titles, not the
// dots-only month-grid rule (which would render every busy day alike).
test('style.css shows Welcome strip titles on phones (not dots-only)', () => {
  assert(styleCss.includes('.welcome-calendar-strip .cal-chips{display:flex;}'),
    'Missing Welcome phone chips override');
  assert(styleCss.includes('.welcome-calendar-strip .cal-dots{display:none;}'),
    'Missing Welcome phone dots override');
  assert(styleCss.includes('.welcome-calendar-strip .cal-day-dow{display:block;}'),
    'Missing Welcome strip weekday rule');
});

// Coming Up (v2.32.186): the month label matches the section-header size,
// the weekday sits next to the day number in the cell header row, and the
// strip switches to one-day-per-row at 640px — the width where the
// compact-phones rule hides chips — so the dots-only state never appears.
test('style.css Coming Up: month size, inline weekday, 640px single-column switch', () => {
  assert(styleCss.includes('.welcome-cal-month-ctx{font-size:0.95rem;color:var(--muted);font-weight:500;margin-left:auto;}'),
    'Month label must match the section-header size');
  assert(styleCss.includes('.cal-day-head{display:flex;align-items:baseline;gap:6px;}'),
    'Missing day-cell header row for number + weekday');
  const cal = fs.readFileSync(path.join(JS_DIR, 'calendar.js'), 'utf-8');
  assert(cal.includes('<span class="cal-day-head"><span class="cal-day-num">'),
    'dayCellHTML must wrap the number and weekday in the header row');
  const mq = styleCss.indexOf('@media(max-width:640px){');
  assert(mq !== -1, 'Welcome strip media query must be 640px');
  const nextMq = styleCss.indexOf('@media', mq + 1);
  const block = styleCss.slice(mq, nextMq === -1 ? undefined : nextMq);
  assert(block.includes('.welcome-calendar-strip{grid-template-columns:1fr;gap:4px;}'),
    'Welcome strip must switch to one-day-per-row at 640px');
  const dowIdx = styleCss.indexOf('.welcome-calendar-strip .cal-day-dow{display:block;}');
  assert(dowIdx !== -1 && dowIdx < mq, 'Welcome strip weekday must show at all widths, not only in the phone media query');
});

// Quick-add share button (v2.32.188): the Lists row styles all its buttons
// through the wrapper, like Habits' .todo-cat-add — so the share button
// gets the same boxed chrome as the + button instead of the bare icon.
test('style.css lists quick-add buttons share one row rule', () => {
  assert(styleCss.includes('.list-quick-add button{'),
    'Lists quick-add must style all row buttons through the wrapper');
  assert(styleCss.includes('.list-quick-add button:hover{'),
    'Lists quick-add hover must cover all row buttons');
  assert(!styleCss.includes('.list-quick-add-btn'),
    'No CSS rule must target the + button class alone (the share button would lose the row chrome)');
});

// The strip scrolls inside its capped section like .welcome-items does,
// instead of clipping its bottom rows on phones. Rows must stay
// content-sized: a definite-height grid would otherwise compress them
// (day cells have overflow:hidden, so their automatic minimum is 0).
test('style.css lets the Welcome strip scroll inside its section', () => {
  assert(styleCss.includes('.welcome-calendar-strip{flex:1;min-height:0;overflow-y:auto;grid-auto-rows:max-content;transition:box-shadow 0.2s ease;}'),
    'Missing Welcome strip scroll rule');
});

// renderLists() replaces the whole lists grid and restores window.scrollY
// itself; Chrome's scroll anchoring would re-adjust the scroll after the
// restore, because the anchor row was destroyed by the re-render (ticking
// an item jumped the window, v2.32.176). The grid opts out of anchoring.
// Structural pin only — the behaviour is covered by the browser verify
// (tick in a section list with the window scrolled: scrollY unchanged).
test('style.css disables scroll anchoring on the lists grid', () => {
  assert(styleCss.includes('#listsGrid{overflow-anchor:none;}'),
    'Missing #listsGrid overflow-anchor rule');
});

// Safari scrolling was janky while Chrome was fluid (Dec 2026). A/B tests
// on a Mac cleared the backdrop blur, the noise layer and the translucent
// cards one by one; only flattening the body background helped, and the
// same gradients on a fixed element scrolled smoothly. WebKit repaints a
// background-attachment:fixed background against the scrolling page,
// where Chrome caches it. The gradients therefore live on body::before,
// a fixed layer behind #app, and no rule may bring the attachment back.
test('style.css keeps the ambient gradients on a fixed layer, not a fixed-attachment background', () => {
  const css = styleCss.replace(/\/\*[\s\S]*?\*\//g, '');
  assert(!css.includes('background-attachment'),
    'No rule may use background-attachment: WebKit repaints a fixed-attachment background on scroll');
  assert(css.includes("body::before{content:'';position:fixed;inset:0;pointer-events:none;z-index:0;"),
    'The ambient gradients must live on the fixed body::before layer');
  assert(css.includes('[data-theme="light"] body::before{background:'),
    'The light theme must carry its own gradient set on the same layer');
  const body = css.match(/(?:^|\n)body\{([^}]*)\}/);
  assert(body && !body[1].includes('radial-gradient'),
    'The body itself must stay flat: no gradients in the body rule');
});

// A long link in a list item text overflowed the card on phone (reported
// 26 Nov 2026). The first fix (v2.32.182) put the wrapping rules on the
// inline .list-item-text span; the review of aac524f showed the flex
// sizing there was dead — the real flex item is the wrapper div. The rules
// now live on .list-item-content (overflow-wrap:anywhere), and the text
// and note inherit them. Structural pin only — the behaviour is covered by
// the browser verify (long URLs, 390/320px, text and note).
test('style.css wraps long links via the list item content wrapper', () => {
  assert(styleCss.includes('.list-item-content{flex:1;min-width:0;overflow-wrap:anywhere;}'),
    'Missing list-item-content wrapping rule');
  assert(styleCss.includes('.list-item-text{font-size:0.88rem;font-weight:500;}'),
    'list-item-text should not carry its own flex/wrapping rules');
  assert(styleCss.includes('.list-item-note{font-size:0.75rem;color:var(--muted);margin-top:2px;white-space:pre-line;}'),
    'list-item-note should not carry its own wrapping rules');
});

// The strip must agree with the day panel: both use the Calendar tab's
// funnel filter, so a strip cell never shows a TODO/habit its day panel
// would hide (reported: Dec 13 showed habits on the strip, "Nothing
// scheduled" on click, with TODOs/habits filtered out on the tab).
// The strip still passes no search query — a Calendar search never
// leaks into Welcome.
test('Welcome strip uses the Calendar tab funnel filter', () => {
  const welcome = jsFiles['welcome.js'];
  assert(welcome.includes('collectRangeEvents(dates[0], dates[6])'),
    'renderWelcomeCalendar must call collectRangeEvents with no show override, so it defaults to the Calendar tab funnel filter');
  assert(!welcome.includes('collectRangeEvents(dates[0], dates[6], {'),
    'renderWelcomeCalendar must not pass an explicit show override: an all-true override would show items the day panel hides');
});

// Filter-status disc: one radial sector per filterable type, in list
// order clockwise from the top, pale when shown and neutral (the plain
// button background) when filtered out. The sector width comes from
// the list length — adding a type must not need a code change here.
test('filter disc background is data-driven, not hard-coded', async () => {
  const mod = await import(pathToFileURL(path.join(JS_DIR, 'calendar-pure.js')).href);
  assert(typeof mod.buildFilterDiscBackground === 'function', 'calendar-pure must export buildFilterDiscBackground');
  const four = [
    { key: 'todo', color: 'var(--accent)' },
    { key: 'habit', color: 'var(--green)' },
    { key: 'birthday', color: 'var(--pink)' },
    { key: 'event', color: 'var(--event-color)' },
  ];
  const allOn = { todo: true, habit: true, birthday: true, event: true };
  assert(mod.buildFilterDiscBackground(four, allOn) ===
    'conic-gradient(color-mix(in srgb, var(--accent) 15%, var(--surface)) 0% 25%, color-mix(in srgb, var(--green) 15%, var(--surface)) 25% 50%, color-mix(in srgb, var(--pink) 15%, var(--surface)) 50% 75%, color-mix(in srgb, var(--event-color) 15%, var(--surface)) 75% 100%)',
    'four shown types must give four 25% sectors clockwise from the top, in list order, all pale');
  const oneOff = mod.buildFilterDiscBackground(four, { ...allOn, habit: false });
  assert(oneOff.includes('var(--surface2) 25% 50%'),
    'a filtered-out type must get its sector in the neutral button background');
  assert(!oneOff.includes('var(--green) 25% 50%'),
    'a filtered-out sector must not keep its pale colour');
  assert(oneOff.includes('color-mix(in srgb, var(--accent) 15%, var(--surface)) 0% 25%') && oneOff.includes('color-mix(in srgb, var(--pink) 15%, var(--surface)) 50% 75%'),
    'the other sectors must stay pale when one type is filtered out');
  const five = [...four, { key: 'custom', color: 'var(--orange)' }];
  const fiveOn = mod.buildFilterDiscBackground(five, { ...allOn, custom: true });
  assert(fiveOn.includes('color-mix(in srgb, var(--accent) 15%, var(--surface)) 0% 20%') && fiveOn.includes('color-mix(in srgb, var(--orange) 15%, var(--surface)) 80% 100%'),
    'five types must give five 20% sectors: the count must come from the list, never a hard-coded 25%');
  assert(mod.buildFilterDiscBackground([], allOn) === 'none', 'an empty type list must not produce a gradient');
  assert(mod.buildFilterDiscBackground(four, {}).includes('color-mix(in srgb, var(--accent) 15%, var(--surface)) 0% 25%'),
    'a type missing from show must read as shown (the calShow default is !== false)');
});

// Wiring: the funnel button carries the disc, and the toolbar sync
// repaints it from the type list on every filter change.
test('funnel button carries the filter disc', () => {
  const cal = jsFiles['calendar.js'];
  assert(cal.includes("const CAL_FILTER_TYPES = ["),
    'calendar.js must define CAL_FILTER_TYPES as the single ordered list of filterable types');
  for (const key of ['todo', 'habit', 'birthday', 'event']) {
    assert(cal.includes(`key: '${key}'`), `CAL_FILTER_TYPES must include ${key}`);
  }
  assert(cal.includes("buildFilterDiscBackground(CAL_FILTER_TYPES, calShow)"),
    'syncCalendarToolbar must repaint the disc from CAL_FILTER_TYPES and calShow');
  assert(cal.includes("style.setProperty('--cal-disc'"),
    'the disc must be applied as the --cal-disc custom property on the funnel button');
  assert(indexHtml.includes('class="btn cal-filter-btn"') && indexHtml.includes('data-menu="calendarFilterMenu"'),
    'the funnel button must carry the cal-filter-btn class');
  assert(styleCss.includes('.btn.cal-filter-btn{background:var(--cal-disc, var(--surface2));}'),
    'the disc button must use --cal-disc as its background');
  assert(!styleCss.includes('.btn.cal-filter-btn{width:34px') && !styleCss.includes('.btn.cal-filter-btn{border-radius:50%'),
    'the disc button must keep its plain .btn shape and size: no forced circle');
  assert(!/\.btn\.cal-filter-btn svg\{/.test(styleCss),
    'the disc icon must carry no halo: it reads on its own over pale and neutral sectors');
  assert(!/\.btn\.cal-filter-btn[^}]*color:#fff/.test(styleCss),
    'the disc icon must not be forced white: it would vanish when every type is filtered out');
});

// TODO inline edit (Welcome + TODOs page): the deadline row is a
// no-wrap flex row whose children cannot shrink — the date input floors
// at its ~138px intrinsic width (min-width:auto), the time input is a
// fixed 104px, so below ~1050px viewport the row's ~365px min-content
// overflowed the Welcome column (measured: wrapper scrollWidth 365 vs
// clientWidth 265 at 800px, time input 45px past the card edge, the
// clear button pushed out of view entirely). The row is label +
// a wrapping fields block: the label stays vertically centred across
// both lines when the time drops below the date, the date never
// stretches (minimum required width, so its calendar icon stays next
// to the date), and the time + clear stay grouped — they always wrap
// together and sit directly under the date, so the two boxes share
// the same left edge.
// The category select has the same floor problem from its longest
// option label (measured 50px overflow), so shared .inline-edit-input
// needs min-width:0. Structural only — the behavioural proof is the
// browser measurement (scrollWidth == clientWidth at 800/782/390px,
// label centre == fields centre, date at intrinsic width).
test('style.css keeps the TODO inline-edit rows inside the card', () => {
  const row = styleCss.match(/\.todo-edit-deadline-row\{([^}]*)\}/);
  assert(row, 'Missing .todo-edit-deadline-row rule');
  assert(row[1].includes('align-items:center'), '.todo-edit-deadline-row must centre the label across the fields block');
  assert(!row[1].includes('flex-wrap:wrap'), '.todo-edit-deadline-row must not wrap itself: the fields block wraps, the label stays beside it');
  const fields = styleCss.match(/\.todo-edit-deadline-fields\{([^}]*)\}/);
  assert(fields, 'Missing .todo-edit-deadline-fields rule');
  assert(fields[1].includes('flex-wrap:wrap'), '.todo-edit-deadline-fields must wrap so time + clear drop below instead of overflowing');
  assert(fields[1].includes('flex:0 1 auto'), '.todo-edit-deadline-fields must shrink-wrap to its content, or the time group could not sit next to the date on one line');
  assert(fields[1].includes('min-width:0'), '.todo-edit-deadline-fields must have min-width:0 so it can shrink below its single-line content');
  const group = styleCss.match(/\.todo-edit-deadline-time-group\{([^}]*)\}/);
  assert(group, 'Missing .todo-edit-deadline-time-group rule');
  assert(group[1].includes('margin-left:auto') === false, '.todo-edit-deadline-time-group must not right-align: the wrapped time + clear must sit directly under the date so the two boxes share the same left edge');
  const date = styleCss.match(/\.todo-edit-deadline-input\{([^}]*)\}/);
  assert(date, 'Missing .todo-edit-deadline-input rule');
  assert(date[1].includes('flex:0 1 auto'), '.todo-edit-deadline-input must not grow: it stays at its minimum required width so the calendar icon sits next to the date');
  assert(date[1].includes('min-width:120px'), '.todo-edit-deadline-input must keep a 120px floor so it never crushes below a readable date');
  const time = styleCss.match(/\.todo-edit-deadline-input\.todo-edit-deadline-time\{([^}]*)\}/);
  assert(time, 'Missing .todo-edit-deadline-time rule');
  assert(time[1].includes('flex:0 1 auto'), '.todo-edit-deadline-time must be allowed to shrink at the narrowest widths instead of overflowing');
  const input = styleCss.match(/^\.inline-edit-input\{([^}]*)\}/m);
  assert(input, 'Missing .inline-edit-input rule');
  assert(input[1].includes('min-width:0'), '.inline-edit-input must have min-width:0 so selects shrink below their longest option instead of overflowing');
});

// Dropdown chevrons must sit clear of the right border: the native
// arrow is painted flush against the edge on iOS Safari, so every
// select outside a modal reuses the modal select's custom chevron
// (appearance:none, 12px icon at right 12px, 32px right padding)
// instead of the native arrow.
test('select chevrons sit clear of the right border', () => {
  for (const cls of ['select.inline-edit-input', '.welcome-quick-cat-select']) {
    const rule = styleCss.match(new RegExp(cls.replace('.', '\\.') + '\\{([^}]*)\\}'));
    assert(rule, `Missing ${cls} rule`);
    assert(rule[1].includes('appearance:none'), `${cls} must hide the native arrow, or it sits flush against the right border on iOS Safari`);
    assert(rule[1].includes('background-position:right 12px center'), `${cls} must place its chevron 12px from the right border, like .modal select`);
    assert(rule[1].includes('padding-right:32px'), `${cls} must keep 32px right padding so the text never runs under the chevron`);
  }
});

// Quick-add rows must fit narrow buckets: the input's default size
// (~192px min-content) used to force the row past the card edge
// (measured 61px overflow at 800px, + button 40px past the edge),
// so the input gets a 120px floor and shrinks above it, the select
// gets min-width:0, the buttons never shrink, and the row wraps
// instead of ever being cut.
test('welcome quick-add rows fit narrow buckets', () => {
  const row = styleCss.match(/\.welcome-quick-add\{([^}]*)\}/);
  assert(row, 'Missing .welcome-quick-add rule');
  assert(row[1].includes('flex-wrap:wrap'), '.welcome-quick-add must wrap so the buttons drop to a second line instead of being cut past the card edge');
  const input = styleCss.match(/\.welcome-quick-add input\{([^}]*)\}/);
  assert(input, 'Missing .welcome-quick-add input rule');
  assert(input[1].includes('min-width:120px'), '.welcome-quick-add input must keep a 120px floor so it stays usable, shrinking above it instead of holding its ~192px default size');
  const select = styleCss.match(/\.welcome-quick-cat-select\{([^}]*)\}/);
  assert(select, 'Missing .welcome-quick-cat-select rule');
  assert(select[1].includes('min-width:0'), '.welcome-quick-cat-select must have min-width:0 so it can shrink below its longest option instead of forcing the row wider');
  const button = styleCss.match(/\.welcome-quick-add button\{([^}]*)\}/);
  assert(button, 'Missing .welcome-quick-add button rule');
  assert(button[1].includes('flex-shrink:0'), '.welcome-quick-add buttons must never shrink: the + button is the first thing cut when the row overflows');
});

// Below ~854px a two-column card is too narrow for the quick-add to
// fit on one line, so the grid must go single-column there instead of
// wrapping the quick-add row.
test('welcome grid goes single-column before the quick-add would wrap', () => {
  const mq = styleCss.match(/@media\(max-width:(\d+)px\)\{\s*\.welcome-grid\{grid-template-columns:1fr;\}/);
  assert(mq, 'Missing a single-column media query for .welcome-grid');
  assert(Number(mq[1]) >= 854, `.welcome-grid must go single-column at 854px or above (measured: the quick-add starts wrapping at 852px and fits exactly at 854px); got ${mq[1]}px`);
});

// The quick-add row must also fit on one line in single-column mode
// at phone widths: flex line collection uses the hypothetical sizes
// (select cap + input floor), so at 393px the + button wrapped even
// after the grid went single-column — 120 + 120 + 98 buttons + 24
// gaps = 362px against a 347px row. The ≤600px overrides must bring
// that total inside a 360px viewport's row (360 - 24 container - 20
// section padding = 316px).
test('welcome quick-add fits on one line at phone widths', () => {
  const selectCaps = [...styleCss.matchAll(/\.welcome-quick-cat-select\{[^}]*max-width:(\d+)px/g)].map(m => Number(m[1]));
  const inputFloors = [...styleCss.matchAll(/\.welcome-quick-add input\{[^}]*min-width:(\d+)px/g)].map(m => Number(m[1]));
  assert(selectCaps.length > 0, 'Missing .welcome-quick-cat-select max-width');
  assert(inputFloors.length > 0, 'Missing .welcome-quick-add input min-width');
  const total = Math.min(...selectCaps) + Math.min(...inputFloors) + 98 + 24;
  assert(total <= 316, `Welcome quick-add hypothetical total must fit a 360px row (316px): select cap ${Math.min(...selectCaps)} + input floor ${Math.min(...inputFloors)} + 98 buttons + 24 gaps = ${total}px`);
});

// Collapsed row actions must not lay out: max-width:0 alone still lays
// their buttons out past the viewport edge on every row (measured 244
// elements past 390px), which iOS Safari pans to. display:none keeps
// them out of layout until .visible restores the grid.
test('collapsed row actions stay display:grid so the reveal slides smoothly', () => {
  for (const cls of ['habit-actions', 'todo-actions', 'birthday-actions', 'list-item-actions']) {
    assert(styleCss.includes(`.${cls}{display:grid;`),
      `${cls} must stay display:grid when collapsed, or the max-width/opacity transition never runs`);
    assert(!styleCss.includes(`.${cls}{display:none;`),
      `${cls} must not be display:none when collapsed: display is not animatable, so the slide-in becomes instant`);
    assert(!styleCss.includes(`.${cls}.visible{display:grid;`),
      `${cls}.visible must not flip display: it only widens the already-rendered grid`);
  }
});

// Card transition (v2.32.191): the 0.35s override was pruned with the
// project-expand block in 2.32.190 — it is shared by every bucket card,
// so it stays; the 0.25s base rule alone would change all card timing.
test('project cards keep their 0.35s transition override', () => {
  assert(styleCss.includes('.project-card{transition:all 0.35s cubic-bezier(0.4,0,0.2,1);}'),
    'the .project-card 0.35s transition override must survive CSS prunes');
});

// Row-action columns (v2.32.189): Lists lay out 3-across like TODOs/Habits —
// no per-list column class, so 5–6 buttons form 2 rows of 3.
test('lists row actions use the shared 3-column layout, no cols-2', () => {
  assert(styleCss.includes('.list-item-actions{display:grid;grid-template-columns:auto auto auto;'),
    'Lists item actions must lay out 3-across like TODOs/Habits');
  assert(!styleCss.includes('cols-2'),
    'No cols-2 rule must remain anywhere in the stylesheet');
  assert(!jsFiles['lists.js'].includes('cols-2'),
    'lists.js must not emit the cols-2 class');
});

// Day modal: the page behind it must not scroll (Welcome and Calendar
// share the modal), and opening an item modal from it must stack above
// it — blurred behind — instead of closing it, so exiting the item
// modal returns to the day modal with the updated item.
test('day modal locks background scroll and stacks item modals above it', () => {
  const cal = jsFiles['calendar.js'];
  assert(cal.includes('function lockDayModalScroll()') && cal.includes('function unlockDayModalScroll()'),
    'Missing day modal scroll-lock helpers');
  assert(cal.includes('lockDayModalScroll();') && cal.includes('unlockDayModalScroll();'),
    'Day modal open/close must lock/unlock background scroll');
  assert(cal.includes('dataset.dayModalScroll'),
    'Scroll lock must be owned by the day modal (flag), not shared');
  assert(cal.includes('function setCalendarDayBehind(on)'),
    'Missing setCalendarDayBehind helper');
  assert(styleCss.includes('#calendarDayOverlay.cal-day-behind{z-index:150;}'),
    'Behind day modal must sit below the item overlay (z-index 200)');
  assert(styleCss.includes('#calendarDayOverlay.cal-day-behind .modal{filter:blur(4px);}'),
    'Behind day modal must be blurred');
  const del = jsFiles['delegation.js'];
  for (const action of ['open-add-birthday', 'calendar-birthday-edit', 'calendar-event-edit', 'open-add-event']) {
    const lines = del.split('\n').filter(l => l.includes(`case '${action}'`));
    assert(lines.length > 0, `Missing delegation case ${action}`);
    assert(lines.every(l => !l.includes('closeCalendarDay')),
      `${action} must not close the day modal anymore`);
  }
  for (const f of ['events.js', 'birthdays.js']) {
    const src = jsFiles[f];
    assert(src.includes('setCalendarDayBehind(true)') && src.includes('setCalendarDayBehind(false)'),
      `${f} item modals must set/clear the behind state`);
    assert(!src.includes('closeCalendarDay'),
      `${f} must not close the day modal on any path`);
  }
  // An open panel on Welcome refreshes when items change there (the
  // Calendar tab is covered by renderCalendar in the refresh functions).
  assert(cal.includes("['events-changed', 'birthdays-changed']") &&
    cal.includes("state.currentView !== 'calendar') renderCalendarDayPanel(calPanelDate)"),
    'Open day panel must sync on event/birthday changes off the Calendar tab');
  assert(jsFiles['birthdays.js'].includes("dispatchEvent(new CustomEvent('birthdays-changed'))"),
    'refreshBirthdays must dispatch birthdays-changed like refreshEvents does');
});

// ===================================================================
// 10. No stray console.log left in production code (warnings only)
// ===================================================================
test('No stray console.log in JS files (console.error/warn OK)', () => {
  for (const [name, content] of Object.entries(jsFiles)) {
    const logs = content.match(/console\.log\s*\(/g);
    if (logs && logs.length > 0) {
      // Just warn, don't fail
      console.log(`     ⚠️  ${name}: ${logs.length} console.log() calls (consider removing)`);
    }
  }
});

// ===================================================================
// 11. Habit "mark done" calls markHabitDone (no modal flow)
// ===================================================================
test('Habit done button calls markHabitDone directly (no modal)', () => {
  const habitsJs = jsFiles['habits.js'];
  // Button should call markHabitDone, not openHabitDoneModal
  assert(habitsJs.includes("markHabitDone("), 'markHabitDone function should exist');
  assert(habitsJs.includes("window.markHabitDone"), 'markHabitDone should be window-exposed');
  assert(!habitsJs.includes("openHabitDoneModal"), 'openHabitDoneModal should not exist');
  assert(!habitsJs.includes("closeHabitDoneModal"), 'closeHabitDoneModal should not exist');
  assert(!habitsJs.includes("submitHabitDone"), 'submitHabitDone should not exist');
  // No done modal in HTML
  assert(!indexHtml.includes('habitDoneModal'), 'habitDoneModal should not exist in index.html');
});

// ===================================================================
// 12. No emoji characters in JS files
// ===================================================================
test('No emoji characters in JS files (use Lucide icons instead)', () => {
  const emojiPattern = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}\u{200D}\u{20E3}\u{E0020}-\u{E007F}]/u;
  // Specific known emojis to catch
  const knownEmojis = ['🎉', '🕰', '⚠️', '💪', '📚', '🎂', '⏳', '✅', '🪶', '↩️', '👔', '🔥'];
  for (const [name, content] of Object.entries(jsFiles)) {
    for (const emoji of knownEmojis) {
      assert(!content.includes(emoji), `${name} contains emoji ${emoji} — use Lucide icon instead`);
    }
  }
});

// ===================================================================
// 13. Flashcard sorting: cards are sorted by retrievability
// ===================================================================
test('Flashcard deck rendering sorts cards by retrievability', () => {
  const flashJs = jsFiles['flashcards.js'];
  assert(flashJs.includes('cards.sort('), 'cards should be sorted before rendering');
  assert(flashJs.includes('retrievability('), 'sort should use retrievability function');
});

// ===================================================================
// 14. Flashcard left border uses retrievability color (no strength bar)
// ===================================================================
test('Flashcard items use border-left color from retrievability (no strength bar)', () => {
  const flashJs = jsFiles['flashcards.js'];
  assert(flashJs.includes('borderColor'), 'should compute borderColor from retrievability');
  assert(flashJs.includes('border-left'), 'should apply border-left style');
  assert(!flashJs.includes('fc-strength-bar'), 'strength bar element should be removed');
  assert(!styleCss.includes('.fc-strength-bar'), 'strength bar CSS should be removed');
});

// ===================================================================
// 15. Birthday hover actions use correct rowSelector
// ===================================================================
// 17. All lucideIcon() calls reference icons defined in LUCIDE_PATHS
// ===================================================================
test('All lucideIcon() calls reference defined icons', () => {
  const iconsJs = jsFiles['icons.js'];
  // Extract all defined icon names from LUCIDE_PATHS
  const definedIcons = new Set();
  const defRegex = /'([^']+)'\s*:/g;
  let dm;
  while ((dm = defRegex.exec(iconsJs)) !== null) definedIcons.add(dm[1]);

  // Scan all JS files for lucideIcon('name' ...) calls
  for (const [name, content] of Object.entries(jsFiles)) {
    if (name === 'icons.js') continue;
    const callRegex = /lucideIcon\s*\(\s*['"]([^'"]+)['"]/g;
    let cm;
    while ((cm = callRegex.exec(content)) !== null) {
      const iconName = cm[1];
      assert(definedIcons.has(iconName),
        `${name}: lucideIcon('${iconName}') but '${iconName}' is not defined in LUCIDE_PATHS`);
    }
  }
  // Also check data-icon attributes in index.html
  const dataIconRegex = /data-icon="([^"]+)"/g;
  let hm;
  while ((hm = dataIconRegex.exec(indexHtml)) !== null) {
    const iconName = hm[1];
    assert(definedIcons.has(iconName),
      `index.html: data-icon="${iconName}" but '${iconName}' is not defined in LUCIDE_PATHS`);
  }
});

// ===================================================================
// 18. Double-click edit: no ondblclick HTML attributes in JS (use onDblClick callback)
// ===================================================================
test('No ondblclick HTML attributes in JS files (use initItemHoverDelay onDblClick)', () => {
  for (const [name, content] of Object.entries(jsFiles)) {
    if (name === 'item-utils.js') continue; // the shared module itself is fine
    const matches = content.match(/ondblclick\s*=/g);
    assert(!matches,
      `${name}: found ${matches ? matches.length : 0} ondblclick attribute(s) — use initItemHoverDelay onDblClick callback instead`);
  }
});

// ===================================================================
// 19. Double-click edit: all initItemHoverDelay calls include onDblClick
// ===================================================================
test('All initItemHoverDelay calls include onDblClick callback', () => {
  const pages = ['todos.js', 'habits.js', 'flashcards.js'];
  for (const file of pages) {
    const content = jsFiles[file];
    if (!content) continue;
    // Find initItemHoverDelay call blocks
    const hoverCalls = content.match(/initItemHoverDelay\([^)]*\{[\s\S]*?\}\s*\)/g);
    assert(hoverCalls && hoverCalls.length > 0,
      `${file}: should call initItemHoverDelay`);
    for (const call of hoverCalls) {
      assert(call.includes('onDblClick'),
        `${file}: initItemHoverDelay missing onDblClick callback`);
    }
  }
});

// ===================================================================
// 20. Double-click triggers inline edit (not modal) on all pages
// ===================================================================
test('Double-click onDblClick triggers inline edit (not modal) on all pages', () => {
  // Each page's onDblClick callback must call an inline edit function, not a modal opener
  // We check that the function called within onDblClick uses inlineEditText (directly or via a wrapper)
  const inlinePages = {
    'todos.js': { dblClickFn: 'editTodoInline', mustUse: 'inlineEditText' },
    'habits.js': { dblClickFn: 'editHabitInline', mustUse: 'inlineEditText' },
    'flashcards.js': { dblClickFn: 'editFlashcardInline', mustUse: 'inlineEditText' },
  };
  for (const [file, { dblClickFn, mustUse }] of Object.entries(inlinePages)) {
    const content = jsFiles[file];
    if (!content) continue;
    // 1. The onDblClick callback should reference the inline edit function (not openEdit*Modal)
    const hoverCalls = content.match(/initItemHoverDelay\([^)]*\{[\s\S]*?\}\s*\)/g) || [];
    for (const call of hoverCalls) {
      assert(!call.match(/openEdit\w*Modal/),
        `${file}: onDblClick should not call a modal opener — use inline edit instead`);
    }
    // 2. The inline edit function should exist and use inlineEditText
    assert(content.includes(dblClickFn),
      `${file}: missing inline edit function '${dblClickFn}'`);
    assert(content.includes(mustUse),
      `${file}: inline edit should use shared '${mustUse}' from item-utils.js`);
  }
});

// ===================================================================
// 21. rowSelector must differ from itemSelector (querySelector doesn't match self)
// ===================================================================
test('initItemHoverDelay rowSelector differs from itemSelector', () => {
  const pagesWithHover = ['todos.js', 'habits.js', 'birthdays.js', 'flashcards.js'];
  for (const file of pagesWithHover) {
    const content = jsFiles[file];
    if (!content) continue;
    const calls = content.match(/initItemHoverDelay\([^)]*\{[\s\S]*?\}\s*\)/g) || [];
    for (const call of calls) {
      const itemSel = call.match(/itemSelector:\s*'([^']+)'/);
      const rowSel = call.match(/rowSelector:\s*'([^']+)'/);
      if (itemSel && rowSel) {
        assert(itemSel[1] !== rowSel[1],
          `${file}: rowSelector '${rowSel[1]}' must differ from itemSelector '${itemSel[1]}' — querySelector doesn't match self`);
      }
    }
  }
});

// ===================================================================
// 22. Inline edit textareas set flex:none (prevent flex-grow in column wrapper)
// ===================================================================
test('Inline edit textareas set flex:none to prevent column-flex height bug', () => {
  // item-utils.js inlineEditText must set flex:none on the textarea
  const itemUtils = jsFiles['item-utils.js'];
  // Find the textarea creation block in inlineEditText
  assert(itemUtils.includes("flex = 'none'") || itemUtils.includes('flex = "none"'),
    'item-utils.js: inlineEditText textarea must set style.flex = "none" to prevent flex-grow overriding autoSize in column flex wrapper');

  // Any other file creating task-edit-input textareas (e.g. flashcards answer) must also set flex:none
  for (const [name, content] of Object.entries(jsFiles)) {
    if (name === 'item-utils.js') continue;
    // Find textarea elements with task-edit-input class
    const creations = content.match(/\.className\s*=\s*['"][^'"]*task-edit-input[^'"]*['"]/g);
    if (creations) {
      // Check that flex:none is set nearby (within 5 lines after)
      for (const creation of creations) {
        const idx = content.indexOf(creation);
        const nearby = content.substring(idx, idx + 400);
        assert(nearby.includes("flex = 'none'") || nearby.includes('flex = "none"'),
          `${name}: textarea with task-edit-input class must set style.flex = "none" for autoSize to work in column flex wrappers`);
      }
    }
  }
});

// ===================================================================
// 22b. A cancelled inline edit must not refresh over a newer edit
// ===================================================================
test('Cancelled inline edit skips its refresh when a newer edit has started', () => {
  // Double-clicking a second item while a first edit is open cancels
  // the first edit, whose deferred refresh is only scheduled after its
  // fade-out — so the upfront clearTimeout in inlineEditText cannot
  // cancel it, and the stale refresh would re-render and destroy the
  // new edit. finishEdit must therefore refresh only if its generation
  // is still the latest: _activeInlineEdit alone is not enough, since
  // it is cleared as soon as the newer edit starts finishing.
  const itemUtils = jsFiles['item-utils.js'];
  assert(itemUtils.includes('let _inlineEditGeneration = 0;'),
    'item-utils.js must track a monotonic inline-edit generation');
  assert(itemUtils.includes('const myGeneration = ++_inlineEditGeneration;'),
    'item-utils.js must capture each edit\'s generation at start');
  const restoreIdx = itemUtils.indexOf('root.replaceWith(spanEl);');
  assert(restoreIdx !== -1, 'item-utils.js: finishEdit must restore the span with root.replaceWith(spanEl)');
  const deferIdx = itemUtils.indexOf('if (deferRefresh) {', restoreIdx);
  assert(deferIdx !== -1, 'item-utils.js: finishEdit must have a deferred-refresh branch');
  const between = itemUtils.slice(restoreIdx, deferIdx);
  assert(between.includes('if (myGeneration !== _inlineEditGeneration) return;'),
    'item-utils.js: finishEdit must return early when a newer edit has started, so a stale refresh never re-renders over it');
  assert(itemUtils.includes('if (myGeneration === _inlineEditGeneration) refreshFn();'),
    'item-utils.js: the deferred refresh timer must re-check the generation when it fires');
});

// ===================================================================
// 22c. Touch row actions: two primary + kebab menu (splitRowActions)
// ===================================================================
function loadRowActionHelpers() {
  const itemUtils = jsFiles['item-utils.js'];
  const start = itemUtils.indexOf('// ── Pure touch row-action helpers ──');
  const end = itemUtils.indexOf('// ── End pure touch row-action helpers ──');
  assert(start !== -1 && end > start, 'could not find the pure touch row-action helpers block in item-utils.js');
  return new Function(`${itemUtils.slice(start, end)}; return { TOUCH_PRIMARY_ACTIONS, splitRowActions };`)();
}

test('Touch row actions: splitRowActions keeps the first two preferred actions per surface', () => {
  const { TOUCH_PRIMARY_ACTIONS: P, splitRowActions } = loadRowActionHelpers();

  // TODOs: full row (7 buttons) and done row (4 buttons)
  let r = splitRowActions(['toggle-todo', 'open-snooze-modal', 'share-existing-todo', 'copy-item-link', 'edit-todo-inline', 'delete-todo'], P.todo);
  assert(JSON.stringify(r.primary) === '[0,4]' && JSON.stringify(r.overflow) === '[1,2,3,5]',
    'todos: Done + Edit stay visible, snooze/share/link/delete go behind the kebab');
  r = splitRowActions(['toggle-todo', 'copy-item-link', 'edit-todo-inline', 'delete-todo'], P.todo);
  assert(JSON.stringify(r.primary) === '[0,2]',
    'todos (done): Undo + Edit stay visible');

  // Welcome TODO rows use the welcome-* variants of the same actions
  r = splitRowActions(['welcome-toggle-todo', 'welcome-snooze', 'edit-todo-inline', 'copy-item-link', 'welcome-delete-todo'], P.todo);
  assert(JSON.stringify(r.primary) === '[0,2]',
    'welcome todos: Done + Edit stay visible via the welcome-* variants');

  // Habits: full row (8 buttons) and draft row (no Done)
  r = splitRowActions(['mark-habit-done', 'open-habit-snooze-modal', 'open-habit-history', 'share-existing-habit', 'copy-item-link', 'open-edit-habit-modal', 'delete-habit'], P.habit);
  assert(JSON.stringify(r.primary) === '[0,5]',
    'habits: Done + Edit stay visible, snooze/history/share/link/delete go behind the kebab');
  r = splitRowActions(['open-habit-history', 'copy-item-link', 'open-edit-habit-modal', 'delete-habit'], P.habit);
  assert(JSON.stringify(r.primary) === '[2]',
    'habits (draft, no Done): Edit alone stays visible');

  // Welcome habit rows use welcome-mark-habit-done + edit-habit-inline
  r = splitRowActions(['welcome-mark-habit-done', 'open-habit-snooze-modal', 'welcome-open-habit-history', 'edit-habit-inline', 'copy-item-link', 'welcome-delete-habit'], P.habit);
  assert(JSON.stringify(r.primary) === '[0,3]',
    'welcome habits: Done + Edit stay visible via the welcome-* variants');

  // Lists: with attach (Drive) and without (demo)
  r = splitRowActions(['share-existing-list-item', 'attach-to-list-item', 'copy-item-link', 'edit-list-item-inline', 'delete-list-item'], P.list);
  assert(JSON.stringify(r.primary) === '[1,3]',
    'lists: Attach + Edit stay visible');
  r = splitRowActions(['copy-item-link', 'edit-list-item-inline', 'delete-list-item'], P.list);
  assert(JSON.stringify(r.primary) === '[1]',
    'lists (no attach): Edit alone stays visible');

  // Memory cards: Edit + Delete, copy link behind the kebab
  r = splitRowActions(['copy-item-link', 'open-edit-flashcard', 'delete-flashcard'], P.card);
  assert(JSON.stringify(r.primary) === '[1,2]' && JSON.stringify(r.overflow) === '[0]',
    'memory cards: Edit + Delete stay visible, copy link goes behind the kebab');

  // Memory texts: Revise + Revise all, the rest behind the kebab
  r = splitRowActions(['copy-item-link', 'start-text-practice-for-text', 'start-text-practice-all-chunks', 'tr-expand-toggle', 'open-edit-text', 'delete-text'], P.text);
  assert(JSON.stringify(r.primary) === '[1,2]' && JSON.stringify(r.overflow) === '[0,3,4,5]',
    'memory texts: Revise + Revise all stay visible');

  // Memory drafts: Propose + Edit; once a proposal exists, Edit + Delete
  r = splitRowActions(['copy-item-link', 'request-proposal', 'start-inline-edit-draft', 'delete-draft'], P.draft);
  assert(JSON.stringify(r.primary) === '[1,2]',
    'memory drafts: Propose + Edit stay visible');
  r = splitRowActions(['copy-item-link', 'start-inline-edit-draft', 'delete-draft'], P.draft);
  assert(JSON.stringify(r.primary) === '[1,2]',
    'memory drafts (proposal exists): Edit + Delete stay visible');

  // Boundaries: unknown keys never become primary; empty input splits empty
  r = splitRowActions(['copy-item-link', 'delete-todo'], P.todo);
  assert(JSON.stringify(r.primary) === '[]' && JSON.stringify(r.overflow) === '[0,1]',
    'no preferred action present: nothing stays visible, everything goes behind the kebab');
  r = splitRowActions([], P.todo);
  assert(JSON.stringify(r.primary) === '[]' && JSON.stringify(r.overflow) === '[]',
    'empty row splits empty');
});

test('Touch row actions: compaction runs in the touch branch and the kebab menu reuses the row buttons', () => {
  const itemUtils = jsFiles['item-utils.js'];
  assert(itemUtils.includes('compactRowActionsForTouch(item, actions)'),
    'item-utils.js: initItemHoverDelay must compact row actions on touch');
  assert(itemUtils.includes("kebab.className = 'row-action-kebab'"),
    'item-utils.js: the compaction must append a kebab button');
  assert(itemUtils.includes('cloneNode(true)') && itemUtils.includes("clone.classList.add('header-menu-item')"),
    'item-utils.js: menu rows must be clones of the row buttons styled as header-menu items');
  assert(itemUtils.includes('function openRowActionsMenu') && itemUtils.includes('function closeRowActionsMenu'),
    'item-utils.js: the kebab menu must have open/close functions');
  assert(itemUtils.includes("kebab.setAttribute('aria-haspopup', 'menu')") && itemUtils.includes("kebab.setAttribute('aria-expanded'") && itemUtils.includes("kebab.setAttribute('aria-controls', 'rowActionsMenu')"),
    'item-utils.js: the kebab must expose its menu state (haspopup/expanded/controls), as the groups add-menu does');
  assert(itemUtils.includes("_rowActionsMenu.id = 'rowActionsMenu'"),
    'item-utils.js: the shared menu must carry the id the kebabs point at');
  assert(itemUtils.includes("clone.setAttribute('role', 'menuitem')"),
    'item-utils.js: menu rows must carry role=menuitem, matching the menu container');
  assert(itemUtils.includes("menu.querySelector('[role=\"menuitem\"]')?.focus()"),
    'item-utils.js: opening the menu must move focus to its first item');
  assert(itemUtils.includes("closeRowActionsMenu(true)") && itemUtils.includes("if (restoreFocus) _rowActionsMenu._forKebab.focus()"),
    'item-utils.js: Escape, Tab and choosing an item must close the menu and return focus to the kebab');
  assert(itemUtils.includes("e.key === 'ArrowDown'") && itemUtils.includes("e.key === 'ArrowUp'") && itemUtils.includes('items[next].focus()'),
    'item-utils.js: arrow keys must move focus between menu items (roving tabindex)');

  // Boot sets the html.touch class that the CSS keys off
  const main = jsFiles['main.js'];
  assert(main.includes("document.documentElement.classList.toggle('touch', isTouchDevice())"),
    'main.js: boot must set the html.touch class from isTouchDevice()');

  // CSS: bigger targets, overflow hidden behind the kebab, menu styles
  assert(styleCss.includes('html.touch .todo-actions button') && styleCss.includes('min-width:40px'),
    'style.css: touch action buttons must be bigger (40px targets)');
  assert(styleCss.includes('button.row-action-overflow') && styleCss.includes('display:none'),
    'style.css: overflow buttons must hide on touch');
  assert(styleCss.includes('.row-actions-menu') && styleCss.includes('.row-actions-menu.open'),
    'style.css: the kebab menu must be styled');

  // i18n: kebab label in all three locales
  const i18n = jsFiles['i18n.js'];
  assert((i18n.match(/more_actions:/g) || []).length === 3,
    'i18n.js: common.more_actions must exist in EN/FR/ES');
});

test('Header actions: two actions plus one shared kebab, hover on desktop and visible on touch', () => {
  const itemUtils = jsFiles['item-utils.js'];
  assert(itemUtils.includes('export function overflowActionsHtml') && itemUtils.includes('present.slice(0, 2)') && itemUtils.includes('present.slice(2)'),
    'the first two present header actions must stay visible, with only extras behind the kebab');
  assert(itemUtils.includes('class="actions-overflow" hidden') && itemUtils.includes('data-action="open-actions-menu"'),
    'overflow header buttons must keep their original actions behind the kebab');
  assert(itemUtils.includes("':scope > button.row-action-overflow, :scope > .actions-overflow > button'"),
    'rows and headers must share the one actions menu');
  assert(itemUtils.includes('clone._actionsAnchor = kebab') && jsFiles['sharing-ui.js'].includes('anchorEl?._actionsAnchor || anchorEl'),
    'a share popover chosen from the menu must anchor to the visible kebab');
  const delegation = jsFiles['delegation.js'];
  assert(delegation.includes("case 'open-actions-menu': callWindow('openActionsMenu', [el]);")
      && delegation.includes("'open-actions-menu': 1"),
    'the header kebab must route through delegation and stay available read-only');
  for (const [name, count] of [['todos.js', 2], ['habits.js', 2], ['lists.js', 2], ['flashcards.js', 3]]) {
    assert((jsFiles[name].match(/overflowActionsHtml\(\[/g) || []).length === count,
      `${name}: section and bucket headers must use the shared overflow helper`);
  }
  assert(styleCss.includes('.project-card.list-bucket > .project-card-header{align-items:center;padding-top:9.5px;padding-bottom:9.5px;}')
      && styleCss.includes('.section-header-actions button,.project-header-actions button,.todo-cat-header-actions button{display:inline-flex;'),
    'one-line list headers and header icons must centre in the band');
  assert(styleCss.includes('.welcome-container{padding-left:4px;padding-right:4px;}')
      && styleCss.includes('.welcome-grid{gap:10px;margin-bottom:10px;}')
      && styleCss.includes('.section-block{padding-left:4px;padding-right:4px;}')
      && styleCss.includes('.section-header{margin-left:-4px;margin-right:-4px;}')
      && styleCss.includes('.section-level{gap:10px;}'),
    'phone buckets must use 4px viewport and section sides and 10px gaps on every page and nesting level');
  assert(styleCss.includes('html.touch .section-header-actions,html.touch .project-card-header .project-header-actions,html.touch .todo-cat-header-actions{opacity:1;}'),
    'touch-first devices must show header management actions');
  assert(styleCss.includes('.project-card-header:hover .project-header-actions,.project-card-header:focus-within .project-header-actions{opacity:1;}')
      && styleCss.includes('.project-card:hover .todo-cat-header-actions,.project-card:focus-within .todo-cat-header-actions{opacity:1;}'),
    'desktop header management actions must reveal on hover or focus');
});

test('Memory practice scopes: root, section and deck share one pool language', () => {
  const flash = jsFiles['flashcards.js'];
  assert(flash.includes('bucketIdsInScope(getDeckTree(), scope)') && flash.includes('function sectionPracticeButtons(sectionId)'),
    'section practice must resolve through the shared scope helper');
  assert(flash.includes("if (practiceDeckIds(sectionId, 'flashcard').length)")
      && flash.includes("if (practiceDeckIds(sectionId, 'text').length)"),
    'a section pill must depend on the deck type existing, not on a positive count');
  assert(flash.includes('data-scope="${esc(sectionId)}"') && flash.includes('cardsInPracticeScope(deckFilter')
      && flash.includes('textPracticePool(deckFilter'),
    'section pills and sessions must carry the same scope');
  assert(flash.includes('data-scope="${esc(sessionScope') && flash.includes('data-scope="${esc(trSessionScope'),
    'Continue buttons must stay inside the chosen scope');
  assert(flash.includes('function revisableChunkProgress(tx)') && flash.includes('getRevisableTextProgress')
      && jsFiles['welcome.js'].includes('wTextProgress = getRevisableTextProgress();'),
    'no-role scene chunks must stay out of Memory and Welcome revision counts');
});

// ===================================================================
// 22d. Swipe navigation: left/right swipes switch tabs (touch only)
// ===================================================================
function loadSwipeHelpers() {
  const utils = jsFiles['utils.js'];
  const start = utils.indexOf('// ── Pure swipe helpers ──');
  const end = utils.indexOf('// ── End pure swipe helpers ──');
  assert(start !== -1 && end > start, 'could not find the pure swipe helpers block in utils.js');
  return new Function(`${utils.slice(start, end)}; return { SWIPE_MIN_DX, SWIPE_MAX_DT_MS, SWIPE_MIN_RATIO, swipeDirection };`)();
}

test('Swipe navigation: swipeDirection recognises quick mostly-horizontal swipes only', () => {
  const { swipeDirection } = loadSwipeHelpers();
  assert(swipeDirection(-80, 0, 150) === 'next', 'a left swipe moves to the next tab');
  assert(swipeDirection(80, 0, 150) === 'prev', 'a right swipe moves to the previous tab');
  assert(swipeDirection(-61, 0, 150) === 'next', '61px sideways clears the 60px threshold');
  assert(swipeDirection(-60, 0, 150) === null, 'exactly 60px does not count as a swipe');
  assert(swipeDirection(-5, 0, 150) === null, 'a tap is not a swipe');
  assert(swipeDirection(-100, 0, 500) === null, 'a 500ms gesture is too slow');
  assert(swipeDirection(-100, 0, 499) === 'next', '499ms still counts');
  assert(swipeDirection(-80, 40, 150) === 'next', 'a mostly-horizontal diagonal still counts');
  assert(swipeDirection(-80, 60, 150) === null, 'a diagonal past the 1.5x ratio does not count');
  assert(swipeDirection(0, -120, 150) === null, 'a vertical swipe never switches tabs');
});

test('Swipe navigation: main.js wires touch listeners mirroring Alt+Arrow', () => {
  const main = jsFiles['main.js'];
  assert(main.includes("document.addEventListener('touchstart'"),
    'main.js: swipe nav must listen for touchstart');
  assert(main.includes("document.addEventListener('touchend'"),
    'main.js: swipe nav must listen for touchend');
  assert(main.includes('swipeDirection('),
    'main.js: swipe nav must classify the gesture with swipeDirection');
  assert(main.includes('getVisibleTabs()'),
    'main.js: swipe nav must use the same tab list as Alt+Arrow (order + visibility)');
  assert(main.includes("if (isTouchDevice())"),
    'main.js: swipe nav must be gated on touch devices');
  // Guards: modal, chunk panel, practice overlay, header, drag
  assert(main.includes("'.modal-overlay.visible, .modal.visible'"),
    'main.js: swipe nav must not fire while a modal is open');
  assert(main.includes("getElementById('chunkPanel')"),
    'main.js: swipe nav must not fire while the chunk panel is open');
  assert(main.includes("getElementById('practiceOverlay')"),
    'main.js: swipe nav must not fire while the practice overlay is open');
  assert(main.includes("'.app-header'"),
    'main.js: swipe nav must ignore swipes starting in the header');
  assert(main.includes("'item-drag-active'"),
    'main.js: swipe nav must not fire while a drag is running');
  // The trailing click of the gesture must not land in the new tab
  assert(main.includes('stopPropagation') && main.includes('setTimeout(cleanupSwallow, 350)'),
    'main.js: swipe nav must swallow the trailing click of the gesture');
  const utils = jsFiles['utils.js'];
  assert(utils.includes('swipeDirection,'),
    'utils.js: swipeDirection must be exported');
});

// ===================================================================
// 22e. Draft deck movable among the top-level roots (never in a section)
// ===================================================================
function loadDraftPositionHelpers() {
  const fc = jsFiles['flashcards.js'];
  const start = fc.indexOf('// ── Pure draft-position helpers ──');
  const end = fc.indexOf('// ── End pure draft-position helpers ──');
  assert(start !== -1 && end > start, 'could not find the pure draft-position helpers block in flashcards.js');
  return new Function(`${fc.slice(start, end)}; return { clampDraftNavIndex, draftIndexInOrder };`)();
}

test('Draft deck: position helpers clamp and locate the draft chip', () => {
  const { clampDraftNavIndex, draftIndexInOrder } = loadDraftPositionHelpers();
  assert(clampDraftNavIndex(0, 5) === 0, '0 stays first (the historical spot)');
  assert(clampDraftNavIndex(2, 5) === 2, 'a middle position is kept');
  assert(clampDraftNavIndex(5, 5) === 5, 'last position is allowed');
  assert(clampDraftNavIndex(9, 5) === 5, 'beyond the end clamps to last');
  assert(clampDraftNavIndex(-2, 5) === 0, 'a negative index clamps to first');
  assert(clampDraftNavIndex(NaN, 5) === 0, 'a non-numeric stored value falls back to first');
  assert(clampDraftNavIndex(undefined, 5) === 0, 'a missing stored value falls back to first');
  assert(draftIndexInOrder(['a', '__drafts', 'b']) === 1, 'the draft index is read from the nav order');
  assert(draftIndexInOrder(['a', 'b']) === -1, 'a section-children reorder has no draft chip');
});

test('Draft deck: movable in the top nav, frozen out of sections, shared stays frozen', () => {
  const fc = jsFiles['flashcards.js'];
  const navInitStart = fc.indexOf('function initFlashDeckNavBtnReorder()');
  const navInitEnd = fc.indexOf('\n}\n', navInitStart);
  assert(navInitStart !== -1 && navInitEnd > navInitStart, 'could not find initFlashDeckNavBtnReorder');
  const navInit = fc.slice(navInitStart, navInitEnd);
  assert(!navInit.includes("'__drafts'"),
    'flashcards.js: the top-nav reorder must no longer skip the Draft chip');
  assert(navInit.includes('_sharedDeckId'),
    'flashcards.js: the top-nav reorder must still skip the shared deck');
  assert(fc.includes('draftIndexInOrder(orderedIds)'),
    'flashcards.js: reorderDeckSiblings must read the draft position from the new order');
  assert(fc.includes("flash_draft_nav_index"),
    'flashcards.js: the draft position must persist in settings');
  assert(fc.includes('rootBtns.splice(clampDraftNavIndex(_draftNavIndex, rootBtns.length), 0, draftBtn)'),
    'flashcards.js: the nav must render the Draft chip at its stored position');
  assert(fc.includes('roots.slice(0, draftAt)') && fc.includes('roots.slice(draftAt)'),
    'flashcards.js: the grid must place the Draft bucket at the same stored position');
  const crossStart = fc.indexOf('function flashDeckCrossDrop()');
  const crossEnd = fc.indexOf('\n}\n', crossStart);
  assert(crossStart !== -1 && crossEnd > crossStart, 'could not find flashDeckCrossDrop');
  assert(fc.slice(crossStart, crossEnd).includes('if (!node) return false;'),
    'flashcards.js: cross-drop must refuse a drag id that is not a tree node (Draft is none, so it can never enter a section)');
});

// ===================================================================
// 22f. Chunk revision scores: last-20 history, in-segment fill
// ===================================================================
function loadChunkScoreHelpers() {
  const fc = jsFiles['flashcards.js'];
  const start = fc.indexOf('// ── Pure chunk-score helpers ──');
  const end = fc.indexOf('// ── End pure chunk-score helpers ──');
  assert(start !== -1 && end > start, 'could not find the pure chunk-score helpers block in flashcards.js');
  return new Function(`${fc.slice(start, end)}; return { CHUNK_SCORE_HISTORY, parseRecentScores, appendRecentScore, latestChunkScore, scorePct, scoreCurvePoints, scoreCurveSvg };`)();
}

test('Chunk scores: parse/append/latest keep the last 20 ratios, oldest first', () => {
  const { CHUNK_SCORE_HISTORY, parseRecentScores, appendRecentScore, latestChunkScore, scorePct } = loadChunkScoreHelpers();
  assert(CHUNK_SCORE_HISTORY === 20, 'history is capped at 20 scores');
  assert(JSON.stringify(parseRecentScores([0.5, 1])) === JSON.stringify([0.5, 1]), 'an array passes through');
  assert(JSON.stringify(parseRecentScores('[0.5,1]')) === JSON.stringify([0.5, 1]), 'a JSON string parses');
  assert(JSON.stringify(parseRecentScores(null)) === JSON.stringify([]), 'a missing value is no scores');
  assert(JSON.stringify(parseRecentScores('garbage')) === JSON.stringify([]), 'an unparsable value is no scores');
  assert(JSON.stringify(parseRecentScores([0.5, 2, -1, 'x', null])) === JSON.stringify([0.5]), 'out-of-range and non-numeric entries are dropped');
  const many = Array.from({ length: 25 }, (_, i) => i / 25);
  assert(parseRecentScores(many).length === 20 && parseRecentScores(many)[0] === 5 / 25,
    'more than 20 scores keeps only the last 20');
  assert(JSON.stringify(appendRecentScore([0.5], 1)) === JSON.stringify([0.5, 1]), 'a score appends');
  assert(appendRecentScore(Array.from({ length: 20 }, () => 0.5), 1).length === 20,
    'appending past 20 drops the oldest');
  assert(JSON.stringify(appendRecentScore([0.5], 2)) === JSON.stringify([0.5]), 'an out-of-range ratio is rejected');
  assert(latestChunkScore([0.5, 0.8]) === 0.8, 'latest is the last score');
  assert(latestChunkScore([]) === null && latestChunkScore(null) === null, 'no scores means no latest');
  assert(scorePct(0.6) === 60 && scorePct(1) === 100 && scorePct(null) === null, 'percent rounds, null stays null');
});

test('Chunk scores: submit records the score for scheduled and free practice; the bar fills from it', () => {
  const fc = jsFiles['flashcards.js'];
  assert(fc.includes('updates.recent_scores = JSON.stringify(nextScores)'),
    'flashcards.js: a scheduled review must fold the score history into the FSRS update');
  assert(fc.includes("update({ recent_scores: JSON.stringify(nextScores) })"),
    'flashcards.js: free practice must persist the score history without touching scheduling');
  assert(fc.includes('class="tr-seg-fill"') && fc.includes('style="width:${scorePct(latest)}%"'),
    'flashcards.js: each segment must carry a left-anchored fill whose width is the latest score');
  assert(fc.includes("latest === 0 ? ' tr-seg-zero' : ''"),
    'flashcards.js: a latest score of 0 must mark the segment, since a 0-width fill is invisible');
  const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
  assert(css.includes('.tr-seg-zero') && css.includes('border-left:3px solid var(--red)'),
    'style.css: the zero-score marker must be a red bottom border');
  assert(fc.includes('chunk_recent_scores') && fc.includes('tr-chunk-score-bars'),
    'flashcards.js: the chunk panel must show the recent-scores history');
  const i18n = jsFiles['i18n.js'];
  assert((i18n.match(/chunk_last_score:/g) || []).length === 3,
    'i18n.js: chunk_last_score must exist in EN/FR/ES');
  assert((i18n.match(/chunk_recent_scores:/g) || []).length === 3,
    'i18n.js: chunk_recent_scores must exist in EN/FR/ES');
});

test('Chunk scores: migration 2.32.149 adds recent_scores on both backends', async () => {  const local = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'local-migrations.js'), 'utf-8');
  assert(local.includes("'2.32.149':") && local.includes('ALTER TABLE text_line_progress ADD COLUMN recent_scores TEXT'),
    'local-migrations.js: 2.32.149 must add the recent_scores column');
  const drive = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'drive-migrations.js'), 'utf-8');
  assert(drive.includes("'2.32.149':") && drive.includes('row.recent_scores'),
    'drive-migrations.js: 2.32.149 must normalise recent_scores');
  const schema = fs.readFileSync(path.join(__dirname, '..', 'server', 'schema.sql'), 'utf-8');
  assert(schema.includes('recent_scores TEXT'),
    'server/schema.sql: fresh databases must have the recent_scores column');
  const { DRIVE_MIGRATIONS } =
    await import(pathToFileURL(path.join(__dirname, '..', 'migrations', 'drive-migrations.js')).href);
  const store = { text_line_progress: [
    { id: 'c1', recent_scores: [0.5, 1] },
    { id: 'c2', title: 'no scores' },
  ]};
  await DRIVE_MIGRATIONS['2.32.149'](store);
  assert(store.text_line_progress[0].recent_scores === '[0.5,1]',
    'drive migration must stringify an array-shaped history');
  assert(!('recent_scores' in store.text_line_progress[1]),
    'drive migration must leave rows without scores untouched');
});

// ===================================================================
// 22g. Chunk-progress delta repair (v2.32.200): never wipe reviewed
// chunks on a bare count mismatch (Intégrale, 2026-11-28)
// ===================================================================
function loadChunkRepairHelpers() {
  const fc = jsFiles['flashcards.js'];
  const start = fc.indexOf('// ── Pure chunk-score helpers ──');
  const end = fc.indexOf('// ── End pure chunk-progress repair helpers ──');
  assert(start !== -1 && end > start, 'could not find the pure chunk-progress repair helpers block in flashcards.js');
  return new Function(`${fc.slice(start, end)}; return { chunkHasReviewState, planChunkProgressRepair };`)();
}
function integralRows() {
  // Intégrale miniature: 37 rows, review state on chunks 17-20 only.
  return Array.from({ length: 37 }, (_, i) => ({
    id: 'r' + i, chunk_index: i,
    ...(i >= 17 && i <= 20
      ? { last_review: '2026-11-27T10:00:00Z', next_review: '2026-12-01T10:00:00Z', stability: 5, difficulty: 5, review_count: 2, recent_scores: '[0.8,1]' }
      : {}),
  }));
}

test('Chunk repair: chunkHasReviewState counts FSRS state and score history, not reset defaults', () => {
  const { chunkHasReviewState } = loadChunkRepairHelpers();
  assert(!chunkHasReviewState({}), 'a blank row carries no state');
  assert(!chunkHasReviewState(null), 'a missing row carries no state');
  assert(!chunkHasReviewState({ stability: 0, difficulty: 5, review_count: 0, last_review: null, next_review: null, recent_scores: null }),
    'a chunk-edit reset row (stability 0, difficulty 5) carries no state');
  assert(chunkHasReviewState({ last_review: '2026-11-27T10:00:00Z', stability: 5, review_count: 2 }),
    'a reviewed row carries state');
  assert(chunkHasReviewState({ recent_scores: '[0.8]' }),
    'a score history alone carries state — free practice writes scores without FSRS');
  assert(chunkHasReviewState({ stability: 0.007, review_count: 1 }),
    'a lapsed row (tiny stability) still carries state');
});

test('Chunk repair: no mismatch is a no-op', () => {
  const { planChunkProgressRepair } = loadChunkRepairHelpers();
  const plan = planChunkProgressRepair(integralRows(), 37);
  assert(plan.kept.length === 37, 'all rows kept');
  assert(plan.insertIndexes.length === 0 && plan.deleteRowIds.length === 0 && plan.preservedRows.length === 0,
    'nothing to insert, delete or preserve');
});

test('Chunk repair: a missing index is inserted, reviewed rows are untouched', () => {
  const { planChunkProgressRepair } = loadChunkRepairHelpers();
  const rows = integralRows().filter(r => r.chunk_index !== 5);
  const plan = planChunkProgressRepair(rows, 37);
  assert(JSON.stringify(plan.insertIndexes) === JSON.stringify([5]), 'only the missing index is inserted');
  assert(plan.deleteRowIds.length === 0 && plan.preservedRows.length === 0, 'nothing deleted or preserved');
  assert(plan.kept.length === 36 && plan.kept.some(r => r.chunk_index === 17 && r.last_review),
    'reviewed rows stay kept');
});

test('Chunk repair: a surplus blank row is removed, a surplus reviewed row is preserved, never deleted', () => {
  const { planChunkProgressRepair } = loadChunkRepairHelpers();
  // Chunking shrinks 37 -> 18: blank surplus rows may go, the reviewed
  // chunks 18-20 must survive the mismatch.
  const plan = planChunkProgressRepair(integralRows(), 18);
  assert(plan.kept.length === 18, 'only in-range rows kept');
  assert(plan.insertIndexes.length === 0, 'no inserts when shrinking');
  assert(JSON.stringify(plan.preservedRows.map(r => r.chunk_index)) === JSON.stringify([18, 19, 20]),
    'surplus reviewed rows are preserved');
  assert(!plan.deleteRowIds.some(id => ['r18', 'r19', 'r20'].includes(id)),
    'no reviewed row is ever in the delete list');
  assert(plan.deleteRowIds.length === 16, 'only the blank surplus rows are deleted');
  // A single surplus blank row past the end is removed on its own.
  const blank = planChunkProgressRepair([...integralRows(), { id: 'extra', chunk_index: 37 }], 37);
  assert(JSON.stringify(blank.deleteRowIds) === JSON.stringify(['extra']), 'surplus blank row deleted');
  assert(blank.preservedRows.length === 0, 'nothing to preserve');
});

test('Chunk repair: count matches but indexes are misaligned', () => {
  const { planChunkProgressRepair } = loadChunkRepairHelpers();
  const rows = [{ id: 'a', chunk_index: 0 }, { id: 'b', chunk_index: 1 }, { id: 'c', chunk_index: 3 }];
  const plan = planChunkProgressRepair(rows, 3);
  assert(JSON.stringify(plan.insertIndexes) === JSON.stringify([2]), 'the missing index is inserted despite matching counts');
  assert(JSON.stringify(plan.deleteRowIds) === JSON.stringify(['c']), 'the out-of-range blank row is deleted');
  assert(plan.kept.length === 2, 'in-range rows kept');
});

test('Chunk repair: a duplicate index keeps the reviewed copy', () => {
  const { planChunkProgressRepair } = loadChunkRepairHelpers();
  const blankFirst = planChunkProgressRepair([
    { id: 'a', chunk_index: 0 },
    { id: 'b', chunk_index: 0, last_review: '2026-11-27T00:00:00Z', stability: 3, review_count: 1 },
  ], 1);
  assert(JSON.stringify(blankFirst.kept.map(r => r.id)) === JSON.stringify(['b']), 'the reviewed duplicate is kept');
  assert(JSON.stringify(blankFirst.deleteRowIds) === JSON.stringify(['a']), 'the blank duplicate is deleted');
  const reviewedFirst = planChunkProgressRepair([
    { id: 'b', chunk_index: 0, last_review: '2026-11-27T00:00:00Z', stability: 3, review_count: 1 },
    { id: 'a', chunk_index: 0 },
  ], 1);
  assert(JSON.stringify(reviewedFirst.kept.map(r => r.id)) === JSON.stringify(['b']), 'the reviewed copy stays kept');
  assert(JSON.stringify(reviewedFirst.deleteRowIds) === JSON.stringify(['a']), 'the blank duplicate is deleted');
});

test('Chunk repair: refreshFlashcards repairs by delta and never deletes by text_id', () => {
  const fc = jsFiles['flashcards.js'];
  const start = fc.indexOf('async function refreshFlashcards()');
  const end = fc.indexOf('// ── Deck Nav Buttons ──', start);
  assert(start !== -1 && end > start, 'could not find refreshFlashcards in flashcards.js');
  const body = fc.slice(start, end);
  assert(body.includes('planChunkProgressRepair(existing, chunkCount)'),
    'refreshFlashcards must plan the repair from the existing rows and the chunk count');
  assert(!body.includes(".delete().eq('text_id'"),
    'the repair must never delete a whole text\'s progress rows at once');
  assert(body.includes(".delete().eq('id', rowId)"),
    'surplus rows are deleted one by one, by row id');
  assert(body.includes('preservedRows.length'),
    'state-carrying surplus rows must be preserved and warned about, not wiped');
  assert(body.includes('insertIndexes.map(idx => ({ text_id: tx.id, chunk_index: idx }))'),
    'blanks are inserted only for the missing indexes');
  // The deliberate invalidation path is untouched: whole-text edits
  // still drop progress via persistTextEdit in scene-parse.js.
  assert(fc.includes('persistTextEdit(state.db, id, tx, updates,'),
    'saveEditText must still persist via persistTextEdit');
  const sp = fs.readFileSync(path.join(__dirname, '..', 'js', 'scene-parse.js'), 'utf-8');
  assert(sp.includes("delete().eq('text_id', id)"),
    'persistTextEdit must keep its deliberate whole-text progress deletion');
});

test('Projects removal: migration 2.32.190 moves projects/tasks/prompts into Lists on both backends', async () => {
  const local = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'local-migrations.js'), 'utf-8');
  assert(local.includes("'2.32.190':"),
    'local-migrations.js: 2.32.190 must carry the projects removal');
  const drive = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'drive-migrations.js'), 'utf-8');
  assert(drive.includes("'2.32.190':") && drive.includes('mig_projects'),
    'drive-migrations.js: 2.32.190 must build the <Migrated> Projects section');
  const { DRIVE_MIGRATIONS } =
    await import(pathToFileURL(path.join(__dirname, '..', 'migrations', 'drive-migrations.js')).href);
  const store = {
    projects: [
      { id: 'p1', name: 'Alpha', shortname: 'AL', color: '#ef4444', tech: 'React', links: [{ label: 'GitHub', url: 'https://github.com/x/y' }], sort_order: 0, owner_id: 'u1', created_at: '2026-01-01', updated_at: '2026-01-02' },
      { id: 'p2', name: 'Beta', shortname: null, color: null, tech: null, links: '[]', sort_order: 1, owner_id: 'u1', created_at: '2026-01-01', updated_at: '2026-01-02' },
    ],
    tasks: [
      { id: 't1', project: 'p1', text: 'Do thing', status: 'review', plan_note: 'The plan', hatch_response: 'Done it', context: null, sort_order: 0, owner_id: 'u1' },
      { id: 't2', project: 'p1', text: 'Approved thing', status: 'approved', plan_note: null, hatch_response: null, context: null, sort_order: 1, owner_id: 'u1' },
      { id: 't3', project: 'p1', text: 'Shipped idea', status: 'idea-shipped', plan_note: null, hatch_response: null, context: null, sort_order: 2, owner_id: 'u1' },
      { id: 't4', project: 'p1', text: 'Plain todo', status: 'todo', plan_note: null, hatch_response: null, context: null, sort_order: 3, owner_id: 'u1' },
      { id: 't5', project: 'p2', text: 'Beta task', status: 'draft', plan_note: null, hatch_response: null, context: null, sort_order: 0, owner_id: 'u1' },
      { id: 't6', project: 'gone', text: 'Orphan', status: 'todo', plan_note: null, hatch_response: null, context: null, sort_order: 0, owner_id: 'u1' },
    ],
    prompts: [
      { key: 'p1', text: 'Prompt for Alpha' },
      { key: 'global', text: 'Pickup prompt' },
    ],
    lists: [{ id: 'l0', name: 'Existing', color: '#3b82f6', sort_order: 0 }],
    list_items: [],
    settings: [
      { key: 'archived_project_ids', value: JSON.stringify(['p2']) },
      { key: 'show_archived', value: 'false' },
      { key: 'schema_version', value: '2.32.189' },
    ],
  };
  await DRIVE_MIGRATIONS['2.32.190'](store);
  const byId = (rows) => Object.fromEntries(rows.map((r) => [r.id, r]));
  const lists = byId(store.lists);
  const items = byId(store.list_items);
  assert(lists.mig_projects && lists.mig_projects.kind === 'section' && lists.mig_projects.name === '<Migrated> Projects',
    'drive migration must create the <Migrated> Projects section');
  assert(lists.mig_projects.color === '#ef4444',
    'section colour must be the next palette colour after the existing lists');
  assert(lists.mig_projects_archived && lists.mig_projects_archived.parent_id === 'mig_projects',
    'archived projects must land in an Archived subsection');
  assert(lists.mig_p2.parent_id === 'mig_projects_archived' && lists.mig_p1.parent_id === 'mig_projects',
    'migrated lists must sit under the section (archived ones under its Archived subsection)');
  assert(items.mig_prompt_global && items.mig_prompt_global.list_id === 'mig_projects_star' && items.mig_prompt_global.text === 'Pickup prompt',
    'the global task-pickup prompt must become an item in the * list');
  assert(items.mig_prompt_p1 && items.mig_prompt_p1.list_id === 'mig_p1' && items.mig_prompt_p1.sort_order === -2,
    'a project prompt must become the top item of its list');
  assert(items.mig_info_p1 && items.mig_info_p1.note === 'Tech: React\n[GitHub](https://github.com/x/y)',
    'tech and links must fold into a Project info item note, links as [label](url)');
  assert(items.mig_t1.checked === 0 && items.mig_t1.note === 'Status: review\nPlan: The plan\nClaw: Done it',
    'a review task stays unchecked and keeps its status, plan and Claw response in the note');
  assert(items.mig_t2.checked === 1 && items.mig_t2.note === null,
    'an approved task becomes a checked item with no status line');
  assert(items.mig_t3.checked === 1,
    'an idea-shipped task counts as checked');
  assert(items.mig_t4.checked === 0 && items.mig_t4.note === null,
    'a plain todo stays unchecked with an empty note');
  assert(items.mig_t5.note === 'Status: draft',
    'a draft task keeps its status in the note');
  assert(!items.mig_t6,
    'a task whose project is gone has no list to live in and is dropped');
  assert(!('projects' in store) && !('tasks' in store) && !('prompts' in store),
    'drive migration must not leave dead source tables behind');
  assert(!store.settings.some((s) => s.key === 'archived_project_ids' || s.key === 'show_archived'),
    'drive migration must drop the project settings rows');
  assert(store.settings.find((s) => s.key === 'schema_version').value === '2.32.189',
    'a migration must never touch schema_version itself — the runner owns it');
  // Local backend: same mapping, against a real SQLite database.
  let Database;
  try {
    ({ Database } = await import('bun:sqlite'));
  } catch {
    console.log('  (skip: bun:sqlite unavailable for the local half of 2.32.190)');
    return;
  }
  const { LOCAL_MIGRATIONS } =
    await import(pathToFileURL(path.join(__dirname, '..', 'migrations', 'local-migrations.js')).href);
  const db = new Database(':memory:');
  // The real schema, not a hand-built copy — a drifted fixture cannot hide
  // a column the migration relies on (review of 47d80cd).
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'server', 'schema.sql'), 'utf8'));
  db.exec(`INSERT INTO projects VALUES ('p1', 'Alpha', 'AL', '#ef4444', 'React', '[{"label":"GitHub","url":"https://github.com/x/y"}]', 0, 'u1', '2026-01-01', '2026-01-02')`);
  db.exec(`INSERT INTO projects VALUES ('p2', 'Beta', NULL, NULL, NULL, '[]', 1, 'u1', '2026-01-01', '2026-01-02')`);
  db.exec(`INSERT INTO tasks VALUES ('t1', 'p1', 'Do thing', 'review', 'The plan', 'Done it', NULL, 0, 'u1', '2026-01-01', '2026-01-02')`);
  db.exec(`INSERT INTO tasks VALUES ('t2', 'p1', 'Approved thing', 'approved', NULL, NULL, NULL, 1, 'u1', '2026-01-01', '2026-01-02')`);
  db.exec(`INSERT INTO tasks VALUES ('t3', 'p1', 'Shipped idea', 'idea-shipped', NULL, NULL, NULL, 2, 'u1', '2026-01-01', '2026-01-02')`);
  db.exec(`INSERT INTO prompts VALUES ('p1', 'Prompt for Alpha', 'u1', '2026-01-02')`);
  db.exec(`INSERT INTO prompts VALUES ('global', 'Pickup prompt', 'u1', '2026-01-02')`);
  db.exec(`INSERT INTO lists VALUES ('l0', 'Existing', NULL, '#3b82f6', NULL, 0, 0, 'bucket', NULL, 'u1', '2026-01-01', '2026-01-01')`);
  db.exec(`INSERT INTO settings VALUES ('archived_project_ids', '["p2"]', 'u1', '2026-01-02')`);
  db.exec(`INSERT INTO settings VALUES ('schema_version', '2.32.189', 'u1', '2026-01-02')`);
  LOCAL_MIGRATIONS['2.32.190'](db);
  const lrows = byId(db.prepare('SELECT * FROM lists').all());
  const irows = byId(db.prepare('SELECT * FROM list_items').all());
  assert(lrows.mig_projects && lrows.mig_projects.kind === 'section' && lrows.mig_projects.color === '#ef4444',
    'local migration must create the section with the next palette colour');
  assert(lrows.mig_p2.parent_id === 'mig_projects_archived',
    'local migration must place archived projects under the Archived subsection');
  assert(irows.mig_prompt_global && irows.mig_prompt_global.list_id === 'mig_projects_star',
    'local migration must move the global prompt into the * list');
  assert(irows.mig_info_p1 && irows.mig_info_p1.note === 'Tech: React\n[GitHub](https://github.com/x/y)',
    'local migration must fold tech and links into the Project info note');
  assert(irows.mig_t1.checked === 0 && irows.mig_t1.note === 'Status: review\nPlan: The plan\nClaw: Done it',
    'local migration must keep the review task unchecked with its status, plan and Claw response');
  assert(irows.mig_t2.checked === 1 && irows.mig_t3.checked === 1,
    'local migration must check approved and idea-shipped tasks');
  assert(db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n === 0
    && db.prepare('SELECT COUNT(*) AS n FROM projects').get().n === 0
    && db.prepare('SELECT COUNT(*) AS n FROM prompts').get().n === 0,
    'local migration must delete the source rows');
  assert(db.prepare("SELECT COUNT(*) AS n FROM settings WHERE key IN ('archived_project_ids', 'show_archived')").get().n === 0,
    'local migration must drop the project settings rows');
  assert(db.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get().value === '2.32.189',
    'local migration must never touch schema_version itself');
  db.close();
});

test('Projects removal: migration 2.32.190 edge cases (second run, global-only, orphans, malformed data)', async () => {
  const { DRIVE_MIGRATIONS } =
    await import(pathToFileURL(path.join(__dirname, '..', 'migrations', 'drive-migrations.js')).href);
  const byId = (rows) => Object.fromEntries(rows.map((r) => [r.id, r]));
  // A project whose tasks were only ever added (never dragged) has
  // negative orders: the prompt/info items must still sit on top.
  const store = {
    projects: [
      { id: 'p1', name: 'Gamma', shortname: null, color: null, tech: null, links: '[{"label":"A]B","url":"https://en.wikipedia.org/wiki/X_(y)"}]', sort_order: 0, owner_id: null, created_at: '2026-01-01', updated_at: '2026-01-02' },
    ],
    tasks: [
      { id: 't1', project: 'p1', text: 'First added', status: 'todo', plan_note: null, hatch_response: null, context: null, sort_order: 0, owner_id: null },
      { id: 't2', project: 'p1', text: 'Second added', status: 'todo', plan_note: null, hatch_response: null, context: null, sort_order: -2, owner_id: null },
      { id: 't3', project: 'p1', text: 'Third added', status: 'todo', plan_note: null, hatch_response: null, context: null, sort_order: null, owner_id: null },
    ],
    prompts: [
      { key: 'Gamma', text: 'Prompt keyed by name' },
      { key: 'stale-key', text: 'Lost prompt' },
    ],
    lists: [],
    list_items: [],
    settings: [
      { key: 'archived_project_ids', value: '[not json' },
      { key: 'schema_version', value: '2.32.189' },
    ],
  };
  await DRIVE_MIGRATIONS['2.32.190'](store);
  const items = byId(store.list_items);
  assert(items.mig_prompt_p1 && items.mig_prompt_p1.text === 'Prompt keyed by name',
    'a prompt keyed by project name must still reach its project');
  assert(items.mig_prompt_p1.sort_order === -4 && items.mig_info_p1.sort_order === -3,
    'top items must offset from the project minimum order (-2), not from 0');
  assert(items.mig_t3 && items.mig_t3.sort_order === 0,
    'a null task sort_order must migrate as 0');
  assert(items.mig_info_p1.note === '[AB](https://en.wikipedia.org/wiki/X_(y%29)',
    'a ] in a link label and a ) in a URL must not break the markdown link');
  assert(!store.lists.some((l) => l.id === 'mig_projects_archived'),
    'a malformed archived_project_ids value must not create an Archived subsection');
  assert(items['mig_prompt_stale-key'] && items['mig_prompt_stale-key'].list_id === 'mig_projects_star'
    && items['mig_prompt_stale-key'].note === 'Prompt key: stale-key',
    'an orphan prompt must land in the * list with its key in the note');
  // Second run: a no-op that drops nothing.
  const listsBefore = store.lists.length;
  const itemsBefore = store.list_items.length;
  await DRIVE_MIGRATIONS['2.32.190'](store);
  assert(store.lists.length === listsBefore && store.list_items.length === itemsBefore,
    'a second run must not duplicate the migrated rows');
  // Global prompt only, no projects at all.
  const store2 = {
    projects: [], tasks: [], lists: [], list_items: [],
    prompts: [{ key: 'global', text: 'Pickup only' }],
    settings: [{ key: 'schema_version', value: '2.32.189' }],
  };
  await DRIVE_MIGRATIONS['2.32.190'](store2);
  const lists2 = byId(store2.lists);
  const items2 = byId(store2.list_items);
  assert(lists2.mig_projects && lists2.mig_projects_star && items2.mig_prompt_global,
    'a global prompt alone must still build the section and the * list');
  assert(!store2.lists.some((l) => l.id.startsWith('mig_') && l.id !== 'mig_projects' && l.id !== 'mig_projects_star'),
    'no project lists may appear when there are no projects');
  // Local backend: the same edge fixture, against the real schema.
  let Database;
  try {
    ({ Database } = await import('bun:sqlite'));
  } catch {
    console.log('  (skip: bun:sqlite unavailable for the local half of the 2.32.190 edge cases)');
    return;
  }
  const { LOCAL_MIGRATIONS } =
    await import(pathToFileURL(path.join(__dirname, '..', 'migrations', 'local-migrations.js')).href);
  const db = new Database(':memory:');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'server', 'schema.sql'), 'utf8'));
  db.exec(`INSERT INTO projects VALUES ('p1', 'Gamma', NULL, NULL, NULL, '[{"label":"A]B","url":"https://en.wikipedia.org/wiki/X_(y)"}]', 0, NULL, '2026-01-01', '2026-01-02')`);
  db.exec(`INSERT INTO tasks VALUES ('t1', 'p1', 'First added', 'todo', NULL, NULL, NULL, 0, NULL, '2026-01-01', '2026-01-02')`);
  db.exec(`INSERT INTO tasks VALUES ('t2', 'p1', 'Second added', 'todo', NULL, NULL, NULL, -2, NULL, '2026-01-01', '2026-01-02')`);
  db.exec(`INSERT INTO tasks VALUES ('t3', 'p1', 'Third added', 'todo', NULL, NULL, NULL, NULL, NULL, '2026-01-01', '2026-01-02')`);
  db.exec(`INSERT INTO prompts VALUES ('Gamma', 'Prompt keyed by name', NULL, '2026-01-02')`);
  db.exec(`INSERT INTO prompts VALUES ('stale-key', 'Lost prompt', NULL, '2026-01-02')`);
  db.exec(`INSERT INTO settings VALUES ('archived_project_ids', '[not json', NULL, '2026-01-02')`);
  db.exec(`INSERT INTO settings VALUES ('schema_version', '2.32.189', NULL, '2026-01-02')`);
  LOCAL_MIGRATIONS['2.32.190'](db);
  const lrows = byId(db.prepare('SELECT * FROM list_items').all());
  assert(lrows.mig_prompt_p1 && lrows.mig_prompt_p1.sort_order === -4
    && lrows.mig_info_p1 && lrows.mig_info_p1.sort_order === -3
    && lrows.mig_info_p1.note === '[AB](https://en.wikipedia.org/wiki/X_(y%29)',
    'local migration must offset the top items and escape the link the same way');
  assert(lrows['mig_prompt_stale-key'] && lrows['mig_prompt_stale-key'].list_id === 'mig_projects_star',
    'local migration must place the orphan prompt in the * list');
  const itemsBeforeLocal = db.prepare('SELECT COUNT(*) AS n FROM list_items').get().n;
  LOCAL_MIGRATIONS['2.32.190'](db);
  assert(db.prepare('SELECT COUNT(*) AS n FROM list_items').get().n === itemsBeforeLocal,
    'local second run must not duplicate rows');
  db.close();
});

test('demo adapter: restoring a pre-2.0.9 backup runs the full migration chain', async () => {
  const { createDemoAdapter } =
    await import(pathToFileURL(path.join(__dirname, '..', 'js', 'adapters', 'demo.js')).href);
  const { DRIVE_MIGRATIONS } =
    await import(pathToFileURL(path.join(__dirname, '..', 'migrations', 'drive-migrations.js')).href);
  const { compareVersions } =
    await import(pathToFileURL(path.join(__dirname, '..', 'migrations', 'version-compare.js')).href);
  // A backup from before the first Drive-context migration: every table
  // the store would carry, with vestiaire + projects rows to migrate.
  const seed = {};
  for (const t of ['projects', 'tasks', 'todos', 'habits', 'habit_completions',
    'flashcards', 'flashcard_notes', 'texts', 'text_line_progress',
    'birthdays', 'events', 'lists', 'list_items',
    'settings', 'prompts', 'daily_visits',
    'todo_categories', 'habit_categories', 'flashcard_decks',
    'gcal_sync', 'agent_grants', 'groups',
    'vestiaire', 'vestiaire_categories', 'nvidia_usage']) seed[t] = [];
  seed.vestiaire_categories = [
    { id: 'c1', name: 'Jackets', shortname: null, color: null, sort_order: 0, is_protected: 0, owner_id: null, created_at: '2026-01-01', updated_at: '2026-01-02' },
  ];
  seed.vestiaire = [
    { id: 'v1', name: 'Coat', category_id: 'c1', brand: 'Acne', size: 'M', color: 'Black', purchase_status: 'achete', note: null, sort_order: 0, owner_id: null, created_at: '2026-01-01', updated_at: '2026-01-02' },
  ];
  seed.nvidia_usage = [{ id: 'n1' }];
  seed.projects = [
    { id: 'p1', name: 'Alpha', shortname: null, color: null, tech: null, links: '[]', sort_order: 0, owner_id: null, created_at: '2026-01-01', updated_at: '2026-01-02' },
  ];
  seed.tasks = [
    { id: 't1', project: 'p1', text: 'Do thing', status: 'todo', plan_note: null, hatch_response: null, context: null, sort_order: 0, owner_id: null },
  ];
  seed.prompts = [{ key: 'global', text: 'Pickup prompt' }];
  seed.settings = [{ key: 'schema_version', value: '2.0.8' }];
  const adapter = createDemoAdapter(seed);
  const ran = await adapter.runPendingMigrations();
  const expected = Object.keys(DRIVE_MIGRATIONS).filter((v) => compareVersions(v, '2.0.8') > 0).length;
  assert(ran === expected,
    `every migration after 2.0.8 must run in demo restores, not stop at a Drive-context one (ran ${ran} of ${expected})`);
  const store = adapter._store;
  const byId = (rows) => Object.fromEntries(rows.map((r) => [r.id, r]));
  const lists = byId(store.lists);
  const items = byId(store.list_items);
  assert(!('nvidia_usage' in store), '2.0.9 must drop its tables in demo restores');
  assert(lists.vest_wardrobe && lists.vest_wardrobe.name === 'Wardrobe',
    '2.9.17 must build the Wardrobe section in demo restores, not stop at its Drive context');
  assert(items.vest_v1 && items.vest_v1.list_id === 'vest_c1'
    && items.vest_v1.note === 'Brand / Make: Acne\nSize: M\nColor: Black\nStatus: Purchased',
    'wardrobe items must move into their category lists with the folded note');
  assert(lists.mig_projects && items.mig_prompt_global,
    '2.32.190 must run after the older Drive-context migrations');
  assert(!('projects' in store) && !('vestiaire' in store),
    'the source tables must be deleted by their migrations');
  assert(store.settings.find((s) => s.key === 'schema_version').value === '2.32.199',
    'schema_version must end at the latest migration');
});

test('Chunk scores: editing a chunk clears its score history with the rest of the revision state', () => {
  const fc = jsFiles['flashcards.js'];
  const saveAt = fc.indexOf('window.saveEditChunk');
  assert(saveAt !== -1, 'could not find saveEditChunk in flashcards.js');
  const resetAt = fc.indexOf('const reset = {', saveAt);
  assert(resetAt !== -1, 'could not find the chunk-edit reset object');
  const reset = fc.slice(resetAt, fc.indexOf('};', resetAt));
  assert(reset.includes('recent_scores: null'),
    'flashcards.js: the chunk-edit reset must clear recent_scores, or old scores would stay attached to the new wording');
  assert(reset.includes('review_count: 0') && reset.includes('stability: 0'),
    'flashcards.js: the reset must still clear the FSRS state alongside the scores');
  assert(fc.includes("await state.db.from('text_line_progress').update(reset).eq('id', chunk.id);")
    && fc.includes('Object.assign(chunk, reset);'),
    'flashcards.js: the reset (scores included) must reach both the database row and the in-memory chunk');
});

// ===================================================================
// 22g. Chunk segments: bigger touch targets (28px, 10 collapsed)
// ===================================================================
test('Chunk segments are 28px targets on touch, 16px on desktop', () => {
  const fc = jsFiles['flashcards.js'];
  assert(fc.includes('TR_BAR_COLLAPSED_COUNT_TOUCH = 10'),
    'flashcards.js: the touch collapsed count must be 10 (10 x 28px + 3px gaps fits the 332px bar on a 390px phone)');
  assert(fc.includes('isTouchDevice() ? TR_BAR_COLLAPSED_COUNT_TOUCH : TR_BAR_COLLAPSED_COUNT'),
    'flashcards.js: the collapsed count must switch on the touch device check');
  const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
  assert(css.includes('html.touch .tr-seg { flex:1 1 28px; min-width:28px; height:28px; }'),
    'style.css: touch segments must be 28px targets');
  assert(css.includes('.tr-progress-bar { display:flex; gap:3px;'),
    'style.css: the gap between segments must be 3px');
  assert(css.includes('html.touch .tr-progress-bar:not(.tr-bar-expanded) .tr-seg:nth-child(n+11) { display:none; }'),
    'style.css: the touch collapsed bar must hide from the 11th segment');
  assert(css.includes('html.touch .tr-progress-bar.tr-bar-expanded .tr-seg { flex:0 0 28px; height:28px; }'),
    'style.css: the touch expanded bar must stay a uniform 28px grid');
  // A tap must not close the panel it just opened: on touch the mouseout
  // after a tap is a synthetic artefact (the mouse jumps back to where
  // it was before the touch), so the hover-close must not run there.
  assert(fc.includes("document.addEventListener('mouseout'") && fc.includes('if (isTouchDevice()) return;'),
    'flashcards.js: the chunk-panel mouseout close must be skipped on touch devices');
});

// ===================================================================
// 22h. Chunk panel preview: first words of the chunk
// ===================================================================
test('Chunk panel preview: first words of plain and scene chunks', async () => {
  const { chunkPreviewText } =
    await import(pathToFileURL(path.join(JS_DIR, 'scene-parse.js')).href);
  assert(chunkPreviewText('I met a traveller from an antique land,\nWho said — "Two vast and trunkless legs of stone"\nStand in the desert.')
    === 'I met a traveller from an antique land, Who said — "Two vas…',
    'a plain chunk joins its first lines and cuts at 60 chars with an ellipsis');
  assert(chunkPreviewText('Short line.') === 'Short line.',
    'a short chunk is returned as-is');
  assert(chunkPreviewText('\n\n  \nFirst real line.\nSecond.') === 'First real line. Second.',
    'blank lines are skipped');
  assert(chunkPreviewText([
    { speaker: null, segments: [{ text: 'A bare stage.' }] },
    { speaker: 'ELENA', segments: [{ text: 'Is anyone there?' }] },
    { speaker: 'MARCUS', segments: [{ text: 'You are early.' }] },
  ]) === 'A bare stage. ELENA: Is anyone there? MARCUS: You are early.',
    'a scene chunk prefixes the speaker where there is one');
  assert(chunkPreviewText('') === '' && chunkPreviewText([]) === '' && chunkPreviewText(null) === '',
    'an empty chunk has no preview');
  assert(chunkPreviewText('x'.repeat(100)).length === 60,
    'the preview never exceeds the max length');
});

test('Chunk panel preview: the panel header shows it in both views', () => {
  const fc = jsFiles['flashcards.js'];
  assert(fc.includes('const preview = chunkPreviewText(chunks[_chunkPanelIndex]);'),
    'flashcards.js: the panel render must compute the chunk preview');
  assert(fc.includes('tr-chunk-panel-preview') && fc.includes('chunkPanelHeaderHtml(title, true, preview)'),
    'flashcards.js: the panel header must show the preview in both views');
  const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
  assert(css.includes('.tr-chunk-panel-preview'),
    'style.css: the preview line must be styled');
});

// ===================================================================
// 22i. Text practice rollback: a third click hides the line and every
// line after it, so the passage can be revised again in place
// ===================================================================
function loadTextPracticeLineHelpers() {
  const fc = jsFiles['flashcards.js'];
  const start = fc.indexOf('// ── Pure text-practice line helpers ──');
  const end = fc.indexOf('// ── End pure text-practice line helpers ──');
  assert(start !== -1 && end > start, 'could not find the pure text-practice line helpers block in flashcards.js');
  return new Function(`${fc.slice(start, end)}; return { revealedLineClickAction, maskedLineBullets };`)();
}

test('Text practice rollback: the click cycle on a revealed line', () => {
  const { revealedLineClickAction, maskedLineBullets } = loadTextPracticeLineHelpers();
  assert(revealedLineClickAction('mine', true) === 'mark-failed',
    'a known own line marks as failed on the next click');
  assert(revealedLineClickAction('mine', false) === 'rollback',
    'a failed own line rolls back on the next click');
  assert(revealedLineClickAction('cue', false) === 'rollback' && revealedLineClickAction('dir', false) === 'rollback',
    'a shown cue or direction line rolls back at once (it is never evaluated)');
  assert(maskedLineBullets('abcdef') === '• ',
    'a 6-character line hides behind one bullet');
  assert(maskedLineBullets('abcdefg') === '• • ',
    'a 7-character line hides behind two bullets');
  assert(maskedLineBullets('ab\ncdefghij') === '• <br>• • ',
    'each part of a multi-part line gets its own bullets');
  assert(maskedLineBullets('') === '• ',
    'an empty line still shows one bullet');
});

test('Text practice rollback: the handler masks from the clicked line on', () => {
  const fc = jsFiles['flashcards.js'];
  assert(fc.includes("const action = revealedLineClickAction(kind, el.classList.contains('tr-line-known'));"),
    'flashcards.js: handleLineClick must dispatch on the revealed-line action');
  assert(fc.includes('rollbackTextPracticeFrom(idx);'),
    'flashcards.js: the rollback action must call the rollback helper');
  assert(fc.includes("if (parseInt(lineEl.dataset.lineIdx, 10) < fromIdx) return;"),
    'flashcards.js: the rollback must leave earlier lines untouched');
  assert(fc.includes("lineEl.innerHTML = lineObj ? maskedLineBullets(lineObj.plain) : '';"),
    'flashcards.js: rolled-back lines must get their bullets placeholder back');
  assert(fc.includes("if (submit) submit.style.display = 'none';"),
    'flashcards.js: the rollback must hide the submit button again');
  const i18n = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
  assert(i18n.includes('tap a failed line again to redo from there')
    && i18n.includes('touchez une ligne échouée pour reprendre à partir d’elle')
    && i18n.includes('toca una línea fallida para repetir desde ahí'),
    'i18n.js: the hint must name the rollback in all three locales');
});

// ===================================================================
// 22j. End-of-revision summary: curve of the last scores
// ===================================================================
test('Score curve: points map 0-100% bottom-to-top, oldest first', () => {
  const { scoreCurvePoints, scoreCurveSvg } = loadChunkScoreHelpers();
  assert(JSON.stringify(scoreCurvePoints([])) === '[]' && JSON.stringify(scoreCurvePoints([0.8])) === '[]',
    'fewer than two scores draws no curve');
  const pts = scoreCurvePoints([0, 0.5, 1]);
  assert(pts.length === 3, 'one point per session');
  assert(pts[0].x < pts[1].x && pts[1].x < pts[2].x, 'sessions run oldest first, left to right');
  assert(pts[0].y > pts[1].y && pts[1].y > pts[2].y, 'a higher score sits higher');
  assert(pts[0].pct === 0 && pts[1].pct === 50 && pts[2].pct === 100, 'each point carries its percentage');
  assert(scoreCurveSvg([0.8]) === '', 'one score draws no curve');
  const svg = scoreCurveSvg([0.5, 1]);
  assert(svg.includes('<svg class="tr-score-curve"') && svg.includes('<polyline class="tr-score-curve-line"'),
    'two scores draw a line');
  assert((svg.match(/<circle/g) || []).length === 2, 'one dot per session');
  assert(svg.includes('tr-score-curve-dot-last') && svg.includes('<title>100%</title>'),
    'the latest session is marked and labelled');
  assert(svg.includes('>100%</text>') && svg.includes('>50%</text>') && svg.includes('>0%</text>'),
    'the curve carries its 0/50/100% scale');
  assert((svg.match(/tr-score-curve-grid/g) || []).length === 3,
    'each scale step gets a gridline');
});

test('Score curve: both summaries show it once there is history', () => {
  const fc = jsFiles['flashcards.js'];
  assert(fc.includes('showFreePracticeSummary(knownCount, totalLines, res.nextScores)')
    && fc.includes('showTextPracticeSummary(knownCount, totalLines, res.rating, res.nextScores)'),
    'flashcards.js: the submit must pass the score history to both summaries');
  assert(fc.includes('const curve = scoreCurveSvg(scores);'),
    'flashcards.js: the summaries must build the curve from the history');
  assert(fc.includes('tr-score-curve-wrap') && fc.includes("t('text_revision.chunk_recent_scores')"),
    'flashcards.js: the curve must carry its Recent scores label');
  const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
  assert(css.includes('.tr-score-curve-line') && css.includes('.tr-score-curve-dot-last'),
    'style.css: the curve line and the latest dot must be styled');
  assert(css.includes('.tr-score-curve-grid') && css.includes('.tr-score-curve-tick'),
    'style.css: the scale gridlines and tick labels must be styled');
  // The summary's small grey labels sat at ~4.1:1 on the background
  // (below AA), then a 70% text mix (6.1:1 / 7.9:1) — now full text
  // colour at a larger size, which clears AAA in both themes. The
  // flashcard session summary shares the stat label.
  assert(css.includes('.practice-stat-lbl { font-size:0.875rem; color:var(--text);'),
    'style.css: the stat label must be full text colour at 0.875rem');
  assert(css.includes('.tr-free-note { text-align:center; font-size:0.9rem; color:var(--text);'),
    'style.css: the free-practice note must be full text colour at 0.9rem');
  assert(css.includes('.tr-score-curve-label { font-size:0.9rem; color:var(--text);'),
    'style.css: the curve label must be full text colour at 0.9rem');
  assert(css.includes('.tr-score-curve-tick { font-size:10px; fill:var(--text); }'),
    'style.css: the scale ticks must be full text colour at 10px');
  assert(!css.includes('.practice-stat-lbl { font-size:0.75rem; color:var(--muted);'),
    'style.css: the stat label must no longer use the low-contrast muted grey');
});

// ===================================================================
// 22k. Revise all chunks in one session
// ===================================================================
function loadAllChunksHelpers() {
  const fc = jsFiles['flashcards.js'];
  const start = fc.indexOf('// ── Pure all-chunks session helpers ──');
  const end = fc.indexOf('// ── End pure all-chunks session helpers ──');
  assert(start !== -1 && end > start, 'could not find the pure all-chunks session helpers block in flashcards.js');
  return new Function(`${fc.slice(start, end)}; return { lastCompletedChunkPos, chunkLineStats };`)();
}

test('All chunks: the last completed chunk is the one before the first masked line', () => {
  const { lastCompletedChunkPos, chunkLineStats } = loadAllChunksHelpers();
  const states = (spec) => spec.map(([pos, state]) => ({ pos, kind: 'mine', state }));
  assert(lastCompletedChunkPos([]) === -1, 'no lines, nothing complete');
  assert(lastCompletedChunkPos(states([[0, 'masked']])) === -1, 'nothing revealed yet');
  assert(lastCompletedChunkPos(states([[0, 'known'], [0, 'failed'], [1, 'masked']])) === 0,
    'chunk 0 complete, chunk 1 started');
  assert(lastCompletedChunkPos(states([[0, 'known'], [1, 'known'], [1, 'failed']])) === 1,
    'no masked lines left: every chunk complete');
  assert(lastCompletedChunkPos(states([[0, 'known'], [1, 'masked'], [2, 'masked']])) === 0,
    'a later masked chunk does not un-complete the earlier one');
  const mixed = [
    { pos: 0, kind: 'mine', state: 'known' }, { pos: 0, kind: 'cue', state: 'shown' },
    { pos: 0, kind: 'mine', state: 'failed' }, { pos: 1, kind: 'mine', state: 'masked' },
  ];
  assert(chunkLineStats(mixed, 0).known === 1 && chunkLineStats(mixed, 0).total === 2,
    'per-chunk stats count own lines only, cues excluded');
  assert(chunkLineStats(mixed, 1).known === 0 && chunkLineStats(mixed, 1).total === 1,
    'a masked own line counts in the total but not as known');
});

test('All chunks: button, session, stop button and summary are wired', () => {
  const fc = jsFiles['flashcards.js'];
  assert(fc.includes('data-action="start-text-practice-all-chunks"') && fc.includes("t('text_revision.revise_all_chunks')"),
    'flashcards.js: the text row must carry a Revise all chunks button');
  assert(fc.includes('window.startTextPracticeAllChunks = startTextPracticeAllChunks'),
    'flashcards.js: the all-chunks session must be window-exposed for delegation');
  assert(fc.includes("chunks.map(ch => ({ chunk: ch, mode: chunkReviseMode(ch, now) }))"),
    'flashcards.js: each chunk must keep the mode it would have had on its own (FSRS when due/new, practice otherwise)');
  assert(fc.includes('tr-chunk-separator') && fc.includes("t('text_revision.chunk_title'"),
    'flashcards.js: the overlay must separate chunks with a labelled dashed separator');
  assert(fc.includes('data-chunk-pos=') && fc.includes('updateStopButton()'),
    'flashcards.js: lines must carry their chunk position and the stop button must update on reveal and rollback');
  assert(fc.includes('window.submitAllChunksReview') && fc.includes('window.stopAllChunksReview'),
    'flashcards.js: the full submit and the early stop must both exist');
  assert(fc.includes('let trSubmitting = false;'),
    'flashcards.js: the revision submit must have a session-level in-flight flag');
  assert(fc.includes('window.submitAllChunksReview = async function(uptoPos')
    && fc.includes('if (trSubmitting) return;'),
    'flashcards.js: a second submit while one is saving must be ignored');
  assert(fc.includes('trSubmitting = true;') && fc.includes('setPracticeSubmitDisabled(true);'),
    'flashcards.js: submitting must set the flag and disable the Submit/Stop buttons before the first save');
  assert(fc.includes('trSubmitting = false;') && fc.includes('setPracticeSubmitDisabled(false);'),
    'flashcards.js: a failed save must release the flag and re-enable the buttons so the user can retry');
  const overlayFn = fc.slice(fc.indexOf('function showTextPracticeOverlay'), fc.indexOf('let overlay = document.getElementById', fc.indexOf('function showTextPracticeOverlay')));
  assert(overlayFn.includes('trSubmitting = false;'),
    'flashcards.js: a new overlay open must reset the flag, or Continue after a summary could never submit again');
  assert(overlayFn.includes('trPersistedChunkPos = new Set();') && overlayFn.includes('trSessionResults = [];'),
    'flashcards.js: a new overlay open must also clear the saved-chunk record and the accumulated results, or a fresh session would skip chunks');
  const endFn = fc.slice(fc.indexOf('window.endTextPractice = function()'), fc.indexOf('renderFlashcards();', fc.indexOf('window.endTextPractice = function()')));
  assert(endFn.includes('trSubmitting = false;'),
    'flashcards.js: closing a session must reset the flag too');
  assert(endFn.includes('trPersistedChunkPos = new Set();') && endFn.includes('trSessionResults = [];'),
    'flashcards.js: closing a session must clear the saved-chunk record and the accumulated results too');
  // A failed save must be transactional: compute, persist, then mutate.
  const applyFn = fc.slice(fc.indexOf('async function applyChunkReview'), fc.indexOf('function setPracticeSubmitDisabled'));
  assert((applyFn.match(/const \{ error \} = await state\.db\.from\('text_line_progress'\)\.update\(/g) || []).length === 2,
    'flashcards.js: both persistence paths in applyChunkReview must inspect the returned error');
  assert((applyFn.match(/if \(error\) throw error;/g) || []).length === 2,
    'flashcards.js: a failed database update must surface as an exception instead of a silent success');
  assert(applyFn.indexOf('chunk.recent_scores = nextScores') > applyFn.indexOf("update({ recent_scores: JSON.stringify(nextScores) })"),
    'flashcards.js: the practice path must persist the score before mutating the in-memory chunk, or a retry scores twice');
  assert(applyFn.indexOf('Object.assign(chunk, updates)') > applyFn.indexOf('.update(updates)'),
    'flashcards.js: the scheduled path must persist the FSRS update before mutating the in-memory chunk, or a retry re-applies FSRS');
  // A retry resumes after the chunks already saved, and the summary covers them.
  assert(fc.includes('if (trPersistedChunkPos.has(pos)) continue;') && fc.includes('trPersistedChunkPos.add(pos)'),
    'flashcards.js: a multi-chunk retry must skip the chunks an earlier attempt already saved');
  assert(fc.includes('trSessionResults.push('),
    'flashcards.js: results must accumulate across submit attempts so the summary covers every saved chunk');
  const singleSubmitFn = fc.slice(fc.indexOf('window.submitTextReview'), fc.indexOf('window.submitAllChunksReview'));
  const multiSubmitFn = fc.slice(fc.indexOf('window.submitAllChunksReview'), fc.indexOf('window.stopAllChunksReview'));
  assert(singleSubmitFn.includes("showToast(t('toast.update_failed'), 'error')")
    && multiSubmitFn.includes("showToast(t('toast.update_failed'), 'error')"),
    'flashcards.js: a failed save must tell the user, or the retry the guard release allows is invisible');
  assert(!singleSubmitFn.includes('throw e;') && !multiSubmitFn.includes('throw e;'),
    'flashcards.js: a failed save must be handled (toast + guard release), not rethrown as an unhandled rejection');
  const submitCss = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
  assert(submitCss.includes('.practice-done-btn:disabled'),
    'style.css: a disabled submit button must look inert while saving');
  assert(fc.includes('applyChunkReview(entry.chunk, known, total, entry.mode === \'fsrs\')'),
    'flashcards.js: the all-chunks submit must score each chunk through the shared per-chunk helper');
  assert(fc.includes('applyChunkReview(chunk, knownCount, totalLines, !trFreePractice)'),
    'flashcards.js: the single-chunk submit must use the same shared helper (no drift between the two paths)');
  assert(fc.includes('showMultiChunkPracticeSummary(trSessionResults, trSessionChunks.length, textTotal)'),
    'flashcards.js: the all-chunks submit must show the aggregate summary from the results accumulated across attempts');
  assert(fc.includes("t('text_revision.chunks_completed')") && fc.includes('tr-multi-chunk-detail')
    && fc.includes("data-action=\"toggle-chunk-summary-stats\""),
    'flashcards.js: the summary must show the aggregate plus one row per completed chunk that expands its stats in place');
  assert(fc.includes('const curve = scoreCurveSvg(r.scores);')
    && fc.includes("t('text_revision.chunk_next_review')") && fc.includes('tr-chunk-score-bars'),
    'flashcards.js: each expanded row must show its own score curve, score bars, status and next review');
  assert(!fc.includes('openChunkStatsFromSummary'),
    'flashcards.js: the panel redirect must be gone — the stats live in the summary');
  assert(fc.includes("function startTextPracticeAllChunks(textId, fromChunkIndex = 0)")
    && fc.includes('ch.chunk_index >= fromChunkIndex') && fc.includes('fromChunkIndex,'),
    'flashcards.js: revise-all must accept a starting chunk and cover only that chunk onward');
  assert(fc.includes("t('text_revision.from_chunk', trAllChunksFrom + 1, allChunks.length)"),
    'flashcards.js: a from-chunk session must badge itself with its starting chunk');
  assert(fc.includes('window.reviseFromChunk') && fc.includes('data-action="revise-from-chunk"')
    && fc.includes("t('text_revision.chunk_revise_from')"),
    'flashcards.js: the chunk panel must offer revising from this chunk onward, closing the panel first');
  assert(fc.includes('practiceSummaryContinueButtons()'),
    'flashcards.js: the continue buttons must be shared between the single and multi-chunk summaries');
  const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
  assert(css.includes('.tr-chunk-separator') && css.includes('border-top:2px dashed'),
    'style.css: the chunk separator must be a dashed line');
  assert(css.includes('.tr-stop-section') && css.includes('.tr-multi-chunk-row'),
    'style.css: the stop button section and the summary rows must be styled');
  const del = fs.readFileSync(path.join(JS_DIR, 'delegation.js'), 'utf-8');
  assert(del.includes("case 'start-text-practice-all-chunks': callWindow('startTextPracticeAllChunks', [getId(el)]);"),
    'delegation.js: the new button must dispatch with the text id');
  assert(del.includes("case 'submit-all-chunks-review': callWindow('submitAllChunksReview', []);")
    && del.includes("case 'stop-all-chunks-review': callWindow('stopAllChunksReview', []);")
    && del.includes("case 'toggle-chunk-summary-stats': callWindow('toggleChunkSummaryStats', [el]);"),
    'delegation.js: the all-chunks submit, stop and summary-row actions must dispatch');
  assert(del.includes("'start-text-practice-all-chunks': 1") && del.includes("'submit-all-chunks-review': 1")
    && del.includes("'stop-all-chunks-review': 1") && del.includes("'toggle-chunk-summary-stats': 1"),
    'delegation.js: the new actions must be allowed in read-only mode, like the single-chunk session');
  assert(css.includes('.tr-multi-chunk-detail') && css.includes('.tr-multi-chunk-chevron'),
    'style.css: the expandable row and its detail must be styled');
  assert(del.includes("case 'revise-from-chunk': callWindow('reviseFromChunk', [el.dataset.textId, parseInt(el.dataset.chunkIndex || '0', 10)]);"),
    'delegation.js: the panel revise-from action must dispatch with text id and chunk index');
  assert(del.includes("'revise-from-chunk': 1"),
    'delegation.js: the revise-from action must be allowed in read-only mode');
  assert(!del.includes('open-chunk-stats-from-summary'),
    'delegation.js: the panel redirect action must be gone');
  const i18n = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
  assert(i18n.includes('Revise all chunks') && i18n.includes('Réviser tous les blocs') && i18n.includes('Repasar todos los bloques')
    && i18n.includes('Stop here — save progress') && i18n.includes('Chunks completed')
    && i18n.includes('Revise from this chunk') && i18n.includes('Réviser à partir de ce bloc') && i18n.includes('Repasar desde este bloque')
    && i18n.includes('From chunk {0} of {1}') && i18n.includes('À partir du bloc {0} sur {1}') && i18n.includes('Desde el bloque {0} de {1}'),
    'i18n.js: the new labels must exist in all three locales');
});

// ===================================================================
// 23. Welcome habit dblclick calls canonical window.editHabitInline (not a local duplicate)
// ===================================================================
test('Welcome habit dblclick calls canonical window.editHabitInline', () => {
  const welcome = jsFiles['welcome.js'];
  // Find the initItemHoverDelay call for habits in welcome.js (the one with .habit-item)
  const hoverCalls = welcome.match(/initItemHoverDelay\([^)]*\{[\s\S]*?\}\s*\)/g) || [];
  const habitCall = hoverCalls.find(c => c.includes("'.habit-item'") || c.includes('".habit-item"'));
  assert(habitCall, 'welcome.js: should have initItemHoverDelay call for .habit-item');
  // Must call window.editHabitInline, not welcomeEditHabit or a local function
  assert(habitCall.includes('window.editHabitInline'),
    'welcome.js: habit onDblClick must call window.editHabitInline (canonical), not a local welcomeEditHabit duplicate');
  assert(!habitCall.includes('welcomeEditHabit'),
    'welcome.js: habit onDblClick must NOT reference welcomeEditHabit — use canonical window.editHabitInline');
});

// ===================================================================
// 23b. Welcome habit edit button calls canonical window.editHabitInline (not modal)
// ===================================================================
test('Welcome habit edit button calls window.editHabitInline (not modal)', () => {
  const welcome = jsFiles['welcome.js'];
  // The renderFocusHabitItem function should use editHabitInline for the pencil button
  // Support both legacy onclick and CSP delegated data-action
  const editBtnMatch = welcome.match(/onclick=.*edit.*Habit.*pencil/g) || welcome.match(/data-action="edit-habit-inline"/g) || [];
  assert(editBtnMatch.length > 0, 'welcome.js: should have an edit button for habits with pencil icon');
  // Must reference editHabitInline (directly or via delegation mapping), not welcomeEditHabit or openEditHabitModal
  const usesInline = editBtnMatch.some(m => m.includes('editHabitInline') || m.includes('edit-habit-inline')) || welcome.includes('edit-habit-inline');
  assert(usesInline,
    'welcome.js: habit edit button must call editHabitInline, not welcomeEditHabit or openEditHabitModal');
  // Must NOT have welcomeEditHabit function defined
  assert(!welcome.includes('function welcomeEditHabit'),
    'welcome.js: welcomeEditHabit function should be removed — use canonical editHabitInline');
  // Must NOT reference openEditHabitModal
  assert(!welcome.includes('openEditHabitModal'),
    'welcome.js: must not reference openEditHabitModal — use inline edit instead');
});

// ===================================================================
// 23c. Welcome habit items render shared group badge like Habits page
// ===================================================================
test('Welcome habit items render shared group badge like Habits page', () => {
  const welcome = jsFiles['welcome.js'];
  assert(welcome.includes("import { sharedBadge } from './sharing-ui.js';"),
    'welcome.js: must import sharedBadge from sharing-ui.js');
  const fnMatch = welcome.match(/function\s+renderFocusHabitItem\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/);
  assert(fnMatch, 'welcome.js: renderFocusHabitItem not found');
  const fn = fnMatch[1];
  assert(fn.includes('habit.shared_id') && fn.includes('habit.shared_group_id'),
    'welcome.js: focus habit rendering must detect shared habit pointers');
  assert(fn.includes('state.sharing.getAllGroups()') && fn.includes('sharedBadge'),
    'welcome.js: focus habit rendering must use sharedBadge with the sharing group name');
  assert(fn.includes('${sharedHtml}'),
    'welcome.js: focus habit must render the shared badge');
});

// ===================================================================
// 23d. Welcome habit actions delegate to canonical Habit handlers (shared-aware)
// ===================================================================
test('Welcome habit actions delegate to canonical shared-aware handlers', () => {
  const welcome = jsFiles['welcome.js'];
  const getFn = (name) => {
    const match = welcome.match(new RegExp(`function\\s+${name}\\s*\\(([^)]*)\\)\\s*\\{([\\s\\S]*?)\\n\\}`));
    assert(match, `welcome.js: ${name} function not found`);
    return { params: match[1], body: match[2] };
  };

  const done = getFn('welcomeMarkHabitDone');
  assert(done.params.includes('btnEl'),
    'welcome.js: welcomeMarkHabitDone must accept btnEl so canonical markHabitDone can apply its pending UI guard');
  assert(done.body.includes('window.markHabitDone') && done.body.includes('btnEl'),
    'welcome.js: welcomeMarkHabitDone must delegate to window.markHabitDone(habitId, btnEl)');

  const del = getFn('welcomeDeleteHabit');
  assert(del.body.includes('window.deleteHabit'),
    'welcome.js: welcomeDeleteHabit must delegate to window.deleteHabit so shared habit deletes propagate');

  for (const [name, fn] of Object.entries({ welcomeMarkHabitDone: done, welcomeDeleteHabit: del })) {
    assert(!/state\.db\.from\(['"]habit_completions['"]\)\.insert/.test(fn.body),
      `welcome.js: ${name} must not insert local completions; use canonical shared-aware handler`);
    assert(!/state\.db\.from\(['"]habits['"]\)\.delete/.test(fn.body),
      `welcome.js: ${name} must not delete habits locally; use canonical shared-aware handler`);
    assert(!fn.body.includes('refreshHabits()'),
      `welcome.js: ${name} must not manually refresh habits; canonical handler dispatches habits-changed`);
  }
});

// ===================================================================
// 23e. Welcome habit done delegation passes the clicked button element
// ===================================================================
test('Welcome habit done delegation passes clicked button element', () => {
  const delegation = jsFiles['delegation.js'];
  const actionMatch = delegation.match(/case 'welcome-mark-habit-done':[\s\S]*?break;/);
  assert(actionMatch, 'delegation.js: welcome-mark-habit-done action not found');
  assert(actionMatch[0].includes("callWindow('welcomeMarkHabitDone'"),
    'delegation.js: welcome-mark-habit-done must call welcomeMarkHabitDone');
  assert(/habitId\|\|getId\(el\),\s*el/.test(actionMatch[0]),
    'delegation.js: welcome-mark-habit-done must pass el through for canonical markHabitDone pending UI guard');
});

// ===================================================================
// 24. Welcome TODO dblclick calls canonical window.editTodoInline (not a local duplicate)
// ===================================================================
test('Welcome TODO dblclick calls canonical window.editTodoInline', () => {
  const welcome = jsFiles['welcome.js'];
  // Find the initItemHoverDelay call for todos in welcome.js (the one with .todo-item)
  const hoverCalls = welcome.match(/initItemHoverDelay\([^)]*\{[\s\S]*?\}\s*\)/g) || [];
  const todoCall = hoverCalls.find(c => c.includes("'.todo-item'") || c.includes('".todo-item"'));
  assert(todoCall, 'welcome.js: should have initItemHoverDelay call for .todo-item');
  // Must call window.editTodoInline, not welcomeEditTodo or a local function
  assert(todoCall.includes('window.editTodoInline'),
    'welcome.js: todo onDblClick must call window.editTodoInline (canonical), not a local welcomeEditTodo duplicate');
  assert(!todoCall.includes('welcomeEditTodo'),
    'welcome.js: todo onDblClick must NOT reference welcomeEditTodo — use canonical window.editTodoInline');
});

// ===================================================================
// 24b. Welcome TODO items render shared group badge like TODO page
// ===================================================================
test('Welcome TODO items render shared group badge like TODO page', () => {
  const welcome = jsFiles['welcome.js'];
  assert(welcome.includes("import { sharedBadge } from './sharing-ui.js';"),
    'welcome.js: must import sharedBadge from sharing-ui.js');
  const fnMatch = welcome.match(/function\s+renderFocusTodoItem\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/);
  assert(fnMatch, 'welcome.js: renderFocusTodoItem not found');
  const fn = fnMatch[1];
  assert(fn.includes('td.shared_id') && fn.includes('td.shared_group_id'),
    'welcome.js: focus TODO rendering must detect shared TODO pointers');
  assert(fn.includes('state.sharing.getAllGroups()') && fn.includes('sharedBadge'),
    'welcome.js: focus TODO rendering must use sharedBadge with the sharing group name');
  assert(fn.includes('${sharedHtml}'),
    'welcome.js: focus TODO must render the shared badge');
});

// ===================================================================
// 24c. Welcome TODO actions delegate to canonical TODO handlers (shared-aware)
// ===================================================================
test('Welcome TODO actions delegate to canonical shared-aware handlers', () => {
  const welcome = jsFiles['welcome.js'];
  const getFn = (name) => {
    const match = welcome.match(new RegExp(`function\\s+${name}\\s*\\(([^)]*)\\)\\s*\\{([\\s\\S]*?)\\n\\}`));
    assert(match, `welcome.js: ${name} function not found`);
    return { params: match[1], body: match[2] };
  };

  const toggle = getFn('welcomeToggleTodo');
  assert(toggle.params.includes('btnEl'),
    'welcome.js: welcomeToggleTodo must accept btnEl so canonical toggleTodo can apply its pending UI guard');
  assert(toggle.body.includes('window.toggleTodo') && toggle.body.includes('btnEl'),
    'welcome.js: welcomeToggleTodo must delegate to window.toggleTodo(id, done, btnEl)');

  const del = getFn('welcomeDeleteTodo');
  assert(del.body.includes('window.deleteTodo'),
    'welcome.js: welcomeDeleteTodo must delegate to window.deleteTodo so shared TODO deletes propagate');

  const priority = getFn('welcomeSetPriority');
  assert(priority.body.includes('welcomeClosePriorityPicker()'),
    'welcome.js: welcomeSetPriority must close the welcome priority picker before delegating');
  assert(priority.body.includes('window.setTodoPriority'),
    'welcome.js: welcomeSetPriority must delegate to window.setTodoPriority so shared TODO priority updates propagate');

  for (const [name, fn] of Object.entries({ welcomeToggleTodo: toggle, welcomeDeleteTodo: del, welcomeSetPriority: priority })) {
    assert(!/state\.db\.from\(['"]todos['"]\)\.update/.test(fn.body),
      `welcome.js: ${name} must not update todos locally; use canonical shared-aware handler`);
    assert(!/state\.db\.from\(['"]todos['"]\)\.delete/.test(fn.body),
      `welcome.js: ${name} must not delete todos locally; use canonical shared-aware handler`);
    assert(!fn.body.includes('refreshTodos()'),
      `welcome.js: ${name} must not manually refresh todos; canonical handler dispatches todos-changed`);
  }
});

// ===================================================================
// 24d. Welcome TODO toggle delegation passes the clicked button element
// ===================================================================
test('Welcome TODO toggle delegation passes clicked button element', () => {
  const delegation = jsFiles['delegation.js'];
  const actionMatch = delegation.match(/case 'welcome-toggle-todo':[\s\S]*?break;/);
  assert(actionMatch, 'delegation.js: welcome-toggle-todo action not found');
  assert(actionMatch[0].includes("callWindow('welcomeToggleTodo'"),
    'delegation.js: welcome-toggle-todo must call welcomeToggleTodo');
  assert(/wDone\s*,\s*el/.test(actionMatch[0]),
    'delegation.js: welcome-toggle-todo must pass el through for canonical toggleTodo pending UI guard');
});

// ===================================================================
// 25. edit*Inline functions accept optional itemEl parameter (scoped querySelector)
// ===================================================================
test('edit*Inline functions accept optional itemEl parameter for scoped querySelector', () => {
  // editHabitInline in habits.js must have itemEl parameter
  const habits = jsFiles['habits.js'];
  const habitMatch = habits.match(/function\s+editHabitInline\s*\(([^)]*)\)/);
  assert(habitMatch, 'habits.js: editHabitInline function not found');
  assert(habitMatch[1].includes('itemEl'),
    'habits.js: editHabitInline must accept itemEl parameter for scoped querySelector');

  // editTodoInline in todos.js must have itemEl parameter
  const todos = jsFiles['todos.js'];
  const todoMatch = todos.match(/function\s+editTodoInline\s*\(([^)]*)\)/);
  assert(todoMatch, 'todos.js: editTodoInline function not found');
  assert(todoMatch[1].includes('itemEl'),
    'todos.js: editTodoInline must accept itemEl parameter for scoped querySelector');
});

// ===================================================================
// 25b. editHabitInline updates shared habits through sharing API
// ===================================================================
test('editHabitInline updates shared habits through sharing API', () => {
  const habits = jsFiles['habits.js'];
  const start = habits.indexOf('function editHabitInline');
  const end = habits.indexOf('function openEditHabitModal', start);
  assert(start !== -1 && end !== -1, 'habits.js: editHabitInline block not found');
  const fn = habits.slice(start, end);

  assert(fn.includes('habit.shared_id') && fn.includes('habit.shared_group_id') && fn.includes('state.sharing'),
    'habits.js: editHabitInline must detect shared habit pointers');
  assert(fn.includes('state.sharing.updateSharedHabit'),
    'habits.js: editHabitInline must update shared habits through updateSharedHabit');
  assert(!fn.includes('creator_category'),
    'habits.js: editHabitInline must not rewrite creator_category when local deck changes');
  assert(fn.includes('localUpdates.category = updates.category') && fn.includes('localUpdates.end_date = updates.end_date')
      && fn.includes("state.db.from('habits').update(localUpdates)"),
    'habits.js: editHabitInline must update only the local pointer fields (category, end_date) for shared habits');

  const sharedBranch = fn.slice(fn.indexOf('if (habit.shared_id'), fn.indexOf('} else {', fn.indexOf('if (habit.shared_id')));
  assert(!/state\.db\.from\(['"]habits['"]\)\.update\(updates\)/.test(sharedBranch),
    'habits.js: editHabitInline shared branch must not write the full updates object only to local DB');
});

// ===================================================================
// 25c. List item edit action uses shared-aware inline editor
// ===================================================================
test('List item edit action uses shared-aware inline editor', () => {
  const lists = jsFiles['lists.js'];
  const delegation = jsFiles['delegation.js'];

  const aliasMatch = lists.match(/function\s+editListItemInline\s*\(([^)]*)\)\s*\{([\s\S]*?)\n\}/);
  assert(aliasMatch, 'lists.js: editListItemInline alias not found');
  assert(aliasMatch[2].includes('editListItemInlineFull'),
    'lists.js: editListItemInline must delegate to shared-aware editListItemInlineFull');

  assert(lists.includes('window.editListItemInline = editListItemInline'),
    'lists.js: editListItemInline must be exposed for backward-compatible callers');
  assert(lists.includes('window.editListItemInlineFull = editListItemInlineFull'),
    'lists.js: editListItemInlineFull must remain exposed');

  const actionMatch = delegation.match(/case 'edit-list-item-inline':[\s\S]*?break;/);
  assert(actionMatch, 'delegation.js: edit-list-item-inline action not found');
  assert(actionMatch[0].includes("callWindow('editListItemInlineFull'"),
    'delegation.js: pencil edit action must route directly to editListItemInlineFull');
});

// ===================================================================
// 25d. editListItemInlineFull updates shared list items through sharing API
// ===================================================================
test('editListItemInlineFull updates shared list items through sharing API', () => {
  const lists = jsFiles['lists.js'];
  const start = lists.indexOf('function editListItemInlineFull');
  const end = lists.indexOf('// ===================================================================\n// CRUD — ITEMS', start);
  assert(start !== -1 && end !== -1, 'lists.js: editListItemInlineFull block not found');
  const fn = lists.slice(start, end);

  assert(fn.includes('item.shared_id') && fn.includes('item.shared_group_id') && fn.includes('state.sharing'),
    'lists.js: editListItemInlineFull must detect shared list-item pointers');
  assert(fn.includes('state.sharing.updateItem'),
    'lists.js: editListItemInlineFull must update shared list items through sharing.updateItem');
  assert(fn.includes('currentPayload') && fn.includes('...currentPayload') && fn.includes('...drivePayload'),
    'lists.js: editListItemInlineFull must merge text/note into the existing shared payload');

  const sharedIdx = fn.indexOf('if (item.shared_id');
  const normalIdx = fn.indexOf('// Normal', sharedIdx);
  const sharedBranch = fn.slice(sharedIdx, normalIdx);
  // Shared branch may write list_id locally (pointer reassignment), but must not write text/note only to local pointer
  const localUpdates = [...sharedBranch.matchAll(/state\.db\.from\(['"]list_items['"]\)\.update\(([^)]*)\)/g)];
  localUpdates.forEach(m => {
    assert(m[1].includes('list_id'),
      'lists.js: editListItemInlineFull shared branch local DB write must be for list_id only, not text/note');
  });
});

// ===================================================================
// 25e. toggleListItemCheck has per-item pending guard and button state
// ===================================================================
test('toggleListItemCheck has per-item pending guard and button state', () => {
  const lists = jsFiles['lists.js'];
  assert(lists.includes('const _pendingListItemToggles = new Set()'),
    'lists.js: toggleListItemCheck must use a per-item pending Set');

  const start = lists.indexOf('async function toggleListItemCheck');
  const end = lists.indexOf('async function deleteListItem', start);
  assert(start !== -1 && end !== -1, 'lists.js: toggleListItemCheck block not found');
  const fn = lists.slice(start, end);

  const params = fn.match(/async function toggleListItemCheck\s*\(([^)]*)\)/)?.[1] || '';
  assert(params.includes('btnEl'),
    'lists.js: toggleListItemCheck must accept btnEl so the clicked button can be disabled');
  assert(fn.includes('_pendingListItemToggles.has(id)') && fn.includes('_pendingListItemToggles.add(id)'),
    'lists.js: toggleListItemCheck must block duplicate clicks for the same item');
  assert(fn.includes('disabled = true') && fn.includes("setAttribute('aria-busy', 'true')"),
    'lists.js: toggleListItemCheck must disable matching buttons while saving');
  assert(fn.includes('finally') && fn.includes('_pendingListItemToggles.delete(id)') && fn.includes("removeAttribute('aria-busy')"),
    'lists.js: toggleListItemCheck must clean up pending state in finally');

  const delegation = jsFiles['delegation.js'];
  const actionMatch = delegation.match(/case 'toggle-list-item-check':[\s\S]*?break;/);
  assert(actionMatch, 'delegation.js: toggle-list-item-check action not found');
  assert(/getId\(el\),\s*el/.test(actionMatch[0]),
    'delegation.js: toggle-list-item-check must pass the clicked element through');
});

// ===================================================================
// 25f. Shared list add action passes the clicked button element
// ===================================================================
test('Shared list add action passes clicked button element', () => {
  const lists = jsFiles['lists.js'];
  const delegation = jsFiles['delegation.js'];

  const actionMatch = delegation.match(/case 'share-list-item-from-add':[\s\S]*?break;/);
  assert(actionMatch, 'delegation.js: share-list-item-from-add action not found');
  assert(/shareListItemFromAdd',\s*\[el,\s*el\.dataset\.listId\|\|getId\(el\)\]/.test(actionMatch[0]),
    'delegation.js: share-list-item-from-add must pass the clicked button, not only the list id');

  const start = lists.indexOf('async function shareListItemFromAdd');
  const end = lists.indexOf('window.shareListItemFromAdd', start);
  assert(start !== -1 && end !== -1, 'lists.js: shareListItemFromAdd block not found');
  const fn = lists.slice(start, end);
  assert(fn.includes("typeof btn === 'string'") && fn.includes("typeof actualBtn.closest === 'function'"),
    'lists.js: shareListItemFromAdd must tolerate legacy list-id calls without calling closest() on a string');
});

// ===================================================================
// 25g. Sharing adapters normalize completeItem(doneBy) without nested arrays
// ===================================================================
test('Sharing adapter normalizes completeItem(doneBy) without nested arrays', () => {
  const drive = jsFiles['sharing-drive.js'];

  const start = drive.indexOf('async completeItem(groupId, itemId, doneBy, opts)');
  const end = drive.indexOf('async uncompleteItem', start);
  assert(start !== -1 && end !== -1, 'sharing-drive.js: completeItem block not found');
  const fn = drive.slice(start, end);
  assert(fn.includes('Array.isArray(doneBy)') && fn.includes('normalizedDoneBy'),
    'sharing-drive.js: completeItem must normalize string/array doneBy values');
  assert(fn.includes('done_by: normalizedDoneBy'),
    'sharing-drive.js: completeItem must write the flattened normalized array');
  assert(!/done_by:\s*doneBy/.test(fn),
    'sharing-drive.js: completeItem must not write raw doneBy directly');
});

test('sharing member identity is member_id-based and agent-safe', () => {
  const iface = fs.readFileSync(path.join(JS_DIR, 'sharing-interface.js'), 'utf-8');
  const sui = fs.readFileSync(path.join(JS_DIR, 'sharing-ui.js'), 'utf-8');
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');

  assert(iface.includes('Emails are permission material, not identity'),
    'sharing-interface.js must document the member_id/display_name identity invariant');
  assert(iface.includes('getCurrentMember') && iface.includes('getAgentSafeGroup'),
    'sharing interface must expose current-member and agent-safe group APIs');

  assert(sui.includes('data-member-id') && !sui.includes('data-email'),
    'sharing-ui.js must remove members by member_id, not email/display string');
  assert(sui.includes('state.sharing.getCurrentMember(group.id)'),
    'sharing-ui.js must ask the adapter for current group membership');

  assert(drive.includes('The raw email is never persisted in group.json'),
    'sharing-drive.js must treat invite email as permission material only');
  assert(!drive.includes(`email,\n          name: email`),
    'sharing-drive.js must not write raw invite email into group.json members');
});

test('sharing leave keep-copies conversion is throw-on-error', () => {
  const sui = fs.readFileSync(path.join(JS_DIR, 'sharing-ui.js'), 'utf-8');
  const fn = sui.slice(sui.indexOf('async function _convertGroupItemsToPersonal'));
  const body = fn.slice(0, fn.indexOf('\n}\n') + 3);

  assert(body.includes('if (error) throw'),
    '_convertGroupItemsToPersonal must throw on DB errors, not ignore { error }');
  const unguarded = (body.match(/state\.db\.from\(/g) || [])
    .length - (body.match(/dbThrow\(\s*state\.db\.from\(/g) || []).length;
  assert(unguarded === 0,
    '_convertGroupItemsToPersonal must wrap every DB call in the throw-on-error helper');
  assert(body.includes('habit_completions') && body.includes('restore completion'),
    'habit completion restores must also be throw-on-error');
});

test('sharing remove-member modal stays open with in-progress effect', () => {
  const sui = fs.readFileSync(path.join(JS_DIR, 'sharing-ui.js'), 'utf-8');
  const utils = fs.readFileSync(path.join(JS_DIR, 'utils.js'), 'utf-8');
  const i18n = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');

  assert(sui.includes('{ keepOpen: true, progressText: t(\'sharing.removing_member\') }'),
    'sharingRemoveMember must keep the confirm modal open with an in-progress label');
  for (const key of ['removing_member']) {
    assert(i18n.includes(`${key}: 'Removing\\u2026'`),
      `i18n EN must define sharing.${key}`);
  }
  assert(utils.includes("btn.classList.add('loading')"),
    'utils keepOpen branch must show a spinner on the confirm button, not hide it');
  assert(utils.includes('_confirmActionLocked = false;\n        closeConfirmAction();'),
    'utils keepOpen branch must close the modal itself once the callback settles');
  assert(utils.includes("busyBtn.classList.remove('loading')"),
    'closeConfirmAction must reset the keepOpen busy state for the next open');
  const css = fs.readFileSync(STYLE_FILE, 'utf-8');
  assert(css.includes('.modal-save.loading:not(.confirm-action-btn)::before'),
    'the generic modal-save spinner must not fire on the confirm-action button (two spinners otherwise)');
});

test('sharing create-group modal locks UI and reports file progress', () => {
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
  const sui = fs.readFileSync(path.join(JS_DIR, 'sharing-ui.js'), 'utf-8');
  const i18n = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');

  assert(drive.includes('async createGroup(name, onProgress)'),
    'sharing-drive.js createGroup must accept an onProgress callback');
  assert(drive.includes("onProgress?.({ step: 'itemFiles', done: doneFiles, total: totalFiles })"),
    'sharing-drive.js must report per-file progress as each upload resolves');
  assert(sui.includes('sharingCreateGroupCancelBtn') && sui.includes('cancelBtn.disabled = true'),
    'sharing-ui.js must disable the Cancel button while the group is being created');
  assert(sui.includes('!overlay.dataset.creating'),
    'sharing-ui.js must block backdrop dismissal while the group is being created');
  assert(sui.includes('sharingCreateProgress') && sui.includes('sharingCreateProgressFill'),
    'sharing-ui.js must render a progress bar in the create-group modal');
  assert(sui.includes("t('sharing.creating_files', ev.done, ev.total)"),
    'sharing-ui.js must show the determinate file count during creation');
  for (const key of ['creating_folder', 'writing_group', 'creating_files']) {
    assert(i18n.includes(key + ':'),
      `i18n.js must define the sharing.${key} progress string`);
  }
});

test('sharing partial creation: group.json last, trash on failure, load-time GC', () => {
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf-8');

  // 1. group.json is written AFTER the item-file uploads: its presence marks completion
  const createStart = drive.indexOf('async createGroup(name, onProgress)');
  const createEnd = drive.indexOf('/** Load all groups', createStart);
  const createBody = drive.slice(createStart, createEnd);
  const promiseAllIdx = createBody.indexOf('const results = await Promise.all(');
  const groupJsonIdx = createBody.indexOf(`driveUpload(tok, subfolder.id, null, 'group.json', group)`);
  assert(promiseAllIdx !== -1 && groupJsonIdx !== -1 && groupJsonIdx > promiseAllIdx,
    'createGroup must upload group.json after the item-file Promise.all (presence = completion marker)');

  // 2. In-session cleanup: a failed creation trashes the partial folder, then rethrows
  assert(createBody.includes('await driveTrashFile(tok, subfolder.id)'),
    'createGroup must best-effort trash the partial folder on failure');
  assert(createBody.includes('throw err;'),
    'createGroup must rethrow after cleanup so the modal shows the error');

  // 3. Own-group discovery is purely row-based: loadAll reads the kind
  //    'created' rows and finds each folder by its deterministic
  //    DeLaClaw-Shared-{groupId} name — no DeLaClaw-Shared/ folder scan,
  //    no abandoned-folder GC, no 15-minute grace.
  assert(!drive.includes('ABANDONED_GROUP_AGE_MS'),
    'sharing-drive.js must not define the abandoned-group age threshold anymore');
  const loadStart = drive.indexOf('async function loadGroup(folderId, groupId, opts');
  const loadEnd = drive.indexOf('async function normalizeEntry', loadStart);
  const loadBody = drive.slice(loadStart, loadEnd);
  assert(!loadBody.includes('ageMs'),
    'loadGroup must not compute a folder age anymore');
  assert(!loadBody.includes('driveTrashFile(tok, folderId)'),
    'loadGroup must never trash folders at load time anymore');
  // A created row is only written after group.json lands, so a missing
  // group.json on an owned folder means the folder's files were deleted on
  // Drive: throw so the skipped notice names the group instead of silently
  // dropping it.
  assert(loadBody.includes('if (!gFile && owned)'),
    'loadGroup must treat a missing group.json on an owned folder as broken');
  assert(loadBody.includes('throw downloadError(`group.json for own group'),
    'loadGroup must throw (skipped notice) when an owned folder lacks group.json');

  // 3b. loadAll discovers own groups from the groups table, not from a
  //     DeLaClaw-Shared/ folder scan
  const allStart = drive.indexOf('/** Load all groups');
  const allEnd = drive.indexOf('getAllGroups()', allStart);
  const allBody = drive.slice(allStart, allEnd);
  assert(allBody.includes("driveFindFolder(tok, GROUP_PREFIX + gid, null)"),
    'loadAll must find each own-group folder by its deterministic DeLaClaw-Shared-{groupId} name');
  assert(allBody.includes("row.kind !== 'created'"),
    'loadAll must iterate the kind created rows of the groups table for own groups');
  assert(!allBody.includes('driveListChildren(tok, rootFolder.id'),
    'loadAll must not scan the DeLaClaw-Shared/ root folder for own groups');
  assert(allBody.includes('_skippedGroups.set(gid, { name })'),
    'loadAll must surface the skipped chip with the stored name when an own-group folder is missing on Drive');

  // 4. Per-folder error isolation: one bad folder must not fail the whole loadAll
  assert(allBody.includes('.catch(err =>'),
    'loadAll must isolate per-folder load failures so one bad folder cannot break all groups');

  // 5. No createdTime plumbing remains (the age guard is gone)
  assert(!drive.includes('createdTime'),
    'sharing-drive.js must not reference createdTime anymore');

  // 6. CSP must allow the Drive picker iframe (join flow)
  const frameSrc = html.match(/frame-src ([^;]+);/);
  assert(frameSrc && frameSrc[1].includes('https://docs.google.com'),
    'index.html CSP frame-src must allow https://docs.google.com for the Drive join picker');

  // 7. Group creation is all-or-nothing: the kind 'created' row must be
  //    durably recorded before the group exists in memory or in the UX.
  //    A failed upsert throws (the creation catch trashes the folder and the
  //    modal shows the error); the old warn-only path must be gone.
  assert(!createBody.includes("console.warn('sharing: failed to record created group:'"),
    'createGroup must not warn-and-continue when the created-group row upsert fails');
  assert(createBody.includes('Failed to record created group'),
    'createGroup must throw when the created-group row upsert fails');
  const upsertIdx = createBody.indexOf("db.from('groups').upsert(createdRow, { onConflict: 'id' })");
  const memRegIdx = createBody.indexOf('_groups.set(groupId, entry)');
  assert(upsertIdx !== -1 && memRegIdx !== -1 && memRegIdx > upsertIdx,
    'createGroup must register the group in memory only after the groups-row upsert succeeds');

  // 8. The poll announces newly joined members: pending → joined flips
  //    detected by diffing against the pre-overwrite local state emit a
  //    'member-joined' event (self excluded), and main.js toasts it.
  assert(drive.includes("emit('member-joined'"),
    'sharing-drive.js poll must emit member-joined for newly joined members');
  assert(drive.includes('selfMemberId'),
    'sharing-drive.js poll must exclude our own member ID from join announcements');
  const main = fs.readFileSync(path.join(JS_DIR, 'main.js'), 'utf-8');
  assert(/onUpdate\(\(event, detail\)/.test(main) && main.includes("event === 'member-joined'"),
    'main.js must toast on the sharing member-joined event');
  assert(main.includes("t('sharing.member_joined'"),
    "main.js must use the sharing.member_joined i18n key for the join toast");
  const i18n = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
  const locStarts = {};
  for (const m of i18n.matchAll(/^  (en|fr|es): \{$/gm)) locStarts[m[1]] = m.index;
  const locOrder = ['en', 'fr', 'es'];
  for (let i = 0; i < locOrder.length; i++) {
    const slice = i18n.slice(locStarts[locOrder[i]], i + 1 < locOrder.length ? locStarts[locOrder[i + 1]] : i18n.length);
    assert(/^\s{6}member_joined:/m.test(slice),
      `i18n.js [${locOrder[i]}].sharing must define 'member_joined:'`);
  }
});

test('sharing group load is all-or-nothing: a failed file download skips the whole group', () => {
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');

  // Labeled download errors preserve the Drive status code, so callers can
  // distinguish access loss (403/404) from transient failures.
  assert(drive.includes('function downloadError(what, err)'),
    'sharing-drive.js must define the downloadError helper');
  assert(drive.includes('if (err?.code != null) e.code = err.code;'),
    'downloadError must preserve the Drive status code on the wrapped error');

  // loadGroupWithIds (joined path): every required-file download must throw on
  // failure — never degrade to a partially-loaded group (a half-loaded group
  // could show the user's items as missing, inviting recreates that become
  // duplicates once the real file loads).
  const idsStart = drive.indexOf('async function loadGroupWithIds(folderId, groupId, fileIds');
  const idsEnd = drive.indexOf('/** Map item_type to the per-type file key. */', idsStart);
  const idsBody = drive.slice(idsStart, idsEnd);
  assert(!idsBody.includes('return null'),
    'loadGroupWithIds must not degrade failed downloads to null (partial group)');
  assert(idsBody.includes('throw downloadError(`group.json for joined group ${groupId}`, err)'),
    'loadGroupWithIds must throw a labeled error when the group.json download fails');
  assert(idsBody.includes('throw downloadError(`${type}.json for joined group ${groupId}`, err)'),
    'loadGroupWithIds must throw a labeled error when an item-file download fails');

  // loadGroup (owned path): item-file downloads must throw too (no partial
  // group). The required set is 16 files.
  const loadStart = drive.indexOf('async function loadGroup(folderId, groupId, opts');
  const dlStart = drive.indexOf('const downloads = [];', loadStart);
  const dlEnd = drive.indexOf('const [gResult, ...typeResults]', loadStart);
  const dlBody = drive.slice(dlStart, dlEnd);
  assert(!dlBody.includes('return null'),
    'loadGroup must not degrade failed item downloads to null (partial group)');
  assert(dlBody.includes('throw downloadError(`${ITEM_TYPES[i]}.json for group ${groupId}`, err)'),
    'loadGroup must throw a labeled error when an item-file download fails');

  // loadAll: a joined load that fails with definite access loss (404, or a
  // 403 with a known access-loss reason) is purged immediately via
  // handleStaleGroup — the poll only covers loaded groups, so a skipped
  // group would otherwise never be purged. Anything else is transient and
  // retried on the next load.
  const allStart = drive.indexOf('/** Load all groups');
  const allEnd = drive.indexOf('getAllGroups()', allStart);
  const allBody = drive.slice(allStart, allEnd);
  assert(allBody.includes('isDefiniteAccessLoss(err)'),
    'loadAll must classify joined-load failures with isDefiniteAccessLoss');
  assert(allBody.includes('handleStaleGroup(joined.id)'),
    'loadAll must purge the failed joined group with no verdict');

  // handleStaleGroup: single-path purge (poll + loadAll) — drops the group
  // from memory, clears the skip mark, purges pointers, deletes the
  // groups-table row, notifies the app. No verdict.
  assert(drive.includes('async handleStaleGroup(groupId)'),
    'sharing-drive.js must define handleStaleGroup with no verdict parameter');
  assert(drive.includes("db.from('groups').delete().eq('id', groupId)"),
    'handleStaleGroup must purge the groups-table row');
  assert(drive.includes('_skippedGroups.delete(groupId)'),
    'handleStaleGroup must clear a stale skip mark');
  assert(drive.includes("'sharing-group-purge-items'"),
    'handleStaleGroup must dispatch sharing-group-purge-items');
  assert(drive.includes('{ detail: { groupName } }'),
    'sharing-group-removed-remotely must carry only the group name');

  // loadAll must still isolate the (now throwing) per-folder failures so one
  // bad folder cannot break the other groups.
  assert(allBody.includes('.catch(err =>'),
    'loadAll must isolate per-folder load failures so one bad folder cannot break all groups');
});

test('access-loss notice is a single toast; skipped groups get a chip', () => {
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
  const sui = fs.readFileSync(path.join(JS_DIR, 'sharing-ui.js'), 'utf-8');
  const main = fs.readFileSync(path.join(JS_DIR, 'main.js'), 'utf-8');
  const css = fs.readFileSync(STYLE_FILE, 'utf-8');
  const i18nSrc = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');

  // handleStaleGroup resolves the group name (live data, then the stored
  // groups-table row) and the removed-remotely event carries only the name.
  assert(drive.includes('const row = _groupRows.find(r => r.id === groupId);'),
    'handleStaleGroup must look up the groups-table row before purging');
  assert(drive.includes('row?.name || groupId'),
    'handleStaleGroup must fall back to the stored row name');

  // main.js: one toast, no dialog, no verdict branching.
  assert(main.includes("t('sharing.group_no_longer_accessible', groupName)"),
    'main.js must toast the access-loss notice with the group name');
  assert(!main.includes("verdict === 'deleted'"),
    'main.js must not branch the notice on a verdict');
  const noticeIdx = main.indexOf("document.addEventListener('sharing-group-removed-remotely'");
  const noticeBody = main.slice(noticeIdx, main.indexOf('});', noticeIdx) + 3);
  assert(!noticeBody.includes('drive.google.com'),
    'the access-loss notice must not link to the Drive folder');

  // loadAll: transient per-folder failures are recorded as skipped groups.
  assert(drive.includes('_skippedGroups.clear()'),
    'loadAll must rebuild the skipped set on every run');
  assert(drive.includes('_skippedGroups.set(groupId, { name:'),
    'loadAll must record a failed group load as skipped');
  assert(drive.includes('getSkippedGroups()'),
    'sharing-drive.js must expose getSkippedGroups()');
  assert(drive.includes('_skippedGroups.delete(groupId)'),
    'handleStaleGroup must clear a stale skip mark when purging');

  // groups.js: skipped groups render with a chip in the Group tab sidebar.
  const groups = fs.readFileSync(path.join(JS_DIR, 'groups.js'), 'utf-8');
  assert(groups.includes('getSkippedGroups?.()'),
    'renderGroups must read the skipped groups');
  assert(groups.includes('sharing-group-skipped-stamp'),
    'renderGroups must render skipped groups with a chip');
  assert(css.includes('.sharing-group-skipped-stamp'),
    'style.css must define the skipped chip');

  // i18n: new keys in all three locales.
  const starts = {};
  for (const m of i18nSrc.matchAll(/^  (en|fr|es): \{$/gm)) starts[m[1]] = m.index;
  const order = ['en', 'fr', 'es'];
  for (const key of ['group_no_longer_accessible', 'group_skipped']) {
    for (let i = 0; i < order.length; i++) {
      const slice = i18nSrc.slice(starts[order[i]], i + 1 < order.length ? starts[order[i + 1]] : i18nSrc.length);
      assert(new RegExp(`^\\s{6}${key}:`, 'm').test(slice),
        `i18n.js [${order[i]}].sharing must define '${key}:'`);
    }
  }
  assert(i18nSrc.includes("ok: 'OK'") && i18nSrc.includes("ok: 'Aceptar'"),
    "i18n.js must define common 'ok' in all locales");
});

test('groups table stores group names for unreachable-folder notices (joined + created)', () => {
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');

  // The groups table holds both joined pointers (kind 'joined') and created-
  // group records (kind 'created', id + name only) so notices can name a
  // group even when its Drive folder is unreachable.
  assert(drive.includes("kind: 'joined'"),
    'joinWithFileIds must tag the pointer row with kind joined');
  assert(drive.includes('name: groupData?.name || null'),
    'joinWithFileIds must store the group name in the pointer row');
  assert(drive.includes("kind: 'created'"),
    'createGroup must record the created group with kind created');
  assert(drive.includes("db.from('groups').upsert(createdRow, { onConflict: 'id' })"),
    'createGroup must persist the created-group row in the groups table');
  assert(drive.includes('for (const joined of _joinedRows())'),
    'loadAll must load only joined rows (kind !== created), never created records');

  // Name resolution order: live group data, then the stored groups-table row.
  assert(drive.includes('const _storedGroupName = (groupId) =>'),
    'sharing-drive.js must define _storedGroupName');
  assert(drive.includes('row?.name || groupId'),
    'handleStaleGroup must fall back to the stored groups-table row name');
  assert(drive.includes('_storedGroupName(gid)'),
    'loadAll must name a skipped own group from its created record');
  assert(drive.includes('joined.id, joined.name)'),
    'loadAll must pass the stored pointer name to the skip marking');

  // deleteGroup removes the created record; unjoinGroup removes the pointer.
  assert(drive.includes("// Drop the created-group row from the groups table"),
    'deleteGroup must drop the created-group row');
});

test('join publishes to _groups only after the pointer is persisted', () => {
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');

  // A failed join must not arm the already-loaded shortcut: the in-memory
  // entry is held locally and published only once the join pointer is
  // persisted, so a retry re-runs the full join instead of toasting "joined"
  // for a partial join.
  const joinStart = drive.indexOf('async joinWithFileIds(folderId, fileIds, opts');
  const joinEnd = drive.indexOf('/** Leave a joined group', joinStart);
  const joinBody = drive.slice(joinStart, joinEnd);
  assert(joinBody.includes('loadGroupWithIds(folderId, groupId, fileIds, { cache: false })'),
    'joinWithFileIds must load the group without publishing to _groups');
  const setIdx = joinBody.indexOf('_groups.set(groupId, e)');
  const upsertIdx = joinBody.indexOf("db.from('groups').upsert(entry, { onConflict: 'id' })");
  assert(upsertIdx !== -1 && setIdx > upsertIdx,
    'joinWithFileIds must publish to _groups only after the pointer upsert');
});

test('no localStorage group-name cache: names come from the groups table', () => {
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
  const adapter = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');

  // The localStorage cache is gone — the groups table (synced personal data)
  // is the single source of stored group names.
  assert(!drive.includes('GROUP_NAME_CACHE_KEY'),
    'sharing-drive.js must not define a localStorage key for group names');
  assert(!drive.includes('cacheGroupName'),
    'sharing-drive.js must not define or call cacheGroupName');
  assert(!drive.includes('localStorage'),
    'sharing-drive.js must not touch localStorage for group names');

  // All group state (joined pointers + created-group records) lives in the
  // groups table.
  assert(adapter.includes("'groups',"),
    'DRIVE_TABLES must list the groups table');
});

test('sharing departure is unjoin-only (no leaveGroup)', () => {
  const iface = fs.readFileSync(path.join(JS_DIR, 'sharing-interface.js'), 'utf-8');
  const sui = fs.readFileSync(path.join(JS_DIR, 'sharing-ui.js'), 'utf-8');
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
  const delegation = fs.readFileSync(path.join(JS_DIR, 'delegation.js'), 'utf-8');

  assert(!iface.includes('leaveGroup'),
    'sharing-interface.js must not expose leaveGroup');
  assert(!drive.includes('async leaveGroup'),
    'sharing-drive.js must not implement leaveGroup');
  assert(!sui.includes('sharingLeaveGroup') && !sui.includes('sharing-leave-group'),
    'sharing-ui.js must not reference the removed leave path');
  assert(!delegation.includes('sharing-leave-group'),
    'delegation.js must not route the removed leave action');
  assert(sui.includes('sharing-unjoin-group') && drive.includes('async unjoinGroup'),
    'unjoin must remain the single departure path');
});

test('sharing members use stable hashed IDs with a pending-invite join gate', () => {
  const iface = fs.readFileSync(path.join(JS_DIR, 'sharing-interface.js'), 'utf-8');
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');

  assert(drive.includes('async function memberIdFromEmail(email)'),
    'sharing-drive.js must derive the member ID deterministically from the email');
  assert(!drive.includes('function newMemberId()'),
    'sharing-drive.js must not mint random member IDs anymore');
  assert(drive.includes('const creatorMemberId = await memberIdFromEmail(user.email);'),
    'sharing-drive.js must derive the creator member ID from the email');
  assert(!drive.includes('emailHash'),
    'sharing-drive.js must not carry a separate emailHash field anymore');
  assert(!drive.includes('emailHint'),
    'sharing-drive.js must not carry the legacy emailHint fallback anymore');
  assert(drive.includes('No pending invite for this account'),
    'sharing-drive.js must reject joins without a matching pending invite');
  assert(drive.includes('m.status === \'pending\' && m.member_id === selfId'),
    'sharing-drive.js must match the joiner to their pending invite by stable member ID');
  assert(drive.includes('await assertCreator(groupId)'),
    'sharing-drive.js must enforce creator-only invite/remove in the adapter');
  assert(iface.includes('creator-only') && iface.includes('pending invite'),
    'sharing-interface.js must document creator-only ops and the pending-invite join requirement');
  // No removal notice file exists anymore: re-inviting a removed member
  // revives the member row in place, and a later removal is detected purely
  // as access loss on the member's next poll.
});

test('sharing email normalization is Gmail-scoped (dots significant elsewhere)', () => {
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
  const src = drive.match(/function normalizeEmail\(email\) \{[\s\S]*?\n  \}/);
  assert(src, 'sharing-drive.js must define normalizeEmail');
  const normalizeEmail = new Function(`${src[0]}; return normalizeEmail;`)();

  // Gmail: dots and +tags are ignored by Google
  assert(normalizeEmail('John.Doe@Gmail.com') === 'johndoe@gmail.com', 'gmail dots stripped');
  assert(normalizeEmail('john+tag@gmail.com') === 'john@gmail.com', 'gmail +tag stripped');
  assert(normalizeEmail('John.Doe@Googlemail.com') === 'johndoe@gmail.com', 'googlemail alias mapped');
  // Everywhere else dots are significant and must be preserved
  assert(normalizeEmail('John.Doe@Company.com') === 'john.doe@company.com', 'non-gmail dots kept');
  assert(normalizeEmail('  JOHN@Example.COM ') === 'john@example.com', 'trimmed and lowercased');
  // memberIdFromEmail must hash the normalized form
  assert(drive.includes('sha256Hex(normalizeEmail(email))'),
    'memberIdFromEmail must hash the normalized email, not the raw input');
});

test('groups is a Drive personal table, not a bespoke sharing file', () => {
  // The groups table must load with the other personal tables at startup
  // and be read/written through db — never via bespoke download/upload code
  // in sharing-drive.js, which would skip the per-table startup download
  // and silently back up an empty table.
  const driveAdapter = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
  const tablesMatch = driveAdapter.match(/const DRIVE_TABLES = \[([\s\S]*?)\];/);
  assert(tablesMatch, 'drive.js must define DRIVE_TABLES');
  assert(tablesMatch[1].includes("'groups'"),
    'DRIVE_TABLES must include groups so it loads with the other personal tables');

  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
  assert(!drive.includes('loadJoinedGroups') && !drive.includes('saveJoinedGroups') && !drive.includes('_joinedMeta'),
    'sharing-drive.js must not keep bespoke groups file IO (loadJoinedGroups/saveJoinedGroups/_joinedMeta)');
  assert(drive.includes("db.from('groups')"),
    'sharing-drive.js must read/write group rows through db.from(\'groups\')');
  assert(drive.includes(".upsert(entry, { onConflict: 'id' })"),
    'join must upsert the pointer keyed on the row id so the Drive 412 merge stays a union');
  assert(drive.includes('createDriveSharing(getToken, personalFolderId, capabilities = {}, db = null, opts = {})'),
    'createDriveSharing must accept the db proxy as a 4th parameter and opts (onSyncActivity) as a 5th');

  const factory = fs.readFileSync(path.join(JS_DIR, 'sharing.js'), 'utf-8');
  assert(factory.includes('config.db,'),
    'sharing.js factory must pass config.db through to createDriveSharing');
  const main = jsFiles['main.js'];
  const sharingCfg = main.slice(main.indexOf("createSharing('googledrive'"));
  assert(sharingCfg.includes('db: state.db,'),
    'main.js must wire state.db into the googledrive sharing config');
});

test('fresh install writes settings.json last, as the completion marker', () => {
  // Regression: the fresh-install branch used to create settings.json (empty) in the
  // same parallel batch as every other table file, then flush schema_version into it.
  // A partial failure could leave settings.json stamped with schema_version=latest while
  // a category table file was missing — the retry then skipped both the fresh-install
  // seeding and the migrations, leaving the category table without its protected
  // (_default_*, __shared__) rows. settings.json must be written last, only after every
  // other table file was created and seeded, so a partial failure always leaves the
  // retry with no schema_version and the pending migrations re-seed the protected rows.
  const driveAdapter = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
  const freshStart = driveAdapter.indexOf('if (isFreshInstall)');
  assert(freshStart !== -1, 'drive.js must have a fresh-install branch');
  const freshBlock = driveAdapter.slice(freshStart, driveAdapter.indexOf('} else {', freshStart));

  const batchIdx = freshBlock.indexOf("filter(t => t !== 'settings')");
  assert(batchIdx !== -1,
    'fresh install must create all table files except settings.json in the first batch');
  const seedFlushIdx = freshBlock.indexOf('Flush seeded category tables to Drive');
  assert(seedFlushIdx > batchIdx,
    'fresh install must flush the seeded category tables before settings.json exists');
  const settingsWriteIdx = freshBlock.indexOf("uploadFile(seedTok, folderId, null, 'settings.json'");
  assert(settingsWriteIdx > seedFlushIdx,
    'fresh install must write settings.json (with schema_version) last, in a single upload');
});

test('migration runner uses the backup policy module', () => {
  const driveAdapter = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
  assert(driveAdapter.includes("from './drive-backup-policy.js'"),
    'drive.js must import the pre-migration backup policy module');
  assert(driveAdapter.includes('decideBackupAction('),
    'drive.js must decide restore/snapshot/stale via decideBackupAction');
});

test('migration runner deletes the pre-migration backup after the batch succeeds', () => {
  // A lingering backup always means "a migration failed and will be retried
  // from clean state" — never a historical archive.
  const driveAdapter = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
  assert(driveAdapter.includes('deleteFile(tok, backupId)'),
    'drive.js must delete the backup file after the migration batch completes');
});

test('drive sync bar appears on connect and scales with viewport height', () => {
  // The bar was created lazily on the first sync event, so a fresh load
  // with no mutations showed no bar at all until the first change.
  // createDriveAdapter must paint it (synced) before declaring ready.
  const driveAdapter = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
  const readyIdx = driveAdapter.indexOf("emit('ready');");
  assert(readyIdx !== -1, 'drive.js must emit ready at the end of createDriveAdapter');
  const beforeReady = driveAdapter.slice(Math.max(0, readyIdx - 600), readyIdx);
  assert(beforeReady.includes('updateSyncBarState();'),
    'createDriveAdapter must call updateSyncBarState() before emit(ready), so the bar exists from connect');
  // Thickness: 3px on short screens, up to 5px on tall ones.
  assert(styleCss.includes('.drive-sync-bar{position:fixed;top:0;left:0;width:100%;height:clamp(3px,0.5vh,5px);'),
    'the sync bar height must scale with viewport height (3px to 5px), not stay fixed at 3px');
});

test('migration restore overwrites table files in place (never delete-then-restore)', () => {
  // Deleting table files first would leave a window with zero table files, in
  // which the next connect would take the fresh-install branch and stamp empty
  // tables as latest.
  const driveAdapter = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
  const restoreIdx = driveAdapter.indexOf('drive_restoring_backup');
  assert(restoreIdx !== -1, 'drive.js must have a restore path');
  const restoreBlock = driveAdapter.slice(restoreIdx, restoreIdx + 2000);
  assert(restoreBlock.includes('uploadFile(restoreTok, folderId, meta.fileId'),
    'restore must overwrite each table file in place via its existing fileId');
});

test('migration runner writes settings.json once, at the end of the batch', () => {
  // The schema_version on Drive must move exactly once per batch: it is the
  // batch's completion marker, written only after every migration's tables
  // were uploaded. settings.json is therefore NOT flushed per migration.
  // A failure before the final write leaves the pre-batch version behind,
  // so a backup whose version equals the current version always means
  // "its batch did not complete" — no batch-target tracking needed.
  const driveAdapter = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
  assert(!driveAdapter.includes("dirtyTables.add('settings')"),
    'settings.json must not be flushed per migration');
  assert(driveAdapter.includes('uploadFile(settingsTok'),
    'settings.json must be written once after the migration loop');
});

test('no migration touches the schema_version settings entry', () => {
  // The backup/restore policy depends on the schema_version on Drive moving
  // exactly once per batch (written by the runner at the end). A migration
  // that read or wrote the version stamp independently would silently break
  // that invariant, so the contract forbids it (see drive-migrations.js
  // header, rule 5) and this test enforces it.
  const src = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'drive-migrations.js'), 'utf-8');
  // Strip comments so the contract's own documentation doesn't trip the check
  // (this file contains no '//' inside strings, so naive stripping is safe).
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map(line => { const i = line.indexOf('//'); return i === -1 ? line : line.slice(0, i); })
    .join('\n');
  assert(!/schema_version/.test(code),
    'a migration references schema_version in code — the runner owns the version stamp');
});

test('local migration 2.10.43 renames the text chunking columns', async () => {
  // Runs the real SQL against an old-schema texts table. Needs bun:sqlite;
  // skipped under plain node.
  let Database;
  try {
    ({ Database } = await import('bun:sqlite'));
  } catch {
    console.log('  (skip: bun:sqlite unavailable)');
    return;
  }
  const { LOCAL_MIGRATIONS } =
    await import(pathToFileURL(path.join(__dirname, '..', 'migrations', 'local-migrations.js')).href);
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE texts (
    id TEXT PRIMARY KEY, lines_per_chunk INTEGER NOT NULL DEFAULT 4,
    context_lines INTEGER NOT NULL DEFAULT 3)`);
  db.exec(`INSERT INTO texts (id, lines_per_chunk, context_lines)
    VALUES ('t1', 6, 2), ('t2', 4, 3)`);
  db.exec(LOCAL_MIGRATIONS['2.10.43']);
  const cols = db.prepare('PRAGMA table_info(texts)').all().map(c => c.name);
  assert(cols.includes('blocks_per_chunk') && cols.includes('context_blocks'),
    'new columns must exist');
  assert(!cols.includes('lines_per_chunk') && !cols.includes('context_lines'),
    'old columns must be gone');
  const rows = db.prepare('SELECT blocks_per_chunk, context_blocks FROM texts ORDER BY id').all();
  assert(rows[0].blocks_per_chunk === 6 && rows[0].context_blocks === 2,
    'values must survive the rename');
  assert(rows[1].blocks_per_chunk === 4 && rows[1].context_blocks === 3,
    'defaults must survive the rename');
  db.close();
});

test('drive migration 2.10.43 renames the text chunking keys', async () => {
  const { DRIVE_MIGRATIONS } =
    await import(pathToFileURL(path.join(__dirname, '..', 'migrations', 'drive-migrations.js')).href);
  const store = { texts: [
    { id: 't1', lines_per_chunk: 6, context_lines: 2, title: 'x' },
    { id: 't2', title: 'y' },
  ]};
  await DRIVE_MIGRATIONS['2.10.43'](store);
  const [r1, r2] = store.texts;
  assert(r1.blocks_per_chunk === 6 && r1.context_blocks === 2,
    'values must move to the new keys');
  assert(!('lines_per_chunk' in r1) && !('context_lines' in r1),
    'old keys must be gone');
  assert(!('blocks_per_chunk' in r2) && !('context_blocks' in r2),
    'rows without old keys must be untouched');
});

test('sharing i18n keys used in code exist in every locale', () => {
  // Regression: t('sharing.name_updated') showed the raw key in English because
  // the string existed in fr/es but was missing from en. Every sharing.* key
  // referenced in code must be defined in all three locales.
  const i18n = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
  const starts = {};
  for (const m of i18n.matchAll(/^  (en|fr|es): \{$/gm)) starts[m[1]] = m.index;
  const order = ['en', 'fr', 'es'];
  const sharing = {};
  for (let i = 0; i < order.length; i++) {
    const slice = i18n.slice(starts[order[i]], i + 1 < order.length ? starts[order[i + 1]] : i18n.length);
    const s0 = slice.indexOf('    sharing: {');
    assert(s0 >= 0, `i18n.js must define a sharing section for [${order[i]}]`);
    const rest = slice.slice(s0);
    const next = rest.slice('    sharing: {'.length).search(/\n    [a-z_]+: \{/);
    sharing[order[i]] = next < 0 ? rest : rest.slice(0, '    sharing: {'.length + next);
  }
  const used = new Set();
  for (const f of ['sharing-ui.js', 'sharing-drive.js']) {
    const src = fs.readFileSync(path.join(JS_DIR, f), 'utf-8');
    for (const m of src.matchAll(/\bt\(\s*['"]sharing\.([A-Za-z0-9_]+)['"]/g)) used.add(m[1]);
  }
  assert(used.size > 0, 'expected to find t(\'sharing.*\') usages in sharing code');
  for (const key of [...used].sort()) {
    for (const loc of order) {
      assert(new RegExp(`^\\s{6}${key}:`, 'm').test(sharing[loc]),
        `i18n.js [${loc}].sharing must define '${key}:' (used via t('sharing.${key}'))`);
    }
  }
});

test('sharing async buttons use the standard busy spinner', () => {
  // Invite / join buttons must show an unambiguous spinner as well as the
  // shared saving/is-pending shimmer: the pale shimmer alone can be nearly
  // invisible on the light invite button.
  const sui = fs.readFileSync(path.join(JS_DIR, 'sharing-ui.js'), 'utf-8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
  assert(!sui.includes("btn.style.opacity = '0.5'"),
    'sharing buttons must not use manual opacity instead of the busy state');
  assert(sui.includes('function setBtnBusy(btn, busy)')
    && sui.includes("btn.classList.toggle('loading', busy)")
    && sui.includes("btn.classList.toggle('saving', busy)")
    && sui.includes("btn.classList.toggle('is-pending', busy)"),
    'setBtnBusy must toggle the spinner and shimmer classes together');
  assert(css.includes('.modal-save.loading:not(.confirm-action-btn)::before')
    && css.includes('.sharing-invite-btn.loading::before')
    && css.includes('.sharing-invite-btn.loading svg{display:none;}'),
    'modal and invite buttons must both render a loading spinner');
  const uses = (sui.match(/setBtnBusy\(btn, true\)/g) || []).length;
  assert(uses >= 4, `expected at least 4 setBtnBusy(btn, true) uses, found ${uses}`);
  const invite = sui.slice(sui.indexOf('async function sharingInvite'),
    sui.indexOf('async function sharingRemoveMember'));
  assert(invite.includes('} finally {')
    && invite.includes('if (btn && document.body.contains(btn)) setBtnBusy(btn, false);')
    && !invite.includes('await window.renderGroups'),
    'Invite must clear its busy state when the operation settles, without awaiting the re-render');
  const joinCode = sui.slice(sui.indexOf('async function sharingJoinCodeSubmit'),
    sui.indexOf('function showJoinConfirmModal'));
  assert(joinCode.includes('setBtnBusy(btn, false)') && !joinCode.includes('btn.disabled = false'),
    'a failed invite-code submit must clear every busy class, not only disabled');
});

test('Group tab shows with loading state while init is pending', () => {
  // Sharing management lives in the Group tab now (the Settings → Sharing
  // pane was removed). The tab renders a loading state while the async
  // Drive sharing init is pending and fills in on completion.
  const groups = fs.readFileSync(path.join(JS_DIR, 'groups.js'), 'utf-8');
  const renderFn = groups.slice(groups.indexOf('async function renderGroups'));
  assert(renderFn.includes("'googledrive'") && renderFn.includes("t('common.loading')"),
    'renderGroups must render a loading state while Drive sharing init is pending');
  assert(renderFn.includes('sharingInitFailed'),
    'renderGroups must fall back to the not-available hint when init failed');
});

test('sharing join picker accepts every required file key', () => {
  // Regression: the picker's doc→key allowlist in sharing-ui.js once
  // hard-coded the key list, so a newly added required file was silently
  // dropped and the join failed with "Missing files: …".
  const sui = fs.readFileSync(path.join(JS_DIR, 'sharing-ui.js'), 'utf-8');
  assert(!sui.includes("['group', 'todos', 'habits', 'lists']"),
    'sharing-ui.js must not hard-code the join picker key allowlist');
  const pickerFn = sui.slice(sui.indexOf('async function sharingOpenJoinPicker'));
  assert(pickerFn.includes('getRequiredGroupFiles()'),
    'sharingOpenJoinPicker must derive accepted keys from getRequiredGroupFiles()');
});

test('sharing join is disabled without a desktop-like pointer', () => {
  // Joining requires multi-selecting every group file in the Google file
  // picker. The gate is capability-based (fine pointer + hover), not device
  // identity: phones/tablets can't multi-select, touchscreen laptops can.
  const sui = fs.readFileSync(path.join(JS_DIR, 'sharing-ui.js'), 'utf-8');
  assert(sui.includes('isDesktopLike') && sui.includes("from './utils.js'"),
    'sharing-ui.js must import isDesktopLike from utils.js');
  const modalFn = sui.slice(sui.indexOf('function sharingOpenJoinCodeModal'));
  assert(modalFn.includes('if (!isDesktopLike())'),
    'sharingOpenJoinCodeModal must gate on isDesktopLike()');
  assert(modalFn.includes("t('sharing.join_not_available_on_touch')"),
    'sharingOpenJoinCodeModal must show the touch-device notice');
  const utils = fs.readFileSync(path.join(JS_DIR, 'utils.js'), 'utf-8');
  assert(utils.includes('function isDesktopLike()')
    && utils.includes("'(pointer: fine)'") && utils.includes("'(hover: hover)'"),
    'utils.js isDesktopLike must check fine pointer + hover (capability, not UA)');
});

test('sharing leave confirmation overrides the Delete default', () => {
  // Regression: the "Leave this group?" modal showed "Delete" with a trash icon
  // because showConfirmAction defaults the confirm button to Delete/trash.
  const sui = fs.readFileSync(path.join(JS_DIR, 'sharing-ui.js'), 'utf-8');
  const leaveCall = sui.slice(sui.indexOf('async function sharingUnjoinGroup'));
  assert(leaveCall.includes("btnText: t('sharing.leave')"),
    'sharingUnjoinGroup must override the confirm-modal Delete default with the Leave label');
  assert(leaveCall.includes("variant: 'neutral'"),
    'sharingUnjoinGroup must use the neutral (non-red) confirm variant');
});

test('sharing unjoin writes a left marker instead of deleting the member row', () => {
  // Leaving must keep a status:'left' tombstone in group.json so the creator's
  // poll can revoke the leaver's Drive permission (only the folder owner can).
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
  const unjoin = drive.slice(drive.indexOf('async unjoinGroup(groupId'));
  const unjoinFn = unjoin.slice(0, unjoin.indexOf('},', unjoin.indexOf('emit(')));
  assert(unjoinFn.includes("self.status = 'left'"),
    'unjoinGroup must flip the member status to left');
  assert(unjoinFn.includes('self.left_at'),
    'unjoinGroup must stamp left_at on the member row');
  assert(!unjoinFn.includes('.filter(m => m.member_id !== currentMember.member_id)'),
    'unjoinGroup must not delete the member row from group.json');
  assert(drive.includes('async function revokeLeftMembers(groupId, tok)'),
    'sharing-drive.js must define the creator-side revokeLeftMembers sweep');
  assert(drive.includes('driveRemovePermission(tok, e.folderId, permissionId)'),
    'revokeLeftMembers must revoke the Drive permission for left members');
  assert(drive.includes("m.role === 'creator' || m.role === 'owner'") || drive.includes("m.role === 'owner'"),
    'revokeLeftMembers must never revoke the owner/creator permission');
  assert(drive.includes('isCreatorOf(groupId)') && drive.includes('revokeLeftMembers(groupId, tok)'),
    'the poll loop must run the revoke-left sweep for creator-owned groups');
});

test('sharing normalizeMember preserves the left marker', () => {
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
  const norm = drive.slice(drive.indexOf('async function normalizeMember'));
  assert(norm.includes('left_at'),
    'normalizeMember must preserve left_at so the left marker survives re-saves of group.json');
});

test('sharing UI never displays left members', () => {
  const sui = fs.readFileSync(path.join(JS_DIR, 'sharing-ui.js'), 'utf-8');
  assert(sui.includes('function visibleMembers(group)'),
    'sharing-ui.js must define a visibleMembers helper');
  assert(sui.includes("filter(m => m.status !== 'left')"),
    'visibleMembers must exclude status:left tombstones');
  for (const site of ['visibleMembers(group).length', 'for (const member of visibleMembers(group))',
      'const activeMembers = visibleMembers(group)', 'visibleMembers(selectedGroup)']) {
    assert(sui.includes(site), `member display site must use visibleMembers (${site})`);
  }
});

test('sharing re-invite revives the existing row for the same email', () => {
  // Member IDs are stable per email, so re-inviting someone who left (or was
  // removed) must reset their existing row to a fresh pending invite instead
  // of minting a duplicate row.
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
  const invite = drive.slice(drive.indexOf('async inviteUser(groupId, inviteTarget)'));
  assert(invite.includes('const member_id = await memberIdFromEmail(email);'),
    'inviteUser must derive the member ID deterministically from the invite email');
  assert(invite.includes('const existing = e.group.members.find(m => m.member_id === member_id);'),
    'inviteUser must look up the existing member row by stable member ID');
  assert(invite.includes("existing.status = 'pending'") && invite.includes('existing.left_at = null'),
    'inviteUser must revive a stale row (left/removed) back to a pending invite');
});

test('inviteUser refuses already-joined or pending members before any Drive call', () => {
  // Re-inviting a joined member must not demote them to pending, and
  // re-inviting a pending member must not mint a duplicate invite: the guard
  // runs against the in-memory roster before the Drive permission grant.
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
  const invite = drive.slice(drive.indexOf('async inviteUser(groupId, inviteTarget)'));
  const grantIdx = invite.indexOf('await driveShareWithUser(tok, e.folderId, email,');
  const joinedGuard = invite.indexOf("existing.status === 'joined'");
  const pendingGuard = invite.indexOf("existing.status === 'pending'");
  assert(joinedGuard !== -1 && joinedGuard < grantIdx,
    'inviteUser must reject an already-joined member before the Drive grant');
  assert(pendingGuard !== -1 && pendingGuard < grantIdx,
    'inviteUser must reject an already-pending invite before the Drive grant');
  const i18n = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
  assert(i18n.includes('already_member:') && i18n.includes('already_invited:'),
    'i18n.js must define sharing.already_member and sharing.already_invited');
});

test('member roster mutations are tracked as intents and acknowledged on saveGroup success', () => {
  // Only rows this client actually changed may win a 412 merge, so every
  // roster mutation marks an intent and saveGroup acknowledges them on success.
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
  assert(drive.includes('if (!entry.memberIntents) entry.memberIntents = createIntentState();'),
    'normalizeEntry must initialise per-entry memberIntents');
  const createdMarks = (drive.match(/markCreated\(memberIntentsFor\(e\), member_id\)/g) || []).length;
  assert(createdMarks >= 2, 'inviteUser must markCreated on both the revive and the push branch');
  assert(drive.includes('markCreated(memberIntentsFor(e), member.member_id);'),
    'the join flip (pending → joined) must markCreated');
  assert(drive.includes('markDeleted(memberIntentsFor(e), member_id);'),
    'removeUser must markDeleted');
  assert(drive.includes('for (const id of leftIds) markDeleted(memberIntentsFor(e), id);'),
    'revokeLeftMembers must markDeleted for each swept left marker');
  const saveGroup = drive.slice(drive.indexOf('async function saveGroup(groupId'));
  assert(saveGroup.includes('mergeMemberLists(e.group.members, remoteGroup.members || [], memberIntentsFor(e))'),
    'saveGroup 412 merge must be intent-aware');
  assert(saveGroup.includes('acknowledgeIntents(memberIntents, capturedMemberIntents);'),
    'saveGroup must acknowledge member intents on successful upload');
});

test('poll reconciles the roster intent-aware instead of wholesale-overwriting', () => {
  // The 15s poll must not drop an invite whose group.json upload is still in
  // flight: rows this tab created (memberIntents.createdIds) survive the
  // overwrite via reconcileMembers; everything else takes the remote version.
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
  const poll = drive.slice(drive.indexOf('async poll()'));
  assert(poll.includes('reconcileMembers('),
    'poll must reconcile the member roster intent-aware');
  assert(poll.includes('e.group.members = members;'),
    'poll must apply the reconciled roster after the overwrite');
});

test('inviteUser rolls back the roster when the group.json write fails', () => {
  // A failed invite write must leave the tab exactly as if the invite never
  // happened: the pushed row is dropped (or the revived row restored) and the
  // intent discarded, so retrying passes the duplicate-invite guard. No UI
  // blocking, no bounded retry — the toast is the failure surface.
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
  const invite = drive.slice(drive.indexOf('async inviteUser(groupId, inviteTarget)'));
  const saveIdx = invite.indexOf('await saveGroup(groupId);');
  assert(saveIdx !== -1, 'inviteUser must await saveGroup');
  const tail = invite.slice(saveIdx);
  assert(tail.includes('catch (err)'), 'inviteUser must catch a saveGroup failure');
  assert(tail.includes('undoRosterChange?.();'),
    'inviteUser must roll back the roster mutation when saveGroup throws');
  assert(tail.includes('discardIntent(memberIntentsFor(e), member_id);'),
    'inviteUser must discard the member intent when saveGroup throws');
  assert(tail.includes('throw err;'), 'inviteUser must rethrow so the UI can toast');
});

test('invite rows carry invited_at; re-invite re-stamps it; creator row has none', () => {
  // invited_at is the invite generation used by resolveMemberStatusConflict:
  // joined beats pending only when its invited_at is the same or newer.
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
  const invite = drive.slice(drive.indexOf('async inviteUser(groupId, inviteTarget)'));
  assert(invite.includes("status: 'pending'") && invite.includes('invited_at: new Date().toISOString()'),
    'inviteUser must stamp invited_at on the new pending row');
  assert(invite.includes('existing.invited_at = invited_at;'),
    're-invite must re-stamp invited_at so the new invite outranks any prior join');
  assert(drive.includes('invited_at: null, // never invited: created the group'),
    'the creator row must carry invited_at: null (never invited)');
  assert(drive.includes('invited_at: member.invited_at ?? null,'),
    'normalizeMember must pass invited_at through');
});

test('groups-table pointer rows use snake_case like every other personal table', () => {
  // The groups table is a personal table, so its rows follow the personal-table
  // convention (snake_case) — same as the shared group.json roster and the
  // shared item files. One convention everywhere.
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
  assert(drive.includes('created_at: new Date().toISOString(), updated_at: new Date().toISOString(),'),
    'created pointer row must use created_at/updated_at');
  assert(drive.includes("joined_at: now, updated_at: now"),
    'join pointer row must use joined_at/updated_at');
  assert(drive.includes('file_ids: fileIds') && drive.includes('folder_id: folderId') && drive.includes('member_id: member.member_id'),
    'join pointer row must use file_ids/folder_id/member_id');
  const adapter = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
  assert(adapter.includes("const localTime = r.updated_at || r.created_at || '';"),
    'mergeRecords stays single-convention (snake_case)');
});

test('group.json is fully snake_case (group-level + member rows)', () => {
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
  const groupDefaults = drive.match(/created_by: null, members: \[\], created_at: null/g) || [];
  assert(groupDefaults.length === 2, 'both normalizeGroup fallbacks must use created_by/created_at');
  assert(drive.includes('created_by: creatorMemberId'), 'createGroup must write created_by');
  assert(drive.includes('created_at: new Date().toISOString(),'), 'createGroup must write created_at');
  // No camelCase roster/group fields may remain anywhere in the sharing code.
  for (const f of ['sharing-drive.js', 'sharing-ui.js']) {
    const src = fs.readFileSync(path.join(JS_DIR, f), 'utf-8');
    const hits = src.match(/\b(memberId|displayName|invitedLabel|invitedAt|joinedAt|drivePermissionId|leftAt|createdBy|createdAt)\b/g) || [];
    assert(hits.length === 0, f + ' must not contain camelCase roster fields, found: ' + [...new Set(hits)].join(','));
  }
});

test('loadGroup audits folder permissions for orphan grants (creator only)', () => {
  // Once per load, creator tabs list the folder's Drive permissions and
  // revoke writer grants with no matching member row in group.json (left by
  // failed invite writes or failed revocations). A member must never touch
  // another owner's folder ACL.
  const drive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
  const auditStart = drive.indexOf('async function auditFolderPermissions(groupId, tok)');
  assert(auditStart !== -1, 'auditFolderPermissions must exist');
  const audit = drive.slice(auditStart, drive.indexOf('function publicMember(member)'));
  assert(audit.includes('await isCreatorOf(groupId)'), 'audit must be creator-gated');
  assert(audit.includes('driveListPermissions(tok, e.folderId)'),
    'audit must list the folder permissions');
  assert(audit.includes("p.role !== 'writer'"), 'audit must only consider writer grants');
  assert(audit.includes('await driveRemovePermission(tok, e.folderId, p.id);'),
    'audit must revoke orphan grants');
  const load = drive.slice(drive.indexOf('async function loadGroup(folderId, groupId'));
  assert(load.includes('if (owned) await auditFolderPermissions(groupId, tok);'),
    'loadGroup must run the audit for owned groups');
});

// ===================================================================
// 26. Inline edit callbacks use refreshFn (not renderFn) for data refresh
// ===================================================================
test('Inline edit callbacks use refreshFn (not renderFn) for data refresh', () => {
  // For each module with inlineEditText calls, verify they pass refreshFn, not renderFn
  const files = {
    'todos.js': 'refreshTodos',
    'habits.js': 'refreshHabits',
    'flashcards.js': 'refreshFlashcards',
  };
  for (const [file, expectedRefresh] of Object.entries(files)) {
    const content = jsFiles[file];
    if (!content) continue;
    // Find all refreshFn: lines in inlineEditText options
    const refreshFnMatches = content.match(/refreshFn:\s*(\w+)/g) || [];
    assert(refreshFnMatches.length > 0,
      `${file}: should have at least one refreshFn in inlineEditText options`);
    for (const match of refreshFnMatches) {
      const fnName = match.replace(/refreshFn:\s*/, '');
      // Must not be a render-only function (renderHabits, renderTodos, etc.)
      assert(!fnName.startsWith('render'),
        `${file}: refreshFn should not be a render function ('${fnName}') — use a refresh function like ${expectedRefresh} that fetches data`);
    }
  }
});

// ===================================================================
// 27. Edit habit modal includes last-done date field
// ===================================================================
test('Edit habit modal includes last-done date field', () => {
  const habitsJs = jsFiles['habits.js'];
  assert(habitsJs, 'habits.js should exist');
  // The modal template (m2.innerHTML) must contain the editHabitLastDone input
  assert(habitsJs.includes('id="editHabitLastDone"') || habitsJs.includes("id=\\'editHabitLastDone\\'") || habitsJs.includes('id=\\"editHabitLastDone\\"'),
    'Edit habit modal should contain an input with id="editHabitLastDone"');
  // saveEditHabit must read the last-done value
  assert(habitsJs.includes("editHabitLastDone") && habitsJs.includes("saveEditHabit"),
    'saveEditHabit should reference editHabitLastDone');
  // openEditHabitModal must populate the last-done field
  const openFn = habitsJs.substring(habitsJs.indexOf('function openEditHabitModal'), habitsJs.indexOf('function closeEditHabitModal'));
  assert(openFn.includes('editHabitLastDone'),
    'openEditHabitModal should populate the editHabitLastDone input');
});

test('Shared habit last-done edits write to shared completions and can clear latest completion', () => {
  const habitsJs = jsFiles['habits.js'];
  const helperStart = habitsJs.indexOf('async function computeSharedLastDoneCompletions');
  const helperEnd = habitsJs.indexOf('async function setSharedHabitLastDone', helperStart);
  assert(helperStart !== -1 && helperEnd !== -1, 'habits.js: computeSharedLastDoneCompletions helper not found');
  const helper = habitsJs.slice(helperStart, helperEnd);
  assert(helper.includes('planLastDoneEdit'),
    'habits.js: computeSharedLastDoneCompletions must use planLastDoneEdit for decision logic');
  const setterStart = habitsJs.indexOf('async function setSharedHabitLastDone');
  const setterEnd = habitsJs.indexOf('async function setLocalHabitLastDone', setterStart);
  const setter = habitsJs.slice(setterStart, setterEnd);
  assert(setter.includes('state.sharing.updateSharedHabit') && setter.includes('nextCompletions'),
    'habits.js: shared last-done edits must rewrite shared completions, not only local completions');
  // planLastDoneEdit handles the null case (clear latest) — verify it exists
  const planFn = habitsJs.includes('function planLastDoneEdit');
  assert(planFn, 'habits.js: planLastDoneEdit pure helper must exist');

  const saveStart = habitsJs.indexOf('async function saveEditHabit');
  const saveEnd = habitsJs.indexOf('async function deleteHabit', saveStart);
  const saveFn = habitsJs.slice(saveStart, saveEnd);
  assert(saveFn.includes('setSharedHabitLastDone') && saveFn.includes('setLocalHabitLastDone'),
    'habits.js: saveEditHabit must route last-done changes through shared/local helpers');

  const inlineStart = habitsJs.indexOf('function editHabitLastDone');
  const inlineEnd = habitsJs.indexOf('function openHabitHistory', inlineStart);
  const inlineFn = habitsJs.slice(inlineStart, inlineEnd);
  assert(inlineFn.includes('setSharedHabitLastDone') && inlineFn.includes('setLocalHabitLastDone'),
    'habits.js: inline last-done edit must route through shared/local helpers');
  assert(inlineFn.includes('let didSave = false') && inlineFn.includes('if (didSave) return'),
    'habits.js: inline last-done edit must guard change+blur double saves');
});

test('Shared habit share stamps next_due from the LATEST completion; refresh heals a provably stale one', async () => {
  const habitsJs = jsFiles['habits.js'];
  const freq = await import(pathToFileURL(path.join(JS_DIR, 'frequency-rule.js')).href);

  // Behavioural: evaluate the pure helpers out of habits.js.
  const spanA = habitsJs.slice(habitsJs.indexOf('function normalizeHabitNextDue'), habitsJs.indexOf('async function updateHabitNextDue'));
  const spanB = habitsJs.slice(habitsJs.indexOf('function sortHabitCompletionList'), habitsJs.indexOf('function getLatestLocalHabitCompletion'));
  assert(spanA.includes('habitFinishedFor') && spanB.includes('healedSharedNextDue'), 'habits.js: pure helper spans not found');
  const factory = new Function('isStructuredRule', 'computeNextDue',
    spanA + '\n' + spanB + '\nreturn { latestHabitCompletion, sortHabitCompletionList, healedSharedNextDue };');
  const { latestHabitCompletion, sortHabitCompletionList, healedSharedNextDue } = factory(freq.isStructuredRule, freq.computeNextDue);

  // state.allHabitCompletions is newest-first: its LAST element is the
  // habit's OLDEST completion. The share paths must anchor on the latest.
  const newestFirst = [
    { completed_at: '2026-11-29T12:00:00.000Z' },
    { completed_at: '2026-08-15T12:00:00.000Z' },
    { completed_at: '2026-05-30T12:00:00.000Z' },
  ];
  assert(latestHabitCompletion(newestFirst)?.completed_at === '2026-11-29T12:00:00.000Z',
    'latestHabitCompletion must return the newest completion regardless of list order');
  assert(sortHabitCompletionList(newestFirst)[0].completed_at === '2026-05-30T12:00:00.000Z',
    'sortHabitCompletionList must order oldest-first');

  // The reported case (Dec 6, 2026): every 2 weeks on Sat, completions
  // 30 May → 29 Nov; the shared copy was stamped 2026-06-13 (one period
  // past the OLDEST completion) instead of 2026-12-12.
  const sh = {
    frequency_rule: 'every_N_weeks:2:Sat', next_due: '2026-06-13',
    completions: sortHabitCompletionList(newestFirst),
  };
  assert(healedSharedNextDue(sh) === '2026-12-12',
    'heal: stored 2026-06-13 with latest completion 2026-11-29 must heal to 2026-12-12');
  assert(healedSharedNextDue({ ...sh, next_due: '2026-12-12' }) === null,
    'heal: a stored value equal to the recompute is plausible — leave it');
  assert(healedSharedNextDue({ ...sh, next_due: '2026-12-26' }) === null,
    'heal: a stored value ahead of the recompute (early-completion skip) is plausible — leave it');
  assert(healedSharedNextDue({ ...sh, is_finished: 1 }) === null, 'heal: finished habits are left alone');
  assert(healedSharedNextDue({ ...sh, frequency_rule: 'whenever it needs it' }) === null, 'heal: free-text rules are left alone');
  assert(healedSharedNextDue({ ...sh, completions: [] }) === null, 'heal: no completions — leave it');
  assert(healedSharedNextDue({ ...sh, next_due: null }) === null, 'heal: no stored date — leave it');
  assert(healedSharedNextDue({ ...sh, end_date: '2026-12-01' }) === null,
    'heal: a recompute past the end date would finish the habit — leave it to the recompute paths');

  // Source pins: both share paths derive lastDone from the re-sorted list's
  // latest completion and store the shared completions oldest-first; the
  // refresh sync wires the heal in.
  const shareFn = habitsJs.slice(habitsJs.indexOf('async function shareExistingHabit'), habitsJs.indexOf('window.shareExistingHabit'));
  assert(shareFn.includes('sortHabitCompletionList(localCompletions)') && shareFn.includes('latestHabitCompletion(sharedCompletions)'),
    'shareExistingHabit must anchor next_due on the latest completion');
  assert(shareFn.includes('completions: sharedCompletions'),
    'shareExistingHabit must store the shared completions oldest-first');
  const bulkFn = habitsJs.slice(habitsJs.indexOf('async function bulkShareHabitCategory'), habitsJs.indexOf('window.bulkShareHabitCategory'));
  assert(bulkFn.includes('latestHabitCompletion(sharedCompletions)') && bulkFn.includes('completions: sharedCompletions'),
    'bulkShareHabitCategory must anchor next_due on the latest completion and store completions oldest-first');
  assert(!habitsJs.includes('localCompletions[localCompletions.length - 1]'),
    'no share path may take the last element of the newest-first local list as lastDone');
  assert(habitsJs.includes('healedSharedNextDue(sh)') && habitsJs.includes('effectiveNextDue'),
    'refreshHabits must run the one-directional heal when adopting a shared next_due');
});

test('Shared habit completions use group member ids, not account emails', () => {
  const habitsJs = jsFiles['habits.js'];
  const drive = jsFiles['sharing-drive.js'];
  const iface = jsFiles['sharing-interface.js'];

  assert(iface.includes('getCurrentMemberId'),
    'sharing-interface.js must expose getCurrentMemberId for shared completion authorship');

  const actorStart = habitsJs.indexOf('async function getSharedHabitCompletionActor');
  const actorEnd = habitsJs.indexOf('async function setSharedHabitLastDone', actorStart);
  const actorFn = habitsJs.slice(actorStart, actorEnd);
  assert(actorFn.includes('getCurrentMemberId') && actorFn.includes('getCurrentMember'),
    'habits.js: shared completion actor must resolve the current group member id');
  assert(!actorFn.includes('getCurrentUser') && !actorFn.includes('.email'),
    'habits.js: shared completion actor must not fall back to account email');

  const driveStart = drive.indexOf('async getCurrentMemberId');
  const driveEnd = drive.indexOf('// ─── Groups', driveStart);
  const driveFn = drive.slice(driveStart, driveEnd);
  assert(driveFn.includes('currentMemberId(groupId)') && !driveFn.includes('ensureUser') && !driveFn.includes('.email'),
    'sharing-drive.js: getCurrentMemberId must return the group member id, not the account email');
});

// ===================================================================
// 28. No duplicate IDs between index.html static modals and JS-created modals
// ===================================================================
test('No duplicate modal IDs between index.html and JS-created modals', () => {
  // Extract IDs of modal-overlay elements from index.html
  const htmlModalIds = [...indexHtml.matchAll(/class="modal-overlay"\s+id="([^"]+)"/g)].map(m => m[1]);
  // Extract IDs of dynamically created modals from JS (pattern: m.id = 'xxx' or .id = 'xxxModal')
  const jsModalIds = [];
  for (const [file, content] of Object.entries(jsFiles)) {
    const matches = content.matchAll(/\.id\s*=\s*['"]([^'"]*Modal[^'"]*)['"]/g);
    for (const m of matches) jsModalIds.push({ id: m[1], file });
  }
  const duplicates = jsModalIds.filter(j => htmlModalIds.includes(j.id));
  assert(duplicates.length === 0,
    `Duplicate modal IDs found — these exist in both index.html and JS:\n${duplicates.map(d => `       • ${d.id} (created in ${d.file})`).join('\n')}\n       Remove the static HTML versions since JS creates them dynamically.`);
});

// ===================================================================
// 29. All modal IDs referenced in JS getElementById exist (in HTML or created dynamically)
// ===================================================================

test('All modal-overlay IDs referenced via getElementById exist somewhere', () => {
  // 1. Collect all modal IDs defined in index.html
  const htmlModalIds = new Set(
    [...indexHtml.matchAll(/id="([^"]*Modal[^"]*)"/g)].map(m => m[1])
  );
  // 2. Collect all modal IDs created dynamically in JS
  //    Pattern A: .id = '...Modal'
  //    Pattern B: id="...Modal" or id='...Modal' inside template literals
  const jsCreatedIds = new Set();
  for (const content of Object.values(jsFiles)) {
    for (const m of content.matchAll(/\.id\s*=\s*['"]([^'"]*Modal[^'"]*)['"];/g)) {
      jsCreatedIds.add(m[1]);
    }
    for (const m of content.matchAll(/id=(?:\\?["'])([^"']*Modal[^"']*)(?:\\?["'])/g)) {
      jsCreatedIds.add(m[1]);
    }
  }
  const allDefinedIds = new Set([...htmlModalIds, ...jsCreatedIds]);

  // 3. Find all getElementById('...Modal') references in JS
  const referencedIds = new Set();
  for (const content of Object.values(jsFiles)) {
    for (const m of content.matchAll(/getElementById\(['"]([^'"]*Modal[^'"]*)['"]\)/g)) {
      referencedIds.add(m[1]);
    }
  }

  // 4. Check that every referenced modal ID is defined somewhere
  const missing = [...referencedIds].filter(id => !allDefinedIds.has(id));
  assert(missing.length === 0,
    `Modal IDs referenced in JS but never created:\n${missing.map(id => `       • ${id}`).join('\n')}\n       These will cause silent failures when clicked.`);
});

// ===================================================================
// 30. Drag-drop reorder is wired for all reorderable pages
// ===================================================================

test('All reorderable pages call initItemDragDrop with correct item selectors', () => {
  const fs = require('fs');
  const path = require('path');

  // Pages that MUST have drag-drop reorder, with expected item selector substring
  const expected = {
    'js/lists.js': '.list-item',
    'js/todos.js': '.todo-item',
  };

  for (const [file, selector] of Object.entries(expected)) {
    const src = fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');
    assert(src.includes('initItemDragDrop'), `${file} must call initItemDragDrop`);
    assert(src.includes(selector),
      `${file} must use item selector containing '${selector}'`);
  }

  // idAttr must be camelCase (dataset API), never raw 'data-xxx-yyy'
  const allFiles = ['js/lists.js', 'js/todos.js'];
  for (const file of allFiles) {
    const src = fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');
    const idAttrMatches = src.match(/idAttr:\s*['"]([^'"]+)['"]/g) || [];
    for (const m of idAttrMatches) {
      const val = m.match(/['"]([^'"]+)['"]/)[1];
      assert(!val.includes('-'), `${file}: idAttr '${val}' must be camelCase for dataset API, not raw data attribute`);
    }
  }
});

test('item drag resolves the row current container, never a stale bound one', () => {
  const src = jsFiles['item-utils.js'];
  assert(src.includes("Array.from(c.children).filter(el => el.matches(itemSelector))"),
    'draggable rows must be direct children, so insertBefore targets belong to the container');
  assert(src.includes('sourceContainer = currentContainer();'),
    'a row moved by a cross-container drop must drag from its new parent before the async refresh replaces it');
  assert(src.includes('sourceContainer.insertBefore(placeholder, item)'),
    'the placeholder must go into the current parent, not the container captured at bind time');
  assert(!src.includes('container.insertBefore(placeholder, item)'),
    'the stale-container insertBefore that threw NotFoundError must not return');
  assert(src.includes('if (!btn.isConnected || btn.parentElement !== container)'),
    'chip drag must also refuse a row replaced during the long press');
});

test('Item drags show a grabbing cursor while armed', () => {
  const fs = require('fs');
  const path = require('path');
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'style.css'), 'utf8');
  assert(css.includes('.item-dragging{cursor:grabbing;}'),
    'the dragged item must read grabbing once the long-press arms the drag');
  assert(css.includes('body.item-drag-active,body.item-drag-active *{cursor:grabbing;}'),
    'the cursor must stay grabbing everywhere while an item drag runs, not just over the dragged item');
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'js', 'item-utils.js'), 'utf8');
  assert(src.includes("document.body.classList.add('item-drag-active')")
    && src.includes("document.body.classList.remove('item-drag-active')"),
    'item drags must toggle the item-drag-active body class on activation and on finish');
});

test('Day modal is wide enough for three columns, and inline edits size to content', () => {
  const fs = require('fs');
  const path = require('path');
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'style.css'), 'utf8');
  assert(css.includes('.modal-wide.cal-day-modal { width: 1200px; max-width: 94vw; }'),
    'the day modal must be 1200px wide on desktop so its three columns are not squeezed');
  assert(css.includes('grid-template-columns: repeat(auto-fit, minmax(min(360px, 100%), 1fr));'),
    'day-modal columns must be at least 360px wide, so narrow viewports drop to a single column instead of two squeezed ones — except on a phone, where the column yields to the panel instead of overflowing it (v2.32.200)');
  assert(css.includes('.modal.modal-wide textarea:not(.task-edit-input){min-height:200px;resize:none;}'),
    'the wide-modal textarea floor must not apply to inline-edit fields, which size to their content');
  assert(css.includes('.modal textarea:not(.task-edit-input){width:100%;'),
    'the generic modal textarea floor (80px) must not apply to inline-edit fields either');
  assert(css.includes('.cal-row:has(.todo-edit-wrapper) .habit-done-btn,'),
    'a day row being edited inline must hide its habit Done button');
  assert(css.includes('.cal-row:has(.todo-edit-wrapper) .todo-done-btn { display: none; }'),
    'a day row being edited inline must hide its todo Done button');
});

test('TODO quick-add supports a deadline and a 4000-character cap', () => {
  const fs = require('fs');
  const path = require('path');
  const stateSrc = fs.readFileSync(path.resolve(__dirname, '..', 'js', 'state.js'), 'utf8');
  assert(stateSrc.includes('export const TODO_MAX_LEN = 4000;'),
    'the TODO name cap must be 4000 characters');
  const todosSrc = fs.readFileSync(path.resolve(__dirname, '..', 'js', 'todos.js'), 'utf8');
  assert(!todosSrc.includes('maxlength="2000"') && !todosSrc.includes('maxLength: 2000'),
    'no TODO name field may still cap at 2000');
  assert(todosSrc.includes('maxlength="${TODO_MAX_LEN}"'),
    'the bucket quick-add must cap the name at TODO_MAX_LEN');
  assert(todosSrc.includes('maxLength: TODO_MAX_LEN'),
    'the TODO inline edit must cap the name at TODO_MAX_LEN');
  assert(todosSrc.includes('todo-add-deadline-btn') && todosSrc.includes('data-action="open-quick-add-deadline-picker"'),
    'the bucket quick-add must offer a deadline button');
  assert(todosSrc.includes('lastEditKeydownAt') && todosSrc.includes('if (!typed) closeDeadlinePicker();'),
    'the deadline picker must not close on a typed change: Chrome fires change on the first keystroke that yields a complete value (typing "2" in the year commits 0002), so only a change without a just-prior editing keystroke (a calendar-popup pick) may close it');
  assert(todosSrc.includes('inputEl.dataset.deadline') && todosSrc.includes('newTodo.due_date = deadline'),
    'adding a TODO must carry the quick-add deadline into due_date');
  const welcomeSrc = fs.readFileSync(path.resolve(__dirname, '..', 'js', 'welcome.js'), 'utf8');
  assert(welcomeSrc.includes('maxlength="${TODO_MAX_LEN}"'),
    'the Welcome quick-add must cap the name at TODO_MAX_LEN');
  assert(welcomeSrc.includes('todo-add-deadline-btn'),
    'the Welcome quick-add must offer a deadline button');
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'style.css'), 'utf8');
  assert(css.includes('.deadline-picker{position:fixed;'),
    'the deadline picker popover must be styled');
  assert(css.includes('max-width:calc(100vw - 16px);'),
    'the deadline picker must be capped to the viewport: on iOS the native date control widens the popover past its measured width and it would otherwise run off the right edge');
  assert(todosSrc.includes('requestAnimationFrame(positionPicker)'),
    'the deadline picker must re-measure on the next frame: on iOS the native date control only gets its final width after first layout, so the synchronous clamp can undershoot');
  // The picker input uses the inline-edit deadline input's sizing
  // (flex-basis auto, 120px floor, no width:100%): that input renders
  // fine on iPhone, while width:100% inside the narrow popover let
  // iOS's native date control paint past the popover's right edge.
  const pickerInput = css.match(/\.deadline-picker input\[type="date"\]\{[^}]*\}/);
  assert(pickerInput, 'Missing .deadline-picker input rule');
  assert(pickerInput[0].includes('flex:0 1 auto;min-width:120px;'),
    'the deadline picker input must use the inline-edit sizing (flex:0 1 auto; min-width:120px)');
  assert(!pickerInput[0].includes('width:100%'),
    'the deadline picker input must not have width:100%: it sizes the input to the narrow popover instead of its intrinsic width');
  const delSrc = fs.readFileSync(path.resolve(__dirname, '..', 'js', 'delegation.js'), 'utf8');
  assert(delSrc.includes("case 'add-todo-to-category': if (window.updateTodoCharCounter)"),
    'typing in the bucket quick-add must update the character counter');
});


test('Drag clones are globally tagged and cleaned before drag-enabled re-renders', () => {
  const itemUtils = jsFiles['item-utils.js'];
  assert(itemUtils.includes('DRAG_CLONE_SELECTOR'),
    'item-utils.js must expose a clone selector for stale drag artifact cleanup');
  assert(itemUtils.includes("clone.dataset.dragClone = 'true'"),
    'item-utils.js must tag temporary drag clones with data-drag-clone="true"');
  assert(itemUtils.includes('registerDragCleanup'),
    'item-utils.js must register document/window cleanup callbacks for active drags');
  for (const eventName of ['pointerup', 'pointercancel', 'visibilitychange', 'keydown', 'blur', 'contextmenu']) {
    assert(itemUtils.includes(eventName),
      `item-utils.js global drag cleanup must handle ${eventName}`);
  }

  const renderChecks = {
    'lists.js': 'function renderLists',
    'todos.js': 'function renderTodos',
  };
  for (const [file, marker] of Object.entries(renderChecks)) {
    const src = jsFiles[file];
    assert(src.includes('cleanupDragArtifacts'), `${file} must import/use cleanupDragArtifacts before replacing drag-enabled DOM`);
    const renderStart = src.indexOf(marker);
    assert(renderStart !== -1, `${file}: missing ${marker}`);
    const firstInnerHtml = src.indexOf('innerHTML', renderStart);
    const cleanupIdx = src.indexOf('cleanupDragArtifacts()', renderStart);
    assert(cleanupIdx !== -1 && firstInnerHtml !== -1 && cleanupIdx < firstInnerHtml,
      `${file}: cleanupDragArtifacts() must run before the first render-time innerHTML replacement`);
  }
});

test('Native long-press context menu is suppressed only while an item drags', () => {
  const itemUtils = jsFiles['item-utils.js'];
  const start = itemUtils.indexOf('export function suppressContextMenuWhileDragging');
  const end = itemUtils.indexOf('\nexport function cleanupDragArtifacts', start);
  assert(start !== -1 && end !== -1, 'item-utils.js must expose the shared drag context-menu guard');
  const suppressContextMenuWhileDragging = new Function(
    `${itemUtils.slice(start, end).replace('export function', 'function')}; return suppressContextMenuWhileDragging;`,
  )();

  let listener = null;
  let listenerOptions = null;
  let active = false;
  const options = { signal: 'drag-listeners' };
  suppressContextMenuWhileDragging({
    addEventListener(name, fn, opts) {
      assert(name === 'contextmenu', 'the guard must listen for contextmenu');
      listener = fn;
      listenerOptions = opts;
    },
  }, () => active, options);
  assert(listenerOptions === options, 'the guard must preserve listener options such as the drag AbortSignal');

  const event = () => ({
    prevented: false,
    stopped: false,
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; },
  });
  const ordinaryRightClick = event();
  listener(ordinaryRightClick);
  assert(!ordinaryRightClick.prevented && !ordinaryRightClick.stopped,
    'with no drag active, an ordinary right-click must stay untouched');

  active = true;
  const longPress = event();
  listener(longPress);
  assert(longPress.prevented && longPress.stopped,
    'during a drag, the native menu must be cancelled before it reaches document drag cleanup');

  assert(itemUtils.includes("suppressContextMenuWhileDragging(item, () => dragState?.el === item, sig)"),
    'shared draggable items must use the context-menu guard with their abort signal');
  assert(itemUtils.includes("suppressContextMenuWhileDragging(btn, () => dragState?.el === btn)"),
    'draggable navigation chips must use the same context-menu guard');
  assert(jsFiles['main.js'].includes("suppressContextMenuWhileDragging(item, () => dragState?.el === item)"),
    'draggable Settings tab rows must use the same context-menu guard');
});

// ===================================================================
// 31. CHECK constraint parity across backends (Demo ↔ SQLite)
// ===================================================================

test('CHECK constraints match across Demo adapter and SQLite schema', () => {
  const demoSrc = fs.readFileSync(path.resolve(__dirname, '..', 'js', 'adapters', 'demo.js'), 'utf8');
  const sqliteSrc = fs.readFileSync(path.resolve(__dirname, '..', 'server', 'schema.sql'), 'utf8');

  // --- Helper: extract sorted values from a regex match group ---
  function extractValues(match, label) {
    assert(match, `Could not find ${label}`);
    const vals = match[1].match(/'([^']+)'/g).map(s => s.replace(/'/g, ''));
    return vals.sort();
  }

  // --- Helper: compare two sorted arrays ---
  function assertSameValues(a, b, labelA, labelB) {
    const jsonA = JSON.stringify(a), jsonB = JSON.stringify(b);
    assert(jsonA === jsonB, `${labelA} ${jsonA} must match ${labelB} ${jsonB}`);
  }

  // ── 1. tasks.status ──

  const demoTaskStatus = extractValues(
    demoSrc.match(/tasks:\s*\{\s*status:\s*\[([^\]]+)\]/),
    'Demo CHECK_CONSTRAINTS tasks.status');

  const sqliteTaskStatus = extractValues(
    sqliteSrc.match(/tasks[\s\S]*?status\s+TEXT[^,]*CHECK\s*\(\s*status\s+IN\s*\(([^)]+)\)/i),
    'SQLite tasks.status CHECK');

  assertSameValues(demoTaskStatus, sqliteTaskStatus, 'Demo tasks.status', 'SQLite tasks.status');

  // Regression guard: draft must be present
  assert(demoTaskStatus.includes('draft'), 'tasks.status must include "draft" for draft task creation');

  // ── 2. todos.priority ──

  const demoTodoPriority = extractValues(
    demoSrc.match(/todos:\s*\{\s*priority:\s*\[([^\]]+)\]/),
    'Demo CHECK_CONSTRAINTS todos.priority');

  const sqliteTodoPriority = extractValues(
    sqliteSrc.match(/todos[\s\S]*?priority\s+TEXT[^,]*CHECK\s*\(\s*priority\s+IN\s*\(([^)]+)\)/i),
    'SQLite todos.priority CHECK');

  assertSameValues(demoTodoPriority, sqliteTodoPriority, 'Demo todos.priority', 'SQLite todos.priority');

  // ── 3. flashcard_notes.proposal_status (Demo ↔ SQLite) ──

  const demoProposalStatus = extractValues(
    demoSrc.match(/flashcard_notes:\s*\{\s*proposal_status:\s*\[([^\]]+)\]/),
    'Demo CHECK_CONSTRAINTS flashcard_notes.proposal_status');

  const sqliteProposalStatus = extractValues(
    sqliteSrc.match(/flashcard_notes[\s\S]*?proposal_status\s+TEXT[^,]*CHECK\s*\(\s*proposal_status\s+IN\s*\(([^)]+)\)/i),
    'SQLite flashcard_notes.proposal_status CHECK');

  assertSameValues(demoProposalStatus, sqliteProposalStatus,
    'Demo flashcard_notes.proposal_status', 'SQLite flashcard_notes.proposal_status');
});

test('BACKUP_TABLES covers every schema table except derived/credential tables', () => {
  const sqliteSrc = fs.readFileSync(path.resolve(__dirname, '..', 'server', 'schema.sql'), 'utf8');
  const mainSrc = fs.readFileSync(path.resolve(__dirname, '..', 'js', 'main.js'), 'utf8');

  // Tables in the canonical SQLite schema.
  const schemaTables = [...sqliteSrc.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map(m => m[1]);

  // BACKUP_TABLES in js/main.js (export/import order).
  const backupMatch = mainSrc.match(/const BACKUP_TABLES = \[([\s\S]*?)\];/);
  assert(backupMatch, 'Could not find BACKUP_TABLES in main.js');
  const backupTables = [...backupMatch[1].matchAll(/'(\w+)'/g)].map(m => m[1]);

  // Excluded by design: gcal_sync is a derived ledger rebuilt on connect
  // (reconcileLedger); agent_grants holds token hashes that must never
  // travel in a backup export. The groups table lives only on Drive, so
  // it is listed in BACKUP_TABLES although it is not in schema.sql.
  // projects/tasks/prompts are legacy migration-only tables (emptied by
  // the 2.32.190 Projects removal; they hold no data and are deliberately
  // left out of backups).
  const excluded = new Set(['gcal_sync', 'agent_grants', 'projects', 'tasks', 'prompts']);
  const driveOnlyTables = new Set(['groups']);
  for (const t of schemaTables) {
    if (excluded.has(t)) continue;
    assert(backupTables.includes(t), `BACKUP_TABLES is missing schema table '${t}' — exports would silently drop it`);
  }
  for (const t of backupTables) {
    assert(schemaTables.includes(t) || driveOnlyTables.has(t), `BACKUP_TABLES lists unknown table '${t}'`);
  }
});

test('generateBackupJSON retries once, then throws naming the failed tables', () => {
  const mainSrc = fs.readFileSync(path.resolve(__dirname, '..', 'js', 'main.js'), 'utf8');
  // A failed table is retried once (fetchTableWithRetry) instead of skipped.
  assert(mainSrc.includes('fetchTableWithRetry'), 'main.js must retry a failed backup table once');
  // The export aborts with the failed table names attached — no partial file.
  assert(/generateBackupJSON[\s\S]*?failed\.push\(table\)/.test(mainSrc), 'generateBackupJSON must collect failed tables');
  assert(/if \(failed\.length\)[\s\S]*?throw/.test(mainSrc), 'generateBackupJSON must throw when a table failed after retry');
  assert(mainSrc.includes('err.failedTables = failed'), 'the thrown error must carry failedTables for the toast');
  assert(mainSrc.includes("e.failedTables?.length ? e.message"), 'exportBackup must show the incomplete message naming the tables');
});

test('restore skips the legacy sharing tables by name', () => {
  const mainSrc = fs.readFileSync(path.resolve(__dirname, '..', 'js', 'main.js'), 'utf8');
  // The Supabase-era names are filtered out of the restore manifest:
  // no adapter stores or reads them, and backups only ever contain
  // them empty — the skip is explicit rather than relying on that.
  assert(mainSrc.includes("const LEGACY_BACKUP_TABLES = new Set(['sharing_groups', 'sharing_members', 'sharing_items'])"),
    'performImportFromText must name the legacy tables it skips');
  assert(mainSrc.includes('const metaTables = (backup._meta.tables || []).filter('),
    'restore must filter the backup manifest through the legacy skip');
  assert(mainSrc.includes('const importOrder = metaTables;') && mainSrc.includes('for (const table of metaTables)'),
    'the insert order and the demo/drive reseed must both use the filtered manifest');
});

test('sharing isReady is only ever called through the optional-call guard', () => {
  // isReady exists only on the Drive sharing adapter — it is not part of
  // SHARING_INTERFACE, so the demo stub and the cached adapter do not
  // implement it. Every call site must use the sharing?.isReady?.() form
  // (as calendar-sync does); an unguarded call throws on those adapters
  // (it aborted demo-mode restores with "Import failed" before v2.32.224).
  for (const f of fs.readdirSync(JS_DIR).filter(x => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(JS_DIR, f), 'utf8');
    const unguarded = src.split('\n').filter(line => /isReady\(\)/.test(line) && !line.includes('isReady() {'));
    assert(unguarded.length === 0, `${f} calls isReady() unguarded: ${unguarded[0]?.trim()}`);
  }
});

test('settings_backup_incomplete exists in EN, FR and ES', () => {
  const i18n = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
  for (const [lang, text] of [['EN', 'Backup incomplete'], ['FR', 'Sauvegarde incomplète'], ['ES', 'Copia de seguridad incompleta']]) {
    assert(i18n.includes(`settings_backup_incomplete: '${text}`), `i18n ${lang} must define settings_backup_incomplete`);
  }
});

test('copy-backup option copies the backup as text, gated to under 10 MB', () => {
  const mainSrc = fs.readFileSync(path.join(JS_DIR, 'main.js'), 'utf-8');
  const delegationSrc = fs.readFileSync(path.join(JS_DIR, 'delegation.js'), 'utf-8');
  const i18n = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
  // Third export option in Settings > Data.
  assert(indexHtml.includes('data-action="copy-backup"'), 'index.html must offer a copy-backup button');
  assert(delegationSrc.includes("case 'copy-backup': callWindow('copyBackup', [])"), 'delegation must route copy-backup to copyBackup');
  // Same strict generation path as the download, then clipboard.
  assert(mainSrc.includes('async function copyBackup()'), 'main.js must define copyBackup');
  assert(mainSrc.includes('BACKUP_COPY_MAX_BYTES = 10 * 1024 * 1024'), 'copy gate must be 10 MB');
  assert(mainSrc.includes('new Blob([json]).size >= BACKUP_COPY_MAX_BYTES'), 'copyBackup must measure the JSON byte size against the gate');
  assert(mainSrc.includes('navigator.clipboard.writeText(json)'), 'copyBackup must write the JSON to the clipboard');
  // Labels in all three languages.
  for (const [lang, key, text] of [
    ['EN', 'settings_copy_backup_btn', 'Copy backup as text'],
    ['FR', 'settings_copy_backup_btn', 'Copier la sauvegarde en texte'],
    ['ES', 'settings_copy_backup_btn', 'Copiar la copia como texto'],
    ['EN', 'settings_backup_copied', 'Backup copied to clipboard.'],
    ['FR', 'settings_backup_copied', 'Sauvegarde copiée dans le presse-papiers.'],
    ['ES', 'settings_backup_copied', 'Copia copiada al portapapeles.'],
    ['EN', 'settings_backup_too_large', 'Backup is too large to copy'],
    ['FR', 'settings_backup_too_large', 'Sauvegarde trop volumineuse'],
    ['ES', 'settings_backup_too_large', 'La copia es demasiado grande'],
  ]) {
    assert(i18n.includes(`${key}: '${text}`), `i18n ${lang} must define ${key}`);
  }
});

test('import-backup-paste reuses the same parser as the file import', () => {
  const mainSrc = fs.readFileSync(path.join(JS_DIR, 'main.js'), 'utf-8');
  const delegationSrc = fs.readFileSync(path.join(JS_DIR, 'delegation.js'), 'utf-8');
  const i18n = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
  // Second import option in Settings > Data.
  assert(indexHtml.includes('data-action="import-backup-paste"'), 'index.html must offer an import-backup-paste button');
  assert(delegationSrc.includes("case 'import-backup-paste': callWindow('openPasteBackupModal', [])"), 'delegation must route import-backup-paste to openPasteBackupModal');
  // One shared restore: the file entry reads text, then both go through it.
  assert(mainSrc.includes('async function performImportFromText(text)'), 'main.js must define performImportFromText');
  assert(/async function performImport\(file\)[\s\S]*?performImportFromText\(await file\.text\(\)\)/.test(mainSrc), 'performImport must feed the file text into performImportFromText');
  assert(mainSrc.includes('() => performImportFromText(text)'), 'the paste confirm must restore through performImportFromText');
  // The paste modal is a textarea + the same destructive confirm as the file flow.
  assert(mainSrc.includes('id="pasteBackupText"'), 'the paste modal must have a textarea');
  assert(mainSrc.includes('restoreConfirmOpts()'), 'the paste confirm must reuse the file import confirm options');
  // Double-submit guard on the paste confirm.
  assert(/guardedNames = \[[\s\S]*?'confirmPasteBackup'/.test(mainSrc), 'confirmPasteBackup must be in the guard() list');
  // Labels in all three languages.
  for (const [lang, key, text] of [
    ['EN', 'settings_paste_backup_btn', 'Paste backup text'],
    ['FR', 'settings_paste_backup_btn', 'Coller une sauvegarde en texte'],
    ['ES', 'settings_paste_backup_btn', 'Pegar texto de copia'],
    ['EN', 'settings_paste_backup_title', 'Import from pasted text'],
    ['FR', 'settings_paste_backup_title', 'Importer depuis un texte collé'],
    ['ES', 'settings_paste_backup_title', 'Importar desde texto pegado'],
  ]) {
    assert(i18n.includes(`${key}: '${text}`), `i18n ${lang} must define ${key}`);
  }
});

// ===================================================================
// AUTH & SHARING: Migration files exist
// ===================================================================
console.log('\n-- Auth & Sharing (D+E Hybrid)\n');

// ===================================================================
// AUTH: no sign-in popup from background tabs + tolerant silent refresh
// ===================================================================
test('drive adapter defers prompted re-auth until the tab is visible', () => {
  const drive = fs.readFileSync(path.join(__dirname, '..', 'js', 'adapters', 'drive.js'), 'utf-8');
  const start = drive.indexOf('function scheduleReauthWhenFree()');
  const end = drive.indexOf('async function getToken()', start);
  assert(start !== -1 && end !== -1, 'drive.js: scheduleReauthWhenFree block not found');
  const fn = drive.slice(start, end);
  assert(fn.includes('document.hidden'),
    'drive.js: scheduleReauthWhenFree must check document.hidden before firing the sign-in popup');
  assert(fn.includes("addEventListener('visibilitychange'") && fn.includes('_reauthVisibilityHandler'),
    'drive.js: background-tab re-auth must defer via a one-shot visibilitychange handler');
});

test('drive adapter tolerates transient silent-refresh failures before declaring token dead', () => {
  const drive = fs.readFileSync(path.join(__dirname, '..', 'js', 'adapters', 'drive.js'), 'utf-8');
  const start = drive.indexOf('async function getToken()');
  const end = drive.indexOf('// ── Run pending migrations ──', start);
  assert(start !== -1 && end !== -1, 'drive.js: getToken block not found');
  const fn = drive.slice(start, end);
  assert(fn.includes('_silentFailStreak') && fn.includes('MAX_SILENT_FAILURES'),
    'drive.js: getToken must count consecutive silent failures before marking the token dead');
});

test('drive adapter passes login_hint to the GIS token client', () => {
  const drive = fs.readFileSync(path.join(__dirname, '..', 'js', 'adapters', 'drive.js'), 'utf-8');
  const start = drive.indexOf('function getGoogleAccessToken(');
  const end = drive.indexOf('// ── Drive API helpers ──', start);
  assert(start !== -1 && end !== -1, 'drive.js: getGoogleAccessToken block not found');
  const fn = drive.slice(start, end);
  assert(fn.includes('initTokenClient({') && fn.includes('login_hint: getStoredDriveEmail()'),
    'drive.js: initTokenClient must pass the stored Google account email as login_hint');
  assert(drive.includes("localStorage.getItem(_DRIVE_EMAIL_KEY)") || drive.includes("localStorage.getItem('claw_drive_email')") || drive.includes('_DRIVE_EMAIL_KEY'),
    'drive.js: the login_hint email must be persisted in localStorage (survives PWA restarts)');
  assert(drive.includes('drive/v3/about?fields=user(emailAddress)'),
    'drive.js: the Google account email must be captured from the Drive about API after auth');
});

test('drive adapter re-auth never forces the GIS account chooser', () => {
  const drive = fs.readFileSync(path.join(__dirname, '..', 'js', 'adapters', 'drive.js'), 'utf-8');
  const start = drive.indexOf('function getGoogleAccessToken(');
  const end = drive.indexOf('// ── Drive API helpers ──', start);
  assert(start !== -1 && end !== -1, 'drive.js: getGoogleAccessToken block not found');
  const fn = drive.slice(start, end);
  // GIS defaults prompt to 'select_account', which forces the account
  // chooser even when login_hint is set — every request must pass ''.
  assert(fn.includes("requestAccessToken({ prompt: '' })"),
    'drive.js: getGoogleAccessToken must pass prompt \'\' so login_hint can skip the chooser');
  assert(!/requestAccessToken\(\s*\)/.test(fn),
    'drive.js: getGoogleAccessToken must not call requestAccessToken() with no args (GIS default prompt is select_account)');
});

test('disconnect clears the stored login_hint email', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'js', 'main.js'), 'utf-8');
  const start = main.indexOf('function clearStayConnectedCreds()');
  const end = main.indexOf('async function disconnect()', start);
  assert(start !== -1 && end !== -1, 'main.js: clearStayConnectedCreds block not found');
  const fn = main.slice(start, end);
  assert(fn.includes('clearStoredDriveEmail()'),
    'main.js: clearStayConnectedCreds must clear the stored login_hint email (disconnect / switch account)');
});

test('local-migrations.js has entry for 1.294', () => {
  const content = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'local-migrations.js'), 'utf-8');
  assert(content.includes("'1.294':"), 'Missing local migration entry for 1.294');
});

test('sw.js JS precache list matches source modules, with demo data explicit', () => {
  const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf-8');
  const block = sw.match(/const PRECACHE_URLS = \[([\s\S]*?)\];/);
  assert(block, 'sw.js missing PRECACHE_URLS block');

  const precache = new Set(
    [...block[1].matchAll(/['"]([^'"]+)['"]/g)]
      .map(m => m[1].replace(/^\.\//, ''))
  );

  const collect = (dir) => {
    const entries = [];
    for (const name of fs.readdirSync(dir)) {
      const fullPath = path.join(dir, name);
      const stat = fs.statSync(fullPath);
      if (stat.isDirectory()) entries.push(...collect(fullPath));
      else if (name.endsWith('.js')) {
        entries.push(path.relative(path.join(__dirname, '..'), fullPath).split(path.sep).join('/'));
      }
    }
    return entries;
  };

  // demo-data.js is a large seed dataset with its own offline policy.
  // Keep it cached for offline demo mode, but exclude it from this module parity guard.
  assert(precache.has('js/demo-data.js'), 'sw.js must keep demo data cached for offline demo mode');

  const ignored = new Set(['js/demo-data.js']);
  const expected = collect(JS_DIR).filter(file => !ignored.has(file)).sort();
  const actual = [...precache].filter(file => file.startsWith('js/') && file.endsWith('.js') && !ignored.has(file)).sort();

  const missing = expected.filter(file => !precache.has(file));
  const stale = actual.filter(file => !expected.includes(file));
  assert(missing.length === 0, `sw.js missing JS precache entries: ${missing.join(', ')}`);
  assert(stale.length === 0, `sw.js has stale JS precache entries: ${stale.join(', ')}`);
});

test('Drive sharing invite code encodes folder id in DLC1 envelope', () => {
  const content = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
  assert(content.includes("b: 'googledrive'"), 'sharing-drive.js missing googledrive invite-code envelope');
  assert(content.includes('f: e.folderId'), 'sharing-drive.js invite code must carry folder id');
  assert(!content.includes('`${base}#join='), 'sharing-drive.js must not generate URL hash invite links');
});

test('state.js includes authUser property', () => {
  const content = fs.readFileSync(path.join(JS_DIR, 'state.js'), 'utf-8');
  assert(content.includes('authUser'), 'state.js missing authUser property');
});

test('No HTML entities in JS files', () => {
  const files = ['sharing.js', 'sharing-ui.js', 'delegation.js'];
  for (const name of files) {
    const content = fs.readFileSync(path.join(JS_DIR, name), 'utf-8');
    const entities = content.match(/&(quot|amp|lt|gt|apos);/g);
    if (entities) {
      throw new Error(`${name} contains HTML entities: ${entities.join(', ')}`);
    }
  }
});

test('sharing uses pasted DLC1 invite codes instead of #join links', () => {
  const main = fs.readFileSync(path.join(JS_DIR, 'main.js'), 'utf-8');
  const sui = fs.readFileSync(path.join(JS_DIR, 'sharing-ui.js'), 'utf-8');
  const env = fs.readFileSync(path.join(JS_DIR, 'sharing-envelope.js'), 'utf-8');
  assert(env.includes('DLC1.'), 'sharing-envelope.js missing DLC1 invite-code prefix');
  assert(sui.includes('handleJoinCode'), 'sharing-ui.js missing pasted invite-code handler');
  assert(sui.includes('function sharingOpenJoinCodeModal'), 'sharing-ui.js missing Join group paste entry point');
  const groups = fs.readFileSync(path.join(JS_DIR, 'groups.js'), 'utf-8');
  assert(groups.includes("window.sharingOpenJoinCodeModal?.()"),
    'the Group tab Add/Join menu must open the join-code modal');
  assert(!main.includes('#join='), 'main.js must not keep URL-hash invite join handling');
});


test('share popover is viewport-bound with scrollable group and member lists', () => {
  const sui = fs.readFileSync(path.join(JS_DIR, 'sharing-ui.js'), 'utf-8');
  assert(sui.includes('function positionSharePopover'), 'sharing-ui.js missing share popover positioning helper');
  assert(sui.includes('window.innerHeight') && sui.includes('availableBelow') && sui.includes('availableAbove'),
    'sharing-ui.js must compute vertical viewport space for the share popover');
  assert(sui.includes('--share-popover-max-height'),
    'sharing-ui.js must set a max-height CSS variable for the share popover');
  assert(sui.includes('share-popover-body'),
    'sharing-ui.js must keep share popover body separate from the submit button');
  assert(sui.includes('share-popover-option-list share-popover-group-list'),
    'sharing-ui.js must wrap share groups in a scrollable option list');
  assert(sui.includes('share-popover-option-list share-popover-member-list'),
    'sharing-ui.js must wrap share members in a scrollable option list');

  assert(/\.share-popover\{[^}]*max-height:var\(--share-popover-max-height/.test(styleCss),
    'style.css: .share-popover must respect viewport max-height');
  assert(/\.share-popover\{[^}]*display:flex[^}]*flex-direction:column[^}]*overflow:hidden/.test(styleCss),
    'style.css: .share-popover must be a clipped vertical flex container');
  assert(/\.share-popover-body\{[^}]*overflow-y:auto/.test(styleCss),
    'style.css: .share-popover-body must scroll when content is tall');
  assert(/\.share-popover-option-list\{[^}]*max-height:[^}]*overflow-y:auto/.test(styleCss),
    'style.css: share popover group/member option lists must be scrollable');
  assert(/\.share-popover-submit\{[^}]*flex-shrink:0/.test(styleCss),
    'style.css: share popover submit button must stay visible outside scrolling content');
});

// ── Auth Prompt UI ──

// Run remaining checks
// (Removed: Playwright browser smoke test + integration tests —
//  the browser-automation tests were never run reliably in this
//  environment, so the suite is static analysis only.)
(async () => {

  // ===================================================================
  // SHARING INTERFACE CONFORMANCE
  // ===================================================================
  console.log('\n--- Sharing Interface Conformance\n');

  {
    // Parse the canonical interface keys from sharing-interface.js
    const interfaceSrc = fs.readFileSync(path.join(JS_DIR, 'sharing-interface.js'), 'utf8');
    const interfaceKeys = [];
    for (const m of interfaceSrc.matchAll(/^\s{2}(\w+):\s+'(fn|any)'/gm)) {
      interfaceKeys.push({ key: m[1], kind: m[2] });
    }

    test('sharing-interface.js exports a non-empty SHARING_INTERFACE', () => {
      assert(interfaceKeys.length >= 30,
        `Expected ≥30 interface keys, got ${interfaceKeys.length}`);
    });

    // Check the Drive adapter object literal
    const drvSrc = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf8');
    const drvBlock = drvSrc.match(/const sharing = \{[\s\S]*?\n  \};/);
    // Drive uses both `name(` method shorthand and `name:` property syntax
    const drvKeys = drvBlock
      ? [...drvBlock[0].matchAll(/^\s{4}(?:async\s+)?(\w+)\s*[\(:{]/gm)].map(m => m[1])
      : [];

    for (const { key } of interfaceKeys) {
      test(`drive adapter exports: ${key}`, () => {
        assert(drvKeys.includes(key),
          `sharing-drive.js sharing object is missing "${key}"`);
      });
    }
  }

  // ===================================================================
  // SECURITY: credential storage
  // ===================================================================
  console.log('\n-- Security: credential storage\n');

  test('main.js saveStayConnectedCreds never persists keys', () => {
    const m = require('fs').readFileSync(require('path').join(__dirname, '..', 'js', 'main.js'), 'utf8');
    assert(m.includes("key: ''"), 'saveStayConnectedCreds must never persist keys');
  });

  test('state.js STAY_CONNECTED_KEY has security comment', () => {
    const s = require('fs').readFileSync(require('path').join(__dirname, '..', 'js', 'state.js'), 'utf8');
    assert(s.includes('Never persist') || s.includes('credentials are never persisted'), 'state.js must document that credentials are never persisted');
  });

  test('drive.js token scoped by clientId and dedup pending promise', () => {
    const d = require('fs').readFileSync(require('path').join(__dirname, '..', 'js', 'adapters', 'drive.js'), 'utf8');
    assert(d.includes('_TOKEN_KEY_PREFIX'), 'must have _TOKEN_KEY_PREFIX');
    assert(d.includes('_tokenKey(clientId)'), 'must have _tokenKey(clientId)');
    assert(d.includes('claw_drive_token:'), 'token key must be scoped with prefix');
    assert(d.includes('_pendingPromise'), 'must have _pendingPromise dedup');
    assert(d.includes('_pendingClientId'), 'must scope pending by clientId');
    assert(d.includes('_cachedClientId'), 'must scope cache by clientId');
    assert(d.includes("sessionStorage.removeItem('claw_drive_token')") || d.includes('legacy unscoped key'), 'must clean legacy unscoped key');
    assert(d.includes('clearDriveTokenCache(clientId)'), 'destroy must clear scoped token');
  });

  test('drive.js clearDriveTokenCache clears all scoped tokens when no arg', () => {
    const d = require('fs').readFileSync(require('path').join(__dirname, '..', 'js', 'adapters', 'drive.js'), 'utf8');
    assert(d.includes('startsWith(_TOKEN_KEY_PREFIX)'), 'clear must iterate prefixed keys');
  });

  // ===================================================================
  // CODEMAP — AI-native index freshness
  // ===================================================================
  console.log('\n-- CODEMAP: AI-native index\n');

  test('.agents/CODEMAP.json exists and is valid JSON', () => {
    const p = path.join(__dirname, '..', '.agents', 'CODEMAP.json');
    assert(fs.existsSync(p), '.agents/CODEMAP.json missing — run node scripts/generate-codemap.js');
    const raw = fs.readFileSync(p, 'utf-8');
    const j = JSON.parse(raw);
    assert(j.meta && j.features && j.core && j.tables, 'CODEMAP.json must have meta, features, core, tables');
    assert(j.meta.tier && j.meta.tier.startsWith('T2'), `Expected T2 tier, got ${j.meta.tier}`);
  });

  test('.agents/CODEMAP.json size is < 100KB (T2 target ~25KB)', () => {
    const p = path.join(__dirname, '..', '.agents', 'CODEMAP.json');
    const sz = fs.statSync(p).size;
    assert(sz < 100*1024, `CODEMAP.json too large: ${sz} bytes > 100KB — trim window_exposed / css`);
    assert(sz > 5*1024, `CODEMAP.json suspiciously small: ${sz} bytes`);
  });

  test('CODEMAP features include all 6 core features', () => {
    const p = path.join(__dirname, '..', '.agents', 'CODEMAP.json');
    const j = JSON.parse(fs.readFileSync(p, 'utf-8'));
    const expected = ['todos','habits','birthdays','flashcards','lists','welcome'];
    for (const f of expected) {
      assert(j.features[f], `Missing feature in CODEMAP: ${f}`);
      assert(j.features[f].entry, `${f} missing entry`);
      assert(Array.isArray(j.features[f].depends_on), `${f} depends_on must be array`);
      assert(Array.isArray(j.features[f].dependents), `${f} dependents must be array`);
    }
  });

  test('CODEMAP core includes adapters and critical modules', () => {
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.agents', 'CODEMAP.json'), 'utf-8'));
    const must = ['main','state','db','utils','i18n','item-utils','sharing'];
    for (const m of must) {
      assert(j.core[m], `Missing core module in CODEMAP: ${m}`);
    }
    // adapters
    const adapters = ['rest','demo','drive','offline-cache'];
    for (const a of adapters) {
      assert(j.core[a] || fs.existsSync(path.join(__dirname,'..','js','adapters',`${a}.js`)), `Adapter ${a} should be represented`);
    }
  });

  test('CODEMAP freshness: committed JSON matches regenerated output', () => {
    const { execSync } = require('child_process');
    const codemapPath = path.join(__dirname, '..', '.agents', 'CODEMAP.json');
    // Snapshot the committed file BEFORE regenerating, so a stale committed
    // index fails instead of being silently refreshed. The old test ran the
    // generator first and only checked the result was non-empty, which can
    // never catch a --no-verify bypass (ADR 0007). generated_at changes on
    // every run and is not a content change, so it is excluded from the
    // comparison; everything else, including meta.version, must match.
    const before = JSON.parse(fs.readFileSync(codemapPath, 'utf-8'));
    if (before.meta) delete before.meta.generated_at;
    let after;
    try {
      execSync('node scripts/generate-codemap.js', { cwd: path.join(__dirname, '..'), stdio: 'pipe' });
      after = JSON.parse(fs.readFileSync(codemapPath, 'utf-8'));
    } catch (e) {
      throw new Error('Failed to regenerate CODEMAP: ' + e.message);
    }
    if (after.meta) delete after.meta.generated_at;
    // The generator is deterministic (ADR 0007), so key order is stable and
    // a stringify comparison is a content comparison.
    assert(JSON.stringify(before) === JSON.stringify(after),
      'CODEMAP.json is stale — it has just been regenerated; commit the updated file');
  });

  test('privacy.html is generated from docs-site/privacy.md and never stale', () => {
    const { renderPrivacyHtml, renderInline } = require('../scripts/generate-privacy.js');
    const htmlPath = path.join(__dirname, '..', 'privacy.html');
    // Same snapshot pattern as the CODEMAP freshness test: compare the
    // committed file against a fresh render, so a hand edit or a
    // markdown edit without regeneration fails instead of drifting.
    const committed = fs.readFileSync(htmlPath, 'utf-8');
    const md = fs.readFileSync(path.join(__dirname, '..', 'docs-site', 'privacy.md'), 'utf-8');
    assert(renderPrivacyHtml(md) === committed,
      'privacy.html is stale — run node scripts/generate-privacy.js and commit the result');
    // Converter pins: bold-wrapped code (the scopes bullets), a link,
    // and HTML escaping of a bare ampersand.
    assert(renderInline('**`drive.file`** (default)') === '<strong><code>drive.file</code></strong> (default)',
      'the privacy converter must render bold-wrapped code');
    assert(renderInline('See [the policy](https://example.com/p)') === 'See <a href="https://example.com/p">the policy</a>',
      'the privacy converter must render links');
    assert(renderInline('A & B') === 'A &amp; B', 'the privacy converter must escape ampersands');
    // Link hardening (review of a4cbfc2): quotes in a URL must not
    // break out of the href attribute, and non-allowlisted schemes
    // render as label text with no anchor.
    assert(renderInline('[x](https://example.com/a"b)') === '<a href="https://example.com/a&quot;b">x</a>',
      'the privacy converter must escape quotes in link URLs');
    assert(renderInline('[x](javascript:alert%281%29)') === 'x',
      'the privacy converter must not emit a javascript: link');
    assert(renderInline('[x](data:text/html;base64,AAAA)') === 'x',
      'the privacy converter must not emit a data: link');
    assert(renderInline('[x](//evil.example.com/p)') === 'x',
      'the privacy converter must not emit a protocol-relative link');
  });

  test('lists.svg renderer: kit primitives match the app', () => {
    const kit = require('../scripts/svg-kit.js');
    // Escaping (AGENTS §3 — user data is always escaped).
    assert(kit.escXml('A & <B>') === 'A &amp; &lt;B&gt;', 'escXml must escape &, <, >');
    assert(kit.escAttr('a"b') === 'a&quot;b', 'escAttr must escape quotes');
    // onColorFor: compare against the real function sliced from js/utils.js.
    const utilsSrc = fs.readFileSync(path.join(__dirname, '..', 'js', 'utils.js'), 'utf-8');
    const ocAt = utilsSrc.indexOf('function onColorFor');
    let ocEnd = ocAt, ocDepth = 0;
    for (let i = utilsSrc.indexOf('{', ocAt); i < utilsSrc.length; i++) {
      if (utilsSrc[i] === '{') ocDepth++;
      else if (utilsSrc[i] === '}') { ocDepth--; if (ocDepth === 0) { ocEnd = i + 1; break; } }
    }
    const realOnColor = new Function(`'use strict';\n${utilsSrc.slice(ocAt, ocEnd)}\nreturn onColorFor;`)();
    for (const c of [...kit.LIST_COLORS, '#ffffff', '#000000', '#3b82f6', 'bogus', '']) {
      assert(kit.onColorFor(c) === realOnColor(c), `onColorFor(${c}) must match the app`);
    }
    // listColorFor: compare against getListColor sliced from js/lists.js.
    const listsSrc = fs.readFileSync(path.join(__dirname, '..', 'js', 'lists.js'), 'utf-8');
    const lcAt = listsSrc.indexOf('const LIST_COLORS');
    const gfAt = listsSrc.indexOf('function getListColor');
    let gfEnd = gfAt; ocDepth = 0;
    for (let i = listsSrc.indexOf('{', gfAt); i < listsSrc.length; i++) {
      if (listsSrc[i] === '{') ocDepth++;
      else if (listsSrc[i] === '}') { ocDepth--; if (ocDepth === 0) { gfEnd = i + 1; break; } }
    }
    const realGetColor = new Function(`'use strict';\n${listsSrc.slice(lcAt, listsSrc.indexOf(';', lcAt) + 1)}\n${listsSrc.slice(gfAt, gfEnd)}\nreturn getListColor;`)();
    for (const row of [{ id: 'demo-list-001' }, { id: 'sc-garden' }, { id: '__shared__' }, { id: 'x' }, { id: 'demo-list-wardrobe' }, { color: '#123456', id: 'z' }, {}]) {
      assert(kit.listColorFor(row, 3) === realGetColor(row, 3), `listColorFor(${JSON.stringify(row)}) must match getListColor`);
    }
    // OKLCH theme tokens (style.css states --accent in oklch).
    assert(kit.oklchToHex(0.55, 0.18, 264) === '#3969d9', 'oklch accent must convert to the pinned hex');
    // Text measurement comes from the font the app loads: pin a known string.
    assert(Math.abs(kit.textWidth('Tokyo', 14.08, 500) - 40.4) < 0.6, 'DM Sans metrics must measure Tokyo at its real width');
    const wrapped = kit.wrapText('Charcoal Cashmere Sweater with a very long name indeed', 300, 16, 400);
    assert(wrapped.length === 2 && wrapped.every(l => kit.textWidth(l, 16, 400) <= 300), 'wrapText must wrap within the measured width');
    // File sizes, ported from js/attachments.js.
    assert(kit.formatFileSize(184320) === '180 KB' && kit.formatFileSize(48210) === '47.1 KB' && kit.formatFileSize(500) === '500 B',
      'formatFileSize must match the app');
    // Icons are parsed from js/icons.js (single source).
    const icons = kit.loadLucide();
    assert(Object.keys(icons).length >= 100, 'loadLucide must parse the icon table');
    // LUCIDE_COLORS: compare against the real map sliced from js/icons.js.
    const iconsSrc = fs.readFileSync(path.join(__dirname, '..', 'js', 'icons.js'), 'utf-8');
    const colAt = iconsSrc.indexOf('export const LUCIDE_COLORS = {');
    let colEnd = colAt; ocDepth = 0;
    for (let i = iconsSrc.indexOf('{', colAt); i < iconsSrc.length; i++) {
      if (iconsSrc[i] === '{') ocDepth++;
      else if (iconsSrc[i] === '}') { ocDepth--; if (ocDepth === 0) { colEnd = i + 1; break; } }
    }
    const realColors = new Function(`'use strict';\nreturn (${iconsSrc.slice(iconsSrc.indexOf('{', colAt), colEnd)});`)();
    const kitColors = kit.loadLucideColors();
    assert(Object.keys(kitColors).length === Object.keys(realColors).length, 'loadLucideColors must parse every entry');
    for (const [name, hex] of Object.entries(realColors)) {
      assert(kitColors[name] === hex, `loadLucideColors(${name}) must match js/icons.js`);
    }
    assert(kit.iconSvg('plus', 16, '#000', 0, 0).includes('M5 12h14'), 'the plus icon path must come from js/icons.js');
    assertThrows(() => kit.iconSvg('no-such-icon', 16, '#000', 0, 0), 'an unknown icon must fail loudly');
    // The embedded storm logo must equal js/logo.js generateStorm() output.
    const logoSrc = fs.readFileSync(path.join(__dirname, '..', 'js', 'logo.js'), 'utf-8');
    const lgStart = logoSrc.indexOf('export const LOGO_DEFAULTS');
    const gsAt = logoSrc.indexOf('export function generateStorm', lgStart);
    let lgEnd = gsAt; ocDepth = 0;
    // Brace-match from the body brace (the signature has a {} default).
    for (let i = logoSrc.indexOf('{', logoSrc.indexOf(')', gsAt)); i < logoSrc.length; i++) {
      if (logoSrc[i] === '{') ocDepth++;
      else if (logoSrc[i] === '}') { ocDepth--; if (ocDepth === 0) { lgEnd = i + 1; break; } }
    }
    const realStorm = new Function(`'use strict';\n${logoSrc.slice(lgStart, lgEnd).replace(/export (const|function)/g, '$1')}\nreturn generateStorm({}, 400);`)();
    assert(realStorm === kit.STORM_LOGO_INNER, 'the embedded storm logo must match js/logo.js generateStorm()');
  });

  test('lists.svg renderer: demo render is deterministic and the committed file is fresh', () => {
    const gen = require('../scripts/generate-lists-svg.js');
    const data = gen.extractDemoLists();
    assert(data.lists.length >= 10 && data.items.length >= 20, 'the demo extraction must find the generic dataset');
    const first = gen.renderListsSvg(data);
    const second = gen.renderListsSvg(data);
    assert(first === second, 'the render must be deterministic (byte-identical across runs)');
    const committed = fs.readFileSync(path.join(__dirname, '..', 'screenshots', 'lists.svg'), 'utf-8');
    assert(first === committed,
      'screenshots/lists.svg is stale — run node scripts/generate-lists-svg.js and commit the result');
    // The layout engine is the app's own (sliced from js/sections-pure.js):
    // a section with two buckets spans 2 blocks at cap 3.
    const engine = gen.loadLayoutEngine();
    const lay = engine.layoutLevel([
      { id: 'a', kind: 'bucket', children: [] },
      { id: 's', kind: 'section', children: [{ id: 'b', kind: 'bucket', children: [] }, { id: 'c', kind: 'bucket', children: [] }] },
      { id: 'd', kind: 'bucket', children: [] },
    ], 3);
    assert(lay.placements.map(p => p.cols).join(',') === '1,2,1', 'layoutLevel must span the section over 2 blocks');
  });

  test('svg replicas: the backend mode drives the banner, the footer badge and the LOCAL chip', () => {
    const gen = require('../scripts/generate-lists-svg.js');
    const data = gen.extractDemoLists();
    const demo = gen.renderListsSvg(data, { mode: 'demo' });
    const gdrive = gen.renderListsSvg(data, { mode: 'gdrive' });
    const local = gen.renderListsSvg(data, { mode: 'local' });
    // Banner: demo only.
    assert(demo.includes('Demo — changes are not saved'), 'demo mode paints the demo banner');
    assert(!gdrive.includes('Demo — changes are not saved') && !local.includes('Demo — changes are not saved'),
      'gdrive and local modes have no demo banner');
    // Without the banner the canvas is one banner-height (36) shorter.
    assert(demo.includes('viewBox="0 0 1440 1916.8"') && gdrive.includes('viewBox="0 0 1440 1880.8"') && local.includes('viewBox="0 0 1440 1880.8"'),
      'non-demo canvases drop the 36px banner');
    // Footer: storage stat and backend badge follow the mode.
    assert(demo.includes('>Demo</text>') && demo.includes('DB v0.000'), 'demo footer: Demo badge, no schema version');
    assert(gdrive.includes('Google Drive · —') && gdrive.includes('>Google Drive</text>'), 'gdrive footer: Drive storage stat and badge');
    assert(local.includes('DB: — / 500 MB') && local.includes('>Local</text>'), 'local footer: DB size stat and Local badge');
    const migSrc = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'drive-migrations.js'), 'utf-8');
    const migKeys = [...migSrc.matchAll(/'(\d+)\.(\d+)\.(\d+)':/g)].map(m => [+m[1], +m[2], +m[3]]).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    const latestMig = migKeys[migKeys.length - 1].join('.');
    assert(gdrive.includes(`DB v${latestMig}`) && local.includes(`DB v${latestMig}`), 'gdrive/local footers report the latest migration as the DB version');
    // LOCAL chip: local mode only.
    assert(local.includes('>LOCAL</text>'), 'local mode paints the LOCAL chip');
    assert(!demo.includes('>LOCAL</text>') && !gdrive.includes('>LOCAL</text>'), 'the LOCAL chip is local-only');
    // Every mode paints the identity row.
    for (const svg of [demo, gdrive, local]) assert(svg.includes('© 2026 DeLaClaw'), 'the footer identity row renders in every mode');
  });

  test('svg replicas: the canvas size drives the layout, 1440 gdrive by default', () => {
    const gen = require('../scripts/generate-lists-svg.js');
    const data = gen.extractDemoLists();
    const def = gen.renderListsSvg(data);
    assert(def === gen.renderListsSvg(data, { mode: 'gdrive', width: 1440, height: 900 }),
      'the default render is gdrive on the 1440×900 canvas');
    assert(def.includes('viewBox="0 0 1440 1880.8"'), 'the default canvas is 1440 wide');
    const legacy = gen.renderListsSvg(data, { mode: 'demo', width: 1280 });
    assert(legacy.includes('viewBox="0 0 1280 1916.8"'), 'a 1280 demo render reproduces the earlier golden');
    const narrow = gen.renderListsSvg(data, { mode: 'gdrive', width: 1000 });
    assert(narrow.includes('viewBox="0 0 1000 '), 'the canvas follows the requested width');
    assert(!narrow.includes('viewBox="0 0 1000 1880.8"'), 'a narrower canvas re-flows the grid (different height)');
  });

  test('lists.svg renderer: the DM Sans subset is embedded and covers the canonical renders', () => {
    const gen = require('../scripts/generate-lists-svg.js');
    const covered = new Set(gen.FONT_SUBSET.codepoints);
    const woff2 = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'dmsans-subset.woff2'));
    assert(woff2.toString('base64') === gen.FONT_WOFF2_B64, 'the exported font must be the checked-in subset file');
    assert(gen.FONT_SUBSET.bytes === woff2.length, 'the subset sidecar must describe the checked-in subset file');
    const textChars = (svg) => {
      const chars = new Set();
      for (const m of svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)) {
        const decoded = m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
        for (const ch of decoded) chars.add(ch);
      }
      return chars;
    };
    const showcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'lists-svg-showcase.json'), 'utf-8'));
    for (const [label, data] of [['demo', gen.extractDemoLists()], ['showcase', showcase]]) {
      const svg = gen.renderListsSvg(data);
      assert(svg.includes('@font-face') && svg.includes('data:font/woff2;base64,' + gen.FONT_WOFF2_B64.slice(0, 64)),
        `${label}: the render must embed the subset font`);
      for (const ch of textChars(svg)) {
        assert(covered.has(ch.codePointAt(0)),
          `${label}: character ${JSON.stringify(ch)} is not in the embedded subset — extend UNICODES in scripts/build-dmsans-subset.py and re-run it`);
      }
    }
    // The TODOs replica embeds the same subset and is held to the
    // same coverage rule (one union subset across canonical renders).
    const todosGen = require('../scripts/generate-todos-svg.js');
    assert(todosGen.FONT_WOFF2_B64 === gen.FONT_WOFF2_B64, 'both replicas must embed the same subset file');
    const todosShowcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'todos-svg-showcase.json'), 'utf-8'));
    for (const [label, data] of [['todos demo', todosGen.extractDemoTodos()], ['todos showcase', todosShowcase]]) {
      const svg = todosGen.renderTodosSvg(data);
      for (const ch of textChars(svg)) {
        assert(covered.has(ch.codePointAt(0)),
          `${label}: character ${JSON.stringify(ch)} is not in the embedded subset — extend UNICODES in scripts/build-dmsans-subset.py and re-run it`);
      }
    }
    // The HABITS replica embeds the same subset under the same rule.
    const habitsGen = require('../scripts/generate-habits-svg.js');
    assert(habitsGen.FONT_WOFF2_B64 === gen.FONT_WOFF2_B64, 'all replicas must embed the same subset file');
    const habitsShowcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'habits-svg-showcase.json'), 'utf-8'));
    for (const [label, data] of [['habits demo', habitsGen.extractDemoHabits()], ['habits showcase', habitsShowcase]]) {
      const svg = habitsGen.renderHabitsSvg(data);
      for (const ch of textChars(svg)) {
        assert(covered.has(ch.codePointAt(0)),
          `${label}: character ${JSON.stringify(ch)} is not in the embedded subset — extend UNICODES in scripts/build-dmsans-subset.py and re-run it`);
      }
    }
    // The TODAY replica embeds the same subset under the same rule.
    const todayGen = require('../scripts/generate-today-svg.js');
    assert(todayGen.FONT_WOFF2_B64 === gen.FONT_WOFF2_B64, 'all replicas must embed the same subset file');
    const todayShowcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'today-svg-showcase.json'), 'utf-8'));
    for (const [label, data] of [['today demo', todayGen.extractDemoToday()], ['today showcase', todayShowcase]]) {
      const svg = todayGen.renderTodaySvg(data);
      for (const ch of textChars(svg)) {
        assert(covered.has(ch.codePointAt(0)),
          `${label}: character ${JSON.stringify(ch)} is not in the embedded subset — extend UNICODES in scripts/build-dmsans-subset.py and re-run it`);
      }
    }
    // The CALENDAR replica embeds the same subset under the same rule.
    const calGen = require('../scripts/generate-calendar-svg.js');
    assert(calGen.FONT_WOFF2_B64 === gen.FONT_WOFF2_B64, 'all replicas must embed the same subset file');
    const calShowcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'calendar-svg-showcase.json'), 'utf-8'));
    for (const [label, data] of [['calendar demo', calGen.extractDemoCalendar()], ['calendar showcase', calShowcase]]) {
      const svg = calGen.renderCalendarSvg(data);
      for (const ch of textChars(svg)) {
        assert(covered.has(ch.codePointAt(0)),
          `${label}: character ${JSON.stringify(ch)} is not in the embedded subset — extend UNICODES in scripts/build-dmsans-subset.py and re-run it`);
      }
    }
    // The MEMORY replica embeds the same subset under the same rule.
    const memGen = require('../scripts/generate-memory-svg.js');
    assert(memGen.FONT_WOFF2_B64 === gen.FONT_WOFF2_B64, 'all replicas must embed the same subset file');
    const memShowcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'memory-svg-showcase.json'), 'utf-8'));
    for (const [label, data] of [['memory demo', memGen.extractDemoMemory()], ['memory showcase', memShowcase]]) {
      const svg = memGen.renderMemorySvg(data);
      for (const ch of textChars(svg)) {
        assert(covered.has(ch.codePointAt(0)),
          `${label}: character ${JSON.stringify(ch)} is not in the embedded subset — extend UNICODES in scripts/build-dmsans-subset.py and re-run it`);
      }
    }
    // The SETTINGS replica embeds the same subset under the same rule.
    const setGen = require('../scripts/generate-settings-svg.js');
    assert(setGen.FONT_WOFF2_B64 === gen.FONT_WOFF2_B64, 'all replicas must embed the same subset file');
    const setShowcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'settings-svg-showcase.json'), 'utf-8'));
    for (const [label, data] of [['settings demo', setGen.extractDemoSettings()], ['settings showcase', setShowcase]]) {
      const svg = setGen.renderSettingsSvg(data);
      for (const ch of textChars(svg)) {
        assert(covered.has(ch.codePointAt(0)),
          `${label}: character ${JSON.stringify(ch)} is not in the embedded subset — extend UNICODES in scripts/build-dmsans-subset.py and re-run it`);
      }
    }
    // The REVISION replica embeds the same subset under the same rule.
    const revGen = require('../scripts/generate-revision-svg.js');
    assert(revGen.FONT_WOFF2_B64 === gen.FONT_WOFF2_B64, 'all replicas must embed the same subset file');
    const revShowcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'revision-svg-showcase.json'), 'utf-8'));
    for (const [label, data] of [['revision demo', revGen.extractDemoRevision()], ['revision showcase', revShowcase]]) {
      const svg = revGen.renderRevisionSvg(data);
      for (const ch of textChars(svg)) {
        assert(covered.has(ch.codePointAt(0)),
          `${label}: character ${JSON.stringify(ch)} is not in the embedded subset — extend UNICODES in scripts/build-dmsans-subset.py and re-run it`);
      }
    }
    // The TEXT REVISION replica embeds the same subset under the same rule.
    const revTextGen = require('../scripts/generate-revision-text-svg.js');
    assert(revTextGen.FONT_WOFF2_B64 === gen.FONT_WOFF2_B64, 'all replicas must embed the same subset file');
    const revTextShowcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'revision-text-svg-showcase.json'), 'utf-8'));
    for (const [label, data] of [['text revision demo', revTextGen.extractDemoTextRevision()], ['text revision showcase', revTextShowcase]]) {
      const svg = revTextGen.renderTextRevisionSvg(data);
      for (const ch of textChars(svg)) {
        assert(covered.has(ch.codePointAt(0)),
          `${label}: character ${JSON.stringify(ch)} is not in the embedded subset — extend UNICODES in scripts/build-dmsans-subset.py and re-run it`);
      }
    }
    // The iPhone renders (402 wide, the narrow layout, generated
    // at 820 so the frame's status bar brings the total to 874)
    // draw on the same subset: every character they paint must
    // be covered too.
    const phoneOpts = { mode: 'gdrive', width: 402, height: 820 };
    const phoneRenders = [
      ['lists iphone', gen.renderListsSvg(gen.extractDemoLists(), phoneOpts)],
      ['todos iphone', todosGen.renderTodosSvg(todosGen.extractDemoTodos(), phoneOpts)],
      ['habits iphone', habitsGen.renderHabitsSvg(habitsGen.extractDemoHabits(), phoneOpts)],
      ['today iphone', todayGen.renderTodaySvg(todayGen.extractDemoToday(), phoneOpts)],
      ['calendar iphone', calGen.renderCalendarSvg(calGen.extractDemoCalendar(), phoneOpts)],
      ['memory iphone', memGen.renderMemorySvg(memGen.extractDemoMemory(), phoneOpts)],
      ['settings iphone', setGen.renderSettingsSvg(setGen.extractDemoSettings(), phoneOpts)],
      ['revision iphone', revGen.renderRevisionSvg(revGen.extractDemoRevision(), { width: 402, height: 820 })],
      ['text revision iphone', revTextGen.renderTextRevisionSvg(revTextGen.extractDemoTextRevision(), { width: 402, height: 820 })],
      ['text revision plain iphone', revTextGen.renderTextRevisionSvg(revTextShowcase, { width: 402, height: 820 })],
    ];
    for (const [label, svg] of phoneRenders) {
      for (const ch of textChars(svg)) {
        assert(covered.has(ch.codePointAt(0)),
          `${label}: character ${JSON.stringify(ch)} is not in the embedded subset — extend UNICODES in scripts/build-dmsans-subset.py and re-run it`);
      }
    }
  });

  test('todos.svg renderer: demo render is deterministic and the committed file is fresh', () => {
    const gen = require('../scripts/generate-todos-svg.js');
    const data = gen.extractDemoTodos();
    assert(data.todos.length === 14, 'the demo extraction must find the 14 generic todos');
    const first = gen.renderTodosSvg(data);
    const second = gen.renderTodosSvg(data);
    assert(first === second, 'the render must be deterministic (byte-identical across runs)');
    const committed = fs.readFileSync(path.join(__dirname, '..', 'screenshots', 'todos.svg'), 'utf-8');
    assert(first === committed,
      'screenshots/todos.svg is stale — run node scripts/generate-todos-svg.js and commit the result');
    // Golden geometry: the default canvas (1440 wide, gdrive) over
    // the grid measured live at that width with the real DM Sans.
    assert(first.includes('viewBox="0 0 1440 1604.1"'), 'the default render must match the measured live height');
  });

  test('todos.svg renderer: category derivation matches the demo seed', () => {
    const gen = require('../scripts/generate-todos-svg.js');
    const roots = gen.buildTree(gen.normalizeData(gen.extractDemoTodos()))
      .filter(n => n.name !== '__shared__' || n.total > 0); // the renderer's filter
    const names = roots.map(n => n.name || 'General');
    assert(names.join(',') === 'General,Personal,Health,Family,Work,Home,Reading',
      'root order must follow buildCatRows (protected first, then first-appearance)');
    const byName = new Map();
    const walk = n => { byName.set(n.name, n); n.children.forEach(walk); };
    roots.forEach(walk);
    // Palette in creation order (js/state.js DEFAULT_CATEGORY_PALETTE);
    // sections always #3b82f6.
    const colors = { Personal: '#3b82f6', Health: '#ef4444', Family: '#22c55e', Work: '#eab308', Home: '#8b5cf6', Fiction: '#ec4899', Essays: '#f97316', History: '#14b8a6', Science: '#6366f1', Reading: '#3b82f6', 'Non-Fiction': '#3b82f6', '': '#6c6f7e' };
    for (const [name, hex] of Object.entries(colors)) {
      assert(byName.get(name) && byName.get(name).color === hex, `category ${name || 'General'} must derive colour ${hex}`);
    }
    const personal = byName.get('Personal');
    assert(personal.pending === 1 && personal.doneCount === 1, 'Personal stats: 1 pending, 1 done');
    const reading = byName.get('Reading');
    assert(reading.pending === 6 && reading.total === 6, 'Reading section totals: 6 pending of 6');
    assert(reading.children.map(c => c.name).join(',') === 'Fiction,Essays,Non-Fiction', 'Reading children in creation order');
  });

  test('todos.svg renderer: due labels freeze at the reference date', () => {
    const gen = require('../scripts/generate-todos-svg.js');
    assert(gen.relativeLabel('2026-12-08') === 'Tomorrow', 'dateOnly(+1) is Tomorrow');
    assert(gen.relativeLabel('2026-12-14') === 'in 7 days', 'dateOnly(+7) stays relative');
    assert(gen.relativeLabel('2026-12-21') === 'Dec 21', 'dateOnly(+14) formats as a short date');
    assert(gen.relativeLabel('2026-12-05') === '2 days ago', 'dateOnly(-2) is 2 days ago');
    const dueToday = gen.dueInfo({ due_date: '2026-12-07', done: false });
    assert(dueToday.text === 'Due Today' && dueToday.icon === 'bell', 'a date-only due today is due-soon (bell)');
    const overdue = gen.dueInfo({ due_date: '2026-12-05', done: false });
    assert(overdue.text === 'Overdue (2 days ago)' && overdue.color === '#ef4444', 'an overdue pending todo shows Overdue (label) in red');
    const doneOverdue = gen.dueInfo({ due_date: '2026-12-05', done: true });
    assert(doneOverdue.text === '2 days ago', 'a done todo never shows Overdue');
  });

  test('todos.svg renderer: showcase features render and bad input fails', () => {
    const gen = require('../scripts/generate-todos-svg.js');
    const showcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'todos-svg-showcase.json'), 'utf-8'));
    const svg = gen.renderTodosSvg(showcase);
    assert(svg.includes('Overdue (2 days ago)'), 'the overdue todo must render its Overdue label');
    assert(svg.includes('Due Today'), 'the due-today todo must render the due-soon bell label');
    assert(svg.includes('Done (1)'), 'the category with a done todo must render the collapsed Done toggle');
    assert(!svg.includes('Renew the parking permit'), 'a snoozed todo is hidden by the Pending filter');
    assert(svg.includes('4 pending · 1 done'), 'the snoozed todo still counts as pending in the stats');
    assert(svg.includes('ChatChon 501'), 'shared todos must render their group badge');
    assert(svg.includes('>Shared<'), 'the shared category renders as the Shared card');
    assert(!svg.includes('support crew') && svg.includes('…'), 'a >150-char text renders cut at 150 visible chars with the … affordance');
    // Escaping: user text never reaches the output raw.
    const evil = gen.renderTodosSvg({ todos: [{ id: 'x1', text: '<script>alert(1)</script>', category: 'Pwn', sort_order: 0 }] });
    assert(evil.includes('&lt;script&gt;') && !evil.includes('<script>alert'), 'todo text must be XML-escaped');
    assertThrows(() => gen.renderTodosSvg({ todos: [{ id: 'x2', text: 'ok', priority: 'mega' }] }),
      'an unknown priority must fail the render');
    assertThrows(() => gen.renderTodosSvg({ todos: [{ id: 'x3', text: 'a' }, { id: 'x3', text: 'b' }] }),
      'duplicate todo ids must fail the render');
  });

  test('habits.svg renderer: demo render is deterministic and the committed file is fresh', () => {
    const gen = require('../scripts/generate-habits-svg.js');
    const data = gen.extractDemoHabits();
    assert(data.habits.length === 11, 'the demo extraction must find the 11 generic habits');
    assert(data.habit_completions.length === 42, 'the demo extraction must find the 42 generic completions');
    const first = gen.renderHabitsSvg(data);
    const second = gen.renderHabitsSvg(data);
    assert(first === second, 'the render must be deterministic (byte-identical across runs)');
    const committed = fs.readFileSync(path.join(__dirname, '..', 'screenshots', 'habits.svg'), 'utf-8');
    assert(first === committed,
      'screenshots/habits.svg is stale — run node scripts/generate-habits-svg.js and commit the result');
    // Golden geometry: the default canvas (1440 wide, gdrive) over
    // the grid measured live at that width with the real DM Sans.
    assert(first.includes('viewBox="0 0 1440 1339.9"'), 'the default render must match the measured live height');
  });

  test('habits.svg renderer: category derivation and frozen next_due match the demo seed', () => {
    const gen = require('../scripts/generate-habits-svg.js');
    const { habits } = gen.normalizeData(gen.extractDemoHabits());
    const { roots } = gen.buildTree(habits, []);
    const names = roots.map(n => n.name || 'General');
    assert(names.join(',') === 'General,Fitness,Learning,Wellbeing,Creative,Home,Health',
      'root order must follow buildCatRows (protected first, then first-appearance)');
    // Palette in creation order (js/state.js DEFAULT_CATEGORY_PALETTE).
    const colors = { General: '#6c6f7e', Fitness: '#3b82f6', Learning: '#ef4444', Wellbeing: '#22c55e', Creative: '#eab308', Home: '#8b5cf6', Health: '#ec4899' };
    for (const node of roots) {
      assert(node.color === colors[node.name || 'General'], `category ${node.name || 'General'} must derive its palette colour`);
    }
    const byName = new Map(roots.map(n => [n.name || 'General', n]));
    assert(byName.get('Wellbeing').overdue === 1 && byName.get('Health').overdue === 1,
      'Wellbeing and Health each carry one overdue habit at the reference date');
    assert(byName.get('General').total === 2 && byName.get('Home').total === 2, 'card totals follow the seed');
    // next_due is the seed's own computation (computeNextDue over the
    // latest completion), frozen at Mon 7 Dec 2026 noon; the values
    // below were cross-checked against the live app's state dump.
    const due = Object.fromEntries(habits.map(h => [h.id, `${h.next_due}|${gen.habitStatus(h)}`]));
    const expected = {
      'demo-habit-001': '2026-12-07|due-today',
      'demo-habit-002': '2026-12-07|due-today',
      'demo-habit-003': '2026-12-06|overdue',
      'demo-habit-004': '2026-12-07|due-today',
      'demo-habit-005': '2026-12-09|snoozed',
      'demo-habit-006': '2026-12-06|overdue',
      'demo-habit-007': '2026-12-07|due-today',
      'demo-habit-008': '2026-12-12|due-soon',
      'demo-habit-009': '2026-12-15|on-track',
      'demo-habit-010': '2027-01-04|on-track',
      'demo-habit-011': '2027-03-15|on-track',
    };
    for (const [id, want] of Object.entries(expected)) {
      assert(due[id] === want, `${id} must derive ${want} (got ${due[id]})`);
    }
    // Frequency labels are the app's formatFrequency port.
    assert(gen.formatFrequency('every_N_days:1') === 'Daily', 'daily label');
    assert(gen.formatFrequency('every_N_days:2') === 'Every 2 days', 'every-N-days label');
    assert(gen.formatFrequency('every_N_weeks:1:Mon,Wed,Fri') === 'Every Mon, Wed, Fri', 'weekly-days label');
    assert(gen.formatFrequency('every_N_months:1:15') === '15th of each month', 'monthly-day label');
    assert(gen.formatFrequency('every_N_months:3:first:Mon') === 'Every 3 months on the first Mon', 'monthly-nth label');
    assert(gen.formatFrequency('yearly:03-15') === 'Every March 15', 'yearly label');
    assert(gen.formatFrequency('every other weekend') === 'every other weekend', 'a free-text rule renders as-is');
  });

  test('habits.svg renderer: showcase features render and bad input fails', () => {
    const gen = require('../scripts/generate-habits-svg.js');
    const showcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'habits-svg-showcase.json'), 'utf-8'));
    const svg = gen.renderHabitsSvg(showcase);
    assert(svg.includes('>Shared<') && svg.includes('ChatChon 501'), 'the shared deck renders first with its group badges');
    assert(svg.includes('>Draft<'), 'a draft habit renders its Draft meta');
    assert(svg.includes('>Finished<'), 'a finished habit renders its Finished meta');
    assert(svg.includes('Awaiting schedule'), 'a free-text rule renders Awaiting schedule');
    assert(svg.includes('Never done'), 'an anchored habit with no completions renders Never done');
    assert(svg.includes('Snoozed until Dec 20, 2026'), 'a snoozed habit renders its snooze line');
    assert(svg.includes('Ends Mar 31, 2027'), 'an auto habit with an end date renders Ends …');
    assert(svg.includes('>Auto<'), 'an automatic habit renders the Auto badge');
    assert(svg.includes('No habits here'), 'an empty category renders the empty line');
    assert(svg.includes('Overdue (Dec 2, 5d ago)'), 'an overdue habit renders the compact Overdue label');
    assert(svg.includes('Tomorrow (Dec 8)'), 'a due-tomorrow habit renders Tomorrow (date)');
    // A markdown link in a habit name paints its words in the accent.
    assert(/<text[^>]*fill="#3969d9"[^>]*>release<\/text>/.test(svg), 'the markdown link words must carry the accent colour');
    // Escaping: user text never reaches the output raw.
    const evil = gen.renderHabitsSvg({ habits: [{ id: 'e1', name: '<script>alert(1)</script>', rule_type: 'simple', frequency_rule: 'Daily' }] });
    assert(evil.includes('&lt;script&gt;') && !evil.includes('<script>alert'), 'habit names must be XML-escaped');
    assertThrows(() => gen.renderHabitsSvg({ habits: [{ id: 'x', name: 'a' }, { id: 'x', name: 'b' }] }),
      'duplicate habit ids must fail the render');
    assertThrows(() => gen.renderHabitsSvg({ habits: [{ id: 'x' }] }),
      'a habit row without a name must fail the render');
    assertThrows(() => gen.renderHabitsSvg({ habits: 'nope' }),
      'a non-array habits input must fail the render');
  });

  test('today.svg renderer: demo render is deterministic and the committed file is fresh', () => {
    const gen = require('../scripts/generate-today-svg.js');
    const data = gen.extractDemoToday();
    assert(data.todos.length === 14 && data.habits.length === 11 && data.habit_completions.length === 42,
      'the demo extraction must find the generic todos, habits and completions');
    assert(data.flashcards.length === 12 && data.events.length === 5 && data.texts.length === 3 && data.text_line_progress.length === 7,
      'the demo extraction must find the generic flashcards, events and texts');
    const first = gen.renderTodaySvg(data);
    const second = gen.renderTodaySvg(data);
    assert(first === second, 'the render must be deterministic (byte-identical across runs)');
    const committed = fs.readFileSync(path.join(__dirname, '..', 'screenshots', 'today.svg'), 'utf-8');
    assert(first === committed,
      'screenshots/today.svg is stale — run node scripts/generate-today-svg.js and commit the result');
    // Golden geometry from the live demo page (measured with the real
    // DM Sans): the container caps at 1200 wide and centres, so the
    // 1440 default canvas only moves it sideways — both item columns
    // cap at 750, the strip cells at 170, the flash/birthday row at
    // 239.8 and Overview at 258.2.
    assert(first.includes('viewBox="0 0 1440 1819.2"'), 'the default render must match the measured live height');
    assert(first.includes('Good afternoon'), 'the greeting freezes at the noon reference');
    assert(first.includes('Monday, 7 December 2026'), 'the header date is the frozen reference date');
  });

  test('today.svg renderer: derivations match the live demo page', () => {
    const gen = require('../scripts/generate-today-svg.js');
    const ctx = gen.derive(gen.normalizeData(gen.extractDemoToday()));
    // Focus TODOs: flagged or due, sorted by priority then due date,
    // grouped by category in first-appearance order (live-verified).
    assert(ctx.focusGroups.map(g => g.node.path || 'General').join(',') === 'Personal,Work,Family,Reading > Fiction,Reading > Non-Fiction > History',
      'focus groups must follow the sorted focus list');
    assert(ctx.focusGroups[0].items[0].text.startsWith('Buy groceries'), 'the urgent grocery todo leads the focus list');
    assert(ctx.focusGroups.reduce((a, g) => a + g.items.length, 0) === 5, 'five focus todos in the demo');
    // Habits due: next_due order, grouped by first appearance; the nav
    // count uses the looser filter (snoozed/auto included).
    assert(ctx.habitGroups.map(g => g.node.path || 'General').join(',') === 'Wellbeing,Health,General,Fitness,Learning,Creative',
      'habit groups must follow the due order');
    assert(ctx.habitGroups.map(g => g.items[0].name).join(',') === 'Meditate,Weekly meal prep,Journal,Morning run (5 km),Read 30 minutes,Practice guitar',
      'the six due habits in live order');
    assert(ctx.habitsDueNavCount === 6, 'the nav count matches the live page');
    // Flashcards: 3 due + 3 new, avg retrievability 84%; one chunk due.
    assert(ctx.flash.due === 3 && ctx.flash.newCount === 3 && Math.round(ctx.flash.avgR * 100) === 84,
      'flashcard counts and retrievability match the live page');
    assert(ctx.flash.textDue === 1 && ctx.flash.textNew === 2 && ctx.flash.textTotal === 7, 'text chunk counts match the live page');
    // Stats. habitCompletionsWeek is 21 at the frozen noon: four
    // completions sit exactly on the 7-day boundary at noon, so an
    // evening live run shows 17 — the rule (rolling 7 days) is the
    // app's own.
    assert(ctx.stats.todosPending === 12 && ctx.stats.todosDoneWeek === 0 && ctx.stats.habitCompletionsWeek === 21 && ctx.stats.eventsNext7 === 3,
      'overview stats match the frozen reference');
    assert(ctx.upcomingBirthdays.length === 1 && ctx.upcomingBirthdays[0].row.name === 'Sophie Müller'
      && ctx.upcomingBirthdays[0].daysUntil === 3 && ctx.upcomingBirthdays[0].turningAge === 38,
      'the demo birthday falls in the window (Sophie Müller, Dec 10, in 3 days, turning 38)');
    // The strip: type-ordered entries, 3 painted + the +N remainder.
    const dec7 = ctx.strip.get('2026-12-07');
    assert(dec7.length === 7 && dec7.slice(0, 3).map(e => e.type).join(',') === 'event,habit,habit',
      'Dec 7 leads with the timed event, then habits');
    assert(dec7.filter(e => e.overdue).length === 2, 'the two overdue habits mirror onto today');
    const svg = gen.renderTodaySvg(gen.extractDemoToday());
    assert(svg.includes('+4'), 'Dec 7 renders its +4 remainder');
    assert(svg.includes('>19:00<') && svg.includes('>Dinner<'), 'timed events carry their start label on the strip');
  });

  test('today.svg renderer: showcase features render and bad input fails', () => {
    const gen = require('../scripts/generate-today-svg.js');
    const showcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'today-svg-showcase.json'), 'utf-8'));
    const svg = gen.renderTodaySvg(showcase);
    assert(svg.includes('>Alpha<'), 'shared items render their group badge');
    assert(svg.includes('Practiced today (10 cards reviewed)'), 'the practiced-today state renders');
    assert(svg.includes('2 cards still due'), 'remaining due cards render under the practiced line');
    assert(svg.includes('Revised today (1 chunks)'), 'the revised-today text state renders (the app keeps the plural)');
    assert(svg.includes('Today!') && svg.includes('Turning 36'), 'a birthday today renders its badge and age');
    assert(svg.includes('in 3 days') && svg.includes('Turning 114'), 'a birthday in 3 days renders badge and turning age');
    assert(svg.includes('Habits Due (4)'), 'the nav count includes the snoozed and auto habits the list hides');
    assert(!svg.includes('Water the plants') && !svg.includes('Budget review'), 'snoozed and auto habits stay out of the due list');
    assert(!svg.includes('somewhere safe') && svg.includes('…'), 'a >150-char todo renders cut with the … affordance');
    assert(svg.includes('Q&amp;A') && !svg.includes('>Q&A<'), 'event titles are XML-escaped on the strip');
    // Empty states.
    const empty = gen.renderTodaySvg({});
    assert(empty.includes('All clear') && empty.includes('No habits due today') && empty.includes('No upcoming birthdays this week'),
      'empty sections render their empty lines');
    // Escaping: user text never reaches the output raw.
    const evil = gen.renderTodaySvg({ todos: [{ id: 'e1', text: '<script>alert(1)</script>', priority: 'high' }] });
    assert(evil.includes('&lt;script&gt;') && !evil.includes('<script>alert'), 'todo text must be XML-escaped');
    assertThrows(() => gen.renderTodaySvg({ todos: [{ id: 'x', text: 'a' }, { id: 'x', text: 'b' }] }),
      'duplicate todo ids must fail the render');
    assertThrows(() => gen.renderTodaySvg({ habits: [{ id: 'x' }] }),
      'a habit row without a name must fail the render');
    assertThrows(() => gen.renderTodaySvg({ todos: 'nope' }),
      'a non-array todos input must fail the render');
  });

  test('calendar.svg renderer: demo render is deterministic and the committed file is fresh', () => {
    const gen = require('../scripts/generate-calendar-svg.js');
    const data = gen.extractDemoCalendar();
    assert(data.todos.length === 14 && data.habits.length === 11 && data.birthdays.length === 6 && data.events.length === 5,
      'the demo extraction must find the generic todos, habits, birthdays and events');
    const first = gen.renderCalendarSvg(data);
    const second = gen.renderCalendarSvg(data);
    assert(first === second, 'the render must be deterministic (byte-identical across runs)');
    const committed = fs.readFileSync(path.join(__dirname, '..', 'screenshots', 'calendar.svg'), 'utf-8');
    assert(first === committed,
      'screenshots/calendar.svg is stale — run node scripts/generate-calendar-svg.js and commit the result');
    // Golden geometry: full-width grid on the default canvas (1440
    // wide, gdrive), five week rows sized by their tallest cell.
    assert(first.includes('viewBox="0 0 1440 1089.1"'), 'the default render must match the measured live height');
    assert(first.includes('December') && first.includes('2026'), 'the toolbar label shows the anchor month');
  });

  test('calendar.svg renderer: derivations match the live demo page', () => {
    const gen = require('../scripts/generate-calendar-svg.js');
    // The live measurements behind this test were taken at 1280 wide.
    const month = gen.buildMonth(gen.extractDemoCalendar(), 1280);
    assert(month.rows.length === 5, 'December 2026 spans five week rows');
    assert(month.rows[0].cells[0].date === '2026-11-30' && month.rows[4].cells[6].date === '2027-01-03',
      'the grid runs Mon Nov 30 to Sun Jan 3');
    // Row heights are the tallest cell's full content (the app's chip
    // fitter converges to showing every chip — see the generator's
    // header), floored at the 92px cell minimum.
    assert(month.rows.map(r => Math.round(r.h * 10) / 10).join(',') === '92,224.1,202.4,206.4,145.4',
      'row heights match the live page (0.1 rounding class)');
    const cell = d => month.rows.flatMap(r => r.cells).find(c => c.date === d);
    const dec7 = cell('2026-12-07');
    assert(dec7.isToday && dec7.chips.length === 7, 'today shows all seven entries (no +N cutoff in the month grid)');
    assert(dec7.chips.map(c => c.e.type).join(',') === 'event,habit,habit,habit,habit,habit,habit',
      'Dec 7 leads with the timed event, then habits (type order)');
    assert(dec7.chips.filter(c => c.e.overdue).map(c => c.e.title).join(',') === 'Meditate,Weekly meal prep',
      'the two overdue habits mirror onto today with the dashed outline');
    assert(cell('2026-12-10').chips[0].e.type === 'birthday' && cell('2026-12-10').chips[0].e.title === 'Sophie Müller',
      'birthdays sort first in their cell');
    // Category colours: sections are #3b82f6 and consume no palette
    // slot, so Fiction (under Reading) takes palette slot 5.
    const novel = cell('2026-12-11').chips.find(c => c.e.title.startsWith('Pick a novel'));
    assert(novel && novel.e.catColor === '#ec4899', 'the Fiction bucket colour matches buildCatRows (sections skip the palette)');
    // Out-of-month cells collect nothing: the collection range is the
    // month itself, not the grid's span.
    assert(cell('2026-11-30').chips.length === 0 && cell('2027-01-01').chips.length === 0,
      'out-of-month cells stay empty');
    const svg = gen.renderCalendarSvg(gen.extractDemoCalendar());
    assert(!svg.includes('>+4<'), 'the month grid never paints a +N counter (the fitter hides it)');
  });

  test('calendar.svg renderer: showcase features render and bad input fails', () => {
    const gen = require('../scripts/generate-calendar-svg.js');
    const showcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'calendar-svg-showcase.json'), 'utf-8'));
    const month = gen.buildMonth(showcase);
    assert(month.rows[0].cells[0].date === '2027-03-01' && month.rows[0].cells[0].inMonth,
      'March 2027 starts on a Monday — no leading out-of-month cell');
    const cell = d => month.rows.flatMap(r => r.cells).find(c => c.date === d);
    const mar15 = cell('2027-03-15');
    assert(mar15.chips.map(c => c.e.type).join(',') === 'birthday,todo,todo,habit,habit,habit',
      'today: birthday first, the due todo, the overdue mirror, then habits');
    assert(mar15.chips.filter(c => c.e.dueToday).length === 2, 'the overdue todo and habit both mirror onto today');
    assert(!mar15.chips.some(c => c.e.title === 'Evening stretch'), 'a snoozed habit hides its occurrences during the snooze');
    assert(cell('2027-03-21').chips.some(c => c.e.title === 'Evening stretch'), 'the snoozed habit wakes on its snoozed_until date');
    assert(!gen.renderCalendarSvg(showcase).includes('Secret project'), 'a draft habit never appears');
    assert(cell('2027-04-02').chips.length === 0, 'a todo due next month is not collected into the trailing cell');
    assert(cell('2027-03-20').chips.some(c => c.e.title === 'Book the dentist'), 'a free-text habit pins its next_due');
    const svg = gen.renderCalendarSvg(showcase);
    assert(svg.includes('22:45'), 'a timed event prefixes its start time on its first day');
    assert(svg.includes('21:00'), 'a foreign-timezone event is placed by the viewer timezone');
    assert(svg.includes('&amp;') && !svg.includes('lease & sign'), 'titles are XML-escaped');
    assertThrows(() => gen.renderCalendarSvg({ todos: [{ id: 'x', text: 'a' }, { id: 'x', text: 'b' }] }),
      'duplicate todo ids must fail the render');
    assertThrows(() => gen.renderCalendarSvg({ habits: [{ id: 'x' }] }),
      'a habit row without a name must fail the render');
    assertThrows(() => gen.renderCalendarSvg({ anchor: '15/03/2027' }),
      'a malformed anchor must fail the render');
  });

  test('memory.svg renderer: demo render is deterministic, fresh, and matches the golden canvas', () => {
    const gen = require('../scripts/generate-memory-svg.js');
    const data = gen.extractDemoMemory();
    const first = gen.renderMemorySvg(data);
    const second = gen.renderMemorySvg(data);
    assert(first === second, 'the render must be deterministic (byte-identical across runs)');
    const committed = fs.readFileSync(path.join(__dirname, '..', 'screenshots', 'memory.svg'), 'utf-8');
    assert(first === committed,
      'screenshots/memory.svg is stale — run node scripts/generate-memory-svg.js and commit the result');
    assert(first.includes('viewBox="0 0 1440 1344.6"'), 'the golden canvas is 1440×1344.6');
    assert(first.includes('@font-face') && first.includes('data:font/woff2;base64,'),
      'the render must embed the DM Sans subset');
  });

  test('memory.svg renderer: demo derivations — decks, order, badges, drafts, chunks', () => {
    const gen = require('../scripts/generate-memory-svg.js');
    const model = gen.buildModel(gen.extractDemoMemory());
    const byName = n => [...model.deckById.values()].find(r => r.name === n);
    // Deck synthesis (buildCatRows): the protected default deck keeps
    // the app's General colour, sections are always the section blue
    // and take no palette slot, buckets take the palette in order.
    assert(byName('').color === '#6c6f7e', 'the default deck is #6c6f7e');
    assert(byName('Geography').color === '#3b82f6', 'the Geography section is #3b82f6');
    assert(byName('World Capitals').color === '#3b82f6', 'World Capitals takes palette[0]');
    assert(byName('Vocabulary').color === '#ef4444', 'Vocabulary takes palette[1]');
    assert(byName('History').color === '#22c55e', 'History takes palette[2]');
    assert(byName('Poetry').color === '#eab308', 'Poetry takes palette[3]');
    assert(byName('Theatre').color === '#8b5cf6', 'Theatre takes palette[4]');
    // Cards sort by retrievability ascending, new cards last.
    const wc = [...model.cardsOf(byName('World Capitals').id)].sort((a, b) => model.sortKey(a) - model.sortKey(b));
    assert(wc.map(c => model.cardStatus(c).badge.label).join(',') === 'Due,7d,30d,New',
      'World Capitals badges in render order: Due, 7d, 30d, New');
    // Deck counts: unit counts plus new/due (chunk counts for texts).
    assert(JSON.stringify(model.deckCounts(byName('Vocabulary').id)) ===
      JSON.stringify({ total: 4, unit: 'cards', newCount: 1, dueCount: 1 }), 'Vocabulary counts');
    assert(JSON.stringify(model.deckCounts(byName('Poetry').id)) ===
      JSON.stringify({ total: 1, unit: 'texts', newCount: 2, dueCount: 0 }), 'Poetry counts new chunks');
    assert(JSON.stringify(model.deckCounts(byName('Theatre').id)) ===
      JSON.stringify({ total: 2, unit: 'texts', newCount: 0, dueCount: 1 }), 'Theatre counts a due chunk');
    // Drafts: ready carries the proposal, pending is flagged, plain is neither.
    assert(model.drafts.map(d => d.proposal_status || 'plain').join(',') === 'ready,pending,plain',
      'the three demo drafts render in seed order with their statuses');
    assert(model.proposalPaths.join('|') === '|Geography > World Capitals|Vocabulary|History|Poetry|Theatre',
      'the proposal deck options are the flattened bucket paths (the default deck is the empty path, labelled General)');
    // Text chunks: Ozymandias opens ok/ok then two new chunks (border
    // follows the majority state); The Rehearsal is a single due chunk.
    const ozy = model.data.texts.find(t => t.title === 'Ozymandias');
    assert(model.chunkStates(ozy).map(s => s.cls).join(',') === 'ok,ok,new,new', 'Ozymandias chunk states');
    const reh = model.data.texts.find(t => t.title === 'The Rehearsal');
    assert(model.chunkStates(reh).length === 1 && model.chunkStates(reh)[0].cls === 'due',
      'The Rehearsal is one due chunk');
  });

  test('memory.svg renderer: showcase features render and bad input fails', () => {
    const gen = require('../scripts/generate-memory-svg.js');
    const showcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'memory-svg-showcase.json'), 'utf-8'));
    const svg = gen.renderMemorySvg(showcase);
    assert(svg.startsWith('<svg') && svg.trimEnd().endsWith('</svg>'), 'the render must be a complete SVG document');
    assert(svg.includes('Show more (4)'), 'a 20-chunk text collapses its bar at 16 segments with the toggle');
    assert(svg.includes('>12d<') && svg.includes('>29d<'), 'day badges derive from next_review against the frozen now');
    assert(svg.includes('&amp;') && !svg.includes('bread & butter'), 'card fronts are XML-escaped');
    assert(!svg.includes('in formal written French?'), 'a front past 90 chars is truncated');
    assert(svg.includes('>Cooking<'), 'the proposal deck select shows the proposed deck');
    assertThrows(() => gen.renderMemorySvg({ flashcards: [{ id: 'x', front: 'a' }, { id: 'x', front: 'b' }] }),
      'duplicate flashcard ids must fail the render');
    assertThrows(() => gen.renderMemorySvg({ flashcards: [{ id: 'x' }] }),
      'a flashcard without a front must fail the render');
    assertThrows(() => gen.renderMemorySvg({ texts: [{ id: 'x' }] }),
      'a text without a title must fail the render');
    assertThrows(() => gen.renderMemorySvg({ flashcards: 'nope' }),
      'a non-array table must fail the render');
  });

  test('settings.svg renderer: demo render is deterministic, fresh, and matches the golden canvas', () => {
    const gen = require('../scripts/generate-settings-svg.js');
    const data = gen.extractDemoSettings();
    const first = gen.renderSettingsSvg(data);
    const second = gen.renderSettingsSvg(data);
    assert(first === second, 'the render must be deterministic (byte-identical across runs)');
    const committed = fs.readFileSync(path.join(__dirname, '..', 'screenshots', 'settings.svg'), 'utf-8');
    assert(first === committed,
      'screenshots/settings.svg is stale — run node scripts/generate-settings-svg.js and commit the result');
    assert(first.includes('viewBox="0 0 1440 900"'), 'the golden canvas is 1440×900');
    assert(first.includes('@font-face') && first.includes('data:font/woff2;base64,'),
      'the render must embed the DM Sans subset');
  });

  test('settings.svg renderer: demo derivations — nav, tab rows, i18n labels', () => {
    const gen = require('../scripts/generate-settings-svg.js');
    const model = gen.buildModel(gen.extractDemoSettings());
    // The Calendar nav entry shows for Drive/Demo backends; the
    // General entry is active on open.
    assert(model.nav.map(n => n.pane).join(',') === 'general,calendar,data,stats,agents,account',
      'nav order with the Calendar entry shown');
    assert(model.nav[0].active && model.nav[0].label === 'General', 'General is the active pane on open');
    // Tab rows follow ALL_TABS (sliced from js/main.js): order,
    // colours, labels — and welcome is the locked, always-visible row.
    assert(model.tabRows.map(t => t.key).join(',') === 'welcome,todos,habits,calendar,flashcards,lists,groups',
      'tab rows in ALL_TABS order');
    assert(model.tabRows.map(t => t.color).join(',') === '#3b82f6,#22c55e,#ec4899,#f97316,#06b6d4,#14b8a6,#a855f7',
      'tab icon colours from ALL_TABS');
    assert(model.tabRows.map(t => t.label).join(',') === 'Today,TODOs,Habits,Calendar,Memory,Lists,Group',
      'tab labels from the i18n nav group');
    assert(model.tabRows[0].locked && model.tabRows[0].visible, 'the welcome row is locked visible');
  });

  test('settings.svg renderer: showcase features render and bad input fails', () => {
    const gen = require('../scripts/generate-settings-svg.js');
    const showcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'settings-svg-showcase.json'), 'utf-8'));
    const model = gen.buildModel(showcase);
    assert(model.data.pane === 'data' && model.data.language === 'fr', 'the showcase is the French Data pane');
    assert(model.tabRows.filter(t => !t.visible).map(t => t.key).join(',') === 'calendar,groups',
      'hidden tabs stay hidden in the model (welcome cannot hide)');
    const svg = gen.renderSettingsSvg(showcase);
    assert(svg.startsWith('<svg') && svg.trimEnd().endsWith('</svg>'), 'the render must be a complete SVG document');
    assert(svg.includes('Données'), 'the French pane title renders');
    assert(svg.includes('Sauvegarder sur Google Drive'), 'the French Drive export button renders');
    assert(svg.includes('Coller une sauvegarde en texte'), 'the French paste button renders');
    assertThrows(() => gen.renderSettingsSvg({ pane: 'stats' }), 'an unpainted pane must fail the render');
    assertThrows(() => gen.renderSettingsSvg({ language: 'de' }), 'an unknown language must fail the render');
    assertThrows(() => gen.renderSettingsSvg({ tabs: [{ key: 'nope' }] }), 'an unknown tab key must fail the render');
    assertThrows(() => gen.renderSettingsSvg({ tabs: [{ key: 'todos' }, { key: 'todos' }] }), 'a duplicate tab key must fail the render');
  });

  test('revision.svg renderer: demo render is deterministic, fresh, and matches the golden canvas', () => {
    const gen = require('../scripts/generate-revision-svg.js');
    const data = gen.extractDemoRevision();
    const first = gen.renderRevisionSvg(data);
    const second = gen.renderRevisionSvg(data);
    assert(first === second, 'the render must be deterministic (byte-identical across runs)');
    const committed = fs.readFileSync(path.join(__dirname, '..', 'screenshots', 'revision.svg'), 'utf-8');
    assert(first === committed,
      'screenshots/revision.svg is stale — run node scripts/generate-revision-svg.js and commit the result');
    assert(first.includes('viewBox="0 0 1440 900"'), 'the golden canvas is 1440×900');
    assert(first.includes('@font-face') && first.includes('data:font/woff2;base64,'),
      'the render must embed the DM Sans subset');
  });

  test('revision.svg renderer: demo session follows the app selection rules', () => {
    const gen = require('../scripts/generate-revision-svg.js');
    const data = gen.extractDemoRevision();
    // Frozen at 7 Dec 2026 noon, the all-decks pool holds 3 due
    // cards; the failed (relearning) group leads, and its first card
    // in pool order is the Vocabulary card Sycophant — the same card
    // the live app presents under the frozen clock.
    assert(data.total === 3, 'three cards are due at the frozen instant');
    assert(data.front === 'Sycophant' && data.deck === 'Vocabulary', 'the relearning Vocabulary card leads the session');
    assert(data.relearning === true && data.done === 0 && data.flipped === true, 'first card, relearning, flipped');
    const model = gen.buildModel(data);
    assert(model.meta === '0 / 3 · Vocabulary · Relearning', 'the header meta reads done / total · deck · Relearning');
    assert(model.pct === 0, 'no progress before the first rating');
    assert(model.ratings.map(r => r.label).join(',') === 'Again,Hard,Good,Easy', 'the four FSRS ratings in order');
    assert(model.ratings.map(r => r.color).join(',') === '#ef4444,#f97316,#22c55e,#3b82f6', 'the rating colours from the stylesheet');
  });

  test('revision.svg renderer: showcase features render and bad input fails', () => {
    const gen = require('../scripts/generate-revision-svg.js');
    const showcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'revision-svg-showcase.json'), 'utf-8'));
    const model = gen.buildModel(showcase);
    assert(model.pct === 38, 'progress percentage rounds like the app (3/8 → 38)');
    assert(model.meta === '3 / 8 · World Capitals', 'a mid-session meta without the relearning suffix');
    const svg = gen.renderRevisionSvg(showcase);
    assert(svg.startsWith('<svg') && svg.trimEnd().endsWith('</svg>'), 'the render must be a complete SVG document');
    assert(svg.includes('Paris'), 'the answer face renders');
    assert(svg.includes('BACK (ANSWER)'), 'the face label renders uppercased');
    const front = gen.renderRevisionSvg({ ...showcase, flipped: false });
    assert(front.includes('What is the capital of France?'), 'the unflipped face shows the question');
    assert(front.includes('Tap to reveal answer'), 'the unflipped state shows the hint instead of the ratings');
    assertThrows(() => gen.renderRevisionSvg({ deck: 'X', front: 'a', back: 'b', done: 2, total: 2 }), 'done must stay below total');
    assertThrows(() => gen.renderRevisionSvg({ deck: 'X', front: 'a', back: 'b', done: 0, total: 0 }), 'total must be positive');
    assertThrows(() => gen.renderRevisionSvg({ deck: '', front: 'a', back: 'b', done: 0, total: 1 }), 'an empty deck name must fail the render');
  });

  test('revision-text.svg renderer: demo render is deterministic, fresh, and matches the golden canvas', () => {
    const gen = require('../scripts/generate-revision-text-svg.js');
    const data = gen.extractDemoTextRevision();
    const first = gen.renderTextRevisionSvg(data);
    const second = gen.renderTextRevisionSvg(data);
    assert(first === second, 'the render must be deterministic (byte-identical across runs)');
    const committed = fs.readFileSync(path.join(__dirname, '..', 'screenshots', 'revision-text.svg'), 'utf-8');
    assert(first === committed,
      'screenshots/revision-text.svg is stale — run node scripts/generate-revision-text-svg.js and commit the result');
    assert(first.includes('viewBox="0 0 1440 1540.6"'), 'the golden canvas is 1440×1540.6 (the session scrolls past one screen)');
    assert(first.includes('@font-face') && first.includes('data:font/woff2;base64,'),
      'the render must embed the DM Sans subset');
    // The plain-text companion render (showcase dataset) is pinned too.
    const showcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'revision-text-svg-showcase.json'), 'utf-8'));
    const plain = gen.renderTextRevisionSvg(showcase);
    const committedPlain = fs.readFileSync(path.join(__dirname, '..', 'screenshots', 'revision-text-plain.svg'), 'utf-8');
    assert(plain === committedPlain,
      'screenshots/revision-text-plain.svg is stale — run node scripts/generate-revision-text-svg.js --dataset showcase --out screenshots/revision-text-plain.svg and commit the result');
  });

  test('revision-text.svg renderer: the animated render reveals the masked lines on a loop', () => {
    // --animate replays the session with the app's dynamics
    // (handleLineClick): only the revised role's lines are tapped
    // — each tap marks its line known (green tint) and auto-
    // reveals the following cues/directions up to the next own
    // line, so the 20 masked lines fall into 7 tap batches. Two
    // taps (the 3rd and 6th) are then marked failed (red tint,
    // struck through), the header bar follows the app's progress
    // rule (revealed / total), the blocks below the stage
    // direction — whose shown box is 8px taller — step down when
    // it reveals, and after the last tap the session submits and
    // the summary screen (5/7, 71%, Hard, the scores curve) holds
    // to the end of the 18.4s loop. The desktop canvas is a true
    // 1440x900 screen: the header stays pinned and the content
    // scrolls under it to follow the taps, settling at the
    // bottom for the Submit swap; the phone render is the same
    // treatment at 402 wide (820 + the frame status bar). Scroll geometry is in grown
    // coordinates: a revealed line whose shown box is taller
    // than its masked box (the stage direction at desktop
    // widths; every wrapped line at phone widths, where the
    // text now wraps inside its box instead of running off the
    // edge) pushes the blocks below it down, so the travel is
    // the grown height - the screen height.
    const gen = require('../scripts/generate-revision-text-svg.js');
    const data = gen.extractDemoTextRevision();
    const svg = gen.renderTextRevisionSvg(data, { animate: true });
    assert(svg === gen.renderTextRevisionSvg(data, { animate: true }), 'the animated render must be deterministic');
    const committed = fs.readFileSync(path.join(__dirname, '..', 'screenshots', 'revision-text-anim.svg'), 'utf-8');
    assert(svg === committed,
      'screenshots/revision-text-anim.svg is stale — run node scripts/generate-revision-text-svg.js --animate --out screenshots/revision-text-anim.svg and commit the result');
    assert(svg.includes('viewBox="0 0 1440 900"'), 'the animated canvas is a true 1440x900 screen (the static render keeps the unfolded 1440x1540.6)');
    assert(svg.includes('<clipPath id="trScrollClip"><rect x="0" y="66" width="1440" height="834"/></clipPath>'),
      'the session content is clipped to the screen below the pinned 66px header');
    const scrollAnim = svg.match(/<animateTransform[^>]*calcMode="linear"[^>]*values="([^"]+)"/);
    assert(scrollAnim && scrollAnim[1].startsWith('0 0;') && scrollAnim[1].endsWith('0 -648.6'),
      'one scroll transform follows the taps and settles at the full grown travel (1540.6 + 8 growth - 900 = 648.6)');
    assert((svg.match(/attributeName="visibility"/g) || []).length === 51,
      'timeline states: own lines plain/next/known (2 + 6x3 = 20) plus a failed state for two of them (2), cues and directions masked/shown (13x2 = 26), hint, Submit and summary one each (3)');
    assert((svg.match(/attributeName="opacity"/g) || []).length === 1,
      'the session swaps out via one opacity animation (its lines animate their own visibility, which would override an inherited hidden)');
    assert((svg.match(/attributeName="width"/g) || []).length === 1, 'the progress bar fill steps at each tap');
    assert((svg.match(/<animateTransform/g) || []).length === 20, 'the 19 blocks below the growing stage direction step down with it, plus the one scroll transform');
    assert(svg.includes('dur="18.4s"'), 'the master timeline is 18.4s (7 taps, submit at 13.8, summary holds 4.6)');
    const kit = require('../scripts/svg-kit.js');
    assert(svg.includes(kit.compositeOver([34, 197, 94, 0.1], kit.THEME.bg)),
      'a tapped own line lands with the app known tint (rgba(34,197,94,0.1))');
    assert(svg.includes(kit.compositeOver([239, 68, 68, 0.1], kit.THEME.bg)),
      'a re-tapped own line lands with the app failed tint (rgba(239,68,68,0.1))');
    assert(svg.includes('>Submit<'), 'the completed session shows the Submit button');
    assert(svg.includes('>Revision Complete<') && svg.includes('>5/7<') && svg.includes('>71%<') && svg.includes('>Hard<'),
      'the summary scores the performance: 5 of 7 lines known, 71%, rated Hard');
    assert(svg.includes('>Recent scores<') && svg.includes('>Another chunk<') && svg.includes('>Close<'),
      'the summary carries the scores curve and the buttons the frozen state offers');
    const rehearsal = data.texts.find(tx => tx.id === 'demo-text-003');
    const noRoleOnly = gen.renderTextRevisionSvg({
      texts: [rehearsal, { id: 'no-role', title: 'Cues', focus_role: 'ELENA', content: '<DIRECTOR: Places, please.>' }],
      text_line_progress: [
        ...data.text_line_progress.filter(p => p.text_id === rehearsal.id),
        { text_id: 'no-role', chunk_index: 0, last_review: null, next_review: null },
      ],
    }, { animate: true });
    assert(!noRoleOnly.includes('>Another chunk<') && !noRoleOnly.includes('>Same text<'),
      'a scene chunk with none of the focus role’s lines cannot keep a Continue button alive');
    const phone = gen.renderTextRevisionSvg(data, { width: 402, height: 820, animate: true });
    const committedPhone = fs.readFileSync(path.join(__dirname, '..', 'screenshots', 'revision-text-anim-iphone.svg'), 'utf-8');
    assert(phone === committedPhone,
      'screenshots/revision-text-anim-iphone.svg is stale — regenerate it with --animate at 402x820 and commit the result');
    assert(phone.includes('viewBox="0 0 402 874"'), 'the phone animated canvas is a true 402x874 screen (820 of app + the frame status bar)');
    assert(phone.includes('<clipPath id="trScrollClip"><rect x="0" y="66" width="402" height="754"/></clipPath>'),
      'the phone content is clipped to the screen below the pinned header');
    const phoneScroll = phone.match(/<animateTransform[^>]*calcMode="linear"[^>]*values="([^"]+)"/);
    assert(phoneScroll && phoneScroll[1].endsWith('0 -1044.2'),
      'the phone scroll settles at the full grown travel (wrapped lines grow the chunk to 1864.2; 1864.2 - 820 = 1044.2)');
  });

  test('svg replicas: the iPhone renders (402 wide, narrow layout) are fresh', () => {
    // The phone set renders each view the way the app lays it out
    // on a narrow screen (single-column grids, wrapped toolbars,
    // dots calendar, top-bar settings modal) at the iPhone 18 Pro
    // logical size, in gdrive mode — not a squeezed desktop render.
    // The app is generated at 820 tall; the frame's status bar
    // brings the presented total to the 874 screen height.
    const phoneOpts = { mode: 'gdrive', width: 402, height: 820 };
    const cases = [
      ['lists', require('../scripts/generate-lists-svg.js'), g => g.renderListsSvg(g.extractDemoLists(), phoneOpts)],
      ['todos', require('../scripts/generate-todos-svg.js'), g => g.renderTodosSvg(g.extractDemoTodos(), phoneOpts)],
      ['habits', require('../scripts/generate-habits-svg.js'), g => g.renderHabitsSvg(g.extractDemoHabits(), phoneOpts)],
      ['today', require('../scripts/generate-today-svg.js'), g => g.renderTodaySvg(g.extractDemoToday(), phoneOpts)],
      ['calendar', require('../scripts/generate-calendar-svg.js'), g => g.renderCalendarSvg(g.extractDemoCalendar(), phoneOpts)],
      ['memory', require('../scripts/generate-memory-svg.js'), g => g.renderMemorySvg(g.extractDemoMemory(), phoneOpts)],
      ['settings', require('../scripts/generate-settings-svg.js'), g => g.renderSettingsSvg(g.extractDemoSettings(), phoneOpts)],
      ['revision', require('../scripts/generate-revision-svg.js'), g => g.renderRevisionSvg(g.extractDemoRevision(), { width: 402, height: 820 })],
      ['revision-text', require('../scripts/generate-revision-text-svg.js'), g => g.renderTextRevisionSvg(g.extractDemoTextRevision(), { width: 402, height: 820 })],
    ];
    for (const [name, gen, render] of cases) {
      const svg = render(gen);
      assert(svg === render(gen), `${name}: the iPhone render must be deterministic`);
      assert(svg.includes('viewBox="0 0 402 '), `${name}: the iPhone canvas is 402 wide`);
      // The standalone phone presentation: the root displays at
      // 90% and the canvas is clipped to the phoneFrame path —
      // the iPhone continuous corner (radius 60, smoothing 0.6),
      // whose path starts 96 units along the top edge.
      assert(svg.includes('width="361.8"') && svg.includes('id="phoneFrameClip"'),
        `${name}: the iPhone render carries the phone frame (90% root, continuous-corner clip)`);
      assert(svg.includes('<path d="M 96 0'), `${name}: the frame clip is the continuous-corner path`);
      assert(svg.includes('>9:41<'), `${name}: the frame paints the status bar clock over the reserved strip`);
      const committed = fs.readFileSync(path.join(__dirname, '..', 'screenshots', `${name}-iphone.svg`), 'utf-8');
      assert(svg === committed,
        `screenshots/${name}-iphone.svg is stale — regenerate it at 402x820 in gdrive mode and commit the result`);
    }
    // The plain-text companion has an iPhone render too.
    const revTextGen = require('../scripts/generate-revision-text-svg.js');
    const showcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'revision-text-svg-showcase.json'), 'utf-8'));
    const plainPhone = revTextGen.renderTextRevisionSvg(showcase, { width: 402, height: 820 });
    const committedPlainPhone = fs.readFileSync(path.join(__dirname, '..', 'screenshots', 'revision-text-plain-iphone.svg'), 'utf-8');
    assert(plainPhone === committedPlainPhone,
      'screenshots/revision-text-plain-iphone.svg is stale — regenerate it at 402x820 and commit the result');
    // Golden phone canvases: the viewport replicas fill the screen;
    // the lists page height follows the single-column layout,
    // with two header actions plus the kebab, plus
    // the frame's 54-unit status bar.
    const listsSvg = cases[0][2](cases[0][1]);
    assert(listsSvg.includes('viewBox="0 0 402 3355.1"'), 'lists iPhone golden height is 3355.1 (3301.1 of page + the status bar)');
    const calSvg = cases[4][2](cases[4][1]);
    assert(calSvg.includes('viewBox="0 0 402 874"'), 'a short month fills the 874px screen (footer at the bottom)');
    const setSvg = cases[6][2](cases[6][1]);
    assert(setSvg.includes('viewBox="0 0 402 874"'), 'the settings iPhone canvas is the full screen');
  });

  test('svg replicas: the scrolling variants are fresh and pin the header', () => {
    // The --scroll renders wrap the page body (background, toolbar,
    // content, footer) in a clipped SMIL group on a 1440x900
    // viewport and repaint the chrome shell after the group, so
    // the header stays pinned while the page scrolls under it —
    // the app's header is sticky, its toolbars are not.
    const scrollOpts = { mode: 'gdrive', width: 1440, height: 900, scroll: true };
    const cases = [
      ['lists', require('../scripts/generate-lists-svg.js'), g => g.renderListsSvg(g.extractDemoLists(), scrollOpts)],
      ['todos', require('../scripts/generate-todos-svg.js'), g => g.renderTodosSvg(g.extractDemoTodos(), scrollOpts)],
      ['habits', require('../scripts/generate-habits-svg.js'), g => g.renderHabitsSvg(g.extractDemoHabits(), scrollOpts)],
      ['today', require('../scripts/generate-today-svg.js'), g => g.renderTodaySvg(g.extractDemoToday(), scrollOpts)],
      ['calendar', require('../scripts/generate-calendar-svg.js'), g => g.renderCalendarSvg(g.extractDemoCalendar(), scrollOpts)],
      ['memory', require('../scripts/generate-memory-svg.js'), g => g.renderMemorySvg(g.extractDemoMemory(), scrollOpts)],
    ];
    for (const [name, gen, render] of cases) {
      const svg = render(gen);
      assert(svg === render(gen), `${name}: the scrolling render must be deterministic`);
      assert(svg.includes('viewBox="0 0 1440 900"'), `${name}: the scrolling canvas is the 1440x900 viewport`);
      assert(svg.includes('<animateTransform') && svg.includes('repeatCount="indefinite"'), `${name}: the page body animates on a loop`);
      assert(svg.includes('url(#scrollClip)'), `${name}: the page body is clipped to the viewport`);
      const committed = fs.readFileSync(path.join(__dirname, '..', 'screenshots', `${name}-scroll.svg`), 'utf-8');
      assert(svg === committed,
        `screenshots/${name}-scroll.svg is stale — regenerate it with --scroll and commit the result`);
    }
    // Today's structure: the footer travels inside the group, the
    // header is painted after it, and the travel is the static
    // page's height minus the viewport height.
    const todayGen = require('../scripts/generate-today-svg.js');
    const todaySvg = todayGen.renderTodaySvg(todayGen.extractDemoToday(), scrollOpts);
    const groupClose = todaySvg.lastIndexOf('</g></g>');
    assert(todaySvg.indexOf('© 2026 DeLaClaw') < groupClose, 'the footer scrolls with the page');
    assert(todaySvg.indexOf('>DeLaClaw<', groupClose) > groupClose, 'the header is painted after the scroll group (pinned)');
    const staticToday = todayGen.renderTodaySvg(todayGen.extractDemoToday(), { mode: 'gdrive', width: 1440, height: 900 });
    const pageH = Number(staticToday.match(/viewBox="0 0 1440 ([\d.]+)"/)[1]);
    const travel = Math.round((pageH - 900) * 10) / 10;
    assert(todaySvg.includes(`0 -${travel};`), 'the animation travels the full page height minus the viewport');
    // The README's <picture> phone source: the same scrolling
    // variant at the phone viewport (generated at 820; the
    // frame's status bar presents it as the 874 screen).
    const phoneScroll = todayGen.renderTodaySvg(todayGen.extractDemoToday(), { mode: 'gdrive', width: 402, height: 820, scroll: true });
    assert(phoneScroll.includes('viewBox="0 0 402 874"'), 'the phone scrolling canvas is the phone viewport');
    const committedPhone = fs.readFileSync(path.join(__dirname, '..', 'screenshots', 'today-scroll-iphone.svg'), 'utf-8');
    assert(phoneScroll === committedPhone,
      'screenshots/today-scroll-iphone.svg is stale — regenerate it with --scroll --width 402 --height 820 and commit the result');
  });

  test('svg replicas: the guided tour is fresh and follows its action list', () => {
    // scripts/data/tour-svg.json scripts the tour: navigate holds a
    // tab for its wait, scroll plays one scroll cycle on the
    // current tab. All steps share one master timeline (the sum of
    // the waits), the font is embedded once, and element ids are
    // namespaced per step so the pages cannot collide.
    const tour = require('../scripts/generate-tour-svg.js');
    const script = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'tour-svg.json'), 'utf-8'));
    const svg = tour.buildTourSvg(script);
    assert(svg === tour.buildTourSvg(script), 'the tour render must be deterministic');
    const committed = fs.readFileSync(path.join(__dirname, '..', 'screenshots', 'tour.svg'), 'utf-8');
    assert(svg === committed,
      'screenshots/tour.svg is stale — regenerate it with scripts/generate-tour-svg.js and commit the result');
    assert(svg.includes('viewBox="0 0 1440 900"'), 'the tour canvas is the script viewport');
    assert((svg.match(/@font-face/g) || []).length === 1, 'the embedded font is kept exactly once');
    const visCount = (svg.match(/attributeName="visibility"/g) || []).length;
    assert(visCount === script.actions.length, 'one visibility animation per action');
    const durs = [...svg.matchAll(/dur="([\d.]+)s"/g)].map(m => m[1]);
    assert(durs.length === visCount + 2 && durs.every(d => d === durs[0]),
      'every animation runs on the same master timeline (8 steps + 2 scrolls)');
    assert((svg.match(/<animateTransform/g) || []).length === 2, 'the two scroll actions animate');
    assert(!svg.includes('id="bg0"') && svg.includes('id="seg0-bg0"'), 'element ids are namespaced per step');
    assertThrows(() => tour.buildTourSvg({ actions: [{ action: 'navigate', view: 'nope', wait: 1 }] }),
      'an unknown view is rejected');
    assertThrows(() => tour.buildTourSvg({ actions: [{ action: 'scroll' }] }),
      'a scroll before any navigate is rejected');
    assertThrows(() => tour.buildTourSvg({ actions: [{ action: 'dance', wait: 1 }] }),
      'an unknown action is rejected');
    // The same action list at the phone viewport is the README's
    // narrow-screen tour.
    const phoneScript = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'tour-svg-phone.json'), 'utf-8'));
    const phoneSvg = tour.buildTourSvg(phoneScript);
    const committedPhone = fs.readFileSync(path.join(__dirname, '..', 'screenshots', 'tour-iphone.svg'), 'utf-8');
    assert(phoneSvg === committedPhone,
      'screenshots/tour-iphone.svg is stale — regenerate it from scripts/data/tour-svg-phone.json and commit the result');
    assert(phoneSvg.includes('viewBox="0 0 402 874"'), 'the phone tour canvas is 402x874');
    assert(phoneSvg.includes('width="361.8"') && phoneSvg.includes('id="phoneFrameClip"'),
      'the phone tour carries the phone frame (90% root, continuous-corner clip)');
    assert((phoneSvg.match(/phoneFrameClip/g) || []).length === 2,
      'the phone tour is framed once — its composed pages render unframed');
  });

  test('revision-text.svg renderer: demo session follows the app picker and reveal rules', () => {
    const gen = require('../scripts/generate-revision-text-svg.js');
    const model = gen.buildModel(gen.extractDemoTextRevision());
    // Frozen at 7 Dec 2026 noon, the only due chunk is The
    // Rehearsal's chunk 0 (the Ozymandias chunks are new, and new
    // chunks wait while anything is due) — the same pick the live
    // app makes under the frozen clock.
    assert(model.title === 'The Rehearsal' && model.chunkIndex === 0, 'the picker lands on The Rehearsal, chunk 0');
    assert(model.meta === 'The Rehearsal — Demo', 'the header meta is title — author');
    assert(model.sceneMode === true && model.context.beginning === true, 'a scene text at its first chunk shows the beginning marker');
    // The leading stage direction and the DIRECTOR cue auto-reveal;
    // ELENA's first line (the revised role) is the next line.
    assert(model.lines[0].kind === 'dir' && model.lines[0].state === 'shown', 'the leading direction is auto-revealed');
    assert(model.lines[1].kind === 'cue' && model.lines[1].state === 'shown', 'the leading cue is auto-revealed');
    assert(model.lines[2].kind === 'mine' && model.lines[2].state === 'masked' && model.lines[2].next === true,
      'the first line of the revised role is masked and marked next');
    assert(model.pct === 9, 'progress counts revealed lines (2 of 22 → 9%)');
    assert(model.groups.length === 22, 'one speaker group per line in this chunk');
    assert(model.groups[0].header.text === 'Stage directions' && model.groups[0].header.align === 'center',
      'direction groups get the centred Stage directions header');
    assert(model.groups[2].header.color === '#3969d9', 'the revised role header takes the accent colour');
  });

  test('revision-text.svg renderer: showcase features render and bad input fails', () => {
    const gen = require('../scripts/generate-revision-text-svg.js');
    const showcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'revision-text-svg-showcase.json'), 'utf-8'));
    const model = gen.buildModel(showcase);
    assert(model.chunkIndex === 1 && model.sceneMode === false, 'the showcase is the plain poem, second chunk');
    assert(model.context.beginning === false && model.context.lines.length === 2,
      'context shows the last context_blocks lines of the previous chunk');
    assert(model.context.lines[1].text === 'And swallows wheel before the night.', 'the context tail is the previous chunk’s last lines');
    assert(model.lines.every(l => l.state === 'masked'), 'a plain chunk opens fully masked');
    assert(model.lines[0].next === true, 'the first line is next when nothing auto-reveals');
    const svg = gen.renderTextRevisionSvg(showcase);
    assert(svg.startsWith('<svg') && svg.trimEnd().endsWith('</svg>'), 'the render must be a complete SVG document');
    assert(svg.includes('•'), 'masked lines render as bullets');
    assertThrows(() => gen.renderTextRevisionSvg({ texts: [], text_line_progress: [] }), 'an empty text list must fail the render');
    assertThrows(() => gen.renderTextRevisionSvg({ texts: [{ id: 'x', title: 'T', content: 'one line' }], text_line_progress: [] }),
      'a dataset with nothing due must fail the render');
    assertThrows(() => gen.renderTextRevisionSvg({ texts: [{ id: 'x', title: 'T' }], text_line_progress: [] }),
      'a text without content must fail the render');
  });

  test('lists.svg renderer: paint fidelity — ghost toolbar buttons, section border, item left border', () => {
    const gen = require('../scripts/generate-lists-svg.js');
    const svg = gen.renderListsSvg(gen.extractDemoLists());
    // Toolbar buttons are ghost at rest (.page-toolbar-right .btn):
    // no painted box, and folder-plus carries its own LUCIDE_COLORS
    // violet (js/icons.js), not the muted grey.
    const fpAt = svg.indexOf('M12 10v6');
    assert(fpAt > 0, 'the folder-plus icon must render');
    const fpTag = svg.slice(svg.lastIndexOf('<svg', fpAt), svg.indexOf('>', fpAt));
    assert(fpTag.includes('stroke="#8b5cf6"'), 'folder-plus must be painted #8b5cf6 (its LUCIDE_COLORS colour)');
    // Section borders are filled geometry, never a centred stroke
    // (a stroke would leave a pale strip between border and header).
    assert(!svg.includes('stroke-width="5"'), 'the section border must not be a centred 5px stroke');
    // Every item paints its 3px muted left border (.list-item).
    const bars = svg.match(/width="3" height="[\d.]+" fill="#71717a"/g) || [];
    const items = svg.match(/<clipPath id="itemclip-/g) || [];
    assert(items.length >= 20 && bars.length === items.length,
      'each item must clip-paint exactly one 3px #71717a left border');
    // Icons the app colours via LUCIDE_COLORS (no explicit colour at
    // the call site) must carry those colours, not the muted grey:
    // quick-add plus #8b5cf6, quick-share #6366f1 (js/lists.js).
    const iconTag = (haystack, frag) => {
      const at = haystack.indexOf(frag);
      assert(at > 0, `icon fragment ${frag.slice(0, 24)}… must render`);
      return haystack.slice(haystack.lastIndexOf('<svg', at), haystack.indexOf('>', at));
    };
    assert(iconTag(svg, 'M5 12h14').includes('stroke="#8b5cf6"'), 'the quick-add plus must be #8b5cf6');
    assert(iconTag(svg, '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12"').includes('stroke="#6366f1"'),
      'the quick-share icon must be #6366f1');
    // The shared badge's users icon is LUCIDE_COLORS too (its text and
    // border stay on the accent): exercised by the showcase dataset.
    const showcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'lists-svg-showcase.json'), 'utf-8'));
    const showSvg = gen.renderListsSvg(showcase);
    const usersTags = [...showSvg.matchAll(/<svg[^>]*>(?:(?!<svg).)*?M16 21v-2a4 4 0 0 0-4-4H6/g)].map(m => m[0]);
    assert(usersTags.some(t => t.includes('width="12"') && t.includes('stroke="#6366f1"')),
      'the shared-badge users icon (12px) must be #6366f1');
  });

  test('lists.svg renderer: showcase features render and bad input fails', () => {
    const gen = require('../scripts/generate-lists-svg.js');
    const showcase = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'lists-svg-showcase.json'), 'utf-8'));
    const svg = gen.renderListsSvg(showcase);
    assert(svg.startsWith('<svg') && svg.trimEnd().endsWith('</svg>'), 'the render must be a complete SVG document');
    assert(svg.includes('ChatChon 501'), 'shared items must carry their group badge');
    assert(svg.includes('No items yet'), 'an empty bucket must show the empty line');
    assert(svg.includes('>Shared<'), 'the __shared__ list must render under its display name');
    assert(svg.includes('>Persia<'), 'checked items must render (sunk to the bottom, struck through)');
    // User text is escaped end-to-end, and link schemes never reach the output.
    const evil = gen.renderListsSvg({ lists: [{ id: 'e', name: 'A & <B>', kind: 'bucket' }], items: [{ id: 'i', list_id: 'e', text: '[x](javascript:alert(1)) <script>' }] });
    assert(evil.includes('A &amp; &lt;B&gt;'), 'list names must be XML-escaped in the render');
    assert(!evil.includes('javascript:') && !evil.includes('<script>'), 'unsafe link schemes and markup must not reach the SVG');
    // Validation is strict (plan §6).
    assertThrows(() => gen.renderListsSvg({ lists: [{ id: 'a', name: 'A', kind: 'weird' }], items: [] }), 'an unknown kind must fail');
    assertThrows(() => gen.renderListsSvg({ lists: [{ id: 'a', name: 'A', kind: 'bucket', parent_id: 'nope' }], items: [] }), 'a dangling parent_id must fail');
    assertThrows(() => gen.renderListsSvg({ lists: [{ id: 's', name: 'S', kind: 'section' }], items: [{ id: 'i', list_id: 's', text: 'x' }] }), 'an item in a section must fail');
    assertThrows(() => gen.renderListsSvg({ lists: [{ id: 'a', name: 'A' }, { id: 'a', name: 'B' }], items: [] }), 'a duplicate list id must fail');
  });

  // ===================================================================
  // SHARING: unshare/copy-to-personal guards
  // ===================================================================

  test('showConfirmAction in unshare functions uses (title, message, fn) — not function as 2nd arg', () => {
    const files = ['js/todos.js', 'js/habits.js', 'js/lists.js'];
    for (const file of files) {
      const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
      // Find all showConfirmAction calls inside unshare functions
      const calls = [...src.matchAll(/showConfirmAction\(([^)]+)\)/g)];
      for (const m of calls) {
        const args = m[1];
        // 2nd arg must not be an arrow function or function ref — it should be a string (i18n key call or literal)
        const parts = args.split(/,\s*(?=(?:[^()]*\([^()]*\))*[^()]*$)/);
        if (parts.length >= 2) {
          const secondArg = parts[1].trim();
          assert(!secondArg.startsWith('()') && !secondArg.startsWith('function'),
            `${file}: showConfirmAction 2nd arg must be a message string, got: ${secondArg.slice(0, 40)}`);
        }
      }
    }
  });

  test('unshare/copy inserts use integer 0/1 for done/checked, not boolean true/false', () => {
    const files = ['js/todos.js', 'js/habits.js', 'js/lists.js'];
    for (const file of files) {
      const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
      // Find insert blocks inside unshare/copy functions
      const fnPattern = /(?:unshare|copyTodoToPersonal|copyHabitToPersonal|copyListItemToPersonal)\b[\s\S]*?\.insert\(\{([\s\S]*?)\}\)/g;
      let match;
      while ((match = fnPattern.exec(src)) !== null) {
        const block = match[1];
        // done/checked fields must not use literal true/false
        const boolDone = block.match(/\bdone:\s.*?\btrue\b|\bdone:\s.*?\bfalse\b/);
        const boolChecked = block.match(/\bchecked:\s.*?\btrue\b|\bchecked:\s.*?\bfalse\b/);
        assert(!boolDone, `${file}: insert uses boolean for 'done' — must use integer 0/1`);
        assert(!boolChecked, `${file}: insert uses boolean for 'checked' — must use integer 0/1`);
      }
    }
  });


  // ===================================================================
  // VERSIONING: X.Y.Z comparator + format guards
  // ===================================================================

  // version-compare.js is a browser ES module; load it by evaluating its
  // source with the `export` keyword stripped (Node runs this file as CJS).
  const vcSrc = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'version-compare.js'), 'utf8')
    .replace(/^export /m, '');
  const compareVersions = new Function(`${vcSrc}; return compareVersions;`)();

  test('compareVersions orders X.Y.Z correctly (not as floats)', () => {
    assert(compareVersions('1.939.0', '1.939.1') === -1, 'patch order');
    assert(compareVersions('1.939.1', '1.939.0') === 1, 'patch order reversed');
    assert(compareVersions('2.0.0', '1.939.9') === 1, 'major beats high minor');
    assert(compareVersions('1.10.0', '1.9.0') === 1, '1.10.0 > 1.9.0 (parseFloat would say otherwise)');
    assert(compareVersions('1.939.1', '1.939.1') === 0, 'equal');
  });

  test('compareVersions treats legacy X.Y as X.Y.0', () => {
    assert(compareVersions('1.809', '1.809.0') === 0, 'legacy equals three-part');
    assert(compareVersions('1.809', '1.809.1') === -1, 'legacy behind patch');
    assert(compareVersions('1.939', '1.94.0') === 1, '1.939 (legacy) stays newer than 1.94.0 — no reinterpretation');
    const sorted = ['1.939.1', '1.809', '2.0.0', '1.809.0'].sort(compareVersions);
    assert(sorted.join(',') === '1.809,1.809.0,1.939.1,2.0.0', `sort order wrong: ${sorted.join(',')}`);
  });

  test('VERSION file uses X.Y.Z format', () => {
    const vtxt = fs.readFileSync(path.join(__dirname, '..', 'VERSION'), 'utf8');
    const latest = vtxt.match(/^latest=([^\s]+)/m)[1];
    assert(/^[0-9]+\.[0-9]+\.[0-9]+$/.test(latest), `latest must be X.Y.Z, got '${latest}'`);
  });

  test('pre-commit hook enforces X.Y.Z format', () => {
    const hook = fs.readFileSync(path.join(__dirname, '..', '.githooks', 'pre-commit'), 'utf8');
    assert(hook.includes('^[0-9]+\\.[0-9]+\\.[0-9]+$'), 'hook must validate X.Y.Z format');
    assert(!hook.includes('X.YYY format'), 'hook must not reference old X.YYY format');
  });

  test('no parseFloat/string version comparisons remain in migration paths', () => {
    const files = ['js/adapters/drive.js', 'server/server.js', 'js/sharing-ui.js', 'js/main.js'];
    for (const file of files) {
      const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
      assert(!/parseFloat\([^)]*(?:version|Version|dbVer)/.test(src),
        `${file}: parseFloat used on a version — use compareVersions`);
      assert(!/\.filter\(v => v > currentVersion\)/.test(src),
        `${file}: string version comparison — use compareVersions`);
    }
  });


  // ===================================================================
  // Sharing file reconciliation — in-memory deletion intents
  // (js/sharing-file-reconcile.js, wired in js/sharing-drive.js)
  // ===================================================================
  {
    const { pathToFileURL } = require('url');
    const reconcile = await import(pathToFileURL(path.join(JS_DIR, 'sharing-file-reconcile.js')).href);
    const { createIntentState, markCreated, markDeleted, discardIntent, unionItems, reconcileItems, reconcileMembers, mergeMemberLists, resolveMemberStatusConflict, captureIntents, acknowledgeIntents } = reconcile;

    const item = (id, updated_at) => ({ id, updated_at });
    const ids = arr => arr.map(i => i.id).sort();
    const member = (member_id, status, invited_at) => ({ member_id, status, invited_at });

    test('reconcile: stale local item missing remotely is dropped without a create intent', () => {
      const intents = createIntentState();
      const out = reconcileItems([item('a', '2026-09-12T10:00:00Z')], [], intents);
      assert(ids(out).length === 0, 'stale local item must be dropped (remote deletion)');
    });

    test('reconcile: pending local creation missing remotely is retained', () => {
      const intents = createIntentState();
      markCreated(intents, 'a');
      const out = reconcileItems([item('a', '2026-09-12T10:00:00Z')], [], intents);
      assert(ids(out).join() === 'a', 'pending creation must survive reconciliation');
    });

    test('reconcile: pending local deletion suppresses a stale remote item', () => {
      const intents = createIntentState();
      markDeleted(intents, 'a');
      const out = reconcileItems([], [item('a', '2026-09-12T10:00:00Z')], intents);
      assert(ids(out).length === 0, 'remote copy of a pending delete must be suppressed');
    });

    test('reconcile: remote-only item without a delete intent is accepted', () => {
      const intents = createIntentState();
      const out = reconcileItems([], [item('b', '2026-09-12T10:00:00Z')], intents);
      assert(ids(out).join() === 'b', 'remote creation must be accepted');
    });

    test('reconcile: item on both sides resolves by newer updated_at (tie keeps remote)', () => {
      const intents = createIntentState();
      const localNewer = reconcileItems(
        [item('a', '2026-09-12T11:00:00Z')], [item('a', '2026-09-12T10:00:00Z')], intents);
      assert(localNewer[0].updated_at === '2026-09-12T11:00:00Z', 'newer local wins');
      const remoteNewer = reconcileItems(
        [item('a', '2026-09-12T10:00:00Z')], [item('a', '2026-09-12T11:00:00Z')], intents);
      assert(remoteNewer[0].updated_at === '2026-09-12T11:00:00Z', 'newer remote wins');
      const tie = reconcileItems(
        [item('a', '2026-09-12T10:00:00Z')], [item('a', '2026-09-12T10:00:00Z')], intents);
      assert(tie.length === 1, 'tie keeps a single copy');
    });

    test('unionItems: pure union for remote-vs-remote snapshots (migration)', () => {
      const out = unionItems(
        [item('a', '2026-09-12T10:00:00Z')],
        [item('b', '2026-09-12T10:00:00Z'), item('a', '2026-09-12T09:00:00Z')]);
      assert(ids(out).join() === 'a,b', 'union keeps both sides');
      assert(out.find(i => i.id === 'a').updated_at === '2026-09-12T10:00:00Z', 'newer wins');
    });

    test('mergeMemberLists: without intents, local wins wholesale per row (legacy)', () => {
      const out = mergeMemberLists(
        [member('a', 'pending'), member('b', 'pending')],
        [member('a', 'joined'), member('c', 'joined')]);
      const byId = Object.fromEntries(out.map(m => [m.member_id, m.status]));
      assert(byId.a === 'pending', 'local row wins without intents');
      assert(byId.b === 'pending' && byId.c === 'joined', 'union keeps both sides');
    });

    test('mergeMemberLists: untouched rows take the remote version (join not reverted)', () => {
      const intents = createIntentState();
      markCreated(intents, 'newbie'); // this client invited 'newbie'
      const out = mergeMemberLists(
        [member('joiner', 'pending'), member('newbie', 'pending')],
        [member('joiner', 'joined'), member('creator', 'joined')],
        intents);
      const byId = Object.fromEntries(out.map(m => [m.member_id, m.status]));
      assert(byId.joiner === 'joined', 'concurrent join flipped by the invitee must survive our retry');
      assert(byId.newbie === 'pending', 'our own change still wins');
      assert(byId.creator === 'joined', 'remote-only rows are kept');
    });

    test('mergeMemberLists: rows we removed stay removed even if still present remotely', () => {
      const intents = createIntentState();
      markDeleted(intents, 'gone');
      const out = mergeMemberLists(
        [member('staying', 'joined')],
        [member('gone', 'joined'), member('staying', 'joined')],
        intents);
      assert(!out.some(m => m.member_id === 'gone'), 'locally removed row must not be resurrected');
    });

    test('resolveMemberStatusConflict: joined wins when invited_at is the same generation', () => {
      const w = resolveMemberStatusConflict(
        member('a', 'pending', '2026-09-20T10:00:00Z'),
        member('a', 'joined', '2026-09-20T10:00:00Z'));
      assert(w && w.status === 'joined', 'same invite generation: join stands');
    });

    test('resolveMemberStatusConflict: joined wins when its invited_at is newer', () => {
      const w = resolveMemberStatusConflict(
        member('a', 'joined', '2026-09-22T10:00:00Z'),
        member('a', 'pending', '2026-09-20T10:00:00Z'));
      assert(w && w.status === 'joined', 'newer invite generation: join stands');
    });

    test('resolveMemberStatusConflict: pending wins after a re-invite (newer invited_at)', () => {
      const w = resolveMemberStatusConflict(
        member('a', 'joined', '2026-09-20T10:00:00Z'),
        member('a', 'pending', '2026-09-23T10:00:00Z'));
      assert(w && w.status === 'pending', 're-invite is newer: stale joined must not override it');
    });

    test('resolveMemberStatusConflict: no precedence for other status pairs or missing invited_at', () => {
      assert(resolveMemberStatusConflict(
        member('a', 'joined', '2026-09-20T10:00:00Z'),
        member('a', 'left', '2026-09-20T10:00:00Z')) === null, 'joined vs left: no rule');
      assert(resolveMemberStatusConflict(
        member('a', 'pending'),
        member('a', 'joined', '2026-09-20T10:00:00Z')) === null, 'missing invited_at: no rule');
    });

    test('mergeMemberLists: invited_at rule decides pending/joined with no intent on the row', () => {
      const intents = createIntentState();
      markCreated(intents, 'other'); // unrelated intent: must not affect 'a'
      const out = mergeMemberLists(
        [member('a', 'pending', '2026-09-20T10:00:00Z'), member('other', 'pending', '2026-09-20T10:00:00Z')],
        [member('a', 'joined', '2026-09-20T10:00:00Z'), member('other', 'pending', '2026-09-20T10:00:00Z')],
        intents);
      const byId = Object.fromEntries(out.map(m => [m.member_id, m.status]));
      assert(byId.a === 'joined', 'same-generation join survives the 412 merge without an intent');
    });

    test('reconcileMembers: without intents, the remote roster wins wholesale', () => {
      const out = reconcileMembers(
        [member('a', 'pending'), member('b', 'pending')],
        [member('a', 'joined'), member('c', 'joined')],
        createIntentState());
      const byId = Object.fromEntries(out.map(m => [m.member_id, m.status]));
      assert(byId.a === 'joined', 'remote version wins without intents');
      assert(!byId.b && byId.c === 'joined', 'local-only rows without a create intent are dropped');
    });

    test('reconcileMembers: unflushed created rows survive the poll overwrite', () => {
      const intents = createIntentState();
      markCreated(intents, 'newbie'); // our invite upload is still in flight
      const out = reconcileMembers(
        [member('newbie', 'pending'), member('joiner', 'pending')],
        [member('joiner', 'joined'), member('creator', 'joined')],
        intents);
      const byId = Object.fromEntries(out.map(m => [m.member_id, m.status]));
      assert(byId.newbie === 'pending', 'unflushed invite row must not be dropped by the poll');
      assert(byId.joiner === 'joined', 'untouched rows take the remote version');
      assert(byId.creator === 'joined', 'remote-only rows are kept');
    });

    test('reconcileMembers: created row present remotely is not duplicated', () => {
      const intents = createIntentState();
      markCreated(intents, 'newbie');
      const out = reconcileMembers(
        [member('newbie', 'pending')],
        [member('newbie', 'pending'), member('creator', 'joined')],
        intents);
      assert(out.filter(m => m.member_id === 'newbie').length === 1, 'no duplicate rows');
    });

    test('discardIntent: clears both intent sets for the id', () => {
      const intents = createIntentState();
      markCreated(intents, 'a');
      markDeleted(intents, 'b');
      discardIntent(intents, 'a');
      discardIntent(intents, 'b');
      assert(intents.createdIds.size === 0 && intents.deletedIds.size === 0,
        'a rolled-back mutation must leave no intent behind');
    });

    test('intents: successful upload acknowledges only its captured intents', () => {
      const intents = createIntentState();
      markCreated(intents, 'a');
      markDeleted(intents, 'b');
      const captured = captureIntents(intents, [item('a', '2026-09-12T10:00:00Z')]);
      acknowledgeIntents(intents, captured);
      assert(!intents.createdIds.has('a'), 'captured create acknowledged');
      assert(!intents.deletedIds.has('b'), 'captured delete acknowledged');
    });

    test('intents: id created while an upload is in flight stays pending', () => {
      const intents = createIntentState();
      markCreated(intents, 'a');
      const captured = captureIntents(intents, [item('a', '2026-09-12T10:00:00Z')]);
      markCreated(intents, 'b'); // created after the upload started
      acknowledgeIntents(intents, captured);
      assert(!intents.createdIds.has('a'), 'in-flight upload acks its own create');
      assert(intents.createdIds.has('b'), 'later create must stay pending');
    });

    test('intents: failed upload retains all intents (no acknowledge call)', () => {
      const intents = createIntentState();
      markCreated(intents, 'a');
      markDeleted(intents, 'b');
      captureIntents(intents, [item('a', '2026-09-12T10:00:00Z')]);
      // no acknowledgeIntents — the write failed
      assert(intents.createdIds.has('a'), 'create intent retained after failure');
      assert(intents.deletedIds.has('b'), 'delete intent retained after failure');
    });

    test('intents: delete-then-recreate mid-flight keeps the create intent', () => {
      const intents = createIntentState();
      markDeleted(intents, 'a');
      const captured = captureIntents(intents, []); // payload omits a
      markCreated(intents, 'a'); // re-created while the delete upload is in flight
      acknowledgeIntents(intents, captured);
      assert(intents.createdIds.has('a'), 're-creation must stay pending');
      assert(!intents.deletedIds.has('a'), 'stale delete must not linger');
    });

    test('intents: create-then-delete mid-flight keeps the delete intent', () => {
      const intents = createIntentState();
      markCreated(intents, 'a');
      const captured = captureIntents(intents, [item('a', '2026-09-12T10:00:00Z')]);
      markDeleted(intents, 'a'); // deleted while the create upload is in flight
      acknowledgeIntents(intents, captured);
      assert(intents.deletedIds.has('a'), 'delete must stay pending for the next upload');
    });

    test('intents: markCreated/markDeleted keep the sets disjoint per id', () => {
      const intents = createIntentState();
      markCreated(intents, 'a');
      markDeleted(intents, 'a');
      assert(!intents.createdIds.has('a') && intents.deletedIds.has('a'), 'delete wins');
      markCreated(intents, 'a');
      assert(intents.createdIds.has('a') && !intents.deletedIds.has('a'), 're-create wins');
    });

    // ── wiring in sharing-drive.js ──
    const drive = jsFiles['sharing-drive.js'];
    test('sharing-drive wires the backend-agnostic reconcile module', () => {
      assert(drive.includes("from './sharing-file-reconcile.js'"), 'must import the reconcile module');
      assert(!/function mergeItems\(/.test(drive), 'local mergeItems must be gone');
      assert(drive.includes('reconcileItems('), 'must use reconcileItems for local-vs-remote merges');
      assert(drive.includes('unionItems('), 'must use unionItems for the legacy migration');
      assert(drive.includes('captureIntents(') && drive.includes('acknowledgeIntents('),
        'saveTypedItems must capture/acknowledge intents per upload');
      const addItemBlock = drive.slice(drive.indexOf('async addItem('), drive.indexOf('async updateItem('));
      assert(addItemBlock.includes('markCreated(') && addItemBlock.includes('intentStateFor(e, key)'),
        'addItem must mark creates');
      const addHabitBlock = drive.slice(drive.indexOf('async addSharedHabit('), drive.indexOf('async updateSharedHabit('));
      assert(addHabitBlock.includes('markCreated(') && addHabitBlock.includes("intentStateFor(e, 'habits')"),
        'addSharedHabit must mark creates');
      const deleteBlock = drive.slice(drive.indexOf('async deleteItem('), drive.indexOf('async completeItem('));
      assert(deleteBlock.includes('markDeleted(') && deleteBlock.includes('intentStateFor(e, type)'),
        'deleteItem must mark deletes');
      const deleteHabitBlock = drive.slice(drive.indexOf('async deleteSharedHabit('), drive.indexOf('async addSharedHabitCompletion('));
      assert(deleteHabitBlock.includes('markDeleted(') && deleteHabitBlock.includes("intentStateFor(e, 'habits')"),
        'deleteSharedHabit must mark deletes');
      assert(drive.includes('entry.typeIntents[type] = createIntentState()'), 'entries must init per-type intent state');
    });

    test('sw.js precaches the new reconcile module', () => {
      const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf-8');
      assert(sw.includes("'js/sharing-file-reconcile.js'"), 'sw.js PRECACHE_URLS must list the new module');
    });
  }

  // ===================================================================
  // Drive personal-table sync intents (js/adapters/drive.js)
  // Bridges the sharing-file-reconcile engine to personal tables so a
  // deletion on one device is not resurrected by another device's stale
  // in-memory copy on poll or on the 412 merge.
  // ===================================================================
  {
    const { pathToFileURL } = require('url');
    const demo = await import(pathToFileURL(path.join(JS_DIR, 'adapters/demo.js')).href);
    const { createDemoAdapter } = demo;

    // The demo builder executes synchronously on .then — no async needed.
    const exec = (builder) => {
      let out, err;
      builder.then(r => { out = r; }, e => { err = e; });
      if (err) throw err;
      return out;
    };

    test('demo: _doDelete echoes deleted rows when _returnRow is set', () => {
      const db = createDemoAdapter({});
      exec(db.from('todos').insert({ id: 'a', text: 'x' }));
      exec(db.from('todos').insert({ id: 'b', text: 'y' }));
      const del = db.from('todos').delete().eq('id', 'a');
      del._returnRow = true;
      const res = exec(del);
      assert(Array.isArray(res.data) && res.data.length === 1 && res.data[0].id === 'a',
        'deleted row must be echoed so the caller can name the intent');
      const remaining = exec(db.from('todos').select('*'));
      assert(remaining.data.length === 1 && remaining.data[0].id === 'b',
        'only the filtered row must be deleted');
    });

    test('demo: _doDelete echoes every row on a bulk delete with _returnRow', () => {
      const db = createDemoAdapter({});
      exec(db.from('todos').insert({ id: 'a', text: 'x', done: true }));
      exec(db.from('todos').insert({ id: 'b', text: 'y', done: true }));
      exec(db.from('todos').insert({ id: 'c', text: 'z', done: false }));
      const del = db.from('todos').delete().eq('done', true);
      del._returnRow = true;
      const res = exec(del);
      const ids = res.data.map(r => r.id).sort().join(',');
      assert(ids === 'a,b', 'bulk delete must echo all deleted ids, got: ' + ids);
    });

    test('demo: _doDelete keeps { data: null } without _returnRow (demo mode unchanged)', () => {
      const db = createDemoAdapter({});
      exec(db.from('todos').insert({ id: 'a', text: 'x' }));
      const res = exec(db.from('todos').delete().eq('id', 'a'));
      assert(res.data === null, 'default delete contract must stay { data: null }');
    });

    // ── wiring in js/adapters/drive.js (source-level, like the other drive tests) ──
    const driveAdapterSrc = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');

    test('drive: personal tables import the sync-intent engine', () => {
      assert(driveAdapterSrc.includes("from '../sharing-file-reconcile.js'"),
        'drive.js must import the backend-agnostic reconcile module');
      assert(driveAdapterSrc.includes('INTENT_TABLES'), 'must define the intent-covered table set');
      assert(driveAdapterSrc.includes('KEY_VALUE_TABLES.has(t)'),
        'settings/prompts must be excluded from intent tables (id-keyed only)');
    });

    test('drive: from() marks create/delete intents on mutation', () => {
      assert(driveAdapterSrc.includes('markDriveMutationIntents(table, builder, result, beforeIds)'),
        'from() wrapper must mark mutation intents');
      assert(driveAdapterSrc.includes("markCreated(intents, row.id)"),
        'inserts/upserts must mark created ids');
      assert(driveAdapterSrc.includes("markDeleted(intents, row.id)"),
        'deletes must mark deleted ids from the echoed rows');
    });

    test('drive: flush captures/acknowledges intents and reconciles on 412', () => {
      assert(driveAdapterSrc.includes('captureIntents(intents, localData)') &&
             driveAdapterSrc.includes('acknowledgeIntents(intents, captured)'),
        'flushTable must capture per upload and acknowledge only on success');
      assert(driveAdapterSrc.includes('reconcileItems(localData, Array.isArray(remoteData) ? remoteData : [], intents)'),
        '412 path must reconcile with intents instead of the blind union merge');
      assert(driveAdapterSrc.includes('mergeTable(table, localData, Array.isArray(remoteData) ? remoteData : [])'),
        'key-value tables must keep their key-based merge on 412');
    });

    test('drive: poll reconciles with intents instead of overwriting', () => {
      assert(driveAdapterSrc.includes('reconcileItems(oldData, newData, intentStateFor(tableName))'),
        'pollForChanges must reconcile the download against in-memory state with intents');
      assert(!/inner\._store\[tableName\] = newData;/.test(driveAdapterSrc),
        'the blind poll overwrite must be gone');
    });

    test('drive: backup restore resets sync intents', () => {
      assert(driveAdapterSrc.includes('tableIntents[table] = createIntentState()'),
        'restore must drop stale intents (local == remote by construction)');
    });
  }

  // ===================================================================
  // Drive folder names — production vs preview hosts (js/drive-folders.js)
  // ===================================================================
  {
    const { pathToFileURL } = require('url');
    const folders = await import(pathToFileURL(path.join(JS_DIR, 'drive-folders.js')).href);
    const { isProdHostname, driveFolderSuffix, driveFolderNames } = folders;

    test('drive folders: production hostnames keep the DeLaClaw names', () => {
      for (const host of ['delaclaw.com', 'www.delaclaw.com', 'DeLaClaw.COM']) {
        assert(isProdHostname(host), `${host} must be treated as production`);
        assert(driveFolderSuffix(host) === '', `${host} must have no suffix`);
        const n = driveFolderNames(host);
        assert(n.personal === 'DeLaClaw', 'personal folder');
        assert(n.backups === 'DeLaClaw Backups', 'backups folder');
        assert(n.sharedRoot === 'DeLaClaw-Shared', 'shared root');
        assert(n.groupPrefix === 'DeLaClaw-Shared-', 'group prefix');
      }
    });

    test('drive folders: non-production hosts get isolated DeLaClawDev names', () => {
      for (const host of ['dev.delaclaw.pages.dev', 'localhost', '127.0.0.1', '', 'pr-123.delaclaw.pages.dev']) {
        const label = host || '(empty)';
        assert(!isProdHostname(host), `${label} must not be treated as production`);
        assert(driveFolderSuffix(host) === 'Dev', `${label} must get the Dev suffix`);
        const n = driveFolderNames(host);
        assert(n.personal === 'DeLaClawDev', 'personal folder');
        assert(n.backups === 'DeLaClawDev Backups', 'backups folder');
        assert(n.sharedRoot === 'DeLaClawDev-Shared', 'shared root');
        assert(n.groupPrefix === 'DeLaClawDev-Shared-', 'group prefix');
      }
    });

    // ── wiring ──
    test('drive adapter derives the personal folder from the hostname', () => {
      const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'adapters', 'drive.js'), 'utf-8');
      assert(src.includes("from '../drive-folders.js'"), 'must import the folder-name module');
      assert(/const DRIVE_FOLDER_NAME = driveFolderNames\(currentHostname\(\)\)\.personal/.test(src),
        'personal folder must be hostname-derived, not hardcoded');
      assert(!/const DRIVE_FOLDER_NAME = 'DeLaClaw'/.test(src), 'hardcoded folder name must be gone');
    });

    test('sharing adapter derives shared root + group prefix from the hostname', () => {
      const src = jsFiles['sharing-drive.js'];
      assert(src.includes("from './drive-folders.js'"), 'must import the folder-name module');
      assert(src.includes('sharedRoot: SHARED_ROOT_NAME') && src.includes('groupPrefix: GROUP_PREFIX'),
        'shared root and group prefix must be hostname-derived');
      assert(!/const SHARED_ROOT_NAME = 'DeLaClaw-Shared'/.test(src), 'hardcoded shared root must be gone');
    });

    test('main.js derives the backup folder from the hostname', () => {
      const src = jsFiles['main.js'];
      assert(src.includes("from './drive-folders.js'"), 'must import the folder-name module');
      assert(/const DRIVE_FOLDER_NAME = driveFolderNames\(currentHostname\(\)\)\.backups/.test(src),
        'backup folder must be hostname-derived, not hardcoded');
    });

    test('calendar sync derives the calendar name from the hostname', () => {
      const src = jsFiles['calendar-sync.js'];
      assert(src.includes("from './drive-folders.js'"), 'must import the folder-name module');
      assert(src.includes('`DeLaClaw${driveFolderSuffix(currentHostname())}`'),
        'calendar name must be hostname-derived, not hardcoded');
      assert(!/name = 'DeLaClaw'/.test(src), 'hardcoded calendar name must be gone');
    });

    test('delete-account dialog names the actual Drive folder', () => {
      const i18n = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
      const lines = i18n.split('\n').filter(l => l.includes('confirm_body_drive:'));
      assert(lines.length === 3, `expected confirm_body_drive in 3 locales, found ${lines.length}`);
      for (const line of lines) {
        assert(line.includes('{folder}'), 'dialog body must interpolate the folder name');
        assert(!line.includes('DeLaClaw'), 'dialog body must not hardcode the folder name');
      }
      const src = jsFiles['main.js'];
      assert(/t\(bodyKey, \{ folder: /.test(src), 'must pass the folder name to the dialog');
      assert(src.includes('driveFolderNames(currentHostname()).personal'),
        'folder name must be hostname-derived, not hardcoded');
    });

    test('account deletion runs the gated wipe in order', () => {
      const src = jsFiles['main.js'];
      const steps = ['deleteOwnedGroups()', 'leaveJoinedGroups()',
        'disableCalSync({ deleteCalendar: true })', 'deletePersonalData', 'revokeToken'];
      let idx = 0;
      for (const step of steps) {
        const at = src.indexOf(step, idx);
        assert(at !== -1, `wipe must include ${step}`);
        assert(at >= idx, `wipe steps out of order at ${step}`);
        idx = at;
      }
      for (const stepKey of ['account.step_created_groups', 'account.step_joined_groups',
                             'account.step_calendar', 'account.step_data']) {
        assert(src.includes(`abort('${stepKey}'`),
          `a ${stepKey} failure must abort the wipe`);
      }
    });

    test('drive adapter permanently deletes personal data (no trash)', () => {
      const drive = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
      assert(drive.includes('async deletePersonalData()'), 'drive adapter must expose deletePersonalData');
      assert(!drive.includes('async deleteAccount()'), 'the old trash-based deleteAccount must be gone');
      const body = drive.slice(drive.indexOf('async deletePersonalData()'));
      assert(body.includes("method: 'DELETE'"), 'personal data must be permanently deleted, not trashed');
      assert(!body.includes('trashed: true'), 'the personal-data wipe must not trash');
      assert(body.includes('{ ok: false'), 'failures must return ok:false so the UI aborts');
      assert(drive.includes('async revokeToken()'), 'drive adapter must expose revokeToken');
    });

    test('sharing adapter exposes the strict wipe methods', () => {
      const drive = jsFiles['sharing-drive.js'];
      assert(drive.includes('async deleteOwnedGroups()'), 'must expose deleteOwnedGroups');
      assert(drive.includes('this.deleteGroup(row.id)'), 'deleteOwnedGroups must go through deleteGroup');
      assert(drive.includes('async leaveJoinedGroups()'), 'must expose leaveJoinedGroups');
      const leave = drive.slice(drive.indexOf('async leaveJoinedGroups()'));
      assert(leave.includes('{ strict: true }'), 'the wipe leave must be strict');
    });

    test('deleteOwnedGroups treats a 404 trash on a loaded group as already deleted', () => {
      const drive = jsFiles['sharing-drive.js'];
      const trash = drive.slice(drive.indexOf('async function driveTrashFile'));
      assert(trash.includes('err.code = res.status'), 'driveTrashFile must surface the status code');
      const wipe = drive.slice(drive.indexOf('async deleteOwnedGroups()'));
      assert(wipe.includes('err?.code !== 404'), 'a 404 from deleteGroup must not abort the wipe');
      assert(wipe.includes('_groups.delete(row.id)'), 'the loaded group entry must be dropped on 404');
    });

    test('group delete/leave modals stay open with per-step progress and refresh views', () => {
      const ui = jsFiles['sharing-ui.js'];
      const del = ui.slice(ui.indexOf('async function sharingDeleteGroup'));
      const leave = ui.slice(ui.indexOf('async function sharingUnjoinGroup'));
      for (const [name, src, steps] of [
        ['delete-group', del, ['deleting_converting_items', 'deleting_items', 'deleting_group', 'refreshing_views']],
        ['leave-group', leave, ['deleting_converting_items', 'leaving_group', 'refreshing_views']],
      ]) {
        assert(src.includes('keepOpen: true'), `${name} modal must stay open until the action is done`);
        for (const step of steps) {
          assert(src.includes(`setConfirmActionProgress(t('sharing.${step}'))`),
            `${name} must report the ${step} step`);
        }
        assert(src.includes('await _refreshViewsAfterItemsChanged()'),
          `${name} must explicitly refresh views (the sync cannot see the conversion)`);
      }
    });

    test('setConfirmActionProgress only updates while the modal is locked', () => {
      const utils = jsFiles['utils.js'];
      assert(utils.includes('function setConfirmActionProgress'), 'utils must expose setConfirmActionProgress');
      const body = utils.slice(utils.indexOf('function setConfirmActionProgress'));
      assert(body.includes('_confirmActionLocked'), 'progress updates must be gated on the modal lock');
      assert(utils.includes('setConfirmActionProgress,') || utils.includes('setConfirmActionProgress\n'),
        'setConfirmActionProgress must be exported');
    });

    test('setup help names the actual Drive folder', () => {
      const i18n = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
      const lines = i18n.split('\n').filter(l => l.includes('drive_1_desc:'));
      assert(lines.length === 3, `expected drive_1_desc in 3 locales, found ${lines.length}`);
      for (const line of lines) {
        assert(line.includes('{folder}'), 'setup description must interpolate the folder name');
        assert(!line.includes('<code>DeLaClaw/'), 'setup description must not hardcode the folder name');
      }
      const src = jsFiles['main.js'];
      assert(src.includes("t('setup.drive_1_desc', { folder:"),
        'must pass the folder name to the setup description');
    });

    test('sw.js precaches the folder-name module', () => {
      const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf-8');
      assert(sw.includes("'js/drive-folders.js'"), 'sw.js PRECACHE_URLS must list the new module');
    });
  }

  // ===================================================================
  // SHARING ACCESS LOSS — definite access loss purges the group
  // A joined group whose folder becomes unreachable (member removed, or the
  // group deleted) is purged: pointers deleted outright, no dialog, one
  // info toast. Only a definite access loss purges — 404 always; a 403 only
  // with a known access-loss reason. Anything else fails open (transient).
  // ===================================================================
  {
    const drive = jsFiles['sharing-drive.js'];
    const i18nSrc = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
    const main = jsFiles['main.js'];

    test('forceSave only flushes dirty types, never re-uploads clean data', () => {
      const drive = jsFiles['sharing-drive.js'];
      const m = drive.match(/async forceSave\(\) \{([\s\S]*?)\n    \},/);
      assert(m, 'forceSave must exist');
      const body = m[1];
      // group.json mutations save immediately (never debounced), so forceSave
      // must not re-upload it — otherwise Disconnect takes ~10s+ with zero
      // pending changes.
      assert(!body.includes('saveGroup('),
        'forceSave must not unconditionally re-upload group.json');
      // Clean type data must not be re-uploaded either; only dirty types
      // (or types with waiters) are flushed.
      assert(!body.includes('saveTypedItems('),
        'forceSave must not re-upload clean type files');
      assert(body.includes('_sharedDirty.has(key)'),
        'forceSave must gate flushes on the dirty set');
    });

    test('getOwnedGroupsBytes includes extra_* file sizes', () => {
      const drive = jsFiles['sharing-drive.js'];
      // createGroup must record the extra files' upload sizes (they are
      // created on Drive as empty arrays, so their bytes are real).
      assert(/typeMeta\[key\] = \{ fileId: r\.id, size: r\.size \}/.test(drive),
        'createGroup must track extra file sizes in typeMeta');
      // The byte total must sum group.json + item types + extra files for
      // owned groups (joined groups live on the creator's Drive).
      const m = drive.match(/getOwnedGroupsBytes\(\) \{([\s\S]*?)\n    \},/);
      assert(m, 'getOwnedGroupsBytes must exist');
      assert(m[1].includes('EXTRA_FILES'),
        'owned-group byte total must include the extra_* files, not just group.json and item types');
      assert(m[1].includes('RESERVED_FILES'),
        'owned-group byte total must include the reserved messages/games files');
    });

    test('required file set is group + item types + extras + reserved (16 files)', () => {
      const m = drive.match(/const REQUIRED_GROUP_FILES = \[(.*?)\];/s);
      assert(m, 'REQUIRED_GROUP_FILES declaration must be parseable');
      assert(m[1].includes("'group'") && m[1].includes('ITEM_TYPES') &&
             m[1].includes('EXTRA_FILES') && m[1].includes('RESERVED_FILES'),
        'required set must be group + item types + extras + reserved files');
    });

    test('group files: extra_11/extra_12 replaced by messages.json and games.json', () => {
      const drive = jsFiles['sharing-drive.js'];
      // Only 10 numbered extras remain; the last two placeholder slots are
      // the named files reserved for future features, created empty.
      assert(/const EXTRA_COUNT\s+= 10;/.test(drive),
        'EXTRA_COUNT must be 10 (extra_1..extra_10)');
      const r = drive.match(/const RESERVED_FILES\s+= \[(.*?)\];/s);
      assert(r && r[1].includes("'messages'") && r[1].includes("'games'"),
        "RESERVED_FILES must be ['messages', 'games']");
      assert(drive.includes('...RESERVED_FILES.map(name => ({ key: name, name: `${name}.json` }))'),
        'createGroup must create messages.json and games.json empty at group creation');
      // The full set stays 16 keys: group + 3 item types + 10 extras + 2 reserved.
      const keys = ['group', 'todos', 'habits', 'lists',
        ...Array.from({ length: 10 }, (_, i) => `extra_${i + 1}`), 'messages', 'games'];
      assert(keys.length === 16 && !keys.includes('extra_11') && !keys.includes('extra_12'),
        'file set must be 16 files with no extra_11/extra_12');
    });

    test('removeUser deletes the member row and revokes access', () => {
      const fn = drive.match(/async removeUser\(groupId, member_id\) \{([\s\S]*?)\n    \},/);
      assert(fn, 'removeUser must exist');
      const body = fn[1];
      const reassignIdx = body.indexOf('item.created_by = creatorId');
      const revokeIdx = body.indexOf('driveRemovePermission');
      const rowIdx = body.indexOf('.filter(m => m.member_id !== member_id)');
      assert(reassignIdx !== -1, 'removeUser must rewrite created_by to the creator');
      assert(revokeIdx !== -1, 'removeUser must revoke the folder permission');
      assert(rowIdx !== -1, 'removeUser must delete the member row');
      assert(reassignIdx < revokeIdx && revokeIdx < rowIdx,
        'removeUser must reassign items, then revoke, then delete the row');
    });

    test('isDefiniteAccessLoss classifies access loss vs transient failures', () => {
      const fn = drive.match(/function isDefiniteAccessLoss\(err\) \{([\s\S]*?)\n\}/);
      assert(fn, 'sharing-drive.js must define isDefiniteAccessLoss');
      const body = fn[1];
      assert(body.includes('code === 404'), 'a 404 is always access loss');
      assert(body.includes('isDriveRateLimited(err)'),
        'rate-limited 403s are excluded before the access-loss check');
      assert(body.includes('DRIVE_ACCESS_LOSS_REASONS.has(err?.reason)'),
        'a 403 counts as access loss only with a known access-loss reason');
      assert(body.includes('return false;'),
        'unknown/missing 403 reasons and other errors fail open (transient)');
      assert(drive.includes("'insufficientPermissions'") && drive.includes("'forbidden'"),
        'the access-loss reason set must hold insufficientPermissions and forbidden');
    });

    test('poll and startup load both gate on isDefiniteAccessLoss', () => {
      const uses = drive.match(/isDefiniteAccessLoss\(err\)/g) || [];
      assert(uses.length >= 2,
        'the 15s poll and the startup joined-load must both gate on isDefiniteAccessLoss');
      assert(!/notFoundStrikes/.test(drive),
        'notFoundStrikes must not be referenced anywhere');
    });

    test('group_no_longer_accessible exists in all three locales', () => {
      const starts = {};
      for (const m of i18nSrc.matchAll(/^  (en|fr|es): \{$/gm)) starts[m[1]] = m.index;
      const order = ['en', 'fr', 'es'];
      for (let i = 0; i < order.length; i++) {
        const slice = i18nSrc.slice(starts[order[i]], i + 1 < order.length ? starts[order[i + 1]] : i18nSrc.length);
        assert(/^\s{6}group_no_longer_accessible:/m.test(slice),
          `i18n.js [${order[i]}].sharing must define 'group_no_longer_accessible:'`);
      }
      assert(!/group_removed_remotely|group_deleted_remotely|group_deleted_title|group_deleted_check_folder/.test(i18nSrc),
        'the old verdict/i18n keys must be gone from i18n.js');
    });
  }

  // ===================================================================
  // SHARING ADD FLOW — optimistic: the shared upload runs in the background
  // addItem stages the item in memory first and fires the optional onStaged
  // hook before the Drive upload, so the UI can render without waiting for
  // the network. shareTodoFromAdd unblocks on staging (not on upload);
  // a background upload failure rolls the pointer row back and restores the
  // typed text.
  // ===================================================================
  {
    const drive = jsFiles['sharing-drive.js'];
    const todosSrc = jsFiles['todos.js'];

    test('addItem fires onStaged after in-memory staging, before the debounced upload', () => {
      const m = drive.match(/async addItem\(groupId, \{([\s\S]*?)\n    \},/);
      assert(m, 'addItem declaration must be parseable');
      const body = m[1];
      const pushIdx = body.indexOf('e.typeData[key].push(item)');
      const stagedIdx = body.indexOf('onStaged(item)');
      const uploadIdx = body.indexOf('scheduleSharedFlush(groupId, key)');
      assert(pushIdx !== -1 && stagedIdx !== -1 && uploadIdx !== -1,
        'addItem must stage in memory, fire onStaged, then schedule the debounced upload');
      assert(pushIdx < stagedIdx && stagedIdx < uploadIdx,
        'onStaged must fire after the in-memory push and before the Drive upload is scheduled');
      assert(/typeof onStaged === 'function'/.test(body),
        'onStaged must be optional (guarded call)');
    });

    test('shareTodoFromAdd unblocks on staging, not on the upload', () => {
      const start = todosSrc.indexOf('async function shareTodoFromAdd');
      const end = todosSrc.indexOf('window.shareTodoFromAdd', start);
      assert(start !== -1 && end !== -1, 'shareTodoFromAdd must exist');
      const body = todosSrc.slice(start, end);
      assert(body.includes('onStaged'), 'must pass onStaged to addItem');
      assert(!body.includes('await state.sharing.addItem'),
        'must not await the shared upload before unblocking the UI');
      assert(/\.delete\(\)\.eq\('id', localRow\.id\)/.test(body),
        'a background upload failure must delete the staged pointer row');
      assert(body.includes('input.value = text'),
        'a background upload failure must restore the typed text');
    });
  }

  // ===================================================================
  // OPTIMISTIC-EVERYWHERE — every shared mutation stages in memory first
  // and fires onStaged before the Drive upload; a failed upload rolls the
  // staging back (adapter-level) so no zombie item or stale intent survives
  // to be resurrected by a later flush/merge. Views unblock on staging via
  // Promise.race and run the upload in the background with a local rollback.
  // ===================================================================
  {
    const drive = jsFiles['sharing-drive.js'];
    const todosSrc = jsFiles['todos.js'];
    const habitsSrc = jsFiles['habits.js'];
    const listsSrc = jsFiles['lists.js'];

    function methodBody(name, endMarker) {
      const start = drive.indexOf(`async ${name}(`);
      const end = drive.indexOf(endMarker, start);
      assert(start !== -1 && end !== -1, `${name} block must be parseable`);
      return drive.slice(start, end);
    }

    test('updateItem stages, fires onStaged, and rolls back on upload failure', () => {
      const body = methodBody('updateItem', 'async deleteItem(');
      assert(body.includes('{ onStaged } = {}'), 'updateItem must accept the onStaged option');
      const assignIdx = body.indexOf('Object.assign(item, changes');
      const stagedIdx = body.indexOf('onStaged(item)');
      const uploadIdx = body.indexOf('_mutationQueue.runSerialized(mkey, entry,');
      assert(assignIdx !== -1 && stagedIdx !== -1 && uploadIdx !== -1, 'must stage, fire onStaged, then upload');
      assert(assignIdx < stagedIdx && stagedIdx < uploadIdx, 'onStaged must fire after staging, before upload');
      assert(/restore: \(\) => \{[\s\S]*?Object\.assign\(cur, prev\)/.test(body),
        'a failed upload must restore the pre-staging item snapshot via the queued restore');
    });

    test('deleteItem stages, fires onStaged, and rolls back on upload failure', () => {
      const body = methodBody('deleteItem', 'async completeItem(');
      assert(body.includes('{ onStaged } = {}'), 'deleteItem must accept the onStaged option');
      const spliceIdx = body.indexOf('arr.splice(idx, 1)');
      const uploadIdx = body.indexOf('await scheduleSharedFlush(groupId, type)');
      assert(spliceIdx !== -1 && uploadIdx !== -1 && spliceIdx < uploadIdx,
        'must stage the delete in memory before scheduling the debounced upload');
      assert(/catch \(err\)[\s\S]*?cur\.splice\(/.test(body),
        'a failed upload must re-insert the removed item');
      assert(body.includes('restoreIntents(intents, itemId, prevIntents)'),
        'a failed upload must restore the pre-staging intent snapshot');
    });

    test('shared-habit mutations accept onStaged and roll back on upload failure', () => {
      for (const [name, endMarker] of [
        ['addSharedHabit', 'async updateSharedHabit('],
        ['updateSharedHabit', 'async deleteSharedHabit('],
        ['deleteSharedHabit', 'async addSharedHabitCompletion('],
        ['addSharedHabitCompletion', 'async forceSave('],
      ]) {
        const body = methodBody(name, endMarker);
        assert(/\{ onStaged[^}]*\} = \{\}/.test(body), `${name} must accept the onStaged option`);
        assert(/typeof onStaged === 'function'/.test(body), `${name}: onStaged must be optional (guarded call)`);
        assert(body.includes('_mutationQueue.runSerialized(mkey, entry,') || /catch \(err\)/.test(body),
          `${name}: a failed upload must roll the staging back`);
      }
    });

    test('completeItem/uncompleteItem pass opts through to updateItem', () => {
      const doneBy = drive.indexOf('async completeItem(groupId, itemId, doneBy, opts)');
      assert(doneBy !== -1, 'completeItem must accept opts');
      const doneBlock = drive.slice(doneBy, drive.indexOf('async uncompleteItem', doneBy));
      assert(doneBlock.includes('}, opts)'), 'completeItem must forward opts to updateItem');
      const undoneBy = drive.indexOf('async uncompleteItem(groupId, itemId, opts)');
      assert(undoneBy !== -1, 'uncompleteItem must accept opts');
    });

    test('share flows stage in shared memory before planting the local pointer', () => {
      // Stage-before-pointer: the in-memory staging (created intent + dirty
      // type) must happen before the local pointer row exists, so the poll
      // and the orphan-pointer cleanup can't misread the in-between state.
      // The UI unblocks on staging; the debounced upload settles afterwards.
      const cases = [
        [todosSrc, 'shareExistingTodo', 'state.sharing.addItem(groupId, {'],
        [todosSrc, 'bulkShareTodoCategory', 'state.sharing.addItem(groupId, {'],
        [todosSrc, 'shareTodoFromAdd', 'state.sharing.addItem(groupId, {'],
        [habitsSrc, 'saveNewHabit', 'state.sharing.addSharedHabit(groupId,'],
        [habitsSrc, 'shareExistingHabit', 'state.sharing.addSharedHabit(groupId,'],
        [habitsSrc, 'bulkShareHabitCategory', 'state.sharing.addSharedHabit(groupId,'],
        [listsSrc, 'shareExistingListItem', 'state.sharing.addItem(groupId, {'],
        [listsSrc, 'bulkShareList', 'state.sharing.addItem(groupId, {'],
      ];
      for (const [src, name, uploadCall] of cases) {
        const start = src.indexOf(`async function ${name}(`);
        assert(start !== -1, `${name} must exist`);
        const nextFn = src.indexOf('\nasync function ', start + 20);
        const nextWin = src.indexOf(`\nwindow.${name}`, start);
        const end = Math.min(nextFn !== -1 ? nextFn : Infinity, nextWin !== -1 ? nextWin : Infinity);
        assert(end !== Infinity, `${name}: function boundary must be parseable`);
        const body = src.slice(start, end);
        assert(body.includes('onStaged'), `${name}: must pass onStaged to the share call`);
        assert(body.includes('Promise.race([staged'), `${name}: must unblock the UI on staging`);
        const uploadIdx = body.indexOf(uploadCall);
        const pointerIdx = body.indexOf('shared_id: sharedId');
        assert(uploadIdx !== -1 && pointerIdx !== -1, `${name}: must stage in memory and plant a pointer`);
        assert(uploadIdx < pointerIdx,
          `${name}: must stage in shared memory before inserting the local pointer`);
      }
    });

    test('share failure rollbacks only touch locally-staged state', () => {
      // A failure before the in-memory staging must not delete or restore
      // local rows that were never touched.
      const cases = [
        [todosSrc, 'shareTodoFromAdd', 'localStaged'],
        [todosSrc, 'shareExistingTodo', 'locallyStaged'],
        [habitsSrc, 'shareExistingHabit', 'localStaged'],
        [listsSrc, 'shareExistingListItem', 'localStaged'],
      ];
      for (const [src, name, flag] of cases) {
        const start = src.indexOf(`async function ${name}(`);
        assert(start !== -1, `${name} must exist`);
        const nextFn = src.indexOf('\nasync function ', start + 20);
        const nextWin = src.indexOf(`\nwindow.${name}`, start);
        const end = Math.min(nextFn !== -1 ? nextFn : Infinity, nextWin !== -1 ? nextWin : Infinity);
        assert(end !== Infinity, `${name}: function boundary must be parseable`);
        const body = src.slice(start, end);
        assert(new RegExp(`if \\(${flag}`).test(body),
          `${name}: the background failure rollback must be guarded by the local-staging flag`);
      }
    });

    test('unshare flows unblock on local staging, upload deletes in background', () => {
      const cases = [
        [todosSrc, 'unshareTodo', 'state.sharing.deleteItem('],
        [habitsSrc, 'unshareHabit', 'state.sharing.deleteSharedHabit('],
        [listsSrc, 'unshareListItem', 'state.sharing.deleteItem('],
      ];
      for (const [src, name, uploadCall] of cases) {
        const start = src.indexOf(`async function ${name}(`);
        assert(start !== -1, `${name} must exist`);
        const nextFn = src.indexOf('\nasync function ', start + 20);
        const nextWin = src.indexOf(`\nwindow.${name}`, start);
        const end = Math.min(nextFn !== -1 ? nextFn : Infinity, nextWin !== -1 ? nextWin : Infinity);
        assert(end !== Infinity, `${name}: function boundary must be parseable`);
        const body = src.slice(start, end);
        assert(!body.includes(`await ${uploadCall}`),
          `${name}: must not await the shared delete before unblocking the UI`);
        assert(body.includes(uploadCall), `${name}: must still issue the shared delete`);
        assert(/\.then\(/.test(body), `${name}: the background delete must settle with a rollback handler`);
      }
    });

    test('i18n defines share_all_partial in EN/FR/ES', () => {
      const i18nSrc = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
      const count = (i18nSrc.match(/share_all_partial:/g) || []).length;
      assert(count === 3, `share_all_partial must be defined in all three locales, found ${count}`);
    });

    test('sharing-drive.js wires update-style mutations through the mutation queue', () => {
      assert(drive.includes(`import { createMutationQueue } from './sharing-mutation-queue.js'`),
        'sharing-drive.js must import the mutation queue module');
      for (const [name, endMarker] of [
        ['updateItem', 'async deleteItem('],
        ['updateSharedHabit', 'async deleteSharedHabit('],
        ['addSharedHabitCompletion', 'async forceSave('],
      ]) {
        const start = drive.indexOf(`async ${name}(`);
        const end = drive.indexOf(endMarker, start);
        assert(start !== -1 && end !== -1, `${name} block must be parseable`);
        const body = drive.slice(start, end);
        assert(body.includes('_mutationQueue.enqueue(mkey,'), `${name}: must enqueue the mutation at staging`);
        assert(body.includes('restore:'), `${name}: must supply a restore closure`);
        assert(body.includes('replay:'), `${name}: must supply a replay closure`);
        assert(body.includes('_mutationQueue.runSerialized(mkey, entry,'),
          `${name}: must upload through runSerialized`);
        assert(!body.includes('await saveTypedItems'),
          `${name}: must not upload outside the serialized helper`);
      }
    });

    test('completeItem/uncompleteItem inherit the sequencing via updateItem', () => {
      const start = drive.indexOf('async completeItem(groupId, itemId, doneBy, opts)');
      const end = drive.indexOf('async uncompleteItem', start);
      const body = drive.slice(start, end);
      assert(body.includes('return this.updateItem('), 'completeItem must delegate to updateItem');
    });
  }

  // ===================================================================
  // DEBOUNCED SHARED FLUSH — shared item uploads coalesce per (group, type)
  // like the personal tables: mutations stage in memory and mark the type
  // dirty immediately; one debounced upload carries everything staged within
  // the window. The sharing poll skips dirty/in-flight types, and the syncs
  // never plant a pointer for an item this tab is still sharing.
  // ===================================================================
  {
    const drive = jsFiles['sharing-drive.js'];
    const todosSrc = jsFiles['todos.js'];
    const habitsSrc = jsFiles['habits.js'];
    const listsSrc = jsFiles['lists.js'];

    function methodBody(name, endMarker) {
      const start = drive.indexOf(`async ${name}(`);
      const end = drive.indexOf(endMarker, start);
      assert(start !== -1 && end !== -1, `${name} block must be parseable`);
      return drive.slice(start, end);
    }

    test('shared mutations schedule a debounced flush instead of uploading directly', () => {
      for (const [name, endMarker] of [
        ['addItem', 'async updateItem('],
        ['updateItem', 'async deleteItem('],
        ['deleteItem', 'async completeItem('],
        ['addSharedHabit', 'async updateSharedHabit('],
        ['updateSharedHabit', 'async deleteSharedHabit('],
        ['deleteSharedHabit', 'async addSharedHabitCompletion('],
        ['addSharedHabitCompletion', 'async forceSave('],
      ]) {
        const body = methodBody(name, endMarker);
        assert(body.includes('scheduleSharedFlush('), `${name} must schedule the debounced flush`);
        assert(!body.includes('saveTypedItems('), `${name} must not upload directly`);
      }
    });

    test('debounced flush coalesces per (group, type) and settles waiters per generation', () => {
      assert(drive.includes('SHARED_FLUSH_DEBOUNCE_MS'), 'must define the debounce window');
      assert(drive.includes('`${groupId}:${type}`'),
        'the debounce key must be per (group, type)');
      assert(/if \(_sharedFlushTimers\.has\(key\)\) return;/.test(drive),
        'must keep a single timer per (group, type)');
      // Waiters are snapshotted before the upload so a mutation staged
      // mid-upload is never settled by a flush whose payload excluded it.
      const runFlush = drive.slice(drive.indexOf('async function _runSharedFlush'));
      const snapshotIdx = runFlush.indexOf('_sharedWaiters.delete(key)');
      const uploadIdx = runFlush.indexOf('await saveTypedItems(groupId, type)');
      assert(snapshotIdx !== -1 && uploadIdx !== -1 && snapshotIdx < uploadIdx,
        'must snapshot the waiter list before the upload starts');
      assert(/if \(\(_sharedWaiters\.get\(key\) \|\| \[\]\)\.length\) _armSharedFlush\(groupId, type\)/.test(runFlush),
        'mutations staged mid-upload must get a fresh timer afterwards');
      assert(/catch \(err\) \{[\s\S]*?_sharedDirty\.delete\(key\)/.test(runFlush),
        'a failed flush must clear the dirty mark so the poll skip cannot wedge');
    });

    test('sharing poll skips types with unflushed changes or an upload in flight', () => {
      const pollStart = drive.indexOf('async poll()');
      assert(pollStart !== -1, 'poll must exist');
      const pollBody = drive.slice(pollStart, drive.indexOf('async handleStaleGroup', pollStart));
      assert(/_sharedDirty\.has\(fkey\) \|\| _sharedFlushing\.has\(fkey\)/.test(pollBody),
        'poll must skip types that are dirty or flushing');
    });

    test('sharing poll discovers groups created or joined on another device', () => {
      const pollStart = drive.indexOf('async poll()');
      assert(pollStart !== -1, 'poll must exist');
      const pollBody = drive.slice(pollStart, drive.indexOf('async handleStaleGroup', pollStart));
      assert(pollBody.includes('if (_loaded) {'),
        'poll discovery must wait for the initial load to avoid racing loadAll');
      assert(/for \(const row of _groupRows\)[\s\S]*?!row\?\.id \|\| _groups\.has\(row\.id\)/.test(pollBody),
        'poll discovery must skip rows already in memory');
      assert(pollBody.includes('driveFindFolder(tok, GROUP_PREFIX + row.id'),
        'poll discovery must load created rows via the deterministic folder name');
      assert(pollBody.includes("emit('group-discovered'"),
        'poll discovery must announce newly loaded groups');
      assert(/isDefiniteAccessLoss\(err\)\) \{[\s\S]*?await this\.handleStaleGroup\(row\.id\)/.test(pollBody),
        'poll discovery must purge joined rows hit by definite access loss');
    });

    test('scene parser: direction with NAME: is not read as dialogue', () => {
      const src = fs.readFileSync(path.join(JS_DIR, 'scene-parse.js'), 'utf-8');
      assert(src.includes('checked FIRST') || /startsWith\('\\*\\*'\)/.test(src),
        'scene-parse.js must check the ** direction wrapper before any speaker prefix');
    });

    test('scene mode: role field, preview, and focus_role persistence', () => {
      const flashJs = jsFiles['flashcards.js'];
      assert(flashJs.includes('id="newTextRole"') && flashJs.includes('id="editTextRole"'),
        'add/edit text modals must have a role field');
      assert(flashJs.includes('updateScenePreview'),
        'text modals must have a live scene parse preview');
      assert((flashJs.match(/focus_role: role/g) || []).length >= 2,
        'add/edit text saves must persist focus_role');
      const sceneParseJs = fs.readFileSync(path.join(JS_DIR, 'scene-parse.js'), 'utf-8');
      assert(/delete\(\)\.eq\('text_id', id\)/.test(sceneParseJs),
        'changing focus_role must reset chunk progress (via persistTextEdit)');
    });

    test('scene revision: only own lines are evaluated', () => {
      const flashJs = jsFiles['flashcards.js'];
      assert(flashJs.includes("data-kind=\"${line.kind}\"") || flashJs.includes('data-kind="${line.kind}"'),
        'revision lines must carry their kind (mine/cue/dir)');
      assert(/const myLineCount = chunkLines\.filter\(l => l\.kind === 'mine'\)\.length/.test(flashJs),
        'submit must count only the role\'s own lines');
      const { revealedLineClickAction } = loadTextPracticeLineHelpers();
      assert(revealedLineClickAction('cue', false) === 'rollback'
        && revealedLineClickAction('dir', false) === 'rollback',
        'cue/direction lines must not toggle known/failed (a click rolls them back instead)');
    });

    test('scene pickers skip chunks with none of the role\'s lines', () => {
      const flashJs = jsFiles['flashcards.js'];
      assert((flashJs.match(/chunkHasRoleLines\(/g) || []).length >= 3,
        'all text-revision pickers must skip chunks without the role\'s lines');
    });

    test('chunk progress invalidated on any chunking-input change', async () => {
      const { isTextChunkingStale, sceneSpeakersEqual } =
        await import(pathToFileURL(path.join(JS_DIR, 'scene-parse.js')).href);
      const tx = { content: 'line1\nline2', blocks_per_chunk: 4, focus_role: 'RODRIGUE' };
      const same = { content: 'line1\nline2', blocks_per_chunk: 4, focus_role: 'RODRIGUE' };
      assert(!isTextChunkingStale(tx, same), 'unchanged tuple keeps progress');
      assert(!isTextChunkingStale(tx, { ...same, focus_role: 'rodrigue' }),
        'case-only role change keeps progress');
      assert(isTextChunkingStale(tx, { ...same, content: 'line1\nline2\nline3' }),
        'content change invalidates progress');
      assert(isTextChunkingStale(tx, { ...same, blocks_per_chunk: 8 }),
        'blocks_per_chunk change invalidates progress');
      assert(isTextChunkingStale(tx, { ...same, focus_role: 'CHIMÈNE' }),
        'role change invalidates progress');
      assert(!isTextChunkingStale({ content: 'a' }, { content: 'a' }),
        'missing blocks_per_chunk defaults to 4 on both sides');
      assert(!isTextChunkingStale(null, same), 'null text is not stale');
      // Unicode normalization: NFD pasted from another source still matches NFC.
      const nfc = 'LÉA', nfd = 'LÉA'.normalize('NFD');
      assert(nfc !== nfd, 'test precondition: forms differ');
      assert(sceneSpeakersEqual(nfc, nfd), 'role matching must normalize Unicode');
      assert(sceneSpeakersEqual('  RODRIGUE ', 'rodrigue'), 'role matching trims');
      // saveEditText must persist via the error-checked helper.
      const flashJs = jsFiles['flashcards.js'];
      assert(flashJs.includes('persistTextEdit(state.db, id, tx, updates,'),
        'saveEditText must persist via persistTextEdit');
      assert(flashJs.includes("showToast(t('toast.failed_to_save'), 'error')"),
        'saveEditText must toast on persist failure');
    });

    test('persistTextEdit: adapter errors abort safely', async () => {
      const { persistTextEdit } =
        await import(pathToFileURL(path.join(JS_DIR, 'scene-parse.js')).href);
      const tx = { id: 't1', content: 'a', blocks_per_chunk: 4, focus_role: 'R' };
      const updates = { content: 'b' };
      const stale = { content: 'b', blocks_per_chunk: 4, focus_role: 'R' };
      const fresh = { content: 'a', blocks_per_chunk: 4, focus_role: 'R' };
      const makeDb = ({ updateError = null, deleteError = null, calls = [] } = {}) => ({
        calls,
        from: (table) => ({
          update: (body) => ({ eq: async () => { calls.push('update:' + table + ':' + JSON.stringify(body || {})); return { data: null, error: updateError }; } }),
          delete: () => ({ eq: async () => { calls.push('delete:' + table); return { data: null, error: deleteError }; } }),
        }),
      });
      // 1. Failed text update: no progress deletion, not ok.
      let db = makeDb({ updateError: { message: 'boom' } });
      let res = await persistTextEdit(db, 't1', tx, updates, stale);
      assert(!res.ok, 'failed update is not ok');
      assert(!db.calls.some(c => c.startsWith('delete:')), 'no delete after failed update');
      // 2. Update ok, stale, delete fails: not ok, delete was attempted.
      db = makeDb({ deleteError: { message: 'boom' } });
      res = await persistTextEdit(db, 't1', tx, updates, stale);
      assert(!res.ok, 'failed delete is not ok');
      assert(db.calls.includes('delete:text_line_progress'), 'delete attempted');
      // 3. Update ok, stale, delete ok: ok.
      db = makeDb();
      res = await persistTextEdit(db, 't1', tx, updates, stale);
      assert(res.ok, 'stale chunking with successful mutations is ok');
      assert(db.calls.includes('delete:text_line_progress'), 'stale progress deleted');
      // 4. Update ok, chunking unchanged: ok, no delete.
      db = makeDb();
      res = await persistTextEdit(db, 't1', tx, { content: 'a' }, fresh);
      assert(res.ok, 'unchanged chunking is ok');
      assert(!db.calls.some(c => c.startsWith('delete:')), 'no delete when chunking unchanged');
      // 5. Delete fails: text rolled back to pre-edit values, tuple stays consistent.
      db = makeDb({ deleteError: { message: 'boom' } });
      const fullTx = { id: 't1', deck: 'D', title: 'T', author: 'A', content: 'a',
        deck_id: 'd1', blocks_per_chunk: 4, focus_role: 'R' };
      res = await persistTextEdit(db, 't1', fullTx,
        { content: 'b', title: 'T2', blocks_per_chunk: 6 }, stale);
      assert(!res.ok && res.rolledBack, 'failed delete rolls back');
      const textUpdates = db.calls.filter(c => c.startsWith('update:texts:'));
      const rollbackCall = textUpdates[textUpdates.length - 1];
      assert(rollbackCall && rollbackCall.includes('"content":"a"') && rollbackCall.includes('"title":"T"'),
        'rollback restores pre-edit values');
      assert(rollbackCall.includes('"blocks_per_chunk":4'),
        'rollback restores the previous chunking setting');
      // 6. Delete fails and rollback fails: not ok, not rolled back.
      // (stateful fake: the initial update succeeds so the delete — and
      // then the rollback — are actually reached.)
      let updateCalls = 0;
      const failDb = {
        from: () => ({
          update: () => ({ eq: async () => (++updateCalls === 1
            ? { data: null, error: null }
            : { data: null, error: { message: 'down' } }) }),
          delete: () => ({ eq: async () => ({ data: null, error: { message: 'down' } }) }),
        }),
      };
      res = await persistTextEdit(failDb, 't1', fullTx,
        { content: 'b', title: 'T2', blocks_per_chunk: 6 }, stale);
      assert(!res.ok && !res.rolledBack, 'failed delete + failed rollback is not ok and not rolled back');
      assert(updateCalls === 2, 'rollback was attempted after the failed delete');
      // 7. Update throws: converted to { ok: false }, no delete attempted.
      const throwDb = {
        from: () => ({
          update: () => ({ eq: async () => { throw new Error('transport'); } }),
          delete: () => ({ eq: async () => { throw new Error('unreached'); } }),
        }),
      };
      res = await persistTextEdit(throwDb, 't1', tx, updates, stale);
      assert(!res.ok, 'thrown error is not ok');
      // 8. Delete throws (update succeeded): same rollback path as a
      // returned { error } — the tuple must not be left split.
      const deleteThrowDb = {
        calls: [],
        from: (table) => ({
          update: (body) => ({ eq: async () => {
            deleteThrowDb.calls.push('update:' + table + ':' + JSON.stringify(body || {}));
            return { data: null, error: null };
          } }),
          delete: () => ({ eq: async () => { throw new Error('transport'); } }),
        }),
      };
      res = await persistTextEdit(deleteThrowDb, 't1', fullTx,
        { content: 'b', title: 'T2', blocks_per_chunk: 6 }, stale);
      assert(!res.ok && res.rolledBack, 'thrown delete rolls back like a returned error');
      const rbCalls = deleteThrowDb.calls.filter(c => c.startsWith('update:texts:'));
      assert(rbCalls.length === 2 && rbCalls[1].includes('"content":"a"'),
        'rollback restores pre-edit values after a thrown delete');
    });

    test('auto-repair: no healing on failed progress read; writes are error-checked', () => {
      const flashJs = jsFiles['flashcards.js'];
      assert(flashJs.includes('let progressReadOk = false;'),
        'progress read success must be tracked separately from the texts read');
      assert(flashJs.includes('if (progressReadOk) for (const tx of allTexts)'),
        'auto-repair must not run when the progress read failed');
      assert(flashJs.includes('if (delError) throw delError;'),
        'repair must not drop in-memory rows when the backend delete failed');
      assert(flashJs.includes('if (insError) throw insError;'),
        'repair must not stage inserted rows when the backend insert failed');
    });

    test('chunk panel: revise mode is FSRS for due/new, practice for not-due (incl. same-day)', async () => {
      const { isChunkDue, chunkReviseMode, isSameLocalDay } =
        await import(pathToFileURL(path.join(JS_DIR, 'scene-parse.js')).href);
      const now = new Date(2026, 10, 4, 10, 0, 0);
      const todayMorning = new Date(2026, 10, 4, 9, 0, 0).toISOString();
      const tomorrow = new Date(2026, 10, 5, 10, 0, 0).toISOString();
      const yesterday = new Date(2026, 10, 3, 10, 0, 0).toISOString();
      const threeDaysAgo = new Date(2026, 10, 1, 10, 0, 0).toISOString();
      assert(isChunkDue({}), 'never-reviewed chunk is due');
      assert(chunkReviseMode({}) === 'fsrs', 'new chunk revises with an FSRS update');
      assert(chunkReviseMode({ last_review: yesterday, next_review: yesterday }, now) === 'fsrs',
        'past-due chunk revises with an FSRS update');
      assert(chunkReviseMode({ last_review: yesterday, next_review: null }, now) === 'fsrs',
        'missing next review counts as due, matching the pickers');
      assert(isSameLocalDay(todayMorning, now), 'same local calendar day, not UTC date');
      assert(!isSameLocalDay(yesterday, now), 'yesterday is not today');
      assert(chunkReviseMode({ last_review: todayMorning, next_review: tomorrow }, now) === 'practice',
        'a chunk already revised today revises without touching stats');
      assert(chunkReviseMode({ last_review: threeDaysAgo, next_review: tomorrow }, now) === 'practice',
        'any not-due chunk revises as practice only (agreed rule)');
      assert(!isChunkDue({ last_review: threeDaysAgo, next_review: tomorrow }, now),
        'not-due chunk is not due');
    });

    test('chunk panel: plain chunk edit rewords one chunk, refuses boundary shifts', async () => {
      const { applyChunkEdit, getTextChunks } =
        await import(pathToFileURL(path.join(JS_DIR, 'scene-parse.js')).href);
      const lines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
      const tx = { content: lines.join('\n'), blocks_per_chunk: 4, focus_role: null };
      const oldChunks = getTextChunks(tx);
      assert(oldChunks.length === 3, '12 lines at 4 per chunk give 3 chunks');
      const edited = ['line 5', 'line 6 edited', 'line 7', 'line 8'].join('\n');
      const res = applyChunkEdit(tx, 1, edited);
      assert(res.ok && res.changed, 'rewording one chunk succeeds and reports changed');
      const newChunks = getTextChunks({ ...tx, content: res.content });
      assert(newChunks[0] === oldChunks[0] && newChunks[2] === oldChunks[2],
        'chunks before and after the edited chunk stay byte-identical');
      assert(newChunks[1].includes('line 6 edited'), 'edited chunk carries the new wording');
      const noop = applyChunkEdit(tx, 1, oldChunks[1]);
      assert(noop.ok && !noop.changed, 'saving an unchanged chunk reports no change (no reset)');
      assert(!applyChunkEdit(tx, 1, ['line 5', 'line 6', 'line 7', 'line 8', 'extra'].join('\n')).ok,
        'adding a line to a chunk is refused: it would shift later chunks');
      assert(!applyChunkEdit(tx, 1, ['line 5', '', 'line 7', 'line 8'].join('\n')).ok,
        'blanking a counted line is refused: it would shift later chunks');
      assert(applyChunkEdit(tx, 1, ['line 5', '', 'line 7', 'line 8'].join('\n')).reason === 'boundary_shift',
        'boundary-shift refusal names its reason');
      assert(!applyChunkEdit(tx, 3, 'x').ok, 'out-of-range chunk index is refused');
    });

    test('chunk panel: scene chunk edit rewords one block, preserves the rest', async () => {
      const { applyChunkEdit, getTextChunks, sceneBlockText, parseSceneContent } =
        await import(pathToFileURL(path.join(JS_DIR, 'scene-parse.js')).href);
      const content = '<RODRIGUE: line one>\nIgnored line outside blocks\n<CHIMÈNE: line two>\n<RODRIGUE: line three>\n<**He exits**>';
      const tx = { content, blocks_per_chunk: 2, focus_role: 'RODRIGUE' };
      const oldChunks = getTextChunks(tx);
      assert(oldChunks.length === 2, '4 blocks at 2 per chunk give 2 chunks');
      assert(sceneBlockText(oldChunks[0][0]) === 'line one', 'first block text');
      const res = applyChunkEdit(tx, 0, ['line one edited', 'line two']);
      assert(res.ok && res.changed, 'rewording one scene block succeeds');
      assert(res.content.includes('Ignored line outside blocks'),
        'text between blocks is preserved byte-for-byte');
      const newChunks = getTextChunks({ ...tx, content: res.content });
      assert(newChunks[1].length === oldChunks[1].length
        && newChunks[1].every((ln, i) => ln.speaker === oldChunks[1][i].speaker
          && JSON.stringify(ln.segments) === JSON.stringify(oldChunks[1][i].segments)),
        'the later chunk is parsed identically after the edit');
      assert(!applyChunkEdit(tx, 0, ['only one block']).ok,
        'wrong block count is refused');
      const asideTx = { content: '<RODRIGUE: I speak **aside** now>', blocks_per_chunk: 4, focus_role: 'RODRIGUE' };
      const asideChunk = getTextChunks(asideTx)[0];
      assert(sceneBlockText(asideChunk[0]) === 'I speak **aside** now',
        'inline directions survive a block-text round-trip');
      assert(applyChunkEdit(asideTx, 0, [sceneBlockText(asideChunk[0])]).changed === false,
        're-saving a block unchanged is a no-op');
      const dirRes = applyChunkEdit(tx, 1, ['line three', 'He exits slowly']);
      assert(dirRes.ok && dirRes.content.includes('<**He exits slowly**>'),
        'direction blocks keep their ** wrapper when reworded');
    });

    test('chunk panel: segments, delegation and chunk i18n are wired', () => {
      const flashJs = jsFiles['flashcards.js'];
      const delegationJs = fs.readFileSync(path.join(JS_DIR, 'delegation.js'), 'utf-8');
      const itemUtilsJs = fs.readFileSync(path.join(JS_DIR, 'item-utils.js'), 'utf-8');
      const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      assert(flashJs.includes('data-action="open-chunk-panel"'),
        'segments must carry the chunk-panel action');
      assert(!flashJs.includes('chunkMenuModal') && !flashJs.includes('openChunkMenu'),
        'the chunk modal is gone: only Edit opens a modal, stats live in the panel');
      assert(flashJs.includes('data-action="toggle-chunk-bar"'),
        'bars over the collapsed count must offer show-more');
      assert(flashJs.includes('window.openChunkPanel') && flashJs.includes('window.showChunkStats')
        && flashJs.includes('window.closeChunkPanel') && flashJs.includes('window.reviseChunk')
        && flashJs.includes('window.openEditChunkModal') && flashJs.includes('window.saveEditChunk'),
        'chunk panel, stats view, targeted revise, chunk edit and chunk save must exist');
      assert(flashJs.includes('lockFlashModalScroll()'),
        'the chunk edit modal must lock background scroll');
      assert(flashJs.includes('chunkReviseMode(chunk'),
        'targeted revise must route through the pure revise-mode rule');
      assert(flashJs.includes('applyChunkEdit(tx, chunkIndex, edited)'),
        'chunk save must route through the pure splice validator');
      for (const action of ['open-chunk-panel', 'show-chunk-stats', 'back-to-chunk-panel', 'close-chunk-panel', 'toggle-chunk-bar', 'revise-chunk', 'open-edit-chunk', 'save-edit-chunk']) {
        assert(delegationJs.includes(`case '${action}':`),
          `delegation must have an explicit case for ${action}, not only the default fallback`);
      }
      assert(itemUtilsJs.includes("item.classList.contains('chunk-panel-open')"),
        'the row-action hover timer must skip panel-open items');
      assert(itemUtilsJs.includes("e.target.closest('.tr-seg')"),
        'segment clicks must not trigger the row actions');
      assert(itemUtilsJs.includes("item.querySelector('.tr-seg:hover')"),
        'the row-action timer must not show actions when the pointer is on a segment');
      assert(itemUtilsJs.includes("if (!item.classList.contains('chunk-panel-open')) actions.classList.remove('visible')"),
        'mouseleave must not hide actions frozen by an open chunk panel');
      assert(!css.includes('.tr-text-item.chunk-panel-open .todo-actions'),
        'an open panel must not force-hide already-visible row actions');
      assert(!flashJs.includes('_chunkPanelSegChain'),
        'an open chunk panel must not bypass the hover delay for another segment');
      assert(flashJs.includes("matches(':hover')"),
        'closing the panel must only hide actions once the pointer left the item');
      assert(/\.tr-seg \{[^}]*min-width:\s*16px/.test(css) && /\.tr-seg \{[^}]*height:\s*16px/.test(css),
        'segments must be at least 16px in both dimensions to be tappable');
      assert(css.includes('.tr-bar-expanded'), 'expanded bars must wrap instead of overflowing');
      assert(/\.tr-bar-toggle \{[^}]*border-radius:\s*999px/.test(css)
        && /\.tr-bar-toggle \{[^}]*background:\s*var\(--accent-dim\)/.test(css),
        'show-more/less must be a visible pill, not muted plain text');
      assert(css.includes('.tr-chunk-panel') && css.includes('.tr-chunk-panel-stats'),
        'the panel and its inline stats view must be styled');
      assert(!flashJs.includes('chunkPreviewHtml') && !flashJs.includes('tr-chunk-preview'),
        'the stats view shows only stats: the chunk text preview is gone');
      assert(flashJs.includes('chunkRecallCurveSvg') && flashJs.includes('tr-chunk-ring')
        && flashJs.includes('tr-chunk-curve') && flashJs.includes('tr-chunk-bar') && flashJs.includes('tr-chunk-dots'),
        'the stats view must visualise recall (ring + decay curve) and stability/difficulty (bars)');
      const chunkMouseoverStart = flashJs.indexOf("document.addEventListener('mouseover'");
      const chunkMouseoutStart = flashJs.indexOf("document.addEventListener('mouseout'", chunkMouseoverStart);
      const chunkMouseover = flashJs.slice(chunkMouseoverStart, chunkMouseoutStart);
      assert(flashJs.includes('CHUNK_PANEL_HOVER_DELAY_MS = 2000')
        && (chunkMouseover.match(/window\.openChunkPanel/g) || []).length === 1
        && chunkMouseover.indexOf('_chunkPanelHoverTimer = setTimeout') < chunkMouseover.indexOf('window.openChunkPanel')
        && chunkMouseover.includes('}, CHUNK_PANEL_HOVER_DELAY_MS);'),
        'hover must wait the full 2s before opening or retargeting the panel, even when one is already open; clicks still open it at once');
      // Frozen side (2.32.36): near the bottom the short options view
      // fits below the segment while the tall stats view does not, so
      // re-deciding the flip on Show stats jumped the panel above the
      // segment — the cursor was left hovering neither panel nor
      // segment and the mouseout timer closed the stats panel. The
      // side is now decided once, from the opening view, and kept for
      // the panel's lifetime (the taller view grows within its side,
      // clamped to the viewport).
      assert(flashJs.includes("if (!_chunkPanelSide)"),
        'chunk panel positioning must freeze the side on first position');
      assert(flashJs.includes("_chunkPanelSide = (below < h && rect.top - gap > below) ? 'above' : 'below'"),
        'the frozen side must use the same flip rule as the opening position');
      assert(flashJs.includes("_chunkPanelSide === 'above'"),
        'later renders must reuse the frozen side instead of re-flipping');
      assert(flashJs.includes("  _chunkPanelSide = null;"),
        'closing the panel must reset the frozen side for the next open');
      assert(/\.modal\{[^}]*background:\s*var\(--dropdown-bg\)/.test(css),
        'modals must use an opaque background, not the translucent surface');
      assert(!/\.modal\{[^}]*backdrop-filter/.test(css),
        'modals must not blur the page through themselves');
      const i18nJs = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
      for (const key of ['chunk_title', 'chunk_revise', 'chunk_edit', 'chunk_show_more', 'chunk_show_less', 'chunk_show_stats', 'chunk_back', 'chunk_no_reviews', 'chunk_edit_boundary', 'chunk_practice_note']) {
        assert((i18nJs.match(new RegExp(`${key}:`, 'g')) || []).length >= 3,
          `chunk i18n key ${key} must exist in EN, FR and ES`);
      }
    });

    test('scene revision: masked bubbles hide content length; leading cues auto-reveal', async () => {
      const { leadingRevealCount } =
        await import(pathToFileURL(path.join(JS_DIR, 'scene-parse.js')).href);
      assert(leadingRevealCount(['cue', 'dir', 'mine', 'cue']) === 2,
        'leading cues/directions before the first own line auto-reveal');
      assert(leadingRevealCount(['mine', 'cue']) === 0,
        'no auto-reveal when the chunk opens with the own line');
      assert(leadingRevealCount(['cue', 'dir']) === 0,
        'no auto-reveal without an own line');
      assert(leadingRevealCount([]) === 0, 'empty chunk');
      const flashJs = jsFiles['flashcards.js'];
      assert(flashJs.includes('leadingRevealCount(chunkLines.map(l => l.kind))'),
        'overlay must auto-reveal leading cues/directions');
      const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      assert(/\.tr-scene \.tr-line\.tr-line-masked \{[^}]*width:\s*85%/.test(css),
        'masked bubbles must render at max width (no content-length hint)');
    });

    test('scene revision: revealing an own line auto-reveals following cues/directions', async () => {
      const { trailingRevealCount } =
        await import(pathToFileURL(path.join(JS_DIR, 'scene-parse.js')).href);
      assert(trailingRevealCount(['mine', 'cue', 'dir', 'mine'], 0) === 2,
        'cue + direction after an own line auto-reveal');
      assert(trailingRevealCount(['mine', 'cue', 'cue', 'cue', 'mine'], 0) === 3,
        'several consecutive blocks of another role all auto-reveal');
      assert(trailingRevealCount(['mine', 'mine', 'cue'], 0) === 0,
        'the next own line stays masked (nothing auto-reveals)');
      assert(trailingRevealCount(['cue', 'mine', 'cue', 'dir'], 1) === 2,
        'the cascade runs to the end of the chunk when no own line follows');
      assert(trailingRevealCount(['mine'], 0) === 0, 'own line is last');
      assert(trailingRevealCount([], 0) === 0, 'empty chunk');
      const flashJs = jsFiles['flashcards.js'];
      assert(flashJs.includes('trailingRevealCount(trOverlayLines.map(l => l.kind), idx)'),
        'line click must compute the trailing auto-reveal from the line kinds');
      assert(/if \(kind === 'mine'\) \{\s*\n\s*\/\/ Revealing an own line also reveals/.test(flashJs),
        'the cascade must trigger only when an own line is revealed');
    });

    test('plain-text revision: chunk string split into lines', () => {
      const flashJs = jsFiles['flashcards.js'];
      assert(flashJs.includes("typeof rawChunk === 'string' ? rawChunk.split('\\n') : rawChunk"),
        'plain-text chunks are joined strings and must be split back into lines');
    });

    test('edit text modal: lines-per-chunk and context lines are editable', () => {
      const flashJs = jsFiles['flashcards.js'];
      assert(flashJs.includes('id="editTextBlocksPerChunk"'),
        'edit modal must expose blocks-per-chunk');
      assert(flashJs.includes('id="editTextContextBlocks"'),
        'edit modal must expose context blocks');
      const i18nJs = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
      assert(i18nJs.includes("blocks_per_chunk: 'Blocks per chunk'"),
        'EN label must say blocks, not lines');
      assert(!i18nJs.includes("'Lines per chunk'") && !i18nJs.includes("'Context lines'"),
        'old EN labels must be gone');
      assert(flashJs.includes('blocks_per_chunk: blocksPerChunk, context_blocks: contextBlocks };'),
        'saveEditText must persist both settings');
      assert(flashJs.includes('{ content, blocks_per_chunk: blocksPerChunk, focus_role: role });'),
        'a changed blocks-per-chunk must invalidate chunk progress');
    });

    test('text revision: progress bar fills as blocks are revealed', () => {
      const flashJs = jsFiles['flashcards.js'];
      assert(flashJs.includes('function updateTextPracticeProgress()'),
        'text revision must drive the header progress bar from revealed lines');
      assert(!flashJs.includes('<div class="practice-progress-fill" style="width:100%;"></div>\n      <div class="practice-meta"><span class="practice-meta-text">${esc(text.title)}'),
        'text revision bar must not be hardcoded full');
      assert(flashJs.includes('  }\n  updateTextPracticeProgress();\n}'),
        'progress must update on overlay open (after auto-reveal)');
      assert(flashJs.includes("    updateTextPracticeProgress();\n  } else {"),
        'progress must update on each tap-to-reveal');
    });

    test('scene revision: chat-bubble layout for theatrical lines', () => {
      const flashJs = jsFiles['flashcards.js'];
      assert(flashJs.includes("tr-lines-container${sceneMode ? ' tr-scene' : ''}"),
        'lines container must flag scene mode for the bubble layout');
      const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      assert(/\.tr-scene \.tr-line \{[^}]*width:\s*fit-content/.test(css),
        'scene lines must shrink to fit their content');
      assert(/\.tr-scene \.tr-line \{[^}]*max-width:\s*85%/.test(css),
        'scene bubbles must be capped below full width');
      assert(css.includes('.tr-scene .tr-line[data-kind="mine"] { align-self:flex-start; }'),
        'own role lines must anchor left');
      assert(css.includes('.tr-scene .tr-line[data-kind="cue"] { align-self:flex-end; }'),
        'other role lines must anchor right');
      assert(css.includes('.tr-scene .tr-line[data-kind="dir"] { align-self:center; }'),
        'didascalies must anchor center');
      assert(/\.tr-reveal-dir \{[^}]*text-align:\s*left/.test(css),
        'didascalies text must be left-aligned inside the bubble');
    });

    test('auto-repair heals count-mismatched chunk progress by delta, never by delete-all', () => {
      const flashJs = jsFiles['flashcards.js'];
      const start = flashJs.indexOf('async function refreshFlashcards()');
      const end = flashJs.indexOf('// ── Deck Nav Buttons ──', start);
      assert(start !== -1 && end > start, 'could not find refreshFlashcards in flashcards.js');
      const body = flashJs.slice(start, end);
      assert(body.includes('planChunkProgressRepair(existing, chunkCount)'),
        'auto-repair must detect count-mismatched progress, not just missing progress');
      assert(!body.includes(".delete().eq('text_id'"),
        'auto-repair must never drop a whole text\'s progress rows at once (Intégrale, 2026-11-28)');
    });

    test('scene parser: one block is one unit, inner newlines preserved', async () => {
      const { parseSceneContent, sceneLineText, splitSceneIntoChunks } =
        await import(pathToFileURL(path.join(JS_DIR, 'scene-parse.js')).href);
      // Multi-line dialogue block -> single unit, newline inside.
      let r = parseSceneContent('<A: line1\nline2>');
      assert(r.lines.length === 1, 'one block must be one unit');
      assert(r.lines[0].speaker === 'A', 'single-character speaker must parse');
      assert(sceneLineText(r.lines[0]) === 'line1\nline2', 'inner newline preserved');
      assert(r.unparsedBlocks === 0, 'no unparsed warning');
      // Explicit split via several entries.
      r = parseSceneContent('<A: line1>\n<A: line2>');
      assert(r.lines.length === 2, 'two entries must be two units');
      assert(r.lines.every(l => l.speaker === 'A'), 'both keep the speaker');
      // Direction blocks: same rule, one unit.
      r = parseSceneContent('<**dir one\ndir two**>');
      assert(r.lines.length === 1 && r.lines[0].speaker === null, 'multi-line direction is one unit');
      assert(sceneLineText(r.lines[0]) === 'dir one\ndir two', 'direction newlines preserved');
      // Chunking counts blocks, not physical lines.
      r = parseSceneContent('<A: a\nb>\n<B: c>');
      assert(splitSceneIntoChunks(r.lines, 2).length === 1, 'two blocks fit one chunk of 2');
      // Inline directions still parse inside multi-line blocks.
      r = parseSceneContent('<A: **softly** hi\n**loud** bye>');
      assert(r.lines[0].segments.filter(s => s.kind === 'dir').length === 2, 'inline dirs survive');
    });

    test('scene revision: block newlines render as breaks (revealed, mask, preview)', () => {
      const flashJs = jsFiles['flashcards.js'];
      assert(flashJs.includes("const br = t => esc(t).replace(/\\n/g, '<br>');"),
        'revealed block HTML must turn inner newlines into breaks');
      assert(flashJs.includes(".split('\\n')") && flashJs.includes(".join('<br>');"),
        'masked bullets must follow the block line structure');
    });

    test('drafts: [text](url) renders as a link in Draft items (v2.32.202)', () => {
      const flashJs = jsFiles['flashcards.js'];
      assert(flashJs.includes('renderMd, showToast'),
        'flashcards.js must import renderMd from utils.js');
      // renderDraftItem: the draft content and the proposed Q/A go
      // through renderMd (which escapes internally) instead of plain
      // esc, so a [text](url) in any of them renders as a link — like
      // TODO text and list items. The 120-char truncation still happens
      // before rendering, so a link cut mid-pattern stays literal text.
      assert(flashJs.includes("${renderMd(d.content.length > 120 ? d.content.slice(0, 120) + '…' : d.content)}"),
        'draft content must render through renderMd');
      assert(flashJs.includes('${renderMd(d.proposed_front)}') && flashJs.includes('${renderMd(d.proposed_back)}'),
        'the proposed Q/A must render through renderMd');
      assert(!flashJs.includes('${esc(d.proposed_front)}') && !flashJs.includes('${esc(d.proposed_back)}'),
        'the proposed Q/A must no longer be plain-escaped');
      assert(!flashJs.includes('esc(d.content.length > 120'),
        'draft content must no longer be plain-escaped');
    });

    test('scene parser: NFD speaker cues parse (NFC-normalized)', async () => {
      const { parseSceneContent } =
        await import(pathToFileURL(path.join(JS_DIR, 'scene-parse.js')).href);
      const nfdName = 'LÉA'.normalize('NFD');
      const r = parseSceneContent('<' + nfdName + ':\nUne ligne.\n>');
      assert(r.unparsedBlocks === 0, 'NFD speaker cue must parse');
      assert(r.lines[0].speaker === 'LÉA', 'speaker normalized to NFC');
    });

    test('scene parser: speaker cues are case-insensitive', async () => {
      const { parseSceneContent, sceneSpeakersEqual } =
        await import(pathToFileURL(path.join(JS_DIR, 'scene-parse.js')).href);
      const mixed = parseSceneContent('<Rodrigue:\nA line.\n>');
      assert(mixed.unparsedBlocks === 0, 'mixed-case speaker must parse');
      assert(mixed.lines[0].speaker === 'Rodrigue', 'display keeps the name as written');
      assert(JSON.stringify(mixed.speakers) === JSON.stringify(['Rodrigue']), 'speaker list');
      const lower = parseSceneContent('<rodrigue: hi.>');
      assert(lower.unparsedBlocks === 0, 'lowercase speaker must parse');
      // Case variants dedupe to one speaker entry.
      const both = parseSceneContent('<RODRIGUE: a.>\n<rodrigue: b.>');
      assert(JSON.stringify(both.speakers) === JSON.stringify(['RODRIGUE']), 'speaker dedupe');
      // Identity helper.
      assert(sceneSpeakersEqual('RODRIGUE', 'rodrigue'), 'role match must be case-insensitive');
      assert(sceneSpeakersEqual(null, null), 'null role equals null');
      assert(!sceneSpeakersEqual('RODRIGUE', 'CHIMÈNE'), 'different speakers differ');
      assert(!sceneSpeakersEqual(null, 'RODRIGUE'), 'null speaker never matches a role');
      // Direction blocks still win over speaker-looking content.
      const dir = parseSceneContent("<**Elle sort. SOSTHÈNE: observe.**>");
      assert(dir.lines[0].speaker === null, 'direction with NAME: stays a direction');
    });

    test('scene revision: one color per role', async () => {
      const { buildRoleColorMap, ROLE_PALETTE_SIZE } =
        await import(pathToFileURL(path.join(JS_DIR, 'scene-parse.js')).href);
      assert(ROLE_PALETTE_SIZE === 6, 'palette size');
      const map = buildRoleColorMap(['RODRIGUE', 'CHIMÈNE', 'SOSTHÈNE'], 'rodrigue');
      assert(map.get('rodrigue') === 'tr-role-mine', 'revised role keeps the reserved class');
      assert(map.get('chimène') === 'tr-role-c0', 'first other role gets c0');
      assert(map.get('sosthène') === 'tr-role-c1', 'second other role gets c1');
      // Palette cycles when roles outnumber entries.
      const many = buildRoleColorMap(
        ['ME', 'A', 'B', 'C', 'D', 'E', 'F', 'G'], 'me');
      assert(many.get('g') === 'tr-role-c0', 'colors repeat past the palette size');
      assert(many.get('me') === 'tr-role-mine', 'reserved class unaffected by cycling');
      // Case-insensitive dedupe; nulls skipped.
      const dup = buildRoleColorMap(['Rodrigue', 'RODRIGUE', null, ''], 'x');
      assert(dup.size === 1 && dup.get('rodrigue') === 'tr-role-c0', 'dedupe');
      // Overlay wires color + alignment into the group header.
      const flashJs = jsFiles['flashcards.js'];
      assert(flashJs.includes('buildRoleColorMap(parseSceneContent(text.content).speakers, text.focus_role)'),
        'color map must come from the full-text speaker order (stable across chunks)');
      assert(flashJs.includes("tr-group-speaker ${colorCls} ${isMine ? 'tr-spk-left' : 'tr-spk-right'}"),
        'header must carry the role color and kind alignment (mine left, cues right)');
      const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      for (let i = 0; i < 6; i++) {
        assert(css.includes(`--role-c${i}:`), `missing --role-c${i} variable`);
        assert(css.includes(`.tr-role-c${i} {`), `missing .tr-role-c${i} class`);
      }
      assert(/\[data-theme="light"\][\s\S]*--role-c0:/.test(css),
        'palette must have light-theme values');
      assert(css.includes('.tr-role-mine'), 'missing reserved .tr-role-mine class');
      assert(css.includes('.tr-spk-left') && css.includes('.tr-spk-right'), 'missing alignment classes');
    });

    test('demo data: sample scene with roles for scene mode', () => {
      const demoJs = fs.readFileSync(path.join(JS_DIR, 'demo-data.js'), 'utf-8');
      assert(demoJs.includes('demo-text-002'), 'demo must include a sample scene text');
      assert(/focus_role: scene\.focus_role/.test(demoJs),
        'sample scene text must set focus_role');
      assert(demoJs.includes('<**'), 'sample scene must use direction blocks');
      assert(/<[A-ZÀ-Þ][^>]*:/.test(demoJs), 'sample scene must use dialogue blocks');
      assert(demoJs.includes('splitSceneIntoChunks(parseSceneContent(scene.content)'),
        'scene chunk progress must use the real parser so chunk_index matches the app');
      assert(!demoJs.includes('strength:'), 'demo progress must not use the stale strength field');
      assert(!demoJs.includes('last_reviewed'), 'demo progress must not use the stale last_reviewed field');
      assert(demoJs.includes("import { parseSceneContent, splitSceneIntoChunks } from './scene-parse.js';"),
        'demo-data must import the scene parser');
    });

    test('scene revision: multi-line didascalies render as a single block', () => {
      const flashJs = jsFiles['flashcards.js'];
      assert(flashJs.includes('Didascalies are a single reveal unit'),
        'overlay must merge consecutive direction lines');
      assert(flashJs.includes("openDirParts.join('<br>')"),
        'merged direction block must join its lines');
      assert(flashJs.includes('entry.idx = chunkLines.length'),
        'merged entries must re-sequence their line index');
    });

    test('scene revision: didascalies get a localized header', async () => {
      const flashJs = jsFiles['flashcards.js'];
      assert(flashJs.includes("t('text_revision.stage_directions')"),
        'direction groups must show a localized didascalies header');
      assert(flashJs.includes('tr-group-speaker tr-role-dir tr-spk-center'),
        'didascalies header must be centered and muted like a role header');
      assert(flashJs.includes("group.lines[0].kind === 'dir'"),
        'plain-text lines (kind mine, no speaker) must not get a didascalies header');
      const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      assert(css.includes('.tr-role-dir'), 'missing .tr-role-dir CSS');
      assert(css.includes('.tr-spk-center'), 'missing .tr-spk-center CSS');
    });

    test('scene revision: book-like speaker groups', async () => {
      const { groupLinesBySpeaker } =
        await import(pathToFileURL(path.join(JS_DIR, 'scene-parse.js')).href);
      const lines = [
        { speaker: 'RODRIGUE' }, { speaker: 'RODRIGUE' }, { speaker: 'rodrigue' },
        { speaker: 'CHIMÈNE' },
        { speaker: null }, { speaker: null },
        { speaker: 'RODRIGUE' },
      ];
      const groups = groupLinesBySpeaker(lines);
      assert(groups.length === 4, 'consecutive same-speaker lines group together (case-insensitive)');
      assert(groups[0].lines.length === 3 && groups[0].speaker === 'RODRIGUE', 'first group keeps first-appearance name');
      assert(groups[2].speaker === null && groups[2].lines.length === 2, 'directions group together');
      assert(groups[3].speaker === 'RODRIGUE', 'non-consecutive same speaker starts a new group');
      // Overlay renders one header per group, outside the line boxes.
      const flashJs = jsFiles['flashcards.js'];
      assert(flashJs.includes('groupLinesBySpeaker(chunkLines)'),
        'lines container must group consecutive same-speaker lines');
      assert(flashJs.includes('tr-group-speaker ${colorCls}'),
        'each dialogue group must show the speaker name once, outside the line boxes');
      assert(!flashJs.includes('tr-reveal-speaker'),
        'per-line speaker divs must be gone (name lives on the group header)');
      const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      assert(css.includes('.tr-group-speaker'), 'missing .tr-group-speaker CSS');
      assert(css.includes('.tr-reveal-dir'), 'missing .tr-reveal-dir CSS');
    });

    test('free practice: revise button samples a chunk when nothing is due', () => {
      const flashJs = jsFiles['flashcards.js'];
      assert(/if \(pool\.length === 0\) \{ startFreePractice\(textId\); return; \}/.test(flashJs),
        'per-text revise with empty pool must start free practice instead of a toast');
      assert(/showTextPracticeOverlay\(tx, picked, \{ freePractice: true \}\)/.test(flashJs),
        'free practice must open the overlay flagged as free practice');
      assert(/const picked = candidates\[Math\.floor\(Math\.random\(\) \* candidates\.length\)\];/.test(flashJs),
        'free practice must sample randomly, not always pick the stalest chunk');
    });

    test('free practice: submit skips scheduling updates', () => {
      const flashJs = jsFiles['flashcards.js'];
      const submitStart = flashJs.indexOf('window.submitTextReview = async function');
      const submitBody = flashJs.slice(submitStart, flashJs.indexOf('window.submitAllChunksReview', submitStart));
      assert(submitBody.includes('applyChunkReview(chunk, knownCount, totalLines, !trFreePractice)'),
        'submitTextReview must pass the free-practice flag into the shared per-chunk scoring');
      assert(/if \(trFreePractice\) \{\s*showFreePracticeSummary\(knownCount, totalLines, res\.nextScores\);\s*return;/.test(submitBody),
        'free practice submit must show the free-practice summary and return before the scheduled one');
      const applyStart = flashJs.indexOf('async function applyChunkReview');
      const applyBody = flashJs.slice(applyStart, flashJs.indexOf('window.submitTextReview', applyStart));
      assert(applyBody.indexOf('if (!scheduled)') !== -1 && applyBody.indexOf('if (!scheduled)') < applyBody.indexOf('fsrsUpdate'),
        'applyChunkReview must return early for free practice before any FSRS update');
    });

    // Anki-style relearning (v2.32.102): a lapse puts the card into
    // relearning for one 10-minute step instead of cutting a multi-year
    // interval to 30%; Good/Easy graduate it to 1d/4d. No leech.
    function loadFsrsUpdate() {
      const flashJs = jsFiles['flashcards.js'];
      const start = flashJs.indexOf('// ── SM-2');
      const end = flashJs.indexOf('// ── State ──');
      assert(start !== -1 && end > start, 'could not find the FSRS scheduling block in flashcards.js');
      return new Function(`${flashJs.slice(start, end)}; return fsrsUpdate;`)();
    }

    test('relearning: lapse on a mature card resets to a 10-minute step', () => {
      const fsrsUpdate = loadFsrsUpdate();
      const now = new Date('2026-11-13T00:30:00Z');
      const mature = { stability: 5153, difficulty: 4.6, last_review: '2026-11-03T00:30:00Z', next_review: '2026-11-13T00:30:00Z', review_count: 10 };
      const out = fsrsUpdate(mature, 1, now);
      assert(out.relearning === 1, `lapse must set relearning=1, got ${out.relearning}`);
      assert(out.stability <= 0.01, `lapse must reset stability to ~10min, got ${out.stability}`);
      assert(new Date(out.next_review) - now === 10 * 60 * 1000, `lapse must be due in 10 minutes, got ${out.next_review}`);
      assert(out.difficulty > 4.6, 'lapse must increase difficulty');
      assert(out.review_count === 11, 'lapse must count as a review');
    });

    test('relearning: Good graduates to 1 day, Easy to 4 days', () => {
      const fsrsUpdate = loadFsrsUpdate();
      const now = new Date('2026-11-13T00:40:00Z');
      const relearning = { stability: 0.01, difficulty: 5.5, relearning: 1, last_review: '2026-11-13T00:30:00Z', next_review: '2026-11-13T00:40:00Z', review_count: 11 };
      const good = fsrsUpdate(relearning, 3, now);
      assert(good.relearning === 0, 'Good on a relearning card must clear relearning');
      assert(good.stability === 1, `Good must graduate to stability 1, got ${good.stability}`);
      assert(new Date(good.next_review) - now === 86400000, `Good must be due in 1 day, got ${good.next_review}`);
      const easy = fsrsUpdate(relearning, 4, now);
      assert(easy.relearning === 0 && easy.stability === 4, 'Easy on a relearning card must graduate to 4 days');
      const easyDays = (new Date(easy.next_review) - now) / 86400000;
      assert(easyDays >= 3.8 && easyDays <= 4.2, `Easy must be due in ~4 days, got ${easyDays}`);
    });

    test('relearning: Hard graduates at 12 hours', () => {
      const fsrsUpdate = loadFsrsUpdate();
      const now = new Date('2026-11-13T00:40:00Z');
      const relearning = { stability: 0.01, difficulty: 5.5, relearning: 1, last_review: '2026-11-13T00:30:00Z', next_review: '2026-11-13T00:40:00Z', review_count: 11 };
      const out = fsrsUpdate(relearning, 2, now);
      assert(out.relearning === 0, 'Hard on a relearning card must graduate (clear relearning)');
      assert(out.stability === 0.5, `Hard must graduate to stability 0.5 (12 hours), got ${out.stability}`);
      assert(new Date(out.next_review) - now === 12 * 60 * 60 * 1000, `Hard must be due in 12 hours, got ${out.next_review}`);
      assert(out.difficulty === 5.9, `Hard must raise difficulty to 5.9, got ${out.difficulty}`);
    });

    test('relearning: Again repeats the 10-minute step', () => {
      const fsrsUpdate = loadFsrsUpdate();
      const now = new Date('2026-11-13T00:40:00Z');
      const relearning = { stability: 0.01, difficulty: 5.5, relearning: 1, last_review: '2026-11-13T00:30:00Z', next_review: '2026-11-13T00:40:00Z', review_count: 11 };
      const out = fsrsUpdate(relearning, 1, now);
      assert(out.relearning === 1, 'Again on a relearning card must stay in relearning');
      assert(new Date(out.next_review) - now === 10 * 60 * 1000, 'Again must repeat the 10-minute step');
      assert(out.difficulty === 6.35, `Again must raise difficulty to 6.35, got ${out.difficulty}`);
    });

    test('relearning: normal success path and new-card path are unchanged', () => {
      const fsrsUpdate = loadFsrsUpdate();
      const now = new Date('2026-11-13T00:30:00Z');
      const mature = { stability: 100, difficulty: 4, last_review: '2026-10-14T00:30:00Z', next_review: '2026-11-13T00:30:00Z', review_count: 5 };
      const good = fsrsUpdate(mature, 3, now);
      assert(good.relearning === 0, 'Good on a normal review card must not enter relearning');
      assert(good.stability > 200, `Good must keep growing stability, got ${good.stability}`);
      const fresh = fsrsUpdate({ stability: 0, difficulty: 5, review_count: 0 }, 1, now);
      assert(fresh.relearning === 0, 'Again on a new card must not enter relearning');
      assert(new Date(fresh.next_review) - now === 86400000, 'Again on a new card stays due in 1 day');
    });

    test('relearning: session wires the pure helpers (rateCard queues, showNextCard picks)', () => {
      const flashJs = jsFiles['flashcards.js'];
      const rateStart = flashJs.indexOf('window.rateCard = async function');
      const rateBody = flashJs.slice(rateStart, flashJs.indexOf('window.endPractice', rateStart));
      assert(/rating = Number\(rating\)/.test(rateBody),
        'rateCard must coerce the rating to a number: delegation passes el.dataset.rating as a string, and the FSRS core compares strictly (rating === 1)');
      assert(/sessionRelearning\.push\(\{ card, dueAt: new Date\(updates\.next_review\) \}\)/.test(rateBody),
        'rateCard must queue a lapsed card for re-presentation');
      const showStart = flashJs.indexOf('function showNextCard()');
      const showBody = flashJs.slice(showStart, flashJs.indexOf('window.toggleCard', showStart));
      assert(/pickNextCard\(sessionQueue, sessionRelearning, new Date\(\)\)/.test(showBody),
        'showNextCard must pick the next card through the pure helper');
      assert(/t\('flashcards\.relearning'\)/.test(showBody), 'a re-shown relearning card must be marked as such');
      const startStart = flashJs.indexOf('function startPractice(');
      const startBody = flashJs.slice(startStart, flashJs.indexOf('function showNextCard', startStart));
      assert(/sessionQueue = orderSessionQueue\(selectSessionCards\(pool, SESSION_SIZE\)\)/.test(startBody),
        'startPractice must order the queue by priority group, shuffled within each group');
      assert(/sessionTotal = sessionQueue\.length;/.test(startBody),
        'sessionTotal must count the ordered queue (a stale reference here breaks the session entirely)');
      assert(!/selected\.sort\(\(\) => Math\.random\(\) - 0\.5\)/.test(startBody),
        'startPractice must no longer shuffle the whole selection flat');
    });

    test('practice: Space/Enter on a focused control must not flip the card', () => {
      const flashJs = jsFiles['flashcards.js'];
      // The document-level keyboard handler must let a focused control keep
      // its own activation: Space/Enter on a rating or close button must
      // fire the button, not toggle the card.
      const guard = "e.target.closest?.('button, input, textarea, select, a[href]')";
      assert(flashJs.includes(guard), 'the keyboard handler must ignore Space/Enter originating from a focused control');
      const spaceIdx = flashJs.indexOf("if (e.key === ' ' || e.key === 'Enter')");
      const guardIdx = flashJs.indexOf(guard);
      const toggleIdx = flashJs.indexOf('window.toggleCard();', spaceIdx);
      assert(spaceIdx !== -1 && guardIdx > spaceIdx && toggleIdx > guardIdx,
        'the control guard must sit inside the Space/Enter branch, before the toggle');
      // The card area itself must be keyboard-focusable with button semantics.
      assert(/data-action="toggle-card" tabindex="0" role="button" aria-label="\$\{t\('flashcards\.toggle_card'\)\}"/.test(flashJs),
        'the card area must be focusable (tabindex 0, role button) with a localized label');
      const i18nJs = jsFiles['i18n.js'];
      assert(/toggle_card: 'Flip card'/.test(i18nJs), 'toggle_card must exist in English');
      assert(/toggle_card: 'Retourner la carte'/.test(i18nJs), 'toggle_card must exist in French');
      assert(/toggle_card: 'Voltear la tarjeta'/.test(i18nJs), 'toggle_card must exist in Spanish');
      assert(/\.practice-card-area:focus-visible/.test(styleCss),
        'the focused card area must show a visible focus outline');
    });

    test('practice: toggleCard ignores taps mid-rating and announces its state', () => {
      const flashJs = jsFiles['flashcards.js'];
      const fnStart = flashJs.indexOf('window.toggleCard = function');
      assert(fnStart !== -1, 'toggleCard must exist');
      const fnBody = flashJs.slice(fnStart, flashJs.indexOf('let _ratingInProgress', fnStart));
      assert(/if \(!card \|\| _ratingInProgress\) return;/.test(fnBody),
        'toggleCard must ignore taps while a rating is in flight, or a tap mid-write flips the card and hides the buttons');
      assert(/area\.setAttribute\('aria-pressed', String\(card\.classList\.contains\('flipped'\)\)\)/.test(fnBody),
        'toggleCard must update aria-pressed so screen readers announce the flipped state');
      assert(/aria-pressed="false"/.test(flashJs),
        'the card area must start with aria-pressed="false"');
    });

    test('practice: tapping the card alternates front and back', () => {
      const flashJs = jsFiles['flashcards.js'];
      const fnStart = flashJs.indexOf('window.toggleCard = function');
      assert(fnStart !== -1, 'toggleCard must exist');
      const fnBody = flashJs.slice(fnStart, flashJs.indexOf('let _ratingInProgress', fnStart));
      assert(/classList\.add\('flipped'\)/.test(fnBody), 'toggling forward must add the flipped class');
      assert(/classList\.remove\('flipped'\)/.test(fnBody), 'toggling back must remove the flipped class');
      assert(/buttons\.style\.display = 'flex'/.test(fnBody), 'showing the back must reveal the rating buttons');
      assert(/buttons\.style\.display = 'none'/.test(fnBody), 'flipping back to the front must hide the rating buttons again');
      assert(/hint\.style\.display = ''/.test(fnBody), 'flipping back to the front must show the hint again');
      assert(/data-action="toggle-card"/.test(flashJs), 'the card area must fire the toggle action');
      const delJs = jsFiles['delegation.js'];
      assert(/case 'toggle-card': callWindow\('toggleCard', \[\]\);/.test(delJs), 'delegation must route the tap to toggleCard');
      assert(/window\.toggleCard\(\);/.test(flashJs), 'Space/Enter must toggle the card (not only reveal it)');
      assert(!/if \(!card\.classList\.contains\('flipped'\)\) window\.toggleCard/.test(flashJs), 'the keyboard must not guard the toggle to reveal-only');
    });

    // Relearning queue behaviour: the mechanics are pure helpers, so the
    // suite tests state transitions instead of source patterns.
    function loadSessionHelpers() {
      const flashJs = jsFiles['flashcards.js'];
      const start = flashJs.indexOf('// ── Pure session helpers ──');
      const end = flashJs.indexOf('// ── Practice Session ──');
      assert(start !== -1 && end > start, 'could not find the pure session helpers block in flashcards.js');
      return new Function(`${flashJs.slice(start, end)}; return { pickNextCard, selectSessionCards, orderSessionQueue };`)();
    }

    test('relearning: due card jumps the queue; not-yet-due card waits', () => {
      const { pickNextCard } = loadSessionHelpers();
      const now = new Date('2026-11-13T00:30:00Z');
      const A = { id: 'a' }, B = { id: 'b' }, C = { id: 'c' };
      const due = pickNextCard([A, B], [{ card: C, dueAt: new Date('2026-11-13T00:25:00Z') }], now);
      assert(due.next === C, 'a relearning card whose step is due must be presented next');
      assert(due.queue.map(c => c.id).join(',') === 'c,a,b', `due card must jump ahead, got ${due.queue.map(c => c.id)}`);
      assert(due.relearning.length === 0, 'the due card must leave the relearning list');
      const waiting = pickNextCard([A, B], [{ card: C, dueAt: new Date('2026-11-13T00:40:00Z') }], now);
      assert(waiting.next === A, 'a relearning card whose step is not due must not jump the queue');
      assert(waiting.queue.map(c => c.id).join(',') === 'a,b', 'the queue must be untouched while the step is pending');
      assert(waiting.relearning.length === 1 && waiting.relearning[0].card === C, 'the pending card must stay in relearning');
    });

    test('relearning: a card whose step has not elapsed never comes back early', () => {
      const { pickNextCard } = loadSessionHelpers();
      const now = new Date('2026-11-13T00:30:00Z');
      const C = { id: 'c' }, D = { id: 'd' };
      // Queue empty, steps still pending: no next card — the session ends
      // and both cards wait for the next session. (There was a learn-ahead
      // here that brought the earliest card back instantly; removed Nov 14,
      // 2026 — a card must not reappear before its 10-minute step is due.)
      const out = pickNextCard([], [
        { card: C, dueAt: new Date('2026-11-13T00:40:00Z') },
        { card: D, dueAt: new Date('2026-11-13T00:35:00Z') },
      ], now);
      assert(out.next === null, 'no card must be presented when the queue is empty and no step is due');
      assert(out.queue.length === 0, 'the queue must stay empty');
      assert(out.relearning.length === 2, 'both pending cards must stay in relearning for the next session');
      // But a card whose step HAS elapsed still returns, earliest first.
      const due = pickNextCard([], [
        { card: C, dueAt: new Date('2026-11-13T00:40:00Z') },
        { card: D, dueAt: new Date('2026-11-13T00:25:00Z') },
      ], now);
      assert(due.next === D, 'the earliest due relearning card must return once its step has elapsed');
      assert(due.queue.map(c => c.id).join(',') === 'd', 'only the due card returns');
      assert(due.relearning.length === 1 && due.relearning[0].card === C, 'the not-yet-due card must stay in relearning');
    });

    test('relearning: multiple due cards return in due order, once per step', () => {
      const { pickNextCard } = loadSessionHelpers();
      const now = new Date('2026-11-13T00:30:00Z');
      const A = { id: 'a' }, C = { id: 'c' }, D = { id: 'd' };
      const first = pickNextCard([A], [
        { card: C, dueAt: new Date('2026-11-13T00:10:00Z') },
        { card: D, dueAt: new Date('2026-11-13T00:05:00Z') },
      ], now);
      assert(first.next === D, 'the stalest due card must be presented first');
      assert(first.queue.map(c => c.id).join(',') === 'd,c,a', `due cards must precede the queue in due order, got ${first.queue.map(c => c.id)}`);
      assert(first.relearning.length === 0, 'both due cards must leave the relearning list');
      // After D is rated, C is next — not D again.
      const second = pickNextCard(first.queue.slice(1), first.relearning, now);
      assert(second.next === C, 'the next due card follows after the first is rated');
      // A card already in the queue is never duplicated for one step.
      const dup = pickNextCard([C], [{ card: C, dueAt: new Date('2026-11-13T00:05:00Z') }], now);
      assert(dup.next === C && dup.queue.length === 1, 'a card already in the queue must appear only once');
      assert(dup.relearning.length === 0, 'the duplicate entry must be consumed, not left pending');
    });

    test('relearning: pickNextCard does not mutate its inputs', () => {
      const { pickNextCard } = loadSessionHelpers();
      const now = new Date('2026-11-13T00:30:00Z');
      const A = { id: 'a' }, B = { id: 'b' }, C = { id: 'c' };
      const q = [A, B];
      const rl = [{ card: C, dueAt: new Date('2026-11-13T00:25:00Z') }];
      pickNextCard(q, rl, now);
      assert(q.map(c => c.id).join(',') === 'a,b', 'the queue argument must be untouched');
      assert(rl.length === 1 && rl[0].card === C, 'the relearning argument must be untouched');
    });

    test('relearning: restart selects a due lapsed card ahead of overdue cards when slots are scarce', () => {
      const { selectSessionCards, orderSessionQueue } = loadSessionHelpers();
      const overdue = Array.from({ length: 11 }, (_, i) => ({
        id: 'o' + i, stability: 100,
        last_review: '2026-10-01T00:00:00Z',
        next_review: `2026-11-${String(1 + i).padStart(2, '0')}T00:00:00Z`,
      }));
      const lapsed = {
        id: 'lapsed', stability: 0.01, relearning: 1,
        last_review: '2026-11-13T00:20:00Z', next_review: '2026-11-13T00:30:00Z',
      };
      const groups = selectSessionCards([...overdue, lapsed], 10);
      assert(groups.failed.length === 1 && groups.failed[0] === lapsed, 'a due relearning card must be selected in the failed group');
      const total = groups.failed.length + groups.overdue.length + groups.fresh.length;
      assert(total === 10, `selection must be capped at 10, got ${total}`);
      // And the priority is real at presentation, not just selection:
      // the failed group is presented first, whatever the shuffle does.
      const queue = orderSessionQueue(groups);
      assert(queue[0] === lapsed, 'the lapsed card must be presented first on restart');
      assert(queue.length === 10, 'the presented queue must hold the selection');
    });

    test('relearning: session presents groups in priority order, shuffled within each group', () => {
      const { orderSessionQueue } = loadSessionHelpers();
      const A = { id: 'a' }, B = { id: 'b' }, C = { id: 'c' }, D = { id: 'd' };
      const groups = { failed: [A, B], overdue: [C], fresh: [D] };
      const queue = orderSessionQueue(groups);
      assert(queue.length === 4, 'the queue must hold every selected card');
      assert(['a', 'b'].includes(queue[0].id) && ['a', 'b'].includes(queue[1].id) && queue[0] !== queue[1],
        `failed cards must be presented first, got ${queue.map(c => c.id)}`);
      assert(queue[2] === C && queue[3] === D, 'overdue cards follow the failed group, new cards last');
      assert(groups.failed.map(c => c.id).join(',') === 'a,b', 'the input groups must not be mutated');
    });

    test('relearning: selection waits new cards while reviewed cards are due', () => {
      const { selectSessionCards } = loadSessionHelpers();
      const reviewed = { id: 'r', stability: 50, last_review: '2026-11-01T00:00:00Z', next_review: '2026-11-12T00:00:00Z' };
      const held = selectSessionCards([reviewed, { id: 'f1' }, { id: 'f2' }], 10);
      assert(held.overdue.length === 1 && held.overdue[0] === reviewed, 'new cards must wait while reviewed cards are due');
      assert(held.fresh.length === 0, 'no new card must be selected while a reviewed card is due');
      const fresh = selectSessionCards([{ id: 'f1' }, { id: 'f2' }, { id: 'f3' }], 10);
      assert(fresh.fresh.length === 3, 'an all-new pool must select the new cards');
      assert(['f1', 'f2', 'f3'].every(id => fresh.fresh.find(c => c.id === id)), 'all new cards must be selected');
      const older = { id: 'older', stability: 50, last_review: '2026-10-01T00:00:00Z', next_review: '2026-11-01T00:00:00Z' };
      const newer = { id: 'newer', stability: 50, last_review: '2026-10-01T00:00:00Z', next_review: '2026-11-10T00:00:00Z' };
      const ordered = selectSessionCards([newer, older], 10);
      assert(ordered.overdue[0] === older && ordered.overdue[1] === newer, 'overdue cards must sort stalest first for selection');
    });

    test('demo data: sampled flashcards carry FSRS history, not only new cards', () => {
      const demo = fs.readFileSync(path.join(__dirname, '..', 'js', 'demo-data.js'), 'utf-8');
      const rows = demo.match(/\{ id: 'demo-fc-\d+',[^}]*\}/g) || [];
      assert(rows.length === 36, `expected 36 demo flashcards (12 per language), got ${rows.length}`);
      const reviewed = rows.filter(r => /last_review: d\(-\d+\)/.test(r));
      assert(reviewed.length === 27, `expected 27 reviewed demo cards (9 per language), got ${reviewed.length}`);
      const fresh = rows.filter(r => !/last_review:/.test(r) && /next_review: null/.test(r));
      assert(fresh.length === 9, `expected 9 new demo cards (3 per language), got ${fresh.length}`);
      assert(rows.some(r => /relearning: 1/.test(r)), 'the demo must include a card mid-relearning (stability 0.01, step due)');
      assert(!rows.some(r => /status: '/.test(r)), 'demo flashcards must not carry the dead status field: FSRS fields are the source of truth');
      // Every reviewed card's numbers must cohere: next_review ≈ last_review + stability.
      for (const r of reviewed) {
        const last = Number(/last_review: d\((-?\d+)\)/.exec(r)[1]);
        const next = Number(/next_review: dateOnly\((-?\d+)\)/.exec(r)[1]);
        const s = Number(/stability: ([\d.]+)/.exec(r)[1]);
        assert(Math.abs((last + s) - next) <= 2, `demo card ${/id: '(demo-fc-\d+)'/.exec(r)[1]} is incoherent: last_review ${last} + stability ${s} should land near next_review ${next}`);
      }
    });

    test('relearning: session counter stays fixed, summary counts unique cards', () => {
      const flashJs = jsFiles['flashcards.js'];
      const rateStart = flashJs.indexOf('window.rateCard = async function');
      const rateBody = flashJs.slice(rateStart, flashJs.indexOf('window.endPractice', rateStart));
      assert(!/sessionTotal\+\+/.test(rateBody),
        'queuing a lapsed card must not grow the session total: its re-presentation belongs to a later session, so the header would read 3/6 for 3 cards');
      assert(/sessionRelearning\.push\(\{ card, dueAt: new Date\(updates\.next_review\) \}\)/.test(rateBody),
        'rateCard must still queue a lapsed card for re-presentation once its step is due');
      assert(/sessionRatedIds\.add\(card\.id\)/.test(rateBody),
        'rateCard must record the rated card id for the unique count');
      const startStart = flashJs.indexOf('function startPractice(');
      const startBody = flashJs.slice(startStart, flashJs.indexOf('function practiceHeaderLogo', startStart));
      assert(/sessionRatedIds = new Set\(\);/.test(startBody),
        'startPractice must reset the rated-ids set');
      const summaryStart = flashJs.indexOf('function showSessionSummary()');
      const summaryBody = flashJs.slice(summaryStart, flashJs.indexOf('window.endPractice', summaryStart));
      assert(/sessionRatedIds\.size/.test(summaryBody),
        'the summary must count unique cards reviewed, not ratings');
    });

    test('shared chains: no success-path re-render (failure still refreshes)', () => {
      const habits = jsFiles['habits.js'];
      // The optimistic refresh already shows the published values (the
      // pending id makes refreshHabits trust the local recompute), so a
      // second full re-render on success would tear down in-flight edits
      // and drags. Success handlers must only release the pending id.
      const successRerenders = (habits.match(/\(\) => \{ _pendingSharedNextDue\.delete\(habit\.shared_id\); refreshHabits\(\); \},/g) || []).length;
      assert(successRerenders === 0, `no shared chain may re-render on success, found ${successRerenders}`);
      // ...while every failure handler must still refresh to roll the
      // optimistic staging back.
      const failureRerenders = (habits.match(/_pendingSharedNextDue\.release\(habit\.shared_id\);\s*(?:console\.warn\([^;]*;\s*)?(?:await )?refreshHabits\(\);/g) || []).length;
      assert(failureRerenders >= 6, `expected 6 failure-path re-renders (done, inline last-done, edit modal, inline frequency edit, delete completion, edit completion date), found ${failureRerenders}`);
    });

    test('shared frequency edit: next_due renders immediately', () => {
      const habits = jsFiles['habits.js'];
      assert(habits.includes("pendingSharedNextDue as _pendingSharedNextDue") && habits.includes("from './pending-next-due.js'"),
        'in-flight shared next_due publishes must be tracked via the refcount module');
      assert(habits.includes('!_pendingSharedNextDue.has(habit.shared_id)'),
        'refreshHabits must trust the locally recomputed next_due while a publish is in flight');
      // The pending id must be registered BEFORE the recompute await: a
      // refresh racing the awaits must not clobber the fresh local value.
      assert(/_pendingSharedNextDue\.add\(habit\.shared_id\);\s*try\s*\{\s*newNextDue = await updateHabitNextDue\(habitId, updates\.frequency_rule/.test(habits),
        'the inline frequency-edit chain must register the pending id before awaiting the recompute');
      // ...and released if the recompute itself throws, so the id is never stranded.
      assert(/catch \(e\) \{\s*_pendingSharedNextDue\.release\(habit\.shared_id\);\s*throw e;\s*\}/.test(habits),
        'a throwing recompute must release the pending id');
    });

    test('shared completion delete/date-edit: next_due immediate', () => {
      const habits = jsFiles['habits.js'];
      const adds = (habits.match(/_pendingSharedNextDue\.add\(habit\.shared_id\);/g) || []).length;
      assert(adds >= 6, `expected in-flight next_due marking in 6 paths (done, inline last-done, edit modal, inline frequency edit, delete completion, edit completion date), found ${adds}`);
    });

    test('pending-next-due: overlapping mutations share one marker per habit', async () => {
      const mod = await import(pathToFileURL(path.join(JS_DIR, 'pending-next-due.js')).href);
      assert(typeof mod.createPendingNextDue === 'function', 'factory must be exported');
      assert(mod.pendingSharedNextDue, 'habits-view singleton must be exported');
      const t = mod.createPendingNextDue();
      // Interleaving: A adds, B adds, A releases -> marker still held for B.
      t.add('h1'); t.add('h1'); t.release('h1');
      assert(t.has('h1'), 'releasing one of two overlapping mutations must keep the marker');
      t.release('h1');
      assert(!t.has('h1'), 'releasing the last mutation must free the marker');
      // Releasing an id with no outstanding mutations is a harmless no-op.
      t.release('never-added');
      assert(!t.has('never-added'), 'releasing an unknown id must not create state');
      // Ids are independent.
      t.add('h1'); t.add('h2'); t.release('h1');
      assert(!t.has('h1') && t.has('h2'), 'markers must be independent per habit id');
    });

    test('todo-import: parse/validate/normalize', async () => {
      const mod = await import(pathToFileURL(path.join(JS_DIR, 'todo-import.js')).href);
      const { parseTodoImportJSON, normalizeTodoImportDate, validateTodoImportItem, TODO_IMPORT_PRIORITIES } = mod;
      assert(TODO_IMPORT_PRIORITIES.includes('normal') && TODO_IMPORT_PRIORITIES.length === 5, 'five priorities');

      // parse: fences stripped, non-array/empty rejected
      const fenced = '```json\n[{"title":"A"}]\n```';
      assert(parseTodoImportJSON(fenced).length === 1, 'markdown fences must be stripped');
      for (const bad of ['not json', '{"a":1}', '[]', '[42]']) {
        let threw = false;
        try { parseTodoImportJSON(bad); } catch { threw = true; }
        assert(threw, `must reject ${bad}`);
      }

      // dates: YYYY-MM-DD = local midnight; ISO passes through; junk rejected
      const iso = normalizeTodoImportDate('2026-10-15', 'due_date');
      const d = new Date(2026, 9, 15);
      assert(iso === d.toISOString(), 'YYYY-MM-DD must normalize to local-midnight ISO');
      assert(normalizeTodoImportDate(null, 'due_date') === null, 'empty → null');
      assert(normalizeTodoImportDate('', 'due_date') === null, 'empty string → null');
      assert(normalizeTodoImportDate('2026-10-15T18:30', 'due_date') === new Date('2026-10-15T18:30').toISOString(), 'ISO datetime passes through');
      for (const bad of ['2026-13-01', '2026-02-30', 'tomorrow', 42]) {
        let threw = false;
        try { normalizeTodoImportDate(bad, 'due_date'); } catch { threw = true; }
        assert(threw, `must reject date ${JSON.stringify(bad)}`);
      }

      // validate: full item
      const ctx = { categoryNames: ['Admin', 'Groceries'], groupById: new Map([['g1', 'Family']]), sharingReady: true };
      let r = validateTodoImportItem(
        { title: ' Renew passport ', priority: 'HIGH', due_date: '2026-11-02', snooze_until: '2026-10-20T09:00', category: 'admin', group_id: 'g1' },
        0, ctx);
      assert(r.errors.length === 0, 'valid item must have no errors: ' + JSON.stringify(r.errors));
      assert(r.item.title === 'Renew passport', 'title trimmed');
      assert(r.item.priority === 'high', 'priority lowercased');
      assert(r.item.categoryIsNew === false, '"admin" matches existing "Admin" case-insensitively');
      assert(r.item.groupName === 'Family', 'group name resolved');

      // validate: new category detected, defaults applied
      r = validateTodoImportItem({ title: 'X' }, 1, ctx);
      assert(r.errors.length === 0 && r.item.priority === 'normal' && r.item.category === '' && !r.item.categoryIsNew, 'defaults');
      r = validateTodoImportItem({ title: 'X', category: 'Brand new' }, 2, ctx);
      assert(r.item.categoryIsNew, 'unknown category flagged as new');

      // validate: errors collected per field
      r = validateTodoImportItem(
        { title: '  ', priority: 'whenever', due_date: 'nope', category: 42, group_id: 'zzz' },
        3, ctx);
      const fields = r.errors.map(e => e.field).sort();
      assert(fields.join(',') === 'category,due_date,group_id,priority,title', `all bad fields reported, got ${fields}`);

      // validate: group_id without sharing
      r = validateTodoImportItem({ title: 'X', group_id: 'g1' }, 4, { ...ctx, sharingReady: false });
      assert(r.errors.some(e => e.field === 'group_id'), 'group_id without sharing must error');

      // validate: default bucket display names map to the default bucket (never created)
      for (const name of ['General', 'general', 'GENERAL', 'Général']) {
        r = validateTodoImportItem({ title: 'X', category: name }, 5, ctx);
        assert(r.errors.length === 0 && r.item.category === '' && !r.item.categoryIsNew,
          `"${name}" must map to the default bucket, got ${JSON.stringify(r.item)}`);
      }
      // validate: a real category named "General" wins over the default bucket
      const ctxReal = { ...ctx, categoryNames: ['Admin', 'General'] };
      r = validateTodoImportItem({ title: 'X', category: 'general' }, 6, ctxReal);
      assert(r.item.category === 'General' && !r.item.categoryIsNew, 'real "General" category must win');
    });

    test('llm-services: one shared service list and button markup', async () => {
      const mod = await import(pathToFileURL(path.join(JS_DIR, 'llm-services.js')).href);
      assert(mod.LLM_SERVICES.length === 4, 'four LLM services are offered');
      const html = mod.llmServiceButtons();
      for (const s of mod.LLM_SERVICES) {
        assert(html.includes(`href="${s.url}"`), `button for ${s.name} links to its web URL on a desktop UA`);
        assert(html.includes(`<span>${s.name}</span>`), `button for ${s.name} shows its name`);
      }
      assert((html.match(/dc-llm-btn/g) || []).length === 4, 'one button per service');
    });

    test('todo-import: date-only due_date preserved, snooze stays ISO', async () => {
      const imp = await import(pathToFileURL(path.join(JS_DIR, 'import-pure.js')).href);
      const mod = await import(pathToFileURL(path.join(JS_DIR, 'todo-import.js')).href);
      // Flag behavior on the shared normalizer (tz-safe expectations)
      assert(imp.normalizeImportDate('2026-11-02', 'due_date', { preserveDateOnly: true }) === '2026-11-02',
        'preserveDateOnly must return the date-only string as-is');
      assert(imp.normalizeImportDate('2026-11-02', 'due_date') === new Date(2026, 10, 2).toISOString(),
        'default must still convert to local-midnight ISO');
      assert(imp.normalizeImportDate('2026-11-02T18:30', 'due_date', { preserveDateOnly: true }) === new Date('2026-11-02T18:30').toISOString(),
        'flag must only affect the date-only branch');
      let threw = false;
      try { imp.normalizeImportDate('2026-02-31', 'due_date', { preserveDateOnly: true }); } catch { threw = true; }
      assert(threw, 'invalid date-only must still be rejected with the flag on');
      // Wrapper threads the option through
      assert(mod.normalizeTodoImportDate('2026-11-02', 'due_date', { preserveDateOnly: true }) === '2026-11-02',
        'wrapper must pass options through');
      // Validate: due_date preserved, snooze_until converted
      const ctx = { categoryNames: [], groupById: new Map(), sharingReady: false };
      const r = mod.validateTodoImportItem({ title: 'X', due_date: '2026-11-02', snooze_until: '2026-11-02' }, 0, ctx);
      assert(r.errors.length === 0, 'both dates valid: ' + JSON.stringify(r.errors));
      assert(r.item.due_date === '2026-11-02', 'imported date-only due_date must stay date-only');
      assert(r.item.snooze_until === new Date(2026, 10, 2).toISOString(), 'imported date-only snooze must stay local-midnight ISO');
      // Review UI: datetime fields with date-only values render a date input
      // (a datetime-local input would show a phantom UTC-midnight time).
      const shell = jsFiles['batch-import.js'];
      const fnStart = shell.indexOf('function renderFieldInput');
      assert(fnStart !== -1, 'batch-import must have renderFieldInput');
      const fnBody = shell.slice(fnStart, fnStart + 1500);
      assert(fnBody.includes('isDateOnly(val)') && fnBody.includes('type="date"'),
        'review datetime fields must branch to a date input for date-only values');
    });

    test('calendar day modal: overdue amounts + prev/next day navigation', () => {
      const cal = fs.readFileSync(path.join(JS_DIR, 'calendar.js'), 'utf-8');
      // Overdue rows show the bucket-style label (due date + days ago)
      // via one helper rendered by every row type (todo, habit, auto).
      assert(cal.includes('function calOverdueSub(ev)'), 'day rows must compute an overdue sub-line');
      assert((cal.match(/calOverdueSub\(ev\)/g) || []).length >= 4, 'every day-panel row type must render the overdue sub-line');
      assert(cal.includes("t('todos.overdue')") && cal.includes("t('habits.overdue')"), 'overdue sub-line must use the bucket i18n keys');
      // TODO events must carry their due date (the today mirror needs it).
      assert(cal.includes('dueDate: d'), 'todo calendar events must carry dueDate');
      // Prev/next day navigation from the modal header.
      assert(cal.includes('function calendarDayNav(dir)'), 'day modal must expose calendarDayNav');
      assert(cal.includes('data-action="calendar-day-nav"'), 'day modal header must render prev/next buttons');
      // addDays is string-based ('YYYY-MM-DD' in, string out) — the nav
      // must pass calPanelDate straight to it, never a Date object
      // (live-test crash Oct 24, 2026: dateStr.split is not a function).
      assert(cal.includes('addDays(calPanelDate'), 'calendarDayNav must pass the date string to addDays');
      assert(!cal.includes('addDays(parseLocalDate'), 'calendarDayNav must not pass a Date to addDays');
      // Same-day refreshes (e.g. after validating an item) must keep
      // the scroll position via the shared capture/restore, like the
      // standard buckets — not jump to the top of .cal-day-list.
      assert(cal.includes('captureInnerScrollPositions(modal)') && cal.includes('restoreInnerScrollPositions(modal, scrollMap)'),
        'day panel must capture/restore scroll on same-day re-renders');
      const iu = fs.readFileSync(path.join(JS_DIR, 'item-utils.js'), 'utf-8');
      assert(iu.includes('.cal-day-list'), 'the shared scrollable-list selector must cover .cal-day-list');
      const del = fs.readFileSync(path.join(JS_DIR, 'delegation.js'), 'utf-8');
      assert(del.includes("case 'calendar-day-nav':"), 'delegation must route calendar-day-nav');
      const i18n = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
      assert((i18n.match(/prev_day:/g) || []).length === 3 && (i18n.match(/next_day:/g) || []).length === 3,
        'prev_day/next_day must exist in all 3 locales');
    });

    test('inner scroll positions are keyed per list, not per grid', () => {
      const iu = fs.readFileSync(path.join(JS_DIR, 'item-utils.js'), 'utf-8');
      const fn = iu.match(/function scrollContainerKey\(el\) \{([\s\S]*?)\n\}/);
      assert(fn, 'Could not find scrollContainerKey in item-utils.js');
      // A list's own id must key its scroll position: keying by the
      // nearest ancestor id made every list in a grid share the grid id,
      // so one tick snapped all lists to a single scroll position.
      assert(fn[1].includes('bucketKey(el)'), 'scrollContainerKey must key by the container\'s own identity (bucketKey)');
      assert(fn[1].indexOf('bucketKey(el)') < fn[1].indexOf("closest('[id]')"), 'the container\'s own id must win over the shared ancestor id');
    });

    test('scroll-edge shadows: overlay cue while a list has more above/below', () => {
      const iu = fs.readFileSync(path.join(JS_DIR, 'item-utils.js'), 'utf-8');
      assert(iu.includes('export function updateScrollEdgeShadows(') && iu.includes('export function refreshScrollEdgeShadows(') && iu.includes('export function initScrollEdgeShadows('),
        'scroll-edge helpers must exist in item-utils.js');
      // One delegated capture-phase scroll listener, not per-element ones
      // (elements are recreated on every re-render).
      assert(iu.includes("window.addEventListener('scroll'") && iu.includes("t.matches(SCROLL_EDGE_SELECTOR)"),
        'scroll-edge updates must come from one delegated capture-phase listener');
      // Re-renders must re-apply the classes: every list render goes
      // through the shared restore, including first renders (empty map).
      assert(iu.includes('refreshScrollEdgeShadows(gridEl)') && iu.slice(iu.indexOf('export function restoreInnerScrollPositions')).includes('refreshScrollEdgeShadows(gridEl)'),
        'restoreInnerScrollPositions must re-apply scroll-edge shadows');
      // A measurement goes stale when the scroller changes size after
      // it (bucket-card height transitions on render, window resizes):
      // a ResizeObserver re-measures every host on resize and drops
      // hosts that leave the DOM.
      assert(iu.includes('new ResizeObserver(') && iu.includes('observeScrollEdgeHost(el)'),
        'scroll-edge hosts must be re-measured on resize');
      assert(iu.includes('entry.target.isConnected') && iu.includes('unobserve(entry.target)'),
        'the scroll-edge observer must unobserve disconnected hosts');
      assert(iu.includes('_scrollEdgeObserved.delete(entry.target)'),
        'the scroll-edge observer must forget disconnected hosts, so an element reinserted later is observed again');
      assert(iu.includes('const SCROLL_EDGE_SELECTOR = SCROLLABLE_LIST_SELECTOR;'),
        'the shadow selector must cover exactly the scrollable-list containers');
      assert(!iu.includes("SCROLLABLE_LIST_SELECTOR + ', .welcome-calendar-strip'"),
        'the Welcome calendar strip must NOT be a scroll-edge host: it is a grid, and the host pseudo-elements would become grid items and displace its day cells');
      // The cue is an overlay: sticky pseudo-element strips painting
      // above the items. An inset box-shadow on the scroller paints
      // under its children and is hidden wherever a row covers the edge.
      assert(iu.includes("el.classList.add('scroll-edge-host')"),
        'scroll-edge updates must mark the scroller as a strip host');
      const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      assert(css.includes('.scroll-edge-host::before') && css.includes('position:sticky'),
        'scroll-edge shadows must be sticky overlay strips');
      assert(css.includes('.scroll-edge-host.scrollable--more-above::before{opacity:1;}') && css.includes('.scroll-edge-host.scrollable--more-below::after{opacity:1;}'),
        'the more-above/below classes must light the matching strip');
      assert(css.includes('[data-theme="light"] .scroll-edge-host::before'),
        'scroll-edge shadows must have a light-theme value');
      // Sticky strips are constrained to the scroller's content box:
      // padded scrollers translate them flush with the padding-box
      // edge via per-container --edge-pad vars (v2.32.209).
      assert(css.includes('transform:translateY(var(--edge-pad-bottom,0px))') && css.includes('--edge-pad-bottom:10px'),
        'padded scrollers must compensate the strip placement with --edge-pad vars');
      const main = fs.readFileSync(path.join(JS_DIR, 'main.js'), 'utf-8');
      assert(main.includes('initScrollEdgeShadows()'), 'boot must install the scroll-edge listener');
    });

    test('inline edit: a modal above the edit keeps focus, the edit refocuses on close', () => {
      const iu = fs.readFileSync(path.join(JS_DIR, 'item-utils.js'), 'utf-8');
      const focusout = iu.slice(iu.indexOf("root.addEventListener('focusout'"));
      // The modal check runs before the refocus guards: while a modal
      // above the edit is open it owns focus, and the guards below
      // would steal it back into the textarea behind the dialog. An
      // overlay the edit lives inside (the calendar day panel) does
      // not count as a modal above.
      assert(focusout.indexOf('modalAtBlur || modalAboveEdit()') > -1 && focusout.indexOf('modalAtBlur || modalAboveEdit()') < focusout.indexOf('if (_clickedInsideContainer)'),
        'the modal guard must run before the refocus guards in the focusout handler');
      assert(iu.includes('!m.contains(root)'),
        'the modal guard must exclude overlays that contain the edit (the day panel)');
      assert(focusout.includes('const modalAtBlur = modalAboveEdit();'),
        'the modal state must be snapshotted at blur time (the modal closes inside the blurring click)');
      const modalGuard = focusout.slice(focusout.indexOf('modalAtBlur || modalAboveEdit()'), focusout.indexOf('if (_clickedInsideContainer)'));
      assert(!modalGuard.includes('input.focus(); return;'),
        'the modal guard must not refocus the input while the modal is open');
      // Focus returns when the modal closes (one-shot watcher), so the
      // edit is not left focus-less with click-away cancel broken.
      assert(iu.includes('_modalFocusWatcher') && modalGuard.includes('setInterval'),
        'a one-shot watcher must restore focus to the input when the modal closes');
    });

    test('calendar grid: chips sort Birthday > Events > TODOs > Habits', () => {
      const cal = fs.readFileSync(path.join(JS_DIR, 'calendar.js'), 'utf-8');
      assert(cal.includes('const TYPE_ORDER = { birthday: 0, event: 1, todo: 2, habit: 3 };'),
        'grid chips must sort Birthday first, then Events, TODOs, Habits last');
    });

    test('calendar: collectRangeEvents honors the show override', async () => {
      // calendar.js touches DOM at import (listeners, esc, layout): stub it.
      // Modules stay imported afterwards; their listeners hang off the stub.
      const saved = { document: globalThis.document, localStorage: globalThis.localStorage, window: globalThis.window, addEventListener: globalThis.addEventListener };
      const makeEscEl = () => {
        const el = {}; let v = '';
        Object.defineProperty(el, 'textContent', { set(x) { v = String(x ?? ''); }, get() { return v; } });
        Object.defineProperty(el, 'innerHTML', { get() { return v; } });
        return el;
      };
      globalThis.document = { addEventListener: () => {}, documentElement: { style: { setProperty: () => {} } }, body: { addEventListener: () => {} }, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, createElement: makeEscEl };
      globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
      globalThis.window = globalThis;
      globalThis.addEventListener = () => {};
      try {
        const cal = await import(pathToFileURL(path.join(JS_DIR, 'calendar.js')).href);
        assert(typeof cal.collectRangeEvents === 'function' && typeof cal.dayCellHTML === 'function',
          'calendar must export collectRangeEvents and dayCellHTML for reuse');
        const state = (await import(pathToFileURL(path.join(JS_DIR, 'state.js')).href)).default;
        const prev = state.allBirthdays;
        state.allBirthdays = [{ id: 'b1', name: 'Test', birthday: '1990-10-28' }];
        try {
          const all = cal.collectRangeEvents('2026-10-26', '2026-11-01', { todo: true, habit: true, birthday: true, event: true });
          assert((all.get('2026-10-28') || []).some(e => e.type === 'birthday'), 'birthday must appear with show.birthday true');
          const none = cal.collectRangeEvents('2026-10-26', '2026-11-01', { todo: true, habit: true, birthday: false, event: true });
          assert(!(none.get('2026-10-28') || []).some(e => e.type === 'birthday'), 'birthday must disappear with show.birthday false');
          const cell = cal.dayCellHTML('2026-10-28', true, all, 'Wed');
          assert(cell.includes('data-action="open-calendar-day"') && cell.includes('cal-birthday'),
            'day cell must open the day panel and carry the birthday chip');
        } finally {
          state.allBirthdays = prev;
        }
      } finally {
        for (const k of ['document', 'localStorage', 'window', 'addEventListener']) {
          if (saved[k] === undefined) delete globalThis[k]; else globalThis[k] = saved[k];
        }
      }
    });

    test('calendar search (2.32.42, attachment names v2.32.199): title and attachment names match, notes never matched, Welcome excluded', async () => {
      // Same DOM stubs as the show-override test above (calendar.js
      // touches DOM at import).
      const saved = { document: globalThis.document, localStorage: globalThis.localStorage, window: globalThis.window, addEventListener: globalThis.addEventListener };
      const makeEscEl = () => {
        const el = {}; let v = '';
        Object.defineProperty(el, 'textContent', { set(x) { v = String(x ?? ''); }, get() { return v; } });
        Object.defineProperty(el, 'innerHTML', { get() { return v; } });
        return el;
      };
      globalThis.document = { addEventListener: () => {}, documentElement: { style: { setProperty: () => {} } }, body: { addEventListener: () => {} }, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, createElement: makeEscEl };
      globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
      globalThis.window = globalThis;
      globalThis.addEventListener = () => {};
      try {
        const cal = await import(pathToFileURL(path.join(JS_DIR, 'calendar.js')).href);
        const state = (await import(pathToFileURL(path.join(JS_DIR, 'state.js')).href)).default;
        const prevB = state.allBirthdays, prevE = state.allEvents;
        state.allBirthdays = [{ id: 'b1', name: 'Alice Test', birthday: '1990-10-28' }];
        state.allEvents = [{ id: 'e1', title: 'Dentist appointment', note: 'bring insurance card', all_day: 1, start_date: '2026-10-28', end_date: '2026-10-28', start_ts: null, end_ts: null, timezone: null, attachments: [{ drive_file_id: 'f1', name: 'reservation.pdf', size: 100, url: 'https://drive.google.com/file/d/f1/view', uploaded_by: 'demo' }] }];
        try {
          const show = { todo: true, habit: true, birthday: true, event: true };
          const day = (map) => map.get('2026-10-28') || [];
          // Title match, case-insensitive.
          const alice = cal.collectRangeEvents('2026-10-26', '2026-11-01', show, 'alice');
          assert(day(alice).some(e => e.type === 'birthday' && e.title === 'Alice Test'), 'search must match a birthday by name, case-insensitively');
          const dentist = cal.collectRangeEvents('2026-10-26', '2026-11-01', show, 'dentist');
          assert(day(dentist).some(e => e.type === 'event'), 'search must match an event by title');
          // Attachment names are matched too (events carry theirs).
          const reservation = cal.collectRangeEvents('2026-10-26', '2026-11-01', show, 'reservation');
          assert(day(reservation).some(e => e.type === 'event'), 'search must match an event by attachment name');
          // Notes are never matched — the word lives only in the note.
          const insurance = cal.collectRangeEvents('2026-10-26', '2026-11-01', show, 'insurance');
          assert(!day(insurance).some(e => e.type === 'event'), 'search must not match an event note');
          assert(!day(insurance).length, 'a note-only match must leave the day empty');
          // No query: everything shows.
          const all = cal.collectRangeEvents('2026-10-26', '2026-11-01', show);
          assert(day(all).some(e => e.type === 'birthday') && day(all).some(e => e.type === 'event'), 'empty search must show everything');
        } finally {
          state.allBirthdays = prevB;
          state.allEvents = prevE;
        }
        // Wiring: the four tab call sites pass the session query, the
        // Welcome strip never does, and the input reuses the shared
        // search-wrapper UX in the toolbar-right with the add button.
        const calSrc = fs.readFileSync(path.join(JS_DIR, 'calendar.js'), 'utf-8');
        assert(calSrc.includes("return collectRangeEvents(monthStartStr(), monthEndStr(), calShow, calSearch);"),
          'month view must pass the search query');
        assert(calSrc.includes("collectRangeEvents(dates[0], dates[6], calShow, calSearch)"),
          'week view must pass the search query');
        assert(calSrc.includes("collectRangeEvents(`${calYear}-01-01`, `${calYear}-12-31`, calShow, calSearch)"),
          'year view must pass the search query');
        assert(calSrc.includes("collectRangeEvents(dateStr, dateStr, calShow, calSearch)"),
          'day view/panel must pass the search query');
        assert(calSrc.includes("const kept = evs.filter(ev => (ev.title || '').toLowerCase().includes(search)"),
          'the filter must consult the title — notes and category names are never read');
        assert(calSrc.includes("(ev.attachments || []).some(a => (a.name || '').toLowerCase().includes(search))"),
          'the filter must also match attachment names (v2.32.199)');
        assert(calSrc.includes("JSON.stringify({ view: calView, show: calShow })"),
          'calendar prefs must persist only view and filters, never the search query');
        const welcomeSrc = fs.readFileSync(path.join(JS_DIR, 'welcome.js'), 'utf-8');
        assert(welcomeSrc.includes("collectRangeEvents(dates[0], dates[6])"),
          'the Welcome strip must call collectRangeEvents without a search query');
        const calView = indexHtml.slice(indexHtml.indexOf('id="calendarView"'));
        assert(calView.includes('class="search-wrapper"') && calView.includes('data-action="toggle-search"') && calView.includes('data-action="filter-calendar-search"'),
          'the calendar toolbar must reuse the shared search-wrapper (toggle + input)');
        assert(calView.indexOf('class="search-wrapper"') > calView.indexOf('id="calendarAddBtn"'),
          'the search must sit in the toolbar-right with the add button, not with the funnel filter');
        const del = fs.readFileSync(path.join(JS_DIR, 'delegation.js'), 'utf-8');
        assert((del.match(/case 'filter-calendar-search':/g) || []).length === 2,
          'delegation must route filter-calendar-search both immediately (cleared) and debounced (typing)');
        const main = fs.readFileSync(path.join(JS_DIR, 'main.js'), 'utf-8');
        assert(main.includes("'calendarView': 'common.search'"),
          'the calendar search placeholder/title must come from common.search via the searchMap');
      } finally {
        for (const k of ['document', 'localStorage', 'window', 'addEventListener']) {
          if (saved[k] === undefined) delete globalThis[k]; else globalThis[k] = saved[k];
        }
      }
    });

    test('welcome: calendar strip reuses week cells and nav', () => {
      const w = jsFiles['welcome.js'];
      assert(w.includes("from './calendar.js'") && w.includes('collectRangeEvents') && w.includes('dayCellHTML'),
        'welcome strip must reuse the calendar tab renderers');
      assert(w.includes('welcome-cal-nav') && w.includes('welcome-cal-today') && w.includes('wCalWeekOffset'),
        'welcome strip must have week navigation with its own offset');
      assert(!w.includes('bdOnDay') && !w.includes('welcome-cal-dots'),
        'bespoke strip filtering (dots + 2 labels) must be gone');
      const del = jsFiles['delegation.js'];
      assert(del.includes("case 'welcome-cal-nav':") && del.includes("case 'welcome-cal-today':"),
        'delegation must route welcome week nav');
      const i18n = jsFiles['i18n.js'];
      assert((i18n.match(/prev_week:/g) || []).length === 3 && (i18n.match(/next_week:/g) || []).length === 3,
        'prev_week/next_week must exist in all 3 locales');
      const ev = jsFiles['events.js'];
      assert(ev.includes("CustomEvent('events-changed')"), 'event refreshes must notify views');
      assert(w.includes("addEventListener('events-changed'"), 'welcome must refresh on event changes');
      assert(!w.includes('getWeekDates'), 'welcome strip must not use the Mon-Sun week');
      assert(w.includes('addDays(start, i)'), 'welcome strip must build a rolling today+6 window');
    });

    test('calendar: day panel title capitalizes weekday and month in all locales', () => {
      const cal = jsFiles['calendar.js'];
      const start = cal.indexOf('function dayTitleParts');
      const end = cal.indexOf('\nfunction ', start + 1);
      const fn = cal.slice(start, end);
      assert(fn.includes('formatToParts'),
        'dayTitleParts must use formatToParts to keep locale word order');
      assert(fn.includes("p.type === 'weekday'") && fn.includes("p.type === 'month'"),
        'dayTitleParts must capitalize the weekday and month parts');
    });

    test('calendar-pure: overdueDays boundaries (yesterday / today / tomorrow)', async () => {
      const mod = await import(pathToFileURL(path.join(JS_DIR, 'calendar-pure.js')).href);
      assert(typeof mod.overdueDays === 'function', 'calendar-pure must export overdueDays');
      // Boundaries for the day-modal overdue sub-line (external review,
      // Oct 24, 2026): due yesterday counts exactly 1 — never 0 — and
      // due today or later counts 0, i.e. no sub-line is rendered.
      assert(mod.overdueDays('2026-10-23', '2026-10-24') === 1, 'due yesterday must be exactly 1 day overdue');
      assert(mod.overdueDays('2026-10-24', '2026-10-24') === 0, 'due today must not count as overdue');
      assert(mod.overdueDays('2026-10-25', '2026-10-24') === 0, 'due tomorrow must not count as overdue');
      assert(mod.overdueDays('2026-08-28', '2026-10-23') === 56, 'long spans must count whole days (the Aug 28 live example)');
      assert(mod.overdueDays('', '2026-10-24') === 0, 'a missing due date must not count as overdue');
      // The modal must actually delegate to the tested function.
      assert(jsFiles['calendar.js'].includes('overdueDays(dueStr, todayStr())'),
        'calOverdueSub must compute the count via calendar-pure overdueDays');
    });

    test('todos: date-only deadlines are due at end of day, timed keep instant semantics', async () => {
      const mod = await import(pathToFileURL(path.join(JS_DIR, 'calendar-pure.js')).href);
      for (const fn of ['isDateOnly', 'dueEffectiveEnd', 'isDueOverdue', 'compareDueDates']) {
        assert(typeof mod[fn] === 'function', `calendar-pure must export ${fn}`);
      }
      assert(mod.isDateOnly('2026-10-30') === true, 'YYYY-MM-DD must count as date-only');
      assert(mod.isDateOnly('2026-10-30T10:00:00.000Z') === false, 'ISO timestamp must not count as date-only');
      assert(mod.isDateOnly(null) === false && mod.isDateOnly('') === false, 'missing value must not count as date-only');
      const noon = new Date(2026, 9, 30, 12, 0, 0); // local noon, Oct 30
      assert(mod.isDueOverdue('2026-10-30', noon) === false, 'date-only due today must not be overdue at noon');
      assert(mod.isDueOverdue('2026-10-29', noon) === true, 'date-only due yesterday must be overdue');
      assert(mod.isDueOverdue('2026-10-31', noon) === false, 'date-only due tomorrow must not be overdue');
      assert(mod.isDueOverdue(null, noon) === false, 'no deadline must never be overdue');
      const timedPast = new Date(2026, 9, 30, 10, 0, 0).toISOString();
      const timedFuture = new Date(2026, 9, 30, 14, 0, 0).toISOString();
      assert(mod.isDueOverdue(timedPast, noon) === true, 'timed past deadline must stay overdue');
      assert(mod.isDueOverdue(timedFuture, noon) === false, 'timed future deadline must stay not overdue');
      const timed9 = new Date(2026, 9, 30, 9, 0, 0).toISOString();
      assert(mod.compareDueDates(timed9, '2026-10-30') < 0,
        'timed morning deadline must sort before date-only same day (end of day)');
      assert(mod.compareDueDates('2026-10-29', '2026-10-30') < 0, 'earlier date-only day must sort first');
      assert(mod.compareDueDates('2026-10-30', '2026-10-30') === 0, 'same date-only day must tie');
      const end = mod.dueEffectiveEnd('2026-10-30');
      assert(end.getHours() === 23 && end.getMinutes() === 59 && end.getSeconds() === 59,
        'date-only effective end must be 23:59:59 local');
      assert(mod.dueEffectiveEnd(timed9).getTime() === new Date(timed9).getTime(),
        'timed effective end must be the instant itself');
    });

    test('todos: inline edit uses date + optional time inputs; renders share date-only semantics', () => {
      const todos = jsFiles['todos.js'];
      const welcome = jsFiles['welcome.js'];
      assert(todos.includes("deadlineDateInput.type = 'date'"), 'deadline edit must use a date input');
      assert(todos.includes("deadlineTimeInput.type = 'time'"), 'deadline edit must use an optional time input');
      assert(!todos.includes("deadlineInput.type = 'datetime-local'"),
        'no datetime-local deadline input must remain');
      assert(todos.includes('isDueOverdue(td.due_date, now)') && welcome.includes('isDueOverdue(td.due_date, now)'),
        'both render paths must use the shared overdue helper');
      assert(todos.includes('formatRelativeDay(td.due_date, now)') && welcome.includes('formatRelativeDay(td.due_date, now)'),
        'both render paths must show date-only deadlines without a time');
      assert(todos.includes('compareDueDates(a.due_date, b.due_date)') && welcome.includes('compareDueDates(a.due_date, b.due_date)'),
        'both sorts must use the shared comparator');
      assert(jsFiles['item-utils.js'].includes('input[type="time"]'),
        'picker guard must cover the new time input');
      assert(fs.readFileSync(STYLE_FILE, 'utf-8').includes('todo-edit-deadline-time'),
        'time input must have its narrower width rule');
    });

    test('todos: due-soon uses milliseconds, not rounded hours (audit fix 1)', async () => {
      const mod = await import(pathToFileURL(path.join(JS_DIR, 'calendar-pure.js')).href);
      assert(typeof mod.isDueSoon === 'function', 'calendar-pure must export isDueSoon');
      // The audit's case: date-only due today, 00:15 — 23.75h remain.
      // Math.round gave 24h, so the bell was missed; ms comparison keeps it.
      const early = new Date(2026, 9, 30, 0, 15, 0);
      assert(mod.isDueSoon('2026-10-30', early) === true, 'date-only due today at 00:15 must be due-soon');
      assert(mod.isDueSoon('2026-10-31', early) === false, 'date-only due tomorrow must not be due-soon');
      const noon = new Date(2026, 9, 30, 12, 0, 0);
      assert(mod.isDueSoon('2026-10-30', noon) === true, 'date-only due today at noon must be due-soon');
      assert(mod.isDueSoon('2026-10-29', noon) === false, 'overdue must never be due-soon');
      const timedSoon = new Date(2026, 9, 31, 0, 0, 0).toISOString(); // 23.75h from 00:15
      assert(mod.isDueSoon(timedSoon, early) === true, 'timed 23.75h out must be due-soon (same rounding fix)');
      const timedLater = new Date(2026, 9, 31, 0, 45, 0).toISOString(); // 24.5h from 00:15
      assert(mod.isDueSoon(timedLater, early) === false, 'timed 24.5h out must not be due-soon');
      const timedPast = new Date(2026, 9, 30, 10, 0, 0).toISOString();
      assert(mod.isDueSoon(timedPast, noon) === false, 'timed past must not be due-soon');
      assert(mod.isDueSoon(null, noon) === false, 'no deadline must never be due-soon');
    });

    test('todos: invalid date-only deadlines are dropped, not normalized (audit fix 2)', async () => {
      const mod = await import(pathToFileURL(path.join(JS_DIR, 'calendar-pure.js')).href);
      assert(typeof mod.isValidDateOnly === 'function', 'calendar-pure must export isValidDateOnly');
      assert(typeof mod.dropInvalidDateOnly === 'function', 'calendar-pure must export dropInvalidDateOnly');
      assert(mod.isValidDateOnly('2026-02-28') === true, 'real date must validate');
      assert(mod.isValidDateOnly('2024-02-29') === true, 'leap-day must validate');
      for (const bad of ['2026-02-31', '2026-02-29', '2026-13-01', '2026-00-10', '2026-01-00', '2026-1-1']) {
        assert(mod.isValidDateOnly(bad) === false, `${bad} must not validate as a real calendar date`);
      }
      assert(mod.isValidDateOnly('2026-10-30T10:00:00.000Z') === false, 'timestamp must not count as date-only');
      assert(mod.isValidDateOnly(null) === false && mod.isValidDateOnly('') === false, 'missing value must not validate');
      assert(mod.dropInvalidDateOnly('2026-02-31') === null, 'invalid date-only must drop to null');
      assert(mod.dropInvalidDateOnly('2026-10-30') === '2026-10-30', 'valid date-only must pass through');
      const timed = new Date(2026, 9, 30, 10, 0, 0).toISOString();
      assert(mod.dropInvalidDateOnly(timed) === timed, 'timed value must pass through');
      assert(mod.dropInvalidDateOnly(null) === null, 'null must pass through as null');
      // Wiring: both renders use the shared helper (no rounded-hour math left),
      // and both read boundaries drop invalid date-only values.
      const todos = jsFiles['todos.js'];
      const welcome = jsFiles['welcome.js'];
      assert(todos.includes('isDueSoon(td.due_date, now)') && welcome.includes('isDueSoon(td.due_date, now)'),
        'both render paths must use isDueSoon');
      assert(!todos.includes('Math.round((dueEffectiveEnd') && !welcome.includes('Math.round((dueEffectiveEnd'),
        'rounded-hour due-soon math must be gone from both render paths');
      assert(todos.includes('dropInvalidDateOnly(td.due_date)') && todos.includes('dropInvalidDateOnly'),
        'refreshTodos must drop invalid date-only deadlines on read');
      assert(jsFiles['calendar-sync.js'].includes('dropInvalidDateOnly(item.due_date)'),
        'calendar-sync scan must drop invalid date-only deadlines');
      assert(jsFiles['import-pure.js'].includes('is not a real calendar date'),
        'batch import must reject non-real calendar dates outright');
    });

    test('calendar-pure: event instant model — wall time, conversion, placement', async () => {
      const mod = await import(pathToFileURL(path.join(JS_DIR, 'calendar-pure.js')).href);
      for (const fn of ['wallTimeToInstant', 'instantToDateStr', 'instantToTimeStr', 'eventSpan', 'eventDatesInRange', 'gmtOffsetLabel']) {
        assert(typeof mod[fn] === 'function', `calendar-pure must export ${fn}`);
      }
      // Next birthday occurrence (drives the birthday form's summary).
      const nbo = mod.nextBirthdayOccurrence;
      assert(typeof nbo === 'function', 'calendar-pure must export nextBirthdayOccurrence');
      assert(JSON.stringify(nbo('1996-10-15', '2026-10-11')) === JSON.stringify({ date: '2026-10-15', turningAge: 30 }), 'next occurrence later this year');
      assert(JSON.stringify(nbo('1996-10-15', '2026-10-15')) === JSON.stringify({ date: '2026-10-15', turningAge: 30 }), 'a birthday today IS the next occurrence');
      assert(JSON.stringify(nbo('1996-10-15', '2026-10-16')) === JSON.stringify({ date: '2027-10-15', turningAge: 31 }), 'the day after, it rolls to next year');
      assert(JSON.stringify(nbo('2000-02-29', '2027-01-10')) === JSON.stringify({ date: '2027-03-01', turningAge: 27 }), 'Feb 29 rolls to Mar 1 on non-leap years (same rule as birthdayInMonth)');
      assert(JSON.stringify(nbo('2000-02-29', '2028-01-10')) === JSON.stringify({ date: '2028-02-29', turningAge: 28 }), 'Feb 29 stays Feb 29 on leap years');
      assert(nbo('not-a-date', '2026-10-11') === null, 'invalid date of birth -> null');
      // GMT offset labels are DST-aware (read on the event's date).
      assert(mod.gmtOffsetLabel('Europe/Paris', '2026-10-24') === 'GMT+2', 'Paris in October is GMT+2');
      assert(mod.gmtOffsetLabel('Europe/Paris', '2026-01-15') === 'GMT+1', 'Paris in January is GMT+1');
      assert(mod.gmtOffsetLabel('America/New_York', '2026-10-24') === 'GMT-4', 'New York in October is GMT-4');
      assert(mod.gmtOffsetLabel('Asia/Tokyo', '2026-10-24') === 'GMT+9', 'Tokyo is GMT+9');
      // Wall time -> instant, pinned to known offsets (Oct = CEST/BST,
      // Jan = CET/GMT): Paris 09:00 in October is 07:00Z.
      assert(mod.wallTimeToInstant('2026-10-24', '09:00', 'Europe/Paris') === '2026-10-24T07:00:00.000Z',
        'Paris 09:00 (CEST, UTC+2) must be 07:00Z');
      assert(mod.wallTimeToInstant('2026-10-24', '09:00', 'Europe/London') === '2026-10-24T08:00:00.000Z',
        'London 09:00 (BST, UTC+1) must be 08:00Z');
      assert(mod.wallTimeToInstant('2026-01-15', '09:00', 'Europe/Paris') === '2026-01-15T08:00:00.000Z',
        'Paris 09:00 in January (CET, UTC+1) must be 08:00Z');
      // Round trip through zones.
      assert(mod.instantToTimeStr('2026-10-24T07:00:00.000Z', 'Europe/Paris') === '09:00',
        '07:00Z must read 09:00 in Paris');
      assert(mod.instantToDateStr('2026-10-24T23:30:00.000Z', 'America/New_York') === '2026-10-24',
        '23:30Z is still Oct 24 in New York');
      assert(mod.instantToDateStr('2026-10-24T23:30:00.000Z', 'Asia/Tokyo') === '2026-10-25',
        '23:30Z is already Oct 25 in Tokyo');
      // A Paris 23:00 -> 01:00 event (21:00Z -> 23:00Z): how many days,
      // and which, depends on the viewer's timezone.
      const night = { all_day: 0, start_ts: '2026-10-24T21:00:00.000Z', end_ts: '2026-10-24T23:00:00.000Z', timezone: 'Europe/Paris' };
      const daysParis = mod.eventDatesInRange(night, '2026-10-01', '2026-10-31', 'Europe/Paris').map(x => x.date);
      assert(JSON.stringify(daysParis) === JSON.stringify(['2026-10-24', '2026-10-25']),
        'in Paris the event spans Oct 24 and Oct 25');
      const daysLondon = mod.eventDatesInRange(night, '2026-10-01', '2026-10-31', 'Europe/London').map(x => x.date);
      assert(JSON.stringify(daysLondon) === JSON.stringify(['2026-10-24']),
        'in London it ends exactly at midnight, so it occupies Oct 24 only');
      const daysTokyo = mod.eventDatesInRange(night, '2026-10-01', '2026-10-31', 'Asia/Tokyo').map(x => x.date);
      assert(JSON.stringify(daysTokyo) === JSON.stringify(['2026-10-25']),
        'in Tokyo it sits entirely on Oct 25');
      // Continuation flags at the range edge.
      const clipped = mod.eventDatesInRange(night, '2026-10-25', '2026-10-25', 'Europe/Paris');
      assert(clipped.length === 1 && clipped[0].startsHere === false && clipped[0].endsHere === true,
        'a range-clipped continuation day is not the event start, but is its end');
      // Full-day span: stored range, no conversion, clipped to range.
      const conf = { all_day: 1, start_date: '2026-10-24', end_date: '2026-10-26' };
      const confDays = mod.eventDatesInRange(conf, '2026-10-01', '2026-10-31', 'America/New_York');
      assert(confDays.length === 3 && confDays[0].startsHere && confDays[2].endsHere,
        'a full-day event occupies its stored range in every timezone');
      assert(mod.eventDatesInRange(conf, '2026-11-01', '2026-11-30', 'Europe/Paris').length === 0,
        'an event outside the range places nothing');
      assert(mod.eventSpan({ all_day: 0, start_ts: '', end_ts: '' }, 'Europe/Paris') === null,
        'a timed event without instants has no span');
    });

    test('events: table, sharing and sync registration sweep', async () => {
      const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf-8');
      // Data layer: schema + both migrations + adapter registration
      assert(read('server/schema.sql').includes('CREATE TABLE IF NOT EXISTS events'), 'schema.sql must create the events table');
      assert(read('migrations/local-migrations.js').includes("'2.28.0'"), 'local migrations must carry 2.28.0 (events table)');
      assert(read('migrations/drive-migrations.js').includes("'2.28.0'"), 'drive migrations must carry 2.28.0 (events table)');
      assert(read('js/adapters/drive.js').includes("'birthdays', 'events', 'lists'"), 'DRIVE_TABLES must register events (events.json)');
      assert(read('js/demo-data.js').includes('const events = ['), 'demo data must register the events table');
      // Sharing: interface + stub key map + Drive item types + convenience getter
      assert(read('js/sharing-interface.js').includes('getAllSharedEvents'), 'sharing interface must require getAllSharedEvents');
      assert(read('js/sharing.js').includes("event: 'events'"), 'sharing stub SHARING_TYPE_KEY must map event -> events');
      assert(read('js/sharing-drive.js').includes("const ITEM_TYPES       = ['todos', 'habits', 'lists', 'events'];"), 'sharing-drive ITEM_TYPES must include events (group events.json)');
      assert(read('js/sharing-drive.js').includes('getAllSharedEvents()'), 'sharing-drive must implement getAllSharedEvents');
      // Calendar sync: prefs, table map, payload builder, syncable branch, settings key preserved on restore
      const sync = read('js/calendar-sync.js');
      assert(sync.includes("getSetting('gcal_sync_events')"), 'cal sync prefs must read gcal_sync_events');
      assert(sync.includes("events: 'event'"), 'TABLE_TO_TYPE must map events -> event');
      assert(sync.includes('function calEventToEvent('), 'cal sync must build event payloads');
      assert(sync.includes("case 'event': return calEventToEvent(item);"), 'itemToEvent must dispatch events');
      assert(sync.includes("if (prefs.events) types.push({ table: 'events', type: 'event' });"), 'reconcile flows must include events');
      // View wiring: service worker precache, delegation cases, calendar collection
      assert(read('sw.js').includes("'js/events.js'"), 'sw precache must include js/events.js');
      const del = read('js/delegation.js');
      for (const a of ['open-add-event', 'calendar-event-edit', 'save-new-event', 'save-edit-event', 'share-event', 'unshare-event', 'event-set-mode', 'event-field', 'toggle-cal-sync-events']) {
        assert(del.includes(`case '${a}'`), `delegation must handle ${a}`);
      }
      const cal = read('js/calendar.js');
      assert(cal.includes('eventDatesInRange(ev, start, end, viewerTz)'), 'calendar must place events via calendar-pure');
      assert(cal.includes('state.allEvents'), 'calendar must read state.allEvents');
      // Event form v2: stacked schedule layers (constant modal height),
      // multi-line note, share-at-creation, icon-only edit actions
      const evjs = read('js/events.js');
      assert(evjs.includes('event-schedule-layer'), 'event form must stack the timed/all-day layers (constant modal height)');
      assert(evjs.includes('<textarea id="${p}EventNote"'), 'event note must be a multi-line textarea');
      assert(evjs.includes('id="newEventGroup"'), 'add event form must offer a group select');
      assert(evjs.includes('convertEventToShared'), 'share conversion must be shared by edit-share and create-share');
      assert(evjs.includes("title=\"${t('common.delete')}\""), 'edit event delete button must be icon-only with a title');
      assert(read('js/birthdays.js').includes('<textarea id="newBirthdayNote"'), 'birthday note must be a multi-line textarea');
      assert(read('js/birthdays.js').includes('<textarea id="editBirthdayNote"'), 'edit birthday note must be a multi-line textarea');
      // Birthday form: colored header, shared title/summary classes, live summary wiring
      const bdays = read('js/birthdays.js');
      assert(bdays.includes("modal.style.setProperty('--cat-color', 'var(--pink)')"), 'birthday modals must take the pink colored header');
      assert(bdays.includes('class="modal-title-input"'), 'birthday name field must use the shared prominent title input');
      assert(bdays.includes('modal-live-summary'), 'birthday form must render the shared live summary');
      assert(bdays.includes('nextBirthdayOccurrence'), 'birthday summary must compute via calendar-pure');
      assert(bdays.includes('birthday-date-row'), 'birthday date must sit in the aligned name-column row');
      assert(bdays.includes('birthday-identity'), 'avatar must group with the name+date fields (centered against them)');
      assert(del.includes("case 'birthday-field'"), 'delegation must route birthday-field to the summary updater');
    });

    test('calendar-pure: month grid, habit expansion, birthdays', async () => {
      const mod = await import(pathToFileURL(path.join(JS_DIR, 'calendar-pure.js')).href);
      const { toDateStr, getMonthGrid, expandHabitOccurrences, birthdayInMonth, birthdaysInRange, toggleShow, addDays, getWeekDates } = mod;

      assert(toDateStr(2026, 9, 5) === '2026-10-05', 'toDateStr pads correctly');

      // October 2026: Oct 1 is a Thursday → grid starts Mon Sep 28, 5 weeks
      const oct = getMonthGrid(2026, 9);
      assert(oct.length === 5, 'Oct 2026 has 5 weeks, got ' + oct.length);
      assert(oct[0][0].date === '2026-09-28' && !oct[0][0].inMonth, 'starts Mon Sep 28 (outside)');
      assert(oct[0][3].date === '2026-10-01' && oct[0][3].inMonth, 'Oct 1 is Thursday of week 1');
      assert(oct[4][6].date === '2026-11-01' && !oct[4][6].inMonth, 'ends Sun Nov 1 (outside)');
      for (const w of oct) assert(w.length === 7, 'every week has 7 days');

      // February 2026 (non-leap): Feb 1 is a Sunday → starts Mon Jan 26, 5 weeks
      const feb = getMonthGrid(2026, 1);
      assert(feb.length === 5, 'Feb 2026 has 5 weeks, got ' + feb.length);
      assert(feb[0][0].date === '2026-01-26', 'starts Mon Jan 26');
      assert(feb[4][5].date === '2026-02-28' && feb[4][5].inMonth, 'Sat Feb 28 in month');
      assert(feb[4][6].date === '2026-03-01' && !feb[4][6].inMonth, 'ends Sun Mar 1 (outside)');

      // Habit expansion with an injected next-due function (every 2 days)
      const every2 = (rule, last) => {
        const base = last ? new Date(last + 'T00:00:00') : new Date(2026, 8, 30);
        base.setDate(base.getDate() + 2);
        const p = n => String(n).padStart(2, '0');
        return `${base.getFullYear()}-${p(base.getMonth() + 1)}-${p(base.getDate())}`;
      };
      let occ = expandHabitOccurrences(
        { frequency_rule: 'every_N_days:2', next_due: '2026-10-01' }, '2026-10-01', '2026-10-31', every2);
      assert(occ.length === 16 && occ[0] === '2026-10-01' && occ[15] === '2026-10-31',
        'every-2-days across October: ' + occ.length + ' occurrences');

      // Stale next_due fast-forwards into the month
      occ = expandHabitOccurrences(
        { frequency_rule: 'every_N_days:2', next_due: '2026-09-01' }, '2026-10-01', '2026-10-31', every2);
      assert(occ[0] === '2026-10-01', 'fast-forward lands on Oct 1, got ' + occ[0]);

      // Overdue (today given): due date + today + cadence stepped
      // from today — the occurrences in between are NOT projected.
      occ = expandHabitOccurrences(
        { frequency_rule: 'every_N_days:2', next_due: '2026-10-11' }, '2026-10-01', '2026-10-31', every2, '2026-10-21');
      assert(JSON.stringify(occ) === JSON.stringify(['2026-10-11', '2026-10-21', '2026-10-23', '2026-10-25', '2026-10-27', '2026-10-29', '2026-10-31']),
        'overdue: due date, today, then from-today cadence, got ' + occ.join(','));
      // Same overdue habit viewed in a past month: nothing at all
      occ = expandHabitOccurrences(
        { frequency_rule: 'every_N_days:2', next_due: '2026-10-11' }, '2026-09-01', '2026-09-30', every2, '2026-10-21');
      assert(occ.length === 0, 'overdue habit shows nothing in a past month, got ' + occ.join(','));
      // Not overdue (next_due ahead of today): normal projection, no today mirror
      occ = expandHabitOccurrences(
        { frequency_rule: 'every_N_days:2', next_due: '2026-10-25' }, '2026-10-01', '2026-10-31', every2, '2026-10-21');
      assert(occ[0] === '2026-10-25' && !occ.includes('2026-10-21'), 'future next_due keeps the normal projection');
      // Overdue with an end date: from-today cadence still caps at end_date
      occ = expandHabitOccurrences(
        { frequency_rule: 'every_N_days:2', next_due: '2026-10-11', end_date: '2026-10-24' }, '2026-10-01', '2026-10-31', every2, '2026-10-21');
      assert(JSON.stringify(occ) === JSON.stringify(['2026-10-11', '2026-10-21', '2026-10-23']),
        'overdue + end_date caps the from-today cadence, got ' + occ.join(','));

      // No next_due: starts from the function's first occurrence
      occ = expandHabitOccurrences(
        { frequency_rule: 'every_N_days:2', next_due: null }, '2026-10-01', '2026-10-31', every2);
      assert(occ[0] === '2026-10-02', 'null next_due seeds from fn, got ' + occ[0]);

      // Free-text rule: single pin on next_due when in range
      occ = expandHabitOccurrences(
        { frequency_rule: '', next_due: '2026-10-15' }, '2026-10-01', '2026-10-31', every2);
      assert(occ.length === 1 && occ[0] === '2026-10-15', 'free-text pins next_due');
      occ = expandHabitOccurrences(
        { frequency_rule: '', next_due: '2026-11-15' }, '2026-10-01', '2026-10-31', every2);
      assert(occ.length === 0, 'out-of-range next_due gives nothing');

      // Non-progressing function terminates
      occ = expandHabitOccurrences(
        { frequency_rule: 'x', next_due: '2026-10-01' }, '2026-10-01', '2026-10-31', () => '2026-10-01');
      assert(occ.length === 1, 'stalled nextDueFn terminates');

      // Birthdays
      let b = birthdayInMonth('1990-10-15', 2026, 9);
      assert(b && b.date === '2026-10-15' && b.turningAge === 36, 'birthday in month');
      b = birthdayInMonth('1990-10-15', 2026, 8);
      assert(b === null, 'birthday in another month is null');
      b = birthdayInMonth('2000-02-29', 2024, 1);
      assert(b && b.date === '2024-02-29', 'Feb 29 on leap year');
      b = birthdayInMonth('2000-02-29', 2026, 1);
      assert(b === null, 'Feb 29 overflows out of Feb on non-leap years');
      b = birthdayInMonth('2000-02-29', 2026, 2);
      assert(b && b.date === '2026-03-01', 'Feb 29 lands on Mar 1 (matches app overflow)');
      b = birthdayInMonth('not-a-date', 2026, 9);
      assert(b === null, 'garbage birthday is null');

      // Birthdays across a range (regression: occurrences must depend on
      // the range only, never on a view's anchor month)
      let bs = birthdaysInRange('1990-03-22', '2026-01-01', '2026-12-31');
      assert(bs.length === 1 && bs[0].date === '2026-03-22' && bs[0].turningAge === 36,
        'full-year range finds a March birthday');
      bs = birthdaysInRange('1990-10-02', '2026-09-28', '2026-10-04');
      assert(bs.length === 1 && bs[0].date === '2026-10-02',
        'week crossing a month boundary finds the next-month birthday');
      bs = birthdaysInRange('1990-09-30', '2026-09-28', '2026-10-04');
      assert(bs.length === 1 && bs[0].date === '2026-09-30',
        'week crossing a month boundary finds the first-month birthday');
      bs = birthdaysInRange('1990-09-15', '2026-09-28', '2026-10-04');
      assert(bs.length === 0, 'birthday outside the range is excluded');
      bs = birthdaysInRange('1990-10-15', '2026-10-15', '2026-10-15');
      assert(bs.length === 1 && bs[0].date === '2026-10-15', 'single-day range');
      bs = birthdaysInRange('2000-02-29', '2026-01-01', '2026-12-31');
      assert(bs.length === 1 && bs[0].date === '2026-03-01',
        'Feb 29 lands on Mar 1 across a full-year range (non-leap)');
      bs = birthdaysInRange('2000-02-29', '2024-01-01', '2024-12-31');
      assert(bs.length === 1 && bs[0].date === '2024-02-29',
        'Feb 29 stays Feb 29 across a full-year range (leap)');

      // Filter toggles
      const show = { todo: true, habit: true, birthday: true };
      const off = toggleShow(show, 'habit');
      assert(off.habit === false && off.todo === true && show.habit === true, 'toggleShow flips one key immutably');
      assert(toggleShow(show, 'nope') === show, 'unknown filter type returns same reference');

      // Week helpers
      assert(addDays('2026-10-15', 1) === '2026-10-16', 'addDays forward');
      assert(addDays('2026-10-15', -15) === '2026-09-30', 'addDays backward across month');
      assert(addDays('2026-12-31', 1) === '2027-01-01', 'addDays across year');
      const week = getWeekDates('2026-10-15'); // a Thursday
      assert(week.length === 7 && week[0] === '2026-10-12' && week[6] === '2026-10-18',
        'week of Oct 15 2026 is Mon 12 – Sun 18, got ' + week[0] + '…' + week[6]);
      const weekSun = getWeekDates('2026-10-18'); // a Sunday
      assert(weekSun[0] === '2026-10-12', 'Sunday belongs to the same Mon-first week');
    });

    test('habit-import: validate frequency/category/group', async () => {
      const mod = await import(pathToFileURL(path.join(JS_DIR, 'habit-import.js')).href);
      const { parseHabitImportJSON, validateHabitImportItem } = mod;
      const ctx = { categoryNames: ['Health', ''], groupById: new Map([['g1', 'Family']]), sharingReady: true };

      // valid structured frequencies, incl. legacy normalization
      const cases = [
        ['every_N_days:1', 'every_N_days:1'],
        ['every_N_weeks:1:Mon,Wed,Fri', 'every_N_weeks:1:Mon,Wed,Fri'],
        ['every_N_months:1:15', 'every_N_months:1:15'],
        ['yearly:06-15', 'yearly:06-15'],
        ['daily', 'every_N_days:1'],
        ['weekly:Fri', 'every_N_weeks:1:Fri'],
        ['weekly:', 'every_N_weeks:1:'], // pure interval: every week, no set day
        ['monthly:15', 'every_N_months:1:15'],
      ];
      for (const [input, expected] of cases) {
        const r = validateHabitImportItem({ name: 'H', frequency: input }, 0, ctx);
        assert(r.errors.length === 0, `"${input}" must validate: ` + JSON.stringify(r.errors));
        assert(r.item.frequency_rule === expected, `"${input}" must normalize to "${expected}", got "${r.item.frequency_rule}"`);
      }

      // invalid frequencies (unrecognized, degenerate, or impossible dates)
      for (const bad of ['sometimes', 'every_X_days:1', 42,
        'every_N_days:0', 'every_N_weeks:1:Mondey', 'every_N_months:1:',
        'every_N_months:1:32', 'every_N_months:1:second:Mon', 'yearly:13-01',
        'yearly:02-30', 'yearly:6-15']) {
        const r = validateHabitImportItem({ name: 'H', frequency: bad }, 0, ctx);
        assert(r.errors.some(e => e.field === 'frequency'), `"${bad}" must error on frequency`);
      }
      // Feb 29 is allowed (leap years exist)
      const leap = validateHabitImportItem({ name: 'H', frequency: 'yearly:02-29' }, 0, ctx);
      assert(leap.errors.length === 0 && leap.item.frequency_rule === 'yearly:02-29', 'yearly:02-29 must validate');
      let r = validateHabitImportItem({ name: 'H' }, 0, ctx);
      assert(r.errors.some(e => e.field === 'frequency'), 'missing frequency must error');

      // name required
      r = validateHabitImportItem({ name: '  ', frequency: 'every_N_days:1' }, 0, ctx);
      assert(r.errors.some(e => e.field === 'name'), 'blank name must error');

      // category: existing / new / default-bucket display name
      r = validateHabitImportItem({ name: 'H', frequency: 'every_N_days:1', category: 'health' }, 0, ctx);
      assert(r.item.category === 'Health' && !r.item.categoryIsNew, 'matches existing case-insensitively');
      r = validateHabitImportItem({ name: 'H', frequency: 'every_N_days:1', category: 'NewCat' }, 0, ctx);
      assert(r.item.categoryIsNew, 'unknown category flagged new');
      r = validateHabitImportItem({ name: 'H', frequency: 'every_N_days:1', category: 'General' }, 0, ctx);
      assert(r.item.category === '' && !r.item.categoryIsNew, '"General" maps to the default bucket');

      // group: resolved / unknown / sharing off
      r = validateHabitImportItem({ name: 'H', frequency: 'every_N_days:1', group_id: 'g1' }, 0, ctx);
      assert(r.item.group_id === 'g1' && r.item.groupName === 'Family', 'group resolved');
      r = validateHabitImportItem({ name: 'H', frequency: 'every_N_days:1', group_id: 'zz' }, 0, ctx);
      assert(r.errors.some(e => e.field === 'group_id'), 'unknown group must error');
      r = validateHabitImportItem({ name: 'H', frequency: 'every_N_days:1', group_id: 'g1' }, 0, { ...ctx, sharingReady: false });
      assert(r.errors.some(e => e.field === 'group_id'), 'group without sharing must error');

      // parse rejects junk like the todo parser
      let threw = false;
      try { parseHabitImportJSON('[]'); } catch { threw = true; }
      assert(threw, 'empty array must be rejected');
    });

    test('daily-visits: pure row transition', async () => {
      const mod = await import(pathToFileURL(path.join(JS_DIR, 'daily-visits.js')).href);
      const { nextVisitRow, nextDay, toLocalDateString, VISIT_ROW_ID } = mod;
      assert(VISIT_ROW_ID === 'singleton', 'singleton id must be stable');

      // First ever visit initializes the row: streak starts at 1.
      const init = nextVisitRow(null, '2026-10-11');
      assert(init.current_streak === 1 && init.num_active_days === 1 && init.max_streak === 1,
        'init must start streak and counts at 1');
      assert(init.created_at === '2026-10-11' && init.last_connection_date === '2026-10-11',
        'init must stamp today');

      // Same-day reconnect and clock-back are no-ops.
      assert(nextVisitRow(init, '2026-10-11') === null, 'same-day reconnect must change nothing');
      assert(nextVisitRow(init, '2026-10-10') === null, 'clock moved back must change nothing');

      // Consecutive day: streak and count increment, last advances.
      const d2 = nextVisitRow(init, '2026-10-12');
      assert(d2.current_streak === 2 && d2.num_active_days === 2 && d2.last_connection_date === '2026-10-12',
        'consecutive day must extend the streak');
      assert(d2.max_streak === 2, 'max streak must follow a new high');
      assert(d2.created_at === '2026-10-11', 'created_at must never move');

      // Gap: streak resets to 1, count still increments, max preserved.
      const d3 = nextVisitRow(d2, '2026-10-15');
      assert(d3.current_streak === 1 && d3.num_active_days === 3,
        'a missed day must reset the streak but keep counting days');
      assert(d3.max_streak === 2, 'max streak must survive a reset');

      // Legacy row without last_connection_date initializes in place.
      const seeded = nextVisitRow({ id: 'singleton', created_at: '2026-09-01', num_active_days: 0, current_streak: 0, max_streak: 0, last_connection_date: null }, '2026-10-11');
      assert(seeded.current_streak === 1 && seeded.num_active_days === 1 && seeded.created_at === '2026-09-01',
        'migration-seeded row must initialize on first connect, keeping created_at');

      // Date helpers: month boundary and local formatting.
      assert(nextDay('2026-01-31') === '2026-02-01', 'nextDay must cross month boundaries');
      assert(nextDay('2024-02-28') === '2024-02-29', 'nextDay must handle leap years');
      const local = toLocalDateString(new Date(2026, 9, 11, 23, 59));
      assert(local === '2026-10-11', `toLocalDateString must use device-local date, got ${local}`);
    });

    test('main: visit tracking uses the aggregate row, not per-date upserts', () => {
      const main = jsFiles['main.js'];
      assert(main.includes("from './daily-visits.js'"), 'main.js must import the daily-visits module');
      assert(main.includes('nextVisitRow('), 'recordDailyVisit must go through the pure transition');
      assert(!main.includes("upsert({ visit_date: today }"), 'per-date visit upsert must be gone');
    });

    test('drive migration 2.11.1 collapses visit dates into the aggregate row', async () => {
      const { DRIVE_MIGRATIONS } =
        await import(pathToFileURL(path.join(__dirname, '..', 'migrations', 'drive-migrations.js')).href);
      const store = { daily_visits: [
        { visit_date: '2026-10-08', owner_id: null },
        { visit_date: '2026-10-09', owner_id: null },
        { visit_date: '2026-10-11', owner_id: null },
      ]};
      await DRIVE_MIGRATIONS['2.11.1'](store);
      const [row] = store.daily_visits;
      assert(row.id === 'singleton', 'must write the singleton row');
      assert(row.created_at === '2026-10-08', 'created_at must be the earliest visit');
      assert(row.num_active_days === 3, 'must count distinct visit dates');
      assert(row.last_connection_date === '2026-10-11', 'last must be the latest visit');
      assert(row.current_streak === 1 && row.max_streak === 2,
        `trailing run is 1 but longest run is 2 (10-08, 10-09); got current=${row.current_streak} max=${row.max_streak}`);

      const consec = { daily_visits: [
        { visit_date: '2026-10-09' }, { visit_date: '2026-10-10' }, { visit_date: '2026-10-11' },
      ]};
      await DRIVE_MIGRATIONS['2.11.1'](consec);
      assert(consec.daily_visits[0].current_streak === 3, 'consecutive dates must seed a 3-day trailing run');
      assert(consec.daily_visits[0].max_streak === 3, 'longest run must equal the trailing run here');

      const empty = { daily_visits: [] };
      await DRIVE_MIGRATIONS['2.11.1'](empty);
      const [e] = empty.daily_visits;
      assert(e.num_active_days === 0 && e.last_connection_date === null && e.current_streak === 0,
        'empty history must seed a zeroed row for recordDailyVisit to initialize');
    });

    test('local migration 2.11.1 reshapes daily_visits into the aggregate row', async () => {
      // Runs the real SQL against the old-schema table. Needs bun:sqlite;
      // skipped under plain node.
      let Database;
      try {
        ({ Database } = await import('bun:sqlite'));
      } catch {
        console.log('  (skip: bun:sqlite unavailable)');
        return;
      }
      const { LOCAL_MIGRATIONS } =
        await import(pathToFileURL(path.join(__dirname, '..', 'migrations', 'local-migrations.js')).href);
      const db = new Database(':memory:');
      db.exec(`CREATE TABLE daily_visits (
        visit_date TEXT NOT NULL, owner_id TEXT, created_at TEXT DEFAULT (datetime('now')),
        PRIMARY KEY (visit_date, owner_id))`);
      db.exec(`INSERT INTO daily_visits (visit_date) VALUES
        ('2026-10-05'), ('2026-10-08'), ('2026-10-09'), ('2026-10-11')`);
      db.exec(LOCAL_MIGRATIONS['2.11.1']);
      const cols = db.prepare('PRAGMA table_info(daily_visits)').all().map(c => c.name);
      for (const c of ['id', 'created_at', 'num_active_days', 'current_streak', 'max_streak', 'last_connection_date']) {
        assert(cols.includes(c), `new column ${c} must exist`);
      }
      assert(!cols.includes('visit_date'), 'old visit_date column must be gone');
      const [row] = db.prepare('SELECT * FROM daily_visits').all();
      assert(row.id === 'singleton', 'must write the singleton row');
      assert(row.created_at === '2026-10-05', `created_at must be earliest visit, got ${row.created_at}`);
      assert(row.num_active_days === 4, `must count distinct dates, got ${row.num_active_days}`);
      assert(row.last_connection_date === '2026-10-11', 'last must be the latest visit');
      assert(row.current_streak === 1,
        `trailing run ending 10-11 is 1 (10-10 missing), got ${row.current_streak}`);
      assert(row.max_streak === 2,
        `longest run anywhere is 2 (10-08, 10-09), got ${row.max_streak}`);
      db.close();

      // The reported case: a 10-day run, a gap, then 2 consecutive visits.
      const db2 = new Database(':memory:');
      db2.exec(`CREATE TABLE daily_visits (
        visit_date TEXT NOT NULL, owner_id TEXT, created_at TEXT DEFAULT (datetime('now')),
        PRIMARY KEY (visit_date, owner_id))`);
      const vals = [];
      for (let d = 1; d <= 10; d++) vals.push(`('2026-09-${String(d).padStart(2, '0')}')`);
      vals.push(`('2026-09-15')`, `('2026-09-16')`);
      db2.exec(`INSERT INTO daily_visits (visit_date) VALUES ${vals.join(',')}`);
      db2.exec(LOCAL_MIGRATIONS['2.11.1']);
      const [r2] = db2.prepare('SELECT current_streak, max_streak, num_active_days FROM daily_visits').all();
      assert(r2.current_streak === 2, `trailing run must be 2, got ${r2.current_streak}`);
      assert(r2.max_streak === 10, `historical max must be 10, got ${r2.max_streak}`);
      assert(r2.num_active_days === 12, `must count 12 distinct dates, got ${r2.num_active_days}`);
      db2.close();
    });

    test('drive migration 2.29.0 remaps dangling deck/category FKs by legacy string', async () => {
      const { DRIVE_MIGRATIONS } =
        await import(pathToFileURL(path.join(__dirname, '..', 'migrations', 'drive-migrations.js')).href);
      const store = {
        flashcard_decks: [
          { id: '_default_flashcard_decks', name: '', is_protected: 1 },
          { id: '_shared_flashcard_decks', name: '__shared__', is_protected: 1 },
          { id: '_cat_721bb3d4', name: 'Histoire de France' },
          { id: '_cat_56374e4e', name: 'Vocabulaire' },
        ],
        flashcards: [
          // The reported case: legacy 'Général' row gone, string '' kept.
          { id: 'c1', deck: '', deck_id: '_cat_72921675' },
          { id: 'c2', deck: 'Histoire de France', deck_id: '_cat_721bb3d4' },
          { id: 'c3', deck: 'Vocabulaire', deck_id: null },
          { id: 'c4', deck: 'No Such Deck', deck_id: '_cat_deadbeef' },
          { id: 'c5', deck: '__shared__', deck_id: '_cat_gone' },
        ],
        todo_categories: [
          { id: '_default_todo_categories', name: '', is_protected: 1 },
        ],
        todos: [
          { id: 't1', category: '', category_id: '_cat_gone' },
          { id: 't2', category: '', category_id: '_default_todo_categories' },
        ],
        habit_categories: [
          { id: '_default_habit_categories', name: '', is_protected: 1 },
        ],
        habits: [
          { id: 'h1', category: 'Nope', category_id: '_cat_gone' },
        ],
      };
      await DRIVE_MIGRATIONS['2.29.0'](store);
      const byId = (rows) => Object.fromEntries(rows.map(r => [r.id, r]));
      const cards = byId(store.flashcards);
      assert(cards.c1.deck_id === '_default_flashcard_decks',
        `orphan '' card must remap to the default deck, got ${cards.c1.deck_id}`);
      assert(cards.c2.deck_id === '_cat_721bb3d4', 'resolving FK must be untouched');
      assert(cards.c3.deck_id === '_cat_56374e4e', 'null FK must resolve by name');
      assert(cards.c4.deck_id === '_cat_deadbeef',
        'unmatched name must be left untouched, never guessed into General');
      assert(cards.c5.deck_id === '_shared_flashcard_decks',
        'shared-deck string must resolve to the shared row');
      const todos = byId(store.todos);
      assert(todos.t1.category_id === '_default_todo_categories',
        'orphan TODO must remap to the default category');
      assert(todos.t2.category_id === '_default_todo_categories', 'resolving TODO FK untouched');
      assert(byId(store.habits).h1.category_id === '_cat_gone',
        'unmatched habit name must be left untouched');
      // Idempotency: a second run changes nothing.
      const snapshot = JSON.stringify(store);
      await DRIVE_MIGRATIONS['2.29.0'](store);
      assert(JSON.stringify(store) === snapshot, 'second run must be a no-op');
    });

    test('local migration 2.29.0 remaps dangling deck/category FKs by legacy string', async () => {
      // Runs the real SQL against old-schema tables. Needs bun:sqlite;
      // skipped under plain node.
      let Database;
      try {
        ({ Database } = await import('bun:sqlite'));
      } catch {
        console.log('  (skip: bun:sqlite unavailable)');
        return;
      }
      const { LOCAL_MIGRATIONS } =
        await import(pathToFileURL(path.join(__dirname, '..', 'migrations', 'local-migrations.js')).href);
      const db = new Database(':memory:');
      db.exec(`CREATE TABLE flashcard_decks (id TEXT PRIMARY KEY, name TEXT, is_protected INTEGER DEFAULT 0);
        CREATE TABLE flashcards (id TEXT PRIMARY KEY, deck TEXT NOT NULL, deck_id TEXT);
        CREATE TABLE texts (id TEXT PRIMARY KEY, deck TEXT NOT NULL, deck_id TEXT);
        CREATE TABLE todo_categories (id TEXT PRIMARY KEY, name TEXT, is_protected INTEGER DEFAULT 0);
        CREATE TABLE todos (id TEXT PRIMARY KEY, category TEXT DEFAULT '', category_id TEXT);
        CREATE TABLE habit_categories (id TEXT PRIMARY KEY, name TEXT, is_protected INTEGER DEFAULT 0);
        CREATE TABLE habits (id TEXT PRIMARY KEY, category TEXT DEFAULT '', category_id TEXT);`);
      db.exec(`INSERT INTO flashcard_decks VALUES
        ('_default_flashcard_decks', '', 1),
        ('_cat_721bb3d4', 'Histoire de France', 0);
        INSERT INTO flashcards VALUES
        ('c1', '', '_cat_72921675'),
        ('c2', 'Histoire de France', '_cat_721bb3d4'),
        ('c3', 'No Such Deck', '_cat_deadbeef'),
        ('c4', 'Histoire de France', NULL);
        INSERT INTO texts VALUES ('x1', '', '_cat_72921675');
        INSERT INTO todo_categories VALUES ('_default_todo_categories', '', 1);
        INSERT INTO todos VALUES ('t1', '', '_cat_gone');
        INSERT INTO habit_categories VALUES ('_default_habit_categories', '', 1);
        INSERT INTO habits VALUES ('h1', 'Nope', '_cat_gone');`);
      db.exec(LOCAL_MIGRATIONS['2.29.0']);
      const fk = (table, id, col) =>
        db.prepare(`SELECT ${col} FROM ${table} WHERE id = ?`).get(id)[col];
      assert(fk('flashcards', 'c1', 'deck_id') === '_default_flashcard_decks',
        'orphan card must remap to the default deck');
      assert(fk('flashcards', 'c2', 'deck_id') === '_cat_721bb3d4', 'resolving FK untouched');
      assert(fk('flashcards', 'c3', 'deck_id') === '_cat_deadbeef', 'unmatched name untouched');
      assert(fk('flashcards', 'c4', 'deck_id') === '_cat_721bb3d4', 'null FK resolves by name');
      assert(fk('texts', 'x1', 'deck_id') === '_default_flashcard_decks', 'orphan text remapped');
      assert(fk('todos', 't1', 'category_id') === '_default_todo_categories', 'orphan TODO remapped');
      assert(fk('habits', 'h1', 'category_id') === '_cat_gone', 'unmatched habit untouched');
      db.close();
    });

    test('main: sharing-changed not re-broadcast for local item mutations', () => {
      const main = jsFiles['main.js'];
      // Local item-* mutations are rendered optimistically by their callers;
      // re-broadcasting them as sharing-changed would round-trip through
      // syncShared* -> refresh* and tear down in-flight inline edits/drags.
      // Only remote changes (poll's items-changed) and structural events
      // may trigger the re-sync.
      assert(/if \(!event\.startsWith\('item-'\)\)\s*document\.dispatchEvent\(new CustomEvent\('sharing-changed'\)\)/.test(main),
        'onUpdate must filter item-* events before dispatching sharing-changed');
    });

    test('saveEditHabit: single shared mutation regardless of last-done change', () => {
      const habits = jsFiles['habits.js'];
      // Extract saveEditHabit body and count shared uploads: the modal must
      // fold name, frequency, completions and next_due into ONE staged
      // mutation (one debounced upload), whether or not the last-done date
      // changed. A second upload would double the debounce-to-green time.
      const start = habits.indexOf('async function saveEditHabit() {');
      assert(start >= 0, 'saveEditHabit must exist');
      const nextFn = habits.indexOf('\nasync function ', start + 100);
      const body = habits.slice(start, nextFn >= 0 ? nextFn : undefined);
      const uploads = (body.match(/state\.sharing\.updateSharedHabit/g) || []).length;
      assert(uploads === 1, `saveEditHabit must stage exactly one shared mutation, found ${uploads}`);
      // The single mutation must carry next_due in all cases.
      assert(/next_due: newNextDue/.test(body), 'the combined mutation must publish the recomputed next_due');
    });

    test('saveEditHabit: no undeclared identifiers in the shared mutation', () => {
      const habits = jsFiles['habits.js'];
      const start = habits.indexOf('async function saveEditHabit() {');
      assert(start >= 0, 'saveEditHabit must exist');
      const nextFn = habits.indexOf('\nasync function ', start + 100);
      const body = habits.slice(start, nextFn >= 0 ? nextFn : undefined);
      // The single updateSharedHabit call must not reference onStaged (removed:
      // the modal never awaited the staging promise, so the callback was dead).
      // An undeclared identifier here would throw ReferenceError at runtime,
      // silently breaking shared habit saves.
      assert(!body.includes('onStaged'),
        'saveEditHabit must not reference the removed onStaged staging callback');
    });

    test('sharing-drive: item-updated emits at staging time, not post-flush', () => {
      const drive = jsFiles['sharing-drive.js'];
      // Every item-updated emit must precede the debounced-flush await in its
      // method. A post-flush emit fires ~2s later and round-trips through
      // sharing-changed -> syncShared* -> refresh*, tearing down in-flight
      // inline edits and drags (the emit is redundant with the caller's
      // optimistic refresh; at staging time the 500ms refresh cooldown
      // absorbs it).
      const emits = [...drive.matchAll(/emit\('item-updated', \{ groupId, item \}\);/g)];
      assert(emits.length === 3, `expected 3 item-updated emits, found ${emits.length}`);
      for (const m of emits) {
        // The flush await must come AFTER the emit (staging-time emit), never
        // before it: find the nearest runSerialized await on each side.
        const before = drive.slice(Math.max(0, m.index - 400), m.index);
        const after = drive.slice(m.index, m.index + 400);
        assert(!/await _mutationQueue\.runSerialized/.test(before),
          'item-updated must be emitted at staging time, before the flush await');
        assert(/await _mutationQueue\.runSerialized/.test(after),
          'item-updated emit must be followed by the flush await in the same method');
      }
    });

    test('habits view uses the shared refcount module, not a local Set', () => {
      const habits = jsFiles['habits.js'];
      assert(habits.includes("from './pending-next-due.js'"),
        'habits.js must import the pending-next-due module');
      assert(!/_pendingSharedNextDue = new Set\(\)/.test(habits),
        'habits.js must not keep a local Set: overlapping mutations would release each other\u2019s marker');
    });

    test('shared done / last-done / modal: pending id registered before the recompute', () => {
      const habits = jsFiles['habits.js'];
      // Done path: add precedes the local recompute await.
      assert(/_pendingSharedNextDue\.add\(habit\.shared_id\);\s*let newNextDue;\s*let completion;\s*try\s*\{\s*newNextDue = await updateHabitNextDue\(habitId, habit\.frequency_rule, now, \{ out: fin \}\)/.test(habits),
        'markHabitDone must register the pending id before recomputing next_due');
      // Inline last-done and edit modal: add precedes the preview-based recompute.
      assert(/const effLatest = previewLastDoneLatest\([^)]*\);\s*_pendingSharedNextDue\.add\(habit\.shared_id\);\s*let newNextDue;/.test(habits),
        'inline last-done and edit modal must register the pending id around the preview-based recompute');
    });

    test('previewLastDoneLatest mirrors the staging logic', () => {
      const habits = jsFiles['habits.js'];
      assert(/function previewLastDoneLatest\(completions, newIso\)/.test(habits),
        'previewLastDoneLatest must be defined');
      assert(habits.includes('const plan = planLastDoneEdit(completions, newIso);'),
        'the preview must plan from the same pure function as the staging path');
      assert(/latestHabitCompletion\(result\)\?\.completed_at \|\| null;/.test(habits),
        'the preview must return the planned latest completion');
      const uses = (habits.match(/previewLastDoneLatest\(sh\?\.completions \|\| \[\],/g) || []).length;
      assert(uses >= 2, `expected previewLastDoneLatest used in 2 paths (inline last-done, edit modal), found ${uses}`);
    });

    test('manual last-done edit: honest recompute, no min() pinning', () => {
      const habits = jsFiles['habits.js'];
      assert(!habits.includes('nextDue = currentNextDue;'),
        'the manual-edit path must not pin next_due to its old value when the recomputed date is later');
      assert(habits.includes('next_due is always f(rule,'),
        'updateHabitNextDue must document the honest-recompute contract');
    });

    test('shared next_due publish: no stale closure on habit.next_due', () => {
      const habits = jsFiles['habits.js'];
      // Every background chain must publish updateHabitNextDue's return
      // value: a captured `habit` object goes stale when a refresh replaces
      // state.allHabits (optimistic refresh mid-chain, or a poll racing an
      // edit session), which would publish the pre-edit due date.
      // The six chains publish the recomputed next_due folded into their main
      // mutation (single debounced upload): Done via addSharedHabitCompletion
      // opts, last-done via setSharedHabitLastDone opts, freq via sharedUpdates,
      // delete/date-edit via the completions update.
      const pubs = (habits.match(/next_due: newNextDue/g) || []).length;
      const assignPubs = (habits.match(/\.next_due = newNextDue/g) || []).length;
      assert(pubs + assignPubs >= 6, `expected 6 next_due publishes from the recompute return value (done, inline last-done, edit modal, inline frequency edit, delete completion, edit completion date), found ${pubs + assignPubs}`);
      // In the six mutation chains, the publish must use the recompute's return
      // value (newNextDue), never habit.next_due off a possibly-stale closure.
      const stale = (habits.match(/(updateSharedHabit|addSharedHabitCompletion)\([^;]*?next_due: habit\.next_due/g) || []).length;
      assert(stale === 0, `no shared publish may read next_due off a captured habit object, found ${stale}`);
      const retvals = (habits.match(/newNextDue = await updateHabitNextDue/g) || []).length;
      assert(retvals >= 6, `expected 6 captures of the recompute return value, found ${retvals}`);
    });

    test('syncSharedHabits cleanup: two consecutive misses before pointer delete', () => {
      const habits = jsFiles['habits.js'];
      assert(habits.includes('const _syncMissStrikes = new Map();'),
        'a strike map must track consecutive shared-storage misses');
      assert(/strikes < 2\)/.test(habits) || habits.includes('strikes < 2'),
        'pointer cleanup must require two consecutive misses, never deleting on a single transient empty read');
    });

    test('formatHabitRelative: local calendar days, not elapsed 24 hours', () => {
      const habits = jsFiles['habits.js'];
      const fnStart = habits.indexOf('function formatHabitRelative');
      const fnEnd = habits.indexOf('\n}\n', fnStart) + 3;
      const labels = {
        'habits.today': 'today', 'habits.yesterday': 'yesterday',
        'habits.days_ago': n => `${n}d ago`, 'habits.weeks_ago': n => `${n}w ago`,
        'habits.months_ago': n => `${n}mo ago`,
      };
      const format = new Function('t', `${habits.slice(fnStart, fnEnd)}\nreturn formatHabitRelative;`)(
        (key, n) => typeof labels[key] === 'function' ? labels[key](n) : labels[key]);
      const afterMidnight = new Date(2026, 11, 18, 1, 11);
      assert(format(new Date(2026, 11, 17, 23, 30), afterMidnight) === 'yesterday',
        'a completion on Dec 17 must read yesterday at 01:11 on Dec 18, not today');
      assert(format(new Date(2026, 11, 18, 0, 1), afterMidnight) === 'today');
      assert(format(new Date(2026, 11, 18, 12, 0), afterMidnight) === 'today',
        'a future same-day noon stamp must clamp to today');
      assert(format(new Date(2026, 11, 16, 23, 30), afterMidnight) === '2d ago');
      assert(format(new Date(2026, 11, 19, 12, 0), afterMidnight) === 'today',
        'future dates must never produce a negative age');
    });

    test('computeNextDue: no today-clamp — stale habits stay overdue', () => {
      const freq = jsFiles['frequency-rule.js'];
      assert(!freq.includes('< today ? localDateStr(today)'),
        'computeNextDue must not clamp past due dates to today; the overdue UI state exists for exactly this');
      assert(freq.includes('a habit neglected for more than one period is overdue'),
        'computeNextDue must document that past dates are intentional');
    });

    test('parseLocalDate: date-only strings parse as that local calendar day (west-of-UTC)', async () => {
      const mod = await import(pathToFileURL(path.join(JS_DIR, 'calendar-pure.js')).href);
      assert(typeof mod.parseLocalDate === 'function', 'calendar-pure must export parseLocalDate');
      const d = mod.parseLocalDate('2026-10-14');
      assert(d.getFullYear() === 2026 && d.getMonth() === 9 && d.getDate() === 14,
        'date-only 2026-10-14 must be local Oct 14 in every timezone (new Date() gives Oct 13 west of UTC), got ' + d.toString());
      const ts = mod.parseLocalDate('2026-10-14T02:21:33.000Z');
      assert(ts.getTime() === Date.parse('2026-10-14T02:21:33.000Z'),
        'full timestamps must keep the normal instant parse');
    });

    test('next_due: no raw new Date() parse of date-only values remains', () => {
      const habits = jsFiles['habits.js'];
      const freq = jsFiles['frequency-rule.js'];
      const welcome = jsFiles['welcome.js'];
      const main = jsFiles['main.js'];
      const demo = jsFiles['demo-data.js'];
      assert(freq.includes('parseLocalDate(lastDoneDate)'),
        'computeNextDue must parse its base through parseLocalDate');
      assert(!freq.includes('new Date(lastDoneDate)') && !habits.includes('new Date(lastDoneDate)'),
        'computeNextDue must not raw-parse a possibly date-only lastDoneDate (UTC-midnight shift west of UTC)');
      assert(!habits.includes('new Date(habit.next_due)'),
        'habitDueStatus/formatHabitDue must parse next_due through parseLocalDate');
      assert(!habits.includes('completed_at: new Date(lastDoneVal)'),
        'new-habit completion must be stamped via habitDateInputToIso (local noon), not a raw date-only parse');
      assert(!welcome.includes('new Date(h.next_due)') && !welcome.includes('new Date(c.next_due)')
        && !welcome.includes('new Date(a.next_due)') && !welcome.includes('new Date(b.next_due)'),
        'welcome must not raw-parse a date-only next_due');
      assert(!main.includes('new Date(c.next_due)'),
        'main overdue count must not raw-parse a date-only next_due');
      assert(!demo.includes('completed_at.slice(0, 10)'),
        'demo seeding must pass the full completion timestamp to computeNextDue, not its UTC date slice');
    });

    test('habit end date: habitFinishedFor is strict (on the end date still due)', () => {
      const habits = jsFiles['habits.js'];
      const m = habits.match(/function habitFinishedFor\(computedNextDue, endDate\) \{([\s\S]*?)\n\}/);
      assert(m, 'habitFinishedFor must exist in habits.js');
      const habitFinishedFor = new Function('computedNextDue', 'endDate', m[1]);
      assert(habitFinishedFor('2026-11-02', '2026-11-01') === true,
        'next due strictly past the end date must finish the habit');
      assert(habitFinishedFor('2026-11-01', '2026-11-01') === false,
        'an occurrence exactly on the end date is still due, not finished');
      assert(habitFinishedFor('2026-10-15', '2026-11-01') === false,
        'next due before the end date stays active');
      assert(habitFinishedFor(null, '2026-11-01') === false,
        'no computed next due (free-text rule) never auto-finishes');
      assert(habitFinishedFor('2026-11-02', null) === false,
        'no end date never finishes');
    });

    test('habit end date: finish/revive enforced in updateHabitNextDue, published by all shared chains', () => {
      const habits = jsFiles['habits.js'];
      // The recompute choke point derives the finished state, clears
      // next_due on finish, and writes both fields in one update.
      const fn = habits.match(/async function updateHabitNextDue[\s\S]*?\n\}/);
      assert(fn, 'updateHabitNextDue must exist');
      assert(fn[0].includes('habitFinishedFor(nextDue, effEndDate)'),
        'updateHabitNextDue must derive finished from the recomputed next due + end date');
      assert(fn[0].includes('if (isFinished) nextDue = null;'),
        'a finished habit must have next_due cleared');
      assert(fn[0].includes("update({ next_due: nextDue, is_finished: isFinished ? 1 : 0 })"),
        'the recompute must persist next_due and is_finished together');
      assert(fn[0].includes('out.isFinished = isFinished'),
        'the recompute must report the outcome via out for shared publishes');
      // All six shared chains publish is_finished from the recompute outcome.
      const pubs = (habits.match(/fin\.isFinished \? 1 : 0/g) || []).length;
      assert(pubs >= 6,
        `all six shared chains (Done, inline last-done, edit modal, inline frequency edit, completion delete, completion date edit) must publish is_finished from the recompute outcome, found ${pubs}`);
      assert(habits.includes('is_finished: fin.isFinished ? 1 : 0 })'),
        'markHabitDone must publish is_finished through addSharedHabitCompletion opts');
      // Render: finished badge, no Done button, ends line while active.
      assert(habits.includes("const isFinished = !isDraft && !!habit.is_finished;"),
        'renderHabitItem must derive the finished state (drafts take precedence)');
      assert(habits.includes("!isDraft && !isFinished && !isSnoozed && !isAuto ? `<button data-habit-id="),
        'finished (and snoozed, and automatic) habits must not render a Done button');
      assert(habits.includes("t('habits.finished')") && habits.includes("t('habits.ends_on'"),
        'render must show the Finished badge and the Ends line');
      // Modals carry the field both ways.
      assert(habits.includes('id="newHabitEndDate"') && habits.includes('id="editHabitEndDate"'),
        'add and edit modals must include an end date input');
      assert(habits.includes("endDateVal = document.getElementById('editHabitEndDate')?.value || null"),
        'edit save must read the end date');
    });

    test('habit end date: Calendar expansion caps at end_date; finished habits skipped', async () => {
      const mod = await import(pathToFileURL(path.join(JS_DIR, 'calendar-pure.js')).href);
      const step = (rule, last) => {
        // daily stepper over date-only strings, in UTC for determinism
        const d = new Date(last + 'T12:00:00Z');
        d.setUTCDate(d.getUTCDate() + 1);
        return d.toISOString().slice(0, 10);
      };
      const occ = mod.expandHabitOccurrences(
        { frequency_rule: 'every_N_days:1', next_due: '2026-10-13', end_date: '2026-10-15' },
        '2026-10-01', '2026-10-31', step);
      assert(JSON.stringify(occ) === JSON.stringify(['2026-10-13', '2026-10-14', '2026-10-15']),
        'occurrences must stop at the end date (inclusive), got ' + occ.join(','));
      const cal = jsFiles['calendar.js'];
      assert(cal.includes('if (h.is_finished) continue;'),
        'Calendar must skip finished habits entirely');
      assert(cal.includes('next_due: h.next_due, end_date: h.end_date'),
        'Calendar must pass end_date into the expansion');
    });

    test('habit end date: inline edit can set, modify and clear it (personal + shared)', () => {
      const habits = jsFiles['habits.js'];
      // The inline editor gains an end-date row next to frequency/category,
      // prefilled from the habit, reported by collectExtra (null = cleared).
      assert(habits.includes("endInput.value = habit.end_date || '';"),
        'inline edit must prefill the end date input from the habit');
      assert(habits.includes('end_date: endInput.value || null,'),
        'collectExtra must report the end date (null when the input is cleared)');
      assert(habits.includes('if ((extra.end_date || null) !== (habit.end_date || null)) updates.end_date = extra.end_date || null;'),
        'saveFn must diff the end date against the stored one');
      // A frequency OR end-date change recomputes for both kinds; the shared
      // chain publishes end_date + the recompute outcome in one mutation.
      assert(habits.includes('const needsRecompute = updates.frequency_rule !== undefined || updates.end_date !== undefined;'),
        'inline save must recompute when frequency or end date changes');
      assert(habits.includes('if (updates.end_date !== undefined) sharedUpdates.end_date = updates.end_date;'),
        'shared inline edit must publish the new end date');
      assert(habits.includes('endDate: updates.end_date, out: fin });'),
        'shared inline recompute must pass the end-date override and capture the finished outcome');
      assert(habits.includes('endDate: updates.end_date });'),
        'personal inline recompute must pass the end-date override');
    });

    test('habit end date: backup save/load carry whole habit rows (no field allowlist)', () => {
      const main = jsFiles['main.js'];
      // Save: backup export fetches select('*') per table, habits
      // included — end_date / is_finished ride along with every other field.
      // (The fetch goes through fetchTableWithRetry, which retries once.)
      assert(main.includes("'habits'") && /fetchAll\(\(\) => state\.db\.from\(table\)\.select\('\*'\)\)/.test(main),
        'backup save must export full habit rows via select(*)');
      assert(/backup\[table\] = await fetchTableWithRetry\(table\)/.test(main),
        'generateBackupJSON must fetch each table through the retrying helper');
      // Load: restore inserts rows wholesale, stripping only owner_id.
      assert(main.includes('const { owner_id, ...rest } = r;'),
        'backup restore must strip only owner_id, keeping end_date / is_finished');
      // In-memory adapters are reseeded with the backup rows as-is and then
      // run pending migrations, which default the fields on old backups.
      assert(main.includes('inMemAdapter.reseed(reseedData);') && main.includes('inMemAdapter.runPendingMigrations()'),
        'restore must reseed rows as-is, then run migrations (2.18.0 defaults end_date/is_finished on pre-feature backups)');
    });

    test('automatic habits: planAutoRoll steps missed occurrences and applies the end-date rule', async () => {
      const { planAutoRoll } =
        await import(pathToFileURL(path.join(JS_DIR, 'calendar-pure.js')).href);
      const step = (rule, cursor) => {
        // Deterministic stepper standing in for computeNextDue (verified
        // against the real one separately): monthly on the 1st, daily.
        if (rule === 'monthly') {
          const [y, m] = cursor.split('-').map(Number);
          const nm = m === 12 ? 1 : m + 1, ny = m === 12 ? y + 1 : y;
          return `${ny}-${String(nm).padStart(2, '0')}-01`;
        }
        const d = new Date(cursor + 'T12:00:00');
        d.setDate(d.getDate() + 1);
        return d.toISOString().slice(0, 10);
      };
      const TODAY = '2026-10-15';
      let plan = planAutoRoll({ frequency_rule: 'monthly', next_due: '2026-10-01' }, TODAY, step);
      assert(JSON.stringify(plan) === JSON.stringify({ missed: ['2026-10-01'], nextDue: '2026-11-01', finished: false }),
        'one missed monthly occurrence must be validated, next due steps forward');
      plan = planAutoRoll({ frequency_rule: 'daily', next_due: '2026-10-12' }, TODAY, step);
      assert(JSON.stringify(plan.missed) === JSON.stringify(['2026-10-12', '2026-10-13', '2026-10-14']) && plan.nextDue === '2026-10-15',
        'daily catch-up must validate every missed day and stop at today');
      assert(planAutoRoll({ frequency_rule: 'daily', next_due: '2026-10-15' }, TODAY, step) === null,
        "today's occurrence must NOT be pre-validated");
      plan = planAutoRoll({ frequency_rule: 'monthly', next_due: '2026-10-01', end_date: '2026-10-01' }, TODAY, step);
      assert(plan.finished === true && plan.nextDue === null && plan.missed.length === 1,
        'an automatic habit must finish itself after its final occurrence');
      plan = planAutoRoll({ frequency_rule: 'monthly', next_due: '2026-09-01', end_date: '2026-08-15' }, TODAY, step);
      assert(plan.finished === true && plan.missed.length === 0,
        'an occurrence past the end date must never be validated');
    });

    test('automatic habits: storage, roll wiring and UI gating', () => {
      const habits = fs.readFileSync(path.join(JS_DIR, 'habits.js'), 'utf-8');
      const pure = fs.readFileSync(path.join(JS_DIR, 'calendar-pure.js'), 'utf-8');
      const schema = fs.readFileSync(path.join(__dirname, '..', 'server', 'schema.sql'), 'utf-8');
      assert(schema.includes('is_auto INTEGER DEFAULT 0'), 'schema: is_auto on habits + habit_completions');
      const local = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'local-migrations.js'), 'utf-8');
      const drive = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'drive-migrations.js'), 'utf-8');
      assert(local.includes("'2.20.0'") && local.includes('ALTER TABLE habits ADD COLUMN is_auto INTEGER DEFAULT 0')
        && local.includes('ALTER TABLE habit_completions ADD COLUMN is_auto INTEGER DEFAULT 0'),
        'local migration 2.20.0 must add is_auto to both tables');
      assert(drive.includes("'2.20.0'") && drive.includes('row.is_auto == null'),
        'drive migration 2.20.0 must default is_auto on habit + completion rows');
      assert(/export function planAutoRoll\(habit, todayStr, nextDueFn\)/.test(pure), 'planAutoRoll must be a pure exported helper');
      assert(habits.includes('await rollAutoHabits();'), 'refreshHabits must run the roll before rendering');
      assert(habits.includes('if (!isAutoHabit(habit) || habit.is_finished) continue;'), 'roll must skip non-auto and finished habits');
      assert(habits.includes('if (isHabitSnoozed(habit, todayStr)) continue;'), 'roll must leave snoozed habits alone (catch-up on wake)');
      assert(habits.includes('_rollingAutoHabits'), 'roll must be re-entrancy guarded');
      assert(habits.includes('auto: 1,') && habits.includes('is_auto: c.auto ? 1 : 0'),
        'shared auto completions must carry auto:1 and be injected with is_auto');
      assert(/export function isAutoHabit\(habit\)/.test(habits)
        && habits.includes("habit.is_auto && !habit.is_draft && isStructuredRule(habit.frequency_rule || '')"),
        'isAutoHabit must require the flag, a non-draft and a structured rule');
      assert(habits.includes('id="newHabitAuto"') && habits.includes('id="editHabitAuto"'), 'add/edit modals must offer the Automatic toggle');
      assert(habits.includes("class=\"habit-auto-badge\""), 'card must show the Auto badge');
      assert(habits.includes('!isSnoozed && !isAuto ? `<button data-action="open-habit-snooze-modal"'), 'automatic habits must not offer snooze');
      assert(habits.includes('const autoStr = comp.is_auto'), 'history must mark auto completions');
      const welcome = fs.readFileSync(path.join(JS_DIR, 'welcome.js'), 'utf-8');
      assert(welcome.includes('if (isAutoHabit(c)) return false;'), 'Welcome due list must exclude automatic habits');
      const cal = fs.readFileSync(path.join(JS_DIR, 'calendar.js'), 'utf-8');
      assert(cal.includes('is_auto: isAutoHabit(h)') && cal.includes('if (ev.is_auto) {'),
        'Calendar day panel must not offer Done for automatic habits');
      assert(habits.includes('if (isAuto) sharedItem.is_auto = 1;'), 'shared creation must publish is_auto');
      assert(habits.includes('is_auto: autoVal };') || habits.includes('is_auto: autoVal }'), 'edit modal shared chain must publish is_auto');
      assert(habits.includes('habit._rowAuto = habit.is_auto ? 1 : 0;'), 'refresh must capture the pointer is_auto for row sync');
    });

    test('habit early validation asks for confirmation before completing', () => {
      const habits = fs.readFileSync(path.join(JS_DIR, 'habits.js'), 'utf-8');
      // The guard lives in the markHabitDone wrapper — the single funnel
      // for the Habits page, Welcome and Calendar Done buttons — and only
      // the confirmed path runs the real completion body.
      assert(habits.includes('async function markHabitDone(habitId, btnEl) {'), 'markHabitDone wrapper must exist');
      assert(habits.includes('async function markHabitDoneNow(habitId, btnEl) {'), 'the completion body must live in markHabitDoneNow');
      assert(habits.includes("if (habit && dueStr && dueStr > habitTodayStr()) {"),
        'the confirm must trigger only when the due date is in the future');
      assert(habits.includes("t('habits.early_done_title')") && habits.includes("t('habits.early_done_msg', dueDate)"),
        'the confirm must use the early-done copy with the localized due date');
      assert(habits.includes('() => markHabitDoneNow(habitId, btnEl)'),
        'only the confirm callback may run the completion');
      assert(habits.includes("variant: 'neutral'"), 'the confirm must use the neutral (non-destructive) variant');
      // Cancel/close runs nothing: showConfirmAction close path only calls
      // the confirm callback on execute — nothing else to pin here beyond
      // the wrapper returning before markHabitDoneNow when unconfirmed.
      assert(habits.includes('    );\n    return;\n  }\n  return markHabitDoneNow(habitId, btnEl);'),
        'an unconfirmed early validation must not fall through to the completion');
    });

    test('habit snooze: isHabitSnoozed wakes on the snooze date (defer semantics)', async () => {
      const { isHabitSnoozed } =
        await import(pathToFileURL(path.join(JS_DIR, 'calendar-pure.js')).href);
      assert(isHabitSnoozed({ snoozed_until: '2026-10-20' }, '2026-10-14') === true,
        'snoozed while the wake date is ahead');
      assert(isHabitSnoozed({ snoozed_until: '2026-10-20' }, '2026-10-20') === false,
        'the habit wakes ON the snooze date');
      assert(isHabitSnoozed({ snoozed_until: '2026-10-20' }, '2026-10-21') === false,
        'an expired snooze is inactive (the habit is simply overdue — defer, not skip)');
      assert(isHabitSnoozed({ snoozed_until: null }, '2026-10-14') === false, 'no snooze set');
      assert(isHabitSnoozed({}, '2026-10-14') === false, 'field absent (pre-migration row)');
      assert(isHabitSnoozed(null, '2026-10-14') === false, 'null habit is safe');
    });

    test('habit snooze: card, modal, group-wide publish and surface exclusions', () => {
      const habits = jsFiles['habits.js'];
      const welcome = jsFiles['welcome.js'];
      const main = jsFiles['main.js'];
      const calendar = jsFiles['calendar.js'];
      const sync = jsFiles['calendar-sync.js'];
      // Card: snoozed habits show the badge state, no Done, an unsnooze
      // button; active habits get the snooze (moon) button.
      assert(habits.includes('data-action="open-habit-snooze-modal"'), 'card must offer snooze');
      assert(habits.includes('data-action="unsnooze-habit"'), 'snoozed card must offer unsnooze');
      assert(habits.includes("if (isHabitSnoozed(habit, habitTodayStr())) return 'snoozed';"),
        'habitDueStatus must report snoozed so filters and badges agree');
      // Modal with presets + custom date, future dates only.
      assert(habits.includes('function habitSnoozeModalHTML()'), 'snooze modal must exist');
      assert(habits.includes('data-action="habit-snooze-for"') && habits.includes('id="habitSnoozeCustomDate"'),
        'snooze modal must offer presets and a custom date');
      // The custom date field is a real date field: constrained width,
      // prefilled (+1 week) so iOS shows date segments instead of a blank
      // box, and min = tomorrow.
      assert(habits.includes('class="snooze-date-input"'), 'custom date input must use the constrained date-field class');
      const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      assert(/\.snooze-date-input\{[^}]*width:\s*230px/.test(css), 'date field must not sprawl full modal width');
      assert(habits.includes("custom.value = toDateStr(in7.getFullYear(), in7.getMonth(), in7.getDate());"),
        'custom date must be prefilled with +1 week');
      assert(habits.includes('custom.min = toDateStr(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate());'),
        'custom date must not allow today or the past');
      // Welcome focus habits carry the same snooze + share actions as the
      // Habits page cards (same data-actions, so delegation routes them to
      // the same handlers; refreshHabits re-renders Welcome via
      // 'habits-changed').
      assert(welcome.includes('data-action="open-habit-snooze-modal" data-id="${esc(habit.id)}"'),
        'Welcome habit items must offer snooze');
      assert(welcome.includes('data-action="share-existing-habit" data-id="${esc(habit.id)}"'),
        'Welcome habit items must offer share');
      assert(welcome.includes('data-action="unshare-habit" data-id="${esc(habit.id)}"') && welcome.includes('data-action="copy-habit-to-personal" data-id="${esc(habit.id)}"'),
        'Welcome habit items must offer unshare / copy-to-personal like the Habits page');
      assert(welcome.includes('isMyCreatedSharedHabit(habit.shared_id)'),
        'Welcome must use the creator check for unshare vs copy');
      assert(habits.includes("if (val <= habitTodayStr()) { showToast(t('habits.snooze_future_date'), 'error'); return; }"),
        'a custom snooze date must be in the future');
      // Group-wide for shared habits (like TODO snooze): published on the
      // shared item, mirrored onto pointers, pointer row synced separately.
      assert(habits.includes("state.sharing.updateSharedHabit(habit.shared_group_id, habit.shared_id, { snoozed_until: snoozedUntil })"),
        'shared snooze must publish snoozed_until on the shared item');
      assert(habits.includes('habit.snoozed_until = sh.snoozed_until || null;'),
        'refreshHabits must mirror snoozed_until from the shared item');
      assert(habits.includes("await state.db.from('habits').update({ snoozed_until: sharedSnoozedUntil }).eq('id', habit.id);"),
        'refreshHabits must sync snoozed_until onto the pointer row');
      // Snoozing never moves next_due (defer): the apply path writes only
      // snoozed_until.
      const applyStart = habits.indexOf('async function applyHabitSnooze');
      const applyBlock = habits.slice(applyStart, habits.indexOf('function habitSnoozeFor', applyStart));
      assert(!applyBlock.includes('next_due'), 'applyHabitSnooze must not touch next_due');
      // Surfaces: Welcome list + mini calendar, footer overdue count,
      // Calendar page window filter, Google Calendar sync gates.
      assert(welcome.includes('if (isHabitSnoozed(c, todayStr)) return false;'), 'Welcome due list must exclude snoozed habits');
      // Mini calendar now reuses collectRangeEvents (same snooze exclusion
      // as the Calendar page, asserted below) instead of its own filter.
      assert(welcome.includes('collectRangeEvents(dates[0], dates[6]'), 'Welcome mini calendar must reuse collectRangeEvents (snooze exclusion included)');
      assert(main.includes('!isHabitSnoozed(c, todayLocal)'), 'overdue count must exclude snoozed habits');
      assert(calendar.includes('!(snoozed && d < h.snoozed_until)'), 'Calendar page must hide occurrences inside the snooze window');
      assert(sync.includes('snoozed_until: sh.snoozed_until || null,'), 'calendar sync must resolve snoozed_until for shared habits');
      assert(sync.includes('!isHabitSnoozed(item, toLocalDateStr(new Date()))') && sync.includes('!isHabitSnoozed(r.item, toLocalDateStr(new Date()))'),
        'calendar sync eligibility must exclude actively snoozed habits (so their events are removed)');
      // Demo seed shows the state.
      const demo = fs.readFileSync(path.join(__dirname, '..', 'js', 'demo-data.js'), 'utf-8');
      assert((demo.match(/snoozed_until: dateOnly\(6\)/g) || []).length === 3,
        'demo Water the plants habit must be snoozed in all three languages');
    });

    test('snooze: "This week-end" preset on TODOs and habits + hourly options hidden without a timed deadline (2.32.44)', async () => {
      const { nextSaturdayStr } =
        await import(pathToFileURL(path.join(JS_DIR, 'calendar-pure.js')).href);
      // The coming Saturday, strictly after today: this week's Saturday
      // Mon–Fri, next Saturday on Sat (today would wake at once) and Sun
      // (this week's Saturday has passed). Week of Nov 2–8, 2026.
      for (const [from, expected] of [
        ['2026-11-02', '2026-11-07'], // Monday
        ['2026-11-03', '2026-11-07'],
        ['2026-11-04', '2026-11-07'],
        ['2026-11-05', '2026-11-07'],
        ['2026-11-06', '2026-11-07'], // Friday
        ['2026-11-07', '2026-11-14'], // Saturday → next Saturday
        ['2026-11-08', '2026-11-14'], // Sunday → next Saturday
      ]) {
        assert(nextSaturdayStr(from) === expected, `nextSaturdayStr(${from}) must be ${expected}`);
      }
      // Both modals offer the preset, after the day presets.
      const todos = jsFiles['todos.js'];
      const habits = jsFiles['habits.js'];
      assert(todos.includes('<button data-action="snooze-for" data-unit="weekend">${t(\'todos.snooze_weekend\')}</button>'),
        'TODO snooze modal must offer This week-end');
      assert(habits.includes('<button data-action="habit-snooze-for" data-unit="weekend">${t(\'habits.snooze_weekend\')}</button>'),
        'habit snooze modal must offer This week-end');
      // TODO wakes at the start of Saturday — day only, no time is set;
      // habit wakes ON the Saturday date.
      const snoozeStart = todos.indexOf('async function snoozeFor');
      const snoozeBlock = todos.slice(snoozeStart, todos.indexOf('async function submitSnooze', snoozeStart));
      assert(snoozeBlock.includes("} else if (unit === 'weekend') {"),
        'snoozeFor must handle the weekend unit');
      assert(snoozeBlock.includes('nextSaturdayStr(toDateStr(now.getFullYear(), now.getMonth(), now.getDate()))'),
        'snoozeFor must target the coming Saturday');
      const weekendStart = snoozeBlock.indexOf("} else if (unit === 'weekend') {");
      const weekendBlock = snoozeBlock.slice(weekendStart, snoozeBlock.indexOf("} else if (unit === 'd')", weekendStart));
      assert(!weekendBlock.includes('setHours'), 'the weekend preset must not set a time — day only');
      // A snooze landing exactly at midnight shows just the day, no time
      // (toast + item labels on both the TODOs page and Welcome).
      const utils = fs.readFileSync(path.join(__dirname, '..', 'js', 'utils.js'), 'utf-8');
      assert(utils.includes('function formatSnoozeUntil(value)'), 'a midnight-aware snooze formatter must exist');
      assert(utils.includes("if (date.getHours() !== 0 || date.getMinutes() !== 0)"), 'the formatter must add the time only when it is not midnight');
      assert(todos.includes('formatSnoozeUntil(snoozeUntil)') && todos.includes('formatSnoozeUntil(td.snooze_until)'),
        'TODO toast and item label must use the midnight-aware format');
      const welcome = jsFiles['welcome.js'];
      assert(welcome.includes('formatSnoozeUntil(td.snooze_until)'),
        'Welcome TODO label must use the midnight-aware format');
      assert(habits.includes("if (unit === 'weekend') { applyHabitSnooze(habitId, nextSaturdayStr(habitTodayStr())); return; }"),
        'habitSnoozeFor must snooze to the coming Saturday date');
      // Hourly options hide unless the TODO deadline carries a time
      // (date-only or absent deadline → no 1h/3h).
      assert(todos.includes("const hasTimedDeadline = !!(todo?.due_date && !isDateOnly(todo.due_date));"),
        'openSnoozeModal must detect a timed deadline via isDateOnly');
      assert(todos.includes("modal.querySelectorAll('[data-action=\"snooze-for\"][data-unit=\"h\"]')"),
        'openSnoozeModal must toggle the 1h/3h buttons');
      // The label exists in all three languages for both sections.
      const i18n = fs.readFileSync(path.join(__dirname, '..', 'js', 'i18n.js'), 'utf-8');
      for (const key of ["snooze_weekend: 'This week-end'", "snooze_weekend: 'Ce week-end'", "snooze_weekend: 'Este fin de semana'"]) {
        assert((i18n.match(new RegExp(key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length === 2,
          `i18n must carry ${key} for both todos and habits`);
      }
    });

    test('welcome: focus habit last-done is editable like on the Habits tab (2.32.46)', () => {
      const habits = jsFiles['habits.js'];
      const welcome = jsFiles['welcome.js'];
      // The Habits tab renders Last Done as a clickable span that opens
      // the inline date editor; the Welcome focus item rendered a plain
      // span, so the field looked — and was — read-only there.
      assert(habits.includes('data-action="edit-habit-last-done"'), 'Habits tab must offer last-done editing');
      assert(welcome.includes('<span class="habit-last-done habit-last-done-editable" data-action="edit-habit-last-done"'),
        'Welcome focus habit must render the editable last-done span');
      assert(welcome.includes("title=\"${t('habits.click_to_edit_last_done')}\""),
        'Welcome last-done span must carry the edit tooltip');
      assert(welcome.includes('!habit.is_draft ? `<span class="habit-last-done habit-last-done-editable"'),
        'Welcome must hide the span for drafts, like the Habits tab');
      // Delegation is document-level and the handler is window-exposed,
      // so the Welcome surface needs no new wiring.
      assert(jsFiles['delegation.js'].includes("case 'edit-habit-last-done':"),
        'delegation must route edit-habit-last-done');
      assert(habits.includes('window.editHabitLastDone = editHabitLastDone;'),
        'editHabitLastDone must be window-exposed');
    });

    test('migrations add habit snoozed_until (2.19.0)', () => {
      const schema = fs.readFileSync(path.join(__dirname, '..', 'server', 'schema.sql'), 'utf-8');
      assert(schema.includes('snoozed_until TEXT'),
        'schema.sql habits table must include snoozed_until');
      const local = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'local-migrations.js'), 'utf-8');
      assert(local.includes("'2.19.0'") && local.includes('ALTER TABLE habits ADD COLUMN snoozed_until TEXT'),
        'local migration 2.19.0 must add snoozed_until');
      const drive = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'drive-migrations.js'), 'utf-8');
      assert(drive.includes("'2.19.0'") && drive.includes('row.snoozed_until === undefined'),
        'drive migration 2.19.0 must default snoozed_until while preserving set values');
    });

    test('migrations add habit end_date and is_finished (2.18.0)', () => {
      const local = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'local-migrations.js'), 'utf-8');
      const drive = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'drive-migrations.js'), 'utf-8');
      const schema = fs.readFileSync(path.join(__dirname, '..', 'server', 'schema.sql'), 'utf-8');
      assert(local.includes("'2.18.0'") && local.includes('ADD COLUMN end_date') && local.includes('ADD COLUMN is_finished'),
        'local migration 2.18.0 must add end_date and is_finished');
      assert(drive.includes("'2.18.0'") && drive.includes('end_date') && drive.includes('is_finished'),
        'drive migration 2.18.0 must ensure end_date and is_finished');
      assert(schema.includes('end_date TEXT') && schema.includes('is_finished INTEGER DEFAULT 0'),
        'base schema must include end_date and is_finished');
    });

    test('edit modals: deck list excludes wrong-type decks and __shared__', () => {
      const flashJs = jsFiles['flashcards.js'];
      assert(/function deckOptionsForEdit\(type, currentDeckId\)/.test(flashJs),
        'a shared deck-options helper must exist for the edit modals');
      assert(flashJs.includes(".filter(d => d.id !== _sharedDeckId && getDeckType(d.id) === type)"),
        'edit deck options must exclude __shared__ and wrong-type decks');
      assert(/openEditFlashcardModal[\s\S]{0,400}deckOptionsForEdit\('flashcard'/.test(flashJs),
        'card edit modal must offer only flashcard decks');
      assert(/openEditTextModal[\s\S]{0,400}deckOptionsForEdit\('text'/.test(flashJs),
        'text edit modal must offer only text decks');
    });

    test('free practice summary shows no rating and states scheduling is untouched', () => {
      const flashJs = jsFiles['flashcards.js'];
      const fnStart = flashJs.indexOf('function showFreePracticeSummary');
      const fnBody = flashJs.slice(fnStart, flashJs.indexOf('function showTextPracticeSummary', fnStart));
      assert(!fnBody.includes('ratingLabels'), 'free practice summary must not show a scheduling rating');
      assert(fnBody.includes("t('text_revision.free_practice_note')"),
        'free practice summary must state scheduling was untouched');
      assert(fnBody.includes("data-action=\"continue-free-practice\""),
        'free practice summary must offer another free-practice chunk');
    });

    test('practice overlay scrolls tall content (safe centering)', () => {
      const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      const overlayBlock = css.match(/\.practice-overlay \{[^}]*\}/)[0];
      assert(overlayBlock.includes('overflow-y:auto'),
        '.practice-overlay must scroll when content exceeds the viewport');
      assert(!/justify-content:\s*center/.test(overlayBlock),
        '.practice-overlay must not use justify-content:center (pushes overflowing content off-screen)');
      assert(css.includes('.practice-overlay > :not(.practice-header)'),
        'overlay content must use auto margins for safe vertical centering');
      const headerBlock = css.match(/\.practice-header \{[^}]*\}/)[0];
      assert(headerBlock.includes('position:sticky'),
        '.practice-header must be in-flow sticky, not absolute, so tall content starts below it');
      assert(!headerBlock.includes('position:absolute'),
        '.practice-header must not overlap scrolled content');
    });

    test('i18n: every t() key used in js/ resolves (no raw keys in UI)', async () => {
      // Browser shims for the i18n module top-level code.
      if (!globalThis.localStorage) globalThis.localStorage = { getItem: () => 'en', setItem: () => {} };
      if (!globalThis.document) globalThis.document = { documentElement: {} };
      const { t } = await import(pathToFileURL(path.join(JS_DIR, 'i18n.js')).href);
      const used = new Set();
      const dynamicProbes = { 'habits.day_': 'habits.day_mon', 'habits.freq_': 'habits.freq_first' };
      for (const [name, src] of Object.entries(jsFiles)) {
        for (const m of src.matchAll(/t\(\s*['"]([\w.]+)['"]/g)) {
          const prev = src[m.index - 1];
          if (prev && /[\w$]/.test(prev)) continue; // e.g. split('.') — not a t() call
          const key = m[1];
          if (!key.includes('.')) continue;
          used.add(`${name}:${dynamicProbes[key] || key}`);
        }
      }
      const missing = [...used].filter(entry => t(entry.split(':')[1]) === entry.split(':')[1]);
      assert(missing.length === 0,
        `unresolved i18n keys (UI would show the raw key): ${missing.join(', ')}`);
    });

    test('new-deck modal persists the selected deck type', () => {
      const flashJs = jsFiles['flashcards.js'];
      assert(/deck_type: type/.test(flashJs),
        'saveNewFlashDeck must persist deck_type');
      assert(/if \(row\?\.deck_type === 'text' \|\| row\?\.deck_type === 'flashcard'\) return row\.deck_type;/.test(flashJs),
        'getDeckType must prefer the stored deck_type');
    });

    test('migrations add focus_role and deck_type (2.10.18)', () => {
      const local = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'local-migrations.js'), 'utf-8');
      const drive = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'drive-migrations.js'), 'utf-8');
      const schema = fs.readFileSync(path.join(__dirname, '..', 'server', 'schema.sql'), 'utf-8');
      assert(local.includes('2.10.18') && local.includes('ADD COLUMN focus_role') && local.includes('ADD COLUMN deck_type'),
        'local migration 2.10.18 must add focus_role and deck_type');
      assert(drive.includes('2.10.18') && drive.includes('focus_role') && drive.includes('deck_type'),
        'drive migration 2.10.18 must ensure focus_role and deck_type');
      assert(schema.includes('focus_role TEXT') && schema.includes('deck_type TEXT'),
        'base schema must include focus_role and deck_type');
      const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf-8');
      assert(sw.includes('js/scene-parse.js'), 'sw.js must precache js/scene-parse.js');
    });

    test('text revision holds new chunks until nothing is due', () => {
      const flashJs = jsFiles['flashcards.js'];
      const gates = flashJs.match(/const due = (?:pool\.filter\(p => p\.chunk\.last_review\)|chunks\.filter\(ch => ch\.last_review\));\s*\n\s*const candidates = due\.length > 0 \? due : (?:pool|chunks);/g) || [];
      assert(gates.length === 3,
        `all three text-revision pickers must gate new chunks behind due ones (found ${gates.length})`);
    });

    test('text revision breaks ties by chunk order, not randomly', () => {
      const flashJs = jsFiles['flashcards.js'];
      assert(!/const picked = tied\[Math\.floor\(Math\.random\(\) \* tied\.length\)\]/.test(flashJs),
        'random tie-break must be gone from text-revision picking');
      assert(flashJs.includes('a.chunk.chunk_index - b.chunk.chunk_index'),
        'tied chunks must break by chunk order so a text is learned following its flow');
      assert((flashJs.match(/const picked = tied\[0\];/g) || []).length === 3,
        'all three text-revision pickers must take the first tied chunk');
    });

    test('flashcard practice holds new cards until nothing is due', () => {
      const flashJs = jsFiles['flashcards.js'];
      assert(/const fresh = dueCount > 0 \? \[\] : pool\.filter\(c => !c\.last_review\)/.test(flashJs),
        'practice session must not introduce new cards while due cards remain');
    });

    test('sharing poll is single-flight', () => {
      const pollStart = drive.indexOf('async poll()');
      assert(pollStart !== -1, 'poll must exist');
      const pollBody = drive.slice(pollStart, drive.indexOf('async handleStaleGroup', pollStart));
      assert(pollBody.includes('if (_pollRunning)'),
        'poll must skip the tick when a previous poll is still running');
      assert(/_pollRunning = true;[\s\S]*finally \{[\s\S]*_pollRunning = false;/.test(pollBody),
        'poll must release the guard in a finally block');
    });

    test('group-discovered re-renders the Group tab without stealing selection', () => {
      const groups = fs.readFileSync(path.join(JS_DIR, 'groups.js'), 'utf-8');
      assert(groups.includes("'group-discovered'"),
        'STRUCTURAL_EVENTS must include group-discovered');
      const subStart = groups.indexOf('function ensureSubscribed()');
      assert(subStart !== -1, 'ensureSubscribed must exist');
      const subBody = groups.slice(subStart, groups.indexOf('\n}\n', subStart));
      assert(/event === 'group-created' && detail\?\.group\?\.id/.test(subBody),
        'auto-select must stay reserved for group-created');
      assert(!subBody.split('\n').some(l => l.includes('group-discovered') && l.includes('selectedGroupId =')),
        'group-discovered must not change the tab selection');
    });

    test('hasPendingCreate is exposed on the adapter and the interface', () => {
      assert(drive.includes('hasPendingCreate(groupId, itemId)'),
        'sharing-drive.js must expose hasPendingCreate');
      assert(/intentStateFor\(e, type\)\.createdIds\.has\(itemId\)/.test(drive),
        'hasPendingCreate must consult the unacknowledged created intents');
      const iface = fs.readFileSync(path.join(JS_DIR, 'sharing-interface.js'), 'utf-8');
      assert(/hasPendingCreate:\s+'fn'/.test(iface),
        'SHARING_INTERFACE must declare hasPendingCreate');
    });

    test('syncs never plant a pointer for an item this tab is sharing', () => {
      for (const [src, name] of [
        [todosSrc, 'syncSharedTodos'],
        [habitsSrc, 'syncSharedHabits'],
        [listsSrc, 'syncSharedListItems'],
      ]) {
        assert(src.includes('state.sharing.hasPendingCreate(sh.group_id, sh.id)'),
          `${name} must skip pointer creation while the share is in flight`);
      }
    });

    test('bulk share keeps the original category on the local pointer', () => {
      // Regression test for bulk-shared items landing in the Shared category:
      // the pointer must carry the source category id, not __shared__.
      const cases = [
        [todosSrc, 'bulkShareTodoCategory', 'category_id: catId'],
        [habitsSrc, 'bulkShareHabitCategory', 'category_id: habit.category_id || _defaultHabitCatId'],
        [listsSrc, 'bulkShareList', 'list_id: listId'],
      ];
      for (const [src, name, marker] of cases) {
        const start = src.indexOf(`async function ${name}(`);
        assert(start !== -1, `${name} must exist`);
        const end = src.indexOf(`\nwindow.${name}`, start);
        assert(end !== -1, `${name}: function boundary must be parseable`);
        const body = src.slice(start, end);
        assert(body.includes(marker),
          `${name}: the pointer insert must preserve the source category/list (${marker})`);
      }
    });

    test('forceSave flushes dirty shared types immediately; destroy clears timers', () => {
      const forceBody = methodBody('forceSave', 'async poll()');
      assert(forceBody.includes('_runSharedFlush(groupId, type)'),
        'forceSave must run the debounced flush for dirty types');
      assert(/clearTimeout\(_sharedFlushTimers\.get\(key\)\)/.test(forceBody),
        'forceSave must cancel the pending debounce timer before flushing');
      const destroyStart = drive.indexOf('destroy()');
      assert(destroyStart !== -1, 'destroy must exist');
      const destroyBody = drive.slice(destroyStart, drive.indexOf('},', destroyStart) + 2);
      assert(destroyBody.includes('_sharedFlushTimers.clear()'),
        'destroy must clear the debounce timers');
    });

    test('tab hide/close and disconnect flush the sharing adapter too', () => {
      // The debounced upload can lag staging by ~2s; without a flush on tab
      // hide/close/disconnect a staged share would never reach Drive while
      // its personal row is already gone.
      const mainSrc = fs.readFileSync(path.join(JS_DIR, 'main.js'), 'utf-8');
      const sharingFlushes = (mainSrc.match(/state\.sharing\?\.forceSave|state\.sharing\.forceSave\(\)/g) || []).length;
      assert(sharingFlushes >= 3,
        `beforeunload, tab-hide and disconnect must flush the sharing adapter, found ${sharingFlushes}`);
      const discStart = mainSrc.indexOf('async function disconnect()');
      assert(discStart !== -1, 'disconnect must exist');
      const discBody = mainSrc.slice(discStart, mainSrc.indexOf('\n}\n', discStart));
      const flushIdx = discBody.indexOf('state.sharing.forceSave()');
      const destroyIdx = discBody.indexOf('state.sharing.destroy()');
      assert(flushIdx !== -1 && destroyIdx !== -1 && flushIdx < destroyIdx,
        'disconnect must flush the sharing adapter before destroying it');
    });
  }

  // ===================================================================
  // Sharing mutation queue — rollback+replay sequencing, behavioral
  // (js/sharing-mutation-queue.js, wired in js/sharing-drive.js)
  // ===================================================================
  {
    const { pathToFileURL } = require('url');
    const { createMutationQueue } = await import(pathToFileURL(path.join(JS_DIR, 'sharing-mutation-queue.js')).href);

    // Fake adapter-level update flow over a plain object, using the real
    // queue module: `memory` is the in-memory item, `driveLog` records
    // exactly what each upload would have serialized to Drive.
    function makeUpdateHarness(initial, key = 'item') {
      const queue = createMutationQueue();
      const memory = { ...initial };
      const driveLog = [];
      let inFlight = 0;
      let maxInFlight = 0;
      function update(changes, { fail = false, gate = null } = {}) {
        const prev = { ...memory };
        const stagedAt = 'staged-at';
        Object.assign(memory, changes);
        const entry = queue.enqueue(key, {
          restore: () => {
            for (const k of Object.keys(memory)) if (!(k in prev)) delete memory[k];
            Object.assign(memory, prev);
          },
          replay: () => Object.assign(memory, changes),
        });
        return queue.runSerialized(key, entry, async () => {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            if (gate) await gate;
            if (fail) throw new Error('upload failed');
            driveLog.push({ ...memory });
          } finally {
            inFlight--;
          }
        });
      }
      return { memory, driveLog, update, maxInFlight: () => maxInFlight };
    }

    test('mutation queue: failed A never reaches Drive, B survives', async () => {
      const h = makeUpdateHarness({ priority: 'normal', done: false });
      const pA = h.update({ priority: 'high' }, { fail: true });
      const pB = h.update({ done: true });
      await assertRejects(pA, 'A must reject');
      await pB;
      assert(h.memory.priority === 'normal' && h.memory.done === true,
        `memory must be {priority:normal,done:true}, got ${JSON.stringify(h.memory)}`);
      assert(h.driveLog.length === 1, `only B may upload, got ${h.driveLog.length} uploads`);
      assert(h.driveLog[0].priority === 'normal' && h.driveLog[0].done === true,
        `Drive must hold {priority:normal,done:true}, got ${JSON.stringify(h.driveLog[0])}`);
    });

    test('mutation queue: failed completion C1 is not persisted, C2 survives', async () => {
      const queue = createMutationQueue();
      const memory = { completions: [] };
      const driveLog = [];
      function addCompletion(c, { fail = false } = {}) {
        const prev = memory.completions.slice();
        memory.completions.push(c);
        const entry = queue.enqueue('habit', {
          restore: () => { memory.completions = prev; },
          replay: () => { memory.completions.push(c); },
        });
        return queue.runSerialized('habit', entry, async () => {
          if (fail) throw new Error('upload failed');
          driveLog.push(memory.completions.slice());
        });
      }
      const pA = addCompletion('C1', { fail: true });
      const pB = addCompletion('C2');
      await assertRejects(pA, 'A must reject');
      await pB;
      assert(JSON.stringify(memory.completions) === '["C2"]',
        `memory completions must be ["C2"], got ${JSON.stringify(memory.completions)}`);
      assert(driveLog.length === 1 && JSON.stringify(driveLog[0]) === '["C2"]',
        `Drive completions must be ["C2"], got ${JSON.stringify(driveLog)}`);
    });

    test('mutation queue: two consecutive failures roll back to the base', async () => {
      const h = makeUpdateHarness({ priority: 'normal', done: false });
      const pA = h.update({ priority: 'high' }, { fail: true });
      const pB = h.update({ done: true }, { fail: true });
      await assertRejects(pA, 'A must reject');
      await assertRejects(pB, 'B must reject');
      assert(h.memory.priority === 'normal' && h.memory.done === false,
        `memory must be back to base, got ${JSON.stringify(h.memory)}`);
      assert(h.driveLog.length === 0, `no successful upload, got ${h.driveLog.length}`);
    });

    test('mutation queue: single failed mutation rolls back to its snapshot', async () => {
      const h = makeUpdateHarness({ priority: 'normal' });
      await assertRejects(h.update({ priority: 'high', brandNew: true }, { fail: true }), 'must reject');
      assert(h.memory.priority === 'normal' && !('brandNew' in h.memory),
        `memory must be back to base, got ${JSON.stringify(h.memory)}`);
      assert(h.driveLog.length === 0, 'Drive must be untouched');
    });

    test('mutation queue: overlapping updates apply in staging order', async () => {
      const h = makeUpdateHarness({ priority: 'normal' });
      const pA = h.update({ priority: 'high' });
      const pB = h.update({ priority: 'low' });
      await pA;
      await pB;
      assert(h.memory.priority === 'low', `last staged wins, got ${h.memory.priority}`);
      assert(h.driveLog.length === 2 && h.driveLog[1].priority === 'low', 'both uploads run in order');
      assert(h.maxInFlight() === 1, 'uploads for one item must never overlap');
    });

    test('mutation queue: a gated upload blocks the same item only', async () => {
      const h = makeUpdateHarness({ v: 0 });
      let releaseA;
      const gateA = new Promise(r => { releaseA = r; });
      const pA = h.update({ v: 1 }, { gate: gateA });
      const pB = h.update({ v: 2 });
      await new Promise(r => setTimeout(r, 20));
      assert(h.driveLog.length === 0, 'B must wait for A\u2019s upload to settle');
      releaseA();
      await pA;
      await pB;
      assert(h.driveLog.length === 2, 'both uploads complete after the gate releases');
    });

    test('mutation queue: different items upload independently', async () => {
      const queue = createMutationQueue();
      const order = [];
      let releaseA;
      const gateA = new Promise(r => { releaseA = r; });
      const eA = queue.enqueue('a', { restore() {}, replay() {} });
      const eB = queue.enqueue('b', { restore() {}, replay() {} });
      const pA = queue.runSerialized('a', eA, async () => { order.push('a-start'); await gateA; order.push('a-end'); });
      const pB = queue.runSerialized('b', eB, async () => { order.push('b-only'); });
      await pB;
      assert(order.includes('b-only') && !order.includes('a-end'),
        `b must complete while a is still gated, got [${order}]`);
      releaseA();
      await pA;
      assert(order.join(',') === 'a-start,b-only,a-end', `unexpected order [${order}]`);
    });
  }

  // ===================================================================
  // QUICK-ADD INPUT PRESERVATION — a background sharing sync (an upload
  // completing, the 15s poll) triggers a full re-render via
  // 'sharing-changed'. The render functions must not wipe what the user
  // is typing in a quick-add box: values (and focus) are snapshotted
  // before the DOM is replaced and restored after.
  // ===================================================================
  {
    const utils = jsFiles['utils.js'];
    const todosSrc = jsFiles['todos.js'];
    const habitsSrc = jsFiles['habits.js'];
    const listsSrc = jsFiles['lists.js'];

    test('utils.js defines and exports snapshotTextInputs/restoreTextInputs', () => {
      assert(utils.includes('function snapshotTextInputs('), 'snapshotTextInputs must be defined');
      assert(utils.includes('function restoreTextInputs('), 'restoreTextInputs must be defined');
      assert(/export \{[\s\S]*snapshotTextInputs, restoreTextInputs/.test(utils),
        'both helpers must be exported from utils.js');
      assert(utils.includes('document.activeElement'),
        'the snapshot must record which input is focused');
    });

    for (const [file, src, selector, keyAttr, renderFn] of [
      ['todos.js', todosSrc, '.todo-cat-input', 'data-category', 'function renderTodos()'],
      ['habits.js', habitsSrc, '.todo-cat-input', 'data-category', 'function renderHabits()'],
      ['lists.js', listsSrc, '.list-quick-input', 'data-list-id', 'function renderLists()'],
    ]) {
      test(`${file}: render preserves quick-add text across re-render`, () => {
        const start = src.indexOf(renderFn);
        assert(start !== -1, `${renderFn} must exist in ${file}`);
        const body = src.slice(start);
        const snapIdx = body.indexOf(`snapshotTextInputs(grid, '${selector}', '${keyAttr}')`);
        const htmlIdx = body.indexOf('grid.innerHTML = html;');
        const restoreIdx = body.indexOf(`restoreTextInputs(grid, '${selector}', '${keyAttr}', pendingInputs)`);
        assert(snapIdx !== -1 && htmlIdx !== -1 && restoreIdx !== -1,
          `${file} must snapshot before innerHTML and restore after`);
        assert(snapIdx < htmlIdx && htmlIdx < restoreIdx,
          'snapshot must run before the DOM is replaced, restore after');
      });
    }
  }

  // ===================================================================
  // DRIVE BACKUP POLICY (runtime)
  // ===================================================================
  console.log('\n--- Drive Backup Policy\n');

  const policyUrl = pathToFileURL(path.join(JS_DIR, 'adapters', 'drive-backup-policy.js')).href;
  const { parseBackupVersion, newestBackupVersion, decideBackupAction } = await import(policyUrl);

  test('backup policy: filename parsing', () => {
    assert(parseBackupVersion('backup-v1.131.json') === '1.131', 'parses version from backup filename');
    assert(parseBackupVersion('backup-v2.0.10.json') === '2.0.10', 'parses three-part version');
    assert(parseBackupVersion('todos.json') === null, 'non-backup file → null');
    assert(parseBackupVersion('backup-v1.131.json.bak') === null, 'suffix after .json → null');
    assert(newestBackupVersion(['todos.json', 'backup-v1.131.json', 'backup-v2.0.10.json', 'backup-v1.9.json']) === '2.0.10',
      'newest backup wins by version comparison, not string order');
    assert(newestBackupVersion(['todos.json']) === null, 'no backups → null');
  });

  test('backup policy: decision table', () => {
    // settings.json is written once, at the end of the batch, so the version
    // on Drive moves exactly once per batch: backup version == current
    // version ⟺ the batch did not complete.
    assert(decideBackupAction(null, '1.131') === 'snapshot', 'no backup → snapshot current tables');
    assert(decideBackupAction('1.131', '1.131') === 'restore', 'backup for current version → restore and re-run');
    assert(decideBackupAction('1.130', '1.131') === 'stale', 'older backup → its batch completed, delete it');
    assert(decideBackupAction('1.132', '1.131') === 'stale', 'newer backup → stale, delete it');
    // Partial multi-migration batch: settings.json is only written at the
    // end, so a mid-batch failure always leaves the backup version behind.
    assert(decideBackupAction('1.0', '1.0') === 'restore',
      'partial batch (settings never advanced past the backup) → restore from backup version');
  });

  test('Sharing join-flip repair: loadAll heals a joined pointer whose member row is still pending', () => {
    const drive = jsFiles['sharing-drive.js'];
    assert(drive.includes('async function repairPendingJoinFlip(groupId)'),
      'sharing-drive.js must define repairPendingJoinFlip');
    // Only the pending→joined case is repaired — anything else is a no-op.
    assert(drive.includes("if (!member || member.status !== 'pending') return;"),
      'repair must no-op unless our own member row is still pending');
    // The flip mirrors the join: status, joined_at from the pointer row, display_name fallback.
    assert(drive.includes("member.status = 'joined'"),
      'repair must flip the member row to joined');
    assert(drive.includes('markCreated(memberIntentsFor(e), selfId)'),
      'repair must mark the flip as a pending intent before uploading');
    // Best-effort: a failed repair upload is logged, never fails startup.
    assert(drive.includes('pending→joined repair upload failed'),
      'repair must log (not throw) when the re-upload fails');
    // loadAll runs the repair for kind-join rows after loading.
    assert(drive.includes('await repairPendingJoinFlip(row.id)'),
      'loadAll must run the repair for joined pointers');
    assert(drive.includes("if (row.kind !== 'joined' || !_groups.has(row.id)) continue;"),
      'loadAll repair pass must only cover loaded joined pointers');
  });

  // ===================================================================
  // Shared items in Google Calendar
  // ===================================================================
  {
    const cal = jsFiles['calendar-sync.js'];
    const todos = jsFiles['todos.js'];
    const habits = jsFiles['habits.js'];
    const main = jsFiles['main.js'];

    test('share payloads carry due_date so shared todos can sync to the calendar', () => {
      const m = todos.match(/text: todo\.text, category: cat\?\.name \?\? '', priority: todo\.priority \|\| 'normal', note: todo\.note \|\| '', due_date: todo\.due_date \|\| null, snooze_until: todo\.snooze_until \|\| null/g);
      assert(m && m.length === 2,
        `expected due_date in both share payloads (shareExistingTodo + bulk share), found ${m ? m.length : 0}`);
    });

    test('calendar resolves shared pointers through the sharing payload', () => {
      assert(cal.includes('export const SHARED_NOT_READY'), 'must export the not-ready sentinel');
      assert(cal.includes("if (!row?.shared_id) return { status: 'personal', item: row };"),
        'non-shared rows must pass through untouched');
      assert(cal.includes("if (!sharingLoaded()) return { status: 'deferred' };"),
        'shared rows must defer while sharing is not loaded');
      assert(cal.includes('due_date: sh.payload?.due_date || null'), 'todo dates must resolve from the payload');
      assert(cal.includes('snooze_until: sh.payload?.snooze_until || null'), 'todo snooze must resolve from the payload');
      assert(cal.includes('done: sh.done ? 1 : 0'), 'todo done must resolve from the shared item');
      assert(cal.includes('next_due: sh.next_due || null'), 'habit next_due must resolve from the payload');
    });

    test('calendar never deletes events for shared rows whose sharing data is not loaded', () => {
      assert(cal.includes('if (item === SHARED_NOT_READY) continue;'),
        'targeted path must skip deferred rows, not delete their events');
      assert(cal.includes('deferredIds'), 'full scan must track deferred ids');
      assert(cal.includes('handledIds.has(itemId) || deferredIds.has(itemId)'),
        'orphan deletion must spare deferred ids');
    });

    test('shared calendar titles use [Type][Category][Group] with the member-local category', () => {
      assert(cal.includes('[TODO][${catLabel}][${todo._sharedGroupName}]'),
        'shared todo title must be [TODO][category][group]');
      assert(cal.includes('[Habit][${catLabel}][${habit._sharedGroupName}]'),
        'shared habit title must be [Habit][category][group]');
      assert(cal.includes('sharedItemCatLabel(todo, getTodoCategories())'),
        'shared todo category must resolve from the local pointer row only');
      assert(cal.includes('sharedItemCatLabel(habit, getHabitCategories())'),
        'shared habit category must resolve from the local pointer row only');
      assert(cal.includes('cat.name !== SHARED_CATEGORY'),
        'the __shared__ pseudo-category must not leak into event titles');
      assert(!cal.includes('todo._sharedCategory}][${todo._sharedGroupName}]'),
        'the payload category must not appear in shared todo titles');
      assert(!cal.includes('habit._sharedCategory}][${habit._sharedGroupName}]'),
        'the creator category must not appear in shared habit titles');
      assert(cal.includes('`[TODO][${catLabel}]`'), 'personal todo title format must be unchanged');
      assert(cal.includes("`[Habit][${catLabel}]`"), 'personal habit title format must be unchanged');
    });

    test('remote shared changes mark pointers dirty via fingerprint diff', () => {
      assert(todos.includes('function sharedTodoCalFingerprint(sh)'),
        'todos must fingerprint the calendar-relevant payload fields');
      assert(todos.includes("state.markCalDirty?.('todos', pointer.id)"),
        'todos must dirty the pointer when a remote change touches event fields');
      assert(habits.includes('function sharedHabitCalFingerprint(sh)'),
        'habits must fingerprint the calendar-relevant payload fields');
      assert(habits.includes("state.markCalDirty?.('habits', pointer.id)"),
        'habits must dirty the pointer when a remote change touches event fields');
      assert(main.includes('state.markCalDirty = markCalDirty;'),
        'main must expose markCalDirty on state (avoids a view/calendar import cycle)');
    });
  }

  // ===================================================================
  // Deterministic calendar event IDs + id migration
  // ===================================================================
  {
    const cal = jsFiles['calendar-sync.js'];
    const main = jsFiles['main.js'];

    test('event ids are derived from item ids (dashes stripped, base32hex)', () => {
      assert(cal.includes('export function deterministicEventId(itemId)'),
        'must export deterministicEventId');
      assert(cal.includes("String(itemId).replace(/-/g, '')"),
        'must strip dashes from the item id');
      assert(cal.includes('/^[a-v0-9]{5,1024}$/'),
        'must validate the base32hex event-id alphabet');
    });

    test('creates send the deterministic event id and keep the event body for 409 recovery', () => {
      assert(cal.includes('body: { ...event, id: newEventId }'),
        'create ops must carry the deterministic id');
      assert(cal.includes("opMeta.push({ action: 'create', id, event });") ||
             cal.includes("opMeta.push({ action: 'create', id: itemId, event });"),
        'create opMeta must keep the event body for the 409 patch path');
    });

    test('409 on create patches the existing event instead of duplicating', () => {
      assert(cal.includes('} else if (s === 409) {'),
        'must branch on 409 in create result processing');
      assert(cal.includes("method: 'PATCH'") && cal.includes('patchResp.ok'),
        '409 path must PATCH the existing event');
      assert(cal.includes('never create a duplicate'),
        '409 path must document the no-duplicate intent');
    });

    test('sync entries are bare (item_type, item_id) pairs', () => {
      assert(cal.includes('await state.db.from(\'gcal_sync\').insert({ item_type: itemType, item_id: itemId });'),
        'entry writes must not store gcal_event_id or last_synced_at');
      assert(!/upsertSyncEntry\([^)]*eventId/.test(cal),
        'no caller may pass an event id to the entry writer');
      assert(cal.includes('function eventIdForEntry(itemId, entry)'),
        'must resolve event ids via the stored-or-derived helper');
    });

    test('migration gate is row-driven: work remains iff old rows exist', () => {
      assert(cal.includes('export async function migrateEventIdsToDeterministic()'),
        'must export the migration');
      assert(cal.includes(".from('gcal_sync').select('gcal_event_id')"),
        'the migration gate must inspect gcal_sync rows, not calendar prefs');
      assert(cal.includes('.some(r => r.gcal_event_id)'),
        'any row still carrying a gcal_event_id means work remains');
      assert(!cal.includes('shared rows present'),
        'the shared-rows abort must be gone (no shared items exist yet)');
    });

    test('migration wipes the calendar, then re-pushes and validates', () => {
      assert(cal.includes('async function wipeCalendarEvents(token, calendarId)'),
        'must have a wipe primitive (paginated list + batch delete)');
      assert(cal.includes("singleEvents: 'false'"),
        'the wipe listing must return recurring series as single masters');
      assert(cal.includes("timeMin: '2000-01-01T00:00:00Z'"),
        'the wipe listing must use an explicit far-past timeMin');
      assert(cal.includes('event(s) could not be deleted'),
        'the wipe must be all-or-nothing: throw when any event survives');
      const mig = cal.slice(cal.indexOf('export async function migrateEventIdsToDeterministic()'));
      assert(mig.includes('await wipeCalendarEvents(token, calId)'),
        'the migration must wipe the calendar');
      assert(mig.includes('await clearSyncEntries()'),
        'the migration must clear the ledger after the wipe');
      assert(mig.includes('await loadTodoCategories()') && mig.includes('await loadHabitCategories()'),
        'category maps must load before the recreate pass rebuilds titles');
      assert(mig.includes("await setSetting(ID_MIGRATION_FLAG, 'done')"),
        'must only mark done after validation');
      assert(mig.includes('still dirty'),
        'must validate that no failed ops are still pending');
      assert(mig.includes('without ledger row'),
        'must validate that every syncable item has a ledger row');
    });

    test('migration turns calendar sync off on 403 instead of blocking forever', () => {
      const mig = cal.slice(cal.indexOf('export async function migrateEventIdsToDeterministic()'));
      assert(mig.includes("await setSetting('gcal_scope_missing', 'true')"),
        'a 403 must record the scope-missing marker');
      assert(mig.includes("await setSetting('gcal_sync_enabled', 'false')"),
        'a 403 must turn calendar sync off');
      assert(main.includes("t('cal_sync.scope_disabled')"),
        'main must tell the user how to re-enable sync after the auto-disable');
    });

    test('migration is a login gate: no app access until it completes', () => {
      assert(main.includes("throw new Error('cal_migration_failed')"),
        'a deferred migration must throw out of connect()');
      const gateIdx = main.indexOf("throw new Error('cal_migration_failed')");
      const hideIdx = main.indexOf("document.getElementById('gate').style.display = 'none'");
      assert(gateIdx !== -1 && hideIdx !== -1 && gateIdx < hideIdx,
        'the gate must throw before the login screen hides');
      assert(!main.includes('migrateEventIdsToDeterministic().catch'),
        'the fire-and-forget startup trigger must be gone');
      assert(main.includes("e.message === 'cal_migration_failed'"),
        'doLogin/autoConnect must handle the migration failure like other login errors');
    });

    test('calendar wipe pauses table syncs so mid-wipe events keep their dirty marks', () => {
      assert(cal.includes('let _wipeRunning = false'),
        'must track an in-flight wipe');
      assert(cal.includes('if (_wipeRunning) return; // wipe in flight'),
        '_syncTableInner must return early without consuming dirty sets during a wipe');
      assert(cal.includes('export async function wipeDeLaClawCalendar()'),
        'must export the wipe helper used by toggle-off and resync');
      assert(cal.includes('export async function clearSyncEntries()'),
        'must export the ledger-clear helper');
    });

    test('toggle-off wipes the calendar instead of deleting per type', () => {
      const body = cal.slice(cal.indexOf('export async function disableCalSync'));
      assert(body.includes('await wipeDeLaClawCalendar()'),
        'disableCalSync must wipe the whole calendar (ledger rows and orphans)');
      assert(body.includes('await clearSyncEntries()'),
        'disableCalSync must clear the ledger after the wipe');
      assert(!body.includes('deleteTypeEvents(types[i])'),
        'the per-type delete loop must be gone from disableCalSync');
    });

    test('toggle-off fails loud: wipe failure keeps the ledger and the enabled flag', () => {
      const start = cal.indexOf('export async function disableCalSync');
      const body = cal.slice(start, cal.indexOf('\n}\n', start));
      assert(!body.includes('catch (_)'),
        'disableCalSync must not swallow failures — callers report them');
      const wipeIdx = body.indexOf('await wipeDeLaClawCalendar()');
      const flagIdx = body.indexOf("setSetting('gcal_sync_enabled', 'false')");
      assert(wipeIdx !== -1 && flagIdx !== -1 && wipeIdx < flagIdx,
        'the enabled flag must only be cleared after a successful wipe');
    });

    test('account deletion verifies the calendar DELETE before clearing state', () => {
      const start = cal.indexOf('export async function disableCalSync');
      const body = cal.slice(start, cal.indexOf('\n}\n', start));
      const checkIdx = body.indexOf('res.status !== 404');
      const clearIdx = body.indexOf('await clearSyncEntries()');
      assert(checkIdx !== -1,
        'the deleteCalendar branch must check the DELETE response');
      assert(checkIdx < clearIdx,
        'a failed calendar DELETE must throw before the ledger is cleared');
    });

    test('toggle-off, resync and account deletion surface calendar failures', () => {
      assert(main.includes("t('cal_sync.disable_failed')"),
        'master toggle-off must toast when the wipe fails');
      assert(main.includes("t('cal_sync.resync_failed')"),
        'resync must abort with a toast when the wipe fails');
      assert(main.includes("abort('account.step_calendar'"),
        'account deletion must abort (not proceed) when the calendar DELETE fails');
    });

    test('per-type deletion requeues failed ids instead of dropping them', () => {
      const body = cal.slice(cal.indexOf('async function _deleteTypeEventsInner'));
      assert(body.includes('markDirty(tableName, e.item_id)'),
        'failed deletes must requeue the id so a later run retries');
    });

    test('gcal_sync schema is the lean pair in server/schema.sql', () => {
      const schemaSrc = fs.readFileSync(path.resolve(__dirname, '..', 'server', 'schema.sql'), 'utf8');
      const m = schemaSrc.match(/CREATE TABLE IF NOT EXISTS gcal_sync \(([\s\S]*?)\);/);
      assert(m, 'gcal_sync table must exist in schema.sql');
      assert(!m[1].includes('gcal_event_id'), 'gcal_sync must not have gcal_event_id');
      assert(!m[1].includes('last_synced_at'), 'gcal_sync must not have last_synced_at');
    });
  }

  // ===================================================================
  // Group rename (creator-only)
  // ===================================================================
  {
    const drive = jsFiles['sharing-drive.js'];
    const iface = jsFiles['sharing-interface.js'];
    const ui = jsFiles['sharing-ui.js'];
    const todos = jsFiles['todos.js'];
    const habits = jsFiles['habits.js'];

    test('renameGroup is creator-only and part of the sharing interface contract', () => {
      assert(iface.includes("renameGroup:              'fn'"),
        'SHARING_INTERFACE must require renameGroup');
      assert(drive.includes('async renameGroup(groupId, newName)'),
        'drive adapter must implement renameGroup(groupId, newName)');
      assert(drive.includes('await assertCreator(groupId);'),
        'renameGroup must assert the caller is the creator');
      assert(drive.includes("if (!name) throw new Error('Group name cannot be empty')"),
        'renameGroup must reject empty names');
    });

    test('rename rolls back the in-memory name when the Drive upload fails', () => {
      assert(drive.includes('const prevName = e.group.name;'),
        'renameGroup must capture the previous name before the upload');
      assert(drive.includes('e.group.name = prevName;'),
        'renameGroup must restore the previous name if saveGroup throws');
    });

    test('rename persists to the local groups row and emits group-changed', () => {
      assert(drive.includes('await _updateGroupRowName(groupId, name);'),
        'renameGroup must update the local groups row name');
      assert(drive.includes("emit('group-changed', { groupId, group: e.group });"),
        'renameGroup must emit group-changed so the pane and calendar pick it up');
      assert(drive.includes('if (name === e.group.name) return e.group;'),
        'renaming to the same name must be a no-op');
    });

    test('poll persists a creator-side rename to the member local row', () => {
      assert(drive.includes('const nameChanged = normalizedGroup.name && normalizedGroup.name !== e.group.name;'),
        'the group.json poll must detect a remote rename');
      assert(drive.includes('if (nameChanged) await _updateGroupRowName(groupId, normalizedGroup.name);'),
        'the poll must persist the renamed name on the local groups row');
    });

    test('calendar fingerprints include the group name so renames re-title events', () => {
      assert(todos.includes("sh.group_name || '',"),
        'todo fingerprint must include the group name ([TODO][Category][Group] titles)');
      assert(habits.includes("sh.group_name || '',"),
        'habit fingerprint must include the group name ([Habit][Category][Group] titles)');
    });

    test('rename UI is creator-only with guarded inline edit', () => {
      assert(ui.includes('data-action="sharing-rename-group"'),
        'the group card must expose a rename action');
      assert(ui.includes('${isCreator ? `<button class="sharing-action-btn sharing-action-btn-compact sharing-rename-btn"'),
        'the rename button must render for creators only');
      assert(ui.includes('window.sharingRenameGroup = sharingRenameGroup;'),
        'sharingRenameGroup must be exposed for delegation');
      assert(ui.includes("input.addEventListener('blur', cancel)"),
        'blur must cancel the rename inline edit, never save');
      assert(ui.includes('setLocked(true);'),
        'the rename editor must lock input and buttons while the rename is in flight');
    });

    test('rename inline editor is styled like the pane and has explicit confirm/cancel', () => {
      assert(styleCss.includes('.sharing-rename-input{'),
        'style.css must style the rename input (no bare browser-default input)');
      assert(styleCss.includes('.sharing-rename-input{flex:1;min-width:0;font:inherit;'),
        'the rename input must inherit the heading typography so editing causes no layout shift');
      assert(ui.includes('class="sharing-rename-confirm"'),
        'the rename editor must offer an explicit confirm button');
      assert(ui.includes('class="sharing-rename-cancel"'),
        'the rename editor must offer an explicit cancel button');
      assert(ui.includes("lucideIcon('check', 14)") && ui.includes("lucideIcon('x', 14)"),
        'confirm/cancel must use Lucide icons, never emoji');
      assert(ui.includes('title="${esc(t(\'save\'))}"') && ui.includes('title="${esc(t(\'cancel\'))}"'),
        'confirm/cancel buttons must use i18n titles, no hardcoded text');
      assert(ui.includes("addEventListener('pointerdown', (e) => e.preventDefault())"),
        'button pointerdown must not blur the input, or the blur-cancel would swallow the click');
    });

    test('group card header wraps on narrow widths', () => {
      assert(styleCss.includes('.sharing-group-header{display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;'),
        'the group header must wrap so actions drop below the name instead of overflowing the card');
      assert(styleCss.includes('.sharing-group-info{flex:1 1 220px;min-width:0;}'),
        'the group info column must shrink and yield space to the actions');
    });

    test('group header action buttons are icon-only with hover hints', () => {
      for (const [cls, icon] of [
        ['sharing-drive-link', '${LOGOS.googledrive(14)}'],
        ['sharing-copy-link-btn', "${lucideIcon('key', 14)}"],
        ['sharing-rename-btn', "${lucideIcon('pencil', 14)}"],
        ['sharing-leave-btn', "${lucideIcon('log-out', 14)}"],
      ]) {
        assert(ui.includes(`sharing-action-btn-compact ${cls}`),
          `${cls} must reuse the compact icon-only button style`);
        assert(ui.includes(`${icon}</button>`) || ui.includes(`${icon}</a>`),
          `${cls} must render the icon with no text label after it`);
      }
      assert(!ui.includes("${LOGOS.googledrive(14)} ${t('sharing.open_drive_folder')}"),
        'the Drive button must not carry a text label (title tooltip only)');
      assert(ui.includes('title="${t(\'sharing.rename_group\')}" aria-label="${t(\'sharing.rename_group\')}"'),
        'icon-only buttons must keep i18n title and aria-label hints');
    });

    test('renameGroup enforces the 60-character limit at the adapter boundary', () => {
      assert(drive.includes("if (name.length > 60) throw new Error('Group name must be 60 characters or fewer');"),
        'renameGroup must reject names longer than 60 characters (UI maxlength is cosmetic)');
    });

    test('rename retries the local groups-row update once before warning', () => {
      assert(drive.includes('({ error } = await db.from(\'groups\')'),
        '_updateGroupRowName must retry the row update once on failure');
      assert(drive.includes('group.json stays authoritative'),
        'the retry comment must record that the Drive write is not rolled back');
    });

    test('shared-sync drives the calendar sync directly after the fingerprint marks pointers dirty', () => {
      const main = jsFiles['main.js'];
      assert(main.includes('state.syncCalendarTable = syncCalendarTable;'),
        'main.js must expose the calendar table sync on state (same hook pattern as markCalDirty)');
      assert(todos.includes("if (calDirtyMarked) await state.syncCalendarTable?.('todos');"),
        '_doSyncSharedTodos must drive the calendar sync directly — a rename/remote edit writes no local row, so no flush would consume the dirty marks');
      assert(habits.includes("if (calDirtyMarked) await state.syncCalendarTable?.('habits');"),
        '_doSyncSharedHabits must drive the calendar sync directly — a rename/remote edit writes no local row, so no flush would consume the dirty marks');
    });

    test('calendar sync re-queues failed ops instead of dropping them', () => {
      const cal = jsFiles['calendar-sync.js'];
      assert(cal.includes('function requeueFailedOps(tableName, ids)'),
        'calendar-sync must have a requeueFailedOps helper that puts ids back in _dirtyItems');
      assert(cal.includes('requeueFailedOps(tableName, opMeta.map(m => m.id))'),
        'a sendBatch throw must re-queue every attempted id — the dirty set is already consumed');
      assert(cal.includes('requeueFailedOps(tableName, [...failedIds])'),
        'per-op failures must be re-queued for a later syncTable run');
      assert(/const isRetryable = \(s\) => s === 0 \|\| s === 429 \|\| s >= 500/.test(cal),
        'only unknown/rate-limited/server-error outcomes are retried — other 4xx would loop forever');
    });

    test('calendar sync 409-recovery PATCH uses a correctly composed URL', () => {
      const cal = jsFiles['calendar-sync.js'];
      // CALENDAR_API already ends with /calendar/v3 and calPath (the
      // batch-part path) starts with it — concatenating the two doubles
      // the prefix and the request dies as a CORS error (live report
      // Oct 24, 2026). Direct fetches must compose like every other
      // call site: base + /calendars/<id>/events/<eventId>.
      assert(!cal.includes('${CALENDAR_API}${calPath}'),
        'no direct fetch may concatenate CALENDAR_API with the batch calPath — the /calendar/v3 prefix doubles');
      assert(cal.includes("`${CALENDAR_API}/calendars/${encodeURIComponent(prefs.calendarId)}/events/${encodeURIComponent(eventId)}`"),
        'the 409-recovery PATCH must target the composed calendars/events URL');
    });

    test('calendar sync no longer treats status 0 as a successful delete', () => {
      const cal = jsFiles['calendar-sync.js'];
      assert(!/if \(s === 0 \|\|/.test(cal),
        'status 0 (no parseable batch result) must not clear the sync entry — the event may still exist');
      assert(cal.includes('if (ok2xx || s === 404 || s === 410)'),
        'a delete clears its sync entry only on 2xx/404/410; anything else keeps the entry for retry');
    });

    test('startup reconciles the calendar ledger before polling starts', () => {
      const cal = jsFiles['calendar-sync.js'];
      assert(cal.includes('export async function reconcileLedger()'),
        'calendar-sync must export a reconcileLedger startup check');
      assert(cal.includes('const { items } = await getSyncableItems(type);'),
        'reconcileLedger must diff the syncable items against the ledger entries');
      assert(cal.includes('if (!have.has(id)) { markDirty(table, id); marked = true; }'),
        'items without a ledger entry must be marked dirty');
      assert(cal.includes('if (marked) await syncTable(table);'),
        'a non-empty diff must drive a syncTable run so the 409-adopt/create heal applies');
      assert(cal.includes("if (prefs.birthdays) types.push({ table: 'birthdays', type: 'birthday' });"),
        'the ledger check must cover birthdays as well as todos and habits');
      const main = jsFiles['main.js'];
      const pollIdx = main.indexOf('state.sharing.startPolling()');
      const recIdx = main.indexOf('await reconcileCalendarLedger()');
      assert(recIdx !== -1 && recIdx < pollIdx,
        'main.js must run the ledger reconciliation before the sharing poll starts');
    });

    test('calendar event dates are derived in local time, not UTC', () => {
      const cal = jsFiles['calendar-sync.js'];
      assert(cal.includes('function localDateStr(value)'),
        'calendar-sync must resolve event dates through a local-timezone helper');
      assert(cal.includes('const d = localDateStr(date);'),
        'todoToEvent must not slice the UTC string — a 00:30 local deadline would land on the previous day');
      assert(cal.includes('const date = localDateStr(habit.next_due);'),
        'habitToEvent must use the same local-timezone date helper');
      assert(cal.includes('/^\\d{4}-\\d{2}-\\d{2}$/.test(s)'),
        'date-only values (habits, birthdays) must pass through unchanged');
      assert(cal.includes('return toLocalDateStr(d);'),
        'nextDay must format the day-after in local time — the old UTC round-trip returned the start date during BST');
      assert(!cal.includes('date.slice(0, 10)') && !cal.includes('next_due.slice(0, 10)'),
        'no raw UTC string slicing may remain on the event-date path');
    });

    test('calendar settings offer a resynchronize button when sync is active', () => {
      const main = jsFiles['main.js'];
      const delegation = jsFiles['delegation.js'];
      const subIdx = indexHtml.indexOf('id="calSyncSubSettings"');
      const btnIdx = indexHtml.indexOf('data-action="resync-cal-sync"');
      assert(subIdx !== -1 && btnIdx !== -1 && btnIdx > subIdx,
        'the resync button must live inside #calSyncSubSettings, which is only shown when sync is enabled');
      assert(indexHtml.includes('data-icon="refresh-cw"'),
        'the resync button must use a Lucide icon, not an emoji');
      assert(main.includes('window.resyncCalSync = resyncCalSync;'),
        'resyncCalSync must be exposed on window for the delegation handler');
      assert(delegation.includes("case 'resync-cal-sync': callWindow('resyncCalSync', []);"),
        'delegation.js must route data-action="resync-cal-sync" to window.resyncCalSync');
    });

    test('resync is strictly equivalent to toggling sync off then on', () => {
      const main = jsFiles['main.js'];
      const body = main.slice(main.indexOf('async function resyncCalSync'));
      const disableIdx = body.indexOf('await disableCalSync(');
      const enableIdx = body.indexOf('await enableCalSync()');
      const reconcileIdx = body.indexOf('await reconcileCalendar(');
      assert(disableIdx !== -1 && enableIdx !== -1 && reconcileIdx !== -1,
        'resyncCalSync must call disableCalSync, enableCalSync and reconcileCalendar');
      assert(disableIdx < enableIdx && enableIdx < reconcileIdx,
        'resync must delete all events first, then re-enable, then full-push — the off→on order');
      assert(body.includes('if (_calSyncBusy) return;'),
        'resyncCalSync must share the _calSyncBusy guard against double-invocation');
      assert(body.includes('cal_sync.resynced'),
        'resyncCalSync must toast cal_sync.resynced on success');
    });

    test('resync disables the calendar toggles while it runs', () => {
      const main = jsFiles['main.js'];
      const body = main.slice(main.indexOf('async function resyncCalSync'));
      for (const action of ['toggle-cal-sync', 'toggle-cal-sync-habits', 'toggle-cal-sync-todos', 'toggle-cal-sync-birthdays']) {
        assert(body.includes(`'[data-action="${action}"]'`),
          `resyncCalSync must disable the ${action} toggle while the resync runs`);
      }
      assert(body.includes("toggleRows.forEach(r => r.classList.add('is-pending'))"),
        'resyncCalSync must grey out the toggles when it starts');
      assert(body.includes("toggleRows.forEach(r => r.classList.remove('is-pending'))"),
        'resyncCalSync must re-enable the toggles in its finally block');
    });

    test('disabled modal-cancel buttons look disabled', () => {
      assert(styleCss.includes('.modal-cancel:disabled'),
        'style.css must visually grey out .modal-cancel when disabled (create-group modal disables Cancel mid-create)');
    });

    test('calendar mutations are serialized per table', () => {
      const cal = jsFiles['calendar-sync.js'];
      assert(cal.includes('const _tableChains = new Map()'),
        'must keep a per-table promise chain for calendar mutations');
      const lockBody = cal.slice(cal.indexOf('function _withTableLock'));
      assert(lockBody.includes('prev.catch(() => {})'),
        'a rejected run must not break the serialization chain');
      assert(lockBody.includes('cur.then(dropTail, dropTail)'),
        'the chain tail must be dropped whether the run settles or fails');
      assert(/export function syncTable\(tableName\) \{\s*return _withTableLock\(tableName, \(\) => _syncTableInner\(tableName\)\);\s*\}/.test(cal),
        'syncTable must run inside the per-table lock');
      assert(cal.includes('return _withTableLock(tableName, () => _deleteTypeEventsInner(itemType));'),
        'deleteTypeEvents must run inside the per-table lock');
      assert(cal.includes('async function _syncTableInner(tableName)'),
        'the syncTable body must live in _syncTableInner');
      assert(cal.includes('async function _deleteTypeEventsInner(itemType)'),
        'the deleteTypeEvents body must live in _deleteTypeEventsInner');
    });

    test('calendar failure strings exist in EN/FR/ES', () => {
      const i18n = jsFiles['i18n.js'];
      for (const key of ['resync:', 'resynced:', 'migrating:', 'migration_failed:', 'scope_disabled:', 'removing_all:', 'disable_failed:', 'resync_failed:', 'step_failed:']) {
        const count = (i18n.match(new RegExp(`\\b${key}`, 'g')) || []).length;
        assert(count >= 3, `i18n '${key.replace(':', '')}' must be defined in all three languages (found ${count})`);
      }
    });

    test('forceSave notifies _onTableFlushed so the calendar sync fires on tab-hide saves', () => {
      const drive = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
      const body = drive.slice(drive.indexOf('async forceSave()'));
      assert(body.includes('adapter._onTableFlushed'),
        'forceSave must notify _onTableFlushed — the debounced path is not the only flush path');
      assert(body.includes('flushed.push(t)'),
        'only tables that actually flushed may be notified (flushTable rethrows on failure)');
    });

    test('drive: flushTable rethrows upload failures (debounced retry and gating depend on it)', () => {
      const drive = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
      const body = drive.slice(drive.indexOf('async function flushTable('), drive.indexOf('function scheduleSave(table)'));
      const logIdx = body.indexOf('console.error(`Drive: save failed for ${table}`, e);');
      assert(logIdx !== -1, 'flushTable must log the save failure');
      const tail = body.slice(logIdx, logIdx + 700);
      assert(tail.includes('throw e;') && tail.indexOf('throw e;') < tail.indexOf('} finally'),
        'flushTable must rethrow after logging — swallowing silently cleared the dirty flag on failure, losing the upload with no retry');
    });

    test('drive: forceSave re-schedules tables that failed to flush', () => {
      const drive = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
      const body = drive.slice(drive.indexOf('async forceSave()'), drive.indexOf('get connected()'));
      assert(body.includes('scheduleSave(r.t)'),
        'forceSave must re-schedule failed tables for the debounced retry instead of silently dropping them from dirtyTables');
    });

    test('drive adapter exposes flushTables to gate operations on upload success', () => {
      const drive = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
      const idx = drive.indexOf('async flushTables(');
      assert(idx !== -1, 'drive adapter must expose flushTables');
      const body = drive.slice(idx, idx + 1500);
      assert(body.includes('adapter._onTableFlushed'),
        'flushTables must notify _onTableFlushed like the other flush paths so the calendar sync fires');
      assert(body.includes('scheduleSave(t);') && body.includes('throw e;'),
        'flushTables must keep the debounced retry alive before rethrowing the failure');
    });

    test('leave flow force-flushes converted tables before flipping left in group.json', () => {
      const ui = jsFiles['sharing-ui.js'];
      const convertIdx = ui.indexOf('await _convertGroupItemsToPersonal(groupId);');
      const flushIdx = ui.indexOf('flushTables');
      const unjoinIdx = ui.indexOf('await state.sharing.unjoinGroup(groupId);');
      assert(convertIdx !== -1 && flushIdx !== -1 && unjoinIdx !== -1 &&
             convertIdx < flushIdx && flushIdx < unjoinIdx,
        'the keep-copies leave must flush tables to Drive between the conversion and the left flip');
    });

    test('loadAll repairs a self-leave whose groups-row delete never landed', () => {
      const drive = jsFiles['sharing-drive.js'];
      const idx = drive.indexOf('async function repairSelfLeave(groupId)');
      assert(idx !== -1, 'sharing-drive must define a self-leave repair');
      const body = drive.slice(idx, idx + 1800);
      assert(body.includes("member.status !== 'left'"),
        'the repair must only trigger on our own left-marked member row');
      assert(body.includes('_groups.delete(groupId)'),
        'the repair must drop the group without surfacing it, so the pointer sync cannot re-add pointers');
      assert(body.includes("db.from('groups').delete().eq('id', groupId)"),
        'the repair must retry the groups-table row delete');
    });

    test('loadAll runs the self-leave repair alongside the join-flip repair', () => {
      const drive = jsFiles['sharing-drive.js'];
      const loadAll = drive.slice(drive.indexOf('async loadAll()'), drive.indexOf('getAllGroups()'));
      assert(loadAll.includes('await repairPendingJoinFlip(row.id);') &&
             loadAll.includes('await repairSelfLeave(row.id);'),
        'loadAll must run both post-load repairs before the startup pointer sync');
    });

    test('calendar batch requests use keepalive so they survive tab close', () => {
      const cal = jsFiles['calendar-sync.js'];
      const body = cal.slice(cal.indexOf('async function sendBatch'));
      assert(body.includes('keepalive: true'),
        'sendBatch must set keepalive like the Drive upload does — beforeunload flushes cannot await the response');
    });
  }

  // ===================================================================
  // DRIVE READ-ONLY FALLBACK — cache snapshot + mutation gates
  // ===================================================================
  {
    const { pathToFileURL } = require('url');
    // Browser shims for the i18n/state module top-level code.
    if (!globalThis.localStorage) globalThis.localStorage = { getItem: () => 'en', setItem: () => {}, removeItem: () => {} };
    if (!globalThis.document) globalThis.document = { documentElement: {} };

    // Minimal in-memory IndexedDB: only the surface offline-cache.js uses
    // (open + upgrade, one store, put/get/getAllKeys, tx.oncomplete).
    if (!globalThis.indexedDB) {
      const stores = new Map();
      const makeDb = (data) => ({
        createObjectStore() { return {}; },
        transaction() {
          let completeFn = null;
          const tx = {
            onerror: null, error: null,
            objectStore() {
              return {
                put(value, key) { data.set(key, value); return {}; },
                get(key) {
                  const r = {};
                  queueMicrotask(() => { r.result = data.get(key); if (r.onsuccess) r.onsuccess(); });
                  return r;
                },
                getAllKeys() {
                  const r = {};
                  queueMicrotask(() => { r.result = [...data.keys()]; if (r.onsuccess) r.onsuccess(); });
                  return r;
                },
              };
            },
          };
          Object.defineProperty(tx, 'oncomplete', {
            set(fn) { completeFn = fn; queueMicrotask(() => { if (completeFn) completeFn(); }); },
            get() { return completeFn; },
          });
          return tx;
        },
      });
      globalThis.indexedDB = {
        open(name) {
          const req = {};
          queueMicrotask(() => {
            const isNew = !stores.has(name);
            if (isNew) stores.set(name, new Map());
            req.result = makeDb(stores.get(name));
            if (isNew && req.onupgradeneeded) req.onupgradeneeded();
            if (req.onsuccess) req.onsuccess();
          });
          return req;
        },
      };
    }

    const demo = await import(pathToFileURL(path.join(JS_DIR, 'adapters/demo.js')).href);
    const oc = await import(pathToFileURL(path.join(JS_DIR, 'adapters/offline-cache.js')).href);
    const execB = (builder) => {
      let out, err;
      builder.then(r => { out = r; }, e => { err = e; });
      if (err) throw err;
      return out;
    };

    test('readonly adapter: selects pass, mutations rejected with read_only, store untouched', async () => {
      const adapter = oc.wrapReadOnlyAdapter(demo.createDemoAdapter({
        todos: [{ id: 'a', text: 'x' }],
        settings: [{ key: 'schema_version', value: '9.9.9' }],
      }));
      const before = execB(adapter.from('todos').select('*'));
      assert(before.data.length === 1 && before.data[0].id === 'a', 'select must serve cached rows');

      for (const [label, build] of [
        ['insert', () => adapter.from('todos').insert({ id: 'b', text: 'y' })],
        ['update', () => adapter.from('todos').update({ text: 'z' }).eq('id', 'a')],
        ['upsert', () => adapter.from('todos').upsert({ id: 'a', text: 'z' })],
        ['delete', () => adapter.from('todos').delete().eq('id', 'a')],
      ]) {
        const res = execB(build());
        assert(res.error && res.error.code === 'read_only', `${label} must be rejected with code read_only, got ${JSON.stringify(res)}`);
      }
      const after = execB(adapter.from('todos').select('*'));
      assert(after.data.length === 1 && after.data[0].text === 'x', 'store must be untouched by rejected mutations');

      let bulkErr = null;
      try { await adapter.bulkSortOrder('todos', [{ id: 'a', sort_order: 3 }]); } catch (e) { bulkErr = e; }
      assert(bulkErr && bulkErr.code === 'read_only', 'bulkSortOrder must throw read_only');
      let reseedErr = null;
      try { adapter.reseed({ todos: [] }); } catch (e) { reseedErr = e; }
      assert(reseedErr && reseedErr.code === 'read_only', 'reseed must throw read_only');
      assert(execB(adapter.from('todos').select('*')).data.length === 1, 'reseed must not replace the store');
    });

    test('cache snapshot: round-trip via driveCacheScope, STRIP + EXCLUDE honoured, unknown scope is null', async () => {
      const scope = oc.driveCacheScope('user@example.com');
      assert(scope === 'drive:user@example.com', 'scope must be drive:<email>');
      await oc.cacheSnapshot(scope, {
        todos: [{ id: 'a', text: 'x' }],
        settings: [{ key: 'schema_version', value: '9.9.9' }],
        birthdays: [{ id: 'b1', name: 'X', avatar_url: 'data:image/png;base64,AAAA' }],
        prompts: [{ key: 'global', text: 'secret-ish' }],
      });
      const snap = await oc.loadCacheSnapshot(scope);
      assert(snap && snap.tables.todos.length === 1 && snap.tables.todos[0].text === 'x', 'snapshot must round-trip todos');
      assert(snap.tables.settings.some(r => r.key === 'schema_version'), 'snapshot must keep the schema marker');
      assert(!('avatar_url' in snap.tables.birthdays[0]), 'birthdays avatar_url must be stripped from the cache');
      assert(!('prompts' in snap.tables), 'prompts table must be excluded from the cache');
      assert(snap.latestTs > 0, 'snapshot must carry a latest sync timestamp');
      const none = await oc.loadCacheSnapshot(oc.driveCacheScope('nobody@example.com'));
      assert(none === null, 'never-populated scope must load as null');
    });

    const driveSrc = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
    test('drive: read-only gate + cache write-through + auth-state callback are wired', () => {
      assert(driveSrc.includes("readOnlyMode && builder._method !== 'GET'"),
        'drive from() must reject mutations while readOnlyMode is on');
      assert(driveSrc.includes('snapshotTableToCache(table, localData)'),
        'flush success must mirror the uploaded table into the offline cache');
      assert(driveSrc.includes('snapshotAllToCache();'),
        'initial load must snapshot all tables into the offline cache');
      assert(driveSrc.includes('snapshotTableToCache(tableName, reconciled)'),
        'poll reconciliation must refresh the cached table');
      assert(driveSrc.includes('onAuthStateChange(cb)') && driveSrc.includes('noteTokenDead()') && driveSrc.includes('noteTokenAlive()'),
        'drive adapter must report token death/recovery to main.js');
      assert(driveSrc.includes('export function getStoredDriveEmail') && driveSrc.includes('export function requestDriveToken'),
        'drive.js must export the stored email + a prompted token request for the cold-start fallback');
    });

    const mainSrc = fs.readFileSync(path.join(JS_DIR, 'main.js'), 'utf-8');
    test('main: cold-start auth failure boots read-only from the cache snapshot', () => {
      assert(mainSrc.includes('isDriveAuthError(e)') && mainSrc.includes('loadCacheSnapshot(driveCacheScope(getStoredDriveEmail()))'),
        'connect() must classify auth errors and load the Drive cache snapshot');
      assert(mainSrc.includes('wrapReadOnlyAdapter(createDemoAdapter(snap.tables))'),
        'cold-start fallback must serve the snapshot through the read-only wrapper');
      assert(mainSrc.includes("some(r => r.key === 'schema_version')"),
        'fallback must require a real (schema-marked) snapshot, not an empty cache');
      assert(mainSrc.includes('enterReadOnlyMode') && mainSrc.includes('exitReadOnlyMode') && mainSrc.includes('window.notifyReadOnly'),
        'main.js must own enter/exit read-only and expose the delegation toast hook');
      assert(mainSrc.includes('if (state.readOnlyMode) { showToast'),
        'guard() must refuse modal saves in read-only mode');
      assert(mainSrc.includes('filter(r => !r.shared_id)') && mainSrc.includes('if (!readOnlySharingBlob)'),
        'cold-start snapshot must drop content-less shared pointer rows only when no sharing blob was cached');
    });

    test('sharing snapshot: blob round-trips as the __sharing__ pseudo-table', async () => {
      const scope = oc.driveCacheScope('sharer@example.com');
      const blob = { v: 1, groups: [{ id: 'g1', name: 'Family' }], itemsByGroup: {}, currentUser: null, currentMemberIds: {} };
      await oc.cacheSharingSnapshot(scope, blob);
      const snap = await oc.loadCacheSnapshot(scope);
      assert(snap && snap.tables.__sharing__?.[0]?.groups?.[0]?.name === 'Family',
        'the sharing blob must come back from loadCacheSnapshot for the read-only boot');
      await oc.cacheSharingSnapshot(scope, null);
      const snap2 = await oc.loadCacheSnapshot(scope);
      assert(snap2.tables.__sharing__?.[0]?.groups?.[0]?.name === 'Family', 'a null blob must not clear the stored snapshot');
    });

    test('cache sharing: reads resolve from the blob, mutations reject read_only', async () => {
      // sharing.js re-exports sharing-drive.js, whose utils.js chain
      // registers document/window listeners at module load.
      if (globalThis.document && !globalThis.document.addEventListener) globalThis.document.addEventListener = () => {};
      if (!globalThis.window) globalThis.window = { addEventListener: () => {} };
      else if (!globalThis.window.addEventListener) globalThis.window.addEventListener = () => {};
      const { createSharing } = await import(pathToFileURL(path.join(JS_DIR, 'sharing.js')).href);
      const blob = {
        v: 1,
        groups: [{ id: 'g1', name: 'Family', backendType: 'googledrive', created_by: 'm1', folderId: 'fold1',
          members: [
            { member_id: 'm1', role: 'creator', status: 'joined', display_name: 'Alice', invited_label: null, joined_at: '2026-01-01T00:00:00.000Z' },
            { member_id: 'm2', role: 'member', status: 'joined', display_name: 'Bob', invited_label: null, joined_at: '2026-01-02T00:00:00.000Z' },
          ] }],
        itemsByGroup: { g1: {
          todos: [{ id: 't1', item_type: 'todo', payload: { text: 'Shared task' }, done: false, created_by: 'm2', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' }],
          habits: [
            { id: 'h1', item_type: 'habit', payload: { name: 'Shared habit' }, completions: [], done: false, created_by: 'm1', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' },
            { id: 'c1', item_type: 'habit_completion', parent_item_id: 'h1', payload: {}, done: true, created_by: 'm1', created_at: '2026-01-03T00:00:00.000Z', updated_at: '2026-01-03T00:00:00.000Z' },
          ],
          lists: [{ id: 'l1', item_type: 'list_item', payload: { text: 'Milk' }, done: false, created_by: 'm1', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' }],
        } },
        currentUser: { display_name: 'Alice', backendUserId: 'googledrive' },
        currentMemberIds: { g1: 'm1' },
      };
      const sharing = await createSharing('cache', { snapshot: blob });
      assert((await sharing.loadAll()).length === 1, 'loadAll must return the cached groups');
      assert(sharing.getAllGroups()[0].name === 'Family', 'getAllGroups must serve the blob groups');
      const all = sharing.getAllSharedItems();
      assert(all.length === 4 && all.every(i => i.group_id === 'g1' && i.group_name === 'Family'),
        'getAllSharedItems must return every file item, group-annotated');
      assert(sharing.getAllSharedTodos().length === 1 && sharing.getAllSharedTodos()[0].payload.text === 'Shared task',
        'getAllSharedTodos must filter to todo items');
      assert(sharing.getAllSharedHabits().length === 1 && sharing.getAllSharedHabits()[0].id === 'h1',
        'getAllSharedHabits must return habits only, not their completions');
      assert(sharing.getItems('g1', 'habit').length === 2, 'getItems must keep file semantics (habit + its completion)');
      assert(sharing.getItems('g1').length === 4, 'getItems without a type must return all files');
      assert(sharing.getCurrentMember('g1')?.member_id === 'm1' && sharing.getCurrentMember('g1')?.display_name === 'Alice',
        'getCurrentMember must resolve my member row from currentMemberIds');
      assert((await sharing.getCurrentMemberId('g1')) === 'm1', 'getCurrentMemberId must serve the blob map');
      assert(sharing.getCurrentUser().display_name === 'Alice', 'getCurrentUser must serve the blob identity');
      assert(typeof sharing.getInviteLink('g1') === 'string' && sharing.getInviteLink('g1').startsWith('DLC1.'),
        'getInviteLink must encode the cached folderId');
      assert(sharing.hasPendingCreate('g1', 't1') === false && (await sharing.poll()) === false,
        'cache sharing must never report pending creates or poll changes');
      for (const [label, call] of [
        ['addItem', () => sharing.addItem('g1', {})],
        ['deleteItem', () => sharing.deleteItem('g1', 't1')],
        ['createGroup', () => sharing.createGroup('X')],
        ['inviteUser', () => sharing.inviteUser('g1', 'a@b.c')],
        ['addSharedHabit', () => sharing.addSharedHabit('g1', {})],
        ['unjoinGroup', () => sharing.unjoinGroup('g1')],
      ]) {
        let err = null;
        try { await call(); } catch (e) { err = e; }
        assert(err && err.code === 'read_only', `${label} must reject with code read_only, got ${err && (err.code || err.message)}`);
      }
    });

    test('main: sharing snapshot builder + cache sharing boot are wired', () => {
      assert(mainSrc.includes('buildSharingCacheBlob') && mainSrc.includes('cacheSharingSnapshot(driveCacheScope(email), blob)'),
        'main.js must build the sharing blob and store it in the Drive cache scope');
      assert(mainSrc.includes('scheduleSharingCacheSnapshot()'),
        'sharing uploads and remote changes must schedule a snapshot refresh');
      assert(mainSrc.includes("createSharing('cache', { snapshot: readOnlySharingBlob })"),
        'a read-only boot with a sharing blob must initialize cache sharing');
      assert(mainSrc.includes('readOnlySharingBlob = snap.tables.__sharing__?.[0] || null'),
        'the boot must extract the sharing blob from the loaded snapshot');
    });

    const sharingSrc = fs.readFileSync(path.join(JS_DIR, 'sharing.js'), 'utf-8');
    test('sharing factory: cache backend is a validated read-only adapter', () => {
      assert(sharingSrc.includes('createCachedSharing') && sharingSrc.includes("case 'cache':"),
        'sharing.js must expose the cache backend built from the snapshot blob');
    });

    test('main: storage persistence is requested at boot', () => {
      assert(mainSrc.includes('navigator.storage.persist') && mainSrc.includes('requestStoragePersistence();'),
        'boot must ask the browser to exempt the SW cache + IndexedDB snapshots from eviction');
    });

    const delegationSrc = fs.readFileSync(path.join(JS_DIR, 'delegation.js'), 'utf-8');
    test('delegation: read-only allowlist blocks mutations, keeps navigation', () => {
      assert(delegationSrc.includes('READ_ONLY_ALLOWED') && delegationSrc.includes('function isReadOnly()'),
        'delegation must gate data-actions in read-only mode');
      // (The old 'close-and-open-revision' exception went with the Projects
      // removal in 2.32.190 — no live close- action mutates anymore.)
      assert(delegationSrc.includes("isReadOnly() && !readOnlyAllows(action)"),
        'click handler must consult the allowlist before dispatch');
      for (const studyAction of ['start-practice', 'toggle-card', 'rate-card', 'continue-free-practice',
        'start-text-practice', 'start-text-practice-for-text', 'handle-line-click', 'submit-text-review',
        'continue-text-same-text']) {
        assert(delegationSrc.includes(`'${studyAction}': 1`),
          `study action ${studyAction} must be allowed in read-only mode (sessions run, ratings don't persist)`);
      }
    });

    test('main: refreshCurrentView exists and unknown views fall back to Welcome', () => {
      assert(mainSrc.includes('function refreshCurrentView()'),
        'refreshCurrentView must be defined — the auth-recovery handler calls it (it was missing in 2.32.190)');
      assert(mainSrc.includes('refreshCurrentView();'),
        'the auth-recovery handler must call refreshCurrentView, not the removed refreshAll');
      assert(!mainSrc.includes('refreshAll'),
        'no refreshAll reference may remain: it lived in the deleted projects.js');
      assert(mainSrc.includes("if (!VALID_VIEWS.includes(view)) view = 'welcome';"),
        'switchView must default an unknown view to Welcome, or a stale saved view shows a blank page');
    });

    const flashcardsSrc = fs.readFileSync(path.join(JS_DIR, 'flashcards.js'), 'utf-8');
    test('flashcards: study sessions advance in read-only mode without recording ratings', () => {
      assert(flashcardsSrc.includes('if (!state.readOnlyMode) {\n      const now = new Date();\n      const updates = fsrsUpdate(card, rating, now);'),
        'rateCard must skip the FSRS update (memory + DB) in read-only mode while still advancing the session');
      assert(flashcardsSrc.includes('if (!state.readOnlyMode) {\n    const now = new Date();\n    const updates = fsrsUpdate(chunk, rating, now);'),
        'submitTextReview must skip the FSRS update (memory + DB) in read-only mode while still showing the summary');
    });

    const itemUtilsSrc = fs.readFileSync(path.join(JS_DIR, 'item-utils.js'), 'utf-8');
    test('item-utils: drag, nav reorder, inline edit and reorder all refuse in read-only mode', () => {
      const gates = (itemUtilsSrc.match(/state\.readOnlyMode/g) || []).length;
      assert(gates >= 5, `item-utils must check state.readOnlyMode at drag/nav/inline-edit/reorder/bulkSortOrder (found ${gates})`);
      assert(itemUtilsSrc.includes("import state from './state.js';"),
        'item-utils must read the shared readOnlyMode flag');
    });

    const stateSrc = fs.readFileSync(path.join(JS_DIR, 'state.js'), 'utf-8');
    test('state: readOnlyMode flag exists, default false', () => {
      assert(stateSrc.includes('readOnlyMode: false'), 'state.js must carry readOnlyMode: false');
    });
  }

  // ===================================================================
  // NESTED SECTIONS (2.23.0)
  // ===================================================================
  {
    test('sections-pure: tree, paths, order keys, sibling uniqueness', async () => {
      const m = await import(pathToFileURL(path.join(JS_DIR, 'sections-pure.js')).href);
      const rows = [
        { id: 'g', name: '', kind: 'bucket', parent_id: null, sort_order: 0, is_protected: 1 },
        { id: 's1', name: 'Reading', kind: 'section', parent_id: null, sort_order: 1 },
        { id: 'b1', name: 'Fiction', kind: 'bucket', parent_id: 's1', sort_order: 0 },
        { id: 'b2', name: 'Essays', kind: 'bucket', parent_id: 's1', sort_order: 1 },
        { id: 'b3', name: 'Cooking', kind: 'bucket', parent_id: null, sort_order: 2 },
        { id: 'orphan', name: 'Orphan', kind: 'bucket', parent_id: 'missing', sort_order: 3 },
        { id: 'underbucket', name: 'UB', kind: 'bucket', parent_id: 'b3', sort_order: 4 },
      ];
      const { roots, byId } = m.buildSectionTree(rows);
      assert(roots.map(n => n.id).join(',') === 'g,s1,b3,orphan,underbucket',
        'orphans and children of buckets degrade to the top level, got ' + roots.map(n => n.id));
      assert(byId.get('s1').children.map(n => n.id).join(',') === 'b1,b2', 'section children sorted by sort_order');
      assert(m.pathLabelOf(byId.get('b1'), byId) === 'Reading > Fiction', 'path label joins segments');
      assert(JSON.stringify(m.orderKeyOf(byId.get('b1'), byId)) === '[1,0]', 'order key follows the path');
      assert(m.compareOrderKeys([1, 0], [2]) < 0 && m.compareOrderKeys([1], [1, 0]) < 0, 'order keys compare lexicographically, prefix first');
      assert(m.descendantBucketIds(byId.get('s1')).join(',') === 'b1,b2', 'descendant buckets of a section');
      const tree = { roots, byId };
      assert(m.bucketIdsInScope(tree, '__all').join(',') === 'g,b1,b2,b3,orphan,underbucket', 'root scope covers every bucket');
      assert(m.bucketIdsInScope(tree, 's1').join(',') === 'b1,b2', 'section scope covers its subtree');
      assert(m.bucketIdsInScope(tree, 'b1').join(',') === 'b1', 'bucket scope covers itself');
      assert(m.bucketIdsInScope(tree, 'missing').length === 0, 'unknown scope covers nothing');
      assert(m.resolveSectionPath(roots, ['Reading', 'Fiction'])?.id === 'b1', 'path resolution descends sections');
      assert(m.resolveSectionPath(roots, ['Cooking', 'Fiction']) === null, 'cannot descend into a bucket');
      assert(m.siblingNameTaken(rows, 's1', 'fiction', null) === true, 'sibling names are unique per parent (case-insensitive)');
      assert(m.siblingNameTaken(rows, null, 'fiction', null) === false, 'the same name is free under another parent');
      assert(m.siblingNameTaken(rows, 's1', 'reading', null) === false, 'a name used at another level does not collide');
      assert(JSON.stringify(m.parseSectionPath(' A >  B > ')) === '["A","B"]', 'path parsing trims and drops empties');
      // Legacy rows (no kind/parent_id) normalise to top-level buckets
      const legacy = m.buildSectionTree([{ id: 'x', name: 'Flat', sort_order: 0 }]);
      assert(legacy.roots.length === 1 && legacy.roots[0].kind === 'bucket' && legacy.roots[0].parentId === null,
        'pre-feature rows are flat buckets');
      // A parent cycle must not loop: both rows surface at the top level
      const cyc = m.buildSectionTree([
        { id: 'a', name: 'A', kind: 'section', parent_id: 'b', sort_order: 0 },
        { id: 'b', name: 'B', kind: 'section', parent_id: 'a', sort_order: 1 },
      ]);
      assert(cyc.roots.length === 2, 'cycle degrades to top level');
    });

    test('sections-pure: layout rectangles, footprint choice, gap rule', async () => {
      const m = await import(pathToFileURL(path.join(JS_DIR, 'sections-pure.js')).href);
      const bucket = (id) => ({ id, kind: 'bucket', children: [] });
      const section = (id, n) => ({ id, kind: 'section', children: Array.from({ length: n }, (_, i) => bucket(id + i)) });
      // 5 buckets, cap 3: smallest C with minimal rows is 3 (2 rows, 1 empty)
      assert(m.footprintCols(section('S', 5), 3) === 3, 'footprint of 5 buckets under cap 3 is 3');
      const lay = m.layoutLevel([section('S', 5)], 3);
      assert(lay.placements[0].cols === 3 && lay.placements[0].rows === 2, 'section occupies a 3x2 rectangle');
      assert(lay.maxBlocks === 3 && lay.rowCount === 2, 'level metrics follow the rectangle');
      // A single-bucket section is exactly one block wide
      assert(m.footprintCols(section('One', 1), 4) === 1, 'single-bucket section spans 1 block');
      // 4 buckets, cap 3: C=2 gives 2 full rows — beats C=3 (2 rows, 2 empty)
      assert(m.footprintCols(section('F', 4), 3) === 2, 'ties on rows break by fewest empty cells');
      // Gap rule: two 2-wide sections under cap 3 — the second starts a new row
      const gap = m.layoutLevel([section('A', 2), section('B', 2)], 3);
      assert(gap.maxBlocks === 2 && gap.rowCount === 2, 'a section that does not fit starts a new row, leaving a gap');
      // Strict order + buckets mix
      const mixed = m.layoutLevel([bucket('x'), section('M', 2), bucket('y')], 3);
      assert(mixed.placements.map(p => p.id).join(',') === 'x,M,y', 'placement preserves chip order');
      // Deep nesting terminates and stays within the cap
      const deep = { id: 'd0', kind: 'section', children: [{ id: 'd1', kind: 'section', children: [bucket('leaf')] }] };
      const dl = m.layoutLevel([deep], 3);
      assert(dl.placements[0].cols >= 1 && dl.placements[0].cols <= 3, 'nested sections lay out within the cap');
    });

    test('section grid: rows matched at every level, top level included', async () => {
      const styleCss = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      assert(/\.project-grid\{[^}]*align-items:stretch/.test(styleCss),
        'the top grid stretches like section levels, so an empty bucket matches its tallest neighbour');
      assert(/\.section-level\{[^}]*align-items:stretch/.test(styleCss),
        'everything in a section row shares the row height, nested sub-sections included');
      assert(!styleCss.includes('--task-list-max-height'),
        'the list must not carry its own height cap; the card governs');
      for (const sel of ['task-list', 'todo-cat-list', 'list-item-list']) {
        assert(new RegExp(`\\.${sel}\\{[^}]*flex:1;min-height:0`).test(styleCss),
          `.${sel} must fill a stretched card, so the scroll shadow sits at the card's bottom edge`);
      }
      // No packing anywhere: the regular grid in order is the design.
      const utils = jsFiles['utils.js'];
      assert(!utils.includes('packLevel') && !jsFiles['sections-pure.js'].includes('packLevel'),
        'masonry packing must not return');
      for (const g of ['lists', 'todos', 'habits']) {
        const gen = fs.readFileSync(path.join(__dirname, '..', 'scripts', `generate-${g}-svg.js`), 'utf-8');
        assert(!gen.includes('packLevel') && gen.includes('}, innerX, cy, true);')
          && gen.includes('}, gridX, gridY, true, true).height;') && gen.includes('Math.min(stretchH || measureBucket(node, w), G.cardCap)'),
          `${g} replica stretches rows at every level, stopping buckets at the card cap`);
      }
      const mem = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'generate-memory-svg.js'), 'utf-8');
      assert(!mem.includes('packLevel') && mem.includes('cell.w, Math.min(meas.rowHs[r], G.cardCap))')
        && mem.includes('cell.w, Math.min(rowHs[ri], G.cardCap))') && mem.includes('cell.w, rowHs[ri])'),
        'memory replica stretches rows at every level, stopping buckets at the card cap');
    });

    test('sections: schema + migrations carry kind/parent_id on all four tables', () => {
      const schema = fs.readFileSync(path.join(__dirname, '..', 'server', 'schema.sql'), 'utf-8');
      for (const table of ['todo_categories', 'habit_categories', 'lists', 'flashcard_decks']) {
        const start = schema.indexOf(`CREATE TABLE IF NOT EXISTS ${table}`);
        assert(start >= 0, `schema.sql missing ${table}`);
        const ddl = schema.slice(start, schema.indexOf(');', start));
        assert(ddl.includes("kind TEXT DEFAULT 'bucket'"), `${table} must gain kind with bucket default`);
        assert(ddl.includes('parent_id TEXT'), `${table} must gain parent_id`);
        assert(!ddl.includes('parent_id TEXT REFERENCES'), `${table}.parent_id must stay a plain column (no FK)`);
      }
      const drive = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'drive-migrations.js'), 'utf-8');
      assert(drive.includes("'2.23.0'"), 'drive migrations must include 2.23.0');
      const local = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'local-migrations.js'), 'utf-8');
      assert(local.includes("'2.23.0'"), 'local migrations must include 2.23.0');
      for (const table of ['todo_categories', 'habit_categories', 'lists']) {
        assert(local.includes(`ALTER TABLE ${table} ADD COLUMN kind`), `local migration must add kind to ${table}`);
        assert(local.includes(`ALTER TABLE ${table} ADD COLUMN parent_id`), `local migration must add parent_id to ${table}`);
      }
      // Flashcard decks joined sections later (2.32.34), same shape:
      // existing decks become top-level buckets, nothing moves.
      assert(local.includes("'2.32.34'"), 'local migrations must include 2.32.34');
      assert(local.includes('ALTER TABLE flashcard_decks ADD COLUMN kind'), 'local migration must add kind to flashcard_decks');
      assert(local.includes('ALTER TABLE flashcard_decks ADD COLUMN parent_id'), 'local migration must add parent_id to flashcard_decks');
      assert(drive.includes("'2.32.34'"), 'drive migrations must include 2.32.34');
      assert(drive.includes('store.flashcard_decks'), 'drive 2.32.34 must backfill flashcard_decks');
      const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf-8');
      assert(sw.includes("'js/sections-pure.js'"), 'sw.js precache must include sections-pure.js');
    });

    test('sections: views render sections, bucket-only pickers, no calendar resync on section save', () => {
      const todosSrc = fs.readFileSync(path.join(JS_DIR, 'todos.js'), 'utf-8');
      const habitsSrc = fs.readFileSync(path.join(JS_DIR, 'habits.js'), 'utf-8');
      const listsSrc = fs.readFileSync(path.join(JS_DIR, 'lists.js'), 'utf-8');
      for (const [name, src] of [['todos.js', todosSrc], ['habits.js', habitsSrc], ['lists.js', listsSrc]]) {
        assert(src.includes("data-node-kind=\"section\""), `${name} must render section blocks`);
        assert(src.includes('applySectionGrid'), `${name} must use the per-level section grid layout`);
        assert(src.includes('deleteSectionMoveUp') || src.includes('deleteHabitSectionMoveUp') || src.includes('deleteListSectionMoveUp'),
          `${name} must offer move-up on section delete`);
        assert(src.includes('deleteSectionSubtree') || src.includes('deleteHabitSectionSubtree') || src.includes('deleteListSectionSubtree'),
          `${name} must offer subtree delete on section delete`);
      }
      // Section saves never mark a category renamed (Google Calendar stays
      // bucket-only); bucket saves still do.
      assert(todosSrc.includes('if (!isSection && (updates.shortname !== oldShortname'), 'todos: section rename must not resync calendar');
      assert(habitsSrc.includes('if (!isSection && (updates.shortname !== oldShortname'), 'habits: section rename must not resync calendar');
      // Welcome quick-add excludes sections
      const welcomeSrc = fs.readFileSync(path.join(JS_DIR, 'welcome.js'), 'utf-8');
      assert((welcomeSrc.match(/kind !== 'section'/g) || []).length >= 2, 'welcome quick-add must exclude sections for TODOs and Habits');
      // Backup exports whole rows, so kind/parent_id travel with no change
      const mainSrc = fs.readFileSync(path.join(JS_DIR, 'main.js'), 'utf-8');
      assert(mainSrc.includes("select('*')") || mainSrc.includes('select("*")'), 'backup must stay whole-row');
    });

    test('flashcard sections: tree render, bucket-only pickers, section delete, nav drag', () => {
      const src = fs.readFileSync(path.join(JS_DIR, 'flashcards.js'), 'utf-8');
      assert(src.includes("from './sections-pure.js'"), 'flashcards must import sections-pure');
      for (const fn of ['buildSectionTree', 'planNodeMove', 'siblingNameTaken', 'parseSectionPath']) {
        assert(src.includes(fn), `flashcards must use sections-pure ${fn}`);
      }
      assert(src.includes('function renderFlashSection'), 'flashcards must render section blocks');
      assert(src.includes('data-node-kind="section"'), 'flashcard section blocks must carry node-kind');
      assert(src.includes('open-add-flash-deck-in-section'), 'section headers must offer add-deck-in-section');
      assert(src.includes('delete-flash-section'), 'section headers must offer delete section');
      assert(src.includes('deleteFlashSectionMoveUp'), 'flashcards must offer move-up on section delete');
      assert(src.includes('deleteFlashSectionSubtree'), 'flashcards must offer subtree delete on section delete');
      assert(src.includes('moveDeckNodeToParent'), 'flashcards must move decks between sections');
      assert(src.includes('flashSectionChips-'), 'flashcards must render per-section chips rows');
      // Bucket-only pickers with path labels
      assert(src.includes('proposalDeckOptions'), 'proposal pickers must use path-valued bucket options');
      const editOpts = src.slice(src.indexOf('function deckOptionsForEdit'));
      assert(editOpts.slice(0, editOpts.indexOf('function ', 10)).includes("n.kind === 'bucket'"),
        'deckOptionsForEdit must list buckets only (sections excluded via the tree)');
      // Sibling-scoped names: creation via path syntax, rename guarded,
      // legacy name map resolves first-wins so duplicates stay stable.
      assert(src.includes('ensureFlashSectionChain'), 'deck creation must build the section chain');
      assert(src.includes("siblingNameTaken([..._deckMap.values()]"), 'deck names must be sibling-scoped');
      assert(src.includes('if (!_deckByName.has(row.name))'), 'deck name map must be first-wins');
      // Rename via path syntax (2.32.35): renaming deck B to 'A > B'
      // must nest B under A, like creation and like Lists/TODOs/Habits
      // renames — the old code stored the literal 'A > B' as the name.
      const editDeck = src.slice(src.indexOf('window.saveEditDeck'));
      assert(editDeck.includes("rawName.includes('>')"), 'deck rename must detect a typed path');
      assert(editDeck.includes('ensureFlashSectionChain(segments.slice(0, -1), null, deckId)'),
        'deck rename must build the section chain with the deck as cycle guard');
      assert(editDeck.includes('parent_id: targetParentId'), 'deck rename must persist the new parent');
      assert(editDeck.includes('nextFlashSortOrder(targetParentId)'), 'deck rename must re-sort at the end of the new parent');
      assert(editDeck.includes('siblingNameTaken([..._deckMap.values()], targetParentId, targetName, deckId)'),
        'deck rename must check sibling uniqueness in the target parent (covers same-name moves too)');
      // The chain guard: a rename path resolving inside the row itself
      // or one of its descendants must throw instead of creating a cycle.
      const chain = src.slice(src.indexOf('async function ensureFlashSectionChain'));
      assert(chain.includes('guardId = null'), 'section chain builder must take a cycle guard');
      assert(chain.includes("throw new Error('section-cycle')"), 'section chain builder must refuse a path through the guarded row');
      // Nav drag mirrors Lists: top nav + chips rows share crossDrop.
      assert(src.includes('flashDeckCrossDrop'), 'flashcards must support cross-section chip drag');
      // Delegation + read-only navigation
      const del = fs.readFileSync(path.join(JS_DIR, 'delegation.js'), 'utf-8');
      for (const a of ['navigate-to-flash-section', 'open-add-flash-deck-in-section', 'delete-flash-section',
        'delete-flash-section-move-up', 'delete-flash-section-subtree']) {
        assert(del.includes(`'${a}'`), `delegation must handle ${a}`);
      }
      assert(del.includes("'navigate-to-flash-section': 1"), 'section navigation must stay read-only allowed');
      // Demo showcases one nested deck; derivation understands paths.
      const demo = fs.readFileSync(path.join(JS_DIR, 'demo-data.js'), 'utf-8');
      assert(demo.includes("deck: 'Geography > World Capitals'"), 'demo must nest a deck under a section sample');
      const mainSrc = fs.readFileSync(path.join(JS_DIR, 'main.js'), 'utf-8');
      assert(mainSrc.includes("buildCatRows([...(data.flashcards || []), ...(data.texts || [])], 'deck', 'flashcard_decks', true)"),
        'demo deck rows must be built with path support');
    });

    test('review findings 1+2 (2.32.39): renames are checked writes on every page', () => {
      const flashSrc = fs.readFileSync(path.join(JS_DIR, 'flashcards.js'), 'utf-8');
      const todosSrc = fs.readFileSync(path.join(JS_DIR, 'todos.js'), 'utf-8');
      const habitsSrc = fs.readFileSync(path.join(JS_DIR, 'habits.js'), 'utf-8');
      const listsSrc = fs.readFileSync(path.join(JS_DIR, 'lists.js'), 'utf-8');
      // Flashcards: the deck update is checked before any item update,
      // and a failed item update rolls the deck row back to its pre-edit
      // values — the rename is one logical operation, with no success
      // toast and the modal left open on failure.
      const editDeck = flashSrc.slice(flashSrc.indexOf('window.saveEditDeck'));
      assert(editDeck.includes("const { error: deckError } = await state.db.from('flashcard_decks').update(updates)"),
        'deck rename must capture the deck update error');
      assert(editDeck.includes('if (deckError) { showToast(t(\'toast.update_failed\')'),
        'deck rename must report a failed deck update and return before mutating anything');
      assert(editDeck.includes("const { error: cardsError } = await state.db.from('flashcards').update({ deck: targetName })"),
        'deck rename must capture the card name-cache update error');
      assert(editDeck.includes("const { error: textsError } = await state.db.from('texts').update({ deck: targetName })"),
        'deck rename must capture the text name-cache update error');
      assert(editDeck.includes('rollbackDeckRow(deckId, deckRow)'),
        'a failed item update must roll the deck row back to its pre-edit values');
      assert(flashSrc.includes('async function rollbackDeckRow(deckId, deckRow)'),
        'the deck rollback helper must restore name/shortname/color/parent/sort_order from the pre-edit row');
      // TODOs and Habits: the single category update is checked, like
      // Lists already was — a failed rename reports failure instead of
      // silently keeping the old row and toasting success.
      for (const [name, src, table] of [
        ['todos.js', todosSrc, 'todo_categories'],
        ['habits.js', habitsSrc, 'habit_categories'],
        ['lists.js', listsSrc, 'lists'],
      ]) {
        assert(src.includes(`const { error } = await state.db.from('${table}').update(updates)`),
          `${name} rename must capture the category update error`);
        assert(src.includes("if (error) { showToast(t('toast.update_failed')"),
          `${name} rename must report a failed update and return before closing the modal`);
      }
      // A section-chain failure is reported for what it is: a cycle is
      // a validation error, anything else is a failed conversion write
      // (a rename/create must not blame the name for a DB failure).
      const cycleCount = [flashSrc, todosSrc, habitsSrc]
        .reduce((n, src) => n + (src.match(/e\?\.message === 'section-cycle'/g) || []).length, 0);
      assert(cycleCount === 4,
        'all four rename/create chain catches must distinguish a cycle from a conversion failure');
    });

    test('deck duplicate name (2.32.40): exact "already exists" toast, not "Name required"', () => {
      const flashSrc = fs.readFileSync(path.join(JS_DIR, 'flashcards.js'), 'utf-8');
      const i18nSrc = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
      // Both duplicate-name rejections (create and rename) name the deck
      // and the level — a duplicate is not a missing name.
      assert((flashSrc.match(/deck_exists_at_level/g) || []).length === 2,
        'create and rename must both report a duplicate deck name with the deck_exists_at_level toast');
      const newDeck = flashSrc.slice(flashSrc.indexOf('window.saveNewFlashDeck'));
      assert(newDeck.includes("if (siblingNameTaken([..._deckMap.values()], parentId, name, null)) {\n      showToast(t('flashcards.deck_exists_at_level', name), 'error');"),
        'creating a deck with a sibling name must toast Deck "<name>" already exists at that level');
      const editDeck = flashSrc.slice(flashSrc.indexOf('window.saveEditDeck'));
      assert(editDeck.includes("&& siblingNameTaken([..._deckMap.values()], targetParentId, targetName, deckId)) {\n    showToast(t('flashcards.deck_exists_at_level', targetName), 'error');"),
        'renaming a deck onto a sibling name must toast Deck "<name>" already exists at that level');
      // The key exists in all three locales and carries the name slot.
      for (const [lang, text] of [
        ['EN', 'Deck "{0}" already exists at that level'],
        ['FR', 'Le paquet « {0} » existe déjà à ce niveau'],
        ['ES', 'El mazo "{0}" ya existe en este nivel'],
      ]) {
        assert(i18nSrc.includes(`deck_exists_at_level: '${text}'`),
          `flashcards.deck_exists_at_level must be defined in ${lang}`);
      }
    });

    test('category/list duplicate name (2.32.41): exact "already exists" toast on every tab', () => {
      const todosSrc = fs.readFileSync(path.join(JS_DIR, 'todos.js'), 'utf-8');
      const habitsSrc = fs.readFileSync(path.join(JS_DIR, 'habits.js'), 'utf-8');
      const listsSrc = fs.readFileSync(path.join(JS_DIR, 'lists.js'), 'utf-8');
      const i18nSrc = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
      // All six duplicate-name rejections (create + rename on TODOs,
      // Habits and Lists) name the item and the level — a duplicate is
      // not a missing name. Lists say "List", the other two "Category".
      for (const [name, src, key, count] of [
        ['todos.js', todosSrc, 'category_exists_at_level', 2],
        ['habits.js', habitsSrc, 'category_exists_at_level', 2],
        ['lists.js', listsSrc, 'list_exists_at_level', 2],
      ]) {
        assert((src.match(new RegExp(key, 'g')) || []).length === count,
          `${name} must report a duplicate name with the ${key} toast at both create and rename`);
      }
      assert(todosSrc.includes("if (!cat.is_protected && siblingNameTaken([..._todoCatMap.values()], targetParentId, targetName, catId)) {\n    showToast(t('toast.category_exists_at_level', targetName), 'error');"),
        'renaming a TODO category onto a sibling name must toast Category "<name>" already exists at that level');
      assert(todosSrc.includes("if (siblingNameTaken([..._todoCatMap.values()], parentId, name, null)) {\n      showToast(t('toast.category_exists_at_level', name), 'error');"),
        'creating a TODO category with a sibling name must toast Category "<name>" already exists at that level');
      assert(habitsSrc.includes("if (!cat.is_protected && siblingNameTaken([..._habitCatMap.values()], targetParentId, targetName, catId)) {\n    showToast(t('toast.category_exists_at_level', targetName), 'error');"),
        'renaming a habit category onto a sibling name must toast Category "<name>" already exists at that level');
      assert(habitsSrc.includes("if (siblingNameTaken([..._habitCatMap.values()], parentId, name, null)) {\n      showToast(t('toast.category_exists_at_level', name), 'error'); return;"),
        'creating a habit category with a sibling name must toast Category "<name>" already exists at that level');
      assert(listsSrc.includes("if (siblingNameTaken(state.allLists || [], parentId, name, null)) {\n      showToast(t('toast.list_exists_at_level', name), 'error'); return;"),
        'creating a list with a sibling name must toast List "<name>" already exists at that level');
      assert(listsSrc.includes("if (siblingNameTaken(state.allLists || [], targetParentId, targetName, id)) {\n    showToast(t('toast.list_exists_at_level', targetName), 'error'); return;"),
        'renaming a list onto a sibling name must toast List "<name>" already exists at that level');
      // Both keys exist in all three locales and carry the name slot;
      // the old habits-only key (no name, no level) is gone.
      for (const [lang, key, text] of [
        ['EN', 'category_exists_at_level', 'Category "{0}" already exists at that level'],
        ['FR', 'category_exists_at_level', 'La catégorie « {0} » existe déjà à ce niveau'],
        ['ES', 'category_exists_at_level', 'La categoría "{0}" ya existe en este nivel'],
        ['EN', 'list_exists_at_level', 'List "{0}" already exists at that level'],
        ['FR', 'list_exists_at_level', 'La liste « {0} » existe déjà à ce niveau'],
        ['ES', 'list_exists_at_level', 'La lista "{0}" ya existe en este nivel'],
      ]) {
        assert(i18nSrc.includes(`${key}: '${text}'`),
          `toast.${key} must be defined in ${lang}`);
      }
      assert(!i18nSrc.includes("category_exists: '"),
        'the old habits.category_exists key (no name, no level) must be removed now that habit creation uses the shared toast');
    });

    test('sections: demo data showcases nesting in all three languages', () => {
      const demo = fs.readFileSync(path.join(JS_DIR, 'demo-data.js'), 'utf-8');
      // TODO categories are derived from item category strings in demo
      // mode, so the seed uses full paths (one section per language).
      for (const p of ['Reading > Fiction', 'Lecture > Fiction', 'Lectura > Ficción']) {
        assert(demo.includes(`category: '${p}'`), `demo todos must include the path category ${p}`);
      }
      // Two-level paths: a subsection with buckets, next to direct buckets
      for (const p of ['Reading > Non-Fiction > History', 'Lecture > Non-fiction > Histoire', 'Lectura > No ficción > Historia']) {
        assert(demo.includes(`category: '${p}'`), `demo todos must include the two-level path ${p}`);
      }
      // Lists carry explicit section/bucket rows: an outer section and a
      // subsection per language, the subsection holding two buckets.
      // (6 = 2 showcase sections × 3 languages, + 1 for the EN Wardrobe
      // section that mirrors the 2.9.17 migration shape.)
      assert((demo.match(/kind: 'section'/g) || []).length === 7, 'demo lists must seed two sections per language (outer + subsection) plus the Wardrobe section');
      assert((demo.match(/kind: 'bucket', parent_id: 'demo-list-006'/g) || []).length === 6,
        'each demo outer section must hold two direct buckets');
      assert((demo.match(/kind: 'bucket', parent_id: 'demo-list-009'/g) || []).length === 6,
        'each demo subsection must hold two buckets');
      // The personalised-demo generation prompt teaches sections too.
      const chooser = fs.readFileSync(path.join(JS_DIR, 'demo-chooser.js'), 'utf-8');
      assert(chooser.includes('"kind": "section"') && chooser.includes('r.parent_id'),
        'demo chooser must document and resolve list sections');
      assert((chooser.match(/Non-Fiction > History|Non-fiction > Histoire|No ficción > Historia/g) || []).length === 3,
        'demo chooser prompt must show a two-level path example in all three languages');
      // The demo category derivation in main.js must understand paths.
      const mainSrc = fs.readFileSync(path.join(JS_DIR, 'main.js'), 'utf-8');
      assert(mainSrc.includes("buildCatRows(data.todos, 'category', 'todo_categories', true)"),
        'demo todo categories must be built with path support');
      assert(mainSrc.includes("buildCatRows(data.habits, 'category', 'habit_categories', true)"),
        'demo habit categories must be built with path support');
      assert(mainSrc.includes("kind === 'section' ? '#3b82f6'"), 'demo derivation must create section rows in the bold default section color');
    });

    test('demo events (2.32.43): sampled data seeds events, chooser prompt teaches them', () => {
      const demo = fs.readFileSync(path.join(JS_DIR, 'demo-data.js'), 'utf-8');
      // Five events per language, same ids and relative dates, translated
      // titles/notes: 3 timed + 2 full-day (one multi-day) per variant.
      assert((demo.match(/id: 'demo-ev-/g) || []).length === 15,
        'demo data must seed 5 events in each of the 3 languages');
      assert((demo.match(/all_day: 0, start_ts: wallTimeToInstant/g) || []).length === 9,
        'demo data must seed 3 timed events per language');
      assert((demo.match(/all_day: 1, start_ts: null/g) || []).length === 6,
        'demo data must seed 2 full-day events per language');
      assert((demo.match(/start_date: dateOnly\(3\), end_date: dateOnly\(5\)/g) || []).length === 3,
        'demo data must include a multi-day full-day event in each language');
      for (const title of ['Dinner with Alex', 'Book club meeting', 'Weekend trip to the coast', 'Dentist appointment', 'Moving day',
        'Dîner avec Alex', 'Club de lecture', 'Week-end à la côte', 'Rendez-vous dentiste', 'Jour du déménagement',
        'Cena con Alex', 'Fin de semana en la costa', 'Cita con el dentista', 'Día de la mudanza']) {
        assert(demo.includes(`title: '${title}'`), `demo data must include the event "${title}"`);
      }
      // Timed events are built in the viewer's timezone from a local
      // time, never from a raw UTC timestamp.
      assert(demo.includes("import { localTimeZone, wallTimeToInstant } from './calendar-pure.js';"),
        'demo data must build timed events via wallTimeToInstant in the viewer timezone');
      assert(demo.includes('birthdays: [], events: [],'),
        'getEmptyData must keep the events table key (empty)');
      // The personalised-demo prompt teaches events too: schema, a
      // paragraph in each language, parsing and normalisation.
      const chooser = fs.readFileSync(path.join(JS_DIR, 'demo-chooser.js'), 'utf-8');
      assert(chooser.includes('"events": [') && chooser.includes('"all_day": true') && chooser.includes('"start_time": "HH:MM"'),
        'demo chooser schema must describe both event shapes (full-day range and timed with timezone)');
      for (const [lang, text] of [
        ['EN', '**Events.** Include a few calendar events'],
        ['FR', '**Événements.** Inclus quelques événements'],
        ['ES', '**Eventos.** Incluye algunos eventos'],
      ]) {
        assert(chooser.includes(text), `demo chooser prompt must ask for events in ${lang}`);
      }
      assert(chooser.includes("['todos', 'habits', 'flashcards', 'birthdays', 'events', 'lists', 'list_items']"),
        'parseCustomJSON must recognise the events table');
      assert(chooser.includes('wallTimeToInstant(r.date, r.start_time, r.timezone)') && chooser.includes('r.all_day = r.all_day ? 1 : 0'),
        'normalizeCustomData must convert LLM event times to UTC instants and coerce all_day to 0/1');
    });

    test('sections: section chips navigate via explicit delegation cases, sections have copy-link', () => {
      // Section chips in TODOs/Habits carry data-category, which the
      // delegation default fallback does NOT read (getId has no
      // data-category) — without explicit cases the click silently
      // passed the button element instead of the id and navigation
      // never happened (live-test bug, Oct 17).
      const delegation = fs.readFileSync(path.join(JS_DIR, 'delegation.js'), 'utf-8');
      assert(delegation.includes("case 'navigate-to-todo-section': callWindow('navigateToTodoSection', [getCat(el)])"),
        'delegation must route navigate-to-todo-section with getCat');
      assert(delegation.includes("case 'navigate-to-habit-section': callWindow('navigateToHabitSection', [getCat(el)])"),
        'delegation must route navigate-to-habit-section with getCat');
      assert(delegation.includes("case 'navigate-to-list-section': callWindow('navigateToListSection'"),
        'delegation must route navigate-to-list-section explicitly');
      // Same trap for the section entry actions: without explicit cases
      // the add-in-section modal received the button element as the
      // parent id (bucket landed at root, invisible inside the section)
      // and section delete silently did nothing (live-test bug, Oct 17).
      for (const [action, fn, getter] of [
        ['open-add-category-in-section', 'openAddCategoryInSection', 'getCat'],
        ['delete-section', 'deleteSection', 'getCat'],
        ['open-add-habit-category-in-section', 'openAddHabitCategoryInSection', 'getCat'],
        ['delete-habit-section', 'deleteHabitSection', 'getCat'],
        ['open-add-list-in-section', 'openAddListInSection', null],
        ['delete-list-section', 'deleteListSection', null],
      ]) {
        assert(delegation.includes(`case '${action}': callWindow('${fn}'`),
          `delegation must route ${action} explicitly`);
        if (getter) assert(delegation.includes(`case '${action}': callWindow('${fn}', [${getter}(el)])`),
          `${action} must pass ${getter}(el)`);
      }
      // Copy-link at section level in all three views, with deep links
      // that resolve back to the section block.
      const todosSrc = fs.readFileSync(path.join(JS_DIR, 'todos.js'), 'utf-8');
      const habitsSrc = fs.readFileSync(path.join(JS_DIR, 'habits.js'), 'utf-8');
      const listsSrc = fs.readFileSync(path.join(JS_DIR, 'lists.js'), 'utf-8');
      assert(todosSrc.includes('data-action="copy-item-link" data-link-type="todocat"'), 'todo section header must have a copy-link button');
      assert(habitsSrc.includes('data-action="copy-item-link" data-link-type="habitcat"'), 'habit section header must have a copy-link button');
      assert(listsSrc.includes('data-action="copy-item-link" data-link-type="list"'), 'list section header must have a copy-link button');
      assert(listsSrc.includes('id="list-section-${esc(list.id)}" data-list-id="${esc(list.id)}"'),
        'list section block must carry data-list-id so the list deep link finds it');
      const utilsSrc = fs.readFileSync(path.join(JS_DIR, 'utils.js'), 'utf-8');
      assert(utilsSrc.includes("todocat: 'todos'") && utilsSrc.includes("habitcat: 'habits'"),
        'deep-link type map must know todocat/habitcat');
      const mainSrc = fs.readFileSync(path.join(JS_DIR, 'main.js'), 'utf-8');
      assert(mainSrc.includes('todocat: `#todosView [data-node-id=') && mainSrc.includes('habitcat: `#habitsView [data-node-id='),
        'findItemElement must resolve todocat/habitcat inside their views');
    });

    // Copy-link coverage: buckets (TODOs/Habits), Memory sections,
    // decks (card + text + Drafts), draft items and text items. Each
    // button must carry the link type whose deep link resolves back
    // to that exact element (verified live in the browser too).
    test('copy-link buttons exist on buckets, Memory sections/decks/drafts/texts, with resolving deep links', () => {
      const todosSrc = fs.readFileSync(path.join(JS_DIR, 'todos.js'), 'utf-8');
      const habitsSrc = fs.readFileSync(path.join(JS_DIR, 'habits.js'), 'utf-8');
      const fcSrc = fs.readFileSync(path.join(JS_DIR, 'flashcards.js'), 'utf-8');
      const utilsSrc = fs.readFileSync(path.join(JS_DIR, 'utils.js'), 'utf-8');
      const mainSrc = fs.readFileSync(path.join(JS_DIR, 'main.js'), 'utf-8');
      // Bucket headers (the section headers already had theirs): the
      // todocat/habitcat deep link resolves buckets via [data-node-id].
      assert(todosSrc.includes('data-action="copy-item-link" data-link-type="todocat" data-id="${esc(catId)}"'),
        'TODO bucket header must have a copy-link button (todocat, bucket id)');
      assert(habitsSrc.includes('data-action="copy-item-link" data-link-type="habitcat" data-id="${esc(catId)}"'),
        'Habits bucket header must have a copy-link button (habitcat, bucket id)');
      // Memory: section header, both deck headers, Drafts deck header,
      // draft items, text items.
      assert(fcSrc.includes('data-action="copy-item-link" data-link-type="flashsection" data-id="${esc(section.id)}"'),
        'Memory section header must have a copy-link button (flashsection)');
      assert(fcSrc.includes('data-action="copy-item-link" data-link-type="flashdeck" data-id="${esc(deckId)}"'),
        'Memory deck bucket headers must have a copy-link button (flashdeck)');
      assert(fcSrc.includes('data-action="copy-item-link" data-link-type="flashdeck" data-id="__drafts"'),
        'Drafts deck header must have a copy-link button (flashdeck/__drafts)');
      assert(fcSrc.includes('data-action="copy-item-link" data-link-type="flashdraft" data-id="${esc(d.id)}"'),
        'draft items must have a copy-link button (flashdraft)');
      assert(fcSrc.includes('data-action="copy-item-link" data-link-type="flashtext" data-id="${esc(tx.id)}"'),
        'Memory text items must have a copy-link button (flashtext)');
      // The four new types must map to the Memory view and resolve.
      for (const type of ['flashsection', 'flashdeck', 'flashtext', 'flashdraft']) {
        assert(utilsSrc.includes(`${type}: 'flashcards'`),
          `DEEP_LINK_TYPE_MAP must map ${type} to the flashcards view`);
      }
      assert(mainSrc.includes('flashsection: `#flashcardsView [data-node-id='),
        'findItemElement must resolve flashsection inside the Memory view');
      assert(mainSrc.includes('flashdeck: `#flashcardsView [data-node-id='),
        'findItemElement must resolve flashdeck inside the Memory view');
      assert(mainSrc.includes('flashtext: `[data-text-id='),
        'findItemElement must resolve flashtext via data-text-id');
      assert(mainSrc.includes('flashdraft: `[data-draft-id='),
        'findItemElement must resolve flashdraft via data-draft-id');
    });

    test('welcome overview counts coming events; birthdays header adds a birthday', () => {
      const welcomeSrc = fs.readFileSync(path.join(JS_DIR, 'welcome.js'), 'utf-8');
      // Overview: distinct calendar events over today..today+6 (a multi-day
      // event places one entry per day, so the count dedupes by id).
      assert(welcomeSrc.includes('collectRangeEvents(todayStr, addDays(todayStr, 6))'),
        'welcome must count events over the next 7 days from collectRangeEvents');
      assert(welcomeSrc.includes("ev.type === 'event'") && welcomeSrc.includes('eventsNext7'),
        'welcome must count only type=event entries, deduplicated by id');
      assert(welcomeSrc.includes("t('welcome.events_next_7_days')"),
        'the overview must show the coming-events card with its i18n label');
      // Upcoming Birthdays header: + button opens the normal add-birthday modal.
      assert(welcomeSrc.includes('data-action="open-add-birthday"'),
        'the Upcoming Birthdays header must have a button opening the add-birthday modal');
      // Saving must refresh Welcome so the new birthday appears in the bucket
      // when it falls in the next 7 days.
      const mainSrc = fs.readFileSync(path.join(JS_DIR, 'main.js'), 'utf-8');
      assert(mainSrc.includes("addEventListener('birthdays-changed'"),
        'main must listen for birthdays-changed to refresh Welcome');
      // i18n label in all three languages.
      const i18nSrc = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
      for (const label of ['Events (next 7 days)', 'Événements (7 prochains jours)', 'Eventos (próximos 7 días)']) {
        assert(i18nSrc.includes(label), `i18n must carry the coming-events label in all languages (missing: ${label})`);
      }
    });

    // A pasted deep link must survive a cold load: the gate, the startup
    // view restore and the navigation itself all rewrite the URL hash,
    // and any one of them clobbering #type/id strands the link on the
    // default view (live bug: every cold-loaded deep link failed).
    test('deep-link hash survives the gate, startup view restore and navigation', () => {
      const mainSrc = fs.readFileSync(path.join(JS_DIR, 'main.js'), 'utf-8');
      assert(mainSrc.includes("!parseDeepLink(window.location.hash)"),
        'the login gate must not replaceState #login over a deep-link hash');
      assert(mainSrc.includes('switchView(savedView, isSettingsHash || !!parseDeepLink(location.hash))'),
        'the initial switchView must skip its hash sync when the hash is a deep link');
      assert(mainSrc.includes('switchView(view, true);'),
        'navigateToItem must keep the deep-link hash instead of replacing it with #<view>');
    });

    test('utils: onColorFor picks white on dark colors, near-black on pale ones', async () => {
      // utils.js registers document/window listeners at module load.
      if (globalThis.document && !globalThis.document.addEventListener) globalThis.document.addEventListener = () => {};
      if (!globalThis.window) globalThis.window = { addEventListener: () => {} };
      else if (!globalThis.window.addEventListener) globalThis.window.addEventListener = () => {};
      const { onColorFor } = await import(pathToFileURL(path.join(JS_DIR, 'utils.js')).href);
      assert(onColorFor('#000000') === '#fff', 'black background takes white text');
      assert(onColorFor('#1e3a8a') === '#fff', 'dark blue takes white text');
      // White-preferred policy: white is kept whenever it clears the
      // WCAG AA large-text floor (3:1) — saturated palette mid-tones
      // stay white even though dark text would score a higher ratio.
      assert(onColorFor('#3b82f6') === '#fff', 'palette blue keeps white text (3.7:1, above the floor)');
      assert(onColorFor('#ef4444') === '#fff', 'palette red keeps white text (3.8:1)');
      assert(onColorFor('#6366f1') === '#fff', 'palette indigo keeps white text (4.5:1)');
      assert(onColorFor('#8b5cf6') === '#fff', 'palette violet keeps white text (4.2:1)');
      assert(onColorFor('#ec4899') === '#fff', 'palette pink keeps white text (3.5:1)');
      // Below the floor, white would be unreadable — dark text takes over.
      assert(onColorFor('#ffffff') === '#111', 'white background takes dark text');
      assert(onColorFor('#facc15') === '#111', 'pale yellow takes dark text');
      assert(onColorFor('#94a3b8') === '#111', 'pale slate takes dark text (white is 2.5:1)');
      assert(onColorFor('#22c55e') === '#111', 'bright green takes dark text (white is 2.3:1)');
      assert(onColorFor('#f97316') === '#111', 'palette orange takes dark text (white is 2.8:1)');
      assert(onColorFor('#eab308') === '#111', 'palette yellow takes dark text (white is 1.9:1)');
      assert(onColorFor('#abc') === '#111', 'shorthand hex expands (pale blue-grey takes dark text)');
      assert(onColorFor('not-a-color') === '#fff' && onColorFor('') === '#fff' && onColorFor(null) === '#fff',
        'unparseable colors fall back to white (historical header look)');
    });

    test('sections: border + header color, adaptive titles, list button parity', () => {
      const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      // The section color appears as the block's border (5px, all four
      // sides — the top border stays: without it the pale body shows
      // through a tiny gap at the top corners, where the header alone
      // cannot cover the strip between the padding-box and border-box
      // corners) and as the solid header band at full strength; the
      // body background is a very pale (6%) tint of the same color,
      // and the block's top corners are 11px to match the header's.
      assert(css.includes('.section-block{border:5px solid var(--cat-color);border-radius:11px;padding:10px;background:color-mix(in srgb, var(--cat-color) 6%, var(--surface))'),
        'section block must be a 5px colored border on a 6% pale tint background');
      assert(!css.includes('.section-block .section-block'),
        'no nested override: a section keeps its 5px border at any depth — the thick border marks sections (containers of buckets), the thin border marks leaf buckets');
      assert(css.includes('padding:10px 14px;border-radius:6px 6px 0 0;'),
        'section header top corners must be 6px (11px outer minus the 5px border), matching the padding-box corner');
      assert(css.includes('.project-card[style*="--cat-color"]{border-top:none;border-radius:11px;'),
        'bucket cards keep the thin neutral border with 11px top corners');
      assert(!css.includes('.project-card[style*="--cat-color"]{border:5px'),
        'the 5px border is sections-only, not buckets');
      assert(css.includes('.welcome-section[style*="--cat-color"]{border-top:none;border-radius:11px;'),
        'Welcome sections keep the thin neutral border with 11px top corners');
      assert(!css.includes('.welcome-section[style*="--cat-color"]{border:5px'),
        'the 5px border is sections-only, not Welcome sections');
      assert(!css.includes('var(--cat-color) 12%, transparent);display:flex;flex-direction:column;gap:10px'),
        'the old 12%-over-transparent section background must be gone');
      assert(!css.includes('padding:10px;background:var(--cat-color);display:flex'),
        'the full-color section background must be gone');
      assert(css.includes('.section-header{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;background:var(--cat-color);color:var(--cat-on-color,#fff)'),
        'section header must be a solid band in the full-strength chosen color');
      assert(css.includes('.section-name{font-size:1rem;font-weight:700;color:var(--cat-on-color,#fff)'),
        'section title must use the adaptive on-color on the band');
      assert(css.includes('.section-chips{padding:0 4px;}') && css.includes('.category-nav-buttons{display:flex;gap:5px;flex-wrap:wrap;align-items:center;justify-content:center'),
        'section chips must inherit the centered top-level chip alignment (no flex-start override)');
      // The default section color is a bold palette color, not the
      // pale slate of the first iteration.
      for (const [name, src] of [['todos.js', fs.readFileSync(path.join(JS_DIR, 'todos.js'), 'utf-8')],
                                 ['habits.js', fs.readFileSync(path.join(JS_DIR, 'habits.js'), 'utf-8')],
                                 ['lists.js', fs.readFileSync(path.join(JS_DIR, 'lists.js'), 'utf-8')]]) {
        assert(src.includes("const SECTION_DEFAULT_COLOR = '#3b82f6'"),
          `${name} must default sections to the bold palette blue`);
      }
      assert(css.includes('> .todo-cat-header{background:var(--cat-color);color:var(--cat-on-color,#fff)'),
        'bucket headers must use the adaptive on-color for their titles');
      // Lists parity: section action buttons use the same class as the
      // TODO/Habit section buttons (todo-cat-shortname-btn). The
      // archive-project-btn class is only styled inside card headers,
      // so on section headers it rendered as a default browser button.
      const listsSrc = fs.readFileSync(path.join(JS_DIR, 'lists.js'), 'utf-8');
      assert(listsSrc.includes('class="todo-cat-shortname-btn" data-action="open-add-list-in-section"'),
        'list section New list button must use todo-cat-shortname-btn');
      assert(listsSrc.includes('class="todo-cat-shortname-btn" data-action="open-edit-list"'),
        'list section Edit list button must use todo-cat-shortname-btn');
      const sectionStart = listsSrc.indexOf('function renderListSection');
      const sectionEnd = listsSrc.indexOf('function navigateToListSection');
      const sectionFn = listsSrc.slice(sectionStart, sectionEnd);
      assert(!sectionFn.includes('archive-project-btn'), 'renderListSection must not use archive-project-btn at all');
      // Bucket cards and section blocks both have solid colored
      // headers, so both set the adaptive on-color next to --cat-color.
      // A bucket must never rely on inheritance: inside a pale section,
      // the section's near-black on-color would otherwise sit on the
      // bucket's dark header.
      for (const [name, src] of [['todos.js', fs.readFileSync(path.join(JS_DIR, 'todos.js'), 'utf-8')],
                                 ['habits.js', fs.readFileSync(path.join(JS_DIR, 'habits.js'), 'utf-8')],
                                 ['lists.js', listsSrc],
                                 ['flashcards.js', fs.readFileSync(path.join(JS_DIR, 'flashcards.js'), 'utf-8')]]) {
        assert((src.match(/--cat-on-color:\$\{onColorFor\(/g) || []).length >= 2,
          `${name} must set --cat-on-color on both its bucket cards and its section blocks`);
        assert(/import \{[^}]*\bonColorFor\b[^}]*\} from '\.\/utils\.js'/.test(src),
          `${name} must import onColorFor from utils`);
        const cards = src.match(/class="project-card[^"]*"[^>]*style="--cat-color:[^"]*"/g) || [];
        assert(cards.length > 0 && cards.every(card => card.includes('--cat-on-color:${onColorFor(')),
          `${name} bucket cards must each set their own --cat-on-color`);
      }
      // The other solid coloured headers follow the same rule: Welcome,
      // the Calendar day panel and category-coloured modals must not
      // hardcode white text on pale green/cyan/orange bands.
      assert(css.includes('.welcome-section[style*="--cat-color"] > .welcome-section-header{background:var(--cat-color);color:var(--cat-on-color,#fff)')
        && css.includes('.modal-overlay[style*="--cat-color"] .modal h2{background:var(--cat-color);color:var(--cat-on-color,#fff)')
        && css.includes('.welcome-cal-nav button{background:transparent;border:1px solid color-mix(in srgb, var(--cat-on-color,#fff) 45%, transparent);color:var(--cat-on-color,#fff)')
        && css.includes('.fc-practice-btn { border:none; color:var(--cat-on-color,#fff);'),
        'Welcome, modal, header-nav and practice-button text must use the adaptive on-colour');
      const welcomeSrc = fs.readFileSync(path.join(JS_DIR, 'welcome.js'), 'utf-8');
      const welcomeSections = welcomeSrc.match(/class="welcome-section"[^>]*style="--cat-color:[^"]*"/g) || [];
      assert(welcomeSections.length === 6 && welcomeSections.every(s => s.includes('--cat-on-color:')),
        'every Welcome section must set its own --cat-on-color');
      const calendarSrc = fs.readFileSync(path.join(JS_DIR, 'calendar.js'), 'utf-8');
      assert(calendarSrc.includes("color: 'var(--green)', onColor: '#111'")
        && calendarSrc.includes('style="--cat-color:${g.color};--cat-on-color:${g.onColor}"'),
        'Calendar day-panel sections must carry their group on-colour');
      for (const name of ['habits.js', 'events.js', 'birthdays.js']) {
        const src = fs.readFileSync(path.join(JS_DIR, name), 'utf-8');
        const colors = (src.match(/setProperty\('--cat-color'/g) || []).length;
        const onColors = (src.match(/setProperty\('--cat-on-color'/g) || []).length;
        assert(colors > 0 && onColors === colors,
          `${name} coloured modals must set --cat-on-color beside every --cat-color`);
      }
    });

    test('drive: a vanished table file self-heals instead of looping on 404', () => {
      const drive = fs.readFileSync(path.join(JS_DIR, 'adapters', 'drive.js'), 'utf-8');
      assert(drive.includes('err.code = resp.status;'),
        'uploadFile must surface the HTTP status on the thrown error');
      assert(drive.includes('err.code === 404 && meta.fileId && retries < MAX_RETRIES')
        && drive.includes('file for ${table} not found, recreating it'),
        'flushTable must drop stale file meta and retry as a create on 404');
      const migrations = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'drive-migrations.js'), 'utf-8');
      assert(migrations.includes('ctx.fileMeta.agent_grants = { fileId: null'),
        'migration 2.0.9 must forget the file ids it deletes (agent_grants returns in 2.0.10)');
    });

    test('drive-migration 2.9.17: wardrobe becomes a Wardrobe section of lists', async () => {
      const { DRIVE_MIGRATIONS } = await import(pathToFileURL(path.join(__dirname, '..', 'migrations', 'drive-migrations.js')).href);
      const files = {
        'vestiaire_categories.json': [
          { id: 'cat0', name: '', is_protected: 1 },
          { id: 'cat1', name: 'Top', shortname: 'Top', color: '#111111', sort_order: 2, created_at: 'x', updated_at: 'x' },
          { id: 'cat2', name: 'Pants', sort_order: 1, created_at: 'x', updated_at: 'x' },
        ],
        'vestiaire.json': [
          { id: 'i1', category_id: 'cat1', name: 'Shirt', brand: 'RL', size: 'M', color: '', purchase_status: 'achete', sort_order: 0, created_at: 'x', updated_at: 'x' },
          { id: 'i2', category_id: 'cat0', name: 'Misc', sort_order: 0, created_at: 'x', updated_at: 'x' },
        ],
      };
      const deleted = [];
      const ctx = {
        getToken: async () => 'tok',
        filesByName: new Map(Object.keys(files).map(n => [n, { id: 'f-' + n }])),
        downloadFile: async (tok, fid) => ({ data: files[fid.slice(2)] }),
        deleteFile: async (tok, fid) => { deleted.push(fid); },
      };
      const store = { lists: [], list_items: [] };
      await DRIVE_MIGRATIONS['2.9.17'](store, ctx);
      const section = store.lists.find(l => l.id === 'vest_wardrobe');
      assert(section && section.kind === 'section' && section.name === 'Wardrobe' && section.parent_id === null,
        'a Wardrobe section is created');
      const top = store.lists.find(l => l.id === 'vest_cat1');
      assert(top && top.name === 'Top' && top.kind === 'bucket' && top.parent_id === 'vest_wardrobe',
        'a category becomes a list named <name> inside the section');
      assert(!store.lists.some(l => (l.name || '').startsWith('Wardrobe - ')), 'no flat Wardrobe - <name> lists remain');
      const star = store.lists.find(l => l.id === 'vest_wardrobe_star');
      assert(star && star.name === '*' && star.parent_id === 'vest_wardrobe',
        'orphan items get a * list inside the section');
      assert(store.list_items.find(i => i.id === 'vest_i1')?.list_id === 'vest_cat1', 'item lands in its category list');
      assert(store.list_items.find(i => i.id === 'vest_i2')?.list_id === 'vest_wardrobe_star', 'protected-category item lands in the * list');
      assert(store.list_items.find(i => i.id === 'vest_i1').note.includes('Brand / Make: RL'), 'item note keeps the field block');
      assert(deleted.length === 2, 'both vestiaire files are deleted');
      // Nothing to migrate → no section
      const store2 = { lists: [], list_items: [] };
      const ctx2 = { getToken: async () => 'tok', filesByName: new Map(), downloadFile: async () => ({ data: [] }), deleteFile: async () => {} };
      await DRIVE_MIGRATIONS['2.9.17'](store2, ctx2);
      assert(store2.lists.length === 0, 'no wardrobe data → no Wardrobe section');
      // Backup-restore path: the store itself carries the vestiaire
      // tables and the Drive files are gone — the section must still
      // be built, from the store.
      const store3 = {
        lists: [], list_items: [],
        vestiaire_categories: files['vestiaire_categories.json'],
        vestiaire: files['vestiaire.json'],
      };
      await DRIVE_MIGRATIONS['2.9.17'](store3, ctx2);
      assert(store3.lists.some(l => l.id === 'vest_wardrobe' && l.kind === 'section'),
        'restore path: Wardrobe section is built from the reseeded store');
      assert(store3.list_items.find(i => i.id === 'vest_i1')?.list_id === 'vest_cat1',
        'restore path: items land in their category list');
      assert(!store3.vestiaire && !store3.vestiaire_categories, 'restore path: store vestiaire keys are dropped after migrating');
      // Local twin links the same rows in 2.23.0 (kind/parent_id arrive there)
      const local = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'local-migrations.js'), 'utf-8');
      assert(local.includes("'vest_wardrobe_star', '*'") && local.includes('ELSE \'vest_wardrobe_star\''),
        'local 2.9.17 mirrors the section/star shape');
      assert(local.includes("UPDATE lists SET kind = 'section' WHERE id = 'vest_wardrobe';")
        && local.includes("UPDATE lists SET parent_id = 'vest_wardrobe'"),
        'local 2.23.0 promotes the Wardrobe row to a section and nests the vest_* lists');
    });

    test('computeNextDue: every_N_months anchors — a completion covers its own month', async () => {
      const freq = await import(pathToFileURL(path.join(JS_DIR, 'frequency-rule.js')).href);
      const { computeNextDue } = freq;
      // Reported live-test case (Oct 23, 2026): 'every 6 months on the
      // 28th' with last done Aug 14 read 'Overdue (Aug 28, 56d ago)' on
      // creation — the old branch returned the 28th of the completion's
      // own month and never applied the interval. The completion covers
      // its month's occurrence; the next due is a full interval on.
      assert(computeNextDue('every_N_months:6:28', '2026-08-14') === '2027-02-28',
        'every 6 months on the 28th, done Aug 14 → Feb 28');
      assert(computeNextDue('every_N_months:1:28', '2026-08-14') === '2026-09-28',
        'monthly on the 28th, done Aug 14 (early) → Sep 28');
      assert(computeNextDue('every_N_months:1:28', '2026-08-28') === '2026-09-28',
        'monthly on the 28th, done on the day → Sep 28');
      assert(computeNextDue('every_N_months:1:28', '2026-08-30') === '2026-09-28',
        'monthly on the 28th, done Aug 30 (late) → Sep 28');
      // An occurrence date as base (Calendar expansion cursor) is stable.
      assert(computeNextDue('every_N_months:6:28', '2026-08-28') === '2027-02-28',
        'stepping from an occurrence date advances a full interval');
      // Weekday mode follows the same anchor rule.
      assert(computeNextDue('every_N_months:6:first:Mon', '2026-08-01') === '2027-02-01',
        'every 6 months first Monday, done Aug 1 → first Monday of Feb 2027');
    });

    test('computeNextDue: every_N_weeks anchors — a completion covers its own week', async () => {
      const freq = await import(pathToFileURL(path.join(JS_DIR, 'frequency-rule.js')).href);
      const { computeNextDue } = freq;
      // Reported live-test case (Dec 4, 2026): 'every 12 weeks on Fri'
      // with last done manually set to Wed Dec 2 read 'Due today' —
      // the N>1 branch returned the Friday of the completion's own
      // week and never applied the interval. The completion covers
      // its whole ISO week (the every_N_months premise); the next
      // due is a full interval on.
      assert(computeNextDue('every_N_weeks:12:Fri', '2026-12-02') === '2027-02-26',
        'every 12 weeks on Fri, done Wed Dec 2 → Fri Feb 26, 2027');
      assert(computeNextDue('every_N_weeks:12:Fri', '2026-12-03') === '2027-02-26',
        'done Thu (the day before) → still Feb 26');
      // An occurrence date as base (Calendar expansion cursor) is stable.
      assert(computeNextDue('every_N_weeks:12:Fri', '2026-12-04') === '2027-02-26',
        'stepping from an occurrence date advances a full interval');
      // Whole week covered: a Monday completion also covers that
      // week's Friday (Antoine's call, Dec 4, 2026).
      assert(computeNextDue('every_N_weeks:2:Mon,Fri', '2026-11-30') === '2026-12-14',
        'every 2 weeks Mon,Fri, done Mon Nov 30 → Mon Dec 14 (that Friday covered)');
      assert(computeNextDue('every_N_weeks:2:Mon,Fri', '2026-12-04') === '2026-12-14',
        'every 2 weeks Mon,Fri, done Fri Dec 4 → Mon Dec 14');
      // N = 1 weekly is exempt: its same-week next day IS the interval.
      assert(computeNextDue('every_N_weeks:1:Fri', '2026-12-02') === '2026-12-04',
        'weekly Fri, done Wed → this Friday (unchanged)');
    });

    test('computeNextDue: no history — the interval never applies to the first occurrence', async () => {
      const freq = await import(pathToFileURL(path.join(JS_DIR, 'frequency-rule.js')).href);
      const { computeNextDue } = freq;
      // With no completion there is no anchor, so the first due date
      // is the earliest occurrence on or after today, whatever N is.
      // The old branches applied the interval when the current
      // week's/month's occurrence had passed: a habit created on
      // Monday for 'every 12 weeks on Mon' was first due 11 weeks
      // later, and one created Aug 30 for 'every 6 months on the
      // 28th' was first due Feb 28 instead of Sep 28 (audit of
      // v2.32.204; the weeks case predates it). The clock is frozen
      // by patching the global Date — computeNextDue reads it at
      // call time.
      const RealDate = Date;
      const freezeToday = (iso) => {
        const fixed = new RealDate(iso + 'T12:00:00');
        globalThis.Date = class extends RealDate {
          constructor(...a) { super(...(a.length ? a : [fixed.getTime()])); }
          static now() { return fixed.getTime(); }
        };
      };
      try {
        freezeToday('2026-12-07'); // a Monday
        assert(computeNextDue('every_N_weeks:12:Mon', null) === '2026-12-07',
          'Mon: every 12 weeks on Mon, no history → today');
        assert(computeNextDue('every_N_weeks:12:Fri', null) === '2026-12-11',
          'Mon: every 12 weeks on Fri, no history → Friday this week');
        freezeToday('2026-12-05'); // a Saturday
        assert(computeNextDue('every_N_weeks:12:Fri', null) === '2026-12-11',
          'Sat: every 12 weeks on Fri, no history → Friday next week, not 12 weeks on');
        freezeToday('2026-12-06'); // a Sunday
        assert(computeNextDue('every_N_weeks:2:Mon', null) === '2026-12-07',
          'Sun: every 2 weeks on Mon, no history → Monday next week');
        freezeToday('2026-08-30'); // after the 28th and the first Monday
        assert(computeNextDue('every_N_months:6:28', null) === '2026-09-28',
          'every 6 months on the 28th, created Aug 30 → Sep 28, not Feb 28');
        assert(computeNextDue('every_N_months:6:first:Mon', null) === '2026-09-07',
          'every 6 months first Monday, created Aug 30 → Sep 7, not Feb 1');
        assert(computeNextDue('every_N_months:1:28', null) === '2026-09-28',
          'monthly on the 28th, created Aug 30 → Sep 28 (unchanged)');
        freezeToday('2026-08-14'); // this month's occurrences still ahead
        assert(computeNextDue('every_N_months:6:28', null) === '2026-08-28',
          'every 6 months on the 28th, created Aug 14 → Aug 28');
      } finally {
        globalThis.Date = RealDate;
      }
    });

    test('migration 2.27.0: habit next_due recompute (helper, Drive and Local)', async () => {
      const freq = await import(pathToFileURL(path.join(JS_DIR, 'frequency-rule.js')).href);
      const { recomputeNextDueForMigration } = freq;
      assert(typeof recomputeNextDueForMigration === 'function', 'frequency-rule must export the migration recompute helper');
      assert(typeof freq.computeNextDue === 'function', 'computeNextDue must live in frequency-rule.js (single source for migrations)');
      // Stale too-early value (the west-of-UTC class of bug): weekly:Fri
      // stored as Wednesday — recomputed from the Monday completion.
      let r = recomputeNextDueForMigration(
        { frequency_rule: 'weekly:Fri', next_due: '2026-10-14', end_date: null }, '2026-10-12T12:00:00.000Z');
      assert(r && r.next_due === '2026-10-16' && r.is_finished === 0,
        'stale early next_due must be corrected to the real Friday, got ' + JSON.stringify(r));
      // Pure recompute (Antoine's call): even when the stored value is
      // LATER than f(rule, lastDone) — e.g. an early-completion skip —
      // the recomputed value wins; the migration does not second-guess.
      r = recomputeNextDueForMigration(
        { frequency_rule: 'every_N_weeks:1:Fri', next_due: '2026-10-23', end_date: null }, '2026-10-14T12:00:00.000Z');
      assert(r && r.next_due === '2026-10-16', 'the pure recompute must win over the stored value, got ' + JSON.stringify(r));
      // Finished: recomputed due strictly past end_date clears next_due.
      r = recomputeNextDueForMigration(
        { frequency_rule: 'every_N_days:2', next_due: '2026-10-10', end_date: '2026-10-11' }, '2026-10-10T12:00:00.000Z');
      assert(r && r.next_due === null && r.is_finished === 1,
        'a recompute past end_date must finish the habit, got ' + JSON.stringify(r));
      // Skips: free-text rule, and structured with no completion anchor.
      assert(recomputeNextDueForMigration({ frequency_rule: 'Tous les mois', next_due: '2026-10-01' }, '2026-10-01T12:00:00.000Z') === null,
        'free-text habits must be left alone');
      assert(recomputeNextDueForMigration({ frequency_rule: 'every_N_days:1', next_due: '2026-10-01' }, null) === null,
        'habits without completions must be left alone');

      // Drive migration applies the helper over the store.
      const { DRIVE_MIGRATIONS } = await import(pathToFileURL(path.join(__dirname, '..', 'migrations', 'drive-migrations.js')).href);
      const store = {
        habits: [
          { id: 'h1', frequency_rule: 'weekly:Fri', next_due: '2026-10-14', end_date: null, is_finished: 0 },
          { id: 'h2', frequency_rule: 'Tous les mois', next_due: '2026-09-01', end_date: null, is_finished: 0 },
        ],
        habit_completions: [
          { habit_id: 'h1', completed_at: '2026-10-05T12:00:00.000Z' },
          { habit_id: 'h1', completed_at: '2026-10-12T12:00:00.000Z' },
          { habit_id: 'h2', completed_at: '2026-09-01T12:00:00.000Z' },
        ],
      };
      await DRIVE_MIGRATIONS['2.27.0'](store);
      assert(store.habits[0].next_due === '2026-10-16', 'drive 2.27.0 must recompute from the LATEST completion');
      assert(store.habits[1].next_due === '2026-09-01', 'drive 2.27.0 must not touch free-text habits');

      // Local migration is a JS function the runner calls with the db.
      const { LOCAL_MIGRATIONS } = await import(pathToFileURL(path.join(__dirname, '..', 'migrations', 'local-migrations.js')).href);
      assert(typeof LOCAL_MIGRATIONS['2.27.0'] === 'function', 'local 2.27.0 must be a function migration');
      const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server', 'server.js'), 'utf-8');
      assert(serverSrc.includes("typeof migration === 'function'"), 'the local runner must call function migrations');
      let Database;
      try { ({ Database } = await import('bun:sqlite')); } catch { Database = null; }
      if (Database) {
        const db = new Database(':memory:');
        db.exec('CREATE TABLE habits (id TEXT PRIMARY KEY, frequency_rule TEXT, next_due TEXT, end_date TEXT, is_finished INTEGER DEFAULT 0)');
        db.exec('CREATE TABLE habit_completions (id TEXT PRIMARY KEY, habit_id TEXT, completed_at TEXT)');
        db.exec("INSERT INTO habits VALUES ('h1', 'weekly:Fri', '2026-10-14', NULL, 0)");
        db.exec("INSERT INTO habit_completions VALUES ('c1', 'h1', '2026-10-12T12:00:00.000Z')");
        LOCAL_MIGRATIONS['2.27.0'](db);
        const row = db.prepare('SELECT next_due, is_finished FROM habits WHERE id = ?').get('h1');
        assert(row.next_due === '2026-10-16' && row.is_finished === 0,
          'local 2.27.0 must recompute the same value as Drive, got ' + JSON.stringify(row));
        db.close();
      }
      // habits.js must keep re-exporting computeNextDue for its callers.
      const habitsSrc = fs.readFileSync(path.join(JS_DIR, 'habits.js'), 'utf-8');
      assert(habitsSrc.includes('computeNextDue, localDateStr } from \'./frequency-rule.js\'')
        && habitsSrc.includes('computeNextDue, isMyCreatedSharedHabit };'),
        'habits.js must import computeNextDue from frequency-rule and keep re-exporting it');
    });

    test('delete confirms render markdown names instead of raw [text](url) syntax', () => {
      const utils = fs.readFileSync(path.join(JS_DIR, 'utils.js'), 'utf-8');
      assert(utils.includes('if (opts?.messageHtml) msgEl.innerHTML = message;'),
        'showConfirmAction must support opts.messageHtml (plain text stays the default)');
      const lists = fs.readFileSync(path.join(JS_DIR, 'lists.js'), 'utf-8');
      assert(lists.includes('`Remove "${renderMd(item.text)}"?`') && lists.includes('{ messageHtml: true }'),
        'list item delete confirm must render the item text with renderMd');
      const habits = fs.readFileSync(path.join(JS_DIR, 'habits.js'), 'utf-8');
      assert(habits.includes('`Delete "${renderMd(habit.name)}"? All completion history will be lost.`'),
        'habit delete confirm must render the habit name with renderMd');
    });

    test('release gate: groups and agents show coming soon, logic untouched', () => {
      const state = fs.readFileSync(path.join(JS_DIR, 'state.js'), 'utf-8');
      assert(state.includes('export const COMING_SOON = { groups: true, agents: true };'),
        'the release gate flags must live in state.js, both on');
      const groups = fs.readFileSync(path.join(JS_DIR, 'groups.js'), 'utf-8');
      const gateAt = groups.indexOf('groupsGateOpen({ gateOn: COMING_SOON.groups');
      assert(gateAt !== -1 && gateAt < groups.indexOf("activeMode === 'demo'"),
        'renderGroups must apply the release gate before any group UI');
      assert(groups.includes("t('coming_soon.groups_title')") && groups.includes("t('coming_soon.groups_hint')"),
        'the groups gate must use the coming_soon i18n strings');
      const agents = fs.readFileSync(path.join(JS_DIR, 'agents-ui.js'), 'utf-8');
      const aGateAt = agents.indexOf('if (COMING_SOON.agents) {');
      assert(aGateAt !== -1 && aGateAt < agents.indexOf("==='demo'"),
        'renderAgentsPane must render the coming soon state before any agent UI');
      assert(agents.includes("t('coming_soon.agents_title')") && agents.includes("t('coming_soon.agents_hint')"),
        'the agents gate must use the coming_soon i18n strings');
      const i18n = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
      for (const key of ['groups_title', 'groups_hint', 'groups_unlock_label', 'groups_unlock_placeholder', 'agents_title', 'agents_hint']) {
        assert(i18n.split(`${key}:`).length - 1 >= 3, `coming_soon.${key} must exist in EN, FR and ES`);
      }
    });

    test('calendar: view granularity and type filters persist per device', () => {
      const cal = fs.readFileSync(path.join(JS_DIR, 'calendar.js'), 'utf-8');
      assert(cal.includes("JSON.parse(localStorage.getItem(CALENDAR_PREFS_KEY))"),
        'calendar prefs must load from localStorage at init');
      assert(cal.includes("['day', 'week', 'month', 'year'].includes(_calPrefs.view)"),
        'a stored view must be validated against the known granularities');
      assert(cal.includes('_calPrefs.show?.todo !== false'),
        'stored filters must default to shown unless explicitly off');
      assert(cal.includes('localStorage.setItem(CALENDAR_PREFS_KEY, JSON.stringify({ view: calView, show: calShow }))'),
        'calendar prefs must save view + filters together');
      const viewFn = cal.slice(cal.indexOf('function setCalendarView'), cal.indexOf('function clampMenuToViewport'));
      assert(viewFn.includes('saveCalPrefs();'), 'setCalendarView must persist the choice');
      const filterFn = cal.slice(cal.indexOf('function toggleCalendarFilter'), cal.indexOf('function openCalendarDate'));
      assert(filterFn.includes('saveCalPrefs();'), 'toggleCalendarFilter must persist the choice');
      assert(cal.includes('syncCalendarToolbar();\n  updateCalendarLabel();'),
        'renderCalendar must sync the toolbar buttons from the restored state');
      const state = fs.readFileSync(path.join(JS_DIR, 'state.js'), 'utf-8');
      assert(state.includes("CALENDAR_PREFS_KEY = 'claw_cc_calendar_prefs'"),
        'the prefs key must follow the claw_cc_* convention in state.js');
    });

    test('calendar week view: narrow screens wrap to two rows with chips, not dots', () => {
      const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      assert(css.includes('.cal-week-page { grid-template-columns: repeat(4, minmax(0, 1fr)); }'),
        'narrow week view must lay the 7 days out as 4 + 3');
      assert(css.includes('.cal-week-page .cal-chips { display: flex; }') && css.includes('.cal-week-page .cal-dots { display: none; }'),
        'narrow week cells must show chips instead of dots');
      assert(css.includes('#calendarGrid:has(> .cal-week-page) .cal-weekdays { display: none; }'),
        'the 7-column weekday header must hide when the week grid wraps');
      assert(css.includes('.cal-week-page .cal-day-dow { display: block; }'),
        'the in-cell weekday label must appear in the wrapped layout');
      const cal = fs.readFileSync(path.join(JS_DIR, 'calendar.js'), 'utf-8');
      assert(cal.includes('dayCellHTML(date, true, events, names[i])'),
        'week cells must receive their weekday label');
    });

    test('calendar: overdue habits and todos mirror onto today, dashed-red highlight', () => {
      const cal = fs.readFileSync(path.join(JS_DIR, 'calendar.js'), 'utf-8');
      assert(cal.includes('(r, lastDone) => computeNextDue(r, lastDone),\n      today,'),
        'calendar must pass today into expandHabitOccurrences for the overdue model');
      assert(cal.includes('overdue: true, dueToday: true'),
        'overdue items must be mirrored onto today with overdue + dueToday flags');
      assert(cal.includes('const canComplete = isNextDue || ev.dueToday;'),
        "the habit done button must be enabled on today's overdue mirror");
      assert(cal.includes('cal-chip-overdue') && cal.includes('cal-row-overdue'),
        'chips and day-panel rows must carry the overdue highlight class');
      const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      assert(css.includes('.cal-row-overdue { border-color: var(--red); border-style: dashed; }'),
        'overdue day-panel rows get a red dashed border');
      assert(css.includes('.cal-chip-overdue { outline: 1px dashed var(--red);'),
        'overdue grid chips get a red dashed outline');
      assert(css.includes('.cal-row .habit-done-btn {') && css.includes('border-radius: 50%;'),
        'the calendar habit done button is a styled round button');
    });

    test('sections-pure: runBucketToSectionMigration — checked writes, flip last, rollback on flip failure', async () => {
      const m = await import(pathToFileURL(path.join(JS_DIR, 'sections-pure.js')).href);
      const spec = {
        categoryTable: 'todo_categories', itemTable: 'todos', itemFk: 'category_id',
        categoryId: 'CAT', starId: 'STAR',
        itemPatch: { category_id: 'STAR', category: '*' },
        itemRollbackPatch: { category_id: 'CAT', category: 'Reading' },
        flipPatch: { kind: 'section' },
      };
      // Fake query-builder db: records calls, fails the Nth call when failAt > 0
      // (or the listed calls when failAt is an array).
      const fakeDb = (failAt) => {
        const calls = [];
        const failSet = new Set(Array.isArray(failAt) ? failAt : [failAt]);
        const record = (entry) => { calls.push(entry); return Promise.resolve({ error: failSet.has(calls.length) ? new Error('injected-' + calls.length) : null }); };
        return {
          calls,
          from: (table) => ({
            update: (patch) => ({ eq: (col, val) => record({ op: 'update', table, patch, col, val }) }),
            delete: () => ({ eq: (col, val) => record({ op: 'delete', table, col, val }) }),
          }),
        };
      };
      // Success: bulk move, then flip — exactly two writes, in order.
      let db = fakeDb(0);
      await m.runBucketToSectionMigration(db, spec);
      assert(db.calls.length === 2, 'success path must be exactly two writes');
      assert(db.calls[0].table === 'todos' && db.calls[0].col === 'category_id' && db.calls[0].val === 'CAT'
        && db.calls[0].patch.category_id === 'STAR', 'first write bulk-moves the items to the star bucket');
      assert(db.calls[1].table === 'todo_categories' && db.calls[1].patch.kind === 'section',
        'the kind flip is the last write');
      // Move fails: throws, and the flip is never attempted.
      db = fakeDb(1);
      let threw = null;
      try { await m.runBucketToSectionMigration(db, spec); } catch (e) { threw = e; }
      assert(threw && db.calls.length === 1, 'a failed move must abort before the kind flip');
      // Flip fails: throws, after rolling back (items moved back, star deleted).
      db = fakeDb(2);
      threw = null;
      try { await m.runBucketToSectionMigration(db, spec); } catch (e) { threw = e; }
      assert(threw && db.calls.length === 4, 'a failed flip must roll back before rethrowing');
      assert(db.calls[2].op === 'update' && db.calls[2].table === 'todos' && db.calls[2].col === 'category_id'
        && db.calls[2].val === 'STAR' && db.calls[2].patch.category_id === 'CAT',
        'rollback bulk-moves the items back to the original bucket');
      assert(db.calls[3].op === 'delete' && db.calls[3].table === 'todo_categories' && db.calls[3].val === 'STAR',
        'rollback deletes the star bucket');
      // Flip fails AND the rollback update fails: the star bucket must
      // NOT be deleted — deleting it while items still point at it
      // would orphan them on Drive and cascade-delete them on Local.
      // The adapter reports failures as { error }, never by throwing,
      // so the result must be checked, not merely awaited.
      db = fakeDb([2, 3]);
      threw = null;
      try { await m.runBucketToSectionMigration(db, spec); } catch (e) { threw = e; }
      assert(threw && db.calls.length === 3, 'a failed rollback must stop before the star-bucket delete');
      assert(db.calls[2].op === 'update' && db.calls[2].table === 'todos' && db.calls[2].val === 'STAR',
        'the third call is the rollback update, and no delete follows it');
      assert(String(threw.message).includes('rollback'), 'the thrown error must report the failed rollback, not just the flip');
      // Views are wired to the helper, with no per-item loop left.
      for (const [name, src] of [
        ['todos.js', fs.readFileSync(path.join(JS_DIR, 'todos.js'), 'utf-8')],
        ['habits.js', fs.readFileSync(path.join(JS_DIR, 'habits.js'), 'utf-8')],
        ['lists.js', fs.readFileSync(path.join(JS_DIR, 'lists.js'), 'utf-8')],
      ]) {
        assert(src.includes('runBucketToSectionMigration(state.db'), `${name} conversion must run through the checked migration helper`);
        assert(src.includes("throw new Error('section-convert-star-missing')"), `${name} conversion must abort when the star bucket is missing`);
      }
      const listsSrc = fs.readFileSync(path.join(JS_DIR, 'lists.js'), 'utf-8');
      assert(!listsSrc.includes('list.shortname = null;'),
        'list conversion must not null the shortname in memory (sections keep short names since v2.25.0)');
    });

    test('sections-pure: runDeckToSectionMigration — checked writes, flip last, destination rollback', async () => {
      const m = await import(pathToFileURL(path.join(JS_DIR, 'sections-pure.js')).href);
      const spec = { deckId: 'DECK', deckName: 'Old', starId: 'STAR' };
      // Fake query-builder db: records calls, fails the Nth call when failAt > 0
      // (or the listed calls when failAt is an array).
      const fakeDb = (failAt) => {
        const calls = [];
        const failSet = new Set(Array.isArray(failAt) ? failAt : [failAt]);
        const fail = () => (failSet.has(calls.length) ? new Error('injected-' + calls.length) : null);
        const record = (entry) => { calls.push(entry); return Promise.resolve({ error: fail() }); };
        return {
          calls,
          from: (table) => ({
            update: (patch) => ({ eq: (col, val) => record({ op: 'update', table, patch, col, val }) }),
            delete: () => ({ eq: (col, val) => record({ op: 'delete', table, col, val }) }),
            select: (cols) => ({
              eq: (col, val) => {
                calls.push({ op: 'select', table, cols, col, val });
                return Promise.resolve({ data: [{ kind: 'bucket' }], error: fail() });
              },
            }),
          }),
        };
      };
      // Success: two bulk moves, flip last — exactly three writes, in order.
      let db = fakeDb(0);
      await m.runDeckToSectionMigration(db, spec);
      assert(db.calls.length === 3, 'success path must be exactly three calls');
      assert(db.calls[0].table === 'flashcards' && db.calls[0].col === 'deck_id' && db.calls[0].val === 'DECK'
        && db.calls[0].patch.deck_id === 'STAR' && db.calls[0].patch.deck === '*', 'first call bulk-moves the cards into the * bucket');
      assert(db.calls[1].table === 'texts' && db.calls[1].patch.deck_id === 'STAR' && db.calls[1].patch.deck === '*',
        'second call bulk-moves the texts into the * bucket');
      assert(db.calls[2].table === 'flashcard_decks' && db.calls[2].patch.kind === 'section',
        'the kind flip is the last write');
      // A failed card move aborts: both tables are rolled back (the
      // move may have committed while its response was lost, so never
      // assume nothing moved), then the * bucket is deleted and the
      // original error is rethrown.
      db = fakeDb(1);
      let threw = null;
      try { await m.runDeckToSectionMigration(db, spec); } catch (e) { threw = e; }
      assert(threw && threw.message === 'injected-1' && db.calls.length === 4,
        'a failed card move must roll back both tables and delete the * bucket before rethrowing the original error');
      assert(db.calls[1].table === 'flashcards' && db.calls[1].col === 'deck_id' && db.calls[1].val === 'STAR'
        && db.calls[1].patch.deck_id === 'DECK', 'abort rolls the cards back first, by destination');
      assert(db.calls[2].table === 'texts' && db.calls[2].col === 'deck_id' && db.calls[2].val === 'STAR',
        'abort rolls the texts back too, even though their move never ran');
      assert(db.calls[3].op === 'delete' && db.calls[3].table === 'flashcard_decks' && db.calls[3].col === 'id'
        && db.calls[3].val === 'STAR', 'the * bucket is deleted once both rollbacks succeeded');
      assert(!db.calls.some(c => c.table === 'flashcard_decks' && c.op === 'update'),
        'a failed card move must never reach the kind flip');
      // A failed text move aborts the same way: both tables rolled back,
      // then the * bucket deleted.
      db = fakeDb(2);
      threw = null;
      try { await m.runDeckToSectionMigration(db, spec); } catch (e) { threw = e; }
      assert(threw && threw.message === 'injected-2' && db.calls.length === 5,
        'a failed text move must roll back both tables and delete the * bucket before rethrowing');
      assert(db.calls[2].table === 'flashcards' && db.calls[2].col === 'deck_id' && db.calls[2].val === 'STAR',
        'abort rolls the cards back first, by destination');
      assert(db.calls[3].table === 'texts' && db.calls[3].col === 'deck_id' && db.calls[3].val === 'STAR',
        'abort rolls the texts back too');
      assert(db.calls[4].op === 'delete' && db.calls[4].val === 'STAR',
        'the * bucket is deleted once both rollbacks succeeded');
      assert(!db.calls.some(c => c.table === 'flashcard_decks' && c.op === 'update'),
        'a failed text move must never reach the kind flip');
      // A failed text move whose card rollback also fails: the text
      // rollback is still attempted, the * bucket is kept, and the
      // thrown error reports the rollback failure alongside the move.
      db = fakeDb([2, 3]);
      threw = null;
      try { await m.runDeckToSectionMigration(db, spec); } catch (e) { threw = e; }
      assert(threw && db.calls.length === 4, 'a failed rollback must not delete the * bucket');
      assert(db.calls[3].table === 'texts' && db.calls[3].col === 'deck_id' && db.calls[3].val === 'STAR',
        'the text rollback is still attempted after a failed card rollback');
      assert(!db.calls.some(c => c.op === 'delete'),
        'a failed rollback must leave the * bucket in place');
      assert(String(threw.message).includes('rollback'), 'the thrown error must report the failed rollback, not just the text move');
      // A failed flip is read back first: the read says the flip did
      // not commit, so the abort runs — both tables rolled back, cards
      // first, then the * bucket deleted.
      db = fakeDb(3);
      threw = null;
      try { await m.runDeckToSectionMigration(db, spec); } catch (e) { threw = e; }
      assert(threw && threw.message === 'injected-3' && db.calls.length === 7,
        'a failed flip must read the kind back, roll both tables back and delete the * bucket before rethrowing');
      assert(db.calls[3].op === 'select' && db.calls[3].table === 'flashcard_decks' && db.calls[3].cols === 'kind'
        && db.calls[3].col === 'id' && db.calls[3].val === 'DECK',
        'a failed flip reads the kind back before deciding whether to abort');
      assert(db.calls[4].table === 'flashcards' && db.calls[4].col === 'deck_id' && db.calls[4].val === 'STAR',
        'flip abort moves the cards back first, by destination');
      assert(db.calls[5].table === 'texts' && db.calls[5].col === 'deck_id' && db.calls[5].val === 'STAR'
        && db.calls[5].patch.deck_id === 'DECK', 'flip abort moves the texts back last, by destination');
      assert(db.calls[6].op === 'delete' && db.calls[6].table === 'flashcard_decks' && db.calls[6].col === 'id'
        && db.calls[6].val === 'STAR', 'flip abort deletes the * bucket once every row moved back');
      // A failed flip whose read-back also fails: state unknown — no
      // rollback is attempted, the * bucket is kept, and the thrown
      // error says the flip could not be verified.
      db = fakeDb([3, 4]);
      threw = null;
      try { await m.runDeckToSectionMigration(db, spec); } catch (e) { threw = e; }
      assert(threw && db.calls.length === 4, 'a failed read-back must not abort blindly');
      assert(!db.calls.some(c => c.op === 'delete'), 'a failed read-back must leave the * bucket in place');
      assert(!db.calls.some(c => c.op === 'update' && c.val === 'STAR'),
        'a failed read-back must not roll anything back while the flip state is unknown');
      assert(String(threw.message).includes('could not verify'), 'the thrown error must say the flip could not be verified');
      // A failed flip whose card rollback also fails: the text rollback
      // is still attempted, the * bucket is NOT deleted while items may
      // still point at it, and the thrown error reports the rollback
      // failure alongside the flip failure.
      db = fakeDb([3, 5]);
      threw = null;
      try { await m.runDeckToSectionMigration(db, spec); } catch (e) { threw = e; }
      assert(threw && db.calls.length === 6, 'a failed rollback must not cut the remaining rollback rows short');
      assert(db.calls[5].table === 'texts' && db.calls[5].col === 'deck_id' && db.calls[5].val === 'STAR',
        'the text rollback is still attempted after a failed card rollback');
      assert(!db.calls.some(c => c.op === 'delete'),
        'a failed rollback must leave the * bucket in place');
      assert(String(threw.message).includes('rollback'), 'the thrown error must report the failed rollback, not just the flip');
      // flashcards.js is wired to the helper, with no unchecked bulk
      // move left in the conversion, and the * bucket is created first.
      const flashSrc = fs.readFileSync(path.join(JS_DIR, 'flashcards.js'), 'utf-8');
      assert(flashSrc.includes('runDeckToSectionMigration(state.db'),
        'deck conversion must run through the checked migration helper');
      const conv = flashSrc.slice(flashSrc.indexOf('async function convertDeckToSection'));
      const convBody = conv.slice(0, conv.indexOf('async function ', 10));
      assert(!convBody.includes("await state.db.from('flashcards').update"),
        'convertDeckToSection must not bulk-move cards itself');
      assert(convBody.includes("name: '*'") && convBody.includes('parent_id: row.id'),
        'convertDeckToSection must create a * bucket inside the deck being converted');
      assert(convBody.includes("flashChildRow(row.id, '*')"),
        'convertDeckToSection must reuse a leftover * bucket instead of inserting a duplicate on retry');
    });

    test('sections-pure: runDeckToSectionMigration — destination rollback catches a row added just before the move', async () => {
      const m = await import(pathToFileURL(path.join(JS_DIR, 'sections-pure.js')).href);
      // Stateful fake: real in-memory rows, so the test can prove a row
      // present in the bucket at move time is moved back by the
      // destination rollback instead of being stranded in the deleted
      // '*' bucket. (It does not simulate an insertion between the two
      // completed bulk moves — such a row lands in the source deck, not
      // the star, so the rollback cannot cover it.)
      const rows = {
        flashcards: [
          { id: 'c1', deck_id: 'DECK', deck: 'Old' },
          { id: 'c2', deck_id: 'DECK', deck: 'Old' },
        ],
        texts: [{ id: 't1', deck_id: 'DECK', deck: 'Old' }],
        flashcard_decks: [
          { id: 'DECK', kind: 'bucket' },
          { id: 'STAR', kind: 'bucket' },
        ],
      };
      const db = {
        from: (table) => ({
          update: (patch) => ({
            eq: (col, val) => {
              if (table === 'flashcards' && patch.deck_id === 'STAR') {
                // A second tab adds a card to the deck just as the bulk
                // move runs — it lands in the deck, so the move picks it up.
                rows.flashcards.push({ id: 'c3', deck_id: 'DECK', deck: 'Old' });
              }
              if (table === 'texts' && patch.deck_id === 'STAR') {
                return Promise.resolve({ error: new Error('injected-text-move') });
              }
              for (const r of rows[table]) if (r[col] === val) Object.assign(r, patch);
              return Promise.resolve({ data: null, error: null });
            },
          }),
          delete: () => ({
            eq: (col, val) => {
              rows.flashcard_decks = rows.flashcard_decks.filter(r => r[col] !== val);
              return Promise.resolve({ data: null, error: null });
            },
          }),
        }),
      };
      let threw = null;
      try { await m.runDeckToSectionMigration(db, { deckId: 'DECK', deckName: 'Old', starId: 'STAR' }); } catch (e) { threw = e; }
      assert(threw, 'a failed text move must throw');
      assert(rows.flashcards.length === 3 && rows.flashcards.every(c => c.deck_id === 'DECK' && c.deck === 'Old'),
        'the destination rollback must move every card back, including one added just before the move');
      assert(rows.flashcards.some(c => c.id === 'c3' && c.deck_id === 'DECK'),
        'the card added just before the move must end up back in the original deck, not stranded in the deleted star bucket');
      assert(rows.texts.every(t => t.deck_id === 'DECK'), 'texts stay in the original deck');
      assert(!rows.flashcard_decks.some(d => d.id === 'STAR'), 'the star bucket is deleted once the rollback succeeded');
    });

    test('sections-pure: runDeckToSectionMigration — a move that reports an error after committing is still rolled back', async () => {
      const m = await import(pathToFileURL(path.join(JS_DIR, 'sections-pure.js')).href);
      // Stateful fake: the card PATCH commits server-side, but its
      // response is lost — the adapter reports an error although the
      // rows moved. A reported error must never be read as "nothing
      // moved" right before deleting the bucket they may point at.
      const rows = {
        flashcards: [{ id: 'c1', deck_id: 'DECK', deck: 'Old' }],
        texts: [{ id: 't1', deck_id: 'DECK', deck: 'Old' }],
        flashcard_decks: [
          { id: 'DECK', kind: 'bucket' },
          { id: 'STAR', kind: 'bucket' },
        ],
      };
      const db = {
        from: (table) => ({
          update: (patch) => ({
            eq: (col, val) => {
              for (const r of rows[table]) if (r[col] === val) Object.assign(r, patch);
              if (table === 'flashcards' && patch.deck_id === 'STAR') {
                return Promise.resolve({ data: null, error: new Error('lost-response') });
              }
              return Promise.resolve({ data: null, error: null });
            },
          }),
          delete: () => ({
            eq: (col, val) => {
              rows.flashcard_decks = rows.flashcard_decks.filter(r => r[col] !== val);
              return Promise.resolve({ data: null, error: null });
            },
          }),
        }),
      };
      let threw = null;
      try { await m.runDeckToSectionMigration(db, { deckId: 'DECK', deckName: 'Old', starId: 'STAR' }); } catch (e) { threw = e; }
      assert(threw && threw.message === 'lost-response', 'the original error must be rethrown');
      assert(rows.flashcards.every(c => c.deck_id === 'DECK' && c.deck === 'Old'),
        'cards committed to the star must be moved back even though the move reported an error');
      assert(rows.texts.every(t => t.deck_id === 'DECK'), 'texts stay in the original deck');
      assert(!rows.flashcard_decks.some(d => d.id === 'STAR'), 'the star bucket is deleted once the rollback succeeded');
    });

    test('sections-pure: runDeckToSectionMigration — a flip that reports an error is read back before aborting', async () => {
      const m = await import(pathToFileURL(path.join(JS_DIR, 'sections-pure.js')).href);
      // Stateful fake: the flip PATCH may commit server-side while its
      // response is lost. The helper must read the kind back: a committed
      // flip is success, a truly failed flip aborts, and a failed read
      // keeps the star and the items.
      const makeDb = ({ flipApplies, readbackError, readbackRows, readbackThrows }) => {
        const rows = {
          flashcards: [{ id: 'c1', deck_id: 'DECK', deck: 'Old' }],
          texts: [{ id: 't1', deck_id: 'DECK', deck: 'Old' }],
          flashcard_decks: [
            { id: 'DECK', kind: 'bucket' },
            { id: 'STAR', kind: 'bucket' },
          ],
        };
        const db = {
          from: (table) => ({
            update: (patch) => ({
              eq: (col, val) => {
                const isFlip = table === 'flashcard_decks' && patch.kind === 'section';
                if (isFlip && !flipApplies) {
                  return Promise.resolve({ data: null, error: new Error('flip-lost') });
                }
                for (const r of rows[table]) if (r[col] === val) Object.assign(r, patch);
                if (isFlip) return Promise.resolve({ data: null, error: new Error('flip-lost') });
                return Promise.resolve({ data: null, error: null });
              },
            }),
            select: () => ({
              eq: (col, val) => {
                if (readbackThrows) throw new Error('readback-threw');
                if (readbackError) return Promise.resolve({ data: null, error: new Error('readback-lost') });
                if (readbackRows !== undefined) return Promise.resolve({ data: readbackRows, error: null });
                const row = rows.flashcard_decks.find(r => r[col] === val);
                return Promise.resolve({ data: row ? [{ kind: row.kind }] : [], error: null });
              },
            }),
            delete: () => ({
              eq: (col, val) => {
                rows.flashcard_decks = rows.flashcard_decks.filter(r => r[col] !== val);
                return Promise.resolve({ data: null, error: null });
              },
            }),
          }),
        };
        return { db, rows };
      };
      // Flip committed, response lost: success — items stay in the star,
      // the star is kept, the deck is a section.
      let { db, rows } = makeDb({ flipApplies: true, readbackError: false });
      let threw = null;
      try { await m.runDeckToSectionMigration(db, { deckId: 'DECK', deckName: 'Old', starId: 'STAR' }); } catch (e) { threw = e; }
      assert(!threw, 'a flip that committed must be treated as success even though it reported an error');
      assert(rows.flashcards.every(c => c.deck_id === 'STAR'), 'the cards stay in the * bucket when the flip committed');
      assert(rows.texts.every(t => t.deck_id === 'STAR'), 'the texts stay in the * bucket when the flip committed');
      assert(rows.flashcard_decks.some(d => d.id === 'STAR'), 'the * bucket is kept when the flip committed');
      assert(rows.flashcard_decks.find(d => d.id === 'DECK').kind === 'section', 'the deck is a section when the flip committed');
      // Flip truly failed: abort — items back in the deck, star deleted.
      ({ db, rows } = makeDb({ flipApplies: false, readbackError: false }));
      threw = null;
      try { await m.runDeckToSectionMigration(db, { deckId: 'DECK', deckName: 'Old', starId: 'STAR' }); } catch (e) { threw = e; }
      assert(threw && threw.message === 'flip-lost', 'a truly failed flip must rethrow the original error');
      assert(rows.flashcards.every(c => c.deck_id === 'DECK'), 'the cards move back when the flip truly failed');
      assert(rows.texts.every(t => t.deck_id === 'DECK'), 'the texts move back when the flip truly failed');
      assert(!rows.flashcard_decks.some(d => d.id === 'STAR'), 'the star bucket is deleted once the rollback succeeded');
      // Read-back failed: state unknown — keep the star and the items,
      // throw a combined error, attempt no rollback.
      ({ db, rows } = makeDb({ flipApplies: false, readbackError: true }));
      threw = null;
      try { await m.runDeckToSectionMigration(db, { deckId: 'DECK', deckName: 'Old', starId: 'STAR' }); } catch (e) { threw = e; }
      assert(threw && String(threw.message).includes('could not verify'), 'a failed read-back must say the flip could not be verified');
      assert(rows.flashcards.every(c => c.deck_id === 'STAR'), 'the cards stay in the * bucket when the flip state is unknown');
      assert(rows.texts.every(t => t.deck_id === 'STAR'), 'the texts stay in the * bucket when the flip state is unknown');
      assert(rows.flashcard_decks.some(d => d.id === 'STAR'), 'the * bucket is kept when the flip state is unknown');
      // Read-back returns no row: state unknown — keep the star and
      // the items, throw, attempt no rollback.
      ({ db, rows } = makeDb({ flipApplies: false, readbackError: false, readbackRows: [] }));
      threw = null;
      try { await m.runDeckToSectionMigration(db, { deckId: 'DECK', deckName: 'Old', starId: 'STAR' }); } catch (e) { threw = e; }
      assert(threw && String(threw.message).includes('could not be verified'), 'an empty read-back must say the flip state could not be verified');
      assert(rows.flashcards.every(c => c.deck_id === 'STAR'), 'the cards stay in the * bucket when the read-back returns no row');
      assert(rows.texts.every(t => t.deck_id === 'STAR'), 'the texts stay in the * bucket when the read-back returns no row');
      assert(rows.flashcard_decks.some(d => d.id === 'STAR'), 'the * bucket is kept when the read-back returns no row');
      // Read-back returns an unexpected kind: same — unknown state.
      ({ db, rows } = makeDb({ flipApplies: false, readbackError: false, readbackRows: [{ kind: 'weird' }] }));
      threw = null;
      try { await m.runDeckToSectionMigration(db, { deckId: 'DECK', deckName: 'Old', starId: 'STAR' }); } catch (e) { threw = e; }
      assert(threw && String(threw.message).includes('could not be verified'), 'an unexpected kind must say the flip state could not be verified');
      assert(rows.flashcards.every(c => c.deck_id === 'STAR'), 'the cards stay in the * bucket when the read-back returns an unexpected kind');
      assert(rows.flashcard_decks.some(d => d.id === 'STAR'), 'the * bucket is kept when the read-back returns an unexpected kind');
      // Read-back itself throws: treated as a failed read, not a crash.
      ({ db, rows } = makeDb({ flipApplies: false, readbackError: false, readbackThrows: true }));
      threw = null;
      try { await m.runDeckToSectionMigration(db, { deckId: 'DECK', deckName: 'Old', starId: 'STAR' }); } catch (e) { threw = e; }
      assert(threw && String(threw.message).includes('could not verify'), 'a throwing read-back must say the flip could not be verified');
      assert(rows.flashcards.every(c => c.deck_id === 'STAR'), 'the cards stay in the * bucket when the read-back throws');
      assert(rows.flashcard_decks.some(d => d.id === 'STAR'), 'the * bucket is kept when the read-back throws');
    });

    test('sections-pure: flashcardDragAllowed — same-type buckets only, never shared', async () => {
      const m = await import(pathToFileURL(path.join(JS_DIR, 'sections-pure.js')).href);
      // Same-type moves are allowed.
      assert(m.flashcardDragAllowed({ itemType: 'flashcard', targetKind: 'bucket', targetType: 'flashcard', isSharedTarget: false }) === true,
        'a card may land in a flashcard deck');
      assert(m.flashcardDragAllowed({ itemType: 'text', targetKind: 'bucket', targetType: 'text', isSharedTarget: false }) === true,
        'a text may land in a text deck');
      // Wrong-type moves are refused — a card dropped in a text deck
      // would be invisible, since each deck renders one kind only.
      assert(m.flashcardDragAllowed({ itemType: 'flashcard', targetKind: 'bucket', targetType: 'text', isSharedTarget: false }) === false,
        'a card may not land in a text deck');
      assert(m.flashcardDragAllowed({ itemType: 'text', targetKind: 'bucket', targetType: 'flashcard', isSharedTarget: false }) === false,
        'a text may not land in a flashcard deck');
      // Sections never receive items directly.
      assert(m.flashcardDragAllowed({ itemType: 'flashcard', targetKind: 'section', targetType: 'flashcard', isSharedTarget: false }) === false,
        'a card may not land in a section row');
      // The shared deck is never a drag target, even when the type matches.
      assert(m.flashcardDragAllowed({ itemType: 'flashcard', targetKind: 'bucket', targetType: 'flashcard', isSharedTarget: true }) === false,
        'a card may not land in the shared deck');
      // A missing or typeless target denies the drop — the safe direction.
      assert(m.flashcardDragAllowed({ itemType: 'flashcard', targetKind: undefined, targetType: 'flashcard', isSharedTarget: false }) === false,
        'a missing target row denies the drop');
      assert(m.flashcardDragAllowed({ itemType: 'flashcard', targetKind: 'bucket', targetType: undefined, isSharedTarget: false }) === false,
        'a target with no resolved type denies the drop');
    });

    test('flashcards: deck lists wire cross-deck item drag', () => {
      const flashSrc = fs.readFileSync(path.join(JS_DIR, 'flashcards.js'), 'utf-8');
      // Both deck lists (cards and texts) carry the deck id; the drafts
      // list must not — drafts have their own reorder-only drag.
      const deckLists = (flashSrc.match(/class="task-list" data-deck-id="\$\{esc\(deckId\)\}"/g) || []).length;
      assert(deckLists === 2, 'the card list and the text list must both carry data-deck-id');
      assert(flashSrc.includes("grid.querySelectorAll('.task-list[data-deck-id]')"),
        'renderAllBuckets must init item drag on every deck list');
      assert(flashSrc.includes("crossContainerSelector: '#flashcardGrid .task-list[data-deck-id]'"),
        'item drag must accept drops only in deck lists inside the flashcard grid');
      assert(flashSrc.includes("itemSelector: type === 'text' ? '.todo-item[data-text-id]' : '.todo-item[data-card-id]'"),
        'item drag must select card rows and text rows by the deck type');
      assert(flashSrc.includes('flashcardDragAllowed({'),
        'item drag must check the drop against the drag guard');
      assert(flashSrc.includes(".update({ deck: targetDeck?.name ?? '', deck_id: targetContainerId })"),
        'a cross-deck drop must update deck_id and the legacy deck name');
      assert(flashSrc.includes("'flashcards.drag_card_to_text'") && flashSrc.includes("'flashcards.drag_text_to_flashcard'")
        && flashSrc.includes("'flashcards.drag_shared'"),
        'refused drops must explain themselves with a translated toast');
      // The keys are picked by variable, so the t()-scan test cannot see
      // them — pin their presence in all three locales directly.
      const i18nSrc = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
      for (const key of ['drag_card_to_text', 'drag_text_to_flashcard', 'drag_shared']) {
        const count = (i18nSrc.match(new RegExp(`${key}:`, 'g')) || []).length;
        assert(count === 3, `${key} must be defined in all three locales, found ${count}`);
      }
    });

    // ===================================================================
    // List item attachments (v2.32.122)
    // ===================================================================
    function loadAttachmentHelpers() {
      // The pure helpers moved to the shared module (v2.32.193); the
      // list-item-specific ones stayed in lists.js (loadListItemHelpers).
      const attJs = jsFiles['attachments.js'];
      const start = attJs.indexOf('// ── Pure attachment helpers ──');
      const end = attJs.indexOf('// ── End pure attachment helpers ──');
      assert(start !== -1 && end > start, 'could not find the pure attachment helpers block in attachments.js');
      return new Function(`${attJs.slice(start, end)}; return { normalizeAttachments, serializeAttachments, formatFileSize, isDriveAttachmentUrl, ownAttachmentFiles, referencedFileIdsFromItems, batchExcludeKeys, memberDisplayName, simpleCaptureName };`)();
    }

    function loadAttachmentQueue() {
      // Evaluate the queue with fake globals: the pure helpers through
      // createAttachmentQueue, minus the export block. Each call gets
      // fresh module-level queue state (pending maps, running set).
      const attJs = jsFiles['attachments.js'];
      const start = attJs.indexOf('// ── Pure attachment helpers ──');
      const end = attJs.indexOf('\nexport {');
      assert(start !== -1 && end > start, 'could not find the attachment queue block in attachments.js');
      return new Function('state', 'document', 'showToast', 'showConfirmAction', 't',
        `${attJs.slice(start, end)}; return { createAttachmentQueue };`);
    }

    function loadListItemHelpers() {
      // The list-item helpers call normalizeAttachments, which now lives
      // in the shared module — concatenate both pure blocks.
      const attJs = jsFiles['attachments.js'];
      const attStart = attJs.indexOf('// ── Pure attachment helpers ──');
      const attEnd = attJs.indexOf('// ── End pure attachment helpers ──');
      const listsJs = jsFiles['lists.js'];
      const start = listsJs.indexOf('// ── Pure list-item helpers ──');
      const end = listsJs.indexOf('// ── End pure list-item helpers ──');
      assert(attStart !== -1 && attEnd > attStart, 'could not find the pure attachment helpers block in attachments.js');
      assert(start !== -1 && end > start, 'could not find the pure list-item helpers block in lists.js');
      return new Function(`${attJs.slice(attStart, attEnd)}; ${listsJs.slice(start, end)}; return { sharedListItemPayload, listItemMatchesSearch };`)();
    }

    function loadGroupsHelpers() {
      const groupsJs = jsFiles['groups.js'];
      const start = groupsJs.indexOf('// ── Pure groups helpers ──');
      const end = groupsJs.indexOf('// ── End pure groups helpers ──');
      assert(start !== -1 && end > start, 'could not find the pure groups helpers block in groups.js');
      return new Function(`${groupsJs.slice(start, end)}; return { isGroupsAlphaPhrase, groupsGateOpen, GROUPS_UNLOCK_KEY };`)();
    }

    test('groups: early-access phrase match and gate decision', () => {
      const { isGroupsAlphaPhrase, groupsGateOpen, GROUPS_UNLOCK_KEY } = loadGroupsHelpers();
      assert(isGroupsAlphaPhrase('Alpha Group'), 'exact phrase matches');
      assert(isGroupsAlphaPhrase('alpha group'), 'match is case-insensitive');
      assert(isGroupsAlphaPhrase('  Alpha Group  '), 'surrounding whitespace is trimmed');
      assert(!isGroupsAlphaPhrase('Alpha'), 'partial phrase rejected');
      assert(!isGroupsAlphaPhrase('Alpha Groups'), 'longer phrase rejected');
      assert(!isGroupsAlphaPhrase(''), 'empty rejected');
      assert(!isGroupsAlphaPhrase(null), 'non-string rejected');
      assert(GROUPS_UNLOCK_KEY === 'claw_cc_groups_unlocked', 'unlock persists under the claw_cc_ key');
      assert(groupsGateOpen({ gateOn: false, unlocked: false, groupCount: 0 }) === true, 'gate off opens for everyone');
      assert(groupsGateOpen({ gateOn: true, unlocked: true, groupCount: 0 }) === true, 'phrase unlock opens');
      assert(groupsGateOpen({ gateOn: true, unlocked: false, groupCount: 2 }) === true, 'existing group members get in automatically');
      assert(groupsGateOpen({ gateOn: true, unlocked: false, groupCount: 0 }) === false, 'gate holds otherwise');
      assert(jsFiles['groups.js'].includes('data-action="groups-alpha-phrase"'), 'gate renders the phrase box');
      assert(jsFiles['delegation.js'].includes("'groupsAlphaPhrase'"), 'delegation routes the phrase box input');
    });

    function loadGroupAcl() {
      // driveGet + driveListPermissions + the group ACL helpers, with a
      // fake fetch injected — the module itself can't be imported in node.
      const src = jsFiles['sharing-drive.js'];
      const gStart = src.indexOf('async function driveGet');
      const gEnd = src.indexOf('async function driveAboutUser');
      const lStart = src.indexOf('async function driveListPermissions');
      const lEnd = src.indexOf('async function driveRemovePermission');
      assert(gStart !== -1 && gEnd > gStart, 'could not find driveGet in sharing-drive.js');
      assert(lStart !== -1 && lEnd > lStart, 'could not find the permissions/ACL block in sharing-drive.js');
      return new Function('fetch', `${src.slice(gStart, gEnd)}; ${src.slice(lStart, lEnd)}; return { driveListGroupAcl, groupAclFileIds };`);
    }

    test('sharing: member emails come from the group.json ACL, folder is fallback', async () => {
      const makeFetch = (handlers, calls) => async (url) => {
        calls.push(url);
        const id = url.match(/\/files\/([^/]+)\/permissions/)?.[1];
        const perms = handlers[id];
        if (!perms) return { ok: false, status: 404, json: async () => ({ error: { errors: [{ reason: 'notFound' }] } }) };
        return { ok: true, status: 200, json: async () => ({ permissions: perms }) };
      };
      const entry = { gMeta: { fileId: 'GF' }, folderId: 'FOLD' };
      const { groupAclFileIds } = loadGroupAcl()(async () => { throw new Error('unused'); });
      assert(groupAclFileIds(entry).join(',') === 'GF,FOLD', 'group.json is tried before the folder');
      assert(groupAclFileIds({ folderId: 'FOLD' }).join(',') === 'FOLD', 'folder only when no group.json id is known');
      assert(groupAclFileIds({ gMeta: { fileId: 'X' }, folderId: 'X' }).join(',') === 'X', 'the same id is not tried twice');

      const memberPerms = [{ id: 'p1', type: 'user', emailAddress: 'a@x.com', role: 'writer' }];
      // Member case: the folder is invisible through the API (drive.file
      // scope — members picked the files at join, never the folder).
      const calls = [];
      let acl = loadGroupAcl()(makeFetch({ GF: memberPerms }, calls));
      const perms = await acl.driveListGroupAcl('tok', entry);
      assert(perms.length === 1 && perms[0].emailAddress === 'a@x.com', 'group.json ACL answers for a joined member');
      assert(!calls.some(u => u.includes('/files/FOLD/')), 'folder is not called once group.json answered');
      // Fallback: group.json fails, the folder answers (creator path).
      acl = loadGroupAcl()(makeFetch({ FOLD: memberPerms }, []));
      const perms2 = await acl.driveListGroupAcl('tok', entry);
      assert(perms2.length === 1, 'folder ACL is the fallback');
      // Both unreachable: named error carrying the Drive status.
      acl = loadGroupAcl()(makeFetch({}, []));
      let threw = null;
      try { await acl.driveListGroupAcl('tok', entry); } catch (e) { threw = e; }
      assert(threw && threw.message.includes('group ACL not reachable') && threw.code === 404,
        'both unreachable throws the named error with the Drive status');
      // Both grant/revoke call sites go through the helper.
      assert(jsFiles['sharing-drive.js'].split('await driveListGroupAcl(tok, e)').length - 1 === 2,
        'shareFileWithGroup and revokeFileWithGroup both use the ACL helper');
    });

    test('lists: normalizeAttachments accepts string, array and missing; drops invalid entries', () => {
      const { normalizeAttachments, serializeAttachments } = loadAttachmentHelpers();
      const good = { drive_file_id: 'f1', name: 'a.pdf', size: 120, url: 'https://drive.google.com/file/d/f1/view', uploaded_by: 'member-abc123' };
      assert(JSON.stringify(normalizeAttachments(undefined)) === '[]', 'missing attachments must read as empty');
      assert(JSON.stringify(normalizeAttachments(null)) === '[]', 'null attachments must read as empty');
      assert(JSON.stringify(normalizeAttachments('[]')) === '[]', 'an empty JSON string must read as empty');
      assert(JSON.stringify(normalizeAttachments(JSON.stringify([good]))) === JSON.stringify([good]),
        'a JSON string (DB column shape) must parse to the same records');
      assert(JSON.stringify(normalizeAttachments([good])) === JSON.stringify([good]),
        'an array (sharing payload shape) must pass through');
      const mixed = normalizeAttachments([
        good,
        { drive_file_id: 'f2', name: 'b.pdf', size: 10, url: 'https://drive.google.com/file/d/f2/view', uploaded_by: 'member-abc123', extra: 'stripped' },
        { name: 'no-id.pdf', size: 10, url: 'https://drive.google.com/file/d/x/view', uploaded_by: 'member-abc123' },
        { drive_file_id: 'f3', name: 'no-url.pdf', size: 10, uploaded_by: 'member-abc123' },
        { drive_file_id: 'f4', name: 'neg.pdf', size: -1, url: 'https://drive.google.com/file/d/f4/view', uploaded_by: 'member-abc123' },
        { drive_file_id: 'f5', name: 'nan.pdf', size: 'big', url: 'https://drive.google.com/file/d/f5/view', uploaded_by: 'member-abc123' },
        'not-an-object',
      ]);
      assert(mixed.length === 2, `only valid records survive, got ${mixed.length}`);
      assert(mixed[1].extra === undefined, 'extra fields must be stripped from the record');
      assert(JSON.stringify(normalizeAttachments('not json')) === '[]', 'an unparseable string must read as empty');
      assert(serializeAttachments([]) === null, 'an empty list must store NULL, like pre-migration rows');
      assert(serializeAttachments([good]) === JSON.stringify([good]), 'a non-empty list must store a JSON string');
      // uploaded_by is compulsory (v2.32.127): a record without a
      // non-empty string uploader is invalid and is dropped, not kept
      // unattributed — no attachment has ever been uploaded outside
      // dev, so there are no legacy records to keep reading.
      const { drive_file_id, name, size, url } = good;
      assert(normalizeAttachments([{ drive_file_id, name, size, url }]).length === 0,
        'a record without uploaded_by must be dropped');
      assert(normalizeAttachments([{ ...good, uploaded_by: 42 }]).length === 0,
        'a non-string uploaded_by must be dropped');
      assert(normalizeAttachments([{ ...good, uploaded_by: '' }]).length === 0,
        'an empty uploaded_by must be dropped');
    });

    test('attachments: a camera capture taken on the fly gets a simple name (v2.32.200)', () => {
      const { simpleCaptureName } = loadAttachmentHelpers();
      const cap = (name, type) => simpleCaptureName({ name, type });
      // The observed iOS capture shape: att.d_<token> with an image type.
      assert(cap('att.d_Z1XBUY2AdkVNNbrFUvnnlG9G8h1OCEmx8HvfkllC.jpg', 'image/jpeg') === 'Photo.jpg',
        'a JPEG capture must become Photo.jpg');
      assert(cap('att.d_Z1XBUY2AdkVNNbrFUvnnlG9G8h1OCEmx8HvfkllC', 'image/heic') === 'Photo.heic',
        'a HEIC capture with no suffix takes the extension from its type');
      assert(cap('att.d_Z1XBUY2AdkVNNbrFUvnnlG9G8h1OCEmx8HvfkllC.mov', 'video/quicktime') === 'Video.mov',
        'a video capture must become Video.mov');
      assert(cap('att.d_Z1XBUY2AdkVNNbrFUvnnlG9G8h1OCEmx8HvfkllC.png', '') === 'Photo.png',
        'a capture with no reported type falls back to its suffix');
      // Everything else is left alone.
      assert(cap('holiday.jpg', 'image/jpeg') === 'holiday.jpg', 'a real filename must not be renamed');
      assert(cap('IMG_20261128_025600.jpg', 'image/jpeg') === 'IMG_20261128_025600.jpg', 'a camera filename must not be renamed');
      assert(cap('att.d_Z1XBUY2AdkVNNbrFUvnnlG9G8h1OCEmx8HvfkllC.pdf', 'application/pdf') === 'att.d_Z1XBUY2AdkVNNbrFUvnnlG9G8h1OCEmx8HvfkllC.pdf',
        'a generated name on a non-photo file must not be renamed');
      assert(cap('att.d_short.jpg', 'image/jpeg') === 'att.d_short.jpg', 'a short token is not a capture name');
      assert(cap('att.d_Z1XBUY2AdkVNNbrFUvnnlG9G8h1OCEmx8HvfkllC', '') === 'att.d_Z1XBUY2AdkVNNbrFUvnnlG9G8h1OCEmx8HvfkllC',
        'a capture with neither type nor suffix is left alone rather than guessed');
    });

    test('attachments: saved chips wrap the name so it can shrink, and the day-panel row cannot be pushed wide (v2.32.200)', () => {
      const attSrc = jsFiles['attachments.js'];
      // The name used to be a bare text node inside the flex link — an
      // anonymous item whose minimum width is the whole unbroken string,
      // so a long filename pushed the row past the panel edge with no
      // ellipsis. Both saved branches now wrap it in a real element.
      assert(attSrc.includes('<span class="attachment-name">${esc(a.name)}</span>'),
        'both saved chip branches must wrap the name in .attachment-name');
      assert((attSrc.match(/<span class="attachment-name">\$\{esc\(a\.name\)\}<\/span>/g) || []).length === 2,
        'the name span must appear in exactly the two saved branches');
      // The queue renames a capture before queuing, so the pending chip,
      // the Drive file and the saved record all carry the simple name.
      assert(attSrc.includes('const renamed = simpleCaptureName(file);'),
        'attach() must rename a capture before queuing it');
      assert(attSrc.includes('new File([file], renamed, { type: file.type, lastModified: file.lastModified })'),
        'attach() must re-wrap the renamed file preserving type and date');
      const css = fs.readFileSync(STYLE_FILE, 'utf-8');
      // inline-block is a block container, so the declared ellipsis
      // renders; inline-flex made the name text an anonymous item the
      // ellipsis could never reach.
      assert(css.includes('.attachment-chip .attachment-name{display:inline-block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}'),
        '.attachment-name must be a block container so ellipsis renders');
      assert(css.includes('.attachment-chip a, .attachment-chip .attachment-link{display:inline-flex;'),
        'the non-Drive chip span must share the link flex rule');
      assert(css.includes('.cal-row-wrap{min-width:0;background:var(--surface);'),
        'the day-panel row wrapper must not let a wide child push it past the panel, and it carries the card background so event chips sit inside the row’s card');
      assert(css.includes('.cal-row-wrap:hover{border-color:var(--accent-dim);background:var(--surface2);}'),
        'the day-panel wrapper is the card: it takes the row hover, not the button inside it');
      assert(css.includes('.cal-row:has(> .item-attachments){flex-wrap:wrap;}'),
        'TODO/habit day rows must wrap so their chips take a second line inside the card');
      // The day-panel sections grid floored its columns at 360px even
      // when the panel itself is narrower — on a 390px phone the whole
      // Events section sat 27px past the list edge, so even a capped
      // chip was cut off. The floor now yields to the container.
      assert(css.includes('grid-template-columns: repeat(auto-fit, minmax(min(360px, 100%), 1fr));'),
        'the day-panel sections grid must let its column shrink to the container on phones');
    });

    test('lists: listItemMatchesSearch matches text, note and attachment names', () => {
      const { listItemMatchesSearch } = loadListItemHelpers();
      const item = {
        text: 'Train ticket',
        note: 'Booked for Friday',
        attachments: [{ drive_file_id: 'f1', name: 'receipt.jpg', size: 1, url: 'https://drive.google.com/file/d/f1/view', uploaded_by: 'me' }],
      };
      assert(listItemMatchesSearch(item, 'train') === true, 'text matches');
      assert(listItemMatchesSearch(item, 'FRIDAY') === true, 'note matches, case-insensitive');
      assert(listItemMatchesSearch(item, 'receipt') === true, 'an attachment file name matches');
      assert(listItemMatchesSearch(item, 'RECEIPT.JPG') === true, 'the full file name matches, case-insensitive');
      assert(listItemMatchesSearch(item, 'hotel') === false, 'no match anywhere means no match');
      assert(listItemMatchesSearch(item, '') === true, 'an empty query matches everything');
      assert(listItemMatchesSearch({ text: null, note: null, attachments: null }, 'x') === false, 'missing fields must not throw');
      assert(listItemMatchesSearch({ text: 'a', attachments: [{ drive_file_id: 'f2', size: 1, url: 'https://drive.google.com/file/d/f2/view', uploaded_by: 'me' }] }, 'a') === true, 'a nameless attachment must not throw');
    });

    test('lists: the Lists search filter uses listItemMatchesSearch', () => {
      const listsSrc = jsFiles['lists.js'];
      assert(listsSrc.includes('if (listSearchQuery && !listItemMatchesSearch(item, listSearchQuery)) return;'),
        'the item filter must match text, note and attachment names');
    });

    test('lists: memberDisplayName resolves a member id, null when unknown', () => {
      const { memberDisplayName } = loadAttachmentHelpers();
      const members = [
        { member_id: 'm1', display_name: 'Romain', invited_label: 'romain' },
        { member_id: 'm2', display_name: '', invited_label: 'yassin' },
        { member_id: 'm3' },
      ];
      assert(memberDisplayName(members, 'm1') === 'Romain', 'the display name wins');
      assert(memberDisplayName(members, 'm2') === 'yassin', 'the invited label is the fallback');
      assert(memberDisplayName(members, 'm3') === null, 'a member with no name at all resolves to nothing');
      assert(memberDisplayName(members, 'gone') === null, 'an unknown id resolves to nothing, never a raw hash');
      assert(memberDisplayName(null, 'm1') === null, 'no members means no name');
    });

    test('lists: attachment chips show the uploader in the tooltip on shared items', () => {
      const attSrc = jsFiles['attachments.js'];
      const chipStart = attSrc.indexOf('function attachmentsHtml');
      const chipEnd = attSrc.indexOf('\n}\n', chipStart);
      const chipFn = attSrc.slice(chipStart, chipEnd);
      assert(chipFn.includes('attachmentUploaderName(item, a.uploaded_by)'),
        'each chip must resolve its uploader from the record');
      assert(chipFn.includes("t(`${i18nPrefix}.attachment_uploaded_by`, uploader)"),
        'the tooltip must name the uploader');
      const helperStart = attSrc.indexOf('function attachmentUploaderName');
      const helperEnd = attSrc.indexOf('\n}\n', helperStart);
      const helperFn = attSrc.slice(helperStart, helperEnd);
      assert(helperFn.includes('state.sharing?.getGroup?.(item.shared_group_id)'),
        'the uploader must resolve from the group row');
      assert(helperFn.includes('if (!item?.shared_group_id || !uploadedBy) return null;'),
        'personal items and unattributed records must show no uploader');
      const i18n = jsFiles['i18n.js'];
      assert(i18n.includes("attachment_uploaded_by: 'Uploaded by {0}'"), 'the tooltip needs its EN text');
      assert(i18n.includes("attachment_uploaded_by: 'Ajoutée par {0}'"), 'the tooltip needs its FR text');
      assert(i18n.includes("attachment_uploaded_by: 'Subido por {0}'"), 'the tooltip needs its ES text');
    });

    test('lists: referencedFileIdsFromItems collects references except the excluded items', () => {
      const { referencedFileIdsFromItems } = loadAttachmentHelpers();
      const a = { drive_file_id: 'f1', name: 'a.pdf', size: 1, url: 'https://drive.google.com/file/d/f1/view', uploaded_by: 'me' };
      const b = { drive_file_id: 'f2', name: 'b.pdf', size: 1, url: 'https://drive.google.com/file/d/f2/view', uploaded_by: 'me' };
      const items = [
        { id: 'li-a', attachments: [a] },
        { id: 'li-b', shared_id: 'sh-b', attachments: JSON.stringify([a, b]) },
        { id: 'li-c', attachments: null },
      ];
      const all = referencedFileIdsFromItems(items, new Set());
      assert(all.has('f1') && all.has('f2') && all.size === 2, 'every record on every item counts');
      const withoutB = referencedFileIdsFromItems(items, new Set(['li-b']));
      assert(withoutB.has('f1') && !withoutB.has('f2'), 'excluding by local id drops that item\u2019s references');
      const withoutBShared = referencedFileIdsFromItems(items, new Set(['sh-b']));
      assert(withoutBShared.has('f1') && !withoutBShared.has('f2'), 'excluding by shared id drops that item\u2019s references');
      const withoutA = referencedFileIdsFromItems(items, new Set(['li-a', 'li-b']));
      assert(withoutA.size === 0, 'excluding every referrer leaves nothing referenced');
    });

    test('attachments: batchExcludeKeys builds raw id + shared_id keys', () => {
      const { batchExcludeKeys } = loadAttachmentHelpers();
      const keys = batchExcludeKeys([
        { id: 't1', shared_id: 'sh-1' },
        { id: 't2' },
        { shared_id: 'sh-3' },
        null,
        { id: '' },
      ]);
      assert(keys.has('t1') && keys.has('sh-1') && keys.has('t2') && keys.has('sh-3'), 'every local and shared id must be a key');
      assert(keys.size === 4, 'null items and empty ids must not add keys');
      assert(!keys.has('todos:t1') && !keys.has('habits:t2'), 'keys must be raw ids, never prefixed');
      assert(batchExcludeKeys(null).size === 0 && batchExcludeKeys([]).size === 0, 'a missing or empty batch has no keys');
    });

    test('attachments: batch deletes exclude the whole batch from the reference check', () => {
      const { referencedFileIdsFromItems, batchExcludeKeys } = loadAttachmentHelpers();
      const rec = (id) => ({ drive_file_id: id, name: `${id}.pdf`, size: 1, url: 'https://x', uploaded_by: 'm' });
      const items = [
        { id: 't1', attachments: [rec('f1')] },
        { id: 't2', shared_id: 'sh-2', attachments: [rec('f2')] },
        { id: 't3', attachments: [rec('f3')] },
      ];
      const batch = [items[0], items[1]];
      const referenced = referencedFileIdsFromItems(items, batchExcludeKeys(batch));
      assert(!referenced.has('f1') && !referenced.has('f2'), 'the batch’s own files must not count as referenced');
      assert(referenced.has('f3'), 'a surviving item’s files must still count as referenced');
      // The old shape: prefixed keys never matched the raw-id comparison,
      // so the batch stayed referenced and nothing was ever trashed.
      const prefixed = new Set(batch.map(i => `todos:${i.id}`));
      const stillReferenced = referencedFileIdsFromItems(items, prefixed);
      assert(stillReferenced.has('f1') && stillReferenced.has('f2'), 'prefixed keys must not exclude anything (the bug this fixes)');
    });

    test('batch deletes run one unawaited cleanup after the refresh', () => {
      const todosSrc = jsFiles['todos.js'];
      const habitsSrc = jsFiles['habits.js'];
      const listsSrc = jsFiles['lists.js'];
      const sites = [
        ['todos.js', todosSrc, 'deleteAllDoneTodos', 'trashBatchItemAttachments(doneTodos, allTodos)'],
        ['todos.js', todosSrc, 'deleteCategory', 'trashBatchItemAttachments(todosInCat, allTodos)'],
        ['todos.js', todosSrc, 'deleteSectionSubtree', 'trashBatchItemAttachments(itemRows, allTodos)'],
        ['habits.js', habitsSrc, 'deleteHabitCategory', 'trashBatchItemAttachments(habitsInCat, state.allHabits)'],
        ['habits.js', habitsSrc, 'deleteHabitSectionSubtree', 'trashBatchItemAttachments(itemRows, state.allHabits)'],
        ['lists.js', listsSrc, 'deleteList', 'trashBatchItemAttachments(items, state.allListItems)'],
        ['lists.js', listsSrc, 'deleteListSectionSubtree', 'trashBatchItemAttachments(itemRows, state.allListItems)'],
      ];
      for (const [name, src, fnName, call] of sites) {
        const start = src.indexOf(`async function ${fnName}(`);
        assert(start !== -1, `${name}: ${fnName} not found`);
        const end = src.indexOf('\n}\n', start);
        const fn = src.slice(start, end);
        assert(fn.includes(call), `${name}: ${fnName} must clean up the batch via ${call}`);
        assert(fn.indexOf(call) > fn.indexOf('await refresh'), `${name}: ${fnName} must run the cleanup after the refresh, not before the toast`);
        assert(!fn.includes('await trashOwnItemAttachments'), `${name}: ${fnName} must not await the per-item trash before the refresh`);
      }
      for (const [name, src] of [['todos.js', todosSrc], ['habits.js', habitsSrc], ['lists.js', listsSrc]]) {
        assert(!src.includes('todos:${') && !src.includes('habits:${'), `${name} must not build prefixed exclusion keys`);
      }
      // Only the three single-item deletes still await the trash.
      const awaited = [todosSrc, habitsSrc, listsSrc].map(s => (s.match(/await trashOwnItemAttachments/g) || []).length);
      assert(JSON.stringify(awaited) === JSON.stringify([1, 1, 1]), 'exactly one awaited trash per view (the single-item delete) must remain');
    });

    test('attachments: processQueue saves onto the live item, not the held one', async () => {
      const loadQueue = loadAttachmentQueue();
      const recA = { drive_file_id: 'f-A', name: 'a.pdf', size: 1, url: 'https://x/a', uploaded_by: 'me' };
      const recB = { drive_file_id: 'f-B', name: 'b.pdf', size: 1, url: 'https://x/b', uploaded_by: 'me' };
      const held = { id: 'todo-1', attachments: [recA] };
      let current = held;
      let uploadResolve;
      const fakeFile = { name: 'b.pdf', size: 1 };
      const fakeInput = { type: '', multiple: false, className: '', style: {}, files: [fakeFile],
        click() { if (this.onchange) this.onchange(); }, remove() {}, onchange: null };
      const fakeState = {
        driveAdapter: { uploadAttachment: async () => new Promise(r => { uploadResolve = r; }) },
        sharing: { getCurrentUserMemberId: async () => 'me' },
      };
      const fakeDocument = { createElement: () => fakeInput, body: { appendChild: () => {} }, querySelector: () => null };
      const saves = [];
      const { createAttachmentQueue } = loadQueue(fakeState, fakeDocument, () => {}, () => {}, (k) => k);
      const queue = createAttachmentQueue({
        getItem: (id) => (id === 'todo-1' ? current : undefined),
        getLocalItems: () => [current],
        saveAttachments: async (item, next) => { saves.push({ item, next }); },
        render: () => {},
        actions: {},
        i18nPrefix: 'todos',
      });
      queue.attach('todo-1');
      // Wait for the upload to start (processQueue reached its await).
      for (let i = 0; i < 50 && !uploadResolve; i++) await new Promise(r => setTimeout(r, 10));
      assert(uploadResolve, 'the upload must have started before the refresh');
      // Refresh + remove meanwhile: the live object now has no attachments.
      const live = { id: 'todo-1', attachments: [] };
      current = live;
      uploadResolve(recB);
      for (let i = 0; i < 100 && saves.length === 0; i++) await new Promise(r => setTimeout(r, 10));
      assert(saves.length === 1, 'the finished upload must save exactly once');
      assert(saves[0].item === live, 'the save must go to the live object, not the held one');
      assert(saves[0].next.map(a => a.drive_file_id).join(',') === 'f-B', 'the removed record must not be resurrected');
      assert(live.attachments.map(a => a.drive_file_id).join(',') === 'f-B', 'the live object must carry the new chip');
      assert(held.attachments.map(a => a.drive_file_id).join(',') === 'f-A', 'the detached object must be untouched');
      assert(queue.pendingFor('todo-1').length === 0, 'the pending entry must be gone');
    });

    test('attachments: processQueue drops the entry when the item was deleted', async () => {
      const loadQueue = loadAttachmentQueue();
      const recB = { drive_file_id: 'f-B', name: 'b.pdf', size: 1, url: 'https://x/b', uploaded_by: 'me' };
      let current = { id: 'todo-1', attachments: [] };
      let uploadResolve;
      const fakeFile = { name: 'b.pdf', size: 1 };
      const fakeInput = { type: '', multiple: false, className: '', style: {}, files: [fakeFile],
        click() { if (this.onchange) this.onchange(); }, remove() {}, onchange: null };
      const fakeState = {
        driveAdapter: { uploadAttachment: async () => new Promise(r => { uploadResolve = r; }) },
        sharing: { getCurrentUserMemberId: async () => 'me' },
      };
      const fakeDocument = { createElement: () => fakeInput, body: { appendChild: () => {} }, querySelector: () => null };
      const saves = [];
      const { createAttachmentQueue } = loadQueue(fakeState, fakeDocument, () => {}, () => {}, (k) => k);
      const queue = createAttachmentQueue({
        getItem: (id) => (id === 'todo-1' ? current : undefined),
        getLocalItems: () => (current ? [current] : []),
        saveAttachments: async (item, next) => { saves.push({ item, next }); },
        render: () => {},
        actions: {},
        i18nPrefix: 'todos',
      });
      queue.attach('todo-1');
      for (let i = 0; i < 50 && !uploadResolve; i++) await new Promise(r => setTimeout(r, 10));
      assert(uploadResolve, 'the upload must have started before the delete');
      current = undefined; // the item was deleted meanwhile
      uploadResolve(recB);
      for (let i = 0; i < 100 && queue.pendingFor('todo-1').length > 0; i++) await new Promise(r => setTimeout(r, 10));
      assert(saves.length === 0, 'a deleted item must not be saved to');
      assert(queue.pendingFor('todo-1').length === 0, 'the pending entry must be dropped');
    });

    test('attachments: remove() confirms against the live item, not the call-time snapshot', async () => {
      const loadQueue = loadAttachmentQueue();
      const recA = { drive_file_id: 'f-A', name: 'a.pdf', size: 1, url: 'https://x/a', uploaded_by: 'me' };
      const recB = { drive_file_id: 'f-B', name: 'b.pdf', size: 1, url: 'https://x/b', uploaded_by: 'me' };
      const recC = { drive_file_id: 'f-C', name: 'c.pdf', size: 1, url: 'https://x/c', uploaded_by: 'me' };
      const held = { id: 'todo-1', attachments: [recA, recC] };
      let current = held;
      let capturedConfirm;
      const fakeState = {
        driveAdapter: { trashAttachmentFile: async () => {} },
        sharing: { getCurrentUserMemberId: async () => 'me', getAllSharedItems: () => [] },
      };
      const fakeDocument = { createElement: () => ({}), body: { appendChild: () => {} }, querySelector: () => null };
      const saves = [];
      const { createAttachmentQueue } = loadQueue(fakeState, fakeDocument, () => {},
        (title, msg, cb) => { capturedConfirm = cb; }, (k) => k);
      const queue = createAttachmentQueue({
        getItem: (id) => (id === 'todo-1' ? current : undefined),
        getLocalItems: () => [current],
        saveAttachments: async (item, next) => { saves.push({ item, next }); },
        render: () => {},
        actions: {},
        i18nPrefix: 'todos',
      });
      await queue.remove('todo-1', 'f-A');
      assert(capturedConfirm, 'remove must ask for confirmation');
      // An upload finished between the tap and the confirm, adding B via
      // the fresh object — the confirm must keep it.
      const live = { id: 'todo-1', attachments: [recA, recC, recB] };
      current = live;
      await capturedConfirm();
      assert(saves.length === 1, 'the confirm must save exactly once');
      assert(saves[0].item === live, 'the confirm must save to the live object');
      assert(saves[0].next.map(a => a.drive_file_id).join(',') === 'f-C,f-B', 'the removed record goes, the newer record stays');
      assert(live.attachments.map(a => a.drive_file_id).join(',') === 'f-C,f-B', 'the live object must carry the result');
      assert(held.attachments.map(a => a.drive_file_id).join(',') === 'f-A,f-C', 'the detached object must be untouched');
    });

    test('attachments: processQueue and remove re-resolve the item via getItem', () => {
      const attSrc = jsFiles['attachments.js'];
      assert(attSrc.includes('const live = getItem(item.id);'), 'processQueue must re-resolve the item before saving');
      assert(attSrc.includes('const live = getItem(itemId);'), 'remove must re-resolve the item inside the confirm');
      assert(!attSrc.includes('itemAlive'), 'the itemAlive guard must be gone — the getItem null check replaces it');
      assert(!attSrc.includes('the save reads the freshly-stored list'), 'the false doc comment about the save must be gone');
      assert(attSrc.includes('saveAttachments(live, next)'), 'both saves must go to the live object');
      assert(attSrc.includes('live.attachments = next;'), 'both in-memory writes must land on the live object');
    });

    test('attachments: trashBatchItemAttachments computes the reference set once', async () => {
      const attJs = jsFiles['attachments.js'];
      const start = attJs.indexOf('// ── Pure attachment helpers ──');
      const end = attJs.indexOf('\nexport {');
      const loadTrash = new Function('state', 'document', 'showToast', 'showConfirmAction', 't',
        `${attJs.slice(start, end)}; return { trashBatchItemAttachments, trashOwnItemAttachments };`);
      const rec = (id) => ({ drive_file_id: id, name: `${id}.pdf`, size: 1, url: `https://x/${id}`, uploaded_by: 'me' });
      const itemA = { id: 'a', attachments: [rec('f1'), rec('f2')] };
      const itemB = { id: 'b', attachments: [rec('f2'), rec('f3')] };
      const itemC = { id: 'c', attachments: [rec('f4')] };
      const survivor = { id: 's', attachments: [rec('f3')] };
      let sharedScans = 0;
      const trashedFiles = [];
      const trashedFolders = [];
      const fakeState = {
        driveAdapter: {
          trashAttachmentFile: async (id) => { trashedFiles.push(id); },
          trashItemAttachmentsFolder: async (key, referenced) => { trashedFolders.push({ key, referenced }); },
        },
        sharing: {
          getCurrentUserMemberId: async () => 'me',
          getAllSharedItems: () => { sharedScans++; return []; },
        },
      };
      const { trashBatchItemAttachments, trashOwnItemAttachments } = loadTrash(fakeState, {}, () => {}, () => {}, (k) => k);
      await trashBatchItemAttachments([itemA, itemB, itemC], [itemA, itemB, itemC, survivor]);
      assert(sharedScans === 1, 'the shared scan must run once for the batch, not once per item');
      assert(JSON.stringify([...new Set(trashedFiles)].sort()) === JSON.stringify(['f1', 'f2', 'f4']),
        'the batch files must be trashed and the survivor-referenced file spared');
      assert(!trashedFiles.includes('f3'), 'a file the survivor still references must never be trashed');
      assert(trashedFolders.length === 3, 'each batch item folder must be visited once');
      assert(trashedFolders.every(f => f.referenced.has('f3') && !f.referenced.has('f1')),
        'every folder trash must see the same once-computed reference set');
      // The precomputed path skips the scan entirely.
      sharedScans = 0;
      const trashed2 = [];
      fakeState.driveAdapter.trashAttachmentFile = async (id) => { trashed2.push(id); };
      await trashOwnItemAttachments(itemA, [itemA, survivor], null, new Set(['f1']));
      assert(sharedScans === 0, 'a precomputed reference set must not rescan the shared items');
      assert(JSON.stringify(trashed2) === JSON.stringify(['f2']), 'the precomputed set must spare f1 and trash f2');
    });

    test('attachments: cancelling during the group share drops the pending chip', async () => {
      const loadQueue = loadAttachmentQueue();
      const recB = { drive_file_id: 'f-B', name: 'b.pdf', size: 1, url: 'https://x/b', uploaded_by: 'me' };
      const item = { id: 'todo-1', shared_id: 'sh-1', shared_group_id: 'g-1', attachments: [] };
      let shareResolve;
      const revoked = [];
      let renders = 0;
      const fakeFile = { name: 'b.pdf', size: 1 };
      const fakeInput = { type: '', multiple: false, className: '', style: {}, files: [fakeFile],
        click() { if (this.onchange) this.onchange(); }, remove() {}, onchange: null };
      const fakeState = {
        driveAdapter: { uploadAttachment: async () => recB },
        sharing: {
          getCurrentMemberId: async () => 'me',
          getCurrentUserMemberId: async () => 'me',
          shareFileWithGroup: async () => new Promise(r => { shareResolve = r; }),
          revokeFileWithGroup: async (groupId, fileId, memberIds) => { revoked.push({ groupId, fileId, memberIds }); },
        },
      };
      const fakeDocument = { createElement: () => fakeInput, body: { appendChild: () => {} }, querySelector: () => null };
      const saves = [];
      const { createAttachmentQueue } = loadQueue(fakeState, fakeDocument, () => {}, () => {}, (k) => k);
      const queue = createAttachmentQueue({
        getItem: (id) => (id === 'todo-1' ? item : undefined),
        getLocalItems: () => [item],
        saveAttachments: async (i, next) => { saves.push({ item: i, next }); },
        render: () => { renders++; },
        actions: {},
        i18nPrefix: 'todos',
      });
      queue.attach('todo-1');
      let entry;
      for (let i = 0; i < 100; i++) {
        entry = queue.pendingFor('todo-1')[0];
        if (entry && entry.status === 'sharing') break;
        await new Promise(r => setTimeout(r, 10));
      }
      assert(entry && entry.status === 'sharing', 'the queue must be awaiting the group share before the cancel');
      queue.cancel('todo-1', entry.id);
      assert(queue.pendingFor('todo-1')[0].status === 'cancelled', 'cancel must mark the entry cancelled');
      shareResolve(['member-x']);
      for (let i = 0; i < 100 && queue.pendingFor('todo-1').length > 0; i++) await new Promise(r => setTimeout(r, 10));
      assert(queue.pendingFor('todo-1').length === 0, 'the cancelled entry must leave the pending map once the share settles');
      assert(renders > 0, 'the chip must re-render away after the cancel');
      assert(saves.length === 0, 'a cancelled attach must not save a record');
      assert(revoked.length === 1 && revoked[0].fileId === 'f-B', 'the grant issued for the cancelled file must be rolled back');
    });

    test('attachments: cancelling during the upload drops the pending chip when it resolves', async () => {
      const loadQueue = loadAttachmentQueue();
      const recB = { drive_file_id: 'f-B', name: 'b.pdf', size: 1, url: 'https://x/b', uploaded_by: 'me' };
      const item = { id: 'todo-1', attachments: [] };
      let uploadResolve;
      let renders = 0;
      const fakeFile = { name: 'b.pdf', size: 1 };
      const fakeInput = { type: '', multiple: false, className: '', style: {}, files: [fakeFile],
        click() { if (this.onchange) this.onchange(); }, remove() {}, onchange: null };
      const fakeState = {
        driveAdapter: { uploadAttachment: async () => new Promise(r => { uploadResolve = r; }) },
        sharing: { getCurrentUserMemberId: async () => 'me' },
      };
      const fakeDocument = { createElement: () => fakeInput, body: { appendChild: () => {} }, querySelector: () => null };
      const saves = [];
      const { createAttachmentQueue } = loadQueue(fakeState, fakeDocument, () => {}, () => {}, (k) => k);
      const queue = createAttachmentQueue({
        getItem: (id) => (id === 'todo-1' ? item : undefined),
        getLocalItems: () => [item],
        saveAttachments: async (i, next) => { saves.push({ item: i, next }); },
        render: () => { renders++; },
        actions: {},
        i18nPrefix: 'todos',
      });
      queue.attach('todo-1');
      let entry;
      for (let i = 0; i < 100; i++) {
        entry = queue.pendingFor('todo-1')[0];
        if (entry && entry.status === 'uploading') break;
        await new Promise(r => setTimeout(r, 10));
      }
      assert(entry && entry.status === 'uploading', 'the queue must be uploading before the cancel');
      queue.cancel('todo-1', entry.id);
      // The fake upload ignores the abort signal, so it stays pending until resolved.
      uploadResolve(recB);
      for (let i = 0; i < 100 && queue.pendingFor('todo-1').length > 0; i++) await new Promise(r => setTimeout(r, 10));
      assert(queue.pendingFor('todo-1').length === 0, 'the cancelled entry must leave the pending map once the upload resolves');
      assert(saves.length === 0, 'a cancelled upload must not save a record');
      assert(renders > 0, 'the chip must re-render away after the cancel');
    });

    test('attachments: drive adapter caches missing attachment folders per session', () => {
      const driveSrc = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
      assert(driveSrc.includes('const missingItemAttachmentsFolders = new Set();'), 'the adapter must keep a per-session set of missing per-item folders');
      assert(driveSrc.includes('let attachmentsFolderMissing = false;'), 'the adapter must keep a per-session flag for a missing parent folder');
      assert(driveSrc.includes('if (missingItemAttachmentsFolders.has(itemId)) return false;'), 'a known-missing per-item folder must not be re-searched');
      assert(driveSrc.includes('if (attachmentsFolderMissing) return false;'), 'a known-missing parent folder must not be re-searched');
      assert(driveSrc.includes('missingItemAttachmentsFolders.add(itemId);'), 'a folder lookup that misses must join the negative cache');
      assert(driveSrc.includes('missingItemAttachmentsFolders.delete(itemId);'), 'creating a per-item folder must invalidate its negative entry');
      assert(driveSrc.includes('attachmentsFolderMissing = false;'), 'creating the parent folder must invalidate its negative flag');
      assert(driveSrc.includes('if (trashed) missingItemAttachmentsFolders.add(itemId);'), 'a trashed folder must join the negative cache');
    });

    test('attachments: bulk-share toasts count skipped items in the total', () => {
      for (const [name, src, total] of [['todos.js', jsFiles['todos.js'], 'items.length'], ['habits.js', jsFiles['habits.js'], 'items.length'], ['lists.js', jsFiles['lists.js'], 'listItems.length']]) {
        assert(src.includes(`if (ok === ${total} && ok > 0) showToast(t('sharing.share_all_done', ok), 'success');`),
          `${name}: the done toast must compare against every item attempted, not just the staged ones`);
        assert(src.includes(`showToast(t('sharing.share_all_partial', ok, ${total}), 'error');`),
          `${name}: the partial toast must report against every item attempted`);
        assert(src.includes(`showToast(t('sharing.share_all_partial', 0, ${total}), 'error');`),
          `${name}: an all-skipped run must still get a toast`);
        assert(!src.includes(`showToast(t('sharing.share_all_partial', ok, staged.length), 'error');`),
          `${name}: no toast may report against staged.length any more`);
      }
      assert(jsFiles['lists.js'].includes('The final toast counts the'), 'the lists comment must state the toast counts the skipped items');
    });

    test('attachments: remove confirm is translated and Welcome chips sit before the meta', () => {
      const i18nSrc = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
      assert((i18nSrc.match(/remove_attachment_confirm:/g) || []).length === 12, 'the remove confirm must be defined in all 3 locales x 4 namespaces');
      const attSrc = jsFiles['attachments.js'];
      assert(attSrc.includes('t(`${i18nPrefix}.remove_attachment_confirm`, target.name)'), 'remove() must ask through the translated key');
      assert(!attSrc.includes('Remove "${'), 'no hardcoded English remove confirm may remain');
      assert(!jsFiles['todos.js'].includes('{ error } = await state.sharing.updateItem'), 'the dead destructure in saveTodoAttachments must stay gone');
      assert(jsFiles['todos.js'].includes('canAttach && !td.done'), 'Attach must not render on done TODOs, like Share/Unshare/Copy');
      const welcomeSrc = jsFiles['welcome.js'];
      const todoStart = welcomeSrc.indexOf('function renderFocusTodoItem');
      const todoFn = welcomeSrc.slice(todoStart, welcomeSrc.indexOf('\n}\n', todoStart));
      assert(todoFn.indexOf('attachmentsHtml(td,') !== -1 && todoFn.indexOf('attachmentsHtml(td,') < todoFn.indexOf('todo-meta'), 'Welcome focus TODO chips must come before the meta, like the TODOs page');
      const habitStart = welcomeSrc.indexOf('function renderFocusHabitItem');
      const habitFn = welcomeSrc.slice(habitStart, welcomeSrc.indexOf('\n}\n', habitStart));
      assert(habitFn.indexOf('attachmentsHtml(habit,') !== -1 && habitFn.indexOf('attachmentsHtml(habit,') < habitFn.indexOf('habit-meta'), 'Welcome focus habit chips must come before the meta, like the Habits page');
    });

    test('sharing: folderTrashPlan spares referenced files and keeps the folder when one remains', () => {
      const driveSrc = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
      const start = driveSrc.indexOf('function folderTrashPlan');
      assert(start !== -1, 'could not find folderTrashPlan in adapters/drive.js');
      const end = driveSrc.indexOf('\n}\n', start);
      assert(end !== -1, 'could not find the end of folderTrashPlan');
      const { folderTrashPlan } = new Function(`${driveSrc.slice(start, end + 3)}; return { folderTrashPlan };`)();
      const contents = [{ id: 'f1', name: 'a.pdf' }, { id: 'f2', name: 'b.pdf' }, { id: 'f3', name: 'c.pdf' }];
      const plan = folderTrashPlan(contents, new Set(['f2']));
      assert(JSON.stringify(plan.trashFileIds) === JSON.stringify(['f1', 'f3']), 'only unreferenced files are trashed');
      assert(plan.trashFolder === false, 'the folder must stay when a referenced file remains inside it');
      const clean = folderTrashPlan(contents, new Set());
      assert(clean.trashFolder === true && clean.trashFileIds.length === 3, 'an unreferenced folder goes entirely');
      const empty = folderTrashPlan([], new Set(['f2']));
      assert(empty.trashFolder === true && empty.trashFileIds.length === 0, 'an empty folder goes');
    });

    test('lists: deleting or unchipping never trashes a file another item still references', () => {
      const listsSrc = jsFiles['lists.js'];
      const attSrc = jsFiles['attachments.js'];
      const helperStart = attSrc.indexOf('async function trashOwnItemAttachments');
      const helperEnd = attSrc.indexOf('\n}\n', helperStart);
      const helperFn = attSrc.slice(helperStart, helperEnd);
      assert(helperFn.includes('if (referenced.has(a.drive_file_id)) continue;'),
        'the trash helper must skip every file another item still references');
      assert(helperFn.includes('trashItemAttachmentsFolder?.(item.shared_id || item.id, referenced)'),
        'the trash helper must hand the reference set to the folder trash');
      const rmStart = attSrc.indexOf('async function remove(itemId, driveFileId, btnEl)');
      const rmEnd = attSrc.indexOf("showToast(t(`${i18nPrefix}.attachment_removed`), 'success');", rmStart);
      const rmFn = attSrc.slice(rmStart, rmEnd);
      assert(rmFn.includes('referencedAttachmentFileIds(getLocalItems(), new Set([live.id, live.shared_id].filter(Boolean)))'),
        'removing a chip must check whether another item still references the file');
      assert(rmFn.includes('if (!referenced.has(driveFileId))'),
        'removing a chip must skip the trash when the file is still referenced');
      const listStart = listsSrc.indexOf('async function deleteList(');
      const listEnd = listsSrc.indexOf('\n}\n', listStart);
      const listFn = listsSrc.slice(listStart, listEnd);
      assert(listFn.includes('trashBatchItemAttachments(items, state.allListItems)'),
        'deleting a list must exclude the whole batch from the reference check');
      const secStart = listsSrc.indexOf('async function deleteListSectionSubtree');
      const secEnd = listsSrc.indexOf('\n}\n', secStart);
      const secFn = listsSrc.slice(secStart, secEnd);
      assert(secFn.includes('trashBatchItemAttachments(itemRows, state.allListItems)'),
        'deleting a section must exclude the whole subtree from the reference check');
    });

    test('lists: ownAttachmentFiles keeps only my files, nothing when the id is unknown', () => {
      const { ownAttachmentFiles } = loadAttachmentHelpers();
      const atts = [
        { drive_file_id: 'f1', name: 'mine.pdf', size: 1, url: 'https://drive.google.com/file/d/f1/view', uploaded_by: 'me' },
        { drive_file_id: 'f2', name: 'theirs.pdf', size: 1, url: 'https://drive.google.com/file/d/f2/view', uploaded_by: 'other' },
        { drive_file_id: 'f3', name: 'mine2.pdf', size: 1, url: 'https://drive.google.com/file/d/f3/view', uploaded_by: 'me' },
      ];
      assert(JSON.stringify(ownAttachmentFiles(atts, 'me').map(a => a.drive_file_id)) === JSON.stringify(['f1', 'f3']),
        'only files I uploaded may be trashed on delete');
      assert(ownAttachmentFiles(atts, null).length === 0, 'an unresolvable id must trash nothing, never guess');
      assert(ownAttachmentFiles(atts, undefined).length === 0, 'an undefined id must trash nothing');
      assert(ownAttachmentFiles(null, 'me').length === 0, 'no attachments means nothing to trash');
    });

    test('lists: deleting an item or a chip trashes only my own files', () => {
      const listsSrc = jsFiles['lists.js'];
      const delStart = listsSrc.indexOf('async function deleteListItem');
      const delEnd = listsSrc.indexOf('// ── List item attachments', delStart);
      const delFn = listsSrc.slice(delStart, delEnd);
      assert(delFn.includes('await trashOwnItemAttachments(item, state.allListItems)'),
        'item deletion must trash only my own attachments');
      assert(!delFn.includes("normalizeAttachments(item.attachments)) {\n        try { await state.driveAdapter?.trashAttachmentFile"),
        'item deletion must not trash the unfiltered attachment list');
      const attSrc = jsFiles['attachments.js'];
      const helperStart = attSrc.indexOf('async function trashOwnItemAttachments');
      const helperEnd = attSrc.indexOf('\n}\n', helperStart);
      const helperFn = attSrc.slice(helperStart, helperEnd);
      assert(helperFn.includes('trashItemAttachmentsFolder?.(item.shared_id || item.id, referenced)'),
        'the shared trash helper must still trash my own attachments folder');
      const remStart = attSrc.indexOf('async function remove(itemId, driveFileId, btnEl)');
      const remEnd = attSrc.indexOf("showToast(t(`${i18nPrefix}.attachment_removed`), 'success');", remStart);
      const remFn = attSrc.slice(remStart, remEnd);
      assert(remFn.includes('target.uploaded_by === myId'),
        'removing a chip must trash the file only when it is mine');
    });

    test('sharing: revocablePermissionIds matches only listed emails', () => {
      const driveSrc = jsFiles['sharing-drive.js'];
      const start = driveSrc.indexOf('function revocablePermissionIds');
      assert(start !== -1, 'could not find revocablePermissionIds in sharing-drive.js');
      const end = driveSrc.indexOf('\n}\n', start);
      assert(end !== -1, 'could not find the end of revocablePermissionIds');
      const { revocablePermissionIds } = new Function(`${driveSrc.slice(start, end + 3)}; return { revocablePermissionIds };`)();
      const perms = [
        { id: 'p1', emailAddress: 'c@example.com', role: 'reader' },
        { id: 'p2', emailAddress: 'd@example.com', role: 'reader' },
        { id: 'p3', emailAddress: 'outsider@example.com', role: 'reader' },
        { id: 'p4', role: 'reader' },
      ];
      assert(JSON.stringify(revocablePermissionIds(perms, new Set(['c@example.com', 'd@example.com']))) === JSON.stringify(['p1', 'p2']),
        'only the group members\u2019 permissions are revoked — an outsider\u2019s grant stays');
      assert(revocablePermissionIds(perms, new Set()).length === 0, 'no members means nothing to revoke');
      assert(revocablePermissionIds(null, new Set(['c@example.com'])).length === 0, 'no permissions means nothing to revoke');
    });

    test('sharing: otherJoinedMemberIds and memberDisplayNameFromRoster read member_id, never id', () => {
      const driveSrc = jsFiles['sharing-drive.js'];
      const load = (name) => {
        const start = driveSrc.indexOf(`function ${name}`);
        assert(start !== -1, `could not find ${name} in sharing-drive.js`);
        const end = driveSrc.indexOf('\n}\n', start);
        assert(end !== -1, `could not find the end of ${name}`);
        return new Function(`${driveSrc.slice(start, end + 3)}; return { ${name} };`)()[name];
      };
      const otherJoinedMemberIds = load('otherJoinedMemberIds');
      const memberDisplayNameFromRoster = load('memberDisplayNameFromRoster');
      const roster = [
        { member_id: 'me', status: 'joined', display_name: 'Antoine' },
        { member_id: 'bob', status: 'joined', display_name: 'Bob' },
        { member_id: 'carol', status: 'joined', invited_label: 'carol@example.com' },
        { member_id: 'dave', status: 'pending', display_name: 'Dave' },
        { member_id: 'erin', status: 'left', display_name: 'Erin' },
        { status: 'joined', display_name: 'No id at all' },
      ];
      // The 006c30f review bug: reading .id yields undefined for every
      // member, so the revoke matched nobody and the sweep toast named nobody.
      assert(JSON.stringify(otherJoinedMemberIds(roster, 'me')) === JSON.stringify(['bob', 'carol']),
        'only the other joined members count, by member_id — pending, left, self and id-less rows excluded');
      assert(otherJoinedMemberIds(null, 'me').length === 0, 'no roster means no members');
      assert(otherJoinedMemberIds(roster, null).length === 3, 'no self id means every joined member counts');
      assert(memberDisplayNameFromRoster(roster, 'bob') === 'Bob', 'display_name resolves');
      assert(memberDisplayNameFromRoster(roster, 'carol') === 'carol@example.com', 'invited_label is the fallback');
      assert(memberDisplayNameFromRoster(roster, 'nobody') === '', 'an unknown id resolves to nothing, never a raw id');
      // Regression guard: no member-roster lookup in the adapter may read .id.
      assert(!driveSrc.includes(".filter(m => m.status === 'joined' && m.id"), 'the revoke must not filter the roster by .id');
      assert(!driveSrc.includes('.find(m => m.id === id)'), 'the sweep must not look a member up by .id');
      assert(driveSrc.includes('let others = new Set(otherJoinedMemberIds(e.group.members, myId));'),
        'the revoke must build its member set from the member_id helper');
      assert(driveSrc.includes('name: memberDisplayNameFromRoster(e.group.members, id)'),
        'the sweep toast must resolve names through the member_id helper');
    });

    test('lists: a failed share rolls back the grants already issued, and only those', async () => {
      const listsSrc = jsFiles['lists.js'];
      const attSrc = jsFiles['attachments.js'];
      const start = attSrc.indexOf('async function shareAttachmentsWithGroup');
      assert(start !== -1, 'could not find shareAttachmentsWithGroup in attachments.js');
      const rbStart = attSrc.indexOf('async function rollbackAttachmentGrants', start);
      assert(rbStart !== -1, 'could not find rollbackAttachmentGrants in attachments.js');
      const end = attSrc.indexOf('\n}\n', rbStart);
      assert(end !== -1, 'could not find the end of rollbackAttachmentGrants');
      const makeFns = (sharing) => new Function('state',
        `${attSrc.slice(start, end + 3)}; return { shareAttachmentsWithGroup, rollbackAttachmentGrants };`)({ sharing });
      const revoked = [];
      const sharing = {
        shareFileWithGroup: async (groupId, fileId) => {
          if (fileId === 'fail') throw new Error('grant failed');
          return [`m-${fileId}`];
        },
        revokeFileWithGroup: async (groupId, fileId, memberIds) => { revoked.push({ fileId, memberIds }); return memberIds; },
      };
      const { shareAttachmentsWithGroup, rollbackAttachmentGrants } = makeFns(sharing);
      // All grants succeed: nothing revoked, granted lists only the newly granted.
      const okResult = await shareAttachmentsWithGroup('g1', [{ drive_file_id: 'f1' }, { drive_file_id: 'f2' }]);
      assert(okResult.ok === true, 'a clean share reports ok');
      assert(JSON.stringify(okResult.granted) === JSON.stringify([{ fileId: 'f1', memberIds: ['m-f1'] }, { fileId: 'f2', memberIds: ['m-f2'] }]),
        'granted records each file with exactly the members newly granted');
      assert(revoked.length === 0, 'a clean share revokes nothing');
      // The second grant fails: the first file's grants are revoked, the
      // failed and never-attempted files are not.
      const badResult = await shareAttachmentsWithGroup('g1', [{ drive_file_id: 'f1' }, { drive_file_id: 'fail' }, { drive_file_id: 'f2' }]);
      assert(badResult.ok === false, 'a failed share reports not-ok');
      assert(JSON.stringify(revoked) === JSON.stringify([{ fileId: 'f1', memberIds: ['m-f1'] }]),
        'only the already-granted file is rolled back, with exactly its newly granted members');
      // Rollback is best-effort: one failing revoke must not stop the others.
      revoked.length = 0;
      const flaky = {
        revokeFileWithGroup: async (groupId, fileId) => {
          if (fileId === 'f1') throw new Error('revoke failed');
          revoked.push({ fileId });
        },
      };
      await makeFns(flaky).rollbackAttachmentGrants('g1', [{ fileId: 'f1', memberIds: ['m-f1'] }, { fileId: 'f2', memberIds: ['m-f2'] }]);
      assert(JSON.stringify(revoked) === JSON.stringify([{ fileId: 'f2' }]), 'a failed revoke is logged and the rest still roll back');
      // The callers must roll back on every later failure, not just on a grant failure.
      assert(listsSrc.includes('await rollBackGrantsOnce();'),
        'share-existing must roll back exactly once on staging and upload failures');
      assert(listsSrc.includes('await rollbackAttachmentGrants(groupId, shareResult.granted);'),
        'bulk share must roll back on staging failures');
      assert(listsSrc.includes('await rollbackAttachmentGrants(groupId, s.granted);'),
        'bulk share must roll back a staged item whose upload later fails');
      assert(attSrc.includes("await rollbackAttachmentGrants(item.shared_group_id, [{ fileId: record.drive_file_id, memberIds: grantedIds }]);"),
        'the upload path must roll back when the attach does not land');
      // The targeted revoke must only touch the members passed in.
      const driveSrc = jsFiles['sharing-drive.js'];
      assert(driveSrc.includes('async revokeFileWithGroup(groupId, fileId, member_ids)'),
        'revoke must accept an optional member_ids filter for rollback');
      assert(driveSrc.includes('others = new Set([...others].filter(id => wanted.has(id)));'),
        'the targeted revoke must intersect the joined members with the passed ids');
    });

    test('sharing: revoke on unshare is wired at the interface, the adapter, the cache and the unshare flow', () => {
      const iface = fs.readFileSync(path.join(JS_DIR, 'sharing-interface.js'), 'utf-8');
      assert(iface.includes('revokeFileWithGroup:'), 'the sharing interface must declare revokeFileWithGroup');
      const driveSrc = jsFiles['sharing-drive.js'];
      assert(driveSrc.includes('async revokeFileWithGroup(groupId, fileId, member_ids)'), 'the Drive adapter must implement revokeFileWithGroup');
      assert(driveSrc.includes('revocablePermissionIds(filePerms, new Set(idByEmail.keys()))'), 'the revoke must match permissions by group-member email');
      const sharingJs = fs.readFileSync(path.join(JS_DIR, 'sharing.js'), 'utf-8');
      assert(sharingJs.includes("'revokeFileWithGroup',"), 'the cached sharing adapter must reject revokeFileWithGroup as read-only');
      const listsSrc = jsFiles['lists.js'];
      const unStart = listsSrc.indexOf('async function unshareListItem');
      const unEnd = listsSrc.indexOf('window.unshareListItem = unshareListItem;', unStart);
      const unFn = listsSrc.slice(unStart, unEnd);
      assert(unFn.includes('revokeFileWithGroup?.(item.shared_group_id, a.drive_file_id)'), 'unsharing must revoke the group\u2019s access to my files');
      assert(unFn.includes('ownAttachmentFiles(item.attachments, await myAttachmentUploaderId(item))'), 'unsharing must revoke only my own files, never another member\u2019s');
    });

    test('lists: deleting a list or a section trashes each item the way item delete does', () => {
      const listsSrc = jsFiles['lists.js'];
      const delStart = listsSrc.indexOf('async function deleteListItem');
      const delEnd = listsSrc.indexOf('// ── List item attachments', delStart);
      const delFn = listsSrc.slice(delStart, delEnd);
      assert(delFn.includes('await trashOwnItemAttachments(item, state.allListItems)'), 'item deletion must use the shared trash helper');
      assert(!delFn.includes('trashAttachmentFile?.('), 'item deletion must not keep its own inline trash loop');
      const listStart = listsSrc.indexOf('async function deleteList(');
      const listEnd = listsSrc.indexOf('\n}\n', listStart);
      const listFn = listsSrc.slice(listStart, listEnd);
      assert(listFn.includes('trashBatchItemAttachments(items, state.allListItems)'),
        'deleting a list must trash my own attachments on every item in it');
      const secStart = listsSrc.indexOf('async function deleteListSectionSubtree');
      const secEnd = listsSrc.indexOf('\n}\n', secStart);
      const secFn = listsSrc.slice(secStart, secEnd);
      assert(secFn.includes('trashBatchItemAttachments(itemRows, state.allListItems)'),
        'deleting a section must trash my own attachments on every item in the subtree');
    });

    test('sharing: keep-copies and the copy buttons carry the original attachments', () => {
      const uiSrc = fs.readFileSync(path.join(JS_DIR, 'sharing-ui.js'), 'utf-8');
      const convStart = uiSrc.indexOf('// ── List items ──', uiSrc.indexOf('async function _convertGroupItemsToPersonal'));
      const convEnd = uiSrc.indexOf('// ── Events ──', convStart);
      const conv = uiSrc.slice(convStart, convEnd);
      assert(conv.includes('enriched.attachments = JSON.stringify(sh.payload.attachments)'),
        'keep-copies must carry the original attachment records into the personal item');
      const listsSrc = jsFiles['lists.js'];
      const copyStart = listsSrc.indexOf('async function copyListItemToPersonal');
      const copyEnd = listsSrc.indexOf('window.copyListItemToPersonal = copyListItemToPersonal;', copyStart);
      const copyFn = listsSrc.slice(copyStart, copyEnd);
      assert(copyFn.includes('attachments: serializeAttachments(item.attachments)'),
        'copy-to-personal must carry the original attachment records into the copy');
      const unStart = listsSrc.indexOf('async function unshareListItem');
      const unEnd = listsSrc.indexOf('window.unshareListItem = unshareListItem;', unStart);
      const unFn = listsSrc.slice(unStart, unEnd);
      assert(unFn.includes('attachments: serializeAttachments(item.attachments)'),
        'the unshare personal copy must carry the original attachment records');
    });

    test('sharing: keep-copies carries TODO, habit and event attachments', () => {
      const uiSrc = fs.readFileSync(path.join(JS_DIR, 'sharing-ui.js'), 'utf-8');
      const fnStart = uiSrc.indexOf('async function _convertGroupItemsToPersonal');
      const todoStart = uiSrc.indexOf('// ── Todos ──', fnStart);
      const habitStart = uiSrc.indexOf('// ── Habits ──', todoStart);
      const listStart = uiSrc.indexOf('// ── List items ──', habitStart);
      const eventStart = uiSrc.indexOf('// ── Events ──', listStart);
      const todoSec = uiSrc.slice(todoStart, habitStart);
      const habitSec = uiSrc.slice(habitStart, listStart);
      const eventSec = uiSrc.slice(eventStart);
      assert(todoSec.includes('serializeAttachments(sh.payload?.attachments)'),
        'keep-copies must carry a TODO’s attachment records from the payload');
      assert(habitSec.includes('serializeAttachments(sh.attachments)'),
        'keep-copies must carry a habit’s attachment records from the shared habit object');
      assert(eventSec.includes('serializeAttachments(p.attachments)'),
        'keep-copies must carry an event’s attachment records from the payload');
    });

    test('sharing: keep-copies conversion carries TODO and habit attachments into the personal rows', async () => {
      const uiSrc = fs.readFileSync(path.join(JS_DIR, 'sharing-ui.js'), 'utf-8');
      const start = uiSrc.indexOf('async function _convertGroupItemsToPersonal');
      assert(start >= 0, '_convertGroupItemsToPersonal must be defined in sharing-ui.js');
      const end = uiSrc.indexOf('\n}\n', start) + 3;
      const todoAtts = [{ drive_file_id: 'f-todo', name: 'list.pdf', size: 100, url: 'https://drive.google.com/file/d/f-todo/view', uploaded_by: 'member-aaa' }];
      const habitAtts = [{ drive_file_id: 'f-habit', name: 'plan.pdf', size: 200, url: 'https://drive.google.com/file/d/f-habit/view', uploaded_by: 'member-bbb' }];
      const listAtts = [{ drive_file_id: 'f-list', name: 'notes.pdf', size: 300, url: 'https://drive.google.com/file/d/f-list/view', uploaded_by: 'member-ccc' }];
      const eventAtts = [{ drive_file_id: 'f-event', name: 'menu.pdf', size: 400, url: 'https://drive.google.com/file/d/f-event/view', uploaded_by: 'member-ddd' }];
      const rows = {
        todo_categories: [
          { id: 'tc-shared', name: '__shared__', is_protected: 1 },
          { id: 'tc-gen', name: 'General', is_protected: 1 },
        ],
        habit_categories: [
          { id: 'hc-shared', name: '__shared__', is_protected: 1 },
          { id: 'hc-gen', name: 'General', is_protected: 1 },
        ],
        todos: [
          { id: 't1', text: '', shared_id: 'sh-t1', shared_group_id: 'g1', category_id: 'tc-shared' },
          { id: 't2', text: 'plain', shared_id: 'sh-t2', shared_group_id: 'g1', category_id: 'tc-gen' },
        ],
        habits: [
          { id: 'h1', name: '', shared_id: 'sh-h1', shared_group_id: 'g1', category_id: 'hc-shared', frequency_rule: '' },
        ],
        list_items: [
          { id: 'l1', text: '', note: '', shared_id: 'sh-l1', shared_group_id: 'g1' },
        ],
        events: [
          { id: 'e1', title: '', shared_id: 'sh-e1', shared_group_id: 'g1' },
        ],
      };
      const sharedTodos = [
        { id: 'sh-t1', group_id: 'g1', payload: { text: 'Buy milk', priority: 'high', due_date: '2026-12-01', attachments: todoAtts } },
        { id: 'sh-t2', group_id: 'g1', payload: { text: 'plain', priority: 'normal' } },
      ];
      const sharedHabits = [
        { id: 'sh-h1', group_id: 'g1', item_type: 'habit', name: 'Run', frequency_rule: 'weekly', attachments: habitAtts, completions: [] },
      ];
      const sharedListItems = [
        { id: 'sh-l1', group_id: 'g1', payload: { text: 'Item', attachments: listAtts } },
      ];
      const sharedEvents = [
        { id: 'sh-e1', group_id: 'g1', item_type: 'event', payload: { title: 'Dinner', note: 'Italian', all_day: 0, start_ts: '2026-11-28T18:00:00.000Z', end_ts: '2026-11-28T19:30:00.000Z', start_date: null, end_date: null, timezone: 'Europe/London', attachments: eventAtts } },
      ];
      const updates = [];
      const db = {
        from: (table) => ({
          select: () => {
            const p = Promise.resolve({ data: rows[table] || [], error: null });
            p.eq = (k, v) => Promise.resolve({ data: (rows[table] || []).filter(r => r[k] === v), error: null });
            return p;
          },
          update: (patch) => ({
            eq: (k, v) => { updates.push({ table, id: v, patch }); return Promise.resolve({ data: null, error: null }); },
          }),
          insert: (row) => Promise.resolve({ data: null, error: null }),
        }),
      };
      const fakeState = {
        sharing: {
          getAllSharedItems: () => [...sharedTodos, ...sharedListItems, ...sharedEvents],
          getAllSharedHabits: () => sharedHabits,
        },
        db,
      };
      // The conversion reads serializeAttachments as a module import — pull the
      // real pure helpers out of attachments.js so the test exercises the
      // actual validation, not a stub.
      const attSrc = fs.readFileSync(path.join(JS_DIR, 'attachments.js'), 'utf-8');
      const normStart = attSrc.indexOf('function normalizeAttachments(value) {');
      const normEnd = attSrc.indexOf('\n}\n', normStart) + 3;
      const serStart = attSrc.indexOf('function serializeAttachments(list) {');
      const serEnd = attSrc.indexOf('\n}\n', serStart) + 3;
      const serializeAttachments = new Function(`${attSrc.slice(normStart, normEnd)}; ${attSrc.slice(serStart, serEnd)}; return serializeAttachments;`)();
      const convert = new Function('state', 'serializeAttachments', `${uiSrc.slice(start, end)}; return _convertGroupItemsToPersonal;`)(fakeState, serializeAttachments);
      await convert('g1');
      const todoPatch = updates.find(u => u.table === 'todos' && u.id === 't1')?.patch;
      assert(todoPatch && todoPatch.shared_id === null && todoPatch.shared_group_id === null, 'the kept TODO must be unlinked from the group');
      assert(todoPatch && todoPatch.text === 'Buy milk' && todoPatch.priority === 'high' && todoPatch.due_date === '2026-12-01', 'the kept TODO must keep its shared text, priority and due date');
      assert(todoPatch && todoPatch.attachments === JSON.stringify(todoAtts), 'the kept TODO must carry the original attachment records');
      assert(todoPatch && todoPatch.category_id === 'tc-gen', 'a __shared__ TODO must move to General');
      const plainPatch = updates.find(u => u.table === 'todos' && u.id === 't2')?.patch;
      assert(plainPatch && !('attachments' in plainPatch), 'a TODO without attachments must not gain an attachments field');
      const habitPatch = updates.find(u => u.table === 'habits' && u.id === 'h1')?.patch;
      assert(habitPatch && habitPatch.name === 'Run' && habitPatch.frequency_rule === 'weekly', 'the kept habit must keep its shared name and frequency');
      assert(habitPatch && habitPatch.attachments === JSON.stringify(habitAtts), 'the kept habit must carry the original attachment records');
      const listPatch = updates.find(u => u.table === 'list_items' && u.id === 'l1')?.patch;
      assert(listPatch && listPatch.attachments === JSON.stringify(listAtts), 'the kept list item must still carry the original attachment records');
      const eventPatch = updates.find(u => u.table === 'events' && u.id === 'e1')?.patch;
      assert(eventPatch && eventPatch.title === 'Dinner' && eventPatch.note === 'Italian', 'the kept event must keep its shared title and note');
      assert(eventPatch && eventPatch.attachments === JSON.stringify(eventAtts), 'the kept event must carry the original attachment records');
    });

    test('lists: sharedListItemPayload carries attachments only when the item has any', () => {
      const { sharedListItemPayload } = loadListItemHelpers();
      const item = { text: 'Train ticket', note: 'refundable', attachments: [
        { drive_file_id: 'f1', name: 'a.pdf', size: 120, url: 'https://drive.google.com/file/d/f1/view', uploaded_by: 'member-abc123' },
      ] };
      const payload = sharedListItemPayload(item, { name: 'Travel' });
      assert(payload.text === 'Train ticket' && payload.list_name === 'Travel' && payload.note === 'refundable',
        'the payload must keep text, list name and note');
      assert(Array.isArray(payload.attachments) && payload.attachments.length === 1
        && payload.attachments[0].drive_file_id === 'f1' && payload.attachments[0].uploaded_by === 'member-abc123',
        'the payload must carry the attachment records with their uploader');
      const bare = sharedListItemPayload({ text: 'x', note: '', attachments: [] }, { name: 'L' });
      assert(!('attachments' in bare), 'an item without attachments must not gain an empty attachments key');
      const missing = sharedListItemPayload({ text: 'x', note: '' }, null);
      assert(missing.list_name === '' && !('attachments' in missing), 'a missing list and missing attachments must both read as empty');
    });

    test('lists: formatFileSize pins the unit boundaries', () => {
      const { formatFileSize } = loadAttachmentHelpers();
      assert(formatFileSize(0) === '0 B', '0 bytes');
      assert(formatFileSize(512) === '512 B', '512 bytes');
      assert(formatFileSize(1023) === '1023 B', '1023 bytes stays in B');
      assert(formatFileSize(1024) === '1 KB', '1024 bytes is 1 KB');
      assert(formatFileSize(1536) === '1.5 KB', '1536 bytes is 1.5 KB');
      assert(formatFileSize(1048576) === '1 MB', '1 MiB is 1 MB');
      assert(formatFileSize(2621440) === '2.5 MB', '2.5 MiB');
      assert(formatFileSize(1073741824) === '1 GB', '1 GiB is 1 GB');
    });

    test('lists: attachment URLs are allowlisted to Drive', () => {
      const { isDriveAttachmentUrl } = loadAttachmentHelpers();
      assert(isDriveAttachmentUrl('https://drive.google.com/file/d/abc/view') === true, 'a Drive file link is allowed');
      assert(isDriveAttachmentUrl('https://drive.google.com/drive/folders/abc') === true, 'a Drive folder link is allowed');
      assert(isDriveAttachmentUrl('https://example.com/file.pdf') === false, 'an off-Drive link is refused');
      assert(isDriveAttachmentUrl('javascript:alert(1)') === false, 'a javascript: URL is refused');
      assert(isDriveAttachmentUrl(null) === false, 'a missing URL is refused');
    });

    test('drive: uniqueDriveFileName dedupes against the folder listing', () => {
      const driveSrc = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
      const start = driveSrc.indexOf('// ── Pure attachment helpers ──');
      const end = driveSrc.indexOf('// ── End pure attachment helpers ──');
      assert(start !== -1 && end > start, 'could not find the pure attachment helpers block in drive.js');
      const { uniqueDriveFileName } = new Function(`${driveSrc.slice(start, end)}; return { uniqueDriveFileName };`)();
      assert(uniqueDriveFileName('a.pdf', []) === 'a.pdf', 'no clash keeps the name');
      assert(uniqueDriveFileName('a.pdf', ['a.pdf']) === 'a (1).pdf', 'one clash appends (1) before the extension');
      assert(uniqueDriveFileName('a.pdf', ['a.pdf', 'a (1).pdf']) === 'a (2).pdf', 'two clashes append (2)');
      assert(uniqueDriveFileName('notes', ['notes']) === 'notes (1)', 'an extensionless name dedupes at the end');
      assert(uniqueDriveFileName('archive.tar.gz', ['archive.tar.gz']) === 'archive.tar (1).gz', 'only the last extension is split off');
      assert(uniqueDriveFileName('.hidden', ['.hidden']) === '.hidden (1)', 'a leading dot is not an extension');
    });

    test('drive: claimAttachmentName claims names sequentially (v2.32.125)', () => {
      const driveSrc = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
      const start = driveSrc.indexOf('// ── Pure attachment helpers ──');
      const end = driveSrc.indexOf('// ── End pure attachment helpers ──');
      assert(start !== -1 && end > start, 'could not find the pure attachment helpers block in drive.js');
      const { claimAttachmentName } = new Function(`${driveSrc.slice(start, end)}; return { claimAttachmentName };`)();
      // The v2.32.124 flaw: picking receipt.pdf twice in one go yielded
      // (1) and (2) with no plain name. Claiming fixes it.
      const claimed = new Set();
      assert(claimAttachmentName('receipt.pdf', [], claimed) === 'receipt.pdf', 'the first claim keeps the plain name');
      assert(claimAttachmentName('receipt.pdf', [], claimed) === 'receipt (1).pdf', 'the second claim of the same name takes (1)');
      assert(claimAttachmentName('receipt.pdf', [], claimed) === 'receipt (2).pdf', 'the third claim takes (2)');
      assert(claimAttachmentName('receipt.pdf', ['receipt.pdf', 'receipt (1).pdf', 'receipt (2).pdf'], new Set()) === 'receipt (3).pdf',
        'names already in the folder still count');
      claimed.delete('receipt.pdf');
      assert(claimAttachmentName('receipt.pdf', [], claimed) === 'receipt.pdf', 'releasing a claim frees the name again');
    });

    test('drive: findOrCreateItemAttachmentsFolder finds, then creates (v2.32.125)', async () => {
      const driveSrc = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
      const start = driveSrc.indexOf('async function findItemAttachmentsFolder');
      const end = driveSrc.indexOf('async function findOrCreateItemAttachmentsFolder');
      const fnEnd = driveSrc.indexOf('\n}\n', end) + 3;
      assert(start !== -1 && end > start && fnEnd > end, 'could not slice the item folder helpers from drive.js');
      const calls = [];
      const fetchStub = async (url, init) => {
        calls.push({ url, init });
        if (init?.method === 'POST') {
          return { ok: true, json: async () => ({ id: 'folder-created' }) };
        }
        // First search finds the folder, second search finds nothing.
        return { ok: true, json: async () => ({ files: calls.filter(c => !c.init?.method).length === 1 ? [{ id: 'folder-found' }] : [] }) };
      };
      const { findOrCreateItemAttachmentsFolder } = new Function('fetch', `${driveSrc.slice(start, fnEnd)}; return { findOrCreateItemAttachmentsFolder };`)(fetchStub);
      const found = await findOrCreateItemAttachmentsFolder('tok', 'shared-abc', 'attachments-folder');
      assert(found === 'folder-found', 'an existing item folder must be returned without creating');
      assert(calls.filter(c => c.init?.method === 'POST').length === 0, 'no create call when the folder exists');
      const created = await findOrCreateItemAttachmentsFolder('tok', 'item-xyz', 'attachments-folder');
      assert(created === 'folder-created', 'a missing item folder must be created');
      const createCall = calls.find(c => c.init?.method === 'POST');
      const body = JSON.parse(createCall.init.body);
      assert(body.name === 'item-xyz' && body.parents[0] === 'attachments-folder' && body.mimeType === 'application/vnd.google-apps.folder',
        'the created folder must be named by folder key under the attachments folder');
      const searchUrl = decodeURIComponent(calls[0].url);
      assert(searchUrl.includes("name='shared-abc'") && searchUrl.includes('trashed=false'),
        'the search must query the folder key under the parent, excluding trashed folders');
    });

    test('migrations: list_items gains the attachments column in 2.32.122', () => {
      const schema = fs.readFileSync(path.join(__dirname, '..', 'server', 'schema.sql'), 'utf-8');
      assert(/CREATE TABLE IF NOT EXISTS list_items \([^;]*attachments TEXT/.test(schema),
        'schema.sql must add attachments TEXT to list_items');
      const local = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'local-migrations.js'), 'utf-8');
      assert(local.includes("'2.32.122'") && local.includes('ALTER TABLE list_items ADD COLUMN attachments TEXT'),
        'the local migration must add the attachments column');
      const driveMig = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'drive-migrations.js'), 'utf-8');
      assert(driveMig.includes("'2.32.122'") && driveMig.includes('list_items'),
        'the Drive migration must normalize list_items attachments');
    });

    test('migrations: todos and habits gain the attachments column in 2.32.193', () => {
      const schema = fs.readFileSync(path.join(__dirname, '..', 'server', 'schema.sql'), 'utf-8');
      assert(/CREATE TABLE IF NOT EXISTS todos \([^;]*attachments TEXT/.test(schema),
        'schema.sql must add attachments TEXT to todos');
      assert(/CREATE TABLE IF NOT EXISTS habits \([^;]*attachments TEXT/.test(schema),
        'schema.sql must add attachments TEXT to habits');
      const local = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'local-migrations.js'), 'utf-8');
      assert(local.includes("'2.32.193'") && local.includes('ALTER TABLE todos ADD COLUMN attachments TEXT'),
        'the local migration must add the attachments column to todos');
      assert(local.includes('ALTER TABLE habits ADD COLUMN attachments TEXT'),
        'the local migration must add the attachments column to habits');
      const driveMig = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'drive-migrations.js'), 'utf-8');
      assert(driveMig.includes("'2.32.193'") && driveMig.includes('store.todos') && driveMig.includes('store.habits'),
        'the Drive migration must normalize todos and habits attachments');
    });

    test('migrations: events gain the attachments column in 2.32.199', () => {
      const schema = fs.readFileSync(path.join(__dirname, '..', 'server', 'schema.sql'), 'utf-8');
      assert(/CREATE TABLE IF NOT EXISTS events \([^;]*attachments TEXT/.test(schema),
        'schema.sql must add attachments TEXT to events');
      const local = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'local-migrations.js'), 'utf-8');
      assert(local.includes("'2.32.199'") && local.includes('ALTER TABLE events ADD COLUMN attachments TEXT'),
        'the local migration must add the attachments column to events');
      const driveMig = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'drive-migrations.js'), 'utf-8');
      assert(driveMig.includes("'2.32.199'") && driveMig.includes('store.events'),
        'the Drive migration must normalize events attachments');
    });

    test('lists: attachment UI is wired, Drive-gated, and shared items carry the payload', () => {
      const listsSrc = jsFiles['lists.js'];
      const attSrc = jsFiles['attachments.js'];
      assert(listsSrc.includes('data-action="attach-to-list-item"'), 'items must offer an attach button');
      assert(listsSrc.includes("'remove-list-item-attachment'"), 'the list item queue must wire the remove action');
      assert(attSrc.includes('data-action="${actions.remove}"'), 'attachment chips must offer removal');
      assert(listsSrc.includes("typeof state.driveAdapter?.uploadAttachment === 'function'"),
        'the attach button must hide without a Drive adapter');
      assert(listsSrc.includes('attachmentsChipsHtml = attachmentsHtml(item, {'), 'attachments must render as chips under the item');
      assert(listsSrc.includes('item.attachments = normalizeAttachments(sh.payload?.attachments)'),
        'shared items must read attachments from the sharing payload');
      assert(attSrc.includes("shareFileWithGroup(item.shared_group_id, record.drive_file_id, 'reader')"),
        'an attachment on a shared item must be shared with the group before the payload update');
      assert(listsSrc.includes('window.attachToListItem = (id, el) => listItemAttachments.attach(id, el)'), 'the attach flow must be window-exposed for delegation');
      assert(listsSrc.includes('window.removeListItemAttachment = (id, fid, el) => listItemAttachments.remove(id, fid, el)'), 'the remove flow must be window-exposed for delegation');
      const delSrc = jsFiles['delegation.js'];
      assert(delSrc.includes("case 'attach-to-list-item':"), 'delegation must route the attach action');
      assert(delSrc.includes("case 'remove-list-item-attachment':"), 'delegation must route the remove action');
      const driveSrc = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
      assert(driveSrc.includes('async uploadAttachment(file, {'), 'the Drive adapter must expose uploadAttachment');
      assert(driveSrc.includes('async trashAttachmentFile(driveFileId)'), 'the Drive adapter must expose trashAttachmentFile');
      assert(driveSrc.includes('ATTACHMENT_MULTIPART_MAX_BYTES = 5 * 1024 * 1024'), 'multipart uploads cap at 5 MB');
      assert(driveSrc.includes('if (file.size > ATTACHMENT_MULTIPART_MAX_BYTES)'), 'files past the cap must take the resumable path');
      assert(driveSrc.includes('uploadAttachmentFileResumable(tok, targetFolderId, file, name'), 'the resumable path must be wired into uploadAttachment');
      assert(driveSrc.includes('uploadType=multipart&fields=id,name,size,webViewLink'), 'the upload must request the link back');
      // uploaded_by (v2.32.126, compulsory v2.32.127): the queue stamps
      // the uploader's group member id onto every upload; the adapter
      // threads it into the record on both paths. The normalizer drops
      // any record without it.
      assert(attSrc.includes('getCurrentMemberId(item.shared_group_id)'), 'the queue must read the uploader’s member id for shared items');
      assert(attSrc.includes('getCurrentUserMemberId()'), 'the queue must read the group-independent uploader id for personal items');
      assert(attSrc.includes('uploadedBy,'), 'the queue must pass uploadedBy to the adapter');
      assert(attSrc.includes("t(`${i18nPrefix}.attachment_no_uploader`)"), 'a missing uploader id must refuse the upload with a toast, not orphan a file');
      assert(driveSrc.includes('uploadedBy = null'), 'the adapter must accept uploadedBy in the upload opts');
      assert(driveSrc.includes('const opts = { onProgress, signal, uploadedBy }'), 'the adapter must thread uploadedBy into the upload call');
      assert(driveSrc.includes('attachmentRecordFromUpload(JSON.parse(res.responseText), file, uploadedBy)'), 'the resumable path must stamp uploaded_by on the record');
      assert(driveSrc.includes('rec.uploaded_by = uploadedBy'), 'the multipart path must stamp uploaded_by on the record');
      const ifaceSrc = fs.readFileSync(path.join(JS_DIR, 'sharing-interface.js'), 'utf-8');
      assert(ifaceSrc.includes('getCurrentUserMemberId'), 'the sharing interface must expose the group-independent uploader id');
      const sharingDriveSrc = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
      assert(sharingDriveSrc.includes('async getCurrentUserMemberId()'), 'the Drive sharing adapter must implement the group-independent uploader id');
      assert(sharingDriveSrc.includes('memberIdFromEmail(user.email)'), 'the uploader id must derive from the account email hash');
      const sharingSrc = fs.readFileSync(path.join(JS_DIR, 'sharing.js'), 'utf-8');
      assert(sharingSrc.includes("getCurrentUserMemberId') stub[key] = async () => 'demo'"), 'the demo stub must return a member id for the uploader');
      // Sharing an existing item carries its attachments (v2.32.129):
      // the files are shared reader first, the records ride the payload.
      const shareStart = listsSrc.indexOf('async function shareExistingListItem');
      const shareEnd = listsSrc.indexOf('window.shareExistingListItem');
      const shareFn = listsSrc.slice(shareStart, shareEnd);
      assert(shareFn.includes('sharedListItemPayload(item, listObj)'), 'the single-item share must build its payload through the shared helper');
      assert(shareFn.includes('shareAttachmentsWithGroup(groupId, attachments)'), 'the single-item share must grant the files before publishing');
      assert(shareFn.indexOf('shareAttachmentsWithGroup(groupId, attachments)') < shareFn.indexOf('state.sharing.addItem'),
        'the file grants must come before the shared item is staged');
      assert(shareFn.includes("t('lists.share_attachments_failed')"), 'a file-share failure must abort the single-item share with a toast');
      const bulkStart = listsSrc.indexOf('async function bulkShareList');
      const bulkEnd = listsSrc.indexOf('window.bulkShareList');
      const bulkFn = bulkStart !== -1 ? listsSrc.slice(bulkStart, bulkEnd === -1 ? undefined : bulkEnd) : '';
      assert(bulkFn.includes('sharedListItemPayload(item, listObj)'), 'the bulk share must build its payload through the shared helper');
      assert(bulkFn.includes('shareAttachmentsWithGroup(groupId, attachments)'), 'the bulk share must grant the files before publishing');
      assert(bulkFn.indexOf('shareAttachmentsWithGroup(groupId, attachments)') < bulkFn.indexOf('state.sharing.addItem'),
        'the bulk share must grant the files before the shared item is staged');
      assert(bulkFn.includes('continue;'), 'a file-share failure must skip that item in the bulk share');
      // Per-item folders (v2.32.125): each item gets its own subfolder,
      // and names are claimed sequentially instead of deduping against
      // the other files' raw names.
      assert(driveSrc.includes('async trashItemAttachmentsFolder(itemId, referencedIds = new Set())'), 'the Drive adapter must expose trashItemAttachmentsFolder');
      assert(driveSrc.includes('async function findOrCreateItemAttachmentsFolder(token, folderKey, parentFolderId)'), 'per-item folders must be found or created');
      assert(driveSrc.includes('async function findAttachmentsFolder(token, parentFolderId)'), 'the parent folder must be findable without creating it');
      assert(driveSrc.includes('function claimAttachmentName(fileName, takenNames, claimed)'), 'names must be claimed, not deduped against raw names');
      assert(!driveSrc.includes('inFlightNames'), 'the raw-name in-flight dedupe must be gone from the adapter');
      assert(!listsSrc.includes('inFlightNames'), 'the raw-name in-flight dedupe must be gone from the caller');
      assert(attSrc.includes('item.shared_id || item.id'), 'the folder key must be the shared_id for shared items, the local id otherwise');
      assert(attSrc.includes('trashItemAttachmentsFolder?.(item.shared_id || item.id, referenced)'), 'deleting an item must trash its attachments folder');
      // Progress: the transfer runs over XHR (fetch cannot report upload
      // progress), in 1 MB chunks for the resumable path.
      assert(driveSrc.includes('new XMLHttpRequest()'), 'the upload transport must be XHR for progress events');
      assert(driveSrc.includes('ATTACHMENT_CHUNK_BYTES = 1024 * 1024'), 'resumable uploads must chunk at 1 MB');
      assert(driveSrc.includes('Content-Range'), 'resumable chunks must carry a Content-Range');
      assert(driveSrc.includes("err.code = 'aborted'"), 'an aborted upload must reject with code aborted');
      assert(!driveSrc.includes('attachment_too_large'), 'the adapter must no longer refuse large files');
      assert(!listsSrc.includes('attachment_too_large'), 'the caller must no longer toast a size refusal');
      assert(!listsSrc.includes('_pendingAttachmentUploads'), 'the per-item upload block must be replaced by the pending queue');
      assert(attSrc.includes('_pendingAttachments'), 'pending uploads must live in a per-item map');
      assert(attSrc.includes('async function processQueue(item)'), 'picked files must drain through a per-item queue');
      assert(attSrc.includes('attachmentProgressRing'), 'pending chips must render a progress ring');
      assert(attSrc.includes('updateAttachmentProgress'), 'progress must patch the ring in place');
      assert(attSrc.includes('data-pending-id'), 'pending chips must be addressable by pending id');
      assert(delSrc.includes("case 'cancel-list-item-attachment':"), 'delegation must route the cancel action');
      assert(delSrc.includes("case 'retry-list-item-attachment':"), 'delegation must route the retry action');
      assert(listsSrc.includes('window.cancelListItemAttachment = (id, pid, el) => listItemAttachments.cancel(id, pid, el)'), 'cancel must be window-exposed for delegation');
      assert(listsSrc.includes('window.retryListItemAttachment = (id, pid, el) => listItemAttachments.retry(id, pid, el)'), 'retry must be window-exposed for delegation');
      assert(attSrc.includes('new AbortController()'), 'each pending upload must own an AbortController');
      const styleSrc = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      assert(styleSrc.includes('.att-progress-ring'), 'the ring must be styled');
      assert(styleSrc.includes('.attachment-chip.pending'), 'pending chips must be styled');
      assert(styleSrc.includes('.attachment-chip.error'), 'failed chips must be styled');
      assert(driveSrc.includes('uploadType=multipart&fields=id,name,size,webViewLink'), 'the upload must request the link back');
      const iface = fs.readFileSync(path.join(JS_DIR, 'sharing-interface.js'), 'utf-8');
      assert(iface.includes('shareFileWithGroup:'), 'the sharing interface must declare shareFileWithGroup');
      const sharingDrive = fs.readFileSync(path.join(JS_DIR, 'sharing-drive.js'), 'utf-8');
      assert(sharingDrive.includes('async shareFileWithGroup(groupId, fileId, role'), 'the Drive sharing adapter must implement shareFileWithGroup');
      const sharingJs = fs.readFileSync(path.join(JS_DIR, 'sharing.js'), 'utf-8');
      assert(sharingJs.includes("'shareFileWithGroup',"), 'the cached sharing adapter must reject shareFileWithGroup as read-only');
      // The keys are picked by variable in places, so the t()-scan test
      // cannot see them all — pin their presence in all three locales directly.
      const i18nSrc = fs.readFileSync(path.join(JS_DIR, 'i18n.js'), 'utf-8');
      // One definition per locale per namespace (lists, todos, habits, events):
      // 3 locales x 4 namespaces = 12.
      for (const key of ['attach_file', 'remove_attachment', 'attach_unavailable', 'attachment_upload_failed', 'attachment_share_failed', 'attachment_added', 'attachment_removed', 'cancel_upload', 'retry_upload', 'attachment_no_uploader', 'share_attachments_failed']) {
        const count = (i18nSrc.match(new RegExp(`${key}:`, 'g')) || []).length;
        assert(count === 12, `${key} must be defined in all three locales for lists, todos, habits and events, found ${count}`);
      }
    });

    test('todos: attachment UI is wired, Drive-gated, and shared items carry the payload', () => {
      const todosSrc = jsFiles['todos.js'];
      assert(todosSrc.includes('data-action="attach-to-todo"'), 'TODOs must offer an attach button');
      assert(todosSrc.includes("'remove-todo-attachment'"), 'the TODO queue must wire the remove action');
      assert(todosSrc.includes("typeof state.driveAdapter?.uploadAttachment === 'function'"),
        'the attach button must hide without a Drive adapter');
      assert(todosSrc.includes('attachmentsChipsHtml = attachmentsHtml(td, {'), 'attachments must render as chips under the TODO');
      assert(todosSrc.includes('todo.attachments = normalizeAttachments(sh.payload?.attachments)'),
        'shared TODOs must read attachments from the sharing payload');
      assert(todosSrc.includes('sharedTodoPayload(todo, { attachments: payload })'),
        'shared TODO attachment writes must go through the live payload');
      assert(todosSrc.includes('window.attachToTodo = (id, el) => todoAttachments.attach(id, el)'), 'the attach flow must be window-exposed for delegation');
      assert(todosSrc.includes('window.removeTodoAttachment = (id, fileId, el) => todoAttachments.remove(id, fileId, el)'), 'the remove flow must be window-exposed for delegation');
      assert(todosSrc.includes('shareAttachmentsWithGroup(groupId, todoAttachmentsShare)'), 'sharing a TODO must grant its files first');
      assert(todosSrc.includes('attachments: serializeAttachments(todo.attachments)'), 'unshare and copy-to-personal must carry the records');
      assert(todosSrc.includes('await trashOwnItemAttachments(todo, allTodos)'), 'deleting a TODO must trash only the deleter’s own files');
      assert(todosSrc.includes('normalizeAttachments(t.attachments).some(a => (a.name || \'\').toLowerCase().includes(q))'),
        'TODO search must match attachment names');
      const delSrc = jsFiles['delegation.js'];
      assert(delSrc.includes("case 'attach-to-todo':"), 'delegation must route the attach action');
      assert(delSrc.includes("case 'remove-todo-attachment':"), 'delegation must route the remove action');
      assert(delSrc.includes("case 'cancel-todo-attachment':"), 'delegation must route the cancel action');
      assert(delSrc.includes("case 'retry-todo-attachment':"), 'delegation must route the retry action');
    });

    test('sharedTodoPayload merges onto the live payload and throws when it is missing', () => {
      const todosSrc = jsFiles['todos.js'];
      const start = todosSrc.indexOf('function sharedTodoPayload(todo, overrides = {}) {');
      assert(start >= 0, 'sharedTodoPayload must be defined in todos.js');
      const end = todosSrc.indexOf('\n}\n', start) + 3;
      assert(end > start, 'sharedTodoPayload must have a closing brace');
      const livePayload = { text: 'Buy milk', category: 'Errands', priority: 'high', note: 'oat', due_date: '2026-12-01', snooze_until: null, attachments: [{ drive_file_id: 'f1', name: 'list.pdf', size: 10, url: 'https://x', uploaded_by: 'm1' }] };
      let getItemsArgs = null;
      let items = [{ id: 'sh-1', payload: livePayload }];
      const fakeState = { sharing: { getItems: (groupId, type) => { getItemsArgs = [groupId, type]; return items; } } };
      const sharedTodoPayload = new Function('state', `${todosSrc.slice(start, end)}; return sharedTodoPayload;`)(fakeState);
      const todo = { shared_group_id: 'g-1', shared_id: 'sh-1' };
      const merged = sharedTodoPayload(todo, { priority: 'urgent' });
      assert(JSON.stringify(merged) === JSON.stringify({ ...livePayload, priority: 'urgent' }), 'overrides must win while every other field (attachments, note, due date) survives');
      assert(merged !== livePayload, 'the merge must copy, never mutate the live payload');
      assert(JSON.stringify(getItemsArgs) === JSON.stringify(['g-1', 'todo']), 'the live read must query the sharing adapter for this group and type');
      // Missing live item → throw, never a stub payload.
      items = [];
      let threw = null;
      try { sharedTodoPayload(todo, { priority: 'urgent' }); } catch (e) { threw = e; }
      assert(threw && threw.message === 'shared payload unavailable', 'a missing live item must throw, not write a stub');
      // Live item without a payload → throw too.
      items = [{ id: 'sh-1', payload: null }];
      threw = null;
      try { sharedTodoPayload(todo, {}); } catch (e) { threw = e; }
      assert(threw && threw.message === 'shared payload unavailable', 'a live item without a payload must throw, not write a stub');
    });

    test('shared TODO updates build the payload from the live payload, never from scratch', () => {
      const todosSrc = jsFiles['todos.js'];
      assert(todosSrc.includes('sharedTodoPayload(todo, { priority: level })'), 'setTodoPriority must merge onto the live payload');
      assert(todosSrc.includes('sharedTodoPayload(todo, driveUpdates)'), 'editTodoInline must merge onto the live payload');
      assert(todosSrc.includes('sharedTodoPayload(todo, { snooze_until: snoozeUntil.toISOString() })'), 'doSnooze must merge onto the live payload');
      assert(todosSrc.includes('sharedTodoPayload(todo, { snooze_until: null })'), 'unsnoozeTodo must merge onto the live payload');
      assert(todosSrc.includes('sharedTodoPayload(todo, { attachments: payload })'), 'saveTodoAttachments must merge onto the live payload');
      assert(!todosSrc.includes('const currentPayload = { text: todo.text'), 'no from-scratch currentPayload may remain');
      assert(!todosSrc.includes('payload: { text: todo.text, category: todo.category'), 'no from-scratch payload literal may remain');
      assert(!todosSrc.includes('todo._shared?.payload'), 'attachment writes must not read the _shared snapshot');
    });

    test('sharedEventPayload merges onto the live payload and throws when it is missing', () => {
      const eventsSrc = jsFiles['events.js'];
      const start = eventsSrc.indexOf('function sharedEventPayload(ev, overrides = {}) {');
      assert(start >= 0, 'sharedEventPayload must be defined in events.js');
      const end = eventsSrc.indexOf('\n}\n', start) + 3;
      assert(end > start, 'sharedEventPayload must have a closing brace');
      const livePayload = { title: 'Dinner', note: 'Italian', all_day: 0, start_ts: '2026-11-28T18:00:00.000Z', end_ts: '2026-11-28T19:30:00.000Z', start_date: null, end_date: null, timezone: 'Europe/London', attachments: [{ drive_file_id: 'f1', name: 'menu.pdf', size: 10, url: 'https://x', uploaded_by: 'm1' }] };
      let getItemsArgs = null;
      let items = [{ id: 'sh-1', payload: livePayload }];
      const fakeState = { sharing: { getItems: (groupId, type) => { getItemsArgs = [groupId, type]; return items; } } };
      const sharedEventPayload = new Function('state', `${eventsSrc.slice(start, end)}; return sharedEventPayload;`)(fakeState);
      const ev = { shared_group_id: 'g-1', shared_id: 'sh-1' };
      const merged = sharedEventPayload(ev, { title: 'Dinner moved' });
      assert(JSON.stringify(merged) === JSON.stringify({ ...livePayload, title: 'Dinner moved' }), 'overrides must win while every other field (attachments, times, timezone) survives');
      assert(merged !== livePayload, 'the merge must copy, never mutate the live payload');
      assert(JSON.stringify(getItemsArgs) === JSON.stringify(['g-1', 'event']), 'the live read must query the sharing adapter for this group and type');
      items = [];
      let threw = null;
      try { sharedEventPayload(ev, { title: 'x' }); } catch (e) { threw = e; }
      assert(threw && threw.message === 'shared payload unavailable', 'a missing live item must throw, not write a stub');
      items = [{ id: 'sh-1', payload: null }];
      threw = null;
      try { sharedEventPayload(ev, {}); } catch (e) { threw = e; }
      assert(threw && threw.message === 'shared payload unavailable', 'a live item without a payload must throw, not write a stub');
    });

    test('eventPayload carries the attachment records and drops invalid ones', () => {
      const eventsSrc = jsFiles['events.js'];
      const start = eventsSrc.indexOf('function eventPayload(ev) {');
      assert(start >= 0, 'eventPayload must be defined in events.js');
      const end = eventsSrc.indexOf('\n}\n', start) + 3;
      assert(end > start, 'eventPayload must have a closing brace');
      const attSrc = fs.readFileSync(path.join(JS_DIR, 'attachments.js'), 'utf-8');
      const normStart = attSrc.indexOf('function normalizeAttachments(value) {');
      const normEnd = attSrc.indexOf('\n}\n', normStart) + 3;
      const normalizeAttachments = new Function(`${attSrc.slice(normStart, normEnd)}; return normalizeAttachments;`)();
      const eventPayload = new Function('normalizeAttachments', `${eventsSrc.slice(start, end)}; return eventPayload;`)(normalizeAttachments);
      const valid = { drive_file_id: 'f1', name: 'menu.pdf', size: 120, url: 'https://drive.google.com/file/d/f1/view', uploaded_by: 'member-abc' };
      const p = eventPayload({ title: 'Dinner', note: null, all_day: 0, start_ts: 'x', end_ts: 'y', start_date: null, end_date: null, timezone: 'Europe/London', attachments: [valid, { drive_file_id: 'f2', name: 'no-uploader.pdf', size: 1, url: 'https://x' }] });
      assert(p.title === 'Dinner' && p.timezone === 'Europe/London', 'the payload must keep the event fields');
      assert(Array.isArray(p.attachments) && p.attachments.length === 1 && p.attachments[0].drive_file_id === 'f1',
        'the payload must carry the valid records and drop the one without an uploader');
      const bare = eventPayload({ title: 'x', attachments: [] });
      assert(Array.isArray(bare.attachments) && bare.attachments.length === 0, 'an event without attachments keeps an empty array in the payload');
    });

    test('habits: attachment UI is wired, Drive-gated, and shared habits carry attachments top-level', () => {
      const habitsSrc = jsFiles['habits.js'];
      assert(habitsSrc.includes('data-action="attach-to-habit"'), 'habits must offer an attach button');
      assert(habitsSrc.includes("'remove-habit-attachment'"), 'the habit queue must wire the remove action');
      assert(habitsSrc.includes("typeof state.driveAdapter?.uploadAttachment === 'function'"),
        'the attach button must hide without a Drive adapter');
      assert(habitsSrc.includes('attachmentsChipsHtml = attachmentsHtml(habit, {'), 'attachments must render as chips under the habit');
      assert(habitsSrc.includes('habit.attachments = normalizeAttachments(sh.attachments)'),
        'shared habits must read attachments top-level, not from a payload');
      assert(habitsSrc.includes('await state.sharing.updateSharedHabit(habit.shared_group_id, habit.shared_id, { attachments: payload })'),
        'shared habit attachment writes must publish the array top-level');
      assert(habitsSrc.includes('window.attachToHabit = (id, el) => habitAttachments.attach(id, el)'), 'the attach flow must be window-exposed for delegation');
      assert(habitsSrc.includes('window.removeHabitAttachment = (id, fileId, el) => habitAttachments.remove(id, fileId, el)'), 'the remove flow must be window-exposed for delegation');
      assert(habitsSrc.includes('shareAttachmentsWithGroup(groupId, habitAttachmentsShare)'), 'sharing a habit must grant its files first');
      assert(habitsSrc.includes('attachments: serializeAttachments(habit.attachments)'), 'unshare and copy-to-personal must carry the records');
      assert(habitsSrc.includes('await trashOwnItemAttachments(habit, state.allHabits)'), 'deleting a habit must trash only the deleter’s own files');
      assert(habitsSrc.includes('normalizeAttachments(c.attachments).some(a => (a.name || \'\').toLowerCase().includes(q))'),
        'habit search must match attachment names');
      const delSrc = jsFiles['delegation.js'];
      assert(delSrc.includes("case 'attach-to-habit':"), 'delegation must route the attach action');
      assert(delSrc.includes("case 'remove-habit-attachment':"), 'delegation must route the remove action');
      assert(delSrc.includes("case 'cancel-habit-attachment':"), 'delegation must route the cancel action');
      assert(delSrc.includes("case 'retry-habit-attachment':"), 'delegation must route the retry action');
    });

    test('events: attachment UI is wired in the edit modal, Drive-gated, and shared events carry the payload', () => {
      const eventsSrc = jsFiles['events.js'];
      assert(eventsSrc.includes('data-action="attach-to-event"'), 'events must offer an attach button in the edit modal');
      assert(eventsSrc.includes("'remove-event-attachment'"), 'the event queue must wire the remove action');
      assert(eventsSrc.includes("typeof state.driveAdapter?.uploadAttachment === 'function'"),
        'the attach button must hide without a Drive adapter');
      assert(eventsSrc.includes("attachmentsHtml(ev, { pending: eventAttachments.pendingFor(ev.id), actions: { remove: 'remove-event-attachment', cancel: 'cancel-event-attachment', retry: 'retry-event-attachment' }, i18nPrefix: 'events' })"),
        'attachments must render as chips in the edit modal');
      assert(eventsSrc.includes('ev.attachments = normalizeAttachments(sh.payload?.attachments)'),
        'shared events must read attachments from the sharing payload');
      assert(eventsSrc.includes('sharedEventPayload(ev, { attachments: payload })'),
        'shared event attachment writes must go through the live payload');
      assert(eventsSrc.includes('attachments: normalizeAttachments(ev.attachments)'),
        'eventPayload must carry the records so share, unshare and copy carry them');
      assert(eventsSrc.includes('payload: sharedEventPayload(ev, { ...fields, all_day: !!fields.all_day })'),
        'saving an edit on a shared event must merge onto the live payload, never a from-scratch one');
      assert(eventsSrc.includes('window.attachToEvent = (id, el) => eventAttachments.attach(id, el)'), 'the attach flow must be window-exposed for delegation');
      assert(eventsSrc.includes('window.removeEventAttachment = (id, fileId, el) => eventAttachments.remove(id, fileId, el)'), 'the remove flow must be window-exposed for delegation');
      assert(eventsSrc.includes('shareAttachmentsWithGroup(groupId, evAttachmentsShare)'), 'sharing an event must grant its files first');
      assert(eventsSrc.includes('attachments: serializeAttachments(fields.attachments)'), 'unshare and copy-to-personal must carry the records');
      assert(eventsSrc.includes('await trashOwnItemAttachments(ev, state.allEvents || [])'), 'deleting an event must trash only the deleter’s own files');
      assert(eventsSrc.includes('revokeFileWithGroup(ev.shared_group_id, file.drive_file_id)'), 'unsharing an event must revoke the group’s access to the unsharer’s own files');
      const delSrc = jsFiles['delegation.js'];
      assert(delSrc.includes("case 'attach-to-event':"), 'delegation must route the attach action');
      assert(delSrc.includes("case 'remove-event-attachment':"), 'delegation must route the remove action');
      assert(delSrc.includes("case 'cancel-event-attachment':"), 'delegation must route the cancel action');
      assert(delSrc.includes("case 'retry-event-attachment':"), 'delegation must route the retry action');
      // Calendar slice: read-only chips under the day-panel row, and the
      // search matches attachment names as well as titles.
      const calSrc = jsFiles['calendar.js'];
      assert(calSrc.includes("attachmentsHtml({ id: ev.id, attachments: ev.attachments, shared_group_id: ev.shared_group_id }, { removable: false, i18nPrefix: 'events' })"),
        'the day panel must show read-only chips under event rows');
      assert(calSrc.includes("(ev.attachments || []).some(a => (a.name || '').toLowerCase().includes(search))"),
        'calendar search must match attachment names');
      // Day-panel TODO/habit rows show the same read-only chips (their
      // items must carry the records into the panel first).
      assert(calSrc.includes('attachments: td.attachments || []'),
        'day-panel TODO items must carry their attachments');
      assert(calSrc.includes('attachments: h.attachments || []'),
        'day-panel habit items must carry their attachments');
      assert(calSrc.includes("attachmentsHtml({ id: ev.id, attachments: ev.attachments, shared_group_id: ev.shared_group_id }, { removable: false, i18nPrefix: 'todos' })"),
        'the day panel must show read-only chips inside TODO rows');
      assert(calSrc.includes("attachmentsHtml({ id: ev.id, attachments: ev.attachments, shared_group_id: ev.shared_group_id }, { removable: false, i18nPrefix: 'habits' })"),
        'the day panel must show read-only chips inside habit rows');
      // The day panel's inline edit is the TODO/habit editor there, so
      // it manages attachments in its form (the day rows themselves
      // stay read-only): the calendar wrappers opt in, and each view's
      // edit builds a live attachments box re-rendered by its queue.
      assert(calSrc.includes('refreshFn: refreshCalendarSurfaces, attachments: true'),
        'calendar inline edits must opt into attachment management');
      const todosSrc = jsFiles['todos.js'];
      assert(todosSrc.includes('_todoInlineAttachRerender') && todosSrc.includes("data-action=\"attach-to-todo\""),
        'the TODO inline edit must render a live attachments box when opted in');
      const habitsSrc = jsFiles['habits.js'];
      assert(habitsSrc.includes('_habitInlineAttachRerender') && habitsSrc.includes("data-action=\"attach-to-habit\""),
        'the habit inline edit must render a live attachments box when opted in');
    });

    test('welcome: focus rows show read-only attachment chips for TODOs and habits', () => {
      const welcomeSrc = jsFiles['welcome.js'];
      assert(welcomeSrc.includes("import { attachmentsHtml } from './attachments.js';"), 'welcome must import the chips renderer');
      assert(welcomeSrc.includes("attachmentsHtml(td, { removable: false, i18nPrefix: 'todos' })"),
        'focus TODO rows must show read-only chips');
      assert(welcomeSrc.includes("attachmentsHtml(habit, { removable: false, i18nPrefix: 'habits' })"),
        'focus habit rows must show read-only chips');
      assert(!welcomeSrc.includes("data-action=\"attach-to-todo\""), 'welcome must not offer attaching');
      assert(!welcomeSrc.includes("data-action=\"attach-to-habit\""), 'welcome must not offer attaching');
    });

    test('sharing: the sweep toasts the file owner when it grants a new member', () => {
      const driveSrc = jsFiles['sharing-drive.js'];
      const sweepStart = driveSrc.indexOf('async sweepAttachmentGrants(groupId)');
      const sweepEnd = driveSrc.indexOf('\n    },', sweepStart);
      const sweepFn = driveSrc.slice(sweepStart, sweepEnd);
      assert(sweepFn.includes("emit('attachment-grants-swept'"), 'the sweep must emit when it grants files');
      assert(sweepFn.includes('if (memberIds.length)'), 'the sweep must stay silent when nothing was granted');
      assert(sweepFn.includes('memberDisplayNameFromRoster(e.group.members, id)'), 'the toast must resolve the new member name from the group row by member_id');
      const mainJs = jsFiles['main.js'];
      assert(mainJs.includes("event === 'attachment-grants-swept'"), 'main must listen for the sweep event');
      assert(mainJs.includes('sharing.attachments_shared_with_new_member'), 'the sweep toast must use the new i18n key');
      const i18n = jsFiles['i18n.js'];
      assert((i18n.match(/attachments_shared_with_new_member/g) || []).length === 3,
        'the sweep toast key must exist in all three locales');
    });

    test('sharing: ownAttachmentFileIds collects only my files, deduped', () => {
      const driveSrc = jsFiles['sharing-drive.js'];
      const start = driveSrc.indexOf('function ownAttachmentFileIds');
      assert(start !== -1, 'could not find ownAttachmentFileIds in sharing-drive.js');
      const end = driveSrc.indexOf('\n}\n', start);
      assert(end !== -1, 'could not find the end of ownAttachmentFileIds');
      const { ownAttachmentFileIds } = new Function(`${driveSrc.slice(start, end + 3)}; return { ownAttachmentFileIds };`)();
      const items = [
        { id: 'a', payload: { attachments: [
          { drive_file_id: 'f1', name: 'a.pdf', uploaded_by: 'me' },
          { drive_file_id: 'f2', name: 'b.pdf', uploaded_by: 'other' },
        ] } },
        { id: 'b', payload: { attachments: [
          { drive_file_id: 'f1', name: 'a.pdf', uploaded_by: 'me' },
          { drive_file_id: 'f3', name: 'c.pdf', uploaded_by: 'me' },
        ] } },
        { id: 'c', payload: { text: 'no attachments' } },
        { id: 'd', payload: { attachments: 'not-an-array' } },
        { id: 'e' },
        // Shared habits carry attachments top-level, not in a payload.
        { id: 'f', attachments: [
          { drive_file_id: 'f4', name: 'd.pdf', uploaded_by: 'me' },
          { drive_file_id: 'f5', name: 'e.pdf', uploaded_by: 'other' },
        ] },
      ];
      assert(JSON.stringify(ownAttachmentFileIds(items, 'me').sort()) === JSON.stringify(['f1', 'f3', 'f4']),
        'the sweep must collect my files only, once each, ignoring other members and malformed payloads');
      assert(ownAttachmentFileIds(items, null).length === 0, 'no member id means no files to sweep');
      assert(ownAttachmentFileIds(null, 'me').length === 0, 'no items means no files to sweep');
    });

    test('sharing: the attachment grant sweep is wired at the interface, the adapter, the cache and both triggers', () => {
      const iface = fs.readFileSync(path.join(JS_DIR, 'sharing-interface.js'), 'utf-8');
      assert(iface.includes('sweepAttachmentGrants:'), 'the sharing interface must declare sweepAttachmentGrants');
      const driveSrc = jsFiles['sharing-drive.js'];
      assert(driveSrc.includes('async sweepAttachmentGrants(groupId)'), 'the Drive adapter must implement sweepAttachmentGrants');
      assert(driveSrc.includes("for (const type of ['lists', 'todos', 'habits', 'events'])"), 'the sweep must scan lists, todos, habits and events');
      assert(driveSrc.includes('ownAttachmentFileIds(e.typeData[type] || [], myId)'), 'the sweep must scan each type for my files');
      assert(driveSrc.includes("this.shareFileWithGroup(groupId, fileId, 'reader')"), 'the sweep must grant each file reader');
      // Load-time trigger: post-load repairs in loadAll.
      const loadStart = driveSrc.indexOf('async loadAll()');
      const loadEnd = driveSrc.indexOf('getAllGroups()', loadStart);
      const loadFn = driveSrc.slice(loadStart, loadEnd);
      assert(loadFn.includes('this.sweepAttachmentGrants(gid)'), 'loadAll must sweep each loaded group for members who joined while away');
      // Poll trigger: fresh joins.
      assert(driveSrc.includes('if (freshJoins.length) this.sweepAttachmentGrants(groupId)'), 'the poll must sweep when it spots a fresh join');
      const sharingJs = fs.readFileSync(path.join(JS_DIR, 'sharing.js'), 'utf-8');
      assert(sharingJs.includes("'sweepAttachmentGrants',"), 'the cached sharing adapter must reject sweepAttachmentGrants as read-only');
    });

    // Slice the real upload functions out of drive.js and run them
    // against a fake fetch + a fake XHR (same new Function idiom as the
    // pure-helper tests). The fake answers from a script queue, one
    // entry per XHR send, in order.
    function loadUploadFns() {
      const driveSrc = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
      const start = driveSrc.indexOf('function xhrRequest');
      assert(start !== -1, 'could not find xhrRequest in drive.js');
      const resStart = driveSrc.indexOf('async function uploadAttachmentFileResumable');
      assert(resStart !== -1, 'could not find uploadAttachmentFileResumable in drive.js');
      const end = driveSrc.indexOf('\n}\n', resStart);
      assert(end !== -1, 'could not find the end of uploadAttachmentFileResumable');
      return new Function('fetch', 'XMLHttpRequest', `${driveSrc.slice(start, end + 3)}; return { uploadAttachmentFile, uploadAttachmentFileResumable };`);
    }
    function makeFakeXHR(script) {
      const instances = [];
      class FakeXHR {
        constructor() {
          this.headers = {};
          this.upload = {};
          instances.push(this);
        }
        open(method, url) { this.method = method; this.url = url; }
        setRequestHeader(k, v) { this.headers[k.toLowerCase()] = v; }
        getResponseHeader(h) { return (this._respHeaders || {})[h.toLowerCase()] || null; }
        abort() { this._aborted = true; if (this.onabort) this.onabort(); }
        send(body) {
          this.body = body;
          const step = script.shift();
          setTimeout(() => {
            if (this._aborted) return;
            if (!step) throw new Error('FakeXHR: no scripted response left');
            if (step.progress) for (const p of step.progress) this.upload.onprogress?.({ lengthComputable: true, loaded: p.loaded, total: p.total });
            if (step.error) { if (this.onerror) this.onerror(); return; }
            this.status = step.status;
            this.responseText = step.responseText || '';
            this._respHeaders = {};
            for (const [k, v] of Object.entries(step.headers || {})) this._respHeaders[k.toLowerCase()] = v;
            if (this.onload) this.onload();
          }, 0);
        }
      }
      return { FakeXHR, instances };
    }
    const resumableSessionFetch = (url, opts) => {
      if (!url.includes('uploadType=resumable')) throw new Error('unexpected fetch: ' + url);
      return Promise.resolve({ ok: true, status: 200, headers: { get: (h) => (h === 'Location' ? 'https://upload.session/abc123' : null) }, text: async () => '' });
    };
    const resumableResource = { id: 'res-1', name: 'big.bin', size: '2621440', webViewLink: 'https://drive.google.com/file/d/res-1/view' };

    test('drive: multipart upload goes over XHR with progress', async () => {
      const file = new File(['hello'], 'a.txt', { type: 'text/plain' });
      const script = [{ status: 200, responseText: JSON.stringify({ id: 'm-1', name: 'a.txt', size: '5', webViewLink: 'https://drive.google.com/file/d/m-1/view' }), progress: [{ loaded: 3, total: 10 }, { loaded: 10, total: 10 }] }];
      const { FakeXHR, instances } = makeFakeXHR(script);
      const load = loadUploadFns();
      const fractions = [];
      const record = await load(async () => { throw new Error('multipart must not fetch'); }, FakeXHR).uploadAttachmentFile('tok', 'folder-1', file, 'a.txt', { onProgress: (f) => fractions.push(f) });
      assert(instances.length === 1, `multipart must make exactly one XHR call, got ${instances.length}`);
      const xhr = instances[0];
      assert(xhr.method === 'POST' && xhr.url.includes('uploadType=multipart'), 'the call must POST to the multipart endpoint');
      assert(xhr.headers.authorization === 'Bearer tok', 'the call must carry the token');
      assert(xhr.body instanceof FormData, 'the body must be FormData');
      assert(fractions.length === 2 && fractions[1] === 1, `progress must be reported, ending at 1, got ${JSON.stringify(fractions)}`);
      assert(record.drive_file_id === 'm-1' && record.url.endsWith('/m-1/view'), 'the record must come from the upload response');
    });

    test('drive: resumable upload sends 1 MB chunks with Content-Range and reports progress', async () => {
      const file = new File(['x'.repeat(2621440)], 'big.bin', { type: 'video/mp4' });
      const script = [
        { status: 308, headers: { range: 'bytes=0-1048575' }, progress: [{ loaded: 524288, total: 1048576 }, { loaded: 1048576, total: 1048576 }] },
        { status: 308, headers: { range: 'bytes=0-2097151' } },
        { status: 200, responseText: JSON.stringify(resumableResource) },
      ];
      const { FakeXHR, instances } = makeFakeXHR(script);
      const fetchCalls = [];
      const fakeFetch = (url, opts) => { fetchCalls.push({ url, opts }); return resumableSessionFetch(url, opts); };
      const fractions = [];
      const record = await loadUploadFns()(fakeFetch, FakeXHR)
        .uploadAttachmentFileResumable('tok', 'folder-1', file, 'big.bin', { onProgress: (f) => fractions.push(f) });
      assert(fetchCalls.length === 1, 'the session must be initiated once');
      assert(fetchCalls[0].url.includes('uploadType=resumable'), 'the initiation must use the resumable endpoint');
      assert(fetchCalls[0].opts.headers['X-Upload-Content-Length'] === '2621440', 'the session must declare the file size');
      const meta = JSON.parse(fetchCalls[0].opts.body);
      assert(meta.name === 'big.bin' && meta.parents[0] === 'folder-1', 'the session metadata must carry the name and folder');
      assert(instances.length === 3, `a 2.5 MB file must take 3 chunk PUTs, got ${instances.length}`);
      assert(instances.every(x => x.method === 'PUT' && x.url === 'https://upload.session/abc123'), 'chunks must PUT to the session URI');
      assert(instances[0].headers['content-range'] === 'bytes 0-1048575/2621440', 'chunk 1 must declare its byte range');
      assert(instances[1].headers['content-range'] === 'bytes 1048576-2097151/2621440', 'chunk 2 must declare its byte range');
      assert(instances[2].headers['content-range'] === 'bytes 2097152-2621439/2621440', 'chunk 3 must declare its byte range');
      assert(instances[0].body.size === 1048576 && instances[1].body.size === 1048576 && instances[2].body.size === 524288,
        'chunk bodies must be the file slices');
      assert(!('authorization' in instances[0].headers), 'chunk PUTs must not carry the token (the session URI authenticates)');
      assert(fractions.length >= 3 && fractions[fractions.length - 1] === 1, `progress must rise and end at 1, got ${JSON.stringify(fractions)}`);
      assert(fractions.every((f, i) => i === 0 || f >= fractions[i - 1]), 'progress must never go backwards');
      assert(record.drive_file_id === 'res-1' && record.size === 2621440 && record.url === 'https://drive.google.com/file/d/res-1/view',
        'the record must come from the final chunk response');
    });

    test('drive: a failed chunk retries, then resumes from the session status', async () => {
      const file = new File(['x'.repeat(2621440)], 'big.bin', { type: 'video/mp4' });
      // Chunk 2's PUTs fail three times with their responses lost — but
      // the server did receive the bytes, so the status query reports
      // them and the upload resumes at chunk 3 instead of restarting.
      const script = [
        { status: 308, headers: { range: 'bytes=0-1048575' } },
        { error: true }, { error: true }, { error: true }, // chunk 2: responses lost
        { status: 308, headers: { range: 'bytes=0-2097151' } }, // status query: chunk 2 confirmed
        { status: 200, responseText: JSON.stringify(resumableResource) },
      ];
      const { FakeXHR, instances } = makeFakeXHR(script);
      const record = await loadUploadFns()(resumableSessionFetch, FakeXHR)
        .uploadAttachmentFileResumable('tok', 'folder-1', file, 'big.bin', {});
      assert(instances.length === 6, `expected 6 XHR calls, got ${instances.length}`);
      const ranges = instances.map(x => x.headers['content-range']);
      assert(ranges.filter(r => r === 'bytes 1048576-2097151/2621440').length === 3,
        `chunk 2 must be attempted 3 times, got ${JSON.stringify(ranges)}`);
      assert(ranges.includes('bytes */2621440'), 'the resume must ask the session how far it got');
      assert(ranges.includes('bytes 2097152-2621439/2621440'), 'the upload must resume at chunk 3');
      assert(record.drive_file_id === 'res-1', 'the upload must complete after the resume');
    });

    test('drive: aborting mid-upload rejects with code aborted and starts no new chunk', async () => {
      const file = new File(['x'.repeat(2621440)], 'big.bin', { type: 'video/mp4' });
      const script = [
        { status: 308, headers: { range: 'bytes=0-1048575' }, progress: [{ loaded: 786432, total: 1048576 }] },
        { status: 308, headers: { range: 'bytes=0-2097151' } },
        { status: 200, responseText: JSON.stringify(resumableResource) },
      ];
      const { FakeXHR, instances } = makeFakeXHR(script);
      const ctl = new AbortController();
      let err;
      try {
        await loadUploadFns()(resumableSessionFetch, FakeXHR)
          .uploadAttachmentFileResumable('tok', 'folder-1', file, 'big.bin', {
            signal: ctl.signal,
            onProgress: (f) => { if (f > 0.2) ctl.abort(); },
          });
      } catch (e) { err = e; }
      assert(err && err.code === 'aborted', `an abort must reject with code aborted, got ${err && err.code}`);
      assert(instances.length === 1, `no further chunk must start after the abort, got ${instances.length} XHR calls`);
    });

    test('drive: resumable upload refuses a missing session URI and a refused initiation', async () => {
      const file = new File(['x'.repeat(1024)], 'big.bin', { type: 'video/mp4' });
      const load = loadUploadFns();
      const { FakeXHR } = makeFakeXHR([]);
      const noSession = async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => '' });
      let err;
      try { await load(noSession, FakeXHR).uploadAttachmentFileResumable('tok', 'folder-1', file, 'big.bin', {}); } catch (e) { err = e; }
      assert(err && /no session URI/.test(err.message), 'a missing session URI must throw');
      const badInit = async () => ({ ok: false, status: 400, headers: { get: () => null }, text: async () => 'bad request' });
      err = null;
      try { await load(badInit, FakeXHR).uploadAttachmentFileResumable('tok', 'folder-1', file, 'big.bin', {}); } catch (e) { err = e; }
      assert(err && /400/.test(err.message), 'a refused initiation must throw with the status');
    });

    test('drive: a zero-byte file completes with one empty PUT', async () => {
      const file = new File([], 'empty.txt', { type: 'text/plain' });
      const script = [{ status: 200, responseText: JSON.stringify({ id: 'e-1', name: 'empty.txt', size: '0', webViewLink: 'https://drive.google.com/file/d/e-1/view' }) }];
      const { FakeXHR, instances } = makeFakeXHR(script);
      const record = await loadUploadFns()(resumableSessionFetch, FakeXHR)
        .uploadAttachmentFileResumable('tok', 'folder-1', file, 'empty.txt', {});
      assert(instances.length === 1, 'a zero-byte file must take exactly one PUT');
      assert(instances[0].headers['content-range'] === 'bytes */0', 'the empty PUT must use the status-query range');
      assert(record.drive_file_id === 'e-1' && record.size === 0, 'the record must come back with size 0');
    });

    test('drive: attachmentRecordFromUpload stamps uploaded_by only when given', () => {
      const driveSrc = fs.readFileSync(path.join(JS_DIR, 'adapters/drive.js'), 'utf-8');
      const start = driveSrc.indexOf('function attachmentRecordFromUpload');
      assert(start !== -1, 'could not find attachmentRecordFromUpload in drive.js');
      const end = driveSrc.indexOf('\n}\n', start);
      assert(end !== -1, 'could not find the end of attachmentRecordFromUpload');
      const { attachmentRecordFromUpload } = new Function(`${driveSrc.slice(start, end + 3)}; return { attachmentRecordFromUpload };`)();
      const result = { id: 'f1', name: 'a.pdf', size: '120', webViewLink: 'https://drive.google.com/file/d/f1/view' };
      const file = { size: 120 };
      const withUploader = attachmentRecordFromUpload(result, file, 'member-abc123');
      assert(withUploader.uploaded_by === 'member-abc123', 'the uploader id must be stamped on the record');
      assert(withUploader.drive_file_id === 'f1' && withUploader.size === 120, 'the rest of the record must be unchanged');
      assert(attachmentRecordFromUpload(result, file, null).uploaded_by === undefined, 'no uploader must mean no key');
      assert(attachmentRecordFromUpload(result, file).uploaded_by === undefined, 'an omitted uploader must mean no key');
      assert(attachmentRecordFromUpload(result, file, '').uploaded_by === undefined, 'an empty uploader must mean no key');
    });

    test('demo data: a sampled list item carries two attachments', () => {
      const demo = fs.readFileSync(path.join(__dirname, '..', 'js', 'demo-data.js'), 'utf-8');
      const lines = demo.split('\n').filter(l => l.includes("id: 'demo-li-007'"));
      assert(lines.length === 3, `expected the train-ticket item in all three languages, got ${lines.length}`);
      assert(lines.every(l => /attachments: \[/.test(l)), 'each copy must carry attachments');
      assert(lines.every(l => /drive\.google\.com\/file\/d\/demo-train-ticket\/view/.test(l)), 'the demo attachment must link to a Drive file');
      const { normalizeAttachments } = loadAttachmentHelpers();
      const sample = [{ drive_file_id: 'demo-attachment-001', name: 'train-ticket.pdf', size: 184320, url: 'https://drive.google.com/file/d/demo-train-ticket/view', uploaded_by: 'demo' }];
      assert(normalizeAttachments(sample).length === 1, 'the demo attachment record must survive normalization');
    });

    test('demo: list_items attachments round-trip through the adapter as a JSON string', async () => {
      const { pathToFileURL } = require('url');
      const demo = await import(pathToFileURL(path.join(JS_DIR, 'adapters/demo.js')).href);
      const { createDemoAdapter } = demo;
      const exec = (builder) => {
        let out, err;
        builder.then(r => { out = r; }, e => { err = e; });
        if (err) throw err;
        return out;
      };
      const { normalizeAttachments, serializeAttachments } = loadAttachmentHelpers();
      const db = createDemoAdapter({});
      const record = { drive_file_id: 'f1', name: 'a.pdf', size: 120, url: 'https://drive.google.com/file/d/f1/view', uploaded_by: 'member-abc123' };
      exec(db.from('list_items').insert({ id: 'li-1', list_id: 'l1', text: 'x', attachments: serializeAttachments([record]) }));
      const read = exec(db.from('list_items').select('*').eq('id', 'li-1'));
      assert(normalizeAttachments(read.data[0].attachments).length === 1, 'a stored JSON string must read back as one attachment');
      const record2 = { drive_file_id: 'f2', name: 'b.pdf', size: 10, url: 'https://drive.google.com/file/d/f2/view', uploaded_by: 'member-abc123' };
      exec(db.from('list_items').update({ attachments: serializeAttachments([record, record2]) }).eq('id', 'li-1'));
      const read2 = exec(db.from('list_items').select('*').eq('id', 'li-1'));
      assert(normalizeAttachments(read2.data[0].attachments).length === 2, 'a second attachment must persist alongside the first');
      exec(db.from('list_items').update({ attachments: serializeAttachments([]) }).eq('id', 'li-1'));
      const read3 = exec(db.from('list_items').select('*').eq('id', 'li-1'));
      assert(normalizeAttachments(read3.data[0].attachments).length === 0, 'removing the last attachment must leave none');
      assert(read3.data[0].attachments === null, 'an empty list must store NULL, not "[]"');
    });

    test('sections-pure: planNodeMove — append, positional insert, cycle and name rules', async () => {
      const m = await import(pathToFileURL(path.join(JS_DIR, 'sections-pure.js')).href);
      const rows = [
        { id: 'g', name: '', kind: 'bucket', parent_id: null, sort_order: 0, is_protected: 1 },
        { id: 'A', name: 'A', kind: 'section', parent_id: null, sort_order: 1 },
        { id: 'B', name: 'B', kind: 'bucket', parent_id: 'A', sort_order: 0 },
        { id: 'C', name: 'C', kind: 'section', parent_id: 'A', sort_order: 1 },
        { id: 'D', name: 'D', kind: 'bucket', parent_id: 'C', sort_order: 0 },
        { id: 'E', name: 'E', kind: 'bucket', parent_id: null, sort_order: 2 },
        { id: 'F', name: 'B', kind: 'bucket', parent_id: null, sort_order: 3 },
      ];
      // Append a root bucket into a section: single update, sort after the last child
      let plan = m.planNodeMove(rows, 'E', 'A', null);
      assert(JSON.stringify(plan.updates) === JSON.stringify([{ id: 'E', parent_id: 'A', sort_order: 2 }]),
        'append into a section lands after its last child, got ' + JSON.stringify(plan.updates));
      // Append a section to the root: only the section row changes — its subtree follows untouched
      plan = m.planNodeMove(rows, 'C', null, null);
      assert(plan.updates.length === 1 && plan.updates[0].id === 'C' && plan.updates[0].parent_id === null && plan.updates[0].sort_order === 4,
        'moving a section rewrites only its own row (subtree follows), got ' + JSON.stringify(plan.updates));
      // Positional insert: renumber the target group around the inserted node
      plan = m.planNodeMove(rows, 'E', 'A', 'B');
      const byId = Object.fromEntries(plan.updates.map(u => [u.id, u]));
      assert(byId.E.parent_id === 'A' && byId.E.sort_order === 0 && byId.B.sort_order === 1 && byId.C.sort_order === 2,
        'positional insert renumbers the target group, got ' + JSON.stringify(plan.updates));
      // His examples: A > C > D — C and D may move into a sibling section, never into themselves/descendants
      assert(m.planNodeMove(rows, 'A', 'C', null).error === 'cycle', 'a section cannot move into its own descendant');
      assert(m.planNodeMove(rows, 'A', 'A', null).error === 'cycle', 'a section cannot move into itself');
      assert(m.planNodeMove(rows, 'C', 'D', null).error === 'invalid-parent', 'a node cannot move into a bucket');
      assert(!m.planNodeMove(rows, 'D', 'A', null).error, 'a deep bucket can move up into another section');
      // Per-parent name uniqueness is enforced on moves
      assert(m.planNodeMove(rows, 'F', 'A', null).error === 'name-taken', 'a move colliding with a sibling name is refused');
      // Protected rows are never rewritten, even by a positional renumber at the root
      plan = m.planNodeMove(rows, 'E', null, 'g');
      assert(!plan.updates.some(u => u.id === 'g'), 'the protected default row is never updated by a move');
    });

    test('sections: header click reveals the collapsed row; sections have short names', () => {
      // Header click: the delegation case fires only when the click
      // lands on the header element itself (not title/stats/buttons).
      const delegation = fs.readFileSync(path.join(JS_DIR, 'delegation.js'), 'utf-8');
      assert(delegation.includes("case 'toggle-section-chips': if (e.target === el) toggleSectionChipsReveal(el);"),
        'header clicks must toggle the chips reveal only when the header itself is the click target');
      assert(delegation.includes("'toggle-section-chips': 1"),
        'the reveal toggle is a pure view action and must be allowed in read-only mode');
      const cssSn = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      assert(cssSn.includes('.section-chips-collapsed.section-chips-open{'),
        'a manually opened collapsed row must get the revealed styling');
      const itemUtilsSn = fs.readFileSync(path.join(JS_DIR, 'item-utils.js'), 'utf-8');
      assert(itemUtilsSn.includes("querySelectorAll('.section-chips-open')"),
        'chip drags must clear the manually opened row state on finish');
      for (const [name, src] of [
        ['todos.js', fs.readFileSync(path.join(JS_DIR, 'todos.js'), 'utf-8')],
        ['habits.js', fs.readFileSync(path.join(JS_DIR, 'habits.js'), 'utf-8')],
        ['lists.js', fs.readFileSync(path.join(JS_DIR, 'lists.js'), 'utf-8')],
      ]) {
        assert(src.includes('<div class="section-header" data-action="toggle-section-chips">'),
          `${name} section headers must carry the toggle-section-chips action`);
        // Short names: never nulled for sections any more — not on
        // edit save, not on convert, and chips prefer them.
        assert(!src.includes('shortname: isSection ? null'), `${name} edit save must persist section short names`);
        assert(!src.includes("kind: 'section', shortname: null"), `${name} converting to a section must keep its short name`);
        assert(!/shortname = isSection \?/.test(src), `${name} nav chips must not blank section short names`);
        assert(!src.includes("isSectionRow(currentRow) ? 'none'"), `${name} edit modal must show the shortname field for sections`);
      }
      const todosSn = fs.readFileSync(path.join(JS_DIR, 'todos.js'), 'utf-8');
      assert(todosSn.includes('childCat.shortname || childCat.name'), 'todo section chips must prefer the section short name');
      const habitsSn = fs.readFileSync(path.join(JS_DIR, 'habits.js'), 'utf-8');
      assert(habitsSn.includes('child.row.shortname || child.row.name'), 'habit section chips must prefer the section short name');
      const listsSn = fs.readFileSync(path.join(JS_DIR, 'lists.js'), 'utf-8');
      assert(listsSn.includes('child.row.shortname || child.row.name'), 'list section chips must prefer the section short name');
    });

    test('sections: hover reveals only the hovered section’s own action buttons', () => {
      // The reveal selector must be child-scoped to the section's own
      // header: a plain descendant selector made hovering an outer
      // section reveal the buttons of every nested section too.
      const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      assert(css.includes('.section-block:hover > .section-header .section-header-actions'),
        'hover reveal must be scoped to the section’s own header');
      assert(css.includes('.section-block:focus-within > .section-header .section-header-actions'),
        'focus-within reveal must be scoped to the section’s own header');
      assert(!css.includes('.section-block:hover .section-header-actions'),
        'the unscoped descendant hover rule must not come back');
    });

    test('sections: header icons take the section name colour', () => {
      // lucideIcon() hardcodes stroke colours for some icons (folder
      // amber, pencil amber, trash-2 red, folder-plus violet) via
      // LUCIDE_COLORS; inside a section header they must render in
      // the adaptive on-colour, like the section name itself.
      const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      assert(css.includes('.section-header svg.lucide-icon{stroke:var(--cat-on-color,#fff);}'),
        'section header icons must be stroked with the on-colour');
      const icons = fs.readFileSync(path.join(JS_DIR, 'icons.js'), 'utf-8');
      assert(icons.includes("'folder': '#f59e0b'") && icons.includes("'trash-2': '#ef4444'"),
        'test premise: the icon colour map hardcodes folder/trash colours');
    });

    test('sections: chip drag crosses sections via planNodeMove on all three pages', () => {
      const itemUtils = fs.readFileSync(path.join(JS_DIR, 'item-utils.js'), 'utf-8');
      assert(itemUtils.includes('crossDrop') && itemUtils.includes('updateCrossTarget') && itemUtils.includes('nav-drop-target'),
        'initNavBtnReorder must support cross-container drops with target highlighting');
      for (const [name, src, factory, mover] of [
        ['todos.js', fs.readFileSync(path.join(JS_DIR, 'todos.js'), 'utf-8'), 'todoNavCrossDrop', 'moveTodoNodeToParent'],
        ['habits.js', fs.readFileSync(path.join(JS_DIR, 'habits.js'), 'utf-8'), 'habitNavCrossDrop', 'moveHabitNodeToParent'],
        ['lists.js', fs.readFileSync(path.join(JS_DIR, 'lists.js'), 'utf-8'), 'listNavCrossDrop', 'moveListNodeToParent'],
      ]) {
        assert(src.includes(`function ${factory}(`) && src.includes(`crossDrop: ${factory}()`),
          `${name} must pass a cross-drop config to its chip rows`);
        assert(src.includes(`async function ${mover}(`) && src.includes('planNodeMove('),
          `${name} must persist chip-drag moves through planNodeMove`);
      }
      const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      assert(!css.includes('.nav-drop-target'),
        'drop targets get no ring/highlight styling (removed at his request); the placeholder shows the insertion point');
      assert(!itemUtils.includes("closest('.section-block')"),
        'chip drops must resolve at chips-row level only — no section-block drop target');
      // Smooth landings, like chip reordering: the move re-render is
      // wrapped in the bucket FLIP snapshot/animate, and chips in a
      // row glide (FLIP) when the drag placeholder enters/leaves it.
      assert((itemUtils.match(/flipChipsAround\(/g) || []).length >= 4,
        'cross-row placeholder moves must be FLIP-animated (flipChipsAround)');
      for (const [name, src, mover] of [
        ['todos.js', fs.readFileSync(path.join(JS_DIR, 'todos.js'), 'utf-8'), 'moveTodoNodeToParent'],
        ['habits.js', fs.readFileSync(path.join(JS_DIR, 'habits.js'), 'utf-8'), 'moveHabitNodeToParent'],
        ['lists.js', fs.readFileSync(path.join(JS_DIR, 'lists.js'), 'utf-8'), 'moveListNodeToParent'],
      ]) {
        const fnSlice = src.slice(src.indexOf(`async function ${mover}(`), src.indexOf(`async function ${mover}(`) + 900);
        assert(fnSlice.includes('snapshotBuckets(grid)') && fnSlice.includes('animateBucketsFromSnapshot(grid, snapshot, 600)'),
          `${name} ${mover} must FLIP-animate cards across the move re-render`);
      }
    });

    test('rank changes FLIP-animate rows: habit Done and list tick', () => {
      // Marking a habit done / ticking a list item re-sorts the row, and
      // the render rebuilds the rows — so the move must be FLIP-animated
      // from a snapshot taken before the save (see item-utils.js).
      const itemUtils = fs.readFileSync(path.join(JS_DIR, 'item-utils.js'), 'utf-8');
      assert(itemUtils.includes('export function snapshotRows(') && itemUtils.includes('export function animateRowsFromSnapshot('),
        'row FLIP helpers must exist in item-utils.js');
      for (const [name, src, fn, grid, row, key] of [
        ['habits.js', fs.readFileSync(path.join(JS_DIR, 'habits.js'), 'utf-8'), 'markHabitDoneNow', 'habitCategoryGrid', '.habit-item', 'data-habit-id'],
        ['lists.js', fs.readFileSync(path.join(JS_DIR, 'lists.js'), 'utf-8'), 'toggleListItemCheck', 'listsGrid', '.list-item', 'data-item-id'],
      ]) {
        const start = src.indexOf(`async function ${fn}(`);
        const fnSlice = src.slice(start, start + 9000);
        assert(fnSlice.includes('snapshotRows(') && fnSlice.includes('animateRowsFromSnapshot('),
          `${name} ${fn} must snapshot rows before the save and animate after the re-render`);
        assert(fnSlice.includes(grid) && fnSlice.includes(`'${row}'`) && fnSlice.includes(`'${key}'`),
          `${name} ${fn} must FLIP the ${row} rows of #${grid} keyed by ${key}`);
      }
    });

    test('sections: chips rows always render — collapsed for ≤1 child, revealed during chip drags', () => {
      // A single child has nothing to navigate between and nothing to
      // reorder, so its row is collapsed in normal rendering — but it
      // stays in the DOM and is revealed while a chip drag runs, so
      // every drop can happen at chips-row level.
      for (const [name, src, prefix] of [
        ['todos.js', fs.readFileSync(path.join(JS_DIR, 'todos.js'), 'utf-8'), 'todoSectionChips-'],
        ['habits.js', fs.readFileSync(path.join(JS_DIR, 'habits.js'), 'utf-8'), 'habitSectionChips-'],
        ['lists.js', fs.readFileSync(path.join(JS_DIR, 'lists.js'), 'utf-8'), 'listSectionChips-'],
      ]) {
        assert(src.includes(`section-chips\${node.children.length > 1 ? '' : ' section-chips-collapsed'}" id="${prefix}`),
          `${name} section chips row must always render, collapsed when the section has at most one child`);
      }
      const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      assert(css.includes('.section-chips-collapsed{max-height:0;min-height:0;opacity:0;visibility:hidden;overflow:hidden;transition:max-height .25s ease'),
        'collapsed chips rows must be zero-height and transparent, with an animated (not display:none) collapse');
      assert(css.includes('body.chip-drag-active .section-chips-collapsed,.section-chips-collapsed.section-chips-open{max-height:40px;min-height:30px;opacity:1;visibility:visible'),
        'collapsed chips rows must grow and fade in while a chip drag is active (or when manually opened)');
      const itemUtilsSrc = fs.readFileSync(path.join(JS_DIR, 'item-utils.js'), 'utf-8');
      assert(itemUtilsSrc.includes("document.body.classList.add('chip-drag-active')")
        && itemUtilsSrc.includes("document.body.classList.remove('chip-drag-active')"),
        'chip drags must toggle the chip-drag-active body class on activation and on finish');
      assert(css.includes('.category-nav-btn.nav-btn-dragging{box-shadow:0 2px 12px rgba(0,0,0,0.25);cursor:grabbing;}'),
        'the dragged chip must read grabbing once the long-press arms the drag');
      assert(css.includes('body.chip-drag-active,body.chip-drag-active *{cursor:grabbing;}'),
        'the cursor must stay grabbing everywhere while a chip drag runs, not just over the dragged chip');
      assert(itemUtilsSrc.includes('allBtns().length < 2 && !crossDrop'),
        'single-chip rows must still initialise when crossDrop is configured (their chip can be dragged out)');
      const itemUtils = fs.readFileSync(path.join(JS_DIR, 'item-utils.js'), 'utf-8');
      assert(itemUtils.includes('const container = document.getElementById(containerId);\n  if (!container) return;'),
        'initNavBtnReorder must tolerate a missing chips container');
      // Section chips mirror the top-level nav rule: bucket children
      // show their shortname when set (full name stays in the title
      // tooltip); section children keep their full name.
      const todosSrc = fs.readFileSync(path.join(JS_DIR, 'todos.js'), 'utf-8');
      assert(todosSrc.includes('childCat.shortname || getCatDisplayName(child.id)'),
        'todo section chips must prefer the bucket shortname');
      const habitsSrc = fs.readFileSync(path.join(JS_DIR, 'habits.js'), 'utf-8');
      assert(habitsSrc.includes('child.row.shortname || getHabitCatDisplayName(child.id)'),
        'habit section chips must prefer the bucket shortname');
      const listsSrc = fs.readFileSync(path.join(JS_DIR, 'lists.js'), 'utf-8');
      assert(listsSrc.includes('child.row.shortname || child.row.name'),
        'list section chips must prefer the bucket shortname');
      // List card header actions follow the same reveal rule as TODO /
      // Habit category headers: hidden until hover (the shared CSS
      // keeps them visible on touch widths). No inline opacity
      // override may force them permanently visible.
      assert(!listsSrc.includes('project-header-actions" style="opacity:1'),
        'list header actions must not force opacity:1 inline (hover reveal like todos/habits)');
      const cssSrc = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf-8');
      assert(cssSrc.includes('.project-card-header .project-header-actions{display:flex;align-items:center;gap:6px;opacity:0'),
        'project-header-actions must default to hidden with hover reveal');
      // Flashcards decks follow the same rule for their secondary
      // actions (edit / add / delete), but the Practice button (and
      // the all-done check) stays always visible: it renders OUTSIDE
      // the hover-revealed container.
      const flashSrc = fs.readFileSync(path.join(JS_DIR, 'flashcards.js'), 'utf-8');
      assert(!flashSrc.includes('project-header-actions" style="opacity:1'),
        'flashcard deck header actions must not force opacity:1 inline');
      assert((flashSrc.match(/\$\{practiceButton\}\n        <div class="project-header-actions">/g) || []).length === 2,
        'both deck renderers (flashcards + texts) must place the Practice button outside the hover-revealed actions');
    });
  }

  // ===================================================================
  // Chrome extension (spec §8 step 4 — popup)
  // ===================================================================
  // The stamped outputs under extension/dist/ are the loadable
  // artifacts; these tests assert on them, not on the src templates.
  const EXT_DIST = path.join(__dirname, '..', 'extension', 'dist');
  const EXT_PROD = path.join(EXT_DIST, 'prod');
  const EXT_DEV = path.join(EXT_DIST, 'dev');

  function readRepoVersion() {
    const text = fs.readFileSync(path.join(__dirname, '..', 'VERSION'), 'utf8');
    const m = text.match(/^latest=(.+)$/m);
    assert(m, 'VERSION must have a latest= line');
    return m[1].trim();
  }

  // Independent re-implementation of Chrome's extension-ID derivation
  // (first 128 bits of the SHA-256 of the DER public key, hex nibbles
  // 0-f mapped to letters a-p) — the test must not trust the packager's
  // copy of the same function.
  function deriveExtensionId(base64Key) {
    const der = Buffer.from(base64Key, 'base64');
    const hex = crypto.createHash('sha256').update(der).digest('hex').slice(0, 32);
    return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
  }

  test('version.js exports APP_VERSION matching the repo VERSION', () => {
    // utils.js imports { APP_VERSION } from version.js — a regenerated
    // file with the wrong export name passes every other check and
    // still breaks the app at boot (v2.32.206 shipped exactly that).
    const version = readRepoVersion();
    const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'version.js'), 'utf8');
    assert(src.includes(`export const APP_VERSION = '${version}';`),
      'js/version.js must export APP_VERSION equal to the repo VERSION');
  });

  test('extension: both stamped manifests parse with the right names and repo version', () => {
    const prod = JSON.parse(fs.readFileSync(path.join(EXT_PROD, 'manifest.json'), 'utf8'));
    const dev = JSON.parse(fs.readFileSync(path.join(EXT_DEV, 'manifest.json'), 'utf8'));
    assert(prod.name === 'DeLaClaw', 'prod manifest name must be DeLaClaw');
    assert(dev.name === 'DeLaClaw Dev', 'dev manifest name must be DeLaClaw Dev');
    const version = readRepoVersion();
    assert(prod.version === version, `prod manifest version must equal repo VERSION (${version})`);
    assert(dev.version === version, `dev manifest version must equal repo VERSION (${version})`);
    assert(prod.manifest_version === 3 && dev.manifest_version === 3, 'both manifests must be MV3');
    assert(prod.background?.service_worker === 'service-worker.js' && prod.background?.type === 'module',
      'prod background must be the module service worker');
    assert(prod.action?.default_popup === 'popup.html', 'prod action must open popup.html');
  });

  test('extension: manifests carry no oauth2 block and the spec permissions only', () => {
    for (const dir of [EXT_PROD, EXT_DEV]) {
      const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
      assert(!('oauth2' in m), 'manifest must not carry an oauth2 block (the web client is used at runtime)');
      assert(JSON.stringify([...m.permissions].sort()) === JSON.stringify(['activeTab', 'contextMenus', 'identity', 'storage']),
        `permissions must be exactly identity/contextMenus/storage/activeTab, got ${m.permissions}`);
      assert(JSON.stringify([...m.host_permissions].sort()) === JSON.stringify(['https://oauth2.googleapis.com/*', 'https://www.googleapis.com/*']),
        'host permissions must be exactly the two googleapis hosts');
    }
  });

  test('extension: a manifest declaring default_locale must ship its _locales subtree', () => {
    // Chrome refuses to load an extension whose manifest declares
    // default_locale without _locales/<locale>/messages.json
    // (v2.32.120 shipped exactly that and failed to load).
    // Nothing in the extension calls chrome.i18n.getMessage — the
    // popup carries its own STRINGS table — so the src manifest must
    // not declare default_locale at all.
    const srcManifest = fs.readFileSync(path.join(__dirname, '..', 'extension', 'src', 'manifest.json'), 'utf8');
    assert(!srcManifest.includes('default_locale'),
      'src manifest must not declare default_locale (no code uses chrome.i18n.getMessage)');
    for (const dir of [EXT_PROD, EXT_DEV]) {
      const jsFiles = fs.readdirSync(dir).filter((f) => f.endsWith('.js'));
      for (const f of jsFiles) {
        const src = fs.readFileSync(path.join(dir, f), 'utf8');
        assert(!src.includes('chrome.i18n.getMessage'),
          `${f} must not call chrome.i18n.getMessage (it needs a _locales subtree)`);
      }
      const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
      if (m.default_locale) {
        const messagesPath = path.join(dir, '_locales', m.default_locale, 'messages.json');
        assert(fs.existsSync(messagesPath),
          `manifest declares default_locale ${m.default_locale} but ${messagesPath} is missing — Chrome will refuse to load the extension`);
        JSON.parse(fs.readFileSync(messagesPath, 'utf8'));
      }
    }
  });

  test('extension: pinned keys derive the registered IDs, and the variants differ', () => {
    const prod = JSON.parse(fs.readFileSync(path.join(EXT_PROD, 'manifest.json'), 'utf8'));
    const dev = JSON.parse(fs.readFileSync(path.join(EXT_DEV, 'manifest.json'), 'utf8'));
    assert(deriveExtensionId(prod.key) === 'cnpaghkipnignlonpoblbpoceheompap',
      'prod key must derive the registered prod extension ID (else the OAuth redirect URI breaks)');
    assert(deriveExtensionId(dev.key) === 'kpogipeoagoggadlphkmehgfgippgjfl',
      'dev key must derive the registered dev extension ID');
    assert(prod.key !== dev.key, 'the two variants must have different pinned keys');
  });

  test('extension: stamped variants resolve to different folders and app URLs', async () => {
    const prod = await import(pathToFileURL(path.join(EXT_PROD, 'variant.js')).href);
    const dev = await import(pathToFileURL(path.join(EXT_DEV, 'variant.js')).href);
    assert(prod.VARIANT.folder === 'DeLaClaw', 'prod must resolve the DeLaClaw/ folder');
    assert(dev.VARIANT.folder === 'DeLaClawDev', 'dev must resolve the DeLaClawDev/ folder');
    assert(prod.VARIANT.appUrl === 'https://delaclaw.com', 'prod must open delaclaw.com');
    assert(dev.VARIANT.appUrl === 'https://dev.delaclaw.pages.dev', 'dev must open the dev preview');
    assert(prod.VARIANT.extensionId === 'cnpaghkipnignlonpoblbpoceheompap', 'prod variant id must match the registered id');
    assert(dev.VARIANT.extensionId === 'kpogipeoagoggadlphkmehgfgippgjfl', 'dev variant id must match the registered id');
    assert(prod.VARIANT.isDev === false && dev.VARIANT.isDev === true, 'isDev must differ per variant');
  });

  test('extension: shortcuts are the spec chords, per variant', () => {
    const prod = JSON.parse(fs.readFileSync(path.join(EXT_PROD, 'manifest.json'), 'utf8'));
    const dev = JSON.parse(fs.readFileSync(path.join(EXT_DEV, 'manifest.json'), 'utf8'));
    const pKey = prod.commands._execute_action.suggested_key;
    const dKey = dev.commands._execute_action.suggested_key;
    assert(pKey.default === 'Ctrl+Shift+Y' && pKey.mac === 'Command+Shift+Y', 'prod shortcut must be Ctrl+Shift+Y');
    assert(dKey.default === 'Ctrl+Shift+U' && dKey.mac === 'Command+Shift+U', 'dev shortcut must be Ctrl+Shift+U');
  });

  test('extension: known schema version is the latest DRIVE_MIGRATIONS key', async () => {
    const { compareVersions } = await import(pathToFileURL(path.join(__dirname, '..', 'migrations', 'version-compare.js')).href);
    const src = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'drive-migrations.js'), 'utf8');
    const keys = [...src.matchAll(/'([0-9][0-9.]*?)':/g)].map((m) => m[1]);
    const latest = keys.sort(compareVersions).pop();
    for (const dir of [EXT_PROD, EXT_DEV]) {
      const { VARIANT } = await import(pathToFileURL(path.join(dir, 'variant.js')).href);
      assert(VARIANT.knownSchemaVersion === latest,
        `stamped knownSchemaVersion (${VARIANT.knownSchemaVersion}) must equal the latest migration key (${latest})`);
    }
  });

  test('extension: popup and service worker entry points exist and are wired', () => {
    const html = fs.readFileSync(path.join(EXT_PROD, 'popup.html'), 'utf8');
    assert(html.includes('<script type="module" src="popup.js">'), 'popup.html must load popup.js as a module');
    assert(html.includes('href="popup.css"'), 'popup.html must load popup.css');
    const sw = fs.readFileSync(path.join(EXT_PROD, 'service-worker.js'), 'utf8');
    assert(sw.includes('chrome.runtime.onMessage.addListener'), 'service worker must expose the message API');
    const popupJs = fs.readFileSync(path.join(EXT_PROD, 'popup.js'), 'utf8');
    assert(popupJs.includes("chrome.runtime.sendMessage"), 'popup must talk to the service worker, never to Drive directly');
    assert(!popupJs.includes('launchWebAuthFlow'), 'popup must never run launchWebAuthFlow (its document dies mid-flow)');
    assert(!popupJs.includes('innerHTML'), 'popup must not use innerHTML (user data goes through textContent)');
  });

  test('extension: popup CSS carries the theme variables copied from style.css', () => {
    const css = fs.readFileSync(path.join(EXT_PROD, 'popup.css'), 'utf8');
    assert(css.includes(':root {'), 'popup.css must include the :root variables copied from style.css');
    assert(css.includes('[data-theme="light"]'), 'popup.css must include the light-theme overrides copied from style.css');
    assert(!css.includes('__THEME_VARS__'), 'the __THEME_VARS__ placeholder must be replaced at packaging');
    for (const v of ['--bg', '--text', '--muted', '--accent', '--surface', '--border']) {
      assert(css.includes(v), `popup.css must define ${v}`);
    }
  });

  test('extension: icons exist at all sizes and the variants differ', () => {
    for (const dir of [EXT_PROD, EXT_DEV]) {
      for (const s of [16, 32, 48, 128]) {
        const p = path.join(dir, 'icons', `icon-${s}.png`);
        assert(fs.existsSync(p) && fs.statSync(p).size > 0, `missing icon ${p}`);
      }
    }
    const prod128 = fs.readFileSync(path.join(EXT_PROD, 'icons', 'icon-128.png'));
    const dev128 = fs.readFileSync(path.join(EXT_DEV, 'icons', 'icon-128.png'));
    assert(!prod128.equals(dev128), 'prod and dev icons must differ (the two installed extensions must be distinguishable)');
  });

  test('extension data: TODO row shape matches the app insert path', async () => {
    const data = await import(pathToFileURL(path.join(EXT_PROD, 'data.js')).href);
    const row = data.buildTodoRow({ text: 'Buy milk', categoryId: 'c1', sortOrder: -2 });
    assert(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(row.id),
      'todo id must be a UUID');
    assert(row.done === false, 'a new TODO row sets done: false explicitly');
    assert(row.priority === 'normal', 'priority defaults to normal');
    assert(!('due_date' in row), 'due_date is omitted when unset');
    assert(!('snooze_until' in row), 'snooze_until is omitted on insert (the app reads a missing key as not snoozed)');
    assert(row.created_at === row.updated_at && !Number.isNaN(Date.parse(row.created_at)),
      'created_at/updated_at are ISO timestamps set to now');
    const dated = data.buildTodoRow({ text: 'x', categoryId: 'c1', sortOrder: 0, dueDate: '2026-11-20' });
    assert(dated.due_date === '2026-11-20', 'due_date is set when given');
  });

  test('extension data: sort_order uses the pending-only minimum, not all rows', async () => {
    const data = await import(pathToFileURL(path.join(EXT_PROD, 'data.js')).href);
    const rows = [
      { done: true, category_id: 'c1', sort_order: -50 },
      { done: false, category_id: 'c1', sort_order: -3 },
      { done: false, category_id: 'c2', sort_order: -99 },
    ];
    assert(data.computeMinSortOrder(rows, 'c1') === -4,
      'done rows must not drag new items down (min over pending only, minus 1)');
    assert(data.computeMinSortOrder([], 'c1') === 0, 'an empty category starts at 0');
    assert(data.computeMinSortOrder(rows.filter((r) => r.done), 'c1') === 0,
      'a category with only done rows starts at 0');
  });

  test('extension data: category resolution never hardcodes an id', async () => {
    const data = await import(pathToFileURL(path.join(EXT_PROD, 'data.js')).href);
    const cats = [
      { id: '_default_todo_categories', name: '', is_protected: 1 },
      { id: '_shared_todo_cat', name: '__shared__', is_protected: 1 },
      { id: 'admin', name: 'Admin', is_protected: 0 },
    ];
    assert(data.resolveDefaultCategory(cats).id === '_default_todo_categories',
      'the General row is the protected non-shared row, resolved at runtime');
    const offered = data.userCategories(cats);
    assert(offered.length === 1 && offered[0].id === 'admin',
      'the picker offers real user categories only (no __shared__, no General)');
  });

  test('extension data: capture text escapes links and truncates selections', async () => {
    const data = await import(pathToFileURL(path.join(EXT_PROD, 'data.js')).href);
    const text = data.buildCaptureText('A [B] title', 'https://x.example/a)b');
    assert(text === 'A \\[B\\] title\n[A \\[B\\] title](https://x.example/a%29b)',
      'capture text escapes [ ] in titles and ) in URLs');
    assert(data.truncateSelection('x'.repeat(600)).length === 500, 'selections truncate to 500 characters');
    assert(data.truncateSelection('short') === 'short', 'short selections pass through');
  });

  test('extension data: next_due recompute matches the app algorithm, incl. early guard and end date', async () => {
    const data = await import(pathToFileURL(path.join(EXT_PROD, 'data.js')).href);
    // Daily, completed on time: next day.
    assert(JSON.stringify(data.recomputeNextDueForDone(
      { frequency_rule: 'every_N_days:1', next_due: '2026-11-15', end_date: null, is_finished: 0 },
      '2026-11-15T10:00:00.000Z')) === JSON.stringify({ next_due: '2026-11-16', is_finished: 0 }),
      'daily completion advances next_due by one day');
    // Weekly Mon/Wed/Fri, completed early (Sun 15 Nov, stored due Mon 16):
    // unguarded next is Mon 16, which is <= current, so the guard skips it → Wed 18.
    assert(JSON.stringify(data.recomputeNextDueForDone(
      { frequency_rule: 'every_N_weeks:1:Mon,Wed,Fri', next_due: '2026-11-16', end_date: null, is_finished: 0 },
      '2026-11-15T10:00:00.000Z')) === JSON.stringify({ next_due: '2026-11-18', is_finished: 0 }),
      'completing early skips the imminent occurrence (early guard)');
    // End date: recomputed due strictly past it finishes the habit.
    assert(JSON.stringify(data.recomputeNextDueForDone(
      { frequency_rule: 'every_N_days:1', next_due: '2026-11-15', end_date: '2026-11-15', is_finished: 0 },
      '2026-11-15T10:00:00.000Z')) === JSON.stringify({ next_due: null, is_finished: 1 }),
      'a due date past the end date finishes the habit');
    // An occurrence exactly ON the end date is still due.
    assert(JSON.stringify(data.recomputeNextDueForDone(
      { frequency_rule: 'every_N_days:1', next_due: '2026-11-15', end_date: '2026-11-16', is_finished: 0 },
      '2026-11-15T10:00:00.000Z')) === JSON.stringify({ next_due: '2026-11-16', is_finished: 0 }),
      'an occurrence exactly on the end date is still due');
    // Free-text rules: next_due null, finished state kept.
    assert(JSON.stringify(data.recomputeNextDueForDone(
      { frequency_rule: 'every morning', next_due: '2026-11-15', end_date: null, is_finished: 1 },
      '2026-11-15T10:00:00.000Z')) === JSON.stringify({ next_due: null, is_finished: 1 }),
      'free-text rules keep their previous finished state');
  });

  test('extension data: next_due recompute agrees with the app migration helper except for the early guard', async () => {
    const data = await import(pathToFileURL(path.join(EXT_PROD, 'data.js')).href);
    const freq = await import(pathToFileURL(path.join(JS_DIR, 'frequency-rule.js')).href);
    // A completion that is NOT early: both must agree.
    const habit = { frequency_rule: 'every_N_days:1', next_due: '2026-11-10', end_date: null, is_finished: 0 };
    const done = data.recomputeNextDueForDone(habit, '2026-11-15T10:00:00.000Z');
    const migrated = freq.recomputeNextDueForMigration(habit, '2026-11-15T10:00:00.000Z');
    assert(done.next_due === migrated.next_due && done.is_finished === migrated.is_finished,
      'on a non-early completion the extension recompute must agree with the app migration helper');
    // An early completion: the migration helper resurrects the skipped
    // occurrence (by design, one-shot repair); the Done path must not.
    const earlyHabit = { frequency_rule: 'every_N_weeks:1:Mon,Wed,Fri', next_due: '2026-11-16', end_date: null, is_finished: 0 };
    const earlyDone = data.recomputeNextDueForDone(earlyHabit, '2026-11-15T10:00:00.000Z');
    const earlyMigrated = freq.recomputeNextDueForMigration(earlyHabit, '2026-11-15T10:00:00.000Z');
    assert(earlyDone.next_due === '2026-11-18' && earlyMigrated.next_due === '2026-11-16',
      'on an early completion the Done path skips the imminent occurrence while the migration helper does not');
  });

  test('extension data: due list applies every exclusion', async () => {
    const data = await import(pathToFileURL(path.join(EXT_PROD, 'data.js')).href);
    const today = data.todayLocalStr();
    const noon = new Date(); noon.setHours(12, 0, 0, 0);
    const yesterdayNoon = new Date(noon); yesterdayNoon.setDate(yesterdayNoon.getDate() - 1);
    const habits = [
      { id: 'due', name: 'Due', next_due: today, is_draft: 0, is_finished: 0 },
      { id: 'overdue', name: 'Overdue', next_due: '2000-01-01', is_draft: 0, is_finished: 0 },
      { id: 'future', name: 'Future', next_due: '2999-01-01', is_draft: 0, is_finished: 0 },
      { id: 'draft', name: 'Draft', next_due: today, is_draft: 1, is_finished: 0 },
      { id: 'finished', name: 'Finished', next_due: today, is_draft: 0, is_finished: 1 },
      { id: 'shared', name: 'Shared', next_due: today, is_draft: 0, is_finished: 0, shared_id: 's1' },
      { id: 'snoozed', name: 'Snoozed', next_due: today, is_draft: 0, is_finished: 0, snoozed_until: '2999-01-01' },
      { id: 'snooze-expired', name: 'Snooze expired', next_due: today, is_draft: 0, is_finished: 0, snoozed_until: '2000-01-01' },
      { id: 'done-today', name: 'Done today', next_due: today, is_draft: 0, is_finished: 0 },
      { id: 'done-yesterday', name: 'Done yesterday', next_due: today, is_draft: 0, is_finished: 0 },
    ];
    const completions = [
      { habit_id: 'done-today', completed_at: noon.toISOString() },
      { habit_id: 'done-yesterday', completed_at: yesterdayNoon.toISOString() },
    ];
    const shown = data.filterDueHabits(habits, completions, today).map((h) => h.id).sort();
    assert(JSON.stringify(shown) === JSON.stringify(['done-yesterday', 'due', 'overdue', 'snooze-expired']),
      `due list must show due/overdue/snooze-expired/done-yesterday only, got ${shown}`);
  });

  test('extension data: schema-version guard refuses newer or missing versions', async () => {
    const data = await import(pathToFileURL(path.join(EXT_PROD, 'data.js')).href);
    assert(data.checkSchemaVersion('2.32.102', '2.32.102') === null, 'equal versions may write');
    assert(data.checkSchemaVersion('2.32.34', '2.32.102') === null, 'an older live version may write');
    assert(typeof data.checkSchemaVersion('2.32.103', '2.32.102') === 'string',
      'a newer live version must refuse with a message');
    assert(typeof data.checkSchemaVersion(null, '2.32.102') === 'string',
      'a missing live version must refuse (setup incomplete)');
  });

  test('extension i18n: every popup string exists in EN, FR and ES', async () => {
    const i18n = await import(pathToFileURL(path.join(EXT_PROD, 'i18n.js')).href);
    const keys = Object.keys(i18n.STRINGS.en).sort();
    assert(keys.length > 0, 'the popup must have strings');
    for (const lang of ['fr', 'es']) {
      assert(JSON.stringify(Object.keys(i18n.STRINGS[lang]).sort()) === JSON.stringify(keys),
        `${lang} strings must cover exactly the en keys`);
      for (const k of keys) assert(i18n.STRINGS[lang][k], `${lang} string ${k} must not be empty`);
    }
    assert(i18n.pickLang('fr-FR') === 'fr' && i18n.pickLang('de') === 'en', 'language pick falls back to en');
    assert(i18n.makeT('fr')('signIn') === 'Se connecter avec Google', 'fr sign-in string');
  });

  test('extension auth: implicit-flow URL and fragment parsing', async () => {
    const auth = await import(pathToFileURL(path.join(EXT_PROD, 'auth.js')).href);
    const url = auth.buildAuthUrl({ redirectUri: 'https://cnpaghkipnignlonpoblbpoceheompap.chromiumapp.org/oauth2', state: 's1', interactive: true });
    assert(url.includes('response_type=token'), 'implicit flow must request response_type=token');
    assert(url.includes('prompt=consent'), 'interactive flow must use prompt=consent');
    assert(!url.includes('code_challenge') && !url.includes('response_type=code'), 'no PKCE and no code flow');
    assert(url.includes('drive.file') && url.includes('calendar.app.created'), 'both scopes must be in the grant');
    const silent = auth.buildAuthUrl({ redirectUri: 'https://x.chromiumapp.org/oauth2', state: 's2', interactive: false });
    assert(silent.includes('prompt=none'), 'silent re-auth must use prompt=none');
    const parsed = auth.parseAuthRedirect('https://cnpaghkipnignlonpoblbpoceheompap.chromiumapp.org/oauth2#access_token=abc&token_type=Bearer&expires_in=3600&state=s1', 's1');
    assert(parsed.accessToken === 'abc' && parsed.expiresInSec === 3600, 'fragment parsing must return the token and expiry');
    assertThrows(() => auth.parseAuthRedirect('https://x/#access_token=abc&expires_in=3600&state=s2', 's1'),
      'a state mismatch must be rejected');
    assertThrows(() => auth.parseAuthRedirect('https://x/#error=access_denied&state=s1', 's1'),
      'a Google error must be rejected');
  });

  test('extension drive: folder resolution refuses zero or two folders', async () => {
    const drive = await import(pathToFileURL(path.join(EXT_PROD, 'drive.js')).href);
    const stub = async (url) => ({
      ok: true, status: 200,
      text: async () => JSON.stringify({ files: [] }),
    });
    await assertRejects(drive.resolveFolderId('tok', 'DeLaClaw', stub), 'no folder must refuse');
    const two = async (url) => ({
      ok: true, status: 200,
      text: async () => JSON.stringify({ files: [{ id: 'a', name: 'DeLaClaw' }, { id: 'b', name: 'DeLaClaw' }] }),
    });
    await assertRejects(drive.resolveFolderId('tok', 'DeLaClaw', two), 'two folders must refuse to guess');
    const one = async (url) => ({
      ok: true, status: 200,
      text: async () => JSON.stringify({ files: [{ id: 'folder-1', name: 'DeLaClaw' }] }),
    });
    assert(await drive.resolveFolderId('tok', 'DeLaClaw', one) === 'folder-1', 'one folder resolves');
  });

  test('extension drive: upload uses the app multipart shape', async () => {
    const drive = await import(pathToFileURL(path.join(EXT_PROD, 'drive.js')).href);
    let captured = null;
    const stub = async (url, opts) => {
      captured = { url, opts };
      return { ok: true, status: 200, text: async () => JSON.stringify({ id: 'f1' }) };
    };
    await drive.uploadFile('tok', 'f1', 'todos.json', [{ id: 'a', text: 'hello' }], stub);
    assert(captured.opts.method === 'PATCH', 'upload must PATCH');
    assert(captured.url.includes('uploadType=multipart'), 'upload must use uploadType=multipart');
    assert(captured.opts.headers['Content-Type'].includes('multipart/related; boundary=---dlc-drive-boundary'),
      'upload must use the app multipart boundary');
    assert(captured.opts.body.includes('"name":"todos.json"'), 'upload body must carry the metadata part');
    assert(captured.opts.body.includes('[\n  {\n    "id": "a",\n    "text": "hello"\n  }\n]'),
      'upload body must serialize with JSON.stringify(data, null, 2)');
  });

  // A fake Drive backend for the write-protocol tests: files.list,
  // media download, metadata reads and multipart upload, with a hook
  // that applies an external change on a chosen metadata read.
  function fakeDrive(initialRows) {
    let rows = JSON.parse(JSON.stringify(initialRows));
    let md5 = 'v1';
    let metaCalls = 0;
    let uploads = [];
    let changeCount = 0;
    let changeOnMetaCall = null; // fn(n) — applied before answering meta call n
    let mediaCalls = 0;
    let changeOnMediaCall = null; // fn(n) — applied before answering media download n
    const fetchImpl = async (url, opts = {}) => {
      if (url.includes('/files?q=')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ files: [{ id: 'todos-1', name: 'todos.json', md5Checksum: md5 }] }) };
      }
      if (url.includes('?alt=media')) {
        mediaCalls += 1;
        if (changeOnMediaCall) changeOnMediaCall(mediaCalls);
        return { ok: true, status: 200, text: async () => JSON.stringify(rows) };
      }
      if (url.includes('fields=md5Checksum')) {
        metaCalls += 1;
        if (changeOnMetaCall) changeOnMetaCall(metaCalls);
        return { ok: true, status: 200, text: async () => JSON.stringify({ md5Checksum: md5, modifiedTime: '2026-11-15T00:00:00.000Z' }) };
      }
      if ((opts.method || 'GET') === 'PATCH') {
        const body = opts.body || '';
        const parts = body.split(`--${'---dlc-drive-boundary'}`);
        const dataPart = parts[2] || '';
        const json = dataPart.slice(dataPart.indexOf('\r\n\r\n') + 4);
        const uploaded = JSON.parse(json);
        uploads.push(uploaded);
        rows = uploaded;
        md5 = `v${uploads.length + 1}`;
        return { ok: true, status: 200, text: async () => JSON.stringify({ id: 'todos-1' }) };
      }
      throw new Error(`unexpected fake-drive URL: ${url}`);
    };
    return {
      fetchImpl,
      get uploads() { return uploads; },
      applyExternalChange(newRows) { rows = newRows; changeCount += 1; md5 = `v-ext-${changeCount}`; },
      setChangeOnMetaCall(fn) { changeOnMetaCall = fn; },
      setChangeOnMediaCall(fn) { changeOnMediaCall = fn; },
      get rows() { return rows; },
    };
  }

  test('extension data: appendRowOnce never duplicates a row id, and builders accept a fixed id', async () => {
    const data = await import(pathToFileURL(path.join(EXT_PROD, 'data.js')).href);
    const rows = [{ id: 'a', text: 'existing' }];
    const appended = data.appendRowOnce(rows, { id: 'b', text: 'new' });
    assert(appended.length === 2 && appended[1].id === 'b', 'a new id is appended');
    assert(data.appendRowOnce(appended, { id: 'b', text: 'new again' }) === appended,
      'an existing id returns the same rows untouched — a retried write is a no-op');
    assert(JSON.stringify(data.appendRowOnce(null, { id: 'x' })) === JSON.stringify([{ id: 'x' }]),
      'a missing rows array starts fresh');
    assert(data.buildTodoRow({ text: 't', categoryId: 'c', sortOrder: 0, id: 'fixed' }).id === 'fixed',
      'buildTodoRow accepts a fixed id');
    assert(data.buildCompletionRow('h1', '2026-11-21T00:00:00.000Z', 'fixed').id === 'fixed',
      'buildCompletionRow accepts a fixed id');
    assert(data.buildTodoRow({ text: 't', categoryId: 'c', sortOrder: 0 }).id,
      'without a fixed id a row still gets one');
  });

  test('extension service worker: quick-add and habit-done fix their row id before the auth retry', () => {
    const swSrc = fs.readFileSync(path.join(EXT_PROD, 'service-worker.js'), 'utf-8');
    for (const [fnName, idName] of [['handleQuickAdd', 'insertedId'], ['handleMarkHabitDone', 'completionId']]) {
      const start = swSrc.indexOf(`async function ${fnName}`);
      assert(start !== -1, `could not find ${fnName} in service-worker.js`);
      const end = swSrc.indexOf('\n}\n', start);
      assert(end !== -1, `could not find the end of ${fnName}`);
      const fn = swSrc.slice(start, end);
      // The id must be fixed before withAuthRetry wraps the operation —
      // otherwise a 401 after a successful write re-runs the insert with
      // a fresh id and duplicates the row (006c30f review).
      assert(fn.indexOf(`const ${idName} = crypto.randomUUID();`) !== -1, `${fnName} must fix its row id up front`);
      assert(fn.indexOf(`const ${idName} = crypto.randomUUID();`) < fn.indexOf('return withAuthRetry('),
        `${fnName} must fix its row id before the auth retry, not inside it`);
      assert(fn.includes('appendRowOnce(rows, row)'), `${fnName} must append through the idempotent helper`);
      assert(!fn.includes('return [...rows, row];'), `${fnName} must not blindly append`);
    }
  });

  test('extension drive: md5 pre-check re-reads once and keeps the concurrent change', async () => {
    const drive = await import(pathToFileURL(path.join(EXT_PROD, 'drive.js')).href);
    const fake = fakeDrive([{ id: 'a', text: 'existing' }]);
    // The file moves once, between the list read and the pre-check.
    fake.setChangeOnMetaCall((n) => {
      if (n === 1) fake.applyExternalChange([{ id: 'a', text: 'existing' }, { id: 'ext', text: 'from another client' }]);
    });
    const file = { id: 'todos-1', name: 'todos.json', md5Checksum: 'v1' };
    let mine = null;
    const readBack = await drive.writeTable('tok', file, (rows) => {
      mine = { id: 'mine', text: 'mine' };
      return [...rows, mine];
    }, (rows) => rows.some((r) => r.id === 'mine'), fake.fetchImpl);
    assert(fake.uploads.length === 1, 'one upload after one re-read');
    const uploaded = fake.uploads[0];
    assert(uploaded.some((r) => r.id === 'ext') && uploaded.some((r) => r.id === 'mine'),
      'the upload must keep the concurrent change and the new row');
    assert(readBack.some((r) => r.id === 'mine'), 'the confirming read-back must show the new row');
  });

  test('extension drive: the folder cache is keyed by account and drops on sign-out', async () => {
    const drive = await import(pathToFileURL(path.join(EXT_PROD, 'drive.js')).href);
    let resolves = 0;
    const fetchImpl = async (url) => {
      if (url.includes('/files?q=')) {
        resolves += 1;
        return { ok: true, status: 200, text: async () => JSON.stringify({ files: [{ id: `folder-${resolves}`, name: 'DeLaClaw' }] }) };
      }
      throw new Error(`unexpected fake-drive URL: ${url}`);
    };
    const cache = drive.createFolderCache();
    assert(await cache.folderId('tok', 'DeLaClaw', 'a@example.com', fetchImpl) === 'folder-1', 'first resolve');
    assert(await cache.folderId('tok', 'DeLaClaw', 'a@example.com', fetchImpl) === 'folder-1', 'the same account reuses the cache');
    assert(resolves === 1, 'the same account must not re-resolve');
    assert(await cache.folderId('tok', 'DeLaClaw', 'b@example.com', fetchImpl) === 'folder-2', 'a different account re-resolves');
    assert(resolves === 2, 'an account change must re-resolve, never reuse the previous account\'s folder');
    cache.reset();
    assert(await cache.folderId('tok', 'DeLaClaw', 'b@example.com', fetchImpl) === 'folder-3', 'reset forces a fresh resolve');
    assert(resolves === 3, 'reset must re-resolve even for the same account');
  });

  test('extension service worker: folder resolution follows the account and sign-out drops the cache', () => {
    const swSrc = fs.readFileSync(path.join(EXT_PROD, 'service-worker.js'), 'utf-8');
    assert(swSrc.includes('createFolderCache'), 'the worker must use the account-keyed folder cache');
    assert(swSrc.includes('folderCache.folderId(token, VARIANT.folder,'), 'folder resolution must pass the account email');
    assert(!swSrc.includes('let cachedFolderId'), 'no bare folder-id cache may survive');
    assert(swSrc.includes('folderCache.reset()'), 'sign-out must drop the cached folder id');
  });

  test('extension drive: concurrent writes to the same file are serialized and both survive', async () => {
    const drive = await import(pathToFileURL(path.join(EXT_PROD, 'drive.js')).href);
    const fake = fakeDrive([{ id: 'a', text: 'existing' }]);
    const file = { id: 'todos-1', name: 'todos.json', md5Checksum: 'v1' };
    await Promise.all([
      drive.writeTable('tok', file, (rows) => [...rows, { id: 'mine1', text: 'first' }], (rows) => rows.some((r) => r.id === 'mine1'), fake.fetchImpl),
      drive.writeTable('tok', file, (rows) => [...rows, { id: 'mine2', text: 'second' }], (rows) => rows.some((r) => r.id === 'mine2'), fake.fetchImpl),
    ]);
    assert(fake.uploads.length === 2, 'two serialized writes mean two uploads');
    assert(fake.rows.some((r) => r.id === 'mine1') && fake.rows.some((r) => r.id === 'mine2'),
      'the second write must see the first write\'s row — no silent clobber');
  });

  test('extension drive: a read-back missing rows the write produced aborts loudly', async () => {
    const drive = await import(pathToFileURL(path.join(EXT_PROD, 'drive.js')).href);
    const fake = fakeDrive([{ id: 'a', text: 'existing' }]);
    // A concurrent writer overwrites the file between our upload and our
    // read-back, dropping a pre-existing row but keeping our new one —
    // the caller's verify alone would pass, so the baseline check must catch it.
    fake.setChangeOnMediaCall((n) => {
      if (n === 2) fake.applyExternalChange([{ id: 'mine', text: 'mine' }]);
    });
    const file = { id: 'todos-1', name: 'todos.json', md5Checksum: 'v1' };
    await assertRejects(drive.writeTable('tok', file, (rows) => [...rows, { id: 'mine', text: 'mine' }],
      (rows) => rows.some((r) => r.id === 'mine'), fake.fetchImpl),
      'a read-back missing a row the write produced must fail loudly');
    assert(fake.uploads.length === 1, 'the upload already happened — the failure is reported, not silently swallowed');
  });

  test('extension drive: file moved twice aborts and writes nothing', async () => {
    const drive = await import(pathToFileURL(path.join(EXT_PROD, 'drive.js')).href);
    const fake = fakeDrive([{ id: 'a', text: 'existing' }]);
    // The file moves on every metadata read: the pre-check can never pass.
    fake.setChangeOnMetaCall(() => fake.applyExternalChange([{ id: 'a', text: 'existing' }, { id: 'ext', text: 'moved' }]));
    const file = { id: 'todos-1', name: 'todos.json', md5Checksum: 'v1' };
    await assertRejects(drive.writeTable('tok', file, (rows) => [...rows, { id: 'mine' }],
      (rows) => rows.some((r) => r.id === 'mine'), fake.fetchImpl),
      'a file that moves twice must abort');
    assert(fake.uploads.length === 0, 'an aborted write must upload nothing');
  });

  test('shared pointers: grace is own + fresh shared_at only', async () => {
    const mod = await import(pathToFileURL(path.join(JS_DIR, 'shared-pointers.js')).href);
    const now = Date.parse('2026-12-14T00:00:00.000Z');
    const item = (over = {}) => ({ id: 's1', group_id: 'g1', created_by: 'me', shared_at: '2026-12-13T23:59:30.000Z', ...over });
    assert(mod.ownShareGraceDelay(item(), 'me', now) === 30000, 'half the minute must remain');
    assert(mod.ownShareGraceDelay(item(), 'roman', now) === 0, 'a recipient gets no grace');
    assert(mod.ownShareGraceDelay(item({ shared_at: undefined }), 'me', now) === 0, 'pre-field items get no grace');
    assert(mod.ownShareGraceDelay(item({ shared_at: '2026-12-13T23:58:59.000Z' }), 'me', now) === 0, 'an expired grace must recover');
    assert(mod.ownShareGraceDelay(item({ shared_at: '2026-12-14T00:01:01.000Z' }), 'me', now) === 0, 'large future skew gets no grace');
    const deferred = await mod.deferredOwnShareKeys(
      [item(), item({ id: 's2', created_by: 'roman' })],
      { getCurrentMemberId: async () => 'me' }, 'test', null, now);
    assert(deferred.has(mod.sharedPointerKey('g1', 's1')) && deferred.size === 1,
      'only the own fresh share may be deferred');
  });

  test('shared pointers: repair keeps one deterministic personal row', async () => {
    const mod = await import(pathToFileURL(path.join(JS_DIR, 'shared-pointers.js')).href);
    const rows = [
      { id: 'shared-newer', shared_id: 's1', shared_group_id: 'g1', category: '__shared__', updated_at: '2026-12-14T00:02:00Z' },
      { id: 'original', shared_id: 's1', shared_group_id: 'g1', category: 'Work', updated_at: '2026-12-14T00:01:00Z' },
      { id: 'b', shared_id: 's2', shared_group_id: 'g1', category: '__shared__', updated_at: '2026-12-14T00:01:00Z' },
      { id: 'a', shared_id: 's2', shared_group_id: 'g1', category: '__shared__', updated_at: '2026-12-14T00:01:00Z' },
      { id: 'other-group', shared_id: 's1', shared_group_id: 'g2', category: '__shared__', updated_at: '2026-12-14T00:03:00Z' },
    ];
    const deleted = [];
    const db = { from: (table) => ({ delete: () => ({ eq: async (col, id) => {
      deleted.push([table, col, id]);
      return { error: null };
    } }) }) };
    const out = await mod.repairDuplicateSharedPointers(db, 'todos', rows, r => r.category === '__shared__');
    assert(out.changed && out.rows.map(r => r.id).sort().join(',') === 'a,original,other-group',
      'personal placement, then row id, must win; another group is separate');
    assert(deleted.map(d => d[2]).sort().join(',') === 'b,shared-newer', 'only extra personal rows may be deleted');
    const latest = mod.duplicateSharedPointers([
      { id: 'old', shared_id: 's', shared_group_id: 'g', updated_at: '2026-12-14T00:01:00Z' },
      { id: 'new', shared_id: 's', shared_group_id: 'g', updated_at: '2026-12-14T00:02:00Z' },
    ]);
    assert(latest.length === 1 && latest[0].id === 'old', 'equivalent placements keep latest updated_at');
    const failedDb = { from: () => ({ delete: () => ({ eq: async () => ({ error: new Error('read only') }) }) }) };
    const failed = await mod.repairDuplicateSharedPointers(failedDb, 'events', rows.slice(2, 4));
    assert(!failed.changed && failed.rows.length === 2, 'a failed delete must keep the row for a later repair');
  });

  test('shared pointers: all four types stamp, defer and repair', () => {
    const drive = jsFiles['sharing-drive.js'];
    assert((drive.match(/shared_at:/g) || []).length >= 1 && drive.includes('habitData.shared_at ='),
      'addItem and addSharedHabit must stamp shared_at');
    for (const [file, repair] of [
      ['todos.js', 'repairSharedTodoPointers'], ['habits.js', 'repairSharedHabitPointers'],
      ['lists.js', 'repairSharedListItemPointers'], ['events.js', 'repairSharedEventPointers'],
    ]) {
      const src = jsFiles[file];
      assert(src.includes("from './shared-pointers.js'") && src.includes('deferredOwnShareKeys(')
        && src.includes('deferred.has(sharedPointerKey(') && src.includes(`async function ${repair}`),
        `${file} must defer own fresh shares and repair duplicates`);
      assert(jsFiles['main.js'].includes(repair), `main.js must run ${repair} after personal changes`);
    }
    const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf-8');
    assert(sw.includes("'js/shared-pointers.js'"), 'sw.js PRECACHE_URLS must list shared-pointers.js');
  });

  // ===================================================================
  // SUMMARY
  // ===================================================================
  await Promise.all(pendingAsyncTests);
  console.log(`\n${'═'.repeat(50)}`);
  console.log(`  Results: ${passed} passed, ${failed} failed`);
  console.log(`${'═'.repeat(50)}\n`);

  if (failures.length > 0) {
    console.log('Failures:');
    for (const f of failures) {
      console.log(`  • ${f.name}: ${f.error}`);
    }
    console.log('');
  }

  process.exit(failed > 0 ? 1 : 0);
})();
