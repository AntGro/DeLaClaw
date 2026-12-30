# Adding a 1vClawderlos Game — Agent Skill

Use when adding a solo game against Clawderlos to the Games subview of the built-in Announcements group, or changing how an existing one is built. Exemplars: chess (`js/chess.js` engine, pane in `js/games.js`) and backgammon (`js/backgammon.js`, same pane). The Games invariants live in the sharing contract (`.agents/contracts/sharing.md`) — this skill is the build recipe; the contract is what must stay true.

## Shape: a pure engine + a pane section

- One pure engine module, `js/<game>.js`: no DOM, no view imports. Legal-move generation is separate from move choice, and the bot picks through the same legal-move surface the player is offered — a rule the UI enforces then holds for him by construction (backgammon's step is offered only when a full legal play starts with it, so both-dice and higher-die hold for both sides).
- RNG is injectable everywhere chance enters (`findBestMove(state, level, rng)`, `botChoosePlay(..., rng)`, `openingRoll(rng)`): tests script the dice, the rolls and the blunders; production passes `Math.random`.
- The pane lives in `js/games.js` behind the game switcher. Each game keeps its own section of the state blob and its own stats; a new game adds an engine module, a pane section, a switcher entry and a hash — it does not fork `games.js`.

## Persistence: the transcript, never a snapshot

- The saved game is its story, in a standard notation: chess stores a PGN movetext plus the scalars the movetext cannot carry (player side, level, finished status/winner); backgammon stores an event transcript (opening roll-off, dice + steps in mover-relative point notation, cube events `D`/`A`/`R`, `S` concede, `C` Crawford marker). Position, cube and result are derived by replay on load (`replayPgn`, `replayTranscript`). Never store a board position.
- Byte discipline: a full game is ≈1 KB of transcript (748 B whole blob for a 40-move chess game; 1,118 B for a 72-turn backgammon game). A notation choice that blows past that is the wrong notation.
- Everything lives in the one personal settings blob `games_state` (Drive settings; demo localStorage `claw_cc_games_state`) — never a group file, never a table. A new game's section is additive: an old blob parses with the new section fresh and existing sections' shapes untouched (the pre-match backgammon migration is the pattern: in-progress game dropped uncounted, accumulated stats carried over).
- Stats fold **exactly once per game id**: the stats block carries `countedId` (plus `countedMatchId` for match-level records), so a reload or re-render of a finished game never records it twice. Finished games keep no history — the transcript is discarded; only the outcome folds into stats. A finished game is never reopened (chess Undo is live-games only), so a counted result can never be stranded.
- Offline: the game is fully playable offline — engine and pane ride the SW precache. Saves are fire-and-forget through `createSaveQueue` (one upsert in flight; queued saves coalesce to the newest blob, so an older snapshot never lands after a newer one). A failed save is swallowed and never blocks or nags play; state and stats are retained only when a save succeeds. That best-effort wording goes in the contract exactly — do not soften it.

## The opponent is Clawderlos

- Reuse `MASCOT_NAME` and `mascotAvatarHtml(size)` from `js/announcements.js`. His card presents avatar + name + the difficulty selector; the player's card mirrors it (name + side selector).
- Every user-facing string names him — statuses, results, stats titles, cube offers — via `t()`, EN/FR/ES. The word "bot" never reaches the UI; internal identifiers may keep engine terminology (`winner: 'bot'`, `botChoosePlay`, `BOT_DELAY_MS`).
- Three difficulty levels, always. What varies is per game and documented in the engine: chess varies depth / node budget / pick window (`LEVEL_CONFIG`: 1 ply + 8k nodes, 3 + 30k, 5 + 45k) plus Easy's bounded blunder band (25% chance of a move 150–400cp below best — bad, never the worst move, never instead of a mate in hand); backgammon varies evaluation noise on move choice (±60 and a 20% random play at Easy, ±18 at Normal, 0 at Hard) and the cube offer/take thresholds (`cubeThresholds`). A level that varies nothing measurable is not a level.

## Board: one SVG, Bauhaus, provably empty overlays

- The whole board is one SVG — squares/points, highlights, markers, pieces — no raster images, no glyph fonts, no emoji. The palette is the board vars in `style.css` (`--chess-sq-light` #efe7d3, `--chess-sq-dark` #20232a, `--chess-select`/`--chess-dot` Bauhaus red #c1272d, `--chess-lastmove` yellow wash), fixed identically in both app themes and shared by both games.
- Pieces are classic silhouettes drawn the Bauhaus way — flat single fill, straight lines and circles/arcs only. (The set began as Hartwig form-encodes-movement glyphs and was redrawn toward Staunton silhouettes: instant recognition beats geometric purity.)
- Markers must read on **both** colours: solid Bauhaus red with a contrasting off-white edge (`--chess-dot` + `--chess-dot-edge`; the capture ring likewise). A translucent dark marker is invisible on the dark squares — that shipped once (docs-site/accessibility.md, issue 14); never again. Backgammon's target markers obey the same rule on black points.
- Markers paint **after** the pieces they annotate. A marker centred on a landing slot sits on the stack's topmost piece when the stack is full — painted before the pieces, it is covered on exactly the tallest stacks (the backgammon combined ring and badge under a five-stack, shipped and caught live; issue 14 carries both recurrences). Verify visibility with rendered pixels across an occupancy matrix, not markup: the marker's centre must sample its own colour over empty, single, blot and worst-case-stack destinations alike.
- The opponent's last move is highlighted **from the transcript** (`lastBotMoveHighlight(events)`; chess's last-move wash): derived at render, never a stored flag — a reload restores it, and it clears when the player starts moving.
- Any overlay (the action cluster, the concede flag, the cube) sits in a zone the game's geometry **proves** empty: the borne-off tray's middle band (stacks grow from the tray's ends and never reach it), the bar's centre slot (bar stacks compress toward it and stop — `bgCubeBox` / `bgStackXY`). Derive the emptiness, then audit bounding boxes across worst cases — maximum stacks, every cube owner state, 390px and desktop. Eyeballing a screenshot is not the audit: the owner-end cube overlapped bar checkers and even point stacks until the geometry was done.
- Tall stacks compress, with the count badge on the innermost piece/disc, as the points do past five.

## Interaction: on the board, derived from the turn state

- Primary turn actions live **on the board** and render only while usable — no disabled ghosts. Roll is two tumbling dice (the board's own die drawing, tilted, fixed faces, no text); Double is `×2`; the localized word rides as each button's `aria-label`. The cluster is absolutely positioned in the board's empty central field, so its coming and going shifts no layout. Secondary actions (Undo-turn) may stay in the controls below.
- Control state derives from the live turn state, never a parallel counter: dice faces read spent from the working turn's own steps (`diceUseStates(dice, spentDice)` — four faces for a double), so Undo-turn restores the faces by construction.
- Zero layout shift across turn states: the pane head reserves the status slot (two lines at phone width, sized for the longest language — the French cube-offer string is the binding case). Measure board-top before/after every state change in the harness; 0px is the bar.
- Animation is presentation over transcript state: steps glide (~180ms, `MOVE_ANIM_MS`; the bot's whole turn capped near 1.3s) under an input lock; the bot's transcript event commits only when the last glide settles; a repaint can never strand a piece mid-glide; `prefers-reduced-motion` lands steps instantly.
- Shortcut moves only when unambiguous **in outcome**: every legal sequence to the destination produces the identical resulting position, captures included (`combinedFromPlays` compares full resulting states, not paths). Counting distinct sequences shipped first and almost never fired — two dice orders converging on the same position are one move (played higher-die first); a capture every sequence makes is part of that one outcome (the blot on the shared destination, hit by either order), and only divergence — a capture on one path only, differing intermediate landings — stays step-by-step.
- Suppress actions that cannot change any outcome instead of offering them: `cubeAlreadyDecidesMatch` removes the double — the player's control and the bot's logic alike — once the standing cube already decides the match. A control that can only be a no-op is a bug with a label.

## Keyboard and results, from the first version

- The board is an ARIA grid from day one: rows, named gridcells (coordinate/point + occupant — the `squareAriaLabel` pattern), a roving tabindex homed sensibly, arrows walking the **displayed** orientation, Enter/Space driving the same handler a tap lands on. Focus restores present-tense across repaints (`boardFocusRestore`): a persistent had-focus flag survives pane teardown and teleports focus into the board on return — that shipped once too. A full game must be playable pointer-free, verified keyboard-only in the harness, not audited in afterwards.
- The turn status is the pane's single `role="status"` live region. A finished game renders its result as a filled banner **on that element** (win in the app's green, loss in Bauhaus red, draw in near-black), the kind a pure function of the stored result (`chessResultKind`) — never the muted status line, and never a second element that would announce twice.
- Confirmations use `showConfirmAction` with `variant: 'neutral'` (blue) for anything that is not a deletion — concede game, abandon match. Danger red and the trash icon are for deletes only. An in-board icon action that ends a game (the concede flag) gets a confirm whose body states the concrete stake — points at the current cube — because a small icon inside the play area is mis-tapped far more easily than the labelled button it replaced.

## Rules fidelity

- Implement the real rules, including the unglamorous ones. Chess: terminal positions scored at every search node (a mate or stalemate on the horizon is never a material count), quiescence extending captures at the horizon, a position repeated from the game or the line scored as a draw inside the search, iterative deepening under a per-level node budget so a tactical outlier falls back a round instead of thinking long. Backgammon: both-dice and higher-die by construction, bar entry before any other move, exact/overshoot bear-off, the Crawford game (cube dead, transcript led by `C`, any `D` inside it invalid), cube values to 64 with centred/player/bot ownership.
- Pin the rules with scripted-RNG engine tests: perft counts for chess movegen, crafted positions for bar entry / bear-off / the forced higher-die case, the combined-move ambiguity matrix, the cube threshold table including its match-score adjustments. The engine tests are the rules document that cannot drift.
- Simplifications are allowed; hiding them is not. Each is written in the contract as a stated choice: fifty-move and threefold draws apply automatically, no claim step; cube decisions use a fixed score-adjustment table, no match-equity tables; no Holland rule, no Jacoby, no beavers; match lengths 3/5/7/11.

## Ship checklist

Before committing a new game (or a structural change to one):

- [ ] Engine module pure, RNG injectable; bot plays through the player's legal-move surface; rules pinned by scripted-RNG tests
- [ ] Transcript persistence: per-game `games_state` section added additively, position by replay only, full game ≈1 KB, `countedId` stats, offline retention worded best-effort in the contract
- [ ] Module in `sw.js` `PRECACHE_URLS`; deep link `#groups/games/<game>` plumbed like `#groups/tips` (preserved at the gate, routed at startup and on hashchange, markdown-link click; hash kept current by `replaceState` on entering/switching); the switcher preserves every game's live state
- [ ] Clawderlos named in every string EN/FR/ES, no "bot" in the UI; three levels with measurable per-level variation documented in the engine
- [ ] Board geometry audited (worst-case stacks, every overlay, 390px + desktop, both themes); markers verified on both colours and over the full occupancy matrix (rendered pixels, markers painted after the pieces); board-top shift measured at 0px across turn states
- [ ] Harness: staged positions, a full keyboard-only game, reload mid-game restoring position and last-move highlight, the result banner in win/loss/draw
- [ ] Sharing contract Games paragraph and `docs-site/accessibility.md` updated in the same commit; README and docs-site checked for games mentions
- [ ] The tip question **raised with Antoine** — a Games tip is still unapproved; never add one unasked (AGENTS.md §7)
