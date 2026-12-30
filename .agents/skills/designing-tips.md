# Designing Announcements Tips — Agent Skill

Use when adding a tip to the built-in Announcements group, or editing an existing tip's text or scene. Tips live in `js/announcements.js`; the view that renders them is the Groups tips subview (`js/groups.js`).

## Where a tip lives

- Content is **bundled** in `js/announcements.js` — no fetch; a tip ships with a release, like the announcements themselves.
- A tip is one entry in `TIPS`: `{ id, scene, title: {en, fr, es}, text: {en, fr, es} }`, plus a scene builder dispatched by `tipSceneSvg(scene, variant, labels)`. Scene labels are bundled per-language objects too — tip text does not go through `t()`.
- Every scene is drawn twice: a desktop variant (`viewBox="0 0 660 452"`) and a phone variant (shared phone frame, cropped — see below). Both variants depict the same beats.
- AGENTS.md §7: adding a feature or changing an interaction means checking, in the same commit, whether a tip should be added or an existing tip's simulation updated. A tip whose depicted UI no longer matches the app is a stale surface.

## Ground the feature first

- Read the real implementation before writing the text or the scene. Use the labels the UI actually shows, the real flow, in the real order.
- **Show the prerequisites, including ones outside the feature's own surface.** If an effect only exists because the user first switched something on elsewhere (a gate in Settings > General, a mode, an enrolment), the scene must depict that step — a scene that shows the effect without the enablement teaches a flow that doesn't exist.
- Scope claims exactly: which tabs/surfaces carry the feature, what is conditional (and on what), what the numbers are (windows, limits, durations). If the text says "always" or "never", the code must do it always or never.

## Tip text: short structured blocks

- Tip copy is glanceable or it is unread. Write **short blocks, one idea each**, separated by a blank line (`\n\n` in the bundled string) — the card renders each block as its own paragraph. Never one long paragraph that packs scope, mechanism, reveal and caveats into a single blob.
- Length guide, from the shipped tips: a simple tip runs ~200–350 characters per language. A tip covering several ideas (hide + reveal + a gate) may run about twice that — split into blocks of two or three sentences each, in the order the user meets them: what it does, how to use it, how to protect or undo it.
- Condense by cutting clauses, not claims: the scope (which surfaces carry the feature) and the factual caveats (a lock is not encryption) survive every trim; connective tissue does not.
- The three languages stay parallel in length and structure — if the French needs a fourth block, the English is under-written, not the French over-written.
- **Structure inside a block** (the renderer supports a small subset — `tipInlineHtml` in `js/announcements.js`, applied by `tipTextHtml` in `js/groups.js`): a multi-step tip leads each block with a **numbered bold lead-in** (`**1. Hide**`) and may carry **one inline Lucide icon per block** via an `[icon:name]` token placed with the lead-in. Structure replaces words — it is not a licence to grow the text back into a blob.
- Icons are existing glyphs only: the token's name must exist in `js/icons.js` (`eye-off`, `eye`, `lock` are the privacy tip's). An unknown name renders as the literal token, so a typo shows in the card — check the rendered card, not just the source.
- The subset parses **after** `esc()`, on the escaped text: content can never smuggle raw HTML through it, an unmatched `**` stays literal, and a block without markers renders byte-identically to plain text — tips that don't need structure are untouched by it.

## The phone frame and the crop

- There is **one phone**: every phone scene is drawn in the same full-phone geometry, 300 units wide. Scenes differ only by their viewBox crop (the `TS_PHONE_VB_*` constants in `js/announcements.js`).
- Reframe = change the viewBox, nothing else. Never redraw, rescale or reshape the phone for a tighter shot — the result must read as a cropped view of the same phone, not a phone of a different shape. A scene diff should touch the viewBox and animation attributes only.
- Crop to the action zone: the bottom edge sits a few units past the lowest element the animation touches, short of the next card or section.
- Everything the animation moves or opens must stay inside the crop at **every** timestamp: the dragged element including its lift, tilt and shadow; displaced elements; menus, popovers, modals and OS sheets.
- All phone scenes are 300 wide, so every tip renders at identical magnification in the card by construction. Keep it that way.
- **Sheets and modals inside a phone scene are fitted from the real app's phone-width layout** — read the media-query CSS (the Settings container at ≤540px is 92vw, its close button absolute inside the top-right, its nav a horizontal row with `overflow-x: auto`), not the desktop layout shrunk. The sheet sits inside the phone screen with the app's real margins; its close button sits inside the sheet; a scrolling row clips at the sheet's inner edge — a tab cut by the sheet's edge is faithful, a tab cut by the phone's outer edge is a bug. Long languages (FR/ES) are where this breaks first: check the scene in the longest language, not just English.

