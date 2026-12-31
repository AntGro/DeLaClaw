// ===================================================================
// LOCAL MIGRATIONS — SQLite DDL/DML for the Bun+SQLite backend
// ===================================================================

import { recomputeNextDueForMigration } from '../js/frequency-rule.js';
import { DEFAULT_CATEGORY_PALETTE } from '../js/state.js';
// Each key is a version string. Migrations run in version order on
// server startup when schema_version is behind.
//
// Migration values are SQL strings executed against the SQLite DB.
// After each migration:
//   1. schema_version is bumped in the settings table
//   2. Changes are committed (each migration runs in its own transaction)
//
// Before any migration runs, the .db file is copied to
// backup-v{currentVersion}.db alongside the original.
//
// Adding a migration:
//   1. Add an entry keyed by the version it brings the DB TO
//   2. The value is a SQL string — can contain multiple statements
//   3. Do NOT include schema_version bump — the runner handles it
//   4. Use SQLite-compatible syntax (not Postgres)
//   (Exception: a value may be a JS function (db) => {} for data
//   transforms SQL cannot express — the runner calls it inside the
//   same transaction. 2.27.0 is the first.)
//
// Example:
//   '1.140': `
//     ALTER TABLE todos ADD COLUMN priority TEXT DEFAULT 'normal';
//   `,
//   '1.145': `
//     CREATE TABLE IF NOT EXISTS new_table (
//       id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
//       name TEXT NOT NULL,
//       created_at TEXT DEFAULT (datetime('now'))
//     );
//   `,
//
// Common SQLite vs Postgres differences:
//   - TEXT instead of UUID/TIMESTAMPTZ
//   - datetime('now') instead of now()
//   - lower(hex(randomblob(16))) instead of gen_random_uuid()
//   - No ALTER TABLE ... ALTER COLUMN (drop+recreate instead)
//   - INTEGER for booleans (0/1) instead of BOOLEAN
// ===================================================================

