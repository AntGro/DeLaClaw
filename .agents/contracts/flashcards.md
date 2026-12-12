# Memory (Flashcards & Texts) — Feature Contract

## Purpose
The Memory page: spaced-repetition flashcards, text revision, draft proposal workflow, AI-assisted import, and deck management.

User jobs:
- create draft note (topic/question) → system proposes Q/A via background worker
- review flashcards with FSRS v5-style spaced repetition
- text revision with per-line progress tracking
- import flashcards/texts via AI-assisted JSON conversion
- manage decks: create, rename, reorder, delete
- practice via Welcome

## Entry & Ownership
- **Entry:** `js/flashcards.js`
- **State:** see `CODEMAP.json:features[flashcards]` for current loc, esc_count, i18n_count, state, guards
- **Tables:** `flashcards`, `flashcard_notes`, `flashcard_decks`, `texts`, `text_line_progress`

## Dependencies
- **Depends on:** `i18n`, `icons`, `item-utils`, `logo`, `state`, `utils`
- **Dependents:** `main.js`, `welcome.js` → Welcome shows due reviews + text reading progress

## UI / UX
- **Reused components:** `.page-empty-state`, `.modal`, `.project-card`, `.card-header`, `.category-nav-btn`, empty-state, toast
- **Status colors:** CSS vars `--fc-mastered`, `--fc-ok`, `--fc-due`, `--fc-new`, `--fc-draft`
- **Header contrast:** every section and deck card sets `--cat-on-color` from its own `--cat-color`; a deck never inherits its section's text colour
- **Text:** `pre-line` whitespace for flashcard text
- **Deck nav:** reorderable via long-press drag (`initNavBtnReorder`), `sort_order` persisted
- **Draft reorder:** drafts reorderable via `initItemDragDrop`, `sort_order` persisted
- **Draft workflow:** `proposal_status=pending|ready`, feedback loop via `===FEEDBACK===` marker parsed by background worker
- **`__shared__` deck:** hidden when empty, shown only when it has items
- **Touch row actions (v2.32.146):** on touch-first devices (`html.touch`, set at boot from `isTouchDevice()`), a row shows two primary actions plus a kebab menu holding the rest (see todos.md for the shared mechanism in `item-utils.js`). Cards: Edit + Delete (copy link in the menu). Texts: Revise + Revise all (copy link/expand/edit/delete in the menu; Expand was the second primary until v2.32.162). Drafts: Propose + Edit, or Edit + Delete once a proposal exists. The proposal bar (Accept/Edit/Feedback/Reject) is not a row action and is untouched. Desktop unchanged.

## Interaction Guards
- **Pending sets:** CODEMAP reports `pendingSet` — used for draft and card actions to block same-ID double-clicks while allowing concurrent different IDs
- **Modal saves:** `guard()` for `saveNewDraft`, `saveEditedProposal`, `saveNewFlashcard`, `saveEditFlashcard`, `saveNewText`, `saveEditText`, `submitFeedback`, `saveNewFlashDeck`, `saveEditDeck`
- **Quick add:** `quickAddDraft` guarded

## Security
- **XSS:** see CODEMAP for current esc_count — wrap `front`, `back`, `note`, `content`, `text title` in `esc()` except `renderMd()` which escapes internally
- No innerHTML with user data; draft content and the proposed Q/A render through `renderMd()` (v2.32.202), which escapes first, so `[text](url)` links work there like in TODO text and list items

## i18n
- **Prefix:** `flashcards.` — see CODEMAP for current key count (EN/FR/ES)
- Nav label: "Memory" (EN) / "Mémoire" (FR) / "Memoria" (ES)

## Business Invariants

