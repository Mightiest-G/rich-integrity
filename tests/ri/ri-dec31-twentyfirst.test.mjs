// Rich twenty-first round (Gabriel loop, three-part process):
// Issue: context-loss input/entry gates. First idea: inert the
// whole overlay. Better: gate at the store (every entry path —
// key, pad, pointer, button — funnels there) plus key/pad/orbit
// gates, keeping DOM exits (Halted/Save/Title/toggles/Reload)
// live. Third pass: disabled entry controls + truthful banner
// ("controls are held") + focus landmark to banner Reload, QTE
// banner no longer inert (prompt held, Reload is the exit),
// regroup hold cancelled on loss, intro talk deferred, and the
// round-20 audit find: taps latched while paused/lost replayed
// as movement on resume (consumeTaps only ran in explore).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (f) => readFileSync(path.join(ROOT, f), "utf8");
const ui = read("src/game/ui.tsx");
const store = read("src/game/store.ts");
const scene = read("src/game/scene.tsx");
const game = read("src/game/Game.tsx");
const controls = read("src/game/controls.ts");
const pad = read("src/game/pad.ts");

test("store: entry + gameplay actions gated, DOM exits kept", () => {
  assert.match(store, /if \(!get\(\)\.assetsReady \|\| get\(\)\.contextLost\) return; \/\/ round 21: no run entry/);
  assert.match(store, /loadFrom:[\s\S]{0,200}get\(\)\.contextLost/);
  assert.match(store, /retry:[\s\S]{0,120}get\(\)\.contextLost/);
  assert.match(store, /if \(s\.phase !== "talk" \|\| s\.contextLost\) return;/);
  assert.match(store, /answerQte:[\s\S]{0,320}if \(s\.contextLost \|\| s\.saveMenu/); // round 26 +hidden/Save
  assert.match(store, /function commit[\s\S]{0,300}if \(s\.contextLost\) return;/);
  assert.match(store, /if \(s\.contextLost && s\.phase !== "pause"\) return;/); // potion/antidote: Halted menu may dose
  assert.match(store, /if \(lost\) regroupHold\.cancel\(\);/);
  assert.match(store, /uiLater\(intro, 800\)/);
  // exits kept: pause entry, save, title not context-gated
  assert.match(store, /if \(s\.phase === "pause" && s\.contextLost\) return;/);
  assert.doesNotMatch(store, /toTitle:[\s\S]{0,120}contextLost/);
});

test("keyboard/pad/orbit gates; Escape + native activation stay live", () => {
  assert.match(game, /if \(s\.contextLost && e\.code !== "Escape"\) return;/);
  assert.match(controls, /!s\.contextLost;\n\}/);
  assert.match(controls, /if \(s\.saveMenu \|\| s\.contextLost\) return;/);
  assert.match(pad, /PAD\.R3 && !s\.contextLost/);
  assert.match(scene, /return s\.phase !== "pause" && !s\.contextLost;/);
  assert.match(scene, /if \(st\.saveMenu \|\| st\.contextLost\) return;/);
  assert.match(scene, /s\.phase !== "pause" && !s\.contextLost/);
});

test("round-20 audit: latched taps cleared while paused/lost", () => {
  assert.match(scene, /sim\.speed = 0;\n\s+\/\/ Round 21[\s\S]{0,260}consumeTaps\(\);/);
});

test("UI: entry/talk/QTE/load disabled, banner truthful + Reload reachable in QTE", () => {
  assert.match(ui, /data-start-dose="trial" aria-describedby=\{[^}]+\} disabled=\{!assetsReady \|\| !!confirmDose \|\| contextLost\}/);
  assert.match(ui, /data-talk\n\s+disabled=\{contextLost\}/);
  assert.equal((ui.match(/data-qte-answer disabled=\{contextLost \|\| !!saveMenu\}/g) ?? []).length, 2); // round 26 +Save
  assert.match(ui, /data-retry autoFocus aria-describedby=\{[^}]+\} disabled=\{!assetsReady \|\| contextLost\}/);
  assert.match(ui, /data-again aria-describedby=\{[^}]+\} disabled=\{contextLost\}/);
  assert.match(ui, /disabled=\{!saves\.auto \|\| !assetsReady \|\| contextLost\}/);
  assert.match(ui, /controls held/);
  assert.match(ui, /Starting is held/);
  assert.match(ui, /data-context-reload/);
  const banner = ui.slice(ui.indexOf("function ContextLostBanner"), ui.indexOf("function AssetsErrorBanner"));
  assert.match(banner, /const bannerInert = saveConfirm !== null;/);
});

test("focus: landmark prefers banner Reload while lost", () => {
  assert.match(ui, /\[data-context-reload\]:not\(\[disabled\]\)/);
  assert.match(ui, /talk: \["\[data-talk\]:not\(\[disabled\]\)"/);
});
