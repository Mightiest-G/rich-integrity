// Rich twentieth round (Gabriel loop, three-part process): tick/sim
// gated directly on contextLost+saveMenu (talk/title loss never
// auto-paused, watch ticked blind), Driver wasPaused/movement gate,
// Resume-disable focus rescue + pause landmark, Title trap inert
// filter, dist _headers sw no-cache. Decoder/save kept.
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

test("tick gated on contextLost and saveMenu directly", () => {
  assert.match(store, /if \(!s\.assetsReady \|\| s\.autoPaused \|\| s\.contextLost \|\| s\.saveMenu\) return;/);
});
test("Driver: sim freeze, wasPaused, movement gated while lost", () => {
  assert.match(scene, /phase !== "pause" && !useGame\.getState\(\)\.contextLost/);
  assert.match(scene, /wasPaused\.current = s\.phase === "pause" \|\| s\.autoPaused \|\| s\.contextLost;/);
  assert.match(scene, /s\.phase === "explore" && !s\.contextLost/);
  assert.match(scene, /watchDelta\(delta, \{ hidden: document\.hidden, wasPaused: wasPaused\.current \}\)/);
});
test("focus: contextLost rescue dep + pause Save landmark", () => {
  assert.match(ui, /\[phase, assetsReady, saveMenu, contextLost\]/);
  assert.match(ui, /pause: \["\[data-autofocus\]:not\(\[disabled\]\)", "\[data-pause-save\]"/);
});
test("Title confirm trap filters inert banner buttons", () => {
  const fn = ui.slice(ui.indexOf("function Title()"));
  assert.match(fn, /filter\(\(n\) => n\.getClientRects\(\)\.length > 0 && !n\.closest\("\[inert\]"\)\)/);
});
test("dist headers source: sw.js no-cache; banner stack kept", () => {
  assert.match(read("public/_headers"), /\/sw\.js\n {2}cache-control: no-cache/);
  assert.match(ui, /<ContextLostBanner \/>/);
  assert.match(store, /if \(s\.phase === "pause" && s\.contextLost\) return;/);
});
