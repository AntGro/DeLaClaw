// Service Worker for DeLaClaw (PWA)
// CACHE_VERSION is updated by the pre-commit hook from VERSION file
const CACHE_VERSION = 'dlc-2.98.1';


const PRECACHE_URLS = [
  './',
  'index.html',
  'style.css',
  'manifest.json',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/favicon.png',
  'icons/clawderlos.svg',
  'js/adapters/demo.js',
  'js/adapters/offline-cache.js',
  'js/adapters/rest.js',
  'js/adapters/drive.js',
  'js/adapters/drive-backup-policy.js',
  'js/agents-ui.js',
  'js/asr.js',
  'js/asr-worklet.js',
  'js/attachments.js',
  'js/audio-run-pure.js',
  'js/avatar-crop.js',
  'js/backend-logos.js',
  'js/batch-import.js',
  'js/birthdays.js',
  'js/events.js',
  'js/calendar-pure.js',
  'js/calendar-sync.js',
  'js/calendar.js',
  'js/db.js',
  'js/delegation.js',
  'js/demo-chooser.js',
  'js/llm-services.js',
  'js/demo-data.js',
  'js/demo-categories.js',
  'js/drive-folders.js',
  'js/daily-visits.js',
  'js/flashcards.js',
  'js/pao-pure.js',
  'js/scene-parse.js',
  'js/sections-pure.js',
  'js/frequency-rule.js',
  'js/habit-import.js',
  'js/habits.js',
  'js/import-pure.js',
  'js/pending-next-due.js',
  'js/privacy.js',
  'js/privacy-gate.js',
  'js/privacy-gate-pure.js',
  'js/privacy-pure.js',
  'js/add-position-pure.js',
  'js/hero.js',
  'js/i18n.js',
  'js/icons.js',
  'js/item-utils.js',
  'js/lists.js',
  'js/groups.js',
  'js/announcements.js',
  'js/chess.js',
  'js/backgammon.js',
  'js/tarot.js',
  'js/games.js',
  'js/games-visibility.js',
  'js/logo.js',
  'js/main.js',
  'js/sharing.js',
  'js/sharing-drive.js',
  'js/sharing-envelope.js',
  'js/group-messages.js',
  'js/group-games.js',
  'js/group-chess.js',
  'js/group-backgammon.js',
  'js/group-tarot.js',
  'js/sharing-file-reconcile.js',
  'js/sharing-interface.js',
  'js/sharing-mutation-queue.js',
  'js/shared-pointers.js',
  'js/shared-routing.js',
  'js/sharing-ui.js',
  'js/refresh-cooldown.js',
  'js/state.js',
  'js/todo-import.js',
  'js/todos.js',
  'js/tts.js',
  'js/tts-pocket.js',
  'js/utils.js',
  'js/version.js',
  'js/wake-lock.js',
  'js/welcome.js',
  'js/bootstrap.js',
  'js/bucket-picker.js',
  'js/sw-register.js',
  'icons/brand/claude.svg',
  'icons/brand/codex.svg',
  'icons/brand/cursor.svg',
  'icons/brand/googledrive.svg',
  'icons/brand/googlecalendar.svg',
  'icons/brand/grok.svg',
  'icons/brand/hermes.svg',
  'icons/brand/nanoclaw.svg',
  'icons/brand/openclaw.svg',
];

// Install: precache static assets
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

// Activate: clean old caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key !== CACHE_VERSION)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

// Fetch: network-first for all requests, cache as fallback
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Pass through Google API calls (Drive, Calendar, Identity) — never intercept
  if (url.hostname.includes('googleapis.com') || url.hostname.includes('accounts.google.com')) {
    return;
  }

  // Network-first for all assets (ensures fresh deploys are served immediately)
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.ok && event.request.method === 'GET' && url.origin === self.location.origin) {
          const clone = response.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(event.request, clone));
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});
