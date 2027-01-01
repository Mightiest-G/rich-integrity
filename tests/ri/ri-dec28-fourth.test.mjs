// Rich Integrity Dec 28 fourth-playtest fixes:
// per-build service-worker shell cache + network-first manifest/html,
// offline audio range caching, pause mid-Pusher-combo resumes the
// remaining cuts, QTE pause/resume cannot reset the reaction window.
// Run: node --experimental-strip-types --test tests/ri/ri-dec28-fourth.test.mjs
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const G = (f) => path.join(ROOT, "src/game", f);

class MemStorage {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
  clear() { this.m.clear(); }
}
const LS = new MemStorage();
Object.defineProperty(globalThis, "localStorage", { value: LS, configurable: true, writable: true });
if (typeof globalThis.window === "undefined") globalThis.window = globalThis;
if (typeof globalThis.requestAnimationFrame === "undefined")
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 16);

const { useGame, tryEncounter } = await import(G("store.ts"));
const { sim, tickSimTimers } = await import(G("sim.ts"));
const { CRITICAL_ASSETS } = await import(G("assetGate.ts"));
mock.timers.enable({ apis: ["setTimeout", "Date"], now: 5_000_000 });

function reset() {
  LS.clear();
  useGame.setState({ phase: "title", saveMenu: null, saveConfirm: null, regroupHold: null, spellOpen: false, autoPaused: false });
  const st = useGame.getState();
  for (const id of CRITICAL_ASSETS) st.reportCriticalLoaded(id, st.assetsRetry);
  assert.equal(useGame.getState().assetsReady, true);
}

const realRandom = Math.random;
function stageCombo() {
  // Deterministic strike rolls: hit chance is capped at 97%, so the early
  // cuts could ALL miss (~1 run in 4) and the QTE test below cascaded.
  // 0.5 always hits (hitP >= 0.6), never crits, fixed damage factor.
  Math.random = () => 0.5;
  reset();
  useGame.getState().start("trial");
  mock.timers.tick(2000);
  sim.x = 4.4; sim.z = -2; sim.safeUntil = 0;
  useGame.setState({ phase: "explore", talk: [] });
  assert.equal(tryEncounter(), true);
  const s0 = useGame.getState();
  // Beefy foes so the string cannot end the fight mid-test.
  useGame.setState({
    queue: ["pusher", ...s0.queue.filter((id) => id !== "pusher")],
    fighters: s0.fighters.map((f) => (f.side === "enemy" ? { ...f, vigor: 99999, vigorMax: 99999 } : f)),
  });
  useGame.getState().abuse();
  assert.equal(useGame.getState().phase, "enemy", "combo holds the turn");
}

const enemyVigor = () =>
  useGame.getState().fighters.filter((f) => f.side === "enemy").reduce((a, f) => a + f.vigor, 0);

test("pause mid-Pusher-combo resumes the remaining cuts, not the turn end", () => {
  stageCombo();
  const before = enemyVigor();
  // Let the first cut(s) land on the sim clock.
  sim.clock += 2.0;
  tickSimTimers();
  const mid = enemyVigor();
  assert.ok(mid < before, "early cuts landed");
  assert.equal(useGame.getState().phase, "enemy");

  useGame.getState().togglePause();
  assert.equal(useGame.getState().phase, "pause");
  mock.timers.tick(10000); // wall time in the menu must not finish anything
  assert.equal(useGame.getState().phase, "pause");
  assert.equal(enemyVigor(), mid, "no cuts land while paused");

  useGame.getState().togglePause();
  assert.equal(useGame.getState().phase, "enemy", "resume returns to the string");
  mock.timers.tick(1000);
  assert.equal(
    useGame.getState().phase,
    "enemy",
    "resume does not call holdDone and skip the remaining cuts",
  );
  assert.equal(enemyVigor(), mid, "cuts wait for the sim clock, not wall time");

  // The sim clock runs again: the rest of the string lands and only
  // then does the turn hand over to the chain QTE.
  sim.clock += 60;
  tickSimTimers();
  assert.ok(enemyVigor() < mid, "remaining cuts landed after resume");
  assert.equal(useGame.getState().phase, "qte", "chain QTE opens after the string");
});

test("QTE window: pause/resume and remounts spend only the remainder", () => {
  // Self-staged (not continued from the combo test) so a staging failure
  // there cannot cascade into this one.
  stageCombo();
  sim.clock += 60;
  tickSimTimers();
  const s = useGame.getState();
  assert.equal(s.phase, "qte");
  sim.frames += 30; // painted-frames gate satisfied
  s.qteShown(s.qteSeq);
  sim.frames += 30; // prompt paints during the window
  mock.timers.tick(500);
  useGame.getState().qteShown(s.qteSeq); // duplicate remount: no reset
  mock.timers.tick(500);
  assert.equal(useGame.getState().phase, "qte", "1000ms of the 1400ms window spent");

  useGame.getState().togglePause();
  assert.equal(useGame.getState().phase, "pause");
  mock.timers.tick(10000); // thinking time in the menu
  assert.equal(useGame.getState().phase, "pause");

  useGame.getState().togglePause();
  assert.equal(useGame.getState().phase, "qte");
  useGame.getState().qteShown(s.qteSeq); // remounted prompt
  mock.timers.tick(399);
  assert.equal(useGame.getState().phase, "qte", "only the ~400ms remainder is left");
  mock.timers.tick(10);
  assert.notEqual(useGame.getState().phase, "qte", "window expires on the remainder, not a fresh 1400ms");
  assert.ok(useGame.getState().log.some((l) => l.includes("chain breaks")));
  mock.timers.tick(3000);
  Math.random = realRandom;
});

