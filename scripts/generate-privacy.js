#!/usr/bin/env node
/**
 * DeLaClaw privacy page generator.
 *
 * docs-site/privacy.md is the single source of the privacy policy;
 * the root privacy.html (the standalone page served at
 * delaclaw.com/privacy.html, linked from the OAuth consent screen)
 * is generated from it. Never edit privacy.html by hand — edit the
 * markdown and run this script (the pre-commit hook runs it too,
 * and the test suite fails if the committed HTML is stale).
 *
 * Supports exactly the markdown subset the policy uses: `##`
 * headings, paragraphs, `-` bullet lists (with wrapped
 * continuation lines), **bold**, `code`, and [text](url) links.
 * The markdown's `# Privacy` title is dropped (the page's <h1> is
 * the fixed "Privacy Policy") and its first paragraph becomes the
 * page subtitle.
 *
 * Run: node scripts/generate-privacy.js
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function renderInline(text) {
  let s = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Links: the URL lands in an href attribute, so it is held to the
  // same standard as user URLs in the app (AGENTS §3): scheme
  // allowlist, quotes escaped. A disallowed scheme renders as the
  // label text with no anchor.
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, url) => {
    if (!/^(https:|http:|mailto:|#|\/(?!\/))/i.test(url)) return label;
    return `<a href="${url.replace(/"/g, '&quot;')}">${label}</a>`;
  });
  return s;
}

// Parse the markdown into blocks: { type: 'h2'|'p', text } and
// { type: 'ul', items: [text] }. Continuation lines (a non-blank
// line that starts no new block) join the current paragraph or
// list item with a space.
function parseBlocks(md) {
  const blocks = [];
  let para = null;
  let list = null;
  const flush = () => {
    if (para !== null) { blocks.push({ type: 'p', text: para }); para = null; }
    if (list !== null) { blocks.push({ type: 'ul', items: list }); list = null; }
  };
  for (const raw of md.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('# ')) { flush(); continue; } // document title
    if (line.startsWith('## ')) { flush(); blocks.push({ type: 'h2', text: line.slice(3) }); continue; }
    if (line.startsWith('- ')) {
      if (para !== null) flush();
      if (list === null) list = [];
      list.push(line.slice(2));
      continue;
    }
    if (line === '') { flush(); continue; }
    if (list !== null) { list[list.length - 1] += ' ' + line; continue; }
    para = para === null ? line : para + ' ' + line;
  }
  flush();
  return blocks;
}

function renderPrivacyHtml(md) {
  const blocks = parseBlocks(md);
  if (!blocks.length || blocks[0].type !== 'p') {
    throw new Error('privacy.md must open with a paragraph (it becomes the page subtitle)');
  }
  const subtitle = renderInline(blocks[0].text);
  const body = blocks.slice(1).map(b => {
    if (b.type === 'h2') return `  <h2>${renderInline(b.text)}</h2>`;
    if (b.type === 'p') return `  <p>${renderInline(b.text)}</p>`;
    const items = b.items.map(i => `    <li>${renderInline(i)}</li>`).join('\n');
    return `  <ul>\n${items}\n  </ul>`;
  }).join('\n\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Privacy Policy — DeLaClaw</title>
<style>
  :root { --bg: #08090d; --text: #e4e4ec; --muted: #9a9aa8; --accent: oklch(0.65 0.15 264); --surface: rgba(17,19,24,0.85); }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: 'DM Sans', system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); line-height: 1.7; padding: 3rem 1.5rem; }
  main { max-width: 640px; margin: 0 auto; }
  h1 { font-size: 1.5rem; font-weight: 600; margin-bottom: 0.25rem; }
  .subtitle { color: var(--muted); font-size: 0.88rem; margin-bottom: 2.5rem; }
  h2 { font-size: 1.05rem; font-weight: 600; margin: 2rem 0 0.5rem; }
  h3 { font-size: 0.95rem; font-weight: 600; margin: 1.5rem 0 0.4rem; }
  p, li { font-size: 0.92rem; color: var(--muted); }
  ul { padding-left: 1.25rem; margin: 0.5rem 0; }
  li { margin-bottom: 0.35rem; }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
  code { font-size: 0.85em; background: rgba(255,255,255,0.06); padding: 0.15em 0.4em; border-radius: 3px; }
  .back { display: inline-block; margin-bottom: 2rem; font-size: 0.85rem; }
</style>
</head>
<body>
<main>
  <a href="/" class="back">← DeLaClaw</a>
  <h1>Privacy Policy</h1>
  <p class="subtitle">${subtitle}</p>

${body}
</main>
</body>
</html>
`;
}

if (require.main === module) {
  const md = fs.readFileSync(path.join(ROOT, 'docs-site', 'privacy.md'), 'utf-8');
  fs.writeFileSync(path.join(ROOT, 'privacy.html'), renderPrivacyHtml(md));
  console.log('✅ privacy.html — generated from docs-site/privacy.md');
}

module.exports = { renderPrivacyHtml, renderInline, parseBlocks };
