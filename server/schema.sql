-- Last — local SQLite schema

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  name TEXT NOT NULL,
  shortname TEXT,
  color TEXT,
  tech TEXT,
  links TEXT, -- JSON array
  sort_order INTEGER DEFAULT 0,
  owner_id TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  project TEXT REFERENCES projects(id) ON DELETE CASCADE,
  text TEXT,
  status TEXT DEFAULT 'todo' CHECK (status IN ('draft', 'todo', 'in-progress', 'review', 'approved', 'revision', 'idea', 'idea-shipped', 'idea-plan-requested')),
  plan_note TEXT,
  hatch_response TEXT,
  context TEXT,
  sort_order INTEGER DEFAULT 0,
  owner_id TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

-- ── Category tables ─────────────────────────────────────────────
-- On-screen privacy masking: todo_categories, habit_categories, todos,
-- habits, birthdays, events, lists and list_items each carry a nullable
-- `privacy` TEXT column. NULL means inherit from whatever contains the
-- row; the only explicit values are 'hidden' and 'visible'
-- (js/privacy-pure.js). Deliberately no CHECK constraint: the Demo
-- adapter's validateRow rejects NULL for any constrained column, and
-- normalizePrivacy already treats every other value as inherit.
-- Per-bucket quick-add landing spot: lists and todo_categories also
-- carry a nullable `add_position` TEXT ('top' / 'bottom'; NULL means
-- the surface default — bottom on Lists, top on TODOs;
-- js/add-position-pure.js). No CHECK constraint, same reasoning.
CREATE TABLE IF NOT EXISTS todo_categories (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  name TEXT NOT NULL,
  shortname TEXT,
  color TEXT,
  sort_order INTEGER DEFAULT 0,
  is_protected INTEGER DEFAULT 0,
  kind TEXT DEFAULT 'bucket',
  parent_id TEXT,
  privacy TEXT,
  add_position TEXT,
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
  kind TEXT DEFAULT 'bucket',
  parent_id TEXT,
  privacy TEXT,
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
  kind TEXT DEFAULT 'bucket',
  parent_id TEXT,
  deck_type TEXT,
  pao_code TEXT,
  owner_id TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS todos (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  text TEXT,
  done INTEGER DEFAULT 0,
  priority TEXT DEFAULT 'normal' CHECK (priority IN ('urgent', 'high', 'medium', 'low', 'normal')),
  due_date TEXT,
  snooze_until TEXT,
  category TEXT DEFAULT '',
  category_id TEXT REFERENCES todo_categories(id) ON DELETE CASCADE,
  sort_order INTEGER DEFAULT 0,
  shared_id TEXT,
  shared_group_id TEXT,
  privacy TEXT,
  owner_id TEXT,
  attachments TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS habits (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  name TEXT NOT NULL,
  frequency_rule TEXT,
  category TEXT DEFAULT '',
  category_id TEXT REFERENCES habit_categories(id) ON DELETE CASCADE,
  is_draft INTEGER DEFAULT 0,
  next_due TEXT,
  end_date TEXT,
  is_finished INTEGER DEFAULT 0,
  snoozed_until TEXT,
  is_auto INTEGER DEFAULT 0,
  shared_id TEXT,
  shared_group_id TEXT,
  privacy TEXT,
  owner_id TEXT,
  attachments TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS habit_completions (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  habit_id TEXT REFERENCES habits(id) ON DELETE CASCADE,
  completed_at TEXT,
  completed_by TEXT,
  is_auto INTEGER DEFAULT 0,
  owner_id TEXT,
  note TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS flashcards (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  deck TEXT NOT NULL,
  deck_id TEXT REFERENCES flashcard_decks(id) ON DELETE CASCADE,
  front TEXT,
  back TEXT,
  stability REAL DEFAULT 0,
  difficulty REAL DEFAULT 5,
  last_review TEXT,
  next_review TEXT,
  review_count INTEGER DEFAULT 0,
  relearning INTEGER DEFAULT 0,
  owner_id TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS flashcard_notes (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  content TEXT,
  proposed_front TEXT,
  proposed_back TEXT,
  proposed_deck TEXT,
  proposal_status TEXT DEFAULT 'pending' CHECK (proposal_status IN ('pending', 'ready', 'accepted', 'rejected')),
  sort_order INTEGER DEFAULT 0,
  owner_id TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS texts (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  deck TEXT NOT NULL,
  deck_id TEXT REFERENCES flashcard_decks(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  author TEXT,
  content TEXT NOT NULL,
  blocks_per_chunk INTEGER NOT NULL DEFAULT 4,
  context_blocks INTEGER NOT NULL DEFAULT 3,
  focus_role TEXT,
  language TEXT DEFAULT 'fr',
  owner_id TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS text_line_progress (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  text_id TEXT REFERENCES texts(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  stability REAL NOT NULL DEFAULT 0,
  difficulty REAL NOT NULL DEFAULT 5,
  last_review TEXT,
  next_review TEXT,
  review_count INTEGER NOT NULL DEFAULT 0,
  relearning INTEGER NOT NULL DEFAULT 0,
  recent_scores TEXT,
  owner_id TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

-- PAO (Person-Action-Object) grid cells: one row per filled number of
-- a deck_type='pao' deck, 0-99. Empty cells have no row. The deck's
-- letter code lives on flashcard_decks.pao_code (null = the default in
-- js/pao-pure.js). Revision stats live in pao_stats below, never here.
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

-- PAO reflex state: one row per entry + direction actually trained or
-- pulled forward (six directions per entry, js/pao-pure.js), carrying
-- the same FSRS fields as flashcards/text chunks plus the recall
-- latency (last, and the last twenty as JSON, the recent_scores shape).
-- A row with next_review set and no last_review was pulled forward by a
-- missed long number before its first review. Keyed by entry, so a deck
-- conversion that moves entries carries their stats untouched.
-- wording fingerprints the role text the row was trained on: a row whose
-- wording no longer matches the cell is ignored on every read, so a
-- rewording needs no delete (NULL = written before the column, matches
-- and is stamped on its next write; js/pao-pure.js owns the rule).
CREATE TABLE IF NOT EXISTS pao_stats (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  entry_id TEXT NOT NULL REFERENCES pao_entries(id) ON DELETE CASCADE,
  direction TEXT NOT NULL,
  wording TEXT,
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

CREATE TABLE IF NOT EXISTS birthdays (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  name TEXT NOT NULL,
  birthday TEXT NOT NULL,
  note TEXT,
  avatar_url TEXT,
  category TEXT DEFAULT '',
  privacy TEXT,
  owner_id TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

-- User calendar events (Calendar page). Timed events store absolute
-- instants (start_ts/end_ts, UTC ISO) plus the IANA timezone they were
-- entered in; display converts to the viewer's timezone. Full-day
-- events store an inclusive date range (start_date..end_date) and are
-- timezone-free, like birthdays.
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
  privacy TEXT,
  owner_id TEXT,
  attachments TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  owner_id TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS prompts (
  key TEXT PRIMARY KEY,
  text TEXT,
  owner_id TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS lists (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  name TEXT NOT NULL,
  shortname TEXT,
  color TEXT,
  icon TEXT,
  sort_order INTEGER DEFAULT 0,
  archived INTEGER DEFAULT 0,
  kind TEXT DEFAULT 'bucket',
  parent_id TEXT,
  privacy TEXT,
  add_position TEXT,
  owner_id TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS list_items (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  list_id TEXT REFERENCES lists(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  checked INTEGER DEFAULT 0,
  note TEXT,
  attachments TEXT,
  sort_order INTEGER DEFAULT 0,
  shared_id TEXT,
  shared_group_id TEXT,
  privacy TEXT,
  owner_id TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS daily_visits (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  num_active_days INTEGER NOT NULL DEFAULT 0,
  current_streak INTEGER NOT NULL DEFAULT 0,
  max_streak INTEGER NOT NULL DEFAULT 0,
  last_connection_date TEXT
);

-- ── Indexes for owner_id and shared_id — avoid full scans as tables grow ──
CREATE INDEX IF NOT EXISTS idx_projects_owner_id ON projects(owner_id);
CREATE INDEX IF NOT EXISTS idx_tasks_owner_id ON tasks(owner_id);
CREATE INDEX IF NOT EXISTS idx_todos_owner_id ON todos(owner_id);
CREATE INDEX IF NOT EXISTS idx_habits_owner_id ON habits(owner_id);
CREATE INDEX IF NOT EXISTS idx_habit_completions_owner_id ON habit_completions(owner_id);
CREATE INDEX IF NOT EXISTS idx_flashcard_notes_owner_id ON flashcard_notes(owner_id);
CREATE INDEX IF NOT EXISTS idx_birthdays_owner_id ON birthdays(owner_id);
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

-- ── Category table indexes ──
CREATE INDEX IF NOT EXISTS idx_todo_categories_owner_id ON todo_categories(owner_id);
CREATE INDEX IF NOT EXISTS idx_habit_categories_owner_id ON habit_categories(owner_id);
CREATE INDEX IF NOT EXISTS idx_flashcard_decks_owner_id ON flashcard_decks(owner_id);
CREATE INDEX IF NOT EXISTS idx_todos_category_id ON todos(category_id);
CREATE INDEX IF NOT EXISTS idx_habits_category_id ON habits(category_id);
CREATE INDEX IF NOT EXISTS idx_flashcards_deck_id ON flashcards(deck_id);
CREATE INDEX IF NOT EXISTS idx_texts_deck_id ON texts(deck_id);

-- ── agent grants (external agent API tokens) ──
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

-- ── Seed protected category rows ──
INSERT OR IGNORE INTO todo_categories (id, name, is_protected, sort_order) VALUES ('_default_todo_cat', '', 1, 0);
INSERT OR IGNORE INTO todo_categories (id, name, is_protected, sort_order) VALUES ('_shared_todo_cat', '__shared__', 1, 9999);
INSERT OR IGNORE INTO habit_categories (id, name, is_protected, sort_order) VALUES ('_default_habit_cat', '', 1, 0);
INSERT OR IGNORE INTO habit_categories (id, name, is_protected, sort_order) VALUES ('_shared_habit_cat', '__shared__', 1, 9999);
INSERT OR IGNORE INTO flashcard_decks (id, name, is_protected, sort_order) VALUES ('_default_deck', '', 1, 0);
INSERT OR IGNORE INTO flashcard_decks (id, name, is_protected, sort_order) VALUES ('_shared_deck', '__shared__', 1, 9999);

-- ── Protection triggers: prevent DELETE or UPDATE of is_protected rows ──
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

CREATE TRIGGER IF NOT EXISTS trg_protect_flashcard_decks
  BEFORE DELETE ON flashcard_decks FOR EACH ROW
  WHEN OLD.is_protected = 1
  BEGIN SELECT RAISE(ABORT, 'Cannot delete protected category row'); END;

CREATE TRIGGER IF NOT EXISTS trg_protect_flashcard_decks_upd
  BEFORE UPDATE ON flashcard_decks FOR EACH ROW
  WHEN OLD.is_protected = 1
  BEGIN SELECT RAISE(ABORT, 'Cannot modify protected category row'); END;

-- Google Calendar sync tracking
-- gcal_sync is a bare set of live (item_type, item_id) pairs: the Google event
-- id is derived from the item id (dashes stripped), so no mapping column is
-- needed. (Calendar sync only runs on the Drive backend, where this table is
-- a JSON file — the local SQLite copy is always empty, so no DDL migration.)
CREATE TABLE IF NOT EXISTS gcal_sync (
  item_type TEXT NOT NULL,
  item_id TEXT NOT NULL,
  PRIMARY KEY (item_type, item_id)
);
