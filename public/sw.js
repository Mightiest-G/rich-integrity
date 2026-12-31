// Rich Integrity offline app shell (Dec 28 fourth playtest).
//
// Strategy:
// - The shell cache is versioned per build: vite.config.ts stamps
//   __RI_BUILD__ in dist/sw.js with a hash of the build's asset names,
//   so every deploy installs a fresh shell cache and activation
//   deletes the old generations. (Fixed cache names + a cache-first
//   manifest meant the manifest/icons could stay stale forever.)
// - Install: precache the document, manifest and icons, plus the hashed
//   /assets/* files the document references (parsed out of the HTML,
//   since their names change every build), so a first online visit
//   leaves a complete shell behind. The meshopt decoder is bundled
//   inside the hashed route chunk, so it is precached with the shell
//   and never fetched from the asset origin.
// - Navigations and the manifest: network-first (a new deploy is picked
//   up immediately), falling back to the cached copy when offline.
//   Round 17: every SW fetch is time-bounded — a stalled network used
//   to hang navigation forever with a good shell sitting in cache,
//   and a hung precache fetch stalled install the same way.
// - Same-origin static files (hashed assets, icons, favicon): cache-first
//   into the versioned shell cache; the hashes make them immutable and
//   old generations are pruned on activation.
// - Game files on the R2 asset origin (models, audio) and the
//   Google Fonts files: cache-first runtime caching in a stable cache,
//   so regions and tracks already fetched keep working offline across
//   deploys. Versioned URLs (?v=) are matched EXACTLY (the audio range
//   path used ignoreSearch, so a ?v= bump kept serving the old file
//   forever), and stale generations of a versioned asset are pruned:
//   on activation (keep the highest ?v= per path) and whenever a newer
//   version is written. The runtime cache otherwise grew forever.
// - Audio range requests are answered 206 from the cached full file
//   (fetching and caching it whole first when needed) instead of
//   bypassing the cache, which broke offline playback.
// - Everything else (the Grok extensions script, analytics, POSTs)
//   goes straight to the network untouched.
"use strict";

var BUILD = "__RI_BUILD__";
var SHELL_CACHE = "ri-shell-" + BUILD;
var RUNTIME_CACHE = "ri-runtime-v1";
var ASSET_ORIGIN = "https://pub-f6609787affe4c598971d5246cd95af5.r2.dev";
var NAV_TIMEOUT_MS = 4000;
var FETCH_TIMEOUT_MS = 10000;
function timeoutSignal(ms) {
  return typeof AbortSignal !== "undefined" && AbortSignal.timeout
    ? AbortSignal.timeout(ms)
    : undefined;
}
function precacheOne(cache, url) {
  return fetchTimed(url, { credentials: "same-origin", cache: "reload" }).then(function (res) {
    if (!res.ok) throw new Error("precache " + url + ": " + res.status);
    return cache.put(url, res);
  });
}
function fetchTimed(input, init, ms) {
  var opts = {};
  if (init) for (var k in init) opts[k] = init[k];
  var sig = timeoutSignal(ms || FETCH_TIMEOUT_MS);
  if (sig && !opts.signal) opts.signal = sig;
  return fetch(input, opts);
}
var PRECACHE = [
  "/",
  "/favicon.svg",
  "/__grok/manifest.webmanifest",
  "/__grok/icon-180.png",
  "/__grok/icon-192.png",
  "/__grok/icon-512.png",
];

/* Versioned R2 assets carry ?v=N. Entries for the same path at another
   version are stale generations: prune them so the runtime cache holds
   one copy per asset instead of every version ever fetched. Fonts and
   other query strings are untouched (only the asset origin, only ?v=). */
function versionOf(url) {
  var v = url.searchParams.get("v");
  var n = v === null ? NaN : Number(v);
  return isNaN(n) ? null : n;
}

