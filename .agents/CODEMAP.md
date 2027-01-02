# DeLaClaw CODEMAP — T2 enriched

> Generated from 80 modules (v2.99.1). Total LOC 73341. Do not hand-edit.
> Source: `scripts/generate-codemap.js`

## How to use (AI agents)

1. Before editing a feature, read its entry here: `CODEMAP.json` → features[feature]
2. Check `depends_on` to reuse, `dependents` to assess blast radius, `tables` + `state` for data impact, `ui_components` for style reuse.
3. `welcome.js` aggregates all others — changes to any feature likely need welcome check.
4. Guards: if modifying interactive element, ensure `guard()` or `pendingSet` pattern per AGENTS.md 1.2.

## Features (10)

| Feature | LOC | Tables | State | Depends | Dependents | UI | Guards | esc | i18n |
|---------|-----|--------|-------|---------|------------|----|--------|-----|------|
| birthdays | 484 | birthdays | allBirthdays,currentView,db | avatar-crop,calendar-pure,i18n,icons,privacy,refresh-cooldown,state,utils | main.js | modal,btn,toast | - | 9 | 32 |
| calendar | 1439 | - | allBirthdays,allEvents,allHabits,currentView,driveAdapter,sharing | attachments,calendar-pure,events,habits,i18n,icons,item-utils,privacy,refresh-cooldown,sections-pure,sharing-ui,state,todos,utils | main.js,welcome.js | page-empty-state,modal,btn | - | 32 | 25 |
| events | 992 | events | allEvents,currentView,db,driveAdapter,markCalDirty,sharing,syncCalendarTable | attachments,calendar-pure,i18n,icons,privacy,refresh-cooldown,shared-pointers,sharing-ui,state,utils | calendar.js,main.js,sharing-ui.js | modal,btn,toast | pendingSet | 13 | 39 |
| flashcards | 7482 | flashcard_decks,flashcard_notes,flashcards,pao_entries,pao_stats,settings,text_line_progress,texts | currentView,db,forward,gen,readOnlyMode,reverse | asr,audio-run-pure,bucket-picker,demo-chooser,i18n,icons,item-utils,llm-services,logo,pao-pure,refresh-cooldown,scene-parse,sections-pure,state,tts,utils,wake-lock | main.js,welcome.js | page-empty-state,modal,btn,project-card,project-card-header,category-nav-btn,toast | guard,pendingSet | 212 | 293 |
| groups | 2955 | - | currentView,db,demoMode,readOnlyMode,sharing,sharingInitFailed | announcements,bucket-picker,calendar-pure,games,games-visibility,group-chess,group-messages,i18n,icons,item-utils,privacy,refresh-cooldown,sections-pure,shared-pointers,shared-routing,sharing-ui,state,utils | main.js | page-empty-state,modal,btn,toast | - | 183 | 140 |
| habits | 3968 | habit_categories,habit_completions,habits | _historyHabitId,allHabitCompletions,allHabits,currentView,db,driveAdapter,markCalDirty,sharing,syncCalendarTable | attachments,batch-import,bucket-picker,calendar-pure,frequency-rule,habit-import,i18n,icons,item-utils,pending-next-due,privacy,refresh-cooldown,sections-pure,shared-pointers,shared-routing,sharing-ui,state,utils | calendar-sync.js,calendar.js,demo-chooser.js,main.js,sharing-ui.js,welcome.js | page-empty-state,modal,btn,project-card,category-nav-btn,toast | pendingSet | 55 | 139 |
| lists | 2389 | list_items,lists | allListItems,allLists,currentView,db,driveAdapter,sharing | add-position-pure,attachments,bucket-picker,i18n,icons,item-utils,privacy,refresh-cooldown,sections-pure,shared-pointers,shared-routing,sharing-ui,state,utils | main.js,sharing-ui.js | page-empty-state,modal,btn,project-card,project-card-header,category-nav-btn,toast | pendingSet | 46 | 62 |
| privacy | 300 | - | db | i18n,icons,privacy-gate,privacy-pure,state,utils | birthdays.js,bucket-picker.js,calendar.js,events.js,groups.js,habits.js,lists.js,main.js,todos.js,welcome.js | modal,btn,toast | pendingSet | 12 | 14 |
| todos | 3039 | todo_categories,todos | currentView,db,driveAdapter,markCalDirty,sharing,syncCalendarTable | add-position-pure,attachments,batch-import,bucket-picker,calendar-pure,i18n,icons,item-utils,privacy,refresh-cooldown,sections-pure,shared-pointers,shared-routing,sharing-ui,state,todo-import,utils | calendar-sync.js,calendar.js,main.js,sharing-ui.js,welcome.js | page-empty-state,modal,btn,project-card,category-nav-btn,toast | pendingSet | 58 | 111 |
| welcome | 926 | - | allBirthdays,allHabitCompletions,allHabits,currentView,db,sharing | attachments,bucket-picker,calendar,calendar-pure,flashcards,habits,i18n,icons,item-utils,privacy,refresh-cooldown,sharing-ui,state,todos,utils | main.js | modal,app-header,btn,category-nav-btn | pendingSet | 85 | 56 |

