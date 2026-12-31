# Accessibility Audit

## Summary

DeLaClaw has basic accessibility support but several gaps that should be addressed. This document catalogs findings organized by severity and provides recommendations.

## What works

- **Keyboard shortcuts**: Alt+Left/Right to navigate between tabs
- **Swipe navigation**: on touch devices, swipe left/right to move to the next/previous tab (same tab order as Alt+Left/Right, wraps around). Two surfaces keep the gesture for themselves: a swipe that starts on the calendar's rendered content — the day cells, mini-months or day list, plus a small margin around them — moves to the next/previous day, week, month or year instead, and a swipe that starts on an announcements tip card steps to the next/previous tip (stopping at the first and last tip). A swipe starting anywhere else — the calendar toolbar above the grid, or the empty space below a short month's cells — switches tabs as before. Every swipe-initiated change is animated: the tip card slides, the calendar's old and new periods slide across the grid (with the grid's height easing between them where the layout lets it), and a tab switch slides the incoming view in from the swipe's side. The same actions from buttons, the tab bar or the keyboard are instant, and all of these transitions are skipped under reduced motion
- **Escape key**: closes the modals on one explicit list in `utils.js` — snooze, confirm, and the TODO, habit, birthday, event, list, category, section-delete, migration and compare modals — each through its own close function, so privacy cleanup runs. It does **not** close everything: Settings, the calendar day panel, the sharing and group dialogs, and most Memory modals (decks, texts, PAO cells and import/export) have no Escape handler and need their own close or cancel button. Practice sessions, the chunk panel, menus, pickers and inline editing handle Escape themselves
- **Form labels**: login form has proper `<label for="...">` associations
- **Search clear buttons**: have `aria-label="Clear search"`
- **Focus management**: modals auto-focus their first input on open
- **Semantic HTML**: uses `<header>`, `<button>`, `<form>`, `<label>`, `<input>`, `<select>` appropriately
- **Tab navigation buttons**: use `<button>` elements (not clickable `<div>`s)
- **Color themes**: both dark and light themes work, respecting `prefers-color-scheme`

## Critical issues

### 1. No ARIA roles on modals

Modals use `<div class="modal-overlay">` without `role="dialog"` or `aria-modal="true"`. Screen readers cannot distinguish modals from regular page content.

**Recommendation**: Add `role="dialog"` and `aria-modal="true"` to modal overlays. Add `aria-labelledby` pointing to the modal's heading.

### 2. No focus trapping in modals

When a modal is open, Tab can move focus to elements behind the modal overlay. Users can interact with the main page while a modal appears to be active.

**Recommendation**: Implement focus trapping. On modal open, restrict Tab/Shift+Tab to elements within the modal. On close, return focus to the element that triggered the modal.

### 3. Icon-only buttons without accessible names

Many action buttons contain only an SVG icon (via `lucideIcon()`) without a text label or `aria-label`. Examples:
- "Add draft" buttons in the flashcard draft deck: `<button data-action="quick-add-draft">${lucideIcon('plus', 16)}</button>`
- "Add todo" buttons in category cards
- "Add habit" quick-add buttons
- Various edit/delete action buttons in hover menus

Some buttons have `title` attributes (which provides a tooltip but is not reliably read by all screen readers).

**Recommendation**: Add `aria-label` to all icon-only buttons. The `title` attribute can remain for mouse users.

### 4. Missing alt attributes on images — fixed

The `<img>` element in the avatar cropping UI (`avatar-crop-img` in `js/avatar-crop.js`, shared by the birthday and group flows) carries `alt="Avatar preview"`. Decorative images elsewhere take an empty `alt` with `aria-hidden`. Kept here, numbered, so the rest of this list keeps its references.

## Important issues

### 5. Color contrast -- muted text

The `--muted` color is `#6c6f7e` on dark (`#08090d` background) and `#71717a` on light (`#edeeed` background).

