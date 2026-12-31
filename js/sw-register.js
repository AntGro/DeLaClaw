// Service Worker registration — network-first, auto-reload on update
if ('serviceWorker' in navigator) {
  // Captured before register(): by the time controllerchange fires the
  // page is always controlled, so only this snapshot can tell a first
  // install (no reload — the page already runs the code it just fetched,
  // and reloading would kill whatever the user is doing, e.g. entering
  // the demo from a shared link) from a deploy update taking over.
  var hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').then(function (reg) {
    // Force update check on every page load. Registration is
    // best-effort: it may resolve without a registration or reject
    // outright (SW blocked/disabled) — neither may surface as an error.
    if (reg) reg.update().catch(function () {});
  }).catch(function () {});
  // Auto-reload when an updated service worker takes control
  var refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', function () {
    if (!hadController) return;
    if (!refreshing) {
      refreshing = true;
      location.reload();
    }
  });
}
