// Sample the original textured Pusher (arms posed to match the sculpt) and
// write a point cloud the color baker can project onto the new mesh.
import fs from "fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

globalThis.self = globalThis;
THREE.ImageLoader.prototype.load = function (url, onLoad) {
  if (onLoad) onLoad({ width: 1, height: 1 });
  return { abort() {} };
};

function load(path) {
  const buf = fs.readFileSync(path);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Promise((res, rej) => new GLTFLoader().parse(ab, "", res, rej));
}

function aimBone(bone, child, target) {
  bone.updateWorldMatrix(true, false);
  const o = bone.getWorldPosition(new THREE.Vector3());
  const cur = child.getWorldPosition(new THREE.Vector3()).sub(o);
  if (cur.lengthSq() < 1e-10) return;
  cur.normalize();
  const want = target.clone().sub(o);
  if (want.lengthSq() < 1e-10) return;
  want.normalize();
  const wq = bone.getWorldQuaternion(new THREE.Quaternion()).premultiply(new THREE.Quaternion().setFromUnitVectors(cur, want));
  bone.quaternion.copy(bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(wq));
  bone.updateMatrixWorld(true);
}

function poseArm(upper, fore, hand, target, poleHint) {
  upper.updateWorldMatrix(true, true);
  const S = upper.getWorldPosition(new THREE.Vector3());
  const K0 = fore.getWorldPosition(new THREE.Vector3());
  const H0 = hand.getWorldPosition(new THREE.Vector3());
  const l1 = S.distanceTo(K0);
  const l2 = K0.distanceTo(H0);
  const dir = target.clone().sub(S);
  let d = dir.length();
  if (d < 1e-6) return;
  dir.multiplyScalar(1 / d);
  const clamped = Math.min(l1 + l2 - 1e-4, Math.max(Math.abs(l1 - l2) + 1e-4, d));
  const u = (l1 * l1 - l2 * l2 + clamped * clamped) / (2 * clamped);
  const v = Math.sqrt(Math.max(0, l1 * l1 - u * u));
  const pole = poleHint.clone().addScaledVector(dir, -poleHint.dot(dir));
  if (pole.lengthSq() < 1e-8) pole.set(0, 0, -1);
  pole.normalize();
  aimBone(upper, fore, S.clone().addScaledVector(dir, u).addScaledVector(pole, v));
  aimBone(fore, hand, S.clone().addScaledVector(dir, clamped));
}

// 0 coat, 1 pants, 2 shoe, 3 top, 4 skin, 5 hair, 6 eye, 7 brow, 8 lash, 9 hand
const CLASS = {
  Jacket001: 0,
  BezierCirclemesh: 0,
  Pants001: 1,
  Wolf3D_Outfit_Footwear001: 2,
  Top001: 3,
  Headmesh: 4,
  Last_groom2: 5,
  Sphere001: 6,
  Head002_Head003: 7,
  Headmesh_1: 8,
  Hand001: 9,
};

const gltf = await load("/tmp/pusher_before_tripo.glb");
const arm = gltf.scene.getObjectByName("Armature") || gltf.scene;
arm.updateMatrixWorld(true);
const targetL = new THREE.Vector3(0.304, 0.867, -0.026);
const targetR = new THREE.Vector3(-0.304, 0.867, -0.026);
poseArm(arm.getObjectByName("LeftArm"), arm.getObjectByName("LeftForeArm"), arm.getObjectByName("LeftHand"), targetL, new THREE.Vector3(0.35, -0.15, -1));
poseArm(arm.getObjectByName("RightArm"), arm.getObjectByName("RightForeArm"), arm.getObjectByName("RightHand"), targetR, new THREE.Vector3(-0.35, -0.15, -1));
gltf.scene.updateMatrixWorld(true);

const hand = arm.getObjectByName("LeftHand").getWorldPosition(new THREE.Vector3());
console.log("posed hand", hand.toArray().map((v) => v.toFixed(3)).join(","));

const tmp = new THREE.Vector3();
const acc = new THREE.Vector3();
const samples = [];
gltf.scene.traverse((o) => {
  if (!o.isMesh || !(o.name in CLASS)) return;
  const cls = CLASS[o.name];
  const step = cls === 5 ? 5 : 1;
  const pos = o.geometry.attributes.position;
  const uv = o.geometry.attributes.uv;
  const si = o.geometry.attributes.skinIndex;
  const sw = o.geometry.attributes.skinWeight;
  o.skeleton.update();
  const mats = o.skeleton.bones.map((b, i) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, o.skeleton.boneInverses[i]).multiply(o.bindMatrix));
  let wrote = 0;
  for (let i = 0; i < pos.count; i += step) {
    acc.set(0, 0, 0);
    let wsum = 0;
    for (let k = 0; k < 4; k++) {
      const w = sw.getComponent(i, k);
      if (w <= 0) continue;
      tmp.fromBufferAttribute(pos, i).applyMatrix4(mats[si.getComponent(i, k)]);
      acc.addScaledVector(tmp, w);
      wsum += w;
    }
    if (wsum < 0.5) continue;
    if (cls === 8 && acc.y < 1.2) continue;
    const u = uv ? uv.getX(i) : 0;
    const v = uv ? uv.getY(i) : 0;
    samples.push(acc.x, acc.y, acc.z, u, v, cls);
    wrote++;
  }
  console.log(o.name, "samples", wrote);
});

// Shift head, hair, eyes onto the sculpt face. The afro sits higher than the old head.
const neu = await load("/workspace/public/models/pusher.glb");
let mesh = null;
neu.scene.traverse((o) => { if (o.isSkinnedMesh) mesh = o; });
const np = mesh.geometry.attributes.position;
let sn = { x: 0, y: 0, z: -9 };
for (let i = 0; i < np.count; i += 2) {
  const x = np.getX(i), y = np.getY(i), z = np.getZ(i);
  if (y > 1.46 && y < 1.60 && Math.abs(x) < 0.04 && z > sn.z) sn = { x, y, z };
}
let on = { x: 0, y: 0, z: -9 };
for (let i = 0; i < samples.length; i += 6) {
  if (samples[i + 5] !== 4) continue;
  const x = samples[i], y = samples[i + 1], z = samples[i + 2];
  if (y > 1.35 && y < 1.65 && Math.abs(x) < 0.06 && z > on.z) on = { x, y, z };
}
const dx = sn.x - on.x, dy = sn.y - on.y, dz = sn.z - on.z;
console.log("sculpt nose", sn, "orig nose", on, "delta", dx.toFixed(3), dy.toFixed(3), dz.toFixed(3));
for (let i = 0; i < samples.length; i += 6) {
  const c = samples[i + 5];
  if (c === 4 || c === 5 || c === 6 || c === 7 || c === 8) {
    samples[i] += dx;
    samples[i + 1] += dy;
    samples[i + 2] += dz;
  }
}

const out = Buffer.alloc(samples.length * 4);
for (let i = 0; i < samples.length; i++) out.writeFloatLE(samples[i], i * 4);
fs.writeFileSync("/tmp/pusher_samples.bin", out);
console.log("wrote samples", samples.length / 6);
