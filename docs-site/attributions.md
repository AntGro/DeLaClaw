# Third-Party Attributions

DeLaClaw uses the following third-party software and assets. No npm dependencies are installed at runtime and no external libraries are vendored into the app. The app itself loads five things from outside its own origin: Google Identity Services and the Google API client, which must remain on Google's CDN per Google ToS (no SRI allowed); DM Sans from Google Fonts (`fonts.googleapis.com`, font files from `fonts.gstatic.com`); the Cloudflare Web Analytics beacon (`static.cloudflareinsights.com`); and — only on demand, the first time the user taps Speak in a text revision session — the tinyasr speech-recognition engine and models from DeLaClaw's own GitHub Pages asset repo (`antgro.github.io/delaclaw-asr-assets`) and — only on demand, when the user selects the Pocket engine for the full audio run and confirms its first-use download — the Pocket TTS model and the ONNX Runtime Web runtime from DeLaClaw's own GitHub Pages asset repo (`antgro.github.io/delaclaw-asr-assets`). Everything else in the app is self-hosted or embedded. The documentation site is separate and loads its libraries from jsDelivr and its fonts from Google Fonts (see Docs Site below).

## Libraries

### Google Identity Services
- **Library**: GIS (`accounts.google.com/gsi/client`)
- **License**: Google APIs Terms of Service
- **Source**: https://developers.google.com/identity
- **Loaded from**: `accounts.google.com/gsi/client` (must stay on CDN per ToS, documented CSP exception)
- **Purpose**: OAuth 2.0 token flow for Google Drive backend mode