## Core modules (70)

| Module | LOC | Tables | Depends | Dependents | Risks |
|--------|-----|--------|---------|------------|-------|
| main | 4350 | daily_visits,settings,todos | agents-ui,backend-logos,birthdays,calendar,calendar-pure,calendar-sync,daily-visits,db,demo,demo-categories,demo-chooser,demo-data,drive,drive-folders,events,flashcards,games,games-visibility,groups,habits,hero,i18n,icons,item-utils,lists,logo,migrations/version-compare,offline-cache,privacy,privacy-gate,rest,sharing,sharing-interface,state,todos,utils,welcome | - | esc:12,guard+pendingSet,window:33 |
| i18n | 3735 | - |  | agents-ui.js,attachments.js,avatar-crop.js,birthdays.js,bucket-picker.js,calendar-sync.js,calendar.js,demo-chooser.js,drive.js,events.js,flashcards.js,games-visibility.js,games.js,group-backgammon.js,group-chess.js,group-tarot.js,groups.js,habits.js,item-utils.js,lists.js,main.js,offline-cache.js,privacy-gate.js,privacy.js,sharing-drive.js,sharing-ui.js,todos.js,utils.js,welcome.js | pendingSet |
| games | 3706 | settings | announcements,backgammon,chess,games-visibility,i18n,icons,state,tarot,utils | group-backgammon.js,group-chess.js,group-tarot.js,groups.js,main.js | esc:98,pendingSet,window:28 |
| sharing-drive | 3638 | groups,settings | drive-folders,group-games,group-messages,i18n,sharing-envelope,sharing-file-reconcile,sharing-interface,sharing-mutation-queue,utils | sharing.js | - |
| announcements | 2634 | settings |  | games.js,groups.js | esc:1 |
| drive | 2067 | - | demo,drive-backup-policy,drive-folders,i18n,migrations/drive-migrations,migrations/version-compare,offline-cache,sharing-file-reconcile | main.js | pendingSet |
| group-backgammon | 1953 | - | backgammon,games,games-visibility,group-games,i18n,icons,sharing-ui,state,utils | group-chess.js | esc:47,pendingSet,window:18 |
| group-games | 1929 | - | backgammon,chess,games-visibility,tarot | group-backgammon.js,group-chess.js,group-tarot.js,sharing-drive.js,sharing-ui.js,sharing.js | - |
| item-utils | 1842 | - | add-position-pure,db,i18n,icons,state,utils | calendar.js,flashcards.js,groups.js,habits.js,lists.js,main.js,todos.js,welcome.js | esc:2,window:1 |
| sharing-ui | 1512 | events,habit_categories,habit_completions,habits,list_items,todo_categories,todos | attachments,avatar-crop,backend-logos,events,group-games,habits,i18n,icons,lists,privacy-pure,sharing-envelope,sharing-interface,state,todos,utils | batch-import.js,calendar.js,events.js,group-backgammon.js,group-chess.js,group-tarot.js,groups.js,habits.js,lists.js,todos.js,welcome.js | esc:58,pendingSet,window:25 |
| tts-pocket | 1507 | - |  | tts.js | window:1 |
| utils | 1322 | flashcards | calendar-pure,i18n,icons,sections-pure,state,version | agents-ui.js,attachments.js,avatar-crop.js,batch-import.js,birthdays.js,bucket-picker.js,calendar-sync.js,calendar.js,events.js,flashcards.js,games-visibility.js,games.js,group-backgammon.js,group-chess.js,group-tarot.js,groups.js,habits.js,item-utils.js,lists.js,llm-services.js,main.js,privacy-gate.js,privacy.js,sharing-drive.js,sharing-ui.js,todos.js,welcome.js | esc:9,window:7 |
| calendar-sync | 1273 | birthdays,events,gcal_sync,habits,settings,todos | calendar-pure,drive-folders,habits,i18n,icons,state,todos,utils | main.js | - |
| asr | 1126 | - |  | flashcards.js | window:1 |
| group-chess | 1049 | - | chess,games,games-visibility,group-backgammon,group-games,group-tarot,i18n,icons,sharing-ui,state,utils | groups.js | esc:23,pendingSet,window:10 |
| backgammon | 815 | - |  | games.js,group-backgammon.js,group-games.js | - |
| group-tarot | 802 | - | games,games-visibility,group-games,i18n,icons,sharing-ui,state,tarot,utils | group-chess.js | esc:23,pendingSet,window:6 |
| group-messages | 728 | - | sharing-file-reconcile | groups.js,sharing-drive.js,sharing.js | - |
| calendar-pure | 717 | - |  | batch-import.js,birthdays.js,calendar-sync.js,calendar.js,demo-chooser.js,events.js,frequency-rule.js,groups.js,habits.js,main.js,todos.js,utils.js,welcome.js | - |
| delegation | 704 | - |  | - | window:1 |
| chess | 693 | - |  | games.js,group-chess.js,group-games.js | - |
| sections-pure | 617 | flashcard_decks |  | calendar.js,flashcards.js,groups.js,habits.js,lists.js,todos.js,utils.js | - |
| tarot | 611 | - |  | games.js,group-games.js,group-tarot.js | - |
| demo-chooser | 605 | - | calendar-pure,habits,i18n,icons,llm-services,pao-pure | flashcards.js,main.js | - |
| attachments | 586 | - | i18n,icons,state,utils | calendar.js,events.js,habits.js,lists.js,sharing-ui.js,todos.js,welcome.js | esc:15,pendingSet |
| batch-import | 568 | - | calendar-pure,icons,import-pure,llm-services,sharing-ui,state,utils | habits.js,todos.js | esc:10 |
| pao-pure | 526 | - |  | demo-chooser.js,flashcards.js | - |
| tts | 507 | - | tts-pocket | flashcards.js | window:1 |
| hero | 448 | - | logo | main.js | - |
| offline-cache | 439 | - | i18n,state | drive.js,main.js,sharing.js | - |
| scene-parse | 421 | text_line_progress,texts |  | flashcards.js | - |
| sharing-interface | 380 | - |  | main.js,sharing-drive.js,sharing-ui.js,sharing.js | - |
| bucket-picker | 355 | - | i18n,icons,privacy,utils | flashcards.js,groups.js,habits.js,lists.js,todos.js,welcome.js | esc:9,window:1 |
| demo | 355 | - | migrations/drive-migrations,migrations/version-compare | drive.js,main.js | - |
| sharing | 342 | - | avatar-crop,group-games,group-messages,offline-cache,sharing-drive,sharing-envelope,sharing-interface | main.js | - |
| privacy-gate | 272 | - | i18n,icons,privacy-gate-pure,utils | main.js,privacy.js | esc:6,pendingSet,window:4 |
| audio-run-pure | 258 | - |  | flashcards.js | - |
| avatar-crop | 258 | - | i18n,icons,utils | birthdays.js,sharing-ui.js,sharing.js | esc:1 |
| logo | 257 | - |  | flashcards.js,hero.js,main.js | - |
| frequency-rule | 248 | - | calendar-pure | habit-import.js,habits.js | - |
| games-visibility | 246 | settings | i18n,icons,state,utils | games.js,group-backgammon.js,group-chess.js,group-games.js,group-tarot.js,groups.js,main.js | esc:3,window:1 |
| icons | 236 | - |  | agents-ui.js,attachments.js,avatar-crop.js,batch-import.js,birthdays.js,bucket-picker.js,calendar-sync.js,calendar.js,demo-chooser.js,events.js,flashcards.js,games-visibility.js,games.js,group-backgammon.js,group-chess.js,group-tarot.js,groups.js,habits.js,item-utils.js,lists.js,main.js,privacy-gate.js,privacy.js,sharing-ui.js,todos.js,utils.js,welcome.js | - |
| shared-routing | 218 | settings |  | groups.js,habits.js,lists.js,shared-pointers.js,todos.js | - |
| sharing-file-reconcile | 218 | - |  | drive.js,group-messages.js,sharing-drive.js | - |
| agents-ui | 207 | agent_grants | db,i18n,icons,state,utils | main.js | esc:31,window:5 |
| demo-categories | 170 | - | state | main.js | - |
| shared-pointers | 169 | - | privacy-pure,shared-routing | events.js,groups.js,habits.js,lists.js,todos.js | - |
| rest | 162 | - |  | main.js | - |
| habit-import | 143 | - | frequency-rule,import-pure | habits.js | - |
| privacy-pure | 142 | - |  | privacy.js,shared-pointers.js,sharing-ui.js | - |
| refresh-cooldown | 138 | - |  | birthdays.js,calendar.js,events.js,flashcards.js,groups.js,habits.js,lists.js,todos.js,welcome.js | - |
| import-pure | 135 | - |  | batch-import.js,habit-import.js,todo-import.js | - |
| db | 131 | todos | db | agents-ui.js,item-utils.js,main.js,state.js | pendingSet |
| wake-lock | 103 | - |  | flashcards.js | - |
| todo-import | 94 | - | import-pure | todos.js | - |
| sharing-mutation-queue | 83 | - |  | sharing-drive.js | - |
| state | 79 | - | db | agents-ui.js,attachments.js,batch-import.js,birthdays.js,calendar-sync.js,calendar.js,demo-categories.js,events.js,flashcards.js,games-visibility.js,games.js,group-backgammon.js,group-chess.js,group-tarot.js,groups.js,habits.js,item-utils.js,lists.js,main.js,offline-cache.js,privacy.js,sharing-ui.js,todos.js,utils.js,welcome.js | window:1 |
| daily-visits | 77 | - |  | main.js | - |
| privacy-gate-pure | 74 | - |  | privacy-gate.js | - |
| sharing-envelope | 67 | - |  | sharing-drive.js,sharing-ui.js,sharing.js | - |
| drive-backup-policy | 67 | - | migrations/version-compare | drive.js | - |
| llm-services | 44 | - | utils | batch-import.js,demo-chooser.js,flashcards.js | - |
| add-position-pure | 43 | - |  | item-utils.js,lists.js,todos.js | - |
| drive-folders | 43 | - |  | calendar-sync.js,drive.js,main.js,sharing-drive.js | - |
| pending-next-due | 32 | - |  | habits.js | - |
| bootstrap | 26 | - |  | - | - |
| sw-register | 25 | - |  | - | - |
| backend-logos | 23 | - |  | main.js,sharing-ui.js | - |
| asr-worklet | 14 | - |  | - | - |
| version | 3 | - |  | utils.js | - |

