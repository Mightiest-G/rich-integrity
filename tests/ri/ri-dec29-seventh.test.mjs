// Rich Integrity Dec 29 seventh-round fixes: move-stick pointercancel +
// reactive nub + Move label, modal overlays (dialog/aria-modal/focus trap),
// title touch scroll, dead target guard, QTE rAF fallback, victory focus,
// GameOver live region, Talk focus/aria, antidote button + feedback.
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
mock.timers.enable({ apis: ["setTimeout", "Date"], now: 8_000_000 });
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
test("move stick: pointercancel releases, nub is state-driven, Move label", () => {
  assert.match(ui, /data-move-stick/);
  assert.match(ui, /onPointerCancel=\{releaseStick\}/);
  assert.match(ui, /translate\(\$\{nub\.x \* 28\}px/);
  assert.match(ui, />Move<\/span>/);
});
test("overlays are modal dialogs with focus trap hook", () => {
  assert.match(ui, /function useModal/);
  assert.ok((ui.match(/aria-modal="true"/g) || []).length >= 5);
  assert.match(ui, /role="dialog" aria-modal="true" aria-label="Halted menu"/);
  assert.match(ui, /role="alertdialog" aria-modal="true" aria-label="Game over"/);
});
test("title touch: scrollable pan-y no-orbit container", () => {
  assert.match(ui, /data-no-orbit className="pointer-events-auto flex h-full touch-pan-y[^"]*overflow-y-auto/);
});
test("dead target cannot be picked (store guard + disabled button)", () => {
  stageBattle();
  const s = useGame.getState();
  const foe = s.fighters.find((f) => f.side === "enemy");
  useGame.setState({ fighters: s.fighters.map((f) => f.id === foe.id ? { ...f, vigor: 0 } : f), targetId: null });
  useGame.getState().pickTarget(foe.id);
  assert.notEqual(useGame.getState().targetId, foe.id);
  assert.match(ui, /f\.vigor <= 0 \? " · down"/);
});
test("QTE shown has a non-rAF fallback timer", () => {
  assert.match(ui, /setTimeout\(fireVisible, 300\)/); // round 25: fallback re-arms hidden
});
test("victory focuses, GameOver live region, Talk focuses", () => {
  assert.match(ui, /btnRef\.current\?\.focus\(\)/);
  assert.match(ui, /role="alert" className="sr-only">Game over\./);
  assert.match(ui, /Continue dialogue\./);
});
test("antidote: button present, pause use clears poison with feedback, no-poison says so", () => {
  assert.match(ui, /data-antidote/);
  stageBattle();
  const s = useGame.getState();
  useGame.setState({ phase: "pause", pausedFrom: "choose", items: { potion: 1, antidote: 2 },
    fighters: s.fighters.map((f) => f.id === "warden" ? { ...f, poison: 3 } : f) });
  useGame.getState().useAntidote();
  let now = useGame.getState();
  assert.equal(now.fighters.find((f) => f.id === "warden").poison, 0);
  assert.equal(now.items.antidote, 1);
  assert.match(now.toast ?? "", /Poison cleared/);
  useGame.getState().useAntidote();
  now = useGame.getState();
  assert.equal(now.items.antidote, 1, "no poison: antidote not wasted");
  assert.match(now.toast ?? "", /No poison/);
});
