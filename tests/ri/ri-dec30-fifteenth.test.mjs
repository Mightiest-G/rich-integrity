// Rich Integrity Dec 30 fifteenth round: decoder stall holds children
// (watchdog path too), banner accumulation/offset/inert behind nested
// confirm, R + game-key modifier guards, QTE same-digit re-announce,
// save parser reporting, Save confirmation inside the dialog.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const G = (f) => path.join(ROOT, "src/game", f);
const ui = readFileSync(G("ui.tsx"), "utf8");
const scene = readFileSync(G("scene.tsx"), "utf8");
const store = readFileSync(G("store.ts"), "utf8");
const game = readFileSync(G("Game.tsx"), "utf8");
const saves = readFileSync(G("saves.ts"), "utf8");

test("no decoder stall state; GLB download stall still surfaces Retry/stand-ins", () => {
  // Dec 30 better route: bundled decoder removes the watchdog stall path
  assert.doesNotMatch(scene, /stallErr/);
  assert.doesNotMatch(scene, /model decoder/);
  assert.match(scene, /if \(!settled\) return null;/);
  assert.match(scene, /\(download stalled\)/);
});

test("banners accumulate, stack below reloading banner, inert behind confirm", () => {
  assert.match(store, /Accumulate distinct/);
  assert.match(store, /parts\.length >= 4/);
  assert.match(ui, /flex-col items-stretch gap-2/); // round 18 stacking column replaces fixed offset
  // round 16: banners are also inert during QTE prompts
  assert.equal((ui.match(/const bannerInert = saveConfirm !== null \|\| phase === "qte" \|\| phase === "fieldqte";/g) ?? []).length, 2); // round 21: context banner exempt (Reload is the QTE exit)
  assert.equal((ui.match(/const bannerInert = saveConfirm !== null;/g) ?? []).length, 1); // round 21 context banner
  assert.equal((ui.match(/data-banner[\s>]/g) ?? []).length, 4); // round 19: + context banner
});

test("R and game keys ignore Ctrl/Cmd/Alt; R held behind Save/Load", () => {
  assert.match(scene, /if \(e\.ctrlKey \|\| e\.metaKey \|\| e\.altKey\) return;\s+const st = useGame\.getState\(\);\s+if \(st\.saveMenu \|\| st\.contextLost\) return;/); // round 21: R held blind
  assert.match(game, /if \(e\.ctrlKey \|\| e\.metaKey \|\| e\.altKey\) return;/);
  assert.match(scene, /p === "choose" \|\| p === "enemy" \|\| p === "qte" \|\| p === "fieldqte"\)\) recenterOrbit/);
});

test("QTE alert remounts per prompt so same digit re-announces", () => {
  assert.equal((ui.match(/announce && <p key=\{`\$\{seq\}-announce`\} role="alert"/g) ?? []).length, 2); // round 26 gated announcer
});

test("save parser reports invalid items/poison/position, clamps vigor whole", () => {
  assert.match(saves, /Array\.isArray\(d\.items\)/);
  assert.match(saves, /poison was unreadable/);
  assert.match(saves, /position x was unreadable/);
  assert.match(saves, /clamp\(`\$\{id\} vigor`, h\.vigor, 0, stats\.vigorMax, true\)/);
  assert.match(saves, /too many marks, extras dropped/);
  // one-time spots still preserved (no potion farm)
  assert.match(saves, /ONE_TIME_SPOT_IDS/);
});

test("Save confirmation announced inside Save/Load dialog", () => {
  assert.match(ui, /Saved under the watch\." landed in the toast behind/);
  assert.match(ui, /role="status" aria-live="polite" className="mt-2 text-center/);
});