## Tables → used by

| Table | Used by |
|-------|---------|
| agent_grants | agents-ui |
| birthdays | birthdays, calendar-sync |
| daily_visits | main |
| events | calendar-sync, events, sharing-ui |
| flashcard_decks | flashcards, sections-pure |
| flashcard_notes | flashcards |
| flashcards | flashcards, utils |
| gcal_sync | calendar-sync |
| groups | sharing-drive |
| habit_categories | habits, sharing-ui |
| habit_completions | habits, sharing-ui |
| habits | calendar-sync, habits, sharing-ui |
| list_items | lists, sharing-ui |
| lists | lists |
| pao_entries | flashcards |
| pao_stats | flashcards |
| settings | announcements, calendar-sync, flashcards, games, games-visibility, main, shared-routing, sharing-drive |
| text_line_progress | flashcards, scene-parse |
| texts | flashcards, scene-parse |
| todo_categories | sharing-ui, todos |
| todos | calendar-sync, db, main, sharing-ui, todos |

## Adapters

All business logic talks to `db.js` proxy. Implementations in `js/adapters/` must expose `from(table).select/insert/update/delete`.

- rest.js: Bun+SQLite REST
- demo.js: in-memory (seeded)
- drive.js: in-memory + Drive JSON persistence
- offline-cache.js: wraps any adapter, IndexedDB
- drive-backup-policy.js: pure backup/restore policy for the Drive adapter

## CSS registry (reusable)

- view-tab, page-empty-state, modal, settings-data-btn, usage-stats-container, app-header, search-wrapper, page-search, btn, project-card, project-card-header, category-nav-btn, toast

## Freshness

- Pre-commit: regenerates and stages JSON+MD, best-effort (a generator failure does not block the commit)
- Test: `node tests/tests.js` regenerates and asserts the committed JSON matches; that suite is the gate. CI runs it only on main push/PR, so on dev the local run is the only one
