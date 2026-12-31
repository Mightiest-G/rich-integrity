// Rich Integrity Dec 28 second-playtest fixes:
// asset gate (failed asset / Retry / stand-ins), first-fight balance,
// Pusher join-blend frame timing, QTE cue wiring, save round-trip.
// Run: node --experimental-strip-types --test tests/ri/ri-dec28.test.mjs
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const G = (f) => path.join(ROOT, "src/game", f);

class MemStorage {
  constructor() {
    this.m = new Map();
  }
  getItem(k) {
    return this.m.has(k) ? this.m.get(k) : null;
  }
  setItem(k, v) {
    this.m.set(k, String(v));
  }
  removeItem(k) {
    this.m.delete(k);
  }
  clear() {
    this.m.clear();
  }
}
const LS = new MemStorage();
Object.defineProperty(globalThis, "localStorage", {
  value: LS,
  configurable: true,
  writable: true,
});
if (typeof globalThis.window === "undefined") globalThis.window = globalThis;
if (typeof globalThis.requestAnimationFrame === "undefined")
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 16);

const gate = await import(G("assetGate.ts"));
const saves = await import(G("saves.ts"));
const { useGame } = await import(G("store.ts"));
const { sim, joinBlendEase, shouldArmJoinBlend, PUSHER_COMBO } = await import(G("sim.ts"));
const { ENCOUNTERS, EMPTY_FLAGS } = await import(G("data.ts"));
const { enemyBuild, heroFighter, strike } = await import(G("stats.ts"));
const { qteCueFreq } = await import(G("audio.ts"));
mock.timers.enable({ apis: ["setTimeout", "Date"], now: 2_000_000 });

