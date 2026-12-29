// Rich Integrity Dec 28 fifth-playtest fixes:
// pause potion heals the live fighters with a truthful toast (no waste at
// full vigor), pause display + battle save use live health (flee/save-scum
// closed), start()/toTitle() full reset, Again keeps the dose, Title Start
// confirms before replacing the autosave, SW ?v= exact match + pruning.
// Run: node --experimental-strip-types --test tests/ri/ri-dec28-fifth.test.mjs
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
const { sim } = await import(G("sim.ts"));
const { CRITICAL_ASSETS } = await import(G("assetGate.ts"));
const saves = await import(G("saves.ts"));
mock.timers.enable({ apis: ["setTimeout", "Date"], now: 6_000_000 });
Math.random = () => 0.5; // deterministic strikes/flee in this file

function reset() {
  LS.clear();
  useGame.setState({ phase: "title", saveMenu: null, saveConfirm: null, regroupHold: null, spellOpen: false, autoPaused: false });
  const st = useGame.getState();
  for (const id of CRITICAL_ASSETS) st.reportCriticalLoaded(id, st.assetsRetry);
  assert.equal(useGame.getState().assetsReady, true);
}

function stageBattle() {
  reset();
  useGame.getState().start("trial");
  mock.timers.tick(2000);
  sim.x = 4.4; sim.z = -2; sim.safeUntil = 0;
  useGame.setState({ phase: "explore", talk: [] });
  assert.equal(tryEncounter(), true);
  mock.timers.tick(100);
  const s = useGame.getState();
  assert.ok(s.fighters.some((f) => f.side === "party"));
  return s;
}

function hurtFighters() {
  const s = useGame.getState();
  useGame.setState({
    fighters: s.fighters.map((f) =>
      f.id === "warden" ? { ...f, vigor: 10 } : f.id === "pusher" ? { ...f, vigor: f.vigorMax - 5 } : f,
    ),
  });
}

test("pause potion heals the live fighter, truthful toast, party synced", () => {
  stageBattle();
  hurtFighters();
  const stale = useGame.getState().party.warden.vigor;
  useGame.setState({ phase: "pause", pausedFrom: "choose" });
  const potions = useGame.getState().items.potion;
  useGame.getState().usePotion();
  const s = useGame.getState();
  const warden = s.fighters.find((f) => f.id === "warden");
  const actual = Math.min(warden.vigorMax, 10 + Math.round(warden.vigorMax * 0.35)) - 10;
  assert.equal(warden.vigor, 10 + actual, "fighter healed, not the stale party copy");
  assert.equal(s.party.warden.vigor, warden.vigor, "s.party synced for pause display/save");
  assert.notEqual(s.party.warden.vigor, stale);
  assert.equal(s.items.potion, potions - 1);
  assert.equal(s.toast, `Warden drinks. +${actual}.`, "toast claims only what landed");
});

test("pause potion at full vigor is not wasted; near-full claims the clamp", () => {
  stageBattle();
  useGame.setState({ phase: "pause", pausedFrom: "choose" });
  const potions = useGame.getState().items.potion;
  useGame.getState().usePotion();
  let s = useGame.getState();
  assert.equal(s.items.potion, potions, "no potion spent at full vigor");
  assert.match(s.toast, /full vigor/);
  // Everyone near full: heal clamps to the missing 5, toast says +5.
  hurtFighters();
  useGame.setState({
    fighters: useGame.getState().fighters.map((f) =>
      f.side === "party" ? { ...f, vigor: f.vigorMax - 5 } : f,
    ),
  });
  useGame.getState().usePotion();
  s = useGame.getState();
  assert.equal(s.items.potion, potions - 1);
  assert.match(s.toast, /\+5\.$/, `truthful clamp, got: ${s.toast}`);
});

