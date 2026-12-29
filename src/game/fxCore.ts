import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { sim } from "./sim.ts";

// Lightweight battle VFX: muzzle flash, travelling tracer, impact flash,
// sword ribbon trail, punch shockwave. Everything runs on sim.clock so a test
// time-scale slows effects and animation together.

export type V3 = [number, number, number];
export type Fx =
  | { kind: "flash"; at: number; dur: number; pos: V3; color: string; size: number; full?: boolean }
  | { kind: "tracer"; at: number; dur: number; from: V3; to: V3; color: string }
  | { kind: "ring"; at: number; dur: number; pos: V3; color: string; size: number; flat?: boolean; full?: boolean }
  | { kind: "muzzle"; at: number; dur: number; pos: V3; color: string; size: number }
  | { kind: "sparks"; at: number; dur: number; pos: V3; color: string; size: number; from?: V3; full?: boolean };

export const queue: Fx[] = [];
export const fxLog: { kind: string; at: number }[] = [];

export function spawnFx(f: Fx) {
  queue.push(f);
  fxLog.push({ kind: f.kind, at: f.at });
  if (fxLog.length > 50) fxLog.shift();
}

// Impacts that foes react to (flinch/knockback) and that kick the camera.
export type Hit = { at: number; pos: V3; radius: number; power: number; from?: V3 };
export const hits: Hit[] = [];
export const camPunch = { at: -10, power: 0 };
// Hit-stop: when the sim clock reaches a landed hit, hold the clock nearly
// still for ~75ms of wall time (2-3 frames at 30fps), then release.
const HIT_STOP_S = 0.075;
const HIT_STOP_RATE = 0.08;
export const hitStop = { left: 0, lastAt: -10 };
/** Start the hit-stop now for a contact that is happening this frame (its `at` is already behind the clock). */
export function hitStopNow(at: number) {
  hitStop.left = HIT_STOP_S;
  hitStop.lastAt = at;
}
/** Advance the battle clock by dt (already time-scaled), honouring hit-stop. */
export function advanceClock(clock: number, dt: number) {
  let step = dt;
  if (hitStop.left > 0) {
    hitStop.left -= dt;
    step *= HIT_STOP_RATE;
  }
  const next = clock + step;
  for (const h of hits) {
    if (h.at > clock && h.at <= next && h.at > hitStop.lastAt) {
      hitStop.lastAt = h.at;
      hitStop.left = HIT_STOP_S;
      // freeze on the contact frame itself
      return Math.min(next, h.at + 0.004);
    }
  }
  return next;
}

/** Contact at `pos` (sim-clock time `at`): spark burst, foe reaction, camera punch-in. */
export function spawnHit(at: number, pos: V3, opts: { color?: string; power?: number; radius?: number; from?: V3; sparks?: number; full?: boolean } = {}) {
  const power = opts.power ?? 1;
  spawnFx({ kind: "sparks", at, dur: 0.32, pos, color: opts.color ?? "#ffd27a", size: opts.sparks ?? power, from: opts.from, full: opts.full });
  hits.push({ at, pos, radius: opts.radius ?? 0.75, power, from: opts.from });
  if (hits.length > 16) hits.shift();
  if (at >= camPunch.at) Object.assign(camPunch, { at, power: Math.min(1.5, power) });
}


/** Ribbon trail that follows two points on a weapon while `active()` is true. */
export function useBladeTrail(
  getPoints: (a: THREE.Vector3, b: THREE.Vector3) => boolean,
  color = "#ffc98a",
  segments = 48,
) {
  const mesh = useMemo(() => {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(segments * 2 * 3);
    const alpha = new Float32Array(segments * 2);
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("alpha", new THREE.BufferAttribute(alpha, 1));
    const idx: number[] = [];
    for (let i = 0; i < segments - 1; i++) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    geo.setIndex(idx);
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      uniforms: { color: { value: new THREE.Color(color) } },
      vertexShader: "attribute float alpha; varying float vA; void main(){ vA = alpha; gl_Position = projectionMatrix * viewMatrix * vec4(position,1.0); }",
      fragmentShader: "uniform vec3 color; varying float vA; void main(){ gl_FragColor = vec4(color, vA); }",
    });
    const m = new THREE.Mesh(geo, mat);
    m.frustumCulled = false;
    m.visible = false;
    return m;
  }, [color, segments]);
  const hist = useRef<{ a: THREE.Vector3; b: THREE.Vector3; t: number }[]>([]);
  const a = useMemo(() => new THREE.Vector3(), []);
  const b = useMemo(() => new THREE.Vector3(), []);
  useEffect(() => () => mesh.geometry.dispose(), [mesh]);
  useFrame(() => {
    const now = sim.clock;
    if (getPoints(a, b)) hist.current.push({ a: a.clone(), b: b.clone(), t: now });
    // keep 0.22s of history
    hist.current = hist.current.filter((h) => now - h.t < 0.2).slice(-segments);
    const h = hist.current;
    mesh.visible = h.length > 1;
    if (!mesh.visible) return;
    const pos = mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
    const al = mesh.geometry.getAttribute("alpha") as THREE.BufferAttribute;
    for (let i = 0; i < segments; i++) {
      const e = h[Math.min(i, h.length - 1)];
      pos.setXYZ(i * 2, e.a.x, e.a.y, e.a.z);
      pos.setXYZ(i * 2 + 1, e.b.x, e.b.y, e.b.z);
      const k = i < h.length ? Math.max(0, 1 - (now - e.t) / 0.2) : 0;
      al.setX(i * 2, k * 0.25);
      al.setX(i * 2 + 1, k * 0.9);
    }
    pos.needsUpdate = true;
    al.needsUpdate = true;
    mesh.geometry.setDrawRange(0, Math.max(0, (h.length - 1) * 6));
  });
  return mesh;
}