export const LOCAL_MIGRATIONS = {
  '1.270': `
    ALTER TABLE habits ADD COLUMN shared_id TEXT;
    ALTER TABLE habits ADD COLUMN shared_group_id TEXT;
    ALTER TABLE habit_completions ADD COLUMN completed_by TEXT;
  `,
  '1.273': `
    ALTER TABLE todos ADD COLUMN shared_id TEXT;
    ALTER TABLE todos ADD COLUMN shared_group_id TEXT;
  `,
  '1.287': `
    ALTER TABLE list_items ADD COLUMN shared_id TEXT;
    ALTER TABLE list_items ADD COLUMN shared_group_id TEXT;
  `,
  '1.294': `
    ALTER TABLE projects ADD COLUMN owner_id TEXT;
    ALTER TABLE tasks ADD COLUMN owner_id TEXT;
    ALTER TABLE todos ADD COLUMN owner_id TEXT;
    ALTER TABLE habits ADD COLUMN owner_id TEXT;
    ALTER TABLE habit_completions ADD COLUMN owner_id TEXT;
    ALTER TABLE flashcard_notes ADD COLUMN owner_id TEXT;
    ALTER TABLE birthdays ADD COLUMN owner_id TEXT;
    ALTER TABLE vestiaire ADD COLUMN owner_id TEXT;
    ALTER TABLE lists ADD COLUMN owner_id TEXT;
    ALTER TABLE list_items ADD COLUMN owner_id TEXT;
    ALTER TABLE settings ADD COLUMN owner_id TEXT;
    ALTER TABLE prompts ADD COLUMN owner_id TEXT;
  `,
  '1.393': `
    CREATE INDEX IF NOT EXISTS idx_projects_owner_id ON projects(owner_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_owner_id ON tasks(owner_id);
    CREATE INDEX IF NOT EXISTS idx_todos_owner_id ON todos(owner_id);
    CREATE INDEX IF NOT EXISTS idx_habits_owner_id ON habits(owner_id);
    CREATE INDEX IF NOT EXISTS idx_habit_completions_owner_id ON habit_completions(owner_id);
    CREATE INDEX IF NOT EXISTS idx_flashcard_notes_owner_id ON flashcard_notes(owner_id);
    CREATE INDEX IF NOT EXISTS idx_birthdays_owner_id ON birthdays(owner_id);
    CREATE INDEX IF NOT EXISTS idx_vestiaire_owner_id ON vestiaire(owner_id);
    CREATE INDEX IF NOT EXISTS idx_lists_owner_id ON lists(owner_id);
    CREATE INDEX IF NOT EXISTS idx_list_items_owner_id ON list_items(owner_id);
    CREATE INDEX IF NOT EXISTS idx_prompts_owner_id ON prompts(owner_id);
    CREATE INDEX IF NOT EXISTS idx_settings_owner_id ON settings(owner_id);
    CREATE INDEX IF NOT EXISTS idx_todos_shared_id ON todos(shared_id);
    CREATE INDEX IF NOT EXISTS idx_todos_shared_group_id ON todos(shared_group_id);
    CREATE INDEX IF NOT EXISTS idx_habits_shared_id ON habits(shared_id);
    CREATE INDEX IF NOT EXISTS idx_habits_shared_group_id ON habits(shared_group_id);
    CREATE INDEX IF NOT EXISTS idx_list_items_shared_id ON list_items(shared_id);
    CREATE INDEX IF NOT EXISTS idx_list_items_shared_group_id ON list_items(shared_group_id);
  `,
  '1.398': `
    -- 1.398: owner-only for previously open tables
    ALTER TABLE flashcards ADD COLUMN owner_id TEXT;
    ALTER TABLE texts ADD COLUMN owner_id TEXT;
    ALTER TABLE text_line_progress ADD COLUMN owner_id TEXT;
    ALTER TABLE nvidia_usage ADD COLUMN owner_id TEXT;
    -- daily_visits: add owner_id, migrate to composite PK (visit_date, owner_id)
    ALTER TABLE daily_visits ADD COLUMN owner_id TEXT;
    -- Recreate daily_visits with composite PK to allow same date per owner
    CREATE TABLE IF NOT EXISTS daily_visits_new (
      visit_date TEXT NOT NULL,
      owner_id TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (visit_date, owner_id)
    );
    INSERT OR IGNORE INTO daily_visits_new (visit_date, owner_id, created_at)
      SELECT visit_date, owner_id, created_at FROM daily_visits;
    DROP TABLE daily_visits;
    ALTER TABLE daily_visits_new RENAME TO daily_visits;

    CREATE INDEX IF NOT EXISTS idx_flashcards_owner_id ON flashcards(owner_id);
    CREATE INDEX IF NOT EXISTS idx_texts_owner_id ON texts(owner_id);
    CREATE INDEX IF NOT EXISTS idx_text_line_progress_owner_id ON text_line_progress(owner_id);
    CREATE INDEX IF NOT EXISTS idx_nvidia_usage_owner_id ON nvidia_usage(owner_id);
    CREATE INDEX IF NOT EXISTS idx_daily_visits_owner_id ON daily_visits(owner_id);
  `,
  '1.410': `
    CREATE TABLE IF NOT EXISTS agent_grants (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      owner_id TEXT,
      display_name TEXT NOT NULL,
      token_hash TEXT UNIQUE NOT NULL,
      scope TEXT NOT NULL DEFAULT 'full',
      last_used_at TEXT,
      expires_at TEXT,
      revoked_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_agent_grants_owner_id ON agent_grants(owner_id);
    CREATE INDEX IF NOT EXISTS idx_agent_grants_token_hash ON agent_grants(token_hash);
  `,
  '1.436': `
    -- sharing-only member identity migration; local backend has no sharing_members table.
    SELECT 1;
  `,
  '1.474': `
    -- Migration 1.474: Category tables — promote categories from free-text strings to first-class entities
    -- 4 new tables: todo_categories, habit_categories, vestiaire_categories, flashcard_decks
    -- Each item table gets a category_id / deck_id FK column
    -- Old category/deck string columns are kept for transitional compatibility

    -- ── Create category tables ──
    CREATE TABLE IF NOT EXISTS todo_categories (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      name TEXT NOT NULL,
      shortname TEXT,
      color TEXT,
      sort_order INTEGER DEFAULT 0,
      is_protected INTEGER DEFAULT 0,
      owner_id TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS habit_categories (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      name TEXT NOT NULL,
      shortname TEXT,
      color TEXT,
      sort_order INTEGER DEFAULT 0,
      is_protected INTEGER DEFAULT 0,
      owner_id TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS vestiaire_categories (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      name TEXT NOT NULL,
      shortname TEXT,
      color TEXT,
      sort_order INTEGER DEFAULT 0,
      is_protected INTEGER DEFAULT 0,
      owner_id TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS flashcard_decks (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      name TEXT NOT NULL,
      shortname TEXT,
      color TEXT,
      sort_order INTEGER DEFAULT 0,
      is_protected INTEGER DEFAULT 0,
      owner_id TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- ── Seed protected rows ──
    -- TODOs: General (empty string is the current default)
    INSERT INTO todo_categories (id, name, is_protected, sort_order)
    VALUES (lower(hex(randomblob(16))), '', 1, 0);
    INSERT INTO todo_categories (id, name, is_protected, sort_order)
    VALUES (lower(hex(randomblob(16))), '__shared__', 1, 9999);

    -- Habits: default (empty string, displayed as 'General' via i18n)
    INSERT INTO habit_categories (id, name, is_protected, sort_order)
    VALUES (lower(hex(randomblob(16))), '', 1, 0);
    INSERT INTO habit_categories (id, name, is_protected, sort_order)
    VALUES (lower(hex(randomblob(16))), '__shared__', 1, 9999);

    -- Vestiaire: General (empty string)
    INSERT INTO vestiaire_categories (id, name, is_protected, sort_order)
    VALUES (lower(hex(randomblob(16))), '', 1, 0);
    INSERT INTO vestiaire_categories (id, name, is_protected, sort_order)
    VALUES (lower(hex(randomblob(16))), '__shared__', 1, 9999);

    -- Flashcard decks: default (empty string, displayed as 'General' via i18n)
    INSERT INTO flashcard_decks (id, name, is_protected, sort_order)
    VALUES (lower(hex(randomblob(16))), '', 1, 0);
    INSERT INTO flashcard_decks (id, name, is_protected, sort_order)
    VALUES (lower(hex(randomblob(16))), '__shared__', 1, 9999);

    -- ── Discover categories from existing items ──
    INSERT INTO todo_categories (id, name, sort_order)
    SELECT lower(hex(randomblob(16))), category, ROW_NUMBER() OVER (ORDER BY category)
    FROM (SELECT DISTINCT category FROM todos WHERE category != '' AND category != '__shared__')
    WHERE category NOT IN (SELECT name FROM todo_categories);

    INSERT INTO habit_categories (id, name, sort_order)
    SELECT lower(hex(randomblob(16))), category, ROW_NUMBER() OVER (ORDER BY category)
    FROM (SELECT DISTINCT category FROM habits WHERE category != '' AND category != '__shared__')
    WHERE category NOT IN (SELECT name FROM habit_categories);

    INSERT INTO vestiaire_categories (id, name, sort_order)
    SELECT lower(hex(randomblob(16))), category, ROW_NUMBER() OVER (ORDER BY category)
    FROM (SELECT DISTINCT category FROM vestiaire WHERE category != '' AND category != '__shared__')
    WHERE category NOT IN (SELECT name FROM vestiaire_categories);

    INSERT INTO flashcard_decks (id, name, sort_order)
    SELECT lower(hex(randomblob(16))), deck, ROW_NUMBER() OVER (ORDER BY deck)
    FROM (SELECT DISTINCT deck FROM flashcards WHERE deck != '' AND deck != '__shared__')
    WHERE deck NOT IN (SELECT name FROM flashcard_decks);

    -- Also discover decks from texts table
    INSERT INTO flashcard_decks (id, name, sort_order)
    SELECT lower(hex(randomblob(16))), deck,
           (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM flashcard_decks) + ROW_NUMBER() OVER (ORDER BY deck)
    FROM (SELECT DISTINCT deck FROM texts WHERE deck != '' AND deck != '__shared__')
    WHERE deck NOT IN (SELECT name FROM flashcard_decks);

    -- ── Backfill metadata from settings JSON ──
    -- Colors
    UPDATE todo_categories SET color = (
      SELECT je.value FROM settings s, json_each(s.value) je
      WHERE s.key = 'todo_category_colors' AND je.key = todo_categories.name LIMIT 1
    ) WHERE EXISTS (
      SELECT 1 FROM settings s, json_each(s.value) je
      WHERE s.key = 'todo_category_colors' AND je.key = todo_categories.name
    );

    -- Shortnames
    UPDATE todo_categories SET shortname = (
      SELECT je.value FROM settings s, json_each(s.value) je
      WHERE s.key = 'todo_category_shortnames' AND je.key = todo_categories.name LIMIT 1
    ) WHERE EXISTS (
      SELECT 1 FROM settings s, json_each(s.value) je
      WHERE s.key = 'todo_category_shortnames' AND je.key = todo_categories.name
    );

    UPDATE habit_categories SET shortname = (
      SELECT je.value FROM settings s, json_each(s.value) je
      WHERE s.key = 'habit_category_shortnames' AND je.key = habit_categories.name LIMIT 1
    ) WHERE EXISTS (
      SELECT 1 FROM settings s, json_each(s.value) je
      WHERE s.key = 'habit_category_shortnames' AND je.key = habit_categories.name
    );

    UPDATE vestiaire_categories SET shortname = (
      SELECT je.value FROM settings s, json_each(s.value) je
      WHERE s.key = 'vest_category_shortnames' AND je.key = vestiaire_categories.name LIMIT 1
    ) WHERE EXISTS (
      SELECT 1 FROM settings s, json_each(s.value) je
      WHERE s.key = 'vest_category_shortnames' AND je.key = vestiaire_categories.name
    );

    UPDATE flashcard_decks SET shortname = (
      SELECT je.value FROM settings s, json_each(s.value) je
      WHERE s.key = 'flash_shortnames' AND je.key = flashcard_decks.name LIMIT 1
    ) WHERE EXISTS (
      SELECT 1 FROM settings s, json_each(s.value) je
      WHERE s.key = 'flash_shortnames' AND je.key = flashcard_decks.name
    );

    -- ── Add FK columns to item tables ──
    ALTER TABLE todos ADD COLUMN category_id TEXT;
    ALTER TABLE habits ADD COLUMN category_id TEXT;
    ALTER TABLE vestiaire ADD COLUMN category_id TEXT;
    ALTER TABLE flashcards ADD COLUMN deck_id TEXT;
    ALTER TABLE texts ADD COLUMN deck_id TEXT;

    -- ── Populate FK values from string columns ──
    UPDATE todos SET category_id = (
      SELECT id FROM todo_categories WHERE name = todos.category LIMIT 1
    );
    UPDATE habits SET category_id = (
      SELECT id FROM habit_categories WHERE name = habits.category LIMIT 1
    );
    UPDATE vestiaire SET category_id = (
      SELECT id FROM vestiaire_categories WHERE name = vestiaire.category LIMIT 1
    );
    UPDATE flashcards SET deck_id = (
      SELECT id FROM flashcard_decks WHERE name = flashcards.deck LIMIT 1
    );
    UPDATE texts SET deck_id = (
      SELECT id FROM flashcard_decks WHERE name = texts.deck LIMIT 1
    );

    -- ── Indexes ──
    CREATE INDEX IF NOT EXISTS idx_todo_categories_owner_id ON todo_categories(owner_id);
    CREATE INDEX IF NOT EXISTS idx_habit_categories_owner_id ON habit_categories(owner_id);
    CREATE INDEX IF NOT EXISTS idx_vestiaire_categories_owner_id ON vestiaire_categories(owner_id);
    CREATE INDEX IF NOT EXISTS idx_flashcard_decks_owner_id ON flashcard_decks(owner_id);
    CREATE INDEX IF NOT EXISTS idx_todos_category_id ON todos(category_id);
    CREATE INDEX IF NOT EXISTS idx_habits_category_id ON habits(category_id);
    CREATE INDEX IF NOT EXISTS idx_vestiaire_category_id ON vestiaire(category_id);
    CREATE INDEX IF NOT EXISTS idx_flashcards_deck_id ON flashcards(deck_id);
    CREATE INDEX IF NOT EXISTS idx_texts_deck_id ON texts(deck_id);

    -- ── Clean up dead settings keys ──
    DELETE FROM settings WHERE key IN (
      'todo_category_colors', 'todo_category_shortnames',
      'habit_category_shortnames', 'vest_category_shortnames',
      'flash_shortnames'
    );
  `,

  '1.482': `
    -- Uniform default category names: all protected default rows use '' (empty string)
    UPDATE habit_categories SET name = '' WHERE is_protected = 1 AND name = 'General';
    UPDATE flashcard_decks SET name = '' WHERE is_protected = 1 AND name = 'Général';
    -- Backfill items that still have the old default names
    UPDATE habits SET category = '' WHERE category = 'General';
    UPDATE flashcards SET deck = '' WHERE deck = 'Général';
    UPDATE texts SET deck = '' WHERE deck = 'Général';
  `,

  '1.484': `
    -- Migration 1.484: Category integrity hardening

    -- Drop spurious deck_id from text_line_progress (inherits deck via text_id)
    -- SQLite cannot DROP COLUMN before 3.35; column is harmless if it stays,
    -- but we clean it on fresh installs via schema.sql.

    -- Seed protected rows (idempotent — WHERE NOT EXISTS on is_protected+name)
    INSERT INTO todo_categories (id, name, is_protected, sort_order)
    SELECT '_default_todo_cat', '', 1, 0 WHERE NOT EXISTS (SELECT 1 FROM todo_categories WHERE is_protected = 1 AND name = '');
    INSERT INTO todo_categories (id, name, is_protected, sort_order)
    SELECT '_shared_todo_cat', '__shared__', 1, 9999 WHERE NOT EXISTS (SELECT 1 FROM todo_categories WHERE is_protected = 1 AND name = '__shared__');
    INSERT INTO habit_categories (id, name, is_protected, sort_order)
    SELECT '_default_habit_cat', '', 1, 0 WHERE NOT EXISTS (SELECT 1 FROM habit_categories WHERE is_protected = 1 AND name = '');
    INSERT INTO habit_categories (id, name, is_protected, sort_order)
    SELECT '_shared_habit_cat', '__shared__', 1, 9999 WHERE NOT EXISTS (SELECT 1 FROM habit_categories WHERE is_protected = 1 AND name = '__shared__');
    INSERT INTO vestiaire_categories (id, name, is_protected, sort_order)
    SELECT '_default_vest_cat', '', 1, 0 WHERE NOT EXISTS (SELECT 1 FROM vestiaire_categories WHERE is_protected = 1 AND name = '');
    INSERT INTO vestiaire_categories (id, name, is_protected, sort_order)
    SELECT '_shared_vest_cat', '__shared__', 1, 9999 WHERE NOT EXISTS (SELECT 1 FROM vestiaire_categories WHERE is_protected = 1 AND name = '__shared__');
    INSERT INTO flashcard_decks (id, name, is_protected, sort_order)
    SELECT '_default_deck', '', 1, 0 WHERE NOT EXISTS (SELECT 1 FROM flashcard_decks WHERE is_protected = 1 AND name = '');
    INSERT INTO flashcard_decks (id, name, is_protected, sort_order)
    SELECT '_shared_deck', '__shared__', 1, 9999 WHERE NOT EXISTS (SELECT 1 FROM flashcard_decks WHERE is_protected = 1 AND name = '__shared__');

    -- Protection triggers (idempotent via IF NOT EXISTS)
    CREATE TRIGGER IF NOT EXISTS trg_protect_todo_categories
      BEFORE DELETE ON todo_categories FOR EACH ROW
      WHEN OLD.is_protected = 1
      BEGIN SELECT RAISE(ABORT, 'Cannot delete protected category row'); END;
    CREATE TRIGGER IF NOT EXISTS trg_protect_todo_categories_upd
      BEFORE UPDATE ON todo_categories FOR EACH ROW
      WHEN OLD.is_protected = 1
      BEGIN SELECT RAISE(ABORT, 'Cannot modify protected category row'); END;

    CREATE TRIGGER IF NOT EXISTS trg_protect_habit_categories
      BEFORE DELETE ON habit_categories FOR EACH ROW
      WHEN OLD.is_protected = 1
      BEGIN SELECT RAISE(ABORT, 'Cannot delete protected category row'); END;
    CREATE TRIGGER IF NOT EXISTS trg_protect_habit_categories_upd
      BEFORE UPDATE ON habit_categories FOR EACH ROW
      WHEN OLD.is_protected = 1
      BEGIN SELECT RAISE(ABORT, 'Cannot modify protected category row'); END;

    CREATE TRIGGER IF NOT EXISTS trg_protect_vestiaire_categories
      BEFORE DELETE ON vestiaire_categories FOR EACH ROW
      WHEN OLD.is_protected = 1
      BEGIN SELECT RAISE(ABORT, 'Cannot delete protected category row'); END;
    CREATE TRIGGER IF NOT EXISTS trg_protect_vestiaire_categories_upd
      BEFORE UPDATE ON vestiaire_categories FOR EACH ROW
      WHEN OLD.is_protected = 1
      BEGIN SELECT RAISE(ABORT, 'Cannot modify protected category row'); END;

    CREATE TRIGGER IF NOT EXISTS trg_protect_flashcard_decks
      BEFORE DELETE ON flashcard_decks FOR EACH ROW
      WHEN OLD.is_protected = 1
      BEGIN SELECT RAISE(ABORT, 'Cannot delete protected category row'); END;
    CREATE TRIGGER IF NOT EXISTS trg_protect_flashcard_decks_upd
      BEFORE UPDATE ON flashcard_decks FOR EACH ROW
      WHEN OLD.is_protected = 1
      BEGIN SELECT RAISE(ABORT, 'Cannot modify protected category row'); END;
  `,

  '1.573': `
    -- Move list shortnames from settings accessor to a proper column
    ALTER TABLE lists ADD COLUMN shortname TEXT;

    -- Backfill from settings JSON
    UPDATE lists SET shortname = (
      SELECT je.value FROM settings s, json_each(s.value) je
      WHERE s.key = 'list_shortnames' AND je.key = lists.id LIMIT 1
    ) WHERE EXISTS (
      SELECT 1 FROM settings s, json_each(s.value) je
      WHERE s.key = 'list_shortnames' AND je.key = lists.id
    );

    -- Remove dead settings key
    DELETE FROM settings WHERE key = 'list_shortnames';
  `,

  '1.608': `
    -- Add sort_order to flashcard_notes for draft reorder
    ALTER TABLE flashcard_notes ADD COLUMN sort_order INTEGER DEFAULT 0;
  `,

  '1.651': `
    -- Consolidate frequency_rule formats
    UPDATE habits SET frequency_rule = 'every_N_days:1' WHERE frequency_rule = 'daily';
    UPDATE habits SET frequency_rule = 'every_N_weeks:1:' || substr(frequency_rule, 8) WHERE frequency_rule LIKE 'weekly:%';
    UPDATE habits SET frequency_rule = 'every_N_months:1:' || substr(frequency_rule, 17) WHERE frequency_rule LIKE 'monthly\_weekday:%' ESCAPE '\\';
    UPDATE habits SET frequency_rule = 'every_N_months:1:' || substr(frequency_rule, 9) WHERE frequency_rule LIKE 'monthly:%' AND frequency_rule NOT LIKE 'monthly_%' ESCAPE '\\';
  `,

  '2.0.9': `
    -- Drop tables for removed features (NVIDIA usage tracking, agent tokens)
    DROP TABLE IF EXISTS nvidia_usage;
    DROP TABLE IF EXISTS agent_grants;
  `,

  '2.0.10': `
    -- Restore agent_grants (agents settings pane kept)
    CREATE TABLE IF NOT EXISTS agent_grants (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      owner_id TEXT,
      display_name TEXT NOT NULL,
      token_hash TEXT UNIQUE NOT NULL,
      scope TEXT NOT NULL DEFAULT 'full',
      last_used_at TEXT,
      expires_at TEXT,
      revoked_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_agent_grants_owner_id ON agent_grants(owner_id);
    CREATE INDEX IF NOT EXISTS idx_agent_grants_token_hash ON agent_grants(token_hash);
  `,

  '2.9.17': `
    -- Wardrobe tab removed: migrate vestiaire_categories -> lists
    -- inside a "Wardrobe" section (one list per category, named just
    -- <name>) and vestiaire -> list_items, folding brand/size/color/
    -- purchase status into the item note. kind/parent_id do not exist
    -- yet at this version: the section row and its children are
    -- inserted flat here and linked by 2.23.0, which adds the columns
    -- (kind='section' for 'vest_wardrobe', parent_id for the rest).
    -- Items in the protected default (or an unknown) category land
    -- in a '*' list inside the section.
    INSERT INTO lists (id, name, shortname, color, icon, sort_order, archived, owner_id, created_at, updated_at)
    SELECT 'vest_wardrobe', 'Wardrobe', NULL, '#8b5cf6', NULL, 9999, 0, NULL, datetime('now'), datetime('now')
    WHERE EXISTS (SELECT 1 FROM vestiaire)
       OR EXISTS (SELECT 1 FROM vestiaire_categories WHERE is_protected = 0 AND name <> '');

    INSERT INTO lists (id, name, shortname, color, icon, sort_order, archived, owner_id, created_at, updated_at)
    SELECT 'vest_' || id, name, shortname, color, NULL, sort_order, 0, owner_id, created_at, updated_at
    FROM vestiaire_categories
    WHERE is_protected = 0 AND name <> '';

    INSERT INTO lists (id, name, shortname, color, icon, sort_order, archived, owner_id, created_at, updated_at)
    SELECT 'vest_wardrobe_star', '*', NULL, '#8b5cf6', NULL, 0, 0, NULL, datetime('now'), datetime('now')
    WHERE EXISTS (
      SELECT 1 FROM vestiaire v LEFT JOIN vestiaire_categories c ON c.id = v.category_id
      WHERE NOT (c.is_protected = 0 AND c.name <> '')
    );

    WITH vest AS (
      SELECT
        v.id, v.category_id, v.name, v.sort_order, v.owner_id, v.created_at, v.updated_at,
        v.note AS old_note,
        CASE WHEN c.is_protected = 0 AND c.name <> '' THEN 'vest_' || v.category_id ELSE 'vest_wardrobe_star' END AS list_id,
        rtrim(
          (CASE WHEN v.brand IS NOT NULL AND v.brand <> '' THEN 'Brand / Make: ' || v.brand || char(10) ELSE '' END) ||
          (CASE WHEN v.size IS NOT NULL AND v.size <> '' THEN 'Size: ' || v.size || char(10) ELSE '' END) ||
          (CASE WHEN v.color IS NOT NULL AND v.color <> '' THEN 'Color: ' || v.color || char(10) ELSE '' END) ||
          (CASE WHEN v.purchase_status = 'achete' THEN 'Status: Purchased' || char(10)
                WHEN v.purchase_status = 'essaye' THEN 'Status: Tried' || char(10) ELSE '' END),
          char(10)
        ) AS block
      FROM vestiaire v
      LEFT JOIN vestiaire_categories c ON c.id = v.category_id
    )
    INSERT INTO list_items (id, list_id, text, checked, note, sort_order, shared_id, shared_group_id, owner_id, created_at, updated_at)
    SELECT
      'vest_' || id,
      list_id,
      name,
      0,
      CASE
        WHEN block <> '' AND old_note IS NOT NULL AND old_note <> '' THEN block || char(10) || char(10) || old_note
        WHEN block <> '' THEN block
        ELSE COALESCE(old_note, '')
      END,
      sort_order, NULL, NULL, owner_id, created_at, updated_at
    FROM vest;

    DROP TABLE IF EXISTS vestiaire;
    DROP TABLE IF EXISTS vestiaire_categories;
  `,
  '2.10.18': `
    -- Scene (role-based) text revision: optional focus role per text
    ALTER TABLE texts ADD COLUMN focus_role TEXT;
    -- Persist deck type at creation (new-deck modal choice was dropped)
    ALTER TABLE flashcard_decks ADD COLUMN deck_type TEXT;
  `,
  '2.10.43': `
    -- Block nomenclature: rename text chunking settings
    ALTER TABLE texts RENAME COLUMN lines_per_chunk TO blocks_per_chunk;
    ALTER TABLE texts RENAME COLUMN context_lines TO context_blocks;
  `,
  '2.11.1': `
    -- daily_visits: replace per-date rows with a single aggregate row.
    -- current_streak is seeded from the trailing consecutive run ending at
    -- the latest recorded visit (it self-corrects on the next connect);
    -- max_streak is the longest consecutive run anywhere in the history
    -- (gaps-and-islands: consecutive dates share julianday(d) - row_number).
    CREATE TABLE IF NOT EXISTS daily_visits_new (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      num_active_days INTEGER NOT NULL DEFAULT 0,
      current_streak INTEGER NOT NULL DEFAULT 0,
      max_streak INTEGER NOT NULL DEFAULT 0,
      last_connection_date TEXT
    );
    WITH dates(d) AS (SELECT DISTINCT visit_date FROM daily_visits),
         mx(m) AS (SELECT MAX(visit_date) FROM daily_visits),
         trailing(n) AS (
           SELECT COUNT(*) FROM dates, mx
           WHERE julianday(mx.m) - julianday(dates.d)
               = (SELECT COUNT(*) - 1 FROM dates d2 WHERE d2.d BETWEEN dates.d AND mx.m)
         ),
         islands(maxlen) AS (
           SELECT MAX(len) FROM (
             SELECT COUNT(*) AS len FROM (
               SELECT julianday(d) - ROW_NUMBER() OVER (ORDER BY d) AS grp FROM dates
             ) GROUP BY grp
           )
         )
    INSERT INTO daily_visits_new (id, created_at, num_active_days, current_streak, max_streak, last_connection_date)
      SELECT 'singleton',
             COALESCE((SELECT MIN(d) FROM dates), date('now')),
             (SELECT COUNT(*) FROM dates),
             COALESCE((SELECT n FROM trailing), 0),
             COALESCE((SELECT maxlen FROM islands), 0),
             (SELECT m FROM mx);
    DROP TABLE daily_visits;
    ALTER TABLE daily_visits_new RENAME TO daily_visits;
  `,
  '2.18.0': `
    -- Habit end date: optional end_date (local YYYY-MM-DD) + is_finished
    -- state, set when the recomputed next_due falls strictly past end_date.
    ALTER TABLE habits ADD COLUMN end_date TEXT;
    ALTER TABLE habits ADD COLUMN is_finished INTEGER DEFAULT 0;
  `,
  '2.19.0': `
    -- Habit snooze: optional snoozed_until (local YYYY-MM-DD). The habit is
    -- hidden from due surfaces strictly before that date and wakes on it;
    -- next_due is never moved (defer, not skip).
    ALTER TABLE habits ADD COLUMN snoozed_until TEXT;
  `,
  '2.20.0': `
    -- Automatic habits: is_auto on habits (validates itself on schedule)
    -- and on habit_completions (marks roll-generated completions).
    ALTER TABLE habits ADD COLUMN is_auto INTEGER DEFAULT 0;
    ALTER TABLE habit_completions ADD COLUMN is_auto INTEGER DEFAULT 0;
  `,
  '2.23.0': `
    -- Nested sections: category/list rows gain kind ('bucket' default, or
    -- 'section') and parent_id (NULL = top level). parent_id is a plain
    -- column, deliberately not a foreign key, so backup restore needs no
    -- parent-before-child ordering within a table.
    ALTER TABLE todo_categories ADD COLUMN kind TEXT DEFAULT 'bucket';
    ALTER TABLE todo_categories ADD COLUMN parent_id TEXT;
    ALTER TABLE habit_categories ADD COLUMN kind TEXT DEFAULT 'bucket';
    ALTER TABLE habit_categories ADD COLUMN parent_id TEXT;
    ALTER TABLE lists ADD COLUMN kind TEXT DEFAULT 'bucket';
    ALTER TABLE lists ADD COLUMN parent_id TEXT;
    -- Wardrobe migration (2.9.17) ran before these columns existed:
    -- promote its 'Wardrobe' row to a section and nest the migrated
    -- lists (vest_*) under it.
    UPDATE lists SET kind = 'section' WHERE id = 'vest_wardrobe';
    UPDATE lists SET parent_id = 'vest_wardrobe'
    WHERE substr(id, 1, 5) = 'vest_' AND id <> 'vest_wardrobe';
  `,
  // 2.27.0: recompute habits.next_due from (rule, latest completion) —
  // same decision as the Drive migration, via the shared
  // recomputeNextDueForMigration (js/frequency-rule.js). JS function
  // migration: the runner calls it with the db handle, in the
  // migration transaction.
  '2.27.0': (db) => {
    const habits = db.prepare('SELECT id, frequency_rule, next_due, end_date FROM habits').all();
    const latestByHabit = new Map();
    for (const c of db.prepare('SELECT habit_id, completed_at FROM habit_completions').all()) {
      const ts = Date.parse(c.completed_at) || 0;
      const cur = latestByHabit.get(c.habit_id);
      if (!cur || ts >= cur.ts) latestByHabit.set(c.habit_id, { raw: c.completed_at, ts });
    }
    const upd = db.prepare('UPDATE habits SET next_due = ?, is_finished = ? WHERE id = ?');
    for (const h of habits) {
      const latest = latestByHabit.get(h.id);
      const result = recomputeNextDueForMigration(h, latest ? latest.raw : null);
      if (!result) continue;
      upd.run(result.next_due, result.is_finished, h.id);
    }
  },
  // 2.28.0: user calendar events (Calendar page + add menu). Timed
  // events store absolute instants + their IANA timezone; full-day
  // events store an inclusive date range. Same DDL as schema.sql.
  '2.28.0': `
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      title TEXT NOT NULL,
      note TEXT,
      all_day INTEGER DEFAULT 0,
      start_ts TEXT,
      end_ts TEXT,
      start_date TEXT,
      end_date TEXT,
      timezone TEXT,
      shared_id TEXT,
      shared_group_id TEXT,
      owner_id TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
  `,

  // 2.29.0: repair dangling deck/category FKs (same repair as the
  // Drive 2.29.0 migration; see its comment for the history). A FK
  // that points at no row — or is NULL — is remapped by the legacy
  // string: '' → the protected default row (ORDER BY is_protected
  // DESC prefers it when duplicate '' rows exist), a name → the row
  // with that name. FKs that already resolve, and names that match
  // no row, are left untouched.
  '2.29.0': `
    UPDATE flashcards SET deck_id = (
      SELECT id FROM flashcard_decks WHERE name = flashcards.deck ORDER BY is_protected DESC LIMIT 1
    ) WHERE (deck_id IS NULL OR deck_id NOT IN (SELECT id FROM flashcard_decks))
      AND EXISTS (SELECT 1 FROM flashcard_decks WHERE name = flashcards.deck);
    UPDATE texts SET deck_id = (
      SELECT id FROM flashcard_decks WHERE name = texts.deck ORDER BY is_protected DESC LIMIT 1
    ) WHERE (deck_id IS NULL OR deck_id NOT IN (SELECT id FROM flashcard_decks))
      AND EXISTS (SELECT 1 FROM flashcard_decks WHERE name = texts.deck);
    UPDATE todos SET category_id = (
      SELECT id FROM todo_categories WHERE name = todos.category ORDER BY is_protected DESC LIMIT 1
    ) WHERE (category_id IS NULL OR category_id NOT IN (SELECT id FROM todo_categories))
      AND EXISTS (SELECT 1 FROM todo_categories WHERE name = todos.category);
    UPDATE habits SET category_id = (
      SELECT id FROM habit_categories WHERE name = habits.category ORDER BY is_protected DESC LIMIT 1
    ) WHERE (category_id IS NULL OR category_id NOT IN (SELECT id FROM habit_categories))
      AND EXISTS (SELECT 1 FROM habit_categories WHERE name = habits.category);
  `,

  // 2.32.34: flashcard decks gain sections, like the other category
  // tables since 2.23.0 — kind ('bucket' default, or 'section') and
  // parent_id (NULL = top level, plain column, not a foreign key).
  // Existing decks all become top-level buckets, so nothing moves.
  '2.32.34': `
    ALTER TABLE flashcard_decks ADD COLUMN kind TEXT DEFAULT 'bucket';
    ALTER TABLE flashcard_decks ADD COLUMN parent_id TEXT;
  `,

  // 2.32.102: Anki-style relearning — cards/chunks in relearning carry
  // a flag (1) so a later Good/Easy graduates them (1d/4d) instead of
  // growing from the ~10-minute stability. Nothing is in relearning
  // yet, so every existing row starts at 0.
  '2.32.102': `
    ALTER TABLE flashcards ADD COLUMN relearning INTEGER DEFAULT 0;
    ALTER TABLE text_line_progress ADD COLUMN relearning INTEGER DEFAULT 0;
  `,

  // 2.32.122: list item attachments — a JSON array of
  // {drive_file_id, name, size, url} stored as TEXT (same shape as the
  // sharing payload's attachments array, which holds a real array).
  // Nothing is attached yet, so existing rows start NULL (= no attachments).
  '2.32.122': `
    ALTER TABLE list_items ADD COLUMN attachments TEXT;
  `,

  // 2.32.149: chunk revision scores — a JSON array of the last 20
  // ratios (0..1, oldest first). Existing rows start NULL (= no scores).
  '2.32.149': `
    ALTER TABLE text_line_progress ADD COLUMN recent_scores TEXT;
  `,

  // 2.32.190: Projects tab removal — the SQL-side mirror of the Drive
  // migration of the same version (see migrations/drive-migrations.js
  // for the mapping and the decisions behind it): projects become lists
  // inside a "<Migrated> Projects" section, tasks become list items,
  // prompts become top items, the global prompt lands in a '*' list,
  // archived projects in an "Archived" subsection. Source rows are
  // deleted afterwards; the tables themselves stay in the schema (and
  // in DRIVE_TABLES) until a later cleanup, once every account has
  // migrated.
  '2.32.190': (db) => {
    const hasTable = (name) => db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name=?").get(name).n > 0;
    if (!hasTable('projects')) return;
    const projects = db.prepare('SELECT * FROM projects').all();
    const tasks = hasTable('tasks') ? db.prepare('SELECT * FROM tasks').all() : [];
    const prompts = hasTable('prompts') ? db.prepare('SELECT * FROM prompts').all() : [];
    const settings = hasTable('settings') ? db.prepare('SELECT key, value FROM settings').all() : [];
    const archivedIds = new Set();
    const archivedRow = settings.find((s) => s.key === 'archived_project_ids');
    if (archivedRow) {
      try { for (const id of JSON.parse(archivedRow.value) || []) archivedIds.add(id); } catch { /* keep empty */ }
    }
    const promptByKey = new Map();
    for (const p of prompts) if (p.key) promptByKey.set(p.key, p.text);
    const globalPrompt = promptByKey.get('global');
    const hasGlobalPrompt = typeof globalPrompt === 'string' && globalPrompt.trim() !== '';
    // Orphaned prompts — keyed by neither a project id nor a project name
    // (and not 'global') — have no list of their own; they go in the '*'
    // list with the global prompt. The per-project lookup tries the id
    // first, then the name (an early version keyed prompts by name).
    const projectIds = new Set(projects.map((p) => p.id));
    const projectNames = new Set(projects.map((p) => p.name));
    const orphanPrompts = prompts.filter((p) => p.key && p.key !== 'global'
      && !projectIds.has(p.key) && !projectNames.has(p.key)
      && typeof p.text === 'string' && p.text.trim() !== '');
    const buildTaskNote = (t) => {
      const lines = [];
      if (t.status && t.status !== 'todo' && t.status !== 'approved' && t.status !== 'idea-shipped') lines.push(`Status: ${t.status}`);
      if (t.plan_note) lines.push(`Plan: ${t.plan_note}`);
      if (t.hatch_response) lines.push(`Claw: ${t.hatch_response}`);
      if (t.context) lines.push(`Context: ${t.context}`);
      return lines.length ? lines.join('\n') : null;
    };
    // Markdown links: renderMd's link pattern stops a label at the first
    // ']' and a URL at the first ')', so strip brackets from labels and
    // percent-encode ')' in URLs (the old rendering used real <a> tags and
    // never mangled these).
    const mdLink = (label, url) => {
      const safeLabel = String(label).replace(/[\[\]]/g, '');
      const safeUrl = String(url).replace(/\)/g, '%29');
      return `[${safeLabel}](${safeUrl})`;
    };
    const buildProjectInfoNote = (p) => {
      const lines = [];
      if (p.tech) lines.push(`Tech: ${p.tech}`);
      let links = [];
      if (typeof p.links === 'string') { try { links = JSON.parse(p.links); } catch { links = []; } }
      else if (Array.isArray(p.links)) links = p.links;
      for (const l of links) {
        if (!l || !l.url) continue;
        lines.push(mdLink(l.label || l.url, l.url));
      }
      return lines.length ? lines.join('\n') : null;
    };
    const now = new Date().toISOString();
    const insertList = db.prepare('INSERT INTO lists (id, name, shortname, color, icon, sort_order, archived, kind, parent_id, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const insertItem = db.prepare('INSERT INTO list_items (id, list_id, text, checked, note, attachments, sort_order, shared_id, shared_group_id, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const existing = db.prepare("SELECT COUNT(*) AS n FROM lists WHERE id = 'mig_projects'").get().n;
    // Only delete the sources when this run actually copied something: a
    // second run (or a restore that already holds the migrated lists) must
    // not wipe rows the copy skipped.
    const didCopy = !existing && (projects.length || hasGlobalPrompt || orphanPrompts.length > 0);
    if (didCopy) {
      const usedColors = new Set(db.prepare('SELECT color FROM lists').all().map((l) => l.color).filter(Boolean));
      const listCount = db.prepare('SELECT COUNT(*) AS n FROM lists').get().n;
      const sectionColor = DEFAULT_CATEGORY_PALETTE.find((c) => !usedColors.has(c))
        || DEFAULT_CATEGORY_PALETTE[listCount % DEFAULT_CATEGORY_PALETTE.length];
      insertList.run('mig_projects', '<Migrated> Projects', null, sectionColor, null, 9999, 0, 'section', null, null, now, now);
      const hasArchived = projects.some((p) => archivedIds.has(p.id));
      if (hasArchived) {
        insertList.run('mig_projects_archived', 'Archived', null, sectionColor, null, 9999, 0, 'section', 'mig_projects', null, now, now);
      }
      if (hasGlobalPrompt || orphanPrompts.length > 0) {
        insertList.run('mig_projects_star', '*', null, sectionColor, null, 0, 0, 'bucket', 'mig_projects', null, now, now);
        let starOrder = 0;
        if (hasGlobalPrompt) {
          insertItem.run('mig_prompt_global', 'mig_projects_star', globalPrompt, 0, null, null, starOrder++,
            null, null, null, now, now);
        }
        for (const op of orphanPrompts) {
          insertItem.run(`mig_prompt_${op.key}`, 'mig_projects_star', op.text, 0, `Prompt key: ${op.key}`, null,
            starOrder++, null, null, null, now, now);
        }
      }
      const tasksByProject = new Map();
      for (const t of tasks) {
        if (!tasksByProject.has(t.project)) tasksByProject.set(t.project, []);
        tasksByProject.get(t.project).push(t);
      }
      for (const p of projects) {
        const listId = `mig_${p.id}`;
        insertList.run(listId, p.name, p.shortname ?? null, p.color ?? null, null, p.sort_order ?? 0, 0, 'bucket',
          archivedIds.has(p.id) ? 'mig_projects_archived' : 'mig_projects', p.owner_id ?? null, p.created_at, p.updated_at);
        const projectTasks = (tasksByProject.get(p.id) || []).slice()
          .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
        // Tasks were added at min(sort_order) - 1, so their orders run
        // negative in any project that was never dragged: offset the top
        // items from the project's actual minimum so they stay on top.
        const base = Math.min(0, ...projectTasks.map((t) => t.sort_order ?? 0));
        let topOrder = base - 2;
        const promptText = promptByKey.get(p.id) ?? promptByKey.get(p.name);
        if (typeof promptText === 'string' && promptText.trim() !== '') {
          insertItem.run(`mig_prompt_${p.id}`, listId, promptText, 0, null, null, topOrder++,
            null, null, p.owner_id ?? null, p.created_at, p.updated_at);
        }
        const infoNote = buildProjectInfoNote(p);
        if (infoNote) {
          insertItem.run(`mig_info_${p.id}`, listId, 'Project info', 0, infoNote, null, topOrder++,
            null, null, p.owner_id ?? null, p.created_at, p.updated_at);
        }
        for (const t of projectTasks) {
          insertItem.run(`mig_${t.id}`, listId, t.text,
            (t.status === 'approved' || t.status === 'idea-shipped') ? 1 : 0,
            buildTaskNote(t), null, t.sort_order ?? 0,
            null, null, t.owner_id ?? null, t.created_at, t.updated_at);
        }
      }
    }
    // No dead data — but only when this run copied something (see didCopy
    // above). The DELETEs are guarded like the reads: a missing table must
    // not fail a migration the reads tolerate.
    if (didCopy) {
      if (hasTable('tasks')) db.prepare('DELETE FROM tasks').run();
      if (hasTable('projects')) db.prepare('DELETE FROM projects').run();
      if (hasTable('prompts')) db.prepare('DELETE FROM prompts').run();
      if (hasTable('settings')) db.prepare("DELETE FROM settings WHERE key IN ('archived_project_ids', 'show_archived')").run();
    }
  },

  // 2.32.193: TODO and habit attachments — a JSON array of
  // {drive_file_id, name, size, url, uploaded_by} stored as TEXT (same
  // shape as list_items.attachments since 2.32.122, and as the sharing
  // payload's attachments array, which holds a real array).
  // Nothing is attached yet, so existing rows start NULL (= no attachments).
  '2.32.193': `
    ALTER TABLE todos ADD COLUMN attachments TEXT;
    ALTER TABLE habits ADD COLUMN attachments TEXT;
  `,

  // 2.32.199: event attachments — a JSON array of
  // {drive_file_id, name, size, url, uploaded_by} stored as TEXT.
  '2.32.199': `
    ALTER TABLE events ADD COLUMN attachments TEXT;
  `,

  // 2.32.305: on-screen privacy masking. Every maskable personal row
  // gains a nullable `privacy` column: NULL means inherit from whatever
  // contains it, and the only explicit values are 'hidden' and
  // 'visible' (js/privacy-pure.js, where normalizePrivacy treats
  // anything else as inherit). No CHECK constraint on purpose — the
  // Demo adapter's validateRow would reject the NULL that inherit
  // depends on. Nothing is hidden yet, so existing rows start NULL and
  // every chain resolves to visible. Flashcards and their decks are
  // not maskable, so they get no column.
  '2.32.305': `
    ALTER TABLE todo_categories ADD COLUMN privacy TEXT;
    ALTER TABLE habit_categories ADD COLUMN privacy TEXT;
    ALTER TABLE todos ADD COLUMN privacy TEXT;
    ALTER TABLE habits ADD COLUMN privacy TEXT;
    ALTER TABLE birthdays ADD COLUMN privacy TEXT;
    ALTER TABLE events ADD COLUMN privacy TEXT;
    ALTER TABLE lists ADD COLUMN privacy TEXT;
    ALTER TABLE list_items ADD COLUMN privacy TEXT;
  `,

  // 2.32.328: PAO decks — a third deck_type ('pao') on flashcard_decks,
  // its per-deck letter code (nullable: null reads as the default in
  // js/pao-pure.js, so an untouched deck stores nothing), and the
  // pao_entries grid table. One row per filled number, UNIQUE per deck;
  // the CHECK mirrors the parser's 0-99. No stats columns: per-direction
  // revision state gets its own table when practice lands.
  '2.32.328': `
    ALTER TABLE flashcard_decks ADD COLUMN pao_code TEXT;
    CREATE TABLE IF NOT EXISTS pao_entries (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      deck_id TEXT NOT NULL REFERENCES flashcard_decks(id) ON DELETE CASCADE,
      number INTEGER NOT NULL CHECK (number BETWEEN 0 AND 99),
      person TEXT NOT NULL,
      action TEXT,
      object TEXT,
      owner_id TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      UNIQUE (deck_id, number)
    );
  `,

  // 2.32.329: PAO training — per-direction reflex state gets the table
  // 2.32.328 promised: one row per entry + direction (six directions,
  // js/pao-pure.js), the shared FSRS fields, and recall latency (last
  // plus a last-twenty JSON list). FK cascade with the entry on Local;
  // the app also deletes stats explicitly, cross-backend. Scenes and
  // long numbers store no rows of their own: a missed long-number cell
  // only pulls its reflex rows due.
  '2.32.329': `
    CREATE TABLE IF NOT EXISTS pao_stats (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      entry_id TEXT NOT NULL REFERENCES pao_entries(id) ON DELETE CASCADE,
      direction TEXT NOT NULL,
      stability REAL NOT NULL DEFAULT 0,
      difficulty REAL NOT NULL DEFAULT 5,
      last_review TEXT,
      next_review TEXT,
      review_count INTEGER NOT NULL DEFAULT 0,
      relearning INTEGER NOT NULL DEFAULT 0,
      last_latency_ms INTEGER,
      recent_latencies TEXT,
      owner_id TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      UNIQUE (entry_id, direction)
    );
  `,

  // 2.32.338: the PAO wording fingerprint — pao_stats says which role
  // text it was trained on, and a row whose wording no longer matches
  // the cell is ignored on every read (js/pao-pure.js), so a rewording
  // deletes nothing and a refused delete can no longer strand stale
  // reflexes. Nullable with no backfill on purpose: NULL is a row
  // written before the column, which matches whatever the cell says
  // and is stamped on its next write — backfilling today's wording
  // would claim the same thing less honestly, and a grid reworded
  // since its last review would keep stats either way.
  '2.32.338': `
    ALTER TABLE pao_stats ADD COLUMN wording TEXT;
  `,

  // 2.43.0: per-bucket quick-add landing spot. lists and
  // todo_categories gain a nullable `add_position` TEXT column:
  // 'top' or 'bottom', NULL means the surface default (bottom on
  // Lists, top on TODOs), which is how every existing row already
  // behaves — so no backfill, exactly like `privacy` at 2.32.305.
  '2.43.0': `
    ALTER TABLE lists ADD COLUMN add_position TEXT;
    ALTER TABLE todo_categories ADD COLUMN add_position TEXT;
  `,

  // 2.79.0: a text's language ('fr' | 'en' | 'es'), chosen in the
  // text form and used to pick the dictation pack + transcription
  // language for the Speak check. DEFAULT 'fr' backfills every
  // existing row with the migration default the user chose (the
  // installed base is French-speaking); the app also falls back to
  // 'fr' on read for backends without the column (Drive/Demo store
  // the field in the text's JSON, absent = 'fr').
  '2.79.0': `
    ALTER TABLE texts ADD COLUMN language TEXT DEFAULT 'fr';
  `,
};
