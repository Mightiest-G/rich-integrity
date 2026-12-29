import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { sim } from "./sim.ts";
import { queue, type Fx, type V3 } from "./fxCore.ts";

// Battle VFX renderer. The imperative queue/hit-stop state lives in
// fxCore.ts so this file only exports the component (fast refresh).

const add = (color: string, opacity = 1) =>
  new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });

const sphere = new THREE.SphereGeometry(1, 12, 8);
const streak = new THREE.CylinderGeometry(0.022, 0.006, 1, 6, 1, true);
const sparkGeo = new THREE.CylinderGeometry(0.018, 0.006, 1, 4, 1, true);
const ringGeo = new THREE.RingGeometry(0.82, 1, 48);
const up = new THREE.Vector3(0, 1, 0);

// radial-gradient sprite: white-hot core, warm falloff to transparent
let glowTex: THREE.Texture | null = null;
function glowTexture() {
  if (glowTex) return glowTex;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const x = c.getContext("2d")!;
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.15, "rgba(255,245,200,0.95)");
  g.addColorStop(0.4, "rgba(255,170,60,0.45)");
  g.addColorStop(1, "rgba(255,90,0,0)");
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  glowTex = new THREE.CanvasTexture(c);
  glowTex.colorSpace = THREE.SRGBColorSpace;
  return glowTex;
}

// Spark burst: short additive streaks thrown out of the contact point (biased
// away from the attacker), falling under gravity and shrinking.
function makeSparks(pos: V3, from: V3 | undefined, power: number, color: string, seed: number) {
  const g = new THREE.Group();
  g.position.set(...pos);
  const away = new THREE.Vector3();
  if (from) away.set(pos[0] - from[0], 0, pos[2] - from[2]).normalize();
  const n = Math.round(10 + 6 * Math.min(2, power));
  let r = Math.floor(seed * 9973) % 2147483647 || 7;
  const rnd = () => ((r = (r * 16807) % 2147483647) / 2147483647);
  const mat = add(color, 1);
  const hot = add("#fffbe8", 1);
  for (let i = 0; i < n; i++) {
    const d = new THREE.Vector3(rnd() * 2 - 1, rnd() * 1.2 - 0.2, rnd() * 2 - 1).normalize().addScaledVector(away, 0.9).normalize();
    const m = new THREE.Mesh(sparkGeo, i % 3 ? mat : hot);
    m.userData.v = d.multiplyScalar((2.2 + rnd() * 2.6) * (0.8 + 0.25 * Math.min(2, power)));
    m.userData.len = 0.16 + rnd() * 0.18;
    g.add(m);
  }
  return g;
}

const sv = new THREE.Vector3();
function stepSparks(obj: THREE.Object3D, age: number, t: number) {
  for (const m of obj.children) {
    const v = m.userData.v as THREE.Vector3;
    // ballistic: p = v*age + 0.5*g*age^2, oriented along the current velocity
    m.position.copy(v).multiplyScalar(age);
    m.position.y -= 4.9 * age * age;
    sv.copy(v).setY(v.y - 9.8 * age).normalize();
    m.quaternion.setFromUnitVectors(up, sv);
    m.scale.set(1, (m.userData.len as number) * (1 - t * 0.7), 1);
  }
  const mats = new Set((obj.children as THREE.Mesh[]).map((m) => m.material as THREE.MeshBasicMaterial));
  for (const mm of mats) mm.opacity = 1 - t * t;
}

export function BattleFx() {
  const group = useRef<THREE.Group>(null);
  const live = useRef<{ fx: Fx; obj: THREE.Object3D }[]>([]);
  const tmp = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera }) => {
    const g = group.current;
    if (!g) return;
    const now = sim.clock;
    // materialise queued effects whose start time has arrived
    for (let i = queue.length - 1; i >= 0; i--) {
      const f = queue[i];
      if (f.at > now) continue;
      queue.splice(i, 1);
      let obj: THREE.Object3D;
      if (f.kind === "tracer") {
        const o = new THREE.Group();
        const bullet = new THREE.Mesh(sphere, add("#fff3c4"));
        bullet.scale.setScalar(0.05);
        const tail = new THREE.Mesh(streak, add(f.color, 0.9));
        tail.name = "tail";
        o.add(bullet, tail);
        obj = o;
      } else if (f.kind === "muzzle") {
        obj = new THREE.Sprite(
          new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false }),
        );
      } else if (f.kind === "ring") {
        obj = new THREE.Mesh(ringGeo, add(f.color, 0.9));
      } else if (f.kind === "sparks") {
        obj = makeSparks(f.pos, f.from, f.size, f.color, f.at);
      } else {
        obj = new THREE.Mesh(sphere, add(f.color, 0.95));
      }
      g.add(obj);
      live.current.push({ fx: f, obj });
    }
    live.current = live.current.filter(({ fx, obj }) => {
      const t = (now - fx.at) / fx.dur;
      if (t >= 1) {
        g.remove(obj);
        return false;
      }
      if (fx.kind === "flash") {
        obj.position.set(...fx.pos);
        const grow = fx.full ? 1.3 : 0.4 + 0.9 * Math.sin(Math.min(1, t * 1.6) * Math.PI * 0.5);
        obj.scale.setScalar(fx.size * grow);
        ((obj as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = Math.sqrt(1 - t);
      } else if (fx.kind === "muzzle") {
        obj.position.set(...fx.pos);
        obj.scale.setScalar(fx.size * (t < 0.35 ? 1 : 1 - (t - 0.35)));
        (obj as THREE.Sprite).material.rotation = fx.at * 37;
        (obj as THREE.Sprite).material.opacity = 1 - t * t;
      } else if (fx.kind === "ring") {
        obj.position.set(...fx.pos);
        if (fx.flat) obj.rotation.set(-Math.PI / 2, 0, 0);
        else obj.lookAt(camera.position);
        const e = 1 - (1 - t) * (1 - t);
        obj.scale.setScalar(fx.size * (fx.full ? 1.2 : 0.2 + e));
        ((obj as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - t);
      } else if (fx.kind === "sparks") {
        stepSparks(obj, fx.full ? Math.max(now - fx.at, 0.06) : now - fx.at, t);
      } else {
        const a = new THREE.Vector3(...fx.from);
        const b = new THREE.Vector3(...fx.to);
        const head = a.clone().lerp(b, t);
        const tailLen = Math.min(1.1, a.distanceTo(b) * 0.45, a.distanceTo(head) + 0.05);
        const dir = b.clone().sub(a).normalize();
        obj.children[0].position.copy(head);
        const tail = obj.children[1];
        tmp.copy(head).addScaledVector(dir, -tailLen / 2);
        tail.position.copy(tmp);
        tail.quaternion.setFromUnitVectors(up, dir);
        tail.scale.set(1, tailLen, 1);
      }
      return true;
    });
  });
  return <group ref={group} />;
}

