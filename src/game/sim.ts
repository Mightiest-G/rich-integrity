export const sim = {
  x: 0,
  z: 11,
  yaw: 0,
  speed: 0,
  joyX: 0,
  joyY: 0,
  safeUntil: 0,
  snap: true,
  arenaX: 0,
  // scaled seconds; drives act timing, mixers and VFX (timeScale is a test hook)
  clock: 0,
  timeScale: 1,
  // rendered frames; the QTE window also needs a minimum number of painted frames
  frames: 0,
  arenaZ: 0,
  // one-shot clip per hero, so a Hit on Pusher doesn't cancel Warden's Shoot
  // explore-time offsets of encounter groups that have spotted the party
  foeOff: {} as Record<string, { x: number; z: number }>,
  act: {} as Record<string, { clip: string; until: number; seq: number; start: number; target?: [number, number, number]; tag?: "in" | "out" }>,
};

/**
 * Seconds to charge the watch for one rendered frame.
 * At sub-1fps a visible frame can legitimately span >1s: charging it
 * nothing (the old rule) froze the watch entirely on slow devices.
 * Charge the real span up to 2s, then a bounded 1s — a longer gap is a
 * hidden/backgrounded resume (visibility auto-pause is the first guard,
 * wasPaused the second), never a multi-second dump on the player.
 */
export function watchDelta(delta: number, opts: { hidden?: boolean; wasPaused?: boolean } = {}): number {
  if (!Number.isFinite(delta) || delta <= 0 || opts.hidden || opts.wasPaused) return 0;
  return delta <= 2 ? delta : 1;
}

/** A wall timer (enemy turn, wrath) must not fire before the player has
 *  seen painted frames of the state it acts on — at sub-1fps a 720ms
 *  timer otherwise resolves between frames, unseen. */
export function timerFramesReady(framesElapsed: number, minFrames = 2): boolean {
  return framesElapsed >= minFrames;
}

export function resetSim(x = 0, z = 11, yaw = 0) {
  sim.x = x;
  sim.z = z;
  sim.yaw = yaw;
  sim.speed = 0;
  sim.joyX = 0;
  sim.joyY = 0;
  sim.snap = true;
  sim.act = {};
  clearSimTimers();
  sim.foeOff = {};
  // A fresh pose starts the lens behind the party. After that, orbit yaw
  // is a world angle and is not dragged along when they turn.
  orbit.yaw = yaw;
  orbit.pitch = ORBIT_DEFAULT.pitch;
  orbit.dist = ORBIT_DEFAULT.dist;
  orbit.resetting = false;
}

// Sim-clock timers: the attack string is animated on sim.clock (frame-driven,
// hit-stop and frame-rate dependent), so its steps must be scheduled on the
// same clock. Wall-clock setTimeout drifts ahead of the animation on a slow or
// hit-stopped render and cut the string short (QTE up mid-string, run-back
// skipped). Ticked once per frame by the scene Driver.
const simTimers: { at: number; fn: () => void }[] = [];
/** run `fn` after `ms` of sim time */
export function simAfter(ms: number, fn: () => void) {
  simTimers.push({ at: sim.clock * 1000 + ms, fn });
}
export function clearSimTimers() {
  simTimers.length = 0;
}
/** fire the sim timers that are due, earliest first */
export function tickSimTimers() {
  const now = sim.clock * 1000;
  for (;;) {
    let k = -1;
    for (let i = 0; i < simTimers.length; i++) if (simTimers[i].at <= now && (k < 0 || simTimers[i].at < simTimers[k].at)) k = i;
    if (k < 0) return;
    const [t] = simTimers.splice(k, 1);
    t.fn();
  }
}

export function playAct(who: string, clip: string, ms: number, target?: [number, number, number], tag?: "in" | "out") {
  if (who !== "warden" && who !== "pusher" && who !== "trippy") return;
  const now = sim.clock * 1000;
  sim.act[who] = { clip, until: now + ms, start: now, seq: (sim.act[who]?.seq ?? 0) + 1, target, tag };
}

// Pusher's basic Attack: five Mixamo cuts (pusher.glb Slash1-5), played in place
// at sword reach after a run-in, then a run back. ms from each cut's start;
// `contact` is the blade's fastest point (damage + FX), `trail` the cut itself,
// `mult` this hit's share of one normal attack, `link` how many ms before the
// previous cut's slot ends this one starts, `blend` the seconds the scene's
// inertial join blend takes to decay into this cut (see scene.tsx: the cuts
// are separate Mixamo clips whose end/start poses differ by up to ~140deg at
// the hips, so a plain crossfade whip-snaps; the join is an offset decay).
// Slash2 is the worst join (Slash1 ends facing +65deg, Slash2 starts at
// -76deg and spins through the antipode, which flips any crossfade path), so
// it starts 118ms early and its wind-up plays at 0.75x (scene.tsx warp):
// contact still lands at the same absolute time as the old string, and its
// `dur`/`contact`/`trail` below already include that stretch.
export const PUSHER_COMBO = [
  { clip: "Slash1", dur: 875, contact: 562, trail: [500, 625], mult: 0.15, link: 60, blend: 0.3 },
  { clip: "Slash2", dur: 868, contact: 472, trail: [167, 599], mult: 0.15, link: 178, blend: 0.5 },
  { clip: "Slash3", dur: 667, contact: 354, trail: [292, 417], mult: 0.2, link: 60, blend: 0.34 },
  { clip: "Slash4", dur: 917, contact: 646, trail: [583, 708], mult: 0.2, link: 60, blend: 0.4 },
  { clip: "Slash5", dur: 2333, contact: 938, trail: [917, 1042], mult: 0.3, link: 60, blend: 0.45 },
] as const;
/**
 * Inertial join-blend ease (trapezoid velocity): near-linear decay, so the
 * peak angular speed of unwinding a join offset is as low as possible,
 * with softened ends so it neither jerks in nor stops dead. u is 0..1.
 */