function pruneStaleVersions(cache, keepUrl) {
  var keep = new URL(keepUrl);
  if (keep.origin !== ASSET_ORIGIN || versionOf(keep) === null) return Promise.resolve();
  return cache.keys().then(function (requests) {
    return Promise.all(
      requests
        .filter(function (req) {
          var u = new URL(req.url);
          return (
            u.origin === ASSET_ORIGIN &&
            u.pathname === keep.pathname &&
            u.href !== keep.href &&
            versionOf(u) !== null &&
            versionOf(u) < versionOf(keep)
          );
        })
        .map(function (req) {
          return cache.delete(req);
        }),
    );
  });
}

/* Activation sweep for generations cached before pruning existed: per
   versioned path keep only the highest ?v=. */
function pruneRuntimeGenerations() {
  return caches
    .open(RUNTIME_CACHE)
    .then(function (cache) {
      return cache.keys().then(function (requests) {
        var best = {};
        requests.forEach(function (req) {
          var u = new URL(req.url);
          var v = u.origin === ASSET_ORIGIN ? versionOf(u) : null;
          if (v === null) return;
          if (!best[u.pathname] || v > best[u.pathname].v) best[u.pathname] = { v: v, href: u.href };
        });
        return Promise.all(
          requests
            .filter(function (req) {
              var u = new URL(req.url);
              var v = u.origin === ASSET_ORIGIN ? versionOf(u) : null;
              return v !== null && best[u.pathname] && u.href !== best[u.pathname].href;
            })
            .map(function (req) {
              return cache.delete(req);
            }),
        );
      });
    })
    .catch(function () {
      return undefined;
    });
}

/* Runtime cache cap: versioned pruning only handled ?v= assets; fonts
   and unversioned models grew the cache forever. Keep newest 400. */
var RUNTIME_MAX_ENTRIES = 400;
function pruneRuntimeCap(cache) {
  if (!cache.keys) return Promise.resolve();
  return cache.keys().then(function (requests) {
    if (requests.length <= RUNTIME_MAX_ENTRIES) return undefined;
    return Promise.all(
      requests.slice(0, requests.length - RUNTIME_MAX_ENTRIES).map(function (req) {
        return cache.delete(req);
      }),
    );
  }).catch(function () { return undefined; });
}

function cachePut(cacheName, request, response) {
  if (!response || (response.status !== 200 && response.type !== "opaque")) return Promise.resolve();
  var copy = response.clone();
  var url = typeof request === "string" ? request : request.url;
  return caches
    .open(cacheName)
    .then(function (cache) {
      return cache.put(request, copy).then(function () {
        if (cacheName === RUNTIME_CACHE)
          return pruneStaleVersions(cache, url).then(function () { return pruneRuntimeCap(cache); });
        return undefined;
      });
    })
    .catch(function () {
      // Quota or a partial response: offline support degrades, the game
      // itself must not fail because a cache write did.
    });
}

/* Fail-closed precache (eleventh playtest): install used to be
   allSettled-and-hope — a flaky install still activated, pruned the
   previous good shell, and the offline copy claimed a saved shell
   that could not boot. Now the critical shell (document, hashed
   bundles, their chunks) must precache completely or install FAILS:
   the partial cache is deleted, skipWaiting never runs, and the old
   worker keeps serving until a later visit retries. Only icons,
   manifest and favicon may miss. */
