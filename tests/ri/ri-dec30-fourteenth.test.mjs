// Rich Integrity Dec 30 fourteenth round: decoder stall no longer
// renders children into permanent stand-ins, late decoder landing
// auto-recovers (cache clear + remount + banner clear), focus
// landmarks on Start/Continue/Success/GameOver, banners in modal
// trap with focus restore, Recenter R in battle + shortcut/title on
// LookStick, stable toggle labels (Music/SFX/QTE/Contrast, Contrast
// on Title too), audio cue routing through sfxGain.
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
const pad = readFileSync(G("pad.ts"), "utf8");

test("decoder stall does not render children; hard fail/degraded/ready do", () => {
  assert.match(scene, /if \(!ready && !failed && !degraded\) return null;/);
  assert.match(scene, /const degraded = useGame\(\(st\) => st\.assetsGate\.degraded\);/);
  assert.match(scene, /\(model decoder stalled\)/);
});

test("late decoder landing auto-recovers: notify, cache clear, remount, banner clear", () => {
  assert.match(scene, /const decoderListeners = new Set<\(\) => void>\(\);/);
  assert.match(scene, /notifyDecoderLanded\(\);/);
  // watchdog keeps the script so a late landing is still possible
  assert.doesNotMatch(scene, /s\.remove\(\);\s+reject\(new Error\("meshopt decoder download stalled"\)\)/);
  assert.match(scene, /decoderListeners\.add\(recover\);/);
  assert.match(scene, /Object\.values\(KIT\)/);
  assert.match(scene, /Object\.values\(FOE_URL\)/);
  assert.match(scene, /assetsError\?\.includes\("model decoder"\)/);
  assert.match(scene, /setEpoch\(\(e\) => e \+ 1\);/);
  assert.match(scene, /<Fragment key=\{epoch\}>\{children\}<\/Fragment>/);
  assert.match(scene, /reportCriticalLoaded\("decoder", retry\);/);
});

test("focus landmarks rescue BODY on phase/gate transitions", () => {
  assert.match(ui, /function focusLandmark\(\): boolean/);
  assert.match(ui, /explore: \["\[data-victory\]", "\[data-menu\]"/);
  assert.match(ui, /gameover: \["\[data-retry\]:not\(\[disabled\]\)", "\[data-main-menu\]"\]/);
  assert.match(ui, /success: \["\[data-again\]", "\[data-main-menu\]"\]/);
  assert.match(ui, /\[phase, assetsReady, saveMenu\]/);
  assert.match(ui, /data-title-heading/);
  assert.match(ui, /data-retry autoFocus/);
  assert.match(ui, /data-again/);
});

test("banners announce, join modal trap, restore focus after actions", () => {
  assert.equal((ui.match(/data-banner[\s>]/g) ?? []).length, 3);
  assert.match(ui, /aria-live="assertive"/);
  assert.match(ui, /\[data-banner\] button:not\(\[disabled\]\)/);
  assert.match(ui, /document\.addEventListener\("keydown", onDocKey, true\);/);
  assert.match(ui, /restoreFocusSoon\(\); \}\}>/);
});

test("Recenter: R works in battle, LookStick names shortcut/title", () => {
  assert.match(scene, /p === "choose" \|\| p === "enemy" \|\| p === "qte" \|\| p === "fieldqte"\)\) recenterOrbit/);
  assert.match(pad, /s\.phase === "choose"/);
  const recenter = ui.match(/aria-label="Recenter camera"[^>]*>/g) ?? [];
  assert.equal(recenter.length, 2);
  for (const b of recenter) {
    assert.match(b, /aria-keyshortcuts="r"/);
    assert.match(b, /title="Recenter camera \(R\)"/);
    assert.doesNotMatch(b, /aria-pressed/);
  }
});

test("toggles: stable labels + aria-pressed only, Contrast on Title and Pause", () => {
  assert.doesNotMatch(ui, /Music (on|off)"/);
  assert.doesNotMatch(ui, /Sound effects (on|off)"/);
  assert.doesNotMatch(ui, /Longer reaction time on/);
  assert.doesNotMatch(ui, /Contrast on/);
  assert.equal((ui.match(/aria-pressed=\{!musicMuted\}/g) ?? []).length, 2);
  assert.equal((ui.match(/aria-pressed=\{!sfxMuted\}/g) ?? []).length, 2);
  assert.equal((ui.match(/aria-pressed=\{qteExtended\}/g) ?? []).length, 2);
  assert.match(ui, /aria-pressed=\{contrastOn\}/);
  assert.match(ui, /aria-pressed=\{hi\}/);
});

test("audio polish: cues route through sfxGain, resume rejection caught, LookStick blur release", () => {
  assert.equal((audio.match(/g\.connect\(sfxGain \?\? ctx\.destination\);/g) ?? []).length, 2);
  assert.match(audio, /ctx\.resume\(\)\.catch\(\(\) => \{\}\);/);
  assert.match(ui, /window\.addEventListener\("blur", release\);/);
});
