// Pose the original textured Pusher into the sculpt's arms-down stance and
// dump skinned samples (position, normal, uv, material) for color transfer.
import fs from "fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

globalThis.self = globalThis;
THREE.ImageLoader.prototype.load = function (url, onLoad) {
  if (onLoad) onLoad({ width: 1, height: 1 });
  return { abort() {} };
};

function loadGltf(path) {
  const buf = fs.readFileSync(path);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Promise((resolve, reject) => new GLTFLoader().parse(ab, "", resolve, reject));
}

function aimBone(bone, child, target) {
  bone.updateWorldMatrix(true, false);
  const o = bone.getWorldPosition(new THREE.Vector3());
  const c = child.getWorldPosition(new THREE.Vector3());
  const cur = c.sub(o);
  if (cur.lengthSq() < 1e-10) return;
  cur.normalize();
  const want = target.clone().sub(o);
  if (want.lengthSq() < 1e-10) return;
  want.normalize();
  const dq = new THREE.Quaternion().setFromUnitVectors(cur, want);
  const wq = bone.getWorldQuaternion(new THREE.Quaternion());
  wq.premultiply(dq);
  const pq = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  bone.quaternion.copy(pq.invert().multiply(wq));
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
  const max = l1 + l2 - 1e-4;
  const min = Math.abs(l1 - l2) + 1e-4;
  const clamped = Math.min(max, Math.max(min, d));
  const u = (l1 * l1 - l2 * l2 + clamped * clamped) / (2 * clamped);
  const v = Math.sqrt(Math.max(0, l1 * l1 - u * u));
  const pole = poleHint.clone().addScaledVector(dir, -poleHint.dot(dir));
  if (pole.lengthSq() < 1e-8) pole.set(0, 0, -1);
  pole.normalize();
  const elbow = S.clone().addScaledVector(dir, u).addScaledVector(pole, v);
  const goal = S.clone().addScaledVector(dir, clamped);
  aimBone(upper, fore, elbow);
  aimBone(fore, hand, goal);
  const got = hand.getWorldPosition(new THREE.Vector3());
  console.log(hand.name, "miss", got.distanceTo(target).toFixed(4), "at", got.toArray().map((n) => n.toFixed(3)).join(","));
}

function xform(el, x, y, z, w) {
  return [
    el[0] * x + el[4] * y + el[8] * z + el[12] * w,
    el[1] * x + el[5] * y + el[9] * z + el[13] * w,
    el[2] * x + el[6] * y + el[10] * z + el[14] * w,
  ];
}

const MAT = {
  Coat: 0,
  "Material.004": 1,
  Lashes: 2,
  "Material.005": 3,
  SKin: 4,
  Material: 5,
  "avaturn_hair_0_material.003": 6,
  Pants: 7,
  Eyes: 8,
  Top: 9,
  Shoe: 10,
};

const gltf = await loadGltf("/tmp/pusher_before_tripo.glb");
const arm = gltf.scene.getObjectByName("Armature") || gltf.scene;
arm.updateMatrixWorld(true);
poseArm(arm.getObjectByName("LeftArm"), arm.getObjectByName("LeftForeArm"), arm.getObjectByName("LeftHand"), new THREE.Vector3(0.304, 0.867, -0.026), new THREE.Vector3(0.35, -0.15, -1));
poseArm(arm.getObjectByName("RightArm"), arm.getObjectByName("RightForeArm"), arm.getObjectByName("RightHand"), new THREE.Vector3(-0.304, 0.867, -0.026), new THREE.Vector3(-0.35, -0.15, -1));
gltf.scene.updateMatrixWorld(true);

