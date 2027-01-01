// Rich Integrity Dec 29 eighth-round: antidote never wasted on the dead,
// pickTarget enemy/choose-only, victory focus restore + hold, Talk
// refocus on new conversation, modal click-outside + nested trap, title
// overflow-safe centering/fluid heading.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const G = (f) => path.join(ROOT, "src/game", f);
const ui = readFileSync(G("ui.tsx"), "utf8");
class MemStorage { constructor(){this.m=new Map();} getItem(k){return this.m.has(k)?this.m.get(k):null;} setItem(k,v){this.m.set(k,String(v));} removeItem(k){this.m.delete(k);} clear(){this.m.clear();} }
const LS = new MemStorage();
Object.defineProperty(globalThis, "localStorage", { value: LS, configurable: true, writable: true });
if (typeof globalThis.window === "undefined") globalThis.window = globalThis;
if (typeof globalThis.requestAnimationFrame === "undefined") globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 16);
const { useGame, tryEncounter } = await import(G("store.ts"));
const { sim } = await import(G("sim.ts"));
const { CRITICAL_ASSETS } = await import(G("assetGate.ts"));
mock.timers.enable({ apis: ["setTimeout", "Date"], now: 9_000_000 });
Math.random = () => 0.5;
function stageBattle() {
  LS.clear();
  useGame.setState({ phase: "title", saveMenu: null, saveConfirm: null, regroupHold: null, spellOpen: false, autoPaused: false });
  const st = useGame.getState();
  for (const id of CRITICAL_ASSETS) st.reportCriticalLoaded(id, st.assetsRetry);
  useGame.getState().start("trial");
  mock.timers.tick(2000);
  sim.x = 4.4; sim.z = -2; sim.safeUntil = 0;
  useGame.setState({ phase: "explore", talk: [] });
  assert.equal(tryEncounter(), true);
  mock.timers.tick(100);
}
test("antidote: most-poisoned dead hero does not eat it; living poisoned clears", () => {
  stageBattle();
  const s = useGame.getState();
  useGame.setState({ phase: "pause", pausedFrom: "choose", items: { potion: 1, antidote: 1 },
    fighters: s.fighters.map((f) =>
      f.id === "warden" ? { ...f, vigor: 0, poison: 9 } :
      f.id === "pusher" ? { ...f, poison: 2 } : f) });
  useGame.getState().useAntidote();
  const now = useGame.getState();
  assert.equal(now.fighters.find((f) => f.id === "pusher").poison, 0);
  assert.equal(now.fighters.find((f) => f.id === "warden").poison, 9, "dead hero untouched");
  assert.equal(now.items.antidote, 0);
  assert.match(now.toast ?? "", /Poison cleared/);
});
test("antidote: only the dead are poisoned -> not wasted", () => {
  stageBattle();
  const s = useGame.getState();
  useGame.setState({ phase: "pause", pausedFrom: "choose", items: { potion: 1, antidote: 1 },
    fighters: s.fighters.map((f) => f.id === "warden" ? { ...f, vigor: 0, poison: 5 } : { ...f, poison: 0 }) });
  useGame.getState().useAntidote();
  const now = useGame.getState();
  assert.equal(now.items.antidote, 1);
  assert.match(now.toast ?? "", /No poison/);
});
test("pickTarget: ally and wrong phase rejected, live foe on choose accepted", () => {
  stageBattle();
  const s = useGame.getState();
  const foe = s.fighters.find((f) => f.side === "enemy" && f.vigor > 0);
  useGame.setState({ phase: "choose", targetId: null });
  useGame.getState().pickTarget("warden");
  assert.equal(useGame.getState().targetId, null, "ally not targetable");
  useGame.setState({ phase: "enemy" });
  useGame.getState().pickTarget(foe.id);
  assert.equal(useGame.getState().targetId, null, "no retarget on enemy turn");
  useGame.setState({ phase: "choose" });
  useGame.getState().pickTarget(foe.id);
  assert.equal(useGame.getState().targetId, foe.id);
});
test("victory focus restore + hold, Talk refocus, modal outside/nested, title overflow", () => {
  assert.match(ui, /max-w-\[calc\(100vw-2rem\)\]/);
  assert.match(ui, /onPointerEnter=\{\(\) => setHeld\(true\)\}/); // round 9: focus hold removed (self-focus held forever)
  assert.match(ui, /\}, \[talk, index, contextLost\]\);/);
  assert.match(ui, /data-modal-nested/);
  assert.match(ui, /e\.target === e\.currentTarget\) resume\(\)/);
  assert.match(ui, /if \(confirm !== null\) cancel\(\); else back\(\);/);
  assert.match(ui, /text-\[clamp\(2\.25rem,11vw,3rem\)\]/);
  assert.match(ui, /m-auto w-full min-w-0/);
  assert.doesNotMatch(ui, /justify-end overflow-y-auto/);
});