- Dark theme: `#6c6f7e` on `#08090d` = contrast ratio ~4.0:1. Meets AA for large text but fails AA for normal text (requires 4.5:1).
- Light theme: `#71717a` on `#edeeed` = contrast ratio ~4.2:1. Also fails AA for normal text.

`--muted` is used extensively for secondary labels, timestamps, and metadata.

Modal form labels and fields are no longer in this class (v2.38.1): labels render in `--text` at 600 weight, and modal inputs, selects and textareas carry the dedicated `--field-bg` / `--field-border` tokens — measured in the browser at 12.6–15.2:1 for labels and 2.8–3.7:1 for the field border against the tinted modal body, in both themes. The issue stands for secondary text elsewhere.

Filter and group-subview labels are no longer in this class either (v2.40.2): `.filter-btn` inactive labels render as `color-mix(in srgb, var(--text) 78%, transparent)` — against the tinted body actually behind the rows they measured 3.6:1 as `--muted`, and 7.3–7.6:1 (light) / 8.9–9.1:1 (dark) after the change, in the browser. The issue stands for the remaining `--muted` text, the `.page-sort` select among it.

**Recommendation**: Increase lightness of `--muted` in dark theme (e.g. `#8b8d9a`) and decrease in light theme (e.g. `#5c5c66`) to meet 4.5:1 minimum.

### 6. Drag-and-drop not keyboard accessible

Drag-and-drop reordering uses long-press + pointer events (not native HTML drag). There is still no keyboard alternative for reordering items.

**Recommendation**: Add keyboard reordering (e.g. Alt+Up/Down when focused on an item). This is a larger feature and can be tracked separately.

### 7. No skip-to-content link

There is no mechanism to skip the header and tab navigation when using Tab to navigate.

**Recommendation**: Add a visually hidden "Skip to main content" link as the first focusable element in the page.

### 8. Dynamic content not announced

When data loads or updates (e.g. after adding a task, completing a habit), there is no ARIA live region to announce the change to screen readers. The group conversation inherits this whole: messages arriving on the 4-second poll repaint the log unannounced, and the unread count — group row, Group tab, the open group's Messages subview button, document title — is labelled (`aria-label` on the pill) but never spoken as it changes. The conversation's own controls do carry accessible names (composer, send, edit, delete), so it adds no new case of issue 3; what it adds is a surface where unannounced change is the normal case, not an edge.

**Recommendation**: Add an `aria-live="polite"` region for toast notifications and status updates. The existing `showToast()` function could update this region.

## Minor issues

### 9. SVG icons lack aria-hidden — fixed

`lucideIcon()` emits `aria-hidden="true"` on every generated SVG, and brand file icons carry it too. What that does not fix is issue 3: an icon-only button with a hidden icon and no `aria-label` has no accessible name at all.

### 10. No lang attribute on translated content — fixed

`js/i18n.js` sets `document.documentElement.lang` at load and again on every language change, so pronunciation rules follow the UI language. User content in another language is not marked up per item, and is not going to be: the app does not know what language a TODO is in.

### 11. Touch targets on mobile

On touch-first devices, item row actions now show two primary actions at 40px targets plus a kebab menu holding the rest (v2.32.146), so they no longer wrap across rows. WCAG recommends a minimum touch target of 44x44px — the 40px row targets are still short of that, and other small interactive elements (edit, delete, priority icons outside row actions) are unchanged.

The kebab menu is keyboard-operable (v2.32.169): the kebab exposes `aria-haspopup="menu"`, `aria-expanded` and `aria-controls`, menu rows carry `role="menuitem"` with roving tabindex, opening moves focus to the first item, Up/Down (wrapping) and Home/End move between items, and Escape, Tab or choosing an item closes the menu and returns focus to the kebab. One exception: after a menu choice that deletes the row, focus falls to `<body>` — the row takes its kebab with it when it is removed, and the confirm dialog does no focus handling.

**Recommendation**: Review and increase padding on the remaining small interactive elements for mobile viewports, and consider 44px row targets.