export function joinBlendEase(u: number): number {
  const x = Math.max(0, Math.min(1, u));
  const a = 0.18;
  return x < a ? (x * x) / (2 * a * (1 - a)) : x > 1 - a ? 1 - ((1 - x) * (1 - x)) / (2 * a * (1 - a)) : (x - a / 2) / (1 - a);
}

/**
 * The join blend must arm on the frame AFTER the mixer switch, not the
 * switch frame itself: on the switch frame the mixer has already run with
 * the previous cut, so capturing the offset then measures previous-vs-
 * previous (~identity) and the new cut's first sampled pose pops in
 * unblended next frame. Arming one frame later captures previous-final vs
 * new-cut-first-pose, so the offset actually cancels the pop.
 */
export function shouldArmJoinBlend(switchFrame: number, frame: number): boolean {
  return frame > switchFrame;
}

/** start (ms) of each cut within the string, and the string's length */
export const PUSHER_COMBO_AT = PUSHER_COMBO.map((_, i) =>
  PUSHER_COMBO.slice(0, i).reduce((a, h, j) => a + h.dur - PUSHER_COMBO[j + 1].link, 0),
);
export const PUSHER_COMBO_MS = PUSHER_COMBO_AT[4] + PUSHER_COMBO[4].dur;
/** the 180deg turn before the run back and the one on arrival each take this long (ms): she
 *  pivots in place on Idle feet, then runs, so nothing skates and nothing whips round in 2-3 frames */
export const COMBO_TURN_MS = 320;
/** run speed (m/s) for the run-in/back; the Run clip is time-scaled to it */
export const COMBO_RUN_SPEED = 4.2;
/** distance (m) from Pusher's root to the foe's centre while she cuts */
export const COMBO_REACH = 0.85;
/** run-in distance (m) and duration (ms) from her slot to sword reach of `to` */
export function comboRun(from: [number, number, number] | undefined, to: [number, number, number] | undefined) {
  if (!from || !to) return { dist: 0, ms: 0 };
  const dist = Math.max(0, Math.hypot(to[0] - from[0], to[2] - from[2]) - COMBO_REACH);
  return { dist, ms: dist > 0.05 ? Math.round((dist / COMBO_RUN_SPEED) * 1000) : 0 };
}

// Battle layout shared by the scene (placement) and the store (FX targets).
export const PARTY_SLOTS: Record<string, [number, number]> = {
  warden: [-1.7, 2.3],
  pusher: [0, 2.0],
  trippy: [1.7, 1.7],
};

/** World-space chest point of a fighter in the arena (foes: living order). */
export function arenaPoint(
  fighters: { id: string; side: string; vigor: number }[],
  id: string,
): [number, number, number] | undefined {
  const p = PARTY_SLOTS[id];
  if (p) return [sim.arenaX + p[0], 1.1, sim.arenaZ + p[1]];
  const foes = fighters.filter((f) => f.side === "enemy" && f.vigor > 0);
  const i = foes.findIndex((f) => f.id === id);
  if (i < 0) return undefined;
  return [sim.arenaX + (i - (foes.length - 1) / 2) * 1.2, 0.6, sim.arenaZ - 2.2];
}

// Explore camera. yaw is a world angle (it is not added to the party's
// facing). pitch/dist match the old chase lens. R eases yaw back behind them.
export const ORBIT_DEFAULT = { yaw: 0, pitch: Math.atan2(1.3, 5.4), dist: Math.hypot(1.3, 5.4) };
export const ORBIT_LIMITS = { pitchMin: -0.45, pitchMax: 1.45, distMin: 2.6, distMax: 14 };

// Screen-space anchors (percent of viewport) above each fighter's head,
// written by the 3D scene each frame and read by the HUD for damage numbers.
export const anchors: Record<string, { x: number; y: number }> = {};
export const orbit = { ...ORBIT_DEFAULT, resetting: false };

export function recenterOrbit() {
  orbit.resetting = true;
}

export function orbitBy(dYaw: number, dPitch: number) {
  orbit.resetting = false;
  orbit.yaw += dYaw;
  orbit.pitch = Math.max(ORBIT_LIMITS.pitchMin, Math.min(ORBIT_LIMITS.pitchMax, orbit.pitch + dPitch));
}

export function zoomBy(factor: number) {
  orbit.resetting = false;
  orbit.dist = Math.max(ORBIT_LIMITS.distMin, Math.min(ORBIT_LIMITS.distMax, orbit.dist * factor));
}

/** A landed combo cut. The store emits it from the very sim-timer that applies the damage
 *  (and spawns the damage number), and the scene turns it into flash / ring / sparks /
 *  hit-stop in the same frame, so the numbers and the contact FX share one clock event. */
export type ComboContact = { seq: number; ci: number; at: number; to: [number, number, number] };
export const comboContacts: ComboContact[] = [];
let comboContactSeq = 0;
export function emitComboContact(ci: number, to: [number, number, number]) {
  comboContacts.push({ seq: ++comboContactSeq, ci, at: sim.clock, to });
  if (comboContacts.length > 16) comboContacts.shift();
}
export const lastComboContactSeq = () => comboContactSeq;
