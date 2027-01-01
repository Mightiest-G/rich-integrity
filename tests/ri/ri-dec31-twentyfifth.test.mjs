// Rich twenty-fifth round (Gabriel loop, three-part process):
// Hidden cue: first idea hold toast only (round 24); better hold
// floats/QTE/kickoff/hint too; third pass cues re-fire on return
// (QTE pitch, talk focus, toast announcer) and audio drops
// instead of queueing into the suspended context. Phase: first
// idea banner says held; better name what is held per phase;
// third pass battle turn line + load-only saving promise fixed.
// Reasons: Start/Continue/Recenter point at the confirm reason.
// Tag round25. Save parser one-time IDs untouched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (f) => readFileSync(path.join(ROOT, f), "utf8");
const ui = read("src/game/ui.tsx");
const store = read("src/game/store.ts");
const audio = read("src/game/audio.ts");

test("hidden tab holds floats, QTE window/cue, kickoff, hint", () => {
  assert.match(store, /expireFloat[\s\S]{0,200}document\.hidden/);
  assert.match(store, /hidden prompt must not start its window unseen/);
  assert.match(ui, /!tabVisible \|\| cuedSeq\.current === seq/);
  assert.match(ui, /fireVisible/);
  assert.match(store, /later\(kickoff, 400\)/);
  assert.match(ui, /hint held blind\/hidden/);
  assert.match(ui, /announce\) it on return/);
  assert.match(ui, /-announce`\} role="status"/);
});

test("audio cues drop hidden instead of queueing a burst", () => {
  assert.match(audio, /Drop, do not queue/);
  assert.match(audio, /cue held, UI re-fires on return/);
  assert.match(audio, /howl held hidden/);
  assert.match(audio, /late buffer must not queue hidden/);
});

test("phase-truthful wording + confirm disabled reasons", () => {
  assert.match(ui, /Retry is held/);
  assert.match(ui, /Again is held/);
  assert.match(ui, /canSave \? " Saving still works\." : ""/);
  assert.match(ui, /is up next\./);
  assert.match(ui, /Chain prompt — answer the digit\./);
  assert.equal((ui.match(/ri-start-confirm-reason/g) ?? []).length, 9);
  assert.match(ui, /recenterReasonId/);
});

test("tag round25 in build, README, notes", async () => {
  const { BUILD_TAG } = await import("../../src/game/build.ts");
  assert.equal(BUILD_TAG, "round25");
  assert.ok(read("docs/RELEASE_NOTES.md").includes("round25"));
  assert.ok(read("README.md").includes("round25"));
});
