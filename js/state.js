// ===================================================================
// SHARED STATE — mutable state accessible by all modules
// ===================================================================

import db from './db.js';

const state = {
  /** @type {import('./db.js').default} */
  db,
  allHabits: [],
  allHabitCompletions: [],
  allBirthdays: [],
  allEvents: [],
  allLists: [],
  allListItems: [],
  currentView: 'welcome',
  dbSchemaVersion: '0.000',
  offlineMode: false,
  pausedMode: false,
  readOnlyMode: false,   // Drive auth lost — cached data viewable, all mutations blocked
  sharing: null,
  authUser: null,
  tabVisibility: null,    // {key: bool} from settings DB
  tabOrder: null,         // [key, …] from settings DB
};

export default state;

// Debug: expose state on window for console access
if (typeof window !== 'undefined') window.__dlc = state;

// Constants
export const IDEAS_KEY = 'claw_cc_ideas';
export const THEME_KEY = 'claw_cc_theme';
export const CURRENT_VIEW_KEY = 'claw_cc_current_view';
export const CALENDAR_PREFS_KEY = 'claw_cc_calendar_prefs';

// Release gate: unfinished features render a "coming soon" message
// instead of their UI. The underlying logic is untouched — flip a
// flag to false to re-enable the feature's interface.
export const COMING_SOON = { agents: true };
// Security note: credentials are never persisted — only URL and mode are stored.
// Keys/secrets are held in memory (and cleared on disconnect).
export const STAY_CONNECTED_KEY = 'claw_cc_stay_connected';
export const MAX_TEXT_LEN = 5000;
export const MAX_META_DISPLAY = 500;
export const TODO_MAX_LEN = 4000;
export const LIST_NOTE_MAX_LEN = 1000000;

// ── Default category palette ──
// Shared across modules for auto-assigning colors to new categories.
export const DEFAULT_CATEGORY_PALETTE = ['#3b82f6', '#ef4444', '#22c55e', '#eab308', '#8b5cf6', '#ec4899', '#f97316', '#14b8a6', '#6366f1', '#84cc16'];
export const GENERAL_CATEGORY_COLOR = '#6c6f7e';
export const SHARED_CATEGORY = '__shared__';
// The Shared bucket's violet, wherever it is painted: its card in the
// tabs, the row a list is created with, the routing picker's dot.
export const SHARED_CATEGORY_COLOR = '#a78bfa';

// Every tab's identity: key, element, icon, colour and label. One
// source for the nav (main.js paints --tab-color/--tab-color-light
// from here, keyed by data-view), tab visibility/order, the Settings
// tab rows, Welcome's bucket bands, the Group index's type cards and
// the SVG replicas, so a tab cannot be green in one place and
// something else in another. lightColor is the darker text variant
// the light theme needs for contrast; color is the band itself.
export const ALL_TABS = [
  { key: 'welcome', tabId: 'tabWelcome', icon: 'home', color: '#3b82f6', lightColor: '#2563eb', labelKey: 'nav.today' },
  { key: 'todos', tabId: 'tabTodos', icon: 'list-checks', color: '#22c55e', lightColor: '#15803d', labelKey: 'nav.todos' },
  { key: 'habits', tabId: 'tabHabits', icon: 'repeat', color: '#ec4899', lightColor: '#db2777', labelKey: 'nav.habits' },
  { key: 'calendar', tabId: 'tabCalendar', icon: 'calendar', color: '#f97316', lightColor: '#c2410c', labelKey: 'nav.calendar' },
  { key: 'flashcards', tabId: 'tabFlashcards', icon: 'brain', color: '#06b6d4', lightColor: '#0e7490', labelKey: 'nav.flashcards' },
  { key: 'lists', tabId: 'tabLists', icon: 'list', color: '#14b8a6', lightColor: '#0d9488', labelKey: 'nav.lists' },
  { key: 'groups', tabId: 'tabGroups', icon: 'users', color: '#a855f7', lightColor: '#9333ea', labelKey: 'nav.groups' },
];

export function tabColor(key) {
  return ALL_TABS.find(tab => tab.key === key)?.color;
}
