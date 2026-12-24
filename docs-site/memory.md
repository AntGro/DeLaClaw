# Memory — PAO grids

The Memory tab holds three kinds of deck, chosen when the deck is created: spaced-repetition flashcards, [texts and theatre scenes revised chunk by chunk](texts.md), and PAO grids. All three live in the same sections, nav and search; this page covers the PAO grid.

## What a PAO grid is

PAO (Person-Action-Object) is a memory system for numbers. Each two-digit number from 00 to 99 gets a person, an action and an object — `49 | Dana Norton | juggling | a teapot` — so a six-digit number can be read as one number's person performing a second number's action on a third number's object. A single vivid scene then carries six digits.

A new PAO deck is an **empty** grid. Choosing the hundred people is the work, and the people who work are the ones you can picture, so DeLaClaw never pre-fills a list. The demo shows a few invented cells so the shape is visible — the personalised demo prompt asks for a grid of 8–12 cells and a short text or two alongside the cards, and the app adds sample training state itself; your own deck starts blank.

## The grid

- Ten columns on a wide card, five when the card itself is narrow (a phone, or a grid inside a one-column section), so cells stay tappable rather than shrinking to chips. The card spans its whole row and has no height cap: the grid is the deck.
- Every cell shows its number and the initials its number asks for (see the letter code below). A filled cell adds the person and **three dots** — person, action, object, in that order — each dot split in two halves: the left half is the reflex from the number (49 → Dana Norton), the right half the reflex back to it (Dana Norton → 49), and each half carries its own state in the text-chunk bar's colours: indigo new, amber due, pale green on track, solid green mastered (a stability of 21 days or more, review still ahead). The two directions are trained and scheduled apart, so the dot shows which one lags instead of hiding it behind the weaker: a green half beside an indigo one is a direction learned and its reverse never seen. A field not filled yet is a hollow dot, and a reverse reflex sitting out for shared wording is a hollow half — the direction that cannot be trained yet, never a colour. A muted legend above the grid names the dots, the halves and the colours, once a cell is filled, and a cell's tooltip spells out all six directions. An empty cell is dashed and muted.
- Tapping a cell edits it: person, action, object. A filled cell's modal also lists all six reflex directions — state, last recall time, next review — or why a direction cannot be trained yet. A person is required to fill a cell — the action and object can come later — and emptying a cell is its own confirmed action, never a save with blank fields.
- Search keeps the whole grid (a cell only means something at its position) and outlines the matching cells; a deck whose name and cells all miss the query is hidden. The Due / New / Mastered filters filter items, and a grid's scheduling is per reflex rather than per cell, so PAO decks sit those out and carry their own **Train** pill.
- Cells are positions, not items: they cannot be dragged, and cards or texts cannot be dropped into a grid. The deck itself reorders, nests in sections, renames and deletes like any other deck; deleting it deletes its entries.

## The letter code

One letter per digit says which initials each number asks for: under the default code, 49 asks for **DN**. The default is `OABCDESGHN` — O for 0 (the shape), A to E for 1 to 5 so the first half is simply alphabetical, then S, G, H, N for 6 to 9.

The code is yours, per deck: the deck's edit modal holds one field per digit. Preferring **V** for 5 (the Roman five) over E, or running a different code in a second grid, is one edit. A letter serving two digits is warned about, not blocked — the code is a personal mnemonic — but the initials will no longer tell those digits apart. A deck that never touches its code stores nothing and reads the default.

## Import and export

The grid's header imports and exports plain text, one line per number:

```text
# code: OABCDESGHN
00 | Olga Ozone | balancing | a soap bubble
49 | Dana Norton | juggling | a teapot
53 | Elsie Cactus
```

- Paste the text or pick a file. Tabs and semicolons separate fields as well as `|`, so a spreadsheet paste works unchanged. Blank lines and `#` comments are skipped; the number may be padded (`00`) or not (`0`); action and object may be left empty.
- The optional `# code:` header carries the letter code.
- Nothing is applied on paste. **Preview** shows how many entries are valid, which cells are new, which filled cells would be overwritten (by name), repeated numbers (the last line wins), every line that cannot be imported with its line number and reason, and a checkbox for the file's letter code when it differs from the deck's. Editing the text drops the preview, so what you confirm is always what was shown.
- Confirming writes the new and changed cells only; unchanged cells are not rewritten. If a write fails, the import stops, says so, and drops the preview so a fresh one can recount.
- Export is the same format — code first, filled cells in number order, empty cells absent — to copy or download. An export re-imports to exactly the same grid and code, which is also how a list built elsewhere gets in, and how yours gets out. A cell that itself contains a pipe, a tab or a backslash is escaped on the way out (`\|`, `\t`, `\\`) and read back as written, so nothing a cell says can break its line; semicolons and quotes need no escape.