function precacheShell(cache) {
  var optional = PRECACHE.filter(function (url) {
    return url !== "/";
  });
  return Promise.allSettled(
    optional.map(function (url) {
      return precacheOne(cache, url);
    }),
  )
    .then(function () {
      return fetchTimed("/", { credentials: "same-origin", cache: "reload" });
    })
    .then(function (res) {
      if (!res.ok) throw new Error("precache /: " + res.status);
      var copy = res.clone();
      return res.text().then(function (html) {
        var urls = [];
        var re = /(?:src|href)="(\/assets\/[^"]+)"/g;
        var m;
        while ((m = re.exec(html)) !== null) {
          if (urls.indexOf(m[1]) === -1) urls.push(m[1]);
        }
        if (!urls.some(function (u) { return u.endsWith(".js"); }))
          throw new Error("precache: no hashed bundle in document");
        return cache.put("/", copy).then(function () {
          return Promise.all(
            urls.map(function (url) {
              return precacheOne(cache, url);
            }),
          ).then(function () {
            // Round 18 Basis: route chunks are referenced from inside
            // the entry bundle, and the KTX2/Basis transcoder
            // (basis_transcoder-*.js/.wasm, needed by sword.glb) is
            // referenced only from inside the ROUTE chunk. The old
            // one-level scan never precached it, so an offline
            // relaunch after install-but-before-first-sword-load
            // failed the critical gate. Follow two levels, quoted
            // references only (a bare assets/... string in copy used
            // to 404 and fail every install closed, Creamy round 15),
            // fail-closed like the rest.
            var known = {};
            urls.forEach(function (u) { known[u] = true; });
            var allChunks = [];
            var frontier = urls.filter(function (u) { return u.endsWith(".js"); });
            var scanLevel = function (level) {
              if (level >= 2 || !frontier.length) return Promise.resolve();
              var chunks = [];
              return Promise.all(
                frontier.map(function (url) {
                  return fetchTimed(url, { cache: "reload" }).then(function (r) {
                    if (!r.ok) throw new Error("precache chunk scan " + url + ": " + r.status);
                    return r.text();
                  }).then(function (js) {
                    var cre = /["'`](?:\.?\/|\/)assets\/([\w.-]+\.(?:js|css|wasm))["'`]/g;
                    var cm;
                    while ((cm = cre.exec(js)) !== null) {
                      var chunk = "/assets/" + cm[1];
                      if (!known[chunk] && chunks.indexOf(chunk) === -1) chunks.push(chunk);
                    }
                    var ire = /import\(\s*["'`](?:\.\/)?([\w.-]+\.js)["'`]\s*\)/g;
                    while ((cm = ire.exec(js)) !== null) {
                      var ichunk = "/assets/" + cm[1];
                      if (!known[ichunk] && chunks.indexOf(ichunk) === -1) chunks.push(ichunk);
                    }
                  });
                }),
              ).then(function () {
                return Promise.all(
                  chunks.map(function (url) {
                    return precacheOne(cache, url);
                  }),
                );
              }).then(function () {
                chunks.forEach(function (c) { known[c] = true; allChunks.push(c); });
                frontier = chunks.filter(function (u) { return u.endsWith(".js"); });
                return scanLevel(level + 1);
              });
            };
            return scanLevel(0).then(function () {
              // Verify, don't assume: every critical entry must be
              // readable back before this shell may claim offline.
              var critical = ["/"].concat(urls, allChunks);
              return Promise.all(
                critical.map(function (url) {
                  return cache.match(url).then(function (hit) {
                    if (!hit) throw new Error("precache missing " + url);
                  });
                }),
              );
            });
          });
        });
      });
    });
}

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then(precacheShell)
      .then(function () {
        return self.skipWaiting();
      })
      .catch(function (err) {
        // No partial shell claim: drop the incomplete cache and fail
        // the install so the previous worker/shell stays in charge.
        return caches.delete(SHELL_CACHE).then(function () {
          throw err;
        });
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
              // Old shell generations (including the fixed-name v1) go;
              // the runtime cache of models/audio survives deploys.
              return name.indexOf("ri-shell-") === 0 && name !== SHELL_CACHE;
            })
            .map(function (name) {
              return caches.delete(name);
            }),
        );
      })
      .then(function () {
        return pruneRuntimeGenerations();
      })
      .then(function () {
        return caches.open(RUNTIME_CACHE).then(pruneRuntimeCap);
      })
      .then(function () {
        return self.clients.claim();
      }),
  );
});

