// Rich Integrity Dec 30 seventeenth round (Gabriel loop, better routes):
// SW fetches time-bounded so the cached shell is reachable on a stalled
// network, R3 recenter blocked behind modals like the R key, banner
// going inert rescues focus instead of dropping it to <body>, and the
// critical-model watchdog holds while the tab is hidden. Decoder
// bundle/preload/uncompressed fallback kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (f) => readFileSync(path.join(ROOT, f), "utf8");
const sw = read("public/sw.js");
const pad = read("src/game/pad.ts");
const ui = read("src/game/ui.tsx");
const scene = read("src/game/scene.tsx");

test("SW navigation and precache fetches are time-bounded", () => {
  assert.match(sw, /NAV_TIMEOUT_MS = 4000/);
  assert.match(sw, /AbortSignal\.timeout/);
  assert.match(sw, /fetchTimed\(request, null, NAV_TIMEOUT_MS\)/);
  assert.doesNotMatch(sw, /cache\.add\(/);
  // no cached shell + timeout: retry untimed, never fail the load
  assert.match(sw, /return hit \|\| fetch\(request\);/);
});

test("R3 recenter blocked behind save menu, confirm, start confirm", () => {
  assert.match(pad, /PAD\.R3 && !s\.contextLost && !s\.saveMenu && s\.saveConfirm === null/); // round 21 adds context gate
  assert.match(pad, /document\.querySelector\("\[data-start-confirm\]"\)/);
});

test("banner going inert rescues focus to the phase landmark", () => {
  assert.equal((ui.match(/useBannerInertFocus\(bannerInert\)/g) ?? []).length, 3); // round 19: + context banner
  assert.match(ui, /hadFocus/); // round 18 capture-before-inert
  assert.match(ui, /focusLandmark\(\)/);
});

test("critical-model watchdog holds while tab hidden", () => {
  assert.match(scene, /if \(document\.hidden\) \{\s*stall = window\.setTimeout\(check, 5_000\);/);
  assert.match(scene, /stall = window\.setTimeout\(check, 30_000\);/);
});

test("decoder bundle preload + uncompressed fallback kept", () => {
  const meshopt = read("src/game/meshopt.ts");
  assert.match(meshopt, /void preloadDecoder\(\);/);
  assert.match(scene, /<DecoderGate key=\{assetsRetry\}>\s*<BootLoaders \/>/);
});
