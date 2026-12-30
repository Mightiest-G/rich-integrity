// Rich Integrity Dec 28 sixth-playtest fixes:
// pause-potion revive rejoins the turn queue and acts (ahead of a pending
// enemy), mobile LOOK no longer overlaps the title, Esc closes the Start
// confirm, watch/QTE/enemy timers are sub-1fps aware.
// Run: node --experimental-strip-types --test tests/ri/ri-dec28-sixth.test.mjs
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const G = (f) => path.join(ROOT, "src/game", f);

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
if (typeof globalThis.requestAnimationFrame === "undefined")
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 16);

const { useGame, tryEncounter } = await import(G("store.ts"));
const { sim, watchDelta, timerFramesReady } = await import(G("sim.ts"));
const { CRITICAL_ASSETS } = await import(G("assetGate.ts"));
mock.timers.enable({ apis: ["setTimeout", "Date"], now: 7_000_000 });
Math.random = () => 0.5;

function stageBattle() {
  LS.clear();
  useGame.setState({ phase: "title", saveMenu: null, saveConfirm: null, regroupHold: null, spellOpen: false, autoPaused: false });
  const st = useGame.getState();
  for (const id of CRITICAL_ASSETS) st.reportCriticalLoaded(id, st.assetsRetry);
  assert.equal(useGame.getState().assetsReady, true);
  useGame.getState().start("trial");
  mock.timers.tick(2000);
  sim.x = 4.4; sim.z = -2; sim.safeUntil = 0;
  useGame.setState({ phase: "explore", talk: [] });
  assert.equal(tryEncounter(), true);
  mock.timers.tick(100);
  assert.ok(useGame.getState().fighters.some((f) => f.side === "party"));
}

/** Down warden, remove them from the queue (as syncQueue does), pause. */
function downWardenPaused(pausedFrom) {
  const s = useGame.getState();
  const enemy = s.fighters.find((f) => f.side === "enemy");
  const others = s.queue.filter((id) => id !== "warden" && id !== enemy.id);
  useGame.setState({
    fighters: s.fighters.map((f) => (f.id === "warden" ? { ...f, vigor: 0 } : f)),
    queue: pausedFrom === "enemy" ? [enemy.id, ...others] : [...others, enemy.id],
    phase: "pause",
    pausedFrom,
  });
  return enemy;
}

test("pause-potion revive rejoins queue next and acts (choose resume)", () => {
  stageBattle();
  downWardenPaused("choose");
  assert.ok(!useGame.getState().queue.includes("warden"), "downed hero is out of the queue");
  useGame.getState().usePotion();
  let s = useGame.getState();
  assert.ok(s.fighters.find((f) => f.id === "warden").vigor > 0, "revived");
  assert.equal(s.queue[1], "warden", "revived hero is next in the turn queue, visible in turn order");
  // Resume and let the current actor finish: warden must get the turn.
  useGame.getState().togglePause();
  s = useGame.getState();
  assert.equal(s.phase, "choose");
  useGame.getState().skip();
  // skip -> chain QTE or rotate; answer/fail it, then turns must reach warden
  for (let i = 0; i < 8 && useGame.getState().queue[0] !== "warden"; i++) {
    const now = useGame.getState();
    if (now.phase === "qte") now.answerQte(now.qteDigit === 1 ? 2 : 1); // fail chain -> rotate
    else if (now.phase === "enemy") { sim.frames += 5; mock.timers.tick(2000); }
    else if (now.phase === "choose") now.skip();
    else break;
  }
  s = useGame.getState();
  assert.equal(s.queue[0], "warden", `revived hero reaches the front of the queue (queue=${s.queue}, phase=${s.phase})`);
  assert.equal(s.phase, "choose", "revived hero can act");
});

test("revive ahead of a pending enemy: hero acts before being re-targeted", () => {
  stageBattle();
  const enemy = downWardenPaused("enemy");
  useGame.getState().usePotion();
  let s = useGame.getState();
  assert.equal(s.queue[0], "warden", "revived hero queues ahead of the pending enemy");
  assert.equal(s.queue[1], enemy.id, "enemy keeps its turn right after");
  useGame.getState().togglePause(); // resume: hero's turn immediately, no enemy timer
  s = useGame.getState();
  assert.equal(s.phase, "choose", "resume hands the revived hero the turn");
  assert.equal(s.queue[0], "warden");
  assert.ok(s.fighters.find((f) => f.id === "warden").vigor > 0, "not re-downed before acting");
});

test("watchDelta: sub-1fps visible frames charge, hidden/paused charge nothing", () => {
  assert.equal(watchDelta(0.016), 0.016);
  assert.equal(watchDelta(1.5), 1.5, "0.66fps frame charges its real span, watch does not freeze");
  assert.equal(watchDelta(2), 2);
  assert.equal(watchDelta(30), 1, "long gap charges a bounded 1s, not a dump");
  assert.equal(watchDelta(30, { hidden: true }), 0);
  assert.equal(watchDelta(30, { wasPaused: true }), 0, "first frame after pause charges nothing");
  assert.equal(watchDelta(0), 0);
  assert.equal(watchDelta(Number.NaN), 0);
  assert.equal(timerFramesReady(0), false);
  assert.equal(timerFramesReady(1), false);
  assert.equal(timerFramesReady(2), true);
});

test("ui/scene/store: Esc closes Start confirm, LOOK clears title, low-fps timers wired", () => {
  const ui = readFileSync(G("ui.tsx"), "utf8");
  assert.match(ui, /if \(!confirmDose\) return;/);
  assert.match(ui, /e\.code === "Escape"[\s\S]{0,200}closeConfirm\(\)/, "Esc closes the Start confirm"); // round 9 refocus
  assert.match(ui, /addEventListener\("keydown", onKey, true\)/, "capture phase beats the global Esc handler");
  assert.match(ui, /max-w-full font-display text-\[clamp\(2\.25rem,11vw,3rem\)\][^"]*md:max-w-xl/, "mobile title fluid, no overflow"); // eighth
  assert.match(ui, /origin-top-right/, "LOOK stick on title (round 13: unscaled so Recenter is a true 44px)");
  const scene = readFileSync(G("scene.tsx"), "utf8");
  assert.match(scene, /watchDelta\(delta, \{ hidden: document\.hidden, wasPaused: wasPaused\.current \}\)/);
  assert.doesNotMatch(scene, /s\.tick\(delta > 1 \? 0 : delta\)/, "watch no longer freezes at sub-1fps");
  const store = readFileSync(G("store.ts"), "utf8");
  assert.match(store, /phase === "qte" && !qteWindow/, "QTE wall fallback cannot override a shown prompt");
  assert.match(store, /laterAfterFrames\(\(\) => \{\s*if \(get\(\)\.phase === "enemy"\) runEnemy\(\);/, "enemy turn waits for painted frames");
});