self.addEventListener("message", function (event) {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

function isManifest(url) {
  return (
    url.origin === self.location.origin &&
    (url.pathname === "/__grok/manifest.webmanifest" || url.pathname === "/__grok/manifest.json")
  );
}

function cacheNameFor(url) {
  if (url.origin === self.location.origin) {
    if (
      url.pathname.indexOf("/assets/") === 0 ||
      url.pathname.indexOf("/__grok/icon-") === 0 ||
      url.pathname === "/favicon.svg"
    ) {
      return SHELL_CACHE;
    }
    return null;
  }
  if (url.origin === ASSET_ORIGIN) return RUNTIME_CACHE;
  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com") {
    return RUNTIME_CACHE;
  }
  return null;
}

function networkFirst(request, cacheKey, event) {
  // Round 17: bound the wait. On timeout/error serve the cached shell;
  // with nothing cached, retry untimed rather than failing the load.
  return fetchTimed(request, null, NAV_TIMEOUT_MS)
    .then(function (response) {
      var put = cachePut(SHELL_CACHE, cacheKey || request, response);
      if (event && event.waitUntil) event.waitUntil(put);
      return response;
    })
    .catch(function () {
      return caches.match(cacheKey || request, { ignoreSearch: true }).then(function (cached) {
        if (cached) return cached;
        return caches.match(request, { ignoreSearch: true }).then(function (hit) {
          return hit || fetch(request);
        });
      });
    });
}

/* Media elements ask for byte ranges. Answer from the full cached copy
   (fetching and caching the whole file first when needed) so audio
   works offline instead of bypassing the cache entirely. */
function rangeFromCache(request, cacheName, event) {
  return caches.open(cacheName).then(function (cache) {
    // Exact URL match: ignoreSearch here served the previous ?v=
    // generation of an audio file forever after an asset bump.
    return cache.match(request.url).then(function (full) {
      if (full) return full;
      return fetchTimed(request.url, null, 30000).catch(function () {
        // Round 18: a timed-out range fetch rejected respondWith with
        // a bare AbortError; answer 503 like Creamy so the audio
        // element gets an HTTP error it can surface/retry.
        return new Response("Offline and not downloaded yet.", {
          status: 503,
          headers: { "Content-Type": "text/plain" },
        });
      }).then(function (res) {
        if (!res.ok) return res;
        var put = cache
          .put(request.url, res.clone())
          .then(function () {
            if (cacheName === RUNTIME_CACHE)
              return pruneStaleVersions(cache, request.url).then(function () { return pruneRuntimeCap(cache); });
            return undefined;
          })
          .catch(function () {});
        if (event && event.waitUntil) event.waitUntil(put);
        return res;
      });
    });
  }).then(function (full) {
    if (!full.ok && full.type !== "opaque") return full;
    return full.arrayBuffer().then(function (buf) {
      var type = full.headers.get("Content-Type") || "application/octet-stream";
      var m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") || "");
      if (!m) {
        return new Response(buf, {
          status: 200,
          headers: {
            "Content-Type": type,
            "Accept-Ranges": "bytes",
            "Content-Length": String(buf.byteLength),
          },
        });
      }
      var start = m[1] === "" ? Math.max(0, buf.byteLength - Number(m[2] || 0)) : Number(m[1]);
      var end =
        m[1] === "" || m[2] === "" ? buf.byteLength - 1 : Math.min(Number(m[2]), buf.byteLength - 1);
      if (start > end || start >= buf.byteLength) {
        return new Response(null, {
          status: 416,
          headers: { "Content-Range": "bytes */" + buf.byteLength },
        });
      }
      var slice = buf.slice(start, end + 1);
      return new Response(slice, {
        status: 206,
        headers: {
          "Content-Type": type,
          "Accept-Ranges": "bytes",
          "Content-Range": "bytes " + start + "-" + end + "/" + buf.byteLength,
          "Content-Length": String(slice.byteLength),
        },
      });
    });
  });
}

self.addEventListener("fetch", function (event) {
  var request = event.request;
  if (request.method !== "GET") return;
  var url = new URL(request.url);

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request, "/", event));
    return;
  }
  if (isManifest(url)) {
    event.respondWith(networkFirst(request, null, event));
    return;
  }
  var cacheName = cacheNameFor(url);
  if (!cacheName) return;
  if (request.headers.get("range")) {
    event.respondWith(rangeFromCache(request, cacheName, event));
    return;
  }
  event.respondWith(
    caches.match(request).then(function (cached) {
      if (cached) return cached;
      return fetchTimed(request, null, 30000).then(function (response) {
        if (event.waitUntil) event.waitUntil(cachePut(cacheName, request, response));
        return response;
      }).catch(function () {
        return new Response("Offline and not downloaded yet.", {
          status: 503,
          headers: { "Content-Type": "text/plain" },
        });
      });
    }),
  );
});