### Spaced Repetition Algorithm
- FSRS v5-style power forgetting curve: `R(S, t) = (t/S × F + 1)^(-0.5)` where F ≈ 0.2346
- Stability ≈ target interval in days; next review = stability days from now; 90% target retention
- Ratings: 1=Again, 2=Hard, 3=Good, 4=Easy
- New cards: initial stability set by rating (Again≈0.007, Hard=1, Good=1, Easy=4) — but the 1-day interval floor means a failed new card returns in 1 day, not 10 minutes
- Success: stability multiplied by rating-dependent factor adjusted for retrievability and difficulty
- Lapse (Again on review, Anki-style): card enters relearning — stability reset to ≈10min, next review after one 10-minute step, `relearning=1`; a flashcard re-enters the practice session once the step is due, never early (no learn-ahead since Nov 14, 2026: a card whose step has not elapsed waits for the next session). Text chunks share the scheduling (10-minute due, graduation) but have no session queue: a lapsed chunk reappears at the next revise, not in-session. Good on a relearning card/chunk graduates it to 1 day, Easy to 4 days, Hard to 12 hours, Again repeats the step. Difficulty increases. Deliberately no leech mechanism: no lapse counter, no suspension.
- Session counts: the header counts ratings done vs cards in the session (`sessionDone / sessionTotal`); the total is the starting selection and never grows — a lapsed card's re-presentation belongs to a later session, so counting it here would read 3/6 for 3 cards. The summary's "cards reviewed" counts unique cards rated.
- Session order: presented failed-group first (relearning/short-interval, shuffled within), then overdue, then new — the priority is presentation order, not just which cards make the 10 slots.
- Keyboard: Space/Enter toggle the card only when focus is not on a control — a focused rating or close button keeps its normal activation. The card area is itself focusable (tabindex 0, role button, localized label).
- Status mapping: mastered (stability ≥ 21, not yet due), ok (reviewed, due later), due (past due date), new (never reviewed), draft (proposal stage)

