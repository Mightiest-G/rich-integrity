// Rich Integrity Dec 30 sixteenth round: toggle pressed state reads by
// eye (filled + check, stable labels kept), Esc exits the spells list
// instead of pausing, R does not recenter behind the start confirm,
// banners are inert during a QTE, decoder bundle/preload/fallback kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const G = (f) => path.join(ROOT, "src/game", f);
const ui = readFileSync(G("ui.tsx"), "utf8");
const scene = readFileSync(G("scene.tsx"), "utf8");
const css = readFileSync(path.join(ROOT, "src/styles.css"), "utf8");
const controls = await import(G("controls.ts"));

test("pressed toggles are filled with a check; off is muted outline", () => {
  assert.equal((ui.match(/toggle-btn/g) ?? []).length, 8, "4 title + 4 pause toggles");
  assert.match(css, /\.toggle-btn\[aria-pressed="true"\] \{[^}]*background: var\(--color-paper\)/);
  assert.match(css, /\.toggle-btn\[aria-pressed="true"\]::after \{[^}]*content: " ✓"/);
  assert.match(css, /\.toggle-btn\[aria-pressed="false"\] \{[^}]*color: var\(--color-muted\)/);
  // stable labels (round 14): no on/off text in the accessible name
  assert.doesNotMatch(ui, /Music (on|off)"/);
  assert.doesNotMatch(ui, /Contrast on/);
});

test("Esc exits the spells list; Esc still pauses elsewhere", () => {
  const calls = [];
  const rec = (n) => () => calls.push(n);
  const base = {
    phase: "choose", spellOpen: true, saveMenu: null, saveConfirm: null, ringFocus: 0,
    togglePause: rec("pause"), closeSpells: rec("closeSpells"),
    closeSaveLoad: rec("closeSave"), cancelSaveConfirm: rec("cancel"),
  };
  controls.keyDown("Escape", false, base);
  assert.deepEqual(calls, ["closeSpells"]);
  calls.length = 0;
  controls.keyDown("Escape", false, { ...base, spellOpen: false });
  assert.deepEqual(calls, ["pause"]);
  calls.length = 0;
  controls.padDown(controls.PAD.B, base);
  assert.deepEqual(calls, ["closeSpells"], "gamepad B exit unchanged");
});

test("R recenter is blocked behind the start confirm and save menu", () => {
  assert.match(scene, /if \(st\.saveMenu \|\| st\.contextLost\) return;/); // round 21 adds context gate
  assert.match(scene, /document\.querySelector\("\[data-start-confirm\]"\)/);
  assert.match(scene, /e\.ctrlKey \|\| e\.metaKey \|\| e\.altKey/);
});

test("banners are inert during QTE prompts", () => {
  assert.equal(
    (ui.match(/const bannerInert = saveConfirm !== null \|\| phase === "qte" \|\| phase === "fieldqte";/g) ?? []).length,
    2,
    "assets + audio banners; context banner stays live in QTE from round 21 (prompt held, Reload is the exit)",
  );
});

test("decoder bundle preload + uncompressed fallback route kept", () => {
  const meshopt = readFileSync(G("meshopt.ts"), "utf8");
  assert.match(meshopt, /void preloadDecoder\(\);/);
  assert.match(scene, /<DecoderGate key=\{assetsRetry\}>\s*<BootLoaders \/>/);
});
