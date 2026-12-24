# DeLaClaw CODEMAP — T2 enriched

> Generated 2026-12-24T00:15:16.173Z from 55 modules (v2.32.337). Total LOC 46226. Do not hand-edit.
> Source: `scripts/generate-codemap.js`

## How to use (AI agents)

1. Before editing a feature, read its entry here: `CODEMAP.json` → features[feature]
2. Check `depends_on` to reuse, `dependents` to assess blast radius, `tables` + `state` for data impact, `ui_components` for style reuse.
3. `welcome.js` aggregates all others — changes to any feature likely need welcome check.
4. Guards: if modifying interactive element, ensure `guard()` or `pendingSet` pattern per AGENTS.md 1.2.

## Features (8)

| Feature | LOC | Tables | State | Depends | Dependents | UI | Guards | esc | i18n |
|---------|-----|--------|-------|---------|------------|----|--------|-----|------|
| birthdays | 631 | birthdays | allBirthdays,currentView,db,js | calendar-pure,i18n,icons,privacy,state,utils | main.js | modal,btn,toast | - | 9 | 32 |
| flashcards | 5774 | flashcard_decks,flashcard_notes,flashcards,pao_entries,pao_stats,settings,text_line_progress,texts | currentView,db,forward,js,readOnlyMode,reverse | i18n,icons,item-utils,logo,pao-pure,scene-parse,sections-pure,state,utils | main.js,welcome.js | page-empty-state,modal,btn,project-card,card-header,empty-state,toast,pill | pendingSet | 203 | 257 |
| habits | 3929 | habit_categories,habit_completions,habits | _historyHabitId,allHabitCompletions,allHabits,currentView,db,driveAdapter,js,markCalDirty | attachments,calendar-pure,frequency-rule,i18n,icons,item-utils,pending-next-due,privacy,sections-pure,shared-pointers,sharing-ui,state,utils | calendar-sync.js,calendar.js,demo-chooser.js,main.js,welcome.js | page-empty-state,modal,btn,project-card,empty-state,toast | pendingSet | 61 | 139 |
| lists | 2140 | list_items,lists | allListItems,allLists,currentView,db,driveAdapter,js,sharing | attachments,i18n,icons,item-utils,privacy,sections-pure,shared-pointers,sharing-ui,state,utils | main.js | page-empty-state,modal,bucket-card,btn,project-card,card-header,empty-state,toast | pendingSet | 43 | 54 |
| todos | 2971 | todo_categories,todos | currentView,db,driveAdapter,js,markCalDirty,sharing,syncCalendarTable | attachments,calendar-pure,i18n,icons,item-utils,privacy,sections-pure,shared-pointers,sharing-ui,state,utils | calendar-sync.js,calendar.js,main.js,welcome.js | page-empty-state,modal,btn,project-card,empty-state,toast | pendingSet | 59 | 110 |
| welcome | 927 | - | allBirthdays,allHabitCompletions,allHabits,currentView,db,js,sharing | attachments,calendar,calendar-pure,flashcards,habits,i18n,icons,item-utils,privacy,sections-pure,sharing-ui,state,todos,utils | main.js | modal,app-header,btn | pendingSet | 87 | 54 |

## Core modules (49)

