/* Food Log service worker: cache the app shell so it works offline.
   Bump VERSION whenever any cached file changes, and add new files to SHELL.
   On activate it deletes only its own old caches (food-log-*): other apps on jenfly.github.io
   share this origin's cache storage. Supabase requests are never cached. */
var VERSION = 'v34';
var CACHE = 'food-log-' + VERSION;
var SHELL = ['./', 'index.html', 'styles.css', 'logic.js', 'db.js', 'sync.js', 'importer.js', 'app.js', 'manifest.json',
  'icon.svg', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf('food-log-') === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== location.origin) return; // Supabase and Google go straight to the network
  // Cached copy first (ignoring ?code= from the sign-in redirect), refreshed in the background.
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(function (hit) {
    var net = fetch(req).then(function (res) {
      if (res.ok) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); }); }
      return res;
    }).catch(function () { return hit; });
    return hit || net;
  }));
});
