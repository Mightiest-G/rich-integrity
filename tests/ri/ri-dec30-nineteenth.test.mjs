// Rich Integrity Dec 30 nineteenth round (Gabriel loop): context
// banner joins banner stack/trap/inert, Resume blocked while
// context lost, banner focus capture survives inert blur +
// unmount rescue + nested-confirm landmark, phase-truthful
// banner wording. Decoder/theme/save no-farm kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (f) => readFileSync(path.join(ROOT, f), "utf8");
const ui = read("src/game/ui.tsx");
const game = read("src/game/Game.tsx");
const store = read("src/game/store.ts");

test("context state in store; banner in stack with data-banner/inert", () => {
  assert.match(store, /contextLost: boolean/);
  assert.match(store, /setContextLost/);
  assert.match(game, /setContextLost\(true\)/);
  assert.doesNotMatch(game, /role="alert"/); // banner no longer in Game
  const stack = ui.slice(ui.indexOf("flex-col items-stretch"));
  assert.ok(stack.indexOf("<ContextLostBanner />") < stack.indexOf("<AssetsErrorBanner />"));
  const fn = ui.slice(ui.indexOf("function ContextLostBanner"), ui.indexOf("function AssetsErrorBanner"));
  assert.match(fn, /data-banner/);
  assert.match(fn, /inert=\{bannerInert\}/);
  assert.match(fn, /useBannerInertFocus\(bannerInert\)/);
  assert.ok(fn.indexOf("useBannerInertFocus") < fn.indexOf("if (!contextLost) return null;"));
});

test("Resume blocked while context lost; no resume behind save/context", () => {
  assert.match(store, /if \(s\.phase === "pause" && s\.contextLost\) return;/);
  assert.match(store, /if \(!s\.autoPaused \|\| s\.saveMenu \|\| s\.contextLost\) return;/);
  assert.match(ui, /disabled=\{contextLost\}/);
  assert.match(ui, /Graphics recovering — Resume returns when they do\./);
  assert.match(ui, /\[data-autofocus\]:not\(\[disabled\]\)/);
});

test("banner focus: inert blur keeps capture, unmount rescues, nested first", () => {
  assert.match(ui, /if \(e\.relatedTarget && !el\.contains/);
  assert.doesNotMatch(ui, /if \(!el\.contains\(e\.relatedTarget/);
  assert.match(ui, /banner unmounting while focused/);
  const landmark = ui.slice(ui.indexOf("function focusLandmark"), ui.indexOf("function restoreFocusSoon"));
  assert.ok(landmark.indexOf("data-modal-nested") < landmark.indexOf("byPhase"));
  assert.equal((ui.match(/useBannerInertFocus\(bannerInert\)/g) ?? []).length, 3);
});

test("context listeners bound once per canvas; stall timer cleaned", () => {
  assert.match(game, /boundCanvas\.current === canvas/);
  assert.match(game, /useEffect\(\(\) => \(\) => window\.clearTimeout\(stallTimer\.current\), \[\]\)/);
  assert.match(game, /webglcontextlost/);
  assert.match(game, /else if \(!contextLostRef\.current\)/);
});

test("wording phase-truthful: context, reloading, audio notice", () => {
  assert.match(ui, /const inRun = phase !== "title"/);
  assert.match(ui, /reload to keep playing\. Reloading restarts from your last save\."/);
  assert.match(ui, /phase === "success" \|\| phase === "gameover" \|\| phase === "talk"/);
  assert.match(store, /backup tones will cover for it/);
  assert.doesNotMatch(store, /backup tones are playing instead/);
});