const parts = [];
gltf.scene.traverse((o) => {
  if (!o.isSkinnedMesh) return;
  const matName = o.material?.name || "";
  const matId = MAT[matName];
  if (matId === undefined) {
    console.log("skip", o.name, matName);
    return;
  }
  o.skeleton.update();
  const bindEl = o.bindMatrix.elements;
  const bones = o.skeleton.bones.map((b, i) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, o.skeleton.boneInverses[i]).elements);
  const pos = o.geometry.attributes.position;
  const nrm = o.geometry.attributes.normal;
  const uv = o.geometry.attributes.uv;
  const si = o.geometry.attributes.skinIndex;
  const sw = o.geometry.attributes.skinWeight;
  const step = matId === 6 || matId === 5 ? 0 : 1;
  const part = new Float32Array((step === 0 ? o.geometry.index.count : Math.ceil(pos.count / step)) * 9);
  let n = 0;
  let sx = 0, sy = 0, sz = 0;
  const skinVert = (i) => {
    const bp = xform(bindEl, pos.getX(i), pos.getY(i), pos.getZ(i), 1);
    const bn = xform(bindEl, nrm.getX(i), nrm.getY(i), nrm.getZ(i), 0);
    let ax = 0, ay = 0, az = 0, anx = 0, any = 0, anz = 0;
    for (let k = 0; k < 4; k++) {
      const w = sw.getComponent(i, k);
      if (w === 0) continue;
      const el = bones[si.getComponent(i, k)];
      const p = xform(el, bp[0], bp[1], bp[2], 1);
      const nn = xform(el, bn[0], bn[1], bn[2], 0);
      ax += p[0] * w; ay += p[1] * w; az += p[2] * w;
      anx += nn[0] * w; any += nn[1] * w; anz += nn[2] * w;
    }
    return [ax, ay, az, anx, any, anz, uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0];
  };
  if (step === 0 && o.geometry.index) {
    // hair and brows live in the middle of the cards, not on the corners
    const idx = o.geometry.index;
    const cached = new Map();
    const get = (i) => {
      let v = cached.get(i);
      if (!v) { v = skinVert(i); cached.set(i, v); }
      return v;
    };
    const bary = matId === 6
      ? [[0.34, 0.33, 0.33], [0.6, 0.2, 0.2], [0.2, 0.6, 0.2], [0.2, 0.2, 0.6]]
      : [[0.34, 0.33, 0.33], [0.5, 0.25, 0.25], [0.25, 0.5, 0.25], [0.25, 0.25, 0.5]];
    const triN = Math.floor(idx.count / 3);
    const triStep = matId === 6 ? 2 : 1;
    for (let t = 0; t < triN; t += triStep) {
      const ia = idx.getX(t * 3), ib = idx.getX(t * 3 + 1), ic = idx.getX(t * 3 + 2);
      const A = get(ia), B = get(ib), C = get(ic);
      for (const [ba, bb, bc] of bary) {
        const ax = A[0] * ba + B[0] * bb + C[0] * bc;
        const ay = A[1] * ba + B[1] * bb + C[1] * bc;
        const az = A[2] * ba + B[2] * bb + C[2] * bc;
        let anx = A[3] * ba + B[3] * bb + C[3] * bc;
        let any = A[4] * ba + B[4] * bb + C[4] * bc;
        let anz = A[5] * ba + B[5] * bb + C[5] * bc;
        const nl = Math.hypot(anx, any, anz) || 1;
        const base = n * 9;
        part[base] = ax; part[base + 1] = ay; part[base + 2] = az;
        part[base + 3] = anx / nl; part[base + 4] = any / nl; part[base + 5] = anz / nl;
        part[base + 6] = A[6] * ba + B[6] * bb + C[6] * bc;
        part[base + 7] = A[7] * ba + B[7] * bb + C[7] * bc;
        part[base + 8] = matId;
        sx += ax; sy += ay; sz += az;
        n++;
      }
    }
  } else {
    for (let i = 0; i < pos.count; i += step) {
      const s = skinVert(i);
      const nl = Math.hypot(s[3], s[4], s[5]) || 1;
      const base = n * 9;
      part[base] = s[0]; part[base + 1] = s[1]; part[base + 2] = s[2];
      part[base + 3] = s[3] / nl; part[base + 4] = s[4] / nl; part[base + 5] = s[5] / nl;
      part[base + 6] = s[6]; part[base + 7] = s[7]; part[base + 8] = matId;
      sx += s[0]; sy += s[1]; sz += s[2];
      n++;
    }
  }
  parts.push(part.subarray(0, n * 9));
  console.log(o.name, matName, "n", n, "centroid", (sx / n).toFixed(3), (sy / n).toFixed(3), (sz / n).toFixed(3));
});

let total = 0;
for (const p of parts) total += p.length;
const out = new Float32Array(total);
let off = 0;
for (const p of parts) { out.set(p, off); off += p.length; }
fs.writeFileSync("/tmp/pusher_samples.bin", Buffer.from(out.buffer));
console.log("samples", total / 9, "bytes", out.byteLength);

// new mesh, already in the arms-down bind pose
const neu = await loadGltf("/workspace/public/models/pusher.glb");
let mesh = null;
neu.scene.traverse((o) => { if (o.isSkinnedMesh) mesh = o; });
const pos = mesh.geometry.attributes.position;
const nrm = mesh.geometry.attributes.normal;
const nv = pos.count;
const np = new Float32Array(nv * 6);
for (let i = 0; i < nv; i++) {
  np[i * 6] = pos.getX(i);
  np[i * 6 + 1] = pos.getY(i);
  np[i * 6 + 2] = pos.getZ(i);
  np[i * 6 + 3] = nrm.getX(i);
  np[i * 6 + 4] = nrm.getY(i);
  np[i * 6 + 5] = nrm.getZ(i);
}
fs.writeFileSync("/tmp/pusher_newpos.bin", Buffer.from(np.buffer));
console.log("new verts", nv);
