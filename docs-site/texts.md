# Memory — Texts and Theatre

A text deck holds whole texts revised chunk by chunk: a poem, a speech, a scene. The Memory tab's other deck kinds are flashcards and [PAO grids](memory.md); all three live in the same sections, nav and search, and a section may hold them together.

A text is cut into chunks of a set number of blocks (four by default), each chunk carrying its own spaced-repetition schedule — the same FSRS the flashcards use — and its own score history. A revision shows the blocks before the chunk as context (three by default), so a chunk is never recalled out of nowhere, then the chunk masked, revealed in order.

## Plain texts and scenes

A text with no role is plain: every line is yours to recall.

Naming a **focus role** makes it a scene. The content is then blocks — dialogue as `<ROLE: ...>`, which may span lines, stage directions as `<**...**>`, inline directions as `**...**` — and anything outside a block is ignored by the parser. Speaker cues are case-insensitive and display as written; the role field suggests the speakers the text actually contains and warns when the role you named is not among them. One block is one reveal unit, so a speech you want in pieces is written as several blocks.

Only your role is practised. Leading cues and directions reveal themselves up to your first line, and revealing one of your lines also reveals everything after it up to your next — other people's lines are never waited for, never tapped and never scored. They reveal neutrally: a cue is not known or failed. Your lines toggle known and failed, and the chunk's rating comes from that ratio alone — all of them Good, half or more Hard, under half Again. There is no self-grading to argue with.

Clicking a revealed line cycles it forward: your line goes known, failed, rolled back; a cue or direction rolls back at once. Rolling back re-masks that line and everything after it, so a passage can be gone over again from any point without leaving the chunk.

## Role-less chunks

A scene has stretches where your character says nothing. Those chunks stay on the chunk bar, because the bar is the shape of the text, but they are **green hatched** — the mastered green in stripes, never new, never due, no score fill. Fine as they are, but not learned, and the hatching is the difference.

They are out of everything that counts. Revision counts, filters, Continue, Today and the `M/T chunks` label all count **revisable chunks only, both sides**, so the label can actually reach full and a scene with no revisable chunk says so instead of reading 0/0. Chunk positions stay positions in the whole text — chunk 7 of 20 is where you are, not how much is yours. A role-less chunk cannot be revised, and its stats view is the note that it holds none of your lines, whatever an old progress row says.

## What gets revised, and when

- **No new material while anything is due**, inside the scope you asked for — the whole tab, a section's subtree, or one deck. The single-chunk picker serves due chunks first, the least retrievable ahead, ties broken by chunk order so a text is learned following its flow; new chunks only appear once nothing in that scope is pending. Search and page filters never narrow a session.
- **Revise all** and **revise from a chunk** are exempt, deliberately: one session over every revisable chunk in order, boundaries marked, each chunk keeping the mode it would have had alone. Stopping after some chunks scores exactly those; a half-revealed chunk scores nothing, and closing without submitting saves nothing.
- **Not due is practice only.** A chunk revised before its date — including one already done today — carries a Practice badge, shows no rating and makes no FSRS write. Its score still joins the chunk's history, because the history is what you did, not what was scheduled. A text with nothing due at all samples a chunk for free practice rather than refusing.
- Sessions in read-only mode run normally and record nothing, like every other practice.

## The chunk bar and panel

Each segment is a chunk: indigo new, amber due, pale green on track, solid green mastered (a stability of 21 days or more, review still ahead), green hatched for a role-less scene chunk. A fill inside the segment carries the latest score as its width, and a score of nothing gets a red left border, since a chunk revised and failed must never look like one never revised.

A segment opens a panel — stats, edit, revise this chunk, revise from here. Stats are status, next review, the last twenty scores and their curve once there are two. Hover waits two seconds, a click or keyboard focus opens at once.

Editing one chunk is wording only: the speakers and direction wrappers are preserved, and the edit is refused if re-chunking would move any other chunk. Only that chunk's schedule and score history reset. Editing the whole text — content, blocks per chunk, or the focus role — drops the text's progress, because progress is only valid for the chunking it was earned under, and stale scheduling must never attach to re-cut material. Changing the role is therefore starting the scene again as someone else, which is what it is.

## Data model

| Table | Contents |
|---|---|
| `texts` | id, deck_id (FK, CASCADE on delete), title, author, content, blocks_per_chunk, context_blocks, focus_role (null for a plain text), language ('fr', 'en' or 'es'; the dictation language of the Speak check, French when unset), owner_id |
| `text_line_progress` | id, text_id (FK, CASCADE on delete), chunk_index, the shared FSRS fields, recent_scores (the last twenty ratios), owner_id |

Scene parsing, chunking, reveal cascades, revise modes and chunk edits are pure helpers in `js/scene-parse.js`, tested without a browser. Text fields have no length limit — see [Character Limits](char-limits.md). Texts are private: there is no sharing for Memory.

## Related

- [Memory — PAO Grids](memory.md) — the third deck kind
- [Character Limits](char-limits.md)
- [Architecture](architecture.md) — where Memory sits in the schema