## Motion: match the real dynamic

- Measure the interaction in the app code and retime the scene to the measured numbers; do not invent pacing. The drag values currently measured from `js/item-utils.js`:
  - Pickup: `LONG_PRESS_MS` = 150ms long-press, then the element is live.
  - The dragged element follows the pointer 1:1 (`transition: none`) → scene travel is **linear, constant pace**.
  - Displaced bucket chips glide on a FLIP `transform 0.25s ease`; displaced items on `transform 0.15s ease`.
  - Bucket cards settle via `animateBucketsFromSnapshot` at 600ms `ease`.
  - A drop is an **instant snap** into the placeholder's slot — no glide.
- Motion is continuous: no dwell, pause or velocity dip in the middle of a movement. Holds belong **between** UI states (before the press, after the result lands), never inside a move.
- Displaced elements start gliding when the dragged element crosses the trigger the app itself uses (the placeholder midpoint), not when the drag starts.
- Telegraphing is allowed where the real gesture is invisible at scene scale (a chip's lift and tilt, a press ring, the 150ms press stretched so it reads) — and must be declared in the scene's timeline comment, with the real value it departs from.
- Every scene carries a timeline comment listing its beats and durations and the code they were measured from, and a `.ts-static` still that `prefers-reduced-motion` readers see instead of the playing layer.

## Fidelity of content

- Depict the actual state change on the **real input surface**: typing lands in the field the user really types in (the quick-add box, the modal's field), revealed character by character with discrete cursor steps — never typed into a lookalike surface.
- Render states the way the app renders them. Masked content is the fixed mask `••••••••` (`PRIVACY_MASK`, `js/privacy.js`) and the masked words never appear in the scene; dates, counts and colours the app keeps visible stay visible.
- The app draws no biometric prompt of its own: a Face ID sheet in a scene is **borrowed OS UI**, like an OS share sheet. Never invent an app-drawn dialog, menu or button the app doesn't show.
- Scene icons are Lucide paths: `TS_ICONS` in `js/announcements.js` mirrors `js/icons.js`. If a needed glyph is not in `icons.js`, say so in a comment where the path is borrowed (the `scan-face` precedent).

## Mechanics — don't rebuild them

- `js/groups.js` is data-driven: the counter, the dots and prev/next derive from `TIPS.length`; the order is `orderedTips()` — unseen first, each side keeping `TIPS` order, frozen per visit; the "I've seen this tip" checkbox is guarded by a per-tip pending set. A new tip needs **no** `groups.js` change.
- Tests pin the tip surface: the tip ids in order, the scene allowlist, and the phone crop windows in `tests/tests.js`. Adding or retiming a tip means updating those pins deliberately in the same commit, not discovering them as failures.

## Sizing in the card

- `.groups-tip-scene-svg` renders at `width: 100%; height: auto` of the tip card's content box.
- Under `@media (max-width: 640px)` the phone variant displays with `max-height: 75vh` (the SVG `meet` fit centres it, aspect intact, when the bound binds). The tallest crop binds first: before choosing a crop height, check it cannot push the tip's own text and navigation a full screen down on a short viewport.

## Verification checklist

Before committing a new or changed tip:

- [ ] Text and scene grounded in the implementation read this session — labels, flow, prerequisites, scope
- [ ] Tip text is short structured blocks (blank-line paragraphs), comparable across EN/FR/ES; any bold lead-ins / `[icon:name]` tokens use glyphs that exist in `js/icons.js` and render as icons (not raw tokens) in the live card; phone sheets and scrolling rows checked in the longest language, clipped inside the sheet
- [ ] Phone geometry untouched: the scene diff shows the viewBox and animation attributes only
- [ ] SMIL timeline stepped in Chromium and screenshotted at every beat; moving/opening elements inside the crop at every sampled timestamp
- [ ] Dark and light captures; the reduced-motion still shows a meaningful frame
- [ ] Demo tips subview run end-to-end: counter and dots correct, the seen tick persists (`announcements_state`), the new-tips pill count drops
- [ ] Probe screenshots captioned with viewport, scale and staging — a harness artefact is not a regression
- [ ] Tip pins in `tests/tests.js` updated deliberately; suite all-pass on the exact tree being committed