## Training

The **Train** pill in a grid's header opens three layers over the filled cells only. A partial grid trains what it has: a people-first grid can drill people, and the menu says plainly when scenes are not possible yet.

Training is also reached from the top of the tab: as soon as a PAO deck exists, the Memory toolbar carries a **PAO** button beside Flashcards and Texts, and a section with a grid below it carries a PAO pill beside its card and text pills, counting due and new reflexes. One filled grid opens its training menu straight away; several ask which grid first — a session is never merged across grids, whose scenes would mix two letter codes. A grid with no filled cells yet says so instead of opening an empty session. Today shows the same entry once a grid has cells in it: the due and new reflex counts in Memory Review, a **Train PAO** button (it stays even when the reflexes are caught up, because scenes and long numbers train whatever the schedule says), and a PAO row in the Memory overview card. The overview counts what is **due** only, for cards, chunks and reflexes alike; new material keeps its own line in Memory Review, so a fresh grid never reads as hundreds due.

- **Reflexes.** One cell, one direction, timed. Each entry carries up to six reflexes — number → person, action or object, and person, action or object → number — and each is scheduled on its own with the same FSRS the flashcards use, in its own `pao_stats` row. Tap to reveal: your time is shown and outlines a suggested grade (under two seconds Easy, under five Good, slower Hard), but any of the four grades overrides it, and Again is always yours to give. Due reflexes come first, short intervals ahead of the merely overdue, and no new reflex is served while anything is due in the deck. A reverse reflex whose wording another cell shares sits out — "juggling → ?" must have exactly one answer — until the grid tells the cells apart.
- **Scenes.** Five six-digit numbers at a time. Encoding shows the digits, you build the scene in your head and tap Done, and the whole set is recalled at the end, so the first scene has had time to fade. Decoding shows a scene in words and you type the six digits, scored exactly, pair by pair at its own position.
- **Long numbers.** 12, 30 or 60 digits as scenes of six: timed encoding of the whole chain, then the full recall, scored per scene with the digits right alongside. A missed cell pulls both directions of its role due in Reflexes — the number failed to summon the image, or the image failed to give the number back, and the long number cannot tell which. Scenes store nothing; only the long number moves a schedule.

Digits only, everywhere: each typed field is one scene and holds six digits at most — letters and separators never land, a seventh digit does nothing, and an overlong paste fills the scene without pushing out what was there. Filling a recall scene moves to the next one; Backspace at a scene's start steps back. Rewording a cell resets the reflexes that wording carried and no others — not by deleting anything: each stats row carries the wording it was trained on, and a row that no longer matches the cell is simply ignored, so putting the old wording back before retraining revives its schedule exactly, while retraining the new wording overwrites it. Stats written before that fingerprint existed keep their schedule and are stamped on their next review. Sessions run in read-only mode without recording, like every other practice. PAO counts never move the flashcard or text numbers: reflexes are counted as reflexes, in their own line.

## Data model

| Table | Contents |
|---|---|
| `flashcard_decks` | `deck_type` gains `'pao'`; `pao_code` holds the ten-letter code, null until edited |
| `pao_entries` | id, deck_id (FK, CASCADE on delete), number (0–99, unique per deck), person, action, object, owner_id, timestamps |
| `pao_stats` | id, entry_id (FK, CASCADE on delete), direction (unique per entry), `wording` (the role text the row was trained on; null on rows written before it existed), the shared FSRS fields, last latency and the last twenty latencies, owner_id, timestamps |

One row per filled cell; empty cells have no row, and a reflex row appears only when that direction is first trained or pulled forward (a pulled row has a `next_review` and no `last_review` yet). Entries and stats travel with every backend (their own files on Drive, tables in Local SQLite, in memory in Demo), with backups, and with the offline cache. Deck and section deletes remove both explicitly in the app as well, because the FK cascade is Local SQLite only; stats are keyed by entry, so converting a deck to a section carries them untouched, and the letter code follows the entries into the bucket that receives them.

Parsing, the letter code, reflex planning and scene scoring are pure helpers in `js/pao-pure.js`, tested without a browser.