### 12. List check toggle exposed no state — fixed

The Lists check button (`.list-check-btn`) carried no `aria-pressed` and a hardcoded English `title="Toggle"`: an item's done state existed only as a row CSS class and an icon, so the accessibility tree offered a state-less toggle — an automated read of a real checklist bucket reported every item unchecked, done ones included. Since v2.40.8 the button renders `aria-pressed` from the item's checked state, is named by the `common.done` / `common.undo` strings (the pair the TODO toggle already used, in all three languages), and the toggle handler re-asserts `aria-pressed` from the settled state in its cleanup, so the error path that skips the re-render cannot leave it stale.

### 13. Chess board was pointer-only — fixed

The Games board rendered as one SVG with `role="img"` and sixty-four transparent `<rect>` hit targets: a screen reader got the board's overall label and nothing else, and no square could be focused or activated from the keyboard, so chess was unplayable without a pointer. Since v2.46.0 the board is an ARIA grid: ranks are rows, each square's hit rect is a `gridcell` named by coordinate and occupant ("e2 — white pawn", "e4 — empty", with the selected and legal-target states appended while they hold), and a roving tabindex parks Tab on one cell — arrow keys walk the displayed orientation and clamp at the edges (Home/End jump to the row's ends), Enter/Space activate the focused square through the same handler a tap uses, and Escape clears the selection. The focused cell takes an accent outline and wash, visible in both themes; the turn status is `role="status"`, so your turn, check and the result are announced as they land; and a keyboard-driven promotion keeps the app modal pattern — focus moves into the piece choices and returns to the board afterwards. A follow-up in v2.46.1 removed a stale-focus hazard in that repaint restore: it first read a persistent "the board had focus" flag whose clearing depended on focus-transfer events, so a pane torn down while a cell held focus — its `focusout` swallowed by the removal — could keep the flag set and teleport focus into the board when the Games pane was painted again on a later visit. The restore is now decided present-tense at each repaint: it fires only when the board holds focus at the moment of that very repaint (the live `document.activeElement` is one of the pane's cells), and the promotion modal hands focus back explicitly when it closes, only when the modal actually held it. Since v2.50.3 a finished game renders its result as a filled banner on that same status element — the app's green for a win, the board's Bauhaus red for a loss, its near-black for a draw — so the outcome is as visible as it is announced; the banner is the live region itself rather than a second element, so nothing is announced twice.

### 14. Chess legal-move markers invisible on dark squares — fixed

The chess board's legal-move dot and capture ring were translucent black (`rgba(20,20,20,.18)` / `.3`): plainly visible on the light squares, effectively invisible on the dark ones, so half the board's legal targets could not be seen. Since the Bauhaus redesign of the board the markers are solid Bauhaus red with an off-white edge (the dot) and an off-white under-ring (the capture ring), reading on light and dark squares alike; the backgammon board's target markers wear the same outlined red dot, including on its black points.

The backgammon half of that claim shipped false and was caught live (Dec 30, 2026): the backgammon dots carried the same `var(--chess-dot)` / `var(--chess-dot-edge)` style, but the palette variables were defined only on `.chess-board` (and the promo/result elements) — never on `.bg-board` — so the declarations were invalid at computed-value time and the dots painted the SVG default: black fill, no stroke, invisible on the black points exactly as before. The palette rule now scopes the variables to `.bg-board` as well, and the verification is a rendered-pixel audit, not a markup check: sampled pixels at the dot centres on an empty black point and an empty red point read Bauhaus red with an off-white edge in both app themes, at phone and desktop widths.

