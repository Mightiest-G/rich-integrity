// Rich Integrity Dec 29 tenth round: one-time spots persist (chest/bark/
// vial/spikes farm), timers/storage guards, toast/log SR, accidental
// revives, fishing cap, SFX stale, SW prune/updateViaCache, lows.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const G = (f) => path.join(ROOT, "src/game", f);
const ui = readFileSync(G("ui.tsx"), "utf8");
const storeSrc = readFileSync(G("store.ts"), "utf8");
const sw = readFileSync(path.join(ROOT, "public/sw.js"), "utf8");
class MemStorage { constructor(){this.m=new Map();} getItem(k){return this.m.has(k)?this.m.get(k):null;} setItem(k,v){this.m.set(k,String(v));} removeItem(k){this.m.delete(k);} clear(){this.m.clear();} }
const LS = new MemStorage();
Object.defineProperty(globalThis, "localStorage", { value: LS, configurable: true, writable: true });
if (typeof globalThis.window === "undefined") globalThis.window = globalThis;
if (typeof globalThis.requestAnimationFrame === "undefined") globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 16);
const { useGame, gainItem, ITEM_CAP } = await import(G("store.ts"));
const { parseSaveDetailed, writeSlot, ONE_TIME_SPOT_IDS } = await import(G("saves.ts"));
const { CRITICAL_ASSETS } = await import(G("assetGate.ts"));
mock.timers.enable({ apis: ["setTimeout", "Date"], now: 9_600_000 });
Math.random = () => 0.5;
function baseSave() {
  return { v:1, region:"castle", party:{warden:{level:5,xp:0,vigor:100,div:50},pusher:{level:5,xp:0,vigor:100,div:50},trippy:{level:5,xp:0,vigor:100,div:50}},
    items:{potion:1,antidote:1}, flags:{}, defeated:[], marks:[], remainingMs:600000, durationMs:1200000, dose:"trial", x:0, z:11, yaw:0, contrast:false };
}
function stageExplore() {
  LS.clear();
  useGame.setState({ phase: "title", saveMenu: null, saveConfirm: null, regroupHold: null, spellOpen: false, autoPaused: false });
  const st = useGame.getState();
  for (const id of CRITICAL_ASSETS) st.reportCriticalLoaded(id, st.assetsRetry);
  useGame.getState().start("trial");
  mock.timers.tick(2000);
  useGame.setState({ phase: "explore", talk: [], fighters: [] });
}
test("HIGH: chest/bark/vial/spikes survive save parse (no farm)", () => {
  assert.deepEqual([...ONE_TIME_SPOT_IDS].sort(), ["bark","chest-f","spikes","vial"]);
  const sv = baseSave(); sv.defeated = ["chest-f","bark","vial","spikes","f-imps","bogus"];
  const { save, issues } = parseSaveDetailed(JSON.stringify(sv));
  assert.deepEqual(save.defeated, ["chest-f","bark","vial","spikes","f-imps"]);
  assert.equal(issues.length, 1);
});
test("tamper: future savedAt, huge seq, non-number items, junk marks", () => {
  const sv = baseSave(); sv.savedAt = Date.now() + 10**12; sv.seq = 10**12;
  sv.items = { potion: "many", antidote: 2 }; sv.marks = ["ok mark", "<script>", "x".repeat(90)];
  const { save, issues } = parseSaveDetailed(JSON.stringify(sv));
  assert.equal(save.savedAt, undefined); assert.equal(save.seq, undefined);
  assert.equal(save.items.potion, 0); assert.deepEqual(save.marks, ["ok mark"]);
  assert.ok(issues.length >= 4);
});
test("storage guard: quota-throwing storage does not crash writeSlot", () => {
  const bad = { getItem: () => null, setItem: () => { throw new Error("quota"); }, removeItem: () => {} };
  assert.doesNotThrow(() => writeSlot(0, baseSave(), Date.now(), bad));
});
test("items cap 99 on gains", () => {
  assert.equal(ITEM_CAP, 99);
  assert.equal(gainItem({potion:99,antidote:0},"potion").potion, 99);
  assert.equal(gainItem({potion:98,antidote:0},"potion").potion, 99);
});
test("accidental revive: explore potion heals hurt living before dead", () => {
  stageExplore();
  const s = useGame.getState();
  useGame.setState({ items:{potion:1,antidote:0}, party:{...s.party,
    warden:{...s.party.warden, vigor:0}, pusher:{...s.party.pusher, vigor:10}, trippy:{...s.party.trippy}} });
  useGame.getState().usePotion();
  const now = useGame.getState();
  assert.equal(now.party.warden.vigor, 0, "dead not revived by accident");
  assert.ok(now.party.pusher.vigor > 10);
});
test("fishing farm cap: 3 rewarded catches then fished out", () => {
  stageExplore();
  useGame.setState({ marks:["Fish caught 1","Fish caught 2","Fish caught 3"], items:{potion:5,antidote:0},
    phase:"fieldqte", field:{id:"fish",step:2,steps:3,digit:2}, qteDigit:2 });
  useGame.getState().answerQte(2);
  const now = useGame.getState();
  assert.equal(now.items.potion, 5);
  assert.match(now.toast ?? "", /fished out/);
});
test("timers/kickoff/intro guards + cross-tab + storage guard in source", () => {
  assert.match(storeSrc, /now\.phase === "choose" && now\.encounterId === kickoffId/);
  assert.match(storeSrc, /useGame\.getState\(\)\.region !== next/);
  assert.match(storeSrc, /addEventListener\("storage"/);
  assert.match(storeSrc, /storage denied \(private mode\)/);
});
test("SR: toast status, log latest status, bars progressbar, target pressed, victory status", () => {
  assert.match(ui, /role="status" aria-live="polite" className="rounded-full bg-ink\/85/);
  assert.match(ui, /role=\{i === arr\.length - 1 \? "status" : undefined\}/);
  assert.match(ui, /role="progressbar" aria-label=\{`\$\{HEROES\[id\]\.short\} vigor`\}/);
  assert.match(ui, /aria-pressed=\{targetId === f\.id\}/);
  assert.match(ui, /TARGET · /);
  assert.match(ui, /<span role="status" className="block font-sans text-xs tracking-widest/);
});
test("lows: spell discount, charger keepGauge, sunder, digits 5-9, gameover toast clear", () => {
  assert.match(ui, /spellCost\(hero, level, sk\.cost\)/);
  assert.match(storeSrc, /keepGauge: true/);
  assert.match(storeSrc, /t\.sunder = Math\.max\(t\.sunder, 2\)/);
  const game = readFileSync(G("Game.tsx"), "utf8");
  assert.match(game, /Digit\|Numpad\)\(\[1-9\]\)/);
  assert.match(game, /digit >= 1 && digit <= 4/);
  assert.match(storeSrc, /phase: "gameover",\n\s+toast: null/);
});
test("SW prune cap + waitUntil, registration updateViaCache, SFX stale drop", () => {
  assert.match(sw, /RUNTIME_MAX_ENTRIES = 400/);
  assert.match(sw, /event\.waitUntil\(cachePut/);
  assert.match(readFileSync(G("serviceWorker.ts"),"utf8"), /updateViaCache: "none"/);
  assert.match(readFileSync(G("audio.ts"),"utf8"), /performance\.now\(\) - askedAt > 1200/);
});
