// Rich twenty-second round (Gabriel loop, three-part process):
// Timers: first idea gate inputs harder (round 21 did); better,
// audit wall timers the pause clears — encounter kickoff (40ms)
// and region talk (600ms) were eaten by Halt/hide/context loss,
// resume landing in choose with beginTurn never called (enemy
// head soft-lock). Third pass: defer-loop both like the forest
// intro, re-arm wrath without re-ticking beginTurn, hold QTE
// expiry/fallback + toast + typewriter + victory while lost,
// guard tick dt. Tag: no player-visible build marker existed —
// build.ts round23 on title/Halted + live-tag-check full crawl.
// Affordances: disabled entries get spoken reasons
// (aria-describedby/labels), Continue joins the context gate,
// talk/battle recenter disabled blind, focus rescue skips
// disabled landmarks and lands on the banner pre-stall.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (f) => readFileSync(path.join(ROOT, f), "utf8");
const ui = read("src/game/ui.tsx");
const store = read("src/game/store.ts");

test("timers: kickoff + region talk defer, wrath resume, QTE/toast held, dt guard", () => {
  assert.match(store, /now\.phase === "pause" \|\| \(typeof document !== "undefined" && document\.hidden\)\) \{ later\(kickoff, 400\); return; \}/); // round 25 +hidden
  assert.match(store, /st\.phase !== "explore"\) \{ uiLater\(regionTalk, 800\); return; \}/);
  assert.match(store, /function resumeHeldTurn\(\)/);
  assert.match(store, /me\?\.side === "party" && me\.channel/);
  assert.equal((store.match(/resumeHeldTurn\(\); \/\/ round 22/g) ?? []).length, 2);
  assert.match(store, /now\.phase === "pause" \|\| \(typeof document !== "undefined" && document\.hidden\)\) \{ \/\/ round 25: \+ hidden\s+qteWindow\.deadline/);
  assert.match(store, /st\.saveMenu \|\| \(typeof document !== "undefined" && document\.hidden\)\) later\(fallback, 800\);/); // round 25 +hidden
  assert.match(store, /if \(s\.contextLost \|\| s\.saveMenu \|\| \(typeof document !== "undefined" && document\.hidden\)\) return;/); // round 25 +hidden
  assert.match(store, /if \(!Number\.isFinite\(dt\) \|\| dt <= 0\) return;/);
  assert.match(store, /if \(st\.phase === "pause" \|\| st\.contextLost \|\| st\.saveMenu \|\| \(typeof document/);
  assert.match(store, /useGame\.getState\(\)\.contextLost\) later\(check, 200\);/);
  assert.match(ui, /if \(contextLost\) return;\s+\/\/ Round 22|Round 22: typewriter held/);
  assert.match(ui, /if \(!v \|\| held \|\| contextLost \|\| !tabVisible\) return;/); // round 26 +hidden
  assert.match(ui, /\[seq, shown, contextLost, saveMenu, tabVisible\]/); // round 26 deps
});

test("tag: build.ts round23 surfaced on title + Halted, live check full crawl", async () => {
  const { BUILD_TAG } = await import("../../src/game/build.ts");
  assert.equal(BUILD_TAG, "round26");
  assert.equal((ui.match(/data-build-tag/g) ?? []).length, 2);
  const check = read("scripts/live-tag-check.mjs");
  assert.match(check, /seen\.size < 64/);
  assert.doesNotMatch(check, /if \(found\.size\) continue/);
  const { tagsIn, chunkRefs, lazyRefs } = await import("../../scripts/live-tag-check.mjs");
  assert.deepEqual(tagsIn('build "round23"'), ["round23"]);
  assert.deepEqual(chunkRefs('<script src="/assets/index-AbC.js">'), ["/assets/index-AbC.js"]);
  assert.ok(lazyRefs('import("./routes-XyZ.js")').includes("routes-XyZ.js"));
});

test("affordances: spoken reasons, Continue gated, recenter held, focus rescue", () => {
  assert.match(ui, /data-continue aria-describedby=\{[^}]+\} disabled=\{!assetsReady \|\| !!confirmDose \|\| contextLost\}/);
  assert.match(ui, /id="ri-context-reason"/);
  assert.match(ui, /id="ri-loading-reason"/);
  assert.match(ui, /id="ri-load-reason"/);
  assert.match(ui, /Loading is held while graphics recover\.\$\{canSave \? " Saving still works\." : ""\}/); // round 25 phase-truthful
  assert.match(ui, /id="ri-retry-reason"/);
  assert.match(ui, /id="ri-again-reason"/);
  assert.match(ui, /needs \$\{cost\} divination, you have/);
  assert.match(ui, /Targets change on your turn\./);
  assert.match(ui, /Held while graphics recover\./);
  assert.match(ui, /held while graphics recover/);
  assert.match(ui, /disabled=\{recenterDisabled \|\| contextLost\}/);
  assert.match(ui, /data-context-banner\s+tabIndex=\{-1\}/);
  assert.match(ui, /!\(el as HTMLButtonElement\)\.disabled/);
  assert.match(ui, /success: \["\[data-again\]:not\(\[disabled\]\)"/);
});
