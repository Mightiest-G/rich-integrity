// Rich twenty-third round (Gabriel loop, three-part process):
// QTE cue: first idea replay pitch on restore; better hold it
// until answerable; third pass once-per-seq ref so restore plays
// it exactly once and pause-remount re-announces. Victory/talk:
// focus was stolen blind / never restored — skip blind, refocus
// on restore, manual dismiss gated like auto-dismiss. Floats +
// toast: expiry deferred behind banner/Save-Load/Halted. Reload:
// truthful last-save warning + aria-describedby. Tag round23.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (f) => readFileSync(path.join(ROOT, f), "utf8");
const ui = read("src/game/ui.tsx");
const store = read("src/game/store.ts");

test("qte cue held until answerable, once per seq", () => {
  assert.match(ui, /const cuedSeq = useRef\(-1\);/);
  assert.match(ui, /if \(contextLost \|\| saveMenu \|\| !tabVisible \|\| cuedSeq\.current === seq\) return;/); // round 25 +hidden
  assert.match(ui, /cuedSeq\.current = seq;\s+playQteCue\(digit\);/);
  assert.match(ui, /\[seq, digit, contextLost, saveMenu, tabVisible\]/);
  assert.doesNotMatch(ui, /playQteCue\(digit\);\s+\/\/ eslint/);
});

test("victory/talk focus + dismiss held blind, refocus on restore", () => {
  assert.match(ui, /if \(contextLost \|\| document\.hidden\) return; \/\/ round 25: \+ hidden\s+btnRef\.current\?\.focus\(\);\s+\}, \[talk, index, contextLost\]\)/);
  assert.match(ui, /if \(!v \|\| contextLost \|\| !tabVisible\) return;/); // round 26 +hidden
  assert.match(ui, /if \(useGame\.getState\(\)\.victory\) return; \/\/ context flip, not dismiss/);
  assert.match(ui, /\}, \[v, contextLost, tabVisible\]\);/); // round 26
  assert.match(ui, /data-victory disabled=\{contextLost\}/);
  assert.match(ui, /Held while graphics recover\." : "Dismiss victory summary\./);
  assert.match(store, /dismissVictory: \(\) => \{[\s\S]{0,400}if \(get\(\)\.contextLost \|\| get\(\)\.saveMenu/); // round 26
});

test("floats/toast expiry deferred, reload warning, tag round23", async () => {
  assert.match(store, /const expireFloat = \(\) => \{/);
  assert.match(store, /st\.phase === "pause" \|\| \(typeof document !== "undefined" && document\.hidden\)\) \{ uiLater\(expireFloat, 1100\); return; \}/); // round 25 +hidden
  assert.match(store, /st\.phase === "pause" \|\| st\.contextLost \|\| st\.saveMenu \|\| \(typeof document/);
  assert.equal((ui.match(/Reloading restarts from your last save\./g) ?? []).length, 2);
  assert.match(ui, /data-context-reload\s+aria-describedby="ri-context-reason"/);
  const { BUILD_TAG } = await import("../../src/game/build.ts");
  assert.equal(BUILD_TAG, "round26");
});