test("battle save writes live health (no save-scum full heal)", () => {
  stageBattle();
  hurtFighters();
  useGame.setState({ phase: "pause", pausedFrom: "choose" });
  useGame.getState().manualSave(0);
  const slot = saves.readAt(0);
  assert.ok(slot, "slot written");
  assert.equal(slot.party.warden.vigor, 10, "saved warden is the hurt fighter, not pre-battle");
  // Loading it cannot restore pre-battle health either.
  useGame.getState().loadFrom(0);
  assert.equal(useGame.getState().party.warden.vigor, 10);
  assert.equal(useGame.getState().phase, "explore");
});

test("pause potion then flee keeps the heal (copyBack no longer overwrites)", () => {
  stageBattle();
  hurtFighters();
  useGame.setState({ phase: "pause", pausedFrom: "choose" });
  useGame.getState().usePotion();
  const healed = useGame.getState().fighters.find((f) => f.id === "warden").vigor;
  assert.ok(healed > 10);
  useGame.getState().togglePause(); // back to choose
  useGame.setState({ phase: "choose", queue: ["warden", ...useGame.getState().queue.filter((id) => id !== "warden")] });
  useGame.getState().flee(); // Math.random 0.5; chance may fail — force success path check either way
  const s = useGame.getState();
  if (s.phase === "explore") {
    assert.equal(s.party.warden.vigor, healed, "flee keeps live (healed) health");
    assert.equal(s.shield, 0);
    assert.equal(s.summoned, false);
  } else {
    assert.equal(s.fighters.find((f) => f.id === "warden").vigor, healed);
  }
});

test("explore potion: most-hurt by fraction, actual amount, no waste", () => {
  reset();
  useGame.getState().start("trial");
  mock.timers.tick(2000);
  useGame.setState({ phase: "explore", talk: [] });
  const potions = useGame.getState().items.potion;
  useGame.getState().usePotion();
  assert.equal(useGame.getState().items.potion, potions, "full party: not wasted");
  const party = { ...useGame.getState().party };
  party.trippy = { ...party.trippy, vigor: party.trippy.vigor - 3 };
  useGame.setState({ party });
  useGame.getState().usePotion();
  const s = useGame.getState();
  assert.equal(s.items.potion, potions - 1);
  assert.match(s.toast, /Trippy drinks\. \+3\.$/);
});

test("start() and toTitle() reset lord/shield/end-state (no Title->Start leak)", () => {
  reset();
  useGame.getState().start("full");
  mock.timers.tick(2000);
  useGame.setState({
    phase: "success",
    shield: 77,
    shieldTurns: 2,
    lordTurns: 9,
    summoned: true,
    escalated: true,
    victory: { xp: 1, items: [], levels: [], foes: "x" },
    field: { id: "fish", step: 1, steps: 3, digit: 2 },
    failReason: "timer",
    encounterId: "c-lord",
    targetId: "lord-1",
    chain: 4,
  });
  useGame.getState().toTitle();
  let s = useGame.getState();
  assert.equal(s.phase, "title");
  assert.equal(s.shield, 0);
  assert.equal(s.summoned, false);
  assert.equal(s.escalated, false);
  assert.equal(s.victory, null);
  assert.equal(s.field, null);
  // Leak the state again and go straight through start (Again path).
  useGame.setState({ shield: 55, shieldTurns: 3, lordTurns: 7, summoned: true, escalated: true, phase: "success" });
  useGame.getState().start(useGame.getState().dose);
  s = useGame.getState();
  assert.equal(s.phase, "explore");
  assert.equal(s.dose, "full", "dose preserved when caller passes it");
  assert.equal(s.shield, 0);
  assert.equal(s.shieldTurns, 0);
  assert.equal(s.lordTurns, 0);
  assert.equal(s.summoned, false);
  assert.equal(s.escalated, false);
  assert.equal(s.victory, null);
  assert.equal(s.field, null);
  assert.equal(s.encounterId, null);
  assert.equal(s.targetId, null);
  assert.equal(s.chain, 0);
  assert.equal(s.pausedFrom, "explore");
  assert.equal(s.autoPaused, false);
  mock.timers.tick(2000);
});

