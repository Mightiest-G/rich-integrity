// Rich Integrity: battle radial + save/load package tests (ri-radial-save).
// Run: node --experimental-strip-types --test tests/ri/ri-radial-save.test.mjs
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const G = (f) => path.join(ROOT, "src/game", f);

// ---------- browser shims (store.ts uses window.setTimeout + localStorage) ----------
class MemStorage {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
  clear() { this.m.clear(); }
}
const LS = new MemStorage();
Object.defineProperty(globalThis, "localStorage", { value: LS, configurable: true, writable: true });
if (typeof globalThis.window === "undefined") globalThis.window = globalThis;
if (typeof globalThis.AudioContext === "undefined") globalThis.AudioContext = class { createGain() { return { connect() {}, gain: { value: 0 } }; } };
if (typeof globalThis.requestAnimationFrame === "undefined") globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 16);

const saves = await import(G("saves.ts"));
const controls = await import(G("controls.ts"));

/** strip // and /* *\/ comments so source checks never match a comment */
function code(file) {
  return readFileSync(G(file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((l) => l.replace(/(^|[^:"'`])\/\/.*$/, "$1"))
    .join("\n");
}
function body(src, startMarker) {
  const i = src.indexOf(startMarker);
  assert.ok(i >= 0, `marker not found: ${startMarker}`);
  let depth = 0;
  let j = src.indexOf("{", i);
  for (let k = j; k < src.length; k++) {
    if (src[k] === "{") depth++;
    else if (src[k] === "}") {
      depth--;
      if (depth === 0) return src.slice(i, k + 1);
    }
  }
  throw new Error("unbalanced " + startMarker);
}

function sampleSave(over = {}) {
  return {
    v: 1, region: "pond",
    party: { warden: { level: 6, xp: 3, vigor: 200, div: 90 }, pusher: { level: 5, xp: 0, vigor: 300, div: 100 }, trippy: { level: 5, xp: 0, vigor: 500, div: 200 } },
    items: { potion: 3, antidote: 1 },
    flags: { vines: true, fungi: false, amulet: false, burned: false, hilt: false, wisdom: false, armor: false, lab: false, intro: true, pondTalk: true, grassTalk: false, castleTalk: false },
    defeated: ["f-beast"], marks: ["forest cleared"], remainingMs: 1000000, durationMs: 1200000, dose: "trial",
    x: 1.5, z: 4, yaw: 0.25, contrast: false, ...over,
  };
}

// ======================= saves.ts =======================
test("autosave and manual slots are separate keys; old key name kept for migration", () => {
  assert.equal(saves.LEGACY_KEY, "rich-integrity-v1");
  const keys = [saves.AUTO_KEY, ...saves.SLOT_KEYS];
  assert.equal(new Set(keys).size, 4);
  assert.ok(!keys.includes(saves.LEGACY_KEY));
  assert.equal(saves.SLOT_COUNT, 3);
});

test("manual Save can never overwrite the autosave row", () => {
  const st = new MemStorage();
  saves.writeAuto(sampleSave({ region: "grass" }), 1000, st);
  const autoBefore = st.getItem(saves.AUTO_KEY);
  for (const bad of ["auto", 3, -1, 1.5, "0", null, undefined]) {
    assert.throws(() => saves.writeSlot(bad, sampleSave(), 2000, st), /never the autosave/);
  }
  for (const i of [0, 1, 2]) saves.writeSlot(i, sampleSave({ region: "castle" }), 3000 + i, st);
  assert.equal(st.getItem(saves.AUTO_KEY), autoBefore, "autosave bytes unchanged after 3 manual saves");
  assert.equal(saves.readAt("auto", st).region, "grass");
});

test("writes are stamped with savedAt and an increasing seq", () => {
  const st = new MemStorage();
  const a = saves.writeAuto(sampleSave(), 5000, st);
  const b = saves.writeSlot(1, sampleSave(), 5000, st);
  assert.equal(a.savedAt, 5000);
  assert.ok(b.seq > a.seq);
});

test("Retry source: newest of autosave + 3 slots by write timestamp", () => {
  const st = new MemStorage();
  assert.equal(saves.newestSave(st), null, "no save -> null (store falls back to start(dose))");
  saves.writeSlot(0, sampleSave({ region: "forest" }), 1000, st);
  saves.writeAuto(sampleSave({ region: "pond" }), 4000, st);
  saves.writeSlot(2, sampleSave({ region: "castle" }), 3000, st);
  saves.writeSlot(1, sampleSave({ region: "grass" }), 2000, st);
  let n = saves.newestSave(st);
  assert.equal(n.where, "auto");
  assert.equal(n.save.region, "pond");
  saves.writeSlot(1, sampleSave({ region: "grass" }), 9000, st);
  n = saves.newestSave(st);
  assert.equal(n.where, 1);
  saves.writeSlot(2, sampleSave({ region: "castle" }), 9500, st);
  assert.equal(saves.newestSave(st).where, 2);
  // a row written with an OLDER clock is not picked just because it was written last
  saves.writeSlot(0, sampleSave({ region: "forest" }), 500, st);
  assert.equal(saves.newestSave(st).where, 2);
});

test("Retry source: equal timestamps fall back to write order (seq)", () => {
  const st = new MemStorage();
  saves.writeSlot(2, sampleSave(), 7000, st);
  saves.writeAuto(sampleSave(), 7000, st);
  assert.equal(saves.newestSave(st).where, "auto");
  saves.writeSlot(0, sampleSave(), 7000, st);
  assert.equal(saves.newestSave(st).where, 0);
});

test("old-save migration: copy to slot 1, verify every field, then remove old key", () => {
  const st = new MemStorage();
  const old = sampleSave({ region: "grass", marks: ["forest cleared", "pond cleared"] });
  delete old.savedAt;
  st.setItem(saves.LEGACY_KEY, JSON.stringify(old));
  const r = saves.migrateLegacy(st);
  assert.deepEqual(r, { status: "migrated", where: 0 });
  assert.equal(st.getItem(saves.LEGACY_KEY), null);
  const got = saves.readAt(0, st);
  for (const k of Object.keys(old)) assert.deepEqual(got[k], old[k], `field ${k}`);
  assert.equal(got.savedAt, 0);
  assert.equal(saves.readAt("auto", st), null, "migration does not fill the autosave");
  assert.deepEqual(saves.migrateLegacy(st), { status: "none" }, "second boot: nothing to do");
  assert.equal(saves.newestSave(st).where, 0, "a migrated save is still found by Retry");
});

test("old-save migration never deletes the old key unless the copy verified", () => {
  // storage that silently corrupts the copy
  class Corrupt extends MemStorage { setItem(k, v) { super.setItem(k, k === saves.LEGACY_KEY ? v : v.replace('"pond"', '"castle"')); } }
  const a = new Corrupt();
  a.setItem(saves.LEGACY_KEY, JSON.stringify(sampleSave()));
  assert.equal(saves.migrateLegacy(a).status, "kept");
  assert.ok(a.getItem(saves.LEGACY_KEY), "old key still there");
  assert.equal(a.getItem(saves.SLOT_KEYS[0]), null, "bad copy removed");
  // storage that throws on write (quota)
  class Full extends MemStorage { setItem(k, v) { if (k !== saves.LEGACY_KEY) throw new Error("QuotaExceeded"); super.setItem(k, v); } }
  const b = new Full();
  b.setItem(saves.LEGACY_KEY, JSON.stringify(sampleSave()));
  assert.equal(saves.migrateLegacy(b).status, "kept");
  assert.ok(b.getItem(saves.LEGACY_KEY));
  // unreadable old save is left alone
  const c = new MemStorage();
  c.setItem(saves.LEGACY_KEY, "{not json");
  assert.equal(saves.migrateLegacy(c).status, "invalid");
  assert.equal(c.getItem(saves.LEGACY_KEY), "{not json");
  // every row full: keep the old key
  const d = new MemStorage();
  saves.writeAuto(sampleSave(), 1, d);
  for (const i of [0, 1, 2]) saves.writeSlot(i, sampleSave(), 2 + i, d);
  d.setItem(saves.LEGACY_KEY, JSON.stringify(sampleSave({ region: "castle" })));
  assert.equal(saves.migrateLegacy(d).status, "kept");
  assert.ok(d.getItem(saves.LEGACY_KEY));
});

test("old-save migration skips an occupied slot 1", () => {
  const st = new MemStorage();
  saves.writeSlot(0, sampleSave({ region: "forest" }), 10, st);
  st.setItem(saves.LEGACY_KEY, JSON.stringify(sampleSave({ region: "castle" })));
  assert.deepEqual(saves.migrateLegacy(st), { status: "migrated", where: 1 });
  assert.equal(saves.readAt(0, st).region, "forest");
  assert.equal(saves.readAt(1, st).region, "castle");
});

// ======================= controls.ts =======================
function fakeClock() {
  let t = 0;
  const q = [];
  return {
    schedule: (fn, ms) => { const h = { at: t + ms, fn, live: true }; q.push(h); return h; },
    clear: (h) => { h.live = false; },
    advance(ms) { t += ms; for (const h of q) if (h.live && h.at <= t) { h.live = false; h.fn(); } },
  };
}

test("Regroup hold is 0.5 s; a release before 0.5 s does nothing", () => {
  assert.equal(controls.REGROUP_HOLD_MS, 500);
  for (const src of ["key", "pad", "touch"]) {
    const c = fakeClock();
    let fired = 0;
    const h = controls.createHold({ ms: controls.REGROUP_HOLD_MS, fire: () => fired++, schedule: c.schedule, clear: c.clear });
    h.start(src);
    c.advance(499);
    h.end(src);
    c.advance(1000);
    assert.equal(fired, 0, `${src}: release at 499 ms must not regroup`);
    h.start(src);
    c.advance(500);
    assert.equal(fired, 1, `${src}: held 500 ms regroups once`);
    h.end(src);
    c.advance(1000);
    assert.equal(fired, 1);
  }
});

test("Regroup hold: another source's release does not cancel; double press is one hold", () => {
  const c = fakeClock();
  let fired = 0;
  const h = controls.createHold({ ms: 500, fire: () => fired++, schedule: c.schedule, clear: c.clear });
  h.start("key");
  h.start("touch");
  h.end("touch");
  c.advance(500);
  assert.equal(fired, 1);
});

function target(over = {}) {
  const calls = [];
  const rec = (name) => (...a) => calls.push([name, ...a]);
  const t = {
    phase: "choose", spellOpen: false, saveMenu: null, saveConfirm: null, ringFocus: 0,
    togglePause: rec("togglePause"), usePotion: rec("usePotion"), abuse: rec("abuse"), openSpells: rec("openSpells"),
    closeSpells: rec("closeSpells"), cover: rec("cover"), skip: rec("skip"), holdRegroupStart: rec("holdStart"),
    holdRegroupEnd: rec("holdEnd"), closeSaveLoad: rec("closeSaveLoad"), cancelSaveConfirm: rec("cancelConfirm"),
    setRingFocus: rec("focus"), cycleTarget: rec("cycle"), advanceTalk: rec("advanceTalk"), answerQte: rec("qte"),
    interact: rec("interact"), fire: rec("fire"), flee: rec("FLEE"),
    spellFocus: 0, moveSpellFocus: rec("moveSpell"), castFocusedSpell: rec("castFocused"), ...over,
  };
  return { t, calls };
}

test("keyboard: Q = Dose and G starts the Regroup hold in battle choose only; R never regroups", () => {
  let { t, calls } = target();
  controls.keyDown("KeyQ", false, t);
  controls.keyDown("KeyG", false, t);
  controls.keyUp("KeyG", t);
  controls.keyDown("KeyR", false, t);
  assert.deepEqual(calls, [["usePotion"], ["holdStart", "key"], ["holdEnd", "key"]]);
  ({ t, calls } = target({ phase: "explore" }));
  controls.keyDown("KeyQ", false, t);
  controls.keyDown("KeyG", false, t);
  assert.deepEqual(calls, [], "Q and G unused in the field");
  ({ t, calls } = target());
  controls.keyDown("KeyG", true, t);
  assert.deepEqual(calls, [], "auto-repeat does not restart the hold");
  assert.ok(!/KeyR/.test(code("Game.tsx")), "Game.tsx has no KeyR bind (F17)");
  assert.ok(!/\.flee\(/.test(code("Game.tsx")), "Game.tsx never calls flee directly");
});

test("Esc pauses; Esc closes the overwrite confirm, then the save screen", () => {
  let { t, calls } = target();
  controls.keyDown("Escape", false, t);
  assert.deepEqual(calls, [["togglePause"]]);
  ({ t, calls } = target({ phase: "pause", saveMenu: "halted", saveConfirm: 2 }));
  controls.keyDown("Escape", false, t);
  assert.deepEqual(calls, [["cancelConfirm"]]);
  ({ t, calls } = target({ phase: "pause", saveMenu: "halted" }));
  controls.keyDown("Escape", false, t);
  assert.deepEqual(calls, [["closeSaveLoad"]]);
});

test("gamepad: Y = Dose, Start = pause, A holds on Regroup, LB/RB targets, B back", () => {
  const P = controls.PAD;
  let { t, calls } = target();
  controls.padDown(P.Y, t);
  controls.padDown(P.START, t);
  controls.padDown(P.LB, t);
  controls.padDown(P.RB, t);
  assert.deepEqual(calls, [["usePotion"], ["togglePause"], ["cycle", -1], ["cycle", 1]]);
  ({ t, calls } = target({ ringFocus: 4 }));
  controls.padDown(P.A, t);
  controls.padUp(P.A, t);
  assert.deepEqual(calls, [["holdStart", "pad"], ["holdEnd", "pad"]], "A on Regroup is a hold, never a tap");
  ({ t, calls } = target({ ringFocus: 0 }));
  controls.padDown(P.A, t);
  assert.deepEqual(calls, [["abuse"]]);
  ({ t, calls } = target({ spellOpen: true }));
  controls.padDown(P.B, t);
  controls.padDown(P.Y, t);
  assert.deepEqual(calls, [["closeSpells"]]);
  ({ t, calls } = target({ phase: "pause", saveMenu: "title" }));
  controls.padDown(P.START, t);
  assert.deepEqual(calls, [["closeSaveLoad"]]);
  ({ t, calls } = target({ phase: "explore" }));
  controls.padDown(P.Y, t);
  assert.deepEqual(calls, [], "Y Dose only in battle choose");
  assert.equal(controls.stickToRing(0, -1), 0);
  assert.equal(controls.stickToRing(-1, 0), 4);
  assert.equal(controls.stickToRing(0.1, 0.1), null);
});

test("gamepad ring: D-pad right/down moves clockwise, left/up counter-clockwise (GM ruling Dec 12, call 4)", () => {
  const P = controls.PAD;
  const run = (buttons) => {
    const seen = [];
    let focus = 0;
    for (const b of buttons) {
      const { t } = target({ ringFocus: focus, setRingFocus: (i) => { focus = i; seen.push(controls.RING[i]); } });
      controls.padDown(b, t);
    }
    return seen;
  };
  assert.deepEqual(run([P.RIGHT, P.RIGHT, P.RIGHT, P.RIGHT, P.RIGHT]), ["spells", "cover", "switch", "regroup", "abuse"], "right = clockwise, wraps");
  assert.deepEqual(run([P.DOWN, P.DOWN, P.DOWN, P.DOWN, P.DOWN]), ["spells", "cover", "switch", "regroup", "abuse"], "down = clockwise, wraps");
  assert.deepEqual(run([P.LEFT, P.UP]), ["regroup", "switch"], "left/up = counter-clockwise");
  // the stick maps the same way: right of centre selects the right-hand segment (Spells), left selects Regroup
  assert.equal(controls.RING[controls.stickToRing(1, 0)], "spells");
  assert.equal(controls.RING[controls.stickToRing(-1, 0)], "regroup");
});

test("gamepad Spells: D-pad moves the Spells focus, A casts the focused spell, B backs out (GM review F1)", () => {
  const P = controls.PAD;
  let { t, calls } = target({ spellOpen: true });
  controls.padDown(P.DOWN, t);
  controls.padDown(P.RIGHT, t);
  controls.padDown(P.UP, t);
  controls.padDown(P.LEFT, t);
  controls.padDown(P.A, t);
  controls.padDown(P.B, t);
  controls.padDown(P.Y, t);
  assert.deepEqual(calls, [["moveSpell", 1], ["moveSpell", 1], ["moveSpell", -1], ["moveSpell", -1], ["castFocused"], ["closeSpells"]]);
  // outside the Spells list the D-pad still moves the ring and A still acts on the ring
  ({ t, calls } = target({ ringFocus: 0 }));
  controls.padDown(P.DOWN, t);
  controls.padDown(P.A, t);
  assert.deepEqual(calls, [["focus", 1], ["abuse"]]);
  // the save screen over Spells takes priority
  ({ t, calls } = target({ spellOpen: true, saveMenu: "halted" }));
  controls.padDown(P.A, t);
  assert.deepEqual(calls, []);
});

test("store gamepad Spells: focus wraps, A casts and spends divination, a disabled spell is refused", () => {
  reset();
  useGame.getState().start("trial");
  mock.timers.tick(2000);
  sim.x = 4.4; sim.z = -2; sim.safeUntil = 0;
  useGame.setState({ phase: "explore", talk: [] });
  assert.equal(tryEncounter(), true);
  const me = () => { const s = useGame.getState(); return s.fighters.find((f) => f.id === s.queue[0]); };
  assert.equal(useGame.getState().phase, "choose");
  assert.equal(me().id, "warden");
  controls.padDown(controls.PAD.A, { ...useGame.getState(), ringFocus: 1 });
  assert.equal(useGame.getState().spellOpen, true, "pad A on Spells opens the list");
  assert.equal(useGame.getState().spellFocus, 0);
  const list = skillsFor("warden", me().level, false);
  assert.ok(list.length >= 1);
  controls.padDown(controls.PAD.UP, useGame.getState());
  assert.equal(useGame.getState().spellFocus, list.length - 1, "up from the top wraps to the end");
  controls.padDown(controls.PAD.DOWN, useGame.getState());
  assert.equal(useGame.getState().spellFocus, 0, "down wraps back to the top");
  const div0 = me().div;
  assert.ok(div0 >= list[0].cost, "enough divination to cast the first spell");
  controls.padDown(controls.PAD.A, useGame.getState());
  assert.ok(me().div < div0 || useGame.getState().phase !== "choose" || !useGame.getState().spellOpen, "A cast the focused spell");
  assert.equal(useGame.getState().spellOpen, false, "casting closes the Spells list");
});

test("store gamepad Spells: A on a spell the hero cannot afford does not cast (same as the disabled button)", () => {
  reset();
  useGame.getState().start("trial");
  mock.timers.tick(2000);
  sim.x = 4.4; sim.z = -2; sim.safeUntil = 0;
  useGame.setState({ phase: "explore", talk: [] });
  assert.equal(tryEncounter(), true);
  const s0 = useGame.getState();
  const fighters = s0.fighters.map((f) => (f.id === "warden" ? { ...f, div: 0 } : f));
  useGame.setState({ fighters });
  useGame.getState().openSpells();
  controls.padDown(controls.PAD.A, useGame.getState());
  const s = useGame.getState();
  assert.equal(s.spellOpen, true, "nothing cast");
  assert.equal(s.fighters.find((f) => f.id === "warden").div, 0);
  controls.padDown(controls.PAD.B, useGame.getState());
  assert.equal(useGame.getState().spellOpen, false, "B backs out");
});

test("Spells panel marks the pad focus", () => {
  const ui = code("ui.tsx");
  const sp = ui.slice(ui.indexOf("function Spells("), ui.indexOf("function useQteShown"));
  assert.ok(/s\.spellFocus\)/.test(sp) && /data-pad-focus=/.test(sp), "Spells panel shows which spell the pad focuses");
});

test("ring has exactly five segments, 'Abuse Now' label, no Halt or Dose on it", () => {
  assert.deepEqual([...controls.RING], ["abuse", "spells", "cover", "switch", "regroup"]);
  assert.equal(controls.RING_LABELS.abuse, "Abuse Now");
  assert.equal(controls.RING_KEYS.regroup, "G");
  const ui = code("ui.tsx");
  const actions = body(ui, "function Actions()");
  const ringStart = actions.indexOf("data-ring ");
  const ringEnd = actions.indexOf("</svg>", ringStart);
  assert.ok(ringStart > 0 && ringEnd > ringStart, "ring markup found");
  const ring = actions.slice(ringStart, ringEnd);
  assert.ok(/RING\.map\(/.test(ring), "segments come from RING");
  assert.ok(!/Halt|data-halt|togglePause|pause\b/.test(ring), "Halt is not inside the ring");
  assert.ok(!/data-dose|usePotion|\bdose\b/.test(ring), "Dose is not inside the ring");
  assert.ok(actions.indexOf("data-halt") > ringEnd, "Halt rendered after (outside) the ring");
  assert.ok(/onClick=\{pause\}/.test(actions.slice(actions.indexOf("data-halt") - 20)), "Halt button calls pause");
  assert.ok(/min-h-12/.test(actions), "Halt/Dose keep the 48 px touch height");
  assert.ok(!/\bflee\b/.test(ui), "ui.tsx never wires flee directly (Regroup is hold-only)");
});

// ======================= store.ts wiring (static) =======================
test("store wiring: writers, Retry, Continue and Halted Save routes", () => {
  const st = code("store.ts");
  // store.ts must not touch save keys directly (saves.ts owns them); the
  // only localStorage it may use is the QTE-extended accessibility toggle
  assert.ok(!/rich-integrity-v1/.test(st), "store.ts no longer touches the old save key directly");
  assert.ok(!/localStorage\?\.(getItem|setItem)\((?!QTE_EXTENDED_KEY)/.test(st), "only QTE_EXTENDED_KEY in store localStorage");
  assert.ok(/writeAuto\(/.test(body(st, "function checkpoint(")), "checkpoint() -> autosave");
  assert.ok(/checkpoint\(true\)/.test(body(st, "start: (dose) =>")), "start() still checkpoints (autosave)");
  const exit = body(st, "export function tryExit()");
  assert.ok(/writeAuto\(save\)/.test(exit) && !/writeSlot/.test(exit), "region entrance -> autosave");
  const man = body(st, "manualSave: (slot) =>");
  assert.ok(/writeSlot\(slot,/.test(man) && !/writeAuto|checkpoint\(/.test(man), "manual Save -> chosen slot only");
  const retry = body(st, "retry: () => {");
  assert.ok(/newestSave\(\)/.test(retry) && /start\(get\(\)\.dose\)/.test(retry), "Retry newest / start(dose)");
  assert.ok(!/readAt\(\s*(0|1|2|"auto")/.test(retry), "Retry never reads a fixed row");
  assert.ok(/writeAuto\(save\);/.test(retry) && !/writeAt\(|writeSlot\(/.test(retry), "Retry writes Dose lost to the autosave, never a manual slot");
  assert.ok(/openSaveLoad\("title"\)/.test(body(st, "continueSave: () => {")), "Title Continue opens the save/load screen");
  const ui = code("ui.tsx");
  const pauseMenu = body(ui, "function PauseMenu()");
  assert.ok(/s\.openSaveLoad\)/.test(pauseMenu) && /save\("halted"\)/.test(pauseMenu), "Halted Save opens the save/load screen");
  assert.ok(!/manualSave/.test(pauseMenu), "Halted Save no longer writes immediately");
  const title = body(ui, "function Title()");
  assert.ok(/s\.continueSave\)/.test(title) && /onClick=\{cont\}/.test(title), "Title Continue button -> continueSave");
  assert.ok(/<SaveLoadGate \/>/.test(ui), "save/load screen mounted");
});

// ======================= store.ts behaviour (runtime) =======================
const { useGame, tryExit, tryEncounter } = await import(G("store.ts"));
const { skillsFor } = await import(G("data.ts"));
const { sim } = await import(G("sim.ts"));
mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });

const { CRITICAL_ASSETS } = await import(G("assetGate.ts"));
function reset() {
  LS.clear();
  useGame.setState({ phase: "title", saveMenu: null, saveConfirm: null, regroupHold: null, spellOpen: false });
  // open the Start/timer gate the way the scene probes do: every critical
  // asset reports loaded for the current generation
  const st = useGame.getState();
  for (const id of CRITICAL_ASSETS) st.reportCriticalLoaded(id, st.assetsRetry);
  assert.equal(useGame.getState().assetsReady, true, "gate open for store tests");
}

test("start(): writes the autosave row only, at the start checkpoint", () => {
  reset();
  useGame.getState().start("trial");
  assert.ok(LS.getItem(saves.AUTO_KEY));
  for (const k of saves.SLOT_KEYS) assert.equal(LS.getItem(k), null);
  assert.equal(useGame.getState().hasSave, true);
  mock.timers.tick(2000);
});

test("region entrance (tryExit): writes the autosave row, manual slots untouched", () => {
  reset();
  useGame.getState().start("trial");
  mock.timers.tick(2000);
  useGame.getState().manualSave(1);
  const slotBefore = LS.getItem(saves.SLOT_KEYS[1]);
  mock.timers.tick(1000);
  useGame.setState({ phase: "explore", region: "forest", flags: { ...useGame.getState().flags, vines: true }, defeated: ["f-beast"] });
  sim.z = -30;
  tryExit();
  const auto = saves.readAt("auto", LS);
  assert.equal(auto.region, "pond");
  assert.equal(auto.z, 11);
  assert.equal(LS.getItem(saves.SLOT_KEYS[1]), slotBefore);
  mock.timers.tick(3000);
});

test("manual Save: chosen slot only; cannot write the autosave; confirm on occupied slots", () => {
  reset();
  useGame.getState().start("trial");
  mock.timers.tick(2000);
  const autoBefore = LS.getItem(saves.AUTO_KEY);
  for (const bad of [3, -1, "auto"]) useGame.getState().manualSave(bad);
  assert.equal(LS.getItem(saves.AUTO_KEY), autoBefore);
  useGame.setState({ phase: "pause" });
  useGame.getState().openSaveLoad("halted");
  useGame.getState().requestSave(0);
  assert.ok(LS.getItem(saves.SLOT_KEYS[0]), "empty slot saves immediately");
  assert.equal(useGame.getState().saveConfirm, null);
  const first = LS.getItem(saves.SLOT_KEYS[0]);
  mock.timers.tick(1000);
  useGame.getState().requestSave(0);
  assert.equal(useGame.getState().saveConfirm, 0, "occupied slot asks first");
  assert.equal(LS.getItem(saves.SLOT_KEYS[0]), first);
  useGame.getState().cancelSaveConfirm();
  assert.equal(LS.getItem(saves.SLOT_KEYS[0]), first);
  useGame.getState().requestSave(0);
  useGame.getState().confirmOverwrite();
  assert.notEqual(LS.getItem(saves.SLOT_KEYS[0]), first);
  assert.equal(LS.getItem(saves.AUTO_KEY), autoBefore, "autosave untouched by manual saves");
  useGame.getState().closeSaveLoad();
  useGame.getState().openSaveLoad("title");
  const before = LS.getItem(saves.SLOT_KEYS[2]);
  useGame.getState().requestSave(2);
  assert.equal(LS.getItem(saves.SLOT_KEYS[2]), before, "no saving from the Title (load-only) entry");
});

test("Retry loads the most recently written row; none -> start(dose)", () => {
  reset();
  useGame.setState({ dose: "full" });
  useGame.getState().retry();
  assert.equal(useGame.getState().phase, "explore");
  assert.equal(useGame.getState().region, "forest");
  assert.equal(useGame.getState().durationMs, 300 * 60 * 1000, "fallback start(dose) kept the dose");
  mock.timers.tick(2000);
  LS.clear();
  saves.writeAuto(sampleSave({ region: "pond" }), Date.now() - 5000, LS);
  saves.writeSlot(2, sampleSave({ region: "castle" }), Date.now() - 1000, LS);
  saves.writeSlot(0, sampleSave({ region: "grass" }), Date.now() - 9000, LS);
  useGame.setState({ phase: "gameover" });
  useGame.getState().retry();
  assert.equal(useGame.getState().region, "castle");
  // v2 (GM review Dec 12, call 2): the "Dose lost" write-back goes to the autosave row only
  assert.equal(saves.readAt(2, LS).marks.includes("Dose lost"), false);
  assert.ok(saves.readAt("auto", LS).marks.includes("Dose lost"));
  assert.equal(saves.readAt("auto", LS).region, "castle", "autosave now holds the retried state");
});

test("Retry write-back never rewrites the player's manual slot it loaded from (GM Dec 12, call 2)", () => {
  reset();
  saves.writeAuto(sampleSave({ region: "pond" }), Date.now() - 5000, LS);
  saves.writeSlot(2, sampleSave({ region: "castle", remainingMs: 777000 }), Date.now() - 1000, LS);
  saves.writeSlot(0, sampleSave({ region: "grass" }), Date.now() - 9000, LS);
  const before = [0, 1, 2].map((i) => LS.getItem(saves.SLOT_KEYS[i]));
  useGame.setState({ phase: "gameover" });
  useGame.getState().retry();
  assert.equal(useGame.getState().region, "castle", "loaded the newest manual slot");
  assert.equal(useGame.getState().remainingMs, 777000);
  const after = [0, 1, 2].map((i) => LS.getItem(saves.SLOT_KEYS[i]));
  assert.deepEqual(after, before, "all three manual slots byte-identical after Retry");
  const auto = saves.readAt("auto", LS);
  assert.equal(auto.region, "castle");
  assert.equal(auto.remainingMs, 777000);
  assert.ok(auto.marks.includes("Dose lost"), "autosave row carries Dose lost");
  // a second loss straight after: Retry now loads the (newest) autosave, slots still untouched
  mock.timers.tick(1000);
  useGame.setState({ phase: "gameover" });
  useGame.getState().retry();
  assert.deepEqual([0, 1, 2].map((i) => LS.getItem(saves.SLOT_KEYS[i])), before);
  assert.equal(useGame.getState().region, "castle");
});

test("Retry of a migrated old save (in slot 1) writes Dose lost to the autosave only", () => {
  reset();
  LS.setItem(saves.LEGACY_KEY, JSON.stringify(sampleSave({ region: "grass" })));
  useGame.getState().boot();
  const slotBefore = LS.getItem(saves.SLOT_KEYS[0]);
  useGame.setState({ phase: "gameover" });
  useGame.getState().retry();
  assert.equal(useGame.getState().region, "grass");
  assert.equal(LS.getItem(saves.SLOT_KEYS[0]), slotBefore);
  assert.ok(saves.readAt("auto", LS).marks.includes("Dose lost"));
});

test("Title Continue opens the save/load screen (does not load at once); Load works", () => {
  reset();
  saves.writeSlot(1, sampleSave({ region: "grass" }), Date.now(), LS);
  useGame.getState().boot();
  assert.equal(useGame.getState().hasSave, true);
  useGame.getState().continueSave();
  assert.equal(useGame.getState().saveMenu, "title");
  assert.equal(useGame.getState().phase, "title", "still on Title until a row is loaded");
  useGame.getState().loadFrom(1);
  assert.equal(useGame.getState().phase, "explore");
  assert.equal(useGame.getState().region, "grass");
  assert.equal(useGame.getState().saveMenu, null);
});

test("boot migrates an old one-key save without data loss", () => {
  reset();
  const old = sampleSave({ region: "castle", remainingMs: 123456 });
  LS.setItem(saves.LEGACY_KEY, JSON.stringify(old));
  useGame.getState().boot();
  assert.equal(LS.getItem(saves.LEGACY_KEY), null);
  assert.equal(useGame.getState().hasSave, true);
  assert.equal(useGame.getState().saves.slots[0].remainingMs, 123456);
  useGame.getState().continueSave();
  useGame.getState().loadFrom(0);
  assert.equal(useGame.getState().region, "castle");
  assert.equal(useGame.getState().remainingMs, 123456);
});

test("store Regroup: release before 0.5 s does nothing; 0.5 s hold regroups", () => {
  reset();
  let fled = 0;
  useGame.setState({ phase: "choose", spellOpen: false, saveMenu: null, flee: () => { fled++; } });
  useGame.getState().holdRegroupStart("key");
  assert.equal(useGame.getState().regroupHold, "key");
  mock.timers.tick(499);
  useGame.getState().holdRegroupEnd("key");
  mock.timers.tick(1000);
  assert.equal(fled, 0);
  useGame.getState().holdRegroupStart("touch");
  mock.timers.tick(500);
  assert.equal(fled, 1);
  useGame.getState().holdRegroupStart("pad");
  useGame.getState().togglePause();
  mock.timers.tick(1000);
  assert.equal(fled, 1, "pausing cancels a hold");
  useGame.setState({ phase: "explore" });
  useGame.getState().holdRegroupStart("key");
  mock.timers.tick(1000);
  assert.equal(fled, 1, "no hold outside battle choose");
});

// ======================= v3.1 (GM rulings, Dec 12) =======================
// Ruling 1: a Pusher combo hold left over from a paused or running fight must not survive
// loadFrom, retry or toTitle. holdDone is module-private, so these tests observe it: a stale one
// would resume the old turn (phase "qte") instead of the normal enemy-turn path (phase "choose").
const { tickSimTimers } = await import(G("sim.ts"));

function stageComboHold() {
  reset();
  useGame.getState().start("trial");
  mock.timers.tick(2000);
  sim.x = 4.4; sim.z = -2; sim.safeUntil = 0;
  useGame.setState({ phase: "explore", talk: [] });
  assert.equal(tryEncounter(), true);
  const s0 = useGame.getState();
  assert.ok(s0.queue.includes("pusher"), "Pusher is in the fight");
  useGame.setState({ queue: ["pusher", ...s0.queue.filter((id) => id !== "pusher")] });
  useGame.getState().abuse();
  const s = useGame.getState();
  assert.equal(s.phase, "enemy", "Pusher's combo holds the turn in phase enemy");
  return { fighters: s.fighters, queue: s.queue };
}
/** back into a paused battle turn, then resume: a stale holdDone finishes the old turn -> "qte" */
function resumeAfter(snap) {
  useGame.setState({ phase: "pause", pausedFrom: "enemy", fighters: snap.fighters, queue: snap.queue, saveMenu: null });
  useGame.getState().togglePause();
  mock.timers.tick(500);
  return useGame.getState().phase;
}
/** the combo's sim-clock timers must be gone too: run the sim clock past the whole string */
function simTimersGone(snap) {
  useGame.setState({ phase: "enemy", fighters: snap.fighters, queue: snap.queue });
  const c = sim.clock;
  sim.clock = c + 60;
  tickSimTimers();
  sim.clock = c;
  return useGame.getState().phase === "enemy" && useGame.getState().fighters === snap.fighters;
}
const COMBO_PATHS = {
  loadFrom: () => { saves.writeAuto(sampleSave({ region: "pond" }), Date.now(), LS); useGame.getState().loadFrom("auto"); },
  retry: () => { saves.writeAuto(sampleSave({ region: "pond" }), Date.now(), LS); useGame.setState({ phase: "gameover" }); useGame.getState().retry(); },
  toTitle: () => { useGame.getState().toTitle(); },
};
for (const [name, run] of Object.entries(COMBO_PATHS)) {
  test("v3.1 " + name + " drops a Pusher combo hold (paused fight resumes normally, sim timers cleared)", () => {
    // 1) paused mid-combo, then the path runs
    let snap = stageComboHold();
    useGame.getState().togglePause();
    assert.equal(useGame.getState().phase, "pause");
    run();
    assert.equal(resumeAfter(snap), "choose", name + ": a stale holdDone resumed the old turn (qte)");
    // 2) not paused: the combo's sim timers are still queued when the path runs
    snap = stageComboHold();
    run();
    assert.ok(simTimersGone(snap), name + ": a combo sim timer survived and fired");
    mock.timers.tick(2000);
  });
}
test("v3.1 the store source resets holdDone in loadFrom, retry and toTitle", () => {
  const st = code("store.ts");
  for (const m of ["loadFrom: (where) => {", "toTitle: () => {", "retry: () => {"]) {
    const b = body(st, m);
    assert.ok(/holdDone = null;/.test(b) && /clearTimers\(\);/.test(b), m + " clears timers and holdDone");
  }
});

// Ruling 2: one-time sound hint on the Title (local state; nothing new in the store)
test("v3.1 Title shows a one-time 'Press any key or tap for sound' hint until a key or tap unlocks audio", () => {
  const ui = code("ui.tsx");
  assert.ok(/<SoundHint \/>/.test(body(ui, "function Title()")), "Title renders the hint");
  const hint = body(ui, "function SoundHint()");
  assert.ok(/Press any key or tap for sound/.test(hint));
  assert.ok(/addEventListener\("pointerdown"/.test(hint) && /addEventListener\("keydown"/.test(hint), "dismissed by a tap or a key press");
  assert.ok(/removeEventListener\("pointerdown"/.test(hint) && /removeEventListener\("keydown"/.test(hint), "listeners are removed");
  assert.ok(!/useGame|setState|\bset\(/.test(hint), "no store state for the hint");
  assert.ok(/let soundUnlocked = false;/.test(ui), "once unlocked it stays dismissed on later Title visits");
  assert.ok(!/addEventListener\("gamepadconnected"|getGamepads/.test(hint), "a gamepad press never counts as unlocking");
});
