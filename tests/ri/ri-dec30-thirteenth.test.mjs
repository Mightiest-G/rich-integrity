// Rich Integrity Dec 30 thirteenth round: decoder stall watchdog/retry/
// fallback (meshopt script + audio fetch/decode), focus restore deferral
// (Save->Back, Resume, hidden-tab, Title), Music/SFX aria-pressed vs
// label, Recenter disabled behind Start confirm at a true 44px.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const G = (f) => path.join(ROOT, "src/game", f);
const ui = readFileSync(G("ui.tsx"), "utf8");
const scene = readFileSync(G("scene.tsx"), "utf8");
const audio = readFileSync(G("audio.ts"), "utf8");

test("meshopt decoder watchdog: stall rejects, script dropped, Retry refetches", () => {
  assert.match(scene, /meshopt decoder download stalled/);
  // round 14: watchdog keeps the script so a late landing auto-recovers
  assert.match(scene, /const watchdog = window\.setTimeout\(\(\) => \{/);
  assert.match(scene, /\}, 15_000\);/);
  // rejected load clears the cached promise (existing) so Retry refetches
  assert.match(scene, /meshoptLoad\.catch\(\(\) => \{\s+meshoptLoad = null;/);
});

test("audio decoder stall: fetch abort + decode timeout + one retry + fallback", () => {
  assert.match(audio, /function withTimeout<T>\(job: Promise<T>, ms: number, label: string\)/);
  assert.match(audio, /ctrl\.abort\(\), 15_000/);
  assert.match(audio, /withTimeout\(ctx\.decodeAudioData\(raw\.slice\(0\)\), 10_000, "audio decode"\)/);
  assert.match(audio, /job = fetchAndDecode\(url\)\s+\.catch\(\(\) =>/);
  assert.match(audio, /noteAudioFallback\(url\)/);
});

test("focus restore: deferred rAF retry when target still inert/absent", () => {
  assert.match(ui, /if \(!restore\(\)\) \{\s+requestAnimationFrame\(\(\) => \{/);
  assert.match(ui, /cur === document\.body \|\| !cur \|\| !document\.contains\(cur\)/);
  for (const sel of ["[data-menu]", "[data-halt]", "[data-qte-answer]", "[data-talk]", "[data-continue]:not([disabled])"]) {
    assert.ok(ui.includes(`document.querySelector<HTMLElement>("${sel}")`), sel);
  }
  // Save->Back and Resume explicit targets remain wired
  assert.match(ui, /useModal<HTMLDivElement>\(canSave \? "\[data-pause-save\]" : "\[data-continue\]"\)/);
  assert.match(ui, /useModal<HTMLDivElement>\("\[data-menu\], \[data-halt\]"\)/);
});

test("Music/SFX aria-pressed matches the on/off label, Contrast pressed too", () => {
  assert.equal((ui.match(/aria-pressed=\{!musicMuted\}/g) ?? []).length, 2);
  assert.equal((ui.match(/aria-pressed=\{!sfxMuted\}/g) ?? []).length, 2);
  assert.doesNotMatch(ui, /aria-pressed=\{musicMuted\}/);
  assert.doesNotMatch(ui, /aria-pressed=\{sfxMuted\}/);
  assert.match(ui, /aria-pressed=\{hi\}/);
});

test("Recenter: disabled behind Start confirm, true 44px, momentary", () => {
  assert.match(ui, /<LookStick recenter recenterDisabled=\{!!confirmDose\}/);
  assert.match(ui, /disabled=\{recenterDisabled\}/);
  assert.match(ui, /size-11 min-h-11 min-w-11/);
  assert.doesNotMatch(ui, /scale-\[1\.333\]/);
  const recenterButtons = ui.match(/aria-label="Recenter camera"[^>]*>/g) ?? [];
  assert.equal(recenterButtons.length, 2);
  for (const b of recenterButtons) assert.doesNotMatch(b, /aria-pressed/);
});
