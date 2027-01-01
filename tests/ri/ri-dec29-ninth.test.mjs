// Rich Integrity Dec 29 ninth-round: victory self-focus no longer holds
// the card forever + focus falls back to Menu, nested confirms inert the
// background and refocus on cancel, Talk announces once, antidote works
// in explore off party-carried poison.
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
const { useGame } = await import(G("store.ts"));
const { CRITICAL_ASSETS } = await import(G("assetGate.ts"));
mock.timers.enable({ apis: ["setTimeout", "Date"], now: 9_500_000 });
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
test("antidote in explore clears party-carried poison, most-poisoned living first", () => {
  stageExplore();
  const s = useGame.getState();
  useGame.setState({
    items: { potion: 1, antidote: 1 },
    party: {
      ...s.party,
      warden: { ...s.party.warden, vigor: 0, poison: 9 },
      pusher: { ...s.party.pusher, poison: 2 },
      trippy: { ...s.party.trippy, poison: 0 },
    },
  });
  useGame.getState().useAntidote();
  const now = useGame.getState();
  assert.equal(now.party.pusher.poison ?? 0, 0);
  assert.equal(now.party.warden.poison, 9, "dead hero untouched");
  assert.equal(now.items.antidote, 0);
  assert.match(now.toast ?? "", /Poison cleared/);
});
test("antidote in explore with no poison is not wasted and says so", () => {
  stageExplore();
  useGame.setState({ items: { potion: 1, antidote: 2 } });
  useGame.getState().useAntidote();
  const now = useGame.getState();
  assert.equal(now.items.antidote, 2);
  assert.match(now.toast ?? "", /No poison/);
});
test("victory: pointer hold only, focus fallback to Menu, explore antidote button", () => {
  assert.doesNotMatch(ui, /onFocus=\{\(\) => setHeld\(true\)\}/);
  assert.match(ui, /onPointerEnter=\{\(\) => setHeld\(true\)\}/);
  assert.match(ui, /querySelector<HTMLElement>\("\[data-menu\]"\)/);
  assert.match(ui, /data-antidote-explore/);
  assert.match(ui, /Poisoned/);
});
test("nested confirms: background inert/disabled, cancel refocuses", () => {
  assert.match(ui, /inert=\{saveOpen\}/, "Halted inert under Save/Load");
  assert.match(ui, /inert=\{confirm !== null\}/, "Save/Load body inert under overwrite confirm");
  assert.match(ui, /closest\("\[data-overwrite-confirm\]"\)\) cancel\(\)/, "click outside confirm cancels");
  assert.match(ui, /querySelector<HTMLElement>\("\[data-save-slot\]"\)/, "cancel refocuses Save button");
  assert.match(ui, /disabled=\{!assetsReady \|\| !!confirmDose \|\| contextLost\}/, "title buttons disabled under start confirm");
  assert.match(ui, /data-start-dose=/);
  assert.match(ui, /closeConfirm/);
});
test("talk announces once: no live region inside the labelled button", () => {
  const talk = ui.slice(ui.indexOf("function Talk()"), ui.indexOf("function Battle()"));
  assert.doesNotMatch(talk, /aria-live/);
  assert.match(talk, /aria-label=\{`Continue dialogue\./);
});
