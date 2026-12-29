# Commit Checklist

Every commit message must include a `Checked:` trailer confirming that the
committer reviewed the impact of their changes on each area below. Every tag
carries a marker: `[x]` = the diff touches this area, `[~]` = it does not. A
bare tag means "not yet decided" and the `commit-msg` hook rejects it. Decide
each tag on its own; no batch-marking.

Before the trailer, the commit itself: bump `latest` in `VERSION` by hand,
run `node extension/package.mjs` and stage `extension/dist/` (the pre-commit
hook does not run it, and the suite asserts both stamped manifests equal
`VERSION`), regenerate the Gallery replicas if the rendered UI changed, then
run `node tests/tests.js` on that exact tree. CI runs only on `main` push and
PRs into `main`, so on `dev` that local run is the only gate there is.

## Format

```
feat: add foo bar

Description of changes.

Checked: versioning [x], i18n [x], docs [x], readme [x], checklist [x], tests [x], welcome [x], prompts [x], xss [x]
```

With the areas this commit does not touch marked `[~]`:

```
Checked: versioning [x], i18n [x], docs [~], readme [~], checklist [~], tests [x], welcome [~], prompts [~], xss [x]
```

## Checklist items

| Tag | What to check |
|---|---|
| **versioning** | `latest` in `VERSION` is bumped by hand and staged — pre-commit rejects the commit without it, then regenerates `js/version.js`, `sw.js` `CACHE_VERSION`, CODEMAP and `privacy.html`. It does not package the extension: `node extension/package.mjs` is yours, before the suite. Does this commit change the DB schema (new table, new column, renamed field)? If so: does `server/schema.sql` need updating? Does a migration entry need adding for Local (`local-migrations.js`) and Drive (`drive-migrations.js`)? |
| **i18n** | All new user-facing strings go through `t()` in `js/i18n.js`. Keys added for all three languages (EN, FR, ES). No hardcoded text in JS/HTML that the user will see. |
| **docs** | Does this change affect anything documented in `docs-site/`? Setup steps, architecture, privacy implications (new external requests, new data storage), browser support, accessibility, third-party dependencies, or attributions. |
| **readme** | Does this change affect the `README.md`? New features, changed backend modes, file structure changes, setup steps, feature list, file tree. Includes the Gallery replicas: if the change alters the rendered UI of a replicated tab or session, the affected SVG generator must be updated and the renders regenerated in the same commit (see AGENTS.md §7). Includes the announcements Tips: a new feature or a changed interaction may need a tip added or a tip simulation updated in the same commit (see AGENTS.md §7). |
| **checklist** | Does this change introduce a new area that future commits should review? If so, add the new tag here and to the `commit-msg` hook's `REQUIRED_TAGS` array. |
| **tests** | Not only "do tests pass" — and on `dev` nobody else runs them: CI is main-only, so the local `node tests/tests.js` before pushing is the gate. **Should the test pool change?** Does this commit add new logic, new UI behavior, new adapter methods, or new edge cases that need test coverage? Were existing tests invalidated by the change? |
| **welcome** | Does this change affect anything Welcome shows — TODOs, habits, Memory reviews (flashcards, texts, PAO), stats, or the Coming Up strip (birthdays, events, TODOs, habits through the Calendar tab's day cells)? Lists and Groups are not on it. If so, verify `renderWelcome()` / `refreshWelcome()` still render correctly with the change. |
| **prompts** | Does this change alter a data shape or behaviour the user-facing LLM prompts describe? Those are the demo prompt (`js/demo-chooser.js`) and the batch-import prompts (`js/batch-import.js` with `js/todo-import.js`, `js/habit-import.js` and the Memory text/PAO imports in `js/flashcards.js`) — a field, deck type or rule they don't know about is a prompt that generates data the app then rejects or drops. The `prompts` table is storage-only legacy no module queries, and there is no `CLAW.md`; neither is what this tag checks. |
| **xss** | All user-sourced data (`name`, `text`, `note`, `brand`, `frequency_rule`, etc.) must be wrapped in `esc()` when interpolated into `innerHTML` / template literals. `renderMd()` and `truncateWithShowMore()` already call `esc()` internally — no double-wrapping for fields passed through those. `showConfirmAction` uses `.textContent` by default and is safe without `esc()`; its `messageHtml`/`detailHtml` options take `innerHTML` and only content already run through `renderMd`. |

## Skipping the hook

For exceptional cases (e.g. automated tooling, bulk reformats). `--no-verify` skips pre-commit too, so `VERSION`, `js/version.js`, `sw.js`, CODEMAP and `privacy.html` are then yours to keep in sync by hand, and the suite freshness tests will catch a miss:

```bash
git commit --no-verify -m "chore: bulk reformat"
```

Use sparingly. The checklist exists to prevent regressions.
