# Adding a 1vClawderlos Game — Agent Skill

Use when adding a solo game against Clawderlos to the Games subview of the built-in Announcements group, or changing how an existing one is built. Exemplars: chess (`js/chess.js` engine, pane in `js/games.js`) and backgammon (`js/backgammon.js`, same pane). The Games invariants live in the sharing contract (`.agents/contracts/sharing.md`) — this skill is the build recipe; the contract is what must stay true.

A game ships on two surfaces: this solo one, and multiplayer between the two members of a real group. The sections above are the solo recipe; the multiplayer section below (before the ship checklist) is the group one — its own file, its own write discipline. Read both before adding a game.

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
- Three difficulty levels, always. What varies is per game and documented in the engine: chess varies depth / node budget / pick window (`LEVEL_CONFIG`: 1 ply + 8k nodes, 3 + 30k, 5 + 45k) plus Easy's bounded blunder band (25% chance of a move 150–400cp below best — bad, never the worst move, never instead of a mate in hand); backgammon varies the move search (Easy one-ply with ±60 noise and a 20% random play; Normal and Hard a two-ply expectimax on the evaluation gap, Normal blurring it ±10, Hard clean) and the cube offer/take thresholds (`cubeThresholds`). A level that varies nothing measurable is not a level.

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

## Multiplayer: the same game in a real group

Chess, backgammon and tarot also play between the two members of a real group, through the transport engine `js/group-games.js` and a group pane (`js/group-chess.js` is the exemplar) that reuses the solo renderers. The sections above still hold — pure engine, transcript, Bauhaus board, keyboard, result banner. What changes is where the record lives and who may write it. The design of record is the group-games assessment; this section is its settled shape.

### The file: one game, one `extra_N`