| Module | LOC | Tables | Depends | Dependents | Risks |
|--------|-----|--------|---------|------------|-------|
| main | 4346 | daily_visits,settings,todos | ./migrations/version-compare,agents-ui,backend-logos,birthdays | - | esc:12,guard+pendingSet,window:8 |
| i18n | 2949 | - |  | agents-ui.js,attachments.js,birthdays.js,calendar-sync.js | pendingSet |
| sharing-drive | 2777 | groups | drive-folders,i18n,sharing-envelope,sharing-file-reconcile | main.js,sharing.js | - |
| drive | 2063 | - | ../migrations/drive-migrations.js,../migrations/version-compare.js,./../migrations/drive-migrations,./../migrations/version-compare | - | pendingSet |
| item-utils | 1817 | - | db,i18n,icons,state | agents-ui.js,attachments.js,batch-import.js,birthdays.js | esc:1,window:1 |
| sharing-ui | 1340 | events,habit_categories,habit_completions,habits,list_items,todo_categories,todos | attachments,backend-logos,i18n,icons | batch-import.js,calendar.js,events.js,groups.js | esc:44,pendingSet,window:8 |
| calendar-sync | 1269 | birthdays,events,gcal_sync,habits,settings,todos | calendar-pure,drive-folders,habits,i18n | main.js | - |
| calendar | 1263 | - | attachments,calendar-pure,events,habits | main.js,welcome.js | esc:31,window:8 |
| utils | 1101 | flashcards,x | calendar-pure,i18n,icons,sections-pure | - | esc:9,window:6 |
| events | 986 | events | attachments,calendar-pure,i18n,icons | calendar.js,main.js | esc:13,pendingSet,window:8 |
| groups | 819 | - | calendar-pure,i18n,icons,privacy | main.js | esc:14,window:6 |
| calendar-pure | 717 | - |  | batch-import.js,birthdays.js,calendar-sync.js,calendar.js | - |
| sections-pure | 617 | flashcard_decks |  | calendar.js,flashcards.js,groups.js,habits.js | - |
| demo-chooser | 604 | - | calendar-pure,habits,i18n,icons | - | - |
| delegation | 596 | - |  | - | window:1 |
| attachments | 586 | - | i18n,icons,state,utils | calendar.js,events.js,habits.js,lists.js | esc:15,pendingSet |
| batch-import | 568 | - | calendar-pure,icons,import-pure,sharing-ui | - | esc:10 |
| pao-pure | 492 | - |  | demo-chooser.js,flashcards.js | - |
| hero | 448 | - | logo | main.js | - |
| offline-cache | 439 | - | ./i18n,./state,i18n.js,state.js | drive.js,main.js,sharing.js | - |
| scene-parse | 403 | text_line_progress,texts |  | flashcards.js | - |
| demo | 355 | x | ../migrations/drive-migrations.js,../migrations/version-compare.js,./../migrations/drive-migrations,./../migrations/version-compare | drive.js | - |
| logo | 257 | - |  | flashcards.js,hero.js,main.js | - |
| frequency-rule | 248 | - | calendar-pure | habit-import.js,habits.js | - |
| privacy | 236 | - | i18n,icons,privacy-pure,state | birthdays.js,calendar.js,events.js,groups.js | esc:12,pendingSet,window:3 |
| icons | 218 | - |  | agents-ui.js,attachments.js,batch-import.js,birthdays.js | - |
| sharing-file-reconcile | 217 | - |  | drive.js,sharing-drive.js | - |
| agents-ui | 207 | agent_grants | db,i18n,icons,state | main.js | esc:31,window:5 |
| sharing-interface | 200 | - |  | main.js,sharing-drive.js,sharing-ui.js,sharing.js | - |
| sharing | 191 | - | offline-cache,sharing-drive,sharing-envelope,sharing-interface | - | - |
| rest | 162 | x |  | main.js | - |
| shared-pointers | 161 | - | privacy-pure | events.js,groups.js,habits.js,lists.js | - |
| habit-import | 143 | - | frequency-rule,import-pure | - | - |
| privacy-pure | 142 | - |  | privacy.js,shared-pointers.js,sharing-ui.js | - |
| import-pure | 135 | - |  | batch-import.js,habit-import.js,todo-import.js | - |
| db | 131 | todos | db | agents-ui.js,db.js,item-utils.js,main.js | pendingSet |
| todo-import | 94 | - | import-pure | - | - |
| sharing-mutation-queue | 83 | - |  | sharing-drive.js | - |
| daily-visits | 77 | - |  | main.js | - |
| state | 76 | - | db | agents-ui.js,attachments.js,batch-import.js,birthdays.js | window:1 |
| sharing-envelope | 67 | - |  | sharing-drive.js,sharing-ui.js,sharing.js | - |
| drive-backup-policy | 67 | - | ../migrations/version-compare.js,./../migrations/version-compare | drive.js | - |
| llm-services | 44 | - | utils | demo-chooser.js | - |
| drive-folders | 43 | - |  | calendar-sync.js,drive.js,main.js,sharing-drive.js | - |
| pending-next-due | 32 | - |  | habits.js | - |
| bootstrap | 26 | - |  | - | - |
| backend-logos | 23 | - |  | main.js,sharing-ui.js | - |
| sw-register | 16 | - |  | - | - |
| version | 3 | - |  | utils.js | - |

## Tables → used by

| Table | Used by |
|-------|---------|
| birthdays | birthdays, calendar-sync |
| daily_visits | main |
| flashcard_notes | flashcards |
| flashcards | flashcards, utils |
| groups | sharing-drive |
| habit_completions | habits, sharing-ui |
| habits | calendar-sync, habits, sharing-ui |
| list_items | lists, sharing-ui |
| lists | lists |
| pao_entries | flashcards |
| pao_stats | flashcards |
| projects | - |
| prompts | - |
| settings | calendar-sync, flashcards, main |
| tasks | - |
| text_line_progress | flashcards, scene-parse |
| texts | flashcards, scene-parse |
| todos | calendar-sync, db, main, sharing-ui, todos |

## Adapters

All business logic talks to `db.js` proxy. Implementations in `js/adapters/` must expose `from(table).select/insert/update/delete`.

- rest.js: Bun+SQLite REST
- demo.js: in-memory (seeded)
- drive.js: in-memory + Drive JSON persistence
- offline-cache.js: wraps any adapter, IndexedDB

## CSS registry (reusable)

- view-tab, page-empty-state, modal, settings-data-btn, bucket-card, usage-stats-container, app-header, search-wrap, btn, project-card, card-header, card-body, empty-state, toast, pill

## Freshness

- Pre-commit: regenerates JSON+MD, fails if not staged
- Test: `bun tests/tests.js` asserts JSON is up-to-date (soon)
