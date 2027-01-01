// Rich twenty-fourth round (Gabriel loop, three-part process):
// Affordances: first idea disable held buttons; better spoken
// reasons on each; third pass empty-slot/zero-item/title-confirm
// reasons too, so no disabled control is unexplained. Region
// talk/intro: first idea defer on pause/loss; better defer on
// any non-explore phase; third pass uiLater so pause's
// clearWallTimers cannot cancel the defer itself. Toast: seq so
// identical repeats re-arm, hidden tab holds expiry. Banner:
// shorter wording + scroll-capped stack (crowding). Focus:
// generic live-button fallback + talk restore usability check.
// Tag round24. Save parser one-time IDs untouched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (f) => readFileSync(path.join(ROOT, f), "utf8");
const ui = read("src/game/ui.tsx");
const store = read("src/game/store.ts");

test("affordance disabled reasons: held, empty slot, zero items, confirm", () => {
  assert.match(ui, /data-menu disabled=\{contextLost\} aria-describedby/);
  assert.match(ui, /data-use disabled=\{contextLost\}/);
  assert.match(ui, /data-fire disabled=\{contextLost\}/);
  assert.match(ui, /Antidote, none left/);
  assert.match(ui, /Dose, no potions left/);
  assert.match(ui, /Use dose, no potions left/);
  assert.match(ui, /Autosave is empty — nothing to load there\./);
  assert.match(ui, /is empty — nothing to load there\./);
  assert.match(ui, /data-load-auto aria-label=\{!saves\.auto \? "Load autosave, empty/);
  assert.match(ui, /empty — nothing to load` : undefined\} aria-describedby=\{!saves\.slots\[sel\]/);
  assert.equal((ui.match(/ri-start-confirm-reason/g) ?? []).length, 9);
});

test("region talk + intro defer through battle/pause, uiLater survives pause", () => {
  assert.match(store, /st\.phase !== "explore"\) \{ uiLater\(regionTalk, 800\); return; \}/);
  assert.match(store, /uiLater\(regionTalk, 600\);/);
  assert.match(store, /uiLater\(intro, 1600\);/);
  assert.match(store, /get\(\)\.phase !== "explore"\) \{ uiLater\(intro, 800\); return; \}/);
  assert.doesNotMatch(store, /later\(regionTalk/);
});

test("toast seq re-arms identical repeats, hidden holds, banner/focus polish, tag", async () => {
  assert.match(store, /toastSeq: s\.toastSeq \+ 1/);
  assert.match(store, /s\.toastSeq !== prev\.toastSeq/);
  assert.match(store, /document\.hidden\)\) \{ \/\/ round 24/);
  assert.match(ui, /max-h-\[calc\(100dvh-2rem\)\][^"]*overflow-y-auto/);
  assert.match(ui, /Graphics lost and not back\. Watch paused/);
  assert.match(ui, /Round 24 focus fallback/);
  assert.match(ui, /!prev\.closest\("\[inert\]"\)/);
  const { BUILD_TAG } = await import("../../src/game/build.ts");
  assert.equal(BUILD_TAG, "round25");
  assert.ok(read("docs/RELEASE_NOTES.md").includes("round24"));
  assert.ok(read("README.md").includes("round25"));
});
