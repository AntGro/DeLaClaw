# Character Limits

This page lists the maximum lengths for text fields across DeLaClaw, and how
each one is enforced. Most limits are enforced by the input field itself;
a few are additionally checked when saving, and the sharing group name is
enforced at the backend boundary.

## Item text

| Surface | Limit |
| --- | --- |
| TODO quick-add (TODOs page, Welcome) | 4000 |
| TODO inline edit | 4000 |
| List item quick-add | 2000 |
| List item inline edit | 2000 |
| Habit quick-add (Habits page) | 1000 |
| Habit quick-add (Welcome) | 1000 |
| Habit add/edit (name) | 1000 |
| Habit inline edit (name) | 1000 |
| Habit completion note edit | 500 |
| Group message (send, edit) | 5000 |

The TODO quick-add shows a live character counter (warning past
70%, danger past 90%) but relies on the input cap alone.

## Names, titles, notes

| Field | Limit |
| --- | --- |
| TODO / habit category, create | name 80, shortname 20 |
| TODO / habit category, edit | name 80, shortname 20 |
| List name (create, edit) | 100, shortname 20 |
| Deck shortname (create) | 20 |
| Birthday name (add, edit) | 200, note 500 |
| Calendar event title (add, edit) | 200, note 1000 |
| Sharing group name (create, rename) | 60 |
| Sharing member rename | 50 |
| Agent name | 80 |
| Habit custom frequency-rule free text | 300 |
| List item note (inline edit) | 1000000 |
| PAO letter code, per digit | one letter (the field accepts 2 characters so a replacement can be typed over the old one; only the last letter is kept) |
| PAO training, typed digits | 6 digits per field — one scene. Not a `maxlength`: the field is cleaned on input, so separators are stripped first and a seventh digit simply does not land |

The sharing group name limit is enforced at the backend boundary as well as
in the input field, so it holds even if the input cap is bypassed. A group
message's 5,000 characters are the same kind of rule: the messaging engine
refuses a longer send or edit whatever the composer allowed, trimmed and
text only, and a counter appears in the composer only near the limit. That
is manners inside the app, not a boundary around the data — the conversation
is a file every member can write in Drive, so a member editing it directly
is bound by none of this. Two neighbouring limits are not lengths: 20 sends
a minute per group, and the newest 200 messages kept, older ones pruned.
See [Sharing](sharing.md#messages-the-group-conversation).

## No limit

Flashcard questions and answers (add, edit, inline edit), flashcard draft
content, deck names, all text-revision fields (title, author, content), and
PAO cell fields (person, action, object — in the cell modal and in an
import alike) have no maximum length. A PAO cell still needs a person to
exist, and its number is 0–99 by construction; those are shape rules, not
length limits.

## Display truncation (not input limits)

List item notes (500, with show-more), flashcard fronts in
list views (90), draft content in list views (120). Calendar chips are not
a fixed count: a month cell shows as many as fit its measured height and
puts the rest behind a `+N` counter, a week cell shows every chip and
scrolls, and only Today's Coming Up strip keeps a fixed 3 plus a counter
(phones and the year view show dots instead). See [Calendar](calendar.md).
These only affect how much is shown, not how much can be entered.
