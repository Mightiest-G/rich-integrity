// Rich Integrity offline app shell (Dec 28 third playtest).
//
// Strategy:
// - Install: precache the document, manifest and icons, plus the hashed
//   /assets/* files the document references (parsed out of the HTML, since
//   their names change every build), so a first online visit leaves a
//   complete shell behind.
// - Navigations: network-first (a new deploy is picked up immediately),
//   falling back to the cached shell when offline.
// - Same-origin static files (hashed assets, icons, favicon): cache-first;
//   the hashes make them immutable.
// - Game files on the R2 asset origin (models, audio, decoder) and the
//   Google Fonts files: cache-first runtime caching, so regions and tracks
//   already fetched keep working offline. Versioned URLs (?v=) keep this
//   from serving stale models after an asset bump.
// - Everything else (the Grok extensions script, analytics, POSTs, range
//   requests) goes straight to the network untouched.
"use strict";

var SHELL_CACHE = "ri-shell-v1";
var RUNTIME_CACHE = "ri-runtime-v1";
var ASSET_ORIGIN = "https://pub-f6609787affe4c598971d5246cd95af5.r2.dev";
var PRECACHE = [
  "/",
  "/favicon.svg",
  "/__grok/manifest.webmanifest",
  "/__grok/icon-180.png",
  "/__grok/icon-192.png",
  "/__grok/icon-512.png",
];

function cachePut(cacheName, request, response) {
  if (!response || (response.status !== 200 && response.type !== "opaque")) return Promise.resolve();
  var copy = response.clone();
  return caches
    .open(cacheName)
    .then(function (cache) {
      return cache.put(request, copy);
    })
    .catch(function () {
      // Quota or a partial response: offline support degrades, the game
      // itself must not fail because a cache write did.
    });
}

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then(function (cache) {
        // Individual adds, not addAll: one missing icon must not sink the
        // whole shell install.
        return Promise.allSettled(
          PRECACHE.map(function (url) {
            return cache.add(url);
          }),
        ).then(function () {
          // The document references hashed bundles; precache those too, or
          // the offline shell is HTML with nothing to run.
          return fetch("/", { credentials: "same-origin" })
            .then(function (res) {
              if (!res.ok) return undefined;
              var copy = res.clone();
              return res.text().then(function (html) {
                var urls = [];
                var re = /(?:src|href)="(\/assets\/[^"]+)"/g;
                var m;
                while ((m = re.exec(html)) !== null) urls.push(m[1]);
                return cache.put("/", copy).then(function () {
                  return Promise.allSettled(
                    urls.map(function (url) {
                      return cache.add(url);
                    }),
                  );
                });
              });
            })
            .catch(function () {
              return undefined;
            });
        });
      })
      .then(function () {
        return self.skipWaiting();
      }),
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches
      .keys()
      .then(function (names) {
        return Promise.all(
          names
            .filter(function (name) {
              return name !== SHELL_CACHE && name !== RUNTIME_CACHE;
            })
            .map(function (name) {
              return caches.delete(name);
            }),
        );
      })
      .then(function () {
        return self.clients.claim();
      }),
  );
});

self.addEventListener("message", function (event) {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

function isCacheFirst(url) {
  if (url.origin === self.location.origin) {
    return (
      url.pathname.indexOf("/assets/") === 0 ||
      url.pathname.indexOf("/__grok/") === 0 ||
      url.pathname === "/favicon.svg"
    );
  }
  if (url.origin === ASSET_ORIGIN) return true;
  return url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com";
}

self.addEventListener("fetch", function (event) {
  var request = event.request;
  if (request.method !== "GET") return;
  if (request.headers.get("range")) return;
  var url = new URL(request.url);

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then(function (response) {
          cachePut(SHELL_CACHE, "/", response);
          return response;
        })
        .catch(function () {
          return caches.match("/", { ignoreSearch: true }).then(function (cached) {
            return cached || caches.match(request, { ignoreSearch: true });
          });
        }),
    );
    return;
  }

  if (!isCacheFirst(url)) return;
  event.respondWith(
    caches.match(request).then(function (cached) {
      if (cached) return cached;
      return fetch(request).then(function (response) {
        cachePut(RUNTIME_CACHE, request, response);
        return response;
      });
    }),
  );
});
