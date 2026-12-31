// Rich Integrity Dec 30 better route: meshopt decoder bundled in the
// app (no R2 script fetch, no stall/watchdog state), preloaded at bundle
// load, uncompressed-original fallback on decoder init failure, Retry
// truly refetches. Replaces the rounds 12-15 decoder-stall tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const G = (f) => path.join(ROOT, "src/game", f);
const scene = readFileSync(G("scene.tsx"), "utf8");
const meshopt = readFileSync(G("meshopt.ts"), "utf8");
const vendor = readFileSync(G("vendor/meshopt-decoder.mjs"), "utf8");
const ui = readFileSync(G("ui.tsx"), "utf8");
const sw = readFileSync(path.join(ROOT, "public/sw.js"), "utf8");

class MemStorage { constructor(){this.m=new Map();} getItem(k){return this.m.has(k)?this.m.get(k):null;} setItem(k,v){this.m.set(k,String(v));} removeItem(k){this.m.delete(k);} clear(){this.m.clear();} }
Object.defineProperty(globalThis, "localStorage", { value: new MemStorage(), configurable: true, writable: true });
if (typeof globalThis.window === "undefined") globalThis.window = globalThis;
if (typeof globalThis.requestAnimationFrame === "undefined") globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 16);

const decoder = await import(G("meshopt.ts"));
const gate = await import(G("assetGate.ts"));
const { useGame } = await import(G("store.ts"));

test("vendored decoder is the upstream 1.3 build, ESM, no network or window dependency", () => {
  assert.match(vendor, /Built from meshoptimizer 1\.3/);
  assert.match(vendor, /export \{ MeshoptDecoder \};/);
  assert.doesNotMatch(vendor, /^window\.MeshoptDecoder/m);
  assert.doesNotMatch(vendor, /\bfetch\s*\(/);
  assert.doesNotMatch(vendor, /importScripts/);
  // decode workers are Blob workers with embedded WASM, not fetched scripts
  assert.match(vendor, /new Blob\(\[source\]/);
});

test("bundled decoder preloads and initializes without any fetch", async () => {
  assert.match(meshopt, /void preloadDecoder\(\);/); // at bundle load
  assert.equal(await decoder.preloadDecoder(), true);
  assert.equal(decoder.decoderState(), "ready");
  assert.equal(decoder.uncompressedFallback(), false);
  assert.equal(decoder.MeshoptDecoder.supported, true);
});

test("modelPath: compressed mirror normally, uncompressed original on fallback", () => {
  assert.equal(decoder.modelPath("/models/warden.glb?v=10", false), "/models-v2/warden.glb?v=10");
  assert.equal(decoder.modelPath("/models/warden.glb?v=10", true), "/models/warden.glb?v=10");
  assert.equal(decoder.modelPath("/models/kits/pillar.glb?v=2", false), "/models-v2/kits/pillar.glb?v=2");
  assert.equal(decoder.modelPath("/models/kits/pillar.glb?v=2", true), "/models/kits/pillar.glb?v=2");
  assert.equal(decoder.modelPath("/audio/theme.mp3", true), "/audio/theme.mp3");
});

test("scene has no external decoder fetch or stall state left", () => {
  assert.doesNotMatch(scene, /meshopt_decoder\.js/);
  assert.doesNotMatch(scene, /createElement\("script"\)/);
  assert.doesNotMatch(scene, /model decoder stalled/);
  assert.doesNotMatch(scene, /decoderListeners|notifyDecoderLanded|stallErr/);
  assert.doesNotMatch(scene, /reportCritical(Loaded|Failed)\("decoder"/);
  assert.match(scene, /import \{ MeshoptDecoder, decoderState, modelPath, preloadDecoder \} from "\.\/meshopt\.ts";/);
});

test("decoder is not a Start-gate asset; critical models preload at the gate", () => {
  assert.ok(!gate.CRITICAL_ASSETS.includes("decoder"));
  assert.deepEqual([...gate.CRITICAL_ASSETS], ["warden", "pusher", "trippy", "gun", "sword", "imp"]);
  assert.match(scene, /void preloadDecoder\(\)\.then\(\(ok\) => \{/);
  assert.match(scene, /for \(const url of PARTY_GLB\) useModel\.preload\(url\);/);
});

test("decoder failure is truthful in the store and Title loading line", () => {
  useGame.getState().setDecoderFallback(true);
  assert.equal(useGame.getState().decoderFallback, true);
  useGame.getState().setDecoderFallback(false);
  assert.equal(useGame.getState().decoderFallback, false);
  assert.match(ui, /uncompressed models, so this can take longer/);
  assert.match(scene, /setDecoderFallback\(true\)/);
});

test("Retry truly refetches: both model variants cleared from the GLTF cache", () => {
  assert.match(scene, /if \(retry > 0 && clearedGeneration !== retry\)/);
  assert.match(scene, /useGLTF\.clear\(assetUrl\(modelPath\(url, false\)\)\);/);
  assert.match(scene, /useGLTF\.clear\(assetUrl\(modelPath\(url, true\)\)\);/);
});

test("service worker precaches the decoder with the shell bundle", () => {
  assert.match(sw, /meshopt decoder is bundled/);
  assert.match(sw, /precached with the shell/);
  // chunk scan follows hashed assets referenced from the entry bundle
  assert.match(sw, /assets\\\/\[\\w\.-\]\+\\\.\(\?:js\|css\|wasm\)/);
});