function code(file) {
  return readFileSync(G(file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((l) => l.replace(/(^|[^:"'`])\/\/.*$/, "$1"))
    .join("\n");
}

function freshGateState() {
  LS.clear();
  useGame.setState({
    phase: "title",
    assetsGate: gate.freshAssetGate(0),
    assetsReady: false,
    assetsRetry: 0,
    assetsError: null,
    saveMenu: null,
    fighters: [],
    queue: [],
  });
}
function reportAllLoaded(gen) {
  const st = useGame.getState();
  for (const id of gate.CRITICAL_ASSETS) st.reportCriticalLoaded(id, gen);
}

// ======================= asset gate =======================

test("gate: one failed critical asset does not ungate Start/timer, even when the rest load", () => {
  freshGateState();
  const st = useGame.getState();
  st.reportCriticalFailed("warden", 0);
  for (const id of gate.CRITICAL_ASSETS) if (id !== "warden") st.reportCriticalLoaded(id, 0);
  assert.equal(useGame.getState().assetsReady, false, "gate stays closed after a critical failure");
  assert.equal(gate.assetGateSettled(useGame.getState().assetsGate), true);
  assert.deepEqual(gate.failedCritical(useGame.getState().assetsGate), ["warden"]);

  useGame.getState().start("trial");
  assert.equal(useGame.getState().phase, "title", "Start is gated");

  // timer gated too: even in explore the watch must not move
  useGame.setState({ phase: "explore", remainingMs: 1_200_000, durationMs: 1_200_000 });
  useGame.getState().tick(5);
  assert.equal(useGame.getState().remainingMs, 1_200_000, "watch timer is gated");

  // Load and game-over Retry are gated the same way
  saves.writeSlot(
    0,
    {
      v: 1,
      region: "pond",
      party: {
        warden: { level: 5, xp: 0, vigor: 200, div: 90 },
        pusher: { level: 5, xp: 0, vigor: 300, div: 100 },
        trippy: { level: 5, xp: 0, vigor: 500, div: 200 },
      },
      items: { potion: 1, antidote: 0 },
      flags: { ...EMPTY_FLAGS },
      defeated: [],
      marks: [],
      remainingMs: 900_000,
      durationMs: 1_200_000,
      dose: "trial",
      x: 0,
      z: 11,
      yaw: 0,
      contrast: false,
    },
    Date.now(),
    LS,
  );
  useGame.setState({ phase: "title" });
  useGame.getState().loadFrom(0);
  assert.equal(useGame.getState().phase, "title", "Load is gated");
  useGame.setState({ phase: "gameover" });
  useGame.getState().retry();
  assert.equal(useGame.getState().phase, "gameover", "game-over Retry is gated");
});

test("gate: stand-ins choice only opens the gate after a failure, then Start works", () => {
  freshGateState();
  useGame.getState().playWithStandIns();
  assert.equal(useGame.getState().assetsReady, false, "no degraded shortcut before any failure");
  const st = useGame.getState();
  st.reportCriticalFailed("sword", 0);
  useGame.getState().playWithStandIns();
  assert.equal(useGame.getState().assetsReady, true, "explicit stand-ins choice opens the gate");
  useGame.getState().start("trial");
  assert.equal(useGame.getState().phase, "explore");
  mock.timers.tick(2000);
});

test("gate: Retry disables Start immediately and ignores stale-generation reports", () => {
  freshGateState();
  reportAllLoaded(0);
  assert.equal(useGame.getState().assetsReady, true);
  useGame.getState().retryAssets();
  const st = useGame.getState();
  assert.equal(st.assetsReady, false, "Retry re-gates at once");
  assert.equal(st.assetsRetry, 1);
  st.start("trial");
  assert.equal(useGame.getState().phase, "title", "Start disabled during retry");
  // loaders from the old generation cannot ungate the new one
  reportAllLoaded(0);
  assert.equal(useGame.getState().assetsReady, false, "stale reports ignored");
  reportAllLoaded(1);
  assert.equal(useGame.getState().assetsReady, true, "new generation loads ungate");
  useGame.getState().start("trial");
  assert.equal(useGame.getState().phase, "explore");
  mock.timers.tick(2000);
});

test("gate wiring: boundaries/probes report, decoder bundled not gated, nothing ungates directly; banner offers stand-ins", () => {
  const scene = code("scene.tsx");
  assert.ok(!/setAssetsReady/.test(scene), "scene never ungates directly");
  assert.match(scene, /reportCriticalFailed\(this\.props\.critical\.id/);
  assert.match(scene, /reportCriticalLoaded\(id, generation\)/);
  // Dec 30 better route: decoder is bundled, never a gate asset/report
  assert.doesNotMatch(scene, /reportCritical(\.Loaded|Failed)\("decoder"/);
  assert.ok(!gate.CRITICAL_ASSETS.includes("decoder"));
  const ui = code("ui.tsx");
  assert.match(ui, /Play with stand-ins/);
  assert.match(ui, /playWithStandIns/);
  const store = code("store.ts");
  assert.match(store, /retryAssetGate\(get\(\)\.assetsGate\)/);
  assert.match(store, /assetsReady: false, assetsRetry: gate\.generation/);
});

// ======================= first fight balance =======================

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("first fight: imps act and damage the party but cannot wipe it (basic attacks, chain-first worst case)", () => {
  const enc = ENCOUNTERS.forest.find((e) => e.id === "f-imps");
  assert.equal(enc.foes.length, 3, "forest group of 3");
  const imp = enemyBuild("imp", 5);
  const pusher = heroFighter("pusher", 5, 9999, 9999, EMPTY_FLAGS);
  const trippy = heroFighter("trippy", 5, 9999, 9999, EMPTY_FLAGS);
  assert.ok(
    imp.agi < pusher.agi && imp.agi > trippy.agi,
    `imp agi ${imp.agi} acts between Pusher and Trippy`,
  );

  const realRandom = Math.random;
  Math.random = mulberry(20261228);
  try {
    const N = 4000;
    let dmg = 0,
      zero = 0,
      rounds = 0,
      enemyTurns = 0,
      wipes = 0,
      maxDmg = 0;
    for (let n = 0; n < N; n++) {
      const party = ["warden", "pusher", "trippy"].map((id) =>
        heroFighter(id, 5, 9999, 9999, EMPTY_FLAGS),
      );
      const foes = enc.foes.map((f) => enemyBuild(f.kind, f.level));
      let d = 0,
        r = 0;
      while (foes.some((f) => f.vigor > 0) && party.some((f) => f.vigor > 0) && r < 20) {
        r++;
        // worst case for toothlessness: chain QTE always succeeds, all heroes first
        for (const me of party) {
          if (me.vigor <= 0) continue;
          const t = foes.filter((f) => f.vigor > 0).sort((a, b) => a.vigor - b.vigor)[0];
          if (!t) break;
          if (me.kind === "pusher") {
            for (const h of PUSHER_COMBO) {
              if (t.vigor <= 0) break;
              strike(me, t, h.mult, { pool: 0 }, null);
            }
          } else strike(me, t, 1, { pool: 0 }, null);
        }
        for (const me of foes) {
          if (me.vigor <= 0) continue;
          enemyTurns++;
          const t = party
            .filter((f) => f.vigor > 0)
            .sort((a, b) => a.vigor / a.vigorMax - b.vigor / b.vigorMax)[0];
          if (!t) break;
          const before = t.vigor;
          strike(me, t, 1, { pool: 0 }, party[2]);
          d += before - t.vigor;
        }
      }
      dmg += d;
      if (d === 0) zero++;
      rounds += r;
      maxDmg = Math.max(maxDmg, d);
      if (!party.some((f) => f.vigor > 0)) wipes++;
    }
    const avg = dmg / N;
    assert.ok(avg >= 12, `avg party damage ${avg.toFixed(1)} (was ~7 with 2 imps, 0 in playtest)`);
    assert.ok(zero / N <= 0.08, `zero-damage fights ${((100 * zero) / N).toFixed(1)}%`);
    assert.ok(enemyTurns / N >= 1.5, `enemy turns per fight ${(enemyTurns / N).toFixed(2)}`);
    assert.ok(rounds / N <= 3.5, `avg rounds ${(rounds / N).toFixed(2)}`);
    assert.equal(wipes, 0, "first fight cannot wipe a fresh party");
    assert.ok(maxDmg < 200, `max damage ${maxDmg} stays fair vs 1139 party vigor`);
  } finally {
    Math.random = realRandom;
  }
});

// ======================= Pusher join blend =======================

test("pusher join: blend arms the frame after the switch; offset decays without a 1-frame pop", () => {
  assert.equal(
    shouldArmJoinBlend(10, 10),
    false,
    "switch frame: mixer has not sampled the new cut yet",
  );
  assert.equal(
    shouldArmJoinBlend(10, 11),
    true,
    "next frame: arm against the switch frame's final pose",
  );
  assert.equal(joinBlendEase(0), 0);
  assert.equal(joinBlendEase(1), 1);
  let prev = 0;
  for (let i = 1; i <= 60; i++) {
    const e = joinBlendEase(i / 60);
    assert.ok(e >= prev, "ease monotonic");
    prev = e;
  }
  // frame sim: 140deg join offset (Slash1->Slash2 hips), longest blend 0.5s at 60fps.
  // First blended frame repeats the previous pose (delta 0); every later
  // frame moves only the ease step of the offset, never the whole pop.
  const offsetDeg = 140,
    dur = 0.5,
    dt = 1 / 60;
  let lastAngle = offsetDeg,
    maxStep = 0;
  for (let f = 0; f <= Math.ceil(dur / dt); f++) {
    const angle = offsetDeg * (1 - joinBlendEase((f * dt) / dur));
    if (f > 0) maxStep = Math.max(maxStep, Math.abs(lastAngle - angle));
    lastAngle = angle;
  }
  assert.equal(lastAngle, 0, "offset fully unwound by blend end");
  assert.ok(
    maxStep < 10,
    `max per-frame step ${maxStep.toFixed(1)}deg (unblended pop would be 140deg)`,
  );
  const scene = code("scene.tsx");
  assert.match(
    scene,
    /pendingJoin\.current = \{ seq, ci: comboIndex\(want\), frame: sim\.frames \}/,
  );
  assert.match(scene, /shouldArmJoinBlend\(pending\.frame, sim\.frames\)/);
});

// ======================= QTE / audio wiring =======================

test("qte cues: distinct ascending pitch per digit; field-QTE steps update the cue digit", () => {
  const freqs = [1, 2, 3, 4].map(qteCueFreq);
  assert.equal(new Set(freqs).size, 4);
  assert.deepEqual(
    freqs,
    [...freqs].sort((a, b) => a - b),
    "ascending",
  );
  freshGateState();
  reportAllLoaded(0);
  useGame.setState({
    phase: "fieldqte",
    field: { id: "fish", step: 0, steps: 3, digit: 2 },
    qteDigit: 2,
  });
  useGame.getState().answerQte(2);
  const st = useGame.getState();
  assert.equal(st.phase, "fieldqte");
  assert.equal(st.qteDigit, st.field.digit, "cue pitch follows the new field digit, not step 1's");
  const ui = code("ui.tsx");
  assert.match(ui, /playQteCue\(digit\)/, "cue fired per prompt");
  assert.ok(
    (ui.match(/aria-live="assertive"/g) ?? []).length >= 2,
    "chain + field prompts announced",
  );
  assert.match(ui, /Longer reaction time/, "longer-window toggle kept");
  const audio = code("audio.ts");
  assert.match(audio, /pending\.delete\(url\)/, "failed audio loads can retry");
  assert.match(audio, /READY_CAP_BYTES/, "decoded-audio LRU cap kept");
});

// ======================= save round-trip =======================

test("save round-trip: write/read field-for-field; store save -> scramble -> load restores state", () => {
  const save = {
    v: 1,
    region: "grass",
    party: {
      warden: { level: 9, xp: 12, vigor: 210, div: 80 },
      pusher: { level: 9, xp: 12, vigor: 280, div: 60 },
      trippy: { level: 8, xp: 3, vigor: 430, div: 150 },
    },
    items: { potion: 2, antidote: 3 },
    flags: {
      ...EMPTY_FLAGS,
      vines: true,
      fungi: true,
      intro: true,
      pondTalk: true,
      grannyGift: true,
    },
    defeated: ["f-imps", "f-spore", "f-beast"],
    marks: ["forest cleared"],
    remainingMs: 654_321,
    durationMs: 1_200_000,
    dose: "trial",
    x: 1.25,
    z: -4.5,
    yaw: 0.75,
    contrast: true,
  };
  const st = new MemStorage();
  const written = saves.writeSlot(1, save, 123_456, st);
  const back = saves.readAt(1, st);
  const { savedAt, seq, ...rest } = back;
  assert.deepEqual(rest, save, "slot round-trips field-for-field");
  assert.equal(savedAt, 123_456);
  assert.ok(seq >= 1);
  assert.equal(written.seq, seq);
  // corrupt/partial rows are rejected or normalized, never crash the load
  assert.equal(saves.parseSave(JSON.stringify({ ...save, region: "moon" })), null);
  assert.equal(
    saves.parseSave(JSON.stringify({ ...save, party: { warden: save.party.warden } })),
    null,
  );
  const partial = saves.parseSave(
    JSON.stringify({ v: 1, region: "pond", party: save.party, remainingMs: 5, durationMs: 10 }),
  );
  assert.deepEqual(partial.items, { potion: 0, antidote: 0 });
  assert.deepEqual(partial.defeated, []);

  // store level: save, scramble everything, load, compare
  freshGateState();
  reportAllLoaded(0);
  useGame.getState().start("trial");
  mock.timers.tick(2000);
  useGame.setState({
    region: "grass",
    party: save.party,
    items: save.items,
    flags: save.flags,
    defeated: save.defeated,
    marks: save.marks,
    remainingMs: save.remainingMs,
    durationMs: save.durationMs,
    contrast: true,
  });
  sim.x = save.x;
  sim.z = save.z;
  sim.yaw = save.yaw;
  useGame.getState().manualSave(2);
  useGame.setState({
    region: "forest",
    remainingMs: 1_200_000,
    contrast: false,
    party: {
      warden: { level: 5, xp: 0, vigor: 1, div: 1 },
      pusher: { level: 5, xp: 0, vigor: 1, div: 1 },
      trippy: { level: 5, xp: 0, vigor: 1, div: 1 },
    },
    items: { potion: 0, antidote: 0 },
    defeated: [],
    marks: [],
    shield: 99,
    shieldTurns: 3,
    encounterId: "f-imps",
    field: { id: "fish", step: 1, steps: 3, digit: 1 },
  });
  sim.x = 0;
  sim.z = 11;
  sim.yaw = 0;
  useGame.getState().loadFrom(2);
  const s = useGame.getState();
  assert.equal(s.phase, "explore");
  assert.equal(s.region, "grass");
  assert.deepEqual(s.party, save.party);
  assert.deepEqual(s.items, save.items);
  assert.deepEqual(s.flags, save.flags);
  assert.deepEqual(s.defeated, save.defeated);
  assert.deepEqual(s.marks, save.marks);
  assert.equal(s.remainingMs, save.remainingMs);
  assert.equal(s.contrast, true);
  assert.equal(sim.x, save.x);
  assert.equal(sim.z, save.z);
  assert.equal(sim.yaw, save.yaw);
  assert.equal(s.shield, 0, "transient battle state reset on load");
  assert.equal(s.encounterId, null);
  assert.equal(s.field, null);
  // watch resumes from the loaded value, not a stale precise clock
  s.tick(1);
  assert.ok(useGame.getState().remainingMs < save.remainingMs, "timer ticks after load");
  assert.ok(useGame.getState().remainingMs > save.remainingMs - 2000);
});

test("debug hooks stay dev-only", () => {
  const scene = readFileSync(G("scene.tsx"), "utf8");
  for (const m of scene.matchAll(/window\.__(partyReady|controlsTest)/g)) {
    const before = scene.slice(Math.max(0, m.index - 60), m.index);
    assert.match(before, /import\.meta\.env\.DEV/, `${m[0]} gated to DEV`);
  }
});