### tinyasr
- **Library**: tinyasr (WebAssembly speech-recognition library and quantized INT4 models; voice activity detection uses Silero VAD, MIT)
- **License**: Apache License 2.0
- **Source**: https://github.com/dkaraush/tinyasr
- **Loaded from**: `antgro.github.io/delaclaw-asr-assets` (DeLaClaw's own GitHub Pages asset repo, holding a verbatim copy of the upstream files) — on demand only, when the user first uses Speak in text revision; the engine (~1 MB) and one model pack per dictation language (French, or the shared English/Spanish pack, ~31 MB each) are then cached on the device in Cache Storage. The app pins the SHA-256 of every fetched file (the pins were cross-checked against the upstream git blobs) and refuses to run bytes that do not match. Nothing is loaded at app startup, and recognition runs entirely on-device: no audio leaves the device.
- **Purpose**: optional speech recognition for the "Speak your lines" check in text revision (Memory)

### Pocket TTS
- **Library**: Pocket TTS (Kyutai's small text-to-speech model: a flow-matching language model over Mimi latents), in the per-language ONNX bundle published by justdataplz (`pocket-tts-web`), with ONNX Runtime Web 1.20.0 as the inference runtime
- **License**: Pocket TTS code MIT (Kyutai Labs); model weights CC BY 4.0; the bundle CC BY 4.0. Preset voices: estelle (French) and lola (Spanish) are Kyutai recordings released CC0; alba (English) CC BY 4.0 (Kyutai); jane, george and michael (English) are from the VCTK corpus, CC BY 4.0. French additionally ships eight voices converted from Kyutai's gated-repo French embeddings (CC BY 4.0): charles (VCTK p254), anna (VCTK p228), paul (VCTK p259), jane (VCTK p339), fantine (VCTK p244), eponine (VCTK p262) and vera (VCTK p229), all CC BY 4.0, and daan (CML-TTS NL, CC BY 4.0). ONNX Runtime Web is MIT (Microsoft). The bundle derives from `kyutai/pocket-tts-without-voice-cloning` — the checkpoint whose weights carry no voice encoder — so the engine can only ever speak with these preset voices; no voice cloning is possible or offered.
- **Source**: https://github.com/kyutai-labs/pocket-tts · https://huggingface.co/justdataplz/pocket-tts-web · https://www.npmjs.com/package/onnxruntime-web
- **Loaded from**: `antgro.github.io/delaclaw-asr-assets` (DeLaClaw's own GitHub Pages asset repo, holding a verbatim copy of the upstream bundle and runtime files) — on demand only, after the user selects the Pocket engine in the full audio run and confirms the first-use download (the model: one language at a time, about 113–139 MB, plus the runtime, about 11 MB); the files are then cached on the device in Cache Storage. The app pins the SHA-256 of every fetched file and refuses to run bytes that do not match; the runtime is fetched as data bytes and only ever executed inside a worker created by the app, never as a page script. Nothing is loaded at app startup, and synthesis runs entirely on-device: no text or audio leaves the device.
- **Purpose**: optional alternative speech synthesis for the full audio run in text revision (Memory), alongside the device's built-in voices (the default)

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
- **Loaded from**: `fonts.googleapis.com` (stylesheet; font files from `fonts.gstatic.com`) in both the app and the docs site
- **Purpose**: primary typeface throughout the app. A subset of the variable font is also embedded (data-URI) in the generated tab replicas (`screenshots/lists.svg`, `screenshots/todos.svg`, `screenshots/habits.svg`, `screenshots/today.svg`, `screenshots/calendar.svg`, `screenshots/memory.svg`, `screenshots/settings.svg`, `screenshots/revision.svg`, `screenshots/revision-text.svg`, `screenshots/revision-text-plain.svg`) and their iPhone counterparts (`screenshots/lists-iphone.svg`, `screenshots/todos-iphone.svg`, `screenshots/habits-iphone.svg`, `screenshots/today-iphone.svg`, `screenshots/calendar-iphone.svg`, `screenshots/memory-iphone.svg`, `screenshots/settings-iphone.svg`, `screenshots/revision-iphone.svg`, `screenshots/revision-text-iphone.svg`, `screenshots/revision-text-plain-iphone.svg`, rendered at 402×874 in the app's narrow-screen layout), plus scrolling variants of the six page replicas (`screenshots/lists-scroll.svg`, `screenshots/todos-scroll.svg`, `screenshots/habits-scroll.svg`, `screenshots/today-scroll.svg`, `screenshots/calendar-scroll.svg`, `screenshots/memory-scroll.svg`, SMIL-animated on a 1440×900 viewport with the header pinned, except the calendar, whose month fits the screen and so has nowhere to travel) and a phone-viewport scrolling variant of the Today replica (`screenshots/today-scroll-iphone.svg`, 402×874), guided tours (`screenshots/tour.svg` and `screenshots/tour-iphone.svg`, the page replicas composed by a scripted action list) and an animated text-revision replica (`screenshots/revision-text-anim.svg` and `screenshots/revision-text-anim-iphone.svg`, the masked lines revealing in order on a loop) so they render in the real typeface on any machine

### DM Mono
- **License**: SIL Open Font License 1.1
- **Source**: https://fonts.google.com/specimen/DM+Mono
- **Designers**: Colophon Foundry, Jonny Pinhorn
- **Loaded from**: not loaded by the app at all — `index.html` requests DM Sans only, so the `'DM Mono', monospace` stacks in `style.css` (setup fields, code and paste areas, the environment badge) use a locally installed DM Mono if the device has one and otherwise fall back to system monospace. The documentation site does load it, from `fonts.googleapis.com` (`docs-site/index.html`, alongside DM Sans)
- **Purpose**: monospace typeface for code/paste areas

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

### LLM service brand marks
- **Marks**: ChatGPT (OpenAI), Claude (Anthropic), Mistral, Muse (Meta)
- **License**: trademarks of their respective owners; used only to label links to those services, with no affiliation or endorsement implied
- **Loaded from**: embedded — inline SVG path data in `js/llm-services.js`, not fetched from the services and not in `icons/brand/`
- **Purpose**: the service buttons in the batch/AI import flows, where the user copies a prompt to an external LLM chat and pastes the result back. No API is called and no key is involved

## Analytics

### Cloudflare Web Analytics
- **Service**: Cloudflare Web Analytics (beacon)
- **License**: Cloudflare Terms of Service
- **Source**: https://www.cloudflare.com/web-analytics/
- **Loaded from**: `https://static.cloudflareinsights.com/beacon.min.js` (script tag in `index.html`); reports to `https://cloudflareinsights.com`
- **Purpose**: privacy-friendly page analytics; no cookies, no personal data collected

## Docs Site

The documentation site (`docs-site/`) uses the following libraries loaded from the jsDelivr CDN (`cdn.jsdelivr.net`), plus DM Sans and DM Mono from Google Fonts. None of this is loaded by the app:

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
- **Loaded from**: `screenshots/clawderlos.svg` (self-hosted, in this repository; the same credit is carried in the file itself); the announcements group's avatar is `icons/clawderlos.svg`, a static cut of the same artwork (animation removed, paths optimised)
- **Purpose**: project mascot shown in the README and as the announcements group's avatar