test("ui: Again keeps dose, Title Start confirms, PauseMenu live + toast", () => {
  const ui = readFileSync(G("ui.tsx"), "utf8");
  assert.match(ui, /again\(dose\)/, "Again restarts the same dose, not always trial");
  assert.doesNotMatch(ui, /again\("trial"\)/);
  assert.match(ui, /data-start-confirm/);
  assert.match(ui, /requestStart\("trial"\)/);
  assert.match(ui, /requestStart\("full"\)/);
  assert.match(ui, /if \(hasSave\) setConfirmDose\(dose\)/);
  const pauseMenu = ui.slice(ui.indexOf("function PauseMenu()"), ui.indexOf("// Save / Load"));
  assert.match(pauseMenu, /fighters\.find/, "pause display reads live fighters");
  assert.match(pauseMenu, /role="status"/, "potion toast visible in pause menu");
});

test("service worker: ?v= exact range match, stale generations pruned", async () => {
  const sw = readFileSync(path.join(ROOT, "public/sw.js"), "utf8");
  assert.doesNotMatch(sw, /cache\.match\(request\.url, \{ ignoreSearch: true \}\)/);
  assert.match(sw, /pruneStaleVersions/);
  assert.match(sw, /pruneRuntimeGenerations/);

  const handlers = {};
  const stores = new Map();
  const bodies = new Map();
  const fetchStub = async (input) => {
    const url = typeof input === "string" ? input : input.url;
    return new Response(bodies.get(url) ?? "ok", { status: 200, headers: { "Content-Type": "audio/mpeg" } });
  };
  const cacheFor = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    return {
      add: async (url) => map.set(url, await fetchStub(url)),
      put: async (req, res) => map.set(typeof req === "string" ? req : req.url, res),
      match: async (req) => map.get(typeof req === "string" ? req : req.url),
      keys: async () => [...map.keys()].map((url) => ({ url })),
      delete: async (req) => map.delete(typeof req === "string" ? req : req.url),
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
      return undefined;
    },
  };
  vm.runInNewContext(sw, { self, caches, fetch: fetchStub, URL, Response, console });

  const base = "https://pub-f6609787affe4c598971d5246cd95af5.r2.dev/audio/bgm/theme.mp3";
  const runtime = cacheFor("ri-runtime-v1");
  await runtime.put(`${base}?v=1`, new Response("OLDOLDOLD0", { headers: { "Content-Type": "audio/mpeg" } }));
  await runtime.put(`${base}?v=2`, new Response("NEWNEWNEW1", { headers: { "Content-Type": "audio/mpeg" } }));
  const other = "https://pub-f6609787affe4c598971d5246cd95af5.r2.dev/models/pusher.glb?v=24";
  await runtime.put(other, new Response("glb"));

  // Activation prunes the older generation, keeps the newest + others.
  let activated;
  handlers.activate({ waitUntil: (p) => (activated = p) });
  await activated;
  let keys = [...stores.get("ri-runtime-v1").keys()];
  assert.ok(!keys.includes(`${base}?v=1`), "stale ?v=1 pruned on activate");
  assert.ok(keys.includes(`${base}?v=2`), "newest ?v=2 kept");
  assert.ok(keys.includes(other), "unrelated asset kept");

  // Range request for ?v=3 must not be answered from ?v=2 (ignoreSearch bug).
  bodies.set(`${base}?v=3`, "THIRDTHIRD");
  let responded;
  handlers.fetch({
    request: { method: "GET", mode: "cors", url: `${base}?v=3`, headers: new Headers({ range: "bytes=0-4" }) },
    respondWith: (p) => (responded = p),
  });
  const res = await responded;
  assert.equal(res.status, 206);
  assert.equal(await res.text(), "THIRD", "range served from the requested version");
  // Writing ?v=3 prunes ?v=2.
  await new Promise((r) => setImmediate(r));
  keys = [...stores.get("ri-runtime-v1").keys()];
  assert.ok(keys.includes(`${base}?v=3`));
  assert.ok(!keys.includes(`${base}?v=2`), "older generation pruned on write");
});
