// Rich Integrity Dec 30 eighteenth round (Gabriel loop): WebGL
// context loss pauses + banner + restore, banner hook-order crash
// and stacking, banner focus capture-before-inert, SW two-level
// quoted chunk scan precaching the KTX2/Basis transcoder, SW 503 on
// runtime/range timeout, theme ink + color-scheme + forced-colors.
// Decoder bundle/preload/uncompressed fallback kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (f) => readFileSync(path.join(ROOT, f), "utf8");
const sw = read("public/sw.js");
const ui = read("src/game/ui.tsx");
const game = read("src/game/Game.tsx");
const scene = read("src/game/scene.tsx");

test("context loss pauses, banner truthful, restore resumes only own pause", () => {
  assert.match(game, /webglcontextlost/);
  assert.match(game, /e\.preventDefault\(\);/);
  assert.match(game, /webglcontextrestored/);
  assert.match(game, /setTabHidden\(true\)/);
  assert.match(ui, /restoreStalled/); // round 19: store/ui
  assert.match(ui, /graphics context was lost/); // round 19: banner moved to ui stack
  // visibility resume must not unpause while context still lost
  assert.match(game, /else if \(!contextLostRef\.current\)/);
});

test("audio banner hook before early return; banners stack in column", () => {
  const fn = ui.slice(ui.indexOf("function AudioNoticeBanner"));
  assert.ok(fn.indexOf("useBannerInertFocus(bannerInert)") < fn.indexOf("if (!notice) return null;"));
  assert.match(ui, /flex-col items-stretch gap-2/);
  assert.doesNotMatch(ui, /assetsBannerUp/);
});

test("banner focus captured before inert, callback ref", () => {
  assert.match(ui, /hadFocus\.current = true/);
  assert.match(ui, /addEventListener\("focusin"/);
  assert.match(ui, /const setRef = useCallback/);
  assert.equal((ui.match(/useBannerInertFocus\(bannerInert\)/g) ?? []).length, 3); // round 19: + context banner
});

test("SW Basis: two-level quoted scan precaches transcoder js+wasm", () => {
  assert.match(sw, /scanLevel\(0\)/);
  assert.match(sw, /level >= 2/);
  assert.match(sw, /js\|css\|wasm/);
  assert.match(sw, /basis_transcoder/);
  assert.match(scene, /KTX2Loader/);
  assert.match(scene, /detectSupport/);
});

test("SW runtime/range timeout answers 503, not rejected respondWith", () => {
  assert.equal((sw.match(/Offline and not downloaded yet\./g) ?? []).length, 2);
  assert.match(sw, /NAV_TIMEOUT_MS = 4000/);
});

test("theme ink everywhere, dark color-scheme, forced-colors rings", () => {
  const shared = read("scripts/grok-pwa-shared.mjs");
  assert.match(shared, /theme_color: "#100e0c"/);
  assert.match(shared, /background_color: "#100e0c"/);
  assert.doesNotMatch(shared, /theme-color" content="#000000"/);
  const css = read("src/styles.css");
  assert.match(css, /color-scheme: dark/);
  assert.match(css, /forced-colors: active/);
  assert.match(read("src/routes/__root.tsx"), /color-scheme", content: "dark"/);
});

test("decoder bundle preload + uncompressed fallback kept", () => {
  const meshopt = read("src/game/meshopt.ts");
  assert.match(meshopt, /void preloadDecoder\(\);/);
  assert.match(meshopt, /models-v2/);
  assert.match(scene, /<DecoderGate key=\{assetsRetry\}>\s*<BootLoaders \/>/);
});
