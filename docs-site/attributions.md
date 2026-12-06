# Third-Party Attributions

DeLaClaw uses the following third-party software and assets. No npm dependencies are installed at runtime. No external libraries are vendored; only Google Identity and the Google API client must remain on CDN per Google ToS (no SRI allowed).

## Libraries

### Google Identity Services
- **Library**: GIS (`accounts.google.com/gsi/client`)
- **License**: Google APIs Terms of Service
- **Source**: https://developers.google.com/identity
- **Loaded from**: `accounts.google.com/gsi/client` (must stay on CDN per ToS, documented CSP exception)
- **Purpose**: OAuth 2.0 token flow for Google Drive backend mode

### Google API Client (GAPI)
- **Library**: `apis.google.com/js/api.js`
- **License**: Google APIs Terms of Service
- **Source**: https://developers.google.com/api-client-library/javascript
- **Loaded from**: `apis.google.com` (CDN — the script loads on every page; the Picker module itself loads on demand when joining a group)
- **Purpose**: Google Picker used when joining a sharing group

## Fonts

### DM Sans
- **License**: SIL Open Font License 1.1
- **Source**: https://fonts.google.com/specimen/DM+Sans
- **Designers**: Colophon Foundry, Jonny Pinhorn, Indian Type Foundry
- **Loaded from**: `fonts.googleapis.com`
- **Purpose**: primary typeface throughout the app

### DM Mono
- **License**: SIL Open Font License 1.1
- **Source**: https://fonts.google.com/specimen/DM+Mono
- **Designers**: Colophon Foundry, Jonny Pinhorn
- **Purpose**: monospace typeface for code/paste areas (referenced in CSS font stack, falls back to system monospace)

## Icons

### Lucide
- **License**: ISC
- **Source**: https://github.com/lucide-icons/lucide
- **Purpose**: all UI icons throughout the app
- **Note**: icon SVG path data is embedded directly in `js/icons.js` (not loaded from CDN). Only a subset of the full icon set is included.

### theSVG
- **License**: MIT (codebase and tooling); individual brand icons remain trademarks of their respective owners
- **Source**: https://github.com/glincker/thesvg
- **Website**: https://thesvg.org
- **Purpose**: brand SVG icons for agent name pills (Claude, Codex, Grok, Cursor, Hermes, OpenClaw), the Google Drive backend logo, and the Google Calendar Settings icon
- **Loaded from**: `icons/brand/` (self-hosted SVG files, sourced from thesvg.org mono/default variants)

### Dashboard Icons (homarr-labs)
- **License**: MIT
- **Source**: https://github.com/homarr-labs/dashboard-icons
- **Purpose**: brand SVG icon for NanoClaw agent pill
- **Loaded from**: `icons/brand/nanoclaw.svg` (self-hosted, sourced from dashboard-icons collection)

## Analytics

### Cloudflare Web Analytics
- **Service**: Cloudflare Web Analytics (beacon)
- **License**: Cloudflare Terms of Service
- **Source**: https://www.cloudflare.com/web-analytics/
- **Loaded from**: `https://static.cloudflareinsights.com/beacon.min.js` (script tag in `index.html`); reports to `https://cloudflareinsights.com`
- **Purpose**: privacy-friendly page analytics; no cookies, no personal data collected

## Docs Site

The documentation site (`docs-site/`) uses the following libraries loaded from CDN:

### Docsify
- **Package**: `docsify` v4
- **License**: MIT
- **Source**: https://github.com/docsifyjs/docsify
- **Plugins**: search, copy-code, pagination
- **Purpose**: static documentation site generator (SPA from Markdown)

### docsify-themeable
- **Package**: `docsify-themeable`
- **License**: MIT
- **Source**: https://github.com/jhildenbiddle/docsify-themeable
- **Purpose**: theme framework for the docs site (theme-simple)

### Prism.js
- **Package**: `prismjs` v1
- **License**: MIT
- **Source**: https://github.com/PrismJS/prism
- **Purpose**: syntax highlighting in docs code blocks (JavaScript, SQL, Bash, JSON)

### Mermaid
- **Package**: `mermaid` v10
- **License**: MIT
- **Source**: https://github.com/mermaid-js/mermaid
- **Purpose**: renders flowchart and sequence diagrams in docs (sync architecture)

## Artwork

### Clawderlos (mascot)
- **Credit**: Clawderlos, the DeLaClaw mascot — designed from a drawing by Clémence Grosnit
- **Source**: original drawing by Clémence Grosnit; vector artwork built for DeLaClaw
- **Loaded from**: `screenshots/clawderlos.svg` (self-hosted, in this repository; the same credit is carried in the file itself)
- **Purpose**: project mascot shown in the README
