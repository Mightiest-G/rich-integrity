// Rich Integrity Dec 29 twelfth round: focus BODY after Save/Resume and
// hidden (inert) Halted/Title, first-load gating stall recovery,
// Recenter aria-pressed (momentary action: none), Continue focus.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const G = (f) => path.join(ROOT, "src/game", f);
const ui = readFileSync(G("ui.tsx"), "utf8");
const scene = readFileSync(G("scene.tsx"), "utf8");
class MemStorage { constructor(){this.m=new Map();} getItem(k){return this.m.has(k)?this.m.get(k):null;} setItem(k,v){this.m.set(k,String(v));} removeItem(k){this.m.delete(k);} clear(){this.m.clear();} }
const LS = new MemStorage();
Object.defineProperty(globalThis, "localStorage", { value: LS, configurable: true, writable: true });
if (typeof globalThis.window === "undefined") globalThis.window = globalThis;
if (typeof globalThis.requestAnimationFrame === "undefined") globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 16);
const { useGame } = await import(G("store.ts"));
const { CRITICAL_ASSETS } = await import(G("assetGate.ts"));
mock.timers.enable({ apis: ["setTimeout", "Date"], now: 9_700_000 });
Math.random = () => 0.5;

test("useModal restore: explicit target, inert/disabled/hidden rejected, landmark fallback", () => {
  assert.match(ui, /function useModal<T extends HTMLElement>\(restoreSelector\?: string\)/);
  assert.match(ui, /!n\.closest\("\[inert\]"\)/);
  assert.match(ui, /restoreSelector \? document\.querySelector<HTMLElement>\(restoreSelector\) : null/);
  for (const sel of ["[data-menu]", "[data-halt]", "[data-qte-answer]", "[data-continue]:not([disabled])"]) {
    assert.ok(ui.includes(`document.querySelector<HTMLElement>("${sel}")`), sel);
  }
  assert.match(ui, /const target = candidates\.find\(usable\);/);
});

test("Save/Resume/Title focus targets are wired", () => {
  assert.match(ui, /useModal<HTMLDivElement>\("\[data-menu\], \[data-halt\]"\)/); // PauseMenu Resume
  assert.match(ui, /data-pause-save/);
  assert.match(ui, /useModal<HTMLDivElement>\(canSave \? "\[data-pause-save\]" : "\[data-continue\]"\)/); // SaveLoad Back
  assert.match(ui, /data-continue aria-describedby=\{[^}]+\} disabled=\{!assetsReady/);
});

test("Continue focus: gate opening lands on Continue with a save, else Start, only from body", () => {
  assert.match(ui, /if \(!assetsReady \|\| confirmDose\) return;/);
  assert.match(ui, /document\.activeElement !== document\.body\) return;/);
  assert.match(ui, /hasSave \? "\[data-continue\]:not\(\[disabled\]\)" : '\[data-start-dose="trial"\]:not\(\[disabled\]\)'/);
});

test("Recenter is a momentary action: no aria-pressed, R shortcut named in explore", () => {
  const recenterButtons = ui.match(/aria-label="Recenter camera"[^>]*>/g) ?? [];
  assert.equal(recenterButtons.length, 2);
  for (const b of recenterButtons) assert.doesNotMatch(b, /aria-pressed/);
  assert.match(ui, /aria-label="Recenter camera"\s+aria-keyshortcuts="r"/);
});

test("first-load gating: critical GLB stall surfaces Retry/stand-ins; no decoder stall path", () => {
  // Dec 30 better route: bundled decoder, so no decoder stall banner/hold
  assert.doesNotMatch(scene, /model decoder stalled/);
  assert.doesNotMatch(scene, /reportCriticalFailed\("decoder"/);
  assert.match(scene, /download stalled/);
  assert.match(scene, /reportCriticalFailed\(a\.id, generation\)/);
  assert.match(scene, /30_000/);
});

test("stalled-then-late load re-opens gate and clears the failure banner", () => {
  LS.clear();
  useGame.setState({ phase: "title", saveMenu: null, assetsError: null });
  const st = useGame.getState();
  st.retryAssets();
  const gen = useGame.getState().assetsRetry;
  // watchdog marks everything failed: gate stays closed, Start held
  for (const id of CRITICAL_ASSETS) useGame.getState().reportCriticalFailed(id, gen);
  useGame.getState().setAssetsError("(download stalled)");
  assert.equal(useGame.getState().assetsReady, false);
  // downloads land late: gate opens, banner clears
  for (const id of CRITICAL_ASSETS) useGame.getState().reportCriticalLoaded(id, gen);
  assert.equal(useGame.getState().assetsReady, true);
  assert.equal(useGame.getState().assetsError, null);
});
