// Rich twenty-sixth round (Gabriel loop, three-part process):
// Victory: first idea hold focus like talk; better hold focus +
// auto/manual dismiss + fanfare; third pass fanfare moves to the
// card so it replays once on return instead of dropping hidden.
// QTE announcer: first idea gate the alert hidden; better gate
// hidden/lost/Save like the toast announcer; third pass keyed
// remount re-announces on return + answer guard in the store.
// QTE window: first idea re-fire shown on Save close; better add
// saveMenu+tabVisible deps; third pass store one-window guard
// makes the re-fire a no-op when already running.
// Tag round26. Save parser one-time IDs untouched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (f) => readFileSync(path.join(ROOT, f), "utf8");
const ui = read("src/game/ui.tsx");
const store = read("src/game/store.ts");

test("victory focus/dismiss/fanfare held hidden, fanfare once on return", () => {
  assert.match(ui, /function useTabVisible\(\)/);
  assert.match(ui, /if \(!v \|\| contextLost \|\| !tabVisible\) return;/);
  assert.match(ui, /if \(!v \|\| held \|\| contextLost \|\| !tabVisible\) return;/);
  assert.match(ui, /fanfaredFor\.current === v/);
  assert.match(ui, /playSfx\("Victory Fanfare"\)/);
  assert.doesNotMatch(store, /playSfx\("Victory Fanfare"\)/);
  assert.match(store, /get\(\)\.saveMenu \|\| \(typeof document !== "undefined" && document\.hidden\)\) return;\n      click\(\);\n      set\(\{ victory: null \}\)/);
});

test("QTE alert gated + remounts, answers held hidden/Save", () => {
  assert.equal((ui.match(/announce && <p key=\{`\$\{seq\}-announce`\}/g) ?? []).length, 2);
  assert.match(ui, /return tabVisible && !contextLost && !saveMenu;/);
  assert.equal((ui.match(/disabled=\{contextLost \|\| !!saveMenu\}/g) ?? []).length, 2);
  assert.match(ui, /held while Save\/Load is open/);
  assert.match(store, /answerQte: \(digit\) => \{\n      const s = get\(\);[\s\S]{0,300}s\.saveMenu \|\| \(typeof document !== "undefined" && document\.hidden\)/);
});

test("QTE shown re-fires on Save close / tab return", () => {
  assert.match(ui, /\}, \[seq, shown, contextLost, saveMenu, tabVisible\]\);/);
  assert.match(store, /qteWindow\?\.seq === seq && qteWindow\.remaining === null\) return;/);
});

test("tag round26 in build, README, notes", async () => {
  const { BUILD_TAG } = await import("../../src/game/build.ts");
  assert.equal(BUILD_TAG, "round26");
  assert.ok(read("docs/RELEASE_NOTES.md").includes("round26"));
  assert.ok(read("README.md").includes("round26"));
});

test("esmeralda v3 rigged idle wired", () => {
  const scene = read("src/game/scene.tsx");
  assert.match(scene, /esmeralda\.glb\?v=3/);
  assert.match(scene, /actions\.Idle/);
});