- One file per game in the group folder, claimed from the pre-provisioned placeholders: `GAME_FILES` in `js/group-games.js` maps chess → `extra_2`, backgammon → `extra_3`, tarot → `extra_4`, beside `extra_1` (the message read cursors, `js/group-messages.js`). A new group game claims the next free placeholder (`extra_5` is next): every folder already holds the files and every member's join grant already covers them, so no Drive provisioning exists or is needed.
- `games.json` stays a reserved, unused placeholder. One shared file for all games would let two members playing *different* games overwrite each other's validated actions (whole-file uploads, no ETag to refuse the second); one file per game removes the hazard by construction.
- The record is the transcript (plus the match wrapper where the game has one), never a board snapshot: position, turn, cube and score derive by replay on every read, exactly as solo. Stats are keyed by member id (sides swap between games; member ids don't) and fold **exactly once, inside the same upload as the terminal action** — the `lastGame` stub is the idempotence witness solo needed `countedId` for.
- The stub **retains the transcript**: between games the pane replays it and shows the final board until a member starts the next game. A stub keeping only the result renders an empty board column (shipped once, v2.61.1).

### Writes: verify-and-append, one action = one upload

- `uploadGroupGame` is the only write path. Each upload is judged at flush time against a fresh download: canonicalize + replay, the tip check (game id + transcript length + last event against the caller's base tip), the pair-stamp check, the pending-actor check. Any mismatch aborts **before** anything uploads, installs the fresh file, and rejects with a coded error carrying it — a validated action is never overwritten, and never cancelled by anyone.
- The pending actor holds the action: the side to move, through `players`; a cube offer spends the offerer's action and the answer is the offeree's; with no live game, either member may create (still tip-checked — the creation race has exactly one winner). No Undo in multiplayer. Resign/concede only on your own action.
- One sanctioned exception to one-action-one-upload: backgammon race auto-play commits a turn as one upload carrying roll + moves — the driver holds its roll locally while the turn is chosen, and the merge's transition judge admits exactly that pair (roll point, matching dice, a complete turn, composing with the finisher's fold when the turn ends the game). Manual play keeps roll-then-validate as its upload order: the roll lands first, the turn follows at Validate.
- A failed upload was never validated: the pane applies the action optimistically, surfaces the failure with retry, and the retry re-runs the whole tip check against the then-current file.
- Manual backgammon composes against a roll still in flight: the roll is its own upload, and the working turn binds to the flight carrying its premise (`work.flight` in `js/group-backgammon.js`). Selection, steps, combined offers and Cancel are all live mid-flight — the dice are the rolling client's own, known the moment they are cast, and none of the flight is the player's to wait out. Validate chains onto the flight, keyed to the composition object so a Cancel or a settle in between kills the chained call, and appends only once the roll stands, through the standing tip check; a roll with no legal play chains its pass the same way (never let the pass beat read the pre-roll record). The flight's outcome is the composition's fate: refused, the composition drops with its premise; a transport failure suspends it — unpainted, the pane back on the pre-roll record, the failed bar carrying the roll — and Retry re-uploads the roll and restores the composition only after the premise re-checks (`_workRestorable`: the game stands, the action is still mine, no offer stands, the standing dice are the composition's), while Dismiss discards roll and composition together and any other upload supersedes and drops a suspended composition. Game creation is the same shape: the opener composes over the creation flight (`_startFlightWork`), the optimistic paint immediate.
- Upload transactions serialize per (group, file) in the engine — different files never wait on each other. The record a call uploads is fixed **at invocation** (canonicalized synchronously, before queueing): build a fresh record per action and never mutate it after the call.

### Pair stamp, stale and frozen

- Every file carries `pair`: the sorted member ids of the two joined members. A downloaded file stamped with a different pair is **stale-pair** — never played from, never folded into the new pair's stats. It is reset only through the engine's stale-pair carve-out: a fresh schema stamped with the current pair, submitted against the stale record's observed tip, accepted only if the fresh download still classifies stale-pair at that tip. The membership wiring rides that path (the joiner resets at join, the leaver before the 'left' flip, the creator inside a removal — a failed reset aborts the removal — and a client that notices the mismatch heals it the same way), and the wipe covers a new game automatically via `GAME_FILES`.
- A file that fails to parse, canonicalize or replay is **frozen**, never silently reset — solo's degrade-to-fresh would erase the other member's game. The pane shows it unreadable; the only action is a member-confirmed reset of that game, and the other games' stats are untouched.
- Canonicalization proves every result the transcript can prove and refuses a record that contradicts the proof: chess mate/stalemate/draw winners against the replay, a resignation's winner is the player *not* to move, the tarot stake recomputed from the replayed tallies (the group record names the conceder). What a transcript cannot prove — cumulative stats over discarded games — is taken on the record's word, and the contract says which is which.

### The pane

- The Games subview exists in **every** real group. A group without exactly two joined members gets the explained state (games need exactly two, with the current joined count) — never a missing tab, never boards or creation affordances. The built-in announcements group is excluded by construction (synthetic, no folder).
- Reuse the solo renderers; never fork them for the group pane. Remote installs repaint through the refresh gate: exactly one new remote move glides (the pane holds the previous position and the appended move); a multi-move catch-up lands instantly; `prefers-reduced-motion` lands instantly.
- Your-move is **derived** from the file, never stored: eligible group + live game + pending actor === me drives the group-row pill and the app tab badge.
- The fast loop polls the game's file at 1s for the first 30 seconds since the last change or interaction, 4s out to 90 seconds, then retires to the standing 15s group poll — only while the pane is open on a live game whose pending action is the opponent's; it stops on subview/tab/group change and pauses while the document is hidden.
- Deep links: `#groups/<groupId>/games/<game>` is the group shape, its own parser branch; `#groups/games/<game>` stays the solo one.

### Trust

- Turn-taking is a cooperative-client protocol, not anti-cheating: the file is member-writable outside the app, dice are generated by the acting client, and tarot's seed sits in the shared file deriving both hands. The UI never renders hidden information; it does not make it secret. Do not build commit-reveal, mental poker or server checks.

### Group ship checklist (additions to the checklist below)

- [ ] `GAME_FILES` claims the next free `extra_N`; canonicalize + `pendingActorOf` + the tip cover the new game's record end-to-end (a replay-validated creation, a mid-game action, a terminal fold); the cross-game concurrency pin (different games' uploads in flight together both land) still passes
- [ ] The terminal upload folds member-keyed stats exactly once and the stub retains the transcript; the between-games pane shows the final board; frozen and stale-pair states render as designed (unreadable + confirmed reset; the dead roster's content never shown)
- [ ] Demo settles locally without play: the demo adapter returns the empty schema and accepts uploads in memory — group games are not playable in demo, and the pane must not error there
- [ ] The membership wipe covers the new file via `GAME_FILES` with no extra wiring; deep link `#groups/<groupId>/games/<game>` lands on the pane, the solo link untouched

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