test("scene Driver freezes the sim clock while paused", () => {
  const scene = readFileSync(G("scene.tsx"), "utf8");
  assert.match(scene, /if \(useGame\.getState\(\)\.phase !== "pause" && !useGame\.getState\(\)\.contextLost\) \{\s+sim\.clock = advanceClock/);
  const store = readFileSync(G("store.ts"), "utf8");
  assert.match(store, /function clearWallTimers\(\)/);
  assert.match(store, /if \(back === "enemy"\) resumeHeldTurn\(\)/);
  assert.doesNotMatch(store, /holdDone \? holdDone\(\) : runEnemy/);
});

test("service worker: per-build shell, network-first manifest, range audio", async () => {
  const sw = readFileSync(path.join(ROOT, "public/sw.js"), "utf8");
  const vite = readFileSync(path.join(ROOT, "vite.config.ts"), "utf8");
  assert.match(sw, /var BUILD = "__RI_BUILD__"/);
  assert.match(sw, /"ri-shell-" \+ BUILD/);
  assert.match(vite, /swBuildVersionPlugin/);
  assert.match(vite, /replaceAll\("__RI_BUILD__", version\)/);
  assert.match(vite, /createHash\("sha256"\)/);

  const handlers = {};
  const stores = new Map();
  let online = true;
  const bodies = {
    "/": '<script src="/assets/index-AAA.js"></script><link href="/assets/styles-BBB.css">',
    "/assets/index-AAA.js": 'import("./assets/routes-CCC.js")',
    "/assets/styles-BBB.css": "body{}",
    "/assets/routes-CCC.js": "export {}",
    "/__grok/manifest.webmanifest": '{"name":"new"}',
  };
  const fetchStub = async (input) => {
    if (!online) throw new Error("offline");
    const url = typeof input === "string" ? input : input.url;
    const p = url.startsWith("http") ? new URL(url).pathname : url.split("?")[0];
    return new Response(bodies[p] ?? "ok", { status: 200 });
  };
  const cacheFor = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    return {
      add: async (url) => map.set(url, await fetchStub(url)),
      put: async (req, res) => map.set(typeof req === "string" ? req : req.url, res),
      match: async (req) => map.get(typeof req === "string" ? req : req.url),
    };
  };
  const self = {
    location: { origin: "https://rich.example" },
    addEventListener: (type, fn) => (handlers[type] = fn),
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const caches = {
    open: async (name) => cacheFor(name),
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
    match: async (req) => {
      const key = typeof req === "string" ? req : req.url;
      for (const map of stores.values()) if (map.has(key)) return map.get(key);
      // pathname keys for same-origin precache entries
      try {
        const p = new URL(key).pathname;
        for (const map of stores.values()) if (map.has(p)) return map.get(p);
      } catch {
        // not a URL key; no pathname fallback
      }
      return undefined;
    },
  };
  vm.runInNewContext(sw, { self, caches, fetch: fetchStub, URL, Response, console });

  let installed;
  handlers.install({ waitUntil: (p) => (installed = p) });
  await installed;
  const shell = stores.get("ri-shell-__RI_BUILD__");
  assert.ok(shell, "versioned shell cache");
  for (const url of ["/", "/assets/index-AAA.js", "/assets/styles-BBB.css", "/assets/routes-CCC.js"]) {
    assert.ok(shell.has(url), `precached ${url}`);
  }

  stores.set("ri-shell-v1", new Map());
  stores.set("ri-shell-oldbuild", new Map());
  stores.set("ri-runtime-v1", new Map());
  let activated;
  handlers.activate({ waitUntil: (p) => (activated = p) });
  await activated;
  assert.ok(!stores.has("ri-shell-v1"), "fixed-name shell pruned");
  assert.ok(!stores.has("ri-shell-oldbuild"), "old build shell pruned");
  assert.ok(stores.has("ri-runtime-v1"), "runtime models/audio cache survives");
  assert.ok(stores.has("ri-shell-__RI_BUILD__"), "current shell kept");

  // Manifest is network-first: a stale cached copy must not win online.
  await cacheFor("ri-shell-__RI_BUILD__").put(
    "https://rich.example/__grok/manifest.webmanifest",
    new Response('{"name":"stale"}'),
  );
  const manifestReq = {
    method: "GET",
    mode: "cors",
    url: "https://rich.example/__grok/manifest.webmanifest",
    headers: new Headers(),
  };
  let responded;
  handlers.fetch({ request: manifestReq, respondWith: (p) => (responded = p) });
  assert.equal(await (await responded).text(), '{"name":"new"}', "manifest network-first");
  online = false;
  handlers.fetch({ request: manifestReq, respondWith: (p) => (responded = p) });
  assert.equal(await (await responded).text(), '{"name":"new"}', "manifest falls back to cache offline");
  online = true;

  // Audio range requests are served 206 from the cached full file.
  const audioUrl = "https://pub-f6609787affe4c598971d5246cd95af5.r2.dev/audio/bgm/theme.mp3";
  await cacheFor("ri-runtime-v1").put(
    audioUrl,
    new Response("0123456789", { headers: { "Content-Type": "audio/mpeg" } }),
  );
  handlers.fetch({
    request: { method: "GET", mode: "cors", url: audioUrl, headers: new Headers({ range: "bytes=3-6" }) },
    respondWith: (p) => (responded = p),
  });
  const res = await responded;
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("content-range"), "bytes 3-6/10");
  assert.equal(await res.text(), "3456");
});
