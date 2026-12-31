// Rich Integrity Dec 29 eleventh round: pre-downed revive toast truthful,
// SW fail-closed precache (no partial shell claim), Recenter 27px target +
// pointercapture guards, offline copy, Clock hours/label.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const G = (f) => path.join(ROOT, "src/game", f);
const ui = readFileSync(G("ui.tsx"), "utf8");
const sw = readFileSync(path.join(ROOT, "public/sw.js"), "utf8");
class MemStorage { constructor(){this.m=new Map();} getItem(k){return this.m.has(k)?this.m.get(k):null;} setItem(k,v){this.m.set(k,String(v));} removeItem(k){this.m.delete(k);} clear(){this.m.clear();} }
const LS = new MemStorage();
Object.defineProperty(globalThis, "localStorage", { value: LS, configurable: true, writable: true });
if (typeof globalThis.window === "undefined") globalThis.window = globalThis;
if (typeof globalThis.requestAnimationFrame === "undefined") globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 16);
const { useGame, formatTime } = await import(G("store.ts"));
const { CRITICAL_ASSETS } = await import(G("assetGate.ts"));
mock.timers.enable({ apis: ["setTimeout", "Date"], now: 9_600_000 });
Math.random = () => 0.5;
function stageExplore() {
  LS.clear();
  useGame.setState({ phase: "title", saveMenu: null, saveConfirm: null, regroupHold: null, spellOpen: false, autoPaused: false });
  const st = useGame.getState();
  for (const id of CRITICAL_ASSETS) st.reportCriticalLoaded(id, st.assetsRetry);
  useGame.getState().start("trial");
  mock.timers.tick(2000);
  useGame.setState({ phase: "explore", talk: [], fighters: [] });
}

test("pre-downed revive toast says back up, not drinks (explore)", () => {
  stageExplore();
  const s = useGame.getState();
  // Only the downed hero needs it: living are full, so revive by elimination.
  useGame.setState({ items: { potion: 1, antidote: 0 }, party: { ...s.party, warden: { ...s.party.warden, vigor: 0 } } });
  useGame.getState().usePotion();
  const now = useGame.getState();
  assert.ok(now.party.warden.vigor > 0, "revived");
  assert.match(now.toast ?? "", /^Warden is back up\. \+\d+ vigor\.$/);
  assert.doesNotMatch(now.toast ?? "", /drinks/);
});

test("living heal toast still says drinks", () => {
  stageExplore();
  const s = useGame.getState();
  useGame.setState({ items: { potion: 1, antidote: 0 }, party: { ...s.party, warden: { ...s.party.warden, vigor: 10 } } });
  useGame.getState().usePotion();
  assert.match(useGame.getState().toast ?? "", /^Warden drinks\. \+\d+\.$/);
});

test("Clock: five hours is 5:00:00, junk clamps, timer labelled", () => {
  assert.equal(formatTime(5 * 3600 * 1000), "5:00:00");
  assert.equal(formatTime(20 * 60 * 1000), "20:00");
  assert.equal(formatTime(61_000), "1:01");
  assert.equal(formatTime(0), "0:00");
  assert.equal(formatTime(-5000), "0:00");
  assert.equal(formatTime(NaN), "0:00");
  assert.match(ui, /role="timer" aria-label=\{`Watch time left \$\{formatTime\(remaining\)\}`\}/);
});

test("offline copy makes no saved-shell claim", () => {
  assert.match(ui, /You're offline\. Anything already downloaded may still work; reconnect to load the rest\./);
  assert.doesNotMatch(ui, /saved game shell is running/);
});

test("Recenter target is a true 44px on title; capture guarded", () => {
  assert.doesNotMatch(ui, /grid size-9 place-items-center rounded-full bg-ink\/80/);
  assert.match(ui, /grid size-11 min-h-11 min-w-11 shrink-0 place-items-center rounded-full bg-ink\/80/);
  // Round 13: no scale shrink on the title stick, so size-11 is 44px.
  assert.doesNotMatch(ui, /scale-\[1\.333\]/);
  assert.equal((ui.match(/try \{ .*setPointerCapture\(e\.pointerId\); \} catch/g) || []).length, 2);
  assert.equal((ui.match(/onLostPointerCapture=/g) || []).length, 2);
});

test("SW precache fail-closed: flaky bundle fails install, partial shell deleted, no skipWaiting", async () => {
  const handlers = {};
  const stores = new Map([["ri-shell-oldbuild", new Map([["/", "old"]])]]);
  const cacheFor = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    return {
      add: async (url) => { if (String(url).includes("index-")) throw new Error("flaky"); map.set(String(url), { url: String(url) }); },
      put: async (req, res) => map.set(typeof req === "string" ? req : req.url, res),
      match: async (req) => map.get(typeof req === "string" ? req : req.url),
    };
  };
  let skipped = false;
  const self = {
    location: { origin: "https://rich.example" },
    addEventListener: (type, fn) => (handlers[type] = fn),
    skipWaiting: async () => { skipped = true; },
    clients: { claim: async () => {} },
  };
  const caches = {
    open: async (name) => cacheFor(name),
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
    match: async () => undefined,
  };
  // Round 17: precache fetches (time-bounded) instead of cache.add, so
  // the flaky bundle fails at fetch time, still fail-closed.
  const fetchStub = async (url) => {
    if (String(url).includes("index-")) throw new Error("flaky");
    return new Response('<script src="/assets/index-AAA.js"></script>', { status: 200 });
  };
  vm.runInNewContext(sw, { self, caches, fetch: fetchStub, URL, Response, console });
  let installed;
  handlers.install({ waitUntil: (p) => (installed = p) });
  await assert.rejects(installed, /flaky/);
  assert.equal(skipped, false, "partial shell never activates");
  assert.ok(!stores.has("ri-shell-__RI_BUILD__"), "partial shell cache deleted");
  assert.ok(stores.has("ri-shell-oldbuild"), "previous shell untouched");
});

test("SW precache fail-closed: document without bundle fails install", async () => {
  const handlers = {};
  const stores = new Map();
  const cacheFor = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    return {
      add: async (url) => map.set(String(url), { url: String(url) }),
      put: async (req, res) => map.set(typeof req === "string" ? req : req.url, res),
      match: async (req) => map.get(typeof req === "string" ? req : req.url),
    };
  };
  const self = {
    location: { origin: "https://rich.example" },
    addEventListener: (type, fn) => (handlers[type] = fn),
    skipWaiting: async () => { throw new Error("must not skipWaiting"); },
    clients: { claim: async () => {} },
  };
  const caches = { open: async (n) => cacheFor(n), keys: async () => [...stores.keys()], delete: async (n) => stores.delete(n), match: async () => undefined };
  vm.runInNewContext(sw, { self, caches, fetch: async () => new Response("<html>no bundle</html>", { status: 200 }), URL, Response, console });
  let installed;
  handlers.install({ waitUntil: (p) => (installed = p) });
  await assert.rejects(installed, /no hashed bundle/);
  assert.ok(!stores.has("ri-shell-__RI_BUILD__"));
});