The same markers then shipped invisible a second way, also caught live the same day: they were painted *before* the checkers in the board SVG, and a marker's centre is its destination's landing slot — which on a full five-stack is the topmost checker's own centre, and on a compressed stack of eleven or more is again inside the topmost checker. On exactly those points the dot, and the combined move's yellow ring and sum badge with it, sat underneath a checker disc: the combined offer onto his own five-stack could be played by tapping the point but could not be seen. Since v2.51.2 the destination markers paint after the checkers they annotate (the borne-off tray's markers already painted after the tray's rects), centred on the topmost checker, where the red dot, ring and badge read as "this point" at any stack height. The proof is the rendered-pixel method again, run as an occupancy matrix — destinations holding 1, 2, 3, 4, 5, 6, 8 and 13 checkers, a blot, the combined capture, and the borne-off tray at eleven and twelve borne off: before the fix the covered cases sampled checker-white at the marker centre; after it, every marker samples Bauhaus red with its off-white edge, in both themes at phone and desktop widths, and the invisible combined offer still commits in one tap.

### 15. Tarot table keyboard surface — fixed from the first version

The tarot game (added after this audit) was built to the chess board's discipline from its first version rather than retrofitted: the table is one SVG rendered as an ARIA grid whose cells are the player's playable sources — the seven stack tops on one row, the hand cards on the next — each a named `gridcell` ("Roi de Trèfle — in your hand, playable", "Atout 21 — stack 3, 5 cards") under a roving tabindex, arrow keys walking the displayed rows (Up/Down change row at the nearest proportional position, Home/End jump to a row's ends), Enter/Space playing the focused card through the same handler a tap lands on. The focus restore across repaints is the present-tense rule of issue 13 — decided from the live focus at the repaint, never a remembered flag — and the pane's single `role="status"` region carries the turn, the trick results and, at the end, the filled result banner (green win, Bauhaus red loss, near-black draw), so a full 39-trick game is playable and followable pointer-free.

### 16. Group games panes — the boards' discipline, against a person

The multiplayer panes in real groups reuse the solo boards rather than forking them, so the keyboard model of issues 13–15 carries over whole: each board is the same ARIA grid — named cells under a roving tabindex, arrow keys walking the displayed orientation, Enter/Space activating the focused cell through the same handler a tap lands on. The displayed orientation is the viewing member's own seat (their colour at the bottom), so the grid each player reads is the game from where they sit. The fast loop repaints as the opponent's moves land, and the focus restore across those repaints is the present-tense rule of issue 13 — decided from the live focus at the moment of the repaint, never a remembered flag — so a poll can never teleport focus into a board the player is not touching. Each pane's single `role="status"` region carries whose action it is — your turn, waiting on the other member by name, the double being decided — and, at the end, the filled result banner on that same element, its kind computed for the viewer, so the outcome is announced once, as in solo. A remote move installed over the painted position glides (~180ms, reduced motion landing it at once); a multi-move catch-up lands instantly. The backgammon cube offer is an inline banner at the top of the side column, never a modal: it does not take focus when it arrives on a poll, the board it asks about stays uncovered and unmoved, its Accept and Refuse are the pane's only live game controls while it stands, and answering hands focus back to the board's roving cell. The your-move state is not a visual-only pill: it folds into the Group tab badge's spoken label as its own part, beside the unread-message count. A game whose record cannot be read renders no board at all — the pane says so in text and offers the reset as its only action. The tarot pane joins the other two on the same terms: the solo table's grid, status region and present-tense restore, dealt against the other member.

## Fixed since this audit was written

Issues 4, 9, 10, 12, 13, 14, 15 and 16 above, each verified in the code rather than taken on trust: alt text on the birthday avatar crop images, `aria-hidden="true"` on generated icons, `<html lang>` following the language setting, `aria-pressed` on the list check toggle, the chess board's ARIA grid, the move markers' contrast on both square colours, the tarot table's ARIA grid, and the group panes' reuse of the boards' grids, status regions and inline offer banner. They stay in the list, marked fixed, because other documents and commits refer to these numbers. Everything else here is still open — no dialog role, no focus trap and no skip link exists in `js/` or `index.html` today, and the only live regions are the Games panes' turn statuses (issue 8 stands for everything else).