### Decks
- Default decks: Général, Histoire de France, Vocabulaire + user-created decks
- **Deck FK**: `flashcards.deck_id` and `texts.deck_id` FK → `flashcard_decks(id)`, CASCADE on delete — deleting a deck deletes all its flashcards and texts
- **Grouping is by FK, not name**: all grouping, filtering, nav, practice pools, and counts use the resolved `deck_id` (`deckIdForCard()` / `deckIdForText()` helpers); the `deck` string is a display/backward-compatibility cache only and never decides grouping. Use `??` (not `||`) when deriving the name from a deck row, since the protected default row has `name=''`
- Protected default row (`name=''`, `is_protected=1`) cannot be deleted
- Deck nav order persisted via `sort_order`, reorderable by long-press drag
- Général deck header color distinct from Drafts color
- **Deck sections (2.32.34, like Lists/TODOs/Habits since 2.23.0):** `flashcard_decks` rows carry `kind` (`bucket`/`section`) and `parent_id` (plain column, not a FK); the tree comes from `sections-pure.js` (`buildSectionTree`, `planNodeMove`), never from a flashcards-local copy. `sort_order` is per parent. Top nav holds sections + top-level buckets; each section block has its own chips row; decks and sections move across sections by long-press drag of nav buttons/chips (bucket cards are not drag sources). Sections may mix card and text decks; pickers are bucket-only and show section paths.
- **Deck names are sibling-scoped, not global:** the same name may exist in different sections. Legacy name lookups (`_deckByName`, draft proposals, import) resolve first-wins so duplicates stay stable; proposal pickers store section paths (`Geography > World Capitals`) resolved by `resolveSectionPath`. A proposal resolving to a section falls back to the default deck — a section never receives cards directly.
- **Section creation:** path syntax in the new-deck name (`Geography > World Capitals`) builds the chain; a segment colliding with an existing bucket converts that bucket, moving its cards/texts into a fresh `*` bucket inside it first — like Lists/TODOs/Habits — so a failed flip can never strand items inside a section row. The conversion runs through `runDeckToSectionMigration` (`sections-pure.js`, 2.32.39; `*`-bucket destination since 2.32.113, destination rollback since 2.32.114, abort helper since 2.32.115, flip read-back since 2.32.116, explicit read-back states since 2.32.117): every write is checked, the flip is last, and the rollback is by destination — the `*` bucket holds only rows from this conversion or an earlier attempt at the same one, including one added concurrently between the bulk moves. A failed move is ambiguous (the PATCH may have committed while its response was lost), so every failure routes through one abort path that rolls back both tables and deletes the `*` bucket only if both move-backs succeed; a failed rollback is reported alongside the original error (the items stay in the visible `*` bucket, so nothing is lost). A retry reuses a leftover `*` bucket instead of inserting a duplicate. The flip is ambiguous too: on a flip error the kind is read back first — only an explicit 'bucket' aborts; 'section' is treated as success, and anything else (a failed read, no row, an unexpected kind) keeps the star and items and throws. The read-back assumes read-after-write consistency, which holds for all three backends (each reads from the store it writes). Section delete: empty deletes directly, non-empty asks move-up (children take the section's place) or subtree delete (explicit item deletes, cross-backend safe).
- **Item drag (2.32.118):** cards and texts can be long-press dragged into another deck of the same type, like Lists/Habits cross-container drag — the drop updates `deck_id` (+ the legacy `deck` name) and refreshes. A drop into a wrong-type deck or the shared deck is refused with a translated toast and the item snaps back; a within-deck drag snaps back too, since cards/texts have no `sort_order` and their order comes from the sort control. The guard is the pure `flashcardDragAllowed()` helper (`sections-pure.js`).
- **Section rename (2.32.35):** the rename field accepts the same path syntax — renaming deck B to `A > B` nests B under A (creating A, or converting A from bucket to section, as needed), like creation and like Lists/TODOs/Habits renames. Renaming a section by path moves the whole subtree. The moved row is re-sorted at the end of its new parent; sibling uniqueness is checked in the target parent even when only the parent changes (same name, new parent). A path resolving inside the renamed row itself or one of its descendants is refused (`section-cycle` guard in `ensureFlashSectionChain`, same as the other pages) and the modal stays open. A plain name keeps the current parent.
- **Renames are checked writes (2.32.39, all pages):** the deck/category update error is checked before any local mutation, calendar resync, modal close or success toast; a failed deck rename whose item name-cache update then fails rolls the deck row back to its pre-edit values (`rollbackDeckRow`) — the rename is one logical operation. A section-chain failure reports a cycle as a validation error and any other failure as an update failure, never as a name error.
- **Special decks stay top-level:** the protected default and `__shared__` rows are never moved into a section and never converted. Drafts is not a deck row: its chip is draggable among the top-level nav roots (position in settings `flash_draft_nav_index`, the grid follows the same position), and it can never enter a section — cross-drop refuses it because it is not a tree node. The shared chip stays non-draggable.

### Drafts
- `flashcard_notes.proposed_deck` stays TEXT (not FK) — stores deck paths as proposals (`Geography > World Capitals`, plain names for legacy/top-level), intentional design decision
- Draft proposal: raw `content` → background worker researches → `proposed_front/back/deck` + `proposal_status=ready`; Accept/Feedback/Reject in UI
- Feedback loop: `===FEEDBACK===` marker in content → worker reworks proposal applying feedback → resets content to original topic
- Only propose, never direct-create via background worker
- Drafts reorderable via drag-and-drop, `sort_order` persisted
- Creating a new deck does not auto-open an add-entry modal; empty decks show empty-state add button

### Texts
- `text_line_progress` tracks per-line revision for long texts
- Text practice: chunked display, line-by-line click-to-reveal, chunk review submission
- **Deck type is stored** (`flashcard_decks.deck_type`): the new-deck modal choice is persisted at creation; legacy rows without a stored type fall back to inferring from content (cards → flashcard, texts → text, empty → flashcard). The edit modals only list same-type decks and never `__shared__` (`deckOptionsForEdit`): a card in a text deck would be invisible since buckets render by deck type.
- **Scene mode** (role-based text revision): `texts.focus_role` holds the role being learned (null = plain text). Scene content uses `<...>` blocks — `<ROLE: ...>` dialogue (may span lines), `<**...**>` direction (the `**` wrapper is mandatory and checked before any speaker prefix, so a direction containing `NAME:` is never read as dialogue), `**...**` for inline directions. Lines outside blocks are ignored by the parser. Speaker cues are case-insensitive (`<Rodrigue:` works); the name displays as written and role matching ignores case.
- Scene parsing lives in `js/scene-parse.js` (pure, no imports): `parseSceneContent`, `splitSceneIntoChunks`, `sceneLineText`, `parseInlineDirs`
- Chunking goes through `getTextChunks(tx)` everywhere (chunk generation, auto-repair, overlay, import) so `chunk_index` stays aligned with `text_line_progress` rows in both modes
- Chunk-progress invariant: `text_line_progress` is valid only for an unchanged `(content, blocks_per_chunk, focus_role)` tuple (renamed from lines_per_chunk/context_lines in migration 2.10.43; DB columns renamed, not just the labels). Editing any of those drops progress (`isTextChunkingStale`) so auto-repair regenerates it; stale FSRS state must never attach to re-chunked material. Persisted via `persistTextEdit()`: both mutations checked for `{ data, error }` failures and thrown errors converted to `{ ok: false }`; a failed text update never triggers progress deletion; a failed deletion — returned as `{ error }` or thrown — rolls the text back to pre-edit values so the (content, progress) tuple stays consistent. Auto-repair (delta-based since v2.32.200) heals count-mismatched progress keyed by `chunk_index`: it inserts blanks only for missing indexes and deletes only surplus rows with no review state — a surplus row carrying review state is never deleted on a bare count mismatch (it stays in storage, is warned about, and is left out of the in-memory working set, resuming if the chunking grows back); the deliberate invalidation in `persistTextEdit` is the only path that drops reviewed progress. Auto-repair never runs on a failed progress read, and only touches in-memory state after successful backend writes. Speaker cues are NFC-normalized at parse so NFD input parses.
- **Revision:** all lines masked, revealed in order; only the role's lines toggle known/failed and count toward the rating — cues/directions reveal neutrally, and consecutive direction lines merge into a single reveal block. Leading cues/directions auto-reveal up to the first line of the revised role; revealing one of the revised role's lines also auto-reveals every following cue/direction up to the next own line (`trailingRevealCount` in scene-parse.js) — non-role lines are never practised, so they never wait for a tap; consecutive blocks of other roles all cascade, and the cascade stops at the next own line, which stays masked for recall. One `<ROLE:>` block is one reveal unit — inner newlines render as breaks; splitting into units is done with several `<ROLE:>` entries. Single-character speaker names parse. The edit-text modal exposes blocks-per-chunk and context blocks; a changed blocks-per-chunk invalidates progress (regenerated by auto-repair), and the persist rollback reverts every updated field. Pickers skip chunks holding none of the role's lines. Changing `focus_role` resets that text's chunk progress (auto-repair regenerates it).
- **Free practice**: the per-text revise button with nothing due samples a random chunk (role lines only, never the just-practiced one) and revises without touching scheduling — no FSRS update, no DB write, no rating shown; the overlay carries a Practice badge and the summary states scheduling was untouched. Scoped to per-text revise; deck-wide revise and flashcards keep the caught-up notice.
- **Chunk panel:** the chunk bar collapses with a Show more control that expands it. Segments carry `data-action="open-chunk-panel"` with `data-text-id`/`data-chunk-index` and explicit delegation cases — never the default fallback, which cannot read those attributes. Three options — Show stats, Edit, Revise. Only Edit opens a modal. Show stats renders stats only, no chunk text, inside the same panel; Revise starts the revision overlay directly. The panel closes via its close button, a click/tap elsewhere, Escape, or moving away from both segment and panel; scrolling moves the panel with its segment and only closes it once the segment leaves the viewport. Re-opening the same segment keeps the current view; it never resets stats back to options or closes the panel. Mouse hover waits the full 2s for every segment, including a different segment while a panel is already open, and entering the panel cancels the pending switch; click and keyboard focus open at once.
- **Chunk panel freezes row actions:** while the panel is open the owning text item carries `.chunk-panel-open`, which freezes its row actions in whatever state they had: the row-action hover timer skips panel-open items and segment clicks never trigger row actions — so hovering a segment with hidden actions opens only the panel, and hovering a segment with visible actions never hides them; mouseleave never hides them while the panel is open, and closing the panel hides them only once the pointer has left the item.
- **Chunk revision scores (v2.32.149):** a chunk keeps its last 20 revision scores (ratios 0..1, oldest first) in `text_line_progress.recent_scores` (JSON string, migration 2.32.149). Every review appends — scheduled and free practice alike; free practice leaves the FSRS schedule untouched but still records the score. The segment colour still carries the scheduling state; a left-anchored in-segment fill carries the latest score as its width, and the segment tooltip names status + latest score. The stats view shows a Recent scores row (latest %) plus one mini bar per score in the history. Editing a chunk clears its score history with the rest of its revision state (v2.32.170, review fix): the edit reset sets `recent_scores: null` alongside stability/difficulty/last/next/review_count, so old scores never stay attached to new wording. A latest score of 0 has no visible fill, so the segment gets a red left border — a chunk revised and failed must never look like a chunk never revised.
- **Score curve (v2.32.156):** the end-of-revision summary (scheduled and free practice alike) shows an SVG curve of the last scores under a Recent scores label — one point per session, oldest first, latest point marked — so the trend reads at a glance; with fewer than two sessions there is no curve to draw and the section is omitted. The y-axis carries a 0/50/100% scale with faint gridlines. Pure helpers `scoreCurvePoints` / `scoreCurveSvg` in the chunk-score block.
- **Touch segments (v2.32.151):** on touch-first devices segments use larger targets with fewer shown collapsed, and the panel's hover-close is skipped: the mouseout fired after a tap is a synthetic artefact and used to shut the panel after every tap. Touch closes via outside tap, Escape, or scrolling the segment off-screen.
- **Chunk panel preview (v2.32.152):** the panel header shows the chunk's first words under the title in both the options and the stats view — "Chunk K of N" alone cannot tell chunks apart. Pure helper `chunkPreviewText` in scene-parse.js: plain chunks join their first non-empty lines; scene chunks prefix the speaker and keep directions as plain text.
- **Practice rollback (v2.32.153):** clicking an already revealed line cycles it forward — an own line goes known → failed → rolled back; a cue or direction line rolls back at once (never evaluated). Rolling back hides that line and every line after it, cues and directions of other characters included, restores the placeholders, moves the next-target marker to the rollback point, and hides the submit button until the chunk is fully revealed again — so a passage can be revised again from any point without leaving the chunk. The hint (`text_revision.tap_to_reveal`) names the gesture in all three locales. Only own lines are ever scored; `myLineCount` still counts `kind === 'mine'` only.
- **Revise all chunks (v2.32.159):** a text item's row carries a second revise button (`start-text-practice-all-chunks`) that opens one session over every chunk with role lines, in chunk order, with chunk boundaries marked between chunks. Each chunk keeps the mode it would have had on its own (`chunkReviseMode` at session start: due/new → FSRS, otherwise score-only), so stopping after k chunks is exactly k individual sessions; the single-chunk picker's "no new material while chunks are due" rule does not apply — the exemption is his decision (Nov 24, 2026, asked as an explicit choice after the build; he chose exempt), not a design default, and it covers revise-from as well. The reveal cycle is unchanged and works across boundaries (a rollback in chunk 3 masks chunks 4+ too). A stop button sits just under the boundary marker ending the last fully revealed chunk and moves down as more chunks complete; it hides when nothing is complete or when everything is revealed (Submit covers that). Stopping scores only the completed chunks — a half-revealed chunk scores nothing — while the X still exits with nothing saved. The per-chunk scoring lives in shared `applyChunkReview(chunk, known, total, scheduled)`, used by both submit paths so they cannot drift. Both submit paths share one in-flight guard (v2.32.170, review fix): a module-level `trSubmitting` flag, set before the first save, makes a second Submit/Stop tap a no-op, and the Submit/Stop buttons are disabled while saving; a failed save releases the flag and re-enables the buttons for a retry, while a successful submit leaves the flag set until the session closes or a new overlay opens — so Continue into another chunk can submit again. **Transactional saves + resume-on-retry (v2.32.171, review fix):** `applyChunkReview` computes the next state first, persists it — throwing on a returned `{ error }` on both the scheduled and the practice-only path — and only then mutates the in-memory chunk, so a failed save leaves the chunk untouched and a retry recomputes from the true state instead of scoring twice; a failed save also shows the `toast.update_failed` toast instead of rethrowing, so the retry the guard release allows is visible to the user. The multi-chunk submit tracks saved positions in `trPersistedChunkPos` and accumulates result rows in `trSessionResults` (both reset on overlay open and on session close): a retry skips already-saved chunks and the summary still covers every saved chunk. Caveat: on Drive the awaited update resolves when the in-memory store is updated, not when the file reaches Drive — the debounced flush is a separate step with its own retry, so the error check catches in-memory failures there and real write failures on Local. The multi-chunk summary shows the aggregate (total lines known, overall %, chunks completed) plus one row per completed chunk with its lines, % and rating (rating only for scheduled chunks). There is no aggregate score curve — a curve is per-chunk, so each chunk's curve stays in its panel. Pure helpers `lastCompletedChunkPos` / `chunkLineStats` in the all-chunks block.
- **Inline per-chunk stats (v2.32.160):** the summary rows no longer redirect to the chunk panel — tapping a row expands its stats in place: status, next review, latest score with the mini score bars, and that chunk's own score curve once it has two sessions. The panel itself is untouched and still reachable from a segment.
- **Revise from a chunk (v2.32.161):** the chunk panel's options carry a fourth button (`text_revision.chunk_revise_from`) that starts the same all-chunks session from that chunk onward — chunks before it are excluded, chunks without role lines are skipped as usual, the header badge reads "From chunk K of N", and the summary's aggregate is over the covered chunks only. `startTextPracticeAllChunks(textId, fromChunkIndex = 0)`; the panel closes before the session opens, as with Revise this chunk.
- **Chunk edit modal scroll lock**: the chunk edit modal locks background scroll via `lockFlashModalScroll()` (body `no-scroll` at the current offset, same pattern as the day modal, with its own flag so it never steals the day modal's lock); closing the modal unlocks it.
- **Targeted revise**: a chunk's Revise button opens the normal overlay for that chunk. Due/new chunks get the FSRS update on submit; not-due chunks — including a chunk already revised today — revise through the free-practice path (Practice badge, no rating, score-only DB write, no FSRS change). Scene chunks with no role lines cannot be revised, same as the pickers.
- **Chunk edit (sole exception to the tuple invariant)**: edits one chunk only, rewording only — plain texts get one textarea, scene texts one textarea per block (speaker and direction wrappers are preserved, never edited). `applyChunkEdit()` in `scene-parse.js` splices the edit back and refuses it when re-chunking would move any other chunk (added/removed line, blanked counted line, wrong block count). On save, only that chunk's row is reset (stability 0, difficulty 5, last/next review null, review count 0); every other row is untouched. This is safe only because `applyChunkEdit` proves all other chunks identical after re-chunking. A failed reset rolls the text back to its old content. Whole-text edits still drop all progress via `persistTextEdit`.

### Deep links
- Copy-link buttons (same `copy-item-link` pattern as the other pages) exist on section headers (`flashsection`), deck bucket headers — card and text decks, plus the Drafts bucket as `flashdeck/__drafts` (`data-node-id="__drafts"`) — draft items (`flashdraft`, `data-draft-id`), and text items (`flashtext`, `data-text-id`). Flashcard cards already had `flashcard`.
- All four types map to the `flashcards` view in `DEEP_LINK_TYPE_MAP` and resolve in `findItemElement`: sections and decks via `#flashcardsView [data-node-id]`, texts via `[data-text-id]`, drafts via `[data-draft-id]`. Opening a link switches to the Memory tab, scrolls to the element and highlights it; an unknown id toasts `common.item_not_found` after the retries.

### Import
- AI-assisted import modal: generates JSON conversion prompt for both flashcards and texts
- User pastes source material → AI prompt templates structure it → JSON imported into target deck

## Adapter & Backend
- Via `db.from('flashcards')`, `db.from('flashcard_notes')`, `db.from('flashcard_decks')`, `db.from('texts')`, `db.from('text_line_progress')`
- Offline-cache wraps

## Sharing
- Private currently; `__shared__` deck infrastructure exists but hidden when empty

## Cross-Feature Edges
- Welcome aggregates due flashcard reviews (count + deck) and text reading progress
- Changing deck structure → verify Welcome counts update
- Draft proposal worker (heartbeat) reads `flashcard_notes` with `proposal_status=pending`

## Risks / Gotchas
- `pre-line` must be preserved for flashcard text — avoid trimming whitespace
- Draft proposal feedback parsing splits on `===FEEDBACK===` — must strip marker before reusing `content`
- Status colors must use CSS vars, not hardcoded hex
- Deck delete cascades to all cards + texts in that deck — destructive, confirm first

## Test Hooks
- `bun tests/tests.js`: esc usage, pendingSet existence, CODEMAP freshness
- Manual: create draft, verify proposal appears with ready status
- Manual: reorder deck nav buttons, reload, verify order persists
- Manual: import flashcards via AI modal, verify cards land in correct deck

## References
- `CODEMAP.json:features[flashcards]`
- Entry: `js/flashcards.js`
